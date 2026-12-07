"""Cold-database scheduler creation and maintenance reporting regressions."""
from contextlib import closing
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
