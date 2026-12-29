"""APP 功能目录、版本功能抽取、三态矩阵与功能演进。"""
from datetime import datetime, timedelta
import hashlib
import json
import logging
import os
import re
from functools import lru_cache
from types import SimpleNamespace

import httpx
from sqlalchemy import case, func

from app.android_apps import verified_note
from app.android_margin import disclosures
from app.app_identity import AppMap
from app.app_wechat import UNCERTAIN, clues, post_key
from app.credit_language import (NON_RELEASE, REFERENCE_PATTERNS, STORE_ACTIONS, STORE_CREDIT,
                                 STORE_RULES as _STORE_RULES, credit_operation, explicit_action)
from app.app_versions import REFERENCE_STORES, generic_notes, features_input_hash, held_for_review, held_predicate
from app.model_config import routes
from app.release_notes import NOTE_CACHE, current_notes
from app.models import AppFeature, AppFeatureState, AppVersion

logger = logging.getLogger(__name__)

# 兼容已发出的独立对照脚本，它从此处导入三个旧变量名。
LEGACY_TEXT_BASE_URL = routes.text.base_url
LEGACY_TEXT_API_KEY = routes.text.api_key
LEGACY_TEXT_MODEL = routes.text.model
PIN_BROKER = "示例券商甲"


@lru_cache(maxsize=1)
def load_feature_catalog():
    path = os.path.join(os.path.dirname(__file__), "data", "app_feature_catalog.json")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def feature_catalog_map():
    return {item["feature_key"]: item for item in load_feature_catalog()["features"]}


DOMAIN_LABELS = {item["key"]: item["label"] for item in load_feature_catalog()["domains"]}
_LEGACY_DOMAIN_MAP = {
    "order": "trade", "edu": "terminal", "onboard": "account",
    "notify": "terminal", "ui": "terminal",
}
DOMAIN_LABELS.update({
    "order": "条件单与智能订单", "edu": "投教内容", "onboard": "开户与业务办理",
    "notify": "消息与提醒", "ui": "界面与体验",
})

EXTRACT_PROMPT = """你是券商 APP 功能分析员。请从版本更新说明和界面识图补充中抽取功能。
只能使用下面目录内的 feature_key，不得创造新 key，不得把“优化体验/修复问题/提升性能”等空话当功能。
营销获客内容不抽。每条格式 {"feature_key":"目录key","feature":"一句话功能摘要（≤40字）","evidence":"输入原文中的连续短句"}。
evidence 必须逐字来自更新说明或识图补充；没有实质功能就输出 []。只输出 JSON 数组。

【功能目录】
{catalog}
【APP】{app}（{broker}）版本 {version}
【发布方更新说明】{notes}
【version_notes/截图识图补充】{vision}
"""


def load_catalog():
    """旧 APP 展示目录仍由独立 app_catalog.json 提供。"""
    path = os.path.join(os.path.dirname(__file__), "data", "app_catalog.json")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _material(version):
    payload = version.raw_payload if isinstance(version.raw_payload, dict) else {}
    vision = payload.get("version_notes") or payload.get("vision_summary") or ""
    return current_notes(version.notes, version.version), current_notes(str(vision), version.version)


def needs_model(version):
    notes, vision = _material(version)
    return not generic_notes(notes) or bool(vision.strip())


def _model_features(version, catalog):
    notes, vision = _material(version)
    catalog_text = "\n".join(
        f"{item['feature_key']}：{item['label']}（{item['domain']}）"
        for item in catalog.values() if not item.get("rule_only"))
    prompt = (EXTRACT_PROMPT
              .replace("{catalog}", catalog_text)
              .replace("{app}", version.app_name or "")
              .replace("{broker}", version.broker or "")
              .replace("{version}", version.version or version.version_code or "")
              .replace("{notes}", notes[:6000])
              .replace("{vision}", str(vision)[:3000]))
    route = routes.features
    res = httpx.post(route.chat_url, headers=route.headers(),
                     trust_env=not routes.verify_features, follow_redirects=False,
                     json={"model": route.model,
                           "messages": [{"role": "user", "content": prompt}],
                           "max_tokens": 2000, "temperature": 0.1},
                     timeout=120)
    res.raise_for_status()
    choice = res.json()["choices"][0]
    if choice.get("finish_reason") in ("length", "content_filter"):
        raise ValueError("incomplete response")
    text = choice["message"]["content"].strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:]
    feats = json.loads(text)
    if not isinstance(feats, list) or any(
        not isinstance(item, dict) or not isinstance(item.get("feature_key"), str)
        or not isinstance(item.get("evidence"), str) for item in feats
    ):
        raise ValueError("invalid feature list")
    return feats


