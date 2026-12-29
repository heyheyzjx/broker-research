"""Playwright smoke tests. Only a private loopback server is used. No market data or credentials needed."""

import argparse
import io
import json
import os
import shutil
import threading
import traceback
import zipfile
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

FRONTEND = Path(__file__).resolve().parents[2]
LAB = "#investment-lab"
ME = "/api/auth/me"
SIGNALS = "/signals.html#research"
READY = LAB + " .lab-top"


@contextmanager
def server(offline=None):
    state = {"seen": [], "user": 11, "admin": True, "outside": []}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            state["seen"].append((self.command, self.path))
            if self.path == "/api/auth/logout":
                state["user"] = None
                return self.payload({})
            self.send_error(403)

        def do_GET(self):
            path = urlsplit(self.path).path
            state["seen"].append((self.command, path))
            if path == "/favicon.ico":
                return self.reply(b"", "image/x-icon", 204)
            if path == "/offline.html" and offline:
                return self.reply(offline.read_bytes(), "text/html")
            if path == "/broker-feed.html":
                return self.reply(b"members", "text/html")
            if path == ME:
                if "error" in state:
                    return self.payload({"detail": "test"}, state["error"])
                if state["user"] is None:
                    return self.payload({}, 401)
                user = {"username": "example", "id": state["user"], "is_admin": state["admin"]}
                menus = [{"path": "/broker-feed.html"}]
                if state["admin"]:
                    menus.append({"path": "/signals.html"})
                return self.payload(dict(user=user, menus=menus))
            if path == "/api/signals/backtest/options":
                return self.payload({"indicators": [{"key": "fear_greed", "name": "恐贪指数"}]})
            if path.startswith("/api/"):
                return self.payload({"detail": "没有行情样本"}, 404)
            file = (FRONTEND / path.lstrip("/")).resolve()
            if (
                (path.startswith("/assets/") or path in ["/signals.html", "/login.html", "/echarts.min.js"])
                and FRONTEND in file.parents
                and file.is_file()
            ):
                content_type = {
                    ".svg": "image/svg+xml",
                    ".css": "text/css",
                    ".js": "text/javascript",
                    ".html": "text/html",
                }.get(file.suffix)
                if content_type:
                    return self.reply(file.read_bytes(), content_type)
            self.send_error(404)

        def payload(self, obj, status=200):
            return self.reply(json.dumps(obj).encode("utf-8"), "application/json", status)

        def reply(self, data, kind, status=200):
            self.send_response(status)
            self.send_header("Content-Type", kind + ";charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as httpd:
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            yield "http://127.0.0.1:" + str(httpd.server_port), state
        finally:
            httpd.shutdown()
            thread.join()


def test_page(browser, base, state, width):
    page = browser.new_page(
        viewport={"width": width, "height": 960},
        locale="zh-CN",
        accept_downloads=True,
        is_mobile=width < 620,
        has_touch=width < 620,
        service_workers="block",
    )
    page.set_default_timeout(12000)

    def allowed(route):
        url = route.request.url
        if url.startswith((base + "/", "file://", "blob:", "data:")):
            return route.continue_()
        state["outside"].append(url.split("?")[0])
        route.abort()

    page.context.route("**/*", allowed)
    page.on("pageerror", lambda message: state.setdefault("errors", []).append(str(message)[:280]))
    return page


class Lab:
    def __init__(self, page, state, screenshots=None):
        self.page, self.state = page, state
        self.root = page.locator(LAB)
        self.screenshots = screenshots

    def capture(self, title):
        if self.screenshots:
            self.screenshots.mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=self.screenshots / f"{title}-{self.page.viewport_size['width']}.png")

    def ready(self, expected=None):
        self.page.wait_for_selector(READY)
        self.page.locator(LAB + "[aria-busy]").wait_for(state="detached")
        alert = self.root.locator("[data-modal-error]:visible,[data-error]:visible")
        if expected:
            assert expected in alert.first.inner_text(), alert.all_text_contents()
            alert.locator("button").first.click()
        else:
            assert not alert.count(), alert.all_text_contents()
        wide = self.page.evaluate("[document.documentElement.scrollWidth, innerWidth]")
        assert wide[0] <= wide[1] + 1, ("document overflow", wide)
        assert not self.state.get("errors"), self.state.get("errors")
        assert not self.state["outside"], self.state["outside"]

    def btn(self, act, arg=None):
        sel = f'[data-act="{act}"]'
        if arg is not None:
            sel += f'[data-arg="{arg}"]'
        panel = self.root.locator("dialog[open]")
        return (panel if panel.count() else self.root).locator(sel + ":visible").first

    def click(self, act, arg=None, expected=None):
        self.btn(act, arg).click()
        self.ready(expected)

    def field(self, key):
        return self.root.locator(f'[data-input="{key}"]:visible').first

    def download(self, act, arg=None):
        with self.page.expect_download() as f:
            self.click(act, arg)
        assert not f.value.failure(), f.value.failure()
        return f.value.path().read_bytes()

    def upload(self, act, content):
        with self.page.expect_file_chooser() as chooser:
            self.btn(act).click()
        file = self.temp / "study.json"
        file.write_bytes(content)
        chooser.value.set_files(file)

    def journal(self):
        self.click("view", "review")
        self.click("trade")
        self.click("jump")
        self.click("explain")
        assert "当时可见" in self.root.locator("dialog").inner_text()
        self.click("close")
        for tab in ["sessions", "orders", "dividends", "attribution", "forecast", "trades"]:
            self.click("tab", tab)
        plot = self.root.locator("[data-plot]")
        plot.press("PageDown")
        here = self.field("jump-date").input_value()
        self.click("note")
        self.field("note~thesis").fill('<img src="missing" onerror="throw 1">')
        self.field("note~review").fill("复核后才知道的结果")
        self.root.locator("[data-form=note] button[type=submit]").click()
        self.ready()
        self.click("toggle-blind")
        assert self.btn("save").is_disabled() and self.btn("export-dialog").is_disabled()
        assert self.field("jump-date").get_attribute("max") == here
        self.capture("blind")
        assert not self.btn("tab", "outcomes").count()
        plot.press("ArrowLeft")
        assert self.field("jump-date").input_value() < here
        self.click("note")
        assert "已揭晓后续行情" in self.root.locator("dialog").inner_text()
        assert not self.root.locator('[data-form="note"]').count()
        self.click("close")
        plot.press("End")
        self.click("note")
        assert "本日记录已隐藏" in self.root.inner_text() and "复核后才知道" not in self.root.inner_text()
        self.click("close")
        self.click("reveal")
        assert self.field("jump-date").input_value() > here
        self.click("note")
        assert not self.root.locator('[data-input="note~review"]').count()
        noted = self.field("jump-date").input_value()
        self.field("note~action").select_option("avoid")
        self.field("note~thesis").fill("开盘前保存的判断")
        self.root.locator("[data-form=note] button[type=submit]").click()
        self.ready()
        self.click("toggle-blind")
        self.click("tab", "outcomes")
        self.field("outcomes~horizon").select_option("5")
        self.field("outcomes~separate").uncheck()
        self.ready()
        journal = self.root.locator("[data-journal]")
        line = journal.get_by_role("region", name="判断复核明细")
        assert "回避" in line.inner_text() and noted in line.inner_text()
        assert "复核后才知道" not in journal.inner_text()
        self.click("outcome-note", noted)
        assert self.field("note~thesis").is_editable() is False
        self.field("note~review").fill("信号触发后未成交")
        self.root.locator("[data-form=note] button[type=submit]").click()
        self.ready()
        self.field("filter").select_option("pending")
        assert self.btn("export-outcomes").is_disabled()
        self.field("filter").select_option("")
        assert "查看复核" in line.inner_text()
        # The active tab and the outcome are visible even before horizontal scrolling.
        for locator in (self.btn("tab", "outcomes"), line.locator("tbody td").nth(1)):
            assert locator.evaluate("(el) => el.getBoundingClientRect().right <= innerWidth")
        self.capture("outcomes")
        result = self.download("export-outcomes").decode("utf-8-sig")
        assert len(result.splitlines()) == 2 and "回避" in result and "盲复盘" in result
        assert "开盘前保存" not in result and "信号触发后" not in result
        self.field("outcomes~mode").select_option("review")
        assert here in line.inner_text() and "回避" not in line.inner_text()
        self.click("jump", here)
        assert self.field("jump-date").input_value() == here
        self.click("view", "library")
        self.click("show-outcomes")
        assert self.field("outcomes~mode").input_value() == "review"
        self.click("view", "library")
        assert "复核后才知道" in self.root.inner_text() and not self.root.locator("img").count()

    def sections(self):
        self.ready()
        self.capture("overview")
        self.click("view", "study")
        self.capture("study")
        self.field("metric~0~formula").fill("not_valid(close)")
        self.click("run", expected="函数")
        self.click("reset")
        self.click("tab", "events")
        self.click("horizon", "5")
        self.capture("events")
        self.click("tab", "scan")
        assert "SAMPLE-3" in self.root.inner_text()
        self.click("view", "backtest")
        self.click("tab", "compare")
        self.click("experiment", "models")
        self.click("tab", "sensitivity")
        self.click("experiment", "parameters")
        self.capture("sensitivity")
        self.click("experiment-kind", "cost")
        self.click("experiment", "cost")
        self.click("experiment-kind", "phase")
        self.click("experiment", "phase")
        self.click("tab", "ablation")
        self.click("experiment", "ablation")
        self.click("tab", "segments")
        self.click("period-mode", "month")
        self.click("page", "1")
        self.click("period-mode", "cut")
        self.click("segments")
        self.capture("segments")
        self.click("tab", "walk")
        self.click("walk")
        self.capture("walk")
        self.click("tab", "freeze")
        self.click("settings")
        self.field("setting~hold").fill("35")
        self.click("apply-settings")
        self.click("run")
        self.click("templates")
        self.click("load-template", "trend")
        self.click("run")
        self.journal()
        self.capture("journal")

    def files(self):
        self.click("view", "backtest")
        self.click("export-dialog")
        report = self.download("export", "report")
        stored = json.loads(report)
        if self.screenshots:
            (self.screenshots / "roundtrip.json").write_bytes(report)
        assert len(stored["notes"]) == 2 and len(stored["result"]["days"]) == 1100
        tables = zipfile.ZipFile(io.BytesIO(self.download("export", "tables")))
        assert len(tables.namelist()) >= 6 and tables.testzip() is None
        csv = zipfile.ZipFile(io.BytesIO(self.download("export", "sources")))
        assert csv.testzip() is None
        self.click("close")
        self.click("tab", "freeze")
        frozen = self.download("freeze")
        self.upload("open-freeze", frozen)
        self.root.get_by_text("续验结果", exact=True).wait_for()
        self.ready()
        self.click("data")
        self.click("data-tab", "json")
        self.upload("pick-report", report)
        self.btn("accept").wait_for()
        self.ready()
        self.click("accept")
        self.click("view", "review")
        self.click("tab", "outcomes")
        assert "回避" in self.root.locator("[data-journal]").inner_text()
        self.click("data")
        self.click("data-tab", "csv")
        form = self.root.locator('[data-form="csv"]')
        for key in ["calendar", "instruments", "bars", "dividends", "factors"]:
            name = key + ".csv"
            path = self.temp / name
            path.write_bytes(csv.read(name))
            form.locator(f'input[name="{key}"]').set_input_files(path)
        form.locator('[name="source"]').fill("导入验证")
        form.locator('[name="unadjusted"]').check()
        form.locator('[name="simulated"]').check()
        form.locator("button[type=submit]").click()
        self.ready()
        self.click("accept")
        assert "合成" in self.root.inner_text()


