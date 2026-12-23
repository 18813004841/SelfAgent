"""Project-scoped, read-only role lookup. Never return UIDs or account lists."""
import re
import secrets


def read_uid(result):
    if not isinstance(result, dict) or any(result.get(k) for k in ("error", "errors", "exception", "warning")):
        raise ValueError("PhpRay 查重失败，未确认角色状态")
    value = result.get("return")
    if isinstance(value, dict):
        if str(value.get("type", "int")).lower() not in ("int", "integer"):
            raise ValueError("PhpRay 返回类型无法核实")
        value = value.get("value")
    if type(value) not in (int, str) or not re.fullmatch(r"0|[1-9][0-9]{0,18}", str(value)):
        raise ValueError("PhpRay 未返回明确的 UID 状态")
    return int(value)


def candidate(cfg, body, php):
    grants = cfg.get("test_fpid")
    game = body.get("game")
    rule = grants.get(game) if isinstance(grants, dict) and game in ("K1", "Legion") else None
    if not isinstance(rule, dict) or rule.get("zeroMeansNoRole") is not True:
        raise PermissionError("未授权该项目查重或未确认 UID 0 表示无角色")
    lo, hi = rule.get("min"), rule.get("max")
    if type(lo) is not int or type(hi) is not int or not 1 <= lo <= hi < 10**18:
        raise ValueError("请检查已授权测试 FPID 号段")
    previous = body.get("previous")
    if previous is not None:
        if not isinstance(previous, str) or not re.fullmatch(r"[1-9][0-9]{0,17}", previous) or not lo <= int(previous) <= hi:
            raise ValueError("原候选号不在授权号段内")
        ids = [int(previous)]
    else:
        ids = secrets.SystemRandom().sample(range(lo, hi + 1), min(5, hi - lo + 1))
    name = r"QA\User"
    # Check this deployment's public method and signature before using the fixed query.
    data = php.request(cfg, {"action": "main.getClassesAndMethods", "fileName": "User.php"})
    methods = [m for cls in (data if isinstance(data, list) else [data])
               if isinstance(cls, dict) and cls.get("name") == name
               for m in cls.get("children", []) if m.get("shortName") == "fpid2Uid"]
    if (len(methods) != 1 or str(methods[0].get("accessible")) != "1" or
            [p["name"] for p in php.parameters(methods[0].get("name", ""))] != ["fpid"]):
        raise ValueError("当前 PhpRay 未提供可核实的 fpid2Uid(fpid)")
    for fpid in ids:
        result = php.request(cfg, dict(action="main.runTest", className=name, fileName="User.php",
                                       classCode=r"return new QA\User();",
                                       methodCode=rf"return QA\User::fpid2Uid({fpid});"))
        if read_uid(result) == 0:
            return {"fpid": str(fpid)}
    if previous is not None:
        raise ValueError("原候选号已有角色，停止发送草稿")
    raise ValueError("本轮候选号均已有角色，未发送任务")
