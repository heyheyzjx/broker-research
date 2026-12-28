"""Offline-tested rendering helpers. No HTTP listener is included."""
import json
import os
import re
import sys
import time
import threading
import urllib.parse

CACHE_TTL = int(os.getenv("RENDER_CACHE_TTL", "600"))
CACHE = {}
CACHE_BUDGET = max(0, int(os.getenv("RENDER_CACHE_MIB", "16"))) * 1024 * 1024
SKIP_IMAGES = os.getenv("RENDER_SKIP_IMAGES", "false").strip().lower() == "true"
RENDER_LOCK = threading.Lock()

APPGALLERY_COLLECTION_ENABLED = os.getenv("APPGALLERY_COLLECTION_ENABLED", "false").strip().lower() == "true"
APPGALLERY_CACHE_TTL = int(os.getenv("APPGALLERY_CACHE_TTL", "21600"))
APPGALLERY_FAILURE_BACKOFF = int(os.getenv("APPGALLERY_FAILURE_BACKOFF", "300"))
APPGALLERY_TIMEOUT_MS = int(os.getenv("APPGALLERY_TIMEOUT_MS", "30000"))
APPGALLERY_CACHE = {}
# 三条候选映射需再按公开页和开发者核实，名称校验只用于拒绝明显错配。
APPGALLERY_PILOTS = {
    "C80000001": "示例财富通",
    "C80000002": "虚构证券信e投",
    "C80000003": "示例工具甲",
}
APPGALLERY_HOST = "appgallery.huawei.com"
APPGALLERY_ID = re.compile(r"C[0-9]{1,20}$")

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"


class AppGalleryError(Exception):
    pass


class AppGalleryTimeout(AppGalleryError):
    pass


def _browser_args():
    args = ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
    if SKIP_IMAGES:
        args.append("--blink-settings=imagesEnabled=false")
    return args


def _size(value):
    # 只遍历缓存的 JSON 和 HTML。重复引用按多份估算，保守控制常驻内存。
    size = sys.getsizeof(value)
    if isinstance(value, dict):
        size += sum(_size(k) + _size(v) for k, v in value.items())
    elif isinstance(value, (list, tuple)):
        size += sum(_size(item) for item in value)
    return size


def _remember(cache, key, entry):
    """两个入口均持有 RENDER_LOCK。超大响应正常返回，不挤掉已有的小条目。"""
    size = _size(key) + _size(entry)
    if size > CACHE_BUDGET:
        return
    cache.pop(key, None)
    used = sum(item[-1] for bucket in (CACHE, APPGALLERY_CACHE) for item in bucket.values())
    while len(cache) >= 40 or used + size > CACHE_BUDGET:
        candidates = [cache] if len(cache) >= 40 else [b for b in (CACHE, APPGALLERY_CACHE) if b]
        oldest = min(candidates, key=lambda b: next(iter(b.values()))[0])
        used -= oldest.pop(next(iter(oldest)))[-1]
    cache[key] = (*entry, size)


def _render(url: str, selector: str = "", wait_ms: int = 3000) -> str:
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=_browser_args(),
        )
        try:
            page = browser.new_page(user_agent=UA, viewport={"width": 1440, "height": 2400},
                                    locale="zh-CN")
            t0 = time.time()
            page.goto(url, wait_until="domcontentloaded", timeout=30000)
            # 优先等指定选择器出现（SPA 列表渲染完成标志），否则退回固定等待
            if selector:
                try:
                    page.wait_for_selector(selector, timeout=15000)
                except Exception:
                    pass
            else:
                try:
                    page.wait_for_load_state("networkidle", timeout=8000)
                except Exception:
                    pass
            page.wait_for_timeout(wait_ms)
            html = page.content()
            print("[ai-render] rendered %s in %.1fs len=%d" % (url, time.time() - t0, len(html)), flush=True)
            return html
        finally:
            browser.close()


