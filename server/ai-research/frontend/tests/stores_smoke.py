"""运行 scripts/preview.py 后，用虚构账号验证关注和版本演进。"""
from shutil import which
import os

demo_origin = "http://127.0.0.1:" + os.environ.get("DEMO_PORT", "3000")
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
    for width in (1200, 390):
        page = browser.new_page(viewport=dict(width=width, height=810))
        page.set_default_timeout(6500)
        errors = []
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        calls = []
        page.on("request", lambda req: calls.append(req.url))
        page.goto(demo_origin + "/broker-terminal.html")
        assert page.is_visible("[data-preview]")
        star = '#watch-list [data-follow="demo-0"]'
        page.wait_for_selector(star + ":enabled")
        assert page.locator("#watch-list tbody tr").count() == 3
        page.select_option("#watch-sort", "broker")
        assert "晴湾" in page.inner_text("#watch-list tbody tr:first-child td:nth-child(2)")
        page.select_option("#watch-sort", "count")
        assert "云岫通" in page.inner_text("#watch-list tbody tr:first-child td:nth-child(3)")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.click(star)
        page.wait_for_selector(star + '[aria-pressed="true"]:enabled')
        page.reload()
        page.wait_for_selector(star + '[aria-pressed="true"]:enabled')
        assert page.is_checked("#watch-only")
        assert page.locator("#watch-list tbody tr").count() == 1
        calls.clear()
        page.click('#watch-list [data-action="versions"]')
        page.wait_for_selector(".release-row .store-previous")
        assert page.input_value("#version-app") == "demo-0"
        assert page.input_value("#version-broker") == "云岫证券"
        assert page.locator("#versions-content .release-row").count() == 3
        earlier = page.locator("#versions-content .release-row").last
        assert "待核实" in earlier.locator(".version-feature-tag").inner_text()
        assert "新增两融合约展期申请功能" in earlier.locator(".store-quote").inner_text()
        page.uncheck("#show-evidence")
        assert not earlier.locator(".store-quote").count()
        page.check("#show-evidence")
        page.select_option("#version-feature", "margin_contract")
        page.wait_for_selector(".release-row .version-feature-tag")
        rows = page.locator("#versions-content .release-row")
        assert rows.locator(".release-when b").all_inner_texts() == ["v5.2", "v5.0"]
        assert "待核实" not in rows.first.locator(".version-feature-tag").inner_text()
        assert "待核实" in rows.last.locator(".version-feature-tag").inner_text()
        assert "新增两融合约展期申请功能" in rows.last.locator(".store-quote").first.inner_text()
        page.select_option("#version-feature", "")
        page.wait_for_selector(".release-row .store-previous")
        assert sum("/api/broker/apps?" in url for url in calls) == 1
        page.click(".release-row .version-notes:not(.store-previous) summary")
        assert "优化交易体验" in page.inner_text("#versions-content")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.click(".release-row .store-previous summary")
        assert "缺少功能引文" in page.inner_text(".release-row .store-previous")
        boxes = page.locator("[data-version-id]")
        boxes.first.check()
        boxes.nth(1).check()
        assert boxes.nth(2).is_disabled()
        page.uncheck("#show-logs")
        page.click("#compare-versions")
        assert page.locator("#diff-dialog[open] section").count() == 2
        page.click("#diff-dialog button")
        page.click(".release-row .version-feature-tag")
        page.wait_for_selector("#evolution-content .release-row")
        assert "云岫通" in page.inner_text("#evolution-content")
        page.select_option("#evolution-days", "0")
        page.wait_for_selector("#evolution-content .release-row")
        assert sum("/features/timeline?" in url and "days=0&" in url for url in calls) == 1
        page.click('#evolution-content [data-action="versions"]')
        assert page.input_value("#version-search") == "v5.2"
        page.select_option("#version-broker", "晴湾证券")
        page.wait_for_selector('#versions-content b:has-text("1.3")')
        assert page.input_value("#version-search") == ""
        assert page.input_value("#version-app") == "demo-2"
        assert "华为" not in page.inner_text("#panel-versions")
        page.locator('.terminal-tabs [data-tab="versions"]').focus()
        for key, tab in [("ArrowLeft", "archive"), ("End", "compare"),
                         ("Home", "watch"), ("ArrowRight", "archive")]:
            page.keyboard.press(key)
            assert page.locator('.terminal-tabs [aria-selected="true"]:focus').get_attribute("data-tab") == tab
        page.click('[data-tab="watch"]')
        calls.clear()
        page.route("**/api/broker/apps/updates?days=30&**", lambda route: route.fulfill(
            status=400, json={"detail": "preview unavailable"}), times=1)
        page.click("#watch-digest")
        page.wait_for_selector('#watch-list button:has-text("重试")')
        calls.clear()
        page.click('#watch-list button:has-text("重试")')
        page.wait_for_selector(".watch-update")
        assert page.locator(".watch-update").count() == 2
        assert "到期日查询" in page.inner_text(".watch-update:first-child")
        page.select_option("#watch-days", "7")
        page.wait_for_selector(".watch-update")
        assert page.locator(".watch-update").count() == 1
        page.select_option("#watch-days", "90")
        page.wait_for_selector(".watch-update")
        assert page.locator(".watch-update").count() == 3
        assert sum("/apps/updates?" in url and "mine=true" in url for url in calls) == 3
        page.check("#watch-margin")
        page.wait_for_selector(".watch-update")
        assert page.locator(".watch-update").count() == 2
        page.select_option("#watch-store", "tracked")
        page.wait_for_selector(".watch-update")
        assert page.locator(".watch-update").count() == 3
        page.uncheck("#watch-margin")
        page.select_option("#watch-store", "tencent")
        page.wait_for_selector('.watch-update:has-text("未披露更新说明")')
        assert page.locator(".watch-update").count() == 1
        page.select_option("#watch-store", "xiaomi")
        page.wait_for_selector('.watch-update:has-text("小米")')
        assert "展期申请" in page.inner_text("#watch-list")
        page.click(".watch-update .view-app")
        page.wait_for_selector('#versions-content b:has-text("5.2.1")')
        assert page.input_value("#version-store") == "xiaomi"
        assert page.input_value("#version-search").lower() == "v5.2.1"
        page.click('[data-tab="watch"]')
        page.select_option("#watch-store", "app_store")
        page.wait_for_selector('.watch-update:has-text("到期日查询")')
        page.fill("#watch-keyword", "展期")
        page.wait_for_selector('#watch-count:has-text("1 条更新")')
        assert page.locator(".watch-update").count() == 1
        assert "展期申请" in page.inner_text("#watch-list")
        page.uncheck("#watch-only")
        page.fill("#watch-keyword", "担保品")
        page.wait_for_selector('.watch-update:has-text("掌上松屿")')
        assert "掌上松屿" in page.inner_text("#watch-list")
        assert page.locator(".watch-update").count() == 1
        page.fill("#watch-search", "云岫")
        page.wait_for_selector('#watch-list .empty')
        assert "没有匹配" in page.inner_text("#watch-list")
        page.fill("#watch-keyword", "")
        page.wait_for_selector('.watch-update:has-text("到期日查询")')
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.click(".watch-update:first-child .view-app")
        page.wait_for_selector('#versions-content b:has-text("5.2")')
        assert page.input_value("#version-store") == "app_store"
        assert page.input_value("#version-search") == "v5.2"
        assert page.input_value("#version-app") == "demo-0"
        page.click('[data-tab="watch"]')
        page.click("#watch-apps")
        page.fill("#watch-search", "")
        page.check("#watch-only")
        page.click(star)
        page.wait_for_selector(star + '[aria-pressed="false"]:enabled')
        assert not page.is_checked("#watch-only")
        assert not errors, errors
        print("按账号关注和苹果历史版本核对通过", width)
        page.close()
    browser.close()
