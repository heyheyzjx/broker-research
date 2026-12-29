"""同业做法对读，区分公开线索与版本说明，不改分类、精选或终端三态。"""
from collections import namedtuple
from datetime import datetime, time, timedelta
from functools import lru_cache
import re
from typing import NamedTuple

from app.aihot_broker import ORG_TOPICS
from app.android_apps import verified_note
from app.app_features import note_matches, note_sections, section_keys, uncertain_change
from app.app_identity import AppMap, catalog
from app.broker_relevance import CREDIT_SCOPE, PLANNED
from app.credit_language import STORE_RULES, STORE_CREDIT
from app.models import AppVersion
from app.observed_apps import archive_directory, confirmed_archive
from app.margin_series import broker_name
from app.release_notes import NOTE_CACHE
from app.story_events import BROKER_RE
from app.peer_research import NEGATED, changes, research_rows


class Scene(NamedTuple):
    name: str
    question: str
    topic: str
    checks: dict


# 动态和版本说明共用委托口径。批量委托记录、查询或撤销不代表可以批量下单。
_BATCH_ORDER = (
    r"(?:两融|融资融券|信用账户|信用交易|融资买入|融券卖出)"
    r"(?:账户|交易|委托|新增|支持|增加|上线|推出|优化|开通|升级|功能|页面|一键|已|可|现|将|试点){0,4}"
    r"批量(?:下单|委托)(?=$|功能|入口|支持|上线|优化|体验|升级|[，。、；,;！!])"
)


