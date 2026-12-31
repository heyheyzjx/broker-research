"""Synthetic public documents only. The tests do not contact any authority or issuer."""
import csv
import io
import os
from pathlib import Path
from shutil import which
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ORIGIN = "http://127.0.0.1:" + os.environ.get("DEMO_PORT", "3000")
PAGE = ORIGIN + "/broker-margin.html"
API = "**/api/broker/margin-contracts"
DAY = "2025-04-10"


def synthetic():
    firms = ["松屿证券", "晴湾证券", "云岫证券"]
    sources = [dict(broker=n, legal=n + "股份有限公司", page=f"https://firm{i}.example.org/credit",
                    section="证券金融 / 合同公示", checked=DAY, qualified=DAY) for i, n in enumerate(firms)]
    rows = []
    for i in range(13):
        item_id = f"sample-{i}"
        source = sources[i > 9]
        title = ["关于修订《融资融券业务合同》部分条款的公告", "融资融券合同修订对照表",
                 "融资融券业务合同", "融资融券补充协议"][i % 4]
        rows.append(dict(id=item_id, url=source["page"] + "/" + str(i), source=source["page"], broker=source["broker"],
                         kind=["notice", "comparison", "contract", "supplement"][i % 4],
                         title=title if i != 12 else "=示例，<img src=x onerror=alert(1)>",
                         version=f"第 {i + 1} 版", published=f"2025-03-{31-i}" if i != 5 else "",
                         effective="2025-05-08" if i == 0 else "", checked=DAY if i != 12 else "", collected="",
                         verified=i != 12, related=["sample-1", "sample-2"] if i == 0 else [],
                         topics=["适用范围", "合同变更"] if i == 0 else [],
                         evidence="本次修订后的合同自2025年5月8日起适用。" if i == 0 else ""))
    return dict(registry=dict(url="https://registry.example.org/", total=6, qualified=4,
                              review=1, checked=DAY, unmatched=["北辰证券有限公司"]),
                sources=sources, records=rows, asOf=DAY, updates="ok")


def export(page, selector=".mc-save"):
    with page.expect_download() as job:
        page.locator(selector).click()
    content = job.value.path().read_text(encoding="utf-8-sig")
    return list(csv.DictReader(io.StringIO(content)))


def directory(browser):
    """Large directory, one broker per row, including firms without a confirmed page."""
    page = browser.new_page(viewport={"width": 1280, "height": 720}, accept_downloads=True)
    page.set_default_timeout(6000)
    sample = synthetic()
    sample["registry"].update(qualified=94, total=96)
    for i in range(90):
        name = f"示例{i:02d}证券"
        sample["sources"].append(dict(sample["sources"][0], broker=name, legal=name + "有限公司",
                                      page=f"https://sample{i}.example.org/credit"))
    page.route(API, lambda r: r.fulfill(json=sample))
    page.goto(PAGE + "?view=contracts")
    firms = page.locator(".mc-firm")
    expect(firms).to_have_count(94)
    target = firms.last.locator("span").first.inner_text()
    current = page.locator('.mc-firm[aria-pressed="true"]')
    page.set_viewport_size({"width": 390, "height": 780})
    page.get_by_role("combobox", name="按券商筛选").select_option(label=target)
    expect(page.locator(".mc-chosen")).to_contain_text(target)
    page.set_viewport_size({"width": 1280, "height": 720})
    expect(current).to_be_in_viewport(ratio=0.98)
    page.reload()
    expect(current).to_contain_text(target)
    expect(current).to_be_in_viewport(ratio=0.98)
    assert page.evaluate("window.scrollY === 0")
    expect(page.locator(".mc-save")).to_be_disabled()
    page.locator(".mc-help > summary").click()
    rows = export(page, ".mc-cover")
    by_name = {v["公示全称"]: v for v in rows}
    assert len(rows) == len(by_name) == 94
    assert sum(int(v["合同文本"] or 0) for v in rows) == 3
    assert sum(int(v["待核线索"] or 0) for v in rows) == 1
    assert by_name["北辰证券有限公司"]["收录状态"] == "官网栏目待核"
    assert by_name["北辰证券有限公司"]["栏目地址"] == ""
    assert by_name["北辰证券有限公司"]["合同文本"] == ""
    assert by_name["示例32证券有限公司"]["合同文本"] == "0"
    assert by_name["松屿证券股份有限公司"]["收录状态"] == "已收录合同文本"
    assert all(v["资格核对日"] == DAY for v in rows)
    page.locator(".mc-help > summary").click()
    page.locator(".mc-tools .mc-reset").click()
    expect(current).to_have_text("全部券商12")
    expect(current).to_be_in_viewport(ratio=0.98)
    page.close()


