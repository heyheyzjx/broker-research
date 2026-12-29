"""从公开入池的公众号稿件生成可回查的 APP 功能线索，不创建版本或覆盖状态。"""
from collections import Counter, defaultdict
from datetime import datetime, timezone
import hashlib
import json
import re
import unicodedata
from urllib.parse import parse_qs, urlsplit

from sqlalchemy import func, or_
from sqlalchemy.orm import load_only

from app.broker_relevance import routine_reason
from app.credit_language import CREDIT as CREDIT, NON_RELEASE, PATTERNS as PATTERNS, RULES, credit_operation
from app.models import AppVersion, InfoItem

ACTION = re.compile(r"新增|支持|推出|上线|提供|升级|开通|入口|点击|操作指南|如何使用|办理路径|进入|选择|打开|可在|可通过|一键|办理|查看|前往")
UNCERTAIN = re.compile(r"即将|计划|拟推出|尚未|暂未|暂不|未开放|未提供|不能|尚不|不再提供|未开通|无法|不提供|不可|不支持|未支持|取消|下线|试点|灰度|预告|暂停|敬请期待|有望|建议|假冒|仿冒|不再|未上线|能否|是否")
MOBILE = re.compile(r"(?<![a-z])app(?![a-z])|手机端|移动端|手机客户端|手机交易端", re.I)


def post_key(url):
    """签名、分享参数、片段变化不产生新文章。同一推送中的不同 idx 必须分开。"""
    try:
        u = urlsplit(url)
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or u.netloc.lower() != "mp.weixin.qq.com":
        return None
    params = parse_qs(u.query)
    if u.path == "/s" or u.path.startswith("/s/"):
        parts = tuple(params.get(k, [""])[0] for k in ("__biz", "mid", "idx"))
        if all(parts):
            return ("post", *parts)
        if re.fullmatch(r"/s/[\w-]+", u.path):
            return ("short", u.path)
    return ("url", u.path, u.query)


def public_articles(db, since=None):
    articles = db.query(InfoItem).options(load_only(
        InfoItem.url, InfoItem.title, InfoItem.summary, InfoItem.source,
        InfoItem.collected_at, InfoItem.published_at)).filter(
        InfoItem.pre_screen_reason == "AIHOT 精选投影", InfoItem.is_featured == 1,
        InfoItem.status == "正常", or_(InfoItem.url.like("https://mp.weixin.qq.com/%"),
                                       InfoItem.url.like("http://mp.weixin.qq.com/%")))
    if since:
        articles = articles.filter(InfoItem.published_at >= since)
    seen = set()
    for article in articles.order_by(InfoItem.published_at.asc().nullslast(), InfoItem.id).yield_per(100):
        key = post_key(article.url)
        if key and key not in seen:
            seen.add(key)
            yield article


def app_list(db, mapping=None):
    from app.app_identity import AppMap
    mapping = mapping or AppMap(db)
    latest = db.query(func.max(AppVersion.id)).filter(mapping.available()).group_by(AppVersion.app_key)
    rows = db.query(AppVersion.app_key, AppVersion.broker, AppVersion.app_name).filter(
        AppVersion.id.in_(latest))
    grouped = {}
    for row in rows:
        app = mapping.identity(row)
        broker = app["broker"]
        if not broker:
            continue
        names = grouped.setdefault((app["app_key"], broker), [])
        for name in (row.app_name, app["app_name"]):
            if name and name != broker and len(name) >= 2 and name not in names:
                names.append(name)
    return [(key, broker, tuple(names)) for (key, broker), names in grouped.items()]


def product_signature(apps):
    # 只保留当前产品集合的摘要，避免补档后使用旧的一对一归属。
    rows = sorted((key, broker, sorted(names)) for key, broker, names in apps)
    return hashlib.sha256(json.dumps(rows, ensure_ascii=False).encode()).hexdigest()


def _fold(value):
    text = unicodedata.normalize("NFKC", value or "").casefold()
    text = re.sub(r"[^\S\r\n]+", " ", text)
    return re.sub(r"(?<![a-z0-9]) | (?![a-z0-9])", "", text)


