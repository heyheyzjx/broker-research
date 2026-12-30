"""Compare the same public feature across releases without carrying private notes across accounts."""
from csv import reader
from io import StringIO
from shutil import which
import os

from playwright.sync_api import expect, sync_playwright

BASE = "http://127.0.0.1:" + os.environ.get("DEMO_PORT", "3000")
PATH = "/broker-terminal.html?tab=compare&appKeys=demo-0%2Cdemo-1&featureKey=margin_contract&margin=1&scope=multiple"
KEY = "margin_contract"
OPEN = '.compare-table [data-history="margin_contract"]'
API = "**/features/timeline?*"


def item(i, code="demo-1", when="2026-03-31T16:30:00", verified=True, **kwargs):
    row = dict(app_key=code, published_at=when, store="app_store", version="2."+str(i), url="https://example.invalid",
               features=[dict(feature_key=KEY, evidence="信用合约展期 "+str(i), text_verified=verified,
                              feature="管理合约<img src=x>")])
    return row | kwargs


def timeline():
    records = [item(i) for i in range(4)] + [
        item(4, "demo-0", id=21, store="xiaomi", version_code="421"),
        item(5, "demo-0", None), item(6, "demo-1", None),
        item(7, "demo-1", "2025-02-11"), item(8, verified=False), item(9, "demo-2"),
        item(10, "demo-0", "2026-03-31T15:59:59Z")]
    return dict(feature_key=KEY, offset=0, version_total=len(records), items=records,
                store_total=1, store_hints=[dict(app_key="demo-0", version="1.2", store="app_store",
                    feature_key=KEY, quote="新增信用合约查询", published_at="2026-04-01")],
                wechat_total=1, wechat=[dict(app_key="demo-1", feature_key=KEY, published_at="2026-04-02",
                                             title="栏目", quote="信用合约操作", source="公开稿")])


