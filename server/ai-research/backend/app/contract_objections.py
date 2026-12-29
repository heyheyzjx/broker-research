"""Reviewed objection language in archived margin notices. Never calculate legal deadlines."""
from datetime import date
import re

from app.contract_attachments import Notice

FIELDS = {"format", "legal", "digest", "quote", "steps", "page"}
ROLES = {("request",), ("silence",), ("request", "silence"), ("reference", "request")}
DAY = r"20[0-9]{2}年[0-9]{1,2}月[0-9]{1,2}日"
BEFORE = r"(?:之?前(?:（含(?:该日)?）)?|（含(?:该日)?）之?前)"
FIXED = re.compile(rf"(?:{DAY}(?:{BEFORE}|至{DAY})|自本公告(?:之日|日起)至{DAY}(?:（含该日）期间)?)")
RELATIVE = re.compile(
    rf"(?:{DAY}起|自?(?:本公司发布条款变更|乙方|本公告的|本)?公告(?:发布|公布|或提示)?之日起)?"
    rf"(?:[1-9][0-9]{{0,2}}|[一二三四五六七八九]|[一二三四五六七八九]?十[一二三四五六七八九]?)个?(交易日|工作日|自然日|日)内"
    rf"(（即{DAY}{BEFORE}）)?"
)
UNITS = {"交易日": "trading", "工作日": "working", "自然日": "calendar", "日": "unspecified"}


def require(ok):
    if not ok:
        raise ValueError("公告异议摘录与核验资料不符")


def measures(period):
    """Classify only the selected period, never the dates of termination or settlement nearby."""
    days = [date(*map(int, re.findall(r"[0-9]+", s))) for s in re.findall(DAY, period)]
    require(days == sorted(days))
    if period == "生效日前":
        return ["effective"]
    if FIXED.fullmatch(period):
        return ["fixed"]
    match = RELATIVE.fullmatch(period)
    require(match)
    return [UNITS[match[1]]] + (["fixed"] if match[2] else [])


def validate(proof, legal, record):
    require(type(proof) is dict and set(proof) == FIELDS and proof["format"] == "margin-objection/1")
    require(proof["legal"] == legal and proof["digest"] == record["digest"])
    require(record["kind"] == "notice" and record.get("published"))
    require(type(proof["page"]) is int and 0 <= proof["page"] <= 1000)
    quote, steps = proof["quote"], proof["steps"]
    require(type(quote) is str and 20 <= len(quote) <= 600 and quote.isprintable() and " " not in quote)
    # Preserve literal numeric edition markers. Never accept markup or serve this as HTML.
    require(not re.search("[<>]", re.sub(r"<[0-9]{1,3}>", "", quote)))
    require("异议" in quote and quote.endswith("。"))
    require(type(steps) is list and 1 <= len(steps) <= 2)
    offset = 0
    for part in steps:
        require(type(part) is dict and set(part) == {"period", "action", "role"} and type(part["role"]) is str)
        period, action = part["period"], part["action"]
        require(type(period) is str and 3 <= len(period) <= 80)
        require(type(action) is str and 4 <= len(action) <= 180 and "。" not in action)
        measures(period)
        # Keep ordered, verbatim time/action pairs within the same sentence.
        start = quote.find(period, offset)
        require(start >= offset and (not start or quote[start - 1] in "于在当者您项，。；"))
        end = start + len(period)
        act = quote.find(action, end)
        gap = quote[end:act]
        require(act >= end and len(gap) <= 65 and not re.search(r"[。；]|（含|（即|之前|期间", gap))
        require(not gap or gap in ("，", ",") or (gap.startswith("，不同意") and gap.endswith("可以")))
        offset = act + len(action)
        require(quote[offset:offset + 1] in ("。", "，", "；", "的", "后"))
        clause = quote[quote.rfind("。", 0, start) + 1:offset]
        # "未" may precede the period or be part of the condition that follows.
        require(("未" in clause) == (part["role"] != "request"))
        if part["role"] == "reference":
            require("合同" in quote[:start] and "条" in quote[:start])
    require(tuple(t["role"] for t in steps) in ROLES)


def check_file(proof, media, pages):
    if media == "pdf":
        require(1 <= proof["page"] <= pages)
    else:
        require(media in ("text", "html", "docx", "txt", "html.txt") and not pages and not proof["page"])


def verify_original(proof, spec, data):
    # PDF / office excerpts are checked offline against the digest-bound original and page.
    media = spec["media"]
    check_file(proof, media, spec["pages"])
    if media not in ("html", "text"):
        return
    require(len(data) <= 4 << 20)
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("gb18030")
    if media == "html":
        doc = Notice()
        doc.feed(text)
        doc.close()
        text = "".join(doc.text)
    compact = "".join(text.split())
    quote = proof["quote"]
    start = compact.find(quote)
    require(start >= 0 and start == compact.rfind(quote))


def public_excerpt(proof, media, pages):
    check_file(proof, media, pages)
    return dict(page=proof["page"], quote=proof["quote"],
                steps=[dict(item, units=measures(item["period"])) for item in proof["steps"]])
