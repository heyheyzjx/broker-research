"""主站阅读反馈。仅调整展示，不改写 AIHOT 评分、归类或原文。"""
from collections import Counter, defaultdict
from datetime import datetime
import hashlib
import hmac
import re
import time
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func
from sqlalchemy.exc import SQLAlchemyError

from app import deps
from app.broker_relevance import routine_reason
from app.models import BrokerFeedback
from app.security import JWT_SECRET


class Vote(BaseModel):
    model_config = ConfigDict(extra="forbid")
    choice: Literal["useful", "irrelevant", "margin", "wealth", "terminal", "organization", "industry", "clear"]


def ticket(item_id, line, uid, expires):
    message = f"broker-v1:{uid}:{item_id}:{line}:{expires}".encode()
    return hmac.new(JWT_SECRET.encode(), message, hashlib.sha256).hexdigest()


def verify(item_id, key, uid):
    parts = key.split(".")
    if len(parts) == 3 and re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", item_id):
        line, expires, sig = parts
        if (re.fullmatch(r"[0-9]{10}", expires) and int(expires) >= time.time()
                and re.fullmatch("[0-9a-f]{64}", sig)
                and hmac.compare_digest(ticket(item_id, line, uid, expires), sig)):
            return line
    raise HTTPException(403, "请刷新列表后重试")


def quality(rows, uid):
    counts = Counter(r.choice for r in rows)
    mine = next((r.choice for r in rows if r.user_id == uid), "")
    return dict(mine=mine, **_consensus(counts))


def _consensus(counts):
    good, bad = counts.pop("useful", 0), counts.pop("irrelevant", 0)
    # 分类纠错不计作负面评价。小样本不改变其他人的列表。
    correction = next((k for k, n in counts.items() if n >= 3 and n * 2 > sum(counts.values())), "")
    return dict(suggested=correction,
                consensus="irrelevant" if bad >= 3 and bad >= 3*good else
                          "useful" if good >= 3 and good >= 3*bad else "")


def research_signals(items):
    """按原始业务线批量读票。只传递汇总结论，不暴露账号或个人选项。"""
    ids = list({r["id"] for r in items if r.get("id")})
    if not ids:
        return {}
    counts = defaultdict(Counter)
    f = BrokerFeedback
    try:
        with deps.SessionLocal() as db:
            for start in range(0, len(ids), 900):
                rows = db.query(f.item_id, f.original_line, f.choice, func.count()).filter(
                    f.item_id.in_(ids[start:start + 900])).group_by(f.item_id, f.original_line, f.choice)
                for ident, line, choice, n in rows:
                    counts[ident, line][choice] = n
    except SQLAlchemyError:
        return {}
    return {key: _consensus(votes) for key, votes in counts.items() if sum(votes.values()) >= 3}


def signal_for(item, signals):
    return signals.get((item.get("id"), item.get("businessLine") or ""), {})


def noise_reason(item, *, routine=None):
    if routine is None:
        routine = routine_reason(item)
    if routine:
        return routine
    # Only flag explicit formats. Protect business evidence even in promotional headlines.
    title = item.get("title") or ""
    text = title + " " + (item.get("summary") or "")
    if item.get("selected"):
        return ""
    # Preserve operational changes and aggregate research before matching tickers.
    if re.search(r"授信|合约展期|担保品|追保|融资利率|信用账户|两融开户|还款|风险预警|"
                 r"合约延期|展期申请|可用额度|风险提示功能|自助办理|业务办理|系统升级|系统改造|投顾|资产配置|智能客服|交易终端|折算率|保证金比例|"
                 r"业务规则|客户经理|上线|试点|改版|行业研究|全市场|周报|月报", text):
        return ""
    if (re.search(r"融资净买入|融资净偿还|融资净卖出|融券净卖出|融券偿还|融资买入额|融资偿还额|融资余额|融券余额|融券余量|两融余额", title)
            and re.search(r"\d+(?:\.\d+)?\s*[万亿]?(?:元|股)", title)
            and re.search(r"个股|[（(]\d{6}(?:\.(?:SH|SZ|BJ))?[）)]|(?<!\d)\d{6}\.(?:SH|SZ|BJ)(?![a-z])", title, re.I)):
        return "个股两融交易播报"
    if re.search(
        r"融资融券|两融|融券|担保品|保证金|授信|折算率|维持担保|信用账户|融资利率|融资余额|融资净买入"
        r"|投顾|资产配置|财富管理|客户分层|智能客服|交易系统|交易终端|风控系统|券商APP|版本更新", text, re.I
    ):
        return ""
    if re.search(r"涨停复盘|今日收盘|收盘速递|午间看盘|早盘速递|盘中异动|龙虎榜|今日行情|涨跌榜", title):
        return "行情播报"
    if re.search(r"抽大奖|领红包|限时抢购|转发有礼|签到有礼|节日快乐|假期快乐", title):
        return "营销或节日活动"
    return ""


