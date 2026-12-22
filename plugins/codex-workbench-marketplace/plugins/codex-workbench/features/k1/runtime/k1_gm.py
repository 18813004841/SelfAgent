"""Environment-scoped directory snapshots and one-use operation plans."""
from contextlib import closing
from functools import lru_cache
import hashlib
import json
import secrets
import threading
import time
import re
from urllib.parse import urlsplit

from core import storage
import k1_bag as bag
import k1_intent as intent
import k1_phpray as php

_lock = threading.RLock()
_jobs = {}
_failed_syncs = set()
_plans = {}


DEFAULT_ADDRESS = "http://koa-qa.kingsgroup.cn:8092/index.php"


def normalize_address(value):
    url = value.strip() if isinstance(value, str) else ""
    try:
        if not url or len(url) > 2048 or any(ord(c) <= 32 or c in "\\?#" for c in url):
            raise ValueError
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None:
            raise ValueError
        if parts.port == 0 or parts.netloc.endswith(":"):
            raise ValueError
        return parts._replace(netloc=parts.netloc.lower()).geturl()
    except ValueError:
        raise ValueError("请输入有效的 HTTP 或 HTTPS 地址，不含账号、密码、查询参数或片段") from None


def resolve_server(value, configs):
    """Resolve a host or game API URL to its canonical saved PhpRay endpoint."""
    raw = value.strip() if isinstance(value, str) else ""
    bare = "://" not in raw
    address = normalize_address(("http://" if bare else "") + raw)
    parsed = urlsplit(address)
    host = parsed.hostname
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]*|[a-f0-9:]+", host):
        raise ValueError("无效的服务器主机名")
    endpoints = set()
    for config in configs.values():
        try:
            endpoint = normalize_address(config.get("url"))
        except ValueError:
            continue
        if endpoint == address:
            return endpoint
        parts = urlsplit(endpoint)
        if parts.hostname == host and (bare or parts.scheme == parsed.scheme):
            endpoints.add(endpoint)
    game_url = parsed.path.rstrip("/") == "/api"
    if parsed.path not in ("", "/", "/index.php") and not game_url:
        raise ValueError("请输入主机名、游戏服 /api/ 地址或 PhpRay 地址")
    if not game_url and (parsed.port or parsed.path == "/index.php"):
        return parsed._replace(path="/index.php").geturl()
    if len(endpoints) > 1:
        raise ValueError("该主机对应多个环境，请从下拉框选择完整地址")
    if endpoints:
        return endpoints.pop()
    hostname = f"[{host}]" if ":" in host else host
    return f"{parsed.scheme}://{hostname}:8092/index.php"


