from __future__ import annotations
import io, json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.error, urllib.request, zipfile
import base64
from pathlib import Path
from runpy import run_path
from unittest.mock import patch

GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="
DOCUMENT = {"name": "检查 1.txt", "data": base64.b64encode(b"private fixture").decode()}
MIB = 1024 * 1024
LIMITS = json.loads((Path(__file__).resolve().parents[1] / "src/chat_attachment_limits.json").read_text(encoding="utf-8"))
UPLOAD = {"images": [GIF], "files": [DOCUMENT] * min(2, LIMITS["max_files"])}


def verify_size_limits(client_root):
    decode = run_path(str(client_root / "src/codex_attachments.py"))["decode_attachments"]
    picture_size = LIMITS["image_mib"] * MIB
    total = LIMITS["total_mib"] * MIB

    def picture(size):
        return "data:image/gif;base64," + base64.b64encode(b"GIF89a".ljust(size, b"x")).decode()

    # Exact mixed-byte limit and exact single-image limit. Exercise the same-size Base64
    # block with different padding, and verify that oversized batches never start decoding.
    image_size = min(picture_size, total - 1)
    image = picture(image_size)
    balance = total - image_size
    document = {"name": "limit.bin", "data": base64.b64encode(bytes(balance)).decode()}
    images, files = decode({"images": [image], "files": [document]})
    assert len(images[0][1]) + len(files[0][1]) == total
    del images, files, document
    extra = {"name": "limit.bin", "data": base64.b64encode(bytes(balance + 1)).decode()}
    for body, reason in [
        ({"images": [picture(picture_size + 1)], "files": [DOCUMENT]}, "单张图片"),
        ({"images": [image], "files": [extra]}, "总大小"),
    ]:
        with patch("base64.b64decode", side_effect=AssertionError("oversized attachment decoded")):
            try:
                decode(body)
            except ValueError as exc:
                assert reason in str(exc), exc
            else:
                raise AssertionError("oversized attachment accepted")


def mock_codex():
    prompt = sys.stdin.buffer.read().decode("utf-8").replace("\r\n", "\n")
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
    from src.codex_tasks import CHAT_CARD_GUIDE
    prompt = prompt.removeprefix(CHAT_CARD_GUIDE)
    boundary = prompt.startswith("limits")
    count = LIMITS["max_images"] if boundary else 1
    assert sys.argv[2::2] == ["--image"] * count
    images = [Path(value) for value in sys.argv[3::2]]
    assert len(set(images)) == count
    assert all(path.read_bytes() == base64.b64decode(GIF.split(",")[1]) for path in images)
    image = images[0]
    refs = json.loads(prompt.splitlines()[-1])
    assert [entry["name"] for entry in refs] == [DOCUMENT["name"]] * (LIMITS["max_files"] if boundary else len(UPLOAD["files"]))
    assert len({entry["path"] for entry in refs}) == len(refs)
    for entry in refs:
        path = Path(entry["path"])
        assert path.parent == image.parent and path.read_bytes() == b"private fixture"
    print(json.dumps({"type": "thread.started", "thread_id": "fixture-id"}))
    print(json.dumps({"type": "item.completed", "item": {
        "type": "command_execution", "command": str(image), "aggregated_output": "private fixture"}}))
    if prompt.startswith("sleep"):
        time.sleep(30)
    if prompt.startswith("fail"):
        raise SystemExit(2)
    print(json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": "ok"}}))


def verify_uploads(port, headers, root):
    def post(body):
        return request(port, "/api/local-codex/task", json.dumps({"id": task_id, **body}).encode(), headers)

    _, result = request(port, "/api/local-codex/tasks", json.dumps({"name": "uploads", "cwd": str(root)}).encode(), headers)
    task_id = result["task"]["id"]
    _, tasks = request(port, "/api/local-codex/tasks")
    assert tasks["supports_attachments"] is True
    assert tasks["chat_attachment_limits"] == {key: LIMITS[key] for key in (
        "total_mib", "image_mib", "max_images", "max_files", "max_text_chars")}
    # Only send a header, so this fails if the Local Agent tries to read the oversized body.
    max_body = (3 * LIMITS["total_mib"] + 1) // 2 * MIB
    assert request(port, "/api/local-codex/task", b"", {**headers, "Content-Length": str(max_body + 1)})[0] == 413
    for invalid in [
        {"images": ["file:///local.png"]}, {"images": [GIF.replace("image/gif", "image/png")]},
        {"files": [{**DOCUMENT, "name": "../leak"}]}, {"files": [{**DOCUMENT, "name": "C:\\leak"}]},
        {"files": [{**DOCUMENT, "path": "local"}]}, {"files": [{**DOCUMENT, "data": "?"}]},
        {"files": [DOCUMENT] * (LIMITS["max_files"] + 1), "images": [GIF]},
        {"images": [GIF] * (LIMITS["max_images"] + 1), "files": [DOCUMENT]}, {"image_paths": ["local"]},
    ]:
        assert post({"prompt": "bad", **invalid})[0] == 400, invalid
    assert not request(port, "/api/local-codex/tasks")[1]["tasks"][0]["messages"]
    maximum = {"images": [GIF] * LIMITS["max_images"], "files": [DOCUMENT] * LIMITS["max_files"]}
    for prompt, expected in [("limits", "completed"), ("", "completed"), ("fail", "failed")]:
        status, submitted = post({"prompt": prompt, **(maximum if prompt == "limits" else UPLOAD)})
        assert status == 202, submitted
        for _ in range(50):
            _, state = request(port, "/api/local-codex/task?task_id=" + task_id)
            if state["task"]["status"] != "running":
                break
            time.sleep(0.1)
        assert state["task"]["status"] == expected, state
        assert not list((root / "run").glob("codex-*"))
        record = request(port, "/api/local-codex/tasks")[1]["tasks"][0]
        assert record["session_id"] == "fixture-id" and DOCUMENT["name"] in record["messages"][-2]["content"]
        if expected == "completed":
            assert record["messages"][-1]["content"] == "ok"
        for value in (GIF, DOCUMENT["data"], "private fixture", "file-0.txt"):
            assert value not in str(state) and value not in str(record)


def wait_ready(port: int) -> None:
    for _ in range(40):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1) as response:
                assert json.load(response)["ok"] is True
                return
        except Exception:
            time.sleep(0.1)
    raise AssertionError("local agent did not start")

