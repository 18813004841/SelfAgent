"""One private stdio session per direct PhpRay connection. No listening socket."""
import hashlib
import json
import os
from contextlib import closing
from pathlib import Path
import sys
import threading

base = Path(__file__).resolve().parent
sys.path[:0] = [str(base), str(base / "runtime")]
from core import storage
import k1_gm as gm
import k1_phpray as php


class Audit:
    def info(self, fmt, *args):
        # Only K1 event codes, never payloads, tokens or account values.
        with closing(storage.connect()) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS audit(at TEXT, event TEXT)")
            db.execute("INSERT INTO audit VALUES(datetime('now'),?)", (fmt.split()[0],))

    warning = info


audit = Audit()
user = None


def connect(body):
    global user
    if user is not None:
        raise ValueError("请先断开当前连接")
    if body.get("offline"):
        user = dict(id=0, username="", is_admin=False)
        return gm.handle("options", {}, user, None, audit)
    url = gm.normalize_address(body.get("url"))
    username, password = body.get("username"), body.get("password")
    if not username or not password or ":" in username or any(c in username+password for c in "\n\r\0"):
        raise ValueError("请填写有效的 PhpRay 账号和密码")
    if url.startswith("http:") and body.get("allowHttp") is not True:
        raise ValueError("HTTP 会明文传输凭据，请使用 HTTPS 或明确确认可信内网 HTTP")
    identity = hashlib.sha256((url + "\0" + username).encode()).hexdigest()
    cfg = dict(url=url, allow_http=body.get("allowHttp") is True, discover_files=True,
               readers=[username], actions=[], scope=identity, auth_env="K1_SESSION_AUTH")
    # Permissions come from deployment policy, never from the chat or a request body.
    policy = os.getenv("SELFAGENT_K1_POLICY")
    if policy:
        try:
            entries = json.loads(Path(policy).read_text(encoding="utf-8-sig"))
            matches = [entry for entry in entries if entry["url"] == url and entry["username"] == username]
            if len(matches) != 1:
                raise PermissionError("当前账号和地址未获授权")
            grant = matches[0]
            if not isinstance(grant.get("actions", []), list):
                raise TypeError()
            cfg.update(actions=[k for k in php.ACTIONS if k in grant.get("actions", [])],
                       backpack=grant.get("backpack"), test_fpid=grant.get("testFpid"))
        except PermissionError:
            raise PermissionError("当前账号和地址未获授权，或授权配置不可读") from None
        except (KeyError, TypeError, ValueError, OSError) as exc:
            raise ValueError("请检查 PhpRay 授权配置文件和账号范围") from exc
    os.environ["K1_SESSION_AUTH"] = username + ":" + password
    php.discover(cfg)
    storage.settings["k1_gm"] = {"PhpRay": cfg}
    user = dict(id=int(identity[:15], 16), username=username,
                is_admin=bool(cfg["actions"] or cfg.get("backpack") in ("read", "write")))
    result = gm.handle("options", {}, user, None, audit)
    result["actions"] = cfg["actions"]
    return result


def dispatch(op, body):
    if op == "connect":
        return connect(body)
    if user is None:
        raise PermissionError("请先连接 PhpRay")
    if op == "game/fpid":
        cfg = gm.environments(user).get(body.get("environment"))
        if not cfg or cfg["url"] != body.get("targetUrl"):
            raise PermissionError("请核对查重服务器")
        from game_fpid import candidate
        return candidate(cfg, body, php)
    if op == "sync" and not user["is_admin"]:
        # Permit refreshing the user's own read-only cache, without granting execution.
        cfg = gm.environments(user).get(body.get("environment"))
        if not cfg or cfg["url"] != body.get("targetUrl"):
            raise PermissionError("请核对 PhpRay 环境")
        sid = gm.scope("PhpRay", cfg)
        with gm._lock:
            if gm._jobs.get(sid) != "同步中":
                gm._jobs[sid] = "同步中"
                threading.Thread(target=gm.sync, args=(sid, cfg, None, audit), daemon=True).start()
        return dict(status="同步中")
    result = gm.handle(op, body, user, None, audit)
    if op == "detail" and not user["is_admin"] and body.get("environment"):
        result["item"]["readOnlyReason"] = "此 PhpRay 连接仅允许查询目录"
    return result


for line in sys.stdin:
    request = json.loads(line)
    try:
        reply = dict(result=dispatch(request["op"], request["body"]))
    except (ValueError, PermissionError, php.PhpRayError) as error:
        reply = dict(error=str(error)[:300])
    except Exception:
        reply = dict(error="K1 GM 处理失败，请检查环境、目录和返回格式")
    print(json.dumps(dict(id=request["id"], **reply), ensure_ascii=False), flush=True)
    del request, reply, line
