"""Exercise only local fixtures, never navigate to a real website or transfer an original."""
from shutil import which
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from contracts_smoke import API, PAGE, DAY, export, synthetic

INDEX = API + "/library"


def fixture():
    data = synthetic()
    notice, comparison, contract = data["records"][:3]
    for active, slot in ((contract, 1), (comparison, 2)):
        active.update(url=notice["url"], source=notice["url"], attachmentNumber=slot)

    docs, text = [], {}
    for index, r in enumerate(data["records"]):
        if not r["verified"]:
            continue
        indexed = r["kind"] == "contract" or index == 7
        key = format(index + 1, "032x")
        doc = dict(r, legal=r["broker"] + "股份有限公司", catalogId=r["id"], id=key,
                   retained=False, archived=DAY, size=768, pages=6, count=4 if indexed else 0, fileType="pdf",
                   state="indexed" if indexed else "scan" if r["kind"] == "supplement" else "original",
                   related=[format(int(k.split("-")[1]) + 1, "032x") for k in r["related"]])
        docs.append(doc)
        if not indexed:
            continue
        clauses = []
        bodies = [
            "合同释义。" + ("借贷合同展期释义" if index == 2 else ""),
            "申请约定。融资期限" + str(index) + "个月。" + "办理申请时应当出示签署文件。" * 40 +
            ("可以展期。展期后应当提供有效凭证。" if index != 10 else "可以申请延期。") + ("另行办理。" if index == 6 else ""),
            "双方约定的保证金比例为" + str(112 + index) + "%。",
            "其他条款。\n<img src=x> 前述内容仅用于测试。"
        ]
        for j, body in enumerate(bodies):
            clauses.append(dict(ordinal=j + 1, label="第" + str(j + 1) + "条",
                                chapter="第二章 期限与担保" if j in (1, 2) else "第一章 定义" if j == 0 else "第三章 其他",
                                section="第一节 申请" if j == 1 else "",
                                firstPage=j + 1, lastPage=j + 2, body="第" + str(j + 1) + "条 " + body))
        text[key] = dict(id=key, count=len(clauses), state=doc["state"], clauses=clauses)
    return data, dict(checked=DAY, documents=docs), text


def chronology(browser, width):
    import csv
    import io
    page = browser.new_page(viewport={"width": width, "height": 760}, accept_downloads=True)
    data, archive, _ = fixture()
    notice, obj, edition = [archive["documents"][i] for i in (0, 2, 6)]
    for r in [data["records"][6], edition]:
        r.update(published="", version="旧稿", directory=dict(listed="2020-01-08", overview="2018-01-08",
                 checked=DAY, front=r["source"], index=r["source"] + "/docs"))
    obj["related"] = [notice["id"]]
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=archive))
    page.goto(PAGE + "?view=contracts")
    expect(page.locator(".mc-rows > article")).to_have_count(8)
    exported = export(page)
    listing = next(x for x in exported if x["版本标注"] == "旧稿")
    assert not listing["发布日"] and not listing["生效或适用日"]
    assert listing["明细目录列示日期"] == "2020-01-08"
    assert not next(x for x in exported if x["版本标注"] == "第 3 版")["明细目录"]
    page.locator(".mc-rows > article").first.get_by_text("版本与存档").click()
    card = page.locator(".cl-event").filter(has_text="旧稿")
    expect(card.locator(".cl-stamp")).to_contain_text("目录列示")
    expect(card.locator(".cl-date-proof")).to_contain_text("两处日期不一致")
    expect(card.locator(".cl-date-proof a").first).to_have_attribute("href", edition["directory"]["index"])
    expect(page.locator(".cl-headline")).to_contain_text("1 份主合同可核对直接出处公告")
    page.get_by_label("演进材料类别").select_option("texts")
    with page.expect_download() as job:
        page.get_by_role("button", name="导出主合同日期").click()
    assert job.value.suggested_filename == "主合同日期核对.csv"
    rows = list(csv.DictReader(io.StringIO(job.value.path().read_text(encoding="utf-8-sig"))))
    assert [r["版本"] for r in rows] == ["第 3 版", "旧稿"]
    assert rows[0]["公告所列生效或适用日"] == notice["effective"] and rows[0]["本件生效或适用日"] == ""
    assert rows[1]["栏目首页列示日期"] == "2018-01-08" and not rows[1]["本件发布日"]
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
    page.locator(".cl-date-proof button").click()
    expect(page.locator(".cl-target")).to_contain_text(notice["title"])
    assert not errors
    page.close()


