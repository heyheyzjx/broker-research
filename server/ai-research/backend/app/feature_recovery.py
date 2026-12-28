"""APP 文字抽取的网关探测、限额和补处理。仅 worker 执行探测。"""
from datetime import datetime, timedelta, timezone
import os

import httpx
from redis.exceptions import LockNotOwnedError

from app.app_features import extract_pending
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
            if res.status_code != 200:
                return "auth" if res.status_code in (401, 403) else "http"
            if routes.verify_features:
                res.read()
                data = res.json()
                models = data.get("data") if isinstance(data, dict) else None
                if not isinstance(models, list):
                    return "http"
                if not any(isinstance(m, dict) and m.get("id") == route.model for m in models):
                    return "unlisted"
            return "online"
    except ValueError:
        return "http"
    except (httpx.HTTPError, httpx.InvalidURL):
        return "offline"


def snapshot():
    with redis_client.pipeline(transaction=False) as pipe:
        pipe.hgetall(STATE).get(daily_key()).exists(MANUAL).exists(LOCK).ttl(PAUSE)
        data, used, manual, busy, pause = pipe.execute()
    checked = data.get("checked")
    if not checked or now() - datetime.fromisoformat(checked) > timedelta(minutes=12):
        data["gateway"] = "stale"
    return dict(data, used=int(used or 0), limit=DAILY, size=SIZE,
                requested=bool(manual), busy=bool(busy), pause=max(0, pause))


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
        self.cursor = int(redis_client.get(PREFIX + "retry_cursor") or 0)
        self.exhausted = False

    def waiting(self, recent):
        # 自动恢复不用逐条锁定刚失败的版本。别名共享冷却另在实际预留时复查。
        ids = list(recent)
        waiting = set()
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
        return DAILY is None or count <= DAILY

    def record(self, row):
        if row.features_status == "failed":
            self.failed += 1
            if row.extraction_error in ("auth", "quota"):
                redis_client.set(PAUSE, "1", ex=3600)
            elif self.failed >= 3:
                redis_client.set(PAUSE, "1", ex=900)
        elif row.features_status == "done":
            self.completed += 1


def recover():
    lock = redis_client.lock(LOCK, timeout=900, blocking=False)
    if not lock.acquire():
        return {"skipped": True, "reason": "busy"}
    try:
        gateway = probe()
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
        batch = Batch(bool(redis_client.getdel(MANUAL)))
        with SessionLocal() as db:
            total = extract_pending(db, limit=SIZE, batch=batch)
        if batch.attempts or batch.completed or batch.manual:
            redis_client.hset(STATE, mapping={
                "finished": now().isoformat(), "attempts": batch.attempts,
                "completed": batch.completed, "failed": batch.failed, "reused": batch.reused,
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
