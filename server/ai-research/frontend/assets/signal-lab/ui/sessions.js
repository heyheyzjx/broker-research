import { check, own, asMoney } from "../engine/common.js?v=028d5d23d73b";
import { sessionTotals } from "../engine/sessions.js?v=4a0d4bae4d7d";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import {
  btn,
  details,
  empty,
  flex,
  heading,
  jump,
  note,
  num,
  paint,
  panel,
  plus,
  select,
  label,
  slice,
  table,
  pager,
  compact,
} from "./elements.js?v=825085204486";

const fields = {
  overnight: "隔夜价差",
  intraday: "盘中价差",
  bridge: "跨缺口价差",
  income: "除息确认",
  fee: "佣金影响",
  slip: "滑点影响",
  net: "净盈亏",
};
const keys = Object.keys(fields);
const accounts = { account: "策略", base: "买入持有", gap: "策略减持有" };
const order = {
  last: "最近日期",
  overnight: "隔夜拖累优先",
  intraday: "盘中拖累优先",
  gain: "净贡献最大",
  loss: "净拖累最大",
};
const scopes = {
  all: "全部交易日",
  reverse: "策略隔夜与盘中反向",
  income: "任一账户除息",
  gap: "缺行情或停牌相关",
  trade: "策略买卖成交",
};
const qualities = { regular: "连续报价", missing: "当日报价不全", suspended: "当日有停牌记录", resumed: "前收有缺口" };
const actions = { buy: "开盘买入", sell: "开盘卖出", hold: "持有", flat: "空仓" };
const signed = (n) => paint(n, plus(n) + num(asMoney(n)));
const money = (n) => (n == null ? "" : asMoney(n));

function selectRows(s) {
  check(!s.blind && s.view === "backtest" && s.tab === "sessions", "请先打开开盘前后");
  check(s.sessionReport && s.sessionReport.runId === s.result.stamp.runId, "请重新打开当前方案");
  const { rows } = s.sessionReport;
  const { account, sort, year, scope } = s.sessions;
  const years = Object.fromEntries([...new Set(rows.map((r) => r.year))].map((y) => [y, y + " 年"]));
  check(
    own(accounts, account) && own(order, sort) && own(scopes, scope) && (year === "all" || own(years, year)),
    "请核对筛选条件",
  );
  const chosen = rows.filter((row) => {
    if (year !== "all" && row.year !== year) return false;
    switch (scope) {
      case "reverse":
        return row.account.overnight * row.account.intraday < 0;
      case "income":
        return row.account.income || row.base.income;
      case "gap":
        return row.quality !== "regular";
      case "trade":
        return ["buy", "sell"].includes(row.account.action);
      default:
        return true;
    }
  });
  chosen.sort((a, b) => {
    const x = a[account],
      y = b[account];
    const d =
      sort === "last" ? 0 : sort === "gain" ? y.net - x.net : sort === "loss" ? x.net - y.net : x[sort] - y[sort];
    return d || b.date.localeCompare(a.date);
  });
  return { rows: chosen, years, total: sessionTotals(chosen), account, scope, sort, year };
}

export function sessionCSV(s, kind) {
  check(!s.dirty, "请先运行修改后的方案");
  const { rows, total, account, scope, sort, year } = selectRows(s);
  check(rows.length && ["summary", "days"].includes(kind), "没有可导出的时段");
  const { code, from, to, stamp, request } = s.result;
  const prefix = [
    stamp.runId,
    stamp.simulated ? "模拟" : "导入",
    code,
    from,
    to,
    request.settings.capital,
    year === "all" ? "全部" : year,
    scopes[scope],
    accounts[account],
    order[sort],
    total.n,
  ];
  const header = [
    "研究编号",
    "数据",
    "标的",
    "研究起点",
    "研究截止",
    "本金",
    "年份",
    "范围",
    "排序账户",
    "排序",
    "交易日数",
    "口径",
    ...Object.values(fields).map((x) => x + "(元)"),
  ];
  const values = (r, k) => [...prefix, accounts[k], ...keys.map((label) => money(r[k][label]))];
  if (kind === "summary")
    return csv(
      [...header, "缺口相关日数", "策略隔夜与盘中反向日数"],
      Object.keys(accounts).map((k) => [...values(total, k), total.gaps, total.splitDays]),
    );
  return csv(
    [
      ...header,
      "前交易日",
      "当日",
      "行情",
      "前估值",
      "开盘价记录",
      "收盘估值",
      "动作",
      "昨仓",
      "今仓",
      "前市值(元)",
      "开盘前持仓按开盘计(元)",
      "开盘后持仓按开盘计(元)",
      "收盘市值(元)",
      "分红到账(元，仅列示)",
    ],
    rows.flatMap((r) =>
      Object.keys(accounts).map((k) => {
        const a = r[k];
        return [
          ...values(r, k),
          r.previous,
          r.date,
          qualities[r.quality],
          r.priorMark,
          r.open,
          r.mark,
          actions[a.action],
          a.prior,
          a.qty,
          money(a.previousMarket),
          money(a.before),
          money(a.after),
          money(a.market),
          money(a.paid),
        ];
      }),
    ),
  );
}

