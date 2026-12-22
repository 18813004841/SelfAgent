"""PhpRay adapter. Only the server selects endpoints, files and execution templates."""
import base64
import json
import os
import re
import http.client
import urllib.error
import urllib.parse
import urllib.request

FILES = "Activity2 Alliance AllianceCity Battle BattleFormation Fantasy FantasyS7 FantasyS9 FormationSpirit Item ItemManager Kingdom Legend Pubg Rob Robot TransDragon User".split()
ITEM = r"QA\Item::addItem"
BUILD = r"QA\Kingdom::allBuildingFullLevel"
LEGENDS = r"QA\Legend::addAllLegends"
CHAPTER_JUMP = r"QA\Fantasy::任务_主线跳转到指定章节"
ACTIONS = {
    CHAPTER_JUMP: ("将指定玩家的主线任务跳转到目标章节", ["uid", "chapter_id"]),
    LEGENDS: ("添加所有英雄", ["uid"]),
    ITEM: ("添加道具", ["uid", "itemId", "count"]),
    BUILD: ("升级主堡（调用全部建筑升级，可能影响其他建筑）", ["uid", "level"]),
}


CATALOG_TIMEOUT = 8
EXECUTE_TIMEOUT = 60


class PhpRayError(RuntimeError):
    """Only expose fixed diagnostics, never request or response content."""

    def __init__(self, reason, message):
        super().__init__(message)
        self.reason = reason


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def auth_secret(env):
    if "auth_dpapi" not in env:
        return os.environ.get(env.get("auth_env", "K1_PHPRAY_AUTH"), "")
    if os.name != "nt":
        raise ValueError("此 PhpRay 凭据仅适用于 Windows")
    from core.windows_dpapi import dpapi
    try:
        payload = dpapi(base64.b64decode(env["auth_dpapi"], validate=True), decrypt=True)
        purpose, address, secret = payload.decode().split("\0", 2)
    except (TypeError, ValueError):
        raise ValueError("无法读取 PhpRay 凭据，请使用原服务器账号或重新配置") from None
    if purpose != "k1-phpray" or address != env["url"]:
        raise ValueError("PhpRay 凭据与当前地址不匹配")
    return secret


def request(env, fields, *, project="qa"):
    url = env["url"]
    parsed = urllib.parse.urlsplit(url)
    if not parsed.hostname or parsed.username or parsed.scheme not in ("https", "http"):
        raise ValueError("PhpRay 地址无效")
    if parsed.scheme == "http" and env.get("allow_http") is not True:
        raise ValueError("请配置 HTTPS 或明确允许内网 HTTP")
    secret = auth_secret(env)
    if ":" not in secret:
        raise ValueError("请在服务进程中配置 PhpRay 认证信息")
    auth = base64.b64encode(secret.encode()).decode()
    data = urllib.parse.urlencode(dict(fields, project=project)).encode()
    req = urllib.request.Request(url, data, {"Authorization": "Basic " + auth})
    timeout = EXECUTE_TIMEOUT if fields.get("action") == "main.runTest" else CATALOG_TIMEOUT
    proxy = urllib.request.ProxyHandler({}) if "auth_dpapi" in env else urllib.request.ProxyHandler()
    try:
        with urllib.request.build_opener(proxy, NoRedirect).open(req, timeout=timeout) as stream:
            raw = stream.read(4_000_001)
    except urllib.error.HTTPError as exc:
        exc.close()
        raise PhpRayError(f"http_{exc.code}", f"PhpRay 返回 HTTP {exc.code}") from None
    except (OSError, http.client.HTTPException) as exc:
        if isinstance(getattr(exc, "reason", exc), TimeoutError):
            raise PhpRayError("timeout", f"等待 PhpRay 响应超时（{timeout} 秒）") from None
        raise PhpRayError(type(exc).__name__, "与 PhpRay 通信失败") from None
    if len(raw) > 4_000_000:
        raise PhpRayError("too_large", "PhpRay 响应超过大小限制")
    if not raw.strip():
        raise PhpRayError("empty", "PhpRay 返回空响应")
    try:
        return json.loads(raw.decode("utf-8-sig"))
    except ValueError:
        raise PhpRayError("invalid_json", "PhpRay 响应不是有效的 JSON") from None


