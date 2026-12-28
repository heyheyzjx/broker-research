"""交易终端共用 app_catalog 映射。只投影旧标识，不修改历史外键。"""
from collections import defaultdict
from functools import lru_cache
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

from sqlalchemy import case, func

from app.models import AppVersion


@lru_cache(maxsize=1)
def catalog():
    return json.loads((Path(__file__).parent / "data/app_catalog.json").read_text(encoding="utf-8"))


class Registry:
    def __init__(self, records=None):
        self.apps = {}
        self.apple = {}
        self.brokers = defaultdict(list)
        for app in catalog() if records is None else records:
            key, track = app["source_id"], str(app["trackId"])
            if key in self.apps or track in self.apple:
                raise ValueError("重复 APP 标识或 Apple ID")
            self.apps[key] = app
            self.apple[track] = key
            self.brokers[app["broker"]].append(key)

    def resolve(self, store, broker, name, track, url):
        if store != "app_store":
            return None
        try:
            parts = urlsplit(url or "")
        except ValueError:
            return None
        match = (re.search(r"/id(\d+)(?:/|$)", parts.path)
                 if parts.hostname in ("apps.apple.com", "itunes.apple.com") else None)
        if track or match:
            if track and match and str(track) != match[1]:
                return None
            key = self.apple.get(str(track or match[1]))
            if key and (not broker or broker == self.apps[key]["broker"]):
                return key
            return None
        keys = self.brokers.get(broker, [])
        # 没有商店 ID 时只接受明确产品名，不能凭券商名推测。
        if not name or not broker or name in (broker, broker + "APP"):
            return None
        named = [k for k in keys if name in (self.apps[k]["app_name"], self.apps[k].get("full_name"))]
        return named[0] if len(named) == 1 else None


@lru_cache(maxsize=1)
def registry():
    return Registry()


# str.strip 还会去掉中文全角空格等字符，SQL 默认仅去半角空格。
_VERSION_SPACE = "".join(chr(i) for i in range(0x3001) if chr(i).isspace())


def trim_version(dialect):
    trim = func.btrim if dialect == "postgresql" else func.trim
    return trim(AppVersion.version, _VERSION_SPACE)


class AppMap(Registry):
    def __init__(self, db, records=None):
        super().__init__(records)
        # 同一旧键必须一致指向同一款产品，标识冲突保留分列。
        candidates = defaultdict(set)
        rows = db.query(AppVersion.app_key, AppVersion.store, AppVersion.broker, AppVersion.app_name,
                        AppVersion.store_app_id, AppVersion.url).filter(AppVersion.app_key.like("legacy:%"))
        for key, store, broker, name, track, url in rows.yield_per(128):
            candidates[key].add(self.resolve(store, broker, name, track, url))
        self.aliases = {k: next(iter(v)) for k, v in candidates.items() if len(v) == 1 and None not in v}
        self.aliased_products = frozenset(self.aliases.values())

    def key(self, raw):
        return self.aliases.get(raw, raw)

    def expand(self, keys):
        selected = {self.key(k) for k in keys}
        return selected | {k for k, v in self.aliases.items() if v in selected}

    def broker_filter(self, broker):
        """与 identity 的显示口径一致。只给目录外及未能解析的标识使用原始券商名。"""
        known = self.apps.keys() | self.aliases.keys()
        fallback = (AppVersion.broker == broker) & AppVersion.app_key.notin_(known)
        selected = self.expand(self.brokers.get(broker, ()))
        return (AppVersion.app_key.in_(selected) | fallback) if selected else fallback

    def identity(self, row):
        key = self.key(row.app_key)
        app = self.apps.get(key, {})
        return dict(app_key=key, broker=app.get("broker") or row.broker,
                    app_name=app.get("app_name") or row.app_name or row.broker or key)

    def release(self, row):
        # 安卓同名版本可能是不同构建，保留各自记录。
        if row.store == "app_store" and row.version:
            return (self.key(row.app_key), row.store, row.version.strip())
        return (row.id,)

    def release_index(self, scoped, *flags):
        """SQL 版 release/unique。目录、版本演进和档案均先选正式标识再统计或翻页。"""
        v = AppVersion
        dialect = scoped.session.get_bind().dialect.name
        key = v.app_key
        order = []
        if self.aliases:
            key = case(self.aliases, value=v.app_key, else_=v.app_key)
            order.append(v.app_key.in_(self.aliases))
        # 对齐 Python str.strip()，非 iOS 或无版本号的记录保留其物理 ID。
        numbered = (v.store == "app_store") & (v.version != "")
        partition = (key, v.store, case((numbered, trim_version(dialect))), case((numbered, None), else_=v.id))
        order.extend((v.published_at.desc().nullslast(), v.id.desc()))
        columns = (v.id, v.published_at, key.label("canonical"), v.store, *flags)
        if dialect == "postgresql":
            return scoped.with_entities(*columns).distinct(*partition).order_by(*partition, *order).subquery()
        rank = func.row_number().over(partition_by=partition, order_by=order)
        ranked = scoped.with_entities(*columns, rank.label("priority")).subquery()
        return scoped.session.query(ranked).filter(ranked.c.priority == 1).subquery()

    def verified_release(self, row):
        """复用推理要求比展示更严，必须能通过商店 ID 独立确认产品。"""
        if row.store != "app_store" or row.platform != "ios" or not (row.version or "").strip():
            return None
        key = self.resolve(row.store, row.broker, None, row.store_app_id, row.url)
        if not key or self.key(row.app_key) != key:
            return None
        return key, row.store, row.version.strip()

    def unique(self, rows):
        chosen = {}
        for row in rows:
            release = self.release(row)
            if release not in chosen or (chosen[release].app_key in self.aliases
                                         and row.app_key not in self.aliases):
                chosen[release] = row
        return list(chosen.values())