def check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 770}, accept_downloads=True)
    page.set_default_timeout(6000)
    calls, errors = [], []
    sample = synthetic()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: calls.append(r.url))
    page.route(API, lambda r: r.fulfill(json=sample))
    page.goto(PAGE)
    page.wait_for_selector(".bl-row")
    assert not any(urlsplit(r).path == "/api/broker/margin-contracts" for r in calls)
    assert not any(urlsplit(r).path.startswith(("/assets/contract-", "/assets/margin-contracts.")) for r in calls)
    page.get_by_role("button", name="两融合同", exact=True).click()
    items = page.locator(".mc-item")
    expect(items).to_have_count(8)
    expect(page.locator(".bl-status")).to_be_hidden()
    expect(page.locator(".mc-results")).to_contain_text("12 份")
    expect(items.first.locator(".mc-effective")).to_contain_text("2025-05-08")
    expect(items.first.locator(".mc-related")).to_have_count(2)
    expect(items.first.locator(".mc-title")).to_have_attribute("rel", "noopener noreferrer")
    expect(page.locator(".mc-heading")).to_contain_text("2 家有合同文本")
    page.locator(".mc-help > summary").click()
    expect(page.locator(".mc-help")).to_contain_text("确认两融资格 4 家")
    page.locator(".mc-help > summary").click()
    assert len(export(page)) == 12
    page.get_by_role("button", name="下一页", exact=True).click()
    expect(items).to_have_count(4)
    expect(items.last.locator(".mc-date")).to_contain_text("未注明")
    assert "page=2" in page.url
    page.reload()
    expect(items).to_have_count(4)
    page.get_by_role("button", name="上一页", exact=True).click()
    field = page.get_by_role("searchbox", name="搜索合同与变更")
    year = page.get_by_role("combobox", name="发布年份")
    year.select_option("undated")
    expect(items).to_have_count(1)
    assert export(page)[0]["发布日"] == ""
    items.first.locator(".mc-choose").click()
    expect(page.locator(".mc-line")).to_contain_text("松屿证券股份有限公司")
    page.reload()
    expect(year).to_have_value("undated")
    expect(items).to_have_count(1)
    page.locator(".mc-tools .mc-reset").click()
    field.fill("松屿证券股份有限公司   适用范围")
    expect(items).to_have_count(1)
    assert export(page)[0]["关联原件"].count("https://") == 2
    field.fill("")
    if width >= 1080:
        page.locator(".mc-firm").filter(has_text="松屿证券").click()
    else:
        page.get_by_role("combobox", name="按券商筛选").select_option(label="松屿证券")
    page.locator(".mc-tab").filter(has_text="变更公告").click()
    expect(items).to_have_count(3)
    expect(page.locator(".mc-line")).to_contain_text("松屿证券股份有限公司")
    assert {r["券商"] for r in export(page)} == {"松屿证券"}
    field.fill("适用范围")
    expect(items).to_have_count(1)
    page.get_by_role("combobox", name="日期排序").select_option("effective")
    year.select_option("2025")
    query = parse_qs(urlsplit(page.url).query)
    assert query == dict(view=["contracts"], tab=["notice"], mode=["松屿证券"], q=["适用范围"],
                         sort=["effective"], scope=["2025"]), query
    if width == 1440:
        requests, destinations = [], []
        def login(route):
            destinations.append(urlsplit(route.request.url).path)
            route.fulfill(path=Path(__file__).parents[1] / "login.html", content_type="text/html; charset=utf-8")
        page.route("**/login.html?*", login)
        def expired(route):
            requests.append(1)
            route.fulfill(status=401, json={})
        page.route("**/api/auth/me", expired, times=1)
        page.goto(page.url + "&token=discard")
        page.wait_for_url(lambda u: urlsplit(u).path == "/broker-margin.html" and
                          parse_qs(urlsplit(u).query) == query and bool(destinations), timeout=6500)
        expect(items).to_have_count(1)
        page.wait_for_selector(".jump-trigger")
        assert len(requests) == 1 and destinations == ["/login.html"]
        page.wait_for_function("!location.search.includes('discard')")
        assert parse_qs(urlsplit(page.url).query) == query
    page.reload()
    expect(items).to_have_count(1)
    expect(field).to_have_value("适用范围")
    page.locator(".mc-tools .mc-reset").click()
    page.locator(".mc-tab").filter(has_text="待核线索").click()
    expect(items).to_have_count(1)
    expect(items.locator("img")).to_have_count(0)
    assert export(page)[0]["标题"].startswith("'=")
    field.fill("无此关键词")
    expect(page.locator(".mc-save")).to_be_disabled()
    page.get_by_role("button", name="清空筛选", exact=True).click()
    expect(items).to_have_count(8)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
    assert not any(url.startswith("https://") for url in calls)
    page.click('[data-view="all"]')
    page.wait_for_selector(".bl-row")
    expect(page.locator(".mc-root")).to_have_count(0)
    expect(page.locator(".bl-q")).to_have_value("")
    assert "contracts" not in page.url
    if width == 390:
        page.route(API, lambda r: r.fulfill(status=503), times=1)
        page.click('[data-view="contracts"]')
        page.get_by_role("button", name="重新加载", exact=True).click()
        expect(items).to_have_count(8)
        sample["updates"] = "unavailable"
        page.reload()
        expect(items).to_have_count(8)
        expect(page.locator(".mc-warn")).to_contain_text("暂时无法读取")
    assert not errors, errors
    page.close()
    print("合同筛选、逐页检查和全量导出通过", width)


