"""Read the actual workbench DTO from a local database and exercise the dated comparison."""
from datetime import date
import json
import os
from pathlib import Path
from shutil import which
import sys
from unittest.mock import patch

from playwright.sync_api import sync_playwright, expect
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parent / "backend"))
from app.models import Base, LowfreqDaily, MarketDaily, LowfreqFundDaily
from app.workbench import invest_brief


def fixture():
    engine = create_engine("sqlite://")
    try:
        Base.metadata.create_all(engine)
        with Session(engine) as db, patch("app.workbench._cn_today", return_value=date(2026, 1, 12)):
            for day, anchor, gap, side in [(8, 12.18, 0, "上涨"), (9, 15, 50.15, "下跌")]:
                db.add(LowfreqDaily(date=date(2026, 1, day), anchor_dev=anchor, fund_3y_ann=0,
                                    equity_bond_gap=gap, zz500_seg_dir=side, zz500_seg_days=7,
                                    zz500_seg_amp=18.2 if side == "上涨" else -10.8, zz500_seg_pct=94))
            db.add(MarketDaily(date=date(2026, 1, 8), index_close=100))
            db.add(LowfreqFundDaily(date=date(2026, 1, 9), code="930950", close=100))
            db.commit()
            return invest_brief(db)
    finally:
        engine.dispose()


def exercise(page, base):
    data = fixture()
    low = data["low_frequency"]
    errors, calls = [], []
    page.set_default_timeout(9000)
    page.on("pageerror", lambda err: errors.append(str(err)))

    def respond(route):
        req = route.request
        if req.method != "GET" or not req.url.startswith(base + "/"):
            errors.append("unexpected request")
            return route.abort()
        if req.url == base + "/api/invest/brief":
            calls.append(req.url)
            return route.fulfill(json=data)
        return route.continue_()

    page.route("**/*", respond)
    name, = (p.name for p in ROOT.glob("*.html") if 'id="market-strip"' in p.read_text(encoding="utf8"))
    page.goto(base + "/" + name)
    box = page.locator("#low-check")
    detail = page.locator("#lf-detail")
    expect(box).to_contain_text("3 项分区变化")
    expect(box).to_contain_text("距查看日 3 个自然日")
    expect(detail).to_contain_text("暂停加仓区")
    expect(detail).to_contain_text("较上期 +2.82 个百分点")
    expect(detail).to_contain_text("早于本期汇总日")
    expect(box.locator('a[href="/signals.html#etf"]')).to_be_visible()
    expect(page.locator(".strip-item")).to_have_count(4)
    for width in (1600, 1280, 1081, 980, 768, 390, 320):
        page.set_viewport_size({"width": width, "height": 900})
        for index, text in enumerate(("±20%", "0.00%", "股债收益差", "波段换向")):
            button = box.locator("[data-check]").nth(index)
            button.click()
            expect(button).to_have_attribute("aria-pressed", "true")
            expect(detail).to_contain_text(text)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
            assert detail.evaluate("e=>e.scrollWidth<=e.clientWidth+1"), (width, index)
    expect(detail).to_contain_text("幅度分位 94.0%")
    assert len(calls) == 1
    page.locator('a[href="#review"]').click()
    page.fill("#review", "仅下载")
    with page.expect_download() as download:
        page.click("#save-review")
    saved = json.loads(download.value.path().read_text(encoding="utf8"))
    assert saved["snapshot"] == data and saved["note"] == "仅下载"
    assert len(calls) == 1
    low["previous"] = None
    low["current"]["readings"]["anchor_dev"]["label"] = "<img src=x onerror=alert(1)>"
    page.reload()
    expect(box).to_contain_text("缺少可比数据")
    expect(detail).to_contain_text("暂不能比较")
    expect(detail).to_contain_text("暂无早一期")
    expect(detail.locator("img")).to_have_count(0)
    low["current"]["date"] = data["source_dates"]["低频"] = "2026-01-13"
    page.reload()
    expect(box).to_contain_text("暂不判读")
    expect(detail).to_have_count(0)
    data.pop("low_frequency")
    page.reload()
    expect(box).to_contain_text("暂无低频汇总")
    expect(page.locator("#save-review")).to_be_enabled()
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=which("chromium"))
        try:
            exercise(browser.new_page(), "http://127.0.0.1:" + os.environ["DEMO_PORT"])
        finally:
            browser.close()
