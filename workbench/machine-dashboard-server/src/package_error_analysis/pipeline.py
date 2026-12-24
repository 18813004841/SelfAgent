from __future__ import annotations

import json, os, re, sys, threading, time
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
from pathlib import Path
from typing import Any, TypedDict
from core.Log.log_helper import get_view_logger

logger = get_view_logger("package_error_analysis")
_lock = threading.RLock()

def _store():
    from core.sqlite_db import SqliteDB
    return SqliteDB()

def _save(task: dict[str, Any]) -> None:
    data = {"status": task.get("status", "queued"), "input_text": task.get("input_text", ""), "events_json": json.dumps(task.get("events", []), ensure_ascii=False), "result_json": json.dumps(task.get("result") or {}, ensure_ascii=False), "error": task.get("error", ""), "codex_session_id": task.get("codex_session_id", ""), "chat_json": json.dumps(task.get("chat") or [], ensure_ascii=False), "log_path": task.get("log_path", ""), "chat_running": 1 if task.get("chat_running") else 0, "pause_requested": 1 if task.get("pause_requested") else 0, "updated_at": time.strftime("%Y-%m-%d %H:%M:%S")}
    with _store() as db:
        if db.get("package_error_analyses", "id", task["id"]):
            db.update("package_error_analyses", data, "id=?", (task["id"],))
        else:
            db.insert("package_error_analyses", {"id": task["id"], **data})

def _load(task_id: str) -> dict[str, Any]:
    with _store() as db: row = db.get("package_error_analyses", "id", task_id)
    if not row: raise KeyError(task_id)
    row["events"] = json.loads(row.pop("events_json") or "[]")
    row["result"] = json.loads(row.pop("result_json") or "{}")
    row["chat"] = json.loads(row.pop("chat_json", None) or "[]")
    row["chat_running"] = bool(row.get("chat_running"))
    row["pause_requested"] = bool(row.get("pause_requested"))
    row["input"] = json.loads(row.get("input_text") or "{}") if str(row.get("input_text", "")).startswith("{") else row.get("input_text")
    return row

def _event(task, message, status="running", data=None):
    item = {"time": time.strftime("%H:%M:%S"), "message": message, "status": status}
    if data: item["data"] = data
    task["events"].append(item)
    task["updated_at"] = time.time()
    _save(task)

def _json_request(url, token="", method="GET", payload=None, extra_headers=None):
    headers = {"Content-Type": "application/json"}
    if token: headers["Authorization"] = f"Bearer {token}"
    if extra_headers: headers.update(extra_headers)
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    return json.loads(urlopen(Request(url, data=data, method=method, headers=headers), timeout=10).read())

def resolve_jenkins(info: dict[str, Any]) -> dict[str, Any]:
    """Read Jenkins build parameters when credentials are configured; never log credentials."""
    url = info.get("jenkins_url")
    if not url:
        return {}
    from core import jenkins_account, jenkins_cards
    query = '/api/json?tree=number,actions[parameters[name,value]],builtOn'
    if jenkins_account.configured():
        base, job, number = jenkins_cards.target(url)
        if not number:
            return {}
        response = jenkins_cards.exchange(base, job + number + query)
    elif os.environ.get("JENKINS_USERNAME") and os.environ.get("JENKINS_API_TOKEN"):
        import base64
        auth = base64.b64encode(f"{os.environ['JENKINS_USERNAME']}:{os.environ['JENKINS_API_TOKEN']}".encode()).decode()
        response = _json_request(url.rstrip("/") + query, extra_headers={"Authorization": f"Basic {auth}"})
    else:
        return {}
    params = {}
    for action in response.get("actions", []):
        for item in action.get("parameters", []) or []:
            if item.get("name") and item.get("value") is not None: params[str(item["name"])] = str(item["value"])
    version = params.get("Version") or params.get("VERSION") or info.get("version")
    number = str(response.get("number") or info.get("build_number") or "")
    return {
        "version": version,
        "build_number": number,
        "bundle": info.get("bundle") or (f"{version}.{number}" if version and number else ""),
        "platform": params.get("platform") or params.get("Platform"),
        "branch": params.get("branch") or params.get("Branch"),
        "target_ip": params.get("target_ip"),
        "worktree_path": params.get("worktree_path"),
        "built_on": response.get("builtOn"),
    }

