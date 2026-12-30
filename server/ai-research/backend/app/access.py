"""部门只读范围。菜单控制页面入口，共享的资讯池按业务板块授权。"""
from fastapi import HTTPException, Request

PUBLIC_PATHS = {"/auth/login", "/health", "/docs", "/openapi.json"}
# 系统版本记录只取决于管理员身份。旧角色绑定留作历史，不再提供可分配的版本菜单。
RELEASE_MENU_CODES = frozenset({"broker-versions", "admin-versions"})
BROKER_PAGES = {
    "broker-" + name: "/broker-" + name + ".html"
    for name in ("about", "feed", "margin", "wealth", "orgs", "terminal")
}
NEWS = {"broker-feed", "broker-margin", "broker-wealth", "broker-orgs"}
READ_MENUS = {
    "/broker/research": {"broker-feed"},
    "/broker/practices": {"broker-feed"},
    "/broker/research/{item_id}": {"broker-feed"},
    "/broker/about": {"broker-about"},
    "/broker/about-flow": {"broker-about"},
    "/broker/timeline": NEWS | {"broker-about"},
    "/broker/pool": NEWS,
    "/broker/margin-series": {"broker-margin"},
    "/broker/margin-contracts": {"broker-margin"},
    "/broker/margin-contracts/library": {"broker-margin"},
    "/broker/margin-contracts/library/{uid}": {"broker-margin"},
    "/broker/margin-contracts/library/{uid}/file": {"broker-margin"},
    "/broker/original/{item_id}": NEWS,
    "/broker/stories/{public_id}": NEWS,
    "/broker/topic-hub": {"broker-orgs"},
    "/broker/topic-hub/{slug}": NEWS,
    "/broker/apps": {"broker-terminal"},
    "/broker/apps/versions.csv": {"broker-terminal"},
    "/broker/apps/archive": {"broker-terminal"},
    "/broker/apps/updates": {"broker-terminal"},
    "/broker/apps/follows": {"broker-terminal"},
    "/broker/apps/catalog": {"broker-terminal"},
    "/broker/apps/channels": {"broker-terminal"},
    "/broker/apps/icon": {"broker-terminal"},
    "/broker/apps/features/matrix": {"broker-terminal"},
    "/broker/apps/features/timeline": {"broker-terminal"},
}


def visible_menus(user):
    if user["is_admin"]:
        return [m for m in user["menus"] if m["code"] not in RELEASE_MENU_CODES]
    return [m for m in user["menus"] if m["code"] in BROKER_PAGES
            and m["path"] == BROKER_PAGES[m["code"]]]


async def authorize(request: Request):
    # 登录中间件已经处理匿名请求。按实际匹配的路由模板授权，新增接口默认仅管理员。
    user = getattr(request.state, "user", None)
    if request.url.path in PUBLIC_PATHS:
        return
    if not user:
        raise HTTPException(status_code=401, detail="请先登录")
    if user["is_admin"]:
        return
    route = request.scope["route"].path
    if route in ("/auth/me", "/auth/logout"):
        return
    if request.method == "PUT" and route == "/broker/apps/follows/{app_key}":
        if any(m["code"] == "broker-terminal" for m in visible_menus(user)):
            return
    if request.method == "POST" and route == "/broker/feedback/{item_id}":
        if any(m["code"] in NEWS for m in visible_menus(user)):
            return
    if request.method == "GET":
        required = READ_MENUS.get(route, set())
        if any(m["code"] in required for m in visible_menus(user)):
            return
    raise HTTPException(status_code=403, detail="当前账号没有此功能的访问权限")