# 对照项必须能在同一段披露中找到对应字样。问题只引导回查，不补写结论。
SCENES = {
    "rules": Scene("业务规则", "适用哪些客户或合约，拟何时执行？", r"业务规则|适用条件|风险测评要求", {}),
    "collateral": Scene("担保品划转", "划转能否批量处理，提交前后分别能查到什么？",
        r"担保品|担保证券|可充抵保证金证券|折算率",
        {"批量操作": "批量", "账户切换": "账户切换|切换.{0,5}账户", "转入流程": "担保品转入无需", "划转市值": "划转总?市值",
         "记录查询": "划转记录|划转明细", "折算率": "折算率"}),
    "credit": Scene("开户与授信", "授信额度怎样申请或调整，哪些操作需要客户授权？",
        r"适当性匹配|开户|准入|授信|信用额度|额度(?:申请|调升)|开通两融",
        {"开通": "开户|开通两融|两融开通", "申请": "申请", "授权": "授权", "调额": "调升|调额|浮动授信|额度调整",
         "适当性": "适当性", "审批": "审批|审核", "准入条件": "准入|开户条件|风险测评"}),
    "market": Scene("市场与交易时段", "信用账户能在哪些市场、时段和交易方式下委托？",
        r"北交所(?:两融|融资融券|信用交易)|信用大宗交易|信用账户大宗交易|两融大宗交易|科创板盘后(?:定价|委托)",
        {"北交所": "北交所", "大宗交易": "大宗交易|大宗业务", "科创板": "科创板", "盘后委托": "盘后(?:定价|委托)"}),
    "special": Scene("专项两融", "是否披露专项融资买入、专项融券及其办理渠道？",
        r"专项两融|专项融资(?:买入|融券)|专项融券",
        {"专项融资买入": "专项融资买入", "专项融券": "专项融券", "额度": "额度", "线上办理": "线上|自助"}),
    "order": Scene("信用委托", "信用交易支持哪些委托方式，客户怎样修改或撤销？",
        r"条件单|条件委托|智能订单|智能委托|闪电下单|拆单|批量(?:撤单|买入|卖出|交易)|" + _BATCH_ORDER,
        {"条件单": "条件单|条件委托", "止盈止损": "止盈|止损", "批量买卖": "批量(?:卖出|买入|交易|买、卖)",
         "批量委托": _BATCH_ORDER,
         "批量撤单": "批量撤单", "委托拆分": "拆单|委托拆分", "闪电下单": "闪电(?:交易)?下单", "闪电交易": "信用闪电交易", "市价委托": "场内基金支持市价委托", "智能委托": "智能订单|智能委托|算法交易"}),
    "entry": Scene("下单与撤单", "信用委托可设哪些默认参数，撤单后还需要重新填单吗？",
        r"数量步长|价格笼子|参数设置|默认市价|按金额下单|一键撤单|撤单后|参考委托|夜市委托|同页切换",
        {"数量与步长": "数量步长|数量加减幅度", "仓位设置": "快捷仓位|自定义下单仓位", "按金额下单": "按金额下单|支持金额下单|参考委托金额", "价格提示": "价格笼子|涨跌停价",
         "默认委托": "默认市价|买卖参数", "夜市委托": "夜市委托", "快捷撤单": "一键撤单|同页可?切换", "撤单后再委托": "撤单后继续|撤单并(?:买入|卖出)"}),
    "fills": Scene("成交与交割", "成交后能否及时提醒、汇总查询和核对佣金？",
        r"成交查询|成交提醒|当日成交|成交汇总|交割单|成交明细|历史成交|信用账户BS点|信用交易买卖点",
        {"成交提醒": "成交提醒", "买卖点": "BST?点|买卖点", "历史回查": "历史成交", "明细查询": "成交查询|成交明细", "成交汇总": "成交(?:信息)?汇总",
         "交割单": "交割单", "佣金": "佣金"}),
    "bank": Scene("信用转账与流水", "转账时能否看到可转金额，事后如何核对每笔资金？",
        r"信用银证转账|信用转账|两融转账|转账流水",
        {"金额提示": "金额提示|可转金额", "流水查询": "转账流水|流水查询", "汇总": "流水汇总"}),
    "conversion": Scene("信用转股与回售", "信用账户的转股、回售及撤单能否在同处办理和查询？",
        r"可转债转股|转股(?:、|和|及)?回售|回售委托",
        {"转股": "转股", "回售": "回售", "撤单": "撤单", "查询": "查询"}),
    "subscription": Scene("信用打新", "两融账户可申购哪些品种，是否支持预约或批量办理？",
        r"预约打新|申购新股|申购新债|一键打新",
        {"一键申购": "一键申购|一键打新", "预约": "预约打新|一键预约", "新股": "新股", "新债": "新债", "债券申购": "债券申购", "批量默认选择": "批量申购默认"}),
    "position": Scene("持仓与盈亏", "看持仓、改成本、查盈亏，哪些步骤有改动？",
        r"持仓|已清仓|盈亏|成本价|账户(?:分析|诊断)",
        {"成本管理": "成本价|成本线", "当日盈亏": "(?:当日|今日|日内)(?:参考)?盈亏", "浮动盈亏": "浮动盈亏",
         "清仓回看": "已清仓|清仓盈亏", "成交明细": "成交明细", "账户分析": "账户分析|盈亏分析|账户诊断", "信用账单": "信用(?:投资)?账单|对账单", "盈亏说明": "信用盈亏说明", "持仓总览": "总览持仓负债盈亏", "持仓明细": "股数|持有天数|持股天数|个股仓位|持仓查询",
         "显示设置": "表头编辑|按需展示|自定义|持仓排序|持仓股管理"}),
    "debt": Scene("合约与负债", "只能看负债汇总，还是能追到明细、流水和费用？",
        r"合约(?:查询|流水|明细|到期日)|查询.{0,6}合约|负债",
        {"负债汇总": "负债汇总|资产负债|总览持仓负债盈亏|融券负债、可融券源集中展示", "负债明细": "负债明细|其他负债|负债列表", "合约查询": "合约查询|查询.{0,6}合约|查合约",
         "变动流水": "合约流水|负债变动流水", "逾期息费": "逾期息费"}),
    "extension": Scene("合约展期", "客户能否自行申请、批量办理并跟踪审批进度？",
        r"展期|合约延期|合约续约",
        {"自助办理": "自助|在线办理|线上办理", "批量展期": "批量展期|展期批量|批量办理", "展期查询": "展期查询|查询.{0,5}展期", "申请": "申请", "审批与进度": "审批|进度",
         "到期提醒": "到期提醒|到期通知", "展期条件": "条件|规则|测评|准入"}),
    "repay": Scene("还款还券", "能否指定合约、批量偿还或单独还息？",
        r"还款|还券|还息|指定合约偿还|还利息",
        {"现金还款": "现金还款|直接还款", "卖券还款": "卖券还款", "指定合约": "指定合约",
         "批量处理": "批量|选择多笔|同时选择多", "单独还息": "还息|仅还利息", "还券": "还券"}),
    "estimate": Scene("资金试算", "客户可在哪一步测算资金变化和维保比例？",
        r"测算|试算|计算器",
        {"可取金额": "可取金额", "资产转入": "资产转入", "资产转出": "资产转出|资产提取", "融资买入": "融资买入", "维保比例": "维保|维比|维持担保|提保计算器"}),
    "fees": Scene("利率与息费", "哪些费用可查，是否展示逾期费用或结息提醒？",
        r"利息券|融资利率|融资利息|融券费用|佣金查询|息费|结息提醒",
        {"利息券": "利息券", "核销": "核销", "利率": "利率", "手续费": "手续费显示", "佣金": "佣金", "息费": "利息|息费|融券费用", "逾期": "逾期", "结息提醒": "结息提醒"}),
    "risk": Scene("风险与提醒", "预警覆盖哪些风险，能否在到期或状态变化时提醒？",
        r"保证金比例|预警|风控|维保率|维保比例|维持担保|追保|风险提示标记|到期(?:合约)?提醒|结息提醒|变动提醒",
        {"保证金比例": "保证金比例", "维保比例": "维保率|维保比例|维持担保", "到期提醒": "到期(?:合约)?提醒", "状态提醒": "变动提醒|风险提示标记", "风险揭示": "弹出风险揭示", "集中度规则": "集中度分组规则",
         "追保": "追保", "结息提醒": "结息提醒"}),
    "service": Scene("入口与服务", "信用客户怎样找到专区、登录或联系服务人员？",
        r"两融(?:专区|首页)|交易专区|融券专区|指纹|人脸登录|找回密码|长辈模式|理财经理企微|常用功能",
        {"业务专区": "两融专区|交易专区|融券专区", "首页入口": "首页.{0,9}入口|自定义配置", "登录方式": "指纹|人脸登录|独立登录|人脸多账户登录",
         "找回密码": "找回密码", "适老化": "长辈模式", "服务联系": "理财经理企微"}),
    "lending": Scene("券源服务", "从查询券源到预约融券，分别能完成什么操作？",
        r"可融券|券源|预约融券|转融通",
        {"券源查询": "可融券查询|券源查询", "券源展示": "可融券源集中展示|券源首页进行展示优化", "筛选": "筛选", "预约": "预约", "转融通": "转融通"}),
}

