import base64
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from core import chat_limits, storage, server_codex
from integrations.codex_cli import CodexCliClient, CodexCliError
from view import ViewContext, router
from view.codex_images import chat_images, chat_input, with_text_files
with patch("view.logging.get_logger"), patch("core.Log.log_helper.get_view_logger"):
    from view import central_ai_view, server_codex_view, package_error_analysis_view, openai_agent_view
    from package_error_analysis import pipeline

PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="


class ImageTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.settings = Path(root.name) / "server-settings.json"
        path = patch.object(storage, "get_user_settings_path", return_value=self.settings)
        path.start()
        self.addCleanup(path.stop)

    def configure(self, limits):
        value = {"chat_attachment_limits": limits, "unrelated": "private"}
        self.settings.write_text(json.dumps(value), encoding="utf-8")

    def test_arguments_and_cleanup(self):
        urls = [PNG, GIF] * 10
        images = chat_images({"images": urls})
        with tempfile.TemporaryDirectory() as root, patch.object(storage, "RUN_DIR", Path(root)):
            existing = Path(root) / "local image.png"
            existing.write_bytes(images[0][1])
            def launch(args, **kwargs):
                paths = [Path(args[i+1]) for i, arg in enumerate(args) if arg == "--image"]
                self.assertTrue(paths[0].samefile(existing))
                self.assertEqual([p.read_bytes() for p in paths[1:]],
                                 [base64.b64decode(u.split(",")[1]) for u in urls])
                if "resume" in args:
                    raise OSError("stub failure")
                proc = Mock(pid=1, stdout=io.StringIO('{"item":{"type":"agent_message","text":"ok"}}\n'))
                proc.wait.return_value = proc.poll.return_value = 0
                return proc
            with patch("subprocess.Popen", side_effect=launch):
                client = CodexCliClient(executable="fake", model="stub")
                options = dict(cwd=root, images=images, image_paths=[existing])
                self.assertEqual(client.execute("test", **options).text, "ok")
                self.assertEqual(list(Path(root).iterdir()), [existing])
                with self.assertRaisesRegex(CodexCliError, "stub failure"):
                    client.execute("test", session_id="abc", **options)
                self.assertEqual(list(Path(root).iterdir()), [existing])

    def dispatch(self, path, **body):
        req = Mock(command="POST", current_user={"id": 1}, wfile=io.BytesIO(),
                   headers={"X-Workbench-Action": "server-codex"})
        self.assertTrue(router.dispatch(ViewContext(req, path, body, "POST", None)))
        return req

    def test_invalid(self):
        for value in (None, "file", [123], ["C:/private"], ["data:image/png;base64,!!!"], [GIF.replace("gif", "png")]):
            with self.assertRaises(ValueError):
                chat_images({"images": value})
        with patch("intelligent_maintenance.incidents.report_exception"), self.assertRaises(ValueError):
            self.dispatch("/api/central-ai/chat-stream", images=["file:///invalid"])

    def test_file_boundaries_and_malformed_requests(self):
        valid = {"name": "日志.txt", "data": "YQ=="}
        for value in [None, {}, [valid] * 33, [None], [dict(valid, data="!!!")],
                      [dict(valid, data="")], [dict(valid, path="x")],
                      *[[dict(valid, name=name)] for name in ("", "..", "C:foo", "../foo", r"..\foo", "a\0b")]]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                chat_input({"files": value})
        self.assertEqual(len(chat_input({"files": [valid] * 32})[2]), 32)
        with patch("intelligent_maintenance.incidents.report_exception"), patch.object(CodexCliClient, "execute") as execute:
            with self.assertRaisesRegex(ValueError, "UTF-8"):
                self.dispatch("/api/central-ai/chat-stream", files=[dict(valid, data="/w==")])
            execute.assert_not_called()
        with self.assertRaisesRegex(ValueError, "12 万"):
            with_text_files("", [("a", b"x" * 120000), ("b", b"y")])

    def test_picture_size_and_count_are_checked_before_decoding(self):
        size = 10 * chat_limits.MIB
        raw = b"GIF89a" + bytes(size - 6)
        prefix = "data:image/gif;base64,"
        picture = prefix + base64.b64encode(raw).decode()
        self.assertEqual(len(chat_images({"images": [picture]})[0][1]), size)
        too_big = prefix + base64.b64encode(raw + b"x").decode()
        with patch("view.codex_images.base64.b64decode") as decode:
            with self.assertRaisesRegex(ValueError, "10 MiB"):
                chat_input({"images": [too_big]})
            with self.assertRaisesRegex(ValueError, "20 张"):
                chat_input({"images": [PNG] * 21})
            decode.assert_not_called()

    def test_configured_limits_and_request_envelope(self):
        self.configure({"total_mib": 1, "max_images": 1, "max_files": 1, "max_text_chars": 2})
        self.assertEqual(chat_limits.current(), {
            "total_mib": 1, "image_mib": 10, "max_images": 1, "max_files": 1, "max_text_chars": 2,
        })
        chat_limits.check_request_size(2 * chat_limits.MIB)
        with self.assertRaisesRegex(ValueError, "1 MiB"):
            chat_limits.check_request_size(2 * chat_limits.MIB + 1)
        image_size = len(chat_images({"images": [PNG]})[0][1])
        data = bytes(chat_limits.MIB - image_size)
        def document(raw):
            return {"name": "log", "data": base64.b64encode(raw).decode()}
        self.assertEqual(chat_input({"images": [PNG], "files": [document(data)]})[2][0][1], data)
        with self.assertRaisesRegex(ValueError, "合计不能超过 1 MiB"):
            chat_input({"images": [PNG], "files": [document(data + b"x")]})
        with self.assertRaisesRegex(ValueError, "1 个文件"):
            chat_input({"files": [document(b"x")] * 2})
        self.assertIn("中😀", chat_input({"files": [document("中😀".encode())]}, text_only=True)[0])
        with self.assertRaisesRegex(ValueError, "2 个字符"):
            chat_input({"files": [document("中😀文".encode())]}, text_only=True)
        with patch("intelligent_maintenance.incidents.report_exception"), patch.object(server_codex, "submit") as submit:
            with self.assertRaisesRegex(ValueError, "1 张"):
                self.dispatch(server_codex_view.SESSIONS + "/id", images=[PNG, GIF])
            submit.assert_not_called()
        self.configure({"max_images": 2})
        self.assertEqual(len(chat_images({"images": [PNG, GIF]})), 2)

    def test_invalid_limits_never_disable_plain_messages_or_relax_uploads(self):
        with patch("core.chat_limits.get_default_logger"):
            for values in (False, {"typo": 1}, {"max_images": 0}, {"max_files": True},
                           {"image_mib": -1}, {"total_mib": 1.5}, {"max_text_chars": "200"}):
                self.configure(values)
                self.assertIsNone(chat_limits.current())
                with self.assertRaisesRegex(ValueError, "配置无效"):
                    chat_input({"images": [PNG]})
                self.assertEqual(chat_input({"message": "ok", "images": []}), ("ok", (), ()))

    def test_binary_files_do_not_use_client_paths_and_are_removed(self):
        payload = [("同名.pdf", b"\x00\xff\x01"), ("同名.pdf", b"second")]
        seen = []
        with tempfile.TemporaryDirectory() as root, patch.object(storage, "RUN_DIR", Path(root)):
            def inspect_prompt(prompt):
                records = json.loads(prompt.splitlines()[-1])
                paths = [Path(row["path"]) for row in records]
                self.assertEqual([row["name"] for row in records], [name for name, _ in payload])
                self.assertEqual(len(set(paths)), 2)
                self.assertTrue(all(p.is_relative_to(Path(root).resolve()) and p.suffix == ".pdf" for p in paths))
                self.assertEqual([p.read_bytes() for p in paths], [data for _, data in payload])
                seen.extend(paths)
            for session_id, status in [(None, 0), ("thread", 1)]:
                proc = Mock(pid=1, stdout=io.StringIO(
                    '{"item":{"type":"command_execution","aggregated_output":"private"}}\n'
                    '{"item":{"type":"agent_message","text":"ok"}}\n'))
                proc.stdin.write.side_effect = inspect_prompt
                proc.wait.return_value = proc.poll.return_value = status
                client = CodexCliClient(executable="fake", model="stub")
                progress = []
                options = dict(cwd=root, files=payload, images=chat_images({"images": [PNG]}),
                               session_id=session_id, on_event=progress.append)
                with patch("subprocess.Popen", return_value=proc) as launch:
                    if status:
                        with self.assertRaises(CodexCliError):
                            client.execute("test", **options)
                    else:
                        self.assertEqual(client.execute("test", **options).text, "ok")
                    self.assertIn("--image", launch.call_args.args[0])
                    self.assertNotIn("private", str(progress))
                self.assertEqual(list(Path(root).iterdir()), [])
        self.assertEqual(len(seen), 4)

    def test_file_routes_preserve_bytes_and_history_labels(self):
        content = "只有本轮可读的文件正文"
        file = {"name": "编译日志.txt", "data": base64.b64encode(content.encode()).decode()}
        files = ((file["name"], content.encode()),)
        result = SimpleNamespace(text="ok", events=[{"type": "thread.started", "thread_id": "abc"}])
        task = dict(status="completed", codex_session_id="abc", log_path="a.log")
        manager = Mock()
        process = manager._entry.return_value.process
        process.chat.return_value = "ok"
        server = SimpleNamespace(CENTER_PORT=18765, PROCESS_MANAGER=manager)
        with patch.object(CodexCliClient, "execute", return_value=result) as execute, \
             patch.dict(sys.modules, server=server), patch.object(pipeline, "_load", return_value=task), \
             patch.object(pipeline, "_save"):
            self.dispatch("/api/central-ai/chat-stream", files=[file], images=[PNG])
            self.assertIn(content, execute.call_args.args[0])
            self.assertEqual(execute.call_args.kwargs["images"], chat_images({"images": [PNG]}))
            self.dispatch("/api/package-error-analysis/chat", task_id="t", files=[file])
            self.assertEqual(task["chat"][0]["event_start"], 0)
            self.assertEqual(execute.call_args.kwargs["files"], files)
            self.assertIn(file["name"], task["chat"][0]["text"])
            self.assertNotIn(file["data"], str(task))
            self.assertNotIn(content, str(task))
            self.dispatch("/api/openai-agent/chat", model="example", files=[file], images=[PNG])
            parts = process.chat.call_args.args[0][0]["content"]
            self.assertIn(content, parts[0]["text"])
            self.assertEqual(parts[1], {"type": "input_image", "image_url": PNG})
            self.dispatch("/api/openai-agent/chat", message="plain")
            self.assertEqual(process.chat.call_args.args[0], "plain")
        with patch.object(server_codex, "repo") as repo, patch.object(server_codex.threading, "Thread") as worker, \
             patch.object(server_codex, "_active_sessions", set()):
            repo.get.return_value = {"messages": [], "codex_session_id": None}
            self.dispatch(server_codex_view.SESSIONS + "/s", files=[file])
            self.assertEqual(worker.call_args.kwargs["args"][-1], files)
            saved = repo.save_messages.call_args.args[-1]
            self.assertIn(file["name"], saved[0]["text"])
            self.assertNotIn(content, str(saved))
            self.assertNotIn(file["data"], str(saved))

    def test_chat_routes(self):
        urls = [PNG, GIF]
        expected = chat_images({"images": urls})
        task = dict(status="completed", codex_session_id="abc", log_path="a.log")
        result = SimpleNamespace(text="ok", events=[{"type":"thread.started","thread_id":"abc"}])
        with patch.object(CodexCliClient, "execute", return_value=result) as execute, \
             patch.dict(sys.modules, server=SimpleNamespace(CENTER_PORT=18765)), \
             patch.object(pipeline, "_load", return_value=task), patch.object(pipeline, "_save"):
            for endpoint in ("chat", "chat-stream"):
                self.dispatch("/api/central-ai/" + endpoint, images=urls)
                self.assertEqual(execute.call_args.kwargs["images"], expected)
                self.assertEqual(execute.call_args.kwargs["idle_timeout"], 180)
            task["events"] = [{"message": "Codex 上轮日志"}]
            self.dispatch("/api/package-error-analysis/chat", images=urls, task_id="t")
            self.assertEqual(task["chat"][0]["event_start"], 1)
            self.assertEqual(execute.call_args.kwargs["images"], expected)
            self.assertEqual(execute.call_args.kwargs["session_id"], "abc")
            self.assertNotIn("base64", str(task))
        with patch.object(server_codex, "submit", return_value=True) as submit:
            self.dispatch(server_codex_view.SESSIONS + "/s", images=urls)
            self.assertEqual(submit.call_args.args[-1], expected)
