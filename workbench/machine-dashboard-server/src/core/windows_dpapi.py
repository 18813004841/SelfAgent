"""Protect bytes for the current Windows service user."""
import ctypes


class _Blob(ctypes.Structure):
    _fields_ = [('size', ctypes.c_uint32), ('data', ctypes.c_void_p)]


def dpapi(data, *, decrypt=False):
    source = ctypes.create_string_buffer(data)
    blob = _Blob(len(data), ctypes.addressof(source))
    result = _Blob()
    crypto = ctypes.windll.crypt32
    transform = crypto.CryptUnprotectData if decrypt else crypto.CryptProtectData
    if not transform(ctypes.byref(blob), None, None, None, None, 1, ctypes.byref(result)):
        raise ValueError('无法使用当前服务器用户保护或读取凭据，请重新配置账号')
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(result.data))