def retry_delay(exc):
    """Respect a longer rate limit signalled by the service."""
    if not isinstance(exc, httpx.HTTPStatusError) or exc.response.status_code != 429:
        return 0
    header = exc.response.headers.get("Retry-After", "").strip()
    if header.isascii() and header.isdecimal() and len(header) < 10:
        return int(header)
    from email.utils import parsedate_to_datetime
    import math
    import time
    try:
        return max(0, math.ceil(parsedate_to_datetime(header).timestamp() - time.time()))
    except (ValueError, TypeError, OverflowError, OSError):
        return 0


def _failure_kind(exc):
    # 仅保留类别，避免把模型原文、网关地址或密钥写进台账与日志。
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        if code in (401, 403):
            return "auth"
        if code == 429:
            return "quota"
        return "http_" + str(code) if 300 <= code <= 599 else "internal"
    if isinstance(exc, httpx.TimeoutException):
        return "timeout"
    if isinstance(exc, httpx.TransportError):
        return "connection"
    if isinstance(exc, (ValueError, KeyError, TypeError, IndexError, AttributeError)):
        return "format"
    return "internal"


def _normalized(value):
    return " ".join(str(value or "").split()).casefold()


def store_evidence(version, evidence):
    """只核对有原文的功能线索，预告、否定语句和通用套话不作为支持依据。"""
    return _supported_quote(current_notes(version.notes, version.version), evidence)


def _supported_quote(text, evidence, *, margin=False):
    quote = _normalized(evidence)
    if len(quote) < 3 or generic_notes(quote):
        return False
    # 保留每一条的边界。仅有「普通账户新增条件单」不能支持模型返回的信用条件单。
    pattern = re.compile(re.escape(quote)) if margin else None
    for raw in _STORE_BREAK.split(text or ""):
        part = _normalized(raw)
        if quote in part and not uncertain_change(part) and (not margin or credit_operation(part, pattern)):
            return True
    return False


def _valid_features(raw_features, version, catalog):
    notes, vision = _material(version)
    valid = []
    seen = set()
    for item in raw_features:
        if not isinstance(item, dict):
            continue
        key = str(item.get("feature_key") or "").strip()
        evidence = str(item.get("evidence") or "").strip()
        if key not in catalog or catalog[key].get("rule_only") or key in seen or not evidence:
            continue
        source = notes if _normalized(evidence) in _normalized(notes) else vision
        if not _supported_quote(source, evidence, margin=key.startswith("margin_")):
            continue
        feature = str(item.get("feature") or "").strip() or catalog[key]["label"]
        valid.append((key, feature[:200], evidence[:500]))
        seen.add(key)
    return valid


def stage_features(db, version, input_hash, catalog, features):
    """只新增已核实的结果，已有功能的替换和提交交由调用方控制。"""
    version.input_hash = input_hash
    for key, feature, evidence in features:
        db.add(AppFeature(
            app_version_id=version.id, feature_key=key,
            broker=version.broker, app_name=version.app_name,
            version=version.version, published_at=version.published_at,
            domain=catalog[key]["domain"], feature=feature,
            evidence=evidence, url=version.url))
    version.features_status = "done"
    version.extracted_at = datetime.utcnow()
    version.extraction_error = None


def _finish(db, version, input_hash, catalog, features):
    db.query(AppFeature).filter(AppFeature.app_version_id == version.id).delete(synchronize_session=False)
    stage_features(db, version, input_hash, catalog, features)
    db.commit()
    return len(features)


