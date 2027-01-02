import { h, btn, icon, opt } from "./elements.js?v=825085204486";
import { sections, researchModes, scenarios, reviewModes } from "./overview.js?v=ddd7fed38eab";

const panelNames = {
  study: researchModes,
  backtest: { ...scenarios, relative: "超额拆解", sessions: "超额拆解 → 开盘前后", rolling: "滚动区间" },
  review: { ...reviewModes, holdings: "持仓路径", outcomes: "判断复核" },
  library: { plans: "" },
};

function normalize(text) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

const topics = [
  // Place the most common paths first. Each row points to a single view and tab.
  ["unfilled", "study", "events", "查看成交去向", "信号触发后为什么没成交？", "不成交 未成交 没买入 买不到 未买入 下单 订单 委托 失败 被拒 停牌 涨停"],
  ["episodes", "study", "cohorts", "首次与连续触发 → 逐段核对成交", "多次触发是几段信号，实际买入几次？", "连续 重复 连发 一直触发 重复计数 信号重复触发"],
  ["impact", "study", "cohorts", "核对窗口重叠", "排除覆盖同一天的窗口，结论会变吗？", "观察期 重复 变号 均值差 同一天"],
  ["ratio", "backtest", "drawdowns", "相对持有回撤", "跑输买入持有后，多久追回差距？", "落后 修复 水下 基准 超额 恢复 反弹 回本"],
  ["cost", "backtest", "sensitivity", "费用压力", "佣金和滑点增加会怎样？", "手续费 成本 摩擦 费用翻倍 最低佣金"],
  ["timing", "backtest", "sensitivity", "决策时点", "把决策时间提前，哪些信号会变？", "晚到 发布 可用时间 前视 未来函数 时点"],
  ["disagreement", "review", "outcomes", "分歧复核", "我和策略意见不同时，后面怎么走？", "看法 判断不一致 判断不同 盲复盘 事后 个人 笔记"],
  ["order", "review", "forecast", "复核盈利排序", "预测概率更高的交易，更常盈利吗？", "auc 打分 排名 区分度 排序 胜率 概率高"],
  ["workshop", "study", "workshop", "", "如何拆开检验指标，再组合回测？", "指标库 独立信号 信号模块 低频 ETF 条件组合"],
  ["editor", "study", "editor", "", "怎么把交易想法写成规则？", "条件 公式 参数 指标 模板 五层"],
  ["events", "study", "events", "", "信号出现后价格怎么走？", "上涨 胜率 触发后收益 观察期"],
  ["touch", "study", "events", "查看触线顺序", "上涨和下跌，先碰到哪条线？", "先后 上界 下界 止盈 止损 路径"],
  ["cohorts", "study", "cohorts", "", "有信号与没有信号时相差多少？", "对照组 年度 均值 胜率"],
  ["runs", "study", "cohorts", "首次与连续触发", "第一次出现和连续出现有区别吗？", "重复 连发 首次 重复计数 信号重复触发"],
  ["balance", "study", "cohorts", "同期对照", "只在同一个月或季度内比较，差距还在吗？", "时间分布 同期 同年 样本不均 月份"],
  ["levels", "study", "levels", "", "指标处在高位和低位时有何不同？", "分位数 分组 区间 强弱"],
  ["scan", "study", "scan", "", "换一只标的，信号还成立吗？", "跨品种 多标的 相关 同步 不同标的 ETF 两只 分歧日对照 同区间 配对 达标侧 仅一侧达标 同日达标"],
  ["summary", "backtest", "overview", "", "策略总体表现如何？", "统计 总收益 净值曲线 胜率"],
  ["relative", "backtest", "relative", "", "哪些交易日贡献了超额收益？", "对比 买入持有 基准 跑赢 跑输"],
  ["overnight", "backtest", "sessions", "", "收益来自隔夜还是盘中？", "开盘 收盘 跳空 盘前 日内 超额"],
  ["account", "backtest", "drawdowns", "账户回撤", "账户最大回撤在哪段时间？", "亏损 谷底 恢复 新高"],
  ["compare", "backtest", "compare", "", "几种方案如何公平比较？", "模板 对比 策略对比"],
  ["capital", "backtest", "sensitivity", "本金对照", "资金少时，整手约束会影响成交吗？", "不同资金 不够一手 最低佣金 初始金额 买不起"],
  ["phase", "backtest", "sensitivity", "复核起点", "复核日错开几天，结果是否稳定？", "错位 相位 换起点 间隔"],
  ["parameters", "backtest", "sensitivity", "参数", "改持有天数后结果怎样？", "敏感度 调参 稳定性"],
  ["revisions", "backtest", "sensitivity", "首版对照", "后来的数据修订改变了什么？", "版本 订正 首次发布 修正 未来函数"],
  ["ablation", "backtest", "ablation", "", "去掉一项条件，策略结果怎么变？", "停用 消融 单项 逐项"],
  ["segments", "backtest", "segments", "", "不同年份的表现一致吗？", "分年 独立开账 切分 持仓 带入"],
  ["rolling", "backtest", "rolling", "", "滚动看不同区间，哪一段最差？", "窗口 起点 最好 分段"],
  ["walk", "backtest", "walk", "", "训练后在样本外还能保持吗？", "走步 核对固定规则 过拟合 前推检验 测试集"],
  ["freeze", "backtest", "freeze", "", "怎么用后续新数据检验原方案？", "样本外 追加 更新 锁定"],
  ["orders", "review", "orders", "", "怎样查每笔委托的状态？", "未成交 拒单 成交记录 买入 卖出"],
  ["holdings", "review", "holdings", "", "持仓期间经历了多大浮亏？", "最大浮盈 回吐 价格路径"],
  ["trades", "review", "trades", "", "如何查看每笔交易并开始盲复盘？", "写笔记 隐藏未来 交易记录"],
  ["sessions", "review", "sessions", "", "每天的信号和仓位如何变化？", "每日 逐日明细 交易日 账本"],
  ["dividends", "review", "dividends", "", "分红是怎么入账的？", "除息 派息 到账 现金"],
  ["attribution", "review", "attribution", "", "哪些交易贡献了大部分盈亏？", "集中度 离群 极端值 退出原因"],
  ["history", "review", "outcomes", "判断表现", "我写下的判断后来兑现了吗？", "盲复盘 笔记 个人 看多 看空"],
  ["vs", "review", "outcomes", "对照策略", "我的判断和策略信号如何对照？", "笔记 个人 盲复盘 对比"],
  ["forecast", "review", "forecast", "", "估计的盈利概率有多准？", "预测误差 校准 可靠 Brier 评分"],
  ["library", "library", "plans", "", "到哪里找已保存的研究方案？", "收藏 本机 查看历史 模板"],
].map(([key, view, tab, next, title, aliases]) => {
  const path = [sections[view], panelNames[view][tab], next].filter(Boolean).join(" → ");
  const words = [title, path, ...aliases.split(" ")].map(normalize);
  return { key, view, tab, title, path, words };
});

