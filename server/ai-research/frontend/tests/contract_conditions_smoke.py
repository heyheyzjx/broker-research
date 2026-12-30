"""Approved synthetic text only. No remote access."""
from copy import deepcopy
from shutil import which
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from contract_library_smoke import API, INDEX, PAGE, export, fixture


def sample():
    data, library, texts = fixture()
    key = "c" * 64
    library.update(searchKey=key)
    report = dict(checked=library["checked"], searchKey=key, documents=[])
    for i, d in enumerate(library["documents"][:11]):
        uid = d["id"]
        d.update(readingKey=uid * 2, kind="contract", state="indexed", count=4, conditionCount=2,
                 title="=测试<img src=x>" if i == 0 else "合同" + str(i), published=f"2025-01-{12-i:02}")
        detail = texts[uid] = deepcopy(texts[format(3, "032x")])
        detail.update(id=uid, readingKey=d["readingKey"], pages=6)
        duration = "每次展期不超过180天（自然日）" if i == 0 else "每次展期不超过6个月"
        before, after = "维持担保比例超过250％", "提取后维持担保比例不得低于提取线"
        terms = [dict(topic="renewal", ordinal=2, quote="按本合同约定，" + duration + "。", label="第2条",
                      firstPage=2, lastPage=3,
                      marks=[dict(text=duration, role="term", unit="months" if i else "calendar")]),
                 dict(topic="withdrawal", ordinal=3, quote=before + "，可申请提取担保物。" + after + "。",
                      label="第3条", firstPage=3, lastPage=3,
                      marks=[dict(text=before, role="before", unit="percent"),
                             dict(text=after, role="after", unit="line")])]
        trigger = "维持担保比例低于补仓线时"
        response = "甲方须在T+1日14:30前追加担保物" if i < 2 else "甲方须在次一交易日内补充担保物"
        terms.append(dict(topic="cure", ordinal=4, label="第4条", firstPage=4, lastPage=4,
                          trigger=trigger, response=response, quote=f"当{trigger}，按约通知，{response}。",
                          marks=[dict(role="trigger", unit="basis", text=trigger),
                                 dict(role="response", unit="clock" if i < 2 else "session", text=response)]))
        rate = "融资年利率÷365" if i < 2 else "融资日利率"
        terms.append(dict(topic="interest", ordinal=1, label="第1条", firstPage=1, lastPage=1,
                          quote="融资利息=融资金额×" + rate,
                          marks=[dict(text="融资金额", role="principal", unit="operand"),
                                 dict(text=rate, role="rate", unit="per365" if i < 2 else "daily")]))
        d["conditionCount"] = len(terms)
        for t in terms:
            detail["clauses"][t["ordinal"] - 1]["body"] = t["label"] + " 申请。" + t["quote"]
        report["documents"].append(dict(id=uid, readingKey=d["readingKey"], items=terms))
    return data, library, report, texts