_BY_FEATURE = {
    "margin_beijing": "market", "margin_block": "market", "margin_after_hours": "market",
    "margin_special": "special", "margin_coupon": "fees", "margin_suitability": "credit",
    "margin_entry": "entry", "margin_fills": "fills", "margin_bank": "bank",
    "margin_subscription": "subscription", "margin_conversion": "conversion", "margin_service": "service",
    "margin_credit": "credit", "margin_calculator": "estimate", "margin_smart": "order",
    "margin_positions": "position", "margin_analysis": "position", "margin_rate": "fees",
    "margin_collateral": "collateral", "margin_risk": "risk", "margin_notify": "risk",
    "margin_contract": "debt", "margin_repay": "repay", "margin_transfer": "lending",
}
# 在其他业务中确实出现的做法及适用的研究方向。永不计入两融对照。
TRANSFER = (
    (r"条件单|条件委托|网格(?:交易|单|策略)|算法(?:订单|交易)|智能拆单|大单(?:自动)?拆单|大额委托自动拆单|普通交易新增拆单|止盈止损",
     "order", "可研究普通委托的触发逻辑如何增加信用额度校验。"),
    (r"持仓诊断|账户诊断|智能诊股|AI个股分析|自选股同步|多端同步",
     "position", "可研究如何在多端展示信用持仓，同时区分普通账户。"),
    (r"身份核验|电子签约|适当性管理|风险测评|客户分层|审批流程",
     "credit", "可对照开户时的身份核验、风险测评和审批环节。"),
    (r"智能客服|AI客服|智能体|投顾工作台|AI助手|智能问答|AI问答|问股大模型",
     "extension", "可研究如何解答展期条件、材料与办理进度问题。"),
    (r"AI(?:智能)?盯盘", "risk", "可研究行情异动提醒怎样联动维持担保比例和追保提示。"),
    (r"AI(?:智能|量化)?选股", "collateral", "可研究选股时如何同时核对标的资格和担保品折算率。"),
    (r"风控系统|自动拦截|风险预警|反诈系统",
     "risk", "可研究风险触达、客户确认和异常处置流程。"),
)

