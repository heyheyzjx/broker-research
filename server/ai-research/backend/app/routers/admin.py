"""管理后台 RBAC API：用户 / 角色 / 菜单 / AIHOT 信源管理。所有端点均要求 admin 角色。"""
import json
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Query, Request, Response

from fastapi.responses import JSONResponse

from app import aihot_admin
from app.access import RELEASE_MENU_CODES
from app.aihot_admin import (AIHOTAdminConfigError, AIHOTAdminSecurityError,
                             AIHOTAdminUpstreamError)
from app.deps import SessionLocal, require_admin
from app.models import Menu, Role, RoleMenu, User, UserRole
from app.security import hash_password

router = APIRouter()
RELEASES = Path(__file__).resolve().parents[1] / "data" / "releases.json"


@router.get("/admin/releases")
def admin_releases(request: Request):
    """完整站点更新记录，独立于券商的交易终端版本数据。"""
    require_admin(request)
    try:
        releases = json.loads(RELEASES.read_bytes())
        if not isinstance(releases, list) or not all(isinstance(r, dict) for r in releases):
            raise ValueError()
    except (OSError, ValueError):
        raise HTTPException(status_code=503, detail="系统版本记录暂不可用") from None
    return JSONResponse(releases, headers={"Cache-Control": "private, no-store",
                                         "Vary": "Cookie", "X-Content-Type-Options": "nosniff"})


def _ids(payload_value, label: str) -> list:
    """请求中的 id 列表归一化为去重后的 int 列表。"""
    if payload_value is None:
        return []
    if not isinstance(payload_value, list):
        raise HTTPException(status_code=400, detail=f"{label} 必须是数组")
    try:
        return sorted({int(x) for x in payload_value})
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail=f"{label} 必须是整数 id 数组")


def _checked_roles(db, role_ids) -> list:
    ids = _ids(role_ids, "role_ids")
    if ids and db.query(Role).filter(Role.id.in_(ids)).count() != len(ids):
        raise HTTPException(status_code=400, detail="role_ids 含不存在的角色")
    return ids


def _checked_menus(db, menu_ids) -> list:
    ids = _ids(menu_ids, "menu_ids")
    if ids and db.query(Menu).filter(Menu.id.in_(ids), ~Menu.code.in_(RELEASE_MENU_CODES)).count() != len(ids):
        raise HTTPException(status_code=400, detail="menu_ids 含不存在的菜单")
    return ids


def _user_dict(db, user: User) -> dict:
    roles = db.query(Role).join(UserRole, UserRole.role_id == Role.id)\
        .filter(UserRole.user_id == user.id).order_by(Role.id).all()
    return {
        "id": user.id,
        "username": user.username,
        "display_name": user.display_name,
        "status": user.status,
        "last_login_at": user.last_login_at.isoformat() if user.last_login_at else None,
        "created_at": user.created_at.isoformat() if user.created_at else None,
        "role_ids": [r.id for r in roles],
        "roles": [{"id": r.id, "code": r.code, "name": r.name} for r in roles],
    }


def _role_dict(db, role: Role) -> dict:
    menu_ids = [r[0] for r in db.query(RoleMenu.menu_id).join(Menu, Menu.id == RoleMenu.menu_id)
                .filter(RoleMenu.role_id == role.id, ~Menu.code.in_(RELEASE_MENU_CODES))
                .order_by(RoleMenu.menu_id).all()]
    return {"id": role.id, "code": role.code, "name": role.name,
            "note": role.note, "menu_ids": menu_ids}


# ═══════════════ 用户管理 ═══════════════

@router.get("/admin/users")
def admin_users(request: Request):
    require_admin(request)
    db = SessionLocal()
    try:
        users = db.query(User).order_by(User.id).all()
        return [_user_dict(db, u) for u in users]
    finally:
        db.close()


