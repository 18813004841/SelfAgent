import json
import os
import sys
import tempfile
import unittest
from email.message import Message
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from core import jenkins_account, jenkins_cards, jenkins_permissions, storage
from view import ViewContext, router


class AccountTests(unittest.TestCase):
    def setUp(self):
        with patch('view.logging.get_logger', return_value=Mock()):
            from view import jenkins_view
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.path = root / 'server-settings.json'
        self.path.write_text(json.dumps({'storage_dir': str(root), 'other': 123}), encoding='utf8')
        for p in (patch.object(storage, 'get_user_settings_path', return_value=self.path),
                  patch.dict(os.environ, {'JENKINS_MANAGEMENT_USERNAME':'old',
                                          'JENKINS_MANAGEMENT_PASSWORD':'legacy-password'})):
            p.start()
            self.addCleanup(p.stop)

    def call(self, body=None, admin=True, expected=200):
        req = Mock(current_user={'is_admin': admin}, headers=Message())
        req.headers['Content-Type'] = 'application/json'
        ctx = ViewContext(req, '/api/jenkins/account', body or {}, 'GET' if body is None else 'POST', None)
        self.assertTrue(router.dispatch(ctx))
        code, result = req.send_json.call_args.args
        self.assertEqual(code, expected, result)
        self.assertNotIn('password', json.dumps(result))
        return result.get('account')

    def test_admin_only_and_persistence(self):
        body = {'username': 'demo', 'password': 'new-password'}
        self.call(admin=False, expected=403)
        self.call(body, admin=False, expected=403)
        self.assertEqual(self.call()['username'], 'old')
        saved = self.call(body)
        self.assertEqual(saved, dict(username='demo', managed=True, configured=True))
        self.assertEqual(self.call(), saved)
        self.call(dict(username='demo', password=''))
        self.call(dict(username='changed', password=''), expected=400)
        self.assertEqual(jenkins_permissions._credentials(), ('demo', 'new-password'))
        content = self.path.read_text(encoding='utf8')
        self.assertEqual(json.loads(content)['other'], 123)
        if os.name == 'nt':
            self.assertNotIn('new-password', content)

    def test_ui_account_overrides_legacy_build_environment(self):
        self.call(dict(username='demo', password='pass'))
        with patch.dict(os.environ, {'JENKINS_BUILD_USERNAME':'legacy-build'}), \
             patch.object(jenkins_cards, 'require_approved') as approved, \
             patch.object(jenkins_cards.request, 'build_opener') as opener:
            client = opener.return_value
            client.open.return_value.__enter__.return_value.read.return_value = b'{}'
            base = 'http://127.0.0.1:8080/'
            jenkins_cards.exchange(base, base + 'api/json')
            approved.assert_called_once_with(base)
            req = client.open.call_args.args[0]
            self.assertEqual(req.get_header('Authorization'), 'Basic ZGVtbzpwYXNz')

    def test_first_save_requires_password(self):
        with patch.dict(os.environ, {'JENKINS_MANAGEMENT_PASSWORD': ''}):
            self.call(dict(username='old', password=''), expected=400)
            self.assertFalse(jenkins_account.describe()['configured'])
