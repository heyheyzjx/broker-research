"""APP 文字抽取的网关探测、限额和补处理。仅 worker 执行探测。"""
from datetime import datetime, timedelta, timezone
import json
import os
import re
from types import SimpleNamespace

import httpx
from redis.exceptions import LockNotOwnedError

from app import app_features
from app.app_features import extract_pending
from app.models import AppFeature, AppVersion
from app.app_versions import features_input_hash
from app.deps import redis_client, SessionLocal
from app.model_config import routes

PREFIX = "briefdesk:features:"
STATE = PREFIX + "gateway"
LOCK = PREFIX + "lock"
PAUSE = PREFIX + "pause"
MANUAL = PREFIX + "manual"
SIZE = 4
CHINA = timezone(timedelta(hours=8))


def daily_limit(value):
    """Only an explicit zero disables the daily cap. Keep accounting either way."""
    if value == "0":
        return None
    if value and value.isascii() and value.isdecimal() and len(value) <= 9:
        return int(value) or 40
    return 40


DAILY = daily_limit(os.getenv("APP_FEATURE_DAILY_LIMIT"))


def now():
    return datetime.now(timezone.utc)


def daily_key():
    return PREFIX + str(now().astimezone(CHINA).date())


def probe():
    route = routes.features
    if not route.model:
        return "config"
    try:
        with httpx.stream("GET", route.base_url + "/models", headers=route.headers(),
                          trust_env=not routes.verify_features, follow_redirects=False, timeout=4) as res:
            if res.status_code == 429:
                return "quota"
            if res.status_code != 200:
                return "auth" if res.status_code in (401, 403) else "http"
            if routes.verify_features:
                # Protect the worker against a proxy returning a very large non-model response.
                raw = bytearray()
                for part in res.iter_bytes(65536):
                    if len(raw) + len(part) > 2 * 1024 * 1024:
                        return "http"
                    raw.extend(part)
                data = json.loads(raw)
                models = data.get("data") if isinstance(data, dict) else None
                if not isinstance(models, list):
                    return "http"
                if not any(isinstance(m, dict) and m.get("id") == route.model for m in models):
                    return "unlisted"
            return "online"
    except (ValueError, RecursionError):
        return "http"
    except (httpx.HTTPError, httpx.InvalidURL):
        return "offline"


def snapshot():
    with redis_client.pipeline(transaction=False) as pipe:
        pipe.hgetall(STATE).get(daily_key()).exists(MANUAL).exists(LOCK).ttl(PAUSE)
        pipe.ttl(PREFIX + "probe_pause").hlen(PREFIX + "reviewed")
        data, used, manual, busy, pause, quota, held = pipe.execute()
    try:
        delta = now() - datetime.fromisoformat(data["checked"])
        stale = not timedelta(seconds=-30) <= delta <= timedelta(minutes=12)
    except (KeyError, TypeError, ValueError, OverflowError):
        stale = True
    if stale:
        data["gateway"] = "stale"
    return dict(data, used=int(used or 0), limit=DAILY, size=SIZE,
                requested=bool(manual), busy=bool(busy), pause=max(0, pause, quota), held=held)


def request_retry():
    view = snapshot()
    if view["gateway"] != "online" or view["pause"] or view["busy"] or (
            DAILY is not None and view["used"] >= DAILY):
        return False
    return bool(redis_client.set(MANUAL, "1", ex=900, nx=True))


class Batch:
    def __init__(self, manual):
        self.manual = manual
        self.attempts = self.failed = self.completed = self.reused = 0
        # Only the exact previously reviewed material is held. A changed input can proceed.
        self.reviewed = redis_client.hgetall(PREFIX + "reviewed")
        self.requested_id = None
        self.inferences = 0
        self.last_error = ""
        self.cursor = int(redis_client.get(PREFIX + "retry_cursor") or 0)
        self.exhausted = False

    def on_hold(self, row):
        previous = self.reviewed.get(str(row.id))
        return previous is not None and previous == features_input_hash(row)

    def waiting(self, recent):
        # 自动恢复不用逐条锁定刚失败的版本。别名共享冷却另在实际预留时复查。
        ids = list(recent)
        waiting = {i for i in ids if self.reviewed.get(str(i)) == recent[i]}
        for offset in range(0, len(ids), 128):
            group = ids[offset:offset+128]
            keys = [PREFIX + "wait:%s:%s" % (i, recent[i]) for i in group]
            waiting.update(i for i, value in zip(group, redis_client.mget(keys)) if value)
        return waiting

    def reserve(self, row, identity):
        if self.manual and row.features_status != "failed":
            return False
        if self.exhausted:
            return False
        digest = features_input_hash(row)
        cooldown = PREFIX + "wait:%s:%s" % (identity, digest)
        old = PREFIX + "wait:%s:%s" % (row.id, digest)
        if not self.manual and redis_client.exists(*{cooldown, old}):
            return False
        # 在发起请求前记账。Worker 意外退出也不会立即重放同一条。
        key = daily_key()
        if DAILY is not None and int(redis_client.get(key) or 0) >= DAILY:
            self.exhausted = True
            return False
        with redis_client.pipeline() as pipe:
            pipe.incr(key).expire(key, 172800).set(cooldown, "1", ex=3600)
            if row.features_status == "failed":
                pipe.set(PREFIX + "retry_cursor", row.id, ex=7 * 86400)
            count = pipe.execute()[0]
        self.attempts += 1
        self.requested_id = row.id
        return DAILY is None or count <= DAILY

    def record(self, row):
        if row.features_status == "failed":
            self.failed += 1
            self.last_error = safe_failure(row.extraction_error)
            if row.extraction_error in ("auth", "quota"):
                wait = max(3600, getattr(row, "_retry_after", 0))
                redis_client.set(PAUSE, "1", ex=wait)
            elif row.extraction_error in ("http_404", "http_405"):
                redis_client.set(PAUSE, "1", ex=3600)
            elif self.failed >= 3:
                redis_client.set(PAUSE, "1", ex=900)
        elif row.features_status == "done":
            self.completed += 1
            if self.requested_id == row.id:
                self.inferences += 1
        self.requested_id = None