@router.post("/admin/users")
def admin_user_create(request: Request, payload: dict = Body(...)):
    require_admin(request)
    username = (payload.get("username") or "").strip()
    password = payload.get("password") or ""
    if not username or not password:
        raise HTTPException(status_code=400, detail="username 与 password 必填")
    db = SessionLocal()
    try:
        if db.query(User).filter(User.username == username).first():
            raise HTTPException(status_code=400, detail=f"用户名「{username}」已存在")
        role_ids = _checked_roles(db, payload.get("role_ids", []))
        user = User(username=username,
                    password_hash=hash_password(password),
                    display_name=(payload.get("display_name") or username).strip(),
                    status="active")
        db.add(user)
        db.flush()
        for role_id in role_ids:
            db.add(UserRole(user_id=user.id, role_id=role_id))
        db.commit()
        return _user_dict(db, user)
    finally:
        db.close()


@router.put("/admin/users/{user_id}")
def admin_user_update(user_id: int, request: Request, payload: dict = Body(...)):
    require_admin(request)
    db = SessionLocal()
    try:
        user = db.get(User, user_id)
        if not user:
            raise HTTPException(status_code=404, detail="用户不存在")
        if "display_name" in payload:
            user.display_name = (payload.get("display_name") or "").strip()
        if "status" in payload:
            if payload["status"] not in ("active", "disabled"):
                raise HTTPException(status_code=400, detail="status 只能是 active/disabled")
            user.status = payload["status"]
        if "role_ids" in payload:
            role_ids = _checked_roles(db, payload["role_ids"])
            db.query(UserRole).filter(UserRole.user_id == user.id)\
                .delete(synchronize_session=False)
            for role_id in role_ids:
                db.add(UserRole(user_id=user.id, role_id=role_id))
        if payload.get("password"):
            user.password_hash = hash_password(payload["password"])
        db.commit()
        return _user_dict(db, user)
    finally:
        db.close()


@router.delete("/admin/users/{user_id}")
def admin_user_delete(user_id: int, request: Request):
    operator = require_admin(request)
    if operator["id"] == user_id:
        raise HTTPException(status_code=400, detail="不能删除当前登录用户")
    db = SessionLocal()
    try:
        user = db.get(User, user_id)
        if not user:
            raise HTTPException(status_code=404, detail="用户不存在")
        is_admin = db.query(UserRole).join(Role, UserRole.role_id == Role.id)\
            .filter(UserRole.user_id == user_id, Role.code == "admin").first()
        if is_admin:
            admin_count = db.query(UserRole.user_id)\
                .join(Role, UserRole.role_id == Role.id)\
                .filter(Role.code == "admin").distinct().count()
            if admin_count <= 1:
                raise HTTPException(status_code=400, detail="不能删除最后一个 admin 用户")
        db.query(UserRole).filter(UserRole.user_id == user_id)\
            .delete(synchronize_session=False)
        db.delete(user)
        db.commit()
        return {"deleted": user_id}
    finally:
        db.close()


# ═══════════════ 角色与菜单权限 ═══════════════

@router.get("/admin/roles")
def admin_roles(request: Request):
    require_admin(request)
    db = SessionLocal()
    try:
        roles = db.query(Role).order_by(Role.id).all()
        return [_role_dict(db, r) for r in roles]
    finally:
        db.close()


@router.post("/admin/roles")
def admin_role_create(request: Request, payload: dict = Body(...)):
    require_admin(request)
    code = (payload.get("code") or "").strip()
    name = (payload.get("name") or "").strip()
    if not code or not name:
        raise HTTPException(status_code=400, detail="code 与 name 必填")
    db = SessionLocal()
    try:
        if db.query(Role).filter(Role.code == code).first():
            raise HTTPException(status_code=400, detail=f"角色代码「{code}」已存在")
        menu_ids = _checked_menus(db, payload.get("menu_ids", []))
        role = Role(code=code, name=name, note=payload.get("note"))
        db.add(role)
        db.flush()
        for menu_id in menu_ids:
            db.add(RoleMenu(role_id=role.id, menu_id=menu_id))
        db.commit()
        return _role_dict(db, role)
    finally:
        db.close()


