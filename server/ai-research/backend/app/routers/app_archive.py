"""两融功能档案。公开材料按功能归档，个人观察由独立接口读写。"""
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import text

from app import deps
from app.android_apps import verified_note
from app.app_features import credit_context, disclosed_change, mobile_proof, note_sections, uncertain_change
from app.app_versions import base_notes_quality
from app.credit_language import ARCHIVE_ACTIONS, explicit_action
from app.app_identity import AppMap
from app.models import AppFollow, AppObservation, AppVersion
from app.app_wechat import (CREDIT, PATTERNS, ProductIndex, credit_operation, current_snapshot,
                            post_key, public_articles)

router = APIRouter()
CN = timezone(timedelta(hours=8))
# 展示名、命中词和研究问题。只提供线索，不推断客户权限。
TOPICS = {
    "extend": ("合约展期", r"展期|合约续期", "申请入口、可选合约与审批节点如何展示？"),
    "batch": ("批量展期", r"批量.{0,6}展期|展期.{0,6}批量", "能否逐笔查看失败原因？"),
    "progress": ("审批进度", r"审批进度|审核进度|展期进度", "能否查看当前节点和补件提示？"),
    "contract": ("合约与负债查询", r"合约[^，,、。；;：:【]{0,6}查询|查询[^，,、。；;：:【]{0,6}(?:合约|负债)|负债(?:查询|明细|列表|汇总查询)|合约明细|资产负债[及和]可用保证金|信用负债支持按证券展示|信用持仓[^。；;【]{0,24}查合约", "到期日、负债余额和费用如何展示？"),
    "collateral": ("担保品查询", r"担保品.{0,6}(查询|清单|折算率|划转明细)|折算率查询", "有无折算率变化提示？"),
    "transfer": ("担保品划转", r"担保品.{0,6}划转|划转担保品|担保证券划[入出]|担保品转入无需填写", "能否批量划转、选择股东账户、核对划转记录？"),
    "warning": ("维保比例、预警与风险揭示", r"维持担保比例|维保比例|维保率|追保提醒|风险预警|平仓预警|集中度分组规则", "哪些操作会触发风险揭示，预警如何触达客户？"),
    "notify": ("到期与结息提醒", r"到期提醒|到期通知|到期合约提醒|月度结息提醒", "哪些事项主动提醒，支持哪些渠道？"),
    "credit": ("授信与额度", r"信用额度|授信额度|调额申请|两融授信", "是否披露额度申请和审批流程？"),
    "repay": ("还款还券与还息", r"直接还款|卖券还款|买券还券|还款还券|现金还款|现券还券|指定合约还款|卖券还息|主动还息|现金还息|仅还利息", "能否指定偿还合约或先还息？"),
    "rates": ("利息与费率", r"两融利率|融资利率|融资利息|融券费用|利息试算|两融净佣金|两融偿还息费|融资合约详情展示.{0,3}利率", "费率和计息区间是否可核对？"),
    "calculator": ("两融试算", r"两融计算器|信用交易试算|提保计算器|资产提取计算器|维保比精算仪|(?:可取金额|资产转入|资产转出|融资买入|维比).{0,4}(?:测算|试算)", "有哪些试算入口，交易前能否预估维保比例？"),
    "orders": ("信用委托与批量操作", r"智能订单|智能委托|信用条件单|融资定价买入条件单|两融算法交易|闪电(?:交易)?下单|一键撤单|批量(?:买入|卖出|下单|交易|撤单)|自动拆单|新增拆单", "下单、拆单与撤单分别支持哪些账户和操作？"),
    "order_settings": ("委托参数与撤单", PATTERNS["margin_entry"], "能否调整下单步长、默认价格和数量，能否看到价格限制？"),
    "fills": ("成交汇总与历史查询", PATTERNS["margin_fills"], "成交数据按什么口径汇总，历史记录能查到哪一年？"),
    "bank_transfer": ("银证转账与流水", PATTERNS["margin_bank"] + r"|信用银证转账|两融转账", "能否查看可转金额、转账状态和历史流水？"),
    "subscription": ("信用新股申购与打新", PATTERNS["margin_subscription"], "可否预约，覆盖新股还是新债？"),
    "conversion": ("信用转股与回售", PATTERNS["margin_conversion"], "能否执行转股、回售、撤单并查进度？"),
    "beijing": ("北交所两融交易", PATTERNS["margin_beijing"], "北交所两融涉及交易入口、标的查询还是额度提示？"),
    "after_hours": ("信用盘后委托", PATTERNS["margin_after_hours"], "哪些板块支持信用账户盘后定价或委托？"),
    "block": ("信用大宗交易", PATTERNS["margin_block"], "大宗交易在信用账户可办理到哪一步？"),
    "special": ("专项融资融券", PATTERNS["margin_special"], "专项额度能否申请、查询或用于委托？"),
    "coupon": ("信用利息券", PATTERNS["margin_coupon"], "利息券如何领取、核销或抵扣？"),
    "suitability": ("两融适当性校验", PATTERNS["margin_suitability"], "交易前有哪些适当性匹配和风险揭示？"),
    "service": ("两融专区与服务入口", PATTERNS["margin_service"], "专区、登录和常用功能怎样触达？"),
    "positions": ("信用持仓与盈亏", r"(?:持仓|清仓).{0,10}(?:盈亏|仓位|持有天数|成本价|查询|融资股数)|持仓股管理|浮动盈亏|已清仓股票|持仓增加展示内容", "能否区分自有与融资持仓、查询单只证券盈亏？"),
    "lending": ("融券与券源", r"券源查询|预约融券|券源预约|可融券查询", "如何筛选可融券标的，是否能查看可用数量？"),
}
STORES = ("app_store", "appgallery", "xiaomi")
VERSION = re.compile(r"(?:[vV]|版本号?\s*[:：]?|[Aa][Pp][Pp])\s*(\d+(?:\.\d+){1,4})(?![\d.])")


