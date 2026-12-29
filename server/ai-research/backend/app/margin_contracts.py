"""融资融券合同索引。已核原件与官网公开池线索分层，不向请求人提供抓取任意网址的入口。"""
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
import hashlib
import json
import logging
from pathlib import Path
import re
import unicodedata
from urllib.parse import parse_qsl, quote, unquote, urlsplit, urlunsplit

from sqlalchemy.exc import SQLAlchemyError

from app import contract_amendments, contract_attachments, contract_conditions, contract_objections, contract_outline, wechat_pool

log = logging.getLogger(__name__)
CN = timezone(timedelta(hours=8))
INDEX = Path(__file__).parent / "data" / "margin-contracts.json"
KINDS = ("contract", "notice", "supplement", "comparison")
FIELDS = {"broker", "title", "url", "source", "kind", "checked", "published", "effective",
          "version", "evidence", "digest", "topics", "related", "amendments", "attachment", "outline", "objection", "conditions", "directory"}
HOST = re.compile(r"(?=.{4,253}$)(?:(?!-)[a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,24}")
NAME = re.compile(r"(?:融资融券|两融|信用交易)(?:业务|交易|服务|客户|投资者|业务客户|业务交易|委托)?(?:补充)?(?:合同|协议)")
AMEND = re.compile(r"修订|修[正改]|发布|调整部分条款|调整|变更|更新|启用|[新换]版|废止|补充|公示|签署|重签|重新签订|替换")
IGNORE = re.compile(r"知识问答|业务讲解|培训|测试题|风险测评|合同法|解读|模[拟版]考试|合同纠纷|债券承销|股票质押式|约定购回|转融通|融资融券合约|合同诈骗|证券出借|客户协议与收费|利率调整公告$")
# Only the released title and URL. Suppression, embargo and the explicit public pool gate apply on every read.
PUBLIC = r"""
SELECT a.title AS title,
       p.url, p.published_at, p.discovered_at
FROM publications p JOIN articles a ON a.id=p.article_id
JOIN sources s ON s.id=a.source_id AND p.source_id=s.id
WHERE s.kind='web_list' AND s.participation_mode='editorial'
  AND p.visibility='public' AND p.eligible AND NOT p.suppress_original
  AND (NOT p.selected OR p.visible_after<=now()) AND p.url ~* '^https?://'
  AND a.title ~ '(融资融券|两融|信用交易).*(合同|协议)'
ORDER BY p.published_at DESC NULLS LAST,p.discovered_at DESC,p.article_id
"""


def classify(title):
    """池内新公告只作线索。不能从个人展期、单笔合约或公告发布日期推断合同换版。"""
    text = re.sub(r"[\s《》〈〉「」【】]", "", unicodedata.normalize("NFKC", title))
    if (not NAME.search(text) or IGNORE.search(text) or
            re.search("合同(?:约定的|项下|即将|到期)|担保品调整|个人账户|单笔展期|开通提醒", text)):
        return None
    if re.search(r"(?:修[订改]|变更|调整|条款|新旧).*对[照比]|对照表", text):
        return "comparison"
    if re.search(r"公告|通知|公示|通告|提示函", text):
        return "notice" if AMEND.search(text) else None
    if "补充协议" in text:
        return "supplement"
    if re.search(r"公告|通知|风险揭示书|解读|教程|解答|如何|指引|展期|操作流程|业务规则|说明书|到期提醒|注意事项", text):
        return None
    return "contract" if re.search(r"(合同|协议)(?:书|文本|范本|样本)?(?:[（(][^()]{1,32}[）)])?(?:[.](?:pdf|docx?))?$", text, re.I) else None


