"""核对一款安卓应用。沿用已有版本同步任务，默认关闭，不持有数据库连接等待商店。"""
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from hashlib import sha256
import math
import os
import re
import time
from urllib.parse import urlsplit
from urllib.robotparser import RobotFileParser

import httpx
from redis.exceptions import LockNotOwnedError

from app.android_apps import PREFIX, directory
from app.android_pages import CN, parse_page
from app.android_updates import append_pairs, check_ownership
from app.deps import redis_client, SessionLocal

SERVICE = "briefdesk:android:"
STATE = SERVICE + "state"
AGENT = "ReleaseLedger"
MAX_PAGE = 4 * 1024 * 1024
CHALLENGE = re.compile("完成安全验证|请完成人机验证|访问过于频繁|操作过于频繁")


class Hold(Exception):
    def __init__(self, status, seconds):
        self.status = status
        self.seconds = seconds


def enabled():
    return os.getenv("APP_ANDROID_RELEASES") == "1"


def _stamp():
    return datetime.now(timezone.utc).isoformat()


def _cooldown(header):
    try:
        if header.isascii() and header.isdecimal() and len(header) <= 9:
            return max(1800, int(header))
        return max(1800, math.ceil(parsedate_to_datetime(header).timestamp() - time.time()))
    except (ValueError, TypeError, OverflowError, OSError, AttributeError):
        return 1800


def _read(client, url, policy=False):
    client.cookies.clear()
    start = time.monotonic()
    kind = "text/plain" if policy else "text/html"
    with client.stream("GET", url, headers={"Accept": kind, "User-Agent": AGENT + "/1.0"}) as res:
        if res.status_code in (429, 503):
            raise Hold("throttled", _cooldown(res.headers.get("Retry-After", "")))
        if not policy and res.status_code in (404, 410):
            raise ValueError("withdrawn")
        if (res.status_code != 200 or (not policy and
                res.headers.get("Content-Type", "").split(";")[0].strip().lower() != kind)):
            raise Hold("unavailable", 21600)
        body = bytearray()
        for chunk in res.iter_bytes(65536):
            if time.monotonic() - start > 12 or len(body) + len(chunk) > (262144 if policy else MAX_PAGE):
                raise Hold("unavailable", 21600)
            body.extend(chunk)
        if CHALLENGE.search(body.decode("utf-8")):
            raise Hold("challenge", 86400)
        return bytes(body)


def _permitted(client, store, url):
    key = SERVICE + "robots:" + store
    policy = redis_client.get(key)
    if policy is None:
        policy = _read(client, "https://" + urlsplit(url).netloc + "/robots.txt", True).decode()
        if not re.search(r"(?im)^\s*user-agent\s*:", policy):
            raise Hold("policy", 43200)
        redis_client.set(key, policy, ex=43200)
    rules = RobotFileParser()
    rules.parse(policy.splitlines())
    # If a site's crawl interval is longer than our schedule we do not access its detail pages.
    for agent in ("*", AGENT):
        rate = rules.request_rate(agent)
        if (not rules.can_fetch(agent, url) or (rules.crawl_delay(agent) or 0) > 840
                or rate and (rate.requests < 1 or rate.seconds / rate.requests > 840)):
            raise Hold("policy", 43200)
    return 0 < redis_client.ttl(key) <= 43200 - 840


def _next(products, today):
    keys = sorted(products)
    if not keys:
        return None
    start = int(redis_client.get(SERVICE + "cursor") or 0) % len(keys)
    done = redis_client.smembers(SERVICE + "seen:" + today)
    for off in range(len(keys)):
        i = (start + off) % len(keys)
        if keys[i] not in done:
            return keys[i], i + 1
    return None


def _fetch(client, pair):
    # Both URLs are derived locally from the allowlisted package, never from page links.
    urls = {store: prefix + pair["package"] for store, prefix in PREFIX.items()}
    ready = [_permitted(client, s, u) for s, u in urls.items()]
    if not all(ready):
        return None  # Leave an interval between robots and the first detail request.
    pages = {}
    for store, url in urls.items():
        raw = _read(client, url)
        when = datetime.now(CN).date()
        result = parse_page(raw, store, pair, when)
        pages[store] = dict(result, observed=when.isoformat(), page_sha256=sha256(raw).hexdigest())
    return {"identity": pair, "pages": pages}


def _step():
    day = datetime.now(CN).date().isoformat()
    products = directory()
    pick = _next(products, day)
    if not pick:
        return {"status": "idle" if products else "error"}
    key, cursor = pick
    with httpx.Client(timeout=5, follow_redirects=False, trust_env=False) as client:
        try:
            record = _fetch(client, products[key][1])
        except (ValueError, KeyError, IndexError, TypeError, AttributeError, OverflowError, RecursionError):
            # A changed product or malformed page must never starve its neighbours.
            record = False
    if record is None:
        return {"status": "policy_checked"}
    outcome = {"status": "review", "versions": 0, "disclosures": 0}
    if record:
        check_ownership()
        with SessionLocal.begin() as db:
            result = append_pairs(db, {key: record})
            if result["counts"].get("matched"):
                outcome.update(status="ok", versions=result["versions"], disclosures=result["disclosures"])
    seen = SERVICE + "seen:" + day
    with redis_client.pipeline() as pipe:
        pipe.set(SERVICE + "cursor", cursor).sadd(seen, key).expire(seen, 172800)
        if outcome["status"] == "ok":
            pipe.hset(STATE, "last_ok", _stamp())
        else:
            pipe.hset(STATE, "last_review", _stamp())
        for count in ("versions", "disclosures"):
            pipe.hincrby(STATE, "added_" + count, outcome[count])
        pipe.execute()
    return outcome


def tick():
    if not enabled():
        return {"status": "disabled"}
    lock = redis_client.lock(SERVICE + "lock", timeout=120, blocking=False)
    if not lock.acquire():
        return {"status": "busy"}
    try:
        if redis_client.exists(SERVICE + "pause"):
            return {"status": "paused"}
        if not redis_client.set(SERVICE + "interval", "1", nx=True, ex=840):
            return {"status": "early"}
        try:
            result = _step()
        except Hold as exc:
            redis_client.set(SERVICE + "pause", exc.status, ex=exc.seconds)
            result = {"status": exc.status}
        except httpx.HTTPError:
            redis_client.set(SERVICE + "pause", "network", ex=1800)
            result = {"status": "network"}
        except Exception:
            # The primary ledger transaction has already committed. Return no response text or URLs.
            result = {"status": "error"}
        redis_client.hset(STATE, mapping={**result, "checked": _stamp()})
        return result
    finally:
        try:
            lock.release()
        except LockNotOwnedError:
            pass


def snapshot():
    if not enabled():
        return {"status": "disabled"}
    day = datetime.now(CN).date().isoformat()
    with redis_client.pipeline(transaction=False) as pipe:
        data, n, pause = pipe.hgetall(STATE).scard(SERVICE + "seen:" + day).ttl(SERVICE + "pause").execute()
    return dict(data, today=n, total=len(directory()), pause=max(0, pause))
