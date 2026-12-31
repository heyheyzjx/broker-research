"""启动 scripts/preview.py 后检查首屏请求、搜索与导出、版本排版。"""
from csv import reader
from pathlib import Path
from shutil import which
import os

demo_origin = "http://127.0.0.1:" + os.environ.get("DEMO_PORT", "3000")
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright

def check_table_edges(page, selector):
    box = page.locator(selector).first
    assert box.get_attribute("tabindex") == "0" and box.get_attribute("aria-label")
    if page.viewport_size["width"] == 390 and selector == ".matrix-scroll":
        nav = box.locator(".column-nav")
        nav.wait_for()
        assert nav.locator(".column-range").inner_text() == "1–2 / 3"
        assert nav.locator('[data-shift="-1"]').is_disabled()
        nav.locator('[data-shift="1"]').click()
        assert nav.locator(".column-range").inner_text() == "2–3 / 3"
        assert nav.locator('[data-shift="1"]').is_disabled()
        nav.locator('[data-shift="-1"]').click()
        assert box.evaluate("e=>Math.abs(e.scrollLeft) <= 1")
    assert box.evaluate("""e => {
        e.scrollTop=e.scrollHeight;
        e.scrollLeft=e.scrollWidth;
        const area=e.getBoundingClientRect(), last=e.querySelector('tbody tr:last-child');
        const header=e.querySelector('thead th:last-child').getBoundingClientRect();
        const label=last.firstElementChild.getBoundingClientRect(), right=last.lastElementChild.getBoundingClientRect();
        const ok=e.scrollTop>0 && Math.abs(header.top-area.top)<=2 && Math.abs(label.left-area.left)<=2 &&
            Math.abs(header.left-right.left)<=1 && label.top>=header.bottom && right.right<=area.right+1;
        e.scrollTo(0,0);
        return ok;
    }""")


def check_directory(page, tab, filter_id):
    index = page.locator(f"#{tab}-index")
    cards = page.locator(f"#panel-{tab} .release-layout article.release-row")
    total = cards.count()
    assert total > 1
    expect(index.locator("[data-jump]")).to_have_count(total)
    expect(index.locator("option")).to_have_count(total + 1)
    current_url = page.url
    for number in (total - 1, 0):
        if index.locator("select").is_visible():
            index.locator("select").select_option(str(number))
        else:
            index.locator(f'[data-jump="{number}"] span').click()
        card = cards.nth(number)
        expect(card).to_be_focused()
        expect(card).to_be_in_viewport()
        assert page.url == current_url
        if index.locator("select").is_visible():
            assert index.evaluate("""nav => {
                const b = nav.getBoundingClientRect();
                return nav.contains(document.elementFromPoint(b.left+25, b.top+b.height/2))
                    && b.bottom <= document.activeElement.getBoundingClientRect().top + 1;
            }""")
    index.locator("[data-top]").click()
    field = page.locator(filter_id)
    expect(field).to_be_focused()
    assert field.evaluate("""el => {
        const b = el.getBoundingClientRect();
        return el === document.elementFromPoint(b.left+b.width/2, b.top+b.height/2);
    }""")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


