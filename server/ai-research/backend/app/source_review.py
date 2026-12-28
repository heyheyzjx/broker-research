"""管理员按需对照扩源候选和已保存的终端更新。只读主站，不请求候选站点。"""
from collections import defaultdict

from app.app_features import _store_rows, feature_catalog_map
from app.app_identity import AppMap
from app.issuer_sites import review_catalog


def examples(db, sites):
    """按应用和功能去重，同一项仅保留最近一句可回查的原文。"""
    catalog = feature_catalog_map()
    result = defaultdict(dict)
    for _, version, hint in _store_rows(db, AppMap(db), catalog, None, list(sites), ()):
        app = hint["app_key"]
        row = sites.get(app)
        if not row or not version.version or not version.published_at:
            continue
        if version.store == "app_store" and (version.store_app_id != row["track"] or version.app_key != app):
            continue
        key = hint["feature_key"]
        if key not in result[app]:
            result[app][key] = dict(key=key, label=catalog[key]["label"], domain=catalog[key]["domain"],
                                    date=version.published_at.date().isoformat(), quote=hint["quote"],
                                    store=version.store, version=version.version)
    return result


def review(db):
    doc, entries = review_catalog()
    sites = doc["sites"]
    matches = examples(db, sites)
    groups = defaultdict(list)
    hosts = set()
    for key, row in sites.items():
        info = entries[key]
        scheme, host = row["issuer_site"] or (None, None)
        if host:
            hosts.add(host)
        hits = list(matches[key].values())
        margin = [h for h in hits if h["domain"] == "margin"]
        groups[info["broker"]].append(dict(app_key=key, app=info["app_name"], track=row["track"],
                                           scheme=scheme, host=host, issuer=row["artist"],
                                           margin=len(margin), features=len(hits),
                                           sample=next(iter(margin or hits), None)))
    orgs = []
    for name, rows in groups.items():
        rows.sort(key=lambda r: (not r["margin"], r["scheme"] != "https", not r["host"], -r["features"], r["app"]))
        orgs.append(dict(name=name, apps=rows, margin=any(r["margin"] for r in rows),
                         https=any(r["scheme"] == "https" for r in rows), site=any(r["host"] for r in rows)))
    orgs.sort(key=lambda g: (not g["margin"], not g["https"], not g["site"], g["name"]))
    return dict(observed=doc["observed"], domains=len(hosts), organizations=orgs, accounts=doc["accounts"])
