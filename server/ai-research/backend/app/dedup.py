"""精选同步的标题指纹。公众号和 APP 的身份规则由 tasks_aihot 统一选择。"""
import hashlib
import re

_PUNCT = re.compile(r"[\s【】\[\]()（）<>《》:：,，。.!！?？'\"'“”‘’、·\-—_+|/\\~～…;；*#&%$@^=]+")


def normalize_title(title: str) -> str:
    return _PUNCT.sub("", title or "").lower()


def make_fingerprint(title: str, url: str = "") -> str:
    base = normalize_title(title)
    if not base:
        base = (url or "").split("?")[0].split("#")[0].rstrip("/").lower()
    return hashlib.sha256(base.encode("utf-8")).hexdigest()
