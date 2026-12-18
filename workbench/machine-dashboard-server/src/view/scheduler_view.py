from threading import RLock
from process_manager import ProcessStatus
from . import router
from .logging import get_logger

DEBUG_LOG_DIR = "scheduler"
logger = get_logger('scheduler', DEBUG_LOG_DIR)

_service_lock = RLock()


def running_pid(server):
    return server.PROCESS_MANAGER.running_pid("scheduler")


def stop_scheduler(server):
    with _service_lock:
        server.PROCESS_MANAGER.stop("scheduler")


def recover_failed(server):
    # 与手动启停串行。用户暂停会设置 STOPPED，只有异常退出才恢复。
    with _service_lock:
        if server.PROCESS_MANAGER.status("scheduler") is ProcessStatus.FAILED:
            logger.warning("scheduler.restarting")
            ensure_running(server)


def scheduler_status(server):
    with _service_lock:
        pid = running_pid(server)
        try:
            owner = int(server.PID_PATH.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            owner = None
        return {"ok": True, "service": "scheduler", "mode": "separate-process",
                "running": bool(pid), "pid": pid, "waiting": bool(pid and pid != owner)}


def ensure_running(server):
    with _service_lock:
        pid = running_pid(server)
        if pid:
            return pid
        server.PROCESS_MANAGER.start("scheduler")
        pid = server.PROCESS_MANAGER.running_pid("scheduler")
        if not pid:
            raise RuntimeError("调度器未能启动，请检查服务日志")
        return pid


def start_after_save(server):
    try:
        ensure_running(server)
        return ""
    except Exception:
        logger.exception("scheduler.autostart.failed")
        return "调度器启动失败，请手动启动。"


@router.route("GET", "/api/scheduler/status", "/api/scheduler-tasks", "/api/scheduler-tasks/types")
@router.route("POST", "/api/scheduler-tasks", "/api/scheduler-tasks/types")
@router.route("POST", "/api/scheduler/start", "/api/scheduler/stop", "/api/scheduler-tasks/create", "/api/scheduler-tasks/update", "/api/scheduler-tasks/delete")
def handle(ctx):
    logger.debug("handling %s %s", ctx.method, ctx.path)
    import sys
    server = sys.modules.get("server") or sys.modules["__main__"]
    from schedulers.scheduler_controller import SchedulerController
    if ctx.path == "/api/scheduler/status":
        ctx.request.send_json(200, scheduler_status(server))
    elif ctx.path == "/api/scheduler-tasks/types":
        ctx.request.send_json(200, {"ok": True, "types": SchedulerController().types()})
    elif ctx.path == "/api/scheduler-tasks":
        ctx.request.send_json(200, {"ok": True, "tasks": SchedulerController().list()})
    elif ctx.path == "/api/scheduler-tasks/create":
        sid = SchedulerController().create(str(ctx.body["scheduler_type"]), str(ctx.body.get("name") or "新任务"), ctx.body.get("param", {}), int(ctx.body.get("run_type", 1)), str(ctx.body.get("run_time", "04:00")))
        ctx.request.send_json(201, {"ok": True, "id": sid, "warning": start_after_save(server)})
    elif ctx.path == "/api/scheduler-tasks/update":
        sid = str(ctx.body["id"])
        controller = SchedulerController()
        if not controller.update(sid, run_time=ctx.body.get("run_time")):
            ctx.request.send_json(404, {"ok": False, "error": "任务不存在"})
            return True
        task = controller.get(sid)
        logger.info("scheduler.update.end schedule_id=%s next_run=%s", sid, task["next_run"])
        ctx.request.send_json(200, {"ok": True, "id": sid, "run_time": task["run_time"],
                                    "next_run": task["next_run"], "warning": start_after_save(server)})
    elif ctx.path == "/api/scheduler-tasks/delete":
        ctx.request.send_json(200, {"ok": SchedulerController().delete(str(ctx.body["id"]))})
    elif ctx.path == "/api/scheduler/start":
        ctx.request.send_json(200, {"ok": True, "pid": ensure_running(server)})
    elif ctx.path == "/api/scheduler/stop":
        stop_scheduler(server)
        ctx.request.send_json(200, {"ok": True})
    return True



