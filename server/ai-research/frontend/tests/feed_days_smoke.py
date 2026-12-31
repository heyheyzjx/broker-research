"""On-demand-only feed dates, no stale totals on a failed check, numeric CSV."""
import csv
from datetime import date, timedelta
import os
from pathlib import Path
from shutil import which
import sys
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
from app.feed_days import COLUMNS


def sample():
    days = []
    for n in range(31):
        row = dict.fromkeys(COLUMNS, 0)
        row["day"] = (date(2026, 1, 5) - timedelta(days=n)).isoformat()
        if n == 12:
            row.update(arrived=800, browseable=45, search_only=14, outside_pool=30, unpublished=711,
                       failed_unpublished=711, unresolved=50, not_found=661, fetch_ok=1, fetch_failed=9,
                       not_feed=5, feed_syntax=4, calls=1201, received=10, request_failed=1191,
                       recovered_visible=7, recovered_search=5, recovered_outside=2)
        row["error"] = "private sample"
        days.append(row)
    return dict(checked_at="2026-01-04T16:15:00Z", days=days)


def exercise(page, base):
    errors, calls, scripts = [], [], []
    page.set_default_timeout(9000)
    page.on("pageerror", lambda err: errors.append(str(err)))
    payload = sample()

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
    root.locator("[data-days]").select_option("31")
    with page.expect_download() as out:
        root.locator("[data-export]").click()
    rows = list(csv.reader(out.value.path().read_text(encoding="utf-8-sig").splitlines()))
    assert len(rows) == 32 and len(rows[0]) == len(COLUMNS) + 1
    assert rows[13][0] == "2025-12-24" and rows[13][rows[0].index("入库")] == "800"
    assert rows[13][-3:] == ["7", "5", "2"]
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
    open_days.click()
    expect(root).to_be_visible()
    root.locator("[data-close]").click()
    expect(open_days).to_be_focused()
    assert not root.inner_text() and len(calls) == 5 and len(scripts) == 2
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=which("chromium"))
        try:
            exercise(browser.new_page(), "http://127.0.0.1:" + os.environ["DEMO_PORT"])
        finally:
            browser.close()