def day(dt):
    return (dt + timedelta(hours=8)).date().isoformat() if dt else None


def disclosure(text, pattern, version=None, *, action_rule=None):
    # A mention in a separate bullet cannot establish the business context.
    sections = note_sections(text, version)
    hits = [s.strip() for s in sections if re.search(pattern, s) or (action_rule and action_rule.search(s))]
    contextual = [s for s in hits if credit_context(s)]
    if not contextual:
        return (hits[0], "两融语境与功能分属不同条目") if hits and any(CREDIT.search(s) for s in sections) else ("", "")
    for quote in contextual:
        if uncertain_change(quote):
            return quote, "包含预告、限制或撤回表述"
        if re.search(r"普通(?:账户|交易)|期权交易|理财产品|非信用",quote):
            return quote, "同一句还提到其他业务，需核对适用账户"
    action = re.compile(pattern)
    for quote in contextual:
        if 4 <= len(quote) <= 200 and explicit_action(quote, action_rule):
            return quote, ""
        if not credit_operation(quote, action):
            return quote, "信用账户与具体操作的对应关系待核实"
        if disclosed_change(quote) or re.search(r"推出|提供", quote):
            return quote, ""
    return contextual[0], "未说明具体变化"


def version_dates(records, number, published):
    if not number:
        return []
    result = []
    for store in STORES:
        matches = [dt for source, version, dt in records if store == source and number == version]
        if not matches:
            continue
        known = day(matches[0]) if len(matches) == 1 else None
        lag = ((date.fromisoformat(published) - date.fromisoformat(known)).days
               if published and known else None)
        result.append(dict(store=store, published=known, days=lag, ambiguous=len(matches) > 1))
    return result


