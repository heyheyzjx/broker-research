"""发行资料中的网站线索。展示域名，绝不把外部输入转成抓取地址。"""
from collections import defaultdict
from datetime import date
from functools import lru_cache
from hashlib import sha256
import json
import re
from urllib.parse import urlsplit

from app.observed_apps import DATA, IDENTITY, label, products

PATH = DATA / "issuer-sites.json"
DOMAIN = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:cn|com|net|org|hk)")
FORMAT = "publisher-origin-v1"
# 同一商店 ID 的历史显示名仍用于主站。这里仅用于核验发行资料。
RENAMED = {
    (row["track"], row["publisher"], row["bundle"]): row["title"]
    for row in json.loads((DATA / "aliases.json").read_text(encoding="utf-8"))["renamed"]
}


def origin(url):
    if not isinstance(url, str) or not url.isascii() or len(url) > 1024 or "\\" in url or not url.isprintable() or " " in url:
        return None
    try:
        p = urlsplit(url)
        host = p.hostname
        if (p.scheme not in ("http", "https") or not host or p.netloc.lower() != host or len(host) > 253
                or not DOMAIN.fullmatch(host) or any(part.startswith("xn--") for part in host.split("."))):
            return None
        return [p.scheme, host]
    except ValueError:
        return None


def digest(value):
    wire = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return sha256(wire.encode()).hexdigest()


def verify(doc, known):
    if not isinstance(doc, dict) or set(doc) != {"format", "observed", "sites", "accounts"} or doc["format"] != FORMAT:
        raise ValueError("schema")
    if date.fromisoformat(doc["observed"]).isoformat() != doc["observed"]:
        raise ValueError("date")
    entries = known | products(known)
    if not isinstance(doc["sites"], dict) or not doc["sites"] or not doc["sites"].keys() <= entries.keys():
        raise ValueError("unknown product")
    issuers, domains = defaultdict(set), defaultdict(set)
    fields = {"track", "publisher", "artist", "seller", "bundle", "title", "issuer_site"}
    bundles = set()
    for key, row in doc["sites"].items():
        app = entries[key]
        if (not isinstance(row, dict) or set(row) != fields or not all(label(row[k]) for k in fields - {"issuer_site"})
                or not re.fullmatch("[1-9][0-9]{0,19}", row["publisher"])
                or not re.fullmatch("[a-zA-Z0-9.-]+", row["bundle"]) or row["bundle"].casefold() in bundles
                or row["track"] != app["trackId"] or row["seller"] != app["seller"]):
            raise ValueError("changed issuer")
        bundles.add(row["bundle"].casefold())
        renamed = RENAMED.get((row["track"], row["publisher"], row["bundle"]))
        if (app["app_name"] not in row["title"] and row["title"] != renamed
                or key not in known and any(row[k] != app[k] for k in IDENTITY)):
            raise ValueError("changed product")
        if app.get("anchor"):
            anchor = doc["sites"].get(app["anchor"])
            if not anchor or any(row[k] != anchor.get(k) for k in ("seller", "publisher", "artist")):
                raise ValueError("changed anchor")
        issuers[row["publisher"]].add(app["broker"])
        site = row["issuer_site"]
        if site is None:
            continue
        if not isinstance(site, list) or len(site) != 2 or origin(f"{site[0]}://{site[1]}") != site:
            raise ValueError("invalid domain")
        domains[site[1]].add(app["broker"])
    if any(len(v) > 1 for v in (*issuers.values(), *domains.values())):
        raise ValueError("ambiguous issuer")
    accounts = set()
    if not isinstance(doc["accounts"], list):
        raise ValueError("accounts")
    for item in doc["accounts"]:
        if (not isinstance(item, dict) or not {"name", "group", "status"} <= set(item) <= {"name", "group", "status", "note"}
                or not all(label(v) and "://" not in v for v in item.values())
                or item["group"] not in ("margin", "wealth", "fintech", "observation")
                or item["status"] not in ("pending_identity", "review_overlap", "backup")
                or item["name"] in accounts):
            raise ValueError("invalid account candidate")
        accounts.add(item["name"])
    return entries


@lru_cache(maxsize=1)
def review_catalog():
    from app.app_identity import catalog
    doc = json.loads(PATH.read_text(encoding="utf-8"))
    entries = verify(doc, {app["source_id"]: app for app in catalog()})
    return doc, entries
