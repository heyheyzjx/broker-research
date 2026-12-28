"""同业研究准入。只用标题和事实摘要，不把模型借鉴点、优先级或标签当作证据。"""
import re
import unicodedata

from app.credit_language import CREDIT, STORE_RULES, credit_pairs
from app.release_notes import news_summary


# 仅识别明确的例行事项、声明和投教栏目，避免按“公告”或业务领域过滤。
_COLLATERAL = re.compile(r"担保(?:物|品|证券)|可?充抵保证金证券|标的证券|(?:两融|融资融券|融券|融资)标的|折算率")
_LIST_CHANGE = re.compile(r"调整|调入|调出|剔除|名单更新|名单变更|新增.{0,8}(?:名单|标的证券|可充抵保证金证券|两融标的)")
_FRAUD = re.compile(r"假冒|冒用|冒充|仿冒|伪造.{0,8}(?:公章|合同|协议)|非法证券活动|非法荐股|诈骗|防非宣传")
_WARNING = re.compile(r"公告|声明|警惕|谨防|提醒|风险提示|澄清|防范|郑重|严正|切勿|辟谣")
_ROUTINE_SERVICE = re.compile(r"(?:系统|平台|交易端|客户端|APP)(?:例行|定期|暂停|升级|停机)?维护(?:通知|公告|安排|期间|时间|提示|$)|停机维护|休市(?:通知|公告|安排)|节假日休市", re.I)
# 仅拦截明确的维护停服通知，保留单纯升级公告及有实际功能变更的稿件。
_SERVICE_PAUSE = re.compile(
    r"(?:系统|平台|客户端|APP)(?:例行|定期|周末)?(?:维护|升级|升级维护|维护升级|切换)"
    r".{0,12}(?:暂停|暂时停止|中断).{0,8}(?:服务|交易|业务办理)|"
    r"(?:暂停|暂时停止).{0,8}(?:服务|交易|业务办理).{0,12}(?:系统|平台|客户端|APP)(?:升级|维护)", re.I)
_LESSON = re.compile(r"投教(?:小课堂|专栏|课堂|天地|园地|科普|读本|小知识|系列|基地活动|[丨|·:】])|投资者教育(?:小课堂|专栏|课堂|系列|[丨|·:】])|配置研习|理财课堂|财富课堂|投资课堂|基金课堂|理财科普|投资小贴士|理财小知识")
_INVESTING = re.compile(r"基金选择|持仓|持有基金|调仓|仓位|资产配置|定投|止盈|止损|市场波动|组合再平衡|基金投资|理财产品")
_ADVICE = re.compile(r"如何|怎么|何时|什么时候|要不要|怎么办|该不该|是否需要|需要调整|小技巧|入门|指南|一文读懂|知多少|教你|误区|应对策略")
# 只有与实际功能或流程紧邻的变化动作可以保留。发布公告、下载 APP、点击详情都不够。
_CAPABILITY = (r"预警(?:系统|功能|机制)?|试算|测算|计算器|提醒功能|自助(?:办理|查询|申请|展期|还款)|在线展期|合约展期|条件单|"
               r"批量(?:调整|操作)|自动(?:拦截|识别|校验|推送|核验|调仓)|身份核验|验真|"
               r"反诈(?:系统|平台|工具)|风控(?:系统|模型)|审核流程|审批流程|办理流程|"
               r"诊断(?:工具|功能|服务|报告)|工作台|智能投顾|投顾(?:系统|平台|服务)|"
               r"投教(?:系统|平台|工具)|(?:调整|变更)机制|折算率(?:查询|算法|模型|计算方式)|"
               r"准入规则|业务规则|准入标准|折算率计算方法|查询功能|模拟交易|风险评估系统|客户分层|适当性管理系统|智能体")