def parse_input(text: str) -> dict[str, Any]:
    result: dict[str, Any] = {"raw": text}
    url = re.search(r"https?://[^\s]+", text)
    if url: result["jenkins_url"] = url.group(0).rstrip("\\)]},.;")
    field_aliases = {
        "target_ip": ("target_ip", "Jenkins IP", "JenkinsIP"),
        "worktree_path": ("worktree_path", "WorkTreePath", "Work Tree Path"),
    }
    for field, aliases in field_aliases.items():
        label = "(?:" + "|".join(re.escape(alias) for alias in aliases) + ")"
        # Values in pasted reports are line-oriented; use MULTILINE so the
        # end-of-line anchor does not require the end of the whole report.
        m = re.search(rf'{label}\s*[:=]\s*(?:"([^"\r\n]+)"|([^\r\n]+?)(?=\s+[A-Za-z][\w ]*\s*[:=]|\s*$))', text, re.I | re.M)
        if m: result[field] = (m.group(1) or m.group(2)).strip()
    if result.get("target_ip") and not re.fullmatch(r"\d{1,3}(?:\.\d{1,3}){3}", result["target_ip"]):
        result.pop("target_ip")
    if result.get("worktree_path") and not re.search(r"[/\\]", result["worktree_path"]):
        result.pop("worktree_path")
    for key in ("version", "bundle", "Version", "BundleVersion"):
        m = re.search(rf"(?:{key})\s*[:=]\s*([\w.\-]+)", text, re.I)
        if m: result["bundle" if key.lower().startswith("bundle") else "version"] = m.group(1)
    report = re.search(r"报告(?:信息)?\s*[:：]\s*(?P<platform>[A-Za-z][\w-]*)\s+(?P<stream>\w+)\s+(?P<bundle>\d+(?:\.\d+)+)(?:\s+(?P<branch>[^\s\r\n]+))?", text, re.I)
    if report:
        result["platform"] = report.group("platform")
        # The title is: platform / release stream / bundle / branch.
        # ``Master`` is the release stream; the path branch follows the bundle.
        if report.group("branch"):
            result["branch"] = report.group("branch")
        result["bundle"] = report.group("bundle")
    m = re.search(r"(?:Build|构建号)\s*[:#]?\s*(\d+)", text, re.I)
    if m: result["build_number"] = m.group(1)
    m = re.search(r"(?:平台|platform)\s*[:=]\s*([\w-]+)", text, re.I)
    if m: result["platform"] = m.group(1)
    m = re.search(r"(?:分支|branch)\s*[:=]\s*([^\s\\]+)", text, re.I)
    if m: result["branch"] = m.group(1).strip('"')
    if "bundle" not in result and result.get("version") and result.get("build_number"):
        result["bundle"] = f"{result['version']}.{result['build_number']}"
    return result

def _safe_log_path(root: Path, candidate: Path, diagnostics: list[str] | None = None) -> Path | None:
    reason = ""
    try:
        root = root.expanduser().resolve()
        path = candidate.expanduser().resolve(strict=True)
        if root != path and root not in path.parents:
            reason = "路径超出归档根目录，已拒绝读取"
        elif not path.is_file():
            reason = "不是普通文件"
        else:
            return path
    except FileNotFoundError:
        reason = "文件或上级目录不存在（请检查归档盘挂载和构建路径）"
    except PermissionError:
        reason = "访问被拒绝（请检查服务运行账号的权限）"
    except (OSError, ValueError, RuntimeError) as exc:
        reason = f"路径检查失败：{type(exc).__name__}，系统错误码 {getattr(exc, 'winerror', None) or getattr(exc, 'errno', None)}"
    if diagnostics is not None:
        diagnostics.append(f"{candidate.absolute()}：{reason}")
    return None

def _find_mounted_log(info: dict[str, Any]) -> tuple[Path | None, str]:
    bundle = info.get("bundle", "")
    branch = info.get("branch", "master")
    platform = info.get("platform", "Android")
    if not bundle or not re.fullmatch(r"[\w.\-]+", bundle):
        return None, "mounted:missing-bundle；缺少有效 BundleVersion，无法生成归档日志文件名"
    names = [f"{bundle}.unity.log", f"{bundle}.Global.unity.log"]
    diagnostics = []
    windows_root = "Z:/KoA" if os.name == "nt" else "/z/KoA"
    for root_text in (os.environ.get("BUILD_PACKAGE_MAC_ROOT", "/Volumes/kg-hd/KoA"), os.environ.get("BUILD_PACKAGE_WINDOWS_ROOT", windows_root)):
        root = Path(root_text)
        for name in names:
            candidate = root / platform / "Master" / branch / name
            safe = _safe_log_path(root, candidate, diagnostics)
            if safe: return safe, f"mounted:{safe}"
    return None, "mounted:not-found；归档候选路径检查结果：\n" + "\n".join(diagnostics)

