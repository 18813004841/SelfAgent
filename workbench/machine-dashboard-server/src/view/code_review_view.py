import subprocess
import sys
from pathlib import Path
from . import router
from core.Log.log_helper import get_view_logger, get_code_review_logger
from core.Log import LogLevel

view_logger = get_view_logger()
logger = get_code_review_logger("code_review")


def read_code_review_config(schedule_id=None):
    """读取代码检查页面的完整配置。"""
    from schedulers.code_review_scheduler import task_payload, CodeReviewScheduler
    schedule_id = schedule_id or CodeReviewScheduler.schedule_id
    view_logger.info("读取代码检查完整配置 schedule_id=%s", schedule_id)
    logger.info("读取代码检查完整配置 schedule_id=%s", schedule_id)
    from schedulers.review_notification_settings import get_webhook
    task = task_payload(schedule_id)
    task["feishu_webhook"] = get_webhook()
    task["feishu_webhook_configured"] = bool(task["feishu_webhook"])
    return task


def read_code_review_status(schedule_id=None):
    """读取代码检查执行状态和日志，供轮询使用。"""
    from schedulers.code_review_scheduler import task_status_payload, CodeReviewScheduler
    schedule_id = schedule_id or CodeReviewScheduler.schedule_id
    view_logger.debug("读取代码检查运行状态 schedule_id=%s", schedule_id)
    logger.debug("读取代码检查运行状态 schedule_id=%s", schedule_id)
    return task_status_payload(schedule_id)

def choose_review_directory(current: str) -> str:
    initial = Path(current).expanduser() if current else Path.home()
    if not initial.is_dir():
        initial = Path.home()
    if sys.platform == "darwin":
        # 在独立系统进程中打开原生窗口，避免在 HTTP 工作线程中启动 Tk。
        script = """
        on run argv
            activate
            try
                set folderPath to POSIX file (item 1 of argv)
                return POSIX path of (choose folder with prompt "选择代码检查目录" default location folderPath)
            on error number -128
                return ""
            end try
        end run
        """
        result = subprocess.run(
            ["/usr/bin/osascript", "-e", script, str(initial.resolve())],
            capture_output=True, text=True, check=True, timeout=120,
        )
        selected = result.stdout.rstrip("\n")
    else:
        import tkinter as tk
        from tkinter import filedialog
        root = tk.Tk()
        try:
            root.withdraw()
            root.attributes("-topmost", True)
            selected = filedialog.askdirectory(parent=root, title="选择代码检查目录", initialdir=str(initial))
        finally:
            root.destroy()
    return str(Path(selected).resolve()) if selected else ""


