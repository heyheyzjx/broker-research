"""端到端使用合成公开资讯，真实 FastAPI 路由与浏览器，禁用外部请求。"""
import sys
from datetime import datetime, timezone
from pathlib import Path
from shutil import which
from unittest.mock import patch
from urllib.parse import urlsplit

from fastapi.testclient import TestClient
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root.parent / "backend"))
from app.main import app

user = dict(id=1, username="demo", display_name="成员", is_admin=False,
            menus=[dict(code="broker-feed", path="/broker-feed.html")])
pool = [dict(id=str(i), source="公开样例", title="中信证券推出两融智能展期" if i else "宏观观察",
             summary="财富管理 APP 新增合约续约" if i else "市场简报", tags=["内部赋能"] if i else [],
             publishedAt=datetime.now(timezone.utc).isoformat()) for i in range(14)]
pool.insert(0, dict(pool[1], id="routine", title="中信证券发布担保品及标的证券调整提醒",
                    summary="点击查看详情", selected=True, priority="P0", reason="可借鉴上线预警系统"))
client = TestClient(app)


def fixture(route):
    url = urlsplit(route.request.url)
    if url.hostname != "localhost":
        return route.abort()
    if url.path.startswith("/api/"):
        response = client.get(url.path[4:] + "?" + url.query)
        return route.fulfill(status=response.status_code, json=response.json())
    file = root / url.path.lstrip("/")
    if file.is_file() and root in file.resolve().parents:
        return route.fulfill(path=str(file))
    route.abort()


def check_reader(page, width):
    """Use repeated titles so that an index keyed by title will fail."""
    requests = []
    def record(request):
        if "/api/broker/" in request.url:
            requests.append(request.url)
    page.on("request", record)
    mode = page.locator("#reading-modes button")
    catalog = page.locator("#reading-index")
    choices = catalog.locator("nav button")
    step = page.locator("#reading-step")
    visible = page.locator("#stream article:visible")
    link = page.url
    if width < 960:
        page.set_viewport_size(dict(width=width, height=440))
    page.locator("#stream article header button").nth(6).click()
    assert page.url == link and visible.count() == 1 and choices.count() == 12
    assert page.locator("#notice").bounding_box()["y"] >= (54 if width < 960 else 0)
    assert catalog.evaluate("el => el.open") == (width >= 1100)
    assert choices.nth(6).get_attribute("aria-current") == "true"
    assert visible.locator("h2:focus").count() == 1
    assert visible.locator(".reading-context").is_visible()
    visible.locator("summary").click()
    visible.locator("[data-pick]").click()
    chosen = visible.locator("[data-pick]").get_attribute("data-pick")
    step.get_by_text("下一篇").click()
    assert visible.locator("[data-pick]").get_attribute("data-pick") != chosen
    assert not visible.locator(".question").is_visible()
    step.get_by_text("上一篇").click()
    assert visible.locator(".question").is_visible()
    assert visible.locator(".saved").get_attribute("data-pick") == chosen
    if width < 1100:
        catalog.locator("summary").click()
    assert choices.nth(6).get_by_text("已选").is_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    choices.last.click()
    assert catalog.evaluate("el => el.open") == (width >= 1100)
    assert step.get_by_text("下一篇").is_disabled() and "12 / 12" in step.inner_text()
    with page.expect_download() as download:
        page.click("#download")
    assert download.value.path().read_text().count("研究备注：") == 12
    mode.first.click()
    assert visible.count() == 12 and not visible.first.locator(".reading-context").is_visible()
    assert visible.last.locator("header button:focus").count() == 1
    mode.last.click()
    assert "12 / 12" in step.inner_text() and page.url == link and not requests
    page.remove_listener("request", record)
    page.set_viewport_size(dict(width=width, height=820))
    page.locator("#pages").get_by_text("下一页").click()
    step.get_by_text("本页 1 / 2").wait_for()
    assert choices.count() == 2 and visible.count() == 1
    page.locator("#pages").get_by_text("上一页").click()
    step.get_by_text("本页 1 / 12").wait_for()
    assert choices.nth(6).locator("b").get_attribute("hidden") is None
    page.click("#basket")
    page.get_by_text("移除", exact=True).click()
    assert choices.nth(6).locator("b").get_attribute("hidden") is not None
    page.click("#close-report")
    page.fill('[name=q]', "ZZZ-empty")
    page.locator("#filters").get_by_text("查询", exact=True).click()
    page.get_by_text("未找到符合条件", exact=False).wait_for()
    assert not catalog.is_visible() and not mode.first.is_visible() and not choices.count()
    page.click("#clear")
    step.get_by_text("本页 1 / 12").wait_for()
    mode.first.click()