def archive(db, topic):
    if topic not in TOPICS:
        raise HTTPException(422, "未知功能")
    pattern = re.compile(TOPICS[topic][1])
    action_rule = ARCHIVE_ACTIONS.get(topic)
    apps = {}
    events = []
    versions = defaultdict(list)
    mapping = AppMap(db)
    v = AppVersion
    index = mapping.release_index(db.query(v).filter(v.store.in_(STORES)))
    rows = db.query(v.app_key, v.broker, v.app_name, v.store, v.version, v.store_app_id, v.published_at,
                    v.last_observed_at, v.first_observed_at, v.quality, v.notes, v.url,
                    v.platform, v.package, mobile_proof()).join(
        index, index.c.id == v.id).order_by(v.published_at.desc().nullslast(), v.id.desc())
    for row in rows.yield_per(128):
        if row.store == "xiaomi" and not verified_note(row):
            continue
        identity = mapping.identity(row)
        key = identity["app_key"]
        app = apps.setdefault(key, dict(key=key, name=identity["app_name"],
                                        broker=identity["broker"], stores={}))
        if row.store == "app_store" and "app_store" not in app["stores"]:
            app.update(trackId=mapping.apps.get(key, {}).get("trackId") or row.store_app_id, version=row.version)
        stat = app["stores"].setdefault(row.store, dict(count=0, clear=0, missing_date=0,
                                                       missing_id=0, latest=day(row.last_observed_at)))
        stat["count"] += 1
        stat["latest"] = max(stat["latest"] or "", day(row.last_observed_at) or "")
        stat["missing_date"] += int(not row.published_at)
        stat["missing_id"] += int(not row.store_app_id)
        clear = base_notes_quality(row.notes) == "valid"
        stat["clear"] += int(clear and row.quality != "duplicate")
        versions[key].append((row.store, row.version, row.published_at))
        # 主题词在原文中都没有出现时，无须切分版本与条目。命中仍按原规则复核。
        if not (pattern.search(row.notes or "") or (action_rule and action_rule.search(row.notes or ""))):
            continue
        quote, caveat = disclosure(row.notes, pattern, row.version, action_rule=action_rule)
        if not quote:
            continue
        if not caveat and row.quality == "duplicate":
            caveat = "重复说明"
        if not caveat and not clear:
            caveat = "说明不充分"
        qualified = not caveat
        events.append(dict(app=key, source=row.store, published=day(row.published_at),
                           discovered=day(row.first_observed_at), version=row.version,
                           kind="商店披露" if qualified else "待核实", quote=quote[:500], url=row.url,
                           candidates=[], caveat=caveat, repeated=row.quality == "duplicate"))

    # 优先列可回查的功能片段，保留原有精选标题检索，同一原文每个主题仅出现一次。
    seen = set()
    def add_wechat(key, url, title, posted, discovered, quote, kind):
        seen.add(post_key(url))
        # 只用标题中的唯一版本号比对日期，正文和模型均不能指定版本。
        explicit = set(VERSION.findall(title))
        number = next(iter(explicit)) if len(explicit) == 1 else None
        comparisons = version_dates(versions[key], number, posted)
        events.append(dict(app=key, source="wechat", published=posted, discovered=discovered, version=number,
                           kind=kind or ("标题提及版本" if number else "公众号线索"), quote=quote, url=url,
                           candidates=[r["store"] for r in comparisons], comparisons=comparisons, repeated=False))

    for clue in (current_snapshot(db, mapping) or {}).get("rows", []):
        key, quote = mapping.key(clue["app_key"]), clue["quote"]
        if key not in apps or post_key(clue["url"]) in seen or not CREDIT.search(quote) or not re.search(pattern, quote):
            continue
        posted = day(datetime.fromisoformat(clue["published_at"])) if clue["published_at"] else None
        found = day(datetime.fromisoformat(clue["collected_at"])) if clue["collected_at"] else None
        kind = {"body": "原文", "title": "标题", "summary": "摘要"}[clue["origin"]]
        add_wechat(key, clue["url"], clue["title"], posted, found, quote, kind + "线索 · 待核实")
    directory = ProductIndex((key, a["broker"], [a["name"]]) for key, a in apps.items())
    for article in public_articles(db):
        if post_key(article.url) in seen:
            continue
        text = (article.title or "") + "。" + (article.summary or "")
        if not CREDIT.search(text) or not re.search(pattern, text):
            continue
        matched = directory.resolve(article.source or "", text)
        if not matched:
            continue
        add_wechat(matched[0], article.url, article.title or "", day(article.published_at),
                   day(article.collected_at), article.title, None)
    events.sort(key=lambda e: e["published"] or e["discovered"] or "", reverse=True)
    return dict(topics=[dict(key=k, name=v[0], question=v[2]) for k,v in TOPICS.items()],
                apps=list(apps.values()), events=events)


@router.get("/broker/apps/archive")
def public_archive(topic: str = "extend"):
    with deps.SessionLocal() as db:
        result = archive(db, topic)
        from app.app_icons import attach_icons
        from app.deps import redis_client
        from redis.exceptions import RedisError
        try:
            attach_icons(result["apps"], redis_client)
        except RedisError:
            pass
        for app in result["apps"]:
            app.pop("trackId", None)
            app.pop("version", None)
        return result


class Observation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    app_key: str = Field(min_length=1, max_length=120)
    topic: str = Field(max_length=40)
    platform: Literal["iOS", "华为", "其他安卓", "未知"]
    version: str = Field(default="", max_length=60)
    observed_on: date
    finding: Literal["看到入口", "查看流程", "未找到", "待核实"]
    note: str = Field(min_length=1, max_length=1200)

    @field_validator("observed_on")
    @classmethod
    def not_future(cls, value):
        if value > datetime.now(CN).date():
            raise ValueError("体验日期不能在未来")
        return value


