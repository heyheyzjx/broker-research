"""全量 APP 版本台账：商店身份、版本幂等、说明质量与抽取输入哈希。"""
from datetime import datetime, timezone
import hashlib
import re
from typing import NamedTuple
from urllib.parse import parse_qs, unquote, urlsplit

from sqlalchemy import and_, func, or_, tuple_, update
from sqlalchemy.orm import load_only

from app.models import AppVersion, InfoItem
from app.app_identity import registry


def projection_datetime(value):
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    return parsed.astimezone(timezone.utc).replace(tzinfo=None) if parsed.tzinfo else parsed


def version_from_url(url):
    if not url:
        return None
    values = parse_qs(urlsplit(url).query).get("v") or parse_qs(urlsplit(url).query).get("versionCode")
    return unquote(values[0]) if values and values[0] else None


def normalize_notes(value):
    return " ".join((value or "").split()).strip()


def make_notes_hash(value):
    normalized = normalize_notes(value)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest() if normalized else None


def _pick(data, *keys, default=None):
    for key in keys:
        value = data.get(key)
        if value is not None and value != "":
            return value
    return default


def store_metadata(url, store=None, platform=None):
    hay = (url or "").lower()
    resolved_store = store or ("appgallery" if "appgallery" in hay or "huawei" in hay else "app_store")
    resolved_platform = platform or ("ios" if resolved_store == "app_store" else "android")
    return resolved_store, resolved_platform


def generic_notes(notes):
    normalized = normalize_notes(notes)
    if not normalized:
        return True
    meaningful = re.sub(r"[\s，。；、,.!?！？:：\-—_（）()\[\]【】]", "", normalized)
    # 多句套话也可能很长。短而具体的变更（如“新增合约展期”）单独保留。
    return bool(re.fullmatch(r"(?:[0-9]|本次|版本|更新|修复|优化|改进|提升|解决|升级|调整|完善|了|部分|一些|若干|"
                    r"已知|系统|应用|用户|使用|操作|客户端|界面|性能|体验|稳定性|问题|内容|功能|细节|流畅度|"
                    r"和|及|并|更|其他|交易|服务|产品|安全性|已|app|bugs?)+", meaningful, re.I))


def base_notes_quality(notes):
    normalized = normalize_notes(notes)
    if not normalized:
        return "undisclosed"
    if generic_notes(notes):
        return "vague"
    meaningful = re.sub(r"[^\w]", "", normalized)
    if re.search(r"新增|支持|上线|开通", meaningful) and re.search(
            r"展期|担保品|条件单|还款|预警|授信|合约|两融|转账|投顾", meaningful):
        return "valid"
    if len(meaningful) < 8:
        return "vague"
    return "valid"


# 仅受控补录可写入这个标记。历史说明可检索、可生成规则线索，未获准进行付费抽取。
ARCHIVE_KIND = "apple-cn-history-v1"
ANDROID_ARCHIVE = "android-cn-pair-v1"
REFERENCE_STORES = ("xiaomi", "tencent")


def held_for_review(row):
    payload = row.raw_payload if isinstance(row.raw_payload, dict) else {}
    if getattr(row, "store", None) in REFERENCE_STORES:
        return True
    return row.features_status == "pending" and payload.get("_defer_extraction") in (ARCHIVE_KIND, ANDROID_ARCHIVE)


def held_predicate():
    marker = func.coalesce(AppVersion.raw_payload["_defer_extraction"].as_string(), "")
    return or_(AppVersion.store.in_(REFERENCE_STORES), and_(
        AppVersion.features_status == "pending", marker.in_((ARCHIVE_KIND, ANDROID_ARCHIVE))))


def features_input_hash(version):
    payload = version.raw_payload if isinstance(version.raw_payload, dict) else {}
    vision = payload.get("version_notes") or payload.get("vision_summary") or ""
    material = normalize_notes(version.notes) + "\x1f" + normalize_notes(vision)
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


# Bound both the parameters of tuple IN queries and the number of JSON payloads in memory.
_BATCH = 128


class _Release(NamedTuple):
    store: str
    key: str
    external_id: str
    platform: str
    version: str | None
    version_code: str | None
    url: str