export function sessionView(s) {
  const { rows, total: t, years, scope, year, sort, account } = selectRows(s);
  const title = heading(
    "开盘前后",
    btn("test-tab", "返回超额拆解", { arg: "relative", cls: "text" }),
    "隔夜看前收持仓，盘中看开盘成交后的持仓。以元列示，按分对账。",
  );
  const inputs = flex(
    label("交易年份", select("sessions~year", { all: "全部年份", ...years }, year, "交易年份")) +
      label("明细范围", select("sessions~scope", scopes, scope, "明细范围")) +
      label("明细口径", select("sessions~account", accounts, account, "明细口径")) +
      label("排列方式", select("sessions~sort", order, sort, "排列方式")),
    "session-controls",
  );
  const controls = panel(
    title +
      inputs +
      note("年份和范围同时筛选汇总及明细。各日按实际持仓核算，不重置资金。改变明细口径只影响展示和排序。"),
  );
  if (!t.n) return controls + panel(empty("没有匹配的交易日", "至少需要两个交易日。可换年份或查看全部交易日。"));
  const button = (arg, text) => btn("session-csv", text, { arg, icon: "download", disabled: s.dirty });
  const results = panel(
    heading(
      "所选 " + num(t.n, 0) + " 个交易日",
      button("summary", "导出汇总"),
      "策略隔夜与盘中盈亏反向 " + t.splitDays + " 日，缺行情或停牌相关 " + t.gaps + " 日。",
    ) +
      table(
        ["盈亏来源", ...Object.values(accounts)],
        keys.map((k) => [fields[k], ...Object.keys(accounts).map((id) => signed(t[id][k]))]),
        "开盘前后盈亏核对",
        "session-totals",
      ) +
      note("前两列费用以负数计入，最后一列为策略减买入持有。基准多付的费用，在差额列是正贡献。") +
      details(
        "如何处理开盘价、行情缺口和分红",
        "<p>用撮合当时记录的开盘价和收盘估值。买入不追溯隔夜涨跌，卖出不再计当日盘中涨跌，受阻时继续按原份额计。费用、滑点与价格变动分开。</p>" +
          "<p>首版或收盘时有停牌记录，或开收盘资料不全，价格变动单列为跨缺口价差。上一日缺少连续报价，本日仅把开盘前的变动列为跨缺口，盘中仍按开盘至收盘计算。</p>" +
          "<p>未复权价格可能包含除息影响，应结合除息确认一起看。到账只改变现金与应收的构成。分组反映模拟账户的历史盈亏，不能据此判断何时交易更有利。</p>",
      ),
  );
  const ledger = panel(
    heading(
      accounts[account] + " · 逐日核对",
      button("days", "导出逐日"),
      "点日期复盘。导出所选范围全部页，每日列策略、持有和差额三行。",
    ) +
      table(
        ["日期", "行情", ...Object.values(fields), "开盘价记录", "前估值", "收盘估值"],
        slice(rows, s).map((r) => [
          jump(r.date),
          qualities[r.quality],
          ...keys.map((k) => signed(r[account][k])),
          compact(r.open, 4),
          compact(r.priorMark, 4),
          compact(r.mark, 4),
        ]),
        "开盘前后逐日明细",
      ) +
      pager(s, t.n),
    "session-ledger",
  );
  return controls + results + ledger;
}