def official_url(value, hosts):
    """Exact registered hosts only. Strip tracking arguments without changing a document identifier."""
    if not isinstance(value, str) or len(value) > 1600 or re.search(r'[\s\\<>"\x00-\x1f\x7f]', value):
        return ""
    try:
        u = urlsplit(value)
        if (u.scheme not in ("http", "https") or u.hostname not in hosts or
                u.netloc.lower() != u.hostname or not u.path.startswith("/") and u.path):
            return ""
        args = []
        raw = [x for x in u.query.split("&") if x]
        for fragment, (k, v) in zip(raw, parse_qsl(u.query, max_num_fields=24, keep_blank_values=True), strict=True):
            if k.lower().startswith("utm_") or k.lower() in ("from", "spm"):
                continue
            if (re.search(r"token|session|^sid$|auth|password|ticket|^key$|redir|callback|return|target|user|login|^url$|^next$", k, re.I)
                    or re.search(r"[:\\\x00-\x1f\x7f]|//", unquote(v))):
                return ""
            args.append(fragment)
        path = unquote(u.path)
        if (re.search(r"[\x00-\x1f\x7f\\]|(?:^|/)\.\.(?:/|$)|(?:^|/)login(?:/|[.])", path, re.I)
                or path.startswith("//")):
            return ""
        # Preserve a public hash routing path, including its record ID. Discard ordinary anchor fragments.
        fragment = u.fragment if u.fragment.startswith(("/", "!/")) else ""
        if fragment and (re.search(r"[:\\\x00-\x1f\x7f]|//|token=|session=|auth=|redirect|login", unquote(fragment), re.I)):
            return ""
        path = quote(u.path or "/", safe="/%&=+$,;:@!'()*")
        return urlunsplit((u.scheme, u.hostname, path, "&".join(args), fragment))
    except (ValueError, UnicodeError):
        return ""


