import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { reasons } from "../engine/matching.js?v=bc99f071907b";
import { accountCurve, checkpointNotes, followTables } from "./screen.js?v=268d8828d4b2";
import {
  h,
  compact,
  num,
  pct,
  money,
  ci,
  paint,
  btn,
  tag,
  empty,
  panel,
  note,
  flex,
  heading,
  tabs,
  table,
  pager,
  slice,
  details,
  stats,
} from "./elements.js?v=825085204486";

const block = { ...reasons, noSignal: "无入场触发", quota: "开仓次数已满", screened: "未通过低频条件" };
const lists = { actions: "委托与成交", ties: "同日冲突", trades: "平仓", income: "分红", days: "逐日账" };
const eventName = { record: "登记", ex: "除息", pay: "到账" };
const side = (o) => (o.side === "buy" ? "买入" : "卖出");
const rate = (v) => pct(v, 1, false);
const outcome = (o) => reasons[o.status] || o.status;
const label = (o) => side(o) + " " + o.code;
const first = (book, id) => (id == null ? null : book.orders[id - 1]);
const cashPnL = (value) => paint(value, money(value));
const filled = (o) => o?.status === "filled";
const names = (codes) => codes.join("、") || "—";
const exported = (name, arg) => btn("etf-book-export", name, { arg, icon: "down" });

function active(s) {
  const book = s.screen?.portfolio;
  check(
    !s.blind && !s.dirty && s.view === "screen" && s.screen?.pooled && book && book.screenKey === s.screen.key,
    "请先重新计算共用账户",
  );
  return book;
}

function status(book) {
  const last = book.days.at(-1),
    order = first(book, last.order);
  if (order?.status === "pending") {
    const info =
      order.side === "buy"
        ? "限价 " + compact(order.limit, 4) + " 元 · 预算 " + money(order.budget)
        : block[order.reason] + " · 首次触发 " + order.initial;
    return ["待下个交易日复核" + side(order), order.code + " · " + num(order.qty, 0) + " 份", info];
  }
  if (last.held)
    return ["模拟持仓", last.held + " · " + num(last.qty, 0) + " 份", "已持有 " + last.age + " 个交易日"];
  const head = order?.status === "small" ? block.small : block[last.block];
  return [
    "空仓观察",
    head,
    "本日原始触发 " + last.signals + " 只 · 通过低频条件 " + last.candidates.length + " 只",
  ];
}

