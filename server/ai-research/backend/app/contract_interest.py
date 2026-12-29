"""Locate reviewed financing-interest fragments. Do not evaluate formulas from PDF text."""
import re


def _require(ok):
    if not ok:
        raise ValueError("融资计息片段与本条原文不符")


# The selected characters are already bound to one edition, page and article.
# Match the financing operand, never a fee, collateral rate or default charge nearby.
_AMOUNT = (
    r"(?:(?:甲方)?(?:每日|第i日)?融资负债(?:余额|金额)|应收融资款"
    r"|(?:每笔|当日(?:实际使用|未偿还)?|客户实际)?融资金额(?:（天）)?"
    r"|当日融资余额|融资本金每日余额"
    r"|每笔融资买入成交金额[+＋]相关交易费用[-－]累计已偿还金额)"
)
_DAYS = r"(?:实际(?:使用资金的(?:自然日|日历)|融资)天数|融资天数|计算天数|距离上次计算天数)"
_RATE = (
    rf"(?:当日(?:的|对应)?|甲乙双方约定的)?融资年?利率(?:（年(?:利?率)?）)?"
    rf"(?:×{_DAYS})?[/／÷](?:360|365)"
)
_DAILY = r"(?:融资日利率|融资利率（天）)"
_LEFT = re.compile(
    rf"(?:(?:每日|当日)?融资利息[=＝][Σ∑]?)?[（(［【]?(?P<amount>{_AMOUNT})[）)]?×"
)
# A daily-rate conversion may follow the principal expression. It is never
# taken from another sentence or the next item in a fee schedule.
_TAIL = re.compile(
    rf"(?:(?:当日)?融资日利率[）)](?:其中，)?(?:当日)?融资日利率[=＝])?"
    rf"[（(]?(?P<rate>{_RATE}|{_DAILY})[）)］】]?"
    rf"(?:×{_DAYS}[）)]?)?(?:[+＋]已有的预计利息|（算头不算尾）)?"
)
_DAILY_ONLY = re.compile(rf"(?:具体)?计算标准如下：其中：融资日利率[=＝](?P<rate>{_RATE})")


def markers(quote):
    _require(12 <= len(quote) <= 160)
    stack = []
    pairs = {"）": "（", ")": "(", "］": "［", "】": "【"}
    for char in quote:
        if char in pairs:
            _require(stack and stack.pop() == pairs[char])
        elif char in pairs.values():
            stack.append(char)
    _require(not stack)
    # A day factor may precede or follow the divisor, never both. A daily
    # rate definition cannot contain an accrual-period multiplier.
    defines_daily = re.search(r"融资日利率[=＝]", quote)
    _require(quote.count("天数") <= (0 if defines_daily else 1))
    daily = _DAILY_ONLY.fullmatch(quote)
    if daily:
        marks = []
        rate = daily["rate"]
    else:
        first = _LEFT.match(quote)
        _require(first)
        # Only the inner product can be quoted if a summation glyph is a drawing.
        _require("融资利息" in first[0] or re.fullmatch(r"(?:甲方)?第i日融资负债金额", first["amount"]))
        rest = _TAIL.fullmatch(quote[first.end():])
        _require(rest)
        marks = [dict(role="principal", unit="operand", text=first["amount"])]
        rate = rest["rate"]
    unit = "per360" if rate.endswith("360") else "per365" if rate.endswith("365") else "daily"
    _require(unit != "daily" or quote.count("利率") == 1)
    return [*marks, dict(role="rate", unit=unit, text=rate)]


def match_context(quote, text, left, raw):
    """Reject excerpts cut inside a number or from a negated/example formula."""
    prefix, suffix = text[:left], text[left + len(quote):]
    lead = re.split(r"[。；;]", prefix)[-1]
    if _DAILY_ONLY.fullmatch(quote):
        _require(re.search(r"实际融资融券天数。$", prefix) and suffix.startswith("融券日费率"))
    if quote.startswith(("甲方第i日", "第i日")):
        inner = re.search("融资利息[=＝]（$", lead)
        _require(inner and suffix.startswith("）"))
        lead, suffix = lead[:inner.start()], suffix[1:]
    elif lead.endswith("】"):
        prior = re.search(r"融资利息[=＝][Σ∑]【融资金额（天）×融资利率（天）】$", lead)
        _require(quote.startswith("当日融资利息") and prior)
        lead = lead[:prior.start()]
    else:
        _require(not prefix or prefix[-1] in "。；;：:")
    if lead:
        # Never decide that an old/new or illustrative heading is operative by
        # merely finding the word 'formula' somewhere before the excerpt.
        _require(re.fullmatch(
            r"(?:第[一二三四五六七八九十百零0-9]{1,8}条)?"
            r"(?:甲方应向乙方支付融资利息，|本合同约定|"
            r"具体计算标准及支付方式如下：[(（]一[）)]融资利息乙方按照"
            r"(?:甲方|实际|使用|资金|的|金额|、|天数|约定|融资利率){1,25}计算融资利息，)?"
            r"(?:(?:每日)?(?:融资)?利息(?:的|及相应的)?)?(?:具体)?"
            r"计算(?:方法|标准|方式|公式)(?:为|如下)?[：:]", lead
        ))
    if not suffix or suffix[0] in "。；;":
        return
    if suffix.startswith("\x01"):
        # condensed() marks whitespace between digits. Only a separately
        # numbered securities-lending heading may follow a divisor here.
        _require(re.match(r"\x012[、.．]融券费用", suffix))
        visible = list(re.finditer(r"\S", raw))
        boundary = sum(not c.isspace() and c != "\x01" for c in text[:left]) + len(quote)
        _require(0 < boundary < len(visible))
        _require("\n" in raw[visible[boundary - 1].end():visible[boundary].start()])
        return
    _require(re.match(
        r"(?:（二）|每日|本合同约定)?融券(?:费用|日费率)|n为计息天数|融资负债余额包括|"
        r"融资利息支付方式|融资本金[=＝]|注明：如遇利率调整|，自甲方实际融入资金", suffix
    ))
