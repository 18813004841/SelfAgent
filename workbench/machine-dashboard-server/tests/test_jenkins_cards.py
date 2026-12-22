import json
import os
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import MagicMock, Mock, patch
from urllib.parse import parse_qs

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from core import jenkins, jenkins_cards as cards, storage
from view import ViewContext, router


class CardTests(unittest.TestCase):
    def setUp(self):
        with patch('view.logging.get_logger', return_value=Mock()):
            from view import jenkins_view
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        for key, value in [('DB_PATH', Path(temp.name) / 'db'), ('USER_ROOT', Path(temp.name))]:
            p = patch.object(storage, key, value)
            p.start()
            self.addCleanup(p.stop)
        with closing(storage.connect()) as db, db:
            db.execute("INSERT INTO jenkins_servers VALUES ('127.0.0.1','http',8080)")
        self.job = 'http://127.0.0.1:8080/job/team/job/demo/'
        self.posted = []
        p = patch.object(cards, 'exchange', self.fake)
        p.start()
        self.addCleanup(p.stop)

    def fake(self, base, url, values=None):
        if values is not None:
            self.posted.append((url, values))
            return base + 'queue/item/42/'
        if '/17/' in url:
            return dict(actions=[{}, dict(parameters=[dict(name='Version', value='37'),
                                                       dict(name='API_TOKEN', value='hidden-value')])])
        return dict(buildable=True, property=[dict(parameterDefinitions=[
            dict(name='Version', _class='hudson.model.StringParameterDefinition'),
            dict(name='API_TOKEN', type='StringParameterDefinition'),
            dict(name='Channel', type='ChoiceParameterDefinition', choices=['A', 'B'],
                 defaultParameterValue=dict(value='A')),
            dict(name='Debug', type='BooleanParameterDefinition', defaultParameterValue=dict(value=False))
        ])])

    def call(self, action='', body=None, role='developer', status=200):
        path = '/api/jenkins/cards' + action
        req = Mock(current_user=dict(role=role, username='workbench-user', is_admin=role == 'admin'), path=path)
        method = 'GET' if not action or action.startswith(('/history', '/progress')) else 'POST'
        ctx = ViewContext(req, path.split('?')[0], body or {}, method, None)
        self.assertTrue(router.dispatch(ctx))
        code, result = req.send_json.call_args.args
        self.assertEqual(code, status, result)
        return result

    def test_rebuild_reads_only_latest_accepted_values_per_card_and_mode(self):
        mode = self.call('/import', dict(url=self.job))['mode']
        card = self.call('/save', dict(name='Patch', aliases='', modes=dict(test=mode, release=mode)))['cards'][0]
        body = dict(id=card['id'], revision=1, mode='release')
        test = dict(body, mode='test')
        values = dict(Version='37', Channel='B', Debug='false')
        self.call('/last-values', body, status=400)
        self.call('/run', dict(body, values=values))
        self.call('/last-values', test, status=400)
        self.call('/run', dict(test, values=values))
        edited = dict(values, Version='38', Debug='true')
        self.call('/run', dict(body, values=edited))
        with patch.object(cards, 'exchange', side_effect=RuntimeError('offline')) as remote:
            self.call('/run', dict(body, values=values), status=409)
            remote.reset_mock()
            self.assertEqual(self.call('/last-values', body, role='user')['values'], edited)
            self.assertEqual(self.call('/last-values', test)['values'], values)
            self.call('/last-values', dict(body, revision=0), status=400)
            remote.assert_not_called()
        self.assertEqual(len(self.posted), 3)
        self.assertEqual(len(self.call('/history')['items']), 3)
        other = self.call('/save', dict(name='Other', aliases='', modes=dict(release=mode)))['cards'][0]
        self.call('/last-values', dict(body, id=other['id']), status=400)
        mode['url'] = self.job + 'job/other/'
        self.call('/save', dict(card, modes=dict(release=mode)))
        self.call('/last-values', dict(body, revision=2), status=400)

    def test_card_group(self):
        mode = self.call('/import', dict(url=self.job))['mode']
        self.call('/save', dict(name='37包', aliases='', modes=dict(test=mode)))
        card = self.call()['cards'][0]
        self.assertEqual(card['group'], '')
        for invalid in (False, 'x' * 65, 'a\nb'):
            self.call('/save', dict(card, group=invalid), status=400)
        self.call('/save', dict(card, group='  渠道包  '))
        card = self.call()['cards'][0]
        self.assertEqual(card['group'], '渠道包')
        self.call('/save', dict(card, group=''))
        self.assertEqual(self.call()['cards'][0]['group'], '')

    def test_roundtrip(self):
        mode = self.call('/import', dict(url=self.job + '17/'))['mode']
        self.assertNotIn('hidden-value', json.dumps(mode))
        self.assertEqual(mode['fields'][0]['value'], '37')
        release = self.call('/import', dict(url=self.job))['mode']
        release['fields'][1]['required'] = True
        self.call('/save', dict(name='37包', aliases='三七包', modes=dict(test=mode, release=release)))
        card = self.call()['cards'][0]
        self.assertFalse(card['modes']['test']['fields'][1]['required'])
        self.assertTrue(card['modes']['release']['fields'][1]['required'])
        values = dict(Version='38', Channel='B', Debug='false')
        body = dict(id=card['id'], revision=1, mode='test', values=values)
        self.call('/run', dict(body, values=dict(values, Channel='X')), status=400)
        self.call('/run', dict(body, values=dict(values, Version='')), status=400)
        self.call('/run', dict(body, values=dict(values, Extra='')), status=400)
        self.assertEqual(self.call('/history')['items'], [])
        self.call('/run', dict(body, username='spoof', name='other'), role='user')
        card['name'] = '改名'
        self.call('/save', card)
        self.call('/save', card, status=400)
        self.call('/run', body, status=400)
        self.assertEqual(self.posted, [(self.job + 'buildWithParameters', values)])
        history = self.call('/history', role='user')['items']
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]['username'], 'workbench-user')
        self.assertEqual(history[0]['card_name'], '37包')
        self.assertEqual(history[0]['mode'], 'test')
        self.assertNotIn('values', history[0])
        self.assertEqual(history[0]['queue_id'], 42)

    def track(self):
        with closing(storage.connect()) as db, db:
            db.execute('INSERT INTO jenkins_build_history(username,card_id,card_name,mode,job,queue_id) '
                       'VALUES (?,?,?,?,?,?)', ('alice', '1', '37包', 'test', self.job, 42))

    def test_stop_checks_owner_queue_and_state(self):
        self.track()
        body = dict(id=1, state='QUEUED', username='alice')
        queue = dict(id=42, task=dict(url=self.job), cancelled=False)
        with patch.object(cards, 'exchange', side_effect=[
            dict(queue, executable=dict(number=7)), queue, None,
            dict(queueId=99, building=True), dict(queueId=42, building=True), None
        ]) as remote:
            self.call('/stop', body, status=403)
            remote.assert_not_called()
            self.call('/stop', body, role='admin', status=409)
            self.call('/stop', body, role='admin')
            base = 'http://127.0.0.1:8080/'
            remote.assert_called_with(base, base + 'queue/cancelItem', {'id': 42}, stopping=True)
            with closing(storage.connect()) as db, db:
                db.execute("UPDATE jenkins_build_history SET build_number=7, username='workbench-user'")
            self.call('/stop', body, status=409)
            body['state'] = 'RUNNING'
            self.call('/stop', body, status=409)
            self.call('/stop', body)
            remote.assert_called_with(base, self.job + '7/stop', {}, stopping=True)

    def test_queue_running_finished(self):
        self.track()
        now = int(cards.time.time())
        build = dict(queueId=42, timestamp=(now-30)*1000, estimatedDuration=60000)
        with patch.object(cards, 'exchange', side_effect=[
            {'cancelled': False}, {'executable': {'number': 6631}}, dict(build, building=True),
            dict(build, building=False, result='SUCCESS', duration=30000)
        ]) as remote:
            self.assertEqual(self.call('/progress')['items'][0]['state'], 'QUEUED')
            running = self.call('/progress')['items'][0]
            self.assertEqual(running['state'], 'RUNNING')
            self.assertIn(running['percent'], (50, 51))
            self.assertEqual(running['build_number'], 6631)
            for _ in range(2):
                self.assertEqual(self.call('/progress')['items'][0]['state'], 'SUCCESS')
            self.assertEqual(remote.call_count, 4)
        with closing(storage.connect()) as db, db:
            db.execute('UPDATE jenkins_build_history SET finished_at=?', (now-601,))
        self.assertEqual(self.call('/progress')['items'], [])
        self.assertEqual(self.call('/history')['items'][0]['result'], 'SUCCESS')

    def test_expired_queue_and_cancel(self):
        self.track()
        with patch.object(cards, 'exchange', side_effect=[
            cards.JenkinsNotFound(), {'builds':[dict(number=7, queueId=99), dict(number=6, queueId=42)]},
            dict(queueId=99), dict(cancelled=True)
        ]) as remote:
            item = self.call('/progress')['items'][0]
            self.assertEqual(item['state'], 'UNKNOWN')
            self.assertIsNone(item['build_number'])
            self.assertIn('/6/api/json', remote.call_args.args[1])
            self.assertEqual(self.call('/progress')['items'][0]['state'], 'CANCELLED')

    def test_history_pages(self):
        with closing(storage.connect()) as db, db:
            db.executemany('INSERT INTO jenkins_build_history(username,card_id,card_name,mode,job) '
                           'VALUES (?,?,?,?,?)', [('user', '1', '37包', 'release', self.job)] * 21)
        page = self.call('/history')
        self.assertTrue(page['more'])
        self.assertEqual([i['id'] for i in page['items']], list(range(21, 1, -1)))
        last = self.call('/history?before=2')
        self.assertFalse(last['more'])
        self.assertEqual([i['id'] for i in last['items']], [1])
        self.call('/history?before=bad', status=400)

    def test_empty_value_independent_of_visibility(self):
        mode = self.call('/import', dict(url=self.job))['mode']
        self.assertTrue(all(f['allowEmpty'] is False for f in mode['fields']))
        field = mode['fields'][0]
        field['allowEmpty'] = 'false'
        draft = dict(name='optional', aliases='', modes=dict(test=mode))
        self.call('/save', draft, status=400)
        field['allowEmpty'] = True
        card = self.call('/save', draft)['cards'][0]
        self.assertTrue(card['modes']['test']['fields'][0]['required'])
        values = dict(Version='', Channel='B', Debug='false')
        body = dict(id=card['id'], revision=1, mode='test', values=values)
        self.call('/run', body)
        self.assertEqual(self.posted[0][1]['Version'], '')
        field = card['modes']['test']['fields'][0]
        field['required'] = False
        del field['allowEmpty']  # Legacy detail field without an explicit setting.
        self.call('/save', card)
        self.call('/run', dict(body, revision=2), status=400)
        self.assertEqual(len(self.posted), 1)

    def test_view_build_url(self):
        base = 'http://127.0.0.1:8080/'
        url = base + 'view/KoA%20Master%202022_3_27f1/job/(Advanced)%20KoA%20Android%20Master%202022_3_27f1/6630/'
        self.assertEqual(cards.target(url), (base, base + 'job/%28Advanced%29%20KoA%20Android%20Master%202022_3_27f1/', '6630'))
        mode = self.call('/import', dict(url=base + 'view/all/job/team/view/sub/job/demo/17/'))['mode']
        self.assertEqual(mode['url'], self.job)
        self.assertEqual(mode['fields'][0]['value'], '37')
        self.assertEqual(cards.target(base + 'view/all/job/37/'), (base, base + 'job/37/', None))
        for path in ('view/all/', 'view/%2e%2e/job/demo/', 'view/all/job/demo/view/other/'):
            self.call('/import', dict(url=base + path), status=400)

    def test_access(self):
        self.call('/import', dict(url=self.job), role='user', status=403)
        self.call('/save', role='advanced', status=403)
        self.call('/import', dict(url='http://example.org/job/a/'), status=400)
        self.call('/import', dict(url=self.job + 'job/%2e%2e/'), status=400)
        for role in ('user', 'advanced', 'developer', 'admin'):
            self.assertEqual(self.call(role=role)['editable'], role in ('developer', 'admin'))


