"""Cold-database scheduler creation and maintenance reporting regressions."""
from contextlib import closing
from datetime import datetime, timedelta
import time
from pathlib import Path
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from core import storage
from core.repositories import ScheduleRepository, SchedulerRegistrationError
from view import router, ViewContext


class SchedulerRegistrationTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        for obj, name, value in [(storage, 'DB_PATH', self.root / 'state.db'),
                                 (storage, 'USER_ROOT', self.root)]:
            replacement = patch.object(obj, name, value)
            replacement.start()
            self.addCleanup(replacement.stop)
        with patch('core.settings.get_settings', return_value=SimpleNamespace(output_dir=self.root)), \
             patch('core.Log.AppLogger', return_value=Mock()), \
             patch('view.logging.get_logger', return_value=Mock()):
            from schedulers.scheduler_controller import SchedulerController
            from view import scheduler_view
        self.controller_type = SchedulerController
        self.view = scheduler_view
        starter = patch.object(scheduler_view, 'start_after_save', return_value='')
        self.start_after_save = starter.start()
        self.addCleanup(starter.stop)

    def rows(self, table):
        with closing(storage.connect()) as db:
            return [dict(row) for row in db.execute('SELECT * FROM ' + table)]

    def create_route(self, **values):
        body = dict(scheduler_type='test_scheduler', name='测试任务', param={}, run_type=1, run_time='04:00')
        body.update(values)
        request = SimpleNamespace(send_json=Mock())
        with patch.object(self.view, 'logger', Mock()):
            router.dispatch(ViewContext(request, '/api/scheduler-tasks/create', body, 'POST', None))
        return request.send_json.call_args.args

    def test_cold_database_route_creates_tool_and_executable_task(self):
        self.assertEqual(self.rows('tools'), [])
        code, result = self.create_route()
        self.assertEqual(code, 201)
        task = self.rows('schedules')[0]
        self.assertEqual(task['id'], result['id'])
        self.assertEqual(task['scheduler_type'], 'test_scheduler')
        tool = self.rows('tools')[0]
        self.assertEqual(tool['tool_id'], 'test-scheduler')
        self.assertEqual(tool['type'], 'scheduler')
        self.assertTrue(Path(tool['entry']).is_file())
        with patch('schedulers.test_scheduler.time.sleep'), \
             patch('schedulers.test_scheduler.logger'):
            self.controller_type().execute(result['id'])
        self.assertEqual(self.rows('schedules')[0]['last_status'], 'succeeded')
        self.assertEqual(self.rows('runs')[0]['status'], 'succeeded')
        self.assertEqual(self.rows('intelligent_maintenance'), [])

    def update_route(self, sid, value):
        request = SimpleNamespace(send_json=Mock())
        router.dispatch(ViewContext(request, '/api/scheduler-tasks/update',
                                    {'id': sid, 'run_time': value}, 'POST', None))
        return request.send_json.call_args.args

    def test_update_persists_and_moves_deadline(self):
        sid = self.create_route(param={'keep': True})[1]['id']
        now = datetime.now()
        target = (now + timedelta(minutes=10)).replace(second=0, microsecond=0)
        value = target.strftime('%H:%M')
        code, data = self.update_route(sid, value)
        self.assertEqual(code, 200)
        self.assertEqual(data['next_run'], target.timestamp())
        task = self.controller_type().get(sid)
        self.assertEqual((task['run_time'], task['schedule_expr']), (value, value))
        self.assertEqual(task['param'], {'keep': True})
        self.assertEqual(self.start_after_save.call_count, 2)
        self.assertEqual(ScheduleRepository().due_ids(target.timestamp()-1), [])
        self.assertEqual(ScheduleRepository().due_ids(target.timestamp()), [sid])
        past = now - timedelta(minutes=2)
        self.assertEqual(self.update_route(sid, past.strftime('%H:%M'))[1]['next_run'],
                         (past + timedelta(days=1)).replace(second=0, microsecond=0).timestamp())

    def test_update_invalid_or_missing(self):
        sid = self.create_route()[1]['id']
        before = self.rows('schedules')
        for invalid in ('24:00', '12:60', '', None):
            with self.assertRaises(ValueError):
                self.update_route(sid, invalid)
        self.assertEqual(self.update_route('missing', '12:00')[0], 404)
        self.assertEqual(self.rows('schedules'), before)

    def test_due_dispatch_and_reschedule(self):
        with patch('core.Log.AppLogger', return_value=Mock()):
            import scheduler
        repo = ScheduleRepository()
        for mode in (1, 2):
            sid = self.create_route(run_type=mode)[1]['id']
            repo.set_next_run(sid, 1)
            self.update_route(sid, '12:25')
            with patch.object(scheduler, 'execute_schedule') as execute:
                scheduler.run_due(sid)
                execute.assert_not_called()
                repo.set_next_run(sid, 1)
                scheduler.run_due(sid)
                scheduler.run_due(sid)
                execute.assert_called_once_with(sid)
                row = repo.get(sid)
                self.assertEqual(row['enabled'], int(mode == 1))
                if mode == 1:
                    self.assertGreater(row['next_run'], time.time())
                    self.assertEqual(datetime.fromtimestamp(row['next_run']).strftime('%H:%M'), '12:25')
                else:
                    self.assertIsNone(row['next_run'])

    def test_builtin_sync_keeps_edits_and_skips_unconfigured_review(self):
        with patch('core.Log.AppLogger', return_value=Mock()):
            import scheduler
        with patch.object(scheduler.CodeReviewScheduler, 'display_data', return_value={}):
            scheduler.sync_schedule()
            sid = scheduler.CodeReviewScheduler.schedule_id
            new = self.update_route(sid, '09:05')[1]['next_run']
            scheduler.sync_schedule()
        repo = ScheduleRepository()
        row = repo.get(sid)
        self.assertEqual((row['run_time'], row['schedule_expr'], row['next_run']),
                         ('09:05', '09:05', new))
        repo.set_next_run(sid, 1)
        with patch.object(scheduler, 'execute_schedule') as execute:
            scheduler.run_due(sid)
            execute.assert_not_called()
            self.assertEqual(repo.get(sid)['next_run'], new)
            repo.save_params(sid, '{"project_path":"example"}')
            repo.set_next_run(sid, 1)
            scheduler.run_due(sid)
            execute.assert_called_once_with(sid)

    def test_manual_pause_and_crash_recovery(self):
        from process_manager import ProcessStatus
        manager = Mock()
        server = SimpleNamespace(PROCESS_MANAGER=manager, PID_PATH=self.root / 'scheduler.pid')
        server.PID_PATH.write_text("123")
        manager.running_pid.return_value = None
        self.view.stop_scheduler(server)
        manager.status.return_value = ProcessStatus.STOPPED
        self.view.recover_failed(server)
        manager.start.assert_not_called()
        self.assertFalse(self.view.scheduler_status(server)["running"])
        manager.status.return_value = ProcessStatus.FAILED
        manager.running_pid.side_effect = [None, 456, 456]
        self.view.recover_failed(server)
        manager.start.assert_called_once_with("scheduler")
        self.assertTrue(self.view.scheduler_status(server)["waiting"])

    def test_start_is_idempotent(self):
        server = SimpleNamespace(PROCESS_MANAGER=Mock(), PID_PATH=self.root / 'scheduler.pid')
        server.PROCESS_MANAGER.running_pid.side_effect = [None, 123, 123]
        self.assertEqual(self.view.ensure_running(server), 123)
        self.assertEqual(self.view.ensure_running(server), 123)
        server.PROCESS_MANAGER.start.assert_called_once_with('scheduler')

    def test_retry_cannot_overwrite_edited_time(self):
        repo = ScheduleRepository()
        sid = self.create_route()[1]['id']
        repo.set_next_run(sid, 1)
        self.assertTrue(repo.advance_due(sid, 1, 20))
        self.assertFalse(repo.advance_due(sid, 1, 30))
        new = self.update_route(sid, '09:01')[1]['next_run']
        repo.retry_if_unchanged(sid, 20, 100)
        self.assertEqual(repo.get(sid)['next_run'], new)

    def test_repeated_creation_preserves_existing_tool_configuration(self):
        self.create_route()
        with closing(storage.connect()) as db, db:
            db.execute("UPDATE tools SET name='custom',enabled=0 WHERE tool_id='test-scheduler'")
        self.create_route(name='second')
        self.assertEqual(len(self.rows('schedules')), 2)
        self.assertEqual(len(self.rows('tools')), 1)
        self.assertEqual(self.rows('tools')[0]['name'], 'custom')
        self.assertEqual(self.rows('tools')[0]['enabled'], 0)

    def test_code_review_type_also_creates_without_scheduler_startup(self):
        self.assertEqual(self.create_route(scheduler_type='code_review_scheduler')[0], 201)
        self.assertEqual(self.rows('tools')[0]['tool_id'], 'code-review-agent')

    def test_tool_registration_rolls_back_when_task_insert_fails(self):
        controller = self.controller_type()
        controller.create('code_review_scheduler', 'existing', {}, task_id='same-id')
        with self.assertRaises(sqlite3.IntegrityError):
            controller.create('test_scheduler', 'duplicate', {}, task_id='same-id')
        self.assertEqual([row['tool_id'] for row in self.rows('tools')], ['code-review-agent'])

    def test_known_registration_conflict_is_reported_by_real_router(self):
        ScheduleRepository().upsert_tool(('test-scheduler', 'external', 'local_process', 'other.py', None, 1))
        with self.assertRaises(SchedulerRegistrationError):
            self.create_route()
        history = self.rows('intelligent_maintenance')
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]['feature'], 'view.scheduler_view')
        self.assertIn('SchedulerRegistrationError', history[0]['incident'])
        self.assertEqual(history[0]['status'], 'queued')
        self.assertEqual(self.rows('schedules'), [])
        self.assertEqual(self.rows('tools')[0]['type'], 'local_process')

    def test_invalid_input_is_not_reported_and_creates_no_tool(self):
        for values in ({'scheduler_type': 'unknown'}, {'run_time': '99:99'}, {'run_type': 3}):
            with self.subTest(values=values), self.assertRaises(ValueError):
                self.create_route(**values)
        self.assertEqual(self.rows('tools'), [])
        self.assertEqual(self.rows('intelligent_maintenance'), [])

    def test_external_missing_tool_still_is_a_parameter_error(self):
        with self.assertRaisesRegex(ValueError, 'tool not found'):
            ScheduleRepository().create({'tool_id': 'unknown'})
        self.assertEqual(self.rows('intelligent_maintenance'), [])


if __name__ == '__main__':
    unittest.main()
