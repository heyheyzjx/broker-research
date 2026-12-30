"""Local-only fixtures for locating a complete amendment cell in an archived article."""
from shutil import which

from playwright.sync_api import expect, sync_playwright

from contract_library_smoke import API, INDEX, PAGE, export, fixture


def verify(browser, width):
    data, library, texts = fixture()
    source, sibling, first, second = [library["documents"][i] for i in (0, 1, 2, 6)]
    a = "办理申请时应当出示签署文件。"
    b = "=其他甲方提出<svg onload=alert(1)>书面申请。"
    amendments = []
    for doc in (source, sibling):
        doc.update(amendmentCount=2, amendmentKey=doc["id"]*2)
        amendments.append(dict(id=doc["id"], amendmentKey=doc["amendmentKey"], table=dict(
            beforeHeading="前", afterHeading="后", beforeColumn=3, afterColumn=1, rows=[
                dict(page=1, table=1, row=1, before="", after="新增内容", action="新增", label=""),
                dict(page=2, table=1, row=2, before=b, after=a, action="修改", label="示例条款")])))
    for doc in (first, second):
        doc["readingKey"] = doc["id"]*2
        texts[doc["id"]].update(readingKey=doc["readingKey"], pages=doc["pages"])
    texts[first["id"]]["clauses"][1]["body"] = "第2条 办理\n申请时应当出示签署文件。"
    texts[second["id"]]["clauses"][1]["body"] = "第2条 不" + b
    calls, delayed, errors = [], [], []
    page = browser.new_page(viewport={"width": width, "height": 800}, accept_downloads=True)
    page.set_default_timeout(6000)
    page.on("pageerror", lambda e: errors.append(str(e)))

    def serve(route):
        doc_id = route.request.url.split("/")[-1]
        calls.append(doc_id)
        if len(calls) == 1:
            delayed.append(route)
        elif len(calls) == 2:
            route.fulfill(json=dict(texts[doc_id], readingKey="0"*64))
        else:
            route.fulfill(json=texts[doc_id])

    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "?amendments=true", lambda r: r.fulfill(json=dict(documents=amendments)))
    page.route(INDEX + "/*", serve)
    page.goto(PAGE + "?view=contracts&category=amendments")
    locate = page.get_by_role("button", name="核对主合同", exact=True)
    expect(locate).to_be_visible()
    assert not calls
    panel = page.locator(".ca-locator")
    with page.expect_request(INDEX + "/*"):
        locate.click()
    page.get_by_label("修订表原件").select_option(sibling["id"])
    expect(locate).to_be_visible()
    assert len(delayed) == 1
    delayed[0].fulfill(json=texts[calls[0]])
    locate.click()
    expect(panel).to_contain_text("本份核对未完成")
    save = page.get_by_role("button", name="导出本份核对表")
    expect(save).to_have_count(0)
    expect(panel.locator("mark")).to_have_count(0)
    assert calls == [first["id"], second["id"]]
    locate.click()
    expect(panel).to_contain_text("可定位 1 行")
    expect(panel).to_contain_text("文字过短")
    panel.get_by_text("查看首个定位行").click()
    expect(page.locator(".ca-location")).to_contain_text("PDF 第 2 页")
    cases = panel.locator("details")
    expect(cases).to_have_count(2)
    expect(cases.first.locator("summary")).to_be_focused()
    expect(panel).to_contain_text("两侧均有 1 行")
    expect(cases.first.locator("summary")).to_contain_text("需核上下文")
    for detail in cases.all():
        detail.locator("summary").click()
        expect(detail.locator("mark")).to_be_visible()
        expect(detail.locator(".cl-download")).to_have_count(1)
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
    expect(panel.locator("svg")).to_have_count(0)
    assert cases.first.locator("mark").text_content() == b
    assert cases.last.locator("mark").text_content() == a.replace("办理", "办理\n")
    rows = export(page, "button:has-text('导出本份核对表')")
    assert len(rows) == 4 and {x["修订存档编号"] for x in rows} == {sibling["id"]}
    assert rows[-2]["合同内首处原文"] == rows[-2]["修订摘录"] == "'" + b
    assert rows[-1]["合同条文序次"] == "2" and rows[-1]["本份筛选行数"] == "2"
    assert rows[-1]["条文页码"] == "PDF 第 2–3 页"
    search = page.get_by_label("检索修订表")
    search.fill("示例条款")
    search.press("Enter")
    expect(save).to_have_count(0)
    locate.click()
    expect(panel).to_contain_text("筛选后 1 行")
    assert len(export(page, "button:has-text('导出本份核对表')")) == 2
    assert calls == [first["id"], second["id"], second["id"]]
    page.get_by_text("收起核对", exact=True).click()
    expect(panel.locator("mark")).to_have_count(0)
    expect(save).to_have_count(0)
    assert not errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        for width in (1440, 390, 320):
            verify(browser, width)
        browser.close()
