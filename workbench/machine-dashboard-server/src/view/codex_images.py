"""Decode browser attachments before starting a turn or opening a stream."""
import base64

_FORMATS = {
    "data:image/png;base64": ("png", b"\x89PNG\r\n\x1a\n"),
    "data:image/jpeg;base64": ("jpg", b"\xff\xd8\xff"),
    "data:image/webp;base64": ("webp", b"RIFF"),
    "data:image/gif;base64": ("gif", b"GIF8"),
}


def chat_images(body):
    if not isinstance(body, dict) or not isinstance(body.get("images", []), list):
        raise ValueError("images 必须是图片数组")
    images = []
    for index, value in enumerate(body.get("images", []), 1):
        try:
            if not isinstance(value, str):
                raise ValueError
            header, _, encoded = value.partition(",")
            ext, signature = _FORMATS[header]
            data = base64.b64decode(encoded, validate=True)
            if not data.startswith(signature) or (ext == "webp" and data[8:12] != b"WEBP"):
                raise ValueError
        except (KeyError, ValueError):
            raise ValueError(f"第 {index} 张图片无效，请使用 PNG、JPEG、WebP 或 GIF") from None
        images.append((ext, data))
    return tuple(images)
