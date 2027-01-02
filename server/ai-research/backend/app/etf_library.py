"""Admin-managed watch list. Only complete validated rows replace cached history."""
import re
import time
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
from sqlalchemy import Column, String, JSON, inspect, text

from app.models import Base
from app import etf_quotes as quotes

CN = timezone(timedelta(hours=8))


class Archive(Base):
    __tablename__ = "etf_raw_archive"
    key = Column(String(10), primary_key=True)
    payload = Column(JSON, nullable=False)


def valid(items):
    return (type(items) is list and len(items) <= 20 and
            all(type(x) is dict and set(x) == {"code", "sector"} and
                isinstance(x["code"], str) and re.fullmatch(r"(?:5[168][0-9]|159)[0-9]{3}", x["code"])
                and not x["code"].startswith(("511", "513", "518", "519", "510900"))
                and isinstance(x["sector"], str) and re.fullmatch(r"[\u3400-\u9fffA-Za-z0-9_.－-]{1,32}", x["sector"])
                for x in items) and len({x["code"] for x in items}) == len(items))


def config(db, lock=False):
    if lock and db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(732190218)"))
    row = db.get(Archive, "list", populate_existing=True)
    return row.payload if row else dict(items=[], version="", errors={})


def change(db, items, version):
    if not valid(items):
        raise ValueError("清单格式错误或代码重复")
    Archive.__table__.create(db.get_bind(), checkfirst=True)
    current = config(db, True)
    if current["version"] != version:
        raise ValueError("清单已有变更，请刷新后再试")
    data = dict(version=uuid4().hex, items=items, errors={}, pending=bool(items))
    db.merge(Archive(key="list", payload=data))
    db.commit()
    return data["version"]


def compatible(old, new):
    # Do not silently rewrite history, including volume, or backdate a late dividend.
    if not old:
        return True
    prev = old["bars"]
    stop = prev[-1][0]
    return ([r for r in new["bars"] if r[0] <= stop] == prev and
            [r for r in new["cash"] if r[0] <= stop] == old["cash"])


def status(db):
    if not inspect(db.connection()).has_table(Archive.__tablename__):
        return dict(version="", items=[])
    state = config(db)
    items = []
    for entry in state["items"]:
        key = entry["code"]
        row = db.get(Archive, key)
        info = dict(**entry, error=state["errors"].get(key))
        if row:
            p = row.payload
            info.update({k: p[k] for k in ("name", "source", "split", "gap", "stamp", "benchmark")})
            info.update(first=p["bars"][0][0], last=p["bars"][-1][0], count=len(p["bars"]), events=len(p["cash"]))
        items.append(info)
    return dict(version=state["version"], items=items, pending=state.get("pending", False),
                running=state.get("until", 0) > time.time(), checked=state.get("checked"))


def refresh(db, version=None):
    Archive.__table__.create(db.get_bind(), checkfirst=True)
    state = config(db, True)
    if not state["items"] or (version and version != state["version"]):
        return {"skipped": True}
    if state.get("until", 0) > time.time():
        return {"skipped": True, "reason": "busy"}
    key = uuid4().hex
    db.merge(Archive(key="list", payload=dict(state, lease=key, until=time.time()+360)))
    db.commit()
    errors, updates = {}, {}
    started = datetime.now(CN)
    # No incomplete trading day, even for a refresh triggered from the page.
    end = started.date() - timedelta(days=int(started.hour < 16))
    deadline = time.monotonic() + 225
    with httpx.Client(timeout=6, follow_redirects=False) as client:
        try:
            days, benchmark = quotes.calendar(client, end)
        except quotes.BAD:
            days = []
        # Retry the symbols left behind by the previous time budget first.
        for entry in sorted(state["items"], key=lambda x: x["code"] not in state["errors"]):
            code = entry["code"]
            if not days:
                errors[code] = "基准日历未核实"
            elif time.monotonic() >= deadline:
                errors[code] = "等待下一轮"
            else:
                try:
                    updates[code] = dict(quotes.load(client, code, days, end), benchmark=benchmark)
                except quotes.BAD:
                    errors[code] = "日线、分红或产品类型未核实"
    now = datetime.now(CN).isoformat(timespec="seconds")
    current = config(db, True)
    if current.get("lease") != key:
        return {"skipped": True}
    count = 0
    for code, data in updates.items():
        row = db.get(Archive, code)
        if not compatible(row and row.payload, data):
            errors[code] = "历史记录冲突，保留旧版"
            continue
        db.merge(Archive(key=code, payload=dict(data, stamp=now)))
        count += 1
    db.merge(Archive(key="list", payload=dict(items=state["items"], version=state["version"],
                                             errors=errors, checked=now)))
    db.commit()
    return dict(status="ok" if not errors else "partial" if count else "failed",
                updated=count, total=len(state["items"]), date=days[-1] if days else None)


def snapshot(db, codes, version):
    if not inspect(db.connection()).has_table(Archive.__tablename__):
        raise ValueError("尚未配置")
    cfg = config(db, True)
    sectors = {x["code"]: x["sector"] for x in cfg["items"]}
    if (version != cfg["version"] or not codes or len(codes) != len(set(codes))
            or not set(codes) <= sectors.keys()):
        raise ValueError("请刷新后选择标的")
    bars, instruments, dividends, warnings, last = [], [], [], [], set()
    for code in codes:
        row = db.get(Archive, code)
        if not row:
            raise ValueError("存在尚未就绪的标的")
        data = row.payload
        first, end = data["bars"][0][0], data["bars"][-1][0]
        last.add(end)
        instruments.append(dict(code=code, venue="SZ" if code.startswith("159") else "SH", name=data["name"],
                                lot=100, tick=0.001, start=first, end=end, sector=sectors[code]))
        bars.extend(dict(code=code, date=d, open=o, close=c, high=h, low=l, volume=v)
                    for d, o, c, h, l, v in data["bars"])
        for record, ex, pay, cash in data["cash"]:
            stamp = record + " 15:30"
            dividends.append(dict(code=code, record_date=record, ex_date=ex, pay_date=pay,
                                  cash=cash, published_at=stamp, available_at=stamp))
        warnings.append(f"{code} · {data['source']} · 基准 {data['benchmark']} · 核验 {data['stamp']} · "
                        f"起点 {first} · 折算或拆分 {data['split'] or '无'} · 缺口 {data['gap'] or '无'}"
                        + (" · 最近刷新异常，沿用旧版" if code in cfg["errors"] else ""))
    if len(last) != 1 or len(bars) > 75000:
        raise ValueError("截止日不一致或日线超过 75000 条，请缩小选择")
    warnings.append("历史重建。日线按当日、天天基金分红按登记日 15:30 假设可见，仅用于权益核算，非真实发布时间。手数换算存在舍入。行业归属需自行核实。")
    return dict(format="lab-data/1", price="raw", source="主站 ETF 归档 · 未复权 · 天天基金分红",
                calendar=sorted({b["date"] for b in bars}), instruments=instruments,
                bars=bars, dividends=dividends, warnings=warnings)
