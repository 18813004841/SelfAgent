import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from core import storage, server_codex
from view import router, ViewContext
with patch('view.logging.get_logger', return_value=Mock()):
    from view import server_codex_view


class CliDiscoveryTest(unittest.TestCase):
    def test_mac_cli_version_selection(self):
        from integrations.codex_cli import client
        with patch.object(client.sys, "platform", "darwin"), patch.dict(
                client.os.environ, {"WORKBENCH_CODEX_EXECUTABLE": ""}), patch.object(
                client.shutil, "which", side_effect=lambda name: name), patch.object(
                client.subprocess, "run") as run:
            cli = client.CodexCliClient()
            for current, bundled, expected in [
                ("0.99.0", "0.178.0-alpha.5", client._CHATGPT_CLI),
                ("0.178.0", "0.178.0-alpha.5", "codex"),
                ("0.180.0", "0.178.0", "codex"),
                ("unknown", "0.178.0", "codex"),
            ]:
                with self.subTest(current=current):
                    run.side_effect = [SimpleNamespace(stdout="codex-cli " + version)
                                       for version in (current, bundled)]
                    self.assertEqual(cli.resolve_executable(), expected)
            run.side_effect = [SimpleNamespace(stdout="codex-cli 0.148.0"), OSError()]
            self.assertEqual(cli.resolve_executable(), "codex")
            client.os.environ["WORKBENCH_CODEX_EXECUTABLE"] = "pinned"
            self.assertEqual(client.CodexCliClient().resolve_executable(), "pinned")


class SessionRoutesTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        for target, value in [
            ('DB_PATH', Path(temp.name) / 'state.db'),
            ('USER_ROOT', Path(temp.name)),
        ]:
            replacement = patch.object(storage, target, value)
            replacement.start()
            self.addCleanup(replacement.stop)
        logger = patch.object(server_codex_view, 'logger', Mock())
        logger.start()
        self.addCleanup(logger.stop)
        self.session = self.call('POST', '', {'title': 'original'})[1]['id']

    def call(self, method, suffix, body=None, user=1, headers=None):
        request = SimpleNamespace(
            current_user={'id': user}, command=method,
            headers={'X-Workbench-Action': 'server-codex'} if headers is None else headers,
            send_json=Mock(),
        )
        self.assertTrue(router.dispatch(ViewContext(
            request, server_codex_view.SESSIONS + suffix, body, method, None,
        )))
        return request.send_json.call_args.args

    def settings_request(self, method="GET", body=None, action="server-codex"):
        request = SimpleNamespace(current_user={"id": 1}, command=method,
                                  headers={"X-Workbench-Action": action}, send_json=Mock())
        self.assertTrue(router.dispatch(ViewContext(
            request, server_codex_view.SETTINGS, body, method, None)))
        return request.send_json.call_args.args

    def test_model_settings_and_cli_arguments(self):
        from integrations.codex_cli import CodexCliClient
        path = storage.USER_ROOT / "settings.json"
        client = CodexCliClient(executable="fake")
        def arguments(**kwargs):
            with patch("subprocess.Popen", side_effect=OSError("stub")) as start:
                with self.assertRaisesRegex(server_codex_view.CodexCliError, "stub"):
                    client.execute("probe", cwd=storage.USER_ROOT, **kwargs)
                return start.call_args.args[0]
        with patch.object(storage, "get_user_settings_path", return_value=path), patch.object(
                server_codex_view.models, "model_list", return_value=(["a", "b"], "a")):
            storage.save_settings({**storage.default_settings(), "other": 42})
            self.assertEqual(self.settings_request()[1]["cli_default"], "a")
            self.assertNotIn("-m", arguments())
            self.assertEqual(self.settings_request("POST", {"model": "b"})[0], 200)
            self.assertEqual(self.settings_request()[1]["model"], "b")
            self.assertEqual(storage.get_settings()["other"], 42)
            self.assertEqual(arguments()[-2:], ["-m", "b"])
            self.assertEqual(arguments(session_id="test")[-2:], ["-m", "b"])
            self.assertNotIn("-m", arguments(config_overrides={"model": '"a"'}))
            client.model = "a"
            self.assertEqual(arguments()[-2:], ["-m", "a"])
            client.model = None
            for body in [None, {}, {"model": True}, {"model": "bad"}, {"model": "", "other": 1}]:
                self.assertEqual(self.settings_request("POST", body)[0], 400)
            self.assertEqual(self.settings_request("POST", {"model": ""}, action="")[0], 400)
            self.assertEqual(self.settings_request()[1]["model"], "b")
            self.assertEqual(self.settings_request("POST", {"model": ""})[0], 200)
            self.assertNotIn("-m", arguments())

    def test_refresh_expands_choices_without_changing_saved_model(self):
        path = storage.USER_ROOT / "settings.json"
        with patch.object(storage, "get_user_settings_path", return_value=path), patch.object(
                server_codex_view.models, "model_list", side_effect=[
                    (["old"], "new"), (["new", "old"], "new")]):
            storage.save_settings({**storage.default_settings(), "codex_cli_model": "old"})
            before = path.read_bytes()
            self.assertEqual(self.settings_request()[1]["models"], ["old"])
            self.assertEqual(self.settings_request(), (200, {
                "ok": True, "models": ["new", "old"], "model": "old", "cli_default": "new"}))
            self.assertEqual(path.read_bytes(), before)

    def test_model_list_failure(self):
        with patch.object(server_codex_view.models, "model_list",
                          side_effect=server_codex_view.CodexCliError("unavailable")):
            self.assertEqual(self.settings_request(), (503, {"ok": False, "error": "unavailable"}))

    def test_model_rejection_is_actionable_for_text_and_images_without_replaying(self):
        detail = json.dumps({"status": 400, "error": {
            "code": "model_not_found", "message": "private provider response"}})
        for event, images in [
            ({"type": "error", "message": detail}, ()),
            ({"type": "turn.failed", "error": {"message": detail}}, (("png", b"image"),)),
            ({"type": "turn.failed", "error": {"subreason": "model_not_in_accessible_catalog"}}, ()),
        ]:
            with self.subTest(event=event):
                failure = server_codex.CodexCliError("private provider response")
                failure.events = [event]

                def execute(*args, **kwargs):
                    kwargs["on_event"](event)
                    raise failure

                logger = Mock()
                with patch.object(server_codex, "get_default_logger", return_value=logger), \
                     patch.object(server_codex.CodexCliClient, "execute", side_effect=execute) as run:
                    server_codex._run_turn(1, self.session, None, [{"role": "user", "text": "probe"}], images)
                run.assert_called_once()
                saved = self.call("GET", "/" + self.session)[1]["session"]
                self.assertEqual(saved["messages"][-1]["role"], "error")
                self.assertIn("服务器设置", saved["messages"][-1]["text"])
                self.assertIn("模型", saved["messages"][-1]["text"])
                self.assertNotIn("private provider response", str(saved))
                self.assertNotIn("private provider response", str(logger.mock_calls))
                self.assertIn("model_unavailable", str(logger.error.call_args))

    def test_unrelated_failures_do_not_suggest_switching_models(self):
        failure = server_codex.CodexCliError("model_not_found in command output")
        failure.events = [
            {"type": "output", "text": "model_not_found"},
            {"type": "error", "message": "connection closed"},
            {"type": "turn.failed", "error": {"message": '{"error":{"code":"invalid_image"}}'}},
        ]
        with patch.object(server_codex, "get_default_logger", return_value=Mock()), \
             patch.object(server_codex.CodexCliClient, "execute", side_effect=failure):
            server_codex._run_turn(1, self.session, None, [{"role": "user", "text": "probe"}], (("png", b"image"),))
        saved = self.call("GET", "/" + self.session)[1]["session"]
        self.assertIn("图文请求失败", saved["messages"][-1]["text"])
        self.assertNotIn("model_not_found", str(saved))

    def test_rename_preserves_messages_and_binding_then_delete(self):
        repo = server_codex.repo
        repo.save_messages(1, self.session, [{'role': 'assistant', 'text': 'saved'}])
        repo.bind_codex(1, self.session, 'bound-id')
        path = '/' + self.session
        self.assertEqual(self.call('POST', path + '/rename', {'title': ' new '})[1]['title'], 'new')
        stored = repo.get(1, self.session)
        self.assertEqual(stored['codex_session_id'], 'bound-id')
        self.assertEqual(stored['messages'][0]['text'], 'saved')
        self.assertEqual(self.call('GET', path)[1]['session']['title'], 'new')
        self.assertEqual(self.call('POST', path + '/delete', {})[0], 200)
        self.assertEqual(self.call('GET', path)[0], 404)
        self.assertEqual(self.call('GET', '')[1]['sessions'], [])
        self.assertEqual(self.call('POST', path + '/delete', {})[0], 404)

    def test_other_account_sees_and_can_rename(self):
        path = '/' + self.session
        self.assertEqual(self.call('GET', path, user=2)[1]['session']['title'], 'original')
        self.assertEqual(self.call('POST', path + '/rename', {'title': 'other'}, user=2)[1]['title'], 'other')
        self.assertEqual(self.call('GET', '', user=2)[1]['sessions'][0]['id'], self.session)

    def test_running_session_delete_is_rejected(self):
        with patch.object(server_codex, '_active_sessions', {self.session}):
            with self.assertRaisesRegex(RuntimeError, '正在执行'):
                self.call('POST', '/' + self.session + '/delete', {})
            self.assertEqual(self.call('POST', '/' + self.session + '/rename', {'title': 'running'})[0], 200)
            other = self.call('POST', '', {'title': 'idle'})[1]['id']
            self.assertEqual(self.call('POST', '/' + other + '/delete', {})[0], 200)
        self.assertIsNotNone(server_codex.repo.get(1, self.session))

    def test_progress_available_during_execution_and_retained_on_failure(self):
        from uuid import uuid4
        path = '/' + self.session
        messages = [{"role": "user", "text": "maintain"}]
        server_codex.repo.save_messages(1, self.session, messages)
        def execute(*args, **kwargs):
            emit = kwargs['on_event']
            emit({'type': 'thread.started', 'thread_id': str(uuid4())})
            emit({'type': 'turn.started'})
            emit({'type': 'item.started', 'item': {
                'type': 'command_execution', 'command': 'check', 'status': 'in_progress'}})
            during = self.call('GET', path)[1]['session']
            self.assertTrue(during['running'])
            self.assertEqual(during['messages'][0]['progress'][-1]['text'], '命令：check')
            self.assertEqual(self.call('GET', path, user=2)[0], 200)
            emit({'type': 'item.completed', 'item': {
                'type': 'command_execution', 'command': 'check', 'status': 'completed',
                'aggregated_output': 'passed'}})
            raise server_codex.CodexCliError('failed')
        with patch.object(server_codex, '_active_sessions', {self.session}), \
             patch.object(server_codex, 'get_default_logger', return_value=Mock()), \
             patch.object(server_codex.CodexCliClient, 'execute', side_effect=execute):
            server_codex._run_turn(1, self.session, None, messages)
            after = self.call('GET', path)[1]['session']
            self.assertFalse(after['running'])
            self.assertEqual(after['messages'][-1]['role'], 'error')
            self.assertIn('passed', after['messages'][0]['progress'][-1]['text'])

    def test_progress_success_and_legacy_message_compatibility(self):
        from uuid import uuid4
        messages = [{'role': 'assistant', 'text': 'old'}, {'role': 'user', 'text': 'next'}]
        def execute(*args, **kwargs):
            emit = kwargs['on_event']
            emit({'type': 'thread.started', 'thread_id': str(uuid4())})
            for _ in range(205):
                emit({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': 'x' * 1500}})
            return SimpleNamespace(text='done')
        with patch.object(server_codex, 'get_default_logger', return_value=Mock()), \
             patch.object(server_codex.CodexCliClient, 'execute', side_effect=execute):
            server_codex._run_turn(1, self.session, None, messages)
        saved = self.call('GET', '/' + self.session)[1]['session']['messages']
        self.assertNotIn('progress', saved[0])
        self.assertEqual(len(saved[1]['progress']), 200)
        self.assertEqual(len(saved[1]['progress'][0]['text']), 1200)
        self.assertEqual(saved[-1], {'role': 'assistant', 'text': 'done'})

    def test_distinct_sessions_execute_concurrently(self):
        import threading
        from uuid import uuid4
        second = self.call('POST', '', {'title': 'second'})[1]['id']
        started = {name: threading.Event() for name in ('first', 'second')}
        release = {name: threading.Event() for name in started}
        threads = []
        real_thread = threading.Thread
        def make_thread(**kwargs):
            thread = real_thread(**kwargs)
            threads.append(thread)
            return thread
        def execute(prompt, **kwargs):
            name = prompt.split('\n\n')[-1]
            kwargs['on_event']({'type': 'thread.started', 'thread_id': str(uuid4())})
            started[name].set()
            if not release[name].wait(5):
                raise RuntimeError('test execution timed out')
            if name == 'first':
                raise server_codex.CodexCliError('first failed')
            return SimpleNamespace(text=name + ' done')
        with patch.object(server_codex, '_active_sessions', set()), \
             patch.object(server_codex, 'get_default_logger', return_value=Mock()), \
             patch.object(server_codex.threading, 'Thread', side_effect=make_thread), \
             patch.object(server_codex.CodexCliClient, 'execute', side_effect=execute):
            try:
                self.assertEqual(self.call('POST', '/' + self.session, {'message': 'first'})[0], 202)
                self.assertTrue(started['first'].wait(3))
                self.assertEqual(self.call('POST', '/' + second, {'message': 'second'})[0], 202)
                self.assertTrue(started['second'].wait(3))
                for session_id in (self.session, second):
                    self.assertTrue(self.call('GET', '/' + session_id)[1]['session']['running'])
                    with self.assertRaisesRegex(RuntimeError, '当前会话'):
                        self.call('POST', '/' + session_id, {'message': 'duplicate'})
                    with self.assertRaisesRegex(RuntimeError, '正在执行'):
                        self.call('POST', '/' + session_id + '/delete', {})
                release['first'].set()
                threads[0].join(3)
                self.assertFalse(threads[0].is_alive())
                self.assertFalse(self.call('GET', '/' + self.session)[1]['session']['running'])
                self.assertTrue(self.call('GET', '/' + second)[1]['session']['running'])
                release['second'].set()
                threads[1].join(3)
                self.assertFalse(threads[1].is_alive())
                self.assertEqual(self.call('GET', '/' + self.session)[1]['session']['messages'][-1]['role'], 'error')
                final = self.call('GET', '/' + second)[1]['session']
                self.assertFalse(final['running'])
                self.assertEqual(final['messages'][-1]['text'], 'second done')
            finally:
                for event in release.values():
                    event.set()
                for thread in threads:
                    thread.join(5)

    def test_thread_start_failure_preserves_other_running_sessions(self):
        with patch.object(server_codex, '_active_sessions', {'other'}), \
             patch.object(server_codex.threading, 'Thread') as thread:
            thread.return_value.start.side_effect = RuntimeError('cannot start')
            with self.assertRaisesRegex(RuntimeError, 'cannot start'):
                self.call('POST', '/' + self.session, {'message': 'start'})
            self.assertEqual(server_codex._active_sessions, {'other'})
            self.assertTrue(self.call('GET', '/' + self.session)[1]['session']['interrupted'])

    def test_invalid_requests_do_not_change_session(self):
        path = '/' + self.session
        for title in ['', ' ' * 3, 'x' * 101, 123]:
            with self.assertRaises(ValueError):
                self.call('POST', path + '/rename', {'title': title})
        with self.assertRaises(ValueError):
            self.call('POST', path + '/delete', {'id': self.session})
        self.assertEqual(self.call('POST', path + '/delete', {}, headers={})[0], 400)
        self.assertIsNotNone(server_codex.repo.get(1, self.session))


if __name__ == '__main__':
    unittest.main()