def _reuse(db, version, mapping, release, digest, catalog):
    """只接受同一产品另一标识的有效结果。返回 None 表示仍需正常抽取。"""
    key, store, number = release
    aliases = mapping.expand([key]) - {version.app_key}
    if not aliases:
        return None
    peers = db.query(AppVersion).filter(
        AppVersion.app_key.in_(aliases), AppVersion.store == store,
        func.trim(AppVersion.version) == number, AppVersion.features_status == "done",
        AppVersion.input_hash == digest, AppVersion.extracted_at.isnot(None)
    ).order_by(AppVersion.extracted_at.desc(), AppVersion.id.desc()).populate_existing().with_for_update()
    for peer in peers:
        if (mapping.verified_release(peer) != release or features_input_hash(peer) != digest
                or tuple(map(_normalized, _material(peer))) != tuple(map(_normalized, _material(version)))):
            continue
        rows = db.query(AppFeature.feature_key, AppFeature.feature, AppFeature.evidence, AppFeature.url).filter_by(
            app_version_id=peer.id).all()
        if any(mapping.disputed(peer, r.url) for r in rows):
            continue  # A rejected proof must never turn into a reusable empty result.
        features = [dict(feature_key=r.feature_key, feature=r.feature, evidence=r.evidence) for r in rows]
        verified = _valid_features(features, version, catalog)
        if len(verified) == len(features):
            # 已核对的空列表也是完成结果。不复制旧 ID、链接、时间、人工状态。
            return _finish(db, version, digest, catalog, verified)
    return None


def extract_features_for_version(db, version):
    """按输入哈希幂等抽取；空结果也写 done，失败才在后续任务重试。"""
    if version.id is None or held_for_review(version):
        return 0
    return _extract(db, version, AppMap(db), None, set())


def _extract(db, version, mapping, batch, attempted):
    if mapping.disputed(version):
        return None if batch else 0
    input_hash = features_input_hash(version)
    catalog = feature_catalog_map()
    if version.features_status == "done" and version.input_hash == input_hash:
        return db.query(AppFeature).filter(AppFeature.app_version_id == version.id,
                                           AppFeature.feature_key.in_(list(catalog))).count()
    if not needs_model(version):
        return _finish(db, version, input_hash, catalog, [])
    release = mapping.verified_release(version)
    shared = release and release[0] in mapping.aliased_products
    if shared:
        reused = _reuse(db, version, mapping, release, input_hash, catalog)
        if reused is not None:
            if batch:
                batch.reused += 1
            return reused
    # 请求失败也不能马上换旧键再付费。普通行沿用旧的 Redis 冷却键。
    identity = hashlib.sha256(json.dumps(release).encode()).hexdigest() if shared else version.id
    request = (identity, input_hash)
    if request in attempted or (batch and not batch.reserve(version, identity)):
        return None
    attempted.add(request)

    # 提交后 ORM 属性会过期。先固定抽取输入，避免网络请求期间占用数据库连接。
    version_id = version.id
    snapshot = SimpleNamespace(**{key: getattr(version, key) for key in (
        "app_name", "broker", "version", "version_code", "notes", "raw_payload")})
    version.features_status = "processing"
    version.input_hash = input_hash
    version.extraction_error = None
    db.commit()

    def still_current():
        current = db.query(AppVersion).filter_by(id=version_id).populate_existing().with_for_update().first()
        if (current is None or current.features_status != "processing" or current.input_hash != input_hash
                or features_input_hash(current) != input_hash):
            return False
        # The input digest deliberately covers only text. Check identity again under the row lock.
        if mapping.disputed(current):
            current.features_status = "pending"
            current.input_hash = None
            db.commit()
            return False
        return True

    try:
        raw_features = _model_features(snapshot, catalog)
        features = _valid_features(raw_features, snapshot, catalog)
        if not still_current():
            db.rollback()
            return 0
        return _finish(db, version, input_hash, catalog, features)
    except Exception as exc:
        db.rollback()
        if not still_current():
            db.rollback()
            return 0
        reason = _failure_kind(exc)
        version._retry_after = retry_delay(exc)
        version.features_status = "failed"
        version.extraction_error = reason
        db.commit()
        logger.warning("APP 功能点抽取失败 version=%s reason=%s", version_id, reason)
        return 0


def extract_features_for_item(db, item, catalog_entry=None):
    """旧调用兼容：InfoItem 仅用于定位全量版本，不再作为功能数据源。"""
    version = db.query(AppVersion).filter(AppVersion.url == item.url).first()
    return extract_features_for_version(db, version) if version else 0


