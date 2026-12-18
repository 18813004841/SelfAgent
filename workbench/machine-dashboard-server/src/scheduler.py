import time
import sys
from threading import Event, Thread
from contextlib import ExitStack
from core.process_lock import process_lock
import os
from datetime import datetime
# The scheduler is a separate process and cannot rely on server.py having
# initialized the shared log-session timestamp.
os.environ.setdefault("LOCAL_WORKBENCH_START_TIMESTAMP", datetime.now().strftime("%Y%m%d_%H%M%S_%f"))
from concurrent.futures import ThreadPoolExecutor
_POOL = ThreadPoolExecutor(max_workers=3)
_PENDING = {}
_STOP = Event()
from schedulers.base import SchedulerBase
from core.storage import decode_schedule, PID_PATH
from core.repositories import ScheduleRepository
from core.Log import AppLogger
from schedulers.code_review_scheduler import CodeReviewScheduler, sync_schedule
from schedulers.scheduler_controller import SchedulerController

logger = AppLogger("machine-dashboard.scheduler", "schedulers")
SCHEDULES = ScheduleRepository()

CONTROLLER = SchedulerController()


def next_run_at(schedule: dict, now: float) -> float | None:
    """按 run_type 计算下一次时间；执行一次的任务返回 None。"""
    run_type = int(schedule.get("run_type") or (1 if schedule.get("schedule_type") == "daily" else 2))
    if run_type == 2:
        return None
    return SchedulerBase.next_time(schedule.get("run_time") or schedule["schedule_expr"], now)


def execute_schedule(schedule_id):
    """根据任务的 scheduler_type 分发给对应执行器。"""
    task = CONTROLLER.get(schedule_id)
    if not task:
        logger.error("找不到任务配置 schedule_id=%s", schedule_id)
        raise KeyError(schedule_id)
    scheduler = CONTROLLER.schedulers.get(task.get("scheduler_type"))
    if not scheduler:
        raise KeyError(f"未注册调度器: {task.get('scheduler_type')}")
    logger.info("任务到期，开始执行 schedule_id=%s scheduler_type=%s run_time=%s", schedule_id, task.get("scheduler_type"), task.get("run_time"))
    scheduler.set_param(task.get("param") or {})
    return scheduler.run_scheduled(schedule_id)


def run_due(schedule_id):
    # 在线程真正获得执行名额后复查，排队期间用户可能已经改时或删除。
    task = decode_schedule(SCHEDULES.get(schedule_id))
    now = time.time()
    if _STOP.is_set() or not task or not task["enabled"] or (task["next_run"] or 0) > now:
        return
    nxt = next_run_at(task, now)
    if not SCHEDULES.advance_due(schedule_id, task["next_run"], nxt):
        return
    # 未配置的每日检查没有可执行的工程，保留下一日计划，避免每分钟重试和通知。
    if (nxt is not None and task["scheduler_type"] == CodeReviewScheduler.scheduler_type
            and not str(task["param"].get("project_path") or "").strip()):
        logger.warning("scheduler.review.missing_project schedule_id=%s", schedule_id)
        return
    try:
        execute_schedule(schedule_id)
    except Exception:
        SCHEDULES.retry_if_unchanged(schedule_id, nxt, time.time() + 60)
        raise


def poll_due():
    for sid, future in list(_PENDING.items()):
        if future.done():
            del _PENDING[sid]
            try:
                future.result()
            except Exception as exc:
                logger.exception("scheduler.execute.failed schedule_id=%s", sid)
                from intelligent_maintenance.incidents import report_exception
                report_exception("scheduler", exc)
    for sid in SCHEDULES.due_ids(time.time()):
        if _STOP.is_set():
            break
        if sid not in _PENDING:
            _PENDING[sid] = _POOL.submit(run_due, sid)


def due_loop(interval=5):
    logger.info("调度循环启动 interval=%s秒", interval)
    while not _STOP.is_set():
        try:
            poll_due()
        except Exception:
            logger.exception("scheduler.poll.failed")
        _STOP.wait(interval)


def watch_server():
    try:
        os.read(0, 1)
    finally:
        _STOP.set()


def serve():
    PID_PATH.write_text(str(os.getpid()), encoding='utf-8')
    # 记录启动进程，便于确认后台调度器实例。
    logger.info("调度器已启动 script=%s pid=%s pid_file=%s", __file__, os.getpid(), PID_PATH)
    try:
        # 调度器启动时先把内置任务同步到 schedules 表，确保轮询可以找到待执行任务。
        config = sync_schedule()
        logger.info("内置任务已同步 schedule_id=%s run_at=%s", CodeReviewScheduler.schedule_id, config.get("run_at"))
        due_loop()
    except KeyboardInterrupt:
        logger.info("调度器收到停止信号，准备退出")
    except Exception:
        logger.exception("调度器发生未处理异常并退出")
        raise
    finally:
        _STOP.set()
        logger.info("scheduler.draining pending=%s", len(_PENDING))
        _POOL.shutdown(wait=True, cancel_futures=True)
        PID_PATH.unlink(missing_ok=True)
        logger.info("调度器已退出")



def main(managed):
    if managed:
        Thread(target=watch_server, daemon=True, name="scheduler-parent").start()
    with ExitStack() as stack:
        waiting = False
        while not _STOP.is_set():
            try:
                stack.enter_context(process_lock(PID_PATH.with_suffix(".lock")))
            except BlockingIOError:
                if not waiting:
                    logger.info("scheduler.lock.busy managed=%s", managed)
                    waiting = True
                if not managed:
                    return
                _STOP.wait(1)
            else:
                if not _STOP.is_set():
                    serve()
                return


if __name__ == "__main__":
    main("--managed" in sys.argv)
