"""隔离浏览器测试。涵盖首次打开、切换菜单、瞬时故障、身份失效和非幂等请求。"""
from collections import Counter
from hashlib import sha256
from pathlib import Path
from shutil import which
from urllib.parse import parse_qs, urlencode, urlsplit
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
origin = "http://localhost"
me = "/api/auth/me"
brief = "/api/invest/brief"
reader = {"user": {"is_admin": False, "username": "private-name", "id": 1},
          "menus": [{"path": "/broker-feed.html"}, {"path": "/broker-about.html"},
                    {"path": "/broker-versions.html"}, {"path": "/admin-versions.html"}]}
admin = {"user": {"is_admin": True, "username": "admin", "id": 2},
         "menus": [{"path": "/briefdesk.html"}, {"path": "/admin.html"}]}


def serve(route):
    url = urlsplit(route.request.url)
    path = url.path
    calls[path] += 1
    if url.hostname != "localhost":
        return route.abort()
    if path in failures and failures[path]:
        code = failures[path].pop(0)
        if not code:
            return route.abort()
        return route.fulfill(status=code, body="<html>private-error</html>")
    if path == me:
        return route.fulfill(json=identity, headers={"Server-Timing": "auth;dur=5.0, handler;dur=2"})
    if path == "/api/auth/login":
        assert route.request.method == "POST"
        return route.fulfill(json=identity)
    if path == "/api/broker/apps/catalog":
        return route.fulfill(json={
            "apps": [{"app_key": key, "app_name": key} for key in ("demo-1", "demo-2")],
            "domains": [{"key": "margin", "label": "两融"}],
            "features": [{"feature_key": "margin_contract", "domain": "margin", "label": "合约"}],
        })
    if path == "/api/broker/apps/follows":
        return route.fulfill(json=[])
    if path == "/api/broker/practices":
        return route.fulfill(json={"records": [], "scenes": [{"key":"order","name":"信用委托","question":"","checks":[]}],
                                   "asOf":"2026-12-29","brokers": ["示例甲","示例乙"],
                                   "sources": {"news": "ok", "app": "ok"}})
    if path == brief:
        return route.fulfill(json={"date":"2026-12-01","source_dates":{},"industry":{}})
    if path.startswith("/api/"):
        return route.fulfill(json={"items":[],"total":0,"pageCount":1},
                             headers={"Server-Timing": "auth;dur=2, handler;dur=15, pool;dur=12.3"})
    file = root / ("briefdesk.html" if path == "/" else path.lstrip("/"))
    if file.is_file() and root in file.resolve().parents:
        return route.fulfill(path=str(file))
    return route.fulfill(status=404)


# 共享脚本只使用一个缓存地址，内容变动时同步更新所有入口。
layout_version = sha256((root / "assets/layout.js").read_bytes()).hexdigest()[:12]
for html in root.glob("*.html"):
    source = html.read_text(encoding="utf-8")
    if "/assets/layout.js" in source:
        assert f'"/assets/layout.js?v={layout_version}"' in source, (html.name, layout_version)


