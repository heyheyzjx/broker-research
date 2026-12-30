"""Compare adjacent contracts from a synthetic archive using the existing local browser harness."""
from shutil import which
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from contract_library_smoke import API, INDEX, PAGE, export, fixture


def sequence_check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 760}, accept_downloads=True)
    data, archive, texts = fixture()
    base, target = format(7,"032x"), format(3,"032x")
    extra = format(23,"032x")
    archive["documents"].append(dict(archive["documents"][6], id=extra, version="第 1 版", published="2024-07-01"))
    texts[extra] = dict(texts[base], id=extra)
    seen = []
    def read(route):
        key = route.request.url.split("/")[-1]
        seen.append(key)
        route.fulfill(json=texts[key])
    page.route(API, lambda r:r.fulfill(json=data))
    page.route(INDEX, lambda r:r.fulfill(json=archive))
    page.route(INDEX + "/*", read)
    page.goto(PAGE + "?view=contracts&category=editions&tag=" + base + "." + target)
    expect(page.locator(".ce-side")).to_have_count(2)
    assert set(seen) == {base,target}
    menu = page.get_by_label("选择核对位置")
    menu.select_option("a2.a2")
    segment = page.get_by_label("选择条内改动")
    segment.select_option("1")
    page.get_by_role("button", name="历版变动", exact=True).click()
    cards = page.locator(".ch-step")
    expect(cards).to_have_count(2)
    assert len(seen) == 3 and set(seen) == {extra,base,target}
    expect(cards.first).to_contain_text("2025-03-25 → 2025-03-29")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
    page.get_by_text("返回整版对照",exact=True).click()
    expect(menu).to_have_value("a2.a2")
    expect(segment).to_have_value("1")
    expect(page.locator(".ce-side").first.locator("del.ce-active")).to_have_text("另行办理。")
    assert parse_qs(urlsplit(page.url).query)["page"] == ["2"]
    page.get_by_text("查看版本演进",exact=True).click()
    page.get_by_text("历版变动",exact=True).click()
    expect(cards).to_have_count(2)
    search = page.get_by_label("在历版主合同中查找")
    download = ".ch-archive button:has-text('导出历版汇总')"
    search.fill("未提交")
    expect(page.locator(download)).to_be_disabled()
    expect(cards.first).to_be_hidden()
    page.locator(".ch-archive .cl-topic").filter(has_text="展期").click()
    expect(search).to_have_value("展期")
    rows = export(page,download)
    assert [r["匹配项数"] for r in rows] == ["2","1"]
    assert [r["基准存档编号"] for r in rows] == [base,extra]
    assert all(r["日期口径"]=="发布日" and r["待配对"]=="0" for r in rows)
    search.fill("=1+1")
    search.press("Enter")
    assert all(r["匹配项数"]=="0" and r["关键词"]=="'=1+1" for r in export(page,download))
    search.fill("保证金")
    search.press("Enter")
    expect(cards.first).to_contain_text("同号文字差异 1")
    page.reload()
    expect(search).to_have_value("保证金")
    expect(cards).to_have_count(2)
    cards.first.get_by_text("同号文字差异 1",exact=True).click()
    expect(page.get_by_label("选择核对位置")).to_have_value("a3.a3")
    expect(page.get_by_label("在两版合同中查找")).to_have_value("保证金")
    assert "mode" not in parse_qs(urlsplit(page.url).query)
    page.get_by_role("button",name="历版变动",exact=True).click()
    expect(search).to_have_value("保证金")
    page.get_by_text("返回整版对照",exact=True).click()
    expect(page.get_by_label("选择核对位置")).to_have_value("a3.a3")
    page.close()


def sequence_guard(browser):
    page = browser.new_page()
    data, archive, texts = fixture()
    base, target = format(7,"032x"), format(3,"032x")
    page.route(API, lambda r:r.fulfill(json=data))
    page.route(INDEX, lambda r:r.fulfill(json=archive))
    page.route(INDEX+"/*", lambda r:r.fulfill(json=texts[r.request.url.split("/")[-1]]))
    path = PAGE + "?view=contracts&category=editions&mode=sequence&tag=" + base + "."
    page.goto(path + format(11,"032x"))
    expect(page.locator(".cl-pane")).to_contain_text("不具备同一法人")
    assert not page.locator(".ch-archive").count()
    texts[target]["readingKey"]="d"*64
    page.goto(path + target)
    expect(page.locator(".ch-archive")).to_contain_text("目录与正文版本不一致")
    assert not page.locator(".ch-step").count()
    assert not page.get_by_text("导出历版汇总").count()
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
        for width in (1440, 390, 320):
            sequence_check(browser, width)
            print("同一发行方历版变动、跳转与下载通过", width)
        sequence_guard(browser)
        browser.close()
