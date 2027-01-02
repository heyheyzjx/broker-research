import {
  h,
  btn,
  flex,
  heading,
  panel,
  stats,
  num,
  compact,
  pct,
  paint,
  money,
  color,
  note,
  tabs,
  table,
  jump,
  details,
  ci,
  input,
  select,
  label,
  toggle,
  empty,
  tag,
  namesOf,
  pager,
  slice,
} from "./elements.js?v=825085204486";
import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { matches } from "../engine/forecast.js?v=18d755ee87d9";
import { exitsView, sameGroups } from "./exits.js?v=79ec9df3b5e2";
import { rows as probabilityRows, periodsView, resultLabel } from "./forecast.js?v=748f2de8d05f";
import { orderView } from "./forecast-order.js?v=ea715dad5d54";
import { holdingsView } from "./holdings.js?v=33177d2154e5";
import { decisionsView } from "./decisions.js?v=163d183dc0c6";
import { disagreementView } from "./disagreement.js?v=1720d045e862";
import { noteOutcomes } from "../engine/analytics.js?v=87029b430ac4";
import { layerDetails, graphPanel, reviewModes } from "./overview.js?v=ddd7fed38eab";
import { observationLabels as outcomeLabels } from "./evidence.js?v=06868bc7bd82";
import { reasons } from "../engine/matching.js?v=48eec8d683e9";
import { orderStatus, actions, decisions, sides } from "../engine/archive.js?v=6fbda32deee6";
import { layerKeys, layers } from "../engine/policy.js?v=019038348ccf";
const eventName = { record: "权益登记", ex: "确认应收", pay: "分红到账" };
const stateNames = {
  normal: "正常",
  up_locked: "封涨停",
  down_locked: "封跌停",
  suspended: "停牌",
  unavailable: "尚无日线",
};
function orderText(order, d) {
  if (!order) return "";
  const placed = order.signal === d.date;
  return (
    "<p>" +
    h(
      (placed ? "收盘计划" : "开盘尝试") +
        " · " +
        sides[order.side] +
        " " +
        num(order.qty, 0) +
        " 份" +
        (placed
          ? order.limit
            ? "，限价 " + compact(order.limit, 4)
            : "，按下日开盘模拟"
          : "，" + orderStatus(order) + (order.status === "filled" ? "，成交价 " + compact(order.price, 4) : "")),
    ) +
    "</p>"
  );
}
export function dayExplanation(s, source) {
  const r = s.result,
    d = r.days[s.index],
    p = r.request.policy;
  const order = d.order && r.orders[d.order - 1];
  const exec = d.execution && r.orders[d.execution - 1];
  const vals = namesOf(r);
  const factors = (source?.factors || []).map((v) => [
    h(v.name),
    v.date,
    compact(v.value, 6),
    "v" + v.revision,
    h(v.published_at.slice(0, 16).replace("T", " ")),
    h(v.available_at.slice(0, 16).replace("T", " ")),
  ]);
  const bar = source?.bar;
  const eventText = r.events
    .filter((e) => e.date === d.date)
    .map((e) => "<p>" + h(eventName[e.type]) + " · " + money(e.amount) + " · " + num(e.qty, 0) + " 份</p>")
    .join("");
  const title = flex(
    "<strong>" +
      h(d.date) +
      " · " +
      h(decisions[d.decision]) +
      "</strong>" +
      tag(stateNames[d.status]) +
      tag(d.review ? "复核日" : "距下次复核 " + d.nextReviewIn + " 日"),
    "wrap",
  );
  return (
    title +
    '<div class="decision-breakdown"><p>' +
    h(reasons[d.reason]) +
    (d.rejection && d.reason !== d.rejection ? " · 条件判断 " + h(reasons[d.rejection]) : "") +
    (d.cooldown ? " · 冷却余 " + d.cooldown + " 日" : "") +
    "</p>" +
    orderText(exec, d) +
    orderText(order, d) +
    eventText +
    "</div>" +
    stats(
      [
        ["权益", money(d.equity)],
        ["可用现金", money(d.cash)],
        ["持仓市值", money(d.market)],
        ["应收分红", money(d.receivable)],
      ],
      "compact",
    ) +
    heading("条件判断", "", r.request.settings.clock + " 北京时间 · " + p.name) +
    layerDetails(s, d) +
    heading("指标原值") +
    table(
      ["名称", "原值", "计算方式"],
      Object.entries(vals).map(([k, name]) => [
        h(name),
        compact(d.values[k], 8),
        h(
          p.indicators.find((x) => x.name === k)?.formula ||
            (Object.hasOwn(d.values, k) && s.info.factors.includes(k) ? "外部指标" : "行情序列"),
        ),
      ]),
      "指标原值",
      "descriptive",
    ) +
    heading("当时可见的资料") +
    '<p class="lab-note">' +
    (bar
      ? "日线第 " +
        bar.revision +
        " 版 · 发布 " +
        h(bar.published_at.slice(0, 16).replace("T", " ")) +
        " · 可用 " +
        h(bar.available_at.slice(0, 16).replace("T", " "))
      : "本日无可用行情") +
    "</p>" +
    (d.changes.length
      ? note("新收到此前交易日的数据 · " + d.changes.map((c) => c.date + " v" + c.revision).join("、"))
      : "") +
    (factors.length ? table(["指标", "观察期", "数值", "版本", "发布时间", "可用时间"], factors, "外部序列时点") : "") +
    note(
      "数值按北京时间的决策截止时点展示。成交使用当时首份可用行情中的开盘价。外部指标按最新可见观察期选取，未发布前不参与判断。",
    )
  );
}
export function noteEditor(s) {
  const d = s.result.days[s.index];
  const saved = s.notes.find((x) => x.date === d.date);
  if (s.blind && saved)
    return (
      heading(d.date + " · 已有笔记") +
      note("本日记录已隐藏。结束盲复盘后可查看原判断和事后复核。") +
      flex(btn("close", "返回复盘", { cls: "primary" }), "end")
    );
  if (s.blind && d.date !== s.result.to)
    return (
      heading(d.date + " · 已揭晓后续行情") +
      note("盲复盘只能为最新揭晓日记录判断。要补写更早的日期，请结束盲复盘后记为事后笔记。") +
      flex(btn("close", "返回复盘", { cls: "primary" }), "end")
    );
  const locked = saved?.mode === "blind";
  const v = saved || { action: "watch", confidence: 50, thesis: "", review: "" };
  return (
    '<form data-form="note">' +
    heading(d.date + " · 我的判断", saved ? tag(saved.mode === "blind" ? "盲复盘记录" : "复核记录") : "") +
    '<div class="lab-axis">' +
    label("判断", select("note~action", actions, v.action, "我的判断", locked ? "disabled" : "")) +
    label(
      "信心（%）",
      input(
        "note~confidence",
        v.confidence,
        "信心",
        "number",
        'min="0" max="100" step="any" required' + (locked ? " readonly" : ""),
      ),
    ) +
    "</div>" +
    label(
      "当时依据",
      '<textarea data-input="note~thesis" ' +
        (locked ? "readonly " : "") +
        'rows="4" maxlength="1500" placeholder="我会如何处理，哪些信息会推翻判断？">' +
        h(v.thesis) +
        "</textarea>",
    ) +
    (s.blind
      ? note("保存后将锁定本日判断。请在结束盲复盘后再复核结果。")
      : label(
          "事后复核",
          '<textarea data-input="note~review" rows="3" maxlength="1500" placeholder="条件、执行或判断出现了什么偏差？">' +
            h(v.review) +
            "</textarea>",
        )) +
    note("笔记按当前研究和交易日保存在本机。更换设备前，请下载包含笔记的研究包。") +
    flex(
      (saved ? btn("remove-note", "删除此笔记", { cls: "danger text" }) : "") +
        '<button type="submit" class="lab-button primary">保存笔记</button>',
      "between",
    ) +
    "</form>"
  );
}
function attribution(s) {
  const conf = s.attribution,
    a = s.groups;
  if (s.exitFilter) return exitsView(s);
  const head = heading(
    "盈利是否依赖少数交易",
    s.blind ? "" : btn("exit-filter", "退出复核", { arg: "all" }),
    "按信号日可见指标分组，以实际平仓净盈亏为准。",
  );
  const ctl = flex(
    label("分组指标", select("attr~metric", namesOf(s.result), conf.metric, "分组指标")) +
      label("分界值", input("attr~bounds", conf.bounds, "分界值", "text", 'placeholder="如 -5,0,5" maxlength="100"')) +
      label("剔除最大盈利笔数", input("attr~trim", conf.trim, "剔除笔数", "number", 'min="0" max="100"')) +
      btn("group", "重新分组", { cls: "primary" }),
    "controls",
  );
  if (!sameGroups(conf, a)) return head + ctl + note("参数已更改，请重新分组。");
  if (!a.summary.n) return head + ctl + empty("暂无平仓结果", "仅统计已结束的交易。");
  const b = a.summary;
  const rows = (groups) =>
    groups.map((g) => [
      h(g.label),
      g.n,
      pct(g.winRate, 1, false),
      paint(g.pnl, num(g.pnl)),
      paint(g.average),
      paint(g.withoutTop, num(g.withoutTop)),
      btn("group-show", "查看 " + g.n + " 笔", { cls: "text", arg: g.ids.join(",") }),
    ]);
  return (
    head +
    ctl +
    '<div data-attribution aria-live="polite">' +
    stats(
      [
        ["平仓净盈亏", money(b.pnl)],
        ["剔除金额", money(b.removed), b.removedIds.length + " 笔盈利"],
        ["剔除后", money(b.withoutTop), "其余胜率 " + pct(b.adjustedWin, 1, false), color(b.withoutTop)],
      ],
      "compact",
    ) +
    table(["分组", "笔数", "胜率", "净盈亏", "平均收益", "各组剔除后", "明细"], rows(a.bins), "分组表现") +
    details(
      "按平仓年份分组",
      table(["年份", "笔数", "胜率", "净盈亏", "平均收益", "各年剔除后", "明细"], rows(a.years), "按平仓年份"),
    ) +
    note(
      "每个分组独立剔除组内最大盈利交易。顶部按全样本一次剔除，结果不可直接相加。这是账面敏感性检验，不重新分配资金或重跑交易。",
    ) +
    "</div>"
  );
}
function forecast(s) {
  const conf = s.predict,
    a = s.calibration;
  const head = heading(
    "当时能估出多大胜算",
    "",
    "仅使用信号日收盘前已平仓的同组记录，与不分组的历史胜率在相同交易上比较。",
  );
  const controls = flex(
    label("历史分组指标", select("pred~metric", namesOf(s.result), conf.metric, "历史分组指标")) +
      label("指标界线", input("pred~bounds", conf.bounds, "指标界线", "text", 'maxlength="100"')) +
      label("至少平仓", input("pred~min", conf.min, "至少平仓笔数", "number", 'min="1" max="500"')) +
      label("概率界线（%）", input("pred~bucketEdges", conf.bucketEdges, "概率界线", "text", 'maxlength="60"')) +
      label(
        "观察截至",
        input("pred~asOf", conf.asOf, "预测观察日", "date", 'min="' + s.result.from + '" max="' + s.result.to + '"'),
      ) +
      btn("predict", "按当时复核", { cls: "primary" }),
    "controls",
  );
  if (!matches(conf, a))
    return head + controls + note("参数已更改，按当前条件重新复核后显示结果。");
  const history = probabilityRows(s);
  const rank = !s.blind && s.forecastRank;
  const toggle = s.blind ? "" : flex(
    btn("rank-toggle", rank ? "返回预测误差" : "复核盈利排序", { selected: !!rank }),
    "rank-toggle",
  );
  if (rank) return head + controls + '<div data-prediction>' + toggle + orderView(s, history) + "</div>";
  const unstable = a.leaveOne && a.leaveOne[0] <= 0 && a.leaveOne[1] >= 0;
  const data = history.visible;
  return (
    head +
    controls +
    '<div data-prediction aria-live="polite">' +
    toggle +
    stats(
      [
        ["可评分", a.scored + " 笔", "样本不足 " + a.insufficient + " 笔"],
        ["分组误差", num(a.brier, 4)],
        ["基线误差", num(a.baseline, 4)],
        ["误差改善", num(a.improvement, 4), "越大越好", color(a.improvement)],
      ],
      "compact",
    ) +
    (a.scored < 20 || unstable
      ? note(
          (a.scored < 20 ? "可评分样本少，不足以判断稳定性。" : "") +
            (unstable ? "剔除单笔后，改善方向可能反转。" : ""),
          "warn",
        )
      : "") +
    details(
      "概率分组与误差口径",
      table(
        ["预测概率段", "完成", "平均预测", "实际胜率", "实际 95% 区间"],
        a.bins.map((b) => [h(b.label), b.n, pct(b.predicted, 1, false), pct(b.realized, 1, false), ci(b.interval)]),
        "预测校准",
      ) +
        note(
          "误差采用 Brier 分数，越低越好。只比较两种方法都能评分的平仓记录。逐笔剔除仅改变误差均值，不重新训练。" +
            (a.leaveOne ? "改善范围 " + num(a.leaveOne[0], 4) + " 至 " + num(a.leaveOne[1], 4) + "。" : ""),
        ),
    ) +
    periodsView(s, history) +
    (data.length
      ? table(
          ["信号日", "组别", "历史胜 / 样本", "当时估计", "95% 区间", "基线", "后来结果", "平仓日", "误差改善", "查看样本"],
          slice(data, s).map((e) => [
            jump(e.signal),
            h(e.label),
            e.wins + " / " + e.n,
            e.rate === null ? "样本不足" : pct(e.rate, 1, false),
            ci(e.interval),
            pct(e.base, 1, false),
            h(resultLabel(e)),
            jump(e.exit),
            paint(e.gain, num(e.gain, 6)),
            e.n ? btn("training", "查看", { cls: "text", arg: e.signal }) : "—",
          ]),
          "逐次预测",
        ) + pager(s, data.length)
      : empty(history.all.length ? "所选范围内没有记录" : "截至观察日没有可用的买入委托")) +
    "</div>"
  );
}
function noteReport(s) {
  check(!s.blind, "请先结束盲复盘");
  const report = noteOutcomes(s.result.days, s.notes, s.outcomes);
  const rows = report.rows.filter((r) => {
    if (s.filter === "pending") return r.status === "mature" && !r.note.review;
    if (s.filter === "unavailable") return r.status === "blocked" || r.status === "missing";
    return !s.filter || r.status === s.filter;
  });
  return { ...report, visible: rows.reverse() };
}
const execution = (s, r) => (r.order ? orderStatus(s.result.orders[r.order - 1]) : "无委托");

