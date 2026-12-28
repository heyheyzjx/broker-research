"""按公开包名、开发者和 Apple ID 核对同一款交易终端。供主站和归档工具共用。"""
from functools import lru_cache
import hashlib
import json
import re

from app.observed_apps import DATA, products

IDENTITIES = DATA / "android-identities.json"
EXTRA = DATA / "android-observed.json"
PREFIX = {"xiaomi": "https://app.mi.com/details?id=", "tencent": "https://sj.qq.com/appdetail/"}
PACKAGE = re.compile(r"[a-zA-Z][a-zA-Z0-9_]*(?:[.][a-zA-Z0-9_]+)+")
FORMAT = "android-cn-pair-v1"


def bindings(catalog):
    pairs = json.loads(IDENTITIES.read_text(encoding="utf-8"))
    packages = set()
    for key, row in pairs.items():
        package = row["package"]
        if (not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+", package)
                or package in packages or row["binding"] not in ("apple_id", "candidate")
                or key not in catalog or str(catalog[key]["trackId"]) != row["track"]):
            raise ValueError("安卓映射冲突或产品目录已变化")
        packages.add(package)
    return pairs


def registry(base, extra=EXTRA):
    entries = bindings(base)
    known = products(base)
    extra_rows = json.loads(extra.read_text(encoding="utf-8"))
    if not isinstance(extra_rows, dict) or not extra_rows or not extra_rows.keys() <= known.keys():
        raise ValueError("unknown product")
    for key, row in extra_rows.items():
        if set(row) != {"package", "developer", "track"} or row["track"] != known[key]["track"]:
            raise ValueError("product changed")
        entries[key] = dict(package=row["package"], track=row["track"], binding="apple_id",
                            tencent=row["developer"], xiaomi=row["developer"])
    apps = base | known
    packages, pairs = set(), {}
    for key, row in entries.items():
        package = row["package"]
        if not isinstance(package, str) or not PACKAGE.fullmatch(package) or len(package) > 120 or package.casefold() in packages:
            raise ValueError("package conflict")
        packages.add(package.casefold())
        # 两端均须同一法人。只有同名产品、主体不同或没有对应 Apple ID 的都留在单独研究库。
        if row["binding"] != "apple_id" or row.get("xiaomi") != row.get("tencent"):
            continue
        issuer = row["xiaomi"]
        if not isinstance(issuer, str) or not issuer or not issuer.isprintable() or issuer.strip() != issuer or len(issuer) > 120:
            raise ValueError("issuer")
        if str(apps[key]["trackId"]) != row["track"]:
            raise ValueError("track")
        pairs[key] = row
    return apps, pairs


@lru_cache(maxsize=1)
def directory():
    from app.app_identity import catalog
    apps, pairs = registry({row["source_id"]: row for row in catalog()})
    return {key: (apps[key], pair) for key, pair in pairs.items()}


def verified_note(row):
    """仅在来源、日期、版本和说明仍与原件一致时允许作为安卓线索。"""
    proof = getattr(row, "proof", None)
    if (row.store != "xiaomi" or not isinstance(proof, dict) or proof.get("kind") != FORMAT
            or not row.notes or not row.version or not row.published_at or row.platform != "android"):
        return False
    product = directory().get(row.app_key)
    if not product:
        return False
    app, pair = product
    package = pair["package"]
    return (row.broker == app["broker"] and row.app_name == app["app_name"]
            and row.store_app_id == row.package == proof.get("package") == package
            and row.url == PREFIX[row.store] + package and proof.get("track") == pair["track"]
            and proof.get("developer") == pair[row.store] and proof.get("version") == row.version
            and proof.get("date") == row.published_at.date().isoformat()
            and all(re.fullmatch("[0-9a-f]{64}", str(proof.get(k))) for k in ("page", "peer", "batch"))
            and proof.get("notes") == hashlib.sha256(row.notes.encode()).hexdigest())
