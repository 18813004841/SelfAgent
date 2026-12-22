"""Storage adapter for the bundled K1 domain modules."""
import os
from pathlib import Path
import sqlite3

settings = {}


def get_settings():
    return settings


def connect():
    path = Path(os.environ["SELFAGENT_GM_DATA"])
    path.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path / "catalog.sqlite3", timeout=10)
    db.row_factory = sqlite3.Row
    return db
