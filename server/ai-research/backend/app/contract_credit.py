"""Locate literal credit changes inside one verified quotation, not a customer's credit limit."""
import re

# The original passage is the authority. Identify both parties and any
# restrictions in place. The subject of a change is not its effective date.
_REQUEST = (
    r"如客户要求调整其授信额度，应向乙方(?:发起调整额度的申请|提交《授信额度调整申请表》申请授信额度的调整)，报乙方审批"
    r"|甲方也可要求提高其授信额度并向乙方申请，乙方同意后双方按新的授信额度执行"
    r"|如甲方要求调整其授信额度，应向乙方提交授信额度的调整申请"
    r"|甲方申请变更授信额度应向乙方提交申请，乙方经审批同意后予以调整"
)
_INCREASE = "除非甲方申请，乙方不得自行调增甲方授信额度"
_CHANGE = r"授信额度前已经发生的融资融券交易仍然有效"
_RULES = (
    ("request", rf"({_REQUEST})(?=[。；])"),
    ("request", r"乙方主动调整或(甲方申请调整授信额度)(?=时，)"),
    ("increase", rf"({_INCREASE})(?=，)"),
    ("adjust", r"(乙方主动调整)(?=或甲方申请调整授信额度时，)"),
    ("adjust", r"乙方有权根据甲方[^，；。]{1,118}等因素(?:的变化情况)?，"
               r"(调整甲方的授信额度|对甲方授信额度进行调整)(?=[，。])"),
    ("adjust", r"乙方(?:有权制定[^，。；]{1,46}，并)?根据甲方[^，。；]{1,116}等因素，"
               r"(综合确定或调整对甲方的授信额度)(?=[，。])"),
    ("reduce", r"乙方有权根据甲方[^，；。]{1,118}等因素(?:综合考量，)?"
               r"(调减或取消甲方的融资授信额度|调整或取消对甲方的授信额度)(?=[，；])"),
    ("reduce", r"乙方有权根据甲方[^，；。]{1,118}等因素对甲方重新进行信用评级，"
               r"(根据评级结果调减或取消甲方的授信额度)(?=，)"),
    ("reduce", r"(乙方调减或取消甲方的授信额度|乙方调整、取消甲方的授信额度|"
               r"乙方有权随时调减授信额度|根据评估情况适时调减或取消甲方已获得的授信额度)(?=后?，)"),
    ("reduce", r"(若乙方确认需要调整并降低甲方授信额度的，将在[1-9][0-9]?个交易日内对甲方授信额度进行重新评估)(?=，)"),
    ("notice", r"(乙方应根据合同约定的通知送达方式通知甲方|应及时按合同约定的通知送达方式通知甲方|"
               r"乙方将根据本合同约定及时通知甲方|应按照本合同约定的方式及时通知甲方|"
               r"乙方将按照本合同第[一二三四五六七八九十]+节约定的方式通知甲方授信额度调整结果|"
               r"但应及时通知甲方(?:授信调整结果)?|并及时通知甲方)(?=[，；。])"),
    ("record", r"(调整后的(?:授信|信用)额度以乙方(?:融资融券交易管理|交易)?系统(?:记录的|的记录)为准)(?=[，；。])"),
    ("lookup", r"(甲方应当随时通过交易系统自行查询授信额度变化情况)(?=，)"),
    ("prior", rf"((?:调减或取消|调整或取消|调整、取消){_CHANGE}|"
              r"调减或取消融资授信额度前已经发生的融资交易仍然有效|"
              r"调减或取消授信额度前已经发生的融资融券合约仍有效|"
              r"调整授信额度前已发生的融资融券合约仍然有效)(?=[，；。])"),
)
_PATTERNS = tuple((unit, re.compile(pattern)) for unit, pattern in _RULES)
_N = "一二三四五六七八九十"
_ITEM = re.compile(rf"^(?:第[{_N}百]{{1,8}}条、?|（[{_N}]）|[0-9{_N}]{{1,2}}[、．])")
_LEADS = {
    "request": ("如客户要求", "如甲方要求", "甲方申请变更", "甲方也可要求"),
    "adjust": ("乙方有权根据", "授信额度生效后，在甲方融资融券交易期间，乙方有权根据", "乙方根据",
               "乙方有权制定", "授信额度下发后，乙方有权根据", "乙方主动调整或"),
    "reduce": ("乙方有权根据", "乙方有权随时根据", "乙方有权随时调减", "若乙方确认需要调整并降低",
               "乙方调减或取消", "乙方调整、取消"),
    "notice": ("乙方有权不告知甲方具体授信调整的原因但应及时通知甲方授信调整结果，",),
    "prior": ("调整授信额度前已发生的融资融券合约仍然有效，",),
}
# An applicant need not have received approval. "Effective" can be qualified
# by early maturity or non-renewal. Leave the rest of the sentence visible.
_EXCEPTIONS = re.compile(
    rf"{_INCREASE}|调整无需甲方同意；|乙方有权不告知甲方具体授信调整的原因但应及时通知甲方|"
    r"乙方有权拒绝。$|乙方有权在合约到期时拒绝展期，|包括但不限于信用账户|因甲方未及时了解其授信额度变化"
)
_REJECT = re.compile(r"不|未|无|拒|非|否|禁|停止|取消(?!对?甲方|授信|融资授信)|作废|撤销|废止|失效|撤回|放弃|"
                     r"删除|示例|举例|旧版|原规定|原条文|仅作|暂停|解除|如若")