def _analyse_log(log: str, info: dict[str, Any]) -> dict[str, Any]:
    lines = log.splitlines()
    warnings = [line.strip() for line in lines if re.search(r"\bwarning\s+CS\d+", line, re.I)]
    joined = "\n".join(lines)
    # Unity's outer BuildStep and the inner compiler failure are often
    # reported separately; retain both so the result distinguishes the step
    # that failed from the cause that stopped it.
    build_step = None
    step_match = re.search(r"(?:Running|运行)\s+Build\s*Step\s*['\"]([^'\"]+)['\"]|BuildStep\s*[:=]\s*([\w.]+)", joined, re.I)
    if step_match:
        build_step = step_match.group(1) or step_match.group(2)
    patterns = [
        ("SDK模块", r"BuildFolder[\\/]BuildTemporary|SDK|toolchain"),
        ("C#编译", r"error CS\d+|\.cs\(\d+,\d+\)"),
        ("Gradle", r"Gradle|Execution failed for task|manifest merger"),
        ("IL2CPP", r"IL2CPP|il2cpp"),
        ("签名", r"\bsigning\b|\bkeystore\b|\bapksigner\b|\bcodesign\b"),
        ("Xcode", r"Xcode|xcodebuild"),
    ]
    hits = []
    failure_signal = re.compile(r"\berror\b|\bfailed\b|\bfailure\b|\bexception\b|error CS\d+", re.I)
    for i, line in enumerate(lines):
        if not failure_signal.search(line):
            continue
        for step, pattern in patterns:
            if re.search(pattern, line, re.I):
                hits.append((i, step, line.strip()))
                break
    result_base = {"build_step": build_step or "未识别", "machine_ip": info.get("target_ip", ""), "worktree_path": info.get("worktree_path", "")}
    # Prefer the final BuildStep failure block. Earlier shader/toolchain
    # diagnostics may be warnings or unrelated compilation noise; the tail
    # block is the one that caused the build manager to stop.
    failure_markers = [i for i, line in enumerate(lines) if "Error Happened While Running Build Step" in line or "Do Build Failed" in line]
    if failure_markers:
        end = failure_markers[-1]
        marker_match = re.search(r"Error Happened While Running Build Step\s*['\"]([^'\"]+)", lines[end])
        if marker_match:
            result_base["build_step"] = marker_match.group(1)
        window_start = max(0, end - 250)
        scoped = [(i, line) for i, line in enumerate(lines[window_start:end + 1], window_start)]
        scoped_hits = []
        for i, line in scoped:
            if not failure_signal.search(line):
                continue
            for candidate_step, pattern in patterns:
                if re.search(pattern, line, re.I):
                    scoped_hits.append((i, candidate_step, line.strip()))
                    break
        if scoped_hits:
            hits = scoped_hits
    if not hits:
        return {**result_base, "failure_reason": "日志中未找到可确认的底层失败信号", "failed_step": build_step or "未识别", "cause_category": "未识别", "warnings": warnings[:50], "evidence": lines[-20:], "key_logs": lines[-20:], "requires_project": False, "repair_suggestion": "补充完整 Unity 构建日志，尤其是失败 BuildStep 前后的异常和错误行。"}
    index, step, line = hits[0]
    evidence = [x.strip() for x in lines[max(0, index-3): min(len(lines), index+17)] if x.strip()][:20]
    root_cause = line
    cs_errors = [x.strip() for x in lines if re.search(r"error CS\d+|does not exist in the current context|could not be found", x, re.I)]
    if cs_errors:
        root_cause = cs_errors[0]
    suggestions = {
        "C#编译": "检查缺失类型/命名空间所属脚本是否存在、是否被平台条件编译排除，以及 asmdef 引用和分支同步；修复编译错误后重新执行该 BuildStep。",
        "SDK模块": "在目标打包机核对 SDK、工具链和 BuildTemporary 目录权限/内容，并确认工程处于正确打包分支。",
        "Gradle": "检查 Gradle 任务首个失败行、依赖版本、Manifest 合并冲突及 JDK/Android SDK 配置。",
        "IL2CPP": "检查 IL2CPP 首个编译错误、Unity 版本、C++ 工具链和目标架构配置。",
        "签名": "检查 keystore 路径、别名、密码配置及签名工具版本。",
        "Xcode": "检查 Xcode 工程生成结果、证书/Provisioning Profile 和 xcodebuild 首个错误。",
    }
    return {**result_base, "failed_step": result_base["build_step"], "cause_category": step, "failure_reason": root_cause, "direct_cause": root_cause, "warnings": warnings[:50], "evidence": evidence, "key_logs": evidence, "requires_project": step in {"SDK模块", "C#编译"}, "repair_suggestion": suggestions.get(step, "围绕该 BuildStep 的首个 error/exception 检查输入、环境和前置步骤。")}

def _analysis_skill_text() -> str:
    path = Path(__file__).resolve().parents[2] / "skills" / "package-log-analysis" / "SKILL.md"
    try:
        skill = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise _AnalysisFailure(f"打包日志分析技能不可读：{type(exc).__name__}") from exc
    if not skill.strip():
        raise _AnalysisFailure("打包日志分析技能为空")
    return skill


def _thread_id(events) -> str:
    for event in events or []:
        if event.get("type") == "thread.started" and event.get("thread_id"):
            return str(event["thread_id"])
    return ""


def _analysis_progress_event(task: dict[str, Any], event: dict[str, Any]) -> bool:
    event_type = str(event.get("type") or "")
    item = event.get("item") if isinstance(event.get("item"), dict) else {}
    item_type = str(item.get("type") or "")
    text = str(item.get("text") or item.get("command") or item.get("name") or "").strip()
    if event_type == "thread.started":
        message = "Codex 已开始处理"
    elif event_type == "turn.started":
        message = "Codex 正在分析问题"
    elif item_type == "mcp_tool_call" and event_type == "item.completed" and text:
        message = f"Codex 客户端工具已返回：{text}"
    elif item_type == "mcp_tool_call" and text:
        message = f"Codex 调用客户端工具：{text}"
    elif item_type == "command_execution" and event_type == "item.completed":
        message = "Codex 命令已完成"
    elif item_type == "command_execution" and text:
        message = f"Codex 执行命令：{text}"
    elif item_type == "agent_message" and event_type == "item.completed" and text:
        message = f"Codex 关键结论：{text}"
    elif event_type == "turn.completed":
        message = "Codex 已完成本轮处理"
    elif event_type == "turn.failed":
        message = "Codex 本轮处理失败"
    else:
        return False
    if task.get("events") and task["events"][-1].get("message") == message[:500]:
        return True
    task["events"].append({"time": time.strftime("%H:%M:%S"), "message": message[:500], "status": "running"})
    task["updated_at"] = time.time()
    _save(task)
    return True


def _task_paused(task: dict[str, Any]) -> bool:
    current = _load(task["id"])
    return bool(current.get("pause_requested"))