_TRANSFERS = tuple((re.compile(pattern, re.I), scene, question) for pattern, scene, question in TRANSFER)

# 只从带版本的商店原句提取其他业务的借鉴方向，不写入信用功能或据此为新闻加分。
APP_REFERENCES = (
    (STORE_RULES["trade_fast"], "entry", "可对照快捷下单的默认数量与确认步骤，检查信用账户切换时如何提示资金来源。"),
    (STORE_RULES["trade_batch"], "order", "可比较多选、二次确认和逐笔反馈方式，核对信用委托撤单后的额度释放。"),
    (STORE_RULES["account_transfer"], "bank", "可对照银证转账的可用时间、失败原因与历史流水，设计信用账户资金转入提示。"),
    (STORE_RULES["account_risk"], "credit", "可对照风险测评过期提醒、适当性校验和客户签收，核对信用准入流程。"),
    (STORE_RULES["account_online"], "credit", "可研究线上签署、身份核验与权限办理的步骤，核对两融开通时需要保留的凭证。"),
    (STORE_RULES["account_report"], "position", "可对照账户分析展示持仓、负债及可用资产的方式，核对信用账户口径。"),
    (STORE_RULES["account_pnl"], "position", "可借鉴盈亏日历和持仓明细的查阅方式，确认信用账户盈亏是否计入利息与费用。"),
    (STORE_RULES["account_notice"], "risk", "可比较提醒触发、送达渠道与回查入口，研究对信用持仓的风险提醒。"),
    (STORE_RULES["wealth_invest"], "order", "可借鉴定投的条件设置与执行结果反馈，研究信用委托触发时如何复核额度。"),
    (STORE_RULES["wealth_combo"], "position", "可比较投顾组合如何解释仓位、收益和调整记录，研究信用持仓变化展示。"),
    (STORE_RULES["wealth_contact"], "service", "可研究信用客户如何找到对应服务人员，并从办理页面发起咨询。"),
    (STORE_RULES["terminal_search"], "service", "可对照自然语言搜索与直达入口，缩短客户查找合约、展期和还款页面的路径。"),
)

_UNCERTAIN = re.compile(r"将推出|有望|拟上线|计划|预计推出|预告|拟新增|预计新增|敬请期待|内测|尚无|尚不|未能|不涉及|未实现")
_SCOPE = re.compile(CREDIT_SCOPE.pattern + r"|信用额度|信用合约|维保比例|还券|融券|融资利率|两融利息")
_APP_SECTION = re.compile(r"\s+[·•](?=【)|\s+(?=[一-龥]·[一-龥]{1,6}[：:])")

