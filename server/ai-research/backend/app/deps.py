import os
from datetime import datetime, timedelta

import redis
from fastapi import HTTPException, Request
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.models import Menu, Role, RoleMenu, User, UserRole
from app.security import AUTH_COOKIE_NAME, decode_access_token

DATABASE_URL = os.environ["DATABASE_URL"]
engine = create_engine(DATABASE_URL, pool_pre_ping=True)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def current_period_start_utc() -> datetime:
    """当期起点（naive UTC）：今天之前最近一个交易日（周一至周五，不考虑节假日）的 15:00（中国时间）。
    周二打开 → 周一 15:00；周一打开 → 上周五 15:00；周末打开 → 周五 15:00。"""
    now_cn = datetime.utcnow() + timedelta(hours=8)
    d = now_cn.date() - timedelta(days=1)
    while d.weekday() >= 5:  # 5=周六 6=周日
        d -= timedelta(days=1)
    start_cn = datetime(d.year, d.month, d.day, 15, 0)
    return start_cn - timedelta(hours=8)


REDIS_URL = os.getenv("REDIS_URL", "redis://redis:6379/0")
redis_client = redis.from_url(REDIS_URL, decode_responses=True)


def _user_context(db, user_id: int):
    """每次请求以一条查询读取启用状态和角色菜单并集，不缓存权限。"""
    rows = (db.query(User.username, User.display_name, Role, Menu)
            .select_from(User)
            .outerjoin(UserRole, UserRole.user_id == User.id)
            .outerjoin(Role, Role.id == UserRole.role_id)
            .outerjoin(RoleMenu, RoleMenu.role_id == Role.id)
            .outerjoin(Menu, Menu.id == RoleMenu.menu_id)
            .filter(User.id == user_id, User.status == "active")
            .order_by(Role.id).all())
    if not rows:
        return None
    roles = {r.id: r for _, _, r, _ in rows if r}
    menus = {m.id: m for _, _, _, m in rows if m}
    return {
        "id": user_id,
        "username": rows[0].username,
        "display_name": rows[0].display_name,
        "is_admin": any(r.code == "admin" for r in roles.values()),
        "role_ids": list(roles),
        "roles": [{"id": r.id, "code": r.code, "name": r.name} for r in roles.values()],
        "menus": [{"code": m.code, "name": m.name, "path": m.path,
                   "parent_id": m.parent_id, "sort_order": m.sort_order}
                  for m in sorted(menus.values(), key=lambda m: (m.sort_order or 0, m.id))],
    }


def current_user(request: Request):
    """从 request.state 或 briefdesk_token cookie 解析当前用户；无效/过期/停用均返回 None。
    middleware 通常已完成解析并写入 request.state.user；此函数也可直接作 FastAPI 依赖。"""
    state_user = getattr(request.state, "user", None)
    if state_user is not None:
        return state_user
    payload = decode_access_token(request.cookies.get(AUTH_COOKIE_NAME))
    if not payload:
        return None
    try:
        user_id = int(payload.get("sub"))
    except (TypeError, ValueError):
        return None
    with SessionLocal() as db:
        return _user_context(db, user_id)


def require_admin(request: Request):
    """router 内管理员校验：未登录 401，非 admin 角色 403。"""
    user = current_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="未登录或登录已失效")
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="需要管理员权限")
    return user
