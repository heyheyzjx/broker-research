"""Exercise the admin-only ETF view on the existing synthetic preview."""
import csv
import os
from pathlib import Path
from shutil import which

from playwright.sync_api import sync_playwright, expect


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

    def downloaded(key):
        with page.expect_download() as info:
            act("etf-export", key).click()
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
    search = board.locator("[data-etf-query]")
    search.fill("sample-3")
    expect(board.locator("[data-etf-count]")).to_have_text("1")
    expect(board.locator("[data-etf-outside]")).to_be_visible()
    act("etf-choose", "SAMPLE-3").click()
    expect(board.locator(".etf-right")).to_contain_text("SAMPLE-3")
    expect(board.locator("[data-etf-outside]")).to_be_hidden()
    pool = downloaded("pool")
    assert len(pool) == 3 and pool[0]["样本性质"] == "合成示例"
    assert pool[0]["筛选后胜率%"] == ""
    search.fill("absent")
    expect(board.locator("[data-etf-empty]")).to_be_visible()
    search.fill("")
    board.locator("[data-etf-state]").select_option("hold")
    expect(board.locator("[data-etf-count]")).to_have_text("1")
    act("etf-choose", "SAMPLE-1").click()
    expect(board.locator(".etf-right")).to_contain_text("SAMPLE-1")
    act("etf-pane", "compare").click()
    expect(board.locator(".etf-right")).to_contain_text("暂无平仓")
    expect(board.locator(".etf-plot path").last).to_be_visible()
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
    assert not errors and not outside, (errors, outside)


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=which("chromium"))
        exercise(browser.new_page(), "http://127.0.0.1:" + os.environ["DEMO_PORT"])
        browser.close()