def _codex_summary(log: str, info: dict[str, Any], task: dict[str, Any]) -> dict[str, Any]:
    """Cache the build log locally and send its path with the analysis skill to Codex CLI."""
    skill = _analysis_skill_text()
    log_path = _cache_analysis_log(log)
    task["log_path"] = str(log_path)
    _save(task)
    from integrations.codex_cli.client import CodexCliClient, CodexCliError
    payload = {
        "input": {key: value for key, value in info.items() if key != "raw"},
        "log_path": str(log_path),
    }
    prompt = (
        "本轮只分析下面给出的本地日志，确定失败 BuildStep 和根因。"
        "不要调用 machine_control，也不要连接打包机。打包机验证由后续步骤执行。\n\n"
        + skill + "\n\n# 本次分析材料\n\n" + json.dumps(payload, ensure_ascii=False)
    )
    logger.info("package_analysis.codex.begin log_chars=%s prompt_chars=%s", len(log), len(prompt))
    try:
        result_obj = CodexCliClient(timeout=180).execute(
            prompt,
            cwd=log_path.parent,
            config_overrides=_analysis_session_config(info),
            on_event=lambda event: _analysis_progress_event(task, event),
            idle_timeout=180,
            max_timeout=1800,
            paused=lambda: _task_paused(task),
        )
        task["codex_session_id"] = _thread_id(getattr(result_obj, "events", [])) or task.get("codex_session_id", "")
        response = result_obj.text
        match = re.search(r"\{.*\}", response, re.S)
        data = json.loads(match.group(0)) if match else {}
        if not isinstance(data, dict):
            raise _AnalysisFailure("Codex 返回的结果不是 JSON 对象")
        result: dict[str, Any] = {}
        for key in ("failed_step", "root_cause", "suggestion"):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                result[key] = value.strip()
        evidence = data.get("evidence")
        if isinstance(evidence, list):
            result["evidence"] = [item.strip() for item in evidence if isinstance(item, str) and item.strip()]
        return result
    except _AnalysisFailure:
        raise
    except Exception as exc:
        if isinstance(exc, CodexCliError):
            task["codex_session_id"] = _thread_id(getattr(exc, "events", [])) or task.get("codex_session_id", "")
            _save(task)
            message = str(exc)
            known = {"找不到 Codex CLI，请安装 codex 并加入 PATH", "Codex 检查已取消", "Codex 检查超时", "Codex 检查超过总时长", "Codex 未返回审查结果"}
            if message in known:
                reason = message
            else:
                reason = message if message.startswith("Codex 进程失败，退出码") else "Codex CLI 启动或执行失败，请检查 CLI 运行日志"
        elif isinstance(exc, json.JSONDecodeError):
            reason = "Codex 返回了无效 JSON"
        else:
            reason = f"日志分析执行异常（{type(exc).__name__}）"
        logger.warning("package_analysis.codex.failed error_type=%s detail=%s", type(exc).__name__, reason)
        raise _AnalysisFailure(f"Codex CLI 分析打包日志失败：{reason}") from exc


def _cache_analysis_log(log: str) -> Path:
    from core.settings import get_user_root
    base = Path(os.environ.get("WORKBENCH_OUTPUT_DIR") or get_user_root() / "data")
    directory = base / "package-error-analysis"
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"analysis_{int(time.time() * 1000)}.unity.log"
    try:
        path.write_text(log, encoding="utf-8")
    except OSError as exc:
        raise _AnalysisFailure(f"本地分析日志写入失败：{type(exc).__name__}") from exc
    return path

class AnalysisState(TypedDict, total=False):
    task: dict[str, Any]
    text: str
    info: dict[str, Any]
    log_text: str | None
    result: dict[str, Any]


def _parse_node(state: AnalysisState) -> dict[str, Any]:
    task, text = state["task"], state["text"]
    _event(task, "开始解析 Jenkins / 飞书输入")
    info = parse_input(text)
    try:
        jenkins = {k: v for k, v in resolve_jenkins(info).items() if v}
        info.update(jenkins)
        if jenkins: _event(task, "Jenkins 构建参数补全完成", data={k: v for k, v in jenkins.items() if k != "raw"})
    except Exception as exc:
        _event(task, f"Jenkins 参数读取失败，继续使用已有输入：{exc}", "warning")
    task["input"] = {k: v for k, v in info.items() if k != "raw"}
    task["result"] = {**(task.get("result") or {}), "parsed_input": task["input"]}
    _event(task, "输入解析完成", data={k: v for k, v in info.items() if k != "raw"})
    return {"info": info}


def _archive_node(state: AnalysisState) -> dict[str, Any]:
    task, info = state["task"], state["info"]
    log_text = None
    _event(task, f"归档查找参数：platform={info.get('platform', 'Android')}"
           f"{'（默认）' if 'platform' not in info else ''}，branch={info.get('branch', 'master')}"
           f"{'（默认，未解析到分支）' if 'branch' not in info else ''}，bundle={info.get('bundle') or '缺失'}")
    log_path, source = _find_mounted_log(info)
    if log_path:
        try:
            log_text = log_path.read_text(encoding="utf-8", errors="replace")
            if not log_text.strip():
                log_text = None
                _event(task, f"网盘日志为空：{log_path}，转入打包机", "warning")
            else:
                _event(task, f"网盘日志查找完成：{source}")
                _event(task, "使用网盘归档日志")
        except OSError as exc:
            _event(task, f"网盘日志读取失败，转入打包机：{exc}", "warning")
    else:
        _event(task, f"网盘日志查找完成：{source}，转入打包机", "warning")
    return {"log_text": log_text}


