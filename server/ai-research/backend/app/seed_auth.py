"""券商研究登录/RBAC 种子（幂等）。
执行 python -m app.seed_auth

初始化菜单树、admin 角色（挂全部菜单）和 admin 用户。
首次登录后应立即通过用户管理重置密码。已有 admin 用户不会被种子重置密码。
"""
import os

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.models import Base, Menu, Role, RoleMenu, User, UserRole
from app.security import hash_password

DATABASE_URL = os.environ["DATABASE_URL"]
engine = create_engine(DATABASE_URL)
SessionLocal = sessionmaker(bind=engine)
Base.metadata.create_all(bind=engine)



# parent_code=None 为模块父节点；path 与前端实际页面一致，供菜单权限过滤
MENUS = [
    {"code": "invest", "name": "投资信号", "path": None,
     "parent_code": None, "sort_order": 10},
    {"code": "invest-workbench", "name": "工作台", "path": "/briefdesk.html",
     "parent_code": "invest", "sort_order": 11},
    {"code": "signals", "name": "指标信号", "path": "/signals.html",
     "parent_code": "invest", "sort_order": 12},
    {"code": "strategies", "name": "策略技巧", "path": "/strategies.html",
     "parent_code": "invest", "sort_order": 13},
    {"code": "industry", "name": "行业轮动", "path": "/industry.html",
     "parent_code": "invest", "sort_order": 14},
    {"code": "broker", "name": "券商动态", "path": None,
     "parent_code": None, "sort_order": 20},
    {"code": "broker-about", "name": "功能简介", "path": "/broker-about.html",
     "parent_code": "broker", "sort_order": 21},
    {"code": "broker-versions", "name": "版本记录", "path": "/broker-versions.html",
     "parent_code": "broker", "sort_order": 22},
    {"code": "broker-feed", "name": "全部动态", "path": "/broker-feed.html",
     "parent_code": "broker", "sort_order": 23},
    {"code": "broker-margin", "name": "融资融券", "path": "/broker-margin.html",
     "parent_code": "broker", "sort_order": 24},
    {"code": "broker-wealth", "name": "财富管理", "path": "/broker-wealth.html",
     "parent_code": "broker", "sort_order": 25},
    {"code": "broker-orgs", "name": "机构追踪", "path": "/broker-orgs.html",
     "parent_code": "broker", "sort_order": 26},
    {"code": "broker-terminal", "name": "交易终端", "path": "/broker-terminal.html",
     "parent_code": "broker", "sort_order": 27},
    # 旧 code/path 仅保留兼容授权；主导航不再展示这些入口。
    {"code": "broker-workbench", "name": "精选内容（兼容）", "path": "/broker.html",
     "parent_code": "broker", "sort_order": 81},
    {"code": "broker-topics", "name": "主题聚焦（兼容）", "path": "/broker-topics.html",
     "parent_code": "broker", "sort_order": 82},
    {"code": "broker-events", "name": "事件追踪（兼容）", "path": "/broker-events.html",
     "parent_code": "broker", "sort_order": 83},
    {"code": "broker-archive", "name": "历史存档（兼容）", "path": "/broker-archive.html",
     "parent_code": "broker", "sort_order": 84},
    {"code": "admin", "name": "管理后台", "path": None,
     "parent_code": None, "sort_order": 30},
    {"code": "admin-panel", "name": "用户与权限", "path": "/admin.html",
     "parent_code": "admin", "sort_order": 31},
]


def main():
    db = SessionLocal()
    try:
        # 1) 菜单按 code upsert；父节点在列表中先于子节点，因此可同步解析 parent_id
        menu_ids = {}
        for spec in MENUS:
            menu = db.query(Menu).filter(Menu.code == spec["code"]).first()
            if not menu:
                menu = Menu(code=spec["code"])
                db.add(menu)
                db.flush()
            menu.name = spec["name"]
            menu.path = spec["path"]
            menu.sort_order = spec["sort_order"]
            menu.parent_id = (menu_ids.get(spec["parent_code"])
                              if spec["parent_code"] else None)
            db.flush()
            menu_ids[menu.code] = menu.id

        # 移除已下线的菜单（渠道工具 / 词元羊毛），避免旧菜单继续显示
        removed_codes = ["tokens-channels", "tokens", "tokens-cards"]
        removed = db.query(Menu).filter(Menu.code.in_(removed_codes)).all()
        for menu in removed:
            db.query(RoleMenu).filter(RoleMenu.menu_id == menu.id)\
                .delete(synchronize_session=False)
            db.delete(menu)
        if removed:
            db.flush()

        # 2) admin 角色始终挂全部菜单（新增菜单重跑种子即可自动补齐授权）
        admin_role = db.query(Role).filter(Role.code == "admin").first()
        if not admin_role:
            admin_role = Role(code="admin", name="管理员", note="系统内置全部权限")
            db.add(admin_role)
            db.flush()
        else:
            admin_role.name = "管理员"
        db.query(RoleMenu).filter(RoleMenu.role_id == admin_role.id)\
            .delete(synchronize_session=False)
        for menu_id in menu_ids.values():
            db.add(RoleMenu(role_id=admin_role.id, menu_id=menu_id))

        # 3) 建初始 admin 用户；已有用户不覆盖密码，避免重跑种子重置人工修改
        admin = db.query(User).filter(User.username == "admin").first()
        if not admin:
            password = os.environ["ADMIN_PASSWORD"]
            if len(password.strip()) < 16 or len(password.encode()) > 72:
                raise ValueError("首次设置 ADMIN_PASSWORD 需至少 16 个字符，且不超过 72 字节")
            admin = User(username="admin", display_name="管理员",
                         password_hash=hash_password(password), status="active")
            db.add(admin)
            db.flush()
        link = db.query(UserRole)\
            .filter(UserRole.user_id == admin.id,
                    UserRole.role_id == admin_role.id).first()
        if not link:
            db.add(UserRole(user_id=admin.id, role_id=admin_role.id))

        db.commit()
        print(f"登录/RBAC 种子完成：菜单 {len(menu_ids)} 个，admin 角色与 admin 用户已就绪")
    finally:
        db.close()


if __name__ == "__main__":
    main()
