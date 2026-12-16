import base64
import io
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from core import storage, server_codex
from integrations.codex_cli import CodexCliClient, CodexCliError
from view import ViewContext, router
from view.codex_images import chat_images
with patch("view.logging.get_logger"), patch("core.Log.log_helper.get_view_logger"):
    from view import central_ai_view, server_codex_view, package_error_analysis_view
    from package_error_analysis import pipeline

PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="


class ImageTests(unittest.TestCase):
    def test_arguments_and_cleanup(self):
        urls = [PNG, GIF] * 12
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
            self.dispatch("/api/package-error-analysis/chat", images=urls, task_id="t")
            self.assertEqual(execute.call_args.kwargs["images"], expected)
            self.assertEqual(execute.call_args.kwargs["session_id"], "abc")
            self.assertNotIn("base64", str(task))
        with patch.object(server_codex, "submit", return_value=True) as submit:
            self.dispatch(server_codex_view.SESSIONS + "/s", images=urls)
            self.assertEqual(submit.call_args.args[-1], expected)
