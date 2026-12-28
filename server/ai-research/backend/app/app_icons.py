"""版本同步与页面请求之外，分批缓存 Apple 小图标。"""
import base64
import hashlib
import re

import httpx
from sqlalchemy import func

from app.app_identity import AppMap
from app.models import AppVersion


def listing_stats(db, catalog):
    """每款 APP 每家商店仅返回一条统计，最新版本与版本演进采用相同口径。"""
    v = AppVersion
    index = AppMap(db, catalog).release_index(db.query(v)).c
    group = (index.canonical, index.store)
    rank = func.row_number().over(partition_by=group,
                                  order_by=(index.published_at.desc().nullslast(), index.id.desc()))
    stats = db.query(index.id, index.canonical, index.store, index.published_at,
                     func.count().over(partition_by=group).label("total"), rank.label("position")).subquery()
    return db.query(stats.c.canonical, stats.c.store, stats.c.published_at, stats.c.total,
                    v.broker, v.app_name, v.version, v.store_app_id).join(
        v, v.id == stats.c.id).filter(stats.c.position == 1).order_by(
            stats.c.published_at.desc().nullslast(), stats.c.id.desc()).all()


def listings(db, catalog):
    apps = {a["source_id"]: {k: a.get(k) for k in ("broker", "app_name", "initials", "trackId", "version", "appGalleryId")}
            for a in catalog}
    for row in listing_stats(db, catalog):
        app = apps.setdefault(row.canonical, dict(broker=row.broker, app_name=row.app_name))
        if row.store in ("xiaomi", "tencent") and not app.get("trackId") and not app.get("version"):
            app.update(version=row.version, latest_store=row.store,
                       published_at=row.published_at.isoformat() if row.published_at else None)
        if row.store == "app_store":
            app.pop("latest_store", None)
            app.update(version=row.version, published_at=row.published_at.isoformat() if row.published_at else None,
                       trackId=app.get("trackId") or row.store_app_id)
        if row.store in ("app_store", "appgallery", "xiaomi", "tencent"):
            app[row.store] = row.total
    return [dict(app, app_key=key) for key, app in apps.items()]


def icon_key(app):
    track = str(app.get("trackId"))
    if re.fullmatch(r"[0-9]{5,15}", track) and app.get("version"):
        return "terminal:icon:" + track + ":" + hashlib.sha256(app["version"].encode()).hexdigest()[:16]


def attach_icons(apps, cache):
    keys = [icon_key(a) for a in apps]
    if not any(keys):
        return
    ready = cache.mget([key + ":ready" for key in keys if key])
    flags = iter(ready)
    for app, key in zip(apps, keys):
        if key and next(flags):
            app["icon"] = "/api/broker/apps/icon?ref=" + key.split("icon:")[1]


def refresh_icons(apps, cache, client):
    pending = {}
    for app in apps:
        key = icon_key(app)
        if key and not cache.exists(key) and not cache.exists(key + ":retry"):
            pending[str(app["trackId"])] = app
            if len(pending) == 8:
                break
    if not pending:
        return 0
    for app in pending.values():
        cache.setex(icon_key(app) + ":retry", 21600, "1")
    response = client.get("https://itunes.apple.com/lookup", params={"country":"cn", "id":",".join(pending)})
    response.raise_for_status()
    count = 0
    for row in response.json()["results"]:
        app = pending.get(str(row.get("trackId")))
        url = row.get("artworkUrl100") or ""
        if not app or row.get("version") != app["version"] or not re.fullmatch(
                r"https://is[0-9]+-ssl\.mzstatic\.com/[^\s]+", url):
            continue
        try:
            with client.stream("GET", url) as image:
                if image.status_code != 200:
                    continue
                data = bytearray()
                for part in image.iter_bytes(chunk_size=8192):
                    data.extend(part)
                    if len(data) > 131072:
                        break
                if len(data) > 131072 or not data.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")):
                    continue
        except httpx.HTTPError:
            continue
        key = icon_key(app)
        old = cache.get("terminal:last:" + str(row["trackId"]))
        with cache.pipeline() as pipe:
            if old and old != key:
                pipe.expire(old, 86400)
                pipe.expire(old + ":ready", 86400)
            pipe.set(key, base64.b64encode(data).decode())
            pipe.set(key + ":ready", "1")
            pipe.set("terminal:last:" + str(row["trackId"]), key)
            pipe.execute()
        count += 1
    return count
