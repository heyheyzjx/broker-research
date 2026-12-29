"""Qualified entities, explicit evidence levels, local anonymous fixtures only."""
from shutil import which
from urllib.parse import urlsplit, parse_qs

from playwright.sync_api import expect, sync_playwright
from contract_library_smoke import API, INDEX, PAGE, export, fixture


def check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 780}, accept_downloads=True)
    page.set_default_timeout(6000)
    data, library, _ = fixture()
    registry = data["registry"]
    registry["unmatched"] += [f"待核示例{i}证券有限公司" for i in range(16)] + [
        "=测试证券有限公司", "<b>示例</b>证券有限公司"]
    registry["unmatched"][1] = "远松屿证券股份有限公司"
    registry.update(total=24, qualified=22)
    requests, errors = [], []
    page.on("pageerror", lambda err: errors.append(str(err)))

    def archive(route):
        requests.append(1)
        if len(requests) == 1:
            return route.fulfill(status=503, json={})
        return route.fulfill(json=library)

    page.route(API, lambda route: route.fulfill(json=data))
    page.route(INDEX, archive)
    page.goto(PAGE + "?view=contracts")
    tab = page.locator(".cl-nav").get_by_text("收录核查")
    expect(tab).to_be_visible()
    assert not requests
    tab.click()
    root = page.locator(".cv-panel")
    expect(root.locator(".cv-warning")).to_contain_text("暂时无法读取")
    expect(root.get_by_text("存档待核 2")).to_be_visible()
    expect(root.get_by_text("主合同可对比 待核")).to_be_visible()
    root.get_by_text("主合同可对比 待核").click()
    expect(root.locator(".cv-range")).to_contain_text("另有 2 家主合同存档待核")
    root.get_by_text("清空筛选").click()
    root.get_by_text("重新读取存档").click()
    expect(root.get_by_text("主合同可对比 2")).to_be_visible()
    expect(root.locator(".cv-row")).to_have_count(12)
    root.get_by_text("下一页").click()
    expect(root.locator(".cv-row")).to_have_count(10)
    rows = export(page, ".cv-bar button:last-child")
    assert len(rows) == 22 and sum(int(r["主合同"] or 0) for r in rows) == 3
    assert any(r["公示全称"].startswith("'=") for r in rows)
    assert not root.locator("b").count()
    page.reload()
    expect(root.locator(".cv-row")).to_have_count(10)
    search = root.get_by_label("检索资格清单")
    search.fill(" 松 屿 ")
    expect(root.locator(".cv-row")).to_have_count(2)
    search.fill(" 松 屿证券股份有限公司 ")
    exact = export(page, ".cv-bar button:last-child")
    assert [r["公示全称"] for r in exact] == ["松屿证券股份有限公司"]
    expect(root.locator(".cv-row")).to_have_count(1)
    expect(root.locator(".cv-detail")).to_contain_text("可对比 2 版主合同")
    root.get_by_text("主合同可对比 1").click()
    params = parse_qs(urlsplit(page.url).query)
    assert params == {"view":["contracts"],"category":["coverage"],"scope":["indexed"],"q":["松 屿证券股份有限公司"]}
    assert root.locator(".cv-detail a").get_attribute("href") == data["sources"][0]["page"]
    root.get_by_text("版本演进").click()
    expect(page.locator(".cl-nav [aria-pressed=true]")).to_have_text("版本演进")
    expect(page.locator(".cl-target")).to_contain_text("融资融券业务合同")
    tab.click()
    expect(search).to_have_value("松 屿证券股份有限公司")
    expect(root.locator(".cv-row")).to_have_count(1)
    root.get_by_text("官网栏目待核 0").click()
    expect(root.get_by_text("导出清单 CSV")).to_be_disabled()
    root.get_by_text("清空筛选").click()
    expect(root.get_by_text("官网栏目待核 19")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    assert page.locator(".cl-mode,.cv-tab,.cv-row").evaluate_all(
        "nodes => nodes.every(n => n.scrollWidth <= n.clientWidth + 1)")
    assert len(requests) == 3 and not errors
    page.close()
    print("资格清单、存档故障、切换版本、分页与导出通过", width)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        for width in (1440, 390, 320):
            check(browser, width)
        browser.close()
