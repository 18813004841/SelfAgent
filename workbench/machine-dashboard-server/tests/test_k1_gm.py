"""Run standalone with -B. All HTTP and database fixtures are isolated."""
import os
import sys
import tempfile
from pathlib import Path
import subprocess
import threading
import unittest
from unittest.mock import patch
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/"src"), str(ROOT)]


from k1_phpray import request as send_http


def catalog_response(rows):
    import base64, json, gzip
    data = json.dumps(["v1",len(rows),rows]).encode()
    return {"return":{"value":base64.b64encode(gzip.compress(data)).decode()}}


def fake_request(env, fields, *, project="qa"):
    if "getInstance('itemlist')" in fields.get("methodCode",""):
        assert project == "koa"
        return catalog_response(env.get("test_items",[]))
    if "getAllConsumableLoading" in fields.get("methodCode",""):
        import base64, json
        assert project == "koa"
        payload = json.dumps([] if "Loading(67459)" in fields["methodCode"] else [["6000009","8","food","农场增产术"],["6000010","2","wood","木材"]])
        return {"return":{"value":base64.b64encode(payload.encode()).decode()}}
    if fields["action"] == "main.runTest":
        return {"return": {"value": True}}
    if fields["fileName"] == "Fantasy.php":
        return [{"name": r"QA\Fantasy", "children": [
            {"shortName":"任务_主线跳转到指定章节", "accessible":1,
             "name":"任务_主线跳转到指定章节($uid = 1, $chapter_id = 10) : mixed"}]}]
    if fields["fileName"] == "Legend.php":
        return [{"name": r"QA\Legend", "children": [
            {"shortName":"addAllLegends", "name":"addAllLegends($uid) : bool",
             "accessible":1, "description":"添加所有英雄"}
        ]}]
    return [{"name": r"QA\Item", "children": [
        {"shortName":"addItem", "name":"addItem($uid, $itemId, $itemNum) : bool",
         "accessible":1, "description":"添加道具"},
        {"shortName":"private", "name":"private()", "accessible":0}
    ]}]


