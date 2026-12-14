"""HTTP adapter for the server maintenance conversation workspace."""
from core import server_codex
from integrations.codex_cli import models, CodexCliError
from . import router
from .codex_images import chat_images
from .logging import get_logger

logger = get_logger("server_codex")
SESSIONS = "/api/server-maintenance/codex/sessions"


SETTINGS = "/api/server-maintenance/codex/settings"


@router.route("GET", SETTINGS)
@router.route("POST", SETTINGS)
def model_settings(ctx):
    request = ctx.request
    saving = ctx.method == "POST"
    if saving and (request.command != "POST" or request.headers.get("X-Workbench-Action") != "server-codex"):
        request.send_json(400, {"ok": False, "error": "无效的维护请求"})
        return True
    if saving and (not isinstance(ctx.body, dict) or set(ctx.body) != {"model"}
                   or not isinstance(ctx.body["model"], str)):
        request.send_json(400, {"ok": False, "error": "请提交有效的模型名称"})
        return True
    try:
        data = models.settings(ctx.body["model"] if saving else None)
        if saving:
            logger.info("server_codex.settings.saved user=%s model=%s", request.current_user["id"], data["model"] or "auto")
        request.send_json(200, {"ok": True, **data})
    except CodexCliError as exc:
        logger.warning("server_codex.settings.failed error=%s", exc)
        request.send_json(503, {"ok": False, "error": str(exc)})
    except ValueError as exc:
        logger.warning("server_codex.settings.invalid type=%s", type(exc).__name__)
        request.send_json(400, {"ok": False, "error": str(exc)})
    return True


@router.route("GET", SESSIONS, SESSIONS + "/*")
@router.route("POST", SESSIONS, SESSIONS + "/*")
def handle(ctx):
    request = ctx.request
    user_id = request.current_user["id"]
    is_collection = ctx.path == SESSIONS
    session_id = ctx.path.removeprefix(SESSIONS + "/")
    if ctx.method == "GET":
        if is_collection:
            request.send_json(200, {"ok": True, "sessions": server_codex.repo.list(user_id)})
        else:
            session = server_codex.session_status(user_id, session_id)
            if session is None:
                request.send_json(404, {"ok": False, "error": "维护会话不存在"})
            else:
                request.send_json(200, {"ok": True, "session": session})
    elif request.command != "POST" or request.headers.get("X-Workbench-Action") != "server-codex":
        request.send_json(400, {"ok": False, "error": "无效的维护请求"})
    elif is_collection:
        title = text_field(ctx.body, "title", 100)
        created = server_codex.repo.create(user_id, title)
        request.send_json(201, {"ok": True, "id": created})
    else:
        if session_id.endswith("/delete"):
            if ctx.body != {}:
                raise ValueError("删除会话不接受额外参数")
            target = session_id.removesuffix("/delete")
            logger.info("server_codex.session.delete.begin id=%s user=%s", target, user_id)
            found = server_codex.delete_session(user_id, target)
            logger.info("server_codex.session.delete.end id=%s found=%s", target, found)
            if found:
                request.send_json(200, {"ok": True})
        elif session_id.endswith("/rename"):
            title = text_field(ctx.body, "title", 100)
            found = server_codex.repo.rename(user_id, session_id.removesuffix("/rename"), title)
            if found:
                request.send_json(200, {"ok": True, "title": title})
        else:
            images = chat_images(ctx.body)
            fields = {k: v for k, v in ctx.body.items() if k != "images"}
            if images and fields.get("message", "") == "":
                fields["message"] = "请分析所附图片"
            message = text_field(fields, "message", 32000)
            found = server_codex.submit(user_id, session_id, message, images)
            if found:
                request.send_json(202, {"ok": True})
        if not found:
            request.send_json(404, {"ok": False, "error": "维护会话不存在"})
    return True


def text_field(body, name, limit):
    value = body.get(name) if isinstance(body, dict) and set(body) == {name} else None
    if not isinstance(value, str) or not 0 < len(value.strip()) <= limit:
        raise ValueError(f"{name} 需要填写，长度不能超过 {limit} 个字符")
    return value.strip()
