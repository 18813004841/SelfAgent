"""K1 backpack operations and persistent, environment-scoped item catalogs."""
import base64
from contextlib import closing
import gzip
import hashlib
import io
import json
import re
import secrets
import threading
import time
import zlib

from core import storage
import k1_phpray as php


def mode(cfg):
    return cfg.get("backpack") if cfg.get("backpack") in ("read", "write") else None


def positive(value, limit=2**63-1):
    if not isinstance(value, str) or not re.fullmatch("[1-9][0-9]{0,18}", value) or int(value) > limit:
        raise ValueError("请输入有效的正整数")
    return value


_CATALOG_QUERY = r"""$version=(string)\System\GameData::getGameDataVersion();
$rows=\System\GameData::getInstance('itemlist')->getAll();
$out=[];
foreach ($rows as $row) {
    $id=$row['id'];
    $key=$id.'_name';
    $name=\System\GameData::getTranslate($key,'zh-CN');
    $out[]=[(string)$row['Internal_ID'],$id,($name && $name!==$key) ? $name : $id];
}
return base64_encode(gzencode(json_encode([$version,count($rows),$out], JSON_UNESCAPED_UNICODE)));"""
_refreshing = set()
_catalog_lock = threading.Lock()


def fetch_catalog(cfg):
    response = _manager(cfg, _CATALOG_QUERY)
    try:
        if not isinstance(response, dict) or any(response.get(k) for k in ("error","errors","exception")):
            raise ValueError
        encoded = response["return"]["value"]
        if not isinstance(encoded, str):
            raise ValueError
        compressed = base64.b64decode(encoded.strip("'"), validate=True)
        with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as stream:
            raw = stream.read(16_000_001)
        if len(raw) > 16_000_000:
            raise ValueError
        version, count, rows = json.loads(raw)
        if not isinstance(rows, list) or not rows or count != len(rows) or not isinstance(version,str) or not version:
            raise ValueError
        items = {}
        seen = set()
        for row in rows:
            if not isinstance(row, list):
                raise ValueError
            internal, item_id, name = row
            if (positive(internal) in items or not isinstance(item_id,str) or not item_id or item_id in seen
                    or not isinstance(name,str) or not name or len(name)>1024):
                raise ValueError
            seen.add(item_id)
            items[internal] = dict(internal=internal, itemId=item_id, name=name)
        return dict(version=version, updated=int(time.time()), items=items)
    except (OSError, EOFError, zlib.error, KeyError, ValueError, TypeError, RecursionError):
        raise RuntimeError("PhpRay 道具表不完整或格式异常，未更新缓存") from None


def cached_catalog(sid, *, initialize_only=False):
    with closing(storage.connect()) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS k1_item_catalog(
            scope TEXT PRIMARY KEY, version TEXT NOT NULL, updated INTEGER NOT NULL, payload TEXT NOT NULL)""")
        if initialize_only:
            return None
        row = db.execute("SELECT * FROM k1_item_catalog WHERE scope=?", (sid,)).fetchone()
        if row:
            return dict(version=row["version"], updated=row["updated"], items=json.loads(row["payload"]))


def catalog(cfg, sid, refresh=False):
    with _catalog_lock:
        snapshot = cached_catalog(sid, initialize_only=refresh)
        if snapshot:
            return snapshot
        if sid in _refreshing:
            raise RuntimeError("道具表正在刷新，请稍后再试")
        _refreshing.add(sid)
    try:
        snapshot = fetch_catalog(cfg)
        payload = json.dumps(snapshot["items"], ensure_ascii=False, separators=(",",":"))
        with closing(storage.connect()) as db, db:
            db.execute("INSERT OR REPLACE INTO k1_item_catalog VALUES(?,?,?,?)",
                       (sid, snapshot["version"], snapshot["updated"], payload))
        return snapshot
    finally:
        with _catalog_lock:
            _refreshing.discard(sid)


def selected_item(sid, internal):
    snapshot = cached_catalog(sid)
    return snapshot and snapshot["items"].get(internal)


def _manager(cfg, code):
    return php.request(cfg, dict(action="main.runTest", className=r"Manager\ItemManager",
        classCode=r"return new Manager\ItemManager();", fileName="ItemManager.php",
        methodCode=code), project="koa")


def inventory(cfg, uid):
    uid = positive(uid)
    response = _manager(cfg, "$items=$instance->getAllConsumableLoading(" + uid + ");" + """