def check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 790}, accept_downloads=True)
    page.set_default_timeout(6000)
    data, library, texts = fixture()
    errors, requested = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def serve(route):
        requested.append(route.request.url)
        key = urlsplit(route.request.url).path.split("/")[-1]
        if key == "library":
            return route.fulfill(json=library)
        if key in texts:
            return route.fulfill(json=texts[key])
        raise AssertionError("unexpected archive request")

    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, serve)
    page.route(INDEX + "/*", serve)
    page.goto(PAGE + "?view=contracts")
    modes = page.locator(".cl-mode")
    expect(modes).to_have_text(["材料目录", "版本演进", "条款检索", "条款对比", "整版对照", "修订表", "收录核查"])
    expect(page.locator(".mc-rows > article")).to_have_count(8)
    assert not requested
    expect(page.locator(".mc-meta").filter(has_text="公告附件 1")).to_have_count(1)
    rows = export(page)
    assert rows[2]["公告内附件序号"] == "1" and rows[2]["官网原件"] == rows[0]["官网原件"]
    assert rows[0]["关联原件定位"] == "公告附件 2 | 公告附件 1"
    page.locator(".mc-rows > article").first.get_by_text("版本与存档").click()
    expect(page.locator(".cl-target")).to_have_count(1)
    expect(page.locator(".cl-event")).to_have_count(10)
    expect(page.locator(".cl-target")).to_contain_text("2025-05-08")
    expect(page.locator(".mc-tools")).to_be_hidden()
    page.locator(".cl-target .cl-references button").last.click()
    target = page.locator(".cl-target")
    expect(target).to_contain_text("第 3 版")
    expect(target.locator(".cl-original")).to_have_text("官网公告 · 附件 1 ↗")
    expect(target.locator(".cl-original")).to_have_attribute("href", data["records"][0]["url"])
    expect(target.locator(".cl-download")).to_have_attribute("href", INDEX[2:] + "/" + format(3, "032x") + "/file")
    page.get_by_label("演进时间顺序").select_option("oldest")
    expect(page.locator(".cl-event").first).to_contain_text("第 10 版")
    expect(page.locator(".cl-event").last).to_contain_text("日期待核")
    page.get_by_label("演进材料类别").select_option("texts")
    expect(page.locator(".cl-event")).to_have_count(4)
    expect(page.locator(".cl-event").filter(has_text="扫描件")).to_have_count(1)
    page.get_by_label("选择演进券商").select_option("云岫证券")
    expect(page.locator(".cl-headline")).to_contain_text("尚无已归档")
    expect(page.locator(".cl-event")).to_have_count(0)
    page.get_by_label("选择演进券商").select_option("松屿证券")
    assert len(requested) == 1
    page.locator(".cl-event").filter(has_text="第 3 版").get_by_text("与较早版本对比").click()
    expect(page.locator(".cl-prose")).to_have_count(2)
    expect(page.locator(".cl-edition").first).to_have_value(format(7, "032x"))
    expect(page.locator(".cl-edition").last).to_have_value(format(3, "032x"))
    expect(page.locator(".cl-reading").first.locator("mark")).to_have_count(2)
    expect(page.locator(".cl-pages").first).to_have_text("PDF 第 2–3 页")
    page.locator(".cl-reading").first.get_by_text("下处").click()
    expect(page.locator(".cl-reading-head").first).to_contain_text("2 / 2")
    page.locator(".cl-diff summary").click()
    expect(page.locator(".cl-inline del")).to_have_text(["6", "另行办理。"])
    expect(page.locator(".cl-inline ins")).to_contain_text("2")
    page.locator(".cl-part").first.select_option("c2")
    page.locator(".cl-part").last.select_option("s2")
    expect(page.locator(".cl-pages").first).to_have_text("PDF 第 2–4 页")
    expect(page.locator(".cl-reading").first).to_contain_text("118%")
    expect(page.locator(".cl-reading").last).not_to_contain_text("114%")
    assert len(requested) == 3
    assert parse_qs(urlsplit(page.url).query)["name"] == ["c2.s2"]
    page.reload()
    expect(page.locator(".cl-part").first).to_have_value("c2")
    expect(page.locator(".cl-part").last).to_have_value("s2")
    csv = export(page, ".cl-compare-tools button:has-text('导出对比')")
    assert len(csv) == 2 and "118%" in csv[0]["存档文字"] and csv[1]["存档编号"] == format(3, "032x")
    page.get_by_text("设为基准", exact=True).click()
    expect(page.locator(".cl-edition").first).to_have_value(format(3, "032x"))
    page.locator(".cl-company").last.select_option("晴湾证券")
    expect(page.locator(".cl-reading").last).to_contain_text("未命中该词")
    page.locator(".cl-topic").filter(has_text="保证金").click()
    expect(page.locator(".cl-reading").last).to_contain_text("122%")
    page.get_by_role("button", name="＋ 添加合同").click()
    page.get_by_role("button", name="＋ 添加合同").click()
    expect(page.locator(".cl-reading")).to_have_count(4)
    expect(page.get_by_role("button", name="＋ 添加合同")).to_be_disabled()
    assert len(set(page.locator(".cl-edition").evaluate_all("(els) => els.map(e => e.value)"))) == 4
    page.get_by_role("button", name="移除第 4 列").click()
    expect(page.locator(".cl-prose")).to_have_count(3)
    query = page.get_by_label("在所选合同中查找")
    query.fill("双方约定")
    query.press("Enter")
    option = page.locator('.cl-part').first.locator('option[value="a3"]')
    original = texts[format(3, "032x")]["clauses"][2]["body"]
    expect(option).to_have_text(original)
    expect(page.locator(".cl-prose").first).to_have_text(original)
    query.fill("=未命中")
    query.press("Enter")
    expect(page.locator(".cl-prose")).to_have_count(0)
    expect(page.get_by_role("button", name="导出对比 CSV")).to_be_disabled()
    page.locator(".cl-part").first.select_option("a4")
    expect(page.locator(".cl-prose")).to_contain_text("<img src=x>")
    expect(page.locator(".cl-prose img")).to_have_count(0)
    assert export(page, ".cl-compare-tools button:has-text('导出对比')")[0]["关键词"] == "'=未命中"
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    modes.first.click()
    expect(page.locator(".mc-rows > article")).to_have_count(8)
    assert "category" not in page.url and not errors, errors
    page.goto(PAGE + "?view=contracts&category=compare&tag=unknown&topic=notice")
    expect(page.locator(".cl-hint")).to_contain_text("不在当前可比范围")
    expect(page.locator(".cl-grid")).to_have_count(0)
    page.get_by_role("button", name="重新选择合同").click()
    expect(page.locator(".cl-grid")).to_be_visible()
    page.locator('[data-view="all"]').first.click()
    assert all(k not in parse_qs(urlsplit(page.url).query) for k in ("tag","name","topic","category"))
    assert not errors, errors
    editions(page, texts, width)
    assert not errors, errors
    page.close()
    print("存档、年表、跨版本与跨券商章节对比通过", width)


