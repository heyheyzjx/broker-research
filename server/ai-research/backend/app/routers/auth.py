"""登录接口：bcrypt 校验 + JWT httpOnly cookie（briefdesk_token，7 天）。

登录失败 5 次锁定 10 分钟，计数保存在进程内存中；多 worker 下各进程独立计数，
因此只是近似限流，后续如需严格全局限定应迁移到 Redis。
"""
import os
import threading
from datetime import datetime, timedelta

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.responses import JSONResponse

from app.access import visible_menus
from app.deps import SessionLocal, _user_context, current_user
from app.models import User
from app.security import (AUTH_COOKIE_MAX_AGE, AUTH_COOKIE_NAME,
                          create_access_token, verify_password)

router = APIRouter()

_LOGIN_FAILURES = {}
_LOGIN_LOCK = threading.Lock()
MAX_LOGIN_FAILURES = 5
LOCK_MINUTES = 10


def _lock_remaining(username: str) -> int:
    """返回剩余锁定秒数，未锁定返回 0；过期锁顺手清除。"""
    now = datetime.utcnow()
    with _LOGIN_LOCK:
        state = _LOGIN_FAILURES.get(username)
        if not state:
            return 0
        locked_until = state.get("locked_until")
        if locked_until and locked_until > now:
            return int((locked_until - now).total_seconds()) + 1
        if locked_until:
            _LOGIN_FAILURES.pop(username, None)
        return 0


def _record_failure(username: str) -> int:
    """累计一次失败，达到 5 次锁定 10 分钟；返回剩余锁定秒数。"""
    now = datetime.utcnow()
    with _LOGIN_LOCK:
        state = _LOGIN_FAILURES.setdefault(username, {"count": 0, "locked_until": None})
        state["count"] += 1
        if state["count"] >= MAX_LOGIN_FAILURES:
            state["locked_until"] = now + timedelta(minutes=LOCK_MINUTES)
            return LOCK_MINUTES * 60
        return 0


def _clear_failures(username: str):
    with _LOGIN_LOCK:
        _LOGIN_FAILURES.pop(username, None)


def _auth_payload(user: dict) -> dict:
    return {
        "user": {"id": user["id"], "username": user["username"],
                 "display_name": user["display_name"],
                 "is_admin": user["is_admin"]},
        "menus": visible_menus(user),
    }


@router.post("/auth/login")
def login(payload: dict = Body(...)):
    username = (payload.get("username") or "").strip()
    password = payload.get("password") or ""
    if not username or not password:
        raise HTTPException(status_code=400, detail="username 与 password 必填")

    remaining = _lock_remaining(username)
    if remaining:
        raise HTTPException(status_code=429,
                            detail=f"失败次数过多，请 {remaining // 60 + 1} 分钟后再试")

    db = SessionLocal()
    try:
        user = db.query(User).filter(User.username == username).first()
        if not user or user.status != "active" \
                or not verify_password(password, user.password_hash):
            locked = _record_failure(username)
            if locked:
                raise HTTPException(status_code=429,
                                    detail=f"失败次数过多，账号锁定 {LOCK_MINUTES} 分钟")
            raise HTTPException(status_code=401, detail="用户名或密码错误")
        _clear_failures(username)
        user.last_login_at = datetime.utcnow()
        db.commit()
        token = create_access_token(user)
        # 当前请求尚无新 cookie，直接从刚通过校验的用户构造角色/菜单上下文
        context = _user_context(db, user.id)
        if not context:
            raise HTTPException(status_code=401, detail="登录已失效")
        response = JSONResponse(_auth_payload(context))
        response.set_cookie(
            key=AUTH_COOKIE_NAME, value=token,
            max_age=AUTH_COOKIE_MAX_AGE, httponly=True,
            samesite="lax", path="/",
            secure=os.getenv("AUTH_COOKIE_SECURE", "false").lower() == "true",
        )
        return response
    finally:
        db.close()


@router.post("/auth/logout")
def logout():
    response = JSONResponse({"status": "ok"})
    response.delete_cookie(AUTH_COOKIE_NAME, path="/")
    return response


@router.get("/auth/me")
def auth_me(request: Request):
    user = current_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="未登录或登录已失效")
    return _auth_payload(user)
