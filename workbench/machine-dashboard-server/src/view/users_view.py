"""工作台账号管理接口。"""
from core.auth import delete_user
from . import router
from .logging import get_logger

logger = get_logger("users")


@router.route("POST", "/api/users/delete")
def delete_account(ctx):
    request = ctx.request
    actor = request.current_user
    if not actor or not actor["is_admin"]:
        request.send_json(403, {"ok": False, "error": "仅管理员可删除账号"})
        return True
    if (request.command != "POST" or request.headers.get("X-Workbench-Action") != "delete-user"
            or not isinstance(ctx.body, dict) or set(ctx.body) != {"id"}):
        request.send_json(400, {"ok": False, "error": "无效的删除请求"})
        return True
    try:
        delete_user(actor["id"], ctx.body["id"])
    except PermissionError as exc:
        request.send_json(403, {"ok": False, "error": str(exc)})
    except ValueError as exc:
        request.send_json(400, {"ok": False, "error": str(exc)})
    else:
        logger.info("users.deleted actor=%s target=%s", actor["id"], ctx.body["id"])
        request.send_json(200, {"ok": True})
    return True