export function outcomesCSV(s) {
  const report = noteReport(s);
  return csv(
    [
      "研究编号",
      "数据类型",
      "标的",
      "研究截止日",
      "笔记类型",
      "判断日",
      "我的判断",
      "信心(%)",
      "策略动作",
      "策略委托结果",
      "窗口(交易日)",
      "排除重叠",
      "起始日开盘",
      "截止日收盘",
      "观察状态",
      "标的含息涨跌(%)",
      "已写复核",
      "规则编号",
      "数据编号",
    ],
    report.visible.map((r) => [
      s.result.stamp.runId,
      s.info.simulated ? "合成样本" : "本机数据",
      s.result.code,
      s.result.to,
      r.note.mode === "blind" ? "盲复盘" : "事后笔记",
      r.date,
      actions[r.note.action],
      r.note.confidence,
      decisions[r.decision],
      execution(s, r),
      report.horizon,
      report.separate ? "是" : "否",
      r.start,
      r.until,
      outcomeLabels[r.status],
      r.move,
      r.note.review ? "是" : "否",
      s.result.stamp.ruleId,
      s.result.stamp.dataId,
    ]),
  );
}

function outcomes(s) {
  check(!s.blind, "请先结束盲复盘");
  const r = s.outcomes;
  const controls = flex(
    select("outcomes~view", { history: "判断表现", compare: "对照策略", disagreement: "分歧复核" }, r.view || "history", "判断复核视图") +
    select("outcomes~mode", { blind: "盲复盘", review: "事后笔记" }, r.mode, "复核笔记类型") +
      select(
        "outcomes~horizon",
        { 1: "1 日", 5: "5 日", 10: "10 日", 20: "20 日", 60: "60 日" },
        r.horizon,
        "复核观察期",
      ) +
      toggle("outcomes~separate", r.separate, "排除重叠"),
    "wrap outcome-tools",
  );
  if (r.view === "compare") return decisionsView(s, controls);
  if (r.view === "disagreement") return disagreementView(s, controls);
  return performanceReview(s, noteReport(s), controls);
}
function performanceReview(s, r, controls) {
  const counts = r.counts;
  const head = heading("判断后标的表现", controls, "次日开盘至第 " + r.horizon + " 个交易日收盘。含分红，未扣费。");
  if (!r.rows.length)
    return (
      head +
      empty(
        r.mode === "blind" ? "还没有盲复盘判断" : "还没有事后笔记",
        r.mode === "blind" ? "选择一个历史交易日，从当日盲复盘，先写笔记再揭晓。" : "选择交易日后点「写笔记」。",
      )
    );
  const page = slice(r.visible, s);
  const summary = stats(
    [
      [
        "纳入 / 全部判断",
        counts.mature + " / " + r.rows.length,
        "可观察 " + (counts.mature + counts.overlap) + " · 排除重叠 " + counts.overlap,
      ],
      ["待写复核", counts.pending, "仅统计已纳入的判断"],
      ["观察期未满", counts.immature, "截至 " + s.result.to],
      ["无法观察", counts.missing + counts.blocked, "受限 " + counts.blocked + " · 缺数或停牌 " + counts.missing],
    ],
    "compact outcome-counts",
  );
  const options = {
    "": "全部记录",
    pending: "待写复核",
    mature: "已纳入",
    immature: "观察期未满",
    unavailable: "无法观察",
    blocked: outcomeLabels.blocked,
    missing: outcomeLabels.missing,
    overlap: "重叠已排除",
  };
  const filter = flex(
    select("filter", options, s.filter, "筛选判断复核") +
      btn("export-outcomes", "导出筛选结果", {
        icon: "down",
        disabled: !r.visible.length,
        title: "导出筛选结果，不含笔记原文",
      }),
    "tight wrap outcome-tools",
  );
  return (
    '<div class="outcome-report">' +
    head +
    (r.mode === "review" ? note("事后笔记可能参考过后续结果，单独统计。") : "") +
    summary +
    details(
      "按判断查看标的表现",
      table(
        ["我的判断", "纳入笔数", "平均涨跌", "涨跌中位数", "上涨笔数"],
        r.groups.map((g) => [actions[g.action], g.n, paint(g.mean), paint(g.median), g.n ? g.wins : "—"]),
        "分组标的表现",
      ) + note("各组都按持有标的计算。卖出和回避不反向计收益，上涨笔数不代表判断正确。"),
    ) +
    heading("逐笔核对", filter, "共 " + r.visible.length + " 条") +
    (page.length
      ? table(
          ["判断日", "我的判断", "标的涨跌", "信心", "观察至", "观察状态", "策略动作", "委托结果", "笔记"],
          page.map((x) => [
            jump(x.date),
            actions[x.note.action],
            paint(x.move),
            h(x.note.confidence) + "%",
            jump(x.until),
            h(outcomeLabels[x.status]),
            decisions[x.decision],
            h(execution(s, x)),
            btn("outcome-note", x.note.review ? "查看复核" : "写复核", { cls: "text", arg: x.date }),
          ]),
          "判断复核明细",
          "",
          page.findIndex((x) => x.date === s.result.days[s.index].date),
        ) + pager(s, r.visible.length)
      : empty("本筛选下没有记录")) +
    note(
      "与「触发后表现」一样，次日须可买入。交易收益见「交易」。" +
        (r.separate ? "重叠窗口保留最早的完整一笔，其余仅供回看。" : "窗口可重叠，多笔判断可能覆盖同一段行情。"),
    ) +
    "</div>"
  );
}