class SubmissionTests(unittest.TestCase):
    def setUp(self):
        legacy = patch.object(cards.jenkins_account, 'configured', return_value=False)
        legacy.start()
        self.addCleanup(legacy.stop)

    @patch.dict(os.environ, {}, clear=True)
    @patch('core.jenkins_cards.jenkins_permissions._credentials', return_value=('demo', 'pass'))
    @patch('core.jenkins_cards.request.build_opener')
    def test_management_read_and_submit(self, opener, credentials):
        base = 'http://127.0.0.1:8080/'
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        for key, value in [('DB_PATH', Path(temp.name) / 'db'), ('USER_ROOT', Path(temp.name))]:
            p = patch.object(storage, key, value)
            p.start()
            self.addCleanup(p.stop)
        host = dict(ip='127.0.0.1', scheme='http', port=8080)
        jenkins.save(host)
        with self.assertRaises(ValueError):
            cards.exchange(base, base + 'job/demo/api/json')
        credentials.assert_not_called()
        jenkins.save(dict(host, old_ip=host['ip']), admin=True)
        client = opener.return_value
        response = client.open.return_value.__enter__.return_value
        response.read.side_effect = [b'{"buildable":true}', b'{"crumbRequestField":"Jenkins-Crumb","crumb":"fixture"}']
        response.status = 201
        response.headers = {'Location': '/queue/item/51/'}
        self.assertTrue(cards.exchange(base, base + 'job/demo/api/json')['buildable'])
        self.assertEqual(cards.exchange(base, base + 'job/demo/buildWithParameters', {'a': '1'}),
                         base + 'queue/item/51/')
        read, crumb, post = [call.args[0] for call in client.open.call_args_list]
        self.assertEqual(crumb.full_url, base + 'crumbIssuer/api/json')
        self.assertEqual(post.get_header('Jenkins-crumb'), 'fixture')
        for req in (read, crumb, post):
            self.assertEqual(req.get_header('Authorization'), 'Basic ZGVtbzpwYXNz')
        self.assertEqual(opener.call_count, 2)
        os.environ['JENKINS_BUILD_USERNAME'] = 'partial'
        with self.assertRaises(ValueError):
            cards.exchange(base, base + 'job/demo/api/json')
        self.assertEqual(credentials.call_count, 2)

    @patch.dict(os.environ, {'JENKINS_BUILD_USERNAME': 'build', 'JENKINS_BUILD_TOKEN': 'dummy',
                             'JENKINS_BUILD_HOSTS': '127.0.0.1:8080'})
    @patch('core.jenkins_cards.request.build_opener')
    def test_submit_once_and_restrict_queue_link(self, opener):
        base = 'http://127.0.0.1:8080/'
        response = MagicMock(status=201, headers={'Location': 'http://unexpected/queue/item/51/'})
        client = opener.return_value
        client.open.return_value.__enter__.return_value = response
        values = {'Version': '37+1', 'Channel': '小包', 'Debug': 'false'}
        url = base + 'job/demo/buildWithParameters'
        self.assertEqual(cards.exchange(base, url, values), base + 'queue/item/51/')
        client.open.assert_called_once()
        req = client.open.call_args.args[0]
        self.assertEqual(req.get_method(), 'POST')
        self.assertEqual(parse_qs(req.data.decode()), {k: [v] for k, v in values.items()})
        with self.assertRaises(ValueError):
            cards.exchange('http://127.0.0.2:8080/', 'http://127.0.0.2:8080/api/json')
        client.open.assert_called_once()
