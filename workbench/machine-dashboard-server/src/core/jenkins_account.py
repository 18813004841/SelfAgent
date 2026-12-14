"""Server-side Jenkins service account. Never return secrets to the web client."""
import base64
import ctypes
import json
import os
import threading

from core import storage

_lock = threading.Lock()


class _Blob(ctypes.Structure):
    _fields_ = [('size', ctypes.c_uint32), ('data', ctypes.c_void_p)]


def _dpapi(data, *, decrypt=False):
    source = ctypes.create_string_buffer(data)
    blob = _Blob(len(data), ctypes.addressof(source))
    result = _Blob()
    crypto = ctypes.windll.crypt32
    transform = crypto.CryptUnprotectData if decrypt else crypto.CryptProtectData
    if not transform(ctypes.byref(blob), None, None, None, None, 1, ctypes.byref(result)):
        raise ValueError('无法使用当前服务器用户保护或读取密码，请重新配置 Jenkins 账号')
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(result.data))


def _settings():
    path = storage.get_user_settings_path()
    try:
        settings = json.loads(path.read_text(encoding='utf-8-sig')) if path.exists() else storage.default_settings()
    except (OSError, ValueError):
        raise ValueError('无法读取服务器配置，请检查文件格式和权限') from None
    if not isinstance(settings, dict) or not isinstance(settings.get('jenkins_management', {}), dict):
        raise ValueError('Jenkins 服务端配置格式有误')
    return settings


def configured():
    return _settings().get('jenkins_management', {}).get('managed_by_workbench') is True


def _resolve(config):
    username = config.get('username', 'koa')
    password = config.get('password')
    if config.get('managed_by_workbench') is True:
        if 'password_dpapi' in config:
            if os.name != 'nt':
                raise ValueError('请在当前服务器重新配置 Jenkins 账号')
            try:
                password = _dpapi(base64.b64decode(config['password_dpapi'], validate=True), decrypt=True).decode()
            except (TypeError, ValueError):
                raise ValueError('当前服务用户无法读取 Jenkins 密码，请重新保存') from None
    else:
        username = os.getenv('JENKINS_MANAGEMENT_USERNAME', username)
        password = os.getenv('JENKINS_MANAGEMENT_PASSWORD', password)
    return username, password


def credentials():
    username, password = _resolve(_settings().get('jenkins_management', {}))
    if not isinstance(username, str) or not username.strip() or not isinstance(password, str) or not password:
        raise ValueError('请联系管理员在 Jenkins 管理页配置服务账号')
    return username.strip(), password


def describe():
    config = _settings().get('jenkins_management', {})
    try:
        username, password = _resolve(config)
    except ValueError:
        username, password = config.get('username'), None
    return {'username': username if isinstance(username, str) else '',
            'configured': isinstance(password, str) and bool(password),
            'managed': config.get('managed_by_workbench') is True}


def save(body):
    username, password = body.get('username'), body.get('password')
    if (not isinstance(username, str) or not username.strip() or len(username) > 128
            or any(c in username for c in ':\r\n\x00')):
        raise ValueError('请输入有效的 Jenkins 账号')
    if not isinstance(password, str) or len(password) > 4096:
        raise ValueError('请检查 Jenkins 密码')
    username = username.strip()
    with _lock:
        settings = _settings()
        config = settings.setdefault('jenkins_management', {})
        if not password:
            old_name, password = _resolve(config)
            if username != old_name or not password:
                raise ValueError('首次配置或更换账号时请填写密码')
        config.update(username=username, managed_by_workbench=True)
        config.pop('password', None)
        config.pop('password_dpapi', None)
        if os.name == 'nt':
            config['password_dpapi'] = base64.b64encode(_dpapi(password.encode())).decode()
        else:
            config['password'] = password
        try:
            storage.save_settings(settings)
        except OSError:
            raise ValueError('无法保存 Jenkins 账号，请检查服务器配置目录权限') from None
        return describe()
