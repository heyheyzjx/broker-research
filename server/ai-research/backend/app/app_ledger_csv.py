"""Export a canonical, unabridged version ledger without loading raw payloads or private notes."""

import codecs
import csv
from datetime import timedelta
from functools import partial
import re
from tempfile import SpooledTemporaryFile
from urllib.parse import parse_qsl, urlencode, urlsplit

from starlette.responses import StreamingResponse

from app.app_ledger import _eligible, _label, _matching_rows, version_scope
from app.models import AppVersion as V

STORES = {"app_store": "Apple App Store", "xiaomi": "小米应用商店", "tencent": "应用宝"}
HOSTS = {"app_store": ("apps.apple.com", "itunes.apple.com"), "xiaomi": ("app.mi.com",),
         "tencent": ("sj.qq.com",)}
QUALITY = {"valid": "有说明 · 待核实", "vague": "笼统说明", "duplicate": "重复说明", "undisclosed": "未披露"}
COLUMNS = ("券商名称", "APP 名称", "产品标识", "应用商店", "商店编号", "安卓包名", "版本", "构建号",
           "发布日期（北京时间）", "说明质量", "更新说明原文", "商店链接")
FORMULA = re.compile(r"^[\t\r\n]|^[\s\ufeff\x00-\x1f]*[=+\-@＝＋－＠]")


def _cell(value):
    text = "" if value is None else str(value)
    return "'" + text if FORMULA.match(text) else text


def _link(store, value):
    if not value or "\\" in value or any(c in value for c in "\r\n\t"):
        return ""
    try:
        url = urlsplit(value)
        if url.scheme != "https" or url.netloc.lower() not in HOSTS[store]:
            return ""
        query = urlencode([(k, v) for k, v in parse_qsl(url.query, max_num_fields=32)
                           if k in ("id", "v", "version", "l", "platform")])
        return url._replace(query=query, fragment="").geturl()
    except ValueError:
        return ""


def write_ledger(db, target, *, broker, app_key, store, q, quality, feature_key):
    """One filtered cursor for every matching release. Grouping identical notes is display-only."""
    from app.app_features import feature_catalog_map

    mapping, _, scoped, tags = version_scope(
        db, days=0, broker=broker, app_key=app_key, store=store, feature_key=feature_key)
    query, release_id, term = _eligible(db, scoped, mapping, q, quality)
    rows = query.join(V, V.id == release_id).add_columns(
        V.app_key, V.store, V.broker, V.app_name, V.store_app_id, V.package, V.version,
        V.version_code, V.quality, V.notes, V.url).order_by(V.published_at.desc().nullslast(), V.id.desc())
    target.write(codecs.BOM_UTF8)
    out = csv.writer(codecs.getwriter("utf-8")(target), quoting=csv.QUOTE_ALL)
    header = COLUMNS
    if tags is not None:
        label = feature_catalog_map()[feature_key]["label"]
        header += ("筛选功能", "依据状态", "功能引文")
    out.writerow(header)
    count = 0
    for row in _matching_rows(rows, mapping, term, False, tags):
        app = mapping.identity(row)
        day = (row.published_at + timedelta(hours=8)).date().isoformat() if row.published_at else ""
        cols = [app["broker"], app["app_name"], app["app_key"], STORES[row.store], row.store_app_id,
                row.package, _label(row.version), row.version_code, day, QUALITY[row.quality],
                row.notes, _link(row.store, row.url)]
        if tags is not None:
            tag = tags[mapping.release(row)]
            cols.extend((label, "待核实" if tag.get("hint") else "已确认", tag["evidence"]))
        out.writerow(map(_cell, cols))
        count += 1
    return count


class _Download(StreamingResponse):
    def __init__(self, stream, count):
        self.stream = stream
        size = stream.tell()
        stream.seek(0)
        super().__init__(iter(partial(stream.read, 65536), b""), media_type="text/csv; charset=utf-8",
                         headers={"Content-Disposition": 'attachment; filename="app-versions.csv"',
                                  "Content-Length": str(size), "X-Export-Rows": str(count),
                                  "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            self.stream.close()


def download(**filters):
    """Finalize before sending headers. A slow download never holds a DB connection."""
    from app.deps import SessionLocal

    stream = SpooledTemporaryFile(max_size=256 * 1024)
    try:
        with SessionLocal() as db:
            if db.get_bind().dialect.name == "postgresql":
                db.connection(execution_options={"isolation_level": "REPEATABLE READ",
                                                 "postgresql_readonly": True})
            count = write_ledger(db, stream, **filters)
        return _Download(stream, count)
    except BaseException:
        stream.close()
        raise
