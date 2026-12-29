"""Evidence for numbered files published inside a broker's own announcement.

The official link remains the reviewed notice URL. This importer never downloads a
file or adds its storage host to the issuer's website list.
"""
from collections import Counter, defaultdict
from html.parser import HTMLParser
import re
import unicodedata
from urllib.parse import urlsplit

FIELDS = {"number", "label", "legal", "noticeDigest", "fileDigest", "href", "storageLegal"}
TYPES = {"comparison": ("pdf", "xlsx", "xls", "docx", "doc"), "contract": ("pdf", "docx", "doc"),
         "supplement": ("pdf", "docx", "doc")}
NUMBER = re.compile(r"附件([1-9][0-9]?)[、.:： ]")


def require(condition):
    if not condition:
        raise ValueError("公告与编号附件的核对依据不完整")


def validate(pin, record, legal, approved, official_url, under_domain):
    require(isinstance(pin, dict) and pin.keys() == FIELDS)
    number, label = pin["number"], pin["label"]
    require(type(number) is int and 1 <= number <= 99 and record["kind"] in TYPES)
    require(isinstance(label, str) and len(label) <= 240 and label == label.strip() and
            not re.search(r"[\x00-\x1f\x7f<>]", label))
    number_match = NUMBER.match(label)
    require(number_match and int(number_match[1]) == number)
    require(pin["legal"] == legal and pin["fileDigest"] == record["digest"] and
            isinstance(pin["noticeDigest"], str) and re.fullmatch("[0-9a-f]{64}", pin["noticeDigest"]))
    href = pin["href"]
    require(isinstance(href, str) and len(href) <= 1600)
    require(re.fullmatch(r"https://[a-z0-9.-]+/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+[.][A-Za-z0-9]+", href))
    u = urlsplit(href)
    ext = u.path.rsplit(".", 1)[-1].lower()
    require(ext in TYPES[record["kind"]] and label.lower().endswith("." + ext) and u.hostname and
            official_url(href, {u.hostname}) == href)
    # A storage domain must have one independently verified owner. It grants no
    # qualification, publication right or network access to either party.
    owners = [firm for firm, domains in approved.items() if any(under_domain(u.hostname, d) for d in domains)]
    require(owners == [pin["storageLegal"]])
    require(record["source"] == record["url"] and record["url"].startswith("https://") and
            not record.get("related") and record.get("version") and record.get("published"))
    return number


def associate(pending, records, urls, digests):
    """Require a unique notice and bind only files of its same reviewed revision."""
    groups = defaultdict(list)
    paths = set()
    for ident, pin in pending.items():
        doc = records[ident]
        parent = urls.get(doc["url"])
        require(parent and parent == digests.get((doc["broker"], pin["noticeDigest"])))
        notice = records[parent]
        require(notice["title"].startswith(pin["legal"]) and "融资融券" in notice["title"])
        require(notice["kind"] == "notice" and all(notice[k] == doc[k] for k in
                ("broker", "url", "version", "published", "checked")))
        require(pin["href"] not in paths and pin["href"] not in urls)
        paths.add(pin["href"])
        groups[parent].append(ident)
    for parent, children in groups.items():
        children.sort(key=lambda k: pending[k]["number"])
        family = [parent, *children]
        for key in family:
            records[key]["related"].extend(k for k in family if k != key)


NONCONTENT = {"head", "script", "style", "template", "noscript", "textarea", "iframe"}
VOID = set("area base br col embed hr img input link meta param source track wbr".split())


def hidden(attrs):
    for key, value in attrs:
        value = (value or "").strip().lower()
        if key in {"hidden", "inert"} or (key == "aria-hidden" and value == "true"):
            return True
        if key == "style" and re.search(r"(?:display:none|visibility:(?:hidden|collapse))", "".join(value.split())):
            return True
    return False


class Notice(HTMLParser):
    """Check plain anchors in a reviewed snapshot. No script execution, CSS engine or network access."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.text = []
        self.anchor = None
        self.ignored = []
        self.links = Counter()
        self.labels = Counter()
        self.addresses = Counter()

    def handle_starttag(self, tag, attrs):
        if self.anchor is not None:
            self.plain = False
        if self.ignored or tag in NONCONTENT or hidden(attrs):
            if tag not in VOID and (not self.ignored or self.ignored[-1] == tag):
                self.ignored.append(tag)
            return
        if tag == "a":
            require(self.anchor is None)
            hrefs = [val for key, val in attrs if key == "href"]
            self.plain = len(hrefs) == 1 and bool(hrefs[0])
            self.anchor = (hrefs[0] if self.plain else None, [])
            for addr in hrefs:
                self.addresses[addr] += 1

    def handle_endtag(self, tag):
        if self.ignored:
            if tag == self.ignored[-1]:
                self.ignored.pop()
            return
        if tag == "a" and self.anchor is not None:
            href, text = self.anchor
            label = "".join(text).strip()
            if self.plain:
                self.links[href, label] += 1
            # Reject competing numbers even if they use a different digit width
            # or markup. Only the literal unambiguous label is positive proof.
            normal = unicodedata.normalize("NFKC", label)
            match = re.match(r"附\s*件\s*0*([1-9][0-9]?)(?![0-9])", normal)
            if match:
                self.labels[int(match[1])] += 1
            self.anchor = None

    def handle_data(self, data):
        if not self.ignored:
            self.text.append(data)
            if self.anchor is not None:
                self.anchor[1].append(data)


def verify_html(pins, raw, files, owners):
    require(len(raw) <= 4 << 20)
    doc = Notice()
    doc.feed(raw.decode("utf-8-sig"))
    doc.close()
    header = {r["legal"]: r for _, r in owners}
    parts = [t.strip() for t in doc.text]
    for pin in pins:
        href = pin["href"]
        require(doc.addresses[href] == doc.links[href, pin["label"]] == doc.labels[pin["number"]] == 1)
        notice = header[pin["legal"]]
        require(notice["title"] in parts and any(t.split()[:1] == [notice["published"]] for t in parts))
        require(files[pin["noticeDigest"]]["media"] == "html" and
                files[pin["fileDigest"]]["media"] == urlsplit(href).path.rsplit(".", 1)[-1].lower())
