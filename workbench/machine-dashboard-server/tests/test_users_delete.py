import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from core import auth, storage
from view import ViewContext, router
with patch("view.logging.get_logger", return_value=Mock()):
    from view import users_view


class DeleteUserTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        for key, value in (("USER_ROOT", Path(temp.name)), ("DB_PATH", Path(temp.name) / "test.db")):
            override = patch.object(storage, key, value)
            override.start()
            self.addCleanup(override.stop)
        with closing(storage.connect()) as db, db:
            db.executemany(
                "INSERT INTO users(id,username,password_hash,display_name,role,is_admin) VALUES(?,?,'','',?,?)",
                [(1, "owner", "admin", 1), (2, "member", "user", 0), (3, "second", "admin", 1)],
            )
            self.token = auth.create_session(db, 2)
            self.owner_token = auth.create_session(db, 1)

    def call(self, uid, actor=1, admin=True, method="POST", action="delete-user"):
        request = SimpleNamespace(current_user={"id": actor, "is_admin": admin}, command=method,
                                  headers={"X-Workbench-Action": action}, send_json=Mock())
        ctx = ViewContext(request, "/api/users/delete", {"id": uid}, "POST", None)
        self.assertTrue(router.dispatch(ctx))
        status, data = request.send_json.call_args.args
        self.assertEqual(data["ok"], status == 200)
        return status

    def test_rejections(self):
        for uid in (1, 99, True, "2", -1, 2**63, None):
            self.assertEqual(self.call(uid), 400)
        self.assertEqual(self.call(2, method="PATCH"), 400)
        self.assertEqual(self.call(2, action=""), 400)
        self.assertEqual(self.call(3, actor=2, admin=False), 403)
        self.assertEqual(self.call(3, actor=2), 403)
        self.assertIsNotNone(auth.current(self.token))

    def test_personal_data_and_sessions(self):
        with closing(storage.connect()) as db, db:
            db.execute("INSERT INTO user_permissions VALUES(2,'manage')")
            db.execute("INSERT INTO project37_settings VALUES(2,'{}')")
            db.execute("CREATE TABLE k1_addresses(user_id INTEGER, url TEXT, saved INTEGER)")
            db.execute("INSERT INTO k1_addresses VALUES(2,'example',0)")
        self.assertEqual(self.call(2), 200)
        self.assertEqual(self.call(2), 400)
        self.assertIsNone(auth.current(self.token))
        self.assertIsNotNone(auth.current(self.owner_token))
        with closing(storage.connect()) as db:
            self.assertIsNone(db.execute("SELECT 1 FROM users WHERE id=2").fetchone())
            for table in ("sessions", "user_permissions", "project37_settings", "k1_addresses"):
                self.assertIsNone(db.execute(f"SELECT 1 FROM {table} WHERE user_id=2").fetchone())

    def test_shared_history_and_stale_admin(self):
        with closing(storage.connect()) as db, db:
            db.execute("INSERT INTO server_codex_sessions(id,user_id,title) VALUES('shared',3,'history')")
        self.assertEqual(self.call(3), 200)
        self.assertEqual(self.call(1, actor=3), 403)
        with closing(storage.connect()) as db:
            self.assertEqual(db.execute("SELECT user_id FROM server_codex_sessions WHERE id='shared'").fetchone()[0], 1)
