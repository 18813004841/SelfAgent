"""Run server maintenance turns in the workbench repository directory."""
import os
from pathlib import Path
import threading
from uuid import UUID

from core.Log.log_helper import get_default_logger
from core.repositories import ServerCodexSessionRepository
from integrations.codex_cli import CodexCliClient, CodexCliError

ROOT = Path(__file__).resolve().parents[2]
repo = ServerCodexSessionRepository()
_guard = threading.Lock()
_active_session = None


def session_status(user_id, session_id):
    with _guard:
        session = repo.get(user_id, session_id)
        if session is None:
            return None
        messages = session["messages"]
        running = _active_session == session_id
        interrupted = bool(messages and messages[-1]["role"] == "user" and not running)
        return {
            "id": session_id,
            "title": session["title"],
            "messages": messages,
            "running": running,
            "interrupted": interrupted,
        }


def delete_session(user_id, session_id):
    with _guard:
        if repo.get(user_id, session_id) is None:
            return False
        if _active_session == session_id:
            raise RuntimeError("会话正在执行维护，请等待完成后再删除")
        return repo.delete(user_id, session_id)


def submit(user_id, session_id, message):
    global _active_session
    with _guard:
        session = repo.get(user_id, session_id)
        if session is None:
            return False
        if _active_session:
            raise RuntimeError("服务器工程正在处理另一轮维护，请稍后再试")
        messages = session["messages"]
        if messages and messages[-1]["role"] == "user":
            messages.append({"role": "error", "text": "上一轮维护已中断"})
        messages.append({"role": "user", "text": message})
        repo.save_messages(user_id, session_id, messages)
        _active_session = session_id
        try:
            threading.Thread(
                target=_run_turn, args=(user_id, session_id, session["codex_session_id"], messages),
                name="server-codex", daemon=True,
            ).start()
        except RuntimeError:
            _active_session = None
            raise
        return True


def _run_turn(user_id, session_id, codex_id, messages):
    global _active_session
    logger = get_default_logger("server_codex")
    reply = {"role": "error", "text": "Codex CLI 执行失败，请检查服务器的登录与运行配置"}
    observed_id = None
    turn_message = messages[-1]
    turn_message["progress"] = []
    accepting_events = True

    def on_event(event):
        nonlocal observed_id
        if event.get("type") != "thread.started":
            # Persist public CLI progress, not raw configuration or tool payloads.
            item = event.get("item") or {}
            kind = item.get("type")
            if kind == "agent_message":
                detail = item.get("text")
            elif kind == "command_execution":
                detail = "命令：" + str(item.get("command") or "")
                if item.get("aggregated_output"):
                    detail += "\n" + str(item["aggregated_output"])
            elif kind == "mcp_tool_call":
                detail = "工具：" + str(item.get("server") or "") + "/" + str(item.get("tool") or "")
            elif kind == "file_change":
                detail = "文件变更：" + ", ".join(str(change.get("path") or "") for change in item.get("changes", []))
            elif event.get("type") in ("turn.started", "turn.completed", "turn.failed", "error"):
                detail = {"turn.started": "开始处理", "turn.completed": "处理完成",
                          "turn.failed": "处理失败", "error": "执行异常"}[event["type"]]
            else:
                return
            if not detail:
                return
            with _guard:
                if not accepting_events:
                    return
                progress = turn_message["progress"]
                progress.append({"type": event.get("type", ""), "text": str(detail)[:1200],
                                 "status": str(item.get("status") or "")})
                del progress[:-200]
                try:
                    repo.save_messages(user_id, session_id, messages)
                except Exception as exc:
                    logger.error("server_codex.progress.save.failed id=%s type=%s", session_id, type(exc).__name__)
            return
        try:
            reported_id = str(UUID(str(event.get("thread_id"))))
        except ValueError:
            return
        observed_id = reported_id
        if codex_id is None:
            try:
                repo.bind_codex(user_id, session_id, reported_id)
            except Exception as exc:
                logger.error("server_codex.session.bind.failed id=%s type=%s", session_id, type(exc).__name__)

    try:
        logger.info("server_codex.turn.begin id=%s user=%s", session_id, user_id)
        prompt = (
            "在当前 machine-dashboard-server 工作目录内完成下列服务器维护请求。"
            "每轮的可读写范围以当前工具运行环境为准。先遵循工程开发规则，完成后说明修改和验证结果。\n\n"
            + messages[-1]["text"]
        )
        config = {
            "approval_policy": '"never"',
            "default_permissions": '":workspace"',
        }
        if os.name == "nt":
            config["windows.sandbox"] = '"unelevated"'
        result = CodexCliClient(sandbox=None).execute(
            prompt, cwd=ROOT, session_id=codex_id, on_event=on_event,
            config_overrides=config, pin_resume_cwd=True,
        )
        if not observed_id or (codex_id and observed_id != codex_id):
            raise CodexCliError("无法验证 Codex 会话")
        if codex_id is None:
            repo.bind_codex(user_id, session_id, observed_id)
        reply = {"role": "assistant", "text": result.text}
        logger.info("server_codex.turn.complete id=%s", session_id)
    except Exception as exc:
        logger.error("server_codex.turn.failed id=%s type=%s", session_id, type(exc).__name__)
    finally:
        with _guard:
            accepting_events = False
            try:
                messages.append(reply)
                repo.save_messages(user_id, session_id, messages)
            finally:
                _active_session = None