# 仅使用已登记产品名中的独有简称。双字名称须与 APP 等终端词紧邻。
def _product_aliases():
    from app.observed_apps import DATA
    return json.loads((DATA / "aliases.json").read_text(encoding="utf-8"))["aliases"]


_BRANDS = _product_aliases()
_TERMINAL = re.compile(r"(?:app(?![a-z])|手机端|移动端|手机客户端|手机交易端)")
_COMPANY_TERMINAL = re.compile(r"(?:证券)?" + _TERMINAL.pattern)


def _aliases(broker, names):
    issuer = _fold(broker)
    generic = {issuer, issuer + "app", issuer + "证券", issuer + "证券app"}
    return tuple(dict.fromkeys(n for n in names if n and len(n) >= 2 and _fold(n) not in generic))


class ProductIndex:
    """按完整名称从左到右匹配，产品名里的同花顺等机构字样不另算一次。"""

    def __init__(self, apps):
        from app.app_identity import registry
        from app.observed_apps import archive_directory
        known = {**registry().apps, **archive_directory()}
        self.products = {}
        active, issuers, products = defaultdict(set), {}, defaultdict(set)
        # 未补档的产品仅用于排除歧义，不能成为线索的新归属。
        for key, record in known.items():
            name, broker = record["app_name"], record["broker"]
            issuers[_fold(broker)] = broker
            for label in _aliases(broker, [name, _BRANDS.get(key)]):
                products[_fold(label)].add(key)
        for key, broker, candidates in apps:
            if not broker:
                continue
            issuers[_fold(broker)] = broker
            active[broker].add(key)
            record = known.get(key)
            if record:
                if record["broker"] != broker:
                    continue
                candidates = [record["app_name"], _BRANDS.get(key)]
            names = _aliases(broker, candidates)
            self.products[key] = (key, broker, names)
            for label in names:
                products[_fold(label)].add(key)
        self.active = active
        self.issuers = issuers
        self.names = products

        def pattern(labels):
            return re.compile("|".join(re.escape(n) for n in sorted(
                labels, key=lambda n: (-len(n), n)) if n) or r"(?!)")

        self.authors = pattern(issuers)
        self.labels = pattern(set(issuers) | set(products))

    def resolve(self, source, content):
        source = _fold(source)
        authors = {self.issuers[m[0]] for m in self.authors.finditer(source)}
        if len(authors) != 1:
            return None
        issuer = next(iter(authors))
        candidates = self.active.get(issuer)
        if not candidates:
            return None
        text = _fold(content)
        named = set()
        for match in self.labels.finditer(text):
            label = match[0]
            if label in self.issuers:
                if self.issuers[label] != issuer:
                    return None
                # “某证券 APP”在同一机构有多款产品时仍可能是泛称。
                if len(candidates) > 1 and _COMPANY_TERMINAL.match(text, match.end()):
                    return None
            if label not in self.names or (len(label) == 2 and not _TERMINAL.match(text, match.end())):
                continue
            named.update(self.names[label])
            if len(named) > 1 or not named.issubset(candidates):
                return None
        selected = named or candidates
        if len(selected) != 1:
            return None
        key = next(iter(selected))
        return None if key.startswith("legacy:") else self.products.get(key)


def resolve_app(apps, source, content):
    return ProductIndex(apps).resolve(source, content)


