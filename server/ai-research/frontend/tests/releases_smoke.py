"""System change log access. Static files and all identities are isolated fixtures."""
from collections import Counter
from pathlib import Path
from shutil import which
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "http://localhost"
LOG = "/api/admin/releases"
OLD = "/broker-versions.html"
PAGE = "/admin-versions.html"
HISTORY = [{"version": "v1.0.1", "title": "演示记录", "date": "2026-01-01", "status": "已上线",
            "summary": "原始内容 <img id=unsafe>", "changes": [{"type": "新增", "items": ["演示投研内容"]}]}]


def check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 870})
    page.set_default_timeout(6500)
    calls = Counter()
    errors = []
    admin, denied = False, False

    def serve(route):
        u = urlsplit(route.request.url)
        if u.hostname != "localhost":
            return route.abort()
        calls[u.path] += 1
        if u.path == "/api/auth/me":
            # Simulate a deployment still returning legacy menu entries on both sessions.
            links = ["/broker-feed.html", OLD, PAGE]
            if admin:
                links.append("/admin.html")
            return route.fulfill(json={"user": {"is_admin": admin, "username": "fixture"},
                                       "menus": [{"path": s} for s in links]})
        if u.path == LOG:
            return route.fulfill(status=403, json={"detail": "无权访问"}) if denied else route.fulfill(json=HISTORY)
        if u.path.startswith("/api/"):
            return route.fulfill(json={"items": [], "total": 0, "pageCount": 0})
        file = ROOT / u.path.lstrip("/")
        if file.is_file() and ROOT in file.resolve().parents:
            return route.fulfill(path=str(file))
        return route.fulfill(status=404)

    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.route("**/*", serve)
    for url in [PAGE, OLD]:
        page.goto(ORIGIN + url)
        page.wait_for_url(ORIGIN + "/broker-feed.html")
        page.wait_for_selector(".jump-trigger", state="attached")
        assert page.locator('a[href$="-versions.html"]').count() == 0
        assert not calls[LOG]
        assert page.evaluate("App.loginDestination({user:{is_admin:false},menus:[{path:'/broker-versions.html'},"
                             "{path:'/admin-versions.html'},{path:'/broker-feed.html'}]})") == "/broker-feed.html"
    assert not (ROOT / "assets/releases.json").exists()
    admin = True
    page.goto(ORIGIN + OLD)
    page.wait_for_url(ORIGIN + PAGE)
    expect(page.locator("#ver-list")).to_contain_text("演示投研内容")
    expect(page.locator("#ver-list")).to_contain_text("<img id=unsafe>")
    assert not page.locator("#unsafe").count()
    expect(page.locator('aside a[href="/admin-versions.html"]')).to_have_attribute("aria-current", "page")
    assert page.locator('aside a[href="/admin-versions.html"]').evaluate(
        "a => a.previousElementSibling.getAttribute('href')") == "/admin.html"
    assert not calls["/assets/releases.json"] and calls[LOG] == 1
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))")
    expect(page.locator("main")).not_to_contain_text("演示投研内容")
    admin = False
    page.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
    page.wait_for_url(ORIGIN + "/broker-feed.html")
    assert calls[LOG] == 1
    admin, denied = True, True
    page.goto(ORIGIN + PAGE)
    expect(page.locator("#ver-error")).to_be_visible()
    expect(page.locator("body")).not_to_contain_text("演示投研内容")
    assert calls[LOG] == 2 and not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        chromium = pw.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
        try:
            for w in (1366, 390):
                check(chromium, w)
                print("版本记录的授权、旧链接与后退恢复通过", w)
        finally:
            chromium.close()