# 公开说明可能明确了细节，但没有完整功能名。这些句子只用于对读。
_OPERATIONS = {
    "order": r"闪电交易下单|算法交易|批量(?:卖出|交易)|自动拆单|" + _BATCH_ORDER,
    "entry": SCENES["entry"].topic + r"|同页可切换买卖撤单|委托价同步显示涨跌幅",
    "fills": SCENES["fills"].topic,
    "subscription": SCENES["subscription"].topic,
    "service": SCENES["service"].topic,
    "position": r"持仓(?:页面)?增加个股|持仓查询|已清仓股票|浮动盈亏|账户诊断|可显示自有/融资股数",
    "debt": r"负债列表|合约信息整合|查合约|负债盈亏|资产负债和可用保证金",
    "repay": r"主动还息|现金还息|仅还利息|选择多笔融资合约",
    "risk": r"集中度分组规则",
    "estimate": r"提保计算器|资产提取计算器|维比提高测算|维保比精算仪",
    "collateral": r"担保品转入无需填写",
    "fees": r"利率（年化）|逾期息费",
}
_CHANGE = re.compile(r"新增|支持|推出|发布|上线|增加|优化|改版|升级|焕新|适配|展示|可切换|可显示|归集|更新|整合|无需填写|试算|测算")
_SCOPE_GAP = re.compile(r"普通|期权|期货|期指|港股|基金|理财业务|模拟|投教|股票账户|大宗交易|，|,|【|。|[；;]")


def _details(quote):
    """细节与信用上下文要紧邻。同一行另一业务的操作不能算作两融。"""
    if not _CHANGE.search(quote):
        return
    scopes = list(_SCOPE.finditer(quote))
    if not scopes:
        return
    for key, pattern in _OPERATIONS.items():
        operation = re.search(pattern, quote)
        if not operation:
            continue
        for scope in scopes:
            left, right = sorted((scope, operation), key=lambda match: match.start())
            gap = quote[left.end():right.start()]
            if operation.start() < scope.start() and "、" in gap:
                continue
            if len(gap) <= 16 and not _SCOPE_GAP.search(gap):
                yield key
                break


def _evidence(scene, quote, record):
    checks = [name for name, pattern in SCENES[scene].checks.items() if re.search(pattern, quote)]
    if record.get("rule"):
        checks = ["规则与适用条件"]
    if record["kind"] == "app":
        action = re.search("优化|改进|升级|新增|增加|上线|支持|调整", quote)
        record = dict(record, action=action[0] if action else "")
    return dict(record, quote=quote, scene=scene, mentions=checks, reference="")


def _references(quote, record):
    if _SCOPE.search(quote) or "展期" in quote or record["stage"] in ("预告待核实", "试点或灰度"):
        return
    seen = set()
    if record["kind"] == "app":
        if STORE_CREDIT.search(quote):
            return
        for pattern, scene, question in APP_REFERENCES:
            if scene not in seen and pattern.search(quote):
                seen.add(scene)
                yield dict(record, quote=quote, scene=scene, mentions=[], reference=question)
    for pattern, scene, question in _TRANSFERS:
        if scene not in seen and pattern.search(quote):
            seen.add(scene)
            yield dict(record, quote=quote, scene=scene, mentions=[], reference=question)


# 只投影校验所需字段，行内多次读取时避开 SQLAlchemy 的逐字段动态解析。
_STORE_ROW = namedtuple("_StoreRow", "app_key store platform version broker store_app_id url published_at "
                                      "notes app_name package proof")


