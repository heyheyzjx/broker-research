// A later search may have a different investable universe. Replay only the
// original cohort, using the active study solely for its new closing date.
import { ENGINE, check, codeOf, fields, idFor, list, stable } from "./common.js?v=028d5d23d73b";
import { historyId } from "./data.js?v=651ec9bc4559";
import { poolInputs, limits } from "./screen.js?v=2c6e18e973fe";
import { replayPool } from "./portfolio.js?v=e11cb7e26047";
import { review } from "./forward-screen.js?v=d4c347765f8d";

const format = "lab-etf-pool-checkpoint/1";
const order = "one-slot-ascending/1";

function closeAt(book, i) {
  const { equity, cash, receivable, held, qty, used, order } = book.days[i];
  const ticket = book.orders[order - 1];
  // The order at the boundary may have acquired an execution after it.
  const pending = ticket?.qty
    ? { code: ticket.code, side: ticket.side, qty: ticket.qty, signal: ticket.signal, limit: ticket.limit }
    : null;
  // Before the first conflict the reverse run may share the primary rows.
  // Their optional display evidence is attached only to the primary replay.
  const path = idFor(book.days.slice(0, i + 1).map(({ proof, ...row }) => row));
  return { path, equity, cash, receivable, held, qty, used, pending };
}

function histories(lab, request, codes) {
  return codes.map((code) => historyId(lab.data, code, request.end, request.settings.clock));
}

function snapshot(lab, request, rule, codes, { book, alternate }, i) {
  const body = {
    format,
    engine: ENGINE,
    order,
    simulated: lab.info.simulated,
    request,
    rule,
    codes,
    history: histories(lab, request, codes),
    primary: closeAt(book, i),
    reverse: closeAt(alternate, i),
  };
  return { ...body, id: idFor(body) };
}

export function savePool(lab, result, input, progress) {
  const pool = poolInputs(lab, result, input);
  const codes = pool.requests.map((r) => r.code);
  const books = replayPool(lab, result, pool, progress);
  return snapshot(lab, result.request, pool.rule, codes, books, result.days.length - 1);
}

export function extendPool(lab, result, input, progress) {
  fields(input, ["key", "file"], "共用账户续验");
  const active = poolInputs(lab, result, { key: input.key });
  const file = input.file;
  fields(
    file,
    ["format", "engine", "order", "simulated", "request", "rule", "codes", "history", "primary", "reverse", "id"],
    "共用账户冻结文件",
  );
  const { id, ...body } = file;
  check(
    file.format === format && file.engine === ENGINE && file.order === order && id === idFor(body),
    "请使用完整、同版本的共用账户冻结文件",
  );
  const codes = list(file.codes, 80, "冻结成员", 1);
  check(
    codes.includes(file.request?.code) && codes.every((c, i) => codeOf(c, "成员") === c && (!i || codes[i - 1] < c)),
    "冻结成员顺序或基准有误",
  );
  const current = new Set(lab.info.summaries.map((r) => r.code));
  const missing = codes.filter((c) => !current.has(c));
  check(!missing.length, "当前数据缺少冻结成员 " + missing.join("、"));
  const request = lab.request(file.request);
  const rule = limits(file.rule);
  check(request.end === file.request.end && request.end < result.to, "请保留冻结日并将研究截止日移至其后");
  const requests = codes.map((code) => {
    const req = lab.request({ ...request, code, end: result.to });
    check(req.start === request.start && req.end === result.to, "原成员无法覆盖续验区间，请检查起止日", code);
    return req;
  });
  const continued = lab.run(requests.find((r) => r.code === request.code));
  const last = continued.days.findIndex((d) => d.date === request.end);
  check(last >= 0 && last < continued.days.length - 1, "续验区间没有新增交易日");
  const books = replayPool(lab, continued, { requests, rule }, progress);
  check(
    stable(snapshot(lab, request, rule, codes, books, last)) === stable(file),
    "冻结时的成员资料、交易日、规则或资金路径有变，请核对原始数据",
  );
  const after = (book) => {
    const result = review(book, continued.request, last + 1);
    // A pooled day has no single underlying for the 20-session event study.
    // Keep actual entry and trade counts, never export a fictitious zero.
    result.window.sample = null;
    return result;
  };
  const primary = after(books.book);
  const reverse = books.alternate === books.book ? primary : after(books.alternate);
  const days = books.book.days.slice(last + 1);
  return {
    format: "lab-etf-pool-followup/1",
    checkpoint: file,
    end: result.to,
    history: histories(lab, continued.request, codes),
    sameSettings: stable(continued.request) === stable(result.request) && stable(rule) === stable(active.rule),
    outside: [...current].filter((c) => !codes.includes(c)).sort(),
    conflicts: books.conflicts.filter((day) => day > request.end),
    missing: days.filter((d) => d.missing).length,
    suspended: days.filter((d) => d.suspended).length,
    quota: days.filter((d) => d.block === "quota").length,
    primary,
    reverse,
  };
}
