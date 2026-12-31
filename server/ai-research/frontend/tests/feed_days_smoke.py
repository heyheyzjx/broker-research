"""On-demand-only feed dates, no stale totals on a failed check, numeric CSV."""
import csv
from datetime import date, timedelta
import os
from pathlib import Path
from shutil import which
import sys
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import sync_playwright, expect

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
from app.feed_days import COLUMNS, SOURCE_COLUMNS


def sample():
    days = []
    for n in range(31):
        row = dict.fromkeys(COLUMNS, 0)
        row["day"] = (date(2026, 1, 5) - timedelta(days=n)).isoformat()
        # Thirteen articles from day 12 received responses on the next day.
        if n == 11:
            row.update(calls=13, received=13)
        if n == 12:
            row.update(arrived=800, browseable=45, search_only=14, outside_pool=30, unpublished=711,
                       failed_unpublished=711, unresolved=50, not_found=661, fetch_ok=1, fetch_failed=9,
                       not_feed=5, feed_syntax=4, calls=1201, received=10, request_failed=1191,
                       recovered_visible=7, recovered_search=5, recovered_outside=2,
                       recovered_selected=3, recovered_blocked=1, recovered_ineligible=1,
                       regular_verified=23, regular_visible=19)
        row["error"] = "private sample"
        days.append(row)
    return dict(checked_at="2026-01-04T16:15:00Z", days=days)


def feeds(span):
    def item(issuer, **changes):
        row = dict.fromkeys(SOURCE_COLUMNS, 0)
        row.update(id=issuer, name="演示信用业务", kind="rss", last_at=None, last_ok_at=None, latest=None,
                   error="private response")
        row.update(changes)
        return row

    now = "2026-01-04T16:15:00Z"
    rows = [
        item("same-01", arrived=12, browseable=3, recovered_visible=2, unpublished=5, outside_pool=4,
             recovered_outside=4, recovered_selected=1, recovered_blocked=2, recovered_ineligible=1,
             failed_unpublished=4, not_found=3, unresolved=1, fetch_failed=2, fetch_ok=1,
             not_feed=2, last_ok_at=now, last_at=now, latest="ok"),
        item("same-02", fetch_failed=5, feed_syntax=5, last_at=now, latest="feed_syntax",
             arrived=7, outside_pool=7, recovered_outside=7, recovered_blocked=7),
        item("mixed-03", name="资管动态", fetch_ok=4, fetch_failed=1, fetch_denied=1, last_at=now,
             last_ok_at="2026-01-03T13:41:20Z", latest="fetch_denied"),
        item("empty-04", name="<img src=x onerror=fail()> 仅作演示"),
    ]
    return dict(span=span, checked_at=now, sources=rows)


