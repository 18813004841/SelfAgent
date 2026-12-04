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

    def test_other_account_cannot_rename_or_delete(self):
        path = '/' + self.session
        self.assertEqual(self.call('POST', path + '/rename', {'title': 'other'}, user=2)[0], 404)
        self.assertEqual(self.call('POST', path + '/delete', {}, user=2)[0], 404)
        self.assertEqual(server_codex.repo.get(1, self.session)['title'], 'original')

    def test_running_session_delete_is_rejected(self):
        with patch.object(server_codex, '_active_session', self.session):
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
            self.assertEqual(self.call('GET', path, user=2)[0], 404)
            emit({'type': 'item.completed', 'item': {
                'type': 'command_execution', 'command': 'check', 'status': 'completed',
                'aggregated_output': 'passed'}})
            raise server_codex.CodexCliError('failed')
        with patch.object(server_codex, '_active_session', self.session), \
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