function overview(s, book) {
  const r = book.stats,
    day = book.days.at(-1),
    rule = book.rule;
  const [badge, message, detail] = status(book);
  const quote =
    day.held && ["suspended", "unavailable"].includes(day.status)
      ? "持仓当日停牌或缺报价，按最近可用价格估值。"
      : "";
  const candidates =
    day.candidates.length > 1 && day.chosen
      ? "同日满足条件的还有 " + names(day.candidates.slice(1)) + "。次日首选未成交时不会递补。"
      : "";
  const sample = r.n === 0 ? "暂无平仓样本" : "盈利 " + r.wins + " / 平仓 " + r.n + " 笔";
  const warning =
    r.n < rule.minimum
      ? "账户平仓样本仍少于 " + rule.minimum + " 笔。"
      : book.trimmed.withoutTop <= 0
        ? "去掉最大一笔盈利后，账户已实现盈亏未转正。"
        : "";
  const line = `<div class="book-state">
    <div><div class="etf-line">${tag(badge, day.held ? "warn" : "")}<small>${h(day.date)} 收盘</small></div>
      <strong>${h(message)}</strong><small>${h(detail)}</small></div>
    <div><small>滚动开仓次数余量</small><strong>${rule.entries - day.used} / ${rule.entries}</strong>
      <small>${day.held ? "仓位已占用，暂不能开仓" : day.cooldown ? "冷却中，暂不能开仓" : "按次日窗口计算，买入成交后占用"}</small></div>
    <div><small>期末权益</small><strong>${money(day.equity)}</strong>
      <small>现金 ${money(day.cash)} · 应收 ${money(day.receivable)}</small></div>
  </div>`;
  return panel(
    line +
      (quote || candidates ? note(quote + candidates) : "") +
      (r.stale || book.suspendedDays
        ? note(
            "全池有 " +
              r.stale +
              " 天至少一只缺报价，" +
              book.suspendedDays +
              " 天有停牌，可能发生在同一天。逐日账已分列标的数量。",
          )
        : "") +
      stats(
        [
          ["累计收益", pct(r.returnPct), "最大回撤 " + pct(r.drawdown, 2, false)],
          ["平仓胜率", rate(r.winRate), sample],
          ["95% 区间", r.n ? ci(r.interval) : "—", "Wilson · 仅作样本提示"],
          ["已实现盈亏", money(r.realized), "浮动 " + money(r.floating)],
          ["去掉最大盈利", r.n ? money(book.trimmed.withoutTop) : "—", "其余平仓合计"],
        ],
        "compact",
      ) +
      (warning ? note(warning + "入场依据来自各自原策略，账户历史表现不能保证未来胜率。", "warn") : "") +
      details(
        "资金、成交与筛选口径",
        note(
          "初始 " +
            money(s.result.request.settings.capital) +
            "，同时最多持有一只。开仓余量按下个交易日的滚动窗口计算。筛选依据是各标的在信号日收盘已知的最近 20 笔原策略平仓。至少 " +
            rule.minimum +
            " 笔，胜率 ≥ " +
            rule.rate +
            "%，95% 区间下限 ≥ " +
            rule.floor +
            "%，剔除最大盈利后仍赚钱，原策略回撤 ≤ " +
            rule.drawdown +
            "%。通过后还要核对账户仓位、冷却期与全池开仓次数。卖出不受开仓限制。",
        ) +
          note(
            "买入成交 " +
              book.buys +
              " 笔，未成交买卖 " +
              r.unfilled +
              " 笔，待执行 " +
              r.pending +
              " 笔。累计佣金 " +
              money(r.commission) +
              "，成交价格已包含滑点 " +
              money(r.slippage) +
              "。分红已确认 " +
              money(r.dividends) +
              "，未到账部分不可用于买入。区间末不强制平仓。",
          ),
      ),
    "book-summary",
  );
}

function sensitivity(book) {
  const a = book.stats,
    b = book.alternate.stats;
  const item = (title, metrics, count) => [
    title,
    count,
    metrics.n,
    rate(metrics.winRate),
    paint(metrics.returnPct),
    pct(metrics.drawdown, 2, false),
    money(metrics.equity),
  ];
  const sub = book.conflictDays
    ? "可发单时有 " +
      book.conflictDays +
      " 天多只通过，首次 " +
      book.firstConflict +
      "。顺序反转后期末权益相差 " +
      money(Math.abs(a.equity - b.equity)) +
      "。"
    : "可发单时没有多只同时通过，两种顺序走同一条路径。";
  return (
    details(
      "同日顺序对结果有多大影响",
      accountCurve(
        book.days.map((r, i) => [r.date, r.equityPct, book.alternate.returns[i]]),
        "代码升序",
        a.returnPct,
        "反序复算",
        b.returnPct,
      ) +
        table(
          ["同日优先顺序", "买入", "平仓", "胜率", "累计收益", "最大回撤", "期末权益"],
          [item("代码升序", a, book.buys), item("反序复算", b, book.alternate.buys)],
          "两种固定顺序的独立账户",
        ) +
        note("反序从首日重新模拟，只检查顺序敏感性。不会挑收益较高的一组替换升序结果。"),
      false,
      "book-curve",
    ) + note(sub)
  );
}

