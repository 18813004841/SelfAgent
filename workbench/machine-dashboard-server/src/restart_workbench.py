"""Restart the two server-side workbench processes from an independent process."""
from contextlib import contextmanager
from datetime import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.request import ProxyHandler, build_opener
from uuid import uuid4

import psutil

from core.Log.log_helper import get_default_logger
from core.settings import get_user_root

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "src" / "server.py"
AGENT = ROOT / "tools" / "local_agent.py"
CLIENT = ROOT.parent / "machine-dashboard-client"
WINDOW_LAUNCHERS = {ROOT / "一键启动.bat", CLIENT / "start-local-agent.bat"}
OPENER = build_opener(ProxyHandler({}))


def ports():
    server = int(os.environ.get("MACHINE_DASHBOARD_PORT", "18888"))
    agent = int(os.environ.get("WORKBENCH_LOCAL_AGENT_PORT", "18991"))
    if server == agent or not all(0 < port <= 65535 for port in (server, agent)):
        raise ValueError("工作台和 Local Agent 必须使用不同的有效端口")
    return server, agent


def state_path():
    server, agent = ports()
    return get_user_root() / "run" / f"workbench-restart-{server}-{agent}.json"


def read_state():
    try:
        return json.loads(state_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def write_state(request_id, phase, **fields):
    path = state_path()
    temporary = path.with_suffix(f".{os.getpid()}.tmp")
    temporary.write_text(json.dumps({"id": request_id, "phase": phase, **fields}), encoding="utf-8")
    temporary.replace(path)


@contextmanager
def restart_lock():
    path = state_path().with_suffix(".lock")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def spawn(command, **kwargs):
    isolation = (
        {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS}
        if os.name == "nt"
        else {"start_new_session": True}
    )
    return subprocess.Popen(
        command, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, **isolation, **kwargs,
    )


def request_restart():
    request_id = uuid4().hex
    with restart_lock():
        state = read_state()
        if state.get("phase") == "pending" and time.time() - state.get("since", 0) < 45:
            raise RuntimeError("服务器正在重启")
        write_state(request_id, "pending", since=time.time())
        try:
            spawn([sys.executable, str(Path(__file__).resolve()), request_id])
        except OSError:
            write_state(request_id, "failed", error="无法启动服务器重启工具")
            raise
    return request_id


def find_processes(server_port, agent_port):
    targets = {server_port: [], agent_port: []}
    for process in psutil.process_iter(["name", "cmdline"]):
        argv = process.info["cmdline"] or []
        if len(argv) < 2 or not (process.info["name"] or "").lower().startswith("python"):
            continue
        try:
            if argv[1] == "-m" and argv[2:3] == ["src.local_agent"]:
                if Path(process.cwd()).resolve() != CLIENT:
                    continue
                port = argv[argv.index("--port") + 1] if "--port" in argv else (
                    process.environ().get("WORKBENCH_LOCAL_AGENT_PORT", "18991")
                )
                if port == str(agent_port):
                    targets[agent_port].append(process)
                continue
            script = Path(argv[1])
            if script.name.lower() not in {"server.py", "local_agent.py"}:
                continue
            if not script.is_absolute():
                script = Path(process.cwd()) / script
            script = script.resolve()
            if script == SERVER:
                if int(process.environ().get("MACHINE_DASHBOARD_PORT", "18888")) == server_port:
                    targets[server_port].append(process)
            elif script == AGENT and "--port" in argv and argv[argv.index("--port") + 1] == str(agent_port):
                targets[agent_port].append(process)
        except (psutil.NoSuchProcess, psutil.AccessDenied, OSError):
            continue
    return targets


def find_window_launchers(processes):
    if os.name != "nt":
        return []

    launchers = set()
    for process in processes:
        try:
            for parent in process.parents():
                if parent.name().lower() != "cmd.exe":
                    continue
                argv = parent.cmdline()
                try:
                    index = [arg.lower() for arg in argv].index("/c")
                except ValueError:
                    break
                # Explorer wraps the script path in an extra pair of quotes.
                command = " ".join(argv[index + 1:]).strip(' "')
                if command:
                    script = (Path(parent.cwd()) / command).resolve()
                    if script in WINDOW_LAUNCHERS:
                        launchers.add(parent)
                break
        except (psutil.NoSuchProcess, psutil.AccessDenied, OSError):
            continue
    return list(launchers)


def listener_pids(ports):
    if sys.platform == "darwin":
        listeners = {}
        for port in ports:
            result = subprocess.run(
                ["/usr/sbin/lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-Fp"],
                capture_output=True, text=True, timeout=5,
            )
            if result.returncode == 1 and not result.stdout and not result.stderr:
                listeners[port] = set()
            elif result.returncode == 0:
                listeners[port] = {
                    int(line[1:]) for line in result.stdout.splitlines() if line.startswith("p")
                }
            else:
                raise RuntimeError(f"无法检查端口 {port} 的监听进程")
        return listeners

    connections = psutil.net_connections(kind="tcp")
    return {
        port: {item.pid for item in connections
               if item.status == psutil.CONN_LISTEN and item.laddr.port == port}
        for port in ports
    }


def stop_processes(targets):
    listeners = listener_pids(targets)
    for port, processes in targets.items():
        owners = {process.pid for process in processes}
        if listeners[port] - owners:
            raise RuntimeError(f"端口 {port} 被其他进程占用")
    processes = [process for group in targets.values() for process in group]
    # Stop the dedicated launcher first so it cannot pause after Python exits.
    processes = find_window_launchers(processes) + processes
    for process in processes:
        try:
            process.terminate()
        except psutil.NoSuchProcess:
            pass
    _, alive = psutil.wait_procs(processes, timeout=5)
    for process in alive:
        try:
            process.kill()
        except psutil.NoSuchProcess:
            pass
    _, alive = psutil.wait_procs(alive, timeout=5)
    if alive:
        raise RuntimeError("旧进程未退出，重启已停止")


def ready_service(process, url, expected, deadline):
    while process.poll() is None and time.monotonic() < deadline:
        try:
            with OPENER.open(url, timeout=1) as response:
                if json.load(response).get(expected[0]) == expected[1]:
                    return True
        except (OSError, ValueError):
            pass
        time.sleep(0.25)
    return False


def restart():
    server_port, agent_port = ports()
    if not (CLIENT / "src" / "local_agent.py").is_file() or not AGENT.is_file() or not SERVER.is_file():
        raise RuntimeError("缺少工作台或 Local Agent 入口")
    targets = find_processes(server_port, agent_port)
    stop_processes(targets)
    host = os.environ.get("MACHINE_DASHBOARD_HOST", "").strip().strip('"')
    host = "127.0.0.1" if host in ("", "0.0.0.0") else host
    dashboard_url = f"http://{host}:{server_port}"
    agent = spawn([
        sys.executable, str(AGENT), "--host", "127.0.0.1", "--port", str(agent_port),
        "--dashboard-url", dashboard_url, "--data-dir", str(get_user_root() / "server" / "local-agent"),
    ])
    server = spawn([sys.executable, str(SERVER)])
    deadline = time.monotonic() + 20
    if not ready_service(server, dashboard_url + "/api/auth/session", ("ok", True), deadline):
        raise RuntimeError("工作台服务器未就绪")
    if not ready_service(agent, f"http://127.0.0.1:{agent_port}/health",
                         ("service", "workbench-local-agent"), deadline):
        raise RuntimeError("工作台已恢复，服务器侧 Local Agent 未就绪")


def main():
    from_http = len(sys.argv) == 2
    request_id = sys.argv[1] if from_http else uuid4().hex
    os.environ.setdefault("LOCAL_WORKBENCH_START_TIMESTAMP", datetime.now().strftime("%Y%m%d_%H%M%S_%f"))
    logger = get_default_logger("workbench.restart")
    if from_http:
        # Allow the requesting HTTP handler to send its acknowledgement.
        time.sleep(0.75)
    with restart_lock():
        state = read_state()
        if from_http and state.get("id") != request_id:
            return 1
        write_state(request_id, "pending", since=time.time())
        logger.info("workbench.restart.begin id=%s", request_id)
        try:
            restart()
        except Exception as exc:
            logger.exception("workbench.restart.failed id=%s", request_id)
            error = str(exc) if isinstance(exc, RuntimeError) else "重启失败，请查看服务器日志"
            write_state(request_id, "failed", error=error)
            print(error, file=sys.stderr)
            return 1
        write_state(request_id, "complete")
        logger.info("workbench.restart.end id=%s", request_id)
        print("工作台服务器和 Local Agent 已启动")
        return 0


if __name__ == "__main__":
    sys.exit(main())