def _ordered(fresh, retries, batch):
    if not batch:
        return fresh + retries
    # 版本同步会刷新 updated_at，因此按稳定主键轮转。新版本优先，每批为旧失败保留机会。
    cursor = batch.cursor
    retries.sort(key=lambda i: (i >= cursor, -i))
    if batch.manual:
        return retries
    ordered = []
    for i in range(max(len(retries), (len(fresh) + 2) // 3)):
        ordered.extend(fresh[i*3:i*3+3])
        if i < len(retries):
            ordered.append(retries[i])
    return ordered


def extract_pending(db, catalog=None, limit=40, *, batch=None):
    """处理 pending/failed 及输入已变化的版本；返回新增或更新的功能行数。"""
    if limit <= 0:
        return 0
    # 只读待核对字段，避免每次 commit 后逐条刷新整张台账。
    rows = db.query(AppVersion.id, AppVersion.features_status, AppVersion.input_hash,
                    AppVersion.notes, AppVersion.raw_payload).filter(~AppVersion.store.in_(REFERENCE_STORES)).order_by(
        AppVersion.published_at.desc().nullslast(), AppVersion.app_key.like("legacy:%").asc(), AppVersion.id.desc())
    if batch:
        # 同步和识图写入已在输入变化时标为 pending，短周期不重读完整历史。
        states = ("failed",) if batch.manual else ("pending", "processing", "failed")
        rows = rows.with_entities(AppVersion.id, AppVersion.features_status, AppVersion.input_hash).filter(
            AppVersion.features_status.in_(states))
    fresh, retries, recent = [], [], {}
    for row in rows.yield_per(100):
        if not batch and held_for_review(row):
            continue
        if row.features_status == "done" and row.input_hash == features_input_hash(row):
            continue
        (retries if row.features_status == "failed" else fresh).append(row.id)
        if batch and not batch.manual and row.features_status == "failed" and row.input_hash:
            recent[row.id] = row.input_hash
    if batch and fresh:
        # 只在有新记录时查暂存 ID。失败轮询不读 JSON，也不将补录原文带入内存。
        held = {i for i, in db.query(AppVersion.id).filter(held_predicate()).yield_per(100)}
        fresh = [i for i in fresh if i not in held]
    if recent:
        waiting = batch.waiting(recent)
        retries = [i for i in retries if i not in waiting]
    total = failures = 0
    candidates = _ordered(fresh, retries, batch)
    if not candidates:
        return 0
    mapping = AppMap(db)
    attempted = set()
    processed = 0
    for version_id in candidates:
        if processed >= limit or (batch and batch.exhausted):
            break
        version = db.get(AppVersion, version_id, populate_existing=True, with_for_update=True)
        if (version is None or mapping.disputed(version) or held_for_review(version) or (batch and batch.on_hold(version))
                or (batch and version.features_status == "done")
                or (batch and batch.manual and version.features_status != "failed")):
            db.rollback()
            continue
        count = _extract(db, version, mapping, batch, attempted)
        if count is None:
            db.rollback()
            continue
        processed += 1
        total += count
        current = db.get(AppVersion, version_id)
        if batch and current is not None:
            batch.record(current)
        if current is None or current.features_status != "failed":
            failures = 0
            continue
        reason = current.extraction_error
        transient = reason in ("connection", "timeout", "upstream", "http_408") or (reason or "").startswith("http_5")
        failures = failures + 1 if transient else 0
        if reason in ("auth", "quota", "http_404", "http_405") or failures >= 3:
            logger.warning("暂停本轮抽取 reason=%s，未处理版本留待下轮", reason)
            break
    return total


def _app_dict(version, mapping):
    return {
        **mapping.identity(version),
        "store": version.store, "platform": version.platform,
        "store_app_id": version.store_app_id, "package": version.package,
        "version": version.version, "version_code": version.version_code,
        "url": version.url,
    }


_CHANGE = re.compile(r"新增|支持|上线|开通|优化|增加|升级|可查询|可查看|可申请|可显示|全新推出|全新发布|适配|一键切换|汇总展示|集中展示|整合展示|无需填写|展示明日|归集核心|更新集中度|展示“利率|维比提高测算|全新改版|(?:批量)?合约还款(?:流程|操作|顺序)?修改")
_EXCLUDE = re.compile(
    r"未能|未实现|不含|暂缓|停止|将于|将支持|敬请|不再|不具备|尚无|不适用|未提供|仅限海外|模拟(?:盘|交易|账户)"
    r"|(?:未|不)(?:新增|增加|优化)|并未|尚待|预计.{0,10}(?:上线|支持|新增|推出|开放|升级|开通)"
    r"|准备推出|拟上线|待上线|将在|不涉及|模拟信用|信用模拟")
# Keep unrelated list entries apart even when a store has flattened its line breaks.
_STORE_BREAK = re.compile(
    r"[。；;！!？?\n]+|(?<=\s)(?<!【新增】\s)(?<!【优化】\s)(?<!【升级】\s)"
    r"(?=\d{1,2}[.．、](?!\d)|【|[-•>]|·【|[\u4e00-\u9fff]·[\u4e00-\u9fff]{1,5}[：:])")


def note_sections(notes, version):
    return _STORE_BREAK.split(current_notes(notes, version))


def credit_context(quote):
    return bool(STORE_CREDIT.search(quote))


def uncertain_change(quote):
    return bool(UNCERTAIN.search(quote) or NON_RELEASE.search(quote) or _EXCLUDE.search(quote))


def disclosed_change(quote):
    return bool(_CHANGE.search(quote))


_FEATURE_TESTS = tuple((k, rule, k.startswith("margin_"), STORE_ACTIONS.get(k))
                       for k, rule in _STORE_RULES.items())

_NON_CREDIT = tuple((k, rule) for k, rule, margin, _ in _FEATURE_TESTS if not margin)
_CREDIT = tuple(row for row in _FEATURE_TESTS if row[0] not in REFERENCE_PATTERNS)


def section_keys(quote):
    if not 4 <= len(quote) <= 200:
        return ()
    credit = credit_context(quote) and "非信用" not in quote
    changed = disclosed_change(quote)
    if (not changed and not credit) or uncertain_change(quote):
        return ()
    if not credit:
        return tuple(key for key, rule in _NON_CREDIT if rule.search(quote))
    return tuple(key for key, rule, margin, action in _CREDIT
                 if (changed and rule.search(quote) and (not margin or credit_operation(quote, rule)))
                 or (action and explicit_action(quote, action)))


def _note_matches(notes, version):
    # 保留原句。不按展示用的券商名称、检测状态或用户选择缓存。
    matches = []
    for part in note_sections(notes, version):
        quote = part.strip()
        keys = section_keys(quote)
        if keys:
            matches.append((quote, keys))
    return tuple(matches)


def note_matches(notes, version):
    return NOTE_CACHE.read(NOTE_CACHE.FEATURES, _note_matches, notes, version)


def mobile_proof():
    v = AppVersion
    return case((v.store == "xiaomi", v.raw_payload["_store_original"])).label("proof")


def note_signals(version, keys):
    """在同店同一版本内合并同一功能的原句，不跨版本，也不改变抽取状态。"""
    grouped = {}
    if version.notes and (version.store == "app_store" or verified_note(version)):
        for quote, matched in note_matches(version.notes, version.version):
            for key in matched:
                if key in keys:
                    grouped.setdefault(key, {})[quote] = None
    return {key: list(quotes) for key, quotes in grouped.items()}


def _release_hints(versions, mapping, keys, since, confirmed):
    """按产品、版本和功能核对。只有同一版本的已确认记录能替代该版线索。"""
    wanted = set(keys)
    for v in versions:
        if v.store not in ("app_store", "xiaomi") or not v.notes or (since and (not v.published_at or v.published_at < since)):
            continue
        signals = note_signals(v, wanted)
        if not signals:
            continue
        app = mapping.key(v.app_key)
        release = mapping.release(v)
        for key, quotes in signals.items():
            if (release, key) in confirmed:
                continue
            hint = dict(app_key=app, feature_key=key, version=v.version, store=v.store,
                        published_at=v.published_at.isoformat() if v.published_at else None,
                        quote=quotes[0], url=v.url)
            if len(quotes) > 1:
                hint["quotes"] = quotes
            yield (release, key), v, hint


def _matrix_hints(versions, mapping, keys, since, observed, latest, manual):
    """矩阵每格显示最近一次线索。人工核验优先，早于已确认记录的线索只出现在演进中。"""
    hints, seen = {}, set()
    for identity, version, hint in _release_hints(versions, mapping, keys, since, observed):
        pair = (hint["app_key"], hint["feature_key"])
        if pair in manual or identity in seen:
            continue
        known = latest.get(pair)
        if known:
            date = known[1].published_at or known[0].published_at
            if not date or not version.published_at or version.published_at <= date:
                continue
        seen.add(identity)
        if pair not in hints:
            hints[pair] = hint
        else:
            first = hints[pair]
            if hint["store"] != first["store"]:
                first["other_store"] = hint["store"]
            first["release_count"] = first.get("release_count", 1) + 1
    return list(hints.values())


def mapped_clues(db, mapping, keys, since):
    seen = set()
    for clue in clues(db, keys, since, mapping):
        key = mapping.key(clue["app_key"])
        identity = (key, clue["feature_key"], post_key(clue["url"]) or clue["url"])
        if identity not in seen:
            seen.add(identity)
            yield dict(clue, app_key=key)


def matched_evidence(version, key, label, quote, *, page=False):
    """安卓只展示同版、同身份、同类型且原句仍一致的证据，禁止混用不同端。"""
    if version.store in REFERENCE_STORES:
        return (verified_note(version)
                and (key, label, quote) in disclosures(version.notes, version.version))
    if key == "margin_vote":
        return False
    return store_evidence(version, quote) if page else not _wrong_release(version, quote)


def _wrong_release(version, evidence):
    # 旧抽取可能引用合写的往期版本。仅剔除可识别的跨期引文，保留独立识图证据。
    full = version.notes or ""
    scoped = current_notes(full, version.version)
    quote = _normalized(evidence)
    if not quote or quote not in _normalized(full):
        return False
    if scoped != full:
        return not _supported_quote(scoped, evidence)
    # 只对历史原文中明确属于预告、模拟或撤回的句子复核，独立截图仍可作为证据。
    if not uncertain_change(full):
        return False
    matches = (_normalized(part) for part in _STORE_BREAK.split(full))
    return any(quote in part and uncertain_change(part) for part in matches) and not _supported_quote(scoped, evidence)


def feature_matrix(db, days=365, brokers=None, app_keys=None, compact=False):
    """feature_key × app_key 三态矩阵；显式选择的 APP 即使没有数据也保留。"""
    since = datetime.utcnow() - timedelta(days=days) if days not in (None, 0, "all") else None
    mapping = AppMap(db)
    if app_keys:
        app_keys = mapping.expand(app_keys)
    fields = (AppVersion.id, AppVersion.app_key, AppVersion.broker, AppVersion.app_name,
              AppVersion.store, AppVersion.platform, AppVersion.store_app_id, AppVersion.package,
              AppVersion.version, AppVersion.version_code, AppVersion.url, AppVersion.published_at)
    query = db.query(AppFeature, *fields, AppVersion.notes, mobile_proof()).join(
        AppVersion, AppVersion.id == AppFeature.app_version_id).filter(
            AppVersion.features_status == "done", AppFeature.feature_key.in_(list(feature_catalog_map())))
    if since:
        query = query.filter(AppVersion.published_at >= since)
    if brokers:
        query = query.filter(AppVersion.broker.in_(brokers))
    if app_keys:
        query = query.filter(AppVersion.app_key.in_(app_keys))
    latest, android = {}, {}
    observed = set()
    for version in query.yield_per(128):
        feature = version[0]
        if mapping.disputed(version, feature.url):
            continue
        if not matched_evidence(version, feature.feature_key, feature.feature, feature.evidence):
            continue
        observed.add((mapping.release(version), feature.feature_key))
        key = (mapping.key(version.app_key), feature.feature_key)
        for target in (latest, android) if version.store == "xiaomi" else (latest,):
            previous = target.get(key)
            rank = (version.published_at or datetime.min, version.app_key not in mapping.aliases, version.id)
            if previous is None or rank > previous[2]:
                target[key] = feature, version, rank

    versions = db.query(*fields, AppVersion.notes, mobile_proof())
    if app_keys:
        versions = versions.filter(AppVersion.app_key.in_(app_keys))
    if brokers:
        versions = versions.filter(AppVersion.broker.in_(brokers))
    versions = versions.order_by(AppVersion.published_at.desc().nullslast(),
                                 AppVersion.app_key.like("legacy:%"), AppVersion.id.desc())
    by_app = {}

    def collect_apps():
        for version in versions.yield_per(128):
            if mapping.disputed(version):
                continue
            key = mapping.key(version.app_key)
            if key not in by_app or (version.store == "app_store" and by_app[key].store != "app_store"):
                by_app[key] = version
            yield version

    # 默认矩阵也保留只有版本、尚无功能证据的 APP，未披露不能被误读成无此项。
    state_query = db.query(AppFeatureState).filter(AppFeatureState.feature_key.in_(list(feature_catalog_map())))
    if app_keys:
        state_query = state_query.filter(AppFeatureState.app_key.in_(app_keys))
    manual = {}
    for state in state_query.order_by(AppFeatureState.verified_at.desc().nullslast(), AppFeatureState.id.desc()):
        manual.setdefault((mapping.key(state.app_key), state.feature_key), state)
    catalog = load_feature_catalog()["features"]
    hints = _matrix_hints(collect_apps(), mapping, [f["feature_key"] for f in catalog],
                           since, observed, latest, manual)
    app_list = sorted(by_app.values(), key=lambda v: (v.broker != PIN_BROKER, v.broker or "", v.app_key))
    candidates = [mapping.key(v.app_key) for v in app_list]
    if compact:
        known = {key for key, _ in latest} | {key for key, _ in manual}
        candidates = [key for key in candidates if key in known]
    def confirmed(found):
        feature, version, _ = found
        cell = _app_dict(version, mapping)
        cell.pop("app_key")
        cell.update(state="covered", feature=feature.feature, evidence=feature.evidence,
                    url=version.url if version.store == "xiaomi" else feature.url or version.url,
                    published_at=version.published_at.isoformat() if version.published_at else None,
                    evidence_source="android_release" if version.store == "xiaomi" else "automatic")
        return cell

    cells, android_cells = {}, {}
    for entry in catalog:
        row = {}
        for app_key in candidates:
            key = (app_key, entry["feature_key"])
            found = latest.get(key)
            state = manual.get(key)
            if state:
                cell = {
                    "state": state.state, "feature": state.note,
                    "evidence": state.note, "url": state.evidence_url,
                    "verified_at": state.verified_at.isoformat() if state.verified_at else None,
                    "evidence_source": "manual",
                }
            elif found:
                cell = confirmed(found)
                if key in android:
                    android_cells.setdefault(key[1], {})[key[0]] = confirmed(android[key])
            else:
                if compact:
                    continue
                cell = {"state": "unknown"}
            row[key[0]] = cell
        cells[entry["feature_key"]] = row
    for clue in mapped_clues(db, mapping, cells, since):
        key = clue["app_key"]
        if key not in by_app:
            continue
        cell = cells[clue["feature_key"]].setdefault(key, {"state": "unknown"})
        cell["wechat_count"] = cell.get("wechat_count", 0) + 1
        cell.setdefault("wechat_latest", clue)
    return {
        "features": catalog,
        "domains": load_feature_catalog()["domains"],
        "apps": [_app_dict(v, mapping) for v in app_list],
        "cells": cells,
        "android_cells": android_cells,
        "feature_count": len(observed),
        "store_hints": hints,
    }


def _confirmed_rows(db, mapping, keys, since, scope, domain=None):
    """按版本顺序流式读出引文，比较和翻页均不读原始载荷。"""
    v, f = AppVersion, AppFeature
    query = db.query(v.id, v.app_key, v.broker, v.app_name, v.version, v.version_code,
                     v.store, v.platform, v.store_app_id, v.package, v.url, v.published_at,
                     v.notes, mobile_proof(), f.feature_key, f.feature, f.evidence, f.url.label("origin")).join(
        f, v.id == f.app_version_id).filter(v.features_status == "done", f.feature_key.in_(keys))
    if domain:
        query = query.filter(f.domain == domain)
    if since:
        query = query.filter(v.published_at >= since)
    if scope:
        query = query.filter(v.app_key.in_(scope))
    rows = query.order_by(v.published_at.desc().nullslast(), v.id.desc(), f.id).yield_per(128)
    for row in rows:
        if not mapping.disputed(row, row.origin) and matched_evidence(row, row.feature_key, row.feature, row.evidence):
            yield row


def _store_rows(db, mapping, keys, since, scope, confirmed):
    v = AppVersion
    versions = db.query(v.id, v.app_key, v.version, v.version_code, v.published_at, v.url, v.store, v.notes, v.platform,
                        v.package, v.store_app_id, v.broker, v.app_name, mobile_proof()).filter(
        v.store.in_(("app_store", "xiaomi")), v.notes.isnot(None))
    if scope:
        versions = versions.filter(v.app_key.in_(scope))
    if since:
        versions = versions.filter(v.published_at >= since)
    versions = versions.order_by(v.published_at.desc().nullslast(),
                                 v.app_key.like("legacy:%"), v.id.desc()).yield_per(128)
    yield from _release_hints((r for r in versions if not mapping.disputed(r)), mapping, keys, since, confirmed)


def ledger_tags(db, mapping, feature_key, scope, since):
    """仅在版本列表指定功能时启用。与演进使用同一组证据，不读取公众号。"""
    keys = [feature_key]
    found, old = {}, set()
    for row in _confirmed_rows(db, mapping, keys, since, scope):
        release = mapping.release(row)
        if release not in found or (release in old and row.app_key not in mapping.aliases):
            found[release] = dict(feature_key=feature_key, feature=row.feature, evidence=row.evidence)
            if row.app_key in mapping.aliases:
                old.add(release)
            else:
                old.discard(release)
    label = feature_catalog_map()[feature_key]["label"] + " · 待核实"
    for (release, _), _, hint in _store_rows(db, mapping, keys, since, scope, ()):
        if release not in found:
            found[release] = dict(feature_key=feature_key, label=label, hint=True,
                                  evidence=" / ".join(hint.get("quotes") or [hint["quote"]]))
    return found


def timeline_text_evidence(version, feature):
    """本版更新文字能逐字定位才列作文字证据。历史提取可能来自另存的图片。"""
    if feature.id != version.id or version.store not in ("app_store", "xiaomi"):
        return False
    quote = (feature.evidence or "").strip()
    if not quote:
        return False
    scoped = current_notes(version.notes or "", version.version)
    if version.store == "xiaomi":
        # _confirmed_rows 已另核发行主体、原件和功能对应关系。
        return quote in scoped
    return any(quote in part and _supported_quote(part, quote, margin=feature.feature_key.startswith("margin_"))
               for part in _STORE_BREAK.split(scoped))


def feature_timeline(db, domain=None, days=365, limit=200, feature_key=None, app_key=None, offset=0):
    """三个来源各自按同一偏移量翻页，先按版本和证据去重，再应用偏移。"""
    domain = _LEGACY_DOMAIN_MAP.get(domain, domain)
    catalog = feature_catalog_map()
    if feature_key and feature_key not in catalog:
        raise ValueError("未知 feature_key")
    if domain and domain not in DOMAIN_LABELS:
        raise ValueError("未知功能域")
    since = datetime.utcnow() - timedelta(days=days) if days not in (None, 0, "all") else None
    mapping = AppMap(db)
    scope = mapping.expand([app_key]) if app_key else None
    keys = [feature_key] if feature_key else [key for key, info in catalog.items()
                                               if not domain or info["domain"] == domain]
    grouped, versions, confirmed = {}, set(), set()
    for row in _confirmed_rows(db, mapping, keys, since, scope, None if feature_key else domain):
        release = mapping.release(row)
        confirmed.add((release, row.feature_key))
        if release not in versions:
            versions.add(release)
            if offset < len(versions) <= offset + limit:
                grouped[release] = {}
        if release in grouped:
            group = grouped[release]
            prior = group.get(row.feature_key)
            if not prior or (prior.app_key in mapping.aliases and row.app_key not in mapping.aliases):
                group[row.feature_key] = row
    items = []
    for group in grouped.values():
        v = min(group.values(), key=lambda row: row.app_key in mapping.aliases)
        items.append({**_app_dict(v, mapping),
                      **({"id": v.id} if v.store != "app_store" or not v.version else {}),
                      "published_at": v.published_at.isoformat() if v.published_at else None,
                      "features": [dict(feature_key=f.feature_key, feature=f.feature, evidence=f.evidence,
                                        text_verified=timeline_text_evidence(v, f))
                                   for f in group.values()]})
    seen, hints = set(), []
    for identity, release, hint in _store_rows(db, mapping, keys, since, scope, confirmed):
        if identity not in seen:
            seen.add(identity)
            if offset < len(seen) <= offset + limit:
                if release.store != "app_store" or not release.version:
                    hint.update(id=release.id, version_code=release.version_code)
                hints.append(hint)
    articles, article_count = [], 0
    for row in mapped_clues(db, mapping, keys, since):
        if not scope or row["app_key"] in scope:
            article_count += 1
            if offset < article_count <= offset + limit:
                articles.append(row)
    return {
        "store_hints": hints, "store_total": len(seen),
        "version_total": len(versions), "offset": offset,
        "wechat": articles, "wechat_total": article_count,
        "domain": domain, "domain_label": DOMAIN_LABELS.get(domain),
        "feature_key": feature_key, "items": items,
    }
