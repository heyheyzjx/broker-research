"""多空趋势模块·指标计算层（同花顺 K线「多空趋势」信号点的复现）。

同花顺官方未公布公式，本模块按民间逆向版本实现
（参考：https://blog.csdn.net/yuhk231/article/details/80811398）：

  VAR2 = 100 - 90 * (HHV(HIGH,21) - CLOSE) / (HHV(HIGH,21) - LLV(LOW,21))
  VAR3 = 100 - MA( 100 * (HHV(HIGH,6) - CLOSE) / (HHV(HIGH,6) - LLV(LOW,6)), 34 )
  多点 = VAR2 上穿 MA(VAR3,6)；空点 = VAR2 下穿 MA(VAR3,6)

窗口参数做成模块常量：上线后与同花顺 APP 对拍，若有系统性偏移调参重算。
"""
import numpy as np
import pandas as pd

# 窗口参数（HHV/LLV 长窗, HHV/LLV 短窗, VAR3 均线窗, 信号均线窗）
N_LONG, N_SHORT, M_VAR3, M_SIGNAL = 21, 6, 34, 6


def _f(v, nd=2):
    """NaN → None，其余四舍五入（JSON 安全）"""
    if v is None or pd.isna(v):
        return None
    return round(float(v), nd)


def _pos_in_range(high, low, close, window):
    """收盘价在 window 日高低区间中的位置（0-100），分母为 0 时 NaN。"""
    hhv = high.rolling(window).max()
    llv = low.rolling(window).min()
    pos = (hhv - close) / (hhv - llv)
    return pos.replace([np.inf, -np.inf], np.nan)


def compute_trend_df(hist_df):
    """输入单对象日线 df（date 索引升序，含 high/low/close），向量化算完全历史，
    返回 DataFrame(date 索引)：close / var2 / var3_ma / signal（多/空/None）。
    日更与回补共用这一条代码路径。"""
    out = pd.DataFrame(index=hist_df.index)
    high, low, close = hist_df["high"], hist_df["low"], hist_df["close"]

    var2 = 100 - 90 * _pos_in_range(high, low, close, N_LONG)
    var3 = 100 - (100 * _pos_in_range(high, low, close, N_SHORT)).rolling(M_VAR3).mean()
    var3_ma = var3.rolling(M_SIGNAL).mean()

    cross_up = (var2 > var3_ma) & (var2.shift(1) <= var3_ma.shift(1))
    cross_down = (var2 < var3_ma) & (var2.shift(1) >= var3_ma.shift(1))

    out["close"] = close.apply(_f)
    out["var2"] = var2.apply(_f)
    out["var3_ma"] = var3_ma.apply(_f)
    out["signal"] = np.where(cross_up, "多", np.where(cross_down, "空", None))
    return out
