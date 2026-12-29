"""The real preview should expose both the new lab and its existing combination backtest."""
import os
from shutil import which
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


def main():
    port = int(os.environ["DEMO_PORT"])
    base = f"http://127.0.0.1:{port}"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        page = browser.new_page()
        errors = []
        calls = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.on("request", lambda req: calls.append(urlsplit(req.url).path))
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
        page.set_default_timeout(15000)
        page.goto(base + "/signals.html#research")
        page.locator("#investment-lab .lab-top").wait_for()
        assert page.locator("main > [data-preview]").is_visible()
        assert not page.locator("#legacy-signals").is_visible()
        assert not any(url.startswith("/api/signals/") for url in calls)
        page.get_by_role("link", name="指标总览", exact=True).click()
        page.locator("#cond-list .cond-ind").first.wait_for()
        assert page.locator("#combo-section").is_visible()
        page.get_by_role("link", name="投研实验室", exact=True).click()
        page.locator("#investment-lab .lab-top").wait_for()
        assert [p for p in calls if p.startswith("/api/signals/")] == ["/api/signals/backtest/options"]
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    main()
