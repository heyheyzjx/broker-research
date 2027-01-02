"""Read public raw daily prices and cash distributions, with explicit data limits."""
import json
import re
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from html import unescape

import httpx

SINA = "https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData"
QQ = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"
F10 = "https://fundf10.eastmoney.com/"
FIRST = date(2017, 1, 1)
BAD = (ValueError, KeyError, TypeError, IndexError, OverflowError, InvalidOperation, httpx.HTTPError)


def require(test, message):
    if not test:
        raise ValueError(message)


def read(client, url):
    with client.stream("GET", url) as response:
        response.raise_for_status()
        buf = bytearray()
        for part in response.iter_bytes():
            buf.extend(part)
            require(len(buf) <= 1_500_000, "响应过大")
    return buf.decode("utf-8")


def plain(html):
    return re.sub(r"\s+", "", unescape(re.sub(r"<[^>]*>", "", html)))


def fund_name(page, code):
    info = plain(page)
    match = re.search(r"基金全称([^<>]{2,100}?)基金简称(.{2,64}?)基金代码" + code +
                      r"（主代码）基金类型指数型-股票", info)
    require(match and "交易型开放式" in match[1] and "ETF" in match[2].upper()
            and not re.search(r"联接|跨境|港股|沪港深|恒生|香港|纳斯达克|美股|海外|QDII|标普|日经|港通|H股", match[0], re.I),
            "未核实为境内股票 ETF")
    return match[2]


def rows(html, header, empty):
    tables = [x for x in re.findall(r"<table\b[^>]*>(.*?)</table>", html, re.S | re.I)
              if plain(x).startswith(header)]
    require(len(tables) == 1, "未识别明细表")
    parts = re.findall(r"<tr\b[^>]*>(.*?)</tr>", tables[0], re.S | re.I)
    require(len(parts) >= 2 and plain(parts[0]) == header, "明细表不完整")
    if len(parts) == 2 and plain(parts[1]) == empty:
        return []
    return [[plain(cell) for cell in re.findall(r"<td\b[^>]*>(.*?)</td>", part, re.S | re.I)]
            for part in parts[1:]]


def corporate(page, code):
    # The page banner can say no distribution even when the ledger is populated.
    require(re.search(r"<title>[^<]*\(" + code + r"\)基金分红送配", page), "分红代码不符")
    splits = rows(page, "年份拆分折算日拆分类型拆分折算比例", "暂无拆分信息!")
    cutoff = max((date.fromisoformat(d) for _, d, _, _ in splits), default=date.min)
    events = {}
    for _, record, ex, amount, pay in rows(page, "年份权益登记日除息日每10份分红分红发放日", "暂无分红信息!"):
        match = re.fullmatch(r"每10份派现金(\d+(?:\.\d{1,5})?)元", amount)
        require(match and record not in events, "分配金额或登记日异常")
        cash = Decimal(match[1]) / 10
        require(0 < cash < 10000 and date.fromisoformat(record) < date.fromisoformat(ex)
                <= date.fromisoformat(pay), "派息日期或金额异常")
        events[record] = [record, ex, pay, float(cash)]
    return cutoff, sorted(events.values())


def prices(rows, start, end, benchmark=False):
    data = {}
    for d, op, close, hi, lo, vol in rows:
        day = date.fromisoformat(d)
        if not start <= day <= end:
            continue
        require(d == day.isoformat() and d not in data, "行情日期重复")
        values = [Decimal(str(x)) for x in (op, close, hi, lo)]
        a, b, h, low = values
        require(0 < low <= min(a, b) <= max(a, b) <= h <= 100000, "行情区间不符")
        if not benchmark:
            require(all(x == x.quantize(Decimal(".001")) for x in values), "报价精度异常")
            require(0 < vol <= 10**16, "成交量异常")
        data[d] = [d, *map(float, values), int(vol)]
    require(data, "无行情")
    return [data[k] for k in sorted(data)]


