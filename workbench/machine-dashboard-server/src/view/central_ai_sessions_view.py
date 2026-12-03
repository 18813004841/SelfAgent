from . import router
from core.repositories import CentralAiSessionRepository

repo = CentralAiSessionRepository()

@router.route("GET", "/api/central-ai/sessions")
def list_sessions(ctx):
    ctx.request.send_json(200, {"ok": True, "sessions": repo.list()})
    return True

@router.route("POST", "/api/central-ai/sessions")
def create_session(ctx):
    session_id = str(ctx.body.get("id") or "").strip()
    title = str(ctx.body.get("title") or "新的机器管理会话").strip()
    if not session_id or not title:
        raise ValueError("会话 ID 和名称不能为空")
    ctx.request.send_json(201, {"ok": True, "session": repo.create(session_id, title)})
    return True

@router.route("POST", "/api/central-ai/sessions/delete")
def delete_session(ctx):
    session_id = str(ctx.body.get("id") or "").strip()
    if not session_id:
        raise ValueError("会话 ID 不能为空")
    ctx.request.send_json(200, {"ok": True, "deleted": repo.delete(session_id)})
    return True

@router.route("POST", "/api/central-ai/sessions/*")
def update_session(ctx):
    session_id = ctx.path.rsplit("/", 1)[-1]
    if session_id == "delete":
        raise ValueError("会话不存在")
    if not repo.get(session_id):
        raise ValueError("会话不存在")
    ctx.request.send_json(200, {"ok": True, "session": repo.update(
        session_id,
        title=ctx.body.get("title"),
        state=ctx.body.get("state"),
        codex_session_id=ctx.body.get("codex_session_id"),
        messages=ctx.body.get("messages"),
    )})
    return True