def editions(page, texts, width):
    roles = page.locator(".ce-side .cl-prose")
    menu = page.get_by_label("选择核对位置")
    baseline, revised = format(7,"032x"), format(3,"032x")
    texts[baseline]["clauses"][0]["body"] = "第1条 定义。甲。"
    texts[revised]["clauses"][0]["body"] = "第1条 定义。乙甲丙。"
    page.goto(PAGE + "?view=contracts&category=history&mode=松屿证券")
    page.locator(".cl-event").filter(has_text="第 3 版").locator(".cl-to-editions").click()
    expect(page.get_by_label("基准合同版本")).to_have_value(baseline)
    version = page.get_by_label("基准合同版本")
    old_label = version.evaluate("e=>e.selectedOptions[0].text")
    version.evaluate("e=>e.selectedOptions[0].text='示例合同版本说明'.repeat(18)")
    version.focus()
    assert version.evaluate("""e=>e.clientWidth>70 && e.getBoundingClientRect().right<=innerWidth+1
        && document.documentElement.scrollWidth<=innerWidth+1""")
    version.evaluate("(e,v)=>e.selectedOptions[0].text=v", old_label)
    expect(page.get_by_label("对照合同版本")).to_have_value(revised)
    expect(page.locator(".ce-filters")).to_contain_text("优先核对 3")
    menu.select_option("a1.a1")
    expect(roles.first.locator(".ce-anchor.ce-active")).to_have_count(1)
    expect(roles.last.locator("ins.ce-active")).to_have_text(["乙", "丙"])
    assert roles.first.text_content() == "第1条 定义。甲。"
    if width == 1440:
        page.get_by_text("浏览核对清单", exact=False).click()
        page.locator(".ce-list button").last.click()
    else:
        menu.select_option("a3.a3")
    expect(menu).to_have_value("a3.a3")
    assert roles.all_text_contents() == [texts[k]["clauses"][2]["body"] for k in (baseline, revised)]
    expect(roles.first.locator("del")).to_have_text("8")
    expect(roles.last.locator("ins")).to_have_text("4")
    assert parse_qs(urlsplit(page.url).query)["name"] == ["a3.a3"]
    page.reload()
    expect(menu).to_have_value("a3.a3")
    page.get_by_role("button", name="上一处").click()
    expect(menu).to_have_value("a2.a2")
    segments = page.get_by_label("选择条内改动")
    expect(segments).to_have_value("0")
    expect(roles.first.locator("del.ce-active")).to_have_text("6")
    expect(roles.last.locator("ins.ce-active")).to_have_text("2")
    page.get_by_role("button", name="后一段", exact=True).click()
    expect(segments).to_have_value("1")
    expect(roles.first.locator("del.ce-active")).to_have_text("另行办理。")
    expect(roles.last.locator(".ce-anchor.ce-active")).to_have_count(1)
    assert roles.all_text_contents() == [texts[k]["clauses"][1]["body"] for k in (baseline, revised)]
    assert roles.evaluate_all("""panes => panes.every(p => {
        const mark = p.querySelector('.ce-active').getBoundingClientRect();
        const box = p.getBoundingClientRect();
        return mark.top >= box.top - 1 && mark.top < box.bottom;
    })""")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    detail = export(page, ".ce-runs button:has-text('导出本条改动')")
    assert len(detail) == 2 and detail[1]["基准片段"] == "另行办理。" and detail[1]["对照片段字符数"] == "0"
    assert detail[1]["基准存档编号"] == baseline and detail[1]["对照页码"] == "2–3"
    page.get_by_role("button", name="前一段", exact=True).click()
    expect(segments).to_have_value("0")
    segments.select_option("1")
    params = parse_qs(urlsplit(page.url).query)
    assert params["page"] == ["2"] and params["name"] == ["a2.a2"]
    page.reload()
    expect(segments).to_have_value("1")
    expect(page.get_by_role("button", name="后一段", exact=True)).to_be_disabled()
    page.get_by_text("交换两版", exact=True).click()
    expect(page.get_by_label("基准合同版本")).to_have_value(revised)
    expect(menu).to_have_value("a2.a2")
    expect(segments).to_have_value("1")
    expect(roles.last.locator("ins.ce-active")).to_have_text("另行办理。")
    expect(roles.first.locator(".ce-anchor.ce-active")).to_have_count(1)
    reversed_rows = export(page, ".ce-runs button:has-text('导出本条改动')")
    assert len(reversed_rows) == len(detail)
    for old, new in zip(detail, reversed_rows):
        for k, value in old.items():
            if k.startswith(("基准", "对照")):
                assert new[("基准" if k.startswith("对照") else "对照") + k[2:]] == value
    page.get_by_text("交换两版", exact=True).click()
    expect(page.get_by_label("基准合同版本")).to_have_value(baseline)
    expect(segments).to_have_value("1")
    assert parse_qs(urlsplit(page.url).query)["page"] == ["2"]
    page.goto(page.url.replace("page=2", "page=900"))
    expect(page.get_by_text("链接指定的改动段不可用", exact=False)).to_be_visible()
    expect(segments).to_have_value("0")
    assert "page" not in parse_qs(urlsplit(page.url).query)
    search = page.get_by_label("在两版合同中查找")
    search.fill("保证金")
    search.press("Enter")
    expect(menu).to_have_value("a3.a3")
    rows = export(page, ".ce-tools button:has-text('导出对照清单')")
    assert len(rows) == 1 and rows[0]["基准条号"] == "第3条" and rows[0]["对照页码"] == "3–4"
    assert rows[0]["基准存档编号"] == baseline and rows[0]["对照存档编号"] == revised
    assert rows[0]["关键词"] == "保证金" and "118%" in rows[0]["基准节选"]
    page.get_by_text("交换两版").click()
    expect(page.get_by_label("对照合同版本")).to_have_value(baseline)
    page.locator(".ce-filters").get_by_text("文字一致", exact=False).click()
    expect(menu).to_have_value("a4.a4")
    expect(segments).to_have_count(0)
    expect(roles.first).to_contain_text("<img src=x>")
    assert not page.locator(".ce-area img").count()
    page.get_by_text("转到条款对比").click()
    expect(page.locator(".cl-part").first).to_have_value("a4")
    expect(page.locator(".cl-part").last).to_have_value("a4")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")