if (!is_array($items)) return false;
$out=[];
foreach ($items as $v) {
    if ((string)$v['uid'] !== '""" + uid + """') return false;
    $id=$v['item_property_id'];
    $key=$instance->getMultiLanguageNameByInternalId($id);
    $out[]=[(string)$id,(string)$v['quantity'],$instance->getItemId($id),
            $key ? (\\System\\GameData::getTranslate($key,'zh-CN') ?: $key) : ''];
}
return base64_encode(json_encode($out));""")
    items = {}
    try:
        if not isinstance(response, dict) or any(response.get(k) for k in ("error","errors","exception")):
            raise ValueError
        payload = response["return"]["value"]
        if not isinstance(payload, str):
            raise ValueError
        data = json.loads(base64.b64decode(payload.strip("'"), validate=True))
        if not isinstance(data, list):
            raise ValueError
        for internal, count, item_id, label in data:
            if count == "0":
                continue
            if positive(internal) in items or not isinstance(item_id, (str,int)) or not item_id:
                raise ValueError
            items[internal] = dict(internal=internal, count=positive(count), itemId=str(item_id),
                                   name=label or str(item_id))
    except (KeyError, ValueError, TypeError):
        raise RuntimeError("背包数据不完整或服务返回异常，请重新读取") from None
    return items


def revision(items):
    return hashlib.sha256(json.dumps(items, sort_keys=True).encode()).hexdigest()


_plans = {}
_lock = threading.Lock()
_writing = set()


def prepare(cfg, body, owner):
    uid = positive(body.get("uid"))
    action = body.get("action")
    if action not in ("add", "subtract", "delete", "clear"):
        raise ValueError("请选择背包操作")
    items = inventory(cfg, uid)
    digest = revision(items)
    if (not items and action != "add") or digest != body.get("revision"):
        raise ValueError("背包已变化或为空，请刷新后重试")
    preview = f"{owner[1]} · 玩家 {uid} · "
    item = {}
    count = None
    if action == "clear":
        preview += f"清空整个背包，共 {len(items)} 种道具，不限于搜索结果"
    else:
        internal = positive(body.get("internal"))
        item = items.get(internal)
        if action == "add" and (not item or "itemId" in body):
            selected = selected_item(owner[2], internal)
            item_id = selected and selected["itemId"]
            if not item_id or item_id != body.get("itemId") or (item and item["itemId"] != item_id):
                raise ValueError("道具表与所选道具不一致，请重新加载")
            item = dict(item or selected,
                        count=item["count"] if item else "0", catalog=True)
        if not item:
            raise ValueError("背包中没有该道具")
        count = item["count"] if action == "delete" else positive(body.get("count"), 100000)
        if action == "add":
            php.validate(php.ITEM, dict(uid=uid, itemId=item["itemId"], count=count))
        elif int(count) > int(item["count"]):
            raise ValueError("扣减数量不能超过持有数量")
        label = {"add":"增加", "subtract":"减少", "delete":"删除全部"}[action]
        preview += f"{item['name']} ({item['itemId']} / {item['internal']})，当前 {item['count']}，{label} {count}"
    token = secrets.token_urlsafe(24)
    now = time.monotonic()
    with _lock:
        for key in list(_plans):
            if _plans[key][0] <= now:
                del _plans[key]
        _plans[token] = (now+120, owner, uid, digest, action, item, count)
    return dict(token=token, preview=preview)


def write(cfg, uid, action, item, count):
    if action == "add":
        return php.execute(cfg, php.ITEM, dict(uid=uid,itemId=item["itemId"],count=count))
    if action == "clear":
        return php.result_message(php.request(cfg, dict(action="main.runTest", className=r"QA\Kingdom",
            classCode=r"return new QA\Kingdom();", fileName="Kingdom.php",
            methodCode=f"return QA\\Kingdom::clearUserConsumable({uid});")))
    code = f"return $instance->delItems({uid}, [{item['internal']} => {count}], 'QA backpack');"
    return php.result_message(_manager(cfg, code))


def handle(op, body, cfg, owner, logger):
    if op == "bag/list":
        items = inventory(cfg, body.get("uid"))
        logger.info("k1.bag.list actor=%s count=%s",owner[0],len(items))
        return dict(items=list(items.values()), revision=revision(items))
    if mode(cfg) != "write":
        raise PermissionError("背包仅授权读取")
    if op in ("bag/catalog", "bag/refresh"):
        snapshot = catalog(cfg, owner[2], refresh=op == "bag/refresh")
        result = dict(version=snapshot["version"], updated=snapshot["updated"], count=len(snapshot["items"]))
        if op == "bag/catalog":
            result["items"] = list(snapshot["items"].values())
        else:
            logger.info("k1.bag.refresh actor=%s scope=%s count=%s",owner[0],owner[2][:10],result["count"])
        return result
    if op == "bag/prepare":
        return prepare(cfg, body, owner)
    if op != "bag/execute":
        raise ValueError("未知背包操作")
    with _lock:
        plan = _plans.pop(str(body.get("token")), None)
        if not plan or plan[1] != owner or plan[0] <= time.monotonic():
            raise ValueError("确认已失效，请重新预览")
        _, _, uid, digest, action, item, count = plan
        key = (owner[2], uid)
        if key in _writing:
            raise ValueError("该玩家背包正在更新，请稍后刷新")
        _writing.add(key)
    try:
        if revision(inventory(cfg, uid)) != digest:
            raise ValueError("背包已变化，已取消操作，请刷新")
        if item.get("catalog") and (selected_item(owner[2], item["internal"]) or {}).get("itemId") != item["itemId"]:
            raise ValueError("道具表已更新，请重新选择道具")
        logger.info("k1.bag.write.begin actor=%s action=%s scope=%s",owner[0],action,owner[2][:10])
        try:
            result = write(cfg, uid, action, item, count)
        except Exception as exc:
            logger.warning("k1.bag.write.failed actor=%s reason=%s",owner[0],type(exc).__name__)
            raise RuntimeError("操作结果未知，请刷新核对，勿重复提交") from None
        logger.info("k1.bag.write.end actor=%s action=%s",owner[0],action)
        return dict(result=result)
    finally:
        with _lock:
            _writing.discard(key)
