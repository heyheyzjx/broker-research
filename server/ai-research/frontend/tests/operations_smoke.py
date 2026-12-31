"""用本地静态文件和合成数据验证管理员概览。需 playwright 与 Chromium。"""
import csv
from mimetypes import guess_type
from pathlib import Path
from shutil import which
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = {
    "feedback": [{"line":"wealth","choice":"margin","articles":4,"votes":8},
                 {"line":"wealth","choice":"useful","articles":1,"votes":2},
                 {"line":"wealth","choice":"irrelevant","articles":1,"votes":1},
                 {"line":"margin","choice":"industry","articles":1,"votes":1}],
    "database": True, "redis": True, "release": "demo", "errors": [],
    "checked_at": "2026-01-01T00:00:00Z",
    "dates": {"市场行情": "2026-01-06", "市场情绪": "2026-01-05"},
    "tasks": [{"name": "心跳", "heartbeat": True, "status": "ok", "today": {"ok": 1000}},
              {"name": "精选同步", "status": "ok", "projected": 0,
               "today": {"ok": 3, "failed": 1, "skipped": 2}}],
    "model": {"gateway":"online","checked":"2026-01-01T00:00:00Z","limit":40,"used":7,"size":4},
    "apps": {"reasons":{"connection":1}, "pending": 1, "processing": 0, "done": 2, "total": 7, "archived": 3, "failed": 1},
    "wechat_enabled": True, "wechat": {"updated": "2026-01-01T00:00:00Z", "total": 18,
        "clues": 3, "accepted": 2, "excluded": 3, "no_feature": 8, "unmatched": 4, "insufficient": 1},
    "selected": {"count": 18}, "backup": {"status": "ok", "late": True},
}