def private_owner(response: Response, user=Depends(deps.require_admin)):
    response.headers["Cache-Control"] = "private, no-store"
    return user["id"]


def mine(db, owner):
    return db.query(AppObservation).filter(AppObservation.owner_id == owner)


@router.get("/admin/app-observations")
def observations(owner=Depends(private_owner)):
    with deps.SessionLocal() as db:
        return [dict(id=row.id, revision=row.revision, **{k:getattr(row,k) for k in Observation.model_fields})
                for row in mine(db, owner).order_by(AppObservation.observed_on.desc(), AppObservation.id.desc())]


def validate(db, data):
    keys = AppMap(db).expand([data.app_key])
    if data.topic not in TOPICS or not db.query(AppVersion.id).filter(AppVersion.app_key.in_(keys)).first():
        raise HTTPException(422, "请选择台账内的 APP 和功能")


@router.post("/admin/app-observations", status_code=201)
def create(data: Observation, owner=Depends(private_owner)):
    with deps.SessionLocal.begin() as db:
        validate(db, data)
        row = AppObservation(owner_id=owner, **data.model_dump())
        db.add(row)
        db.flush()
        return {"id": row.id}


def current(db, owner, note_id, revision):
    return mine(db, owner).filter_by(id=note_id, revision=revision)


@router.put("/admin/app-observations/{note_id}")
def update(note_id: int, data: Observation, revision: int = Query(ge=1), owner=Depends(private_owner)):
    with deps.SessionLocal.begin() as db:
        validate(db, data)
        if not current(db, owner, note_id, revision).update(dict(**data.model_dump(), revision=revision+1)):
            raise HTTPException(409, "记录已变更或不可用，请刷新")
        return {"id": note_id}


@router.delete("/admin/app-observations/{note_id}")
def remove(note_id: int, revision: int = Query(ge=1), owner=Depends(private_owner)):
    with deps.SessionLocal.begin() as db:
        if not current(db, owner, note_id, revision).delete():
            raise HTTPException(409, "记录已变更或不可用，请刷新")
        return {"deleted": True}


class FollowChoice(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    following: bool


@router.get("/broker/apps/updates")
def recent_updates(response: Response, days: int = Query(30, ge=1, le=90),
                   store: Literal["app_store", "xiaomi", "tencent", "tracked"] = "app_store",
                   app: str = Query("", max_length=100), q: str = Query("", max_length=100),
                   mine: bool = False, margin: bool = False,
                   offset: int = Query(0, ge=0, le=2147483647), limit: int = Query(30, ge=1, le=100),
                   user=Depends(deps.current_user)):
    from app.app_ledger import update_digest

    response.headers["Cache-Control"] = "private, no-store"
    if "\x00" in q or "\x00" in app:
        raise HTTPException(400, "无效搜索词")
    with deps.SessionLocal() as db:
        return update_digest(db, user_id=user["id"] if mine else None, days=days, store=store,
                             app=app.strip(), q=q.strip(), margin=margin, offset=offset, limit=limit)


@router.get("/broker/apps/follows")
def my_follows(response: Response, user=Depends(deps.current_user)):
    response.headers["Cache-Control"] = "private, no-store"
    with deps.SessionLocal() as db:
        mapping = AppMap(db)
        return sorted({mapping.key(key) for key, in db.query(AppFollow.app_key).filter_by(user_id=user["id"])})


@router.put("/broker/apps/follows/{app_key}")
def update_follow(app_key: str, choice: FollowChoice, response: Response, user=Depends(deps.current_user)):
    from app.app_features import load_catalog

    response.headers["Cache-Control"] = "private, no-store"
    if len(app_key) > 120:
        raise HTTPException(422, "应用标识过长")
    with deps.SessionLocal.begin() as db:
        mapping = AppMap(db)
        app_key = mapping.key(app_key)
        pair = dict(user_id=user["id"], app_key=app_key)
        if choice.following:
            if (not db.query(AppVersion.id).filter_by(app_key=app_key).first()
                    and not any(a["source_id"] == app_key for a in load_catalog())):
                raise HTTPException(404, "未找到应用")
            db.execute(text("INSERT INTO app_follows (user_id, app_key) VALUES (:user_id, :app_key) "
                            "ON CONFLICT (user_id, app_key) DO NOTHING"), pair)
        else:
            db.query(AppFollow).filter_by(user_id=user["id"]).filter(
                AppFollow.app_key.in_(mapping.expand([app_key]))).delete(synchronize_session=False)
    return {"app_key": app_key, "following": choice.following}
