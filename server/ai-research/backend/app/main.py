"""API 入口：路由已按域拆分至 app/routers/ 包（共享依赖在 app/deps.py）。

2026-11 券商研究改建：graph/people/inference/entity/reports/system/info 七个 router
已下线（文件保留在 routers/ 以便恢复）；broker 为券商动态，workbench 为投资信号工作台。
2026-11-20：实装 JWT cookie 登录，全局 middleware 鉴权；admin 路由管理用户/角色/菜单。
"""
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from sqlalchemy import text

import logging
from time import perf_counter

from app.access import PUBLIC_PATHS, authorize
from app.deps import current_user, engine, redis_client
from app.routers import (admin, auth, market, trend, industry, mainline, workbench,
                         lowfreq, strategies, signals, broker, app_archive, contract_intake)

app = FastAPI(title="券商研究 API", version="0.4.0", dependencies=[Depends(authorize)])


@app.middleware("http")
async def global_auth(request: Request, call_next):
    """除白名单外所有 API 都要求有效 cookie JWT；解析结果挂 request.state.user。"""
    if request.url.path in PUBLIC_PATHS:
        return await call_next(request)
    started = perf_counter()
    try:
        user = await run_in_threadpool(current_user, request)
    except Exception as exc:
        # 只记录异常类型，避免记录令牌、SQL 参数或用户信息。
        logging.getLogger(__name__).error("identity lookup failed: %s", type(exc).__name__)
        return JSONResponse(status_code=503, content={"detail": "登录状态检查暂时不可用"},
                            headers={"Cache-Control": "no-store", "Retry-After": "1"})
    if not user:
        return JSONResponse(status_code=401, content={"detail": "未登录或登录已失效"}, headers={"Cache-Control": "no-store"})
    request.state.user = user
    checked = perf_counter()
    response = await call_next(request)
    if request.url.path == "/auth/me":
        response.headers["Cache-Control"] = "no-store"
    response.headers["Server-Timing"] = (
        f"auth;dur={(checked-started)*1000:.1f}, handler;dur={(perf_counter()-checked)*1000:.1f}"
    )
    for key in ("pool", "window"):
        duration = getattr(request.state, key + "_ms", None)
        if duration is not None:
            response.headers["Server-Timing"] += f", {key};dur={duration:.1f}"
    return response


app.include_router(auth.router)
app.include_router(admin.router)
app.include_router(contract_intake.router)
app.include_router(broker.router)
app.include_router(app_archive.router)
app.include_router(market.router)
app.include_router(trend.router)
app.include_router(industry.router)
app.include_router(mainline.router)
app.include_router(workbench.router)
app.include_router(lowfreq.router)
app.include_router(strategies.router)
app.include_router(signals.router)


@app.get("/")
def root():
    return {"message": "券商研究 API 运行中", "version": "0.4.0"}


@app.get("/health")
def health_check():
    status = {"api": "ok", "db": "unknown", "redis": "unknown"}
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
            status["db"] = "ok"
    except Exception:
        status["db"] = "error"
    try:
        redis_client.ping()
        status["redis"] = "ok"
    except Exception:
        status["redis"] = "error"
    all_ok = all(v == "ok" for v in status.values())
    if not all_ok:
        raise HTTPException(status_code=503, detail=status)
    return status