base = demo_origin + "/broker-"
with sync_playwright() as pw, TemporaryDirectory() as tmp:
    browser = pw.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
    for width in (1920, 390):
        page = browser.new_page(viewport=dict(width=width, height=960))
        page.set_default_timeout(5000)
        calls, errors = [], []
        page.on("request", lambda r: calls.append(r.url))
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base+"terminal.html?tab=compare")
        page.wait_for_selector("#compare-app-picker button")
        assert not any("/features/matrix" in url for url in calls)
        for name in ("SYZQ", "云岫通"):
            page.fill("#compare-search", name)
            page.press("#compare-search", "Enter")
        assert not any("/features/matrix" in url for url in calls)
        page.click('#compare-selected [data-action="base"]')
        assert "云岫通" in page.inner_text("#compare-selected tbody tr:first-child")
        page.click('#compare-selected [data-action="base"]')
        page.click("#compare-start")
        page.wait_for_selector(".compare-table")
        assert page.locator(".compare-table [data-feature]").count() == 49
        assert page.locator(".compare-table").first.locator("thead th.app-heading").count() == 2
        assert page.locator(".compare-table tbody th[scope=row]").count() == 49
        assert "trade_ipo" not in page.text_content("#compare-content")
        assert "appKeys=demo-1%2Cdemo-0" in next(url for url in calls if "matrix?" in url)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        # 同组换基准、调整后直接返回都沿用原始证据。
        page.click('#compare-selected [data-action="base"]')
        assert "云岫通" in page.inner_text("#compare-selected tbody tr:first-child")
        assert "云岫通" in page.locator(".compare-table .app-heading").first.inner_text()
        page.click('#compare-selected [data-action="base"]')
        page.click("#compare-start")
        page.click("#compare-start")
        page.wait_for_selector(".compare-table")
        assert sum("/features/matrix?" in url for url in calls) == 1
        with page.expect_download() as file:
            page.click("#compare-export")
        csv = Path(tmp)/"apps.csv"
        file.value.save_as(csv)
        assert "trade_ipo" not in csv.read_text() and "margin_contract" in csv.read_text()
        assert "对比结果" in csv.read_text()
        assert "待核实公众号线索数" in csv.read_text()
        assert "https://mp.weixin.qq.com/s/demo-contract" in csv.read_text()
        clue = page.locator('.compare-table [data-feature-key="margin_contract"][data-app-key="demo-1"]')
        assert "待核实" in clue.inner_text() and "未披露" not in clue.inner_text()
        assert "已覆盖" not in clue.inner_text() and "未披露" not in clue.get_attribute("aria-label")
        assert "点击合约查询" in clue.inner_text()
        fills = page.locator('.compare-table [data-feature-key="margin_fills"][data-app-key="demo-1"]')
        assert "待核实" in fills.inner_text() and "信用历史成交支持2009年以来数据" in fills.inner_text()
        assert "信用历史成交支持2009年以来数据" in csv.read_text()
        page.check("#compare-margin-only")
        assert page.locator(".compare-table [data-feature]").count() == 25
        assert page.locator('.compare-table [data-feature="margin_calculator"]').count() == 1
        check_table_edges(page, ".compare-scroll")
        with page.expect_download() as margin_file:
            page.click("#compare-export")
        margin_csv = Path(tmp) / "margin.csv"
        margin_file.value.save_as(margin_csv)
        assert "margin_positions" in margin_csv.read_text() and "trade_grid" not in margin_csv.read_text()
        page.uncheck("#compare-margin-only")
        page.select_option("#compare-scope", "material")
        assert 0 < page.locator(".compare-table [data-feature]").count() < 49
        page.select_option("#compare-scope", "status")
        assert "未披露" not in page.inner_text("#compare-content")
        page.select_option("#compare-scope", "all")
        assert page.locator(".compare-table [data-feature]").count() == 49
        assert not page.locator(".scope-select").count()
        page.locator("#compare-selected [data-action=remove]").first.click()
        assert page.is_disabled("#compare-export") and not page.is_visible(".compare-table")
        page.click('[data-tab="matrix"]')
        page.wait_for_selector(".matrix-table")
        assert "trade_ipo" not in page.text_content("#matrix-content")
        assert page.locator(".matrix-table [data-feature]").count() == 49
        assert page.locator(".matrix-table tbody th[scope=row]").count() == 49
        assert page.locator(".matrix-table").first.locator("thead th.app-heading").count() == 3
        check_table_edges(page, ".matrix-scroll")
        with page.expect_download() as matrix_file:
            page.click("#matrix-export")
        with Path(matrix_file.value.path()).open(encoding="utf-8-sig", newline="") as stream:
            rows = list(reader(stream))
        assert len(rows) == 52 and all(len(r) == 4 for r in rows)
        assert set(rows[2][1:]) == {"demo-0", "demo-1", "demo-2"}
        page.locator(".matrix-table [data-pick=demo-1]").first.click()
        assert page.is_disabled("#picks-compare")
        page.locator(".matrix-table [data-pick=demo-2]").first.click()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.click("#picks-compare")
        page.wait_for_selector(".compare-table")
        assert page.input_value("#compare-scope") == "material"
        assert page.locator(".compare-table [data-feature=trade_grid]").count() == 1
        page.select_option("#compare-scope", "leads")
        assert page.locator(".compare-table [data-feature=trade_grid]").count() == 1
        page.select_option("#compare-scope", "unknown")
        assert "待核实" not in page.inner_text("#compare-content")
        page.click('[data-tab="matrix"]')
        page.click("#picks-clear")
        assert page.is_hidden("#matrix-picks")
        page.click('[data-row-focus="margin_contract"]')
        assert page.input_value("#matrix-feature") == "margin_contract"
        assert page.locator(".matrix-table [data-feature]").count() == 1
        assert page.locator(".matrix-table .app-heading").count() == 2
        page.click("#matrix-compare")
        page.wait_for_selector(".compare-table [data-feature=margin_contract]")
        assert page.input_value("#compare-feature") == "margin_contract"
        assert "featureKey=margin_contract" in page.url
        assert page.locator(".compare-table [data-feature]").count() == 1
        assert page.locator(".compare-table .app-heading").count() == 2
        page.select_option("#compare-feature", "")
        page.select_option("#compare-scope", "multiple")
        assert page.locator(".compare-table [data-feature=margin_contract]").count() == 1
        assert page.locator(".compare-table [data-feature=trade_grid]").count() == 0
        page.click('[data-tab="matrix"]')
        page.select_option("#matrix-feature", "")
        page.check("#matrix-material")
        assert 0 < page.locator(".matrix-table tbody th").count() < 49
        grid = page.locator('.matrix-table [data-app-key=demo-2][data-feature-key=trade_grid]')
        assert "待核实" in grid.inner_text() and "新增智能网格策略" in grid.inner_text()
        grid.click()
        page.wait_for_selector("#store-clues article")
        assert "新增智能网格策略" in page.inner_text("#store-clues")
        timeline_calls = [u for u in calls if "/features/timeline?" in u]
        page.fill("#evolution-search", "无此版本")
        assert not page.is_visible("#store-clues") and page.is_disabled("#evolution-export")
        page.fill("#evolution-search", "智能网格")
        page.select_option("#evolution-source", "wechat")
        assert not page.is_visible("#store-clues")
        page.select_option("#evolution-source", "store")
        assert page.locator("#store-clues article").count() == 1
        with page.expect_download() as versions:
            page.click("#evolution-export")
        content = Path(versions.value.path()).read_text(encoding="utf-8-sig")
        assert "新增智能网格策略" in content and "1.3" in content
        assert timeline_calls == [u for u in calls if "/features/timeline?" in u]
        page.click('#store-clues [data-version="1.3"]')
        page.wait_for_selector("#versions-content .release-row")
        assert page.is_hidden('#version-export')  # 预览不访问正式导出接口
        assert page.input_value("#version-search") == "v1.3"
        assert page.locator("#versions-content .release-row").count() == 1
        assert "历史补录" in page.inner_text("#versions-content")
        assert "appKey=demo-2" in page.url and "version=1.3" in page.url
        page.reload()
        page.wait_for_selector("#versions-content .release-row")
        assert page.is_hidden('#version-export')  # 预览不访问正式导出接口
        assert page.input_value("#version-search") == "v1.3"
        assert page.input_value("#version-app") == "demo-2"
        page.fill("#version-search", "internal-keyword")
        assert "internal-keyword" not in page.url and "version=" not in page.url
        page.goto(base+"terminal.html?tab=compare&appKeys=demo-0%2Cdemo-1&featureKey=margin_contract&margin=1&scope=multiple")
        page.wait_for_selector(".compare-table [data-feature=margin_contract]")
        assert page.locator(".compare-table [data-feature]").count() == 1
        assert page.is_checked("#compare-margin-only") and page.input_value("#compare-scope") == "multiple"
        page.click('[data-tab="matrix"]')
        page.uncheck("#matrix-material")
        page.fill("#matrix-search", "松屿")
        # 对比页只加载已选应用。切回矩阵后，全量请求可能晚于输入完成。
        headings = page.locator(".matrix-table").first.locator(".app-heading")
        expect(headings).to_have_count(1)
        expect(headings).to_contain_text("松屿")
        page.click('.matrix-table [data-app-key=demo-1][data-feature-key=margin_contract]')
        page.wait_for_selector('#wechat-clues a')
        assert "松屿证券 APP 新增两融合约查询" in page.inner_text("#wechat-clues")
        assert "松屿证券 · 原文" in page.inner_text("#wechat-clues")
        assert "登录掌上松屿，在信用账户点击合约查询" in page.inner_text("#wechat-clues")
        assert "0" in page.inner_text("#evo-stats")
        assert not page.locator("#evolution-content .release-row").count()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.goto(base+"terminal.html?tab=evolution&featureKey=margin_contract")
        page.wait_for_selector("#evolution-index")
        index = page.locator("#evolution-index")
        expect(index.locator("strong")).to_have_text(["已确认版本", "商店原文 · 待核实", "公众号线索 · 待核实"])
        timeline_calls = [u for u in calls if "/features/timeline?" in u]
        check_directory(page, "evolution", "#evolution-feature")
        assert timeline_calls == [u for u in calls if "/features/timeline?" in u]
        page.fill("#evolution-search", "没有对应线索")
        expect(index).to_be_hidden()
        expect(index.locator("[data-jump]")).to_have_count(0)
        page.goto(base+"terminal.html?tab=stores")
        page.wait_for_selector("#versions-content .release-row")
        check_directory(page, "versions", "#version-broker")
        assert page.locator("#version-app option").count() == 4
        assert not page.locator("#manual-form, #dual-only").count()
        page.fill("#version-search", "合约")
        assert page.locator("#versions-content .release-row").count() == 2
        expect(page.locator("#versions-index [data-jump]")).to_have_count(2)
        page.fill("#version-search", "")
        page.select_option("#version-feature", "trade_grid")
        page.wait_for_selector("#versions-content .version-feature-tag")
        assert "待核实" in page.inner_text("#versions-content")
        page.click("#versions-content .version-feature-tag")
        page.wait_for_selector("#store-clues article")
        assert page.input_value("#evolution-app") == "demo-2"
        page.select_option("#evolution-app", "demo-1")
        assert not page.is_visible("#store-clues")
        page.select_option("#evolution-app", "")
        assert page.is_visible("#store-clues")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.goto(base+"terminal.html?tab=versions&appKey=demo-0&store=xiaomi")
        page.wait_for_selector("#versions-content .release-row")
        assert "小米应用商店" in page.inner_text("#versions-content")
        assert not any("/apps/channels?" in u for u in calls)
        page.click("#read-channels")
        page.wait_for_selector(".channel-grid section")
        assert page.locator(".channel-grid section").count() == 3
        assert "应用宝" in page.inner_text("#channel-body")
        assert "仅有版本信息" in page.inner_text("#channel-body")
        assert "与 iOS v5.0" in page.inner_text("#channel-body")
        page.click("button.channel-same")
        page.wait_for_selector("#versions-content .release-row")
        assert page.input_value("#version-store") == "app_store"
        assert page.input_value("#version-search") == "v5.0"
        page.select_option("#version-store", "all")
        page.wait_for_selector("#versions-content .release-store:text('应用宝')")
        assert page.input_value("#version-search") == ""
        for name in ("小米应用商店", "应用宝"):
            page.locator("#versions-content article").filter(has_text=name).first.locator("input").check()
        check_directory(page, "versions", "#version-broker")
        expect(page.locator("[data-version-id]:checked")).to_have_count(2)
        page.click("#compare-versions")
        assert "小米应用商店" in page.inner_text("#diff-text") and "应用宝" in page.inner_text("#diff-text")
        page.click("#diff-dialog form button")
        page.click("#read-channels")
        page.click("#channel-dialog [data-store=tencent]")
        page.wait_for_selector("#versions-content .release-row")
        assert "store=tencent" in page.url and "version=5.2.2" in page.url
        assert sum("/apps/channels?" in u for u in calls) == 1
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.goto(base+"versions.html")
        page.wait_for_url(demo_origin + "/admin-versions.html")
        page.wait_for_selector(".ver-change")
        assert not any("/assets/releases.json" in url for url in calls)
        assert any("/api/admin/releases" in url for url in calls)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert page.evaluate("""[...document.querySelectorAll('.ver-changes')].every(
            grid => Math.max(...[...grid.children].map(x=>x.getBoundingClientRect().right))
                >= grid.getBoundingClientRect().right-2)""")
        assert not errors, errors
        print("终端按需加载、筛选、导出和版本记录通过",width)
        page.close()
    browser.close()