@router.route("GET", "/api/scheduler-tasks/code-review", "/api/scheduler-tasks/code-review/*")
@router.route("POST", "/api/scheduler-tasks/code-review")
@router.route("POST", "/api/scheduler-tasks/code-review/run", "/api/scheduler-tasks/code-review/stop", "/api/scheduler-tasks/code-review/config", "/api/scheduler-tasks/code-review/notification", "/api/scheduler-tasks/code-review/export", "/api/scheduler-tasks/code-review/clear-history", "/api/scheduler-tasks/code-review/choose", "/api/scheduler-tasks/code-review/open", "/api/code-review/setup")
def handle(ctx):
    """代码检查页面：读取、启动、停止、保存配置及目录操作。"""
    view_logger.log(LogLevel.DEBUG, "handling %s %s", ctx.method, ctx.path)
    logger.log(LogLevel.DEBUG, "handling %s %s", ctx.method, ctx.path)
    import os
    from pathlib import Path
    from schedulers.code_review_scheduler import CodeReviewScheduler, clear_review_history, start_task, stop_task, update_task_config, task_payload
    if ctx.method == "POST" and ctx.path == "/api/scheduler-tasks/code-review":
        # Historical read-only alias: intentionally ignore the request body.
        ctx.request.send_json(200, {"ok": True, "task": task_payload()})
    elif ctx.method == "GET":
        sid = None if ctx.path == "/api/scheduler-tasks/code-review" else ctx.path.rsplit("/", 1)[-1]
        # 带 refresh=status 时只读取运行状态和执行日志，避免轮询反复读取配置。
        if ctx.request.path.find("refresh=status") >= 0:
            ctx.request.send_json(200, {"ok": True, "task": read_code_review_status(sid)})
        else:
            ctx.request.send_json(200, {"ok": True, "task": read_code_review_config(sid)})
    elif ctx.path.endswith("/export"):
        from schedulers.code_review_scheduler import export_last_review
        data = export_last_review(str(ctx.body.get("schedule_id") or CodeReviewScheduler.schedule_id))
        ctx.request.send_response(200)
        ctx.request.send_header("Content-Type", "application/zip")
        ctx.request.send_header("Content-Disposition", 'attachment; filename="code-review-report.zip"')
        ctx.request.send_header("Content-Length", str(len(data)))
        ctx.request.end_headers()
        ctx.request.wfile.write(data)
    elif ctx.path.endswith("/notification"):
        from schedulers.review_notification_settings import save_webhook
        save_webhook(ctx.body.get("webhook"))
        ctx.request.send_json(200, {"ok": True, "configured": bool(ctx.body.get("webhook", "").strip())})
    elif ctx.path.endswith("/run"):
        task = start_task(str(ctx.body.get("project_path", "")), str(ctx.body.get("branch", "")), ctx.body.get("skill_paths", ["skills"]), bool(ctx.body.get("allow_extra_rules", False)), str(ctx.body.get("failure_threshold", "high")), str(ctx.body.get("schedule_id") or CodeReviewScheduler.schedule_id))
        ctx.request.send_json(200, {"ok": True, "task": task})
    elif ctx.path.endswith("/stop"):
        ctx.request.send_json(200, {"ok": True, "task": stop_task(str(ctx.body.get("schedule_id") or CodeReviewScheduler.schedule_id))})
    elif ctx.path.endswith("/config"):
        task = update_task_config(str(ctx.body.get("project_path", "")), str(ctx.body.get("branch", "")), ctx.body.get("skill_paths", ["skills"]), bool(ctx.body.get("allow_extra_rules", False)), str(ctx.body.get("failure_threshold", "high")), str(ctx.body.get("schedule_id") or CodeReviewScheduler.schedule_id))
        ctx.request.send_json(200, {"ok": True, "task": task})
    elif ctx.path.endswith("/clear-history"):
        cleared = clear_review_history(str(ctx.body.get("project_path", "")), str(ctx.body.get("branch", "")))
        ctx.request.send_json(200, {"ok": True, "cleared": cleared, "task": read_code_review_config(str(ctx.body.get("schedule_id") or CodeReviewScheduler.schedule_id))})
    elif ctx.path.endswith("/choose"):
        try:
            selected = choose_review_directory(str(ctx.body.get("current_path") or ""))
        except Exception as exc:
            logger.warning("code_review.choose.failed reason=%s", type(exc).__name__)
            error = "目录选择超时" if isinstance(exc, subprocess.TimeoutExpired) else "无法打开工作台服务器上的目录窗口"
            ctx.request.send_json(500, {"ok": False, "error": error + "，请重试或手动输入路径"})
        else:
            ctx.request.send_json(200, {"ok": True, "project_path": selected})
    elif ctx.path.endswith("/open"):
        target = Path(str(ctx.body.get("project_path", "")).strip()).expanduser()
        if not target.is_dir(): raise ValueError("工程目录不存在")
        os.startfile(target); ctx.request.send_json(200, {"ok": True})
    elif ctx.path == "/api/code-review/setup":
        ctx.request.send_json(200, {"ok": True, "task": update_task_config(str(ctx.body.get("project_path", "")), str(ctx.body.get("branch", "main")), ctx.body.get("skill_paths", ["skills"]), False, "high", str(ctx.body.get("schedule_id") or CodeReviewScheduler.schedule_id))})
    return True