_CHANGE = r"上线|新增|推出|启用|升级|试点|改版|接入|引入|优化|支持|修订|改革|调整"
_EVIDENCE = re.compile(fr"(?:{_CHANGE}).{{0,14}}(?:{_CAPABILITY})|(?:{_CAPABILITY}).{{0,10}}(?:上线|启用|升级|试点|改版|落地|改造|变更)")
_SPECULATION = re.compile(r"建议|可借鉴|假设|若能|如能|应当|期待|未启用|未新增|未推出|不会|尚无|不涉及|未提供|未提及|未涉及|应考虑|可考虑|未披露|尚未|并未|未曾|没有|并无|并非|未上线|不支持|假冒|冒充|仿冒")


# 仅用同一事实短句中的信用业务、具体操作和变更动词。不同编号的更新分开判断。
CLAUSES = re.compile(
    r"[。！？!?；;\n]+|(?<!信用交易升级)(?<!优化信用交易)[，,]+|[，,]+(?!支持批量(?:卖出|交易|撤单))|"
    r"(?<=\s)(?<!【新增】\s)(?<!【优化】\s)(?<!【升级】\s)"
    r"(?=\d{1,2}[.．、](?!\d)|【|[-•>])")
CREDIT_SCOPE = re.compile(r"两融|融资融券|信用账户|信用交易|信用持仓|信用资产|信用转账|担保品|可融券|券源|融资买入|融券卖出|卖券还款|融资合约")
_ACTION_SCOPE = re.compile(CREDIT_SCOPE.pattern + "|" + CREDIT.pattern)
# 商店更新中费率、折算率、维保比和额度也可以单独记录。资讯中的这些数值可能只是行情或名单。
_NEED_TOOL = {"margin_rate", "margin_risk", "margin_collateral", "margin_credit"}
_OPERATIONS = "|".join(f"(?:{rule.pattern})" for key, rule in STORE_RULES.items()
                       if key.startswith("margin_") and key not in _NEED_TOOL)
_CREDIT_TOOL = re.compile(
    r"数据查询(?:功能|工具|模块|入口|服务|平台)|额度(?:申请|调升授权)|持仓股管理|持仓.{0,9}(?:盈亏|成本价|成本线|风险提示|排序)|"
    r"可取金额测算|交易试算|计算器|批量(?:操作|撤单|展期|卖出|买入|划转)|条件单|智能订单|"
    r"自选股持仓支持信用账户|信用持仓(?:支持|新增)?(?:表头编辑|详情列表|成交明细查询)|"
    r"合约(?:批量)?展期|指定合约还款|两融仅还利息|月度结息提醒|已清仓(?:股票查询|功能)|当日参考盈亏|T操作盈亏|"
    r"担保品划转(?:股东账户切换|记录|增加划转总市值)|拆单功能|闪电下单|负债明细|"
    r"负债(?:汇总|明细)?查询|合约(?:流水|到期)?(?:查询|提醒)|现金还款|卖券还息|买券还券|现券还券|"
    r"可融券查询|券源(?:查询|预约)|佣金查询|息费查询|账户分析|证券资格属性变动提醒|"
    r"担保品(?:批量)?划转|折算率(?:试算|查询)|提示追保|追保(?:通知|提醒)|利息试算|维保比例计算器|"
    r"信用集中度查询|信用授信额度调整申请|可充抵保证金证券查询|信用持仓新增折算率字段|"
    r"担保品买入.{0,8}增加折算率(?:提醒|信息)|担保品转入无需填写|信用持仓显示持仓分类及集中度|"
    r"担保品查询(?:功能|入口|工具)|预约展期|持仓查询(?:功能|工具|模块)?|融资合约详情展示[“「]?利率|"
    r"批量买、卖、撤|更新集中度分组规则|" + _OPERATIONS, re.I)
_CREDIT_CHANGE = re.compile(r"上线|新增|推出|启用|升级|接入|优化|支持|增加|改版|试点|可(?:查询|显示|查看|申请)|适配|无需填写|展示明日|归集核心|展示[“「]利率|更新集中度|(?:批量)?合约还款(?:流程|操作|顺序)?修改")
_NO_UPDATE = re.compile(
    r"未上线|尚未|暂无|未增加|未优化|未启用|暂不|未开通|无法|不可|未支持|未提供|未能|未新增|未推出|未接入|未开放|未升级|没有|不能|不支持|不再|暂停|停止|取消|下线|"
    r"建议|期待|可借鉴|如能|是否|能否|假冒|冒用|仿冒|冒充|使用指南|操作指引|操作指南|教程|攻略|教学视频|培训课程|操作视频|日报|周报|数据看板|暂缓|暂未|未实现|尚不|模拟(?:盘|交易|信用|两融|账户)|仿真交易|非信用|不适用")