class _AnalysisFailure(RuntimeError):
    """Controlled diagnostic safe to persist and display to the user."""


def _machine_control_config() -> dict[str, str]:
    return _analysis_session_config({})


def _analysis_session_config(info: dict[str, Any]) -> dict[str, str]:
    control_root = Path(__file__).resolve().parents[4] / "Tools" / "machine-control"
    mcp_python = control_root / ".venv" / ("Scripts" if os.name == "nt" else "bin") / ("python.exe" if os.name == "nt" else "python")
    center = os.environ.get("MACHINE_CONTROL_SERVER_URL", f"http://127.0.0.1:{os.environ.get('MACHINE_CONTROL_PORT', '18765')}").rstrip("/")
    token = os.environ.get("MACHINE_CONTROL_TOKEN", "dev-token")
    quote = lambda value: json.dumps(str(value), ensure_ascii=False)
    args = ["-m", "control_mcp.server", "--server", center, "--token", token]
    config = {
        "mcp_servers.machine_control.default_tools_approval_mode": quote("approve"),
        "mcp_servers.machine_control.command": quote(mcp_python if mcp_python.is_file() else sys.executable),
        "mcp_servers.machine_control.args": "[" + ", ".join(quote(item) for item in args) + "]",
        "mcp_servers.machine_control.env.PYTHONPATH": quote(str(control_root / "server") + os.pathsep + str(control_root / "shared")),
    }
    target, worktree = info.get("target_ip"), info.get("worktree_path")
    if target and worktree:
        config["mcp_servers.machine_control.env.MACHINE_CONTROL_VERIFY_TARGET"] = quote(target)
        config["mcp_servers.machine_control.env.MACHINE_CONTROL_VERIFY_WORKTREE"] = quote(worktree)
    return config


def _worker_node(state: AnalysisState) -> dict[str, Any]:
    from integrations.codex_cli import CodexCliClient
    from integrations.codex_cli.client import CodexCliError

    task, info = state["task"], state["info"]
    target, worktree = info.get("target_ip"), info.get("worktree_path")
    if not target or not worktree:
        missing = [key for key in ("target_ip", "worktree_path") if not info.get(key)]
        raise _AnalysisFailure("缺少 " + "、".join(missing) + "，无法读取打包机日志。请补充打包机 IP 和工程路径，或提供可读取构建参数的 Jenkins 链接；FTP 下载地址不能替代打包机信息。")
    control_root = Path(__file__).resolve().parents[4] / "Tools" / "machine-control"
    mcp_python = control_root / ".venv" / ("Scripts" if os.name == "nt" else "bin") / ("python.exe" if os.name == "nt" else "python")
    center = os.environ.get("MACHINE_CONTROL_SERVER_URL", f"http://127.0.0.1:{os.environ.get('MACHINE_CONTROL_PORT', '18765')}").rstrip("/")
    token = os.environ.get("MACHINE_CONTROL_TOKEN", "dev-token")
    quote = lambda value: json.dumps(str(value), ensure_ascii=False)
    args = ["-m", "control_mcp.server", "--server", center, "--token", token]
    config = {
        "mcp_servers.machine_control.default_tools_approval_mode": quote("approve"),
        "mcp_servers.machine_control.command": quote(mcp_python if mcp_python.is_file() else sys.executable),
        "mcp_servers.machine_control.args": "[" + ", ".join(quote(x) for x in args) + "]",
        "mcp_servers.machine_control.env.PYTHONPATH": quote(str(control_root / "server") + os.pathsep + str(control_root / "shared")),
        "mcp_servers.machine_control.env.MACHINE_CONTROL_LOG_TARGET": quote(target),
        "mcp_servers.machine_control.env.MACHINE_CONTROL_LOG_WORKTREE": quote(worktree),
    }
    _event(task, "开始通过 Codex 和中央服务器 MCP 提交日志读取任务")
    try:
        started_ms = int(time.time() * 1000)
        reply = CodexCliClient(timeout=180).execute(
            "通过已连接的 machine_control MCP 调用唯一提供的 submit_build_log 工具一次。"
            "只输出 JSON 对象，包含工具返回的 ok、task_id 或 error。"
            "不要调用其他工具、编造结果、修改文件或执行命令。",
            cwd=control_root, config_overrides=config, ignore_user_config=True,
        )
        response = json.loads(reply.text.strip())
        if not isinstance(response, dict):
            raise _AnalysisFailure("Codex 返回的结果不是 JSON 对象")
        if response.get("ok") is not True:
            reason = response.get("error")
            if not isinstance(reason, str) or reason not in {"目标 IP 未匹配到唯一且最近在线的 Worker", "中央服务器未返回任务 ID"}:
                reason = "MCP 返回未成功状态，请检查中央服务器的日志读取任务记录"
            raise _AnalysisFailure(str(reason))
        task_id = response.get("task_id")
        if not isinstance(task_id, str) or not re.fullmatch(r"task_[A-Za-z0-9_-]+", task_id):
            raise _AnalysisFailure("Codex 未返回有效的中央服务器任务 ID")
        _event(task, "MCP 读取任务已提交，等待中央服务器结果")
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            remote = _json_request(center + f"/api/tasks/{task_id}", token).get("task", {})
            payload = remote.get("payload") or {}
            workers = _json_request(center + "/api/workers", token).get("workers", [])
            matched = [w for w in workers if w.get("machine_id") == remote.get("machine_id") and target in (w.get("meta", {}).get("local_ips", []) or [])]
            if int(remote.get("created_at") or 0) < started_ms - 1000 or remote.get("kind") != "read_build_log" or payload.get("worktree_path") != worktree or payload.get("relative_path") != "Game/BuildFolder/BuildTemporary/Unity.log" or len(matched) != 1:
                raise _AnalysisFailure("中央服务器任务与目标机器或日志路径不匹配（校验任务时间、任务类型、工程路径、Unity.log 相对路径及 Worker IP）；已拒绝使用该日志")
            if remote.get("status") in {"succeeded", "failed", "cancelled"}:
                result = remote.get("result") or {}
                text = result.get("text")
                if remote.get("status") == "succeeded" and result.get("ok") and isinstance(text, str) and text.strip():
                    _event(task, "Worker 日志读取完成，使用在线 Worker 日志（请核对构建版本）")
                    return {"log_text": text}
                raise _AnalysisFailure(f"打包机任务 {task_id} 状态={remote.get('status')}；" + ("返回的日志为空或格式无效" if remote.get("status") == "succeeded" else "未成功读取日志，请查看中央服务器中该任务的错误记录"))
            time.sleep(1)
        raise _AnalysisFailure(f"等待打包机日志超时（120 秒），任务 {task_id}；远程任务可能仍在执行")
    except Exception as exc:
        logger.warning("package_analysis.worker.failed task_id=%s error_type=%s", task["id"], type(exc).__name__)
        if isinstance(exc, _AnalysisFailure):
            reason = str(exc)
        elif isinstance(exc, HTTPError):
            reason = f"中央服务器 HTTP {exc.code}（请检查服务、认证和接口权限）"
        elif isinstance(exc, (TimeoutError, URLError)):
            reason = f"中央服务器连接失败或超时（{type(exc).__name__}），请检查服务地址和网络"
        elif isinstance(exc, json.JSONDecodeError):
            reason = "Codex 或中央服务器返回了无效 JSON"
        elif isinstance(exc, CodexCliError):
            message = str(exc)
            if message in {"找不到 Codex CLI，请安装 codex 并加入 PATH", "Codex 检查已取消", "Codex 检查超时", "Codex 未返回审查结果"}:
                reason = message
            else:
                exit_code = re.match(r"Codex 进程失败，退出码 (-?\d+)", message)
                reason = exit_code.group(0) if exit_code else "Codex CLI 启动或执行失败，请检查 CLI 运行日志"
        else:
            reason = f"日志读取执行异常（{type(exc).__name__}），请检查 Codex CLI 与中央服务器运行日志"
        raise _AnalysisFailure(f"通过 Codex 和中央服务器 MCP 获取打包机日志失败：{reason}") from exc


