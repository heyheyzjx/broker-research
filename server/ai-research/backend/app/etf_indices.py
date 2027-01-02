"""Stable index identities, synchronized price windows. No market data redistribution."""
import math
from datetime import date, timedelta
from time import monotonic

import httpx

CSI = "https://www.csindex.com.cn/csindex-home/perf/index-perf"
QQ = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"
SECTORS = dict(zip((str(i).zfill(6) for i in range(928, 938)), (
    "中证能源", "800材料", "800工业", "800可选", "中证消费",
    "中证医药", "中证金融", "中证信息", "800通信", "800公用",
)))


def window(client, code, today, days=None):
    for origin in ("中证指数", "腾讯行情"):
        try:
            if origin == "中证指数":
                start = (today - timedelta(days=125)).strftime("%Y%m%d")
                payload = client.get(f"{CSI}?indexCode={code}&startDate={start}&endDate={today:%Y%m%d}").raise_for_status().json()
                items = payload["data"]
                if not items or not all(r["indexCode"] == code for r in items):
                    continue
                values = [(date.fromisoformat(r["tradeDate"]), float(r["close"])) for r in items]
            else:
                symbol = "sh" + code
                payload = client.get(f"{QQ}?param={symbol},day,,,90,").raise_for_status().json()
                item = payload["data"][symbol]
                if item["qt"][symbol][2] != code:
                    continue
                values = [(date.fromisoformat(r[0]), float(r[2])) for r in item["day"]]
            if len(values) != len(dict(values)):
                continue
            series = sorted(values, reverse=True)[:60]
            if len(series) != 60 or not all(math.isfinite(v) and v > 0 and d <= today for d, v in series):
                continue
            keys = [d for d, _ in series]
            if days is not None and keys != days:
                continue
            if not (0 <= (today - keys[0]).days <= 10 and (today - keys[-1]).days <= 120):
                continue
            return keys, [v for _, v in series], origin
        except (ValueError, KeyError, IndexError, TypeError, OverflowError, httpx.HTTPError):
            continue
    return None


def collect(client, today, deadline):
    base = window(client, "000300", today)
    if not base:
        return None
    days, prices, source = base
    bench = prices[0] / prices[20]
    industries = []
    for code, name in SECTORS.items():
        if monotonic() >= deadline:
            break
        found = window(client, code, today, days)
        if not found:
            continue
        _, closes, provider = found
        industries.append(dict(code=code, name=name, source=provider,
                               excess=round(100 * (closes[0] / closes[20] - bench), 6),
                               trend=round(100 * (closes[0] * 60 / sum(closes) - 1), 6)))
    if not industries:
        return None
    return days[0], dict(trend=round(100 * (prices[0] * 60 / sum(prices) - 1), 6),
                         source=source, industries=industries, expected=len(SECTORS), erp=None)