def handle_render(query):
    params = urllib.parse.parse_qs(query)
    target = (params.get("url") or [""])[0].strip()
    selector = (params.get("selector") or [""])[0].strip()
    wait_ms = int((params.get("waitms") or ["3000"])[0] or 3000)
    parsed = urllib.parse.urlparse(target)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return 400, {"detail": "url 参数不合法"}
    host = parsed.hostname
    if host in ("localhost", "127.0.0.1") or host.endswith(".internal") or host.endswith(".local"):
        return 400, {"detail": "禁止访问内网地址"}
    with RENDER_LOCK:
        now = time.monotonic()
        hit = CACHE.get(target)
        if hit and now - hit[0] < CACHE_TTL:
            return 200, hit[1]
        try:
            html = _render(target, selector, wait_ms)
        except Exception as e:
            print("[ai-render] render fail:", target, "->", repr(e)[:300], flush=True)
            return 502, {"detail": "渲染失败：%s" % str(e)[:200]}
        _remember(CACHE, target, (time.monotonic(), html))
        return 200, html


def _appgallery_page_url(app_id):
    url = f"https://{APPGALLERY_HOST}/app/{app_id}"
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or parsed.hostname != APPGALLERY_HOST or parsed.username or parsed.password:
        raise ValueError("AppGallery 地址不合法")
    return url


def _is_appgallery_response(url, app_id):
    """只接受华为详情接口中明确指向当前 appId 的响应，不直接请求该接口。"""
    try:
        parsed = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    host = (parsed.hostname or "").lower()
    trusted_host = host == APPGALLERY_HOST or host.endswith(".hispace.dbankcloud.cn") or host.endswith(".hispace.dbankcloud.com")
    if parsed.scheme != "https" or not trusted_host or "/uowap/index" not in parsed.path:
        return False
    params = urllib.parse.parse_qs(parsed.query)
    if params.get("method") != ["internal.getTabDetail"]:
        return False
    ids = params.get("appid", [])
    uris = [value[4:] for value in params.get("uri", []) if value.startswith("app|")]
    return bool(ids or uris) and all(value == app_id for value in ids + uris)


def _text(value):
    if isinstance(value, str) and value.strip():
        return value.strip()
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return None


def _detail_candidate(payload, app_id):
    """在接口嵌套结构中选择版本对象，避免把布局或其他应用的字段当作当前版本。"""
    best = None
    best_score = 0

    def visit(value):
        nonlocal best, best_score
        if isinstance(value, dict):
            # 同一响应还可能携带其他应用的推荐卡。
            candidate_id = _text(value.get("appId"))
            if candidate_id and candidate_id != app_id:
                return
            score = 32 if candidate_id == app_id else 0
            if _text(value.get("versionName")):
                score += 8
            if _text(value.get("versionCode")):
                score += 5
            if _text(value.get("packageName")) or _text(value.get("package")):
                score += 4
            if any(_text(value.get(key)) for key in ("releaseDate", "date", "publishDate")):
                score += 2
            if _text(value.get("appId")):
                score += 2
            if _text(value.get("name")) or _text(value.get("appName")) or _text(value.get("title")):
                score += 1
            if score > best_score and _text(value.get("versionName")):
                best, best_score = value, score
            for child in value.values():
                visit(child)
        elif isinstance(value, list):
            for child in value:
                visit(child)

    visit(payload)
    if best is None:
        raise AppGalleryError("响应中没有应用版本信息")
    return best


def _snapshot_from_payload(app_id, payload):
    detail = _detail_candidate(payload, app_id)
    version = _text(detail.get("versionName"))
    if not version:
        raise AppGalleryError("响应中没有当前版本")
    name = (_text(detail.get("name")) or _text(detail.get("appName"))
            or _text(detail.get("title")) or app_id)
    expected = APPGALLERY_PILOTS.get(app_id)
    if expected:
        import unicodedata
        normalized = re.sub(r"\s+", "", unicodedata.normalize("NFKC", name)).casefold()
        if detail.get("appId") != app_id or not normalized.startswith(expected.casefold()):
            raise AppGalleryError("试点应用名称或 ID 不匹配，需复核商店映射")
    date = next((_text(detail.get(key)) for key in ("releaseDate", "date", "publishDate", "updateDate")
                 if _text(detail.get(key))), None)
    package = _text(detail.get("packageName")) or _text(detail.get("package"))
    return {
        "appId": app_id,
        "name": name,
        "versionName": version,
        "versionCode": _text(detail.get("versionCode")),
        "date": date,
        "packageName": package,
        # appIntro 是应用简介，不是当前版本的更新说明；快照没有可靠更新说明时必须留空。
        "updateNotes": None,
        "raw": payload,
    }


