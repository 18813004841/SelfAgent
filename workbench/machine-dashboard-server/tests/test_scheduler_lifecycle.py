"""Real scheduler processes with a private user directory and no production tasks."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]


class SchedulerLifecycleTest(unittest.TestCase):
    def setUp(self):
        home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.env = dict(os.environ, HOME=str(home), LOCALAPPDATA=str(home),
                        XDG_DATA_HOME=str(home), USERPROFILE=str(home))
        data = home / "Library/Application Support" if sys.platform == "darwin" else home
        self.pid = data / "LocalWorkbench/run/scheduler.pid"

    def launch(self, managed=True):
        args = [sys.executable, "src/scheduler.py"]
        if managed:
            args.append("--managed")
        proc = subprocess.Popen(args, cwd=ROOT, env=self.env, stdin=subprocess.PIPE)
        self.addCleanup(self.close, proc)
        return proc

    @staticmethod
    def close(proc):
        proc.stdin.close()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            raise

    def wait_owner(self, proc):
        for _ in range(100):
            self.assertIsNone(proc.poll())
            try:
                if self.pid.read_text() == str(proc.pid):
                    return
            except FileNotFoundError:
                pass
            time.sleep(0.1)
        self.fail("scheduler did not take ownership")

    def test_handoff_and_standalone_exclusion(self):
        first = self.launch()
        self.wait_owner(first)
        second = self.launch()
        duplicate = self.launch(managed=False)
        self.assertEqual(duplicate.wait(timeout=10), 0)
        self.assertEqual(self.pid.read_text(), str(first.pid))
        first.stdin.close()
        self.assertEqual(first.wait(timeout=10), 0)
        self.wait_owner(second)
        second.stdin.close()
        self.assertEqual(second.wait(timeout=10), 0)
        self.assertFalse(self.pid.exists())
