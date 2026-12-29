"""Tag the reviewed financing repayment context, never a customer's repayment queue."""

import re

# The literal action anchors a passage. Do not promote a mention in a list of
# supported methods or borrow the priority rule from a securities-loan clause.
_SALE = r"(?:选择|使用|以)“?卖券还款”?方式"
_CASH = r"选择“现金直接还款”方式"
_MULTI = r"对于多笔融资(?:交易|合约)|偿还融资负债时"
_SOLD = (
    r"卖出信用(?:证券)?账户[内中](?:融资买入尚未了结合约的证券所得的?价款"
    r"|有尚未了结融资合约的标的证券时)"
)
_PATHS = (
    ("cash", _CASH, r"偿还融资负债的，(?:将按照融资|存在多笔融资)"),
    ("sale", _SALE, r"(?:卖出信用(?:证券)?账户内证券所得(?:价款|资金)|偿还融资债务的|偿还时|[，,])"),
    ("loans", _MULTI, r"，(?:按照符合证券交易所|甲方应按融资|优先偿还|乙方有权要求|应按融资)"),
    ("sold", _SOLD, r"[，,]?(?:卖出所得价款)?(?:应当|须)?(?:优先|首先|先)(?:用于)?偿还"),
)
_ACTIONS = tuple((unit, re.compile(f"({anchor})(?={tail})")) for unit, anchor, tail in _PATHS)
# In the selected financing leg, only the reviewed conditional negatives
# are meaningful. An unrecognised negation needs another reading.
_NEGATIVE = re.compile(
    r"不(?!指定合约|进行选择，)|未(?!了结|指定合约)|非|无|否|勿|禁止|严禁|免于|放弃|"
    r"解除|废除|撤销|取消|拒绝|暂停|停止|失效|作废|删除|废止|示例|原规定|历史规则|平仓|违约处置"
)
_ORDER = re.compile(
    r"先发生先偿还|先到期先偿还|首先偿还|先偿还|优先(?:用于)?偿还|优先归还|先用于偿还|"
    r"依次偿还|系统默认顺序还款"
)


_LIST = re.compile(
    r"顺序偿还债务：1[.．] [1-9]\d{0,2}个自然日（含）内到期[^。；]+；"
    r"2[.．][^。；]+；3[.．][^。；]+。$"
)


def check_spacing(quote):
    # A numbered list and a decimal are not interchangeable. Retain the actual
    # boundary and match it against the same boundary in the article and page.
    if re.search(r"[:：]1[.．]\d", quote):
        raise ValueError("序号和天数连写")
    if re.search(r"\s", quote) and (quote.count(" ") != 1 or
                                   re.search(r"[^\S ]", quote) or not _LIST.search(quote)):
        raise ValueError("还款摘录空白无法核对")


def markers(quote):
    """One reviewed scenario per edition. The full quote travels with the highlight."""
    check_spacing(quote)
    if quote.count("。") != 1 or not quote.endswith("。"):
        raise ValueError("还款场景不是单一可核对的原句")
    for unit, pattern in _ACTIONS:
        match = pattern.search(quote)
        if not match:
            continue
        # Another loan, method or exception after this provision may have
        # its own prohibition. Never use its repayment order or cancel this one.
        part = quote[match.end():].split("；", 1)[0]
        if unit == "cash":
            part = quote[match.end():].split("（二）", 1)[0]
        if (len(pattern.findall(quote)) != 1 or quote.count(match[1]) != 1 or
                _NEGATIVE.search(quote[:match.end()] + part) or
                re.search(r"融券|罚息|违约金", part) or not _ORDER.search(part) or
                re.search(r"取消|无效|失效|作废|废止|废除|撤销|删除", quote)):
            raise ValueError("还款语境与偿还约定无法对应")
        return [dict(role="scenario", unit=unit, text=match[1])]
    raise ValueError("缺少可核对的融资偿还语境")
