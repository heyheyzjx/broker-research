"""Read how a client returns borrowed securities from one approved passage.

A list of methods says nothing about their priority. Never infer a trade date
from an omission, or take cash used to repay financing as a stock return.
"""
import re

# Closed grammar for client choices. Require a whole sentence or a complete
# numbered item, including qualifications attached to the repayment method.
_START = (
    r"(?:[二三四]、|（[二五]）)?"
    r"(?:"
    r"甲方(?:从事|进行)融券交易的，(?:融券卖出后，)?"
    r"|甲方从事融券交易(?:卖出证券后)?，"
    r"|(?:融券负债偿还方式：)?(?:甲方|客户)融券卖出(?:证券)?后，"
    r"|甲方偿还融券负债时，"
    r"|融券交易债务偿还1[.．]甲方"
    r"|甲方(?=自次一交易日起)"
    r")"
)
_ACTION = (
    r"(?:可自次一交易日起通过|(?:自次一交易日起，?)?(?:可以选择|可(?:以)?通过))"
    r"(?:直接还券或买券还券|“买券还券”或“直接还券”|买券还券或(?:者)?直接还券"
    r"(?:及合同约定的可以现金偿还等)?|买券还券、直接还券或现金偿还（经(?:甲乙双方协商一致|乙方同意)）)"
)
_FINISH = (
    r"的?方式，?(?:向乙方偿还融入的?证券|偿还向乙方融入的证券|"
    r"偿还融券负债|偿还对乙方所负融券债务|偿还对乙方所负债务)"
)
_SEQUENCE = r"对于存在多笔融券交易时，按系统默认顺序还款，优先偿还先到期的债务"
_BLOCKED = r"融券卖出的证券暂停交易或其他无法交易的状态的，另行约定偿还方式"
_CHOICE = re.compile(_START + _ACTION + _FINISH + rf"(?:[。；]|，(?:{_SEQUENCE}|{_BLOCKED})。)")
_CUES = re.compile(
    r"(?P<nextSession>自次一交易日起)|(?P<buyBack>买券还券)|(?P<deliver>直接还券)|"
    r"(?P<cashTerms>合同约定的可以现金偿还|现金偿还（经(?:甲乙双方协商一致|乙方同意)）)|"
    rf"(?P<multiple>{_SEQUENCE})|(?P<blocked>{_BLOCKED})"
)


def markers(quote):
    if not _CHOICE.fullmatch(quote):
        raise ValueError("无法核对融券偿还方式")
    if "偿还对乙方所负债务" in quote and "融券交易卖出证券后" not in quote:
        raise ValueError("无法确认偿还的是融券债务")
    if quote.endswith("；") and not quote.startswith(("（二）融券交易债务偿还1", "（五）")):
        raise ValueError("还券分项不完整")
    return [dict(role="settlement", unit=m.lastgroup, text=m[0]) for m in _CUES.finditer(quote)]


# Some approved texts put a separate financing clause directly before
# the return. A punctuation mark or a few final characters are insufficient.
_FINANCE_OPTION = re.compile(
    r"(?:（[二三]）)?甲方从事融资交易的，可以选择"
    r"卖券还款或直接还款方式偿还对乙方所负融资债务"
)
_PREVIOUS_ITEM = re.compile(
    r"三、甲方(?:融资买入证券后，可以通过直接还款或卖券还款的方式向乙方偿还融入资金"
    r"|信用证券账户内以“担保品卖出（即普通卖出）”方式卖出的证券"
    r"与其融资买入但尚未了结合约的证券属于同一只证券的，"
    r"则卖出该证券所得价款，须先用于偿还该证券的融资合约负债)"
)
_CASH_PAYMENT = re.compile(
    r"客户融资买入证券后，可以通过乙方交易系统，"
    r"以现金直接还款、卖出证券还款等方式向乙方偿还融入资金："
)


def _boundary(prefix, label, quote):
    if prefix == label or prefix.endswith("。"):
        return True
    if prefix.endswith("："):
        return (prefix.startswith(label) and _CASH_PAYMENT.fullmatch(prefix[len(label):]) and
                quote.startswith("客户融券卖出证券后，"))
    if not prefix.endswith("；"):
        return False
    previous = prefix[:-1]
    if quote.startswith("四、"):
        return _PREVIOUS_ITEM.fullmatch(previous.rpartition("；")[-1])
    return (quote.startswith("甲方从事融券交易的，") and
            _FINANCE_OPTION.fullmatch(previous.rpartition("。")[-1]))


def match_context(quote, text, start, label):
    """Reject a cut through a condition, a negative, or another transaction."""
    if not _boundary(text[:start], label, quote):
        raise ValueError("还券摘录起点不完整")
    if quote.endswith("；"):
        expected = "（六）" if quote.startswith("（五）") else "2．" if "1．" in quote else "2."
        if not text.startswith(expected, start + len(quote)):
            raise ValueError("还券分项终点不完整")
