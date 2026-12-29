"""对读实路由与浏览器验收。仅使用内存台账、合成资讯和本地静态资源。"""
import sys
from collections import Counter
from csv import DictReader
from datetime import datetime, timedelta, timezone
from pathlib import Path
from shutil import which
from unittest.mock import patch
from urllib.parse import urlencode, urlsplit

from fastapi.testclient import TestClient
from playwright.sync_api import sync_playwright
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root.parent / "backend"))
from app.main import app
from app.models import AppVersion, Base
from app.app_identity import registry
from app.peer_research import DatedItem


def review(browser, fixture, user, session, pool, collected, now, reads, dual_store):
    # 沿用已核验的双店样例，同一机构的其他产品不另占一个名额。
    by_broker = {dual_store["broker"]: dual_store}
    for product in registry().apps.values():
        by_broker.setdefault(product["broker"], product)
        if len(by_broker) == 4:
            break
    products, brokers = list(by_broker.values()), list(by_broker)
    unknown = str(products[0]["trackId"]) + "99"
    with session() as db:
        def put(i, version, text, *, undated=False, conflict=False, age=0):
            app = products[i]
            track = unknown if conflict else str(app["trackId"])
            stamp = (now - timedelta(days=age)).replace(tzinfo=None)
            db.add(AppVersion(app_key=app["source_id"], app_name=app["app_name"], broker=app["broker"],
                store="app_store", store_app_id=app["trackId"], platform="ios", version=version, notes=text,
                external_version_id=version, published_at=None if undated else stamp, first_observed_at=stamp,
                url="https://apps.apple.com/cn/app/id" + track))
        for i in range(10):
            put(0, f"6.{i}", f"信用账户支持在线开户，申请入口调整第{i}项")
        put(0, "6.20", "信用交易支持追加保证金提醒。新增两融指定合约偿还。")
        put(1, "6.21", "两融支持担保品转入。信用账户新增批量委托。")
        put(2, "6.22", "两融新增授信额度调整。信用账户新增负债查询。")
        put(3, "6.23", "两融新增现券还券。信用交易新增持仓明细。")
        put(1, "6.24", "两融拟向部分客户开放批量委托。应用简介。两融新增模拟操作。")
        put(2, "6.25", "两融新增自助展期，只有收录日期", undated=True)
        put(0, "4.7", "两融交易持仓增加展示内容", age=75)
        put(0, "9.88", "信用账户新增批量展期，隔离样例", conflict=True)
        db.commit()
    copy = dict(pool[0], id="original", title=brokers[2] + "更新交易入口",
                summary="信用账户支持触发委托功能，适用于专业投资者。")
    undated = DatedItem(dict(collected, title=brokers[1] + "试点两融批量下单"), collected.day, disclosed=False)
    pool.extend([undated, copy, dict(copy, id="copy", source="转载示例"),
        dict(pool[0], id="prior", title=brokers[1] + "将上线两融批量展期", summary="",
             publishedAt=(now - timedelta(days=35)).isoformat()),
        dict(pool[0], id="trial", title=brokers[1] + "试点两融批量展期，仅限部分客户", summary="")])

    def address(scope, **filters):
        return "http://localhost/broker-research.html?" + urlencode(dict(workspace="practices", scene="extension",
            brokers=",".join(brokers), scope=scope, days=30, **filters))

    for width, height in [(1366, 880), (320, 430)]:
        page = browser.new_page(viewport={"width":width, "height":height})
        page.route("**/*", fixture)
        errors = []
        page.on("pageerror", lambda e:errors.append(str(e)))
        page.set_default_timeout(8000)

        def download(name):
            with page.expect_download() as file:
                page.get_by_role("button", name=name, exact=True).click()
            with file.value.path().open(encoding="utf-8-sig", newline="") as stream:
                rows = list(DictReader(stream))
            assert "导出 " + str(len(rows)) + " 行" in page.locator(".pc-review-count").inner_text()
            assert not any(key in str(rows) for key in ("隔离样例", "9.88", unknown, "应用简介"))
            return rows

        def step(key, text):
            if page.locator(".pc-quick").is_visible():
                page.get_by_label("选择业务环节").select_option(key)
            else:
                page.locator(".pc-choice").get_by_text(text).click()

        reads.clear()
        page.goto(address("audit"))
        page.wait_for_selector(".pc-audit-row")
        assert page.locator(".pc-audit-row").count() == 8
        levels = page.locator(".pc-levels")
        for label in ["无证据","仅线索","版本原句","仅收录日","产品冲突"]:
            assert label in levels.inner_text()
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        checked = download("导出核查")
        assert {r["机构"] for r in checked} == set(brokers)
        assert len({r["业务环节"] for r in checked}) == 8  # 七步和单列的目录冲突
        levels.get_by_text("产品冲突").click()
        conflicts = download("导出核查")
        assert len(conflicts) == 1 and not conflicts[0]["版本"] and not conflicts[0]["回查入口"]
        assert conflicts[0]["商店标识"] == str(products[0]["trackId"]) and conflicts[0]["冲突天数"] == "1"
        levels.get_by_text("仅收录日").click()
        undated = download("导出核查")
        assert all(r["收录日"] and not r["披露日"] for r in undated)
        assert {r["版本"] for r in undated} == {"","6.25"}
        levels.get_by_text("版本原句").click()
        step("credit","开户与授信")
        assert len(download("导出核查")) == 11
        page.locator(".pc-audit-row").get_by_text("核对 10 份", exact=True).click()
        details = page.locator("dialog.pc-evidence")
        assert details.locator("article").count() == 8
        details.get_by_text("查看更多").click()
        assert details.locator("article").count() == 10
        assert details.get_by_text("关闭", exact=True).bounding_box()["y"] >= 0
        assert details.evaluate("e=>e.scrollWidth<=e.clientWidth")
        details.get_by_text("关闭", exact=True).click()
        step("", "全部环节")
        page.get_by_text("周会清单", exact=True).click()
        assert page.get_by_label("只看两期差异").is_checked()
        assert page.locator(".pc-brief").count() == 8
        delta = download("导出清单")
        assert all(r["待核实问题"] and r["证据"] and r["回查入口"] for r in delta)
        assert not any(r["版本"] in ("5.2","4.9","6.25") for r in delta)
        page.get_by_text("下一页", exact=True).click()
        assert "page=2" in page.url
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        if width == 320:
            assert page.locator(".pc-review-count").bounding_box()["y"] >= 54
        assert download("导出清单") == delta
        assert reads["/api/broker/practices"] == 1
        page.reload()
        page.wait_for_selector(".pc-brief")
        assert "page=2" in page.url and "2 /" in page.locator(".pc-review-pages").inner_text()
        step("extension","合约展期")
        assert "预告 → 试点或灰度" in page.locator(".pc-brief").inner_text()
        assert "仅限部分客户" in page.locator(".pc-brief").inner_text()
        phase = download("导出清单")
        assert len(phase) == 2 and {r["所属期间"] for r in phase} == {"本期","上期"}
        page.locator(".pc-brief footer button").click()
        assert details.locator("article").count() == 2
        assert not reads["/api/broker/research/trial"]
        page.keyboard.press("Escape")
        step("position","持仓与负债")
        page.get_by_label("只看两期差异").uncheck()
        all_rows = download("导出清单")
        same = [r for r in all_rows if r["对照结果"] == "两期同文"]
        assert len(same) == 3 and len({r["来源"] for r in same}) == 2
        page.locator(".pc-brief").filter(has_text="两期同文").locator("footer button").click()
        assert details.locator("article").count() == 2
        details.locator("summary").click()
        assert details.locator('a[href*="store=xiaomi"]').count() == 1
        page.keyboard.press("Escape")
        page.get_by_label("披露来源").select_option("xiaomi")
        mi = download("导出清单")
        assert len(mi) == 1 and mi[0]["版本"] == "5.2" and mi[0]["来源"] == "小米应用商店"
        page.goto(mi[0]["回查入口"])
        page.wait_for_selector("#versions-content .release-row")
        assert page.input_value("#version-store") == "xiaomi" and page.input_value("#version-search") == "v5.2"
        assert "两融交易持仓增加展示内容" in page.inner_text("#versions-content")
        # 按披露日对照，渠道不得合并。列表与导出均使用已有响应。
        reads.clear()
        page.goto(address("trail"))
        page.wait_for_selector(".pc-trail")
        page.get_by_label("时间范围").select_option("90")
        groups = download("导出轨迹")
        assert len(groups) > 8 and "仅收录日" in levels.inner_text()
        assert "scope=trail" in page.url
        page.locator(".pc-review-pages").get_by_text("下一页").click()
        assert download("导出轨迹") == groups
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        step("position","持仓与负债")
        actual = [r for r in download("导出轨迹") if r["版本"] in ("5.2","4.9")]
        assert actual and len({r["来源"] for r in actual}) == 2
        assert all(r["核查结果"] == ("单日披露" if r["来源"] == "小米应用商店" else "多日同文")
                   for r in actual)
        levels.get_by_text("多日同文").click()
        still = download("导出轨迹")
        assert {r["版本"] for r in still} == {"4.7","4.9","5.2"}
        assert {r["不同披露日"] for r in still} == {"3"}
        assert "view=repeated" in page.url
        assert reads["/api/broker/practices"] == 1
        page.reload()
        page.wait_for_selector(".pc-trail")
        assert download("导出轨迹") == still
        trail = page.locator(".pc-trail").first
        assert trail.locator(".pc-trail-day").count() == 2
        summary = trail.locator("details summary")
        summary.click()
        trail.locator("details .pc-trail-day").wait_for()
        summary.click()
        summary.click()
        assert trail.locator(".pc-trail-day").count() == 3
        trail.locator("details .pc-trail-day button").click()
        details.wait_for()
        assert "4.9" in details.inner_text()
        page.keyboard.press("Escape")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        page.goto(phase[0]["回查入口"])
        details.wait_for()
        assert phase[0]["证据"] in details.inner_text()
        page.keyboard.press("Escape")

        with patch("app.routers.broker._pool_all", side_effect=ValueError("fixture upstream")):
            page.goto(address("meeting"))
            page.wait_for_selector(".pc-brief")
            assert page.get_by_label("只看两期差异").is_disabled()
            assert {r["对照结果"] for r in download("导出清单")} == {"暂缓比较"}
            page.get_by_text("证据核查", exact=True).click()
            levels.get_by_text("来源故障").click()
            assert len(download("导出核查")) == 4 * 7
            page.goto(address("meeting", source="news"))
            page.wait_for_selector(".pc-review-count")
            assert page.get_by_label("披露来源").input_value() == "news"
            assert page.get_by_text("导出清单", exact=True).is_disabled()
            assert not page.locator(".pc-brief").count()
            page.get_by_text("披露轨迹", exact=True).click()
            assert page.get_by_text("导出轨迹", exact=True).is_disabled()
        with patch.dict(user, menus=user["menus"][:1]):
            page.goto(address("audit", source="app"))
            page.wait_for_selector(".pc-audit-row")
            assert "产品冲突" not in levels.inner_text()
            permitted = download("导出核查")
            assert all(not r["APP 标识"] and not r["版本"] for r in permitted)
            page.get_by_text("披露轨迹", exact=True).click()
            assert all(not r["APP 标识"] and not r["版本"] and not r["商店标识"] for r in download("导出轨迹"))
            page.get_by_text("周会清单", exact=True).click()
            allowed = download("导出清单")
            assert "broker-terminal" not in str(allowed) and "小米应用商店" not in str(allowed)
            assert not any(r["APP 名称"] or r["商店标识"] for r in allowed)
            step("order","信用委托")
            page.locator(".pc-brief").filter(has_text="触发委托").locator("footer button").click()
            details.locator("summary").click()
            assert details.get_by_text("核对原文", exact=True).count() == 2
            page.keyboard.press("Escape")
            page.get_by_text("证据核查", exact=True).click()
            row = page.locator(".pc-audit-row").filter(has_text="触发委托")
            row.get_by_role("button").click()
            with patch("app.routers.broker.get_json", return_value={
                "links":{"original":"https://example.invalid/story"},
                "body":{"zhKind":"original","zh":"<p>" + copy["summary"] + "</p>"},
            }):
                details.locator("footer").get_by_role("button", name="核对原文", exact=True).click()
                details.locator('a[href*="/story"]').wait_for()
            details.get_by_text("关闭", exact=True).click()
            levels.get_by_text("已核原句").wait_for()
            # 仅升级逐字匹配的那一份，转载来源仍须单独核对。
            matches = [r for r in download("导出核查") if "触发委托" in r["证据"]]
            assert len(matches) == 2 and {r["对照结果"] for r in matches} == {"已核原句","仅线索"}
            assert not reads["/api/broker/apps/vision"]
        assert not errors, errors
        print("七步证据与周会清单通过", width, "核查", len(checked), "差异", len(delta))
        page.close()


