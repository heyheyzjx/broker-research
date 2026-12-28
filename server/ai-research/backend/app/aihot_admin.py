"""AIHOT 管理端（admin API）独立客户端：opaque session + CSRF，路径白名单硬编码。

与 aihot_client.py 的公开只读边界互相独立、互不影响：
  - aihot_client._validate_path 仍拒绝一切 /api/admin、/api/auth 路径；
  - 本模块允许的 admin/auth 路径在此逐一列举，不接受任意路径。
会话：POST {base}/api/auth/password（form: password, returnTo）→ Set-Cookie
aihot_admin；GET /api/admin/me 取 csrf。进程内缓存 cookie+csrf（默认 30 分钟，
遇 401/403 自动清空并重登一次）。写操作带 x-csrf-token 头。
依赖 httpx（backend/requirements.txt 已有），不新增第三方包。
"""
import os
import re
import threading
import time
from urllib.parse import urlsplit

import httpx

DEFAULT_BASE_URL = "http://collector-api:3001"
SESSION_TTL_SECONDS = 30 * 60
ADMIN_COOKIE = "aihot_admin"
# AIHOT 新建/路径段信源 id 约束（与上游一致）
SOURCE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,79}$")

# 固定字面量白名单（method, path）；{id} 路径另由 _ID_PATTERNS 校验
_FIXED_PATHS = frozenset({
    ("GET", "/api/admin/me"),
    ("GET", "/api/admin/sources"),
    ("POST", "/api/admin/sources"),
    ("POST", "/api/admin/sources/preview"),
})

# /api/admin/sources/preview 是固定字面量，因此 {id} 不允许取值 "preview"
_ID_GROUP = r"(?P<sid>(?!preview$)[a-z0-9][a-z0-9-]{2,79})"
_ID_PATTERNS = (
    (re.compile(rf"^/api/admin/sources/{_ID_GROUP}$"), ("GET", "PATCH")),
    (re.compile(rf"^/api/admin/sources/{_ID_GROUP}/preview$"), ("POST",)),
    (re.compile(rf"^/api/admin/sources/{_ID_GROUP}/fetch$"), ("POST",)),
)


class AIHOTAdminError(Exception):
    """可安全返回给调用方的 AIHOT 管理异常。"""

    def __init__(self, message, status_code=None):
        super().__init__(message)
        self.status_code = status_code


class AIHOTAdminConfigError(AIHOTAdminError):
    """本地配置缺失（如未设置 AIHOT_ADMIN_PASSWORD）。"""


class AIHOTAdminSecurityError(AIHOTAdminError):
    """路径或参数不符合白名单边界。"""


class AIHOTAdminUpstreamError(AIHOTAdminError):
    """AIHOT 连接失败或返回非 2xx；body 为可透传的上游 JSON（尽力解析）。"""

    def __init__(self, message, status_code=None, body=None):
        super().__init__(message, status_code)
        self.body = body


_session = {"cookie": None, "csrf": None, "expires_at": 0.0}
_session_lock = threading.Lock()


def _normalize_base():
    base = os.getenv("AIHOT_BASE_URL", DEFAULT_BASE_URL).strip().rstrip("/")
    parsed = urlsplit(base)
    if (parsed.scheme not in ("http", "https") or not parsed.hostname
            or parsed.query or parsed.fragment):
        raise AIHOTAdminSecurityError("AIHOT base URL 必须是有效的 http/https 地址")
    return base


def _check_path(method: str, path: str) -> str:
    """路径白名单校验；返回原路径，不合法抛 AIHOTAdminSecurityError。"""
    if (method, path) in _FIXED_PATHS:
        return path
    for pattern, methods in _ID_PATTERNS:
        match = pattern.match(path)
        if match:
            if method not in methods:
                break
            return path
    raise AIHOTAdminSecurityError(f"AIHOT 管理路径不在白名单内：{method} {path}")


def _safe_json(response) -> dict:
    try:
        payload = response.json()
    except ValueError:
        return {}
    return payload if isinstance(payload, dict) else {"raw": payload}


def _invalidate():
    _session["cookie"] = None
    _session["csrf"] = None
    _session["expires_at"] = 0.0


