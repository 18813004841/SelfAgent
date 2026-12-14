"""Query the same CLI as exec, without creating a conversation."""
import json
import os
import subprocess
from threading import Timer

from core import storage
from .client import CodexCliClient, CodexCliError, default_model


def _query(proc, seq, method, params):
    message = {"id": seq, "method": method, "params": params}
    proc.stdin.write(json.dumps(message) + "\n")
    proc.stdin.flush()
    for line in proc.stdout:
        reply = json.loads(line)
        if reply.get("id") == seq:
            if not isinstance(reply.get("result"), dict):
                break
            return reply["result"]
    raise CodexCliError("无法查询模型，请检查服务器 Codex CLI 版本和登录状态")


def _stop(proc):
    if proc.poll() is None:
        if os.name == "nt":
            # codex.cmd launches node and a native child that share the pipes.
            try:
                subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                               capture_output=True, timeout=3, creationflags=subprocess.CREATE_NO_WINDOW)
            except (OSError, subprocess.TimeoutExpired):
                pass
        if proc.poll() is None:
            proc.kill()


def model_list():
    command = CodexCliClient().resolve_executable()
    try:
        with subprocess.Popen([command, "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, text=True, encoding="utf-8",
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as proc:
            timer = Timer(15, _stop, args=(proc,))
            timer.start()
            try:
                _query(proc, 1, "initialize", {"clientInfo": {"name": "workbench", "version": "1"}})
                config = _query(proc, 2, "config/read", {}).get("config") or {}
                models, default, cursor = [], "", None
                seq = 3
                while True:
                    page = _query(proc, seq, "model/list", {"cursor": cursor})
                    for item in page["data"]:
                        name = item["model"]
                        if not item.get("hidden") and name and name not in models:
                            models.append(name)
                            if item.get("isDefault"):
                                default = name
                    cursor = page.get("nextCursor")
                    if not cursor:
                        break
                    seq += 1
                return models, config.get("model") or default
            finally:
                try:
                    proc.stdin.close()
                    proc.wait(timeout=1)
                except (OSError, subprocess.TimeoutExpired):
                    _stop(proc)
                finally:
                    timer.cancel()
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        raise CodexCliError("读取模型失败，请检查服务器 Codex CLI 后重试") from exc


def settings(model: str | None = None):
    models, default = model_list()
    if model is not None:
        if model and model not in models:
            raise ValueError("所选模型不可用，请刷新列表后重新选择")
        try:
            current = storage.get_settings()
            if not isinstance(current, dict):
                raise CodexCliError("服务器配置格式错误")
            current["codex_cli_model"] = model
            storage.save_settings(current)
        except (OSError, ValueError, TypeError) as exc:
            raise CodexCliError("无法保存服务器模型设置，请检查配置文件和权限") from exc
    return {"model": default_model(), "models": models, "cli_default": default}
