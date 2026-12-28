"""多空趋势模块·标的池个股/ETF 日线采集层（新浪源）。

- 东财 push2 接口（stock_zh_a_hist 等）在部分网络下不稳定，严禁使用（同 market_data.py 头部注释）。
- A股：ak.stock_zh_a_daily(symbol="sh688256", adjust="qfq")（前复权，含 open/high/low/close/volume）
- ETF：ak.fund_etf_hist_sina(symbol="sh510880")（不复权，ETF 分红少，影响可忽略）
- 标的池：app/data/companies.json（175 只 = A股 103 + 美股 57 + ETF 15），美股本期不覆盖。
Spike 结论（2026-07-28，服务器 ai-backend 容器验证）：两接口均可用，数据当日更新。
"""
import json
from pathlib import Path

import akshare as ak
import pandas as pd

COMPANIES_JSON = Path(__file__).parent / "data" / "companies.json"


def _warn(name, e):
    print(f"[ticker_data] {name} 获取失败: {str(e)[:150]}")


def to_sina_symbol(ticker: str) -> str:
    """688256.SH → sh688256；159819.SZ → sz159819"""
    code, exch = ticker.split(".")
    return exch.lower() + code


def load_companies(markets=("A股", "ETF")):
    """标的池 [(ticker, name, market), ...]，默认仅 A股+ETF（美股不覆盖）。"""
    with open(COMPANIES_JSON, encoding="utf-8") as f:
        data = json.load(f)
    out = []
    for c in data.get("companies", []):
        if c.get("market") in markets:
            out.append((c["ticker"], c.get("name", ""), c["market"]))
    return out


def fetch_ticker_hist(ticker: str, market: str = "A股"):
    """单标的全历史日线。返回 DataFrame(date 索引): open/high/low/close/volume。失败返回 None。
    A股/ETF 用新浪 A股接口，美服用新浪美股接口（stock_us_daily，2026-07-31 spike 验证）。"""
    try:
        if market == "美股":
            df = ak.stock_us_daily(symbol=ticker, adjust="qfq")
        else:
            sym = to_sina_symbol(ticker)
            if market == "ETF":
                df = ak.fund_etf_hist_sina(symbol=sym)
            else:
                df = ak.stock_zh_a_daily(symbol=sym, adjust="qfq")
        if df is None or df.empty:
            return None
        df = df[["date", "open", "high", "low", "close", "volume"]].copy()
        df["date"] = pd.to_datetime(df["date"]).dt.date
        return df.set_index("date").sort_index()
    except Exception as e:
        _warn(f"标的日线 {ticker}", e)
        return None
