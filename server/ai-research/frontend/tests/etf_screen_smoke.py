"""Exercise the admin-only ETF view on the existing synthetic preview."""
import csv
import json
import os
from datetime import date, timedelta
from pathlib import Path
from shutil import which

from playwright.sync_api import sync_playwright, expect


def append_session(page, lab, act):
    """Append a session on the pooled screen, keeping the previous snapshot available."""
    act("etf-portfolio").click()
    with page.expect_download() as checkpoint:
        act("etf-pool-save").click()
    original = json.loads(checkpoint.value.path().read_bytes())
    last = original["request"]["end"]
    future = (date.fromisoformat(last) + timedelta(days=1)).isoformat()
    act("data").click()
    act("data-tab", "append").click()
    form = lab.locator('form[data-form="append"]')
    values = "code,date,open,high,low,close,volume,status\n" + "".join(
        f"{symbol},{future},3,3,3,3,1200,normal\n" for symbol in original["codes"])

    def pick(name, csv_text):
        form.locator(f'[name="{name}"]').set_input_files(
            {"name": f"{name}.csv", "mimeType": "text/csv", "buffer": csv_text.encode()})

    pick("calendar", "date\n" + last + "\n")
    pick("bars", values)
    form.locator('[name="confirmed"]').check()
    form.get_by_text("核对新增数据").click()
    expect(lab.locator("[data-modal-error]")).to_contain_text("新增日历只能包含")
    pick("calendar", "date\n" + future + "\n")
    form.get_by_text("核对新增数据").click()
    dialog = lab.locator("dialog[open]")
    expect(dialog).to_contain_text("新增 1 个交易日")
    expect(dialog).to_contain_text("3 条日线")
    for size in (320, 390, 1280):
        page.set_viewport_size({"width": size, "height": 900})
        assert dialog.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), size
    with page.expect_download() as pack:
        act("export", "report").click()
    old = json.loads(pack.value.path().read_bytes())
    assert old["data"]["calendar"][-1] == last
    act("accept").click()
    expect(dialog).to_have_count(0)
    expect(lab.locator(".etf-book")).to_be_visible()
    with page.expect_download() as updated:
        act("etf-pool-save").click()
    new = json.loads(updated.value.path().read_bytes())
    assert new["request"] == {**original["request"], "end": future}
    assert new["rule"] == original["rule"] and new["simulated"]
    with page.expect_file_chooser() as choose:
        act("etf-pool-open").click()
    choose.value.set_files({"name": "before.json", "mimeType": "application/json",
                            "buffer": json.dumps(original).encode()})
    expect(lab.locator("[data-pool-follow]")).to_contain_text("新增 1 个交易日")