def discover(env):
    tree = request(env, {"action": "main.getFileTree"})
    if not isinstance(tree, list) or not tree:
        raise ValueError("PhpRay 文件列表为空或格式错误")
    files = []
    for entry in tree:
        name = entry.get("name") if isinstance(entry, dict) else None
        if not isinstance(name, str) or entry.get("isBranch") or not re.fullmatch(r"\w+\.php", name):
            raise ValueError("PhpRay 文件列表包含不支持的条目")
        files.append(name[:-4])
    return list(dict.fromkeys(files))


def restricted(row):
    return row.get("stale", False) or row.get("inherited", False) or not row.get("accessible", True)


def catalog(env, report=None):
    rows = {}
    full = env.get("discover_files") is True
    for stem in (discover(env) if full else env.get("files", FILES)):
        if not re.fullmatch(r"\w+", stem):
            raise ValueError("工具文件名无效")
        try:
            response = request(env, {"fileName": stem + ".php", "action": "main.getClassesAndMethods"})
        except PhpRayError as exc:
            if not full or report is None or exc.reason != "http_500":
                raise
            report["failed"].append(stem)
            continue
        if full and response == []:
            if report is not None:
                report["empty"].append(stem)
            continue
        before = len(rows)
        for cls in response if isinstance(response, list) else [response]:
            for method in cls["children"]:
                accessible = str(method.get("accessible")) == "1"
                inherited = method.get("isInherent") in (1, "1", "true")
                if not full and (not accessible or inherited):
                    continue
                key = cls["name"] + "::" + method["shortName"]
                signature = method["name"]
                if not signature or not method["shortName"]:
                    raise ValueError("方法定义不完整")
                rows[key] = dict(id=key, source="PhpRay", file=stem, signature=signature,
                                 description=str(method.get("description") or ""))
                if full:
                    rows[key].update(accessible=accessible, inherited=inherited)
        if len(rows) == before:
            raise ValueError(stem + " 未返回可用方法，保留原目录")
    if not rows:
        raise ValueError("目录为空")
    return rows


def parameters(signature):
    """Extract simple PHP parameter names and defaults for display only."""
    if "(" not in signature or ")" not in signature:
        return []
    args = signature.split("(", 1)[1].rsplit(")", 1)[0]
    return [dict(name=name, default=default.strip()) for name, default in
            re.findall(r"\$(\w+)\s*(?:=\s*([^,]*))?", args)]


def validate(key, values):
    if key not in ACTIONS or not isinstance(values, dict) or set(values) != set(ACTIONS[key][1]):
        raise ValueError("请核对操作及参数")
    for field, value in values.items():
        if not isinstance(value, str):
            raise ValueError("参数须为文本")
        if field == "chapter_id":
            if not re.fullmatch(r"[1-9][0-9]?", value) or int(value) > 40:
                raise ValueError("目标章节号必须为 1 至 40 的整数")
        elif field == "itemId":
            if not re.fullmatch("[a-zA-Z0-9_.% -]{1,96}", value):
                raise ValueError("道具 ID 格式无效，请核对道具表")
        elif not re.fullmatch("[1-9][0-9]{0,18}", value) or int(value) > {
            "uid": 2**63-1, "count": 100000, "level": 100
        }[field]:
            raise ValueError(field + " 超出允许的正整数范围")
    return values


def execute(env, key, values):
    v = validate(key, values)
    uid = v["uid"]
    if key == CHAPTER_JUMP:
        code = f"return QA\\Fantasy::任务_主线跳转到指定章节({uid}, {v['chapter_id']});"
    elif key == LEGENDS:
        code = f"$uid = {uid}; return QA\\Legend::addAllLegends($uid);"
    elif key == ITEM:
        code = f"return QA\\Item::addItem({uid}, '{v['itemId']}', {v['count']});"
    elif key == BUILD:
        code = f"return QA\\Kingdom::allBuildingFullLevel(array({uid}), {v['level']});"
    cls = key.split("::")[0]
    result = request(env, dict(action="main.runTest", className=cls, fileName=cls[3:]+".php",
                               classCode=f"return new {cls}();", methodCode=code))
    return result_message(result)


def result_message(result):
    if not isinstance(result, dict) or result.get("error") or result.get("errors") or result.get("exception"):
        return "服务端返回异常，请核实游戏状态，勿重复提交"
    value = result.get("return")
    if isinstance(value, dict):
        value = value.get("value")
    if value is True:
        return "方法返回 true，实际游戏数据仍需核对"
    if value is False:
        return "方法返回 false，请核对执行结果"
    return "已收到响应，业务结果待核实，请勿重复执行"