_SHAPES = {
    ("request",), ("request", "record"), ("adjust",), ("adjust", "notice"), ("adjust", "request"),
    ("reduce", "prior"), ("reduce", "record"), ("reduce", "record", "prior"), ("reduce", "notice"),
    ("reduce", "notice", "record", "prior"), ("reduce", "notice", "prior"), ("reduce", "notice", "increase"),
    ("reduce", "lookup"), ("notice", "record", "prior"), ("prior",),
}


# A recognised phrase cannot vouch for a second, unreviewed action in the
# same sentence. Keep references to the changed limit and its consequences,
# but do not silently accept another actor, reduction or application.
_LINKS = re.compile(
    r"授信额度(?:生效|下发)后，|甲方的授信额度调整后，|调整无需甲方同意；|甲方具体授信调整的原因|"
    r"按调整后的标准执行|认可调整后的授信额度|授信额度使用情况|对甲方授信额度进行重新评估|"
    r"未及时了解其授信额度变化"
)
_EXTRA = re.compile(
    r"调整|取消|调减|调增|调低|调高|上调|下调|降低|提高|增加|减少|变更|通知|查询|申请|重新评估|"
    r"授信额度|信用额度|授信总额|融资额度|融券额度|仍.{0,4}有效|继续有效|保留原|另行|变动|额度变"
)


# Check the participants outside the highlights too. In particular, the
# creditor may demand early maturity and the client then owes performance.
# An unrelated third party or an unreviewed reversal goes back for review.
_ACTORS = re.compile(
    r"乙方(?:有权(?:随时)?)?根据甲方|乙方有权制定客户资质评估和授信相关制度|并根据甲方|"
    r"对甲方重新进行信用评级|对甲方授信额度进行重新评估|甲方的授信额度调整后|调整无需甲方同意|"
    r"乙方有权不告知甲方具体授信调整的原因|乙方有权拒绝|"
    r"乙方(?:的?(?:资券安排|财务安排|适当性匹配要求)|净资本状况|融资融券规模)|"
    r"在甲方融资融券交易期间|融资融券交易情况|并向甲方提供融资融券交易所需资金和证券|"
    r"新发生的融资融券交易|甲方发出的超出上述额度的融资买入或融券卖出|同时记载于甲方的信用资金账户|"
    r"甲方必须认可调整后的授信额度|甲方可了结乙方债务后提前终止本合同|"
    r"若乙方根据本合同约定要求提前到期的，甲方应提前了结该交易|"
    r"但乙方有权在合约到期时拒绝展期，若乙方同意展期的，甲方需自行承担|"
    r"因甲方未及时了解其授信额度变化|甲方自行承担"
)
_UNKNOWN = re.compile(r"[甲乙丙丁戊]方|客户|第三人|第三方|融资|融券|期权|期货|公司|出资人|借款人")


def markers(quote):
    if (re.search(r"[\s<>]", quote) or not quote.endswith(("。", "；")) or "。" in quote[:-1] or
            _REJECT.search(_EXCEPTIONS.sub("", quote))):
        raise ValueError("调额原文有歧义")
    hits = sorted(((key, m) for key, pattern in _PATTERNS for m in pattern.finditer(quote)),
                  key=lambda pair: pair[1].start(1))
    kinds = tuple(key for key, _ in hits)
    if kinds not in _SHAPES or not _ITEM.sub("", quote).startswith(_LEADS[kinds[0]]):
        raise ValueError("无法核对调额主体与动作")
    for cue, unit in (("仍然有效", "prior"), ("仍有效", "prior"), ("通知", "notice"),
                      ("调增", "increase"), ("为准", "record"), ("自行查询", "lookup")):
        if cue in quote and unit not in kinds:
            raise ValueError("调额语境不全")
    if "prior" in kinds and ("融资授信额度" in quote) != ("发生的融资交易" in quote):
        raise ValueError("调额前后涉及不同交易")
    result = []
    end = 0
    other = []
    for unit, match in hits:
        if match.start(1) < end or quote.count(match[1]) != 1:
            raise ValueError("调额定位重复或重叠")
        result.append(dict(role="creditChange", unit=unit, text=match[1]))
        other.append(quote[end:match.start(1)])
        end = match.end(1)
    other.append(quote[end:])
    if any(_EXTRA.search(_LINKS.sub("", part)) for part in other):
        raise ValueError("调额摘录还有未核对的约定")
    if any(_UNKNOWN.search(_ACTORS.sub("", part)) for part in other):
        raise ValueError("调额条款当事人或业务不明")
    return result


def match_context(quote, text, start):
    """Only a complete sentence or an independently numbered subitem is reviewable."""
    prefix = text[:start]
    if start and not prefix.endswith("。"):
        if not prefix.endswith("；") or not re.match(rf"^[{_N}]、", quote):
            raise ValueError("调额摘录未从独立分项起始")
    if quote.endswith("；"):
        pos = _N.find(quote[0])
        if not (prefix.endswith("；") and 0 <= pos < len(_N) - 1 and quote[1] == "、"
                and text.startswith(_N[pos + 1] + "、", start + len(quote))):
            raise ValueError("调额摘录遗漏后续约定")
