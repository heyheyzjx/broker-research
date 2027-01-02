import { csv } from "../engine/csv.js?v=41569def0cba";
import { h, pct, money, ci, paint, btn, note, flex, table, details } from "./elements.js?v=825085204486";

const showRate = value => pct(value, 1, false);
const termLabel = t => t.feeBps + " 基点 · " + t.minimum + " 元 · " + t.slipTicks + " 档";

// One table for both layouts. The narrow view repeats the column name
// next to its value without duplicating the actual accessible heading.
export function trialTable(headers, rows, title, marked = 0) {
  const labeled = rows.map(([first, ...cells]) => [
    first,
    ...cells.map((value, i) =>
      '<span class="trial-label" aria-hidden="true" data-label="' + h(headers[i + 1]) + '"></span><span>' + value + "</span>"),
  ]);
  return table(headers, labeled, title, "etf-trials", marked);
}

export function costView(report, badge, why) {
  if (!report) return flex(btn("etf-costs", "检验低频交易成本")) +
    note("保持入场条件不动。每组重新计算原策略的扣费后样本，再独立撮合筛选账户。");
  const trials = report.rows.filter(r => !r.skipped && !r.same);
  const shifted = trials.filter(r => r.changed).length;
  const positions = trials.filter(r => r.position).length;
  const notes = report.rows.filter(r => r.skipped || r.same).map(r =>
    note(h(r.title) + "（" + h(termLabel(r.terms)) + "）" +
        (r.skipped ? "未计算，" + h(r.skipped) : "与「" + h(r.same) + "」相同，合并显示。")));
  const explanation = d => (why(d) || "放行") + "（原策略 " + d.n + " 笔中盈利 " + d.wins + " 笔）";
  return details(
    "交易成本 · " + (trials.length - 1) + " 组不同假设，" + shifted + " 组改变放行判断，" + positions + " 组改变持仓份额",
    note("各行依次列出单边佣金、最低佣金和单边滑点。两组只加滑点，倍数档同时调整三项，按交易单位取整。") +
    trialTable(
      ["假设", "首次放行分歧", "首次份额不同", "开仓 / 平仓", "胜率与 95% 区间", "累计收益 / 回撤", "期末权益差"],
      trials.map((r, i) => [
        h(r.title) + "<small>" + h(termLabel(r.terms)) + "</small>",
        i ? h(r.first?.date || (r.common ? "无分歧" : "无共同判断日")) +
          "<small>共同判断 " + r.common + " 次</small>" : "参照",
        i ? h(r.position?.date || "无差别") : "参照",
        r.entries + " / " + r.closed + "<small>" + badge(r.status) + "</small>",
        r.closed ? showRate(r.winRate) + "<small>" + ci(r.interval) + "</small>" : "暂无平仓",
        paint(r.returnPct) + "<small>" + showRate(r.drawdown) + "</small>",
        i ? paint(r.delta, money(r.delta / 100)) : "参照",
      ]),
      "低频筛选账户在不同交易成本下的结果",
    ) +
    trials.filter(r => r.first).map(r => note(h(r.title + " · " + r.first.date + "，当前设置" +
      explanation(r.first.base) + "，本组" + explanation(r.first.trial) + "。"))).join("") +
    notes.join("") +
    note("放行只比较两边都评估了入场的收盘日。次日未必成交，费用还会改变可买份额。期末权益差为本组减当前，含未平仓浮盈亏。无平仓无法评价胜率，同段历史不能证明未来表现。") +
    btn("etf-export", "导出成本对照", { arg: "costs", icon: "down" }),
    true, "etf-costs",
  );
}

export function costCSV(report, headers, first, states, why) {
  const decision = d => d && (why(d) || "放行");
  return csv(
    [...headers, "费用假设", "单边佣金(基点)", "最低佣金(元)", "单边滑点(档)", "同参数首档", "未计算原因",
      "共同判断次数", "放行分歧次数", "首次放行分歧", "当日当前设置", "当日该组", "首次份额不同",
      "当日当前份额", "当日该组份额", "份额不同天数", "入场判断次数", "放行次数", "截止日状态",
      "开仓次数", "平仓笔数", "盈利笔数", "扣费后胜率%", "95%下限%", "95%上限%", "累计收益%", "最大回撤%",
      "已实现盈亏(元)", "未平仓盈亏(元)", "佣金与滑点(元)", "期末权益(元)", "期末权益差(元)"],
    report.rows.map(r => [
      ...first, r.title, r.terms.feeBps, r.terms.minimum, r.terms.slipTicks, r.same, r.skipped,
      r.common, r.changed, r.first?.date, decision(r.first?.base), decision(r.first?.trial),
      r.position?.date, r.position?.base, r.position?.trial, r.different, r.tested, r.passed, states[r.status],
      r.entries, r.closed, r.wins, r.winRate, r.interval?.[0], r.interval?.[1], r.returnPct, r.drawdown,
      r.realized, r.floating, r.cost, r.equity, r.skipped ? null : r.delta / 100,
    ]),
  );
}

