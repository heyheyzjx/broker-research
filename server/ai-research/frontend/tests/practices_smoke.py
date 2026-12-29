"""对读实路由与浏览器验收。仅使用内存台账、合成资讯和本地静态资源。"""
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from shutil import which
from unittest.mock import patch
from urllib.parse import urlsplit

from fastapi.testclient import TestClient
from playwright.sync_api import sync_playwright
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root.parent / "backend"))
from app.main import app
from app.models import AppVersion, BrokerFeedback
from app.app_identity import registry
from app.peer_research import DatedItem


def run():
    engine = create_engine("sqlite:///:memory:", poolclass=StaticPool, connect_args={"check_same_thread": False})
    for model in (AppVersion, BrokerFeedback):
        model.__table__.create(engine)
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
        browser.close()
    engine.dispose()


if __name__ == "__main__":
    run()