@router.put("/admin/roles/{role_id}")
def admin_role_update(role_id: int, request: Request, payload: dict = Body(...)):
    require_admin(request)
    db = SessionLocal()
    try:
        role = db.get(Role, role_id)
        if not role:
            raise HTTPException(status_code=404, detail="角色不存在")
        if "name" in payload:
            role.name = (payload.get("name") or "").strip()
        if "note" in payload:
            role.note = payload.get("note")
        if "menu_ids" in payload:
            menu_ids = _checked_menus(db, payload["menu_ids"])
            db.query(RoleMenu).filter(RoleMenu.role_id == role.id)\
                .delete(synchronize_session=False)
            for menu_id in menu_ids:
                db.add(RoleMenu(role_id=role.id, menu_id=menu_id))
        db.commit()
        return _role_dict(db, role)
    finally:
        db.close()


@router.delete("/admin/roles/{role_id}")
def admin_role_delete(role_id: int, request: Request):
    require_admin(request)
    db = SessionLocal()
    try:
        role = db.get(Role, role_id)
        if not role:
            raise HTTPException(status_code=404, detail="角色不存在")
        if role.code == "admin":
            raise HTTPException(status_code=400, detail="admin 角色不可删除")
        db.query(RoleMenu).filter(RoleMenu.role_id == role.id)\
            .delete(synchronize_session=False)
        db.query(UserRole).filter(UserRole.role_id == role.id)\
            .delete(synchronize_session=False)
        db.delete(role)
        db.commit()
        return {"deleted": role_id}
    finally:
        db.close()


@router.get("/admin/menus")
def admin_menus(request: Request):
    """全部菜单平铺返回，前端按 parent_id 自行组树。"""
    require_admin(request)
    db = SessionLocal()
    try:
        menus = db.query(Menu).filter(~Menu.code.in_(RELEASE_MENU_CODES)).order_by(Menu.sort_order, Menu.id).all()
        return [{"id": m.id, "parent_id": m.parent_id, "code": m.code,
                 "name": m.name, "path": m.path, "sort_order": m.sort_order}
                for m in menus]
    finally:
        db.close()


# ═══════════════ AIHOT 信源管理（透传 /api/admin/aihot/*） ═══════════════

def _aihot_admin_call(method, path, params=None, json_body=None):
    """调用 AIHOT 管理客户端并把异常映射为 HTTP 错误（503/502/上游 4xx 原样透传）。"""
    try:
        status, payload = aihot_admin.request(method, path, params=params,
                                              json_body=json_body)
    except AIHOTAdminConfigError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except AIHOTAdminSecurityError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except AIHOTAdminUpstreamError as e:
        body = e.body if isinstance(e.body, dict) else {}
        detail = body.get("detail") or body.get("message") or str(e)
        if e.status_code and 400 <= e.status_code < 500:
            raise HTTPException(status_code=e.status_code, detail=str(detail)[:300])
        raise HTTPException(status_code=502, detail=f"AIHOT 管理服务错误：{str(detail)[:200]}")
    return payload


def _source_path(sid: str) -> str:
    try:
        return f"/api/admin/sources/{aihot_admin.validate_source_id(sid)}"
    except AIHOTAdminSecurityError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/admin/aihot/sources")
def aihot_source_list(request: Request,
                      q: str = Query(""),
                      kind: str = Query(""),
                      health: str = Query(""),
                      enabled: str = Query(""),
                      page: int = Query(1, ge=1)):
    """AIHOT 信源列表（分页 + 筛选透传）；enabled 为 all/true/false 三态。"""
    require_admin(request)
    params = {"page": page}
    for key, value in (("q", q), ("kind", kind), ("health", health),
                       ("enabled", enabled)):
        if str(value).strip():
            params[key] = str(value).strip()
    return _aihot_admin_call("GET", "/api/admin/sources", params=params)