def day(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("合同日期无效")
    return date.fromisoformat(value).isoformat()


def stamp(value):
    if not isinstance(value, datetime):
        return ""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(CN).date().isoformat()


def short(value, limit=200, optional=False):
    if (not isinstance(value, str) or value.strip() != value or not value.isprintable() or
            len(value) > limit or (not optional and not value)):
        raise ValueError("合同索引字段无效")
    return value


def identity(broker, url, number=None):
    # The notice URL is shared, but its numbered attachments are separate records.
    if number is not None:
        url += f"\nattachment:{number}"
    return hashlib.sha256((broker + "\n" + url).encode()).hexdigest()[:20]


def official_domain(h):
    if not isinstance(h, str) or not HOST.fullmatch(h) or h.endswith((".local", ".internal", ".localhost")):
        return False
    root = h.removeprefix("www.")
    # A generic or regional Chinese second-level domain cannot identify an issuer.
    return "." in root and not re.fullmatch(
        r"(?:ac|com|edu|gov|mil|net|org|ah|bj|cq|fj|gd|gs|gx|gz|ha|hb|he|hi|hk|hl|hn|jl|js|jx|ln|"
        r"mo|nm|nx|qh|sc|sd|sh|sn|sx|tj|tw|xj|xz|yn|zj)[.]cn", root)


def under_domain(h, listed):
    # A firm's website may have a separately approved document host. No sibling of a shared subsite.
    root = listed.removeprefix("www.")
    return official_domain(root) and (h == root or h.endswith("." + root))


def qualifications(registry, today):
    if registry is None:
        return {}, None
    if not isinstance(registry, dict) or set(registry) != {"url", "checked", "entries", "other", "review", "total"}:
        raise ValueError("资格名册结构错误")
    if (registry["url"] != "https://jg.sac.net.cn/basicPublicityPub" or
            day(registry["checked"]) > today or not isinstance(registry["entries"], list) or
            any(type(registry[k]) is not int or registry[k] < 0 for k in ("other", "review", "total")) or
            len(registry["entries"]) + registry["other"] + registry["review"] != registry["total"]):
        raise ValueError("资格公示来源、日期或汇总数不一致")
    approved = {}
    legal_keys = set()
    for item in registry["entries"]:
        if (not isinstance(item, dict) or set(item) != {"legal", "business", "domains"} or
                item["business"] != "融资融券" or not isinstance(item["domains"], list) or
                not all(official_domain(h) for h in item["domains"])):
            raise ValueError("缺少明确融资融券资格或公示官网格式不符")
        name = short(item["legal"], 80)
        key = "".join(unicodedata.normalize("NFKC", name).split()).casefold()
        if key in legal_keys or len(set(item["domains"])) != len(item["domains"]):
            raise ValueError("资格名册中机构全称或机构内的公示网址重复")
        legal_keys.add(key)
        approved[name] = item["domains"]
    public = {k: registry[k] for k in ("url", "checked", "total", "review")}
    public["qualified"] = len(approved)
    return approved, public


def directory_dates(pin, record, firm, hosts, today):
    """A dated directory row is an ordering aid, never an inferred release or start date."""
    fields = {"legal", "front", "index", "source", "title", "digest", "listed", "overview", "checked"}
    if (not isinstance(pin, dict) or set(pin) != fields or record["kind"] != "contract" or
            record.get("published") or record.get("effective") or "attachment" in record or
            pin["legal"] != firm["legal"] or pin["front"] != firm["page"] or
            any(pin[k] != record[k] for k in ("digest", "title", "source"))):
        raise ValueError("目录日期缺少对应的主合同、法人或依据")
    paths = [pin["front"], pin["index"], record["source"], record["url"]]
    if (any(not url or official_url(url, hosts) != url for url in paths) or len(set(paths)) != 4 or
            not record["checked"] <= day(pin["checked"]) <= today or
            day(pin["overview"]) > firm["checked"] or day(pin["listed"]) > pin["checked"]):
        raise ValueError("目录日期或链接无法核对")
    return {k: pin[k] for k in ("front", "index", "overview", "listed", "checked")}


def listing(doc, *, include_amendments=False):
    """Reject an unbound host, malformed date, cross-broker attachment or a contradictory duplicate."""
    if (not isinstance(doc, dict) or doc.get("format") != "margin-contracts/1" or
            set(doc) != {"format", "registry", "sources", "records"} or not isinstance(doc["sources"], list)
            or not isinstance(doc["records"], list)):
        raise ValueError("合同索引格式错误")
    today = datetime.now(CN).date().isoformat()
    approved, registry = qualifications(doc["registry"], today)
    sources, owners, records, urls, digests = {}, {}, {}, {}, {}
    pending = {}
    row_count = characters = condition_chars = 0
    used_names = set()
    for source in doc["sources"]:
        if not isinstance(source, dict) or set(source) != {"broker", "legal", "hosts", "page", "section", "checked"}:
            raise ValueError("合同来源字段错误")
        broker = short(source["broker"], 60)
        legal = short(source["legal"], 80)
        hosts = source["hosts"]
        if not approved.get(legal) or legal in used_names or day(source["checked"]) > today:
            raise ValueError("资格和公示官网尚未核实")
        used_names.add(legal)
        if (not isinstance(hosts, list) or not hosts or
                not all(official_domain(h) and any(under_domain(h, d) for d in approved[legal]) for h in hosts) or
                broker in sources or len(set(hosts)) != len(hosts) or any(h in owners for h in hosts)):
            raise ValueError("券商与官网的对应关系不唯一")
        # A shared website does not tell us which legal entity owns a publication.
        if any(under_domain(h, d) for name, sites in approved.items() if name != legal for d in sites for h in hosts):
            raise ValueError("多家公示机构对应同一官网，需复核")
        page = official_url(source["page"], hosts)
        if not page:
            raise ValueError("合同栏目地址无效")
        owners.update(dict.fromkeys(hosts, broker))
        sources[broker] = dict(broker=broker, legal=legal, qualified=registry["checked"], page=page, section=short(source["section"], 90),
                               checked=day(source["checked"]))
    if registry is not None:
        registry["unmatched"] = sorted(approved.keys() - used_names)
    for record in doc["records"]:
        if not isinstance(record, dict) or not FIELDS.issuperset(record):
            raise ValueError("合同记录字段错误")
        broker = short(record["broker"], 60)
        kind = record["kind"]
        title = short(record["title"], 220)
        hosts = {h for h, name in owners.items() if name == broker}
        url = official_url(record["url"], hosts)
        source = official_url(record["source"], hosts)
        checked = day(record["checked"])
        if broker not in sources or not url or not source or kind not in KINDS or checked > sources[broker]["checked"]:
            raise ValueError("材料缺少已核对的所属官网")
        published = day(record["published"]) if record.get("published") else ""
        effective = day(record["effective"]) if record.get("effective") else ""
        evidence = short(record.get("evidence", ""), 260, True)
        if published > checked or (effective and not evidence):
            raise ValueError("日期或生效依据缺失")
        topics = record.get("topics", [])
        related = record.get("related", [])
        if (not isinstance(topics, list) or not isinstance(related, list) or len(topics) > 12 or
                any(not short(topic, 22) for topic in topics) or len(set(topics)) != len(topics)):
            raise ValueError("合同主题字段错误")
        digest = record.get("digest", "")
        if not re.fullmatch("[0-9a-f]{64}", digest):
            raise ValueError("缺少原件校验值")
        # Identical attachments under different addresses are one document for this broker.
        number = None
        if "attachment" in record:
            if record["url"] != url:
                raise ValueError("编号附件需使用规范公告页地址")
            number = contract_attachments.validate(record["attachment"], record, sources[broker]["legal"],
                                                   approved, official_url, under_domain)
        ident = identity(broker, url, number)
        key = broker, digest
        exposed = dict(broker=broker, title=title, kind=kind, url=url, source=source, checked=checked,
                       published=published, effective=effective, version=short(record.get("version", ""), 60, True),
                       evidence=evidence, topics=topics, related=related, verified=True, collected="")
        if "directory" in record:
            exposed["directory"] = directory_dates(record["directory"], record, sources[broker], hosts, today)
        if "conditions" in record:
            condition_chars += contract_conditions.validate(record["conditions"], sources[broker]["legal"], record)
            if condition_chars > 160000:
                raise ValueError("合同条件摘录过多")
            exposed["conditions"] = record["conditions"]
        if "objection" in record:
            contract_objections.validate(record["objection"], sources[broker]["legal"], record)
            exposed["objection"] = record["objection"]
        if "outline" in record:
            contract_outline.validate(record["outline"], sources[broker]["legal"], digest, kind)
            exposed["outline"] = record["outline"]
        if "amendments" in record:
            table = record["amendments"]
            characters += contract_amendments.validate(table, sources[broker]["legal"], digest, kind)
            row_count += len(table["rows"])
            if characters > contract_amendments.MAX_CELLS or row_count > 2000:
                raise ValueError("修订表超出单批核验范围")
            exposed["amendments"] = table
        if number is not None:
            if key in digests or ident in records:
                raise ValueError("附件内容或公告内的编号冲突")
            digests[key] = ident
            pending[ident] = record["attachment"]
            records[ident] = dict(exposed, id=ident, attachmentNumber=number)
            continue
        if key in digests or url in urls:
            if (url in urls and urls[url] != digests.get(key)) or key not in digests:
                raise ValueError("同址材料存在变动，需复核新版")
            if digests[key] in pending:
                raise ValueError("编号附件不能复用为独立链接")
            other = records[digests[key]]
            if any(other.get(k) != exposed.get(k) for k in
                   ("kind", "effective", "version", "published", "topics", "evidence", "amendments", "outline", "objection",
                    "conditions", "directory")):
                raise ValueError("同一材料存在矛盾信息")
            other["related"] = other["related"] + [v for v in related if v not in other["related"]]
            urls[url] = digests[key]
            continue
        if ident in records:
            raise ValueError("材料编号冲突")
        digests[key] = urls[url] = ident
        records[ident] = dict(exposed, id=ident)
    for key, row in records.items():
        linked = []
        for target in row["related"]:
            resolved = official_url(target, owners)
            link = urls.get(resolved)
            if not link or key == link or records[link]["broker"] != row["broker"]:
                raise ValueError("关联原件待核实")
            if link not in linked:
                linked.append(link)
        row["related"] = linked
        if not include_amendments:
            row.pop("amendments", None)
            row.pop("outline", None)
            row.pop("objection", None)
            row.pop("conditions", None)
    contract_attachments.associate(pending, records, urls, digests)
    return tuple(sources.values()), owners, tuple(records.values()), frozenset(urls), registry


@lru_cache(maxsize=1)
def catalog():
    return listing(json.loads(INDEX.read_text(encoding="utf-8")))


def updates(hosts, used, today, stream):
    seen = set(used)
    for item in stream:
        title = " ".join((item.title or "").split())
        if not title or not title.isprintable() or len(title) > 220 or not (kind := classify(title)):
            continue
        url = official_url(item.url, hosts)
        published, collected = stamp(item.published_at), stamp(item.discovered_at)
        if not url or url in seen or max(published, collected) > today:
            continue
        broker = hosts[urlsplit(url).hostname]
        seen.add(url)
        yield dict(broker=broker, kind=kind, title=title, url=url, source="", id=identity(broker, url),
                   published=published, collected=collected, checked="", effective="", version="",
                   evidence="", topics=[], related=[], verified=False)


def index():
    today = datetime.now(CN).date().isoformat()
    sources, hosts, saved, urls, registry = catalog()
    rows = list(saved)
    state = "disabled"
    if hosts and wechat_pool.enabled():
        try:
            more = list(updates(hosts, urls, today, wechat_pool.ledger_rows(PUBLIC)))
            rows.extend(more)
            state = "ok"
        except (ValueError, OSError, SQLAlchemyError) as exc:
            log.warning("合同公告增量暂不可用 (%s)", type(exc).__name__)
            state = "unavailable"
    rows.sort(key=lambda row: (row["published"], row["collected"], row["checked"], row["id"]), reverse=True)
    return dict(asOf=today, updates=state, registry=registry, sources=sources, records=rows)
