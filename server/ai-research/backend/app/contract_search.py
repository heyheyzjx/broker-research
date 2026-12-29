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


def snippet(body, tokens):
    """Return a search preview. Original layout/characters are kept in the detail and archive."""
    text = HAN_BREAK.sub("", unicodedata.normalize("NFKC", body))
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
    start = max(first - 24, 0)
    stop = first + len(tokens[0]) + 48
    sample = " ".join(text[start:stop].split())
    return ("…" if start else "") + sample + ("…" if stop < len(text) else "")


def search(con, current, query):
    tokens = terms(query)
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
            # Every word must occur in the same column, not split across two versions.
            prior, after = (snippet(item[field], tokens) for field in ("before", "after"))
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
                sample = snippet(row["body"], tokens)
                if sample:
                    add(dict(id=record["id"], ordinal=row["ordinal"], label=row["label"],
                             firstPage=row["first_page"], lastPage=row["last_page"], snippet=sample))
    store.check(all(0 < r["count"] == seen[key] for key, r in indexed.items()))
    return dict(searchKey=store.search_key(current, records), query=query, matches=found)