with patch("app.main.current_user", return_value=user), patch("app.routers.broker._require_aihot"), \
        patch("app.broker_feedback.research_signals", return_value={}), \
        patch("app.routers.broker._pool_all", return_value=pool), \
        patch("app.routers.broker.get_json", return_value={"links": {"original": "https://example.org"}}), \
        sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=which("chromium"))
    for width in (1366, 390):
        page = browser.new_page(viewport={"width": width, "height": 820})
        errors = []
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.set_default_timeout(4500)
        page.route("**/*", fixture)
        page.goto("http://localhost/broker-research.html")
        page.wait_for_selector("#stream article")
        assert page.locator("#stream article").count() == 12
        first = page.locator("#stream article").first
        assert not first.locator(".question").is_visible()
        first.locator(".basis summary").click()
        assert first.locator(".question").is_visible()
        first.locator(".basis summary").click()
        assert "担保品及标的证券调整提醒" not in page.locator("#stream").inner_text()
        assert page.locator("#stream article").first.bounding_box()["width"] == page.locator(".bar").bounding_box()["width"]
        check_reader(page, width)
        page.click('[aria-controls="activity"]')
        cell = page.get_by_role("button",name="中信证券 · 合约与交易 · 13 篇")
        cell.click()
        page.wait_for_selector('#notice:has-text("中信证券")')
        assert page.locator('[name=step]').input_value() == "合约与交易"
        assert page.locator('[name=cases]').is_checked()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.click("#clear")
        page.wait_for_selector('#notice:has-text("14 条")')
        assert not page.is_visible("#matrix")
        page.click('[aria-controls="method"]')
        assert page.is_visible("#method")
        page.click('[aria-controls="cross"]')
        assert not page.is_visible("#method")
        page.locator('[name="domain"]').select_option("金融科技")
        page.wait_for_selector('#metrics button.picked:has-text("金融科技")')
        page.get_by_role("button", name="金融科技 · 内部赋能").click()
        page.wait_for_selector("#matrix .picked")
        page.locator('[name="cases"]').check()
        page.wait_for_selector('#metrics button.picked:has-text("创新候选")')
        page.click('[aria-controls="mentions"]')
        assert not page.is_visible("#matrix")
        page.locator("#rank button").first.click()
        page.wait_for_selector("#rank .picked")
        page.click('[aria-controls="mentions"]')
        assert not page.is_visible("#rank")
        page.click("#brief")
        assert "全部结果 13 篇" in page.inner_text("#report-body")
        assert page.eval_on_selector("#report", "d => d.scrollWidth <= d.clientWidth")
        page.locator("#report [data-pick]").first.click()
        with page.expect_download() as download:
            page.click("#export-report")
        assert "全部结果 13 篇" in download.value.path().read_text()
        page.keyboard.press("Escape")
        assert page.locator("#stream .saved").count() == 1
        page.get_by_text("下一页").click()
        page.get_by_text("2 / 2").wait_for()
        assert page.locator("#stream article").count() == 1
        page.click("#stream [data-pick]")
        page.locator("#stream").get_by_text("核对原文", exact=True).click()
        page.wait_for_selector('#stream a[href="https://example.org"]')
        with page.expect_download() as download:
            page.click("#download")
        assert "https://example.org" in download.value.path().read_text()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.click("#clear")
        page.get_by_text("1 / 2").wait_for()
        page.click("#basket")
        assert page.locator("#report article").count() == 2
        assert "合约与交易" in page.inner_text(".case-index")
        page.locator(".case-jump").first.click()
        assert page.locator("#report article:focus").count() == 1
        assert page.evaluate("document.querySelector('#report').scrollWidth <= document.querySelector('#report').clientWidth")
        with page.expect_download() as download:
            page.click("#export-report")
        result = download.value.path().read_text()
        assert "两融案例对照" in result and "合约与交易" in result
        assert result.count("衡量指标与下一步") == 2 and "https://example.org" in result
        page.get_by_text("移除", exact=True).first.click()
        page.get_by_text("移除", exact=True).first.click()
        assert page.is_disabled("#export-report")
        page.click("#close-report")
        assert not errors, errors
        print("同业工作台通过", width)
        page.close()
    browser.close()
