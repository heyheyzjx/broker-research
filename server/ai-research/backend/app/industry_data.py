"""行业轮动模块·akshare 采集层（申万一级行业）。
每个数据源一个函数，全部 try/except 隔离：失败返回 None 并 print 警告，不抛出。

已验证接口（akshare 1.18.78，服务器实测）：
- ak.sw_index_first_info() → 31 个申万一级行业，列：行业代码(如 801010.SI)/行业名称/
  成份个数/静态市盈率/TTM(滚动)市盈率/市净率/静态股息率
- ak.index_hist_sw(symbol="801010", period="day") → 单行业全历史日线（约 6400 行），
  列：代码/日期/收盘/开盘/最高/最低/成交量/成交额（成交额按亿元处理，实测与申万官网口径一致）
- 东财 push2 接口（index_zh_a_hist / stock_zh_a_spot_em）在部分网络下不稳定，严禁使用。
"""
import akshare as ak
import pandas as pd


def _warn(name, e):
    print(f"[industry_data] {name} 获取失败: {str(e)[:150]}")


def fetch_industry_list():
    """31 个申万一级行业列表 + 当日估值。
    返回 [(code 去掉 .SI, name, pe_ttm, pb), ...]，失败返回 None。"""
    try:
        df = ak.sw_index_first_info()
        if df is None or df.empty:
            return None
        out = []
        for _, row in df.iterrows():
            code = str(row["行业代码"]).replace(".SI", "").strip()
            name = str(row["行业名称"]).strip()
            pe_ttm = float(row["TTM(滚动)市盈率"]) if pd.notna(row.get("TTM(滚动)市盈率")) else None
            pb = float(row["市净率"]) if pd.notna(row.get("市净率")) else None
            out.append((code, name, pe_ttm, pb))
        return out
    except Exception as e:
        _warn("申万一级行业列表", e)
        return None


def fetch_industry_hist(code):
    """单个申万一级行业全历史日线。code: 801010（不带 .SI）。
    返回 DataFrame(date 索引): open / high / low / close / volume / turnover（成交额单位：亿元）。失败返回 None。"""
    try:
        df = ak.index_hist_sw(symbol=code, period="day")
        if df is None or df.empty:
            return None
        df = df.rename(columns={"日期": "date", "开盘": "open", "最高": "high", "最低": "low",
                                "收盘": "close", "成交量": "volume", "成交额": "turnover"})
        df = df[["date", "open", "high", "low", "close", "volume", "turnover"]].copy()
        df["date"] = pd.to_datetime(df["date"]).dt.date
        return df.set_index("date").sort_index()
    except Exception as e:
        _warn(f"行业日线 {code}", e)
        return None


def fetch_all_histories():
    """拉取全部 31 个行业的全历史日线。每个行业独立 try/except，失败 print 警告并跳过。
    返回 (histories: {code: DataFrame}, meta: {code: {"name","pe_ttm","pb"}})；
    行业列表本身失败时返回 (None, None)。"""
    industries = fetch_industry_list()
    if not industries:
        return None, None
    histories, meta = {}, {}
    for code, name, pe_ttm, pb in industries:
        try:
            df = fetch_industry_hist(code)
            if df is None or df.empty:
                print(f"[industry_data] 行业 {code} {name} 无历史数据，跳过")
                continue
            histories[code] = df
            meta[code] = {"name": name, "pe_ttm": pe_ttm, "pb": pb}
        except Exception as e:
            _warn(f"行业日线 {code} {name}", e)
    print(f"[industry_data] 行业历史拉取完成：{len(histories)}/{len(industries)} 个行业")
    return histories, meta