def _visible_notes(snapshot, body):
    lines = [line.strip() for line in body.splitlines() if line.strip()]
    if snapshot["name"] not in lines or not snapshot.get("versionName"):
        return None
    text = "\n".join(lines)
    found = re.findall(r"(?m)^版本(?:号|名称)?[：:\s]+[vV]?([0-9][^\s]*)$", text)
    if found != [snapshot["versionName"]]:
        return None
    paragraphs = re.findall(
        r"(?ms)^(?:更新内容|新版特性|更新说明|版本更新说明)[：:]?\n(.+?)"
        r"(?=\n(?:应用介绍|应用简介|应用信息|开发者|用户评论|相关推荐|更多应用|隐私政策|版本历史|权限信息)$)", text)
    if len(paragraphs) != 1 or len(paragraphs[0]) > 2000:
        return None
    return paragraphs[0]


def _capture_appgallery(app_id):
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=_browser_args(),
        )
        try:
            page = browser.new_page(user_agent=UA, viewport={"width": 1440, "height": 2400}, locale="zh-CN")
            try:
                # Playwright 同步 API 必须由 Playwright 自身等待事件；threading.Event.wait
                # 会阻塞其事件循环，使已发出的详情请求永远无法触发回调。
                with page.expect_response(
                    lambda response: _is_appgallery_response(response.url, app_id),
                    timeout=APPGALLERY_TIMEOUT_MS,
                ) as pending:
                    page.goto(_appgallery_page_url(app_id), wait_until="domcontentloaded",
                              timeout=APPGALLERY_TIMEOUT_MS)
                payload = pending.value.json()
            except Exception as exc:
                if exc.__class__.__name__ == "TimeoutError":
                    raise AppGalleryTimeout("等待 AppGallery 详情响应超时") from exc
                raise
            snapshot = _snapshot_from_payload(app_id, payload)
            # 仅当详情页显示当前版本、同名应用和明确标注的更新段落时采用。
            try:
                page.get_by_text(snapshot["name"], exact=True).first.wait_for(state="visible", timeout=3000)
                body = page.locator("body").inner_text(timeout=3000)
                snapshot["updateNotes"] = _visible_notes(snapshot, body)
            except Exception:
                pass  # 页面无可见说明时仍保留版本快照
            return snapshot
        finally:
            browser.close()


def handle_appgallery_snapshot(query, snapshotter=None):
    if not APPGALLERY_COLLECTION_ENABLED:
        return 503, {"detail": "AppGallery 采集未启用"}
    params = urllib.parse.parse_qs(query)
    values = params.get("appId") or []
    if len(values) != 1 or not APPGALLERY_ID.fullmatch(values[0].strip()):
        return 400, {"detail": "appId 必须是 C 加 1-20 位数字"}
    app_id = values[0].strip()
    _appgallery_page_url(app_id)
    snapshotter = snapshotter or _capture_appgallery
    with RENDER_LOCK:
        now = time.monotonic()
        hit = APPGALLERY_CACHE.get(app_id)
        if hit:
            age = now - hit[0]
            if hit[1] == 200 and age < APPGALLERY_CACHE_TTL or hit[1] != 200 and age < APPGALLERY_FAILURE_BACKOFF:
                return hit[1], hit[2]
        try:
            body = snapshotter(app_id)
            result = (200, body)
        except AppGalleryTimeout as exc:
            result = (504, {"detail": str(exc)[:200]})
        except Exception as exc:
            print("[ai-render] AppGallery fail:", app_id, "->", repr(exc)[:300], flush=True)
            result = (502, {"detail": "AppGallery 快照失败：%s" % str(exc)[:200]})
        _remember(APPGALLERY_CACHE, app_id, (time.monotonic(), *result))
        return result