export function findTools(text, scope = "") {
  const words = text.trim().slice(0, 100).split(/\s+/u).map(normalize).filter(Boolean);
  function search(parts) {
    return topics.filter(({ view, words: keys }) =>
      (!scope || view === scope) && parts.every((term) => keys.some((w) => w.includes(term))));
  }
  const direct = search(words);
  if (direct.length) return direct;
  // Keep negatives like 未成交 together. Only relax a query when nothing matched the literal wording.
  const short = words.flatMap((term) => term
    .replace(/没有成交|没成交/g, "未成交")
    .split(/为什么|为何|怎么|如何|多久才能|多久能|多久|是不是|是否|可以|能否|[吗呢了]/u))
    .filter(Boolean);
  return short.length ? search(short) : [];
}

// Navigation is resolved only against the local catalog. No action names or URLs from search text.
export const question = (key) => topics.find((q) => q.key === key);

export function guidePane(dirty) {
  return (
    '<section class="tool-guide" aria-label="按问题找工具"><div class="tool-intro">' +
    '<span>' + (dirty ? "保留未运行的修改，结果仍来自上次回测。" : "打开上次回测的对应页面，沿用当前参数。") + '</span>' +
    btn("guide-methods", "研究方法与口径", { cls: "text", after: "next" }) + "</div>" +
    '<div class="tool-fields"><input type="search" data-guide-query maxlength="100" autocomplete="off" ' +
    'placeholder="试试“未成交”或“回撤”" aria-label="搜索问题或工具，可用空格分词">' +
    '<select aria-label="研究模块" data-guide-scope>' + opt({ "": "全部模块", ...sections }, "") +
    '</select></div><div class="tool-count" role="status"></div><div class="tool-list"></div></section>'
  );
}

export function showTools(dialog, expand = false) {
  const query = dialog.querySelector("[data-guide-query]");
  const scope = dialog.querySelector("[data-guide-scope]").value;
  const hits = findTools(query.value, scope);
  const first = !(expand || query.value.trim() || scope);
  const items = first ? hits.slice(0, 8) : hits;
  dialog.querySelector(".tool-count").textContent = first
    ? "常用问题 · 输入关键词可检索全部 " + hits.length + " 项"
    : hits.length ? "找到 " + hits.length + " 项" : "没有匹配的问题。可换一个关键词，或试试用空格分开。";
  const cards = items.map(({ key, title, path }) =>
    '<button type="button" class="tool-route" data-act="guide-go" data-arg="' + h(key) + '">' +
    '<strong>' + h(title) + '</strong><span>' + h(path) + '</span>' + icon("next", 16) + '</button>').join("");
  dialog.querySelector(".tool-list").innerHTML = cards +
    (first ? btn("guide-all", "查看全部 " + hits.length + " 项", { cls: "text" }) :
      hits.length === 0 ? btn("guide-reset", "清空条件", { cls: "text" }) : "");
}

// Run only after openTab has successfully prepared any report. Keep inputs, rule drafts and journal intact.
export function focusTool(s, key) {
  if (s.tab === "events") {
    s.eventExec = key === "unfilled";
    s.eventTouch = key === "touch";
  } else if (s.tab === "cohorts") {
    s.balance = s.runs = s.impact = null;
    if (key === "runs" || key === "episodes") s.runs = { kind: "all" };
    if (key === "episodes") s.runs.episodes = { filter: "all", selected: "", returnPage: 0 };
    if (key === "impact") s.impact = { filter: "all", selected: "", back: 0, parent: 0 };
    if (key === "balance") s.balance = { grain: "quarter", minimum: 1, weighting: "equal", selected: "" };
  } else if (s.tab === "drawdowns") {
    s.riskMode = key;
  } else if (s.tab === "sensitivity" && s.sensitivity.kind !== key) {
    s.sensitivity.kind = key;
    s.experiment = null;
  } else if (s.tab === "outcomes") {
    s.outcomes.view = key === "vs" ? "compare" : key;
  } else if (s.tab === "forecast" && key === "order") {
    s.forecastRank = { scope: "all", focus: "", page: 0, parent: 0 };
  }
}