def check(browser, width):
    page = browser.new_page(viewport=dict(width=width, height=844))
    page.set_default_timeout(5500)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def reply(r):
        requests.append(r.request.url)
        r.fulfill(json=timeline() if len(requests)>1 else timeline() | dict(feature_key="unrelated"))

    page.route(API, reply)
    page.goto(BASE+PATH)
    expect(page.locator(OPEN)).to_be_visible()
    assert not requests
    page.click(OPEN)
    dialog = page.locator("#reading-dialog")
    table = dialog.locator("table")
    dialog.get_by_role("button", name="重新读取").click()
    expect(table).to_be_visible()
    assert len(requests) == 2 and requests[0] == requests[1] and "featureKey=margin_contract&days=0" in requests[0]
    assert not dialog.locator("img, a").count()
    assert table.locator("tbody tr").count() == 4
    assert table.locator("tbody tr").first.locator("th").inner_text().startswith("2026 Q2")
    assert table.locator("tbody tr").first.locator("td").first.inner_text().find("构建 421") >= 0
    expect(page.locator("#reading-counts")).to_contain_text("9 条")
    page.check("#reading-shared")
    expect(table.locator("tbody tr")).to_have_count(1)
    expect(page.locator("#reading-counts")).to_contain_text("5 条")
    if width <= 390:
        page.click("#reading-jumps button:last-child")
        expect(table.locator("thead th").last).to_be_in_viewport()
    assert dialog.evaluate("d=>d.scrollWidth <= d.clientWidth+1")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    assert dialog.evaluate("""d=>{
        const box=d.getBoundingClientRect(), b=d.querySelector("header form button");
        const label=document.createRange();
        label.selectNodeContents(b);
        const root=document.documentElement;
        return box.left >= 0 && box.right <= root.clientWidth &&
            Math.abs(box.left - (root.clientWidth-box.width)/2) <= 1 &&
            Math.abs(box.top - (root.clientHeight-box.height)/2) <= 1 && label.getClientRects().length === 1;
    }""")
    with page.expect_download() as result:
        page.click("#reading-export")
    rows = list(reader(StringIO(result.value.path().read_text(encoding="utf-8-sig"))))
    assert len(rows) == 6 and all(len(r) == len(rows[0]) and not r[-1] for r in rows[1:])
    page.click("#reading-content summary")
    expect(table.locator(".reading-record")).to_have_count(5)
    # Anchor a release from the expanded tail. A version on the other side of midnight is in Q1.
    pick = dialog.locator("details .reading-record").last.get_by_role("button", name="以此版对读")
    pick.scroll_into_view_if_needed()
    coords = "()=>{const e=document.querySelector('#reading-content');return [e.scrollTop,e.scrollLeft]}"
    before = page.evaluate(coords)
    pick.click()
    span = dialog.get_by_role("combobox", name="参照日前后范围")
    expect(span).to_be_focused()
    expect(span).to_have_value("30")
    expect(page.locator("#reading-kind")).to_be_hidden()
    expect(page.locator("#reading-counts")).to_contain_text("5 条 · 2 款 APP · 日期待核 2 条")
    expect(table.locator(".reading-anchor")).to_have_count(1)
    anchor = table.locator(".reading-record").filter(has=page.locator(".reading-anchor"))
    expect(anchor).to_contain_text("版本 2.3")
    expect(table).to_contain_text("相隔 1 天")
    assert "421" not in table.inner_text() and not dialog.locator("a, img").count()
    expect(table.locator("thead th").last).to_be_in_viewport()
    span.select_option("7")
    expect(table.locator("tbody tr")).to_have_count(3)
    assert dialog.evaluate("d=>d.scrollWidth <= d.clientWidth+1")
    assert page.locator("#reading-bar").evaluate("b=>b.scrollWidth <= b.clientWidth+1")
    if width == 1440:
        with page.expect_download() as near:
            dialog.get_by_role("button", name="导出日期对读").click()
        lines = list(reader(StringIO(near.value.path().read_text(encoding="utf-8-sig"))))
        assert len(lines) == 10 and all(len(r) == 25 and not r[23] and r[9] == "7" for r in lines[1:])
        assert [r[18] for r in lines[1:] if r[20] == "是"] == ["2.3"]
        earlier = next(r for r in lines[1:] if r[18] == "2.10")
        assert [earlier[i] for i in (10,16,17)] == ["此前最近","1","2026-03-31"]
    dialog.get_by_role("button", name="返回季度").click()
    expect(pick).to_be_focused()
    assert page.is_checked("#reading-shared") and len(requests) == 2
    assert all(abs(a-b) <= 2 for a,b in zip(before,page.evaluate(coords)))
    expect(table.locator("tbody tr")).to_have_count(1)
    expect(table.locator("details[open]")).to_have_count(1)
    page.fill("#reading-search", "421")
    expect(page.locator("#reading-export")).to_be_disabled()
    page.uncheck("#reading-shared")
    expect(page.locator("#reading-counts")).to_contain_text("1 条")
    page.click("#reading-reset")
    page.select_option("#reading-source","xiaomi")
    expect(table.locator(".reading-record")).to_have_count(1)
    dialog.get_by_role("button", name="以此版对读").click()
    expect(page.locator("#reading-counts")).to_contain_text("1 条 · 1 款 APP")
    dialog.get_by_role("button", name="返回季度").click()
    expect(page.locator("#reading-source")).to_have_value("xiaomi")
    page.select_option("#reading-kind","wechat")
    expect(table).to_contain_text("信用合约操作")
    assert "构建" not in table.inner_text()
    page.click("#reading-reset")
    page.select_option("#reading-kind","clue")
    expect(table).to_contain_text("新增信用合约查询")
    page.select_option("#reading-kind","archive")
    expect(table).to_contain_text("信用合约展期 8")
    expect(dialog.get_by_role("button", name="以此版对读")).to_have_count(0)
    page.select_option("#reading-kind","confirmed")
    page.fill("#reading-search", "2.10")
    dialog.get_by_role("button", name="以此版对读").click()
    expect(table).to_contain_text("相隔 1 天")
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    page.click(OPEN)
    expect(page.locator("#reading-kind")).to_be_visible()
    expect(table.locator("tbody tr")).to_have_count(4)
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        for size in (1440,390,320):
            check(browser,size)
        browser.close()