@router.get("/admin/aihot/sources/{sid}")
def aihot_source_detail(sid: str, request: Request):
    """AIHOT 单个信源详情：source 全字段 + 最近 runs/items/stats/history。"""
    require_admin(request)
    return _aihot_admin_call("GET", _source_path(sid))


@router.patch("/admin/aihot/sources/{sid}")
def aihot_source_patch(sid: str, request: Request, payload: dict = Body(...)):
    """AIHOT 信源更新（乐观锁）：body {patch: {...}, version: "<updated_at ISO>"}。"""
    require_admin(request)
    path = _source_path(sid)
    patch = payload.get("patch")
    version = payload.get("version")
    if not isinstance(patch, dict) or not patch:
        raise HTTPException(status_code=400, detail="patch 必须是非空对象")
    if not isinstance(version, str) or not version.strip():
        raise HTTPException(status_code=400,
                            detail="version 必填（取自详情 source.updated_at）")
    return _aihot_admin_call("PATCH", path,
                             json_body={"patch": patch, "version": version.strip()})


@router.post("/admin/aihot/sources/{sid}/preview")
def aihot_source_preview(sid: str, request: Request):
    """AIHOT 信源试抓：返回 {ms, count, items:[{title,url,publishedAt,excerpt}]}。"""
    require_admin(request)
    return _aihot_admin_call("POST", _source_path(sid) + "/preview")


@router.post("/admin/aihot/sources/{sid}/fetch")
def aihot_source_fetch(sid: str, request: Request):
    """AIHOT 信源手动采集：返回 {jobId}。"""
    require_admin(request)
    return _aihot_admin_call("POST", _source_path(sid) + "/fetch")


@router.post("/admin/aihot/sources")
def aihot_source_create(request: Request, payload: dict = Body(...)):
    """AIHOT 新建信源：id/name/kind 必填，config 为对象；其余字段原样透传。"""
    require_admin(request)
    try:
        aihot_admin.validate_source_id(str(payload.get("id") or ""))
    except AIHOTAdminSecurityError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not str(payload.get("name") or "").strip():
        raise HTTPException(status_code=400, detail="name 必填")
    if not str(payload.get("kind") or "").strip():
        raise HTTPException(status_code=400, detail="kind 必填")
    if "config" in payload and not isinstance(payload["config"], dict):
        raise HTTPException(status_code=400, detail="config 必须是 JSON 对象")
    return _aihot_admin_call("POST", "/api/admin/sources", json_body=payload)



@router.get("/admin/task-status")
def task_status(request: Request):
    from redis.exceptions import RedisError
    from app.task_status import report

    require_admin(request)
    try:
        return report()
    except RedisError:
        raise HTTPException(status_code=503, detail="任务状态暂不可用")


@router.get("/admin/history-coverage")
def history_coverage(request: Request, response: Response):
    require_admin(request)
    from pydantic import ValidationError
    from app.history_coverage import HistoryCoverage

    response.headers["Cache-Control"] = "private, no-store"
    try:
        status, data = aihot_admin.request("GET", "/api/admin/sources", params={"report": "history-d-v1"})
        if status == 200:
            return HistoryCoverage.model_validate(data)
    except (aihot_admin.AIHOTAdminError, ValidationError):
        pass
    raise HTTPException(status_code=503, detail="当前无法核对历史进度，请检查采集端版本与连接")


@router.get("/admin/series-coverage")
def series_coverage(request: Request, response: Response):
    require_admin(request)
    from app.series_coverage import snapshot
    from sqlalchemy.exc import SQLAlchemyError

    response.headers["Cache-Control"] = "private, no-store"
    try:
        result = snapshot()
        if result is not None:
            return result
    except (SQLAlchemyError, ValueError, OSError):
        pass
    raise HTTPException(503, "当前无法核对公众号系列，请检查采集库连接")