def _login():
    """登录 AIHOT 管理端并缓存 cookie + csrf；失败抛 AIHOTAdminError。"""
    password = (os.getenv("AIHOT_ADMIN_PASSWORD") or "").strip()
    if not password:
        raise AIHOTAdminConfigError(
            "未配置 AIHOT 管理密码（需在 .env 设置 AIHOT_ADMIN_PASSWORD）", 503)
    base = _normalize_base()
    try:
        with httpx.Client(timeout=15, follow_redirects=False) as client:
            resp = client.post(base + "/api/auth/password",
                               data={"password": password, "returnTo": "/admin/sources"})
        cookie = resp.cookies.get(ADMIN_COOKIE)
        if not cookie:
            raise AIHOTAdminUpstreamError(
                "AIHOT 管理登录失败：未获得会话 Cookie", resp.status_code,
                _safe_json(resp))
        with httpx.Client(timeout=15, follow_redirects=False) as client:
            me = client.get(base + "/api/admin/me", headers={
                "Accept": "application/json",
                "Cookie": f"{ADMIN_COOKIE}={cookie}",
            })
    except httpx.HTTPError:
        raise AIHOTAdminUpstreamError("AIHOT 管理服务连接失败", 502) from None
    if not 200 <= me.status_code < 300:
        raise AIHOTAdminUpstreamError(
            f"AIHOT 管理登录后读取 /api/admin/me 失败（HTTP {me.status_code}）",
            me.status_code, _safe_json(me))
    payload = _safe_json(me)
    csrf = payload.get("csrf")
    if not isinstance(csrf, str) or not csrf:
        raise AIHOTAdminUpstreamError("AIHOT 管理登录响应缺少 csrf", me.status_code,
                                      payload)
    _session["cookie"] = cookie
    _session["csrf"] = csrf
    _session["expires_at"] = time.time() + SESSION_TTL_SECONDS


def _ensure_session():
    if _session["cookie"] and time.time() < _session["expires_at"]:
        return
    with _session_lock:
        # 双重检查：并发请求可能已刷新会话
        if _session["cookie"] and time.time() < _session["expires_at"]:
            return
        _login()


def request(method, path, params=None, json_body=None):
    """白名单内的 AIHOT 管理 API 调用；成功返回 (status_code, payload dict)。

    401/403 清空会话重登并重试一次；仍失败则透传状态码与上游 JSON。
    网络错误与上游 5xx 统一抛 AIHOTAdminUpstreamError（502）。
    """
    method = str(method).upper()
    if method not in ("GET", "POST", "PATCH"):
        raise AIHOTAdminSecurityError(f"AIHOT 管理请求不支持方法 {method}")
    canonical = _check_path(method, path)
    for attempt in (1, 2):
        _ensure_session()
        headers = {
            "Accept": "application/json",
            "Cookie": f"{ADMIN_COOKIE}={_session['cookie']}",
        }
        if method in ("POST", "PATCH"):
            headers["x-csrf-token"] = _session["csrf"] or ""
        try:
            with httpx.Client(timeout=20, follow_redirects=False) as client:
                resp = client.request(method, _normalize_base() + canonical,
                                      params=params, json=json_body, headers=headers)
        except httpx.HTTPError:
            raise AIHOTAdminUpstreamError("AIHOT 管理服务连接失败", 502) from None
        if 200 <= resp.status_code < 300:
            payload = _safe_json(resp)
            if resp.status_code == 204:
                payload = {}
            return resp.status_code, payload
        if resp.status_code in (401, 403):
            if attempt == 1:
                with _session_lock:
                    _invalidate()
                continue
            raise AIHOTAdminUpstreamError(
                f"AIHOT 管理上游 HTTP {resp.status_code}",
                resp.status_code, _safe_json(resp))
        raise AIHOTAdminUpstreamError(
            f"AIHOT 管理上游 HTTP {resp.status_code}",
            resp.status_code, _safe_json(resp))
    raise AIHOTAdminUpstreamError("AIHOT 管理会话刷新失败", 502)


def validate_source_id(sid: str):
    """信源 id 白名单校验；不合法抛 AIHOTAdminSecurityError。"""
    if not isinstance(sid, str) or not SOURCE_ID_RE.match(sid):
        raise AIHOTAdminSecurityError("信源 id 只能是小写字母/数字/连字符（3-80 位）")
    return sid
