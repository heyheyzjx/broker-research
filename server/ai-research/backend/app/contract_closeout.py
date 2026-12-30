"""Literal execution wording from one independently checked close-out passage per edition."""
import re

# These are navigation anchors. The surrounding terms, exceptions and other
# articles still apply. Do not treat ordinary repayments as forced liquidation.
# Adjacent debt types must share both the unit and the verb.
_DUAL = r"先(?P<verb>偿还|归还)融资(?P<unit>负债|债务)、?后(?P=verb)融券(?P=unit)"
_CASH = r"首先使用(?:客户|甲方|投资者)信用(?:资金)?账户内的现金直接还款"
_SHORTFALL = r"不足(?:归还负债部分|部分)"
_EXIT = r"强制平仓顺序原则上按市值(?:由大到小|自大至小)依次卖出"
_OPTIONS = r"(?:(?:证券)?品种、)?(?:数量、价格、)?(?:时机、)?顺序"
_RULES = (
    ("assets", r"乙方(?:实施|执行)平仓时，(平仓卖出顺序原则上按照[^，；。]{1,64}的顺序进行)"),
    ("assets", r"(剔除停牌证券，原则上按[^，；。]{1,96}的先后顺序执行平仓)(?=。)"),
    ("assets", rf"({_EXIT})(?=。)"),
    ("debts", rf"同时存在融资(?:负债|债务)和融券(?:负债|债务)的，(?:乙方)?按照({_DUAL})(?=的顺序进行平仓)"),
    ("debts", rf"不同种类的债务(原则上按{_DUAL})(?=的先后顺序执行平仓)"),
    ("funds", rf"融资业务的强制平仓，({_CASH})(?=，{_SHORTFALL}，)"),
    ("funds", rf"融资业务的强制平仓：(原则上{_CASH}，{_SHORTFALL}，再使用卖券还款)(?=。)"),
    ("funds", r"融资负债平仓时，(?:遵循|采用)以下顺序：(原则上为先直接还款，(?:然后|再)卖券还款)(?=；)"),
    ("discretion", r"(乙方有权自主选择平仓的品种和顺序|"
     rf"乙方有权自主(?:判断)?选择强制平仓的{_OPTIONS}|"
     r"乙方有权自行选择采取强制平仓措施的(?:时机、)?顺序|"
     r"乙方在强制平仓时有权(?:自由|自主)选择处置的品种、数量及强制平仓顺序)(?=[，、。])"),
    ("discretion", r"乙方(?:基于[^，。；]{1,28})?(享有对平仓顺序的全权决定权)(?=[，。；])"),
    ("discretion", r"乙方强制平仓时有权按照(乙方认为最有利于实现债权的"
     r"(?:证券)?品种、价格、数量、(?:时机、)?顺序)(?=、[^。；]{1,20}进行强制平仓)"),
    ("choice", r"平仓时(乙方有权自主选择券种、数量)(?=、(?:申报)?价格、时[点间])"),
    ("choice", r"乙方实施平仓时，(有权自主决定平仓的时[间点]、平仓担保物的品种、价格和数量)(?=[；。])"),
)
_PATTERNS = tuple((name, re.compile(expr)) for name, expr in _RULES)
# Treat unknown negatives as a request for review. A different category
# of debt, lack of cash or waiver of an objection does not negate the power.
_NEGATIVE = re.compile(
    r"不(?!同状况|同种类的债务|得就强制平仓|得向乙方提出|以此向乙方|满足强制平仓|低于追保|限于甲方)|"
    r"无(?!权就(?:乙方强制)?平仓|异议|权以此为由向乙方主张权益|法买卖)|未|非|否|禁止|取消|放弃|撤回|停止|暂停(?!交易)|拒绝|"
    r"失效|作废|废止|撤销|删除|示例|旧版|原规定|仅[为作供]|自行平仓|主动平仓|自愿平仓|正常还款"
)
_AFTER_CASH = re.compile(rf"(?<=直接还款，){_SHORTFALL}(?=，)")
_NEXT = dict(zip("一二三四五六七八九", "二三四五六七八九十"))
_NUMBER = re.compile(r"^(?:（[一二三四五六七八九十]）|[一二三四五六七八九十]、|\d{1,2}(?:[.]\d{1,2})+[.]?)")


def markers(quote):
    if (re.search(r"[\s<>]", quote) or not quote.endswith(("。", "；")) or "。" in quote[:-1] or
            "平仓" not in quote or _NEGATIVE.search(_AFTER_CASH.sub("", quote))):
        raise ValueError("强平片段无法确认")
    # A single passage may name two rules. Sort by their original position,
    # not the order of the matchers, so that the reader sees both in context.
    hits = sorted(((name, m) for name, pat in _PATTERNS for m in pat.finditer(quote)),
                  key=lambda entry: entry[1].start(1))
    kinds = tuple(name for name, _ in hits)
    if kinds not in (("discretion",), ("debts",), ("funds",), ("choice",), ("assets", "discretion"),
                     ("funds", "assets"), ("debts", "assets"), ("debts", "funds")):
        raise ValueError("强平场景缺失或重复")
    for anchor, pair in (("平仓卖出顺序原则上按照", ("assets", "discretion")),
                         ("强制平仓顺序原则上按市值", ("debts", "assets")),
                         ("剔除停牌证券，原则上按", ("funds", "assets")),
                         ("再使用卖券还款", ("debts", "funds"))):
        if (anchor in quote) != (kinds == pair):
            raise ValueError("相邻执行约定未一同核对")
    result = []
    end = 0
    for unit, m in hits:
        if m.start(1) < end or quote.count(m[1]) != 1:
            raise ValueError("强平执行语境不符")
        result.append(dict(role="execution", unit=unit, text=m[1]))
        end = m.end(1)
    return result


def match_context(quote, text, start):
    """A numbered subitem delimited by semicolons is admissible only in full."""
    if "强制平仓" not in text:
        raise ValueError("本条未确认强制平仓语境")
    prefix = text[:start]
    if start and not prefix.endswith("。"):
        if not prefix.endswith("；") or not _NUMBER.match(quote):
            raise ValueError("强平摘录起点不在分项边界")
    if quote.endswith("；"):
        # A following proviso, exception or continuation cannot be dropped.
        after = text[start + len(quote):]
        index = re.match(r"^（([一二三四五六七八九])）", quote)
        if not index or not prefix.endswith("；") or not after.startswith(f"（{_NEXT[index[1]]}）"):
            raise ValueError("强平摘录未到分项结束")