def attach_links(items, uid):
    """只给本次公开读取生成当前账号的原文凭据。"""
    expires = int(time.time()) + 86400
    valid = []
    for item in items:
        ident = item.get("id")
        if not isinstance(ident, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", ident):
            continue
        line = item.get("businessLine") or ""
        if not re.fullmatch(r"[a-z_]{0,32}", line):
            continue
        key = f"{line}.{expires}.{ticket(ident, line, uid, expires)}"
        item["url"] = f"/api/broker/original/{ident}?key={key}"
        item["key"] = key
        valid.append(ident)
    return valid


def attach(items, uid):
    for item in items:
        item["noise"] = noise_reason(item)
    valid = attach_links(items, uid)
    if not valid:
        return
    grouped = defaultdict(list)
    try:
        with deps.SessionLocal() as db:
            for row in db.query(BrokerFeedback).filter(BrokerFeedback.item_id.in_(valid)):
                grouped[row.item_id].append(row)
    except SQLAlchemyError:
        # 迁移尚未执行时仍能浏览、打开原文。
        return
    for item in items:
        if "key" in item:
            line = item.get("businessLine") or ""
            rows = [r for r in grouped[item["id"]] if r.original_line == line]
            item["feedback"] = quality(rows, uid)


def save(ident, line, uid, choice):
    if choice == line:
        raise HTTPException(422, "请选择不同的业务板块")
    try:
        with deps.SessionLocal.begin() as db:
            if choice == "clear":
                db.query(BrokerFeedback).filter_by(item_id=ident, user_id=uid, original_line=line).delete()
            else:
                # A double click or two tabs may submit a first vote concurrently.
                if db.get_bind().dialect.name == "sqlite":
                    from sqlalchemy.dialects.sqlite import insert
                else:
                    from sqlalchemy.dialects.postgresql import insert
                values = dict(original_line=line, choice=choice, updated_at=datetime.utcnow())
                statement = insert(BrokerFeedback).values(item_id=ident, user_id=uid, **values)
                db.execute(statement.on_conflict_do_update(index_elements=["item_id", "user_id"], set_=values))
            return quality(db.query(BrokerFeedback).filter_by(item_id=ident, original_line=line).all(), uid)
    except SQLAlchemyError as exc:
        raise HTTPException(503, "反馈未保存，请稍后重试") from exc


def review():
    """近 30 天每条资讯的有效反馈汇总，管理页不返回账号信息。"""
    from datetime import timedelta
    from sqlalchemy import func

    f = BrokerFeedback
    try:
        with deps.SessionLocal() as db:
            grouped = db.query(f.original_line, f.choice, func.count(), func.count(func.distinct(f.item_id))).filter(
                f.updated_at >= datetime.utcnow() - timedelta(days=30)
            ).group_by(f.original_line, f.choice).order_by(f.original_line, f.choice)
            return [dict(line=line, choice=choice, votes=votes, articles=articles)
                    for line, choice, votes, articles in grouped]
    except SQLAlchemyError:
        return None