def exercise(page, base):
    errors, calls, scripts = [], [], []
    page.set_default_timeout(9000)
    page.on("pageerror", lambda err: errors.append(str(err)))
    payload = sample()
    sources, searches, summaries = [], [], []
    drill = []

    def route(r):
        req = r.request
        url = urlsplit(req.url)
        if not req.url.startswith(base + "/") or req.method != "GET":
            errors.append("unexpected request")
            return r.abort()
        if url.path == "/api/admin/operations/feed/days":
            calls.append(url.path)
            if len(calls) == 2:
                return r.fulfill(status=503, json={"detail": "private sample"})
            return r.fulfill(json=payload)
        if url.path == "/api/admin/operations/feed/days/2025-12-24/sources":
            drill.append(url.query)
            if len(drill) == 1:
                return r.fulfill(status=503, json={"detail": "private response"})
            report = feeds(1)
            report["day"] = "2025-12-25" if len(drill) == 2 else "2025-12-24"
            if len(drill) == 4:
                report["sources"][0]["not_found"] += 1
            if len(drill) == 5:
                report["checked_at"] = "2026-01-24T00:00:00Z"
            for row in report["sources"]:
                for field in ("last_at", "last_ok_at"):
                    if row[field] and len(drill) != 3:
                        row[field] = "2025-12-23T16:00:00Z"
            return r.fulfill(json=report)
        if url.path == "/api/admin/operations/feed/sources":
            span = int(parse_qs(url.query)["span"][0])
            sources.append(span)
            report = feeds(span)
            if len(sources) == 4:
                report["sources"] *= 2
            if len(sources) == 5:
                return r.fulfill(status=503, json={"detail": "private response"})
            if len(sources) == 6:
                report["sources"] = []
            return r.fulfill(json=report)
        if url.path == "/api/admin/aihot/sources":
            if url.query == "page=1":
                summaries.append(url.query)
                return r.continue_()
            searches.append(parse_qs(url.query)["q"])
            return r.fulfill(json={"rows": [], "totals": {"total": 0}})
        if url.path.startswith("/assets/feed-days."):
            scripts.append(url.path)
        r.continue_()

    page.route("**/*", route)
    page.goto(base + "/admin.html")
    open_days = page.locator("#feed-by-day")
    expect(open_days).to_be_visible()
    assert not calls and not scripts
    open_days.click()
    root = page.locator("#feed-days")
    expect(root).to_be_visible()
    expect(root).to_contain_text("2026/01/05 00:15")
    expect(root.locator("[data-day]")).to_have_count(14)
    expect(root.locator("#fd-detail")).to_contain_text("2025-12-24")
    expect(root.locator("#fd-detail")).to_contain_text("HTTP 404")
    expect(root.locator("#fd-detail")).to_contain_text("1,201")
    expect(root.locator("[data-totals] .fd-recovered")).to_contain_text("入库稿件中的补稿 14 篇")
    expect(root.locator("#fd-detail .fd-recovered")).to_contain_text("默认可见 7 篇")
    expect(root.locator("#fd-detail .fd-recovered")).to_contain_text("含精选 3 篇")
    expect(root.locator("[data-totals] .fd-recovered")).to_contain_text("通过筛选但未入池 1 篇")
    expect(root.locator("#fd-detail .fd-regular")).to_contain_text("常规分析有回执 23 篇")
    expect(root.locator("#fd-detail .fd-regular")).to_contain_text("其中默认可见 19 篇")
    expect(root.locator("[data-totals] .fd-regular")).to_contain_text("最近入库日 2025-12-24")
    expect(root).not_to_contain_text("private")
    assert root.locator("[data-days-list]").evaluate("""list => {
        const box = list.getBoundingClientRect();
        const day = list.querySelector('[aria-pressed=true]').getBoundingClientRect();
        return day.top >= box.top && day.bottom <= box.bottom;
    }""")
    for width in (1500, 1200, 1024, 680, 390, 320):
        page.set_viewport_size({"width": width, "height": 855})
        assert root.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), width
        root.locator('[data-day="2026-01-05"]').click()
        expect(root.locator("#fd-detail")).to_contain_text("当日没有此类失败稿")
        expect(root.locator("#fd-detail")).to_contain_text("未查到匹配的补稿")
        root.locator('[data-day="2025-12-24"]').click()
        expect(root.locator("#fd-detail")).to_contain_text("结果未决")
    root.locator("[data-days]").select_option("7")
    expect(root.locator("[data-day]")).to_have_count(7)
    expect(root).not_to_contain_text("HTTP 404")
    expect(root.locator(".fd-recovered")).to_have_count(0)
    expect(root.locator("[data-totals] .fd-regular")).to_contain_text("没有入库稿件")
    expect(root.locator("[data-totals] .fd-regular")).not_to_contain_text("2025-12-24")
    root.locator("[data-days]").select_option("31")
    root.locator('[data-day="2025-12-24"]').click()
    day_button = root.locator("[data-source-day]")
    assert drill == []
    for _ in range(5):
        day_button.click()
        expect(day_button).to_be_enabled()
        expect(root.locator("[data-source-message]")).to_contain_text("未读到当日信源")
        expect(root.locator("[data-source]")).to_have_count(0)
        expect(root).not_to_contain_text("private")
    for width in (1440, 390, 320):
        page.set_viewport_size({"width": width, "height": 855})
        day_button.click()
        expect(root).to_contain_text("2025-12-24 · 信源核对")
        expect(root.locator("[data-totals]")).to_contain_text("与逐日记录的统计已有变化")
        expect(root.locator("[data-period]")).to_have_count(0)
        pick = root.locator("[data-filter]")
        assert "结果未决" not in pick.locator("option").all_text_contents()
        for label, count, term in [("HTTP 404", 1, "HTTP 404 3 篇"), ("有未决稿", 1, "结果未决 1 篇"),
                                  ("有补稿被筛选排除", 2, "筛选排除 7 篇"),
                                  ("有补稿默认可见", 1, "补稿可见 2 篇")]:
            pick.select_option(label=label)
            expect(root.locator("[data-source]")).to_have_count(count)
            expect(root.locator("[data-source]").first).to_contain_text(term)
            assert root.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), (width, label)
        root.get_by_role("button", name="返回逐日记录").click()
        expect(day_button).to_be_focused()
        expect(root.locator("[data-days]")).to_have_value("31")
        expect(root.locator('[data-day="2025-12-24"]')).to_have_attribute("aria-pressed", "true")
        expect(root.locator("#fd-detail")).to_contain_text("1,201")
    # A slow request completing after a date change must not replace the new selection.
    page.evaluate("""() => {
      const original = window.fetch;
      window.fetch = async (...args) => {
        const response = await original(...args);
        if (String(args[0]).endsWith('/2025-12-24/sources')) {
          await new Promise(done => {window.releaseDay = done;});
        }
        return response;
      };
    }""")
    day_button.click()
    page.wait_for_function("typeof window.releaseDay === 'function'")
    old = day_button.element_handle()
    root.locator('[data-day="2026-01-05"]').click()
    page.evaluate("window.releaseDay()")
    page.wait_for_function("old => !old.disabled", arg=old)
    expect(root.locator("#fd-detail")).to_contain_text("2026-01-05")
    expect(root.locator("[data-source]")).to_have_count(0)
    assert drill == [""] * 9
    with page.expect_download() as out:
        root.locator("[data-export]").click()
    rows = list(csv.reader(out.value.path().read_text(encoding="utf-8-sig").splitlines()))
    assert len(rows) == 32 and len(rows[0]) == len(COLUMNS) + 1
    assert rows[13][0] == "2025-12-24" and rows[13][rows[0].index("入库")] == "800"
    assert rows[13][-8:] == ["7", "5", "2", "23", "19", "3", "1", "1"]
    assert rows[0][-5:] == ["常规分析有回执", "其中常规分析默认可见", "补稿默认可见中已精选",
                            "补稿中筛选排除", "补稿中通过筛选但未入池"]
    assert all(n.isdigit() for row in rows[1:] for n in row[1:])
    assert "private" not in repr(rows) and len(calls) == 1 and len(scripts) == 2
    open_days.click()
    expect(root).to_be_hidden()
    expect(page.locator("#feed-days-status")).to_contain_text("未读到")
    expect(root.locator("[data-day]")).to_have_count(0)
    payload["days"][0]["day"] = "=1"
    open_days.click()
    expect(open_days).to_be_enabled()
    expect(root).to_be_hidden()
    payload["days"][0]["day"] = "2026-01-05"
    payload["days"][0]["recovered_visible"] = 1
    open_days.click()
    expect(open_days).to_be_enabled()
    expect(root).to_be_hidden()
    payload["days"][0]["recovered_visible"] = 0
    payload["days"][12]["regular_visible"] = 23
    payload["days"][12]["recovered_visible"] = 23
    open_days.click()
    expect(open_days).to_be_enabled()
    expect(root).to_be_hidden()
    payload["days"][12]["regular_visible"] = 19
    payload["days"][12]["recovered_visible"] = 7
    for field in ("recovered_selected", "recovered_blocked", "recovered_ineligible"):
        payload["days"][0][field] = 1
        open_days.click()
        expect(open_days).to_be_enabled()
        expect(root).to_be_hidden()
        payload["days"][0][field] = 0
    open_days.click()
    expect(root).to_be_visible()
    root.locator("[data-close]").click()
    expect(open_days).to_be_focused()
    assert not root.inner_text() and len(calls) == 9 and len(scripts) == 2
    assert not sources and not searches
    button = page.locator("#feed-by-source")
    button.click()
    detail = root.locator("#fd-detail")
    expect(detail).to_contain_text("HTTP 404")
    expect(detail).to_contain_text("最近抓取成功 · 2026/01/05 00:15")
    expect(detail).to_contain_text("默认可见 2 篇（含精选 1 篇）")
    expect(detail).to_contain_text("其他 1 篇")
    expect(root.locator("[data-source]")).to_have_count(4)
    expect(root.locator("img")).to_have_count(0)
    expect(root).not_to_contain_text("private response")
    pick = root.locator("[data-filter]")
    for width in (1500, 1200, 680, 390, 320):
        page.set_viewport_size({"width": width, "height": 855})
        for group, n in [("有未决稿", 1), ("上次抓取失败", 2), ("抓取均失败", 1),
                         ("失败后抓取成功", 1), ("无抓取结果", 1), ("全部信源", 4)]:
            pick.select_option(label=group)
            expect(root.locator("[data-source]")).to_have_count(n)
            assert root.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), (width, group)
        root.locator('[data-source="same-02"]').click()
        expect(detail).to_contain_text("最近抓取成功 · 期间无记录")
        expect(detail).to_contain_text("订阅解析失败")
        pick.select_option(label="有补稿被筛选排除")
        expect(root.locator("[data-source]")).to_have_count(2)
        expect(root.locator("[data-source]").first).to_contain_text("筛选排除 7 篇")
        expect(detail.locator(".fd-recovered")).to_contain_text("筛选排除 7 篇")
        assert root.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), width
        pick.select_option(label="全部信源")
        expect(root.locator("[data-source]").first).to_contain_text("失败未发 4 篇")
    search = root.get_by_role("searchbox")
    search.fill("信用")
    expect(root.locator("[data-source]")).to_have_count(2)
    search.fill("unknown")
    expect(detail).to_be_empty()
    search.fill("SAME-01")
    expect(detail).to_contain_text("失败后抓取成功")
    assert sources == [14] and not searches
    period = root.locator("[data-period]")
    period.select_option("7")
    expect(period).to_have_value("7")
    expect(detail).to_contain_text("HTTP 404")
    button.click()
    expect(button).to_be_enabled()
    expect(period).to_have_value("7", timeout=1600)
    period.select_option("31")
    expect(button).to_be_enabled()
    expect(root).to_be_hidden()
    expect(page.locator("#feed-days-status")).to_contain_text("未读到完整的信源")
    button.click()
    expect(button).to_be_enabled()
    expect(root).to_be_hidden()
    expect(page.locator("#feed-days-status")).not_to_contain_text("private")
    button.click()
    expect(root).to_contain_text("没有符合条件的信源")
    root.locator("[data-close]").click()
    expect(button).to_be_focused()
    button.click()
    root.locator('[data-source="same-02"]').click()
    detail.get_by_text("按编号查信源").click()
    expect(page.locator("#src-q")).to_have_value("same-02")
    expect(page.locator("#src-tbody .empty")).to_be_visible()
    assert summaries == ["page=1"]
    assert sources == [14, 7, 7, 31, 31, 31, 31] and len(scripts) == 2 and searches == [["same-02"]]
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=which("chromium"))
        try:
            exercise(browser.new_page(), "http://127.0.0.1:" + os.environ["DEMO_PORT"])
        finally:
            browser.close()