def tencent(client, symbol, start, stop):
    raw = json.loads(read(client, f"{QQ}?param={symbol},day,{start},{stop},640,"))
    if raw["code"] == 0 and raw.get("data") in ({}, []):
        return []
    item = raw["data"][symbol]
    require(item["qt"][symbol][2] == symbol[2:], "备用代码错误")
    return [(*row[:5], Decimal(row[5]) * 100) for row in item.get("day", [])
            if start <= date.fromisoformat(row[0]) <= stop]


def repair_volume(client, symbol, raw, end):
    by_date = {}
    for year in sorted({r["day"][:4] for r in raw if FIRST <= date.fromisoformat(r["day"]) <= end
                        and Decimal(str(r["volume"])) == 0}):
        start = date(int(year), 1, 1)
        rows = tencent(client, symbol, start, min(end, start.replace(month=12, day=31)))
        for d, *values in rows:
            require(d not in by_date, "备用重复日期")
            by_date[d] = values
    for row in raw:
        if row["day"] in by_date and Decimal(str(row["volume"])) == 0:
            values = by_date[row["day"]]
            require([Decimal(str(row[k])) for k in ("open", "close", "high", "low")] ==
                    list(map(Decimal, values[:4])), "价格不符")
            row["volume"] = values[4]
    return bool(by_date)


def quotes(client, symbol, end, benchmark=False, required=None):
    try:
        raw = json.loads(read(client, f"{SINA}?symbol={symbol}&scale=240&ma=no&datalen=5500"))
        fixed = not benchmark and repair_volume(client, symbol, raw, end)
        series = prices(((r["day"], r["open"], r["close"], r["high"], r["low"], Decimal(str(r["volume"])))
                         for r in raw), FIRST, end, benchmark)
        latest = date.fromisoformat(series[-1][0])
        if ((required and series[-1][0] == required) or
                (benchmark and end - latest <= timedelta(days=10) and len(series) >= 2000)):
            return series, "新浪 + 腾讯补量" if fixed else "新浪"
    except BAD:
        pass
    all_rows = []
    for year in range(FIRST.year, end.year + 1, 2):
        start, stop = date(year, 1, 1), min(date(year + 1, 12, 31), end)
        all_rows.extend(tencent(client, symbol, start, stop))
    return prices(all_rows, FIRST, end, benchmark), "腾讯（手换算为份）"


def calendar(client, end):
    data, source = quotes(client, "sh000300", end, True)
    dates = [row[0] for row in data]
    require(len(dates) >= 2000 and end - date.fromisoformat(dates[-1]) <= timedelta(days=10)
            and all(date.fromisoformat(b)-date.fromisoformat(a) <= timedelta(days=15)
                    for a, b in zip(dates, dates[1:])), "基准日历异常")
    return dates, source


def assemble(code, name, days, daily, events, split, source):
    require(daily[-1][0] == days[-1], "日线滞后")
    valid = [r for r in daily if r[0] > split.isoformat()]
    require(valid and {r[0] for r in valid} <= set(days), "日线与基准不符")
    # Never manufacture a suspension. Use the longest complete suffix.
    have = {r[0] for r in valid}
    gap = max((d for d in days if d >= valid[0][0] and d not in have), default="")
    bars = [r for r in valid if r[0] > gap]
    require(len(bars) >= 2, "连续交易日不足")
    active = {row[0]: i for i, row in enumerate(bars)}
    cash = []
    for event in events:
        record, ex, pay, value = event
        if record < bars[0][0] or record > bars[-1][0]:
            continue
        require(record in active and (ex > days[-1] and record == days[-1] or
                                      active.get(ex) == active[record] + 1), "分红与日历不符")
        cash.append(event)
    return dict(code=code, name=name, bars=bars, cash=cash, source=source,
                split=split.isoformat() if split >= FIRST else "", gap=gap)


def load(client, code, days, end):
    name = fund_name(read(client, F10 + f"jbgk_{code}.html"), code)
    split, events = corporate(read(client, F10 + f"fhsp_{code}.html"), code)
    symbol = ("sz" if code.startswith("159") else "sh") + code
    data, source = quotes(client, symbol, min(end, date.fromisoformat(days[-1])), required=days[-1])
    return assemble(code, name, days, data, events, split, source)
