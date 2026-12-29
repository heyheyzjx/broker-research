"""管理员按需核对失败版本。严格同版的有效结果可一次性补回，不经过模型队列。"""
from collections import Counter, defaultdict
from datetime import timedelta
import hashlib
import hmac
import json
import logging

from sqlalchemy import text

from app import feature_recovery
from app.app_features import (_material, _valid_features, feature_catalog_map, needs_model,
                              note_matches, stage_features)
from app.app_identity import AppMap
from app.app_versions import features_input_hash, held_predicate
from app.models import AppFeature, AppVersion
from app.operations import failure_category


MAX_APPLY = 50
CHUNK = 128
logger = logging.getLogger(__name__)


class StalePlan(Exception):
    pass


def _day(v):
    return (v.published_at + timedelta(hours=8)).date().isoformat() if v.published_at else None


def _inputs(v, mapping):
    release = mapping.verified_release(v)
    if (not release or not _day(v) or not v.notes or not v.notes.strip()
            or len(v.version) > 50 or len(v.app_name or "") > 100):
        return None
    try:
        digest = features_input_hash(v)
    except (TypeError, AttributeError):
        return None
    if v.input_hash and v.input_hash != digest:
        return None
    return release, digest, _day(v)


def _chunks(query):
    rows = []
    for row in query.yield_per(CHUNK):
        rows.append(row)
        if len(rows) == CHUNK:
            yield rows
            rows = []
    if rows:
        yield rows


def _features(db, versions):
    results = defaultdict(list)
    for key, name, label, evidence, origin in db.query(
            AppFeature.app_version_id, AppFeature.feature_key, AppFeature.feature, AppFeature.evidence, AppFeature.url
    ).filter(AppFeature.app_version_id.in_([v.id for v in versions])).order_by(AppFeature.id):
        results[key].append(dict(feature_key=name, feature=label, evidence=evidence, origin=origin))
    return results


def _peers(db, mapping, inputs):
    """仅为本页可能复用的输入读取完成记录，避免每条失败发两次查询。"""
    candidates = {i for i in inputs if i and i[0][0] in mapping.aliased_products}
    if not candidates:
        return
    found = db.query(AppVersion).filter(
        AppVersion.store == "app_store", AppVersion.platform == "ios", AppVersion.features_status == "done",
        AppVersion.input_hash.in_({i[1] for i in candidates}), AppVersion.extracted_at.isnot(None),
        AppVersion.app_key.in_(mapping.expand([i[0][0] for i in candidates])),
    ).order_by(AppVersion.id)
    for batch in _chunks(found):
        results = _features(db, batch)
        for row in batch:
            identity = _inputs(row, mapping)
            if identity in candidates:
                records = results[row.id]
                # A disputed feature set is not the same as verified absence.
                conflict = any(mapping.disputed(row, r["origin"]) for r in records)
                yield identity, row, None if conflict else records


def _compare(v, identity, peers, existing):
    if not identity or existing:
        return "review", None
    if not needs_model(v):
        return "generic", None
    peers = [(p, f) for p, f in peers if p.app_key != v.app_key]
    if not peers:
        return "model", None
    # 仅归属一致、材料一致且功能原句仍可逐条回查的同版才可选。多份结果不一致时停止。
    chosen = None
    for peer, original in peers:
        if original is None or _material(peer) != _material(v):
            return "review", None
        features = sorted(_valid_features(original, v, feature_catalog_map()))
        if len(features) != len(original) or (chosen and chosen[1] != features):
            return "review", None
        chosen = (peer, features)
    return "verified", chosen


def _mark(row):
    return (row.id, row.app_key, row.store_app_id, row.url, row.broker, row.app_name, row.version,
            row.published_at, row.extracted_at, row.input_hash, row.updated_at)


def plan(db):
    mapping = AppMap(db)
    scope = db.query(AppVersion).filter(AppVersion.features_status == "failed",
                                         ~held_predicate()).order_by(AppVersion.id)
    totals = Counter(failed=0, verified=0, model=0, review=0, generic=0, withNotes=0, signals=0, margin=0)
    groups, reasons, ready = defaultdict(Counter), Counter(), []
    by_reason = defaultdict(Counter)
    for versions in _chunks(scope):
        inputs = [_inputs(v, mapping) for v in versions]
        occupied = _features(db, versions)
        peers = defaultdict(list)
        for identity, peer, features in _peers(db, mapping, inputs):
            peers[identity].append((peer, features))
        for v, identity in zip(versions, inputs):
            kind, chosen = _compare(v, identity, peers.get(identity, ()), occupied.get(v.id))
            release = mapping.verified_release(v)
            source = mapping.apps[release[0]] if release else {}
            product = source.get("broker", "待核对"), source.get("app_name", "未核定")
            group = groups[product]
            reason = failure_category(v.extraction_error)
            reasons[reason] += 1
            by_reason[product][reason] += 1
            keys = {k for _, hits in note_matches(v.notes, v.version) for k in hits} if identity else set()
            for counter in (group, totals):
                counter["failed"] += 1
                counter[kind] += 1
                counter["withNotes"] += bool((v.notes or "").strip())
                counter["signals"] += bool(keys)
                counter["margin"] += any(k.startswith("margin_") for k in keys)
            if chosen and len(ready) < MAX_APPLY:
                peer, features = chosen
                ready.append((v, peer, identity, features))
    signature = [(_mark(v), _mark(peer), identity, features) for v, peer, identity, features in ready]
    digest = hashlib.sha256(json.dumps(signature, default=str, sort_keys=True).encode()).hexdigest() if ready else None
    rows = [dict(broker=b, name=n, reasons=by_reason[b, n], **{k: counts[k] for k in totals})
            for (b, n), counts in sorted(groups.items())]
    rows.sort(key=lambda row: (-row["verified"], -row["margin"], -row["failed"]))
    return dict(totals=totals, reasons=reasons, groups=rows, digest=digest, batch=len(ready),
                empty=sum(not features for *_, features in ready),
                features=sum(len(features) for *_, features in ready)), ready


def inspect(db, expected=None):
    """调用方使用独立的事务。读取时只返回汇总，提交时验证同一个快照中的全部候选。"""
    if db.get_bind().dialect.name == "postgresql":
        db.connection(execution_options={"isolation_level": "SERIALIZABLE" if expected else "REPEATABLE READ"})
        if not expected:
            db.execute(text("SET TRANSACTION READ ONLY"))
        db.execute(text("SET LOCAL lock_timeout='2s'"))
        db.execute(text("SET LOCAL statement_timeout='8s'"))
    report, ready = plan(db)
    if expected is None:
        return report
    if not ready or not hmac.compare_digest(report["digest"], expected):
        raise StalePlan()
    ids = {row.id for v, peer, *_ in ready for row in (v, peer)}
    locked = db.query(AppVersion.id).filter(AppVersion.id.in_(ids)).order_by(AppVersion.id).with_for_update(nowait=True)
    if {i for i, in locked} != ids:
        raise StalePlan()
    for v, peer, identity, features in ready:
        stage_features(db, v, identity[1], feature_catalog_map(), features)
    db.flush()
    return dict(applied=report["batch"], empty=report["empty"], features=report["features"])


def apply(expected, admin_id):
    with feature_recovery.redis_client.lock(feature_recovery.LOCK, timeout=120, blocking=False):
        with feature_recovery.SessionLocal.begin() as db:
            result = inspect(db, expected)
    logger.info("APP 同版复用 admin=%s digest=%s rows=%s features=%s", admin_id, expected, result["applied"], result["features"])
    return result