export function journalTable(s) {
  const r = s.result,
    t = s.tab;
  if (t === "holdings") return holdingsView(s);
  if (t === "forecast") return forecast(s);
  if (t === "outcomes") return outcomes(s);
  if (t === "attribution") return attribution(s);
  const filter = s.filter;
  const wrap = (title, items, headers, value, opts = {}, emptyMsg = "当前条件下没有记录") => {
    const desc = s.groupIds ? "已限定交易编号" : items.length + " 条";
    const ctl =
      (s.groupIds ? btn("clear-group", "清除限定", { cls: "text" }) : "") +
      (Object.keys(opts).length ? select("filter", { "": "全部", ...opts }, filter, "筛选" + title) : "");
    const part = slice(items, s);
    const marked = part.findIndex((d) => [d.date, d.signal, d.entry, d.exit].includes(s.result.days[s.index].date));
    return (
      heading(title, ctl, desc) +
      (items.length ? table(headers, part.map(value), title, "", marked) + pager(s, items.length) : empty(emptyMsg))
    );
  };
  if (t === "trades") {
    const data = r.trades
      .slice()
      .reverse()
      .filter(
        (t) =>
          (!s.groupIds || s.groupIds.includes(t.id)) &&
          (!filter || (filter === "win" ? t.pnl > 0 : filter === "loss" ? t.pnl < 0 : t.reason === filter)),
      );
    return wrap(
      "已平仓交易",
      data,
      ["编号", "信号日", "买入", "卖出", "退出原因", "天数", "净盈亏", "收益率", "最不利", "回看"],
      (t) => [
        t.id,
        jump(t.signal),
        jump(t.entry),
        jump(t.exit),
        h(reasons[t.reason]),
        t.days,
        paint(t.pnl, num(t.pnl)),
        paint(t.returnPct),
        paint(t.adverse),
        btn("trade", "明细", { cls: "text", arg: t.id }),
      ],
      {
        win: "盈利",
        loss: "亏损",
        hold: "持有到期",
        stop: "固定止损",
        take: "止盈",
        trail: "回撤退出",
        exit: "退出信号",
      },
      "暂无对应平仓记录，未平仓仓位可在逐日记录查看。",
    );
  }
  if (t === "orders") {
    const data = r.orders
      .slice()
      .reverse()
      .filter(
        (o) => !filter || (filter === "failed" ? !["pending", "filled"].includes(o.status) : o.status === filter),
      );
    return wrap(
      "委托到成交",
      data,
      ["编号", "信号日", "方向", "原因", "数量", "限价", "执行日", "开盘", "成交", "佣金", "状态"],
      (o) => [
        o.id,
        jump(o.signal),
        sides[o.side],
        h(reasons[o.reason]),
        num(o.qty, 0),
        compact(o.limit, 4),
        jump(o.execution),
        compact(o.open, 4),
        compact(o.price, 4),
        num(o.fee),
        h(orderStatus(o)),
      ],
      { filled: "已成交", failed: "未成交", pending: "待执行" },
    );
  }
  if (t === "dividends")
    return wrap(
      "分红流水",
      r.events.slice().reverse(),
      ["日期", "事项", "份额", "每份", "金额", "登记日", "除息日", "到账日"],
      (d) => [
        jump(d.date),
        eventName[d.type],
        num(d.qty, 0),
        compact(d.perShare, 6),
        money(d.amount),
        d.record_date,
        d.ex_date,
        d.pay_date,
      ],
      {},
      "所选期间没有持仓分红。",
    );
  const data = r.days
    .slice()
    .reverse()
    .filter(
      (d) =>
        !filter ||
        (filter === "scheduled"
          ? d.review
          : filter === "qualified"
            ? d.qualified
            : filter === "tickets"
              ? !!d.order
              : filter === "fills"
                ? !!d.execution
                : filter === "notes"
                  ? s.notes.some((n) => n.date === d.date)
                  : d.review && d.rejection === filter),
    );
  return wrap(
    "逐日账户",
    data,
    ["日期", "复核", "收盘", "判断", "主要原因", "持仓", "现金", "应收", "已实现", "浮动", "权益"],
    (d) => [
      jump(d.date),
      d.review ? "是" : "—",
      compact(d.close, 4),
      decisions[d.decision],
      h(reasons[d.reason] || "—"),
      num(d.qty, 0),
      num(d.cash),
      num(d.receivable),
      paint(d.realized, num(d.realized)),
      paint(d.floating, num(d.floating)),
      num(d.equity),
    ],
    {
      scheduled: "复核日",
      qualified: "通过日",
      tickets: "有委托",
      fills: "有执行",
      ...(s.blind ? {} : { notes: "有笔记" }),
      ...Object.fromEntries(layerKeys.map((k) => [k, layers[k] + " 阻断"])),
    },
  );
}
export function journal(s) {
  const { trades, ...rest } = reviewModes;
  const modes = s.blind ? reviewModes : { trades, holdings: "持仓路径", outcomes: "判断复核", ...rest };
  const dates = s.result.days,
    d = dates[s.index];
  const nav = flex(
    btn("event-step", "上次委托", { arg: -1, cls: "text", icon: "prev" }) +
      input("jump-date", d.date, "复盘日期", "date", 'min="' + s.result.from + '" max="' + s.result.to + '"') +
      btn("event-step", "下次委托", { arg: 1, cls: "text", after: "next", disabled: s.blind }),
    "tight wrap",
  );
  return (
    flex(
      nav +
        flex(
          btn("note", "写笔记", { icon: "edit" }) +
            btn("toggle-blind", s.blind ? "结束盲复盘" : "从此日盲复盘", {
              icon: "eye",
              cls: s.blind ? "primary" : "",
            }) +
            (s.blind
              ? btn("reveal", "揭晓下一日", {
                  cls: "primary",
                  after: "next",
                  disabled: s.result.days.length >= s.fullDates.length,
                })
              : ""),
          "wrap",
        ),
      "between wrap review-control",
    ) +
    (s.blind ? note("盲复盘截至 " + s.result.to + "。后续行情和结果已隐藏，按日揭晓时会重新计算。") : "") +
    graphPanel(s) +
    panel(tabs(modes, s.tab, "tab", "inset") + "<div data-journal>" + journalTable(s) + "</div>", "review-sheet")
  );
}
export function tradeCard(s, id) {
  const r = s.result,
    t = r.trades.find((t) => t.id === Number(id));
  if (!t) return "";
  const notices = r.orders.filter((o) => o.id >= t.buyOrder && o.id <= t.sellOrder);
  return (
    heading("第 " + t.id + " 笔 · " + t.entry + " 至 " + t.exit, paint(t.returnPct)) +
    stats(
      [
        ["买入支出", money(t.paid)],
        ["卖出到账", money(t.received)],
        ["分红", money(t.dividends)],
        ["净盈亏", money(t.pnl), "", color(t.pnl)],
      ],
      "compact",
    ) +
    table(
      ["信号日", "方向", "执行日", "状态", "成交价", "佣金", "滑点"],
      notices.map((o) => [
        jump(o.signal),
        sides[o.side],
        jump(o.execution),
        h(orderStatus(o)),
        compact(o.price, 4),
        num(o.fee),
        num(o.slip),
      ]),
      "交易链路",
    ) +
    note(
      "买卖金额已经计入佣金和滑点，不重复扣费。持仓 " +
        t.days +
        " 个交易日，按收盘和实际平仓计，最有利 " +
        pct(t.favorable) +
        "，最不利 " +
        pct(t.adverse) +
        "。",
    ) +
    flex(
      btn("jump", "入场信号日", { arg: t.signal, cls: "primary" }) +
        btn("jump", "退出信号日", { arg: t.exitSignal }) +
        (s.blind || s.evidence ? "" : btn("position-path", "查看持仓路径", { arg: t.id })),
      "wrap",
    )
  );
}