class TestGM(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.enterClassContext(patch.dict(os.environ, LOCALAPPDATA=cls.temp.name,
                                    LOCAL_WORKBENCH_START_TIMESTAMP="20261217_100000_000000"))
        global gm, router, ViewContext
        import k1_gm as gm
        from view import router, ViewContext, routes
        cls.addClassCleanup(cls.close_logs)

    @classmethod
    def close_logs(cls):
        from core.Log.logger import _HANDLERS
        for path, handler in list(_HANDLERS.items()):
            if Path(handler.baseFilename).is_relative_to(cls.temp.name):
                handler.close()
                del _HANDLERS[path]

    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(gm.storage, "DB_PATH", Path(temp)/"data"/"test.db"))
        self.cfg = dict(url="https://example.invalid/", files=["Item"], actions=[gm.php.ITEM], readers=["viewer"])
        self.enterContext(patch.object(gm.storage, "get_settings", return_value={"k1_gm":{"dev":self.cfg}}))
        self.transport = self.enterContext(patch.object(gm.php, "request", side_effect=fake_request))
        self.user = dict(id=1, username="viewer", is_admin=True)
        self.sid = gm.scope("dev",self.cfg)
        gm._jobs.clear()
        gm._failed_syncs.clear()

    def call(self, op, code=200, **data):
        replies = []
        req = SimpleNamespace(current_user=self.user,headers={"X-Workbench-Action":"k1-gm"},
                              send_json=lambda status, payload: replies.append((status,payload)))
        body = {"environment":"dev", **data}
        router.dispatch(ViewContext(req, "/api/k1-gm/"+op, body, "GET" if op=="options" else "POST", None))
        status, payload = replies[0]
        self.assertEqual(status, code, payload)
        return payload

    def sync(self):
        from view.k1_gm_view import logger
        gm.sync(self.sid, self.cfg, None, logger)

    def test_address_book(self):
        default = "http://koa-qa.kingsgroup.cn:8092/index.php"
        self.assertEqual(self.call("options")["defaultAddress"], default)
        self.assertEqual(self.call("options")["addresses"], [])
        self.assertTrue(self.call("address", url=default)["created"])
        self.assertFalse(self.call("address", url=" "+default.replace("koa-qa", "KOA-QA")+" ")["created"])
        self.assertEqual(self.call("options")["addresses"], [default])
        for invalid in ["", "ftp://x", "http://user:secret@x", "http://x:99999", "http://x/?token=a", None]:
            self.call("address", code=400, url=invalid)
        self.user.update(id=2, username="other", is_admin=False)
        options = self.call("options")
        self.assertEqual(options["addresses"], [])
        self.assertEqual(options["environmentUrls"], {})
        self.call("address", url=default)
        self.call("sync", code=403, environment=default)
        self.assertFalse(self.transport.called)

    def test_server_resolution(self):
        for raw in ["KOA-QA.kingsgroup.cn","http://koa-qa.kingsgroup.cn/api/",
                    "koa-qa.kingsgroup.cn:8092",gm.DEFAULT_ADDRESS]:
            self.assertEqual(self.call("address",serverAddress=raw)["url"],gm.DEFAULT_ADDRESS)
        self.assertEqual(self.call("options")["addresses"], [gm.DEFAULT_ADDRESS])
        self.assertEqual(self.call("address",serverAddress="example.invalid")["url"],self.cfg["url"])
        self.assertEqual(self.call("address",serverAddress="https://example.invalid:9000/api/")["url"],self.cfg["url"])
        for raw in ["", "x?bad", "http://user@host", "file:///tmp", "a;bad","http://a/check"]:
            self.call("address",400,serverAddress=raw)
        for op in ["ask","prepare","execute","bag/list","sync"]:
            self.call(op,403,targetUrl=gm.DEFAULT_ADDRESS)
        self.transport.assert_not_called()

    def test_remove_address(self):
        url = self.call("options")["defaultAddress"]
        self.call("address", url=url)
        self.user.update(id=2, username="other", is_admin=False)
        self.assertFalse(self.call("address/delete", url=url)["deleted"])
        self.call("address", url=url)
        self.call("address/delete", code=400, url="file:///bad")
        self.assertTrue(self.call("address/delete", url=url)["deleted"])
        self.assertEqual(self.call("options")["addresses"], [])
        self.assertFalse(self.call("address/delete", url=url)["deleted"])
        self.user.update(id=1)
        self.assertEqual(self.call("options")["addresses"], [url])
        self.assertFalse(self.transport.called)

    def test_cache_scope(self):
        same = dict(self.cfg, files=["Legend","Item"], readers=[], url="https://EXAMPLE.invalid/")
        self.assertEqual(gm.scope("renamed", same), self.sid)
        for change in [dict(scope="private"), dict(auth_env="OTHER"), dict(url="https://other.invalid/"),
                       dict(auth_dpapi="another")]:
            self.assertNotEqual(gm.scope("dev", dict(self.cfg, **change)), self.sid)

    def test_auto_catalog(self):
        self.cfg["discover_files"] = True
        tree = [{"name": n+".php"} for n in ("Item","Legend","Empty","Item")]
        def transport(env, fields):
            if fields["action"] == "main.getFileTree":
                return tree
            if fields["fileName"] == "Empty.php":
                return []
            response = fake_request(env, fields)
            if fields["fileName"] == "Item.php":
                response[0]["children"][0]["isInherent"] = True
            return response
        self.transport.side_effect = transport
        self.sync()
        state = self.call("list", statusOnly=True)
        self.assertEqual((state["total"],state["fileCount"],state["items"]),(3,2,[]))
        self.assertEqual(state["changes"]["files"]["empty"],["Empty"])
        self.assertIn("继承",self.call("detail",id=gm.php.ITEM)["item"]["readOnlyReason"])
        self.call("prepare",403,id=gm.php.ITEM,version=1)
        self.assertFalse(self.call("detail",id=r"QA\Item::private")["item"]["accessible"])
        self.call("edit",id=gm.php.LEGENDS,version=1,tags=["玩家/账号"],aliases="人工别名")
        tree.append({"name":"Fantasy.php"})
        def partial(env, fields):
            if fields.get("fileName") == "Legend.php":
                raise gm.php.PhpRayError("http_500","error")
            return transport(env, fields)
        self.transport.side_effect = partial
        self.cfg["actions"].append(gm.php.LEGENDS)
        self.sync()
        self.assertEqual(self.call("list")["changes"]["files"]["failed"],["Legend"])
        self.assertEqual(self.call("list")["total"],4)
        self.call("prepare",403,id=gm.php.LEGENDS,version=3)
        self.transport.side_effect = transport
        self.sync()
        item = self.call("detail",id=gm.php.LEGENDS)["item"]
        self.assertEqual(item["aliases"],"人工别名")
        self.assertTrue(item["fields"])
        tree.append({"name":"../bad.php"})
        before = gm.read(self.sid)
        self.sync()
        self.assertEqual(gm.read(self.sid),before)
        self.cfg["discover_files"] = False
        self.assertEqual(self.call("list")["total"],0)

    def test_incremental_catalog(self):
        self.sync()
        self.call("edit",id=gm.php.ITEM,version=1,tags=["玩家/账号"],aliases="测试别名")
        stamp = self.call("list")["updated"]
        self.cfg["files"] += ["Legend","Legend"]
        self.transport.reset_mock()
        with patch.object(gm.time,"time",return_value=stamp+180):
            self.sync()
        self.transport.assert_called_once()
        self.assertEqual(self.transport.call_args.args[1]["fileName"],"Legend.php")
        state = self.call("list")
        self.assertEqual((state["total"], state["version"], state["updated"]), (2,3,stamp))
        self.assertEqual(state["changes"]["added"],1)
        self.assertEqual(self.call("detail",id=gm.php.ITEM)["item"]["aliases"],"测试别名")
        self.transport.reset_mock()
        self.sync()
        self.assertEqual(self.transport.call_count,2)
        self.assertEqual(self.call("list")["version"],3)
        self.cfg["files"] = ["Legend"]
        self.assertEqual(self.call("list")["total"],1)
        self.call("detail",400,id=gm.php.ITEM)
        self.sync()
        self.assertEqual(set(gm.read(self.sid)[2]["rows"]),{gm.php.LEGENDS})

    def test_incremental_failure_and_expiry(self):
        self.sync()
        before = gm.read(self.sid)
        self.cfg["files"].append("Legend")
        self.transport.side_effect = RuntimeError()
        self.sync()
        self.assertEqual(gm.read(self.sid),before)
        self.transport.reset_mock()
        self.transport.side_effect = fake_request
        self.sync()
        self.assertEqual(self.transport.call_count,2)
        self.transport.reset_mock()
        self.cfg["files"].append("Fantasy")
        with patch.object(gm.time,"time",return_value=before[1]+86401):
            self.sync()
        self.assertEqual(self.transport.call_count,3)

    def test_alias_isolation(self):
        alias = dict(self.cfg, files=["Legend"], readers=["other"], actions=[gm.php.LEGENDS])
        with patch.object(gm.storage,"get_settings",return_value={"k1_gm":{"dev":self.cfg,"alias":alias}}):
            with patch.object(gm.threading,"Thread") as task:
                self.call("sync")
                task.call_args.kwargs["target"](*task.call_args.kwargs["args"])
            self.assertEqual(self.call("list")["total"],1)
            self.assertEqual(self.call("list",environment="alias")["total"],1)
            self.call("edit",id=gm.php.ITEM,version=1,tags=["玩家/账号"],aliases="别名")
            self.assertIn(gm.php.LEGENDS,gm.read(self.sid)[2]["rows"])
            self.user["is_admin"]=False
            self.call("list",403,environment="alias")
            self.call("detail",400,id=gm.php.LEGENDS)
            items = self.call("ask",message="添加英雄")["intents"][0]["items"]
            self.assertTrue(all(item["id"] == gm.php.ITEM for item in items))

    def test_migrate_catalog(self):
        self.cfg["files"].append("Legend")
        rows = gm.php.catalog(self.cfg)
        gm.intent.classify(rows,{})
        old = gm.legacy_scope("dev",dict(self.cfg,files=["Item"]))
        current = gm.legacy_scope("dev",self.cfg)
        other = gm.legacy_scope("other",self.cfg)
        gm.save(old,{gm.php.ITEM:rows[gm.php.ITEM]},100)
        gm.save(current,rows,200)
        gm.save(other,rows,50)
        original = gm.read(current)
        self.assertEqual(gm.migrate_catalog("dev",self.cfg),1)
        self.assertEqual(gm.migrate_catalog("dev",self.cfg),0)
        self.assertEqual(gm.read(self.sid),original)
        self.assertEqual(gm.read(old)[0],0)
        self.assertEqual(gm.read(current)[0],0)
        self.assertEqual(gm.read(other)[0],1)

    def test_directory(self):
        self.assertEqual(self.call("options")["environments"], ["dev"])
        self.sync()
        self.sync()
        self.assertEqual(self.call("list")["version"],1)
        self.assertEqual(self.call("list")["total"],1)
        self.call("edit",id=gm.php.ITEM,version=1,tags=["玩家/账号","活动/开关"],aliases="赠送材料")
        self.sync()
        self.assertEqual(self.call("detail",id=gm.php.ITEM)["item"]["origin"], "人工")
        self.assertTrue(self.call("ask",message="怎么赠送材料")["intents"][0]["items"])
        self.transport.side_effect = RuntimeError()
        self.sync()
        gm.index.cache_clear()
        self.assertEqual(self.call("list")["version"],2)
        self.assertIn("失败",self.call("list")["status"])
        self.call("ask",400,message="")
        self.call("list",403,environment="other")

    def test_plan(self):
        self.sync()
        fields = dict(id=gm.php.ITEM, version=1)
        values = dict(uid="10",itemId="wood",count="3")
        self.call("prepare",400,**fields,values={**values,"itemId":"a'bad"})
        self.call("prepare",400,id="unknown",values=values)
        plan = self.call("prepare",**fields,values=values)
        self.user["is_admin"] = False
        self.call("execute",403,**fields,token=plan["token"])
        self.call("sync",403)
        self.user["is_admin"] = True
        self.assertIn("true",self.call("execute",**fields,token=plan["token"])["result"])
        self.call("execute",400,**fields,token=plan["token"])
        self.assertEqual(self.transport.call_count,2)

    def test_legends(self):
        self.cfg["files"] = ["Legend"]
        self.sid = gm.scope("dev", self.cfg)
        self.sync()
        method = gm.php.LEGENDS
        fields = dict(id=method, version=1)
        values = {"uid":"123456"}
        self.call("prepare",403,**fields,values=values)
        self.assertIn("未开放",self.call("detail",id=method)["item"]["readOnlyReason"])
        self.cfg["actions"] = [method]
        self.assertEqual(self.call("detail",id=method)["item"]["fields"], ["uid"])
        self.assertEqual(self.call("ask",message=method+"(123456)")["params"], values)
        row = gm.read(self.sid)[2]["rows"][method]
        self.assertFalse(gm.summary(dict(row,signature="addAllLegends($server)"),self.cfg)["fields"])
        self.call("prepare",400,**fields,values={"uid":"12; false"})
        self.user["is_admin"] = False
        self.call("prepare",403,**fields,values=values)
        self.user["is_admin"] = True
        plan = self.call("prepare",**fields,values=values)
        self.assertIn("https://example.invalid/",plan["preview"])
        self.assertEqual(self.transport.call_count,1)
        self.call("execute",**fields,token=plan["token"])
        self.call("execute",400,**fields,token=plan["token"])
        self.assertEqual(self.transport.call_count,2)
        request = self.transport.call_args.args[1]
        self.assertEqual(request["fileName"],"Legend.php")
        self.assertEqual(request["methodCode"],r"$uid = 123456; return QA\Legend::addAllLegends($uid);")

    @unittest.skipUnless(os.name == "nt", "Windows DPAPI")
    def test_address_bound_auth(self):
        import base64
        from core.windows_dpapi import dpapi
        address = "https://example.invalid/index.php"
        encoded = base64.b64encode(dpapi(("k1-phpray\0"+address+"\0demo:test").encode())).decode()
        cfg = dict(url=address, auth_dpapi=encoded)
        self.assertEqual(gm.php.auth_secret(cfg), "demo:test")
        with self.assertRaises(ValueError):
            gm.php.auth_secret(dict(cfg, url=address+"/other"))
        with self.assertRaises(ValueError):
            gm.php.auth_secret(dict(cfg, auth_dpapi="bad!"))

    def test_request_diagnostics(self):
        from urllib.error import HTTPError, URLError
        env = dict(url="https://example.invalid/", auth_env="K1_TEST_AUTH")
        with patch.dict(os.environ, K1_TEST_AUTH="test:fixture"), patch("urllib.request.build_opener") as opener:
            send = opener.return_value.open
            for action, timeout in [("main.runTest",60), ("main.getClassesAndMethods",8)]:
                send.side_effect = URLError(TimeoutError())
                with self.assertRaisesRegex(gm.php.PhpRayError, f"超时.*{timeout} 秒"):
                    send_http(env, dict(action=action))
                self.assertEqual(send.call_args.kwargs["timeout"], timeout)
            send.side_effect = HTTPError(env["url"], 502, "private", {}, None)
            with self.assertRaisesRegex(gm.php.PhpRayError, "HTTP 502"):
                send_http(env, {})
            send.side_effect = None
            for raw, message in [(b"", "空响应"), (b"private", "有效的 JSON")]:
                send.return_value.__enter__.return_value.read.return_value = raw
                with self.assertRaisesRegex(gm.php.PhpRayError, message):
                    send_http(env, {})

    def test_timeout_does_not_retry(self):
        self.sync()
        fields = dict(id=gm.php.ITEM, version=1)
        plan = self.call("prepare", **fields, values=dict(uid="1",itemId="wood",count="2"))
        self.transport.reset_mock()
        self.transport.side_effect = gm.php.PhpRayError("timeout","等待 PhpRay 响应超时（60 秒）")
        response = self.call("execute",409,**fields,token=plan["token"])
        self.assertIn("超时",response["error"])
        self.assertIn("勿重复提交",response["error"])
        self.call("execute",400,**fields,token=plan["token"])
        self.transport.assert_called_once()

    def test_http_adapter(self):
        from http.server import BaseHTTPRequestHandler, HTTPServer
        from urllib.parse import parse_qs
        received = []

        class Endpoint(BaseHTTPRequestHandler):
            def do_POST(self):
                fields = parse_qs(self.rfile.read(int(self.headers["Content-Length"])).decode())
                received.append((fields,self.headers.get("Authorization","").startswith("Basic ")))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"return":{"value":true}}')

        with HTTPServer(("127.0.0.1",0),Endpoint) as server:
            env = dict(url=f"http://127.0.0.1:{server.server_port}/",auth_env="K1_TEST_AUTH")
            with self.assertRaises(ValueError):
                send_http(env,{})
            env["allow_http"] = True
            with patch.dict(os.environ,K1_TEST_AUTH="test:fixture"), patch.object(gm.php, "request", send_http):
                thread = threading.Thread(target=server.handle_request,daemon=True)
                thread.start()
                result = gm.php.execute(env,gm.php.ITEM,dict(uid="11",itemId="wood",count="3"))
                thread.join(2)
        self.assertIn("true",result)
        fields, auth = received[0]
        self.assertTrue(auth)
        self.assertEqual(fields["action"],["main.runTest"])
        self.assertEqual(fields["project"],["qa"])
        self.assertEqual(fields["fileName"],["Item.php"])

    def test_owner_and_expiry(self):
        self.sync()
        fields = dict(id=gm.php.ITEM,version=1)
        values = dict(uid="12",itemId="wood",count="1")
        plan = self.call("prepare",**fields,values=values)
        self.user["id"] = 2
        self.call("execute",400,**fields,token=plan["token"])
        with patch.object(gm.time, "time", return_value=gm.time.time()+90000):
            self.call("prepare",400,**fields,values=values)
        self.assertEqual(self.transport.call_count,1)

    def test_activity_ranking(self):
        public = r"QA\Activity::开启领地争夺活动"
        private = r"QA\Activity2::__activityExecute_allianceIntegralKill"
        other = r"QA\Activity2::other"
        question = "开领地争夺战活动"
        row = dict(aliases="", description="活动别名：领地争夺", tags=["活动/开关"])
        rows = {private: dict(row, accessible=False), other: row,
                public: dict(row, description="", accessible=True)}
        self.assertEqual(gm.intent.search(question, rows), {public:60, other:32})
        self.assertEqual(gm.intent.analyze(question, "", {"rows":rows})["intents"][0]["keys"],
                         [public,other])
        self.assertEqual(list(gm.intent.search(private, rows)), [private])
        self.assertEqual(gm.intent.search("开启领地争夺活动", rows)[public], 190)
        rows[other] = dict(row, aliases="领地争夺", manual=True)
        self.assertEqual(gm.intent.search(question, rows)[other], 133)
        for flag in ("inherited","stale"):
            self.assertFalse(gm.intent.search(question, {public:dict(row, **{flag:True})}))

    def test_chat_tools(self):
        self.cfg.update(backpack="write",tool_ai=True)
        for text, op in [("查看玩家 67453 的背包","list"),("记录背包快照","snapshot"),
                         ("对比最近两次背包变化","compare"),("清空背包","clear"),
                         ("减少背包里的道具","subtract"),("删除背包道具","delete"),
                         ("给玩家增加背包里的道具","add")]:
            part = self.call("ask",message=text)["intents"][0]
            self.assertEqual(part["bag"]["action"],op)
            self.assertFalse(part["items"])
            if op=="list":
                self.assertEqual(part["bag"]["uid"],"67453")
        for text in ["查看局内背包","升级背包",r"QA\Item::addItem","帮我跳转章节","查看玩家1和玩家2的背包"]:
            self.assertNotIn("bag",self.call("ask",message=text)["intents"][0])
        self.user["is_admin"]=False
        self.assertNotIn("bag",self.call("ask",message="查看背包")["intents"][0])
        self.transport.assert_not_called()

    def test_ai_tool_selection(self):
        key = r"QA\Item::getUserItem"
        rows = {key:dict(id=key,aliases="",description="查看道具",tags=[])}
        prompts = []
        def pick(prompt):
            prompts.append(prompt)
            return "1"
        def ask(model):
            return gm.intent.analyze("查看玩家67453的道具","",dict(rows=rows),backpack=True,selector=model)["intents"][0]
        self.assertEqual(ask(pick)["keys"],[key])
        self.assertNotIn("67453",prompts[0])
        self.assertEqual(ask(lambda _: "0")["bag"]["action"],"list")
        self.assertIn("请说明", ask(lambda _: "-1")["answer"])
        self.assertEqual(ask(lambda _: "999")["bag"]["action"],"list")
        self.assertEqual(ask(lambda _: "delete")["bag"]["action"],"list")
        self.assertEqual(ask(lambda _: 1/0)["bag"]["action"],"list")

    def test_bag_access(self):
        self.call("bag/list",403,uid="123")
        self.cfg["backpack"]="read"
        self.call("bag/list",400,uid="1;invalid")
        self.call("bag/prepare",403,uid="123")
        self.user["is_admin"]=False
        self.call("bag/list",403,uid="123")
        self.transport.assert_not_called()
        self.user["is_admin"]=True
        self.assertEqual(len(self.call("bag/list",uid="123")["items"]),2)
        self.transport.return_value = {}
        self.transport.side_effect = None
        self.call("bag/list",409,uid="123")

    def test_empty_bag_catalog(self):
        self.cfg["backpack"]="read"
        self.call("bag/catalog",403)
        self.cfg["backpack"]="write"
        self.call("bag/catalog",409)
        self.cfg["test_items"]=[["601","item_fast.25%","加速"]]
        self.assertEqual(self.call("bag/catalog")["items"][0]["itemId"],"item_fast.25%")
        rev=self.call("bag/list",uid="67459")["revision"]
        args=dict(uid="67459",internal="601",revision=rev,count="2")
        self.call("bag/prepare",400,action="subtract",**args)
        self.call("bag/prepare",400,action="add",itemId="wrong",**args)
        plan=self.call("bag/prepare",action="add",itemId="item_fast.25%",**args)
        self.assertIn("当前 0",plan["preview"])
        self.cfg["test_items"]=[["601","changed","新道具"]]
        self.call("bag/refresh")
        self.call("bag/execute",400,token=plan["token"])
        plan=self.call("bag/prepare",action="add",itemId="changed",**args)
        self.call("bag/execute",token=plan["token"])
        self.assertIn("addItem(67459, 'changed', 2)",self.transport.call_args.args[1]["methodCode"])

    def test_item_cache(self):
        self.cfg["backpack"]="read"
        self.call("bag/refresh",403)
        self.cfg.update(backpack="write", test_items=[["1","apple","苹果"]])
        self.call("bag/refresh")
        with patch.object(gm.bag, "_manager",return_value={"return":{"value":"YmFk"}}):
            self.call("bag/refresh",409)
        self.cfg["test_items"] *= 2
        self.call("bag/refresh",409)
        self.transport.reset_mock()
        self.assertEqual(self.call("bag/catalog")["items"][0]["name"],"苹果")
        self.transport.assert_not_called()
        self.cfg.update(scope="other", test_items=[["1","pear","梨"]])
        self.assertEqual(self.call("bag/catalog")["items"][0]["name"],"梨")
        self.cfg.pop("scope")
        self.assertEqual(self.call("bag/catalog")["items"][0]["name"],"苹果")

    def test_bag_commands(self):
        self.cfg["backpack"]="write"
        rev=self.call("bag/list",uid="123")["revision"]
        args=dict(uid="123",internal="6000009",revision=rev,count="2")
        for action,code in [("add",r"QA\Item::addItem(123, 'food', 2)"),
                            ("subtract","delItems(123, [6000009 => 2]"),
                            ("delete","delItems(123, [6000009 => 8]"),
                            ("clear",r"QA\Kingdom::clearUserConsumable(123)")]:
            token=self.call("bag/prepare",action=action,**args)["token"]
            self.call("bag/execute",token=token,uid="999",action="clear")
            self.assertIn(code,self.transport.call_args.args[1]["methodCode"])
            self.call("bag/execute",400,token=token)
        self.call("bag/prepare",400,action="guess",**args)
        self.call("bag/prepare",400,action="subtract",**dict(args,count="9"))
        token=self.call("bag/prepare",action="clear",**args)["token"]
        with patch.object(gm.bag,"inventory",return_value={}):
            self.transport.reset_mock()
            self.call("bag/execute",400,token=token)
            self.transport.assert_not_called()
        token=self.call("bag/prepare",action="clear",**args)["token"]
        self.user["id"]=2
        self.call("bag/execute",400,token=token)

    def test_tool_first(self):
        self.sync()
        self.transport.reset_mock()
        with patch.object(gm.intent, "infer") as infer:
            for query in ("检查 SSH 授权", "查看服务器时间", "调整服务器时间", "查询玩家ID 123456 信息", "再帮我查天气", "增加任务进度",
                          "帮我给玩家ID 123456 预订机票", "删除道具", r"QA\Unknown::addItem(123)"):
                part = self.call("ask", message=query, context="加道具")["intents"][0]
                self.assertEqual(part["items"], [], query)
                self.assertEqual(part["answer"], "暂不支持该功能")
            infer.assert_not_called()
        parts = self.call("ask", message="加道具然后查天气")["intents"]
        self.assertEqual(parts[0]["items"][0]["id"], gm.php.ITEM)
        self.assertEqual(parts[1]["answer"], "暂不支持该功能")
        self.transport.assert_not_called()

    def test_model(self):
        rows = gm.php.catalog(self.cfg)
        import json
        gm.intent.classify(rows,{},lambda _:json.dumps({gm.php.ITEM:["玩家/属性","道具/增删"]}))
        self.assertEqual(rows[gm.php.ITEM]["origin"],"AI")
        response = gm.intent.analyze("再加50个","给UID 123加100个道具",gm.reference())
        self.assertEqual(response["params"],dict(uid="123",count="50"))

    def test_chapter_description_and_matching(self):
        self.cfg["files"] = ["Fantasy", "Kingdom"]
        key = gm.intent.CHAPTER_JUMP
        rows = {
            key: dict(id=key, file="Fantasy", signature="任务_主线跳转到指定章节($uid = 1, $chapter_id = 10)", description=""),
            r"QA\Kingdom::incrementKingdomTaskProgress": dict(id=r"QA\Kingdom::incrementKingdomTaskProgress",
                file="Kingdom", signature="incrementKingdomTaskProgress(int $kid, int $progress)", description="增加王国任务进度"),
        }
        gm.intent.classify(rows, {})
        gm.save(self.sid, rows, 1)
        self.assertEqual(self.call("ask", message="查询当前章节")["intents"][0]["answer"], "暂不支持该功能")
        for query in ("章节任务跳到最后一章", "跳转章节", "主线任务跳到第10章"):
            first = self.call("ask", message=query)["intents"][0]["items"][0]
            self.assertEqual(first["id"], key)
        detail = self.call("detail", id=key)["item"]
        self.assertEqual(detail["description"], "将指定玩家的主线任务跳转到目标章节")
        self.assertEqual([p["name"] for p in detail["parameters"]], ["uid", "chapter_id"])
        self.assertEqual(detail["fields"], [])

    def test_chapter_action(self):
        key = gm.php.CHAPTER_JUMP
        self.cfg.update(files=["Fantasy"], actions=[key])
        self.sid = gm.scope("dev", self.cfg)
        self.sync()
        fields = dict(id=key,version=1)
        values = dict(uid="123456",chapter_id="10")
        item = self.call("detail",id=key)["item"]
        self.assertEqual(item["fields"],["uid","chapter_id"])
        self.assertFalse(gm.summary(dict(item,signature="任务_主线跳转到指定章节($kid,$progress)"),self.cfg)["fields"])
        self.assertEqual(self.call("ask",message="玩家ID 123456 跳转到第10章")["params"],values)
        for bad in ["", "0", "41", "-1", "10.5", "10);"]:
            self.call("prepare",400,**fields,values=dict(values,chapter_id=bad))
        self.call("prepare",400,**fields,values={"chapter_id":"10"})
        self.user["is_admin"]=False
        self.call("prepare",403,**fields,values=values)
        self.user["is_admin"]=True
        plan=self.call("prepare",**fields,values=values)
        self.assertIn("第 10 章",plan["preview"])
        self.assertEqual(self.transport.call_count,1)
        self.call("execute",**fields,token=plan["token"])
        self.call("execute",400,**fields,token=plan["token"])
        self.assertEqual(self.transport.call_count,2)
        request=self.transport.call_args.args[1]
        self.assertEqual(request["fileName"],"Fantasy.php")
        self.assertEqual(request["className"],r"QA\Fantasy")
        self.assertEqual(request["methodCode"],r"return QA\Fantasy::任务_主线跳转到指定章节(123456, 10);")

    def test_fallback_and_intent(self):
        result = self.call("ask",environment="",message="帮我升级主堡到30级，然后给UID 123加100个道具")
        self.assertEqual(result["params"],dict(level="30",uid="123",count="100"))
        self.assertEqual([it["items"][0]["id"] for it in result["intents"]],[gm.php.BUILD,gm.php.ITEM])
        self.call("execute",403,environment="",id=gm.php.ITEM)
        self.assertFalse(self.transport.called)
        self.assertEqual(gm.intent.analyze("怎么加道具","",gm.reference(),lambda _: "bad")["mode"],"本地检索")

    @unittest.skipUnless(os.environ.get("K1_BROWSER_TEST"), "optional browser smoke")
    def test_browser(self):
        import server
        self.cfg["files"].extend(["Legend","Fantasy"])
        self.cfg["actions"].extend([gm.php.LEGENDS,gm.php.CHAPTER_JUMP])
        self.cfg["backpack"]="write"
        self.cfg["test_items"]=[[str(8000000+i),"item_"+str(i),"测试"] for i in range(55)]
        self.cfg["test_items"].append(["8900123","buff_march.25%","行军容量提升"])
        self.user.update(modules=list(server.MODULES), role="admin")
        with patch.object(server,"current",return_value=self.user), server.ThreadingHTTPServer(("127.0.0.1",0),server.Handler) as http:
            threading.Thread(target=http.serve_forever,daemon=True).start()
            try:
                subprocess.run(["node",str(ROOT/"tests/k1_gm.browser.mjs"),str(http.server_port)],check=True,timeout=60)
            finally:
                http.shutdown()


if __name__ == "__main__":
    unittest.main()
