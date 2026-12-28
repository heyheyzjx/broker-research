"""独立预览的两融档案浏览器验证，只写入虚构数据。"""
import csv
import io
from shutil import which
import os

demo_origin = "http://127.0.0.1:" + os.environ.get("DEMO_PORT", "3000")
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=which("chromium"),args=["--no-sandbox"])
    for width in (1200,390):
        p = browser.new_page(viewport=dict(width=width,height=850))
        p.set_default_timeout(7000)
        errors = []
        p.on("pageerror",lambda e: errors.append(str(e)))
        p.goto(demo_origin + "/broker-terminal.html?tab=archive")
        p.wait_for_selector("#arc-matrix tr")
        assert p.is_visible("[data-preview]")
        assert "未绑定版本" in p.inner_text("#arc-events")
        assert "同号候选" in p.inner_text("#arc-events")
        assert "文章晚于发布 5 天" in p.inner_text("#arc-events")
        assert p.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if width == 390:
            assert p.locator(".arc-grid").evaluate("n=>n.scrollWidth<=n.clientWidth+1")
        p.select_option("#arc-source", "wechat")
        assert p.locator("#arc-events article").count()
        assert all("公众号" in text for text in p.locator("#arc-events article").all_inner_texts())
        with p.expect_download() as file:
            p.click("#arc-export")
        source = file.value.path().read_text()
        def table(content):
            rows = list(csv.DictReader(io.StringIO(content.lstrip("\ufeff"))))
            assert rows and all(len(row) == 19 and None not in row and None not in row.values() for row in rows)
            assert all(row["数据范围"] == "模拟数据 · 仅供预览" and row["产品标识"] for row in rows)
            assert all(row["功能"] == "合约展期" for row in rows)
            return rows

        rows = table(source)
        assert all(row["时间线范围"] == "公众号" for row in rows)
        events = [row for row in rows if row["记录类型"] == "时间线"]
        assert events and all(row["来源"] == "公众号" and row["原文或标题"] for row in events)
        summary = [row for row in rows if row["记录类型"] == "应用汇总"]
        assert summary and len({row["产品标识"] for row in summary}) == len(summary)
        assert "商店披露" not in source
        p.click("#arc-reset")
        assert p.input_value("#arc-source") == ""
        assert p.locator('#arc-events a[href*="store=app_store"]').count()
        p.check("#arc-disclosed")
        assert p.locator("#arc-matrix button").count() > 0
        assert all("版披露" in row for row in p.locator("#arc-matrix tr").all_inner_texts())
        names = p.locator("#arc-matrix button").all_inner_texts()
        assert p.locator("#arc-audit tr").count() == len(names)
        assert all(any(name in item for name in names) for item in p.locator("#arc-events article").all_inner_texts())
        p.uncheck("#arc-disclosed")
        p.click("#arc-new")
        p.select_option("#arc-form [name=app_key]", "demo-0")
        p.select_option("#arc-form [name=platform]", "华为")
        p.fill("#arc-form textarea","私有测试样例")
        p.click("#arc-save")
        p.wait_for_selector('#arc-list article:has-text("私有测试样例")')
        p.reload()
        p.click("#arc-list button:has-text('编辑')")
        assert p.input_value("#arc-form [name=platform]") == "华为"
        p.fill("#arc-form textarea","修改后的私有测试样例")
        p.click("#arc-save")
        p.wait_for_selector('#arc-list article:has-text("修改后的私有测试样例")')
        with p.expect_download() as dl:
            p.click("#arc-export")
        content = dl.value.path().read_text()
        assert "文章晚于发布 5 天" not in content  # editing selected only demo-0
        p.select_option("#arc-app", "")
        with p.expect_download() as full:
            p.click("#arc-export")
        all_rows = full.value.path().read_text()
        assert all(row["时间线范围"] == "全部来源" for row in table(all_rows))
        assert "文章晚于发布 5 天" in all_rows and "私有测试样例" not in all_rows
        assert "券商名称" in all_rows and "APP 名称" in all_rows
        assert not p.input_value("#arc-broker")
        assert "华为" not in all_rows and "undefined" not in all_rows
        assert "合约展期" in content and "私有测试样例" not in content
        p.on("dialog",lambda dialog: dialog.accept())
        p.click("#arc-list button:has-text('删除')")
        p.wait_for_selector("#arc-list article",state="detached")
        p.select_option("#arc-topic","batch")
        p.wait_for_selector('#arc-heading:has-text("批量展期")')
        assert not errors, errors
        print("两融档案通过",width)
        p.close()
    browser.close()
