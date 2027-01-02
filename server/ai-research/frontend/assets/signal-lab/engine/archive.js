import { ENGINE, check, fields, list, text, choice, idFor, dateOf, stable, number } from "./common.js?v=028d5d23d73b";
import { csv, columns, tableCSV } from "./csv.js?v=41569def0cba";
import { layerKeys, layers, ruleLabel } from "./policy.js?v=019038348ccf";
import { reasons } from "./matching.js?v=48eec8d683e9";

export const actions = { watch: "观察", buy: "模拟买入", hold: "持有", sell: "模拟卖出", avoid: "回避" };
export const decisions = { buy: "委托买入", sell: "委托卖出", hold: "持仓", wait: "等待" };
export const sides = { buy: "买入", sell: "卖出" };
// Keep the engine's stable status code in saved reports. Its explanation depends on the side.
export const orderStatus = (o) =>
  o.status === "small" && o.side === "sell" ? "卖出金额未超过佣金" : reasons[o.status];
export function reviewNote(raw) {
  fields(raw, ["date", "action", "confidence", "thesis", "review", "mode", "saved"], "观察笔记");
  const date = dateOf(raw.date, "观察日期");
  const action = choice(raw.action, Object.keys(actions), "我的判断");
  const confidence = number(raw.confidence, 0, 100, "信心");
  const note = (v) => {
    check(typeof v === "string" && v.length <= 1500, "单条笔记最多 1500 个字");
    return v.trim();
  };
  return {
    date,
    action,
    confidence,
    thesis: note(raw.thesis),
    review: note(raw.review),
    mode: choice(raw.mode ?? "review", ["review", "blind"], "记录类型"),
    saved: text(raw.saved || date, 36, "记录时间"),
  };
}
export function recipe(result) {
  const val = { format: "lab-recipe/1", engine: ENGINE, request: result.request };
  return { ...val, id: idFor(val) };
}
export function readRecipe(raw) {
  fields(raw, ["format", "engine", "request", "id"], "规则文件");
  check(raw.format === "lab-recipe/1" && raw.engine === ENGINE, "未识别规则版本");
  const { id, ...body } = raw;
  check(id === idFor(body), "规则文件已变更，请从原文件重新导出");
  return raw.request;
}
function validatedNotes(notes, result) {
  const valid = list(notes, 12000, "复盘记录").map(reviewNote);
  const dates = new Set(result.days.map((d) => d.date));
  for (const n of valid) check(dates.delete(n.date), "笔记日期不在回测交易日内或存在重复");
  return valid;
}
export function packageReport(lab, result, notes = [], extras = null) {
  const meta = { format: "lab-report/1", engine: ENGINE, stamp: result.stamp };
  if (extras?.format === "lab-window/1") meta.windowId = idFor({ stamp: result.stamp, analysis: extras });
  return {
    ...meta,
    data: lab.data,
    manifest: lab.info,
    result,
    notes: validatedNotes(notes, result),
    analysis: extras,
  };
}
// Only the data and request can enter the engine. Never trust stored fills, balances or UI content.
export function verifyReport(lab, report) {
  check(report.format === "lab-report/1" && report.engine === ENGINE, "报告版本无法复算");
  const result = lab.run(report.result.request);
  check(
    stable(result.stamp) === stable(report.stamp) &&
      stable(lab.info) === stable(report.manifest) &&
      stable(result) === stable(report.result),
    "报告与按数据重算的结果不同，已停止导入",
  );
  const notes = validatedNotes(report.notes ?? [], result);
  if (
    Object.hasOwn(report, "windowId") ||
    (typeof report.analysis?.format === "string" && report.analysis.format.startsWith("lab-window/"))
  ) {
    const stored = report.analysis;
    check(stored?.format === "lab-window/1" && typeof report.windowId === "string", "窗口研究包不完整或版本不匹配");
    const analysis = lab.windowAnalysis(result, stored.summary?.from, stored.continuous);
    check(
      stable(analysis) === stable(stored) && idFor({ stamp: result.stamp, analysis }) === report.windowId,
      "窗口范围、账户或费用复算不一致，已停止导入",
    );
    return { result, notes, analysis };
  }
  return { result, notes };
}
export function sourceFiles(data, info) {
  return {
    "snapshot.json": JSON.stringify(data),
    "manifest.json": JSON.stringify(info, null, 2),
    ...Object.fromEntries(Object.keys(columns).map((k) => [k + ".csv", tableCSV(data, k)])),
  };
}
export function ledgerFiles(result, notes = []) {
  const { days, orders, events, trades, request, benchmark, stamp } = result;
  const matrix = (headers, rows) => csv(headers, rows);
  const daily = (rows) =>
    matrix(
      [
        "日期",
        "状态",
        "收盘价",
        "估值价格",
        "信号日",
        "下单编号",
        "执行编号",
        "判断",
        "原因",
        "现金",
        "应收分红",
        "持仓份额",
        "持仓市值",
        "已实现",
        "未实现",
        "账户权益",
        "收益率%",
        "回撤%",
        "累计佣金",
        "累计滑点",
        "累计分红",
        "基准权益",
      ],
      rows.map((d) => [
        d.date,
        d.status,
        d.close,
        d.mark,
        d.review ? "是" : "否",
        d.order,
        d.execution,
        decisions[d.decision],
        reasons[d.reason] || d.reason,
        d.cash,
        d.receivable,
        d.qty,
        d.market,
        d.realized,
        d.floating,
        d.equity,
        d.equityPct,
        d.drawdown,
        d.fees,
        d.slippage,
        d.dividends,
        d.benchmark,
      ]),
    );
  const tickets = (rows) =>
    matrix(
      [
        "编号",
        "方向",
        "信号日",
        "执行日",
        "触发原因",
        "份额",
        "资金上限",
        "限价",
        "开盘",
        "状态",
        "成交价",
        "金额",
        "佣金",
        "滑点",
      ],
      rows.map((o) => [
        o.id,
        sides[o.side],
        o.signal,
        o.execution,
        reasons[o.reason],
        o.qty,
        o.budget,
        o.limit,
        o.open,
        orderStatus(o),
        o.price,
        o.gross,
        o.fee,
        o.slip,
      ]),
    );
  const payouts = (rows) =>
    matrix(
      ["编号", "会计日期", "事项", "登记日", "除息日", "到账日", "每份现金", "份额", "金额"],
      rows.map((d) => [
        d.id,
        d.date,
        { record: "登记", ex: "确认应收", pay: "到账" }[d.type],
        d.record_date,
        d.ex_date,
        d.pay_date,
        d.perShare,
        d.qty,
        d.amount,
      ]),
    );
  const names = Object.keys(days[0].values);
  const checks = layerKeys.flatMap((k) => request.policy.layers[k].rules.map((r, i) => ({ k, r, i })));
  const status = (v) => (v == null ? "待确认" : v ? "满足" : "不满足");
  return {
    "日账户.csv": daily(days),
    "委托.csv": tickets(orders),
    "分红.csv": payouts(events),
    "基准账户.csv": daily(benchmark.days),
    "基准委托.csv": tickets(benchmark.orders),
    "基准分红.csv": payouts(benchmark.events),
    "平仓.csv": matrix(
      [
        "编号",
        "信号日",
        "入场日",
        "退出发起日",
        "平仓日",
        "持有期",
        "原因",
        "份额",
        "买价",
        "卖价",
        "买入支出",
        "卖出到账",
        "分红",
        "净盈亏",
        "收益率%",
        "佣金",
        "滑点",
        "有利变动%",
        "不利变动%",
      ],
      trades.map((t) => [
        t.id,
        t.signal,
        t.entry,
        t.exitSignal,
        t.exit,
        t.days,
        reasons[t.reason],
        t.qty,
        t.buy,
        t.sell,
        t.paid,
        t.received,
        t.dividends,
        t.pnl,
        t.returnPct,
        t.commission,
        t.slippage,
        t.favorable,
        t.adverse,
      ]),
    ),
    "信号判断.csv": matrix(
      [
        "日期",
        "决策截止",
        "行情版本",
        "复核日",
        "组合通过",
        "首个阻断",
        ...names,
        ...layerKeys.map((k) => layers[k]),
        ...checks.map(({ k, r }) => layers[k] + " · " + ruleLabel(r)),
      ],
      days.map((d) => [
        d.date,
        d.knownAt,
        d.barRevision,
        d.review,
        d.qualified,
        reasons[d.rejection],
        ...names.map((k) => d.values[k]),
        ...layerKeys.map((k) => status(d.checks[k].pass)),
        ...checks.map(({ k, r, i }) => (r.enabled ? status(d.checks[k].lines[i].pass) : "停用")),
      ]),
    ),
    "个人笔记.csv": matrix(
      ["观察日", "方式", "判断", "信心", "依据", "复核", "保存时间"],
      notes.map(reviewNote).map((n) => [n.date, n.mode, actions[n.action], n.confidence, n.thesis, n.review, n.saved]),
    ),
    "策略.json": JSON.stringify(recipe(result), null, 2),
    "回测摘要.json": JSON.stringify({ stamp, request, statistics: result.stats }, null, 2),
  };
}
