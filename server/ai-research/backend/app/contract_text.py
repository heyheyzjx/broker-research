"""Separate numbered contract provisions from covers, appendices and repeated running heads.

Input is page text extracted offline from a reviewed original. We never OCR, invent an
article number or ask a model to judge legal equivalence in the request path.
"""
from collections import Counter
from dataclasses import dataclass
import re
import unicodedata

DIGITS = "零一二三四五六七八九"
NUMBER = r"[第]\s*([0-9０-９零一二三四五六七八九十百〇两壹贰叁肆伍陆柒捌玖拾佰]{1,8})"
ARTICLE = re.compile(r"^" + NUMBER + "条")
HEADING = re.compile(r"^(?:第[0-9零一二三四五六七八九十百〇]{1,6}章|[一二三四五六七八九十]{1,4}、)")
TOC = re.compile(r"(?:\.{3,}|…{2,}|·{3,})\d{0,4}$")
REFERENCE = re.compile(r"^(?:(?:第|\()[0-9零一二三四五六七八九十百〇]+\)?[款项]|之规定|所述|规定的|约定的|至第|[、,，及和或]第)")
DATE_CONDITION = re.compile(r"^约定的[\u3400-\u9fff]{1,18}日为非交易日的,")
SPACED_LABEL = re.compile(r"^[^条]+条\s+\S")
SECTION = re.compile(r"^第[0-9零一二三四五六七八九十百〇]{1,6}节")
END = re.compile(r"^(?:[（(]?(?:以下(?:无正文|为签字页)|(?:合同)?签署页)|此页为《|特别声明[:：]|"
                 r"甲方(?:签字\(|\([^)]{1,28}(?:签字|签名|盖章)|\(签[章字名]|为个人/机构:乙方)|附件[一二三四五六七八九十0-9:：]|"
                 r"(?:[^。；，,]{0,35}融资融券(?:业务|交易)?合同(?:签署|签章|签字)页)$|"
                 r"(?:[^。；，,]{0,32}证券(?:股份)?有限(?:责任)?公司)?融资融券(?:业务|交易)?风险揭示书[（(0-9]*$)")
PAGENO = re.compile(r"^(?:[-—–]{0,2}第?\d{1,4}页?(?:[/共]\d{1,4}页?)?[-—–]{0,2})$")


def number(value):
    """Arabic, full width and Chinese numerals used in article numbers."""
    s = unicodedata.normalize("NFKC", value).translate(str.maketrans("〇两壹贰叁肆伍陆柒捌玖拾佰", "零二一二三四五六七八九十百"))
    if s.isascii() and s.isdigit():
        return int(s)
    if not s or not all(ch in DIGITS + "十百" for ch in s):
        return None
    if "百" not in s and "十" not in s:
        return int("".join(str(DIGITS.index(ch)) for ch in s))
    n, carry, unit = 0, None, 1000
    for ch in s:
        if ch in DIGITS:
            if carry:
                return None
            carry = DIGITS.index(ch)
        else:
            step = 100 if ch == "百" else 10
            if step >= unit:
                return None
            n += (1 if carry is None else carry) * step
            unit, carry = step, None
    return n + (carry or 0)


def compact(text):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text))


@dataclass(frozen=True)
class Line:
    page: int
    raw: str
    folded: str


def page_label(s):
    return re.sub(r"^\d{1,4}(?=融资融券合同$)|(?<=融资融券合同)\d{1,4}$", "", s)


def lines(pages):
    groups, counts = [], Counter()
    for page, text in enumerate(pages, 1):
        group = [Line(page, raw.strip(), compact(raw)) for raw in text.splitlines() if raw.strip()]
        groups.append(group)
        counts.update({page_label(x.folded) for x in group[:2] + group[-2:]})
    out = []
    for group in groups:
        for i, line in enumerate(group):
            s = line.folded
            if i < 2 or i >= len(group) - 2:
                if PAGENO.fullmatch(s):
                    continue
                if (i == 0 and counts[s] >= 3 and re.fullmatch(r"[\u3400-\u9fff]{2,10}证券", s) and
                        len(group) > 1 and "融资融券" in group[1].folded and counts[group[1].folded] >= 3):
                    continue
                if counts[page_label(s)] >= 3 and len(s) < 55 and re.search("融资融券.*(?:合同|揭示书)|合同编号", s):
                    continue
            out.append(line)
    return out