const accounts = [["filtered", "筛选后"], ["base", "原策略"]];
const amount = x => paint(x, money(x));
const winning = r => r.n ? r.wins + " / " + r.n + " · " + showRate(r.winRate) : "暂无平仓";

export function yearView(report) {
  if (!report) return flex(btn("etf-years", "逐年复核胜率和盈亏")) +
    note("跨年连续记账。检查筛选后的盈利是否集中在一个平仓年。");
  const { rows, removed } = report;
  const active = rows.filter(y => y.filtered.n);
  const positive = active.filter(y => y.filtered.realized > 0).length;
  const remaining = removed?.filtered;
  const warning = remaining?.n && remaining.realized <= 0 &&
    active.reduce((sum, y) => sum + Math.round(y.filtered.realized * 100), 0) > 0
      ? " · 剔除后其余平仓不再盈利" : "";
  const summary = removed
    ? note("去掉 " + removed.year + " 年平仓后，" + accounts.map(([key, label]) => {
        const r = removed[key];
        return label + (r.n
          ? "的盈利笔数 / 平仓笔数为 " + winning(r) + "（95% 区间 " + ci(r.interval) + "），净盈亏 " + money(r.realized)
          : "没有其他平仓，无法判断是否稳定");
      }).join("。") + "。")
    : note(active.length ? "筛选后没有已实现净盈利为正的年份，不做剔除。" : "筛选后还没有平仓，无法评价胜率。");
  return details(
    "逐年复核 · 筛选后 " + active.length + " 年有平仓，其中 " + positive + " 年已实现盈利" + warning,
    summary +
    note("按筛选后已实现净盈利最高的一年，同步剔除两边该年全部平仓，并列取最早。只复核剩余样本，不删行情、不重跑信号。区间为历史胜率的 Wilson 估计，不能保证未来胜率。") +
    trialTable(
      ["年度与账户", "开仓 / 平仓", "盈利 / 平仓与胜率", "已实现净盈亏", "权益增减", "区间收益 / 回撤", "持仓份额"],
      rows.flatMap(y => accounts.map(([key, label]) => {
        const r = y[key];
        return [
          h(y.year) + " · " + label + "<small>" + h(y.from.slice(5) + " 至 " + y.until.slice(5)) + "</small>",
          r.entries + " / " + r.n + (r.crossed ? "<small>含跨年平仓 " + r.crossed + " 笔</small>" : ""),
          winning(r) + (r.n ? "<small>95% · " + ci(r.interval) + "</small>" : ""),
          amount(r.realized) + (removed?.year === y.year ? "<small>剔除对照年</small>" : ""),
          amount(r.pnl) + "<small>浮盈亏变动 " + amount(r.floatingChange) + "</small>",
          paint(r.net) + "<small>" + showRate(r.drawdown) + "</small>",
          r.startQty + " → " + r.qty,
        ];
      })),
      "每年实际覆盖区间的原策略与低频账户",
      -1,
    ) +
    note("首尾年可能不完整。期初承接上个收盘的权益与持仓，区间回撤从期初重新计峰值。开仓和平仓按实际成交日，整笔盈亏归平仓年。权益增减含浮盈亏变动，已扣成本，收益不年化。") +
    btn("etf-export", "导出年度复核", { arg: "years", icon: "down" }),
    true, "etf-years",
  );
}

export function yearCSV({ rows, removed }, headers, first) {
  const lines = (y, rest) => accounts.map(([key, label]) => {
    const r = y[key];
    return [
      ...first, rest ? "剔除后平仓" : "年度", label, rest ? null : y.year, removed?.year, y.from, y.until, y.sessions,
      r.opening, r.closing, r.startQty, r.qty, r.entries, r.n, r.crossed, r.wins, r.losses, r.flat,
      r.winRate, r.interval?.[0], r.interval?.[1], r.realized, r.floatingChange, r.pnl, r.net, r.drawdown, r.cost,
    ];
  });
  return csv(
    [...headers, "统计范围", "账户", "年度", "剔除对照年", "当年首日", "当年末日", "交易日数",
      "期初权益(元)", "期末权益(元)", "期初份额", "期末份额", "开仓次数", "平仓笔数", "其中跨年平仓",
      "盈利笔数", "亏损笔数", "持平笔数", "扣费后胜率%", "95%下限%", "95%上限%", "已实现净盈亏(元)",
      "浮盈亏变动(元)", "权益增减(元)", "区间收益%", "区间最大回撤%", "佣金与滑点(元)"],
    [...rows.flatMap(y => lines(y, false)), ...(removed ? lines(removed, true) : [])],
  );
}
