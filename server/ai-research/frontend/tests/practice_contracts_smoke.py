"""Local synthetic data only. Check the separate permission and lazy contract cross-check."""
from csv import DictReader
from pathlib import Path
from shutil import which
from urllib.parse import parse_qs, urlencode, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
LIBRARY = "/api/broker/margin-contracts/library"
BROKERS = ["示例甲证券", "示例乙证券", "示例丙证券"]
PAGE = "http://localhost/broker-research.html?" + urlencode(dict(
    workspace="practices", scene="extension", brokers=",".join(BROKERS)))
DOC = "7" * 32
KEY = "e" * 64


def check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 870}, accept_downloads=True)
    page.set_default_timeout(6500)
    errors, reads, modules = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    grants = ["feed"]
    state = "denied"
    practices = dict(asOf="2025-08-13", sources={"news":"ok", "app":"restricted"},
                     brokers=BROKERS, records=[], scenes=[
                         dict(key="extension", name="合约展期", question="如何申请？", checks=["申请条件"]),
                         dict(key="repay", name="还款还券", question="如何偿还？", checks=["还款顺序"])])
    doc = dict(broker=BROKERS[0], legal=BROKERS[0] + "有限责任公司",
               state="indexed", count=3, fileType="pdf", pages=5, id=DOC, kind="contract", retained=True,
               title="示例证券协议", published="2024-11-12", outline={"marks":[dict(page=3, ordinal=2)]})
    lib = dict(checked="2025-08-12", searchKey=KEY, documents=[
        doc, dict(doc, id="8"*32, broker=BROKERS[1], legal="其他丙证券有限公司")])

    def serve(route):
        url = urlsplit(route.request.url)
        if url.hostname != "localhost":
            return route.abort()
        assert route.request.method == "GET"
        if url.path == "/api/auth/me":
            menus = [dict(code="broker-" + k, path="/broker-" + k + ".html") for k in grants]
            return route.fulfill(json=dict(user=dict(username="demo", display_name="示例用户", is_admin=False), menus=menus))
        if url.path == "/api/broker/practices":
            return route.fulfill(json=practices)
        if url.path == LIBRARY:
            reads.append(url.query)
            if state == "denied":
                return route.fulfill(status=403, json={"detail":"denied"})
            if not url.query:
                if state == "empty":
                    return route.fulfill(json=dict(checked=lib["checked"], documents=[]))
                return route.fulfill(json=lib)
            if state == "broad":
                return route.fulfill(status=422, json={"detail":"narrow the search"})
            topic = parse_qs(url.query)["subject"][0]
            word = "展期" if topic == "展期续期" else "还款"
            hits = [dict(id=DOC, ordinal=num, label=f"第{num}条", firstPage=num, lastPage=num+1,
                         snippet=f"={word} <svg onload=alert(1)>{num}") for num in [2, 1]] if word == "展期" else []
            return route.fulfill(json=dict(searchKey=KEY if state == "ok" else "f"*64,
                                           subject=topic, words=[word], query=None, matches=hits))
        if url.path in ["/assets/practice-contracts.js", "/assets/contract-search.js"]:
            modules.append(url.path)
        file = ROOT / url.path.lstrip("/")
        if file.is_file() and ROOT in file.resolve().parents:
            return route.fulfill(path=str(file))
        route.abort()

    page.route("**/*", serve)
    toggle = page.get_by_role("button", name="核对合同", exact=True)
    box = page.locator(".pc-contract-check")
    status = box.get_by_role("status")
    button = box.get_by_role("button", name="导出合同核对")
    page.goto(PAGE)
    expect(page.locator(".pc-pick")).to_contain_text("已选 3")
    expect(toggle).to_have_count(0)
    assert not reads and not modules
    grants.append("margin")
    page.reload()
    expect(toggle).to_be_visible()
    assert not reads and not modules
    table = page.locator(".pc-table-area")
    original = table.inner_text()
    toggle.click()
    expect(status).to_contain_text("没有合同库访问权限")
    expect(button).to_be_disabled()
    assert len(modules) == 2
    state = "empty"
    n = len(reads)
    page.get_by_role("button", name="收起合同").click()
    toggle.click()
    expect(status).to_contain_text("尚无可查存档")
    assert reads[n:] == [""]
    expect(button).to_be_disabled()
    state = "broad"
    page.get_by_role("button", name="收起合同").click()
    toggle.click()
    expect(status).to_contain_text("结果过多")
    expect(button).to_be_disabled()
    state = "stale"
    page.get_by_role("button", name="收起合同").click()
    toggle.click()
    expect(status).to_contain_text("版本已更新")
    expect(button).to_be_disabled()
    state = "ok"
    box.get_by_role("button", name="重新核对").click()
    expect(button).to_be_enabled()
    cards = box.locator("article")
    expect(cards).to_have_count(3)
    expect(cards.nth(1)).to_contain_text("归属待核对")
    expect(cards.nth(2)).to_contain_text("未找到同名机构")
    expect(cards.nth(0)).to_contain_text("旧存档")
    assert "其他丙" not in box.inner_text()
    expect(box.locator("li")).to_have_count(1)
    box.get_by_text("继续查看", exact=False).click()
    expect(box.locator("li")).to_have_count(2)
    expect(box.locator("li").last).to_contain_text("疑字请核对第 3 页")
    expect(box.locator("svg")).to_have_count(0)
    assert table.inner_text() == original
    href = box.get_by_text("到合同库查看").get_attribute("href")
    assert urlsplit(href).path == "/broker-margin.html"
    assert parse_qs(urlsplit(href).query) == {
        "view":["contracts"], "category":["search"], "mode":["subject"], "topic":["展期续期"], "tag":[BROKERS[0]]}
    expect(box.locator("li a").first).to_have_attribute("href", LIBRARY + "/" + DOC + "/file")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert box.evaluate("e=>e.scrollWidth <= e.clientWidth + 1")
    with page.expect_download() as downloaded:
        button.click()
    with downloaded.value.path().open(encoding="utf-8-sig", newline="") as stream:
        rows = list(DictReader(stream))
    assert len(rows) == 4 and rows[0]["正文检索片段"].startswith("'=展期")
    assert rows[2]["公示全称"] == rows[3]["公示全称"] == ""
    assert rows[0]["原件定位"].startswith("第1条") and rows[1]["原件定位"].startswith("第2条")
    picker = box.get_by_label("合同核对专题")
    picker.select_option("还款还券")
    expect(cards.nth(0)).to_contain_text("专题未命中")
    expect(box.locator("li")).to_have_count(0)
    # A response which completes after dismissing the old selection cannot fill a new panel.
    page.evaluate("""() => {
        const read = App.fetchJson;
        App.fetchJson = async (...args) => {
            const data = await read(...args);
            if (args[0].includes("?subject=")) {
                App.fetchJson = read;
                await new Promise(resolve => window.finishOld = resolve);
            }
            return data;
        };
    }""")
    picker.select_option("展期续期")
    page.wait_for_function("typeof window.finishOld === 'function'")
    expect(button).to_be_disabled()
    page.get_by_label("只看差异").check()
    expect(toggle).to_be_visible()
    expect(box).to_be_hidden()
    expect(box.locator("article")).to_have_count(0)
    toggle.click()
    expect(button).to_be_enabled()
    picker.select_option("还款还券")
    expect(cards.first).to_contain_text("专题未命中")
    page.evaluate("() => window.finishOld()")
    expect(cards.first).to_contain_text("专题未命中")
    expect(box.locator("li")).to_have_count(0)
    old = len(reads)
    page.get_by_role("button", name="两期对读", exact=True).click()
    expect(toggle).to_have_count(0)
    expect(box).to_have_count(0)
    assert len(reads) == old and len(modules) == 2
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        for width in [320, 390, 1440]:
            check(browser, width)
        browser.close()