def shortcut(page, text, expected=None):
    page.keyboard.press("Control+k")
    page.locator(".jump-head input").fill(text)
    links = page.locator("#jump-results a")
    expect(links).to_have_count(int(expected is not None))
    if expected is not None:
        expect(links).to_have_attribute("href", expected)
    page.keyboard.press("Escape")


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=which("chromium"), args=["--no-sandbox"])
    for width in (1366,390):
        page = browser.new_page(viewport={"width":width, "height":820})
        page.set_default_timeout(6000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.route("**/*", serve)
        calls = Counter()
        identity = reader
        failures = {me:[502], "/api/broker/pool":[503]}
        page.goto(origin + "/")
        page.wait_for_url("**/broker-feed.html")
        page.wait_for_function("performance.getEntriesByType('resource').filter(r=>r.name.includes('/api/broker/pool')).length >= 2")
        assert not calls[brief] and calls[me] == 3
        assert not page.locator('a[href$="-versions.html"]').count()
        shortcut(page, "合同")
        shortcut(page, "ETF")
        shortcut(page, "功能对比")
        shortcut(page, "同业对读", "/broker-research.html?workspace=practices")
        failures = {me:[504]}
        page.click('a[href="/broker-about.html"]')
        page.wait_for_selector(".jump-trigger")
        assert calls[me] == 5
        page.reload()
        page.click(".jump-trigger")
        page.click(".jump-health")
        info = page.get_by_role("dialog",name="访问诊断")
        expect(info).to_contain_text("502")
        expect(info).to_contain_text("504")
        expect(info).to_contain_text("鉴权5.0ms")
        expect(info).to_contain_text("资讯读取12.3ms")
        expect(info).not_to_contain_text("private-")
        info.get_by_text("清空记录").click()
        expect(info).to_contain_text("暂无记录")
        info.get_by_text("关闭").click()

        identity = admin
        calls.clear()
        failures = {me:[0],brief:[502]}
        page.goto(origin+"/")
        page.wait_for_selector("#save-review:enabled")
        assert calls[me] == calls[brief] == 2
        failures = {"/api/broker/feedback/demo":[502]}
        page.evaluate("""App.fetchJson('/api/broker/feedback/demo?q=private-query',
            {method:'POST',body:'private-body'}).catch(e=>e.status)""")
        assert calls["/api/broker/feedback/demo"] == 1
        follows = "/api/broker/apps/follows"
        failures = {follows:[503], follows+"/demo":[502]}
        page.evaluate("App.fetchJson('/api/broker/apps/follows')")
        page.evaluate("App.fetchJson('/api/broker/apps/follows/demo',{method:'PUT'}).catch(e=>e.status)")
        assert calls[follows] == 2 and calls[follows+"/demo"] == 1
        failures = {"/api/broker/apps/vision":[502]}
        page.evaluate("App.fetchJson('/api/broker/apps/vision').catch(e=>e.status)")
        assert calls["/api/broker/apps/vision"] == 1
        assert "private-" not in page.evaluate("sessionStorage.getItem('briefdesk-access-v1')")
        for status, expected in [(502,2),(403,1)]:
            calls.clear()
            failures = {me:[status,status]}
            page.goto(origin+"/")
            page.wait_for_selector('[role="alert"]')
            assert calls[me] == expected and not calls[brief]
            assert ("无权" in page.inner_text("body")) == (status == 403)
        failures = {me:[401,401]}
        page.goto(origin+"/")
        page.wait_for_url("**/login.html*")
        page.wait_for_load_state("networkidle")
        assert not failures[me]
        failures = {"/api/auth/login":[502]}
        page.fill("#username","test")
        page.fill("#password","local-demo-only")
        page.click("#login-btn")
        expect(page.locator("#login-err")).to_contain_text("502")
        assert calls["/api/auth/login"] == 1
        # 人工重新提交后确认身份时短暂出错，只重试 GET，普通用户回到获准页面。
        identity = reader
        failures = {me:[503]}
        page.click("#login-btn")
        page.wait_for_url("**/broker-feed.html")
        page.wait_for_selector(".jump-trigger")
        assert calls["/api/auth/login"] == 2 and not calls[brief]
        calls.clear()
        for link in ("broker-about", "broker-feed") * 3:
            page.click(f'a[href="/{link}.html"]')
            page.wait_for_url(f"**/{link}.html")
            page.wait_for_selector(".jump-trigger")
        assert calls[me] == 6 and not calls[brief]
        # 已登录时在切换菜单的瞬间过期，不能循环跳转或重试未授权请求。
        failures = {me:[401,401]}
        page.click('a[href="/broker-about.html"]')
        page.wait_for_url("**/login.html?from=%2Fbroker-about.html")
        page.wait_for_load_state("networkidle")
        assert calls[me] == 8 and not failures[me]
        # 首次从完整链接进入。登录请求不携带筛选词，刷新后仍能恢复原有的两款应用和功能。
        identity = {**reader, "menus": [*reader["menus"], {"path": "/broker-terminal.html"}]}
        failures = {me: [401, 401], "/api/broker/apps/catalog": [401]}
        compare = "/broker-terminal.html?tab=compare&appKeys=demo-2%2Cdemo-1&featureKey=margin_contract&margin=1"
        page.goto(origin + compare + "&unexpected=discard")
        page.wait_for_url("**/login.html*")
        page.wait_for_load_state("networkidle")
        assert urlsplit(page.url).query == "from=%2Fbroker-terminal.html" and "discard" not in page.url
        failures = {me: [401]}
        page.reload()
        page.wait_for_load_state("networkidle")
        page.fill("#username", "test")
        page.fill("#password", "local-demo-only")
        page.click("#login-btn")
        page.wait_for_url("**/broker-terminal.html*")
        page.wait_for_selector("#compare-margin-only:checked", state="attached")
        assert page.input_value("#compare-feature") == "margin_contract"
        assert parse_qs(urlsplit(page.url).query) == parse_qs(urlsplit(compare).query)
        assert page.is_visible("#panel-compare")

        # 页面载入后才过期，恢复当前地址而非接口参数。登录页检测到有效会话后也能返回。
        identity = reader
        filters = {"workspace": "practices", "scope": "periods", "scene": "order", "days": "90", "source": "news",
                   "q": "两融 A+B & 费率#1", "brokers": "示例甲,示例乙"}
        query = urlencode(filters)
        page.goto(origin + "/broker-research.html")
        page.wait_for_selector(".jump-trigger")
        page.evaluate("q => history.replaceState(null, '', '?' + q)", query)
        failures = {"/api/broker/apps": [401], me: [401]}
        page.evaluate("App.fetchJson('/api/broker/apps?private=discard').catch(() => {})")
        page.wait_for_url("**/login.html*")
        page.wait_for_load_state("networkidle")
        assert urlsplit(page.url).query == "from=%2Fbroker-research.html" and "discard" not in page.url
        page.reload()
        page.wait_for_url("**/broker-research.html*")
        expect(page.get_by_label("检索所有业务场景")).to_have_value(filters["q"])
        assert page.get_by_label("时间范围").input_value() == "90"
        expect(page.locator(".pc-periods")).to_contain_text("2026-12-29")
        assert page.is_visible("#practice-room")
        assert parse_qs(urlsplit(page.url).query) == parse_qs(query)
        # 会话失效后按原机构、业务环节、来源和两期筛选重开清单，搜索词只随片段返回。
        meeting = dict(filters, scope="meeting", step="order", view="all")
        failures = {me: [401, 401], "/api/broker/practices": [401]}
        page.goto(origin + "/broker-research.html?" + urlencode(meeting) + "&unexpected=discard")
        page.wait_for_url("**/login.html*")
        page.wait_for_load_state("networkidle")
        assert urlsplit(page.url).query == "from=%2Fbroker-research.html" and "discard" not in page.url
        page.fill("#username","test")
        page.fill("#password","local-demo-only")
        page.click("#login-btn")
        page.wait_for_selector(".pc-review-count")
        expect(page.get_by_role("button", name="周会清单", exact=True)).to_have_attribute("aria-pressed", "true")
        assert not page.get_by_label("只看两期差异").is_checked()
        assert parse_qs(urlsplit(page.url).query) == parse_qs(urlencode(meeting))
        # 兼容完整的旧式 from，但只能回到当前账号获准的本站页面。
        def login_link(path):
            return origin + "/login.html?" + urlencode({"from": path})

        # 动态模块会把默认场景写回地址。分别核对首次导航和渲染后的地址，避免错过中间状态。
        def practice_navigation(request):
            return request.is_navigation_request() and urlsplit(request.url).path == "/broker-research.html"

        with page.expect_request(practice_navigation) as landing:
            page.goto(login_link("/broker-research.html?workspace=practices&days=30&token=discard"))
        assert landing.value.url == origin + "/broker-research.html?workspace=practices&days=30"
        expect(page.get_by_role("button", name="两融披露", exact=True)).to_have_attribute("aria-pressed", "true")
        expect(page.get_by_label("时间范围")).to_have_value("30")
        assert urlsplit(page.url).path == "/broker-research.html"
        assert parse_qs(urlsplit(page.url).query, keep_blank_values=True) == {
            "workspace": ["practices"], "scene": ["order"], "days": ["30"]}
        for denied in (compare, "/admin.html", "/login.html", "//example.invalid", "/\\example.invalid",
                       "https://example.invalid/broker-feed.html", "/admin.html/../broker-feed.html?view=selected"):
            page.goto(login_link(denied))
            page.wait_for_url(origin + "/broker-feed.html")
        assert not errors, errors
        print("入口、菜单、故障恢复与权限边界通过",width)
        page.close()
    browser.close()
