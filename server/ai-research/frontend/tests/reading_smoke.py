"""Read the same cross-year page under different time zones, widths and filters."""
from pathlib import Path
import os
from shutil import which
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ORIGIN = "http://127.0.0.1:" + os.environ.get("DEMO_PORT", "3000")
OLD = "2026-12-31T15:59:00Z"
NEW = "2026-12-31T16:01:00Z"


def article(i, when, name, **values):
    return dict(id=f"entry-{i}", publishedAt=when, source=name, title=f"资料 {i}",
                url="/api/broker/original/test", feedback={}, **values)


items = [
    article(1, NEW, "示例服务"),
    article(2, OLD, {"name": "示例服务"}),
    article(3, NEW, "例行调整", noise="例行", wechat=True, timelineAt=OLD),
    article(4, NEW, "__proto__", wechat=True, timelineAt=OLD),
    article(5, None, "两融研究"),
    article(6, "bad", "<span>表单</span>"),
    article(7, OLD, {"name": None}),
    article(8, OLD, "示例独立信源"),
    article(9, OLD, "第二个公众号"),
]
later = [article(10, OLD, "后页"), article(11, NEW, "后页")]


def run(browser, width, zone):
    page = browser.new_page(viewport={"width": width, "height": 800}, timezone_id=zone)
    page.set_default_timeout(5000)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def respond(route):
        params = parse_qs(urlsplit(route.request.url).query)
        requests.append(params)
        second = params.get("page") == ["2"]
        route.fulfill(json={"items": later if second else items, "total": 11, "pageCount": 2})

    page.route("**/api/broker/pool?*", respond)
    page.goto(ORIGIN + "/broker-feed.html")
    index = page.locator(".bl-index")
    summary = index.locator("summary")
    display = page.locator(".bl-list")
    rows = display.locator(".bl-row")

    def open_index():
        if not index.evaluate("box => box.open"):
            summary.click()

    def pick(label):
        open_index()
        index.locator(".bl-choices button").filter(has_text=label).first.click()

    def fits():
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    expect(index).to_be_visible()
    assert index.evaluate("box => box.open") == (width >= 1100)
    expect(rows).to_have_count(9)
    expect(rows.first.locator("time")).to_have_text("00:01")
    expect(display.locator(".bl-day").first).to_contain_text("1 条")
    expect(display).to_contain_text("日期待核")
    expect(display).not_to_contain_text("1970")
    expect(display).to_contain_text("2026-12-31")
    expect(display.locator(".bl-day-date").first).to_have_text("2027-01-01")
    assert display.locator(":scope > .bl-row").evaluate_all("rows=>rows.map(r=>r.dataset.id)") == [
        f"entry-{i}" for i in [1, 2, 4, 5, 6, 7, 8, 9]]
    open_index()
    expect(index.locator("[data-entry]").filter(has_text="2027-01-01").locator("b")).to_have_text("3")
    if width <= 390:
        index.evaluate("""el => {
            window.scrollBy(0, el.getBoundingClientRect().top + 100);
            el.querySelector('[data-entry]').click();
        }""")
        assert summary.bounding_box()["y"] >= page.locator(".sidebar").bounding_box()["height"]
    else:
        pick("2027-01-01")
    expect(rows).to_have_count(3)
    expect(display.locator(".bl-fold summary")).to_contain_text("1 条")
    pick("日期待核")
    expect(rows).to_have_count(2)
    open_index()
    index.locator("[data-index=source]").click()
    expect(rows).to_have_count(9)
    expect(index.locator("span span")).to_have_count(0)
    search = index.locator("input")
    search.fill("没有的来源")
    expect(index.locator(".bl-none")).to_be_visible()
    search.fill("独立")
    expect(index.locator("[data-entry]:visible")).to_have_count(1)
    pick("示例独立信源")
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("资料 8")
    fits()
    open_index()
    search.fill("")
    pick("__proto__")
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("资料 4")
    pick("示例服务")
    expect(rows).to_have_count(2)
    expect(page.locator(".bl-result")).to_contain_text("11 条")
    assert len(requests) == 1
    page.locator(".bl-review").select_option("noise")
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("资料 3")
    page.locator(".bl-review").select_option("")
    page.locator(".bl-pager [data-page='2']").first.click()
    expect(rows).to_have_count(2)
    expect(display).to_contain_text("资料 10")
    assert len(requests) == 2
    fits()

    # New batches keep a chosen source, preserving the deduplicated append order.
    def timeline(route):
        end = "cursor=" in route.request.url
        batch = [items[0], article(10, NEW, "示例服务"), items[7]] if end else items[:2]
        route.fulfill(json={"cards": [{"item": a, "key": a["id"], "anchorAt": a["publishedAt"]}
                                      for a in batch], "nextCursor": None if end else "next"})

    page.route("**/api/broker/timeline?*", timeline)
    page.goto(ORIGIN + "/broker-margin.html?view=selected")
    expect(index).to_be_visible()
    open_index()
    index.locator("[data-index=source]").click()
    pick("示例服务")
    page.locator(".bl-more-btn").click()
    expect(rows).to_have_count(3)
    expect(summary).to_contain_text("示例服务")
    pick("全部")
    expect(rows).to_have_count(4)
    page.locator('[data-view="series"]').click()
    expect(index).to_be_hidden()

    # The retired menu still has direct links. Serve the local historical page only here.
    page.route("**/broker.html", lambda route: route.fulfill(
        path=Path(__file__).resolve().parents[1] / "broker.html", content_type="text/html; charset=utf-8"))
    page.add_init_script("""{
        const read = Storage.prototype.getItem;
        window.reads = 0;
        Storage.prototype.getItem = function(key) {
            if (key === 'broker_read') window.reads++;
            return read.call(this, key);
        };
    }""")
    page.goto(ORIGIN + "/broker.html")
    expect(page.locator("#timeline .item-card")).to_have_count(2)
    assert page.evaluate("window.reads") == 1
    assert page.evaluate("""() => {
        Storage.prototype.setItem = () => {throw new Error("denied")};
        BrokerReading.markRead("demo");
        return true;
    }""")
    assert not errors, errors
    page.close()
    print("本页目录与跨年日期通过", width, zone)


with sync_playwright() as p:
    chromium = p.chromium.launch(executable_path=which("chromium"))
    for width, tz in [(1280, "America/New_York"), (390, "Asia/Shanghai"), (320, "UTC")]:
        run(chromium, width, tz)
    chromium.close()