def address_book(user_id, url=None, *, remove=False):
    with closing(storage.connect()) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS k1_addresses(
            user_id INTEGER NOT NULL, url TEXT NOT NULL, saved INTEGER NOT NULL,
            PRIMARY KEY(user_id, url))""")
        created = deleted = False
        if remove:
            deleted = db.execute("DELETE FROM k1_addresses WHERE user_id=? AND url=?",
                                 (user_id, url)).rowcount == 1
        elif url is not None:
            stamp = time.time_ns()
            created = db.execute("INSERT OR IGNORE INTO k1_addresses VALUES(?,?,?)",
                                 (user_id, url, stamp)).rowcount == 1
            if not created:
                db.execute("UPDATE k1_addresses SET saved=? WHERE user_id=? AND url=?", (stamp, user_id, url))
        rows = db.execute("SELECT url FROM k1_addresses WHERE user_id=? ORDER BY saved DESC", (user_id,))
        return dict(addresses=[row[0] for row in rows], created=created, deleted=deleted)


def environments(user):
    configured = storage.get_settings().get("k1_gm", {})
    if not isinstance(configured, dict):
        raise ValueError("k1_gm 环境配置必须为对象")
    return {name: cfg for name, cfg in configured.items()
            if name and isinstance(cfg, dict) and
            (user["is_admin"] or (isinstance(cfg.get("readers"), list) and user["username"] in cfg["readers"]))}


def legacy_scope(name, cfg):
    identity = [name, cfg.get("url"), cfg.get("auth_env"), cfg.get("scope"), cfg.get("files", php.FILES), cfg.get("readers", [])]
    return hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()


def scope(name, cfg):
    # Only the remote identity defines a snapshot. Local permissions are checked on each request.
    if "auth_dpapi" in cfg:
        auth = ["dpapi", hashlib.sha256(cfg["auth_dpapi"].encode()).hexdigest()]
    else:
        auth = ["env", cfg.get("auth_env", "K1_PHPRAY_AUTH")]
    identity = [normalize_address(cfg.get("url")), auth, cfg.get("scope")]
    return hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()


def migrate_catalog(name, cfg):
    """Rekey a verified legacy snapshot and discard only proven redundant subsets."""
    sid = scope(name, cfg)
    old_sid = legacy_scope(name, cfg)
    files = cfg.get("files", php.FILES)
    with _lock, closing(database()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM k1_catalog WHERE scope=?", (sid,)).fetchone():
            return 0
        current = db.execute("SELECT * FROM k1_catalog WHERE scope=?", (old_sid,)).fetchone()
        if not current:
            return 0
        rows = json.loads(current["payload"])
        redundant = []
        for record in db.execute("SELECT * FROM k1_catalog WHERE scope<>? AND updated<=?",
                                 (old_sid, current["updated"])):
            subset = json.loads(record["payload"])
            stems = {item["file"] for item in subset.values()}
            previous = dict(cfg, files=[stem for stem in files if stem in stems])
            if (subset and record["scope"] == legacy_scope(name, previous)
                    and all(rows.get(key) == item for key, item in subset.items())):
                redundant.append((record["scope"],))
        db.execute("UPDATE k1_catalog SET scope=? WHERE scope=?", (sid, old_sid))
        db.executemany("DELETE FROM k1_catalog WHERE scope=?", redundant)
        return len(redundant)


def database():
    db = storage.connect()
    db.execute("""CREATE TABLE IF NOT EXISTS k1_catalog(
        scope TEXT PRIMARY KEY, version INTEGER, updated INTEGER, payload TEXT, changes TEXT)""")
    return db


@lru_cache(maxsize=12)
def index(payload):
    rows = json.loads(payload)
    groups = {}
    for key, item in rows.items():
        for tag in item["tags"]:
            groups.setdefault(tag, []).append(key)
    return dict(groups=groups, rows=rows)


def read(sid):
    with closing(database()) as db:
        row = db.execute("SELECT * FROM k1_catalog WHERE scope=?", (sid,)).fetchone()
    if not row:
        return 0, 0, index("{}"), {}
    return row["version"], row["updated"], index(row["payload"]), json.loads(row["changes"])


def save(sid, rows, stamp, report=None):
    version, _, cached, changes = read(sid)
    old = cached["rows"]
    previous_report = changes.get("files")
    if old != rows:
        version += 1
        changes = dict(added=len(rows.keys()-old.keys()), removed=len(old.keys()-rows.keys()),
                       modified=sum(old[k] != rows[k] for k in old.keys() & rows.keys()))
    if report is not None or previous_report:
        changes = dict(changes, files=report if report is not None else previous_report)
    with closing(database()) as db, db:
        db.execute("INSERT OR REPLACE INTO k1_catalog VALUES(?,?,?,?,?)",
                   (sid, version, stamp, json.dumps(rows, ensure_ascii=False, sort_keys=True), json.dumps(changes)))


def sync(sid, cfg, model, logger):
    try:
        version, updated, cached, _ = read(sid)
        old = cached["rows"]
        files = list(dict.fromkeys(cfg.get("files", php.FILES)))
        existing = {item["file"] for item in old.values()}
        missing = [stem for stem in files if stem not in existing]
        incremental = bool(cfg.get("discover_files") is not True and old and missing and 0 <= time.time() - updated < 86400
                           and sid not in _failed_syncs)
        report = {"failed": [], "empty": []} if cfg.get("discover_files") is True else {}
        fetched = php.catalog(dict(cfg, files=missing if incremental else files), report)
        if report.get("failed"):
            logger.warning("k1.sync.partial failed=%s", len(report["failed"]))
            for key, row in old.items():
                if row["file"] in report["failed"]:
                    fetched.setdefault(key, dict(row, stale=True))
        intent.classify(fetched, old, model)
        if incremental:
            rows = {k: v for k, v in old.items() if v["file"] in files}
            rows.update(fetched)
        else:
            rows = fetched
        with _lock:
            if read(sid)[0] != version:
                raise RuntimeError("目录已更新，请重新同步")
            save(sid, rows, updated if incremental else int(time.time()), report)
            _failed_syncs.discard(sid)
            _jobs[sid] = "已同步"
        logger.info("k1.sync.end count=%s", len(rows))
    except Exception as exc:
        with _lock:
            _failed_syncs.add(sid)
            _jobs[sid] = "同步失败，保留上次目录。请检查环境、认证和文件清单。"
        logger.warning("k1.sync.failed reason=%s", type(exc).__name__)


def summary(row, cfg):
    key = row["id"]
    action = php.ACTIONS.get(key)
    enabled = not php.restricted(row) and action and isinstance(cfg.get("actions"), list) and key in cfg["actions"] and row["file"] == key.split("::")[0][3:]
    if enabled:
        enabled = len(php.parameters(row["signature"])) == len(action[1])
        if key == php.CHAPTER_JUMP:
            enabled = bool(re.fullmatch(
                r"任务_主线跳转到指定章节\(\s*(?:int\s+)?\$uid\s*(?:=\s*\d+)?\s*,\s*"
                r"(?:int\s+)?\$chapter_id\s*(?:=\s*\d+)?\s*\)\s*(?::\s*mixed)?", row["signature"].strip()))
        elif key == php.LEGENDS:
            enabled = bool(re.search(r"\baddAllLegends\(\s*(?:int\s+)?\$uid\s*\)", row["signature"]))
    return dict(id=key, title=action[0] if action else key.split("::")[-1], tags=row["tags"],
                fields=action[1] if enabled else [], origin=row["origin"])


@lru_cache(maxsize=1)
def reference():
    examples = {
        php.ITEM: ("uid, itemId, itemNum", "按玩家 UID、道具 ID 和数量添加道具"),
        php.BUILD: ("uids, level", "升级主堡，可能同时升级其他建筑"),
        r"QA\Kingdom::clearUserConsumable": ("uid", "清理背包"),
        php.LEGENDS: ("uid", "添加所有英雄"),
        r"QA\Pubg::玩家_加体力": ("uid, num", "增加局内体力"),
        r"QA\Pubg::玩家_强制传送": ("uid, map_x, map_y", "传送至指定地图坐标"),
        r"QA\Pubg::房间_刷建筑": ("room_id, x, y, building_id", "在对局地图放置建筑"),
        r"QA\Pubg::玩家_修改视野": ("uid, vision", "调整沙海决胜视野"),
    }
    rows = {k: dict(id=k, file=k.split("::")[0][3:], signature=f"{k}({args})",
                    description=desc, source="源码参考") for k, (args, desc) in examples.items()}
    intent.classify(rows, {})
    return index(json.dumps(rows))


def handle(op, body, user, model, logger):
    admin = user["is_admin"]
    configs = environments(user)
    if op == "options":
        urls = {}
        for name, config in configs.items():
            try:
                urls[name] = normalize_address(config.get("url"))
            except ValueError:
                continue
        return dict(bags={k:bag.mode(v) for k,v in configs.items() if admin and bag.mode(v)},
                    environments=list(configs), categories=list(intent.TAGS), admin=admin,
                    defaultAddress=DEFAULT_ADDRESS, environmentUrls=urls,
                    addresses=address_book(user["id"])["addresses"])
    if op == "address/delete":
        url = normalize_address(body.get("url"))
        result = address_book(user["id"], url, remove=True)
        logger.info("k1.address.delete actor=%s deleted=%s", user["id"], result["deleted"])
        return result
    if op == "address":
        url = (resolve_server(body["serverAddress"], configs) if "serverAddress" in body
               else normalize_address(body.get("url")))
        result = address_book(user["id"], url)
        logger.info("k1.address.saved actor=%s created=%s", user["id"], result["created"])
        return dict(url=url, **result)
    name = body.get("environment")
    offline = name == "" and op in ("list", "detail", "ask")
    if not offline and (not isinstance(name, str) or name not in configs):
        raise PermissionError("该环境未配置或不可访问")
    cfg = {} if offline else configs[name]
    if not offline and "targetUrl" in body and body["targetUrl"] != normalize_address(cfg["url"]):
        raise PermissionError("服务器地址与当前环境不匹配，请重新选择服务器")
    sid = None if offline else scope(name, cfg)
    if op.startswith("bag/"):
        if not admin or not bag.mode(cfg):
            raise PermissionError("该环境未授权背包工具")
        return bag.handle(op, body, cfg, (user["id"], name, sid), logger)
    if op in ("sync", "edit", "prepare", "execute") and not admin:
        raise PermissionError("此操作仅限管理员")
    can_model = admin or "openai-agent" in user.get("modules", [])
    selector = model if cfg.get("tool_ai") is True and can_model else None
    if cfg.get("ai") is not True or not can_model:
        model = None
    if op == "sync":
        with _lock:
            if _jobs.get(sid) != "同步中":
                # Administrators see all aliases; retain files needed by other aliases of this scope.
                files = []
                discover_files = False
                for alias, other in configs.items():
                    try:
                        if scope(alias, other) == sid:
                            discover_files |= other.get("discover_files") is True
                            files.extend(other.get("files", php.FILES))
                    except ValueError:
                        continue
                _jobs[sid] = "同步中"
                logger.info("k1.sync.begin actor=%s", user["id"])
                job = dict(cfg, files=files, discover_files=discover_files)
                threading.Thread(target=sync, args=(sid, job, model, logger), daemon=True).start()
        return dict(status="同步中")
    version, updated, catalog, changes = (0, 0, reference(), {}) if offline else read(sid)
    all_rows = catalog["rows"]
    rows = all_rows
    if not offline and cfg.get("discover_files") is not True:
        allowed = set(cfg.get("files", php.FILES))
        rows = {k:v for k,v in all_rows.items() if v["file"] in allowed and not php.restricted(v)}
        if len(rows) != len(all_rows):
            catalog = index(json.dumps(rows, ensure_ascii=False))
    if op == "list":
        if cfg.get("discover_files") is not True:
            changes = {k:v for k,v in changes.items() if k != "files"}
        tag = body.get("tag", "")
        term = str(body.get("term", "")).lower()
        items = [] if body.get("statusOnly") is True else [summary(v, cfg) for k, v in rows.items()
                 if (not tag or tag in v["tags"]) and term in (k+" "+v["aliases"]+" "+v["description"]).lower()]
        return dict(items=items, total=len(rows), fileCount=len({v["file"] for v in rows.values()}), version=version, updated=updated, changes=changes,
                    status="源码示例，未经服务端验证" if offline else _jobs.get(sid, "已缓存" if updated else "尚未同步"))
    if op == "ask":
        result = intent.analyze(body.get("message"), body.get("context", ""), catalog, model,
                                backpack=bool(admin and bag.mode(cfg) and body.get("allowBag", True) is True),
                                active=body.get("bagActive") is True, selector=selector)
        for part in result["intents"]:
            part["items"] = [summary(rows[k], cfg) for k in part.pop("keys")]
            if not part["items"] and not part.get("bag") and not part.get("answer"):
                part["answer"] = "暂不支持该功能"
        return result
    key = body.get("id")
    if not isinstance(key, str) or key not in rows:
        raise ValueError("未找到该工具，请刷新目录")
    if op == "detail":
        item = summary(rows[key], cfg)
        reason = ""
        if offline:
            reason = "当前是源码示例。请选择已授权的 PhpRay 测试环境，并同步目录。"
        elif not admin:
            reason = "只有工作台管理员可以执行此操作。"
        elif rows[key].get("stale"):
            reason = "该文件上次刷新失败，旧缓存仅供查询。"
        elif php.restricted(rows[key]):
            reason = "继承方法或访问受限，仅供查询。"
        elif key not in php.ACTIONS:
            reason = "此方法尚未接入执行模板。"
        elif not isinstance(cfg.get("actions"), list) or key not in cfg["actions"]:
            reason = "当前环境未开放该方法，请管理员核对 actions 配置。"
        elif not item["fields"]:
            reason = "方法文件或参数与执行模板不匹配，请核对目录。"
        elif _jobs.get(sid, "已同步") != "已同步" or time.time()-updated > 86400:
            reason = "请先发送「同步目录」，同步完成后再提问。"
        return dict(item={**rows[key], **item, "readOnlyReason": reason,
                          "parameters": php.parameters(rows[key]["signature"])})
    if op == "edit":
        tags = body.get("tags")
        aliases = body.get("aliases")
        if not isinstance(tags, list) or not tags or any(not isinstance(t, str) or t not in intent.TAGS for t in tags):
            raise ValueError("请选择分类")
        if not isinstance(aliases, str) or len(aliases) > 250:
            raise ValueError("别名过长")
        with _lock:
            if _jobs.get(sid) == "同步中" or read(sid)[0] != body.get("version") or version != body["version"]:
                raise ValueError("目录已变化或正在同步，请刷新后再编辑")
            changed = dict(all_rows)
            changed[key] = dict(rows[key], tags=list(dict.fromkeys(tags)), manual=True, origin="人工", aliases=aliases)
            save(sid, changed, updated)
        return {}
    if op not in ("prepare", "execute") or not summary(rows[key], cfg)["fields"]:
        raise PermissionError("该操作未获授权")
    with _lock:
        if (_jobs.get(sid, "已同步") != "已同步" or time.time()-updated > 86400 or
                read(sid)[0] != version or version != body.get("version")):
            raise ValueError("请先同步最新目录，再重新选择操作")
        now = time.monotonic()
        for token in list(_plans):
            if _plans[token][0] < now:
                del _plans[token]
        owner = (user["id"], name, sid, key, version)
        if op == "prepare":
            values = php.validate(key, body.get("values"))
            token = secrets.token_urlsafe(24)
            _plans[token] = (now + 120, owner, values)
            if key == php.CHAPTER_JUMP:
                return dict(token=token, preview=f"{name} · {normalize_address(cfg['url'])} · "
                            f"玩家 ID {values['uid']} 的主线任务将跳转到第 {values['chapter_id']} 章")
            return dict(token=token, preview=f"{name} · {normalize_address(cfg['url'])} · {php.ACTIONS[key][0]} · " +
                        " / ".join(f"{k}={v}" for k,v in values.items()))
        plan = _plans.pop(str(body.get("token")), None)
        if not plan or plan[1] != owner:
            raise ValueError("确认已失效或使用过，请重新预览")
    logger.info("k1.execute.begin actor=%s action=%s scope=%s", user["id"], key, sid[:10])
    started = time.monotonic()
    try:
        result = php.execute(cfg, key, plan[2])
    except Exception as exc:
        reason = exc.reason if isinstance(exc, php.PhpRayError) else type(exc).__name__
        logger.warning("k1.execute.failed actor=%s action=%s scope=%s reason=%s elapsed_ms=%d",
                       user["id"], key, sid[:10], reason, round((time.monotonic()-started)*1000))
        detail = str(exc) if isinstance(exc, php.PhpRayError) else "调用 PhpRay 异常"
        raise RuntimeError(detail + "。执行结果未知，请先核对游戏状态，勿重复提交。") from None
    logger.info("k1.execute.end actor=%s action=%s elapsed_ms=%d result=%s", user["id"], key,
                round((time.monotonic()-started)*1000), result)
    return dict(result=result)