def _release(data):
    url = _pick(data, "url", default="")
    store, platform = store_metadata(url, _pick(data, "store"), _pick(data, "platform"))
    source_id = _pick(data, "sourceId", "source_id")
    app_key = _pick(data, "app_key", "appKey", default=source_id)
    if source_id and store == "appgallery" and source_id.endswith("-appgallery"):
        app_key = source_id[:-len("-appgallery")]
    directory = registry()
    if not app_key or app_key.startswith("legacy:"):
        app_key = directory.resolve(store, _pick(data, "broker"), _pick(data, "app_name", "appName"),
                                    _pick(data, "store_app_id", "storeAppId"), url) or app_key
    if not app_key:
        broker = _pick(data, "broker", "source", default="unknown")
        app_key = "legacy:" + hashlib.sha256(broker.encode("utf-8")).hexdigest()[:24]
    version = _pick(data, "version", "versionName") or version_from_url(url)
    version_code = _pick(data, "version_code", "versionCode")
    external_id = str(_pick(data, "external_version_id", "externalVersionId",
                            default=version_code or version or "")).strip()
    if not external_id:
        raise ValueError("APP 版本缺少 version/versionCode")
    return _Release(store, app_key, external_id, platform, version,
                    str(version_code) if version_code is not None else None, url)


def _apply_fields(row, ref, data, created):
    store, app_key, external_id, platform, version, version_code, url = ref
    directory = registry()
    old_hash = row.notes_hash
    previous_input = features_input_hash(row)
    row.external_version_id = external_id
    notes = _pick(data, "notes", "summary", default="") or ""
    raw = _pick(data, "raw_payload", "raw", default={})
    merged_raw = dict(row.raw_payload or {}) if isinstance(row.raw_payload, dict) else {}
    if isinstance(raw, dict):
        merged_raw.update({k: v for k, v in raw.items() if k not in ("_notes_history", "_defer_extraction", "_store_original")})
    new_hash = make_notes_hash(notes)
    if not created and new_hash != old_hash:
        prior = merged_raw.get("_notes_history")
        history = list(prior) if isinstance(prior, list) else []
        history.append({"notes": row.notes or "", "observed_at": row.last_observed_at.isoformat() + "Z",
                        "url": row.url, "version": row.version})
        merged_raw["_notes_history"] = history
    source_name = str(_pick(data, "source", default="") or "")
    derived_broker = _pick(data, "broker", default=source_name.split("APP更新", 1)[0] or row.broker)
    row.app_key = app_key
    row.broker = derived_broker
    row.app_name = _pick(data, "app_name", "appName", default=row.app_name or derived_broker)
    product = directory.apps.get(app_key)
    if product and store == "app_store" and derived_broker in (None, product["broker"]):
        row.broker, row.app_name = product["broker"], product["app_name"]
    row.platform = platform
    row.store_app_id = _pick(data, "store_app_id", "storeAppId", default=row.store_app_id)
    row.package = _pick(data, "package", "packageName", default=row.package)
    row.version = version
    row.version_code = version_code
    row.published_at = projection_datetime(_pick(data, "published_at", "publishedAt"))
    row.notes = notes
    row.notes_hash = new_hash
    row.raw_payload = merged_raw
    if not created and previous_input != features_input_hash(row):
        # 真正的新材料回到正常队列，原先的补录凭据保留。重复同步同一说明时仍需等待。
        if held_for_review(row) and row.store not in REFERENCE_STORES:
            refreshed = dict(merged_raw)
            refreshed.pop("_defer_extraction", None)
            row.raw_payload = refreshed
        row.features_status = "pending"
        row.input_hash = row.extracted_at = row.extraction_error = None
    row.url = url


def _quality_key(row):
    return row.store, row.app_key, row.notes_hash


def _refresh_quality(db, groups):
    # Only changes to group membership or publication order can change the first disclosure.
    if not groups:
        return
    seen = set()
    rows = db.query(AppVersion).options(load_only(
        AppVersion.store, AppVersion.app_key, AppVersion.notes_hash, AppVersion.notes,
        AppVersion.quality)).filter(tuple_(AppVersion.store, AppVersion.app_key,
        AppVersion.notes_hash).in_(groups)).order_by(
        AppVersion.published_at.asc().nullsfirst(), AppVersion.id.asc())
    for row in rows.yield_per(_BATCH):
        key = _quality_key(row)
        row.quality = "duplicate" if key in seen else base_notes_quality(row.notes)
        seen.add(key)