def _date_condition_starts(rows):
    """Check one ambiguous date clause only when the normal index failed.

    A wrapped reference can look like the missing number. Require the whole
    document to have one literal sequence with no other reference lines.
    """
    starts, gap = [], None
    for i, row in enumerate(rows):
        match = ARTICLE.match(row.folded)
        if not match:
            continue
        if number(match[1]) != len(starts) + 1 or len(starts) >= 999:
            return []
        rest = row.folded[match.end():]
        if REFERENCE.match(rest):
            if gap is not None or not DATE_CONDITION.match(rest):
                return []
            gap = len(starts)
        starts.append(i)
    if gap is None or not 0 < gap < len(starts) - 1:
        return []
    before, middle, after = starts[gap - 1:gap + 2]
    if not all(SPACED_LABEL.match(rows[i].raw) for i in (before, middle, after)):
        return []
    if not all(rows[i - 1].folded.endswith("。") for i in (middle, after)):
        return []
    for i in range(starts[0], starts[-1] + 1):
        s = rows[i].folded
        if END.search(s) or TOC.search(s) or s in {"目录", "目次"}:
            return []
    return starts


def article_starts(rows):
    """Use the longest run beginning at article 1. Ignore numbered cross-references."""
    places, candidates = {}, []
    for i, row in enumerate(rows):
        m = ARTICLE.match(row.folded)
        if not m or TOC.search(row.folded) or REFERENCE.match(row.folded[m.end():]):
            continue
        n = number(m[1])
        if not n or n > 999:
            continue
        candidates.append(i)
        if n == 1 or n - 1 in places:
            places[n] = (i, places.get(n - 1))
    chain = []
    item = places.get(max(places, default=0))
    while item:
        idx, item = item
        chain.append(idx)
    if not chain:
        return []
    # Never append a later, unparsed provision to a preceding article or silently
    # drop the start of a contract after a numbering restart.
    chosen = set(chain)
    if any(i not in chosen and i >= chain[-1] for i in candidates):
        return _date_condition_starts(rows)
    return chain[::-1]


def heading(rows, i):
    # Chapter and section headings can sit between two provisions, even on a new page.
    start, chapter, section = i, "", ""
    if start and SECTION.match(rows[start - 1].folded) and len(rows[start - 1].folded) <= 62:
        start -= 1
        section = rows[start].raw
    if start:
        s = rows[start - 1].folded
        if len(s) <= 62 and HEADING.match(s) and not re.search("[。；;！!？?]", s):
            start -= 1
            chapter = rows[start].raw
    return start, chapter, section


def body_text(parts):
    """Keep paragraph starts and numeric punctuation. Do not glue numeric columns together."""
    out = []
    for item in parts:
        line = re.sub(r"(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])", "", item.raw)
        if out:
            if re.match(r"^(?:[（(][一二三四五六七八九十0-9]+[）)]|[0-9]+[、.]|[一二三四五六七八九十]+、)", line) or out[-1][-1] in "；。！？：":
                out.append("\n")
            elif out[-1][-1].isascii() and line[:1].isascii():
                out.append(" ")
        out.append(line)
    return "".join(out).strip()


def extract(pages):
    """Return only locatable provisions. Sparse or scanned material remains available as a file."""
    rows = lines(pages)
    starts = article_starts(rows)
    if len(starts) < 4:
        return []
    current = section = ""
    provisions = []
    for ordinal, begin in enumerate(starts, 1):
        _, chapter, subsection = heading(rows, begin)
        if chapter:
            current, section = chapter, ""
        if subsection:
            section = subsection
        end = heading(rows, starts[ordinal])[0] if ordinal < len(starts) else len(rows)
        if ordinal == len(starts):
            for pos in range(begin + 1, end):
                if END.search(rows[pos].folded):
                    end = pos
                    break
        body = rows[begin:end]
        match = ARTICLE.match(rows[begin].folded)
        if not body or not match or number(match[1]) != ordinal:
            return []
        text = body_text(body)
        if len(text) > 50000:
            return []
        provisions.append(dict(ordinal=ordinal, label=match[0], chapter=current, section=section, body=text,
                               firstPage=body[0].page, lastPage=body[-1].page))
    return provisions