@router.get("/admin/source-review")
def review_sources(request: Request):
    require_admin(request)
    from app.source_review import review
    with SessionLocal() as db:
        return review(db)


@router.get("/admin/operations")
def operations(request: Request):
    from app.operations import overview

    require_admin(request)
    from app.broker_feedback import review
    return {**overview(), 'feedback': review()}


def _read_feed(response: Response, read):
    from sqlalchemy.exc import SQLAlchemyError

    response.headers["Cache-Control"] = "private, no-store"
    try:
        data = read()
        if data is not None:
            return data
    except (OSError, ValueError, SQLAlchemyError):
        pass
    raise HTTPException(503, "暂时无法读取动态更新状态，请检查采集库连接") from None


@router.get("/admin/operations/feed")
def feed_activity(request: Request, response: Response):
    require_admin(request)
    from app.feed_activity import snapshot

    return _read_feed(response, snapshot)


@router.get("/admin/operations/feed/days")
def feed_days(request: Request, response: Response):
    require_admin(request)
    from app.feed_days import report

    return _read_feed(response, report)


@router.get("/admin/operations/feed/sources")
def feed_sources(request: Request, response: Response, span: int = 14):
    require_admin(request)
    from app.feed_days import SOURCE_SQL, source_report

    if span not in SOURCE_SQL:
        raise HTTPException(400, "请选择近 7、14 或 31 个自然日")
    return _read_feed(response, lambda: source_report(span))


@router.get("/admin/operations/feed/days/{day}/sources")
def feed_day_sources(request: Request, response: Response, day: str):
    require_admin(request)
    from app.feed_days import day_window, source_report

    try:
        span, target = day_window(day)
    except (ValueError, OverflowError):
        raise HTTPException(400, "请从最近 31 个北京时间自然日中选择一天") from None
    return _read_feed(response, lambda: source_report(span, day=target))


@router.post("/admin/operations/features/retry")
def retry_features(request: Request):
    """只登记下一轮重试意愿，不在 HTTP 进程中调用模型。"""
    require_admin(request)
    from redis.exceptions import RedisError
    from app.feature_recovery import request_retry

    if request.headers.get("x-feature-retry") != "confirm":
        raise HTTPException(status_code=400, detail="请确认重试")
    try:
        if not request_retry():
            raise HTTPException(status_code=409, detail="当前不可重试，请刷新运行概览")
    except (RedisError, ValueError, OSError):
        raise HTTPException(status_code=503, detail="任务状态暂不可用")
    return {"requested": True}

@router.get("/admin/operations/features/local")
def local_features(request: Request, response: Response):
    require_admin(request)
    from app.feature_review import inspect
    from sqlalchemy.exc import SQLAlchemyError

    response.headers["Cache-Control"] = "private, no-store"
    try:
        with SessionLocal() as db:
            return inspect(db)
    except (SQLAlchemyError, ValueError):
        raise HTTPException(status_code=503, detail="暂时无法核对版本台账") from None


@router.post("/admin/operations/features/local")
def reuse_features(request: Request, response: Response):
    user = require_admin(request)
    import re
    from redis.exceptions import LockError, RedisError
    from sqlalchemy.exc import SQLAlchemyError
    from app.feature_review import apply, StalePlan

    response.headers["Cache-Control"] = "private, no-store"
    expected = request.headers.get("x-feature-reuse", "")
    if not re.fullmatch("[a-f0-9]{64}", expected):
        raise HTTPException(status_code=400, detail="请先核对当前可复用的版本")
    try:
        return apply(expected, user["id"])
    except (StalePlan, LockError):
        raise HTTPException(status_code=409, detail="台账已变化或任务正在处理，请重新核对") from None
    except (RedisError, SQLAlchemyError, ValueError, OSError):
        raise HTTPException(status_code=503, detail="未能确认复用结果，请刷新台账") from None
