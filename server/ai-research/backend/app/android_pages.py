"""只解析两个安卓商店的公开详情页。小米取新版特性，应用宝只核对版本，不采集简介。"""
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
import json
import re
from urllib.parse import urlsplit

from app.android_apps import PREFIX, PACKAGE
from app.android_margin import version_text

CN = timezone(timedelta(hours=8))
VERSION = re.compile(r"[vV]?\d+(?:\.\d+){1,6}", re.ASCII)


class Xiaomi(HTMLParser):
    """详细信息为相邻 div。只有新版特性的紧邻段落可提供更新说明。"""
    LABELS = {"版本号", "包名", "开发者", "更新时间"}

    def __init__(self):
        super().__init__()
        self.fields = {}
        self.parents = []
        self.pending = self.reading = None
        self.chunks = []

    def add(self, key, value):
        if key in self.fields:
            raise ValueError("小米字段重复")
        self.fields[key] = value

    def handle_starttag(self, tag, attrs):
        classes = dict(attrs).get("class", "").split()
        if self.pending:
            if tag != "p" or "pslide" not in classes:
                raise ValueError("小米新版特性缺少相邻说明")
            self.pending = None
            self.reading, self.chunks = "p", []
        elif tag == "h3" and "special-h3" in classes:
            self.reading, self.chunks = "h3", []
        elif self.reading and tag == "br":
            self.chunks.append(" ")
        elif self.reading:
            raise ValueError("新版特性标签不完整")
        if tag == "div":
            self.parents.append([[], None])

    def handle_data(self, text):
        if self.pending and text.strip():
            raise ValueError("小米说明位置异常")
        if self.reading:
            self.chunks.append(text)
        if self.parents:
            self.parents[-1][0].append(text)

    def handle_endtag(self, tag):
        if self.pending:
            raise ValueError("小米说明区未完成")
        if tag == self.reading:
            value = " ".join("".join(self.chunks).split())
            if tag == "h3":
                self.pending = value == "新版特性"
            else:
                self.add("新版特性", value)
            self.reading = None
        if tag == "div" and self.parents:
            parts, _ = self.parents.pop()
            if self.parents:
                value = "".join(parts).strip()
                parent = self.parents[-1]
                parent[0].append(value)
                if parent[1]:
                    self.add(parent[1], value)
                    parent[1] = None
                elif value in self.LABELS:
                    parent[1] = value

    def record(self):
        if self.reading or self.pending or not self.LABELS.issubset(self.fields):
            raise ValueError("小米详情不完整")
        r = self.fields
        return r["包名"], r["开发者"], r["版本号"], date.fromisoformat(r["更新时间"]), r.get("新版特性", "")


class Tencent(HTMLParser):
    def __init__(self):
        super().__init__()
        self.reading = False
        self.payload = None

    def handle_starttag(self, tag, attrs):
        if tag == "script" and dict(attrs).get("id") == "__NEXT_DATA__":
            if self.payload is not None:
                raise ValueError("应用宝详情重复")
            self.payload = ""
            self.reading = True

    def handle_endtag(self, tag):
        if tag == "script":
            self.reading = False

    def handle_data(self, text):
        if self.reading:
            self.payload += text

    def record(self, pair):
        if self.reading or not self.payload:
            raise ValueError("应用宝详情不完整")
        cards = json.loads(self.payload)["props"]["pageProps"]["dynamicCardResponse"]["data"]["components"]
        details = [c["data"]["itemData"] for c in cards if c["data"].get("name") == "GameDetail"]
        # 同卡的第二项通常是评论。只接受一个带包名的产品。
        products = [item for card in details for item in card if item.get("pkg_name")]
        if len(details) != 1 or len(products) != 1:
            raise ValueError("应用宝未提供唯一产品")
        row = products[0]
        # 只读应用宝 HTTPS 回包中的历史标识。即使标识是旧版 http 字符串也不访问它。
        ref = row.get("ios_url") or ""
        link = urlsplit(ref)
        if (not ref.isprintable() or ref.strip() != ref or "\\" in ref
                or link.scheme not in ("https", "http") or "//" in link.path
                or any(x in (".", "..") for x in link.path.split("/"))
                or link.netloc not in ("apps.apple.com", "itunes.apple.com")
                or (link.scheme == "http" and link.netloc != "itunes.apple.com")
                or not re.fullmatch(r"/(?:[a-z]{2}/)?app/(?:[^/]+/)?id" + re.escape(pair["track"]) + "/?", link.path)):
            raise ValueError("应用宝与产品目录不符")
        day = datetime.fromtimestamp(int(row["update_time"]), CN).date()
        return row["pkg_name"], row["developer"], row["version_name"], day, ""


def parse_page(raw, store, pair, observed):
    if store not in PREFIX or not pair.get(store):
        raise ValueError("商店未登记")
    if (not isinstance(raw, bytes) or len(raw) > 4 * 1024 * 1024 or pair.get("binding") != "apple_id"
            or not PACKAGE.fullmatch(pair["package"]) or not pair.get("xiaomi") or pair["xiaomi"] != pair.get("tencent")):
        raise ValueError("商店身份不符")
    parser = Xiaomi() if store == "xiaomi" else Tencent()
    parser.feed(raw.decode("utf-8"))
    parser.close()
    pkg, dev, ver, day, notes = parser.record() if store == "xiaomi" else parser.record(pair)
    if pkg != pair["package"] or dev != pair[store]:
        raise ValueError("安卓包名或开发者不符")
    if not VERSION.fullmatch(ver) or len(ver) > 120 or not date(2008, 1, 1) <= day <= observed:
        raise ValueError("安卓版本号或日期异常")
    return {"version": ver, "date": day.isoformat(), "notes": version_text(notes)}
