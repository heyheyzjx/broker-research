"""Search only the text readings authorised for this catalogue, never uploaded files."""
from collections import Counter
import re
import unicodedata

import sqlalchemy as sa

from app import contract_amendments
from app import contract_store as store

# Limit the size of a single response. A broad query must never look complete if it was cut short.
MAX_HITS = 5000
CHUNK = 150
HAN_BREAK = re.compile(r"(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])")


# Literal alternatives for discovery, not legal equivalences. Keep the list in
# sync with the topic picker. The response reports the exact vocabulary used.
SUBJECTS = {
    "授信与额度": ("授信额度", "信用额度", "融资额度", "融券额度", "授信限额"),
    "合约期限": ("合约期限", "合约到期日", "融资期限", "融券期限", "融资融券期限", "偿还期限", "交易期限"),
    "展期续期": ("展期", "延期偿还", "续期", "延长合约期限", "合约延期"),
    "利率与费用": ("融资利率", "融资年利率", "融券费率", "融资利息", "融券费用", "计息方式", "计息天数"),
    "保证金比例与余额": ("保证金比例", "保证金比率", "保证金可用余额"),
    "担保品折算": ("折算率", "折算比例", "折扣率"),
    "维持担保比例": ("维持担保比例", "维持担保比率", "维持担保率", "履约保障比例"),
    "集中度": ("集中度", "持仓集中", "集中持仓"),
    "追加担保": ("追加担保", "补充担保", "追保", "补足担保", "补交担保", "追加保证金", "追缴保证金", "追缴担保"),
    "强制平仓": ("强制平仓", "强制处置", "强行平仓", "强制卖出", "平仓线", "强制清偿"),
    "还款还券": ("直接还款", "直接还券", "卖券还款", "买券还券", "现金还款", "现券还券", "现金偿还", "现金了结", "现金清偿"),
    "担保物转出": ("提取担保", "转出担保", "划出担保", "担保物转出", "担保物提取", "担保物划出", "担保物的提取", "提取保证金", "转出保证金", "提取现金"),
    "通知送达": ("通知与送达", "通知和送达", "通知方式", "送达方式", "视为送达", "视为已送达", "通知义务", "有效送达"),
    "合同变更": ("合同变更", "合同的变更", "变更本合同", "修改本合同", "修订本合同", "本合同的修改", "本合同的修订", "单方调整本合同"),
    "争议解决": ("争议解决", "争议的解决", "争议处理", "争议的处理", "管辖权", "仲裁委员会", "提起诉讼"),
}


class NarrowQuery(ValueError):
    pass


def terms(query):
    if not isinstance(query, str) or not 1 <= len(query) <= 48 or any(
            unicodedata.category(ch).startswith("C") for ch in query):
        raise NarrowQuery()
    tokens = unicodedata.normalize("NFKC", query).casefold().split()
    if not 1 <= len(tokens) <= 4 or sum(map(len, tokens)) > 96:
        raise NarrowQuery()
    return list(dict.fromkeys(tokens))


def snippet(body, tokens, *, alternatives=False):
    """Return a search preview. Original layout/characters are kept in the detail and archive."""
    text = HAN_BREAK.sub("", unicodedata.normalize("NFKC", body))
    if alternatives:
        # The vocabulary is all Han text. Match the first mention, preferring
        # the longer phrase on a tie. Return a clause or side only once.
        hits = ((pos, -len(word)) for word in tokens if (pos := text.find(word)) >= 0)
        found = min(hits, default=None)
        return _sample(text, found[0], -found[1]) if found else None
    folded = text.casefold()
    first = folded.find(tokens[0])
    if first < 0 or not all(term in folded for term in tokens[1:]):
        return None
    if len(folded) != len(text):
        # A single character can expand (e.g. ß -> ss) before the match.
        offset = 0
        for i, ch in enumerate(text):
            offset += len(ch.casefold())
            if offset > first:
                first = i
                break
    return _sample(text, first, len(tokens[0]))


def _sample(text, first, length):
    start = max(first - 24, 0)
    stop = first + length + 48
    sample = " ".join(text[start:stop].split())
    return ("…" if start else "") + sample + ("…" if stop < len(text) else "")


def search(con, current, query, *, subject=None):
    if subject is not None:
        if query is not None or not isinstance(subject, str) or subject not in SUBJECTS:
            raise NarrowQuery()
        tokens = SUBJECTS[subject]
    else:
        tokens = terms(query)

    def preview(body):
        return snippet(body, tokens, alternatives=subject is not None)

    records = store.authorized(con, current)
    indexed = {r["reading"]: r for r in records if r["state"] == "indexed"}
    found = []

    def add(row):
        if len(found) >= MAX_HITS:
            raise NarrowQuery()
        found.append(row)

    # Use only the current transcription for a table. A retained PDF may still be readable
    # in full but its old redline is never considered authoritative by the library.
    for r in records:
        if r["retained"]:
            continue
        table = current.records[r["id"]].get("amendments")
        if not table:
            continue
        contract_amendments.check_file(table, r["fileType"], r["pages"])
        for item in table["rows"]:
            # Evaluate each side on its own. Never combine the two versions for a match.
            prior, after = (preview(item[field]) for field in ("before", "after"))
            if prior or after:
                add(dict(id=r["id"], page=item["page"], table=item["table"], row=item["row"],
                         label=item["label"], action=item["action"], before=prior, after=after))

    # Do not join the binary file column, or issue one query per document.
    a = store.articles.c
    ids = list(indexed)
    seen = Counter()
    for offset in range(0, len(ids), CHUNK):
        query_rows = (sa.select(a.reading, a.ordinal, a.label, a.body, a.first_page, a.last_page)
                      .where(a.reading.in_(ids[offset:offset + CHUNK]))
                      .order_by(a.reading, a.ordinal).execution_options(yield_per=64))
        with con.execute(query_rows) as cursor:
            for row in cursor.mappings():
                reading = row["reading"]
                record = indexed[reading]
                seen[reading] += 1
                store.check(row["ordinal"] == seen[reading])
                sample = preview(row["body"])
                if sample:
                    add(dict(id=record["id"], ordinal=row["ordinal"], label=row["label"],
                             firstPage=row["first_page"], lastPage=row["last_page"], snippet=sample))
    store.check(all(0 < r["count"] == seen[key] for key, r in indexed.items()))
    result = dict(searchKey=store.search_key(current, records), query=query, matches=found)
    if subject is not None:
        result.update(subject=subject, words=list(tokens))
    return result