def check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 810}, accept_downloads=True)
    page.set_default_timeout(6500)
    data, library, report, texts = sample()
    calls, errors = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "/*", lambda r: r.fulfill(json=texts[r.request.url.rsplit("/", 1)[1]]))

    def lookup(r):
        calls.append(r.request.url)
        r.fulfill(json=report)

    page.route(INDEX + "?conditions=true", lookup)
    btn = lambda name: page.get_by_role("button", name=name, exact=True)
    page.goto(PAGE + "?view=contracts&category=compare")
    expect(btn("关键条件对读")).to_be_visible()
    assert not calls
    btn("关键条件对读").click()
    view, tray = page.locator(".cc-view"), page.locator(".cc-picked")
    expect(view).to_contain_text("11 份 / 2 家")
    assert len(calls) == 1 and page.locator(".cc-view img").count() == 0
    page.get_by_label("条文口径").select_option("calendar")
    expect(view.locator(".cc-quote")).to_have_count(1)
    exported = export(page, ".cc-view .cl-file-count button")
    assert len(exported) == 1 and exported[0]["原件"] == "'=测试<img src=x>"
    btn("加入对读").first.click()
    btn("清空筛选").click()
    btn("下一页").click()
    btn("加入对读").first.click()
    btn("并排对读").click()
    expect(tray.locator("mark")).to_have_count(2)
    expected = parse_qs(urlsplit(page.url).query)["tag"][0].split(".")
    assert len(expected) == 2
    assert "追保触发原话" not in exported[0]
    btn("融资计息 · 11 份").click()
    page.get_by_label("条文口径").select_option("per365")
    expect(view.locator(".cc-quote")).to_have_count(2)
    for button in view.locator(".co-item .cl-action").all():
        button.click()
    btn("并排对读").click()
    expect(tray.locator("mark.cc-rate")).to_have_count(2)
    expect(tray.locator("mark.cc-principal")).to_have_count(2)
    expect(tray).to_contain_text("求和符号")
    values = export(page, ".cc-view .cl-file-count button")
    assert len(values) == 2 and all(v["利率与折算原文"] == "融资年利率÷365" for v in values)
    btn("追保期限 · 11 份").click()
    page.get_by_label("条文口径").select_option("clock")
    expect(view.locator(".cc-quote")).to_have_count(2)
    expect(view).to_contain_text("通知日、平仓日另看原文")
    for button in view.locator(".co-item .cl-action").all():
        button.click()
    btn("并排对读").click()
    expect(tray.locator("mark.cc-response")).to_have_count(2)
    expect(tray.locator("mark.cc-trigger")).to_have_count(2)
    paired = export(page, "button:text-is('导出已选')")
    assert len(paired) == 2
    assert all(r["追保触发原话"] == "维持担保比例低于补仓线时" and "14:30前" in r["补足或恢复期限原话"] for r in paired)
    cure_link = page.url
    btn("提取担保物 · 11 份").click()
    expect(tray).to_contain_text("已选 0")
    query = page.get_by_label("筛选条件原文")
    query.fill("250%")
    query.press("Enter")
    for _ in range(4):
        view.locator(".co-item button[aria-pressed=false]").first.click()
    expect(btn("加入对读").first).to_be_disabled()
    btn("并排对读").click()
    expect(tray.locator("thead th")).to_have_count(5)
    expect(tray.locator("mark.cc-before")).to_have_count(4)
    expect(tray.locator("mark.cc-after")).to_have_count(4)
    if width <= 390:
        tray.locator(".co-jumps button").last.click()
        expect(tray.locator("thead th").last).to_be_in_viewport()
        assert tray.locator("thead th").last.bounding_box()["y"] > 50
        page.wait_for_function("() => {const e = document.querySelector('.cc-picked .co-scroll'); "
                               "return e.scrollWidth - e.scrollLeft - e.clientWidth <= 2}")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    btn("合约展期 · 11 份").click()
    expect(tray).to_contain_text("已选 2")
    page.reload()
    selected = export(page, "button:text-is('导出已选')")
    assert ["d-" + uid for uid in expected] == [r["存档编号"] for r in selected]
    btn("对比整条").click()
    expect(page.locator(".cl-reading .cl-reading-head")).to_have_count(2)
    assert page.locator(".cl-part").evaluate_all("els=>els.map(e=>e.value)") == ["a2", "a2"]
    btn("返回关键条件对读").click()
    expect(tray.locator("thead th")).to_have_count(3)
    link = page.url
    # A permalink restores one topic. Switching in place retains each list until a page load.
    page.goto(cure_link)
    page.reload()
    expect(tray.locator("mark.cc-response")).to_have_count(2)
    expect(page.get_by_label("条文口径")).to_have_value("clock")
    btn("合约展期 · 11 份").click()
    expect(tray).to_contain_text("已选 0")
    page.goto(link.replace("c" * 64, "b" * 64))
    expect(page.locator(".cl-pane")).to_contain_text("存档批次已变")
    expect(tray).to_contain_text("已选 0")
    btn("版本条件一览").click()
    if width < 500:
        topics = page.locator(".cc-topics button")
        assert topics.evaluate_all("els=>els.every(b=>b.offsetHeight<=60 && b.offsetWidth>=112)")
        assert topics.last.bounding_box()["width"] > topics.first.bounding_box()["width"] * 1.9
    cards = page.locator(".cm-preview")
    expect(cards).to_have_count(8)
    btn("查看更多版本").click()
    expect(cards).to_have_count(9)
    cards.first.locator("button").click()
    expect(view.locator(".cm-total")).to_contain_text("摘录不同")
    btn("全部版本组").click()
    expect(cards).to_have_count(8)
    page.get_by_label("一览券商").select_option(library["documents"][0]["legal"])
    matrix = page.get_by_role("region", name="同一券商版本条件一览")
    expect(matrix.locator("tbody tr")).to_have_count(5)
    expect(matrix.locator("thead th")).to_have_count(3)
    assert not matrix.locator("img").count()
    first = [d["id"] for d in library["documents"][:2]]
    assert parse_qs(urlsplit(page.url).query)["tag"][0].split(".") == first
    btn("交换主看和参照").click()
    saved = page.url
    page.reload()
    expect(page.get_by_label("主看版本", exact=True)).to_have_value(first[1])
    assert page.get_by_label("参照版本", exact=True).input_value() == first[0]
    out = export(page, "button:text-is('导出版本条件')")
    assert len(out) == 8 and out[0]["存档编号"] == "d-" + first[1]
    if width < 500:
        btn("转到参照版本").click()
        expect(matrix).to_be_visible()
        page.wait_for_function("() => {const e = document.querySelector('.cm-pair .co-scroll'); "
                               "return e.scrollLeft > 0 && e.scrollWidth - e.scrollLeft - e.clientWidth <= 2}")
        btn("转到主看版本").click()
    btn("追保期限整条对比").click()
    expect(page.locator(".cl-reading .cl-reading-head")).to_have_count(2)
    assert page.locator(".cl-part").evaluate_all("els=>els.map(e=>e.value)") == ["a4", "a4"]
    btn("返回关键条件对读").click()
    expect(page.get_by_label("主看版本", exact=True)).to_have_value(first[1])
    page.get_by_label("参照版本", exact=True).select_option("")
    expect(matrix.locator("thead th")).to_have_count(2)
    page.reload()
    expect(matrix.locator("thead th")).to_have_count(2)
    page.goto(saved.replace(first[0], library["documents"][10]["id"]))
    expect(view).to_contain_text("指定版本无法核对")
    expect(matrix).to_have_count(0)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    # The same view accepts four-topic archives and those with a fifth,
    # reviewed repayment context. Reload from the edition link in each case.
    for i, packet in enumerate(report["documents"]):
        d = next(x for x in library["documents"] if x["id"] == packet["id"])
        phrase = "选择卖券还款方式" if i < 2 else "选择“现金直接还款”方式"
        quote = ("甲方" + phrase + "卖出信用账户内证券所得资金，按到期先后依次偿还。" if i < 2 else
                 "甲方" + phrase + "偿还融资负债的，将按照融资“先发生先偿还”的原则逐笔偿还。")
        packet["items"].append(dict(topic="repayment", ordinal=1, label="第1条", firstPage=1, lastPage=1,
                                    quote=quote, marks=[dict(text=phrase, role="scenario",
                                                             unit="sale" if i < 2 else "cash")]))
        d["conditionCount"] += 1
        texts[d["id"]]["clauses"][0]["body"] += "。" + quote
    page.goto(saved)
    expect(matrix.locator("tbody tr")).to_have_count(6)
    expect(matrix).to_contain_text("融资还款")
    btn("融资还款 · 11 份").click()
    if width < 500:
        assert topics.evaluate_all("els=>els.length===6 && els.every(b=>b.offsetHeight<=60 && b.offsetWidth>=112)")
    page.get_by_label("条文口径").select_option("sale")
    expect(view.locator(".cc-quote")).to_have_count(2)
    out = export(page, ".cc-view .cl-file-count button")
    assert len(out) == 2 and all(r["还款场景原话"] == "选择卖券还款方式" for r in out)
    for _ in range(2):
        view.locator(".co-item button[aria-pressed=false]").first.click()
    btn("并排对读").click()
    page.reload()
    expect(tray.locator("mark.cc-scenario")).to_have_count(2)
    expect(page.get_by_label("条文口径")).to_have_value("sale")
    expect(page.get_by_role("button", name="强平执行 · 11 份")).to_have_count(0)
    for i, packet in enumerate(report["documents"]):
        d = next(x for x in library["documents"] if x["id"] == packet["id"])
        phrase = "先归还融资债务、后归还融券债务" if i < 3 else "乙方有权自主选择平仓的品种和顺序"
        quote = ("同时存在融资债务和融券债务的，按照" + phrase + "的顺序进行平仓。" if i < 3 else
                 "强制平仓时，" + phrase + "。")
        packet["items"].append(dict(topic="closeout", ordinal=1, label="第1条", firstPage=1, lastPage=1,
                                    quote=quote, marks=[dict(text=phrase, role="execution",
                                                             unit="debts" if i < 3 else "discretion")]))
        d["conditionCount"] += 1
        texts[d["id"]]["clauses"][0]["body"] += quote
    page.goto(saved)
    expect(matrix.locator("tbody tr")).to_have_count(7)
    expect(matrix).to_contain_text("强平执行")
    btn("强平执行 · 11 份").click()
    if width < 500:
        assert topics.evaluate_all("els=>els.length===7 && els.every(b=>b.offsetHeight<=60 && b.offsetWidth>=112)")
    page.get_by_label("条文口径").select_option("debts")
    expect(view.locator(".cc-quote")).to_have_count(3)
    out = export(page, ".cc-view .cl-file-count button")
    assert len(out) == 3 and all(r["强平执行原话"] == "先归还融资债务、后归还融券债务" for r in out)
    for _ in range(2):
        view.locator(".co-item button[aria-pressed=false]").first.click()
    btn("并排对读").click()
    page.reload()
    expect(tray.locator("mark.cc-execution")).to_have_count(2)
    expect(page.get_by_label("条文口径")).to_have_value("debts")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    expect(page.get_by_role("button", name="授信调额 · 11 份")).to_have_count(0)
    ask = "如甲方要求调整其授信额度，应向乙方提交授信额度的调整申请"
    cut = "乙方有权随时调减授信额度"
    notify = "并及时通知甲方"
    cap = "除非甲方申请，乙方不得自行调增甲方授信额度"
    for i, packet in enumerate(report["documents"]):
        d = next(x for x in library["documents"] if x["id"] == packet["id"])
        terms = [("request", ask)] if i % 2 else [("reduce", cut), ("notice", notify), ("increase", cap)]
        quote = ("，".join(text for _, text in terms) + ("。" if i % 2 else "，按约办理。"))
        packet["items"].append(dict(topic="credit", ordinal=1, label="第1条", firstPage=1, lastPage=1,
                                    quote=quote, marks=[dict(text=text, role="creditChange", unit=key)
                                                        for key, text in terms]))
        d["conditionCount"] += 1
        texts[d["id"]]["clauses"][0]["body"] += quote
    page.goto(saved)
    expect(matrix.locator("tbody tr")).to_have_count(8)
    expect(matrix).to_contain_text("授信调额")
    btn("授信调额 · 11 份").click()
    if width < 500:
        assert topics.evaluate_all("els=>els.length===8 && els.every(b=>b.offsetHeight<=60 && b.offsetWidth>=112)")
    scope = page.get_by_label("条文口径")
    for key in ("request", "notice"):
        scope.select_option(key)
        view.locator(".co-item button[aria-pressed=false]").first.click()
    out = export(page, ".cc-view .cl-file-count button")
    assert len(out) == 6 and all(r["结果通知原话"] == notify and r["自行调增限制原话"] == cap for r in out)
    btn("并排对读").click()
    page.reload()
    expect(scope).to_have_value("notice")
    expect(tray.locator("mark.cc-creditChange")).to_have_count(4)
    for label, cells in [("客户申请", [ask, "摘录中未标出"]), ("结果通知", ["摘录中未标出", notify]),
                         ("自行调增限制", ["摘录中未标出", cap])]:
        row = tray.get_by_role("rowheader", name=label, exact=True).locator("..")
        expect(row.locator("td")).to_have_text(cells)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    if width < 500:
        tray.locator(".co-jumps button").last.click()
        expect(tray.locator("thead th").last).to_be_in_viewport()
    expect(page.get_by_role("button", name="融券还券 · 11 份")).to_have_count(0)
    cash = "现金偿还（经乙方同意）"
    next_day = "自次一交易日起"
    for i, packet in enumerate(report["documents"]):
        d = next(x for x in library["documents"] if x["id"] == packet["id"])
        terms = [("buyBack", "买券还券"), ("deliver", "直接还券")]
        if i % 2:
            terms = [("nextSession", next_day), *reversed(terms)]
            quote = "客户融券卖出后，" + next_day + "可通过直接还券或买券还券的方式偿还融券负债。"
        else:
            terms.append(("cashTerms", cash))
            quote = "甲方融券卖出后，可以选择买券还券、直接还券或" + cash + "的方式偿还融券负债。"
        packet["items"].append(dict(topic="shareReturn", ordinal=1, label="第1条", firstPage=1, lastPage=1,
                                    quote=quote, marks=[dict(text=text, role="settlement", unit=key)
                                                        for key, text in terms]))
        d["conditionCount"] += 1
        texts[d["id"]]["clauses"][0]["body"] += quote
    page.goto(saved)
    expect(matrix.locator("tbody tr")).to_have_count(9)
    expect(matrix).to_contain_text("融券还券")
    btn("融券还券 · 11 份").click()
    if width < 500:
        assert topics.evaluate_all("els=>els.length===9 && els.every(b=>b.offsetHeight<=60 && b.offsetWidth>=112)")
    for key in ("nextSession", "cashTerms"):
        scope.select_option(key)
        view.locator(".co-item button[aria-pressed=false]").first.click()
    out = export(page, ".cc-view .cl-file-count button")
    assert len(out) == 6 and all(r["现金偿还条件原话"] == cash and "次一交易日起原话" not in r for r in out)
    btn("并排对读").click()
    page.reload()
    expect(scope).to_have_value("cashTerms")
    expect(tray.locator("mark.cc-settlement")).to_have_count(6)
    for label, cells in [("次一交易日起", [next_day, "摘录中未标出"]),
                         ("现金偿还条件", ["摘录中未标出", cash]),
                         ("买券还券", ["买券还券"] * 2), ("直接还券", ["直接还券"] * 2)]:
        row = tray.get_by_role("rowheader", name=label, exact=True).locator("..")
        expect(row.locator("td")).to_have_text(cells)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    report["searchKey"] = "b" * 64
    page.goto(link)
    expect(page.locator(".cl-pane")).to_contain_text("无法核对条件")
    expect(view).to_have_count(0)
    assert not errors, errors
    page.close()