def outline_check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 810}, accept_downloads=True)
    page.set_default_timeout(6000)
    data, library, texts = fixture()
    uid = format(3, "032x")
    doc = next(d for d in library["documents"] if d["id"] == uid)
    quote = "双方约定的保证金比例"
    mark = dict(ordinal=3, page=4)
    doc.update(outline=dict(marks=[mark]), readingKey="a"*64)
    texts[uid].update(pages=doc["pages"], readingKey=doc["readingKey"], outline=dict(marks=[dict(mark, quote=quote)]))
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX+"/*", lambda r: r.fulfill(json=texts[r.request.url.split("/")[-1]]))
    page.goto(PAGE+"?view=contracts&category=history&tag="+uid+"&mode=松屿证券")
    page.locator(".cl-proofreader").get_by_role("button", name="第 4 页 · 第 3 条").click()
    expect(page.locator(".cl-part")).to_have_value("a3")
    expect(page.locator(".cl-reading .cl-proofreader")).to_contain_text(quote)
    expect(page.locator(".cl-prose")).not_to_contain_text("疑字")
    rows = export(page, ".cl-compare-tools button:has-text('导出对比')")
    assert len(rows) == 1 and quote in rows[0]["原件疑字（整段）"] and "疑字" not in rows[0]["存档文字"]
    assert rows[0]["转写方式"] == "按 PDF 字形转写"
    page.get_by_text("按 PDF 页码查条款").click()
    control = page.get_by_label("第 1 列 PDF 页码")
    expect(control.locator("option")).to_have_count(5)
    expect(control).to_have_value("3")
    links = page.locator(".cl-page-links button")
    expect(links).to_have_count(2)
    control.select_option("4")
    expect(links.first).to_contain_text("续 · 第3条")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    links.last.click()
    expect(page.locator(".cl-part")).to_have_value("a4")
    expect(page.locator(".cl-reading .cl-proofreader")).to_have_count(0)
    expect(page.locator(".cl-prose")).to_contain_text("<img")
    expect(page.locator(".cl-prose img")).to_have_count(0)
    page.reload()
    expect(page.locator(".cl-part")).to_have_value("a4")
    texts[uid]["readingKey"] = "b"*64
    page.reload()
    expect(page.locator(".cl-position")).to_contain_text("目录与正文版本不一致")
    expect(page.get_by_role("button", name="导出对比 CSV")).to_be_disabled()
    expect(page.locator(".cl-prose")).to_have_count(0)
    texts[uid]["readingKey"] = "a"*64
    page.get_by_role("button", name="刷新页面").click()
    expect(page.locator(".cl-part")).to_have_value("a4")
    assert not errors, errors
    page.close()


def edition_guards(browser):
    page = browser.new_page()
    data, library, texts = fixture()
    calls = []
    def get(route):
        key = route.request.url.split("/")[-1]
        calls.append(key)
        if len(calls) == 1:
            return route.fulfill(status=404, json={})
        return route.fulfill(json=texts[key])
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "/*", get)
    path = PAGE + "?view=contracts&category=editions&tag="
    for target in (11, 8, 3):
        page.goto(path + format(3,"032x") + "." + format(target,"032x"))
        expect(page.locator(".cl-pane")).to_contain_text("不具备同一法人")
    assert not calls
    page.get_by_text("重新选择合同").click()
    expect(page.locator(".cl-pane")).to_contain_text("无法同时核对")
    assert not page.get_by_text("导出对照清单").count()
    page.get_by_text("重新核对").click()
    expect(page.locator(".ce-side")).to_have_count(2)
    assert len(calls) == 3
    page.goto(path + format(7,"032x") + "." + format(3,"032x") + "&name=a99.a99")
    expect(page.locator(".cl-pane")).to_contain_text("指定位置不在")
    expect(page.locator(".ce-side")).to_have_count(0)
    page.close()


def optional_script(browser):
    page = browser.new_page()
    data, library, texts = fixture()
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "/*", lambda r: r.fulfill(json=texts[r.request.url.split("/")[-1]]))
    page.route("**/contract-editions.js*", lambda r: r.abort())
    page.route("**/contract-changes.js*", lambda r: r.abort())
    page.goto(PAGE + "?view=contracts&category=history&mode=松屿证券")
    expect(page.locator(".cl-event")).to_have_count(10)
    expect(page.get_by_role("button", name="变更追踪")).to_have_count(0)
    page.goto(PAGE + "?view=contracts&category=changes")
    expect(page.locator(".cl-pane")).to_contain_text("变更追踪暂时无法加载")
    page.locator(".cl-nav").get_by_text("整版对照").click()
    expect(page.locator(".cl-pane")).to_contain_text("整版对照暂时无法加载")
    page.locator(".cl-nav").get_by_text("条款对比").click()
    expect(page.locator(".cl-edition")).to_have_count(2)
    page.close()


def failure(browser):
    page = browser.new_page()
    data, library, _ = fixture()
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(status=503, json={}))
    page.goto(PAGE + "?view=contracts&category=compare")
    expect(page.locator(".cl-pane")).to_contain_text("暂时无法读取")
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "/*", lambda r: r.fulfill(status=404, json={}))
    page.get_by_text("重新读取存档").click()
    expect(page.locator(".cl-position").first).to_contain_text("暂不可用")
    page.locator(".cl-mode").first.click()
    expect(page.locator(".mc-item").first).to_be_visible()
    page.close()


