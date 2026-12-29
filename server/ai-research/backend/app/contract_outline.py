"""Offline provenance for visible PDF outlines transcribed and checked against an original.

This is a claim by a reviewer. Matching digests and locators do not do that review.
Automatic OCR output is never an input to the web application.
"""
import re
import unicodedata

FIELDS = {"format", "legal", "digest", "text", "pages", "count", "marks"}


def require(ok):
    if not ok:
        raise ValueError("合同字形转写的原件、正文或校对定位不符")


def validate(data, legal, digest, kind):
    require(kind in ("contract", "supplement") and type(data) is dict and set(data) == FIELDS)
    require(data["format"] == "margin-outlines/1" and data["legal"] == legal and data["digest"] == digest)
    require(type(data["text"]) is str and re.fullmatch("[a-f0-9]{64}", data["text"]))
    require(type(data["pages"]) is int and 1 <= data["pages"] <= 1000)
    require(type(data["count"]) is int and 4 <= data["count"] <= 999)
    require(type(data["marks"]) is list and len(data["marks"]) <= 32)
    last = (0, 0)
    for mark in data["marks"]:
        require(type(mark) is dict and set(mark) == {"ordinal", "page", "quote"})
        n, p, quote = mark["ordinal"], mark["page"], mark["quote"]
        require(type(n) is int and 1 <= n <= data["count"] and type(p) is int and 1 <= p <= data["pages"])
        require(last != (n, p) and n >= last[0] and p >= last[1])
        last = n, p
        require(type(quote) is str and 4 <= len(quote) <= 48 and quote.strip() == quote)
        require(not any(unicodedata.category(c).startswith("C") or c in "\u2028\u2029" for c in quote))


def check_reading(proof, media, state, pages, count, digest):
    require(media == "pdf" and state == "indexed" and pages == proof["pages"] and
            count == proof["count"] and digest == proof["text"])


def check_marks(proof, clauses, pages):
    # A quote must be contiguous in both the actual page and its single provision.
    # Overlapping repeats are ambiguous as well, so do not use str.count.
    require(len(clauses) == proof["count"] and len(pages) == proof["pages"])
    if not proof["marks"]:
        return
    source = "".join("".join(x.split()) for x in pages)
    article_text = "".join("".join(x["body"].split()) for x in clauses)
    for mark in proof["marks"]:
        n, p, quote = mark["ordinal"], mark["page"], mark["quote"]
        clause = clauses[n - 1]
        require(clause["ordinal"] == n and clause["firstPage"] <= p <= clause["lastPage"])
        require(quote in clause["body"] and quote in pages[p - 1])
        compact = "".join(quote.split())
        require(len(compact) >= 4)
        for text in (source, article_text):
            require(0 <= text.find(compact) == text.rfind(compact))


def locators(proof):
    return [{"ordinal": m["ordinal"], "page": m["page"]} for m in proof["marks"]]
