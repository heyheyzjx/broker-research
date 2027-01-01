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

    owner = [31]

    def me(route):
        route.fulfill(json={"user": {"id": owner[0], "is_admin": True, "username": "演示"},
                            "menus": [{"path": "/broker-feed.html"}, {"path": "/broker-margin.html"}]})

    page.route("**/api/auth/me", me)
    page.route("**/api/broker/pool?*", respond)
    page.add_init_script("""localStorage.setItem("broker_read", JSON.stringify(["entry-1"]))""")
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

    refine = index.locator(".bl-refine")

    def scope(label):
        open_index()
        expect(refine).to_have_text(label)
        refine.click()

    def fits():
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    expect(index).to_be_visible()
    assert index.evaluate("box => box.open") == (width >= 1100)
    expect(rows).to_have_count(9)
    expect(page.locator(".bl-row.read")).to_have_count(0)
    reading = page.locator(".bl-reading")
    expect(reading).to_be_visible()
    mark = rows.first.locator("[data-read]")
    mark.click()
    expect(mark).to_have_text("已读")
    reading.select_option("read")
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("资料 1")
    expect(page.locator(".bl-result")).to_contain_text("11 条")
    mark.click()
    expect(rows).to_have_count(0)
    expect(reading).to_be_visible()
    expect(display).to_contain_text("暂无已读")
    reading.select_option("")
    expect(rows).to_have_count(9)
    reading.select_option("unread")
    mark.click()
    expect(rows).to_have_count(8)
    expect(rows.first).to_contain_text("资料 2")
    page.context.route("**/api/broker/original/test", lambda route: route.fulfill(body="example"))
    with page.expect_popup() as article_page:
        rows.first.locator(".bl-row-title a").click()
    expect(article_page.value.locator("body")).to_have_text("example")
    article_page.value.close()
    expect(rows).to_have_count(7)
    reading.select_option("read")
    expect(rows).to_have_count(2)
    rows.nth(1).locator("[data-read]").click()
    reading.select_option("")
    expect(page.locator(".bl-row.read")).to_have_count(1)
    assert len(requests) == 1
    assert page.evaluate("JSON.parse(localStorage.getItem('broker_read'))") == ["entry-1"]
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
    scope("在当天按来源查看")
    expect(index.locator("[data-entry]")).to_have_count(3)
    expect(index.locator(".bl-choices button").first).to_contain_text("当日全部")
    expect(index.locator(".bl-choices b").first).to_have_text("3")
    pick("__proto__")
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("资料 4")
    expect(summary).to_contain_text("2027-01-01")
    expect(summary).to_contain_text("__proto__")
    scope("取消日期限定")
    expect(summary).not_to_contain_text("2027-01-01")
    expect(rows).to_have_count(1)
    index.locator("[data-index=date]").click()
    expect(refine).to_be_hidden()
    pick("日期待核")
    expect(rows).to_have_count(2)
    scope("在待核日期内按来源查看")
    expect(index.locator(".bl-choices button").first).to_contain_text("待核日期全部")
    pick("<span>表单</span>")
    expect(rows).to_have_count(1)
    expect(summary).to_contain_text("<span>表单</span>")
    expect(summary.locator("span span")).to_have_count(0)
    open_index()
    index.locator("[data-index=date]").click()
    pick("日期待核")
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
    scope("在该来源按日期查看")
    expect(index.locator(".bl-choices button").first).to_contain_text("该来源全部")
    expect(index.locator("[data-entry]")).to_have_count(2)
    pick("2026-12-31")
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("资料 2")
    expect(summary).to_contain_text("示例服务")
    fits()
    expect(page.locator(".bl-result")).to_contain_text("11 条")
    assert len(requests) == 1
    page.locator(".bl-review").select_option("noise")
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("资料 3")
    expect(summary).not_to_contain_text("示例服务")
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
    expect(page.locator(".bl-row.read")).to_have_count(1)
    open_index()
    index.locator("[data-index=source]").click()
    pick("示例服务")
    scope("在该来源按日期查看")
    pick("2027-01-01")
    reading.select_option("unread")
    expect(rows).to_have_count(0)
    page.locator(".bl-more-btn").click()
    expect(rows).to_have_count(1)
    expect(rows.first).to_contain_text("资料 10")
    expect(summary).to_contain_text("2027-01-01")
    reading.select_option("")
    expect(rows).to_have_count(2)
    pick("全部")
    expect(rows).to_have_count(3)
    expect(summary).to_contain_text("示例服务")
    scope("取消来源限定")
    expect(rows).to_have_count(4)
    page.locator('[data-view="series"]').click()
    expect(index).to_be_hidden()
    expect(reading).to_be_hidden()
    owner[0] = 32
    page.goto(ORIGIN + "/broker-feed.html")
    expect(rows).to_have_count(9)
    expect(page.locator(".bl-row.read")).to_have_count(0)
    rows.nth(1).locator("[data-read]").click()
    expect(rows.nth(1).locator("[data-read]")).to_have_text("已读")
    owner[0] = 31
    page.reload()
    expect(page.locator(".bl-row.read")).to_have_count(1)
    expect(page.locator(".bl-row.read")).to_contain_text("资料 1")
    page.evaluate("() => { Storage.prototype.setItem = () => {throw new Error('denied')}; }")
    rows.nth(1).locator("[data-read]").click()
    reading.select_option("read")
    expect(rows).to_have_count(2)
    expect(page.get_by_text("阅读标记仅在本次页面有效", exact=True)).to_be_visible()
    fits()

    # The retired menu still has direct links. Serve the local historical page only here.
    page.route("**/broker.html", lambda route: route.fulfill(
        path=Path(__file__).resolve().parents[1] / "broker.html", content_type="text/html; charset=utf-8"))
    page.add_init_script("""{
        const read = Storage.prototype.getItem;
        window.reads = 0;
        Storage.prototype.getItem = function(key) {
            if (key.startsWith('broker_read:')) window.reads++;
            return read.call(this, key);
        };
    }""")
    page.goto(ORIGIN + "/broker.html")
    expect(page.locator("#timeline .item-card")).to_have_count(2)
    assert page.evaluate("window.reads") == 1
    assert page.evaluate("""() => {
        const storage = "broker_read:v2:31";
        localStorage.setItem(storage, "{");
        if (BrokerReading.readSet().size) return false;
        const full = Array.from({length: 2000}, (_, i) => "a" + i);
        localStorage.setItem(storage, JSON.stringify(full));
        BrokerReading.markRead("a0");
        BrokerReading.markRead("new");
        const ids = BrokerReading.readSet();
        return ids.size === 2000 && ids.has("a0") && !ids.has("a1") && ids.has("new");
    }""")
    assert page.evaluate("""() => {
        Storage.prototype.setItem = () => {throw new Error("denied")};
        BrokerReading.markRead("demo");
        return BrokerReading.readSet().has("demo");
    }""")
    assert not errors, errors
    page.close()
    print("本页目录与跨年日期通过", width, zone)


with sync_playwright() as p:
    chromium = p.chromium.launch(executable_path=which("chromium"))
    for width, tz in [(1280, "America/New_York"), (390, "Asia/Shanghai"), (320, "UTC")]:
        run(chromium, width, tz)
    chromium.close()