def calendar_dates(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 790}, accept_downloads=True)
    page.set_default_timeout(6500)
    data, library, _ = fixture()
    docs = library["documents"]
    for i, date in {1: DAY, 2: "2025-03-12", 3: "2025-03-11", 5: "2025-05-10",
                    9: "2025-07-01", 10: "2025-03-27", 11: "2025-05-02"}.items():
        docs[i].update(effective=date, evidence="＋自 " + date + " 起适用")
    docs[1]["title"] = "=示例<img src=x>"
    docs[6].update(effective=DAY, evidence="")
    docs[11]["retained"] = True
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "/*", lambda r: (requests.append(r.request.url), r.abort()))
    page.goto(PAGE + "?view=contracts&category=history")
    page.get_by_role("button", name="适用日历").click()
    count = page.locator(".cl-calendar-body .cl-count")
    cards = page.locator(".cl-date-event")
    expect(count).to_contain_text("2 家券商 · 9 份材料")
    expect(cards).to_have_count(6)
    expect(cards.first).to_contain_text("2025-05-08")
    expect(cards.nth(3)).to_contain_text("核对日当天")
    expect(page.locator(".cl-calendar-body img")).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
    page.locator(".cl-calendar-body .mc-pages").get_by_text("下一页").click()
    expect(cards).to_have_count(3)
    page.reload()
    expect(cards).to_have_count(3)
    if width == 1440:
        rows = export(page, ".cl-calendar-body .cl-file-count button")
        assert len(rows) == 9 and {r["核对日"] for r in rows} == {DAY}
        assert [r["相隔自然日"] for r in rows] == ["28", "30", "82", "0", "14", "29", "30", "", ""]
        assert rows[3]["相对核对日"] == "当天" and rows[6]["相对核对日"] == "之前"
        assert rows[3]["原件标题"].startswith("'=") and rows[3]["原文依据"].startswith("'＋")
    page.locator(".cl-periods button").last.click()
    expect(cards).to_have_count(2)
    page.get_by_label("日历材料类别").select_option("comparison")
    expect(cards).to_have_count(0)
    expect(page.get_by_text("导出日历明细")).to_be_disabled()
    page.locator(".cl-periods button").first.click()
    page.get_by_label("日历内查找").fill("示例")
    page.get_by_label("日历内查找").press("Enter")
    expect(cards).to_have_count(1)
    page.reload()
    expect(cards).to_have_count(1)
    expect(page.get_by_label("日历材料类别")).to_have_value("comparison")
    expect(page.get_by_label("日历内查找")).to_have_value("示例")
    cards.first.get_by_role("button", name="查看材料组").click()
    expect(page.locator(".cl-file-group [aria-expanded=true]")).to_have_count(1)
    expect(page.locator(".cl-file-list:visible")).to_contain_text("示例")
    page.get_by_role("button", name="适用日历").click()
    expect(cards).to_have_count(1)
    page.get_by_role("button", name="重置日历").click()
    expect(count).to_contain_text("9 份材料")
    page.get_by_label("日历券商").select_option("晴湾证券")
    expect(count).to_contain_text("1 家券商 · 1 份材料")
    data["asOf"] = "2025-02-29"
    page.reload()
    expect(page.locator(".cl-pane")).to_contain_text("缺少有效核对日")
    expect(page.locator(".cl-date-event")).to_have_count(0)
    page.get_by_role("button", name="按材料组查看").click()
    expect(page.get_by_label("变更材料范围")).to_be_visible()
    assert not requests and not errors, (requests, errors)
    page.close()


def changes(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 810}, accept_downloads=True)
    page.set_default_timeout(7000)
    data, library, texts = fixture()
    docs = library["documents"]
    for i in (0, 1, 2):
        docs[i]["related"] = [docs[j]["id"] for j in (0, 1, 2) if i != j]
    docs[0]["title"] = "=第一份公告<img src=x>"
    docs[1]["evidence"] = "＋本行不应作为公式"
    docs[11]["retained"] = True
    requested, errors = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))

    def read(route):
        key = route.request.url.split("/")[-1]
        requested.append(key)
        return route.fulfill(json=texts[key])

    page.route(INDEX + "/*", read)
    page.goto(PAGE + "?view=contracts&category=history")
    page.get_by_role("button", name="变更追踪").click()
    expect(page.locator(".cl-mode[aria-pressed=true]")).to_have_text("版本演进")
    groups = page.locator(".cl-file-group")
    expect(groups).to_have_count(3)
    expect(page.locator(".cl-file-count")).to_contain_text("1 家券商 · 3 组 · 5 份原件 · 1 组有日期依据")
    expect(page.locator(".cl-pane img")).to_have_count(0)
    groups.first.locator(".cl-file-head button").click()
    expect(groups.first.locator(".cl-file-detail")).to_have_count(3)
    expect(groups.first.locator(".cl-download")).to_have_count(3)
    expect(groups.first.locator(".cl-file-detail .cl-applies")).to_have_count(1)
    expect(groups.first.locator(".cl-file-detail .cl-applies")).to_contain_text("2025-05-08")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
    saved = page.url
    assert parse_qs(urlsplit(saved).query)["tag"] == [docs[0]["id"]]
    page.reload()
    expect(page.locator(".cl-file-list:visible")).to_have_count(1)
    groups.nth(1).locator(".cl-file-head button").click()
    expect(groups.first.locator(".cl-file-list")).to_be_hidden()
    expect(groups.first.locator(".cl-file-head button")).to_have_attribute("aria-expanded", "false")
    page.get_by_label("变更材料范围").select_option("pending")
    expect(groups).to_have_count(2)
    page.get_by_label("变更时间顺序").select_option("effective")
    page.get_by_label("变更材料范围").select_option("table")
    expect(groups).to_have_count(3)
    page.get_by_label("查找变更材料").fill("修订对照表 第 2 版")
    page.get_by_label("查找变更材料").press("Enter")
    expect(groups).to_have_count(1)
    assert parse_qs(urlsplit(page.url).query)["topic"] == ["修订对照表 第 2 版"]
    page.get_by_label("变更券商").select_option("晴湾证券")
    expect(groups).to_have_count(0)
    expect(page.locator(".cl-file-count button")).to_be_disabled()
    page.get_by_role("button", name="清空筛选").click()
    expect(groups).to_have_count(6)
    page.locator(".cl-change-panel .mc-pages").get_by_text("下一页").click()
    expect(groups).to_have_count(3)
    page.reload()
    expect(groups).to_have_count(3)
    if width == 1440:
        rows = export(page, ".cl-file-count button")
        assert len(rows) == 11 and len({r["组定位"] for r in rows}) == 9
        assert [r["生效或适用日"] for r in rows if r["生效或适用日"]] == ["2025-05-08"]
        assert any(r["原件标题"].startswith("'=") for r in rows)
        assert any(r["原文依据"].startswith("'＋") for r in rows)
    assert not requested and not errors
    page.goto(saved)
    groups.first.locator(".cl-file-detail").first.get_by_text("在年表中定位").click()
    expect(page.locator(".cl-target")).to_contain_text("融资融券业务合同")
    page.get_by_role("button", name="变更追踪").click()
    page.get_by_role("button", name="读条款", exact=True).click()
    expect(page.locator(".cl-edition")).to_have_count(1)
    assert requested == [docs[2]["id"]]
    page.goto(saved.replace(docs[0]["id"], "9" * 32))
    expect(page.locator(".cl-pane")).to_contain_text("无法定位原材料组")
    expect(page.locator(".cl-file-list:visible")).to_have_count(0)
    assert not errors, errors
    page.close()


