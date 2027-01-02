"""Playwright smoke tests. Only a private loopback server is used. No market data or credentials needed."""

import argparse
import csv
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
from time import monotonic
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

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
        # Chromium can drop the eleventh download in a one-second burst.
        # Pace only the test clicks, without replaying a missing download.
        delay = getattr(self, "_next_export", 0) - monotonic()
        if delay > 0:
            self.page.wait_for_timeout(delay * 1000)
        try:
            with self.page.expect_download() as f:
                self.click(act, arg)
        except Exception as exc:
            raise AssertionError(f"Download failed for {act} / {arg} at {self.page.viewport_size}") from exc
        self._next_export = monotonic() + 0.13
        assert not f.value.failure(), f.value.failure()
        return f.value.path().read_bytes()

    def rows(self, act, arg=None):
        rows = list(csv.DictReader(io.StringIO(self.download(act, arg).decode("utf-8-sig"))))
        assert all(None not in row and None not in row.values() for row in rows)
        return rows

    def upload(self, act, content):
        with self.page.expect_file_chooser() as chooser:
            self.btn(act).click()
        file = self.temp / "study.json"
        file.write_bytes(content)
        chooser.value.set_files(file)

    def holdings(self):
        self.click("trade")
        target = self.btn("position-path").get_attribute("data-arg")
        self.click("position-path")
        self.root.locator(".review-sheet").evaluate("e=>e.scrollIntoView({block:'start'})")
        self.capture("holdings")
        rows = self.rows("export-holdings", "summary")
        series = self.rows("export-holdings", "days")
        trade = next(r for r in rows if r["持仓序号"] == target)
        assert series and all(r["持仓序号"] == target for r in series)
        assert series[0]["日期"] == trade["买入成交日"]
        assert series[-1]["日期"] == trade["卖出成交日"]
        assert series[-1]["累计净盈亏(元)"] == trade["累计净盈亏(元)"]
        self.click("path-session", trade["卖出成交日"])
        assert self.field("jump-date").input_value() == trade["卖出成交日"]
        assert self.root.locator(".hp-days tbody .is-marked").inner_text().startswith(trade["卖出成交日"])
        self.click("path-session", trade["买入成交日"])
        if len(series) > 12:
            self.click("page", "1")
            assert self.root.locator(".hp-days tbody tr").first.inner_text().startswith(series[12]["日期"])
        self.field("holdings~filter").select_option("gain" if float(trade["累计净盈亏(元)"]) > 0 else
            "loss" if float(trade["累计净盈亏(元)"]) < 0 else "flat")
        self.ready()
        matches = self.rows("export-holdings", "summary")
        assert trade in matches
        self.field("holdings~filter").select_option("all")
        self.field("holdings~key").select_option("p"+trade["买入单"])
        self.ready()
        assert self.root.locator(".hp-days tbody tr").first.inner_text().startswith(trade["买入成交日"])
        self.root.locator(".hp-days tbody tr").first.locator('[data-act="jump"]').click()
        self.ready()
        assert self.field("jump-date").input_value() == trade["买入成交日"]
        assert self.root.locator(".hp-days tbody tr").first.evaluate('e=>e.classList.contains("is-marked")')
        self.click("tab", "trades")

    def journal(self):
        self.click("view", "review")
        self.holdings()
        self.click("trade")
        self.click("jump")
        self.click("explain")
        assert "当时可见" in self.root.locator("dialog").inner_text()
        self.click("close")
        for tab in ["sessions", "orders", "dividends", "attribution", "forecast", "trades"]:
            self.click("tab", tab)
        self.click("tab", "attribution")
        section = self.root.locator("[data-journal]")
        assert section.locator('[data-act="group-show"]').count()
        self.field("attr~trim").fill("0")
        assert not self.btn("group-show").count() and "请重新分组" in section.inner_text()
        self.click("exit-filter", "all")
        closed = self.rows("exits-csv")
        assert closed and all(r["卖出成交"] >= r["首次退出信号"] for r in closed)
        cause = section.get_by_role("region", name="按退出原因核对")
        cause.locator("button").first.click()
        self.ready()
        rows = self.rows("exits-csv")
        assert len({r["退出原因"] for r in rows}) == 1
        self.click("trade")
        self.click("close")
        self.field("exit-scope").select_option("all")
        self.ready()
        assert self.rows("exits-csv") == closed
        self.click("exit-close")
        assert not self.btn("group-show").count()
        self.click("group")
        assert self.btn("group-show").count() and self.field("attr~trim").input_value() == "0"
        self.click("group-show")
        self.click("clear-group")
        self.click("tab", "forecast")
        values = self.rows("forecast-csv")
        assert values and all(r["信号日"] <= r["观察截至"] for r in values)
        old = self.field("pred~asOf").input_value()
        early = self.field("pred~asOf").get_attribute("min")
        self.field("pred~asOf").fill(early)
        detail = self.root.locator("[data-journal]")
        assert not self.btn("forecast-csv").count() and "重新复核" in detail.inner_text()
        assert not detail.locator('[data-act="training"]').count()
        self.click("predict")
        assert old not in detail.inner_text()
        self.field("pred~asOf").fill(old)
        self.field("pred~min").fill("1")
        self.click("predict")
        self.field("forecast-period").select_option("scored")
        self.ready()
        scored = self.rows("forecast-csv")
        assert scored and all(r["误差改善"] and r["平仓日"] <= old for r in scored)
        annual = detail.get_by_role("region", name="逐年预测误差")
        assert annual.locator("thead th").all_inner_texts()[:3] == ["平仓年", "平均改善", "可评分"]
        assert annual.evaluate("e => e.querySelector('tbody tr td:nth-child(3)').getBoundingClientRect().right <= e.getBoundingClientRect().right + 1")
        self.click("training")
        self.click("close")
        self.click("rank-toggle")
        wins = [r for r in scored if r["是否盈利"] == "1"]
        others = [r for r in scored if r["是否盈利"] == "0"]
        assert wins and others
        self.root.locator(".rank-view").evaluate("e=>e.scrollIntoView({block:'start'})")
        self.capture("forecast-order")
        totals = self.rows("rank-csv")
        assert len(totals) == len(wins)
        assert sum(int(r["该笔配对数"]) for r in totals) == len(wins) * len(others)
        for name in [".rank-counts", ".rank-groups"]:
            assert self.root.locator(name).evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        assert totals[0]["参与盈利笔数"] == str(len(wins))
        assert totals[0]["参与未盈利笔数"] == str(len(others))
        self.click("rank-focus")
        pairs = self.rows("rank-csv")
        assert all(r["盈利信号日"] == totals[0]["盈利信号日"] for r in pairs)
        assert {r["未盈利信号日"] for r in pairs} == {r["信号日"] for r in others}
        assert sum(r["分组排序"] == "盈利较高" for r in pairs) == int(totals[0]["分组盈利较高"])
        self.click("rank-focus", "")
        self.field("rank-scope").select_option("within")
        self.ready()
        count = sum(w["平仓日"][:4] == t["平仓日"][:4] for w in wins for t in others)
        if count:
            assert sum(int(r["该笔配对数"]) for r in self.rows("rank-csv")) == count
        else:
            assert not self.btn("rank-csv").count()
        self.click("rank-toggle")
        assert self.field("forecast-period").input_value() == "scored"
        self.click("rank-toggle")
        self.field("pred~min").fill("2")
        assert not self.btn("rank-csv").count() and "重新复核" in detail.inner_text()
        self.field("pred~min").fill("1")
        self.click("predict")
        assert not self.btn("rank-csv").count()
        self.click("tab", "trades")
        plot = self.root.locator("[data-plot]")
        plot.press("PageDown")
        here = self.field("jump-date").input_value()
        self.click("note")
        self.field("note~thesis").fill('<img src="missing" onerror="throw 1">')
        self.field("note~confidence").fill("79.999")
        assert self.field("note~confidence").evaluate("input => input.checkValidity()")
        self.field("note~review").fill("复核后才知道的结果")
        self.root.locator("[data-form=note] button[type=submit]").click()
        self.ready()
        self.click("toggle-blind")
        assert self.btn("save").is_disabled() and self.btn("export-dialog").is_disabled()
        assert self.field("jump-date").get_attribute("max") == here
        self.capture("blind")
        self.click("help")
        assert "三步完成一次研究" in self.root.locator("dialog").inner_text()
        assert not self.root.locator(".tool-route,[data-guide-query]").count()
        self.root.locator("dialog").evaluate("""d=>{
            const el=d.appendChild(document.createElement('button'));
            el.dataset.act='guide-go';el.dataset.arg='ratio';el.click();el.remove();
        }""")
        self.ready()
        assert self.root.locator("dialog[open]").count() == 1
        self.click("close")
        assert self.field("jump-date").get_attribute("max") == here
        assert not self.btn("tab", "outcomes").count()
        assert not self.btn("export-decisions").count() and not self.field("outcomes~view").count()
        assert not self.btn("export-disagreement").count()
        assert not self.btn("test-tab", "relative").count() and not self.btn("export-relative").count()
        assert not self.btn("test-tab", "sessions").count() and not self.btn("session-csv").count()
        assert not self.btn("tab", "levels").count() and not self.btn("export-levels").count()
        assert not self.btn("tab", "holdings").count()
        assert not self.btn("export-holdings").count()
        assert not self.root.locator(".lab-trajectory,[data-act=export-path]").count()
        assert self.btn("view", "backtest").is_disabled()
        assert not self.btn("risk-export").count()
        assert not self.root.locator(".lab-stability,[data-act=export-stability]").count()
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
        self.noted = noted
        self.field("note~action").select_option("avoid")
        self.field("note~confidence").fill("67")
        self.field("note~thesis").fill("开盘前保存的判断")
        self.root.locator("[data-form=note] button[type=submit]").click()
        self.ready()
        for _ in range(5):
            self.click("reveal")
        through = self.field("jump-date").input_value()
        self.click("toggle-blind")
        self.click("export-dialog")
        before = json.loads(self.download("export", "report"))
        self.original = next(n for n in before["notes"] if n["date"] == noted)
        assert self.original["mode"] == "blind" and self.original["review"] == ""
        self.click("close")
        self.click("tab", "outcomes")
        self.field("outcomes~horizon").select_option("5")
        self.field("outcomes~separate").uncheck()
        self.ready()
        journal = self.root.locator("[data-journal]")
        line = journal.get_by_role("region", name="判断复核明细")
        assert "回避" in line.inner_text() and noted in line.inner_text()
        assert "复核后才知道" not in journal.inner_text()
        self.field("filter").select_option("pending")
        pending = self.rows("export-outcomes")
        assert len(pending) == 1 and pending[0]["截止日收盘"] == through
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
        self.field("outcomes~view").select_option("compare")
        matches = journal.get_by_role("region", name="笔记与策略对照明细")
        assert "回避" in matches.inner_text() and noted in matches.inner_text()
        self.field("outcomes~band").select_option("high")
        assert "当前信心范围内没有判断" in journal.inner_text()
        self.field("outcomes~band").select_option("mid")
        checked = self.rows("export-decisions")
        assert len(checked) == 1 and checked[0]["信心(%)"] == "67"
        assert checked[0]["观察至"] == through and checked[0]["我的取向"] == "空仓"
        assert checked[0]["已写复核"] == "是" and checked[0]["分歧待复核"] == "否"
        assert "开盘前保存" not in str(checked) and "信号触发后" not in str(checked)
        self.field("filter").select_option("pending")
        assert self.btn("export-decisions").is_disabled()
        self.field("outcomes~band").select_option("all")
        assert self.field("filter").input_value() == ""
        self.capture("decisions")
        self.field("outcomes~mode").select_option("review")
        assert here in matches.inner_text() and noted not in matches.locator("tbody th").inner_text()
        assert "仅观察" in matches.inner_text() and "79.999%" in matches.inner_text()
        revised = self.rows("export-decisions")[0]
        assert revised["信心(%)"] == "79.999" and revised["信心分组"] == "50% 至不足 80%"
        assert revised["方向分歧"] == ""
        self.field("outcomes~view").select_option("disagreement")
        self.ready()
        assert "没有方向分歧" in journal.inner_text()
        self.field("outcomes~view").select_option("compare")
        # Take the opposite intention in the editable retrospective note. The
        # locked blind note on the next day must never enter this population.
        self.click("outcome-note", here)
        self.field("note~action").select_option("avoid" if revised["策略目标"] == "持有" else "hold")
        self.root.locator("[data-form=note] button[type=submit]").click()
        self.ready()
        self.field("outcomes~view").select_option("disagreement")
        self.ready()
        gap = journal.get_by_role("region", name="分歧逐笔明细")
        assert here in gap.inner_text() and "事后笔记可能" in journal.inner_text()
        group = journal.get_by_role("region", name="持有和空仓分别核对")
        if revised["计入统计"] == "是":
            assert group.evaluate("e=>e.scrollWidth <= e.clientWidth + 1")
            assert group.locator("thead th").count() == 3
        self.field("filter").select_option("changes")
        assert self.btn("export-disagreement").is_disabled()
        self.field("filter").select_option("")
        rows = self.rows("export-disagreement")
        assert len(rows) == 1 and rows[0]["判断日"] == here and rows[0]["笔记类型"] == "事后笔记"
        assert rows[0]["全组去掉本笔后均差(百分点)"] == rows[0]["偏向改变"] == ""
        assert "复核后才知道" not in str(rows) and "开盘前保存" not in str(rows)
        self.click("jump", here)
        assert self.field("jump-date").input_value() == here
        self.capture("disagreement")
        self.click("outcome-note", here)
        self.field("note~action").select_option("watch")
        assert self.field("note~confidence").input_value() == "79.999"
        self.root.locator("[data-form=note] button[type=submit]").click()
        self.ready()
        self.field("outcomes~view").select_option("history")
        assert here in line.inner_text() and "回避" not in line.inner_text()
        assert "79.999%" in line.inner_text()
        self.click("jump", here)
        assert self.field("jump-date").input_value() == here
        self.click("view", "library")
        self.click("show-outcomes")
        assert self.field("outcomes~mode").input_value() == "review"
        self.click("view", "library")
        assert "复核后才知道" in self.root.inner_text() and not self.root.locator("img").count()
        assert "79.999%" in self.root.inner_text()

    def windows(self):
        self.click("tab", "segments")
        self.click("period-mode", "month")
        self.click("page", "1")
        monthly = self.rows("export-segments")
        assert len(monthly) > 12 and all(r["账户"] == "连续" for r in monthly)
        self.click("segment-account", "independent")
        fresh = self.rows("export-segments")
        assert len(fresh) == len(monthly) and all(r["账户"] == "独立" for r in fresh)
        assert all(r["期初份额"] == "0" for r in fresh)
        self.click("period-mode", "cut")
        self.click("segments")
        self.click("window-open", "segment~1")
        assert "独立账户" in self.root.locator("dialog").inner_text()
        self.click("close")
        self.click("segment-account", "continuous")
        self.capture("segments")
        self.click("window-open", "segment~1")
        self.capture("window")
        dialog = self.root.locator("dialog")
        assert "连续账户" in dialog.inner_text() and "费用 ×2" in dialog.inner_text()
        assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        self.field("window-filter").select_option("closed")
        self.click("window-trade")
        self.click("jump")
        assert "当时可见" in dialog.inner_text()
        self.click("window-back")
        assert self.field("window-filter").input_value() == "closed"
        dialog.locator("summary").first.click()
        self.window_report = self.download("window-report")
        packet = json.loads(self.window_report)
        assert packet["analysis"]["summary"]["net"] != packet["result"]["stats"]["returnPct"]
        self.click("close")
        self.click("tab", "walk")
        self.click("walk")
        self.capture("walk")
        skipped = self.rows("export-walk-csv")
        assert len(skipped) == 5 and all(r["跳过原因"] and not r["样本外净收益%"] for r in skipped)
        quiet = self.rows("export-stability")
        assert len(quiet) == 4 and all(not row["超额(百分点)"] and row["计入段数"] == "0" for row in quiet)
        assert "所有窗口均跳过" in self.root.locator(".wc-verdict").inner_text()
        self.click("window-open", "train~0~0")
        self.click("close")
        for key, value in [("min", "1"), ("lower", "0"), ("drawdown", "100")]:
            self.field("gate~" + key).fill(value)
        self.click("walk")
        walk = json.loads(self.download("export-walk"))
        first = walk["windows"][0]
        self.root.get_by_text("样本外结果", exact=True).evaluate(
            "el => { el.closest('.lab-panel').scrollIntoView(); window.scrollBy(0, -70); }"
        )
        self.capture("held-out")
        block = self.root.locator(".lab-stability")
        block.evaluate("el=>{el.scrollIntoView(); window.scrollBy(0,-70)}")
        self.capture("stability")
        values = [w["outcome"]["excess"] for w in walk["windows"] if not w["skipped"]]
        rows = self.rows("export-stability")
        assert len(rows) == len(walk["windows"]) == block.locator(".wc-intervals li").count()
        for row, w in zip(rows, walk["windows"]):
            assert row["计入段数"] == str(len(values))
            assert int(row["初始训练日数"]) == walk["train"]
            assert int(row["本段训练日数"]) == w["scores"][0]["stats"]["sessionCount"]
            assert row["检验起始"] == w["testFrom"] and row["检验截止"] == w["testUntil"]
            if not w["skipped"]:
                ex = w["outcome"]["excess"]
                rest = (sum(values) - ex) / (len(values) - 1)
                assert float(row["超额(百分点)"]) == ex
                assert abs(float(row["剔除本段后均值(百分点)"]) - rest) < 1e-8
        block.locator("summary").click()
        assert block.locator("table").count() == 2
        self.ready()
        block.locator("summary").click()
        self.click("check-fixed")
        fixed = self.rows("export-fixed")
        assert len(fixed) == len(walk["windows"])
        for row, window in zip(fixed, walk["windows"]):
            assert row["检验起始"] == window["testFrom"] and row["检验截止"] == window["testUntil"]
            assert row["固定规则"] == walk["models"][0]["policy"]["name"]
            if window["skipped"]:
                assert row["跳过原因"] and not row["净收益差(百分点)"]
                continue
            assert float(row["入选净收益%"]) == window["outcome"]["returnPct"]
            delta = float(row["入选净收益%"]) - float(row["固定净收益%"])
            assert abs(delta - float(row["净收益差(百分点)"])) < 1e-8
            if not window["selected"]:
                assert delta == 0 and row["状态"] == "原规则入选"
        fixed_box = self.root.locator(".lab-fixed")
        fixed_box.evaluate("el=>{el.scrollIntoView(); window.scrollBy(0,-70)}")
        self.capture("fixed")
        self.click("fixed-open", "fixed~0")
        dialog.get_by_text("成本、分母与版本", exact=True).click()
        control = json.loads(self.download("window-report"))
        assert control["result"]["request"]["policy"] == walk["models"][0]["policy"]
        assert control["result"]["request"]["start"] == first["testFrom"]
        assert control["result"]["request"]["end"] == first["testUntil"]
        assert not control["notes"]
        assert control["result"]["stats"]["returnPct"] == float(fixed[0]["固定净收益%"])
        self.click("close")
        assert json.loads(self.download("export-walk")) == walk
        self.click("window-open", "test~0")
        self.field("window-filter").select_option("signal")
        self.click("page", "1")
        rows = self.rows("export-window")
        assert len(rows) == first["sample"]["triggered"] > 12
        assert all(first["testFrom"] <= r["日期"] <= first["testUntil"] for r in rows)
        assert all(r["策略"] == first["scores"][first["selected"]]["name"] for r in rows)
        assert f"共 {len(rows)} 条" in dialog.inner_text()
        self.capture("execution")
        self.click("window-day")
        self.click("window-back")
        assert "2 / " in dialog.inner_text()
        self.click("close")

    def rolling(self):
        self.click("test-tab", "rolling")
        self.capture("rolling")
        assert self.field("rolling~span").input_value() == "20"
        rows = self.rows("rolling-csv", "detail")
        groups = self.rows("rolling-csv", "groups")
        parallel = [x for x in groups if x["分组"] == "组内不重叠"]
        total = groups[0]
        assert len(rows) == int(total["完整窗口"]) > 40
        assert int(total["覆盖日变动"]) + int(total["重复计入日变动"]) == int(total["纳入"]) * 20
        assert len(parallel) == 20 and all(x["重复计入日变动"] == "0" for x in parallel)
        assert sum(int(x["跑赢"]) for x in parallel) == int(total["跑赢"])
        self.click("page", "1")
        assert rows == self.rows("rolling-csv", "detail")
        self.field("rolling~sort").select_option("low")
        self.ready()
        worst = self.rows("rolling-csv", "detail")[0]
        assert float(worst["超额(百分点)"]) == min(float(x["超额(百分点)"]) for x in rows if x["纳入"] == "是")
        self.root.locator('.roll-ledger [data-act="window-open"]').first.click()
        self.ready()
        dialog = self.root.locator("dialog[open]")
        assert "连续账户" in dialog.inner_text() and worst["基点收盘日"] in dialog.inner_text()
        dialog.locator("summary").first.click()
        a = json.loads(self.download("window-report"))["analysis"]["summary"]
        assert [a["from"], a["until"], a["sessions"]] == [worst["首个计入日"], worst["末日"], 20]
        assert abs(a["excess"] - float(worst["超额(百分点)"])) < 0.000001
        self.click("close")
        self.click("rolling-year")
        year = self.field("rolling~year").input_value()[1:]
        filtered = self.rows("rolling-csv", "detail")
        assert len(year) == 4 and filtered and all(r["末日"].startswith(year) for r in filtered)
        self.field("rolling~offset").select_option("o4")
        self.ready()
        assert self.field("rolling~year").input_value() == "all"
        shifted = self.rows("rolling-csv", "detail")
        assert len(shifted) > 1 and all(r["起点错开(日)"] == "4" for r in shifted)
        self.click("rolling-group", "-1")
        self.field("rolling~span").select_option("60")
        self.field("rolling~quality").select_option("active")
        self.click("rolling-group")
        assert self.field("rolling~offset").input_value() != "any"
        self.click("test-tab", "segments")
        self.click("test-tab", "rolling")
        assert self.field("rolling~span").input_value() == "60"
        self.field("rolling~span").select_option("5")
        self.ready()
        assert self.field("rolling~offset").input_value() == "any"
        self.click("tab", "overview")

    def sessions(self):
        self.click("test-tab", "sessions")
        assert self.btn("tab", "overview").get_attribute("aria-pressed") == "true"
        assert self.field("sessions~year").input_value() == "all"
        assert self.field("sessions~year").evaluate("e=>e.clientWidth>=108")
        assert self.field("sessions~scope").evaluate("e=>e.clientWidth>=174")
        assert self.root.locator(".session-totals td").evaluate_all(
            "cells=>cells.every(e=>e.scrollWidth<=e.clientWidth+1)")
        self.capture("sessions")
        summary = self.rows("session-csv", "summary")
        daily = self.rows("session-csv", "days")
        assert len(summary) == 3 and len(daily) == 3*int(summary[0]["交易日数"])
        for i, group in enumerate(summary):
            rows = daily[i::3]
            assert all(row["口径"] == group["口径"] for row in rows)
            for column in [k for k in group if k.endswith("(元)")]:
                assert sum(round(float(r[column])*100) for r in rows) == round(float(group[column])*100)
        self.click("page", "1")
        assert self.rows("session-csv", "days") == daily
        year = daily[-1]["当日"][:4]
        self.field("sessions~year").select_option(year)
        self.field("sessions~scope").select_option("trade")
        self.field("sessions~account").select_option("gap")
        self.field("sessions~sort").select_option("loss")
        self.ready()
        rows = self.rows("session-csv", "days")
        assert rows and all(r["当日"].startswith(year) for r in rows)
        assert all(r["动作"] in ("开盘买入","开盘卖出") for r in rows[0::3])
        values = [float(r["净盈亏(元)"]) for r in rows[2::3]]
        assert values == sorted(values)
        self.capture("session-days")
        self.click("test-tab", "relative")

    def relative(self):
        self.click("test-tab", "relative")
        self.capture("relative")
        self.sessions()
        nav = self.page.locator(".sidebar:visible")
        if nav.count() and self.page.viewport_size["width"] <= 960:
            bounds = nav.first.bounding_box()
            assert self.root.locator(".lab-top").bounding_box()["y"] >= bounds["y"] + bounds["height"] - 1
        else:
            assert self.root.evaluate("e => getComputedStyle(e).scrollMarginTop") == "12px"
        assert self.btn("tab", "overview").get_attribute("aria-pressed") == "true"
        factors = self.root.locator(".rel-factor")
        assert factors.count() == 5 and all(x.evaluate("e => e.scrollWidth <= e.clientWidth + 1") for x in factors.all())
        stats = self.rows("export-relative", "summary")
        detail = self.rows("export-relative", "detail")
        total = stats[0]
        assert len(detail) == int(total["交易日数"]) > 24
        for k in ("超额金额(元)", "价格变动差(元)", "分红差(元)", "佣金节省(元)", "滑点节省(元)"):
            assert sum(round(float(r[k])*100) for r in detail) == round(float(total[k])*100)
        self.click("page", "1")
        assert self.rows("export-relative", "detail") == detail
        self.field("relative~group").select_option("actions")
        self.ready()
        self.click("rel-days", "buy")
        buys = self.rows("export-relative", "detail")
        assert len(buys) and all(r["策略动作"] == "买入日" for r in buys)
        self.field("relative~group").select_option("years")
        self.ready()
        assert self.field("relative~key").input_value() == ""
        self.field("relative~sort").select_option("loss")
        self.ready()
        ranked = self.rows("export-relative", "detail")
        assert len(ranked) == len(detail) and min(float(r["超额金额(元)"]) for r in detail) == float(ranked[0]["超额金额(元)"])
        worst = ranked[0]["交易日"]
        self.click("jump", worst)
        assert self.field("jump-date").input_value() == worst
        self.click("view", "backtest")
        self.click("test-tab", "relative")
        self.click("test-tab", "overview")

    def drawdowns(self):
        self.click("tab", "drawdowns")
        self.capture("drawdowns")
        if self.page.viewport_size["width"] <= 600:
            metrics = self.root.locator(".dd-kpis .lab-stat")
            assert metrics.count() == 4 and metrics.last.locator("small").is_visible()
            widths = [m.bounding_box()["width"] for m in metrics.all()]
            assert max(widths) - min(widths) < 2
        rows = self.rows("risk-export")
        assert len(rows) > 8 and all(r["研究编号"] for r in rows)
        assert all(float(a["回撤深度(%)"]) >= float(b["回撤深度(%)"]) for a, b in zip(rows, rows[1:]))
        path = self.rows("risk-days")
        assert path[0]["日期"] == rows[0]["前高日"] and path[0]["当日盈亏"] == ""
        assert path[-1]["日期"] == rows[0]["统计至"]
        cents = sum(round(float(x["当日盈亏"]) * 100) for x in path[1:])
        assert cents == round((float(path[-1]["账户权益"]) - float(path[0]["账户权益"])) * 100)
        if self.page.viewport_size["width"] > 1200:
            top = self.field("risk~sort").bounding_box()["y"]
            assert abs(top - self.field("risk~state").bounding_box()["y"]) < 2
        self.click("page", "1")
        self.click("risk-select")
        assert self.rows("risk-days")[0]["日期"] == rows[8]["前高日"]
        self.field("risk~sort").select_option("latest")
        latest = self.rows("risk-export")
        assert latest[0]["前高日"] == max(x["前高日"] for x in rows)
        self.field("risk~state").select_option("closed")
        recovered = self.rows("risk-export")
        assert len(recovered) == sum(bool(x["收复日"]) for x in rows)
        self.click("risk-mode", "ratio")
        self.capture("relative-drawdowns")
        ratios = self.rows("risk-export")
        assert len(ratios) > 8 and all(r["口径"] == "相对持有回撤" for r in ratios)
        assert self.field("risk~state").input_value() == "all"
        assert self.field("risk~sort").input_value() == "depth"
        trail = self.rows("risk-days")
        top = ratios[0]
        assert trail[0]["日期"] == top["前高日"] and trail[-1]["日期"] == top["统计至"]
        a, b = float(trail[0]["策略权益"]), float(trail[0]["持有权益"])
        for row in trail:
            change = (float(row["策略权益"]) * b / (float(row["持有权益"]) * a) - 1) * 100
            contributions = sum(float(row["自前高" + k + "贡献(百分点)"]) for k in ("价格", "分红", "佣金", "滑点"))
            assert abs(change - contributions) < 1e-8
            assert abs(change - float(row["自前高权益比变动(%)"])) < 1e-8
        low = min(trail, key=lambda r: float(r["自前高权益比变动(%)"]))
        assert low["日期"] == top["谷底日"]
        assert abs(float(top["相对回撤深度(%)"]) + float(low["自前高权益比变动(%)"])) < 1e-8
        self.root.locator(".dd-detail summary").click()
        expect(self.root.get_by_role("region", name="相对回撤分段核对")).to_be_visible()
        self.click("page", "1")
        self.click("risk-select")
        assert self.rows("risk-days")[0]["日期"] == ratios[8]["前高日"]
        self.click("risk-mode", "account")
        assert self.rows("risk-export") == recovered
        self.click("risk-mode", "ratio")
        assert self.rows("risk-days")[0]["日期"] == ratios[8]["前高日"]
        self.field("risk~state").select_option("open")
        open_periods = self.rows("risk-export")
        assert len(open_periods) == 1 and not open_periods[0]["收复日"]
        self.click("jump", open_periods[0]["谷底日"])
        assert self.field("jump-date").input_value() == open_periods[0]["谷底日"]
        self.click("view", "backtest")
        self.click("tab", "drawdowns")
        self.click("risk-mode", "account")
        self.click("jump", recovered[0]["谷底日"])
        assert self.field("jump-date").input_value() == recovered[0]["谷底日"]
        self.click("view", "backtest")

    def first_touch(self, overlap):
        self.click("touch-view")
        self.click("touch-filter", "all")
        all_rows = self.rows("export-touch", "")
        assert len(all_rows) == len({r["信号日"] for r in all_rows}) > 12
        assert [r["信号日"] for r in all_rows if r["观察状态"] == "重叠已排除"] == [r["信号日"] for r in overlap]
        self.click("page", "1")
        assert all_rows[12]["信号日"] in self.root.locator(".touch-rows li").first.inner_text()
        self.field("touch~gain").select_option("500")
        self.field("touch~loss").select_option("100")
        assert self.btn("touch-filter", "eligible").get_attribute("aria-pressed") == "true"
        eligible = self.rows("export-touch", "")
        assert [r["信号日"] for r in eligible] == [r["信号日"] for r in all_rows if r["观察状态"] == "已纳入"]
        assert all(r["上界涨幅(%)"] == "5" and r["下界跌幅(%)"] == "1" for r in eligible)
        assert self.root.locator(".touch-list").evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        self.root.locator(".touch-stats").evaluate("e=>e.scrollIntoView({block:'center'})")
        self.capture("first-touch")
        selected = eligible[0]
        self.click("touch-detail", selected["信号日"])
        chart = self.root.locator(".touch-chart")
        assert chart.locator("svg").count() == 1 and chart.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        self.capture("first-path")
        path = self.rows("export-touch", "path")
        assert len(path) == 20 and path[0]["交易日"] == selected["起算日"]
        assert path[-1]["交易日"] == selected["观察截止日"]
        assert all(r["信号日"] == selected["信号日"] and r["研究编号"] == selected["研究编号"] for r in path)
        self.click("touch-detail", "")
        assert not self.root.locator(".touch-path").count()
        self.click("touch-filter", "excluded")
        assert all(r["结果"] == "未纳入" for r in self.rows("export-touch", ""))
        self.click("touch-view")
        assert self.field("event-filter").input_value() == "overlap" and "2 / " in self.root.inner_text()

    def disposition(self, overlap):
        self.click("event-view")
        report = self.rows("export-execution")
        assert len(report) == len({r["信号日"] for r in report}) > 12
        assert self.root.locator(".exec-rows li").count() == 12
        assert self.root.locator(".exec-list").evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        self.root.locator(".exec-stats").evaluate("e=>e.scrollIntoView({block:'start'})")
        self.capture("disposition")
        self.click("page", "1")
        assert report[12]["信号日"] in self.root.locator(".exec-rows li").first.inner_text()
        self.field("exec-status").select_option("overlap")
        assert [r["信号日"] for r in self.rows("export-execution")] == [r["信号日"] for r in overlap]
        self.field("exec-status").select_option("all")
        self.click("exec-stage", "closed")
        closed = self.rows("export-execution")
        assert closed and closed == [r for r in report if r["成交去向"] == "已平仓"]
        assert all(r["已平仓盈亏(元)"] and r["卖出成交日"] > r["执行日"] for r in closed)
        self.click("trade", closed[0]["交易编号"])
        assert "交易拆解" in self.root.inner_text()
        self.click("close")
        self.click("event-view")
        assert self.field("event-filter").input_value() == "overlap"
        assert "2 / " in self.root.inner_text()
        self.click("event-view")
        assert self.btn("exec-stage", "closed").get_attribute("aria-pressed") == "true"
        self.click("event-view")
        self.click("horizon", "5")
        self.click("event-view")
        assert self.btn("exec-stage", "all").get_attribute("aria-pressed") == "true"
        self.click("event-view")

    def levels(self):
        self.click("tab", "levels")
        nav = self.root.locator(".study-nav")
        assert nav.locator("button").count() == 6 and nav.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        chart = self.root.locator(".level-chart")
        assert chart.locator(".level-band").count() == 6
        assert chart.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        self.capture("levels")
        summary = self.rows("export-levels", "summary")
        all_rows = self.rows("export-levels", "detail")
        assert len(all_rows) == int(summary[0]["复核日数"]) > 12
        assert sum(int(r["本层纳入"]) for r in summary[:5]) == int(summary[0]["纳入总数"])
        assert all(x["历史终点"] < x["复核日"] for x in all_rows if x["历史有效读数"] != "0")
        strongest = max(range(5), key=lambda i: int(summary[i]["本层纳入"]))
        self.click("level-open", str(strongest))
        self.click("page", "1")
        group = self.rows("export-levels", "detail")
        assert len(group) == int(summary[strongest]["本层纳入"]) > 12
        assert all(x["分位区间"] == summary[strongest]["分位区间"] and x["观察状态"] == "已纳入" for x in group)
        caption = self.root.locator("summary").filter(has_text="逐年检查")
        caption.click()
        year = summary[5]["复核年"]
        self.click("level-year", year)
        assert self.field("level~filter").input_value() == "all"
        assert len(self.rows("export-levels", "detail")) == int(summary[5]["复核日数"])
        for k, v in [("phase", "2"), ("signal", "off"), ("lookback", "20"), ("metric", "close")]:
            self.field("level~"+k).select_option(v)
            self.ready()
        assert self.field("level~year").input_value() == ""
        self.field("level~filter").select_option("mature")
        self.ready()
        selected = self.rows("export-levels", "detail")
        assert selected and all(r["所属起点"] == "2" and r["信号"] == "未触发" and
                                r["回看交易日"] == "20" and r["指标"] == "close" for r in selected)
        self.field("level~horizon").select_option("1")
        self.ready()
        assert self.field("level~phase").input_value() == "0"
        assert self.field("level~filter").input_value() == "all"
        self.click("jump", all_rows[0]["复核日"])
        assert self.field("jump-date").input_value() == all_rows[0]["复核日"]
        self.click("view", "study")

    def cohorts(self):
        self.click("tab", "cohorts")
        self.capture("cohorts")
        table = self.root.locator('[aria-label="两组涨跌"]')
        assert table.locator('thead th').all_text_contents() == ["统计项", "触发", "未触发"]
        assert table.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        line = self.root.locator(".cohort-years .cohort-axis").evaluate_all(
            "els=>els.map(el=>el.getBoundingClientRect().left + el.getBoundingClientRect().width/2)")
        assert len(line) >= 2 and max(line) - min(line) < 1
        if self.screenshots:
            self.root.locator(".cohort-stats").evaluate("e=>e.scrollIntoView({block:'start'})")
            self.capture("year-gaps")
        summary = self.rows("export-cohorts", "summary")
        all_rows = self.rows("export-cohorts", "detail")
        assert len(all_rows) == int(summary[0]["复核日数"]) > 12
        assert sum(int(row["复核日数"]) for row in summary if row["汇总口径"] == "逐起点独立核对") == len(all_rows)
        assert all(r["研究编号"] and r["研究截止日"] for r in all_rows)
        self.click("cohort-impact")
        sheet = self.root.locator(".impact-sheet")
        sheet.evaluate("e=>e.scrollIntoView({block:'start'})")
        self.capture("impact")
        assert sheet.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        assert sheet.locator(".balance-stats strong").evaluate_all(
            "els=>els.length===3 && els.every(e=>e.scrollWidth<=e.clientWidth+1)")
        periods = self.rows("impact-csv")
        populated = [r for r in all_rows if r["标的涨跌(%)"]]
        assert sum(int(p["覆盖交易日数"])*(int(p["排除触发数"])+int(p["排除未触发数"])) for p in periods
                   ) == len(populated)*int(periods[0]["观察天数"])
        assert len(periods) > 12
        self.click("page", "1")
        selected = periods[12]
        self.click("impact-span", selected["区间首日"])
        removed = self.rows("impact-csv")
        assert {r["排除的复核日"] for r in removed} == {
            r["复核日"] for r in populated if r["观察自"] <= selected["区间首日"] <= r["观察至"]}
        assert all(r["区间末日"] == selected["区间末日"] for r in removed)
        self.click("impact-span", "")
        assert self.btn("impact-span", selected["区间首日"]).count()
        self.click("impact-edge", "min")
        self.click("impact-edge", "max")
        highest = self.rows("impact-csv")
        assert highest[0]["区间筛选"] == "全部区间最高"
        assert float(highest[0]["排除后差(百分点)"]) == max(
            float(p["排除后差(百分点)"]) for p in periods if p["排除后差(百分点)"])
        self.click("impact-span", "")
        assert self.btn("impact-span", selected["区间首日"]).count()
        self.field("impact-filter").select_option("overlap")
        self.ready()
        overlapping = [p for p in periods if int(p["排除触发数"])+int(p["排除未触发数"]) > 1]
        if overlapping:
            assert [p["区间首日"] for p in self.rows("impact-csv")] == [p["区间首日"] for p in overlapping]
        self.field("cohort~horizon").select_option("1")
        self.ready()
        assert self.field("impact-filter").input_value() == "all"
        self.field("impact-filter").select_option("overlap")
        self.ready()
        assert self.btn("impact-csv").is_disabled()
        self.click("impact-edge", "min")
        self.click("impact-span", "")
        assert self.field("impact-filter").input_value() == "overlap"
        assert self.btn("impact-csv").is_disabled()
        self.field("cohort~horizon").select_option(periods[0]["观察天数"])
        self.ready()
        self.click("cohort-impact")
        self.click("cohort-runs")
        sheet = self.root.locator(".runs-sheet")
        sheet.evaluate("e=>e.scrollIntoView({block:'start'})")
        self.capture("trigger-runs")
        assert sheet.evaluate("e=>e.getBoundingClientRect().top>=52 && e.scrollWidth<=e.clientWidth+1")
        assert sheet.locator(".balance-stats strong").evaluate_all(
            "els=>els.length===3 && els.every(e=>e.scrollWidth<=e.clientWidth+1)")
        grouping = self.rows("export-runs", "summary")
        records = self.rows("export-runs", "days")
        assert len(grouping) == 6 and sum(int(g["复核日数"]) for g in grouping[1:]) == len(all_rows)
        assert [r["复核日"] for r in records] == [r["复核日"] for r in all_rows]
        assert [r["上次复核"] for r in records] == [""] + [r["复核日"] for r in all_rows[:-1]]
        self.click("page", "1")
        assert self.root.locator(".runs-ledger tbody tr").first.inner_text().startswith(all_rows[12]["复核日"])
        self.click("runs-kind", "on")
        assert self.field("runs~kind").input_value() == "on"
        if int(grouping[0]["复核日数"]):
            triggered = self.rows("export-runs", "days")
            assert len(triggered) == int(grouping[0]["复核日数"])
            assert all(r["分组"] in ("首次触发", "连续触发", "起点不明") for r in triggered)
            self.click("runs-episodes")
            panel = self.root.locator(".episodes-sheet")
            self.capture("episodes")
            assert panel.evaluate("e=>e.getBoundingClientRect().top>=52 && e.scrollWidth<=e.clientWidth+1")
            ledger = self.root.locator(".episodes-ledger")
            account = self.rows("export-episodes")
            assert [r["复核日"] for r in account] == [r["复核日"] for r in triggered]
            assert [r["连续可见起日"] for r in account] == [r["连续可见起日"] for r in triggered]
            starts = list(dict.fromkeys(r["连续可见起日"] for r in account))
            offset = 12 if len(starts)>12 else 0
            if offset:
                self.click("page", "1")
            self.click("episode-select", starts[offset])
            assert self.rows("export-episodes") == [
                {**r, "导出范围": "本段"} for r in account if r["连续可见起日"] == starts[offset]]
            self.click("episode-select")
            assert ledger.locator("tbody tr").first.inner_text().startswith(starts[offset])
            self.field("episodes~filter").select_option("held")
            self.ready()
            held = [r for r in account if r["首日收盘持仓"] == "持仓"]
            if held:
                assert self.rows("export-episodes") == [{**r, "筛选": "首日已有持仓"} for r in held]
            else:
                assert ledger.locator("[data-act=export-episodes]").is_disabled()
            self.click("runs-episodes")
            assert self.field("runs~kind").input_value() == "on"
        self.field("runs~kind").select_option("first")
        self.ready()
        assert self.rows("export-runs", "summary") == grouping
        self.field("cohort~phase").select_option("2")
        self.ready()
        assert self.field("runs~kind").input_value() == "all"
        assert self.rows("export-runs", "days") == [
            {**r, "选择起点": "2"} for r in records if r["所属起点"] == "2"]
        self.root.locator(".runs-ledger tbody tr").first.locator("td [data-act=jump]").first.click()
        self.ready()
        assert self.field("jump-date").input_value() == records[0]["复核日"]
        self.click("view", "study")
        self.click("tab", "cohorts")
        assert not self.root.locator(".runs-ledger").count()
        self.field("cohort~phase").select_option("0")
        self.ready()
        self.click("cohort-runs")
        self.click("cohort-runs")
        assert self.rows("export-cohorts", "detail") == all_rows
        self.click("cohort-balance")
        self.root.locator(".balance-sheet").evaluate("e=>e.scrollIntoView({block:'start'})")
        self.capture("balance")
        assert self.root.locator(".balance-sheet").evaluate("e=>e.getBoundingClientRect().top>=52")
        assert self.root.locator(".balance-stats strong").evaluate_all(
            "els=>els.length===3 && els.every(e=>e.scrollWidth<=e.clientWidth+1)")
        for key, value in [("grain","month"), ("minimum","3"), ("weighting","smaller")]:
            self.field("balance~" + key).select_option(value)
            self.ready()
        months = self.rows("export-balance", "summary")
        days = self.rows("export-balance", "days")
        assert len(months) > 12 and [r["复核日"] for r in days] == [r["复核日"] for r in all_rows]
        assert sum(int(r["复核日数"]) for r in months) == len(days)
        assert all(r["复核日"].startswith(r["复核期"]) for r in days)
        assert all((r["参与同期差"] == "是") == (r["入选状态"] == "可对照" and r["观察状态"] == "已纳入") for r in days)
        self.click("page", "1")
        target = months[-13]["复核期"]
        self.click("balance-period", target)
        assert "本期复核日" in self.root.locator(".balance-ledger [role=region]").get_attribute("aria-label")
        assert self.rows("export-balance", "summary") == months
        self.click("balance-period")
        assert self.root.locator(".balance-ledger [data-act=balance-period]").first.inner_text() == target
        self.field("cohort~phase").select_option("2")
        self.ready()
        assert [r["复核日"] for r in self.rows("export-balance","days")] == [
            r["复核日"] for r in all_rows if r["所属起点"]=="2"]
        self.field("cohort~phase").select_option("0")
        self.ready()
        self.click("cohort-balance")
        assert self.rows("export-cohorts", "detail") == all_rows
        path = self.root.locator(".lab-trajectory")
        path.evaluate("e=>e.scrollIntoView({block:'center'})")
        self.capture("trajectory")
        assert path.locator(".path-tick").evaluate_all(
            "els => els.length && els.every(e => e.offsetHeight<24 && e.scrollWidth<=e.clientWidth+1)")
        assert path.locator(".path-axis polyline").count() == 2
        assert path.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        trace = self.rows("export-path", "curve")
        assert [int(r["观察日序"]) for r in trace] == list(range(1,21))
        assert len({(r["触发样本"], r["未触发样本"]) for r in trace}) == 1
        slider = self.field("path-day")
        assert slider.input_value() == "20"
        slider.press("Home")
        slider.press("ArrowRight")
        assert slider.input_value() == "2"
        assert "第 2 日" in path.locator(".path-readout").inner_text()
        assert slider.get_attribute("aria-valuetext") == "第 2 个交易日"
        points = self.rows("export-path", "sample")
        assert len(points) == len(all_rows)
        assert all(p["观察日序"] == "2" for p in points)
        for col in ("触发", "未触发"):
            values = [float(p["累计涨跌(%)"]) for p in points if p["信号"] == col and p["路径状态"] == "完整路径"]
            assert len(values) == int(trace[1][col+"样本"])
            assert abs(sum(values)/len(values)-float(trace[1][col+"均值(%)"])) < 1e-6
        self.click("page", "1")
        assert self.root.locator(".cohort-ledger tbody tr").first.inner_text().startswith(all_rows[12]["复核日"])
        self.field("cohort~phase").select_option("2")
        self.ready()
        assert self.field("path-day").input_value() == "20"
        subset = [row for row in all_rows if row["所属起点"] == "2"]
        current = self.rows("export-cohorts", "detail")
        assert [r["复核日"] for r in current] == [r["复核日"] for r in subset]
        year = current[-1]["复核日"][:4]
        self.click("cohort-year", year)
        assert self.field("cohort~year").input_value() == year
        assert all(x["复核日"].startswith(year) for x in self.rows("export-cohorts", "detail"))
        self.field("cohort~horizon").select_option("1")
        self.ready()
        assert self.field("cohort~phase").input_value() == "0"
        assert self.field("cohort~year").input_value() == ""
        assert not self.root.locator(".lab-trajectory .path-axis").count()
        assert len(self.rows("export-path", "curve")) == 1
        self.field("cohort~mode").select_option("raw")
        self.field("cohort~filter").select_option("off")
        off = self.rows("export-cohorts", "detail")
        assert off and all(x["信号"] == "未触发" and x["观察状态"] == "已纳入" for x in off)
        assert int(self.rows("export-cohorts", "summary")[0]["未触发组纳入"]) == len(off)
        self.click("jump", off[0]["复核日"])
        assert self.field("jump-date").input_value() == off[0]["复核日"]
        self.click("view", "study")

    def revisions(self):
        self.click("tab", "sensitivity")
        self.click("experiment-kind", "revisions")
        report = self.root.locator("[data-revisions-results]")
        self.click("revisions-run")
        pair = report.locator(".timing-pair").first
        assert pair.evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        assert "按时纳入修订" in pair.inner_text()
        self.capture("first-release")
        rows = self.rows("revisions-export")
        sides = rows[1::2]
        assert len(rows) == 2200 and all(
            a["账户"] == "首版侧" and not a["到达修订条数"] and b["账户"] == "正常侧"
            and a["交易日"] == b["交易日"] and b["权益差（正常减首版）"] == "0"
            for a, b in zip(rows[::2], sides)
        )
        self.field("revisions~filter").select_option("fill")
        assert self.btn("revisions-export").is_disabled()
        self.field("revisions~filter").select_option("values")
        affected = self.rows("revisions-export")
        assert len(affected) > 24 and all(r["指标值（首版侧 → 正常侧）"] for r in affected[1::2])
        self.click("page", "1")
        assert self.btn("jump", affected[24]["交易日"]).count()
        self.click("revisions-view", "records")
        records = self.rows("revisions-export")
        assert len(records) == sum(int(r["到达修订条数"]) for r in sides) == 18
        self.field("revisions~filter").select_option("bar")
        bars = self.rows("revisions-export")
        assert len(bars) == 4 and all(r["资料类别"] == "日线修订" for r in bars)
        self.field("revisions~scope").select_option("bars")
        assert not report.count() and not self.btn("revisions-export").count()
        self.click("revisions-run")
        self.click("revisions-view", "records")
        self.capture("first-release-bars")
        assert [r["可见交易日"] for r in self.rows("revisions-export")] == [r["可见交易日"] for r in bars]
        self.click("jump", bars[0]["可见交易日"])
        assert self.field("jump-date").input_value() == bars[0]["可见交易日"]
        self.click("view", "backtest")

    def capital_heading(self, title):
        assert title.evaluate("""e => {
            const r=e.getBoundingClientRect();
            return r.top>=0 && e.contains(document.elementFromPoint(r.left+r.width/2, r.top+r.height/2));
        }"""), "Capital heading obscured"

    def capital(self):
        self.click("experiment-kind", "capital")
        report = self.root.locator("[data-capital-results]")
        self.field("capital~raw").fill("100,100")
        self.click("capital-run", expected="重复")
        assert not report.count()
        self.field("capital~raw").fill("100，1000,10000,1000000")
        self.click("capital-run")
        self.capital_heading(report.locator("h3").first)
        self.capture("capital")
        accounts = self.rows("capital-csv", "accounts")
        assert [int(r["本金"]) for r in accounts[1:]] == [100, 1000, 10000, 1000000]
        assert accounts[0]["当前本金"] == "是" and accounts[1]["买入成交"] == "0"
        assert int(accounts[1]["预算不足"]) > 12
        self.field("capital~which").select_option("1")
        self.field("capital~scope").select_option("filled")
        assert self.btn("capital-csv", "buys").is_disabled()
        self.field("capital~scope").select_option("small")
        self.click("page", "1")
        self.capital_heading(report.locator(".capital-ledger h3"))
        buys = self.rows("capital-csv", "buys")
        assert len(buys) == int(accounts[1]["预算不足"])
        assert all(r["本金"] == "100" and float(r["预算缺口"]) > 0 and not r["实际佣金"] for r in buys)
        self.capture("capital-buys")
        self.field("capital~raw").fill("500")
        assert not report.count() and not self.btn("capital-csv").count()

    def timing(self):
        self.click("experiment-kind", "timing")
        report = self.root.locator("[data-timing-results]")
        self.field("timing~clock").fill("18:00")
        self.click("timing-run", expected="不同的时点")
        assert not report.count()
        self.field("timing~clock").fill("16:00")
        self.click("timing-run")
        pair = report.locator(".timing-pair").first
        assert pair.evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        assert pair.locator("tr").first.inner_text().find("对照 16:00") != -1
        self.capture("timing")
        self.click("settings")
        self.field("setting~hold").fill("39")
        self.click("apply-settings")
        assert not report.count() and not self.btn("timing-export").count()
        self.click("timing-run", expected="未运行")
        self.click("view", "study")
        self.click("reset")
        self.click("view", "backtest")
        self.click("tab", "sensitivity")
        assert report.count() == 1
        pairs = self.rows("timing-export")
        days = pairs[1::2]
        assert len(pairs) == 2 * len(days)
        assert all(x["账户"] == "当前" and y["账户"] == "对照" and x["交易日"] == y["交易日"]
                   and not x["跨时点资料数"] for x, y in zip(pairs[::2], days))
        assert len(days) == 1100 and all(r["实际成交差异"] == "否" for r in days)
        assert all(r["当前时点"] == "18:00" and r["对照时点"] == "16:00" for r in days)
        self.click("page", "1")
        assert self.btn("jump", days[12]["交易日"]).count()
        self.field("timing~scope").select_option("fill")
        assert self.btn("timing-export").is_disabled()
        self.click("timing-view", "records")
        records = self.rows("timing-export")
        assert len(records) == sum(int(day["跨时点资料数"]) for day in days) == 22
        self.field("timing~scope").select_option("warmup")
        assert self.btn("timing-export").is_disabled()
        self.field("timing~clock").fill("15:42")
        assert not report.count() and not self.btn("timing-export").count()
        self.click("timing-run")
        assert "空仓结果不能衡量" in report.inner_text()
        self.field("timing~scope").select_option("unavailable")
        assert len(self.rows("timing-export")) == len(pairs)
        self.click("timing-view", "records")
        self.field("timing~scope").select_option("bar")
        self.capture("timing-bars")
        bars = self.rows("timing-export")
        assert len(bars) == len(days) and all(x["当日可见一侧"] == "当前" for x in bars)
        self.click("jump", bars[0]["可用交易日"])
        assert self.field("jump-date").input_value() == bars[0]["可用交易日"]
        self.click("view", "backtest")

    def find_tools(self):
        root = self.root
        search = root.locator("dialog [data-guide-query]")
        self.click("help")
        assert root.locator(".tool-route").count() == 8
        assert root.evaluate("""r=>[...r.querySelectorAll('.brand,.top-actions,.lab-top,.tool-list,.tool-route,dialog[open]')]
            .every(el=>el.scrollWidth <= el.clientWidth + 1)""")
        self.capture("questions")
        self.click("guide-all")
        assert root.locator(".tool-route").count() == 41
        search.fill("未成交")
        assert root.locator(".tool-route").count() == 2
        root.locator("[data-guide-scope]").select_option("backtest")
        assert "没有匹配" in root.locator(".tool-count").inner_text()
        self.click("guide-reset")
        assert search.input_value() == ""
        search.fill("信号为什么没成交")
        assert root.locator(".tool-route").count() == 1
        search.evaluate("""el=>el.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter",isComposing:true,bubbles:true}))""")
        assert search.is_visible()
        search.press("Enter")
        self.ready()
        assert not search.count() and "信号触发后的成交去向" in root.inner_text()
        assert root.locator(".lab-view").evaluate("el=>el===document.activeElement")
        self.click("event-view")
        assert self.btn("horizon", "5").is_visible()
        self.click("help")
        search.fill("多次触发是否重复")
        self.click("guide-go", "episodes")
        assert root.locator(".episodes-sheet").is_visible()
        self.click("help")
        self.click("guide-go", "impact")
        assert root.locator(".impact-sheet").is_visible() and not root.locator(".episodes-sheet").count()
        self.click("help")
        self.click("guide-methods")
        assert "三步完成一次研究" in root.locator("dialog").inner_text()
        self.click("help")
        search.fill("不匹配的词")
        search.press("Escape")
        self.ready()
        if search.count():
            # Some browsers first clear a non-empty search box on Escape.
            search.press("Escape")
        assert not root.locator("dialog[open]").count()
        self.click("view", "backtest")

    def workshop(self):
        self.ready()
        self.click("data")
        if "/signals.html" in self.page.url:
            path = "**/api/signals/etf-library"
            recorded = []
            def library(route):
                if route.request.method == "GET":
                    route.fulfill(json={"items": recorded, "version": "test"})
                    return
                assert route.request.headers["x-etf-request"] == "lab"
                body = route.request.post_data_json
                assert body["version"] == "test"
                if "items" in body:
                    assert body["items"] == [dict(code="510001", sector="样本")]
                    recorded.append(dict(**body["items"][0], name="样本ETF", count=2, events=0,
                                         stamp="2026-01-09T17:10:00", source="样本",
                                         first="2026-01-08", last="2026-01-09"))
                    route.fulfill(json={"queued": True})
                    return
                assert body["codes"] == ["510001"]
                dates = ["2026-01-08", "2026-01-09"]
                route.fulfill(json=dict(format="lab-data/1", price="raw", source="模拟归档", simulated=True,
                                        calendar=dates, instruments=[dict(code="510001", name="虚构样本", venue="SH")],
                                        bars=[dict(code="510001", date=d, open=1, high=1, low=1, close=1, volume=100)
                                              for d in dates]))
            self.page.route(path, library)
            self.click("fund-open")
            self.root.locator("[data-fund-list]").fill("510001 样本")
            self.root.locator("[data-fund-confirm]").check()
            self.click("fund-save")
            self.click("fund-read")
            assert self.btn("accept").count() and "虚构样本" in self.root.inner_text()
            self.click("discard")
            self.page.unroute(path, library)
        else:
            assert not self.btn("fund-open").count()
        self.click("close")
        self.click("view", "study")
        self.click("tab", "workshop")
        self.capture("studio")
        sample = {"format": "etf-market/1", "rows": [
            {"kind": "pmi", "date": "2025-03-31", "available": "2025-04-01T15:00:00.000+08:00",
             "pmi": 51, "source": "模拟公示", "url": "", "revision": 1}
        ]}
        calls = []
        def observe(route):
            calls.append((route.request.method, route.request.post_data))
            route.fulfill(json=sample)
        endpoint = "**/api/signals/etf-observations"
        self.page.route(endpoint, observe)
        self.click("mod-rotate")
        if "/signals.html" in self.page.url:
            assert calls == [("GET", None)]
            assert json.loads(self.download("mod-save-market")) == sample
        else:
            assert not calls and not self.btn("mod-sync").count()
        self.page.unroute(endpoint, observe)
        self.root.locator("summary").filter(has_text="观测口径与离线导入").click()
        self.root.locator("[data-market-file]").set_input_files(
            {"name": "market.json", "mimeType": "application/json", "buffer": json.dumps(sample).encode()})
        self.click("mod-read-market")
        assert "模拟公示" in self.root.inner_text()
        self.field("mod~rotation~slots").select_option("2")
        self.capture("rotation")
        self.click("mod-rotate-run")
        self.capture("rotation-ledger")
        with zipfile.ZipFile(io.BytesIO(self.download("mod-rotate-export"))) as archive:
            assert len(archive.read("sleeves.csv").splitlines()) > 200
            assert len(archive.read("account.csv").splitlines()) > 100
            assert len(archive.read("reviews.csv").splitlines()) > 10
            assert len(json.loads(archive.read("settings.json"))["members"]) == 3
        self.click("mod-rotate-close")
        self.click("mod-references")
        assert self.root.locator(".ms-references section").count() == 7
        self.capture("references")
        self.click("mod-reference", "channel~overlay")
        assert self.field("mod~name").input_value() == "唐奇安通道突破 · 配置筛选"
        assert not self.btn("mod-review-starts").count()
        self.click("mod-undo")
        assert self.field("mod~name").input_value() == "趋势内回撤反弹"

        def pane(key):
            if self.btn("mod-pane", key).count():
                self.click("mod-pane", key)

        self.field("mod~code").select_option("SAMPLE-3")
        self.field("mod~start").fill("2021-06-01")
        pane("dir")
        assert self.root.locator("[data-find]:visible").count() == 32
        self.field("mod~query").fill("RSI")
        self.click("tab", "editor")
        self.click("tab", "workshop")
        assert self.root.locator("[data-find]:visible").count() == 1
        self.click("mod-select", "rsi")
        self.field("mod~param~window").fill("18")
        self.field("mod~right").fill("48")
        self.click("mod-save", "item")
        self.click("mod-single")
        self.capture("indicator")
        assert self.root.locator('[aria-label="单项触发与未触发对照"] tbody tr').count() == 3
        rows = self.rows("mod-csv")
        assert {r["持有期"] for r in rows} == {"5", "20", "60"}
        assert all(r["标的"] == "SAMPLE-3" and r["数据类型"] == "合成样本"
                   and r["数据编号"] and "18" in r["公式"] for r in rows)
        starts = self.root.locator(".ms-starts")
        assert starts.locator(".ms-start-grid section").count() == 3
        starts.evaluate("el => el.scrollIntoView({block:'center'})")
        self.capture("starts")
        starts.locator("summary").nth(1).click()
        self.ready()
        assert starts.locator('[aria-label="20 日逐起点对照"] tbody tr').count() == 20
        shifted = self.rows("mod-starts")
        assert len(shifted) == 85 and all(r["数据编号"] == rows[0]["数据编号"] for r in shifted)
        for h in (5, 20, 60):
            offsets = [int(r["推迟交易日"]) for r in shifted if int(r["持有期"]) == h]
            assert offsets == list(range(h))
        self.click("mod-add")
        self.field("mod~name").fill("测试组合")
        self.click("mod-save", "recipe")
        config = self.download("mod-download", "recipe")
        assert len(json.loads(config)["value"]["items"]) == 6
        self.click("mod-trial")
        self.capture("combination")
        assert self.root.locator('[aria-label="模块贡献对照"] tbody tr').count() == 6
        assert "预热" not in self.root.locator("footer.lab-bottom").inner_text()
        self.click("mod-review-starts")
        review = self.root.locator(".ms-review-starts")
        assert review.locator('[aria-label="复核起点汇总"] tbody tr').count() == 2
        review.locator("summary").click()
        self.ready()
        review.evaluate("el=>el.scrollIntoView({block:'center'})")
        self.capture("reviews")
        shifted = self.rows("mod-review-export")
        assert len(shifted) == 10 and all(r["组合编号"] == json.loads(config)["id"][:8] for r in shifted)
        for i, row in enumerate(shifted):
            assert row["账户"] == ("原组合", "低频筛选")[i % 2]
            assert int(row["推迟交易日"]) == json.loads(row["规则与费用"])["offset"] == i // 2
        self.click("mod-pin")
        self.click("mod-presets")
        self.click("mod-preset", "score")
        self.field("mod~threshold~entry").fill("")
        self.click("mod-locate", "1")
        self.field("mod~weight").fill("")
        pane("compose")
        self.field("mod~mode~entry").select_option("any")
        self.click("mod-trial")
        assert not self.btn("mod-review-export").count()
        assert self.root.locator('[aria-label="账户对照"] thead th').count() == 5
        rows = self.rows("mod-csv")
        assert {r["版本"] for r in rows} == {"本次", "对照"}
        assert {r["账户"] for r in rows} == {"组合", "低频筛选"}
        assert {r["组合编号"] for r in rows if r["版本"] == "对照"} == {json.loads(config)["id"][:8]}
        assert all(r["首次持仓变化"] > r["首次判断变化"] for r in rows if r["首次持仓变化"])
        assert all(r["区间开始"] == "2021-06-01" and r["数据类型"] == "合成样本" for r in rows)
        self.click("mod-build")
        self.click("mod-undo")
        assert self.field("mod~name").input_value() == "测试组合"
        self.click("mod-clear")
        self.click("mod-library")
        assert self.root.locator('[data-act="mod-load"]').count() == 2
        self.root.locator("[data-module-file]").set_input_files(
            {"name": "test.json", "mimeType": "application/json", "buffer": config}
        )
        self.click("mod-read")
        assert self.field("mod~name").input_value() == "测试组合"
        self.click("view", "screen")
        self.click("etf-settings")
        form = self.root.locator('[data-form="etf-settings"]')
        form.locator('[name="entries"]').fill("3")
        form.locator('[type="submit"]').click()
        self.ready()
        self.click("study-tab", "workshop")
        assert self.field("mod~code").input_value() == "SAMPLE-3"
        assert self.field("mod~start").input_value() == "2021-06-01"
        assert not self.btn("mod-unpin").count()
        self.click("mod-trial")
        assert self.root.locator('[aria-label="账户对照"] thead th').count() == 3
        assert json.loads(self.rows("mod-csv")[0]["筛选JSON"])["entries"] == 3
        self.click("mod-use")
        assert "测试组合" in self.root.locator(".lab-title").inner_text()
        assert self.field("code").input_value() == "SAMPLE-3"
        self.click("view", "review")
        assert self.btn("view", "review").get_attribute("aria-pressed") == "true"

    def allocation(self):
        self.ready()
        self.click("view", "study")
        self.click("tab", "workshop")
        self.click("mod-board")
        assert self.root.locator(".ms-votes section").count() == 4
        self.capture("allocation")
        self.root.locator("summary").filter(has_text="环境变化").click()
        periods = self.rows("mod-periods")
        assert len(periods)>1 and periods[-1]["结束日"] == "2025-04-09"
        self.field("mod~gate~pmi").fill("51")
        self.click("mod-sector", "1")
        assert self.root.locator('[aria-label="行业内 ETF"] tbody tr').count() == 2
        assert "请重算" in self.root.locator("[data-board-status]").inner_text()
        self.field("mod~gate~pmi").fill("50.5")
        self.click("mod-board")
        self.click("mod-allocate", "SAMPLE-2")
        assert self.field("mod~code").input_value() == "SAMPLE-2"
        assert "宏观" in self.field("mod~name").input_value()
        self.root.locator("summary").filter(has_text="参数稳定性与样本外验证").click()
        self.field("mod~validate~axis").select_option("0")
        self.field("mod~validate~step").fill("0.5")
        self.click("mod-train")
        assert self.root.locator('[aria-label="训练段阈值对照"] tbody tr').count() == 10
        rows = self.rows("mod-validation-csv")
        assert len(rows) == 10 and all(row["区段"] == "训练" for row in rows)
        assert float(rows[4]["阈值"]) == 50.5
        self.click("mod-reveal")
        assert self.root.locator('[aria-label="预留段原值"] tbody tr').count() == 2
        rows = self.rows("mod-validation-csv")
        assert len(rows) == 12 and all(row["区段"] == "样本外" and float(row["阈值"]) == 50.5 for row in rows[-2:])
        self.capture("validation")
        self.click("mod-build")
        self.click("mod-trial")
        self.click("mod-use")
        assert "宏观" in self.root.locator(".lab-title").inner_text()

    def sections(self):
        self.ready()
        self.find_tools()
        self.capture("overview")
        self.relative()
        self.rolling()
        self.drawdowns()
        self.click("view", "study")
        self.capture("study")
        self.field("metric~0~formula").fill("not_valid(close)")
        self.click("help")
        assert "保留未运行的修改" in self.root.locator("dialog").inner_text()
        self.click("guide-go", "ratio")
        assert self.btn("risk-mode", "ratio").get_attribute("aria-pressed") == "true"
        self.click("view", "study")
        assert self.field("metric~0~formula").input_value() == "not_valid(close)"
        self.click("run", expected="函数")
        self.click("reset")
        self.click("tab", "events")
        self.click("horizon", "5")
        self.capture("events")
        self.click("horizon", "20")
        self.field("event-filter").select_option("overlap")
        self.click("page", "1")
        overlap = self.rows("export-events")
        assert len(overlap) > 12 and all(r["观察状态"] == "重叠已排除" for r in overlap)
        assert f"共 {len(overlap)} 条" in self.root.inner_text()
        self.first_touch(overlap)
        self.disposition(overlap)
        self.cohorts()
        self.levels()
        self.click("tab", "scan")
        assert "SAMPLE-3" in self.root.inner_text()
        self.click("paired-run")
        assert "共同达标占比" in self.root.inner_text()
        assert self.btn("paired-export").locator("svg").count() == 1
        assert self.root.locator(".pair-summary").evaluate("(el) => el.scrollWidth <= el.clientWidth + 1")
        self.capture("paired")
        self.field("paired~filter").select_option("all")
        self.ready()
        full_pair = self.rows("paired-export")
        assert len(full_pair) > 24 and len(full_pair) % 2 == 0
        assert len({r["标的"] for r in full_pair}) == 2
        assert len({r["回放标识"] for r in full_pair}) == 2
        for a, b in zip(full_pair[::2], full_pair[1::2]):
            assert (a["账户"], b["账户"]) == ("甲", "乙")
            assert a["交易日"] == b["交易日"] and a["同日判断"] == b["同日判断"]
        self.click("page", "1")
        assert full_pair[24]["交易日"] in self.root.locator(".pair-day").first.inner_text()
        self.click("match-run")
        assert self.root.locator(".match-means").evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        self.capture("matched")
        dates = [r for r in full_pair[::2] if r["同日判断"] in ("仅甲达标", "仅乙达标")]
        summary = self.rows("match-summary")
        assert len(summary) == 10 and {r["分歧日数"] for r in summary} == {str(len(dates))}
        if dates:
            items = self.rows("match-export")
            assert [r["复核日"] for r in items] == [r["交易日"] for r in dates]
            assert [r["达标侧"] for r in items] == [r["同日判断"][1] for r in dates]
            for r in items:
                if r["计入均值"] == "是":
                    diff = float(r["甲含息涨跌%"]) - float(r["乙含息涨跌%"])
                    assert abs(float(r["达标侧差百分点"]) - (diff if r["达标侧"] == "甲" else -diff)) < 1e-7
                else:
                    assert not r["达标侧差百分点"]
            if len(items) > 12:
                self.click("page", "1")
                assert items[12]["复核日"] in self.root.locator(".pair-day").first.inner_text()
        else:
            assert self.btn("match-export").is_disabled()
        self.field("match~sample").select_option("common")
        self.click("match-days", "5")
        self.field("match~outcome").select_option("used")
        n = int(next(r["计入数"] for r in summary if r["样本"] == "五档共同样本" and r["交易日数"] == "5"))
        if n:
            common = self.rows("match-export")
            assert len(common) == n and all(r["样本状态"] == "五档可比" for r in common)
        else:
            assert self.btn("match-export").is_disabled()
        self.field("match~group").select_option("right")
        assert self.field("match~outcome").input_value() == "all"
        assert {r["分歧日数"] for r in self.rows("match-summary")} == {str(sum(r["同日判断"]=="仅乙达标" for r in dates))}
        self.click("match-close")
        assert full_pair[24]["交易日"] in self.root.locator(".pair-day").first.inner_text()
        assert full_pair == self.rows("paired-export")
        self.click("paired-group", "left")
        chosen = [r for r in full_pair if r["同日判断"] == "仅甲达标"]
        if chosen:
            assert [r["交易日"] for r in self.rows("paired-export")] == [r["交易日"] for r in chosen]
        else:
            assert self.btn("paired-export").is_disabled()
        self.capture("paired-ledger")
        self.click("paired-close")
        assert "SAMPLE-3" in self.root.inner_text()
        self.click("paired-run")
        self.click("tab", "editor")
        self.click("tab", "scan")
        assert self.btn("paired-run").is_visible()
        self.click("view", "backtest")
        self.click("tab", "compare")
        self.click("experiment", "models")
        self.click("tab", "sensitivity")
        self.click("experiment", "parameters")
        self.capture("sensitivity")
        self.click("experiment-kind", "cost")
        self.click("experiment", "cost")
        pressure = self.root.locator(".cost-pressure")
        expect(pressure).to_be_visible()
        pressure.evaluate("e=>e.scrollIntoView({block:'start'})")
        self.capture("cost-pressure")
        assert pressure.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        costs = self.rows("export-experiment")
        assert len(costs)==5 and costs[0]["方案"]=="当前方案"
        assert len({r["研究编号"] for r in costs}) == 1
        for row in costs:
            parts = ("价格盈亏差(元)","分红差(元)","佣金影响(元)","滑点影响(元)")
            assert not row["未执行原因"]
            assert sum(round(100*float(row[k])) for k in parts)==round(100*float(row["期末权益差(元)"]))
            assert bool(row["首次份额不同日"]) == (int(row["持仓份额不同天数"])>0)
        self.click("experiment-kind", "phase")
        expect(pressure).to_have_count(0)
        self.click("experiment", "phase")
        self.capital()
        self.timing()
        self.revisions()
        self.click("tab", "ablation")
        self.click("experiment", "ablation")
        self.click("trace-run", "1")
        ledger = self.root.locator(".trace-ledger")
        expect(ledger).to_be_visible()
        self.field("trace~filter").select_option("all")
        expect(ledger.locator(".trace-date")).to_have_count(6)
        items = self.rows("trace-export")
        assert len(items) == 2200 and len(items[0]) <= 50
        for left, right in zip(items[::2], items[1::2]):
            assert (left["账户"], right["账户"]) == ("当前", "停用")
            assert left["交易日"] == right["交易日"] and left["基准权益"] == right["基准权益"]
        ledger.scroll_into_view_if_needed()
        self.capture("rule-trace")
        self.click("page", "1")
        expect(ledger.locator(".trace-date").first).to_contain_text(items[12]["交易日"])
        self.field("trace~filter").select_option("fill")
        changed = [r for r in items if r["成交变化"] == "是"]
        if changed:
            assert [r["交易日"] for r in self.rows("trace-export")] == [r["交易日"] for r in changed]
        else:
            assert self.btn("trace-export").is_disabled()
        self.click("trace-close")
        expect(ledger).to_have_count(0)
        self.windows()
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
        self.click("tab", "segments")
        self.click("period-mode", "cut")
        self.field("period-cut").fill(self.noted)
        self.click("segments")
        self.click("window-open", "segment~0")
        self.field("window-filter").select_option("notes")
        rows = self.rows("export-window")
        assert len(rows) == 2 and rows[0]["个人判断"] == "回避"
        assert "开盘前保存" not in str(rows) and "信号触发后" not in str(rows)
        self.click("window-note", self.noted)
        assert not self.field("note~action").is_enabled()
        assert not self.field("note~confidence").is_editable() and not self.field("note~thesis").is_editable()
        self.field("note~review").fill("从窗口核对后补记")
        self.root.locator("[data-form=note] button[type=submit]").click()
        self.ready()
        assert self.field("window-filter").input_value() == "notes"
        self.click("close")
        self.click("export-dialog")
        report = self.download("export", "report")
        stored = json.loads(report)
        if self.screenshots:
            (self.screenshots / "roundtrip.json").write_bytes(report)
        assert len(stored["notes"]) == 2 and len(stored["result"]["days"]) == 1100
        after = next(n for n in stored["notes"] if n["date"] == self.noted)
        assert after == {**self.original, "review": "从窗口核对后补记"}
        tables = zipfile.ZipFile(io.BytesIO(self.download("export", "tables")))
        assert len(tables.namelist()) >= 6 and tables.testzip() is None
        csv = zipfile.ZipFile(io.BytesIO(self.download("export", "sources")))
        assert csv.testzip() is None
        self.click("close")
        self.click("tab", "freeze")
        frozen = self.download("freeze")
        self.upload("open-freeze", frozen)
        self.root.get_by_text("续验结果", exact=True).wait_for()
        self.root.get_by_text("续验盈亏从哪里来", exact=True).wait_for()
        self.ready()
        continued = self.rows("carry-csv")
        assert continued and continued[0]["日期"] > json.loads(frozen)["cutoff"]
        assert continued[-1]["日期"] == continued[-1]["续验截止日"]
        assert all(r["冻结编号"] == json.loads(frozen)["id"] for r in continued)
        cents = lambda n: round(float(n) * 100)
        assert sum(cents(r["当日盈亏(元)"]) for r in continued) == (
            cents(continued[-1]["收盘权益(元)"]) - cents(continued[0]["冻结收盘权益(元)"]))
        dates = self.root.locator(".carry-lots [data-act=carry-day]")
        if dates.count():
            day = dates.first.inner_text()
            dates.first.click()
            self.root.locator("dialog[open]").get_by_text(day + " · 续验依据", exact=True).wait_for()
            self.click("close")
            assert dates.first.inner_text() == day
        self.click("window-open", "extension")
        assert "连续账户" in self.root.locator("dialog").inner_text()
        self.click("close")
        self.click("data")
        self.click("data-tab", "json")
        invalid = json.loads(self.window_report)
        invalid["analysis"]["stress"]["cost"] += 1
        self.upload("pick-report", json.dumps(invalid).encode())
        self.root.locator("[data-modal-error]:visible").wait_for()
        self.ready("复算不一致")
        assert not self.btn("accept").count()
        self.upload("pick-report", self.window_report)
        self.btn("accept").wait_for()
        self.ready()
        self.click("accept")
        self.click("window-open", "restored")
        assert "费用 ×2" in self.root.locator("dialog").inner_text()
        self.click("close")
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
    lab.click("view", "review")
    lab.click("toggle-blind")
    lab.click("note")
    lab.field("note~thesis").fill("账号甲原判断")
    lab.root.locator("[data-form=note] button[type=submit]").click()
    lab.ready()
    lab.click("toggle-blind")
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
    assert "账号甲原判断" not in lab.root.inner_text()
    lab.click("export-dialog")
    assert json.loads(lab.download("export", "report"))["notes"] == []
    lab.click("close")
    lab.click("view", "review")
    lab.click("note")
    lab.field("note~thesis").fill("账号乙事后笔记")
    lab.root.locator("[data-form=note] button[type=submit]").click()
    lab.ready()
    state.update(user=11)
    with page.expect_navigation():
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    lab.ready()
    lab.click("export-dialog")
    own = json.loads(lab.download("export", "report"))["notes"]
    assert len(own) == 1 and own[0]["thesis"] == "账号甲原判断" and own[0]["mode"] == "blind"
    lab.click("close")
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
            try:
                Lab(page, state, args.screenshots).workshop()
                if i == 0:
                    Lab(page, state, args.screenshots).allocation()
            finally:
                page.close()
            for method, route in state["seen"][seen:]:
                assert method == "GET" and (not route.startswith("/api/") or route == ME), (method, route)
            print(width, "ETF workshop, trials, exports and replay OK", flush=True)
            seen = len(state["seen"])
            page = test_page(browser, base, state, width)
            page.goto(url)
            lab = Lab(page, state, args.screenshots)
            try:
                lab.sections()
                if i == 0 and not args.quick:
                    with TemporaryDirectory() as temp:
                        lab.temp = Path(temp)
                        lab.files()
                # One URL per UI module within one navigation. Engine modules also run in the worker.
                if not args.offline:
                    ui = [path for _, path in state["seen"][seen:] if path.startswith("/assets/signal-lab/ui/")]
                    assert ui and len(ui) == len(set(ui)), ui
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