function members(book) {
  return details(
    "各标的贡献与入选次数",
    table(
      ["代码 · 名称", "原始触发", "通过条件", "选中", "实际买入", "已平仓", "平仓胜率", "已实现盈亏"],
      book.rows.map((r) => [
        h(r.code + " · " + r.name),
        r.trials,
        r.passed,
        r.chosen,
        r.buys,
        r.n,
        rate(r.winRate),
        cashPnL(r.pnl),
      ]),
      "每只 ETF 在同一账户内的贡献",
    ) +
      note(
        "选中含待执行、预算不足与未成交。原始触发只核对入场日和原策略条件，尚未考虑账户仓位、冷却与开仓次数。",
      ),
  );
}

function exclusions(s) {
  const omitted = s.screen.rows.filter((r) => r.skipped);
  if (!omitted.length) return "";
  return (
    note("已排除 " + omitted.length + " 只。只看全期可比标的可能遗漏中途退出的 ETF，存在幸存者偏差。", "warn") +
    details(
      "查看未纳入原因",
      table(
        ["代码", "原因"],
        omitted.map((r) => [h(r.code), h(r.skipped)]),
        "未纳入整池的标的",
      ),
    )
  );
}

function dailyLabel(book, day) {
  const o = first(book, day.order);
  if (o) return label(o) + (o.qty ? " " + o.qty + " 份" : " · " + block.small);
  if (day.held) return "持有 " + day.held;
  return block[day.reason] ?? "—";
}

function records(s, book) {
  const view = s.screen.ledger;
  const source = {
    actions: () => [
      book.orders,
      ["信号日", "收盘委托", "份额", "初始原因", "执行日", "结果", "成交价", "佣金"],
      (o) => [
        h(o.signal),
        h(label(o)),
        num(o.qty, 0),
        h(block[o.reason]),
        o.execution ?? "—",
        tag(outcome(o), filled(o) ? "ok" : "warn"),
        compact(o.price, 4),
        money(o.fee),
      ],
    ],
    ties: () => [
      book.days.filter((d) => d.chosen && d.candidates.length > 1),
      ["收盘日", "优先代码", "其余同期通过", "原策略样本", "当时胜率", "去最大盈利后", "所选委托"],
      (d) => [
        d.date,
        h(d.chosen),
        h(names(d.candidates.slice(1))),
        d.proof.n,
        rate(d.proof.winRate),
        money(d.proof.withoutTop),
        h(outcome(first(book, d.order))),
      ],
    ],
    trades: () => [
      book.trades,
      ["代码", "买入日", "卖出日", "持有日", "平仓原因", "分红", "佣金", "盈亏", "收益率"],
      (t) => [
        h(t.code),
        t.entry,
        t.exit,
        t.days,
        h(block[t.reason]),
        money(t.dividends),
        money(t.commission),
        cashPnL(t.pnl),
        paint(t.returnPct),
      ],
    ],
    income: () => [
      book.events,
      ["日期", "代码", "类型", "登记日", "到账日", "份额", "金额"],
      (v) => [v.date, h(v.code), eventName[v.type], v.record_date, v.pay_date, num(v.qty, 0), money(v.amount)],
    ],
    days: () => [
      book.days,
      ["日期", "收盘判断", "收盘持仓", "现金", "应收", "权益", "通过条件", "次日剩余次数"],
      (d) => [
        d.date,
        h(dailyLabel(book, d)),
        h(d.held || "—"),
        money(d.cash),
        money(d.receivable),
        money(d.equity),
        h(names(d.candidates)),
        book.rule.entries - d.used,
      ],
    ],
  };
  const [items, headers, cells] = source[view]();
  const list = [...items].reverse();
  return panel(
    heading(
      "共用账户记录",
      flex(exported("逐日账 CSV", "days") + exported("委托 CSV", "orders") + exported("平仓 CSV", "trades")),
      "同日冲突 " +
        book.conflictDays +
        " 天 · 次数用尽阻止开仓 " +
        book.quotaDays +
        " 天 · 有候选但已持仓 " +
        book.heldDays +
        " 天",
    ) +
      tabs(lists, view, "etf-ledger", "etf-switch") +
      (items.length
        ? table(headers, slice(list, s).map(cells), lists[view] + "明细", "book-table") + pager(s, items.length)
        : empty("当前区间没有" + lists[view] + "记录")) +
      note("页面按日期倒序，导出按正序保留完整区间。信号日只记录当日判断，开盘成交结果归入执行日。"),
    "etf-records",
  );
}

