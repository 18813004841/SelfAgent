from . import router
from .codex_images import chat_images
from package_error_analysis.pipeline import ask_task, create_task, delete_task, get_task, list_tasks, set_pause

@router.route("GET", "/api/package-error-analysis/tasks")
def list_view(ctx):
    ctx.request.send_json(200, {"ok": True, "tasks": list_tasks()})
    return True

@router.route("POST", "/api/package-error-analysis/tasks")
def create(ctx):
    text = str(ctx.body.get("input", "")).strip()
    if not text: raise ValueError("请输入 Jenkins 地址、飞书报告或日志内容")
    ctx.request.send_json(202, {"ok": True, "task": create_task(text)})
    return True

@router.route("POST", "/api/package-error-analysis/chat")
def chat(ctx):
    task_id = str(ctx.body.get("task_id", "")).strip()
    if not task_id:
        raise ValueError("缺少分析任务")
    message = str(ctx.body.get("message", "")).strip()
    images = chat_images(ctx.body)
    if images and not message:
        message = "请分析所附图片"
    ctx.request.send_json(200, {"ok": True, "task": ask_task(task_id, message, images=images)})
    return True

@router.route("POST", "/api/package-error-analysis/pause")
def pause(ctx):
    task_id = str(ctx.body.get("task_id", "")).strip()
    paused = bool(ctx.body.get("paused", True))
    if not task_id:
        raise ValueError("缺少分析任务")
    ctx.request.send_json(200, {"ok": True, "task": set_pause(task_id, paused)})
    return True

@router.route("POST", "/api/package-error-analysis/delete")
def delete(ctx):
    task_id = str(ctx.body.get("task_id", "")).strip()
    if not task_id:
        raise ValueError("缺少分析任务")
    ctx.request.send_json(200, {"ok": True, "task": delete_task(task_id)})
    return True

@router.route("GET", "/api/package-error-analysis/tasks/*")
def status(ctx):
    task_id = ctx.path.rsplit("/", 1)[-1]
    ctx.request.send_json(200, {"ok": True, "task": get_task(task_id)})
    return True