def exercise(page, base):
    errors, outside = [], []
    page.set_default_timeout(12000)
    page.on("pageerror", lambda error: errors.append(str(error)))

    def local_only(route):
        if route.request.url.startswith(base + "/") and route.request.method == "GET":
            route.continue_()
        else:
            outside.append(route.request.resource_type)
            route.abort()

    page.route("**/*", local_only)
    page.goto(base + "/signals.html#etf")
    lab = page.locator("#investment-lab")
    board = lab.locator(".etf-board")

    def act(key, value=None):
        return lab.locator(f'[data-act="{key}"]' + (f'[data-arg="{value}"]' if value is not None else ""))

    def downloaded(key, action="etf-export"):
        with page.expect_download() as info:
            act(action, key).click()
        with Path(info.value.path()).open(encoding="utf-8-sig", newline="") as fh:
            return list(csv.DictReader(fh))

    expect(board).to_be_visible()
    page.keyboard.press("Control+k")
    page.locator(".jump-head input").fill("ETF 筛选")
    expect(page.locator("#jump-results a")).to_have_attribute("href", "/signals.html#etf")
    page.keyboard.press("Escape")
    expect(board.locator("[data-etf-item]")).to_have_count(3)
    expect(board.locator(".etf-checks li")).to_have_count(6)
    expect(board.locator(".etf-right")).to_contain_text("SAMPLE-1")
    edge = board.locator("details.etf-edge")
    edge.locator("summary").click()
    checklist = board.locator(".etf-checks").inner_text()
    result = edge.locator("output")
    original = result.inner_text()
    field = edge.get_by_label("假设下一笔扣费后净盈亏（元）")
    field.fill("1e3")
    expect(result).to_contain_text("最多两位小数")
    field.fill("-1000000.01")
    expect(result).to_contain_text("剔除最大盈利后")
    assert original != result.inner_text()
    field.fill("0")
    assert result.inner_text() == original and board.locator(".etf-checks").inner_text() == checklist
    initial_size = page.viewport_size
    for width in (360, 1280):
        page.set_viewport_size({"width": width, "height": 840})
        assert edge.evaluate("n => n.scrollWidth <= n.clientWidth + 1")
    page.set_viewport_size(initial_size)
    edge.locator("summary").click()
    close = board.locator("details.etf-close")
    close.locator("summary").click()
    expect(close).to_contain_text("2025-04-08")
    expect(close).to_contain_text("2025-04-09")
    changes = downloaded("changes")
    assert len(changes) == 3 and all(x["上日"] == "2025-04-08" for x in changes)
    close.locator("summary").click()
    selector = board.locator("[data-etf-state]")
    selector.select_option("changed")
    expect(board.locator("[data-etf-count]")).to_have_text(str(sum(row["较上日有变化"] == "是" for row in changes)))
    selector.select_option("")
    search = board.locator("[data-etf-query]")
    search.fill("sample-3")
    expect(board.locator("[data-etf-count]")).to_have_text("1")
    expect(board.locator("[data-etf-outside]")).to_be_visible()
    act("etf-choose", "SAMPLE-3").click()
    expect(board.locator(".etf-right")).to_contain_text("SAMPLE-3")
    expect(close.locator("summary")).to_be_visible()
    expect(board.locator("[data-etf-outside]")).to_be_hidden()
    pool = downloaded("pool")
    assert len(pool) == 3 and pool[0]["样本性质"] == "合成示例"
    assert pool[0]["筛选后胜率%"] == ""
    search.fill("absent")
    expect(board.locator("[data-etf-empty]")).to_be_visible()
    act("etf-portfolio").click()
    book = lab.locator(".etf-book")
    expect(book).to_contain_text("同期可比 3 / 3")
    expect(book).to_contain_text("合成示例")
    expect(book).to_contain_text("仓位已占用")
    expect(book).to_contain_text("暂无平仓样本")
    expect(search).to_have_count(0)
    days = downloaded("days", "etf-book-export")
    assert len(days) > 1000 and days[-1]["持仓代码"] == "SAMPLE-1"
    assert {r["原筛选标识"] for r in days} == {pool[0]["筛选标识"]}
    assert len(downloaded("orders", "etf-book-export")) == 1
    assert downloaded("trades", "etf-book-export") == []
    for key in ("ties", "trades", "income", "days"):
        act("etf-ledger", key).click()
        expect(act("etf-ledger", key)).to_have_attribute("aria-pressed", "true")
    expect(book.locator(".book-table tbody tr")).to_have_count(12)
    act("page", "1").click()
    expect(book.locator(".book-table tbody tr").first).to_contain_text(days[-13]["日期"])
    book.locator(".book-curve summary").click()
    expect(book.locator(".etf-chart")).to_be_visible()
    for width in [320, 390, 768, 900, 1280, 1600]:
        page.set_viewport_size({"width": width, "height": 880})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        assert book.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), width
    act("etf-individual").click()
    expect(search).to_have_value("absent")
    expect(board.locator(".etf-right")).to_contain_text("SAMPLE-3")
    search.fill("")
    board.locator("[data-etf-state]").select_option("hold")
    expect(board.locator("[data-etf-count]")).to_have_text("1")
    act("etf-choose", "SAMPLE-1").click()
    expect(board.locator(".etf-right")).to_contain_text("SAMPLE-1")
    act("etf-pane", "compare").click()
    expect(board.locator(".etf-right")).to_contain_text("暂无平仓")
    expect(board.locator(".etf-plot path").last).to_be_visible()
    check = board.locator("details.etf-neighbors")
    expect(check).to_have_count(0)
    act("etf-neighbors").click()
    expect(check.locator("tbody tr")).to_have_count(11)
    expect(check.locator("summary")).to_be_focused()
    expect(check).to_contain_text("1 种改变截止日状态")
    one_exit = check.locator("tbody tr").nth(1)
    expect(one_exit.locator("td").nth(2)).to_have_text("2 / 1")
    expect(one_exit.locator("small")).to_have_text("20.7–100.0%")
    trials = downloaded("neighbors")
    assert len(trials) == 11 and {r["筛选标识"] for r in trials} == {pool[0]["筛选标识"]}
    assert trials[0]["扣费后胜率%"] == "" and trials[0]["截止日状态"] == "模拟持仓"
    assert trials[2]["新值"] == "13" and trials[2]["截止日状态"] == "继续观察"
    assert trials[2]["首次分歧"] == "2025-04-03"
    costs = board.locator("details.etf-costs")
    expect(costs).to_have_count(0)
    act("etf-costs").click()
    expect(costs.locator("summary")).to_be_focused()
    expect(costs).to_contain_text("滑点 +1 档")
    expect(costs.locator("tbody tr").first).to_contain_text("暂无平仓")
    expect(check.locator("tbody tr")).to_have_count(11)
    charged = downloaded("costs")
    assert len(charged) == 7 and {r["筛选标识"] for r in charged} == {pool[0]["筛选标识"]}
    assert charged[0]["扣费后胜率%"] == "" and charged[0]["平仓笔数"] == "0"
    assert charged[0]["期末权益差(元)"] == "0" and charged[0]["截止日状态"] == "模拟持仓"
    assert int(charged[1]["单边滑点(档)"]) == int(charged[0]["单边滑点(档)"]) + 1
    years = board.locator("details.etf-years")
    expect(years).to_have_count(0)
    act("etf-years").click()
    expect(years.locator("summary")).to_be_focused()
    expect(years).to_contain_text("筛选后还没有平仓")
    expect(years).not_to_contain_text("<span")
    expect(years.locator("tr.is-marked")).to_have_count(0)
    annual = downloaded("years")
    assert {r["账户"] for r in annual} == {"原策略", "筛选后"}
    assert {r["筛选标识"] for r in annual} == {pool[0]["筛选标识"]}
    assert all(r["扣费后胜率%"] == "" for r in annual if r["账户"] == "筛选后")
    assert sum(int(r["开仓次数"]) for r in annual if r["账户"] == "筛选后") == 1
    expect(years.locator("tbody tr")).to_have_count(len(annual))
    for width in [320, 390, 1280, 1600]:
        page.set_viewport_size({"width": width, "height": 880})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        assert check.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), width
        assert costs.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), width
        for box in (check, costs, years):
            wrap = box.locator(".etf-trials")
            assert wrap.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), width
            assert wrap.locator(".trial-label").first.is_visible() == (wrap.evaluate("e=>e.clientWidth") <= 600)
            if width >= 1280:
                expect(wrap.locator(".trial-label").first).to_be_hidden()
        assert check.locator("tbody th span").evaluate_all(
            "items=>items.every(e=>e.offsetHeight < 1.5 * parseFloat(getComputedStyle(e).lineHeight))"
        )
    review = board.locator("details.etf-entry-review")
    review.locator("summary").click()
    expect(review.locator("tbody tr")).to_have_count(4)
    expect(review).to_contain_text("样本不足")
    expect(review).to_contain_text("暂时没有达到最少平仓笔数后仍未通过筛选的样本")
    reviewed = downloaded("entries")
    assert len(reviewed) == 12 and all(r["标的"] == "SAMPLE-1" and r["信号日判断"] == "样本不足" for r in reviewed)
    assert len({r["原策略买入信号日"] for r in reviewed}) == len(reviewed)
    assert all(r["原策略买入信号日"] < r["原策略买入日"] < r["原策略卖出日"] for r in reviewed)
    act("etf-pane", "log").click()
    expect(board.locator(".etf-log tbody tr")).to_have_count(10)
    act("page", "1").click()
    act("etf-log", "passed").click()
    expect(board.locator(".etf-log tbody tr")).to_have_count(1)
    entries = downloaded("log")
    assert len(entries) == int(pool[0]["入场判断次数"])
    assert sum(r["入场判断"] == "通过" for r in entries) == 1
    assert {r["筛选标识"] for r in entries} == {pool[0]["筛选标识"]}
    act("etf-settings").click()
    form = lab.locator('[data-form="etf-settings"]')
    field = form.locator('input[name="minimum"]')
    field.fill("0")
    assert not field.evaluate("i=>i.checkValidity()")
    act("etf-defaults").click()
    expect(field).to_have_value("12")
    field.fill("8")
    form.locator('[type="submit"]').click()
    expect(form).to_have_count(0)
    changed = downloaded("pool")
    assert changed[0]["筛选标识"] != pool[0]["筛选标识"] and changed[0]["最少平仓笔数"] == "8"
    cutoff = lab.locator('[data-input="until"]')
    cutoff.fill("2024-12-31")
    expect(board).to_have_count(0)
    expect(act("etf-export", "pool")).to_have_count(0)
    act("reset").click()
    expect(board).to_be_visible()
    cutoff.fill("2024-12-31")
    act("run").first.click()
    expect(board).to_contain_text("2024-12-31")
    act("etf-choose", "SAMPLE-2").click()
    expect(board.locator(".etf-right")).to_contain_text("SAMPLE-2")
    act("etf-pane", "forward").click()
    with page.expect_download() as saved:
        act("etf-save").click()
    checkpoint = json.loads(Path(saved.value.path()).read_bytes())
    assert checkpoint["request"]["code"] == "SAMPLE-2" and checkpoint["cutoff"] == "2024-12-31"
    assert checkpoint["rule"]["minimum"] == 8 and checkpoint["simulated"] is True
    act("etf-portfolio").click()
    with page.expect_download() as frozen:
        act("etf-pool-save").click()
    fixed = json.loads(Path(frozen.value.path()).read_bytes())
    assert fixed["codes"] == ["SAMPLE-1", "SAMPLE-2", "SAMPLE-3"]
    assert fixed["request"]["end"] == "2024-12-31" and fixed["simulated"]
    act("etf-individual").click()

    def load_checkpoint(data, action="etf-open"):
        with page.expect_file_chooser() as chooser:
            act(action).click()
        chooser.value.set_files({"name": "frozen.json", "mimeType": "application/json",
                                 "buffer": json.dumps(data).encode()})

    load_checkpoint(checkpoint)
    error = lab.locator("[data-error]")
    expect(error).to_contain_text("冻结日之后")
    error.locator("button").click()
    cutoff.fill("2025-04-09")
    act("run").first.click()
    expect(board).to_contain_text("2025-04-09")
    act("etf-pane", "forward").click()
    load_checkpoint(checkpoint)
    expect(error).to_contain_text("选择冻结标的")
    error.locator("button").click()
    act("etf-choose", "SAMPLE-2").click()
    load_checkpoint(checkpoint)
    expect(board.locator("[data-etf-follow]")).to_contain_text("冻结于 2024-12-31")
    with page.expect_download() as checked:
        act("etf-report").click()
    report = json.loads(Path(checked.value.path()).read_bytes())
    assert report["checkpoint"] == checkpoint and report["end"] == "2025-04-09"
    for account in ("base", "filtered"):
        assert report[account]["window"]["opening"] == checkpoint[account]["equity"]
        assert all(row["signal"] > checkpoint["cutoff"] for row in report[account]["closed"])
    act("etf-portfolio").click()
    load_checkpoint(fixed, "etf-pool-open")
    expect(book.locator("[data-pool-follow]")).to_contain_text("冻结于 2024-12-31")
    with page.expect_download() as continued:
        act("etf-pool-report").click()
    out = json.loads(Path(continued.value.path()).read_bytes())
    assert out["checkpoint"] == fixed and out["end"] == "2025-04-09"
    for account in ("primary", "reverse"):
        assert out[account]["window"]["opening"] == fixed[account]["equity"]
        assert all(row["signal"] > fixed["request"]["end"] for row in out[account]["closed"])
    for width in (320, 390, 820, 1280):
        page.set_viewport_size({"width": width, "height": 840})
        assert book.locator(".book-follow").evaluate("e=>e.scrollWidth<=e.clientWidth+1"), width
    load_checkpoint(checkpoint, "etf-pool-open")
    expect(error).to_be_visible()
    expect(act("etf-pool-report")).to_have_count(0)
    error.locator("button").click()
    act("etf-individual").click()
    expect(board.locator("[data-etf-follow]")).to_be_visible()
    for width in (320, 390, 820, 1280):
        page.set_viewport_size({"width": width, "height": 840})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        assert board.locator(".etf-right").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
    load_checkpoint(dict(checkpoint, id="changed"))
    expect(error).to_contain_text("不完整")
    expect(act("etf-report")).to_have_count(0)
    error.locator("button").click()
    load_checkpoint(checkpoint)
    expect(act("etf-report")).to_be_visible()
    act("etf-choose", "SAMPLE-3").click()
    expect(act("etf-report")).to_have_count(0)
    act("etf-choose", "SAMPLE-2").click()
    act("etf-pane", "proof").click()
    act("etf-review").first.click()
    expect(lab.locator('[data-input="code"]')).to_have_value("SAMPLE-2")
    assert page.url.endswith("#research")
    act("toggle-blind").click()
    expect(act("view", "screen")).to_be_disabled()
    expect(act("etf-export")).to_have_count(0)
    act("toggle-blind").click()
    act("view", "screen").click()
    expect(board).to_be_visible()
    assert page.url.endswith("#etf")
    for width in [320, 390, 540, 780, 1024, 1220, 1350, 1600]:
        page.set_viewport_size({"width": width, "height": 840})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        for el in [lab.locator(".lab-nav"), board, board.locator(".etf-right")]:
            assert el.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), (width, el)
    append_session(page, lab, act)
    assert not errors and not outside, (errors, outside)


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=which("chromium"))
        exercise(browser.new_page(), "http://127.0.0.1:" + os.environ["DEMO_PORT"])
        browser.close()