def _analysis_node(state: AnalysisState) -> dict[str, Any]:
    summary = _codex_summary(state["log_text"] or "", state["info"], state["task"])
    result = {
        "machine_ip": state["info"].get("target_ip", ""),
        "worktree_path": state["info"].get("worktree_path", ""),
        "failed_step": summary.get("failed_step") or "未识别",
        "root_cause": summary.get("root_cause") or "AI 未返回根因",
        "evidence": summary.get("evidence") or [],
        "repair_suggestion": summary.get("suggestion") or "请根据失败 BuildStep 的根因检查对应构建模块。",
    }
    result["direct_cause"] = result["root_cause"]
    result["failure_reason"] = result["root_cause"]
    result["key_evidence"] = result["evidence"]
    _event(state["task"], "AI 日志分析：已生成")
    return {"result": result}


def _result_node(state: AnalysisState) -> dict[str, Any]:
    task = state["task"]
    parsed_input = (task.get("result") or {}).get("parsed_input")
    task["result"] = state["result"]
    if parsed_input:
        task["result"]["parsed_input"] = parsed_input
    _event(task, "失败 step 与核心证据分析完成", "completed")
    return {}


def _center_settings() -> tuple[str, str]:
    center = os.environ.get("MACHINE_CONTROL_SERVER_URL", f"http://127.0.0.1:{os.environ.get('MACHINE_CONTROL_PORT', '18765')}").rstrip("/")
    return center, os.environ.get("MACHINE_CONTROL_TOKEN", "dev-token")


def _online_worker(target: str) -> dict[str, Any] | None:
    center, token = _center_settings()
    workers = _json_request(center + "/api/workers", token).get("workers", [])
    matched = [worker for worker in workers if worker.get("status") == "online" and target in ((worker.get("meta") or {}).get("local_ips") or [])]
    return matched[0] if len(matched) == 1 else None


def _read_only_check(root_cause: str) -> str:
    if "fp__background_p.png" in root_cause or "asset_pack" in root_cause:
        return "find Game/BuildFolder/ProjectTemplate/AndroidProject -name fp__background_p.png"
    return "find Game/BuildFolder/ProjectTemplate -name '*.log' -o -name '*.gradle'"