def searches(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 810}, accept_downloads=True)
    page.set_default_timeout(7000)
    data, library, texts = fixture()
    key = library["searchKey"] = "a" * 64
    calls, pending, errors = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    hits = [dict(id=uid, ordinal=c["ordinal"], label=c["label"], firstPage=c["firstPage"],
                 lastPage=c["lastPage"], snippet=c["body"][:40]) for uid, doc in texts.items() for c in doc["clauses"]]

    def serve(route):
        word = parse_qs(urlsplit(route.request.url).query)["search"][0]
        calls.append(word)
        if word == "滞后":
            pending.append(route)
            return
        if word in ("拒绝", "太宽"):
            return route.fulfill(status=403 if word == "拒绝" else 422, json={"detail": "内部消息"})
        return route.fulfill(json=dict(query=word, searchKey="b"*64 if word == "换版" else key,
                                       matches=[item for item in hits if word in item["snippet"]]))

    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "?search=*", serve)

    def by_subject(route):
        name = parse_qs(urlsplit(route.request.url).query)["subject"][0]
        calls.append(name)
        if name == "授信与额度":
            return route.fulfill(json=library)  # Old servers may ignore a new filter.
        if name == "通知送达":
            return route.fulfill(status=422, json={"detail": "内部消息"})
        assert name == "合约期限"
        return route.fulfill(json=dict(subject=name, query=None, searchKey=key, words=["合约期限", "融资期限"],
                                       matches=[hit for hit in hits if "融资期限" in hit["snippet"]]))

    page.route(INDEX + "?subject=*", by_subject)
    page.route(INDEX + "/*", lambda r: r.fulfill(json=texts[r.request.url.split("/")[-1]]))
    start = PAGE + "?view=contracts&category=search"
    page.goto(start)
    entry = page.get_by_label("检索合同正文与修订摘录")
    result = page.locator(".cs-result")
    items = page.locator(".cs-hit")
    note = result.get_by_role("status")

    def enter(value):
        entry.fill(value)
        entry.press("Enter")

    def release():
        with page.expect_response(lambda r: "search=" in r.url) as reply:
            pending.pop().fulfill(json=dict(query="滞后", searchKey=key, matches=[]))
        assert reply.value.json()["query"] == "滞后"
        page.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")

    expect(note).to_contain_text("输入 1 至 4 个")
    enter("甲 乙 丙 丁 戊")
    expect(note).to_contain_text("输入 1 至 4 个")
    assert not calls
    with page.expect_request(INDEX + "?search=*"):
        enter("滞后")
    enter("条")
    expect(note).to_contain_text("16 条正文")
    release()
    expect(note).to_contain_text("16 条正文")
    expect(items).to_have_count(9)
    expect(items.first).to_contain_text("松屿证券")
    expect(items.nth(1)).to_contain_text("晴湾证券")
    expect(result.locator("img")).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    page.locator(".cs-pick").first.click()
    page.locator(".cs-pages").get_by_text("下一页").click()
    expect(items).to_have_count(7)
    expect(page.locator(".cs-tray")).to_contain_text("对比 1 / 4")
    page.reload()
    expect(items).to_have_count(7)
    expect(page.locator(".cs-pages")).to_contain_text("2 / 2")
    page.get_by_label("限定检索材料").select_option("contract")
    page.get_by_label("限定检索券商").select_option("晴湾证券")
    expect(note).to_contain_text("1 家券商 · 4 条正文")
    expect(page.locator(".cs-pages")).to_be_empty()
    if width == 1440:
        rows = export(page, ".cs-filters button")
        assert len(rows) == 4 and len({r["位置编号"] for r in rows}) == 4
        assert all(r["券商"] == "晴湾证券" and r["关键词"] == "条" for r in rows)
    page.get_by_label("限定检索券商").select_option("")
    expect(items).to_have_count(9)
    page.locator(".cs-pick").first.click()
    page.locator(".cs-pick").nth(1).click()
    page.locator(".cs-tray").get_by_text("对比所选条款").click()
    expect(page.locator(".cl-prose")).to_have_count(2)
    assert parse_qs(urlsplit(page.url).query)["name"] == ["a1.a1"]
    page.locator(".cl-nav").get_by_text("条款检索").click()
    expect(items).to_have_count(9)
    enter("%")
    expect(note).to_contain_text("4 条正文")
    expect(entry).to_have_value("%")
    for word in ("拒绝", "换版", "太宽"):
        enter(word)
        expect(note).to_contain_text("缩小范围" if word == "太宽" else "检索失败")
        expect(result).not_to_contain_text("内部消息")
        expect(items).to_have_count(0)
    with page.expect_request(INDEX + "?search=*"):
        enter("滞后")
    page.locator(".cl-nav").get_by_text("材料目录").click()
    expect(page.locator(".mc-item").first).to_be_visible()
    release()
    assert "category=search" not in page.url
    n = len(calls)
    page.goto(start + "&topic=条&scope=__proto__")
    expect(page.locator(".cl-pane")).to_contain_text("原有筛选已失效")
    page.get_by_text("清空检索").click()
    expect(entry).to_have_value("")
    assert n == len(calls)
    choose = page.get_by_label("选择合同业务专题")
    with page.expect_request(INDEX + "?search=*"):
        enter("滞后")
    choose.select_option("合约期限")
    expect(note).to_contain_text("4 条正文")
    release()
    expect(note).to_contain_text("合约期限")
    expect(entry).to_have_value("")
    expect(items.locator("mark")).to_have_count(4)
    page.locator(".cs-summary").click()
    expect(page.locator(".cs-firm").first).to_contain_text("命中")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    if width == 1440:
        rows = export(page, ".cs-wide button")
        assert sum(int(r["主合同条数"]) + int(r["补充协议条数"]) for r in rows) == 4
        assert all(r["仅修订前行数"] == "0" and r["业务专题"] == "合约期限" for r in rows)
        lines = export(page, ".cs-filters button")
        assert len(lines) == 4 and all(r["正文首个匹配词"] == "融资期限" for r in lines)
    page.locator(".cs-pick").first.click()
    page.locator(".cs-firm").filter(has_text="晴湾证券").first.click()
    expect(note).to_contain_text("1 家券商")
    expect(page.locator(".cs-tray")).to_contain_text("对比 1 / 4")
    page.reload()
    expect(choose).to_have_value("合约期限")
    expect(note).to_contain_text("1 家券商")
    expect(page.get_by_label("限定检索券商")).to_have_value("晴湾证券")
    choose.select_option("授信与额度")
    expect(note).to_contain_text("检索失败")
    choose.select_option("通知送达")
    expect(note).to_contain_text("关键词检索")
    expect(result).not_to_contain_text("内部消息")
    enter("条")
    expect(choose).to_have_value("")
    expect(note).to_contain_text("16 条正文")
    assert "mode=subject" not in page.url
    n = len(calls)
    page.goto(start + "&mode=subject&topic=__proto__")
    expect(page.locator(".cl-pane")).to_contain_text("原有筛选已失效")
    assert n == len(calls)
    assert not errors, errors
    page.close()


