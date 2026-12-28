"""AIHOT 内部 API 的最小同步客户端。"""
from contextlib import nullcontext
import os
from urllib.parse import unquote, urlsplit

import httpx


DEFAULT_BASE_URL = "http://collector-api:3001"
ALLOWED_PATHS = ("/api/v1/", "/api/site/", "/feed", "/agent", "/api/mcp")


class AIHOTError(Exception):
    """可安全返回给调用方的 AIHOT 异常。"""

    def __init__(self, message, status_code=None):
        super().__init__(message)
        self.status_code = status_code


class AIHOTSecurityError(AIHOTError):
    """URL 或路径不符合 AIHOT 访问边界。"""


class AIHOTUpstreamError(AIHOTError):
    """AIHOT 连接、状态码或响应格式错误。"""


def _normalize_base(base_url=None):
    base = (base_url if base_url is not None
            else os.getenv("AIHOT_BASE_URL", DEFAULT_BASE_URL)).strip().rstrip("/")
    parsed = urlsplit(base)
    if (parsed.scheme not in ("http", "https") or not parsed.hostname
            or parsed.query or parsed.fragment):
        raise AIHOTSecurityError("AIHOT base URL 必须是有效的 http/https 地址")
    return base


def _validate_path(path):
    if not isinstance(path, str) or not path.startswith("/") or "\\" in path:
        raise AIHOTSecurityError("AIHOT 请求路径必须是站内绝对路径")
    parsed = urlsplit(path)
    if parsed.scheme or parsed.netloc or parsed.fragment:
        raise AIHOTSecurityError("AIHOT 请求路径不能指定其他地址")

    decoded = unquote(parsed.path)
    while unquote(decoded) != decoded:
        decoded = unquote(decoded)
    segments = decoded.lower().split("/")
    if any(segment in ("", ".", "..") for segment in segments[1:-1]):
        raise AIHOTSecurityError("AIHOT 请求路径包含非法路径段")
    if any(segment in ("admin", "auth") for segment in segments):
        raise AIHOTSecurityError("AIHOT admin/auth 路径不可访问")
    if not any(decoded == prefix.rstrip("/") or decoded.startswith(prefix)
               for prefix in ALLOWED_PATHS):
        raise AIHOTSecurityError("AIHOT 请求路径不在允许范围内")
    return path


class AIHOTClient:
    """带 JWT 的同步 GET 客户端；transport 仅用于注入测试传输层。"""

    def __init__(self, base_url=None, token=None, transport=None):
        self.base_url = _normalize_base(base_url)
        self.token = token
        self.transport = transport
        self._session = None

    def _client(self):
        return httpx.Client(timeout=15, transport=self.transport, follow_redirects=False)

    def __enter__(self):
        self._session = self._client()
        return self

    def __exit__(self, *exc):
        self._session.close()
        self._session = None

    def get(self, path, params=None, token=None):
        path = _validate_path(path)
        headers = {"Accept": "application/json"}
        jwt = self.token if token is None else token
        if jwt:
            headers["Authorization"] = f"Bearer {jwt}"
        try:
            with (nullcontext(self._session) if self._session else self._client()) as client:
                # 同一批翻页只复用连接，不继承上页的 cookie。
                client.cookies.clear()
                response = client.get(self.base_url + path, params=params, headers=headers)
        except httpx.HTTPError:
            raise AIHOTUpstreamError("AIHOT 请求连接失败") from None
        if not 200 <= response.status_code < 300:
            raise AIHOTUpstreamError(
                f"AIHOT 上游 HTTP {response.status_code}", response.status_code)
        try:
            return response.json()
        except ValueError:
            raise AIHOTUpstreamError("AIHOT 响应不是有效 JSON",
                                     response.status_code) from None


def get_json(path, params=None, token=None, base_url=None, transport=None):
    """单次 GET 便捷入口，base 默认在调用时读取 AIHOT_BASE_URL。"""
    return AIHOTClient(base_url=base_url, token=token,
                       transport=transport).get(path, params=params)
