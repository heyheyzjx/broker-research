"""Verbatim, reviewed conditions on an approved edition. No inference of live limits."""
import re

from app import contract_closeout, contract_credit, contract_interest, contract_repayment, contract_share_return
from app.contract_text import ARTICLE, article_starts, compact, lines, number

# Only mark wording inside an independently selected, complete passage. In particular,
# neither initial maturity nor the look-back for liquidation history is an extension.
MONTH = r"(?:[1-9][0-9]?|[一二三四五六七八九十]{1,3})个月"
DAY = r"[1-9][0-9]{0,2}天(?:（自然日）)?"
RULE = (r"(?:证券监管(?:机构|部门)及)?证券交易所规定的(?:最长)?期限"
        rf"(?:（当前为{MONTH}）|，即甲方单笔融资、融券的期限最长不得超过{MONTH})?")
LIMIT = re.compile(
    r"(?:每次可?展期的?(?:最长)?(?:期限|时间)(?:最长)?|每笔合约可展期)"
    rf"(?:(?:不|不得)超过(?:{MONTH}|{DAY}|{RULE})|及展期次数等根据证券交易所规定执行)"
    r"(?=[，,。；;])"
)
RATIO = r"[1-9][0-9]{0,3}(?:[.][0-9]+)?[%％](?:（(?:提保线|不含本数)）)?"
LINE = r"(?:取保维持担保比例|(?:担保物)?提取线|乙方规定的?比例)"
START = re.compile(
    rf"(?:维持担保比例|担保物价值与其融资融券债务之间的比例)(?:超过|高于)(?:{RATIO}|{LINE})"
    r"(?=时|并|且|，|,)"
)
AFTER = re.compile(
    r"(?:提取后[，,]?|提取保证金可用余额部分中的现金或证券后，)"
    r"(?:甲方信用账户[内的]?|其)?(?:仅计算(?:信用账户内)?现金及(?:信用证券账户内)?证券市值总和的)?"
    rf"维持担保比例不得低于(?:{RATIO}|{LINE})(?=[，,。；;])"
)
PRECISE = re.compile(r"(?<=\d)\s+(?=\d|[.．]\s*\d)|(?<=\d[.．])\s+(?=\d)")


def confirm_application(quote, match):
    # A ratio mentioned after withdrawal, a prohibition or a look-back is not an entry condition.
    prefix = re.split(r"[。；;]", quote[:match.start()])[-1]
    action = re.match(r"([^。；;]{0,106}?)(?:提取|转出)", quote[match.end():])
    require(action and not re.search(r"提取|转出|不满足|不符合|历史", prefix))
    require(re.search(r"可|申请", action[1]) and
            not re.search(r"不可|不允许|不得|禁止|不能|不予|无权|未获|不再", action[1]))


def require(ok):
    if not ok:
        raise ValueError("合同条件的摘录、位置或原件不符")


# A reviewed pair of spans is required. A notice or the start of enforcement in
# the same paragraph must never be returned as the customer's deadline.
BOUNDARY = r"(?:[一二三四五六七八九十两]|[1-9][0-9]?)"
CURE_LINE = re.compile(
    r"维持担保比例(?:在(?:当日收市|T日日终清算)后|达到或|高于即时平仓线但)?低于"
    r"(?:[1-9][0-9]{0,2}(?:[.][0-9]+)?[%％]|平仓维持担保比例A且高于等于平仓维持担保比例B|"
    r"(?:强制平仓|追保平仓|平仓|补仓|追保)线(?:（不?含本数）)?"
    r"(?:(?:或|并高于)次日平仓线（不含本数）|但(?:不低于|高于)紧急平仓线(?:（不含本数）)?|但在即时平仓线以上)?)"
    r"(?:时(?:（(?:设为T日|T日日终清算后)）)?|的)?"
)
CURE_PARTY = re.compile(r"(?:甲方(?:应当?[在于自]|须在|应根据乙方通知的内容，在|自乙方通知之日|于)|客户须在|要求甲方在)")
CURE_ACTION = re.compile(
    r"(?:(?:补足|追加|补充|补交)(?:足额)?(?:担保物|保证金)|确保账户维持担保比例|采取补充担保物)"
)
CURE_CLOCK = r"(?:[01]?[0-9]|2[0-3])[:：][0-5][0-9]前"
T_PLUS = r"T[+＋][1-9][0-9]?(?:个?交易)?日"
ORDINAL = rf"{BOUNDARY}个?交易日"
TRADING = rf"(?:{ORDINAL}|下一?个交易日|下一交易日|次一交易日)"
CURE_REMAINDER = re.compile(
    r"(?:或(?:采取相应措施|主动清偿债务|自行减少负债|归还部分融得的资金或证券|了结(?:部分)?负债|减仓|部分还款|"
    r"偿还融资融券负债将维持担保比例提高至高于等于平仓到位线)|、自行平仓等措施|等措施|"
    r"在日终清算后恢复至平仓线以上（不含本数）|（[^（）]{1,180}不能晚于[^（）]{1,80}）)?"
)
ANNOTATION = rf"(?:（{T_PLUS}）|\({T_PLUS}\))"
STARTING = (r"(?:自?维持担保比例低于平仓(?:线|维持担保比例A且高于等于平仓维持担保比例B)"
            r"之日（T日）起|此日之后的|T日[起后])")
