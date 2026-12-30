"""Validated observations from issuer-supplied revision tables, never inferred edits.

The offline reviewer must match each heading, column and cell to the exact original.
A locator addresses a visible row on a single PDF page or an unpaginated table.
"""
import re
import unicodedata

FIELDS = {"format", "legal", "digest", "beforeHeading", "afterHeading", "beforeColumn", "afterColumn", "rows"}
ROW = {"page", "table", "row", "label", "action", "before", "after"}
OLD = {"原文", "原稿", "原规定", "原条款", "原内容", "修订前", "修订前内容", "修改前", "《融资融券业务合同》修订前"}
NEW = {"修订稿", "现规定", "变更后条款", "修订后", "修订后内容", "修改后", "《融资融券业务合同》修订后"}
EXPLAINED = "margin-amendments/2"
REASONS = "margin-amendments/3"
# The visible cells can span two columns. Use physical start columns and
# one-based sheet numbers, including any preceding non-contract sheets.
REASON_LAYOUTS = {
    ("修订前", "修订后", 5, 6, 7): ("xls", 1),
    ("修订前", "修订后", 3, 4, 5): ("xls", 2),
    ("修订前", "修订后", 5, 7, 9): ("xlsx", 1),
    ("现行条款", "修订后条款", 2, 3, 4): ("xlsx", 1),
}
EXPLANATION = {"noteHeading", "noteColumn"}
MAX_CELLS = 500_000


def require(ok):
    if not ok:
        raise ValueError("合同修订表与原件或定位不符")


def text(value, limit, optional=False):
    require(isinstance(value, str) and len(value) <= limit and value.strip() == value and (optional or value))
    require(not any(unicodedata.category(c) in {"Cc", "Cf", "Cs"} and c != "\n" for c in value))
    return value


def integer(value, lower, upper):
    require(type(value) is int and lower <= value <= upper)
    return value


def reason_layout(data):
    require(text(data["noteHeading"], 80) == "修订依据或原因")
    positions = tuple(integer(data[side + "Column"], 1, 32) for side in ("before", "after", "note"))
    key = (text(data["beforeHeading"], 80), text(data["afterHeading"], 80), *positions)
    require(key in REASON_LAYOUTS)
    return REASON_LAYOUTS[key]


def validate(data, legal, digest, kind):
    """Return a size for the whole-catalog bound. Reject ambiguous or reversed headings."""
    require(kind in {"comparison", "notice"} and isinstance(data, dict))
    explained = data.get("format") == EXPLAINED
    reasons = data.get("format") == REASONS
    require(set(data) == (FIELDS | EXPLANATION if explained or reasons else FIELDS))
    require(explained or reasons or data["format"] == "margin-amendments/1")
    require(data["legal"] == legal and data["digest"] == digest)
    before = "".join(text(data["beforeHeading"], 80).split())
    after = "".join(text(data["afterHeading"], 80).split())
    years = all(re.fullmatch(r"20[0-9]{2}年版", heading) for heading in (before, after))
    if reasons:
        require(kind == "comparison")
        _, sheet = reason_layout(data)
    elif explained:
        # This sheet has no action column. Its explanation is a separate source,
        # never a replacement for an empty old cell or evidence of an addition.
        require(kind == "comparison" and (before, after) == ("原合同条款", "修改后合同条款"))
        require(text(data["noteHeading"], 80) == "修订说明")
        require(integer(data["noteColumn"], 1, 32) not in (data["beforeColumn"], data["afterColumn"]))
    elif years:
        require(before < after)
    else:
        require(before in OLD and (after in NEW or (
            before == "原文" and re.fullmatch(r"20[0-9]{2}年(?:0?[1-9]|1[012])月版", after))))
    limit = 12000 if years else 6000
    require(integer(data["beforeColumn"], 1, 32) != integer(data["afterColumn"], 1, 32))
    rows = data["rows"]
    require(isinstance(rows, list) and 0 < len(rows) <= 300)
    last = (-1, 0, 0)
    total = 0
    fields = ROW | {"note"} if explained or reasons else ROW
    for row in rows:
        require(isinstance(row, dict) and set(row) == fields)
        pos = (integer(row["page"], 0, 1000), integer(row["table"], 1, 100), integer(row["row"], 1, 5000))
        require(pos > last)
        last = pos
        label = text(row["label"], 180, True)
        action = text(row["action"], 40, True)
        old = text(row["before"], limit, True)
        new = text(row["after"], limit, True)
        # An empty cell alone is not evidence of a deletion or addition.
        if reasons:
            require(not action and old != new and pos[:2] == (0, sheet) and pos[2] >= 4)
            total += len(text(row["note"], 2000, optional=True))
        elif explained:
            require(not action and new and old != new and pos[0] == 0 and pos[1] == 1)
            total += len(text(row["note"], 2000))
        elif action in {"新增", "增加"}:
            require(not old and new)
        elif action == "删除":
            require(old and not new)
        else:
            require(action in {"", "修改", "修订", "调整", "变更"} and old and new and old != new)
        total += len(label) + len(action) + len(old) + len(new)
    return total


def check_file(data, media, pages):
    if data["format"] == REASONS:
        expected, sheet = reason_layout(data)
        require(media == expected and all(r["table"] == sheet for r in data["rows"]))
    elif data["format"] == EXPLAINED:
        require(media == "xlsx")
    if media == "pdf":
        require(all(1 <= r["page"] <= pages for r in data["rows"]))
    else:
        require(media in {"docx", "xls", "xlsx"} and pages == 0 and not any(r["page"] for r in data["rows"]))


def public_table(data):
    table = {k: data[k] for k in ("beforeHeading", "afterHeading", "beforeColumn", "afterColumn", "rows")}
    if data["format"] in (EXPLAINED, REASONS):
        table.update(noteHeading=data["noteHeading"], noteColumn=data["noteColumn"])
    if data["format"] == REASONS:
        table["format"] = REASONS
    return table
