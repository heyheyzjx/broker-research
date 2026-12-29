"""合成行情验证复盘与组合回测下载。"""
import json
import sys
from pathlib import Path
from shutil import which
from unittest.mock import patch
from urllib.parse import urlsplit

import pandas as pd
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root.parent / "backend"))
from app.routers import signals

days = pd.bdate_range("2026-01-05", periods=30).date
prices = pd.Series(range(100, 130), index=days)
indicator = pd.Series([10] + [80] * 29, index=days)


def serve(route):
    url = urlsplit(route.request.url)
    if url.hostname != "localhost":
        return route.abort()
    if url.path == "/api/auth/me":
        return route.fulfill(json={"user": {"id": 1, "is_admin": True, "username": "demo"}, "menus": []})
    if url.path == "/api/invest/brief":
        return route.fulfill(json={"date": "2026-01-05", "source_dates": {"情绪": "2026-01-05"},
                                   "market_strip": [], "signal_changes": [], "industry": {}})
    if url.path == "/api/signals/backtest/options":
        return route.fulfill(json={"indicators": [{"key": "fear_greed", "name": "恐贪指数"}]})
    if url.path == "/api/signals/backtest/combo":
        with patch.object(signals.ind, "industry_codes", return_value=[]), \
                patch.object(signals.ind, "get_series", return_value=indicator), \
                patch.object(signals, "_target_prices", return_value=(prices, "沪深300")):
            return route.fulfill(json=signals.signals_backtest_combo(route.request.post_data_json))
    if url.path.startswith("/api/"):
        return route.fulfill(status=404, json={"detail": "未提供其他模拟数据"})
    file = root / url.path.lstrip("/")
    if file.is_file() and root in file.resolve().parents:
        return route.fulfill(path=str(file))
    route.abort()


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=which("chromium"))
    page = browser.new_page()
    page.set_default_timeout(5000)
    page.route("**/*", serve)
    page.goto("http://localhost/briefdesk.html")
    page.fill("#review", "观察记录")
    with page.expect_download() as download:
        page.click("#save-review")
    assert json.loads(download.value.path().read_text())["note"] == "观察记录"
    page.goto("http://localhost/signals.html")
    page.wait_for_selector("#cond-list .cond-ind")
    for execution, entry in [("next_close", "2026-01-06"), ("same_close", "2026-01-05")]:
        assert page.input_value("#cb-execution") == execution
        page.click("#cb-run")
        with page.expect_download() as download:
            page.click("#cb-save")
        result = json.loads(download.value.path().read_text())["result"]
        assert result["execution"] == execution
        assert result["signals"][0]["entry_date"] == entry
        page.select_option("#cb-execution", "same_close")
    browser.close()
    print("投资复盘快照与组合回测下载通过")