def app_evidence(db, today, start=None):
    """仅引用可核对的苹果和小米原件。分开保留商店与版本，应用宝没有更新原文。"""
    mapping, v = AppMap(db), AppVersion
    end = datetime.combine(today + timedelta(days=1), time.min) - timedelta(hours=8)
    rows = db.query(v.app_key, v.store, v.platform, v.version, v.broker, v.store_app_id,
                    v.url, v.published_at, v.notes, v.app_name, v.package, v.raw_payload["_store_original"].label("proof")).filter(
        ((v.store == "app_store") & (v.platform == "ios")) | ((v.store == "xiaomi") & (v.platform == "android")),
        v.published_at < end, v.notes.isnot(None))
    if start:
        rows = rows.filter(v.published_at >= datetime.combine(start, time.min) - timedelta(hours=8))
    # 同一版优先使用规范键。没有正文的规范键不遮挡可用的旧记录。
    rows = rows.order_by(v.app_key.like("legacy:%"), v.published_at.desc(), v.id.desc())
    seen = set()
    for row in map(_STORE_ROW._make, rows.yield_per(128)):
        if not (row.notes or "").strip():
            continue
        if row.store == "xiaomi":
            if not verified_note(row):
                continue
            app = mapping.apps.get(row.app_key) or archive_directory()[row.app_key]
            release = (row.app_key, row.store, row.version)
            store, url = "小米应用商店", row.url
        else:
            release = mapping.verified_release(row) if mapping.key(row.app_key) in mapping.apps else None
            if release:
                app = mapping.apps[release[0]]
            else:
                app = confirmed_archive(row)
                if not app:
                    continue
                release = (row.app_key, row.store, row.version)
            store, url = "Apple App Store", f"https://apps.apple.com/cn/app/id{app['trackId']}"
        if release in seen:
            continue
        seen.add(release)
        key, _, version = release
        disclosures = NOTE_CACHE.read(NOTE_CACHE.PRACTICES, _disclosures, row.notes, version)
        if not disclosures:
            continue
        meta = dict(kind="app", provenance=row.store, day=(row.published_at + timedelta(hours=8)).date().isoformat(),
                    broker=app["broker"], app_key=key, app_name=app["app_name"], version=version,
                    source=store, stage="版本说明", url=url)
        yield from _release_records(row.notes, meta, disclosures)


def release_evidence(notes, meta):
    """供线上与只读商店档案共用。调用方须先核实机构、版本和原件。"""
    disclosures = NOTE_CACHE.read(NOTE_CACHE.PRACTICES, _disclosures, notes, meta["version"])
    yield from _release_records(notes, meta, disclosures)


def _release_records(notes, meta, disclosures):
    # 其他业务的借鉴方向没有信用功能跳转，无需再逐句匹配全部功能。
    signals = None
    for quote, scenes in disclosures:
        if scenes:
            if signals is None:
                signals = dict(note_matches(notes, meta["version"]))
            for scene in scenes:
                record = _evidence(scene, quote, meta)
                keys = [k for k in signals.get(quote, ()) if _BY_FEATURE.get(k) == scene or (
                    scene == "extension" and k == "margin_contract")]
                if len(keys) == 1:
                    record["feature_key"] = keys[0]
                yield record
        else:
            yield from _references(quote, meta)


def _disclosures(notes, version):
    results = []
    for part in note_sections(notes, version):
        for text in _APP_SECTION.split(part):
            quote = text.strip()
            if (not 4 <= len(quote) <= 200 or NEGATED.search(quote) or PLANNED.search(quote)
                    or _UNCERTAIN.search(quote) or uncertain_change(quote) or _UNRELATED.search(quote)):
                continue
            keys = section_keys(quote)
            scenes = {_BY_FEATURE[k] for k in keys if k in _BY_FEATURE}
            scenes.update(_details(quote))
            if "debt" in scenes and re.search(SCENES["extension"].topic, quote):
                scenes.discard("debt")
                scenes.add("extension")
            if keys or scenes:
                results.append((quote, tuple(sorted(scenes))))
    return tuple(results)


_UNRELATED = re.compile(
    r"模拟盘|模拟交易|仅限海外|不适用|操作指南|使用教程|"
    r"(?:两融|信用交易|信用账户).{0,26}[，、,](?:普通交易|普通账户|港股|期货|期权).{0,9}(?:增加|新增|支持|优化)|"
    r"(?:普通交易|普通账户|港股|期货|期权).{2,26}[，、,](?:两融|信用交易|信用账户)(?:优化|体验)")