# Match the entire span between the customer's obligation and the act of curing.
# The first time in the sentence may instead belong to a notification or sale.
CURE_TIMES = {
    "specified": re.compile(r"(?:合同约定|约定的|乙方规定的|通知规定的)期限内[，,]?"),
    "clock": re.compile(
        rf"(?:(?:首次低于平仓线的)?第{ORDINAL}{ANNOTATION}?|{T_PLUS}"
        rf"(?:（如{T_PLUS}为非交易日，则顺延至该日之后的首个交易日，下同）)?)"
        rf"(?:北京时间)?{CURE_CLOCK}(?:[，,]及时)?"),
    "close": re.compile(rf"(?:{T_PLUS}收盘前|{STARTING}?{TRADING}内（{T_PLUS}收盘前）足额)"),
    "session": re.compile(
        rf"{STARTING}?(?:{TRADING}{ANNOTATION}之?内|(?:{TRADING}|T[+＋][1-9][0-9]?个?交易日)之?内{ANNOTATION}?)"
        rf"(?:按要求(?:通过)?|及时)?"),
}


def cure_markers(item):
    quote, trigger, response = (item.get(k) for k in ("quote", "trigger", "response"))
    require(type(trigger) is str and type(response) is str and 8 <= len(trigger) <= 90 and 8 <= len(response) <= 260)
    require(quote.count(trigger) == quote.count(response) == 1 and CURE_LINE.fullmatch(trigger))
    a, b = quote.index(trigger), quote.index(response)
    require(a + len(trigger) < b and quote[a + len(trigger)] in "，," and
            quote[b - 1] in "，,。；;知）" and quote[b + len(response):][:1] in ("，", ",", "。", "；", ";"))
    require(not re.search("并非|不属于|不适用|不再|历史|未出现|不要求|无需|免于|强制平仓日", quote[:b]))
    party, action = CURE_PARTY.match(response), CURE_ACTION.search(response)
    require(party and action and 0 < action.start() - party.end() <= 100)
    require(CURE_REMAINDER.fullmatch(response[action.end():]))
    require(not re.search(r"失效|作废|取消|废止|废除|删除|无效", quote))
    if response.startswith("甲方于"):
        require(quote[:b].endswith("通知"))
    prefix = response[party.end():action.start()]
    require(not re.search("乙方将|强制平仓|有权|不再|无需|不得|未能|并非|不必|禁止|不予|不能(?!晚于)|免于|发出|通知甲方|[；;。]", response))
    require(response.count("（") == response.count("）") and response.count("(") == response.count(")"))
    units = [k for k, pattern in CURE_TIMES.items() if pattern.fullmatch(prefix)]
    require(len(units) == 1)
    unit = units[0]
    return [dict(role="trigger", unit="basis", text=trigger), dict(role="response", unit=unit, text=response)]


def markers(item):
    if item["topic"] == "shareReturn":
        return contract_share_return.markers(item["quote"])
    if item["topic"] == "credit":
        return contract_credit.markers(item["quote"])
    if item["topic"] == "closeout":
        return contract_closeout.markers(item["quote"])
    if item["topic"] == "repayment":
        return contract_repayment.markers(item["quote"])
    if item["topic"] == "interest":
        return contract_interest.markers(item["quote"])
    if item["topic"] == "cure":
        return cure_markers(item)
    quote = item["quote"]
    if item["topic"] == "renewal":
        patterns = (("term", LIMIT),)
    else:
        require(re.search("提取|转出", quote))
        patterns = (("before", START), ("after", AFTER))
    found = []
    for role, pattern in patterns:
        for m in pattern.finditer(quote):
            text = m[0]
            if role == "before":
                confirm_application(quote, m)
            if role == "term":
                if text.endswith("个月") or text.endswith("个月）"):
                    unit = "months"
                elif text.endswith("天（自然日）"):
                    unit = "calendar"
                elif text.endswith("天"):
                    unit = "days"
                else:
                    unit = "rule"
            else:
                unit = "percent" if re.search("[%％]", text) else "line"
            found.append((m.start(), m.end(), dict(role=role, unit=unit, text=text)))
    require(found and len(found) <= 6)
    found.sort(key=lambda r: r[0])
    require(all(a[1] <= b[0] for a, b in zip(found, found[1:])))
    return [entry for _, _, entry in found]


