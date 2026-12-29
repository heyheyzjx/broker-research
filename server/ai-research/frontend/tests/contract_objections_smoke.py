"""Local synthetic archive. Do not download files or contact an issuer."""
from shutil import which
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from contract_library_smoke import API, INDEX, PAGE, export, fixture


def sample():
    data, library, _ = fixture()
    docs = library["documents"]
    for i, d in enumerate(docs[:10]):
        method = "书面提交并同时致电" if i % 2 else "前往营业场所书面提出"
        terms = [dict(period="本公告发布之日起3个工作日内", action=method, role="request", units=["working"])]
        quote = f"如对修订有异议，应于本公告发布之日起3个工作日内{method}。"
        if i == 0:
            quote += "如在2025年1月4日前未提出异议，视为同意。"
            terms.append(dict(period="2025年1月4日前", action="未提出异议", role="silence", units=["fixed"]))
        d.update(related=[], kind="notice", title="=业务修订<img src=x>" if i == 0 else "合同修订第"+str(i)+"次",
                 published=f"2025-01-{10-i:02}", effective="2025-02-01", evidence="另行确认自二月起生效",
                 retained=i == 9, objection=dict(quote=quote, page=2, steps=terms))
    docs[0].update(effective="", evidence="只有异议截止日")
    for other in docs[10:]:
        other.update(related=[])
    return data, library


def check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 880}, accept_downloads=True)
    page.set_default_timeout(6500)
    data, library = sample()
    errors, remote = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "/*", lambda r: (remote.append(r.request.url), r.abort()))
    page.goto(PAGE + "?view=contracts&category=history")
    btn = lambda name: page.get_by_role("button", name=name, exact=True)
    btn("异议对读").click()
    items = page.locator(".co-item")
    tray = page.locator(".co-tray")
    results = page.locator(".co-results")
    search = page.get_by_label("搜索异议公告和摘录")
    expect(results).to_contain_text("9 份公告")
    expect(items).to_have_count(6)
    items.first.locator("summary").click()
    expect(items.first.locator(".cl-proof")).to_contain_text("未提出异议")
    expect(items.first.locator("summary")).to_contain_text("PDF 第 2 页")
    items.first.locator("summary").click()
    search.fill("尚未提交")
    btn("加入对读").first.click()
    assert "topic" not in parse_qs(urlsplit(page.url).query)
    results.get_by_text("下一页").click()
    expect(items).to_have_count(3)
    btn("加入对读").first.click()
    btn("并排对读").click()
    selected = page.locator(".co-table")
    expect(selected.locator("thead th")).to_have_count(3)
    expect(selected).to_contain_text("未单列此类表述")
    expect(selected.locator(".cl-download")).to_have_count(2)
    expect(page.locator(".cl-pane img")).to_have_count(0)
    expected = ".".join(library["documents"][i]["id"] for i in (0, 6))
    assert parse_qs(urlsplit(page.url).query)["tag"] == [expected]
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    page.reload()
    expect(selected.locator("thead th")).to_have_count(3)
    expect(search).to_have_value("")
    expect(items).to_have_count(3)
    if width == 1440:
        rows = export(page, ".co-results .cl-file-count button")
        assert len(rows) == 9 and rows[0]["公告"].startswith("'=")
        assert rows[0]["表述2"] == "未提出异议" and not rows[2]["期限摘录2"]
        assert not rows[0]["生效或适用日"] and not rows[0]["日期依据"]
        assert all(r["生效或适用日"] == "2025-02-01" for r in rows[1:])
        rows = export(page, ".co-tray button:has-text('导出已选')")
        assert [r["存档编号"] for r in rows] == ["d-" + k for k in expected.split(".")]
    btn("收起对读").click()
    page.get_by_label("异议期限口径").select_option("multiple")
    expect(items).to_have_count(1)
    search.fill("致 电")
    search.press("Enter")
    expect(results).to_contain_text("没有符合筛选")
    expect(tray).to_contain_text("已选 2")
    btn("清空筛选").click()
    for _ in range(2):
        page.locator(".co-item button:enabled[aria-pressed=false]").first.click()
    expect(tray).to_contain_text("已选 4")
    btn("并排对读").click()
    scroller = tray.locator(".co-scroll")
    expect(scroller).not_to_contain_text("只有异议截止日")
    if width >= 1400:
        assert scroller.evaluate("e => e.scrollWidth <= e.clientWidth + 1")
    elif width <= 390:
        tray.locator(".co-jumps button").last.click()
        expect(scroller.locator("thead th").last).to_be_in_viewport()
        page.wait_for_function("() => {const e = document.querySelector('.co-scroll'); "
                               "return e.scrollWidth - e.scrollLeft - e.clientWidth <= 2}")
    btn("收起对读").click()
    expect(page.locator(".co-item button[aria-pressed=false]").first).to_be_disabled()
    tray.locator(".co-remove").first.click()
    expect(tray).to_contain_text("已选 3")
    btn("清空选择").click()
    btn("返回变更追踪").click()
    btn("异议对读").click()
    expect(tray).to_contain_text("已选 0")
    page.goto(PAGE + "?view=contracts&category=changes&name=objections&tag=gone")
    expect(page.locator(".cl-pane")).to_contain_text("已清空选择")
    expect(tray).to_contain_text("已选 0")
    assert not errors and not remote, (errors, remote)
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
        for width in (1440, 390, 320):
            check(browser, width)
        browser.close()
