from restart_workbench import read_state, request_restart
from . import router
from .logging import get_logger

logger = get_logger("restart")
PATH = "/api/workbench/restart"


@router.route("GET", PATH)
@router.route("POST", PATH)
def handle(ctx):
    request = ctx.request
    if not request.current_user["is_admin"]:
        request.send_json(403, {"ok": False, "error": "仅管理员可重启服务器"})
    elif ctx.method == "GET":
        request.send_json(200, {"ok": True, "restart": read_state()})
    elif request.command != "POST" or request.headers.get("X-Workbench-Action") != "restart" or ctx.body != {}:
        request.send_json(400, {"ok": False, "error": "无效的重启请求"})
    else:
        try:
            request_id = request_restart()
        except RuntimeError as exc:
            request.send_json(409, {"ok": False, "error": str(exc)})
        except OSError:
            logger.exception("workbench.restart.request.failed")
            request.send_json(409, {"ok": False, "error": "无法提交重启请求，请查看服务器日志"})
        else:
            logger.info("workbench.restart.request.accepted id=%s", request_id)
            request.send_json(202, {"ok": True, "id": request_id})
    return True
