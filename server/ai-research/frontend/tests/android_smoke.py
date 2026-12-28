"""Use local browser fixtures to verify Android-only filtering, downloads and navigation."""
from csv import reader
from pathlib import Path
import os
from shutil import which
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright


def matrix(route):
    response = route.fetch()
    data = response.json()
    rows = {}
    for app in ("demo-0", "demo-1"):
        rows[app] = dict(store="xiaomi", state="covered", evidence_source="android_release",
                         version="2.3", published_at="2025-12-05", feature="按指定融资合约还款",
                         evidence="两融支持指定合约还款", url="https://example.invalid/change/"+app)
    data["android_cells"]={"margin_repay":rows}
    route.fulfill(response=response, json=data)


def check(page, temp, width):
    errors=[]
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/features/matrix?*", matrix)
    page.set_default_timeout(6500)
    root="http://127.0.0.1:" + os.getenv("DEMO_PORT","3000")
    page.goto(root+"/broker-terminal.html?tab=matrix&margin=1&store=xiaomi&featureKey=margin_repay")
    page.wait_for_selector('.matrix-table [data-feature=margin_repay]')
    assert page.is_checked("#matrix-android")
    assert page.locator(".matrix-table thead .app-heading").count()==2
    assert page.locator(".matrix-table tbody th").count()==1
    panel = page.locator("#matrix-content")
    assert "小米应用商店" in panel.inner_text()
    assert "公众号" not in panel.inner_text()
    assert "Apple App Store" not in panel.inner_text()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    with page.expect_download() as download:
        page.click("#matrix-export")
    name=Path(temp)/f"matrix-{width}.csv"
    download.value.save_as(name)
    with name.open(encoding="utf-8-sig", newline="") as f:
        rows=list(reader(f))
    assert len(rows)==4 and all("小米应用商店" in s for s in rows[-1][1:])
    page.click("#matrix-compare")
    page.wait_for_selector(".compare-table [data-feature=margin_repay]")
    assert page.is_checked("#compare-android") and "store=xiaomi" in page.url
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    with page.expect_download() as download:
        page.click("#compare-export")
    name=Path(temp)/f"compare-{width}.csv"
    download.value.save_as(name)
    text=name.read_text(encoding="utf-8-sig")
    assert "两融支持指定合约还款" in text and "小米应用商店" in text and "Apple App Store" not in text
    page.reload()
    page.wait_for_selector('.compare-table [data-feature=margin_repay]')
    assert page.is_checked("#compare-android")
    page.uncheck("#compare-android")
    assert "store=xiaomi" not in page.url
    page.check("#compare-android")
    page.locator(".compare-table .term-cell").first.click()
    page.wait_for_function('location.search.includes("tab=versions")')
    assert page.input_value("#version-store") == "xiaomi"
    assert page.input_value("#version-feature") == "margin_repay"
    assert page.input_value("#version-search") == "v2.3"
    assert not errors, errors


if __name__=="__main__":
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=which("chromium"),args=["--no-sandbox"])
        for width in (1440,390):
            page=browser.new_page(viewport=dict(width=width,height=920))
            check(page,tmp,width)
            page.close()
        browser.close()
        print("Android release views passed")
