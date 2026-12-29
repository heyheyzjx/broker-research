"""Verbatim, reviewed conditions on an approved edition. No inference of live limits."""
import re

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


def markers(item):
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
    require(proof["format"] == "contract-conditions/1" and record["kind"] == "contract")
    require(legal == proof["legal"] and record["digest"] == proof["digest"])
    require(isinstance(proof["text"], str) and re.fullmatch("[0-9a-f]{64}", proof["text"]))
    items = proof["items"]
    require(type(items) is list and 1 <= len(items) <= 2)
    seen = set()
    for r in items:
        require(type(r) is dict and set(r) == {"topic", "ordinal", "quote", "firstPage", "lastPage"})
        require(r["topic"] in ("renewal", "withdrawal") and r["topic"] not in seen)
        seen.add(r["topic"])
        require(type(r["ordinal"]) is int and 1 <= r["ordinal"] <= 999)
        start, end, quote = r["firstPage"], r["lastPage"], r["quote"]
        require(type(start) is type(end) is int and ((start == end == 0) or 1 <= start <= end <= 1000))
        require(type(quote) is str and 12 <= len(quote) <= 640 and quote.endswith("。"))
        require(quote.isprintable() and not re.search(r"[\s<>]", quote))
        markers(r)
    return sum(len(r["quote"]) for r in items)


def condensed(text):
    # Allow typographic line wrapping but never fabricate a number across a column break.
    return re.sub(r"\s+", "", PRECISE.sub("\x01", text))


def match_clause(item, body, start, end, label):
    title = ARTICLE.match(compact(body))
    require(title and title[0] == label and number(title[1]) == item["ordinal"])
    text = condensed(body)
    quote = item["quote"]
    left = text.find(quote)
    require(left >= 0 and text.count(quote) == 1 and (not left or text[left - 1] == "。"))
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
        text, quote = "".join(pieces), item["quote"]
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