def request(port: int, path: str, data: bytes | None = None, headers: dict | None = None):
    call = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, headers=headers or {}, method="POST" if data is not None else "GET")
    try:
        with urllib.request.urlopen(call, timeout=3) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.load(error)

def options(port: int, headers: dict):
    call = urllib.request.Request(f"http://127.0.0.1:{port}/api/settings/storage", headers=headers, method="OPTIONS")
    with urllib.request.urlopen(call, timeout=3) as response:
        return response.status, dict(response.headers)

def zip_bytes(files: dict[str, str]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return buffer.getvalue()

def main() -> None:
    port = 18993
    with tempfile.TemporaryDirectory(prefix="wb-client-") as temporary:
        root = Path(temporary)
        (root / "config").mkdir()
        (root / "config" / "settings.json").write_text(json.dumps({"central_server_url": "http://old:18765"}), encoding="utf-8")
        client_root = Path(__file__).resolve().parents[1]
        if not (client_root / "src" / "local_agent.py").is_file():
            client_root = Path(__file__).resolve().parents[1] / "workbench" / "machine-dashboard-client"
        verify_size_limits(client_root)
        env = {**os.environ, "WORKBENCH_LOCAL_AGENT_LOG_MAX_BYTES": "100", "WORKBENCH_LOCAL_AGENT_LOG_BACKUPS": "2", "WORKBENCH_LOCAL_CODEX_ARGV": json.dumps([sys.executable, str(Path(__file__).resolve()), "--mock-codex"])}
        proc = subprocess.Popen([sys.executable, "-m", "src.local_agent", "--port", str(port), "--dashboard-url", "http://10.0.76.228:18888", "--data-dir", str(root)], cwd=client_root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            wait_ready(port)
            pid_path = root / "run" / "local-agent.pid"
            original_pid = pid_path.read_bytes()
            duplicate = subprocess.run(proc.args, cwd=client_root, env=env, capture_output=True, timeout=8)
            assert duplicate.returncode == 0 and b"Local Agent" in duplicate.stdout, duplicate
            assert proc.poll() is None and pid_path.read_bytes() == original_pid
            assert request(port, "/health")[1]["dashboard_url"] == "http://10.0.76.228:18888"
            from http.server import BaseHTTPRequestHandler, HTTPServer
            import threading
            class OtherService(BaseHTTPRequestHandler):
                def do_GET(self):
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b'{"ok":true,"service":"different","version":"1.1.3"}')
                def log_message(self, *args):
                    pass
            with HTTPServer(("127.0.0.1", 0), OtherService) as other:
                thread = threading.Thread(target=other.handle_request, daemon=True)
                thread.start()
                foreign = root / "foreign"
                result = subprocess.run([sys.executable, "-m", "src.local_agent", "--port",
                                         str(other.server_port), "--data-dir", str(foreign)],
                                        cwd=client_root, env=env, capture_output=True, timeout=8)
                assert result.returncode != 0 and not foreign.exists(), result
                thread.join(timeout=3)
                assert not thread.is_alive()
            headers = {"Origin":"http://127.0.0.1:18888","Content-Type":"application/json"}
            assert request(port, "/api/k1/clock", b"{}", headers)[0] == 404
            assert "central_server_url" not in json.loads((root / "config" / "settings.json").read_text(encoding="utf-8"))
            status, preflight = options(port, {"Origin": "http://127.0.0.1:18888", "Access-Control-Request-Method": "POST", "Access-Control-Request-Private-Network": "true"})
            assert status == 204 and preflight.get("Access-Control-Allow-Private-Network") == "true", preflight
            status, loopback = request(port, "/api/settings/storage", headers={"Origin": "http://127.0.0.1:18888"})
            assert status == 200 and loopback["ok"] is True, loopback
            # A new private-network workbench origin is paired automatically.
            status, paired = request(port, "/api/settings/storage", headers={"Origin": "http://192.168.1.10:18888"})
            assert status == 200 and paired["ok"] is True, paired
            assert json.loads((root / "config" / "settings.json").read_text(encoding="utf-8"))["dashboard_url"] == "http://192.168.1.10:18888"
            # Public origins must still be rejected.
            status, denied = request(port, "/api/settings/storage", headers={"Origin": "http://evil.example:18888"})
            assert status == 403, denied
            status, body = request(port, "/api/settings/storage", json.dumps({"storage_dir": str(root / "storage")}).encode(), {"Content-Type": "application/json", "Origin": "http://127.0.0.1:18888"})
            assert status == 200 and body["scope"] == "client-local", body
            config_path = root / "config" / "settings.json"
            assert config_path.is_file(), config_path
            assert Path(json.loads(config_path.read_text(encoding="utf-8"))["storage_dir"]).resolve() == (root / "storage").resolve()
            # Restart the real HTTP process without an explicit origin: both
            # the origin and directory must be restored from this client's file.
            proc.terminate()
            proc.wait(timeout=5)
            proc = subprocess.Popen([sys.executable, "-m", "src.local_agent", "--port", str(port), "--data-dir", str(root)], cwd=client_root, env={**env, "WORKBENCH_DASHBOARD_URL": ""}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            wait_ready(port)
            status, restored = request(port, "/api/settings/storage", headers={"Origin": "http://127.0.0.1:18888"})
            assert status == 200 and Path(restored["settings"]["storage_dir"]).resolve() == (root / "storage").resolve(), restored
            status, body = request(port, "/api/central-client/status", headers={"Origin": "http://evil.example"})
            assert status == 403, body
            status, missing = request(port, "/api/central-client/open", b"{}", {"Content-Type": "application/json", "Origin": "http://127.0.0.1:18888"})
            assert status == 400 and "尚未安装" in missing["error"], missing
            good = zip_bytes({"central-client/control_worker/client.py": "import json, pathlib, sys, time\npathlib.Path('worker-args.json').write_text(json.dumps(sys.argv))\ntime.sleep(30)\n", "central-client/VERSION": "1.0.0\n"})
            status, body = request(port, "/api/central-client/install", good, {"Content-Type": "application/zip", "Origin": "http://127.0.0.1:18888"})
            assert status == 200 and Path(body["client_dir"], "control_worker", "client.py").is_file(), body
            status, installed = request(port, "/api/central-client/status", headers={"Origin": "http://127.0.0.1:18888"})
            assert status == 200 and installed["version"] == "1.0.0", installed
            headers = {"Content-Type": "application/json", "Origin": "http://127.0.0.1:18888"}
            args_file = root / "storage" / "central-client" / "worker-args.json"
            for address in ("http://192.168.1.10:18765", "http://192.168.1.11:18766"):
                args_file.unlink(missing_ok=True)
                status, started = request(port, "/api/central-client/start", json.dumps({"central_server_url": address}).encode(), headers)
                assert status == 200, started
                for _ in range(40):
                    if args_file.is_file(): break
                    time.sleep(0.05)
                args = json.loads(args_file.read_text())
                assert args[args.index("--server") + 1] == address, args
                assert "central_server_url" not in json.loads(config_path.read_text(encoding="utf-8"))
                status, stopped = request(port, "/api/central-client/stop", b"{}", headers)
                assert status == 200, stopped
            missing_version = zip_bytes({"central-client/control_worker/client.py": "print('new')\n"})
            status, rejected_version = request(port, "/api/central-client/install", missing_version, {"Content-Type": "application/zip", "Origin": "http://127.0.0.1:18888"})
            assert status == 400 and "VERSION" in rejected_version["error"], rejected_version
            assert (root / "storage" / "central-client" / "VERSION").read_text(encoding="utf-8").strip() == "1.0.0"
            upgraded = zip_bytes({"central-client/control_worker/client.py": "print('updated')\n", "central-client/VERSION": "1.0.1\n"})
            status, upgraded_body = request(port, "/api/central-client/install", upgraded, {"Content-Type": "application/zip", "Origin": "http://127.0.0.1:18888"})
            assert status == 200, upgraded_body
            assert (root / "storage" / "central-client" / "VERSION").read_text(encoding="utf-8").strip() == "1.0.1"
            assert (root / "storage" / "central-client.previous" / "VERSION").read_text(encoding="utf-8").strip() == "1.0.0"
            bad = zip_bytes({"../escape.py": "x"})
            status, body = request(port, "/api/central-client/install", bad, {"Content-Type": "application/zip", "Origin": "http://127.0.0.1:18888"})
            assert status == 400 and not (root.parent / "escape.py").exists(), body
            assert not any(root.rglob("escape.py"))
            for _ in range(12):
                assert request(port, "/health")[0] == 200
            history = list((root / "logs").glob("local-agent.log.*"))
            assert len(history) == 2, history
            assert (root / "logs" / "local-agent.log").is_file()
            headers = {"Content-Type": "application/json", "Origin": "http://127.0.0.1:18888"}
            verify_uploads(port, headers, root)
            status, created = request(port, "/api/local-codex/tasks", json.dumps({"name": "timeout", "cwd": str(root)}).encode(), headers)
            assert status == 201, created
            task_id = created["task"]["id"]
            status, submitted = request(port, "/api/local-codex/task", json.dumps({"id": task_id, "prompt": "sleep", "timeout_seconds": 1, **UPLOAD}).encode(), headers)
            assert status == 202 and submitted["status"] == "running", submitted
            state = {}
            for _ in range(40):
                status, state = request(port, "/api/local-codex/task?task_id=" + task_id)
                if state.get("task", {}).get("status") == "timed_out":
                    break
                time.sleep(0.1)
            assert state.get("task", {}).get("status") == "timed_out", state
            assert not list((root / "run").glob("codex-*"))
            assert isinstance(state["task"].get("returncode"), int), state
            status, duplicate = request(port, "/api/local-codex/tasks", json.dumps({"name": "cancel", "cwd": str(root)}).encode(), headers)
            assert status == 201, duplicate
            cancel_id = duplicate["task"]["id"]
            status, started = request(port, "/api/local-codex/task", json.dumps({"id": cancel_id, "prompt": "sleep", "timeout_seconds": 30, **UPLOAD}).encode(), headers)
            assert status == 202, started
            status, rejected = request(port, "/api/local-codex/task", json.dumps({"id": cancel_id, "prompt": "again", "timeout_seconds": 30}).encode(), headers)
            assert status == 400 and "正在执行" in rejected["error"], rejected
            status, cancelled = request(port, "/api/local-codex/task/cancel", json.dumps({"id": cancel_id}).encode(), headers)
            assert status == 200, cancelled
            final = {}
            for _ in range(40):
                status, final = request(port, "/api/local-codex/task?task_id=" + cancel_id)
                if final.get("task", {}).get("status") == "cancelled":
                    break
                time.sleep(0.1)
            assert final.get("task", {}).get("status") == "cancelled", final
            assert not list((root / "run").glob("codex-*"))
            status, persisted = request(port, "/api/local-codex/tasks")
            saved = next(item for item in persisted["tasks"] if item["id"] == cancel_id)
            assert saved["status"] == "cancelled", saved
            print("local agent isolated checks passed")
        finally:
            proc.terminate()
            proc.wait(timeout=5)
            with socket.socket() as probe:
                probe.settimeout(0.2)
                assert probe.connect_ex(("127.0.0.1", port)) != 0

if __name__ == "__main__":
    if "--mock-codex" in sys.argv:
        mock_codex()
    else:
        main()
