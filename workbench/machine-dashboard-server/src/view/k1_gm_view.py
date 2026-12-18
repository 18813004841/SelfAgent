import sys
import k1_gm
from . import router
from .logging import get_logger

logger = get_logger("k1_gm")
BASE = "/api/k1-gm/"


def ask_model(prompt):
    server = sys.modules.get("server") or sys.modules["__main__"]
    return server.PROCESS_MANAGER._entry("openai-agent").process.chat(prompt)


@router.route("GET", BASE + "options")
@router.route("POST", *(BASE + op for op in ("address", "address/delete", "sync", "list", "ask", "detail", "edit", "prepare", "execute", "bag/list", "bag/catalog", "bag/refresh", "bag/prepare", "bag/execute")))
def handle(ctx):
    req = ctx.request
    if ctx.method == "POST" and (req.headers.get("X-Workbench-Action") != "k1-gm" or not isinstance(ctx.body, dict)):
        req.send_json(400, {"ok": False, "error": "请求格式无效"})
        return True
    try:
        result = k1_gm.handle(ctx.path[len(BASE):], ctx.body, req.current_user, ask_model, logger)
        req.send_json(200, {"ok": True, **result})
    except (ValueError, PermissionError, RuntimeError) as exc:
        status = 403 if isinstance(exc, PermissionError) else 409 if isinstance(exc, RuntimeError) else 400
        req.send_json(status, {"ok": False, "error": str(exc)})
    return True
