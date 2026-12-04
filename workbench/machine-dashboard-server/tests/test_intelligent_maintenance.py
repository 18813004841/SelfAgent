import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from core import storage
from intelligent_maintenance import files, incidents, service
from view import router, ViewContext
with patch('view.logging.get_logger', return_value=Mock()):
    from view import intelligent_maintenance_view as view


class MaintenanceTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name).resolve()
        self.root = self.base / 'source'
        self.root.mkdir()
        subprocess.run(['git', 'init', '--quiet', str(self.root)], check=True)
        (self.root / 'module.py').write_text('value = 1\n')
        subprocess.run(['git', '-C', str(self.root), 'add', '.'], check=True)
        for target, attribute, value in [
            (storage, 'DB_PATH', self.base / 'state.db'),
            (storage, 'USER_ROOT', self.base / 'user'),
            (service, 'ROOT', self.root), (incidents, 'ROOT', self.root),
            (service, 'get_default_logger', Mock(return_value=Mock())),
            (incidents, 'get_default_logger', Mock(return_value=Mock())),
            (view, 'logger', Mock()),
        ]:
            replacement = patch.object(target, attribute, value)
            replacement.start()
            self.addCleanup(replacement.stop)

    def incident(self, kind=TypeError):
        try:
            exec(compile('raise kind("password=secret")', str(self.root / 'module.py'), 'exec'), {'kind': kind})
        except Exception as error:
            return incidents.report_exception('test_feature', error)

    def execute(self, prompt, **kwargs):
        self.assertNotIn('session_id', kwargs)
        self.assertNotEqual(kwargs['cwd'], self.root)
        self.assertNotIn('secret', prompt)
        kwargs['on_event']({'type': 'thread.started', 'thread_id': str(uuid4())})
        (kwargs['cwd'] / 'module.py').write_text('value = 2\n')
        (kwargs['cwd'] / 'new.py').write_text('new = True\n')
        kwargs['on_event']({'type': 'turn.completed'})
        return SimpleNamespace(text='修复完成；模拟验证通过')

    def repair(self, execute=None):
        key = self.incident()
        with patch.object(service.CodexCliClient, 'execute', side_effect=execute or self.execute):
            service.run(service.claim())
        return key

    def test_new_session_history_apply_and_rollback(self):
        key = self.repair()
        item = service.history()['items'][0]
        self.assertEqual(item['status'], 'completed')
        self.assertTrue(item['session_id'])
        self.assertNotIn('changes_json', item)
        self.assertEqual((self.root / 'module.py').read_text(), 'value = 2\n')
        self.assertTrue((self.root / 'new.py').exists())
        service.rollback(key)
        service.rollback(key)  # idempotent
        self.assertEqual((self.root / 'module.py').read_text(), 'value = 1\n')
        self.assertFalse((self.root / 'new.py').exists())
        self.assertEqual(service.history()['items'][0]['status'], 'rolled_back')

    def test_external_failures_are_not_code_faults_and_duplicates_coalesce(self):
        self.assertIsNone(self.incident(ValueError))
        self.assertIsNone(self.incident(ConnectionError))
        key = self.incident()
        self.assertEqual(self.incident(), key)
        self.assertEqual(len(service.history()['items']), 1)
        self.assertNotIn('secret', service.history()['items'][0]['incident'])

    def test_disable_and_queue_serialization(self):
        service.set_enabled(False)
        self.assertIsNone(self.incident())
        service.set_enabled(True)
        self.incident()
        self.assertIsNotNone(service.claim())
        self.incident(AttributeError)
        self.assertIsNone(service.claim())
        with self.assertRaises(ValueError):
            service.set_enabled('false')

    def test_failure_does_not_apply_partial_cli_changes(self):
        def failure(prompt, **kwargs):
            self.execute(prompt, **kwargs)
            raise RuntimeError('secret')
        self.repair(failure)
        self.assertEqual((self.root / 'module.py').read_text(), 'value = 1\n')
        self.assertEqual(service.history()['items'][0]['status'], 'failed')
        self.assertNotIn('secret', service.history()['items'][0]['summary'])

    def test_syntax_gate_rejects_bad_python(self):
        def invalid(prompt, **kwargs):
            result = self.execute(prompt, **kwargs)
            (kwargs['cwd'] / 'module.py').write_text('def invalid(')
            return result
        self.repair(invalid)
        self.assertEqual(service.history()['items'][0]['status'], 'failed')
        self.assertEqual((self.root / 'module.py').read_text(), 'value = 1\n')

    def test_no_changes_closes_session_without_rollback(self):
        def no_change(prompt, **kwargs):
            kwargs['on_event']({'type': 'thread.started', 'thread_id': str(uuid4())})
            kwargs['on_event']({'type': 'turn.completed'})
            return SimpleNamespace(text='无需修改')
        self.repair(no_change)
        item = service.history()['items'][0]
        self.assertEqual(item['status'], 'no_changes')
        self.assertFalse(item['can_rollback'])

    def test_rollback_rejects_subsequent_edits_before_any_write(self):
        key = self.repair()
        (self.root / 'module.py').write_text('later = 3\n')
        with self.assertRaisesRegex(RuntimeError, '后续修改'):
            service.rollback(key)
        self.assertTrue((self.root / 'new.py').exists())
        self.assertEqual((self.root / 'module.py').read_text(), 'later = 3\n')

    def test_concurrent_live_edit_is_not_overwritten(self):
        def concurrent(prompt, **kwargs):
            result = self.execute(prompt, **kwargs)
            (self.root / 'module.py').write_text('later = 3\n')
            return result
        self.repair(concurrent)
        self.assertEqual((self.root / 'module.py').read_text(), 'later = 3\n')
        self.assertFalse((self.root / 'new.py').exists())

    def test_deleted_file_restored(self):
        def deletion(prompt, **kwargs):
            result = self.execute(prompt, **kwargs)
            (kwargs['cwd'] / 'module.py').unlink()
            return result
        key = self.repair(deletion)
        self.assertFalse((self.root / 'module.py').exists())
        service.rollback(key)
        self.assertEqual((self.root / 'module.py').read_text(), 'value = 1\n')

    def test_crash_recovery_keeps_journal_and_restores_mixed_files(self):
        key = self.repair()
        service.update(key, status='applying', owner_pid=0)
        item = service.history()['items'][0]
        self.assertEqual(item['status'], 'recovery_required')
        self.assertIsNone(service.claim())
        (self.root / 'module.py').write_text('value = 1\n')
        service.rollback(key)
        self.assertFalse((self.root / 'new.py').exists())

    def test_interrupted_isolated_run_does_not_restart(self):
        key = self.incident()
        service.claim()
        service.update(key, owner_pid=0)
        self.assertEqual(service.history()['items'][0]['status'], 'interrupted')
        self.assertIsNone(service.claim())

    def test_path_escape_and_symlink_rejected(self):
        for name in ('../outside.py', '/outside.py', 'C:/outside.py', '.git/config.py', 'x/../../bad.py'):
            with self.assertRaises(RuntimeError):
                files.safe_path(self.root, name)
        try:
            (self.root / 'linked.py').symlink_to(self.root / 'module.py')
        except OSError:
            return  # Windows without symlink privilege; path cases still ran.
        with self.assertRaises(RuntimeError):
            files.read(self.root, 'linked.py')

    def test_cli_failure_event_prevents_apply_even_with_zero_exit(self):
        def failure(prompt, **kwargs):
            result = self.execute(prompt, **kwargs)
            kwargs['on_event']({'type': 'turn.failed'})
            return result
        self.repair(failure)
        self.assertEqual(service.history()['items'][0]['status'], 'failed')
        self.assertEqual((self.root / 'module.py').read_text(), 'value = 1\n')

    def test_partial_apply_restores_original_content(self):
        original = files.write
        failed = False
        def write(root, name, value):
            nonlocal failed
            if root == self.root and name == 'new.py' and not failed:
                failed = True
                raise OSError('simulated write failure')
            return original(root, name, value)
        with patch.object(files, 'write', side_effect=write):
            self.repair()
        self.assertEqual(service.history()['items'][0]['status'], 'failed')
        self.assertEqual((self.root / 'module.py').read_text(), 'value = 1\n')
        self.assertFalse((self.root / 'new.py').exists())

    def test_router_reports_original_code_fault(self):
        from view.router import ViewRouter
        local = ViewRouter()
        def broken(ctx):
            exec(compile('raise TypeError("secret")', str(self.root / 'module.py'), 'exec'))
        broken.__module__ = 'builtins'  # avoid the test module's maintenance recursion exclusion
        local.route('GET', '/broken')(broken)
        with self.assertRaises(TypeError):
            local.dispatch(ViewContext(SimpleNamespace(), '/broken', {}, 'GET', None))
        self.assertEqual(len(service.history()['items']), 1)

    def test_reporting_failure_does_not_replace_original_failure(self):
        with patch.object(storage, 'connect', side_effect=OSError('disk unavailable')):
            self.assertIsNone(self.incident())

    def call(self, method='GET', suffix='', body=None, admin=True, header=True):
        request = SimpleNamespace(current_user={'id': 1, 'is_admin': admin}, command=method,
            headers={'X-Workbench-Action': 'intelligent-maintenance'} if header else {}, send_json=Mock())
        router.dispatch(ViewContext(request, view.BASE + suffix, body, method, None))
        return request.send_json.call_args.args

    def test_real_routes_auth_settings_errors_and_rollback(self):
        self.assertEqual(self.call(admin=False)[0], 403)
        self.assertEqual(self.call('POST', '/settings', {'enabled': False})[0], 200)
        self.assertFalse(self.call()[1]['enabled'])
        with self.assertRaises(ValueError):
            self.call('POST', '/settings', {'enabled': 'false'})
        with self.assertRaises(ValueError):
            self.call('POST', '/settings', {'enabled': True}, header=False)
        self.call('POST', '/settings', {'enabled': True})
        key = self.repair()
        self.assertEqual(self.call('POST', '/' + key + '/rollback', {})[0], 200)
        self.assertEqual(self.call()[1]['items'][0]['status'], 'rolled_back')


if __name__ == '__main__':
    unittest.main()