def _merge_batch(db, entries, now):
    refs = [(_release(data), data) for data in entries]
    keys = {ref[:3] for ref, _ in refs}
    current = {(r.store, r.app_key, r.external_version_id): r for r in db.query(AppVersion).filter(
        tuple_(AppVersion.store, AppVersion.app_key, AppVersion.external_version_id).in_(keys))}
    missing = {ref.url for ref, _ in refs if ref[:3] not in current and ref.url}
    legacy = {}
    if missing:
        for row in db.query(AppVersion).filter(
                AppVersion.app_key.like("legacy:%"), AppVersion.url.in_(missing)).order_by(AppVersion.id):
            legacy.setdefault((row.store, row.url, row.version), row)

    results = []
    changed = set()
    seen = set()
    touched = set()
    for ref, data in refs:
        key = ref[:3]
        row = current.get(key)
        if row is not None and key in seen:
            # 同一批内也可能先后收到同版的不同原文。旧值先入事务，供修订表留存。
            db.flush([row])
        seen.add(key)
        if row is None:
            # 接管迁移时生成的旧键，保留原版本 ID 和功能外键。
            row = legacy.pop((ref.store, ref.url, ref.version), None)
            if row is not None:
                current.pop((row.store, row.app_key, row.external_version_id), None)
        created = row is None
        if created:
            row = AppVersion(store=ref.store, first_observed_at=now)
            db.add(row)
        prior, published = _quality_key(row), row.published_at
        _apply_fields(row, ref, data, created)
        current[key] = row
        if created or db.is_modified(row, include_collections=False):
            row.updated_at = row.last_observed_at = now
            touched.discard(row.id)
        else:
            touched.add(row.id)
        if created or prior != _quality_key(row) or published != row.published_at:
            if prior[2]:
                changed.add(prior)
            if row.notes_hash:
                changed.add(_quality_key(row))
            else:
                row.quality = "undisclosed"
        results.append((row, created))
    db.flush()
    if touched:
        # 同批未变更的版本只发一次 UPDATE。保留观察时间，不写回旧的抽取进度。
        db.execute(update(AppVersion).where(AppVersion.id.in_(touched)).values(
            last_observed_at=now, updated_at=now).execution_options(synchronize_session="evaluate"))
    _refresh_quality(db, changed)
    db.flush()
    return results


def upsert_app_version(db, data, observed_at=None):
    """按商店、APP 和外部版本标识幂等写入，保留原有事务边界。"""
    return _merge_batch(db, [data], observed_at or datetime.utcnow())[0]


def sync_app_versions(db, items, observed_at=None):
    """按小批量同步。调用者负责在所有分页校验通过后一次性提交。"""
    created = 0
    now = observed_at or datetime.utcnow()
    db.flush()
    for start in range(0, len(items), _BATCH):
        page = items[start:start + _BATCH]
        urls = {item["url"] for item in page if item.get("url")}
        notes_by_url = {}
        if urls:
            for url, score in db.query(InfoItem.url, InfoItem.score_json).filter(InfoItem.url.in_(urls)):
                if isinstance(score, dict):
                    vision = score.get("version_notes") or score.get("vision_summary")
                    if vision:
                        notes_by_url[url] = vision
        entries = []
        for item in page:
            vision = notes_by_url.get(item.get("url"))
            if vision:
                raw = dict(item.get("raw_payload") or item.get("raw") or {})
                item = dict(item, raw_payload=dict(raw, version_notes=vision))
            entries.append(item)
        created += sum(new for _, new in _merge_batch(db, entries, now))
    return {"total": len(items), "created": created, "updated": len(items) - created}


def mark_version_for_reextraction(db, app_version_id=None, url=None, version_notes=None):
    """保存最新识图并使版本待重抽；供识图路由和受控维护任务调用。"""
    query = db.query(AppVersion).filter(~AppVersion.store.in_(REFERENCE_STORES))
    if app_version_id is not None:
        query = query.filter(AppVersion.id == app_version_id)
    elif url:
        query = query.filter(AppVersion.url == url)
    else:
        raise ValueError("app_version_id 或 url 必须提供一个")
    count = 0
    for row in query.all():
        if held_for_review(row):
            payload = dict(row.raw_payload)
            payload.pop("_defer_extraction")
            row.raw_payload = payload
        if version_notes is not None:
            row.raw_payload = {**(row.raw_payload or {}), "version_notes": version_notes}
        row.features_status = "pending"
        row.input_hash = None
        row.extracted_at = None
        row.extraction_error = None
        count += 1
    db.commit()
    return count