function followUp(s) {
  const report = s.screen.poolFollow;
  const title = heading(
    "共用账户续验",
    flex(
      btn("etf-pool-save", "冻结当前观察池", { icon: "freeze" }) +
        btn("etf-pool-open", "导入观察池冻结文件", { icon: "upload" }) +
        (report ? btn("etf-pool-report", "导出账户续验", { icon: "down" }) : ""),
    ),
    "当前方案截至 " + s.result.to + "。保留原行情并延长研究区间，再导入本机保存的冻结文件。",
  );
  if (!report)
    return title + note("续验锁定同期可比成员、基准和入场条件。保留原持仓、分红和挂单。事先看过后续行情时，仅作历史复核。");
  const { primary: a, reverse: b, checkpoint: file, outside } = report;
  const { codes, request, rule } = file;
  const summary =
    (file.simulated ? "合成示例" : "本地数据") + " · 冻结于 " + request.end + " · 新增 " + a.window.sessions + " 个交易日";
  const stats = "升序账户新信号平仓 " + a.sample.n + " 笔，盈利 " + a.sample.wins + " 笔。";
  return (
    title +
    `<div class="etf-verdict" data-pool-follow><strong>${h(summary)}</strong><small>${h(stats + checkpointNotes(a, rule))}</small></div>` +
    (!report.sameSettings ? note("当前设置与原文件不同。以下只复算冻结时的区间起点、基准、策略与成本。", "warn") : "") +
    note("沿用 " + codes.length + " 只 ETF，基准 " + request.code + "。新增区间升序账户同日冲突 " +
      report.conflicts.length + " 次，因频次限制跳过 " + report.quota + " 次。降序账户仅改变同日优先级。") +
    (report.missing || report.suspended
      ? note("新增区间有 " + report.missing + " 日缺少部分或全部报价，" + report.suspended + " 日有停牌。请核对数据。", "warn")
      : "") +
    details("冻结成员与未纳入标的", note("原顺序 · " + names(codes)) + note("本次数据中未纳入续验 · " + names(outside))) +
    followTables(file, a, b, a.window.net - b.window.net)
  );
}

export function portfolioView(s) {
  const book = active(s);
  const buttons = btn("etf-individual", "返回单只观察") + btn("etf-settings", "调整条件", { icon: "cog" });
  const subtitle =
    (s.info.simulated ? "合成示例" : "导入行情模拟") +
    " · 一份本金 " +
    money(s.result.request.settings.capital) +
    " · 一个仓位 · 同期可比 " +
    book.rows.length +
    " / " +
    s.screen.rows.length +
    " 只 · 全池每 252 日最多开仓 " +
    book.rule.entries +
    " 次";
  return (
    '<section class="etf-board etf-book">' +
    heading("共用账户", flex(buttons), subtitle) +
    exclusions(s) +
    overview(s, book) +
    panel(followUp(s), "book-follow") +
    panel(
      heading(
        "同日通过，按代码升序选第一只",
        "",
        "使用全部同期标的，单只观察的搜索和筛选不改变成员。首选未成交时不递补。",
      ) +
        sensitivity(book) +
        members(book),
      "book-check",
    ) +
    records(s, book) +
    "</section>"
  );
}

