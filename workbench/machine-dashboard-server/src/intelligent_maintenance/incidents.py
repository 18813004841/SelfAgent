"""Conservative code-fault classification, without request data or exception values."""
import hashlib
from pathlib import Path
import time
import traceback
from uuid import uuid4
from contextlib import closing

from core import storage
from core.repositories import SchedulerRegistrationError
from core.Log.log_helper import get_default_logger

ROOT = Path(__file__).resolve().parents[2]
CODE_ERRORS = (AttributeError, TypeError, NameError, IndexError, AssertionError,
               NotImplementedError, SyntaxError, SchedulerRegistrationError)


def report_exception(feature, exc):
    """Never affect the failing caller. Only definite programming faults auto-run.

    Authentication, invalid parameters, network/configuration errors and external
    build failures are not evidence that workbench source needs changing.
    """
    if not isinstance(exc, CODE_ERRORS) or any(s in feature for s in ('maintenance', 'codex', 'auth')):
        return None
    frames = []
    for frame in traceback.extract_tb(exc.__traceback__):
        try:
            relative = Path(frame.filename).resolve().relative_to(ROOT)
        except ValueError:
            continue
        if 'intelligent_maintenance' in relative.parts:
            return None
        frames.append(f'{relative.as_posix()}:{frame.lineno} in {frame.name}')
    if not frames:
        return None
    # Deliberately omit values, source lines, URLs, headers and locals.
    incident = type(exc).__name__ + '\n' + '\n'.join(frames[-16:])
    feature = str(feature)[:100]
    fingerprint = hashlib.sha256((feature + incident).encode()).hexdigest()
    try:
        with closing(storage.connect()) as db, db:
            db.execute('BEGIN IMMEDIATE')
            if not db.execute('SELECT enabled FROM intelligent_maintenance_settings WHERE id=1').fetchone()[0]:
                return None
            old = db.execute('SELECT id FROM intelligent_maintenance WHERE fingerprint=? AND created_at>?',
                             (fingerprint, time.time() - 86400)).fetchone()
            if old:
                return old[0]
            if db.execute("SELECT count(*) FROM intelligent_maintenance WHERE status='queued'").fetchone()[0] >= 20:
                return None
            key = uuid4().hex
            now = time.time()
            db.execute('INSERT INTO intelligent_maintenance(id,fingerprint,feature,incident,created_at,updated_at) VALUES(?,?,?,?,?,?)',
                       (key, fingerprint, feature, incident, now, now))
        return key
    except Exception as error:
        try:
            get_default_logger('intelligent_maintenance').error(
                'intelligent_maintenance.report.failed type=%s', type(error).__name__)
        except Exception:
            pass
        return None