def evidence(app, parts):
    """优先原文。同一段相邻两句只能送复核，禁止把标题和摘要拼成一句。"""
    found, pending, blocked = {}, {}, set()
    aliases = [_fold(n) for n in app[2] if len(n) >= 3]

    def mobile(s):
        if MOBILE.search(unicodedata.normalize("NFKC", s)):
            return True
        clean = _fold(s)
        return any(n in clean for n in aliases)

    for origin, content in parts:
        for paragraph in content.splitlines():
            previous = ""
            for clause in re.split(r"[。；;！？!?]", paragraph):
                sentence = clause.strip()
                if UNCERTAIN.search(sentence) or NON_RELEASE.search(sentence):
                    # 否定、预告和下线声明优先于标题或同文其他段落的肯定表述。
                    blocked.update(k for k, rule in RULES.items() if rule.search(sentence))
                    previous = ""
                    continue
                if not sentence or len(sentence) > 260:
                    previous = ""
                    continue
                for feature, rule in RULES.items():
                    if feature in found or not rule.search(sentence):
                        continue
                    if feature.startswith("margin_") and not credit_operation(sentence, rule):
                        continue
                    if mobile(sentence) and ACTION.search(sentence):
                        found[feature] = (origin, sentence, False)
                    elif (origin == "body" and previous and mobile(previous)
                          and not mobile(sentence) and ACTION.search(sentence)
                          and len(previous) + len(sentence) < 300):
                        pending.setdefault(feature, (previous, sentence))
                previous = sentence
    for key in blocked:
        found.pop(key, None)
        pending.pop(key, None)
    return found, {k: v for k, v in pending.items() if k not in found}


def iso(value):
    if value and value.tzinfo:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value.isoformat() if value else None


def analyze(posts, apps, review=None):
    """每篇文章仅计一个最终去向。线索按文章、应用和功能分别计数。"""
    counts, seen, results, candidates = Counter(), set(), [], []
    directory = ProductIndex(apps)
    for article in posts:
        counts["total"] += 1
        pid = post_key(article.url or "")
        if not pid or pid[0] == "url":
            counts["invalid"] += 1
            continue
        if pid in seen:
            counts["duplicate"] += 1
            continue
        seen.add(pid)
        title, summary = article.title or "", article.summary or ""
        body = (getattr(article, "body", "") or "").strip()
        if body:
            counts["body"] += 1
        if not title or routine_reason({"title": title, "summary": summary}) or UNCERTAIN.search(title):
            counts["excluded"] += 1
            continue
        parts = [("body", body), ("title", title)] if body else [("title", title), ("summary", summary)]
        content = "\n".join(t for _, t in parts)
        if not any(rule.search(content) for rule in RULES.values()):
            counts["no_feature"] += 1
            continue
        source = (article.source or "").split("（", 1)[0].strip()
        app = directory.resolve(source, content)
        if not app:
            counts["unmatched"] += 1
            continue
        found, pending = evidence(app, parts)
        if not found and not pending:
            counts["insufficient"] += 1
            continue
        meta = dict(app_key=app[0], title=title[:240], source=source, url=article.url,
                    published_at=iso(article.published_at), collected_at=iso(article.collected_at))
        candidates.append((app, meta, found, pending))

    # 先关闭只读游标，复核时不持有源库连接。
    for app, meta, found, pending in candidates:
        counts["candidates"] += len(pending)
        for feature, pair in pending.items():
            if review and review(app, feature, pair):
                found[feature] = ("body", " … ".join(pair), True)
        if not found:
            counts["insufficient"] += 1
            continue
        counts["accepted"] += 1
        for feature, (origin, quote, reviewed) in sorted(found.items()):
            results.append(dict(meta, feature_key=feature, origin=origin, quote=quote, reviewed=reviewed))
    counts["clues"] = len(results)
    results.sort(key=lambda r: r["published_at"] or "", reverse=True)
    return {"stats": dict(counts), "rows": results}


def current_snapshot(db, mapping=None, *, fallback=False):
    from app.wechat_pool import snapshot
    data = snapshot()
    apps = None
    if data and data.get("products") and data["rows"]:
        apps = app_list(db, mapping)
        if data["products"] != product_signature(apps):
            data = None
    if data is None and fallback:
        data = analyze(public_articles(db), apps if apps is not None else app_list(db, mapping))
    return data


def clues(db, keys, since=None, mapping=None):
    data = current_snapshot(db, mapping, fallback=True)
    keys = set(keys)
    start = iso(since)
    return [r for r in data["rows"] if r["feature_key"] in keys
            and (not start or (r["published_at"] or "") >= start)]
