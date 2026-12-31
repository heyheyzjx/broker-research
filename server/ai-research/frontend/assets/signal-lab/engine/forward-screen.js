// A small checkpoint binds the chosen ETF, the information known at its
// decision clock, both ledgers and the screen. This is a consistency check,
// not proof of when the file was saved or whether someone saw later data.
import { ENGINE, check, fields, stable, idFor, round } from "./common.js?v=028d5d23d73b";
import { historyId } from "./data.js?v=651ec9bc4559";
import { tradeSummary } from "./analytics.js?v=f22181957f40";
import { accountWindow } from "./segments.js?v=61da07cefc1f";
import { carryLedger } from "./carry.js?v=df35e6cc327f";
import { activeScreen, limits, pairedAccounts } from "./screen.js?v=16d1419ceb36";

const format = "lab-etf-checkpoint/1";

function boundary(book, last) {
  const day = book.days[last];
  const order = day.order ? book.orders[day.order - 1] : null;
  // The record for that order can acquire an execution on the next day.
  // Its later status, price and fee must not enter the checkpoint.
  const pending = order?.qty ? { side: order.side, qty: order.qty, signal: order.signal, limit: order.limit } : null;
  const path = book.days
    .slice(0, last + 1)
    .map((d) => [
      d.date,
      d.equity,
      d.cash,
      d.receivable,
      d.qty,
      d.closed,
      d.decision,
      d.reason,
      d.order,
      d.execution,
      d.benchmark,
    ]);
  return { equity: day.equity, qty: day.qty, pending, path: idFor(path) };
}

function checkpoint(lab, request, rule, pair, last) {
  const cutoff = request.end;
  const body = {
    format,
    engine: ENGINE,
    simulated: lab.data.simulated,
    cutoff,
    request,
    rule,
    history: historyId(lab.data, request.code, cutoff, request.settings.clock),
    base: boundary(pair.reference, last),
    filtered: boundary(pair.account, last),
    evidence: idFor(pair.records.filter((r) => r.index <= last)),
  };
  return { ...body, id: idFor(body) };
}

export function saveScreen(lab, result, input) {
  const { request, rule } = activeScreen(lab, result, input);
  const pair = pairedAccounts(lab, request, rule, true);
  return checkpoint(lab, request, rule, pair, pair.account.days.length - 1);
}

export function review(book, request, start) {
  const cutoff = book.days[start - 1].date;
  const window = accountWindow({ ...book, request }, start);
  const closed = book.trades.filter((t) => t.signal > cutoff);
  const orders = book.orders.filter((o) => o.side === "buy" && o.signal > cutoff);
  const filled = orders.filter((o) => o.status === "filled").length;
  const pending = orders.filter((o) => o.status === "pending").length;
  const tooSmall = orders.filter((o) => !o.qty).length;
  const missed = {};
  for (const order of orders) {
    if (order.qty && !["filled", "pending"].includes(order.status)) {
      missed[order.status] = (missed[order.status] || 0) + 1;
    }
  }
  const open = filled - closed.length;
  check(
    (open === 0 || (open === 1 && window.qty > 0)) && closed.length + window.carried === window.n,
    "续验仓位与成交记录不一致",
  );
  const sample = tradeSummary(closed, 1);
  const { groups, carried } = carryLedger(book, {
    cutoff,
    start: window.from,
    end: window.until,
    opening: window.opening,
    closing: window.closing,
    entryQty: window.startQty,
    pending: window.enteringOrder,
    crossing: window.carried,
    later: sample,
    window,
  });
  check(groups.fresh.lots === filled, "续验新增买入与持仓归属不一致");
  return {
    window,
    carried,
    sample,
    attributionCents: { held: groups.held.net, queued: groups.queued.net, fresh: groups.fresh.net },
    closed,
    orders,
    missed,
    entries: {
      admitted: orders.length,
      submitted: orders.length - tooSmall,
      tooSmall,
      filled,
      open,
      pending,
      failed: orders.length - tooSmall - filled - pending,
    },
  };
}

export function extendScreen(lab, result, input) {
  fields(input, ["key", "code", "file"], "筛选续验");
  const { key, code, file } = input;
  const { request: active, rule: activeRule } = activeScreen(lab, result, { key, code });
  fields(
    file,
    ["format", "engine", "simulated", "cutoff", "request", "rule", "history", "base", "filtered", "evidence", "id"],
    "低频冻结文件",
  );
  const { id, ...body } = file;
  check(file.format === format && file.engine === ENGINE && id === idFor(body), "低频冻结记录不完整或版本不匹配");
  const request = lab.request(file.request),
    rule = limits(file.rule);
  check(request.code === active.code, "请先在观察池选择冻结标的 " + request.code);
  check(request.end === file.cutoff && request.end < active.end, "请先把研究截止日移至冻结日之后并重新运行");
  const continued = lab.request({ ...request, end: active.end });
  const pair = pairedAccounts(lab, continued, rule, true);
  const last = pair.account.days.findIndex((d) => d.date === file.cutoff);
  check(last >= 0 && last < pair.account.days.length - 1, "续验区间没有新增交易日");
  check(
    stable(checkpoint(lab, request, rule, pair, last)) === stable(file),
    "冻结日前的数据、条件或回放有变，请核对原始行情、交易日及规则",
  );
  const base = review(pair.reference, continued, last + 1),
    filtered = review(pair.account, continued, last + 1);
  const tests = pair.records.filter((r) => r.index > last);
  check(tests.filter((r) => !r.fails.length).length === filtered.entries.admitted, "续验筛选与委托记录不一致");
  return {
    format: "lab-etf-followup/1",
    checkpoint: file,
    end: continued.end,
    sameSettings: stable(rule) === stable(activeRule) && stable({ ...request, end: active.end }) === stable(active),
    base,
    filtered,
    tests,
    difference: round(filtered.window.net - base.window.net),
    history: historyId(lab.data, continued.code, continued.end, continued.settings.clock),
  };
}