def validate(proof, legal, record):
    require(type(proof) is dict and set(proof) == {"format", "legal", "digest", "text", "items"})
    version = proof["format"]
    require(version in ("contract-conditions/1", "contract-conditions/2",
                        "contract-conditions/3", "contract-conditions/4", "contract-conditions/5",
                        "contract-conditions/6", "contract-conditions/7")
            and record["kind"] == "contract")
    require(legal == proof["legal"] and record["digest"] == proof["digest"])
    require(isinstance(proof["text"], str) and re.fullmatch("[0-9a-f]{64}", proof["text"]))
    items = proof["items"]
    require(type(items) is list and 1 <= len(items) <= 8)
    seen = set()
    for r in items:
        require(type(r) is dict)
        extra = {"trigger", "response"} if r.get("topic") == "cure" else set()
        require(set(r) == {"topic", "ordinal", "quote", "firstPage", "lastPage"} | extra)
        require(r["topic"] in ("renewal", "withdrawal", "cure", "interest", "repayment", "closeout", "credit",
                                 "shareReturn") and r["topic"] not in seen)
        seen.add(r["topic"])
        require(type(r["ordinal"]) is int and 1 <= r["ordinal"] <= 999)
        start, end, quote = r["firstPage"], r["lastPage"], r["quote"]
        require(type(start) is type(end) is int and ((start == end == 0) or 1 <= start <= end <= 1000))
        require(type(quote) is str and 12 <= len(quote) <= 640 and
                (r["topic"] in ("interest", "closeout", "credit", "shareReturn") or quote.endswith("。")))
        require(quote.isprintable() and not re.search(r"[<>]", quote))
        if r["topic"] != "repayment":
            require(not re.search(r"\s", quote))
        markers(r)
    editions = {"renewal": 1, "withdrawal": 1, "cure": 2, "interest": 3, "repayment": 4, "closeout": 5,
                "credit": 6, "shareReturn": 7}
    expected = max(editions[topic] for topic in seen)
    require(version == f"contract-conditions/{expected}")
    return sum(len(r["quote"]) for r in items)


def condensed(text):
    # Allow typographic line wrapping but never fabricate a number across a column break.
    return re.sub(r"\s+", "", PRECISE.sub("\x01", text))


def lookup(item):
    return condensed(item["quote"]) if item["topic"] == "repayment" else item["quote"]


def match_clause(item, body, start, end, label):
    title = ARTICLE.match(compact(body))
    require(title and title[0] == label and number(title[1]) == item["ordinal"])
    text = condensed(body)
    quote = lookup(item)
    left = text.find(quote)
    require(left >= 0 and text.count(quote) == 1)
    if item["topic"] == "interest":
        contract_interest.match_context(quote, text, left, body)
    elif item["topic"] == "shareReturn":
        contract_share_return.match_context(quote, text, left, label)
    elif item["topic"] == "credit":
        contract_credit.match_context(quote, text, left)
    elif item["topic"] == "closeout":
        contract_closeout.match_context(quote, text, left)
    else:
        require(not left or text[left - 1] == "。")
    require(start <= item["firstPage"] <= item["lastPage"] <= end)
    require(bool(start) == bool(item["firstPage"]))


def check_pages(proof, spec, parts, pages):
    require(proof["text"] == spec["text"] and spec["state"] == "indexed")
    require(spec["media"] in ("pdf", "docx"))
    rows = lines(pages)
    starts = article_starts(rows)
    require(len(parts) == len(starts))
    for item in proof["items"]:
        index = item["ordinal"] - 1
        require(0 <= index < len(parts))
        clause = parts[index]
        require(clause["ordinal"] == item["ordinal"])
        match_clause(item, clause["body"], clause["firstPage"], clause["lastPage"], clause["label"])
        if spec["media"] == "docx":
            require(not item["firstPage"] and not item["lastPage"])
            continue
        # Use the physical page of each raw line, not the page number printed on the form.
        end = starts[index + 1] if index + 1 < len(starts) else len(rows)
        group = rows[starts[index]:end]
        pieces = [condensed(line.raw) for line in group]
        text, quote = "".join(pieces), lookup(item)
        require(text.count(quote) == 1)
        begin = text.index(quote)
        stop = begin + len(quote)
        offset = 0
        for line, piece in zip(group, pieces):
            if offset <= begin < offset + len(piece):
                require(line.page == item["firstPage"])
            if offset < stop <= offset + len(piece):
                require(line.page == item["lastPage"])
            offset += len(piece)