def safe_failure(value):
    if isinstance(value, str) and re.fullmatch(
            r"connection|timeout|auth|quota|upstream|format|internal|http_[345][0-9]{2}", value):
        return value
    return "other"


def _check_release(marker):
    """One operator-requested acceptance test, inside the actual periodic worker.

    Redis carries only the ID of an already verified Android quote. No supplied
    prompt, URL, key or model can enter this path. It never writes model output.
    """
    if not routes.app_override or routes != app_features.routes or not re.fullmatch(r"[1-9][0-9]{0,9}", marker):
        return "config"
    v, f = AppVersion, AppFeature
    catalog = app_features.feature_catalog_map()
    with SessionLocal() as db:
        record = db.query(v.app_key, v.store, v.platform, v.broker, v.app_name, v.store_app_id,
                          v.package, v.version, v.url, v.published_at, v.notes, app_features.mobile_proof(),
                          f.feature_key, f.feature, f.evidence).join(f, f.app_version_id == v.id).filter(
            f.id == int(marker), v.features_status == "done", v.store == "xiaomi").one_or_none()
        if (record is None or not record.feature_key.startswith("margin_")
                or record.feature_key not in catalog or catalog[record.feature_key].get("rule_only")
                or not app_features.matched_evidence(record, record.feature_key, record.feature, record.evidence)):
            return "unverified"
        sample = SimpleNamespace(broker=record.broker, app_name=record.app_name, version=record.version,
                                 notes=record.evidence, raw_payload={})
    key = daily_key()
    with redis_client.pipeline() as pipe:
        count = pipe.incr(key).expire(key, 172800).execute()[0]
    if DAILY is not None and count > DAILY:
        return "daily_limit"
    try:
        result = app_features._model_features(sample, catalog)
        valid = app_features._valid_features(result, sample, catalog)
        return "ok" if any(k == record.feature_key for k, _, _ in valid) else "mismatch"
    except Exception as exc:
        failure = safe_failure(app_features._failure_kind(exc))
        if failure in ("quota", "auth"):
            redis_client.set(PAUSE, "1", ex=max(3600, app_features.retry_delay(exc)))
        return failure


def recover():
    redis_client.hset(STATE, "worker_tick", now().isoformat())
    lock = redis_client.lock(LOCK, timeout=900, blocking=False)
    if not lock.acquire():
        return {"skipped": True, "reason": "busy"}
    try:
        if redis_client.exists(PREFIX + "probe_pause"):
            return {"skipped": True, "reason": "backoff"}
        gateway = probe()
        if gateway == "quota":
            redis_client.set(PREFIX + "probe_pause", "1", ex=1800)
        fields = {"checked": now().isoformat(), "gateway": gateway}
        if gateway == "online":
            fields["last_online"] = fields["checked"]
        redis_client.hset(STATE, mapping=fields)
        if gateway != "online":
            return {"skipped": True, "reason": gateway}
        if redis_client.exists(PAUSE):
            return {"skipped": True, "reason": "backoff"}
        if DAILY is not None and int(redis_client.get(daily_key()) or 0) >= DAILY:
            return {"skipped": True, "reason": "daily_limit"}
        proof = redis_client.getdel(PREFIX + "check_release")
        if proof is not None:
            outcome = _check_release(proof)
            redis_client.hset(STATE, mapping={"verified_at": now().isoformat(), "verification": outcome})
            return {"status": "verified" if outcome == "ok" else "failed"}
        batch = Batch(bool(redis_client.getdel(MANUAL)))
        with SessionLocal() as db:
            total = extract_pending(db, limit=SIZE, batch=batch)
        if batch.attempts and not batch.manual:
            outcome = {"auto_attempted": now().isoformat(), "auto_inferences": batch.inferences,
                       "auto_error": batch.last_error}
            if batch.inferences:
                outcome["last_auto_inference"] = outcome["auto_attempted"]
            redis_client.hset(STATE, mapping=outcome)
        if batch.attempts or batch.completed or batch.manual:
            redis_client.hset(STATE, mapping={
                "finished": now().isoformat(), "attempts": batch.attempts,
                "inferences": batch.inferences, "completed": batch.completed, "failed": batch.failed, "reused": batch.reused,
                "trigger": "manual" if batch.manual else "auto",
            })
        if batch.failed:
            return {"status": "failed"}
        if not batch.completed:
            return {"skipped": True, "reason": "idle"}
        return {"status": "ok", "features": total}
    finally:
        try:
            lock.release()
        except LockNotOwnedError:
            pass
