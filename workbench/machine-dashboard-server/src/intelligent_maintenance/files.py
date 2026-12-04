"""Bounded source snapshots and conflict-checked reversible file changes."""
import base64
import os
from pathlib import Path, PurePosixPath
import subprocess
import tempfile

MAX_BYTES = 50 * 1024 * 1024
SUFFIXES = {'.py', '.js', '.mjs', '.html', '.css', '.md', '.json', '.toml', '.txt', '.yaml', '.yml', '.sh', '.bat', '.ps1', '.command'}
EXCLUDED = {'.git', '.codex', '.agents', '.venv', 'node_modules', '__pycache__', 'logs', 'dist'}


def safe_path(root, name):
    relative = PurePosixPath(name)
    if relative.is_absolute() or not relative.parts or any(p in {'.', '..'} or ':' in p or '\\' in p for p in relative.parts):
        raise RuntimeError('修改包含无效路径')
    if any(p in EXCLUDED for p in relative.parts) or relative.suffix.lower() not in SUFFIXES:
        raise RuntimeError('修改包含非源码文件：' + name)
    path = root.joinpath(*relative.parts)
    for parent in (path, *path.parents):
        if parent == root:
            break
        if parent.is_symlink() or (hasattr(parent, 'is_junction') and parent.is_junction()):
            raise RuntimeError('不支持链接文件：' + name)
    if not path.resolve().is_relative_to(root.resolve()):
        raise RuntimeError('修改超出工作台目录')
    return path


def read(root, name):
    path = safe_path(root, name)
    if not path.exists():
        return None
    if not path.is_file() or path.stat().st_size > MAX_BYTES:
        raise RuntimeError('源码文件不受支持：' + name)
    return {'data': base64.b64encode(path.read_bytes()).decode('ascii'), 'mode': path.stat().st_mode & 0o777}


def snapshot(root):
    result = subprocess.run(['git', '-C', str(root), 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'],
                            capture_output=True, check=True, timeout=30)
    names = set(result.stdout.decode('utf-8').split('\0')) - {''}
    values = {}
    total = 0
    for name in sorted(names):
        relative = PurePosixPath(name)
        if any(p in EXCLUDED for p in relative.parts) or relative.suffix.lower() not in SUFFIXES:
            continue
        value = read(root, name)
        if value is None:
            continue
        total += len(value['data'])
        if total > MAX_BYTES:
            raise RuntimeError('维护源码快照超过 50 MB 限制')
        values[name] = value
    return values


def write(root, name, value):
    path = safe_path(root, name)
    if value is None:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix='.maintenance-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(base64.b64decode(value['data']))
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, value['mode'])
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def check(root, changes, *, reverse=False, recover=False):
    source, target = ('after', 'before') if reverse else ('before', 'after')
    # Check the complete set before the first write, including new/deleted files.
    for name, change in changes.items():
        current = read(root, name)
        if current != change[source] and not (recover and current == change[target]):
            raise RuntimeError('文件已被后续修改，拒绝覆盖：' + name)


def apply(root, changes, *, reverse=False, recover=False):
    check(root, changes, reverse=reverse, recover=recover)
    source, target = ('after', 'before') if reverse else ('before', 'after')
    for name, change in changes.items():
        current = read(root, name)
        if current == change[target]:
            continue
        if current != change[source]:
            raise RuntimeError('应用期间文件发生变化：' + name)
        write(root, name, change[target])
