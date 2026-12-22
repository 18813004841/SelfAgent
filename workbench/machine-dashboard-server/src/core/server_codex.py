"""Run server maintenance turns in the workbench repository directory."""
import json
import os
from pathlib import Path
import threading
from uuid import UUID

from core.Log.log_helper import get_default_logger
from core.repositories import ServerCodexSessionRepository
from integrations.codex_cli import CHAT_CARD_GUIDE, CodexCliClient, CodexCliError
from integrations.codex_cli.client import attachment_label

ROOT = Path(__file__).resolve().parents[2]
repo = ServerCodexSessionRepository()
_guard = threading.Lock()
_active_sessions = set()


def session_status(user_id, session_id):
    with _guard:
        session = repo.get(user_id, session_id)
        if session is None:
            return None
        messages = session["messages"]
        running = session_id in _active_sessions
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
        if session_id in _active_sessions:
            raise RuntimeError("会话正在执行维护，请等待完成后再删除")
        return repo.delete(user_id, session_id)


def submit(user_id, session_id, message, images=(), files=()):
    with _guard:
        session = repo.get(user_id, session_id)
        if session is None:
            return False
        if session_id in _active_sessions:
            raise RuntimeError("当前会话正在处理消息，请等待完成后再发送")
        messages = session["messages"]
        if messages and messages[-1]["role"] == "user":
            messages.append({"role": "error", "text": "上一轮维护已中断"})
        messages.append({"role": "user", "text": attachment_label(message, images, files)})
        repo.save_messages(user_id, session_id, messages)
        _active_sessions.add(session_id)
        try:
            threading.Thread(
                target=_run_turn, args=(user_id, session_id, session["codex_session_id"], messages, images, files),
                name="server-codex", daemon=True,
            ).start()
        except RuntimeError:
            _active_sessions.discard(session_id)
            raise
        return True


def _model_unavailable(event):
    if not isinstance(event, dict) or event.get("type") not in ("error", "turn.failed"):
        return False
    error = event.get("error", event)
    if not isinstance(error, dict):
        return False
    # CLI exec can wrap the provider's JSON error in a message string.
    if "code" not in error and "subreason" not in error:
        try:
            payload = json.loads(error.get("message", ""))
        except (TypeError, ValueError):
            return False
        error = payload.get("error") if isinstance(payload, dict) else None
    return isinstance(error, dict) and (
        error.get("code") == "model_not_found" or error.get("subreason") == "model_not_in_accessible_catalog"
    )


def _run_turn(user_id, session_id, codex_id, messages, images=(), files=()):
    logger = get_default_logger("server_codex")
    reply = {"role": "error", "text": "Codex CLI 执行失败，请检查服务器的登录与运行配置"}
    if images:
        reply["text"] = "Codex CLI 图文请求失败，请检查图片格式、数量和当前模型的图片支持，或查看服务器配置"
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
            "维护会话保存在工作台服务端，所有有权限的用户都能看到。需要操作打包机时，从当前工作台进程访问中央服务器，再由中央服务器把任务发给目标机器。中央服务器地址以工作台配置为准，默认是 http://10.0.27.95:18765。连接中央服务器失败时，说明是当前执行环境到中央服务器失败，不要把它说成目标机器执行失败。先遵循工程开发规则，完成后说明修改和验证结果。\n\n"
            + CHAT_CARD_GUIDE + messages[-1]["text"]
        )
        config = {
            "approval_policy": '"never"',
            "default_permissions": '"maintenance_network"',
            "permissions.maintenance_network.extends": '":workspace"',
            "permissions.maintenance_network.network.enabled": "true",
        }
        if os.name == "nt":
            config["windows.sandbox"] = '"unelevated"'
        result = CodexCliClient(sandbox=None).execute(
            prompt, cwd=ROOT, images=images, files=files, session_id=codex_id, on_event=on_event,
            config_overrides=config, pin_resume_cwd=True,
        )
        if not observed_id or (codex_id and observed_id != codex_id):
            raise CodexCliError("无法验证 Codex 会话")
        if codex_id is None:
            repo.bind_codex(user_id, session_id, observed_id)
        reply = {"role": "assistant", "text": result.text}
        logger.info("server_codex.turn.complete id=%s", session_id)
    except Exception as exc:
        reason = "execution_failed"
        if isinstance(exc, CodexCliError) and any(_model_unavailable(e) for e in getattr(exc, "events", ())):
            reason = "model_unavailable"
            reply["text"] = "服务器的 Codex CLI 无法使用当前模型。请在「服务器设置」中选择可用模型并保存，再发送消息。"
        logger.error("server_codex.turn.failed id=%s type=%s reason=%s", session_id, type(exc).__name__, reason)
    finally:
        with _guard:
            accepting_events = False
            try:
                messages.append(reply)
                repo.save_messages(user_id, session_id, messages)
            finally:
                _active_sessions.discard(session_id)
