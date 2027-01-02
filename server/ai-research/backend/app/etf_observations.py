"""Append-only research observations. Input feeds keep their original meaning."""
import calendar
import math
import re
from time import monotonic
from datetime import date, datetime, timedelta, timezone
from html import unescape

import httpx
from sqlalchemy import Column, Date, Integer, JSON, String, UniqueConstraint, inspect, text

from app.etf_indices import collect
from app.models import Base, IndustryDaily, MarketDaily, MarketValuationDaily

CN = timezone(timedelta(hours=8))
ROOT = "https://www.stats.gov.cn/sj/zxfb/"


class Observation(Base):
    __tablename__ = "etf_observations"
    id = Column(Integer, primary_key=True)
    kind = Column(String(10), nullable=False)
    period = Column(Date, nullable=False, index=True)
    revision = Column(Integer, nullable=False)
    available = Column(String(30), nullable=False)
    payload = Column(JSON, nullable=False)
    __table_args__ = (UniqueConstraint("kind", "period", "revision"),)


def _page(client, path):
    with client.stream("GET", ROOT + path) as response:
        response.raise_for_status()
        body = bytearray()
        for block in response.iter_bytes():
            body.extend(block)
            if len(body) > 2_000_000:
                raise ValueError("page too large")
    return body.decode("utf-8")


def official(client, today):
    # Only follow fixed-format bulletin paths on the same government host.
    anchor = re.compile(r"""<a\b[^>]*href=["']\./(\d{6}/t\d{8}_\d+\.html)["'][^>]*>\s*(\d{4})年(\d{1,2})月中国采购经理指数运行情况\s*</a>""")
    for index in ("", "index_1.html"):
        for path, year, month in anchor.findall(_page(client, index)):
            period = date(int(year), int(month), calendar.monthrange(int(year), int(month))[1])
            if not 0 <= (today - period).days <= 50:
                continue
            body = re.sub(r"\s+", "", unescape(re.sub(r"<[^>]*>", "", _page(client, path))))
            readings = set(re.findall(rf"(?<!\d){int(month)}月份?，制造业采购经理指数[（(]PMI[）)]为(\d+(?:\.\d+)?)%", body))
            if len(readings) != 1 or not 0 < float(next(iter(readings))) < 100:
                raise ValueError("unconfirmed manufacturing PMI")
            return period, {"pmi": float(readings.pop()), "source": "国家统计局", "url": ROOT + path}
    raise ValueError("no recent release")


def fresh_pmi(today):
    try:
        with httpx.Client(timeout=10, follow_redirects=False) as client:
            return official(client, today)
    except (ValueError, httpx.HTTPError):
        # Same monthly series used elsewhere. No forward-filled daily values.
        from app.macro_cycle import fetch_pmi
        values = fetch_pmi()
        if values is not None:
            for period, value in values.dropna().sort_index(ascending=False).items():
                if 0 <= (today - period).days <= 50 and 0 < value < 100:
                    return period, {"pmi": float(value), "source": "东方财富 · AKShare", "url": ""}
    return None


def _valid(value):
    return value is not None and math.isfinite(value) and value > 0


def market(db, today):
    recent = (db.query(MarketDaily.date, MarketDaily.index_close)
              .filter(MarketDaily.date <= today).order_by(MarketDaily.date.desc()).limit(60).all())
    if len(recent) < 60 or any(not _valid(value) for _, value in recent):
        return None
    days = [d for d, _ in recent]
    if (today - days[0]).days > 10 or (days[0] - days[-1]).days > 120:
        return None
    prices = [value for _, value in recent]
    bench = prices[0] / prices[20]
    val = db.get(MarketValuationDaily, days[0])
    erp = val.erp if val and val.erp is not None and math.isfinite(val.erp) else None
    groups = {}
    for row in db.query(IndustryDaily).filter(IndustryDaily.date.in_(days)):
        groups.setdefault(row.code, {})[row.date] = row
    industries = []
    for code, rows in sorted(groups.items()):
        if len(rows) != 60 or not all(_valid(r.close) for r in rows.values()):
            continue
        name = rows[days[0]].name
        if not name or any(r.name != name for r in rows.values()):
            continue
        closes = [rows[d].close for d in days]
        industries.append(dict(code=code, name=name, excess=round(100 * (closes[0] / closes[20] - bench), 6),
                               trend=round(100 * (closes[0] * 60 / sum(closes) - 1), 6)))
    return days[0], dict(trend=round(100 * (prices[0] * 60 / sum(prices) - 1), 6),
                         erp=erp, industries=industries, expected=max(31, len(groups)))


def save(db, kind, observation, stamp):
    if not observation:
        return False
    period, data = observation
    prev = (db.query(Observation).filter_by(kind=kind, period=period)
            .order_by(Observation.revision.desc()).first())
    if prev:
        if stamp <= prev.available or data == prev.payload:
            return False
        if kind == "pmi" and data["source"] != "国家统计局" and prev.payload["source"] == "国家统计局":
            return False
        if kind in ("market", "csi"):
            # A partial second read must not erase a complete first read.
            if prev.payload["erp"] is not None and data["erp"] is None:
                return False
            if {s["code"] for s in prev.payload["industries"]} - {s["code"] for s in data["industries"]}:
                return False
    db.add(Observation(kind=kind, period=period, revision=prev.revision + 1 if prev else 1,
                       available=stamp, payload=data))
    db.flush()
    return True


def refresh(db):
    deadline = monotonic() + 80
    now = datetime.now(CN)
    try:
        monthly = fresh_pmi(now.date())
    except Exception:
        # Upstream timeouts or changed formats must not stop the independent close.
        monthly = None
    with httpx.Client(timeout=4, follow_redirects=False) as client:
        csi = collect(client, now.date(), deadline) if monotonic() < deadline else None
    if db.get_bind().dialect.name == "postgresql":
        if not db.execute(text("SELECT pg_try_advisory_xact_lock(732190217)")).scalar():
            return {"skipped": True, "reason": "busy"}
    daily = market(db, now.date())
    if csi:
        valuation = db.get(MarketValuationDaily, csi[0])
        if valuation and valuation.erp is not None and math.isfinite(valuation.erp):
            csi[1]["erp"] = valuation.erp
    stamp = datetime.now(CN).isoformat(timespec="milliseconds")
    updated = sum(save(db, k, item, stamp) for k, item in (("pmi", monthly), ("market", daily), ("csi", csi)))
    db.commit()
    found = [item for item in (daily, csi) if item]
    count = sum(len(item[1]["industries"]) for item in found)
    complete = monthly and len(found) == 2 and all(
        data["erp"] is not None and len(data["industries"]) == data["expected"] for _, data in found)
    return dict(status="ok" if complete else "partial" if monthly or found else "failed",
                updated=updated, industries=count, date=max((str(d) for d, _ in found), default=None),
                pmi=bool(monthly))


def history(db):
    if not inspect(db.connection()).has_table(Observation.__tablename__):
        return {"format": "etf-market/1", "rows": []}
    items = db.query(Observation).order_by(Observation.available.desc(), Observation.id.desc()).limit(3000).all()
    return {"format": "etf-market/1", "rows": [
        dict(kind=r.kind, date=r.period.isoformat(), revision=r.revision, available=r.available, **r.payload)
        for r in reversed(items)]}