export function portfolioCSV(s, kind) {
  const book = active(s);
  const { minimum, rate, floor, drawdown, entries } = book.rule;
  const header = [
    "账户标识",
    "原筛选标识",
    "样本性质",
    "本金",
    "优先级",
    "最少平仓",
    "最低胜率%",
    "最低区间下限%",
    "回撤上限%",
    "每252日开仓上限",
  ];
  const meta = [
    book.key,
    book.screenKey,
    s.info.simulated ? "合成示例" : "导入数据",
    s.result.request.settings.capital,
    "代码升序",
    minimum,
    rate,
    floor,
    drawdown,
    entries,
  ];
  const output = (columns, rows) =>
    csv(
      [...header, ...columns],
      rows.map((r) => [...meta, ...r]),
    );
  if (kind === "trades")
    return output(
      [
        "代码",
        "入场信号日",
        "买入日",
        "退出信号日",
        "卖出日",
        "平仓原因",
        "持有日",
        "份额",
        "买入价",
        "卖出价",
        "现金支出",
        "现金收入",
        "分红",
        "佣金",
        "滑点成本",
        "净盈亏",
        "收益率%",
        "买单",
        "卖单",
      ],
      book.trades.map((t) => [
        t.code,
        t.signal,
        t.entry,
        t.exitSignal,
        t.exit,
        block[t.reason],
        t.days,
        t.qty,
        t.buy,
        t.sell,
        t.paid,
        t.received,
        t.dividends,
        t.commission,
        t.slippage,
        t.pnl,
        t.returnPct,
        t.buyOrder,
        t.sellOrder,
      ]),
    );
  if (kind === "orders")
    return output(
      [
        "委托编号",
        "代码",
        "信号日",
        "方向",
        "初始原因",
        "份额",
        "买入限价",
        "预算",
        "执行日",
        "结果",
        "开盘价",
        "成交价",
        "金额",
        "佣金",
        "滑点成本",
      ],
      book.orders.map((o) => [
        o.id,
        o.code,
        o.signal,
        side(o),
        block[o.reason],
        o.qty,
        o.limit,
        o.budget,
        o.execution,
        outcome(o),
        o.open,
        o.price,
        o.gross,
        o.fee,
        o.slip,
      ]),
    );
  check(kind === "days", "未知账户记录");
  return output(
    [
      "日期",
      "复核日",
      "缺报价数",
      "停牌数",
      "原始触发数",
      "条件通过代码",
      "开仓限制",
      "次日剩余次数",
      "收盘判断",
      "当日发单",
      "当日执行",
      "执行结果",
      "持仓代码",
      "份额",
      "可用现金",
      "应收分红",
      "持仓市值",
      "账户权益",
      "已实现盈亏",
      "浮动盈亏",
      "累计佣金",
      "累计滑点成本",
      "分红确认",
      "分红到账",
      "累计收益率%",
      "回撤%",
      "反序累计收益率%",
      "选中代码",
      "选中原策略样本数",
      "盈利笔数",
      "胜率%",
      "区间下限%",
      "剔除最大盈利后",
      "原策略回撤%",
      "末笔平仓日",
    ],
    book.days.map((d, i) => {
      const execution = first(book, d.execution),
        p = d.proof;
      return [
        d.date,
        d.review ? "是" : "否",
        d.missing,
        d.suspended,
        d.signals,
        names(d.candidates),
        block[d.block],
        entries - d.used,
        dailyLabel(book, d),
        d.order,
        d.execution,
        execution ? outcome(execution) : "",
        d.held,
        d.qty,
        d.cash,
        d.receivable,
        d.market,
        d.equity,
        d.realized,
        d.floating,
        d.fees,
        d.slippage,
        d.income,
        d.paid,
        d.equityPct,
        d.drawdown,
        book.alternate.returns[i],
        d.chosen,
        p?.n,
        p?.wins,
        p?.winRate,
        p?.interval?.[0],
        p?.withoutTop,
        p?.drawdown,
        p?.lastExit,
      ];
    }),
  );
}
