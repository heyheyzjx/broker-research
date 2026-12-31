"""Route boundaries for the lab, its observation pool and the legacy charts."""
import os
from hashlib import sha256
from pathlib import Path
from shutil import which
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

PLOT = "/echarts.min.js"
OVERVIEW = {PLOT, "/assets/charts.js", "/assets/classic-signals.js"}
THEME = "/assets/signal-lab/lab.css"
OPTIONS = "/api/signals/backtest/options"


def exercise(page, base):
    errors, calls, held = [], [], []
    page.set_default_timeout(12000)
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    mode = "delay"

    def serve(route):
        req = route.request
        if not req.url.startswith(base + "/") or req.method != "GET":
            errors.append(req.resource_type)
            return route.abort()
        url = urlsplit(req.url)
        calls.append(url.path)
        if url.path in OVERVIEW | {THEME}:
            body = (Path(__file__).resolve().parents[1] / url.path[1:]).read_bytes()
            if url.query != "v=" + sha256(body).hexdigest()[:12]:
                errors.append(url.path)
        if url.path == PLOT:
            if mode == "delay":
                return held.append(route)
            if mode == "missing":
                return route.abort()
        if mode == "member" and url.path == "/api/auth/me":
            return route.fulfill(json={"user": {"id": 81, "is_admin": False, "username": "member"},
                                       "menus": [{"path": "/signals.html"}]})
        route.continue_()

    page.route("**/*", serve)
    overview = page.locator("#legacy-signals")
    enter = page.locator('#signals-mode a[href="#signals"]')
    research = page.locator('#signals-mode a[href="#research"]')
    lab = page.locator("#investment-lab .lab-top")
    rows = page.locator("#cond-list .cond-ind")
    page.goto(base + "/signals.html#etf")
    expect(page.locator(".etf-board")).to_be_visible()
    assert not OVERVIEW.intersection(calls) and calls.count(THEME) == 1
    with page.expect_request("**/echarts.min.js?*"):
        enter.click()
    expect(page.locator("#overview-load")).to_be_visible()
    research.click()
    expect(lab).to_be_visible()
    assert len(held) == 1
    held[0].continue_()
    page.wait_for_function("() => window.echarts && window.Charts && window.createSignalOverview")
    expect(overview).to_be_hidden()
    assert OPTIONS not in calls
    enter.click()
    expect(rows).to_have_count(2)
    page.locator("#cb-add-cond").click()
    research.click()
    expect(lab).to_be_visible()
    enter.click()
    expect(overview).to_be_visible()
    expect(rows).to_have_count(3)
    assert all(calls.count(path) == 1 for path in OVERVIEW | {THEME, OPTIONS})

    calls.clear()
    mode = "missing"
    assert page.url.endswith("/signals.html#signals")
    page.reload()
    retry = page.locator("#overview-retry")
    expect(retry).to_be_visible()
    assert THEME not in calls and OPTIONS not in calls
    mode = "ready"
    retry.click()
    expect(rows).to_have_count(2)
    assert calls.count(PLOT) == 2 and calls.count(OPTIONS) == 1 and THEME not in calls
    assert calls.count("/assets/classic-signals.js") == 1
    # Adding the one fixed nested stylesheet must not allow arbitrary nested assets.
    assert page.evaluate("""async () => {
        for (const url of ['/assets/signal-lab/injected.js?v=abcdef012345', '//elsewhere.invalid/echarts.min.js?v=abcdef012345',
                           '/echarts.min.js', '/assets/../echarts.min.js?v=abcdef012345']) {
            try { await App.loadAsset(url); return false; } catch (e) { if (e.message !== '资源路径无效') return false; }
        }
        return true;
    }""")
    calls.clear()
    mode = "member"
    page.reload()
    page.evaluate("() => App.ready")
    expect(overview).to_be_hidden()
    expect(page.locator("#signals-mode")).to_be_hidden()
    assert not OVERVIEW.intersection(calls) and THEME not in calls and OPTIONS not in calls
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        try:
            exercise(browser.new_page(), "http://127.0.0.1:" + os.environ["DEMO_PORT"])
        finally:
            browser.close()