@lru_cache(maxsize=1)
def _organizations():
    # 只允许机构全名、经核对的产品名及明确别名，排除「中金」「华泰」等短词。
    names = {name: name for name, group, _ in ORG_TOPICS.values() if group == "cn_broker"}
    qualified = {}
    for app in catalog():
        names[app["broker"]] = app["broker"]
        if len(app["app_name"]) >= 4:
            names[app["app_name"]] = app["broker"]
        elif len(app["app_name"]) >= 2:
            qualified[app["app_name"]] = app["broker"]
    # 新收录的终端可能含有其他机构名或普通词。完整券商名直接识别，
    # 独立产品名只有在紧邻终端标记时才允许归属。
    for app in archive_directory().values():
        issuer, product = app["broker"], app["app_name"]
        names[issuer] = issuer
        if product != issuer and len(product) >= 2:
            qualified[product] = issuer
    names.update({"中国银河": "中国银河证券", "银河证券": "中国银河证券",
                  "东方财富证券": "东方财富", "中金财富": "中金公司"})
    guarded = qualified.keys() - names.keys()
    direct = set(names)
    names.update({key: qualified[key] for key in guarded})

    def branch(values):
        return "|".join(map(re.escape, sorted(values, key=lambda s: (-len(s), s))))

    return names, re.compile(
        rf"(?<![a-zA-Z0-9])(?:{branch(guarded)})(?=\s*(?i:APP(?![a-z])|手机端|移动端|客户端))"
        rf"|(?:{branch(direct)})(?!交易所|业协会|报(?:社|讯|网|刊|道)?|市场|指数)"
        "|" + BROKER_RE.pattern)


def _organization(row):
    names, pattern = _organizations()
    # 多方报道保持在原工作台，不把同一段变化记到每个被提及机构名下。
    def found(text):
        return {names.get(m[0], m[0]) for m in pattern.finditer(text)}

    byline = broker_name(row["source"])
    authors = found(row["source"])
    if byline and not authors:
        authors.add(names.get(byline, byline))
    stated = found(row["title"]) | found(row["evidence"])
    mentions = stated | authors | found(row["summary"])
    if len(mentions) != 1:
        return None
    name = next(iter(mentions))
    # 仅靠无关摘要段的提及、媒体转载或正文标签不能归属券商。
    return name if name in stated or byline else None


def news_evidence(pool, aliases, to_date, today, days, signals):
    rows = research_rows(pool, aliases, to_date, today, days=days, signals=signals, cases=True)
    for row in rows:
        broker = _organization(row)
        if not broker:
            continue
        for change in changes(row):
            quote = change.quote
            stage = change.stage
            if not change.rule and PLANNED.search(row["title"]):
                stage = "预告待核实"
            elif stage == "进展待核实" and re.search("试点|灰度|内测", row["title"]):
                stage = "试点或灰度"
            meta = dict(kind="news", day=row["day"], disclosed=row["disclosed"], broker=broker, source=row["source"],
                        title=row["title"], id=row["id"], stage=stage, action=change.action,
                        provenance=change.provenance, rule=change.rule, condition=change.condition,
                        effective=change.effective)
            if "融资融券" in row["domains"] and _SCOPE.search(quote):
                scenes = [key for key, scene in SCENES.items() if key != "rules"
                          and re.search(scene.topic, change.subject or quote)]
                if change.rule and not scenes:
                    scenes.append("rules")
                for key in scenes:
                    yield _evidence(key, quote, meta)
            elif "金融科技" in row["domains"] or "财富管理" in row["domains"]:
                yield from _references(quote, meta)


def comparison(rows, today, start, sources):
    scenes = [dict(key=key, name=s.name, question=s.question, checks=[*s.checks, "规则与适用条件"])
              for key, s in SCENES.items()]
    unique = {}
    for row in rows:
        identity = (row["scene"], row["kind"], row.get("app_key") or row.get("id"),
                    row.get("version"), row.get("provenance"), row["quote"])
        unique.setdefault(identity, row)
    covered = {app["broker"] for app in (*catalog(), *archive_directory().values())} | {
        r["broker"] for r in unique.values() if r["kind"] == "app"}
    app_brokers = sorted(covered) if sources.get("app") == "ok" else None
    return dict(appBrokers=app_brokers, asOf=today.isoformat(), since=start.isoformat() if start else None, sources=sources,
                brokers=sorted(set(_organizations()[0].values()) | {r["broker"] for r in unique.values()}),
                scenes=scenes, records=sorted(unique.values(), key=lambda r: r["day"], reverse=True))