def revisions(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 800}, accept_downloads=True)
    page.set_default_timeout(6000)
    data, library, _ = fixture()
    calls, errors, details = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    for i in (0, 1):
        row = library["documents"][i]
        row.update(amendmentCount=2, amendmentKey=str(i)*64)
        if i == 0:
            row.update(fileType="docx", pages=0)
        details.append(dict(id=row["id"], amendmentKey=row["amendmentKey"], table=dict(
            beforeColumn=3, afterColumn=2, beforeHeading="原文", afterHeading="2025 年 3 月版",
            rows=[dict(page=i, table=1, row=2, label="第二章 第十四条", action="修改",
                       before="甲方应在到期日前五个交易日提出展期申请。", after="甲方应在到期日前三个交易日提出展期申请。"),
                  dict(page=i, table=1, row=5, label="新增内容", action="新增", before="", after="=附表，保证金<img src=x>")])))

    def serve(route):
        calls.append(route.request.url)
        if len(calls) == 1:
            return route.fulfill(json={"documents": [dict(details[0], amendmentKey="f"*64), details[1]]})
        return route.fulfill(json={"documents": details})
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "?amendments=true", serve)
    page.goto(PAGE + "?view=contracts&category=history")
    expect(page.locator(".cl-to-amendments")).to_have_count(2)
    assert not calls
    page.locator(".cl-nav").get_by_text("修订表").click()
    expect(page.locator(".ca-item")).to_have_count(0)
    page.get_by_text("重试读取修订表").click()
    expect(page.locator(".ca-result")).to_contain_text("4 行匹配")
    expect(page.locator(".ca-before del")).to_have_text("五")
    expect(page.locator(".ca-after ins")).to_have_text("三")
    expect(page.locator(".ca-before")).to_contain_text("原表第 3 列")
    expect(page.locator(".ca-location")).to_have_text("表 1 · 行 2")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    page.get_by_role("button", name="标出差异").click()
    expect(page.locator(".ca-item del")).to_have_count(0)
    page.get_by_role("button", name="下一行").click()
    expect(page.locator(".ca-before")).to_contain_text("留空")
    expect(page.locator(".ca-after")).to_contain_text("<img src=x>")
    assert not page.locator(".ca-item img").count()
    page.locator(".ca-topics").get_by_text("展期").click()
    expect(page.locator(".ca-result")).to_contain_text("2 行匹配")
    page.get_by_role("button", name="下一行").click()
    expect(page.locator(".ca-location")).to_have_text("PDF 第 1 页 · 表 1 · 行 2")
    page.reload()
    expect(page.locator(".ca-location")).to_have_text("PDF 第 1 页 · 表 1 · 行 2")
    expect(page.get_by_label("检索修订表")).to_have_value("展期")
    expect(page.get_by_role("button", name="下一行")).to_be_disabled()
    page.locator(".ca-links").get_by_text("版本演进").click()
    expect(page.locator(".cl-target")).to_have_count(1)
    page.locator(".cl-target .cl-to-amendments").click()
    expect(page.get_by_label("修订表原件")).to_have_value(details[1]["id"])
    search = page.get_by_label("检索修订表")
    search.fill("找不到的值")
    search.press("Enter")
    expect(page.locator(".ca-area")).to_contain_text("没有匹配")
    expect(page.locator(".ca-item")).to_have_count(0)
    search.fill("保证金")
    search.press("Enter")
    expect(page.locator(".ca-result")).to_contain_text("1 行匹配")
    rows = export(page, ".ca-area button:has-text('导出匹配行')")
    assert len(rows) == 1 and rows[0]["修订后摘录"].startswith("'=") and rows[0]["修订前摘录"] == ""
    assert rows[0]["存档编号"] == details[1]["id"] and rows[0]["原件定位"] == "PDF 第 1 页 · 表 1 · 行 5"
    assert len(calls) == 3 and not errors, errors

    library["documents"][1].update(fileType="xlsx", pages=0)
    updated = details[1]["table"]
    updated.update(beforeHeading="原合同条款", afterHeading="修改后合同条款", noteHeading="修订说明", noteColumn=4)
    for i, r in enumerate(updated["rows"]):
        r.update(action="", label="", page=0, note="调整口径" if i == 0 else "=范围澄清<img src=x>")
    page.goto(PAGE + "?view=contracts&category=amendments&q=范围澄清")
    expect(page.locator(".ca-explanation p")).to_have_text("=范围澄清<img src=x>")
    expect(page.locator(".ca-explanation strong")).to_contain_text("第 4 列")
    expect(page.locator(".ca-before")).to_contain_text("未单列变更类型")
    expect(page.locator(".ca-item ins, .ca-item del, .ca-item img")).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    rows = export(page, ".ca-area button:has-text('导出匹配行')")
    assert len(rows) == 1 and rows[0]["修订说明"] == "'=范围澄清<img src=x>"
    assert rows[0]["说明列号"] == "4" and rows[0]["原表标注"] == rows[0]["修订前摘录"] == ""
    page.reload()
    expect(page.locator(".ca-result")).to_contain_text("1 行匹配")
    assert not errors
    page.locator(".ca-pick").click()
    pair = page.get_by_role("button", name="并排对读")
    expect(pair).to_be_disabled()
    page.get_by_label("检索修订表").fill("没有结果的查询")
    page.get_by_label("检索修订表").press("Enter")
    expect(page.locator(".ca-picks")).to_contain_text("已选 1 / 4")
    page.locator(".ca-topics").get_by_text("展期").click()
    page.locator(".ca-pick").click()
    expect(pair).to_be_enabled()
    page.reload()
    pair.click()
    table = page.get_by_role("table", name="已选修订行对读")
    expect(table.locator("thead th")).to_have_count(3)
    expect(table.locator("tbody th")).to_have_text(["原件","修订前","修订后","修订说明"])
    expect(table.locator("tbody tr").nth(1).locator("td").first).to_contain_text("此格留空")
    expect(table.locator("tbody tr").last.locator("td").first).to_contain_text("=范围澄清<img src=x>")
    expect(table.locator("tbody tr").last.locator("td").last).to_contain_text("未单列说明")
    expect(table.locator("img")).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth + 1")
    link = page.url
    assert "tab=across" in link and "scope=" in link
    page.reload()
    expect(table.locator(".cl-download")).to_have_count(2)
    rows = export(page, "button:has-text('导出已选行')")
    assert [r["存档编号"] for r in rows] == [details[1]["id"], details[0]["id"]]
    assert rows[0]["修订说明"] == "'=范围澄清<img src=x>" and rows[1]["修订说明"] == ""
    assert rows[1]["修订前列号"] == "3" and rows[1]["修订后列号"] == "2"
    table.get_by_text("定位原行").first.click()
    expect(page.locator(".ca-explanation p")).to_have_text("=范围澄清<img src=x>")
    page.locator(".ca-pick").click()
    expect(pair).to_be_disabled()
    page.locator(".ca-picks").get_by_text("清空已选行").click()
    expect(page.locator(".ca-picks")).to_be_hidden()
    assert "scope=" not in page.url
    page.goto(link.replace("1"*64,"a"*64))
    expect(page.locator(".cl-pane")).to_contain_text("版本变化")
    expect(table).to_have_count(0)
    page.goto(PAGE + "?view=contracts&category=amendments&name=missing")
    expect(page.locator(".cl-pane")).to_contain_text("没有链接指定的修订位置")
    expect(page.locator(".ca-area")).to_have_count(0)
    page.get_by_text("查看全部修订").click()
    expect(page.locator(".ca-result")).to_contain_text("4 行匹配")
    # A separate basis column exists, even on rows where the source left it blank.
    updated.update(format="margin-amendments/3", beforeHeading="修订前", afterHeading="修订后",
                   noteHeading="修订依据或原因", beforeColumn=5, afterColumn=7, noteColumn=9)
    updated["rows"][0].update(row=4, before="原条约定确认期限", after="", note="")
    page.goto(PAGE + "?view=contracts&category=amendments&q=确认期限")
    expect(page.locator(".ca-explanation strong")).to_have_text("修订依据或原因 · 原表第 9 列")
    expect(page.locator(".ca-explanation p")).to_have_text("原表此格留空")
    expect(page.locator(".ca-after")).to_contain_text("未单列变更类型")
    expect(page.locator(".ca-item ins, .ca-item del")).to_have_count(0)
    rows = export(page, ".ca-area button:has-text('导出匹配行')")
    assert len(rows) == 1 and rows[0]["说明列号"] == "9" and rows[0]["修订说明"] == ""
    assert rows[0]["修订后摘录"] == rows[0]["原表标注"] == ""
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
        for width in (1440, 390, 320):
            check(browser, width)
            chronology(browser, width)
            revisions(browser, width)
            outline_check(browser, width)
            changes(browser, width)
            calendar_dates(browser, width)
            searches(browser, width)
        failure(browser)
        optional_script(browser)
        edition_guards(browser)
        browser.close()