def on_demand(browser):
    page = browser.new_page()
    errors, files, held = [], [], []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("request", lambda req: files.append(urlsplit(req.url).path))
    page.route(API, lambda r: r.fulfill(json=synthetic()))
    page.route("**/margin-contracts.js*", lambda r: held.append(r), times=1)
    page.goto(PAGE)
    page.wait_for_selector(".bl-row")
    page.keyboard.press("Control+k")
    page.locator(".jump-head input").fill("合同")
    expect(page.locator("#jump-results a")).to_have_count(1)
    expect(page.locator("#jump-results a")).to_have_attribute("href", "/broker-margin.html?view=contracts")
    page.keyboard.press("Escape")
    with page.expect_request("**/margin-contracts.js*"):
        page.click('[data-view="contracts"]')
    page.click('[data-view="all"]')
    held[0].continue_()
    page.wait_for_function("Boolean(window.MarginContracts && window.ContractIntervals)")
    page.wait_for_selector(".bl-row")
    expect(page.locator(".mc-root")).to_have_count(0)
    for _ in range(2):
        page.click('[data-view="contracts"]')
        expect(page.locator(".mc-item")).to_have_count(8)
        page.click('[data-view="all"]')
        page.wait_for_selector(".bl-row")
    assets = [f for f in files if f.startswith(("/assets/contract-", "/assets/margin-contracts."))]
    assert len(assets) == len(set(assets)) and "/assets/contract-library.css" in assets
    assert files.count("/api/broker/margin-contracts") == 3
    # A hard failure has a retry. Optional views recover when re-entered.
    page.route("**/margin-contracts.js*", lambda r: r.abort(), times=1)
    page.route("**/contract-objections.js*", lambda r: r.abort(), times=1)
    page.goto(PAGE + "?view=contracts")
    page.locator(".mc-retry").click()
    expect(page.locator(".mc-item")).to_have_count(8)
    assert page.evaluate("Boolean(window.ContractObjections && window.ContractIntervals)")
    assert files.count("/assets/margin-contracts.js") == 3
    assert files.count("/assets/contract-library.js") == 2
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
        for width in (1440, 390, 320):
            check(browser, width)
        directory(browser)
        on_demand(browser)
        browser.close()
