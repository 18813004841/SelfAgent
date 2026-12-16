"""Public attachment policy. Only these five integers may leave server settings."""
import json
from pathlib import Path

from . import storage
from .Log.log_helper import get_default_logger

MIB = 1024 * 1024
_FIELDS = {"total_mib", "image_mib", "max_images", "max_files", "max_text_chars"}


def _validate(values):
    if (not isinstance(values, dict) or set(values) != _FIELDS
            or any(type(value) is not int or not 0 < value < 2**53 for value in values.values())):
        raise ValueError("对话附件限制必须是正整数")
    return values


_path = Path(__file__).resolve().parents[2] / "config" / "chat-attachment-limits.json"
DEFAULTS = _validate(json.loads(_path.read_text(encoding="utf-8-sig")))


def current():
    """Read per-installation overrides. An invalid policy disables uploads, not login or text."""
    try:
        if not storage.get_user_settings_path().is_file():
            return DEFAULTS
        config = storage.get_settings()
        if not isinstance(config, dict):
            raise ValueError
        return _validate(DEFAULTS | config.get("chat_attachment_limits", {}))
    except (OSError, TypeError, ValueError):
        get_default_logger("chat").warning("chat.attachment_limits.invalid")
        return None


def check_request_size(length):
    # Allow for Base64, JSON and the rest of the prompt before buffering the body.
    total = (current() or DEFAULTS)["total_mib"]
    if length > ((3 * total + 1) // 2) * MIB:
        raise ValueError(f"对话请求过大，附件合计不能超过 {total} MiB")