def _verify_node(state: AnalysisState) -> dict[str, Any]:
    """Confirm the analyzed cause through the central server when one worker is online."""
    task, info, result = state["task"], state["info"], dict(state["result"])
    target, worktree = info.get("target_ip"), info.get("worktree_path")
    if not target or not worktree:
        missing = [key for key in ("target_ip", "worktree_path") if not info.get(key)]
        result["machine_verification"] = {"status": "skipped", "summary": "缺少 " + "、".join(missing) + "，已直接输出日志分析结果"}
        _event(task, result["machine_verification"]["summary"], "warning")
        return {"result": result}
    try:
        worker = _online_worker(target)
        if not worker:
            verification = {"status": "not_found", "summary": "未匹配到唯一在线打包机，已直接输出日志分析结果", "evidence": []}
        else:
            center, token = _center_settings()
            command = _read_only_check(str(result.get("root_cause") or ""))
            created = _json_request(center + "/api/tasks", token, "POST", {"machine_id": worker.get("machine_id"), "kind": "shell", "payload": {"command": command, "cwd": worktree, "timeout": 60}})
            task_id = ((created.get("task") or {}).get("task_id"))
            if not isinstance(task_id, str) or not task_id:
                raise ValueError("missing task id")
            _event(task, f"已向打包机 {worker.get('machine_id')} 提交只读检查")
            remote = {}
            deadline = time.monotonic() + 90
            while time.monotonic() < deadline:
                remote = _json_request(center + f"/api/tasks/{task_id}", token).get("task") or {}
                if remote.get("status") in {"succeeded", "failed", "cancelled"}:
                    break
                time.sleep(1)
            output = ((remote.get("result") or {}).get("stdout") or "").strip()
            lines = [line.strip() for line in output.splitlines() if line.strip()][:20]
            verified = any("fp__background_p.png" in line for line in lines) if "fp__background_p.png" in str(result.get("root_cause") or "") else bool(lines)
            verification = {
                "status": "verified" if remote.get("status") == "succeeded" and verified else "checked",
                "machine_id": str(worker.get("machine_id") or ""),
                "summary": "打包机只读检查完成" if remote.get("status") == "succeeded" else "打包机检查未成功，已保留日志分析结果",
                "evidence": lines,
            }
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError, OSError, ValueError) as exc:
        logger.warning("package_analysis.verify.unavailable task_id=%s error_type=%s", task["id"], type(exc).__name__)
        verification = {"status": "unavailable", "summary": "打包机验证未完成，已直接输出日志分析结果"}
    result["machine_verification"] = verification
    _event(task, verification["summary"], "completed" if verification["status"] in {"verified", "checked"} else "warning")
    return {"result": result}


def _logged_node(name, label, node):
    """Persist node lifecycle for the task UI and write concise operational logs."""
    def execute(state):
        task = state["task"]
        started = time.monotonic()
        _event(task, f"{label}：开始", data={"node": name, "phase": "start"})
        logger.info("package_analysis.node.begin task_id=%s node=%s", task["id"], name)
        try:
            output = node(state)
        except Exception as exc:
            elapsed_ms = round((time.monotonic() - started) * 1000)
            reason = str(exc) if isinstance(exc, _AnalysisFailure) else type(exc).__name__
            _event(task, f"{label}：结束，执行失败：{reason}（耗时 {elapsed_ms} ms）", "failed", data={"node": name, "phase": "failed"})
            logger.error("package_analysis.node.failed task_id=%s node=%s elapsed_ms=%s error_type=%s", task["id"], name, elapsed_ms, type(exc).__name__)
            raise
        elapsed_ms = round((time.monotonic() - started) * 1000)
        if name == "archive":
            outcome = "已获取归档日志" if output.get("log_text") else "归档不可用，将尝试打包机"
        elif name == "worker":
            outcome = "已获取打包机日志"
        elif name == "parse":
            outcome = "输入参数已解析"
        elif name == "analysis":
            result = output["result"]
            outcome = f"失败阶段：{result.get('failed_step', '未识别')}，证据 {len(result.get('evidence', []))} 条"
        elif name == "verify":
            verification = output["result"].get("machine_verification") or {}
            outcome = {"verified": "已在打包机验证根因", "checked": "已连接打包机，根因未完全证实", "not_found": "未找到唯一在线打包机，保留日志结果", "skipped": "缺少打包机信息，保留日志结果"}.get(verification.get("status"), "打包机验证不可用，保留日志结果")
        else:
            outcome = "分析结果已保存"
        if name == "save_result":
            task["status"] = "completed"
        _event(task, f"{label}：结束，{outcome}（耗时 {elapsed_ms} ms）", "completed", data={"node": name, "phase": "completed"})
        logger.info("package_analysis.node.end task_id=%s node=%s elapsed_ms=%s", task["id"], name, elapsed_ms)
        if name == "archive" and output.get("log_text"):
            _event(task, "读取打包机日志：已跳过，已使用归档日志", data={"node": "worker", "phase": "skipped"})
        return output
    return execute

def _build_graph():
    # Lazy import keeps unrelated workbench features available if the optional
    # runtime dependency is missing; the analysis task reports the failure.
    try:
        from langgraph.graph import END, START, StateGraph
    except ImportError as exc:
        raise RuntimeError("打包分析需要 LangGraph，请安装workbench/machine-dashboard-server/requirements.txt 中的 langgraph") from exc
    graph = StateGraph(AnalysisState)
    graph.add_node("parse", _logged_node("parse", "解析输入和补全参数", _parse_node))
    graph.add_node("archive", _logged_node("archive", "读取归档日志", _archive_node))
    graph.add_node("worker", _logged_node("worker", "读取打包机日志", _worker_node))
    graph.add_node("analysis", _logged_node("analysis", "分析日志", _analysis_node))
    graph.add_node("verify", _logged_node("verify", "验证打包机根因", _verify_node))
    graph.add_node("save_result", _logged_node("save_result", "保存分析结果", _result_node))
    graph.add_edge(START, "parse")
    graph.add_edge("parse", "archive")
    graph.add_conditional_edges("archive", lambda state: "analysis" if state.get("log_text") else "worker", {"analysis": "analysis", "worker": "worker"})
    graph.add_edge("worker", "analysis")
    graph.add_edge("analysis", "verify")
    graph.add_edge("verify", "save_result")
    graph.add_edge("save_result", END)
    return graph.compile()