def check_questions(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 820}, accept_downloads=True)
    page.set_default_timeout(7500)
    data, library, report, texts = sample()
    errors, calls = [], []
    docs = library["documents"][:11]
    other = next(d for d in docs if d["legal"] != docs[0]["legal"])
    selection = [docs[0], other, *[d for d in docs[1:] if d is not other][:2]]
    absent = next(p for p in report["documents"] if p["id"] == other["id"])
    absent["items"] = [item for item in absent["items"] if item["topic"] != "renewal"]
    other["conditionCount"] -= 1
    report["documents"].reverse()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route(API, lambda r: r.fulfill(json=data))
    page.route(INDEX, lambda r: r.fulfill(json=library))
    page.route(INDEX + "/*", lambda r: r.fulfill(json=texts[r.request.url.rsplit("/", 1)[1]]))

    def respond(r):
        calls.append(r.request.url)
        r.fulfill(json=report)

    page.route(INDEX + "?conditions=true", respond)
    btn = lambda name: page.get_by_role("button", name=name, exact=True)
    page.goto(PAGE + "?view=contracts")
    expect(btn("按问题查合同")).to_be_visible()
    assert not calls
    btn("按问题查合同").click()
    view = page.locator(".cc-view")
    expect(view.locator(".cq-menu strong")).to_have_count(8)
    assert len(calls) == 1
    btn("进入融资计息专题").click()
    expect(view).to_contain_text("按融资利息原文对读")
    btn("按问题查合同").click()
    firm = page.get_by_label("问题对读券商")
    version = page.get_by_label("问题对读版本")
    scope = page.get_by_label("聚焦合同问题")
    for doc in selection:
        firm.select_option(doc["legal"])
        version.select_option(doc["id"])
        btn("加入对读").click()
    expect(firm).to_be_disabled()
    expect(view.locator(".cq-picks")).to_contain_text("已选 4 / 4")
    matrix = page.get_by_role("region", name="各版合同按问题对读")
    expect(matrix.locator("tbody tr")).to_have_count(9)
    assert not matrix.locator("img").count()
    row = matrix.locator("tbody tr").nth(1)
    expect(row.locator("td").nth(1)).to_contain_text("本项尚无已核摘录")
    expect(row.locator(".cc-quote")).to_have_count(3)
    expect(btn("对比合约展期整条")).to_have_count(0)
    expect(btn("对比融资计息整条")).to_be_visible()
    jumps = page.locator(".cq-result .co-jumps button")
    assert jumps.last.is_visible() == matrix.evaluate("el=>el.scrollWidth > el.clientWidth+1")
    for i in [0, 1, 2, 3]:
        if jumps.last.is_visible():
            jumps.nth(i).click()
        page.wait_for_function("""i=>{
            const el=document.querySelector('.cq-result .co-scroll');
            const [first,...cols]=[...el.querySelectorAll('thead th')].map(t=>t.getBoundingClientRect());
            const left=first.right,right=el.getBoundingClientRect().left+el.clientWidth;
            const whole=r=>r.left>=left-2 && r.right<=right+2;
            return whole(cols[i]) && cols.every(r=>r.right<=left+2 || r.left>=right-2 || whole(r));
        }""", arg=i)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    entries = export(page, ".cq-tools button:first-of-type")
    assert len(entries) == 32
    assert [r["存档编号"] for r in entries] == ["d-" + d["id"] for d in selection] * 8
    assert entries[1]["核对状态"] == "本项尚无已核摘录" and not entries[1]["原文摘录"]
    assert not entries[0]["主合同"].startswith("=")
    scope.select_option("interest")
    link = page.url
    assert parse_qs(urlsplit(link).query)["scope"] == ["interest"]
    page.reload()
    expect(matrix.locator("tbody tr")).to_have_count(2)
    assert export(page, ".cq-tools button:first-of-type") == entries[12:16]
    btn("对比融资计息整条").click()
    expect(page.locator(".cl-reading .cl-reading-head")).to_have_count(4)
    btn("返回关键条件对读").click()
    expect(scope).to_have_value("interest")
    expect(view.locator(".cq-picks .co-remove")).to_have_count(4)
    view.locator(".cq-picks .co-remove").nth(1).click()
    expect(firm).to_be_enabled()
    assert [r["存档编号"] for r in export(page, ".cq-tools button:first-of-type")] == [
        "d-" + selection[i]["id"] for i in [0, 2, 3]]
    btn("清空版本").click()
    expect(btn("导出问题对读")).to_be_disabled()
    page.goto(link.replace(selection[0]["id"], "f"*32))
    expect(view).to_contain_text("已取消整组选择")
    expect(view.locator(".cq-picks")).to_contain_text("已选 0")
    page.goto(link.replace("c"*64, "a"*64))
    expect(page.locator(".cl-pane")).to_contain_text("存档批次已变")
    expect(view.locator(".cq-picks")).to_contain_text("已选 0")
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
        for width in (1440, 390, 320):
            check(browser, width)
            check_questions(browser, width)
        browser.close()