def run():
    engine = create_engine("sqlite:///:memory:", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine)
    now = datetime.now(timezone.utc)
    with session() as db:
        for i, (key, product) in enumerate(list(registry().apps.items())[:6]):
            quote = ("新增网格交易功能" if i == 5 else
                     "新增担保品批量划转" if i < 3 else "担保品划转新增划转记录")
            db.add(AppVersion(app_key=key, store="app_store", platform="ios", version="5.1", notes=quote,
                              broker=product["broker"], store_app_id=str(product["trackId"]),
                              external_version_id="5.1", published_at=(now-timedelta(hours=i)).replace(tzinfo=None),
                              url="https://example.invalid/version"))
        from app.android_apps import FORMAT, directory
        from hashlib import sha256
        org, pair = directory()["app-cc"]
        note = "两融交易持仓增加展示内容"
        proof = dict(kind=FORMAT, notes=sha256(note.encode()).hexdigest(), developer=pair["xiaomi"],
                     track=pair["track"], package=pair["package"], version="5.2", date=now.date().isoformat(),
                     batch="0"*64, page="1"*64, peer="2"*64)
        for store, platform in [("app_store","ios"), ("xiaomi","android")]:
            mi = store == "xiaomi"
            db.add(AppVersion(app_key="app-cc", store=store, platform=platform, version="5.2", notes=note,
                broker=org["broker"], app_name=org["app_name"], store_app_id=pair["package"] if mi else pair["track"],
                package=pair["package"] if mi else None, external_version_id="5.2", published_at=now.replace(tzinfo=None),
                url="https://app.mi.com/details?id="+pair["package"] if mi else "https://example.invalid/5.2",
                raw_payload={"_store_original":proof} if mi else {}))
        db.add(AppVersion(app_key="app-cc", store="app_store", platform="ios", version="4.9", notes=note,
            broker=org["broker"], app_name=org["app_name"], store_app_id=pair["track"], external_version_id="4.9",
            published_at=(now - timedelta(days=35)).replace(tzinfo=None), url="https://example.invalid/4.9"))
        db.commit()
    user = dict(id=1, username="reader", display_name="成员", is_admin=False,
                menus=[dict(code="broker-" + k, path=f"/broker-{k}.html") for k in ("feed", "terminal")])
    pool = [dict(id="one", source="公开示例", title="国金证券试点两融批量撤单",
                 summary="信用交易新增批量撤单功能 <img onerror=alert(1)>", tags=[],
                 businessLine="margin", publishedAt=now.isoformat())]
    collected = DatedItem(dict(pool[0], id="two", title="国金证券试点两融批量下单",
                               summary="信用交易新增批量委托功能和校验提示"), now.date(), disclosed=False)
    client = TestClient(app)
    reads = Counter()

    def fixture(route):
        url = urlsplit(route.request.url)
        if url.hostname != "localhost":
            return route.abort()
        assert route.request.method == "GET"
        reads[url.path] += 1
        if url.path.startswith("/api/"):
            response = client.get(url.path[4:] + "?" + url.query)
            return route.fulfill(status=response.status_code, json=response.json())
        path = root / url.path.lstrip("/")
        if path.is_file() and root in path.resolve().parents:
            return route.fulfill(path=str(path))
        route.abort()

    with patch("app.main.current_user", return_value=user), patch("app.deps.SessionLocal", session), \
            patch("app.routers.broker._aihot_enabled", return_value=True), \
            patch("app.routers.broker._pool_all", return_value=pool), \
            patch("app.routers.broker.get_json", return_value={"links":{"original":"https://example.org"}}), \
            sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        for width in (1366, 390):
            reads.clear()
            page = browser.new_page(viewport={"width":width, "height":844})
            errors = []
            page.on("pageerror", lambda e:errors.append(str(e)))
            page.set_default_timeout(6500)
            page.route("**/*", fixture)
            page.goto("http://localhost/broker-research.html")
            page.wait_for_selector("#stream article")
            assert not reads["/api/broker/practices"] and not reads["/assets/practices.js"]
            page.locator("#workspaces").get_by_text("两融做法对读").click()
            page.wait_for_selector(".pc-scroll")
            assert page.locator("table thead th").count() == 4
            assert "批量操作" in page.locator(".pc-scroll").inner_text()
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            if width == 390:
                page.locator(".pc-columns button").last.click()
                assert page.locator(".pc-scroll").evaluate("el=>el.scrollLeft") > 0
            page.locator(".pc-proof").first.click()
            assert page.locator("dialog.pc-evidence a").first.get_attribute("href").startswith("https://apps.apple.com/")
            page.keyboard.press("Escape")
            page.get_by_text("调整机构", exact=True).click()
            page.locator(".pc-options input:not(:checked)").first.check()
            # 机构目录还包括没有证据的券商，选满四家后只有未选的选项禁用。
            options = page.locator(".pc-options input")
            assert options.count() > 5
            assert page.locator(".pc-options input:checked:enabled").count() == 4
            assert page.locator(".pc-options input:not(:checked):disabled").count() == options.count() - 4
            page.get_by_text("确认", exact=True).click()
            assert page.locator("table thead th").count() == 5
            page.get_by_label("只看已选机构").check()
            assert page.locator(".pc-entry").count() == 4
            with page.expect_download() as download:
                page.get_by_text("导出对读", exact=True).click()
            assert len(download.value.path().read_text().splitlines()) == 5
            page.get_by_label("检索所有业务场景").fill("无结果")
            assert page.locator("table thead th").count() == 5
            assert "未发现披露" in page.locator("table").inner_text()
            assert page.get_by_text("导出对读", exact=True).is_disabled()
            page.get_by_role("button", name="重置", exact=True).click()
            page.get_by_label("时间范围").select_option("30")
            if width == 390:
                page.get_by_label("选择业务场景").select_option("order")
                assert page.locator(".pc-quick").is_visible()
                assert page.locator(".pc-heading h2").first.inner_text() == "信用委托"
            else:
                page.locator(".pc-choice").get_by_text("信用委托").click()
            assert "试点或灰度" in page.locator("table").inner_text()
            page.locator(".pc-switch button").last.click()
            assert not page.locator("table").count() and "其他业务" in page.locator(".pc-warning").inner_text()
            page.locator(".pc-switch button").first.click()
            page.get_by_label("披露来源").select_option("news")
            assert reads["/api/broker/practices"] == 1
            assert not page.locator("#practice-room img").count() and not reads["/api/broker/research/one"]
            page.locator(".pc-entry").get_by_text("核对原文", exact=True).first.click()
            page.wait_for_selector('.pc-entry a[href="https://example.org/"]')
            assert "workspace=practices" in page.url and "scene=order" in page.url
            page.reload()
            page.wait_for_selector(".pc-scroll")
            assert page.get_by_label("披露来源").input_value() == "news"
            assert page.get_by_label("时间范围").input_value() == "30"
            page.get_by_label("披露来源").select_option("app")
            if width == 390:
                page.get_by_label("选择业务场景").select_option("position")
                assert page.locator(".pc-quick").is_visible()
                assert page.locator(".pc-heading h2").first.inner_text() == "持仓与盈亏"
            else:
                page.locator(".pc-choice").get_by_text("持仓与盈亏").click()
            assert page.locator(".pc-entry").count() == 1
            assert "1 条同文记录" in page.locator(".pc-repeats").inner_text()
            page.get_by_label("披露来源").select_option("xiaomi")
            assert "小米应用商店" in page.locator(".pc-entry").inner_text()
            assert not page.locator(".pc-repeats").count()
            jump = page.locator('.pc-entry a[href*="tab=versions"]').first.get_attribute("href")
            assert "store=xiaomi" in jump and "version=5.2" in jump
            assert page.locator('.pc-entry a[href*="featureKey=margin_positions"]').count() == 1
            with page.expect_download() as download:
                page.get_by_text("导出对读", exact=True).click()
            contents = download.value.path().read_text()
            assert "小米应用商店" in contents and "Apple App Store" not in contents
            page.reload()
            page.wait_for_selector(".pc-entry")
            assert page.get_by_label("披露来源").input_value() == "xiaomi"
            reads_before = reads["/api/broker/practices"]
            page.get_by_text("两期对读", exact=True).click()
            assert "仅本期有" in page.locator(".pc-pair").first.inner_text()
            assert page.locator(".pc-paired .pc-entry").count() == 1
            page.get_by_label("披露来源").select_option("app")
            assert "两期同文" in page.locator(".pc-pair").first.inner_text()
            assert "本期 1 · 上期 1" in page.locator(".pc-pair").first.inner_text()
            assert page.locator(".pc-paired .pc-entry").count() == 2
            assert "1 条同文记录" in page.locator(".pc-paired .pc-repeats").inner_text()
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            page.get_by_label("只看两期差异").check()
            assert not page.locator(".pc-pair").count()
            assert "暂未发现披露差异" in page.locator(".pc-scroll").inner_text()
            assert not page.locator(".pc-paired").is_visible()
            assert page.get_by_text("导出两期", exact=True).is_disabled()
            page.get_by_label("只看两期差异").uncheck()
            if width == 390:
                # 短视口或长证据清单允许页面滚动至标题，固定导航不能遮住焦点。
                page.set_viewport_size({"width":width, "height":430})
            page.locator(".pc-pair").first.click()
            assert page.get_by_text("返回对读表").is_visible()
            if width == 390:
                heading = page.locator("#pc-compared-evidence h2").bounding_box()
                bar = page.locator(".sidebar").bounding_box()
                assert bar["y"] + bar["height"] <= heading["y"] < 430 - heading["height"]
            assert page.locator('.pc-paired section').last.locator('a[href*="version=4.9"]').count() == 1
            page.get_by_text("返回对读表").click()
            assert page.locator(".pc-pair").first.evaluate("el=>el===document.activeElement")
            if width == 390:
                row = page.locator(".pc-pair").first.bounding_box()
                assert bar["height"] <= row["y"] <= 430 - row["height"]
                page.set_viewport_size({"width":width, "height":844})
            page.get_by_text("查看全部已选").click()
            with page.expect_download() as download:
                page.get_by_text("导出两期", exact=True).click()
            lines = download.value.path().read_text().splitlines()
            assert len(lines) == 4 and all("两期同文" in line for line in lines[1:])
            assert "上期" in lines[-1] and "4.9" in lines[-1] and "小米" in "".join(lines[1:3])
            page.get_by_label("检索所有业务场景").fill("4.9")
            assert "仅上期有" in page.locator(".pc-pair").first.inner_text()
            assert reads["/api/broker/practices"] == reads_before
            page.get_by_label("只看两期差异").check()
            assert "view=changes" in page.url
            assert "scope=periods" in page.url and "scene=position" in page.url
            page.reload()
            page.wait_for_selector(".pc-paired")
            assert page.get_by_label("只看两期差异").is_checked()
            page.get_by_label("只看两期差异").uncheck()
            assert "view=changes" not in page.url
            assert page.get_by_label("检索所有业务场景").input_value() == "4.9"
            assert page.get_by_label("时间范围").input_value() == "30"
            assert "仅上期有" in page.locator(".pc-pair").first.inner_text()
            page.get_by_label("检索所有业务场景").fill("")
            page.get_by_label("时间范围").select_option("7")
            assert "仅本期有" in page.locator(".pc-pair").first.inner_text()
            assert "4.9" not in page.locator(".pc-paired").inner_text()
            page.get_by_label("时间范围").select_option("0")
            assert not page.locator(".pc-paired").count() and "scope=periods" not in page.url
            page.get_by_text("两期对读", exact=True).click()
            assert page.get_by_label("时间范围").input_value() == "30"
            assert "两期同文" in page.locator(".pc-pair").first.inner_text()
            # 聚合来源故障时允许看原句，单选完整来源后再比较。
            with patch("app.routers.broker._pool_all", side_effect=ValueError("fixture upstream")):
                page.goto("http://localhost/broker-research.html?workspace=practices&scene=position&scope=periods")
                page.wait_for_selector(".pc-paired")
                assert "暂缓比较" in page.locator(".pc-pair").first.inner_text()
                assert page.get_by_label("只看两期差异").is_disabled()
                page.get_by_label("披露来源").select_option("app")
                assert "两期同文" in page.locator(".pc-pair").first.inner_text()
            # 无交易终端权限时，从链接指定 APP 也不能看到版本、借鉴或导出的商店信息。
            with patch.dict(user, menus=user["menus"][:1]), patch("app.routers.broker._pool_all", return_value=[*pool, collected]):
                page.goto("http://localhost/broker-research.html?workspace=practices&scene=order&scope=periods&source=app")
                page.wait_for_selector(".pc-paired")
                assert "当前账号仅显示公开动态" in page.locator(".pc-state").inner_text()
                assert not page.locator('#practice-room a[href*="broker-terminal"]').count()
                assert "校验提示" not in page.locator(".pc-paired").inner_text()
                page.locator(".pc-undated").click()
                undated = page.locator("dialog.pc-evidence").inner_text()
                assert "收录日" in undated and "批量下单" in undated
                page.keyboard.press("Escape")
                with page.expect_download() as download:
                    page.get_by_text("导出两期", exact=True).click()
                csv = download.value.path().read_text()
                assert "试点或灰度" in csv and "Apple" not in csv and "小米" not in csv
                assert "校验提示" not in csv and "批量下单" not in csv and "收录日" not in csv
                assert "source=app" not in page.url
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            assert not errors, errors
            print("做法对读通过", width)
            page.close()
        with patch("app.deps.redis_client.mget", side_effect=lambda keys: [None] * len(keys)):
            review(browser, fixture, user, session, pool, collected, now, reads, org)
        browser.close()
    engine.dispose()


if __name__ == "__main__":
    run()