def _run(analysis_id: str, text: str) -> None:
    task = _load(analysis_id)
    try:
        _build_graph().invoke({"task": task, "text": text})
    except Exception as exc:
        logger.error("package_analysis.run.failed task_id=%s error=%s", analysis_id, exc)
        from intelligent_maintenance.incidents import report_exception
        report_exception('package_error_analysis', exc)
        task["error"] = str(exc)
        task["status"] = "failed"
        _event(task, str(exc), "failed")
        _save(task)

def create_task(text: str) -> dict[str, Any]:
    task = {"id": f"analysis_{int(time.time()*1000)}", "status": "queued", "events": [], "input_text": text, "result": {}, "error": ""}
    _save(task)
    threading.Thread(target=_run, args=(task["id"], text), daemon=True).start()
    return task

def get_task(task_id: str) -> dict[str, Any]:
    return _load(task_id)

def list_tasks(limit: int = 50) -> list[dict[str, Any]]:
    """Return recent analysis tasks for the dashboard list view."""
    with _store() as db:
        rows = db.query("package_error_analyses", order="updated_at DESC", limit=max(1, min(int(limit), 200)))
    tasks = []
    for row in rows:
        item = dict(row)
        item.pop("events_json", None)
        item["result"] = json.loads(item.pop("result_json") or "{}")
        item["input"] = item.get("input_text", "")
        item["createdAt"] = item.get("created_at") or item.get("updated_at") or ""
        tasks.append(item)
    return tasks


def ask_task(task_id: str, message: str, images=(), files=()) -> dict[str, Any]:
    """Continue the Codex session created by this analysis task."""
    text = message.strip()
    if not text:
        raise ValueError("请输入要继续分析的问题")
    task = _load(task_id)
    if task.get("status") not in {"completed", "failed"}:
        raise _AnalysisFailure("分析还在进行，结束后可以基于这次会话继续提问")
    session_id = task.get("codex_session_id") or ""
    log_path = task.get("log_path") or ""
    if not session_id or not log_path:
        raise _AnalysisFailure("这次分析没有可继续的 Codex 会话或本地日志")
    if task.get("chat_running"):
        raise _AnalysisFailure("上一个追问还在执行，请等待回复完成")
    from integrations.codex_cli import CHAT_CARD_GUIDE
    from integrations.codex_cli.client import CodexCliClient, CodexCliError, attachment_label
    chat = list(task.get("chat") or [])
    chat.append({"role": "user", "text": attachment_label(text, images, files),
                 "time": time.strftime("%H:%M:%S"), "event_start": len(task.setdefault("events", []))})
    task["chat"] = chat
    task["chat_running"] = True
    _save(task)
    instruction = (
        "如果需要查看或操作其它客户端，不要直接连接目标机器。"
        "使用已连接的 machine_control MCP 调用 list_workers，按目标 IP 匹配 meta.local_ips 且 status 为 online 的唯一客户端。"
        "没有匹配的在线客户端时说明未连接，不要编造执行结果。"
        "已连接时调用 submit_shell_task_and_wait，把命令发给该客户端执行，并依据返回结果回答。\n\n"
    )
    try:
        result = CodexCliClient(timeout=300).execute(
            instruction + CHAT_CARD_GUIDE + text, images=images, files=files,
            cwd=Path(log_path).parent,
            session_id=session_id,
            pin_resume_cwd=True,
            config_overrides=_machine_control_config(),
            on_event=lambda event: _analysis_progress_event(task, event),
            idle_timeout=180,
            max_timeout=1800,
            paused=lambda: _task_paused(task),
        )
    except CodexCliError as exc:
        task["chat_running"] = False
        _save(task)
        raise _AnalysisFailure(f"继续分析失败：{exc}") from exc
    task["codex_session_id"] = _thread_id(result.events) or session_id
    chat.append({"role": "assistant", "text": result.text, "time": time.strftime("%H:%M:%S")})
    task["chat"] = chat
    task["chat_running"] = False
    _save(task)
    return task


def set_pause(task_id: str, paused: bool) -> dict[str, Any]:
    task = _load(task_id)
    if not task.get("chat_running"):
        raise _AnalysisFailure("当前没有正在执行的继续提问")
    task["pause_requested"] = paused
    _save(task)
    return _load(task_id)


def delete_task(task_id: str) -> dict[str, Any]:
    task = _load(task_id)
    if task.get("status") not in {"completed", "failed"}:
        raise _AnalysisFailure("任务正在执行，结束后再删除")
    session_id = str(task.get("codex_session_id") or "")
    if session_id:
        session_root = Path.home() / ".codex" / "sessions"
        if session_root.is_dir():
            for path in session_root.rglob("*"):
                if path.is_file() and session_id in path.name:
                    path.unlink(missing_ok=True)
    log_path = Path(task.get("log_path") or "")
    if log_path.is_file() and log_path.parent.name == "package-error-analysis":
        log_path.unlink(missing_ok=True)
    with _store() as db:
        db.delete("package_error_analyses", "id=?", (task_id,))
    return {"id": task_id, "deleted": True}
