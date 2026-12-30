"""独立开发预览。在 server/ai-research 下运行 python scripts/preview.py。"""
import os
import secrets
import sys
from tempfile import TemporaryDirectory
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import uvicorn
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "frontend"
PAGES = ["/broker-research.html", "/briefdesk.html", "/signals.html", "/admin.html", "/broker-terminal.html"]
PAGES.extend(f"/broker-{name}.html" for name in ("feed","margin","wealth","orgs"))
PAGES.append("/admin-versions.html")
CN = timezone(timedelta(hours=8))
NAMES = ["云岫证券", "松屿证券", "晴湾证券", "星桥证券"]
NEWS = [
    ("上线两融合约展期进度查询", "客户在 App 内可查看审核节点，并在到期前收到提醒。"),
    ("试点信用账户担保品预警工作台", "系统按维持担保比例整理待跟进客户，记录回访结果。"),
    ("推出财富管理智能投顾助手", "AI 根据客户提问定位投教资料，并展示出处。"),
    ("优化两融授信审批流程", "系统自动核对额度申请材料，员工只需复核异常项。"),
    ("新增担保品折算率查询", "交易终端支持对比调入调出前的可用额度。"),
    ("上线客户经理智能体", "大模型辅助生成财富管理客户陪伴提纲，须经人工复核。"),
    ("拟推出融资融券还款计算器", "App 将展示不同还款日期对应的利息估算。"),
    ("试点投顾工作台改版", "财富管理团队可在系统中统一管理回访记录。"),
    ("发布两融投教手册", "通过案例介绍信用账户的风险与费用。"),
    ("上线合约到期提醒系统", "两融运营人员可按营业部汇总到期日。"),
    ("新增资产配置报告功能", "App 支持按月回顾财富管理产品的持仓变化。"),
    ("优化信用账户风险预警", "客户经理可按预警类型分配跟进任务。"),
    ("两融数据周报", "回顾融资融券余额变化。"),
    ("升级财富管理客服系统", "人工智能辅助检索产品说明书。"),
    ("推出两融开户指引", "小程序展示开户材料和办理步骤。"),
    ("上线两融交易系统培训平台", "运营团队可练习合约查询与异常处理。"),
]


