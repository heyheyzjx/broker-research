"""Only local synthetic notices. Exercise the ordinary library and the dated subview."""
from shutil import which
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from contract_library_smoke import API, INDEX, PAGE, export
from contract_objections_smoke import sample


def check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 880}, accept_downloads=True)
    page.set_default_timeout(6500)
    data, library = sample()
    docs = library["documents"]
    for d in docs[10:]:
        d["kind"] = "contract"
    docs[1].update(effective=docs[1]["published"], evidence="当日适用")
    docs[2].update(effective="2024-12-31", evidence="自上年末适用")
    docs[3].update(objection=None)
    errors, remote = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "/*", lambda r: (remote.append(r.request.url), r.abort()))
    page.goto(PAGE + "?view=contracts&category=history")
    btn = lambda name: page.get_by_role("button", name=name, exact=True)
    btn("公告间隔").click()
    stats = page.locator(".ci-summary")
    items = page.locator(".ci-entry")
    table = page.locator(".ci-tray table")
    search = page.get_by_label("查找公告及摘录")
    expect(stats).to_contain_text("9 份公告")
    expect(stats).to_contain_text("可计算 7 份")
    expect(stats).to_contain_text("间隔中位数 27 天")
    expect(items).to_have_count(8)
    expect(items.first).to_contain_text("缺核定适用日")
    expect(items.first).to_contain_text("只有异议截止日")
    expect(items.nth(1)).to_contain_text("同日 · 0 天")
    expect(items.nth(2)).to_contain_text("早于发布 8 天")
    expect(page.locator(".ci-results img")).to_have_count(0)
    items.first.locator("summary").click()
    expect(items.first.locator("details")).to_contain_text("视为同意")
    search.fill("尚未提交")
    btn("选入对读").first.click()
    assert "topic" not in parse_qs(urlsplit(page.url).query)
    btn("下一页").click()
    expect(items).to_have_count(1)
    btn("选入对读").click()
    btn("并排对读").click()
    expect(table.locator("thead th")).to_have_count(3)
    expect(table.locator(".cl-download")).to_have_count(2)
    expect(table).to_contain_text("缺核定适用日")
    expect(table).to_contain_text("工作日")
    expected = ".".join(docs[i]["id"] for i in (0, 8))
    assert parse_qs(urlsplit(page.url).query)["tag"] == [expected]
    page.reload()
    expect(table.locator("thead th")).to_have_count(3)
    expect(search).to_have_value("")
    expect(items).to_have_count(1)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    if width == 1440:
        rows = export(page, ".ci-results button:has-text('导出筛选结果')")
        assert len(rows) == 9 and rows[0]["公告"].startswith("'=")
        assert [r["间隔（自然日）"] for r in rows[:4]] == ["", "0", "", "25"]
        assert rows[0]["异议表述2"] == "未提出异议" and not rows[0]["生效或适用日"]
        assert rows[3]["异议摘录收录情况"] == "未收录"
        rows = export(page, ".ci-tray button:has-text('导出已选')")
        assert [r["存档编号"] for r in rows] == ["d-" + k for k in expected.split(".")]
    btn("收起对读").click()
    page.get_by_label("公告日期间隔").select_option("dated")
    page.get_by_label("异议摘录收录情况").select_option("has")
    page.get_by_label("公告间隔排序").select_option("longest")
    expect(items).to_have_count(6)
    expect(items.first).to_contain_text("30 天")
    btn("选入对读").first.click()
    btn("选入对读").first.click()
    expect(btn("选入对读").first).to_be_disabled()
    btn("并排对读").click()
    expect(table.locator("thead th")).to_have_count(5)
    if width <= 390:
        page.locator(".ci-tray .co-jumps button").last.click()
        page.wait_for_function("() => {const e = document.querySelector('.ci-tray .co-scroll'); "
                               "return e.scrollWidth - e.scrollLeft - e.clientWidth <= 2}")
        assert table.locator("thead th").last.bounding_box()["width"] <= width - 100
        assert items.first.locator(".ci-dates span").last.evaluate(
            "e => e.offsetHeight <= parseFloat(getComputedStyle(e).lineHeight)+1")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    btn("清空已选").click()
    expect(table).to_have_count(0)
    btn("清空筛选").click()
    search.fill("视为同意")
    search.press("Enter")
    expect(items).to_have_count(1)
    expect(stats).to_contain_text("间隔中位数 —")
    search.fill("无匹配文字")
    search.press("Enter")
    expect(btn("导出筛选结果")).to_be_disabled()
    btn("返回变更追踪").click()
    btn("适用日历").click()
    btn("公告间隔").click()
    expect(items).to_have_count(8)
    page.goto(PAGE + "?view=contracts&category=changes&name=intervals&scope=invalid&tag=gone")
    expect(page.locator(".cl-pane")).to_contain_text("已清空选择")
    expect(page.locator(".cl-pane")).to_contain_text("已清除对应条件")
    assert not errors and not remote, (errors, remote)
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        for width in (1440, 390, 320):
            check(browser, width)
        browser.close()