def account_flow(browser, base, state, args):
    # Both denied navigations intentionally redirect before the original load event.
    state.update(user=None)
    page = test_page(browser, base, state, 1390)
    page.goto(base + SIGNALS, wait_until="commit")
    page.wait_for_url("**/login.html*")
    assert "#return=%23research" in page.url, page.url
    assert not any("signal-lab/ui" in url for _, url in state["seen"])
    state.update(user=12, admin=False)
    page.goto(base + SIGNALS, wait_until="commit")
    page.wait_for_url("**/broker-feed.html")
    assert not any("signal-lab/ui" in url for _, url in state["seen"])
    state.update(user=11, admin=True)
    page.goto(base + SIGNALS)
    lab = Lab(page, state, args.screenshots)
    lab.ready()
    lab.capture("site")
    assert not any(p.startswith("/api/") and p != ME for _, p in state["seen"])
    lab.click("save")
    assert page.evaluate("JSON.parse(localStorage.getItem('lab1.admin-11.plans')).length") == 1
    lab.click("help")
    page.evaluate("location.hash = 'signals'")
    page.wait_for_selector("#cond-list .cond-ind")
    assert not page.locator("dialog[open]").count()
    page.click('#signals-mode a[href="#research"]')
    lab.ready()
    assert sum(p.endswith("/worker.js") for _, p in state["seen"]) == 1
    state["error"] = 503
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_selector("#signals-retry:visible")
    assert not lab.root.is_visible()
    del state["error"]
    page.click("#signals-retry")
    lab.ready()
    state.update(user=17)
    with page.expect_navigation():
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    lab.ready()
    lab.click("view", "library")
    assert "暂无本机方案" in lab.root.inner_text()
    page.click("#logout-link")
    page.wait_for_url("**/login.html*")
    assert not page.locator(READY).count() and state["user"] is None
    page.close()
    state.update(user=11)
    print("site permissions, return location, account change, classic mode and logout OK", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--offline", type=Path)
    parser.add_argument("--file", action="store_true")
    parser.add_argument("--webkit", action="store_true")
    parser.add_argument("--screenshots", type=Path)
    parser.add_argument("--widths", type=int, nargs="+", default=[1440, 390])
    parser.add_argument("--quick", action="store_true")
    args = parser.parse_args()
    with sync_playwright() as pw, server(args.offline) as (base, state):
        engine = pw.webkit if args.webkit else pw.chromium
        path = os.getenv("LAB_WEBKIT_BINARY") if args.webkit else shutil.which("chromium")
        browser = engine.launch(executable_path=path)
        if not args.offline:
            account_flow(browser, base, state, args)
        for i, width in enumerate(args.widths):
            page = test_page(browser, base, state, width)
            url = (
                (args.offline.resolve().as_uri() if args.file else base + "/offline.html")
                if args.offline
                else base + SIGNALS
            )
            seen = len(state["seen"])
            page.goto(url)
            lab = Lab(page, state, args.screenshots)
            try:
                lab.sections()
                if i == 0 and not args.quick:
                    with TemporaryDirectory() as temp:
                        lab.temp = Path(temp)
                        lab.files()
                for method, url in state["seen"][seen:]:
                    assert method == "GET" and (not url.startswith("/api/") or url == ME), (method, url)
                assert not state["outside"] and not state.get("errors"), state
                print(width, "research, comparison, walk forward, replay, journal and I/O OK", flush=True)
            except BaseException:
                lab.capture("error")
                msg = lab.root.locator("[data-error]:visible,[data-modal-error]:visible")
                print(msg.all_text_contents(), state.get("errors"), page.url)
                raise
            finally:
                page.close()
        browser.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        if os.getenv("GITHUB_ACTIONS") == "true":
            frames = [f for f in traceback.extract_tb(exc.__traceback__) if f.filename == __file__]
            line = frames[-1].lineno if frames else 1
            print(f"::error file=server/ai-research/frontend/tests/signal-lab/ui_smoke.py,line={line}::"
                  f"Signal lab browser regression on line {line}", flush=True)
        raise