def main():
    # 仅在这个独立进程里替换数据提供方，不加载正式应用和路由。
    temp = TemporaryDirectory()
    os.environ.update(JWT_SECRET=secrets.token_hex(32), DATABASE_URL=f"sqlite:///{temp.name}/demo.db", AIHOT_BROKER_ENABLED="false",
                      REDIS_URL="redis://127.0.0.1:1/0")
    sys.path.insert(0, str(ROOT / "backend"))
    from app import peer_research
    from app.routers import signals, market

    peer_research.ORG_TOPICS = {n: (n, "broker", "") for n in NAMES}
    dates = pd.bdate_range(end=datetime.now(CN).date(), periods=750).date
    t = np.arange(len(dates))
    prices = pd.Series(3200 + t + 180*np.sin(t/25) + 65*np.cos(t/7), index=dates)
    series = {"fear_greed": pd.Series(50 + 42*np.sin(t/13), index=dates),
              "hs300_pe_pct": pd.Series(48 + 38*np.sin(t/25), index=dates)}
    signals.ind.industry_codes = lambda db: []
    signals.ind.get_series = lambda key, code=None: series[key]
    signals._target_prices = lambda db, target, names: (prices, "沪深300")
    market._strategy_benchmarks = lambda db: {"沪深300": prices}

    app = FastAPI(openapi_url=None)
    app.mount("/assets", StaticFiles(directory=WEB / "assets"))

    @app.get("/echarts.min.js")
    def charts():
        return FileResponse(WEB / "echarts.min.js")

    @app.get("/")
    def home():
        return RedirectResponse(PAGES[0])

    @app.get("/{page}.html")
    def render(page: str):
        if f"/{page}.html" not in PAGES and page != "broker-versions":
            raise HTTPException(404)
        html = (WEB / f"{page}.html").read_text()
        banner = """<div data-preview style="background:#fff1cc;color:#724512;padding:8px 14px;
            border-radius:6px;margin-bottom:16px;font:14px/1.5 sans-serif">
            开发预览 · 机构、资讯、行情和运行状态均为模拟数据，未连接生产环境</div>"""
        css = '#logout-link,#admin-tabs,.live-dot,.sec-more[href="/industry.html"]{display:none!important}'
        if page == "signals":
            css += "#legacy-signals>.section:not(#combo-section),#legacy-signals .head-meta,#signals-host{display:none!important}"
            html = html.replace("每指标一卡 · 日/周/月切换 · 多指标组合回测", "组合回测预览 · 模拟沪深300走势")
        html = html.replace('onclick="location.href=\'/industry.html\'"', 'style="cursor:default"')
        html = html.replace('</head>', f'<style>{css}</style></head>')
        main_tag = '<main class="content">'
        return HTMLResponse(html.replace(main_tag, main_tag + banner), headers={"Cache-Control": "no-store"})

    @app.get("/api/auth/me")
    def me():
        return {"user": {"id": 1, "username": "demo", "is_admin": True}, "menus": [{"path": p} for p in PAGES]}

    @app.get("/api/broker/research")
    def research(days: int = Query(7, ge=1, le=90), page: int = Query(1, ge=1),
                 q: str = "", domain: str = "", view: str = "", step: str = "",
                 technology: str = "", org: str = "", selected: bool = False, cases: bool = False):
        now = datetime.now(CN)
        pool = []
        for i, (title, summary) in enumerate(NEWS):
            pool.append(dict(id=f"demo-{i}", title=NAMES[(i+i//4) % 4] + title,
                             summary=summary, source="示例公告", selected=i % 3 == 0,
                             tags=[peer_research.VIEWS[i % 2]], priority="P1",
                             publishedAt=(now - timedelta(hours=i*9)).isoformat()))
        return peer_research.research(pool, {}, lambda s: datetime.fromisoformat(s).date(),
                                      now.date(), days=days, page=page, q=q, domain=domain,
                                      view=view, step=step, technology=technology, org=org,
                                      selected=selected, cases=cases)

    @app.get("/api/broker/research/{item_id}")
    def detail(item_id: str):
        return {"url": None}

    @app.get("/api/signals/backtest/options")
    def options():
        return {"indicators": [{"key": k, "name": signals.ind.INDICATORS[k]["name"]} for k in series]}

    @app.post("/api/signals/backtest/combo")
    def combo(payload: dict):
        if payload.get("target", "hs300") != "hs300":
            raise HTTPException(400, "预览只提供沪深300")
        for key in ("conditions", "buy", "sell"):
            rows = payload.get(key, [])
            if not isinstance(rows, list) or len(rows) > 10 or any(
                    not isinstance(c, dict) or c.get("indicator") not in series for c in rows):
                raise HTTPException(400, "请选择预览指标，每组最多十项")
        return signals.signals_backtest_combo(payload)

    @app.get("/api/invest/brief")
    def brief():
        day = dates[-1].isoformat()
        ranks = [{"name": name, "temp": 87-i*8} for i, name in enumerate(
            "电子 通信 银行 汽车 机械 医药 传媒 建材 钢铁 煤炭".split())]
        return dict(date=day, source_dates={"市场情绪": day, "行业轮动": day},
                    market_strip=[dict(key=k, label=signals.ind.INDICATORS[k]["name"],
                                       value=f"{s.iloc[-1]:.1f}", state="neutral", note=day)
                                  for k, s in series.items()],
                    signal_changes=[], errors=[], incomplete_signals=[],
                    industry=dict(top5=ranks[:5], bottom5=ranks[:4:-1],
                                  stage_dist=[dict(stage="升温", count=4), dict(stage="降温", count=6)],
                                  stance=dict(ok=3, caution=4, avoid=3)))

    @app.get("/api/admin/releases")
    def releases():
        # Only fictitious data, including when previewing an assembled site.
        return [{"version": "v0.0.2", "title": "演示更新", "date": "2026-01-01",
                 "status": "演示", "summary": "仅供检查布局。",
                 "changes": [{"type": "新增", "items": ["示例变化 " + str(i) for i in range(1, 7)]},
                             {"type": "优化", "items": ["示例界面"]}]},
                {"version": "v0.0.1", "title": "演示开始", "date": "2025-12-31",
                 "status": "演示", "summary": "示例首版。",
                 "changes": [{"type": "优化", "items": ["示例记录"]}]}]

    @app.get("/api/admin/operations/feed")
    def feed_check():
        stamp = datetime.now(CN).isoformat()
        return dict(checked_at=stamp, dispatch_at=stamp, dispatch_ok=stamp, sweep_ok=stamp,
                    fetch_at=stamp, fetched_ok=stamp, arrival_at=stamp, first_card_at=stamp, browse_at=stamp,
                    selected_at=stamp, sources=5, overdue=0, dispatch_failures=0, successes=18,
                    failures=1, fetched_sources=4, arrived=9, waiting=1, failed=0, unpublished=1,
                    outside_pool=3, search_only=2, browseable=3,
                    notes=["演示数据。新稿按可见性和当前处理状态分别统计。"])

    @app.get("/api/admin/operations")
    def operations():
        return dict(feedback=broker_feedback.review(), database=True, redis=True, release="demo", errors=[],
                    checked_at=datetime.now(CN).isoformat(), dates={"市场行情": dates[-1].isoformat()},
                    tasks=[dict(name="心跳", heartbeat=True, status="ok", today={"ok": 120}),
                           dict(name="精选同步", status="ok", projected=0, today={"ok": 3, "failed": 1})],
                    apps=dict(pending=1, processing=0, done=2, total=4, failed=1),
                    wechat_enabled=True, wechat=demo_wechat["stats"],
                    selected={"count": 6}, backup={"status": "ok", "late": True})

    @app.get("/api/admin/aihot/sources")
    def sources():
        return {"totals": dict(enabled=18, total=20, failing=1, degraded=2)}

    from app import deps
    from app.models import Base, AppFeature
    from app.app_versions import ARCHIVE_KIND, upsert_app_version
    from app.routers import broker

    Base.metadata.create_all(deps.engine)
    sample_day = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    catalog = [dict(app_key=f"demo-{i}", broker=n, app_name=("云岫通", "掌上松屿", "晴湾交易")[i]) for i,n in enumerate(NAMES[:3])]
    with deps.SessionLocal() as db:
        for idx, store, version, age, note, feature in [
            (0,"app_store","5.0",52,"新增两融合约展期申请功能",None),
            (0,"xiaomi","V5.2.1",3,"新增两融合约展期申请功能",None),
            (0,"tencent","5.2.2",2,"",None),
            (0,"appgallery","5.0",49,"优化用户体验",None),
            (1,"appgallery","3.5",60,"两融支持批量展期和审批进度查询",None),
            (0,"app_store","5.1",21,"优化体验，修复已知问题",None),
            (0,"appgallery","5.1",17,"优化体验，修复已知问题",None),
            (0,"app_store","5.2",5,"优化交易体验",None),
            (0,"app_store","5.2",4,"新增两融合约到期日查询", "margin_contract"),
            (0,"appgallery","5.2",3,"新增两融担保品查询功能", "margin_collateral"),
            (1,"app_store","3.7",7,"新增两融担保品查询功能。信用历史成交支持2009年以来数据", "margin_collateral"),
            (1,"appgallery","3.6",9,"新增两融担保品查询功能", "margin_collateral"),
            (2,"app_store","1.3",8,"新增智能网格策略",None),
        ]:
            observed = datetime.utcnow() - timedelta(days=age)
            item = dict(catalog[idx], store=store, version=version, notes=note,
                        published_at=sample_day - timedelta(days=age), url="")
            row, _ = upsert_app_version(db,item,observed)
            row.features_status = "done"
            if idx == 2 and store == "app_store":
                row.features_status = "pending"
                row.raw_payload = {"_defer_extraction": ARCHIVE_KIND}
            if feature:
                db.add(AppFeature(app_version_id=row.id, feature_key=feature, feature=note,
                                  domain="margin", evidence=note, published_at=row.published_at))
        db.commit()

    @app.get("/api/broker/apps/catalog")
    def demo_catalog():
        from app.app_features import load_feature_catalog
        from app.app_icons import listings
        with deps.SessionLocal() as db:
            apps = listings(db, [])
        apps.sort(key=lambda a: a["app_key"])
        for app, initials in zip(apps, ("yxzq yxt", "syzq zssy", "qwzq qwjy")):
            app["initials"] = initials
        return {"apps":apps, "total":len(apps), **load_feature_catalog()}

    app.get("/api/broker/apps")(broker.broker_apps)
    app.get("/api/broker/apps/channels")(broker.broker_app_channels)
    app.get("/api/broker/apps/features/matrix")(broker.broker_feature_matrix)
    app.get("/api/broker/apps/features/timeline")(broker.broker_feature_timeline)

    from app.routers import app_archive
    from app.models import InfoItem, User
    with deps.SessionLocal.begin() as db:
        db.add(User(id=1, username="demo"))
        db.add(InfoItem(source=NAMES[1], title="松屿证券 APP 新增两融合约查询",
                        url="https://mp.weixin.qq.com/s/demo-contract", status="正常",
                        pre_screen_reason="AIHOT 精选投影", is_featured=1,
                        published_at=sample_day-timedelta(days=3), collected_at=datetime.utcnow()))
        for i, title in enumerate(["云岫证券两融合约展期流程介绍", "松屿证券 APP v3.7 两融展期操作指南"]):
            db.add(InfoItem(source=NAMES[i], title=title, summary="两融合约展期审批进度查询",
                            url=f"https://mp.weixin.qq.com/demo-{i}", status="正常",
                            pre_screen_reason="AIHOT 精选投影", is_featured=1,
                            published_at=sample_day-timedelta(days=i+1),
                            collected_at=datetime.utcnow()))
    # 演示使用合成原文和真实规则，预览进程不连接生产数据源或模型。
    from app import app_wechat, wechat_pool
    with deps.SessionLocal() as db:
        samples = list(app_wechat.public_articles(db))
        for article in samples:
            if article.url.endswith("/demo-contract"):
                article.body = "登录掌上松屿，在信用账户点击合约查询，查看合约到期日。"
        demo_wechat = app_wechat.analyze(samples, app_wechat.app_list(db))
    demo_wechat["stats"]["updated"] = datetime.now(CN).isoformat()
    wechat_pool.snapshot = lambda: demo_wechat
    app.include_router(app_archive.router, prefix="/api")
    app.dependency_overrides[deps.require_admin] = lambda: {"id":1, "is_admin":True}
    app.dependency_overrides[deps.current_user] = lambda: {"id":1, "is_admin":True}

    from app import broker_feedback

    def sample_pool(businessLine="", subTopic="", q="", tag="", topic=""):
        articles = []
        seeds = NEWS + [
            ("今日收盘速递", "沪深市场主要指数全天走势。"),
            ("个股融资净买入120万元", "单日成交变化。"),
            ("个股融资净买入120万元，担保品调整", "新增担保品折算率查询入口。"),
        ]
        for i, (title, summary) in enumerate(seeds):
            name = NAMES[i % len(NAMES)]
            line = "wealth" if "投顾" in title or "财富" in summary else "margin"
            sub = ("advisory_allocation" if line == "wealth" else "product_feature")
            if businessLine and businessLine != line or subTopic and subTopic != sub:
                continue
            if topic and topic != f"org-{i%len(NAMES)}" or q not in name+title+summary:
                continue
            if tag and tag != "客户服务":
                continue
            articles.append(dict(id=f"news-{i}",title=name+title, summary=summary,
                businessLine=line, subTopic=sub, source={"name":name}, tags=["客户服务"],
                score=86-i, priority="P1" if i < 2 else "", selected=i<2,
                publishedAt=(datetime.now(CN)-timedelta(hours=i*5)).isoformat()))
        broker_feedback.attach(articles, 1)
        for item in articles:
            item.pop("url", None)
        return {"items":articles,"pageCount":1,"total":len(articles)}

    @app.get("/api/broker/margin-contracts")
    def demo_contracts():
        from app.margin_contracts import index
        return index()

    @app.get("/api/broker/margin-series")
    def demo_series():
        from app.margin_series import broker_name, category, topics
        groups = [
            {"source": NAMES[0], "column": "两融业务百问百答", "issues": 2, "items": [
                {"issue": 2, "title": "两融业务百问百答（二）如何查询信用额度？",
                 "summary": "在信用账户中查看授信额度和可用额度。", "day": "2026-10-08"},
                {"issue": 27, "title": "两融业务百问百答（第二十七期）如何申请合约展期？",
                 "summary": "在合约列表选择到期合约，提交展期申请。", "day": "2026-12-18"}]},
            {"source": NAMES[0], "column": "两融小课堂", "issues": 1, "items": [
                {"issue": 27, "title": "两融小课堂 | 27.持仓集中度常见解答", "day": "2026-12-15"}]},
            {"source": NAMES[1], "column": "两融业务百问百答", "issues": 2, "items": [
                {"issue": 1, "title": "融资融券百问第一问：担保品如何划转？", "day": "2026-11-03"},
                {"issue": 6, "title": "融资融券百问第六问：展期在哪里办理？",
                 "summary": "进入信用账户的业务办理页面，查看可申请展期的合约。", "day": "2026-12-09"}]},
            {"source": NAMES[2], "column": "信用业务操作指南", "issues": 1, "items": [
                {"issue": 5, "title": "信用业务操作指南（五）合约展期操作", "day": "2026-12-02"}]},
            {"source": NAMES[1], "column": "APP功能小课堂", "issues": 1, "items": [
                {"issue": 1, "title": "APP功能小课堂（一）设置条件单", "day": "2026-12-02"}]},
            {"source": NAMES[2], "column": "APP功能介绍", "issues": 1, "items": [
                {"issue": 2, "title": "APP功能介绍（二）止盈止损操作", "day": "2026-12-12"}]},
        ]
        for group in groups:
            group["category"] = category(group["column"])
            group["broker"] = broker_name(group["source"])
            for row in group["items"]:
                row["topics"] = topics(row["title"], row.get("summary"), group["column"])
        return {"series": groups}

    @app.get("/api/broker/pool")
    def demo_pool(businessLine:str="",subTopic:str="",q:str="",tag:str=""):
        return sample_pool(businessLine,subTopic,q,tag)

    @app.get("/api/broker/timeline")
    def demo_timeline(businessLine:str="",subTopic:str="",tag:str=""):
        return {"cards":[{"item":item}
                         for item in sample_pool(businessLine,subTopic,tag=tag)["items"] if item["selected"]]}

    @app.post("/api/broker/feedback/{ident}")
    def vote(ident:str,key:str,vote:broker_feedback.Vote):
        return broker_feedback.save(ident,broker_feedback.verify(ident,key,1),1,vote.choice)

    @app.get("/api/broker/topic-hub")
    def demo_topics():
        return {"groups":[{"key":"cn_broker","name":"国内券商"}],
                "topics":[{"name":n,"slug":f"org-{i}","recent":len(NEWS[i::4]),"subGroup":"cn_broker",
                           "latest":{"title":NEWS[i][0]}} for i,n in enumerate(NAMES)]}

    @app.get("/api/broker/topic-hub/{slug}")
    def demo_org(slug:str, scope:str="all", page:int=1):
        idx = next((i for i in range(len(NAMES)) if slug == f"org-{i}"), None)
        if idx is None or scope not in ("all","recent","margin","cases","review"):
            raise HTTPException(404)
        articles = sample_pool(topic=slug)["items"]
        for row in articles:
            row["source"] = row["source"]["name"]
        profile, items = peer_research.institution_profile(articles, {}, lambda s: datetime.fromisoformat(s).date(),
                                                           datetime.now(CN).date(), scope)
        return dict(items=items, profile=profile, scope=scope, page=1, pageCount=1,
                    topic=dict(name=NAMES[idx], groupName="国内券商", total=len(articles),
                               recent=profile["counts"]["recent"]))

    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("DEMO_PORT", "3000")))


if __name__ == "__main__":
    main()
