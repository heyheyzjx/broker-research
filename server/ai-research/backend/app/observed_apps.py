"""发行方与产品核验表。观察名单独立于自动订阅，只在有核验材料时用于档案。"""
import json
from pathlib import Path
from functools import lru_cache
from hashlib import sha256
import re

DATA = Path(__file__).parent / "data"
REGISTRY = DATA / "apple-observed.json"
RELATED = DATA / "apple-related.json"
LABELS = {"track", "publisher", "bundle", "seller", "artist", "broker", "app_name"}
IDENTITY = ("publisher", "bundle", "seller", "artist")
FORMAT = "apple-cn-independent-v1"


def label(value):
    return isinstance(value, str) and 0 < len(value) <= 240 and value.strip() == value and value.isprintable()


def registry(known, path=REGISTRY, *, related=None):
    tracks = {str(row["trackId"]) for row in known.values()}
    names = {(row["broker"], row["app_name"].casefold()) for row in known.values()}
    apps, bundles, issuers = {}, set(), {}
    for kind, source in (("candidate", path), ("related", related)):
        if source is None:
            continue
        rows = json.loads(source.read_text(encoding="utf-8"))
        fields = LABELS if kind == "candidate" else LABELS | {"anchor"}
        if not isinstance(rows, list) or not rows:
            raise ValueError("empty registry")
        for row in rows:
            if (not isinstance(row, dict) or set(row) != fields
                    or not all(label(v) for v in row.values()) or len(row["broker"]) > 100
                    or len(row["app_name"]) > 150 or (kind == "related" and
                        known.get(row["anchor"], {}).get("broker") != row["broker"])):
                raise ValueError("registry fields")
            track, bundle = row["track"], row["bundle"].casefold()
            name = (row["broker"], row["app_name"].casefold())
            if (not re.fullmatch("[1-9][0-9]{0,19}", track)
                    or not re.fullmatch("[1-9][0-9]{0,19}", row["publisher"])
                    or not re.fullmatch("[a-z0-9.-]+", bundle)
                    or track in apps or track in tracks or bundle in bundles or name in names
                    or issuers.setdefault(row["publisher"], row["broker"]) != row["broker"]):
                raise ValueError("ambiguous product")
            apps[track] = row
            bundles.add(bundle)
            names.add(name)
    return apps


def products(known):
    result = {}
    for track, row in registry(known, related=RELATED).items():
        key = ("related-" if "anchor" in row else "app-cn-") + track
        if key in known:
            raise ValueError("existing subscription")
        result[key] = dict(row, source_id=key, trackId=track)
    return result


@lru_cache(maxsize=1)
def archive_directory():
    from app.app_identity import catalog
    return products({row["source_id"]: row for row in catalog()})


def confirmed_archive(row):
    """观察记录只按独立商店标识和已核对原文引用，不接管任何历史别名。"""
    app = archive_directory().get(row.app_key)
    proof = row.proof
    if (not app or not isinstance(proof, dict) or not row.notes or not row.version
            or row.broker != app["broker"] or row.app_name != app["app_name"] or row.store_app_id != app["track"]
            or row.url != "https://apps.apple.com/cn/app/id" + app["track"] + "?v=" + row.version
            or proof.get("notes") != sha256(row.notes.encode()).hexdigest()):
        return None
    issuer = proof.get("issuer")
    if (isinstance(issuer, dict) and issuer.get("catalog") == FORMAT
            and issuer.get("anchor") == app.get("anchor")
            and all(issuer.get(k) == app[k] for k in ("track", *IDENTITY))
            and re.fullmatch("[a-f0-9]{64}", str(issuer.get("lookup")))):
        return app
    return None