PLANNED = re.compile(r"拟于|拟(?:推出|上线|新增|支持|开通)|将(?:上线|支持|新增|开放|推出|开通)|即将|计划(?:推出|上线|新增|支持)|预计(?:上线|开通|支持|推出)|将于|预告")


def credit_action(clause):
    """返回与具体两融功能相邻的变更动词，预告另行标注。"""
    if not _ACTION_SCOPE.search(clause) or not _CREDIT_CHANGE.search(clause):
        return None
    if _NO_UPDATE.search(clause) or _SPECULATION.search(clause):
        return None
    for scope, tool in credit_pairs(clause, _CREDIT_TOOL, scope_pattern=_ACTION_SCOPE):
        # 变更动作也必须属于这项操作，不能借用邻近的普通账户、教程或另一市场。
        left, right = min(scope.start(), tool.start()), max(scope.end(), tool.end())
        if scope.group() == "信用支持修改成本价":
            continue
        for action in _CREDIT_CHANGE.finditer(clause, max(0, tool.start() - 22), tool.end() + 12):
            # 使用局部上下文排除前置的期货等限定，如“期货支持担保品查询功能”。
            span = clause[max(0, min(left, action.start()) - 8):max(right, action.end())]
            if (re.search(r"期货|期权|信用债|信用卡|普通(?:账户|交易|委托|持仓)|基金(?:交易|账户)|(?:股权|企业)融资|融资租赁", span)
                    and not re.search(r"(?:两融|信用交易|信用账户)、普通(?:交易|账户)(?:持仓|支持|新增)", span)):
                continue
            return action
    return None


def credit_update(title, summary, source=None):
    summary = news_summary(title, summary, source)
    return any(credit_action(part) and not PLANNED.search(part)
               for text in (title, summary) if text for part in CLAUSES.split(text))


def _compact(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", value)) if isinstance(value, str) else ""


def routine_reason(item):
    original = item.get("title") or ""
    current = news_summary(original, item.get("summary"), item.get("source"))
    title = _compact(original)
    summary = _compact(current)
    # 标题仅写“重要公告”等时，补看摘要首句。正文中顺带提及的风险提示不触发。
    subject = title
    if not title or re.fullmatch(r".{0,12}(?:重要公告|郑重声明|风险提示|调整通知|温馨提示)", title):
        subject += "。" + re.split(r"[。！？!?；;]", summary, maxsplit=1)[0]
    if _COLLATERAL.search(subject) and _LIST_CHANGE.search(subject):
        reason = "例行担保品或标的证券调整"
    elif _FRAUD.search(subject) and _WARNING.search(subject):
        reason = "防骗提醒或假冒声明"
    elif _ROUTINE_SERVICE.search(subject) or _SERVICE_PAUSE.search(subject):
        reason = "例行维护或休市通知"
    elif _LESSON.search(title) or (_INVESTING.search(title) and _ADVICE.search(title)):
        reason = "一般投教或投资建议"
    else:
        return ""

    # 先切分再去空格，避免把编号分隔符连同空格一同抹掉。
    for part in CLAUSES.split(original + "。" + current):
        clause = _compact(part)
        if _NO_UPDATE.search(clause) or PLANNED.search(clause):
            continue
        if (_EVIDENCE.search(clause) and not _SPECULATION.search(clause)) or credit_action(clause):
            return ""
    return reason


def review_item(item):
    """保留可查的原文和反馈入口，避免改写共享的上游缓存。"""
    reason = routine_reason(item)
    if reason:
        return {**item, "selected": False, "priority": None, "reason": None, "noise": reason}
    return item