def check(browser, width):
    page = browser.new_page(viewport={"width": width, "height": 850})
    page.set_default_timeout(5000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    data = SAMPLE.copy()
    retries, reviews, searches, coverage, local = [], [], [], [], []
    series = []
    feed_checks = []
    prompts = []
    imported = []

    def accept(dialog):
        prompts.append(dialog.message)
        dialog.accept()

    page.on("dialog", accept)

    def fixture(route):
        url = urlsplit(route.request.url)
        if url.hostname != "localhost":
            return route.abort()
        if url.path == "/api/auth/me":
            return route.fulfill(json={"user": {"is_admin": True, "username": "demo"},
                                       "menus": [{"path": "/admin.html"}]})
        if url.path == "/api/admin/contract-imports":
            firm = "松屿证券股份有限公司"
            if route.request.method == "POST":
                assert route.request.headers["x-contract-action"] == "admin"
                assert route.request.post_data_buffer == b"sample"
                imported.append(dict(name="合同<em>示例.pdf", legal=firm, digest="a"*64, media="pdf",
                                     created="2026-01-01", kind="contract", version="", effective=None,
                                     reviewer=None, note="", count=0, revision=1))
                return route.fulfill(json=[dict(name=imported[0]["name"], status="待复核")])
            return route.fulfill(json=dict(firms=[firm], items=imported, total=len(imported)))
        if url.path == "/api/admin/contract-imports/" + "a"*64:
            if route.request.method == "PUT":
                body = route.request.post_data_json
                assert body["version"] == "2026-A" and body["revision"] == 1
                imported[0].update(body, reviewer=1)
                return route.fulfill(json={"ok": True})
            return route.fulfill(json=dict(imported[0], analysis=dict(sample="", characters=0, clauses=[])))
        if url.path == "/api/admin/operations/feed":
            assert route.request.method == "GET" and not url.query
            feed_checks.append(url.path)
            if len(feed_checks) > 1:
                return route.fulfill(status=503, json={"detail": "hidden"})
            stamp = "2026-01-01T01:02:03Z"
            return route.fulfill(json=dict(
                checked_at=stamp, dispatch_at=stamp, dispatch_ok=stamp, sweep_ok=None, fetch_at=stamp,
                fetched_ok=stamp, arrival_at=stamp, first_card_at="2025-12-22T00:55:00Z", browse_at=stamp, selected_at=None,
                dispatch_failures=0, sources=5, overdue=1, successes=22, failures=2, fetched_sources=4,
                arrived=12, waiting=3, failed=1, unpublished=4, outside_pool=3, search_only=3,
                browseable=2, notes=["示例提示 <img id=untrusted>"]))
        if url.path == "/api/admin/series-coverage":
            assert route.request.method=="GET" and not url.query
            series.append(url.path)
            if len(series)==2:
                return route.fulfill(status=503, json={"detail":"demo"})
            group={"本次信源序号":3,"来源":"松屿证券","已暂停":False,"类别":"融资融券","栏目":"两融小课堂",
                   "最早期号":19,"最晚期号":24,"收录期数":5,"有正文期数":2,"公开入池期数":3,"入池且已选期数":1,
                   "区间内缺号待核实":[20],"已收录但无可用正文":[21,22,23],"已收录但未公开入池":[23,24],
                   "同号多稿":[],"未入池期号与状态":{"23":["无发布记录"],"24":["未满足入池条件"]},
                   "入池但仅搜索":[],"入池但限制原文":[21]}
            return route.fulfill(json={"核对时间":"2026-12-28T08:00:00Z","有候选稿的信源数":3,
                "识别出栏目的信源数":2,"待确认栏目数":1,"原题与展示题冲突数":0,
                "栏目":[group,dict(group, 本次信源序号=4, 类别="APP 功能", 栏目="APP功能介绍", 来源="星芒证券")],
                "未识别出栏目的信源":[{"本次信源序号":5,"来源":"-未登记","已暂停":True}]})
        if url.path == "/api/admin/history-coverage":
            assert route.request.method == "GET" and not url.query
            coverage.append(url.path)
            if len(coverage) == 2:
                return route.fulfill(status=503, json={"detail": "demo"})
            stamp="2026-12-28T08:00:00Z"
            return route.fulfill(json=dict(report="history-d-v1", observed=stamp,
                cutoff="2026-12-23T00:00:00.000Z", total=12040, protected=40, done=9000, pending=3000,
                pool=710, picked=240, grouping=0, recent=0, lastWrite=stamp, lastCall=stamp,
                calls=7200, tokens=23000, metered=7198, reason="limit",
                gaps=[dict(slot=11,name="松屿证券",kind="wechat",route="feed",title=1100,excerpt=100,
                           material=0,count=1200,focus=300),
                      dict(slot=12,name="-网页",kind="web",route="page",title=1798,excerpt=0,
                           material=0,count=1798,focus=1),
                      dict(slot=12,name="-网页",kind="web",route="analysis",title=0,excerpt=0,
                           material=2,count=2,focus=0)]))
        if url.path == "/api/admin/operations/features/local":
            local.append(route.request.method)
            assert not url.query
            if route.request.method == "POST":
                assert route.request.headers.get("x-feature-reuse") == "a"*64
                if local.count("POST") == 1:
                    return route.fulfill(status=409, json={"detail":"demo"})
                return route.fulfill(json={"applied":1,"empty":0,"features":2})
            group = dict(failed=3, verified=1, review=1, generic=0, model=1, signals=2, margin=1, withNotes=3)
            return route.fulfill(json=dict(totals=group, reasons={"http_404":2,"format":1}, digest="a"*64,
                                           groups=[dict(group, reasons={"http_404":2,"format":1}, broker="测试券商", name="测试交易终端")],
                                           batch=1, features=2, empty=0))
        if url.path == "/api/admin/operations/features/retry":
            retries.append((route.request.method, route.request.headers.get("x-feature-retry")))
            return route.fulfill(json={"requested":True})
        if url.path == "/api/admin/operations":
            return route.fulfill(json=data)
        if url.path == "/api/admin/source-review":
            assert route.request.method == "GET"
            reviews.append(url.path)
            row = {"app":"样例终端", "track":"1234", "issuer":"某证券", "scheme":"https", "host":"example.com",
                   "app_key":"app-cc", "margin":2, "sample":{"label":"信用合约", "version":"5.22.0",
                                                "store":"app_store", "quote":"更新信用合约查询"}}
            other = dict(row, app="其他终端", margin=0, sample=None)
            org = {"name":"某证券", "apps":[row,other], "site":True, "https":True, "margin":True}
            accounts = [{"name":f"样例 {i}", "status":"backup", "group":"wealth"} for i in range(12)]
            accounts.append({"name":'课堂" 甲', "group":"margin", "note":"<em>发布主体</em>", "status":"review_overlap"})
            return route.fulfill(json={"domains":1, "observed":"2026-12-27", "organizations":[org], "accounts":accounts})
        if url.path == "/api/admin/aihot/sources":
            assert route.request.method == "GET"
            searches.append(url.query)
            return route.fulfill(json={"totals": {"enabled": 7, "total": 8, "failing": 1}})
        if url.path.startswith("/api/"):
            return route.fulfill(json=[])
        file = ROOT / url.path.lstrip("/")
        if file.is_file() and ROOT in file.resolve().parents:
            return route.fulfill(path=str(file), content_type=guess_type(file.name)[0])
        route.abort()

    page.route("**/*", fixture)
    page.goto("http://localhost/admin.html")
    page.get_by_text("75.0%").wait_for()
    page.get_by_text("7 / 8 已启用").wait_for()
    page.get_by_text("投影 0").wait_for()
    assert "不相关占比 · 33.3%" in page.locator("#ops-feedback .quality-summary").inner_text()
    assert "暂无相关性评价" in page.locator("#ops-feedback .quality-summary").inner_text()
    assert "财富管理 · 建议归入融资融券" in page.locator("#ops-feedback").inner_text()
    assert "仅存档 3" in page.locator("#ops-cards").inner_text()
    assert "超过 36 小时" in page.locator("#ops-cards").inner_text()
    assert "早于行情" in page.locator("#ops-dates").inner_text()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not feed_checks
    page.click("#feed-check")
    page.wait_for_selector("#feed-snapshot li")
    activity = page.locator("#ops-feed").inner_text()
    assert "2025/12/22 08:55" in activity and "2026/01/01 09:02" in activity
    assert "首条排序时间 2026/01/01 09:02" in activity
    assert "成功信源 4 / 5" in activity and "新稿默认可见 2 篇" in activity
    assert "undefined" not in activity and not page.locator("#untrusted").count()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.click("#feed-check")
    page.get_by_text("未读到动态更新状态", exact=False).wait_for()
    assert len(feed_checks) == 2 and not page.locator("#feed-snapshot li").count()
    stats = page.locator("#ops-wechat").inner_text()
    assert all(t in stats for t in ("18 篇", "归属不明 4", "3 条", "来自 2 篇", "复核已关闭"))
    panel = page.locator("#ops-model")
    assert "连接异常 1" in panel.inner_text()
    assert "7 / 40" in panel.inner_text()
    data["model"].update(worker_tick="2026-12-28T09:00:00Z",verified_at="2026-12-28T09:00:00Z",
                         verification="ok",held=3,auto_error="connection",auto_attempted="2026-12-28T09:05:00Z")
    data["android"]=dict(status="ok",today=3,total=7,last_ok="2026-12-28T09:00:00Z")
    page.click("#ops-refresh")
    panel.get_by_text("原句核验通过").wait_for()
    assert "自动推理成功 暂无记录" in panel.inner_text()
    assert "3 份复核标记" in panel.inner_text()
    assert "安卓商店核对" in page.locator("#ops-cards").inner_text()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    data["model"] = dict(data["model"], used=40)
    page.click("#ops-refresh")
    panel.get_by_text("今日额度已用完").wait_for()
    assert panel.get_by_role("button").is_disabled()
    data["model"] = dict(data["model"], limit=None, used=103)
    page.click("#ops-refresh")
    panel.get_by_text("不设每日上限", exact=False).wait_for()
    assert "103 次" in panel.inner_text() and "null" not in panel.inner_text()
    assert panel.get_by_role("button").is_enabled()
    panel.get_by_role("button").click()
    panel.get_by_text("已登记", exact=False).wait_for()
    assert "最多重试 1 个失败版本" in prompts[-1]
    assert retries == [("POST", "confirm")]
    assert panel.get_by_role("button").is_disabled()
    data["model"] = dict(data["model"], gateway="offline")
    page.click("#ops-refresh")
    panel.get_by_text("等待网关恢复").wait_for()
    assert panel.get_by_role("button").is_disabled()
    assert not local
    disclosure = panel.get_by_text("核对失败版本与同版结果")
    disclosure.click()
    panel.get_by_text("测试交易终端").wait_for()
    assert local == ["GET"]
    assert "HTTP 404 2" in panel.locator("table").inner_text()
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    local_apply = panel.get_by_text("复用 1 条已核对结果")
    local_apply.click()
    panel.get_by_text("台账已变化",exact=False).wait_for()
    assert local == ["GET","POST"] and local_apply.count() == 0
    disclosure.click()
    disclosure.click()
    local_apply.click()
    panel.get_by_text("已复用 1 条", exact=False).wait_for()
    assert local == ["GET","POST","GET","POST"]
    assert retries == [("POST","confirm")]
    data.update(model=None,redis=False, tasks=None, backup=None, errors=["Redis"])
    page.click("#ops-refresh")
    page.get_by_text("任务记录不可用").wait_for()
    assert "Redis不可用" in page.locator("#ops-notice").inner_text()
    assert page.get_by_text("75.0%").count() == 0
    page.click('[data-tab="roles"]')
    page.locator("#tab-roles").wait_for()
    page.click('[data-tab="ops"]')
    page.locator("#tab-ops").wait_for()
    assert not coverage
    page.click("#history-open")
    page.wait_for_selector("#history-list article")
    assert "75.00%" in page.inner_text("#history-metrics")
    assert "9,000 / 12,000" in page.inner_text("#history-metrics")
    assert "2026/12/28 16:00:00" in page.inner_text("#history-stamp")
    assert "7,200" in page.inner_text("#history-usage")
    assert "2 个信源" in page.inner_text("#history-count")
    assert page.evaluate('document.getElementById("history-review").scrollWidth<=innerWidth')
    page.click("#history-usage summary")
    assert "缺用量 2 次" in page.inner_text("#history-usage")
    assert "限流" in page.inner_text("#history-usage")
    page.click("#history-usage summary")
    page.select_option("#history-kind","web")
    with page.expect_download() as result:
        page.click("#history-export")
    with result.value.path().open(encoding="utf-8-sig") as src:
        header,*rows = csv.reader(src)
    assert len(rows)==2 and rows[0][3]=="'-网页" and rows[1][-1]=="2"
    assert "信源" in header and "标题" not in header
    page.select_option("#history-route","feed")
    assert page.is_disabled("#history-export")
    page.click("#history-reset")
    page.fill("#history-query","松屿")
    assert "1,200" in page.inner_text("#history-count")
    assert len(coverage)==1
    page.click("#history-reload")
    page.wait_for_selector('#history-stamp:has-text("暂时无法")')
    assert not page.is_visible("#history-summary")
    page.click("#history-reload")
    with page.expect_response(lambda r:"/aihot/sources?" in r.url and "q=" in r.url):
        page.click("#history-list button")
    assert not page.is_visible("#history-review") and page.input_value("#src-q")=="松屿证券"
    assert page.is_visible("#tab-sources")
    assert not reviews and not series
    page.click("#series-open")
    page.wait_for_selector("#series-list article")
    assert page.locator("#series-list article").count()==2
    assert "21–23" in page.inner_text("#series-list")
    assert "23（无发布记录）" in page.inner_text("#series-list")
    assert page.locator("#series-review").evaluate("e=>e.scrollWidth<=e.clientWidth")
    page.select_option("#series-kind","融资融券")
    assert page.locator("#series-list article").count()==1
    page.select_option("#series-issue","同号多稿")
    assert page.is_disabled("#series-export")
    page.select_option("#series-issue","unmatched")
    assert page.is_disabled("#series-kind")
    with page.expect_download() as result:
        page.click("#series-export")
    with result.value.path().open(encoding="utf-8-sig") as src:
        header,*rows = csv.reader(src)
    assert rows == [["5","'-未登记","是"]]
    page.select_option("#series-issue","区间内缺号待核实")
    page.fill("#series-query","小课堂")
    with page.expect_download() as result:
        page.click("#series-export")
    with result.value.path().open(encoding="utf-8-sig") as src:
        header,*rows = csv.reader(src)
    assert len(rows)==1 and rows[0][header.index("区间内缺号待核实")]=="20"
    assert len(series)==1
    page.click("#series-reload")
    page.wait_for_selector('#series-stamp:has-text("暂时无法")')
    assert not page.is_visible("#series-filters") and not page.inner_text("#series-list")
    page.click("#series-reload")
    with page.expect_response(lambda r:"/aihot/sources?" in r.url and "q=" in r.url):
        page.click("#series-list button")
    assert page.input_value("#src-q")=="松屿证券"
    assert not reviews
    page.click("#src-review-open")
    page.wait_for_selector("#review-list .review-app")
    assert "example.com" in page.inner_text("#review-list")
    assert "信用合约" in page.inner_text("#review-list")
    assert page.locator('#review-list a[href*="example.com"]').count() == 0
    assert page.locator('#review-list a[href*="version=5.22.0"]').count() == 1
    page.select_option("#review-filter","exact")
    assert page.locator("#review-list .review-app").count() == 1
    page.fill("#review-query","其他终端")
    assert page.locator("#review-list article").count() == 0
    page.fill("#review-query","")
    page.select_option("#review-filter","http")
    assert page.locator("#review-list article").count() == 0
    page.select_option("#review-filter","margin")
    assert page.locator("#review-list article").count() == 1
    assert page.evaluate('document.getElementById("src-review").scrollWidth<=innerWidth')
    page.click('[data-review-tab="accounts"]')
    assert page.locator("#review-list article").count() == 10
    page.click("#review-more")
    assert page.locator("#review-list article").count() == 13
    page.fill("#review-query","课堂")
    assert page.locator("#review-list article").count() == 1
    assert page.locator("#review-list em").count() == 0
    assert "需核对现有栏目" in page.inner_text("#review-list")
    with page.expect_response(lambda r:"/aihot/sources?" in r.url and "q=" in r.url):
        page.click("#review-list [data-existing]")
    assert len(reviews) == 1 and page.input_value("#src-q") == '课堂" 甲'
    assert not page.is_visible("#src-review")
    assert 'q=' in searches[-1]
    page.click('[data-tab="imports"]')
    page.set_input_files("#ci-files", dict(name="合同.pdf", mimeType="application/pdf", buffer=b"sample"))
    page.click("#ci-start")
    page.click("#ci-rows button")
    page.locator("#ci-review input[type=text]").first.fill("2026-A")
    assert not page.locator("#ci-review em, #ci-log em, #ci-rows em").count()
    assert page.evaluate('document.getElementById("ci-review").scrollWidth<=innerWidth')
    page.click("#ci-review .ci-primary")
    page.locator("#ci-rows").get_by_text("已复核").wait_for(timeout=5000)
    assert "2026-A" in page.inner_text("#ci-rows")
    assert not errors, errors
    page.close()
    print(f"运行概览 {width}px 通过")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which("chromium"))
        for size in (1366, 390):
            check(browser, size)
        browser.close()
