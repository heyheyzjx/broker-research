// Append is deliberately narrower than replacement. A changed instrument,
// calendar correction or historical restatement needs a separate full snapshot.
import { check, fields, dateOf, timeOf } from "./common.js?v=028d5d23d73b";
import { parseCSV } from "./csv.js?v=41569def0cba";

export function appendDays(current, result, input) {
  fields(input, ["format", "files", "confirmed", "base"], "追加交易日");
  check(current && result && current.info.dataId === input.base, "请先核对当前数据后再追加交易日");
  const old = current.data;
  const last = current.info.to;
  check(input.confirmed === true, "请确认来源、未复权口径、分红和标的存续状态");
  check(result.to === last, "请先将原方案运行到当前数据的最后一个交易日 " + last);
  const files = fields(input.files, ["calendar", "bars", "dividends", "factors"], "新增文件");
  const read = (kind) => (files[kind] == null ? [] : parseCSV(files[kind], kind));
  const dates = read("calendar").map((r) => dateOf(r.date, "新增交易日历"));
  const bars = read("bars");
  check(dates.length && bars.length, "请提供独立的新增交易日历和日线");
  check(
    dates.every((d) => d > last),
    "新增日历只能包含 " + last + " 之后的日期。更正旧记录请重新导入完整数据",
  );
  const dividends = read("dividends");
  const factors = read("factors");
  for (const row of [...bars, ...dividends]) {
    if (old.instruments.length === 1 && !row.code) row.code = old.instruments[0].code;
  }
  check(
    bars.every((r) => dateOf(r.date, "新增日线") > last),
    "不能用追加文件改动历史日线或补录历史修订",
  );
  check(
    dividends.every((r) => dateOf(r.record_date, "登记日") > last),
    "历史分红须随完整快照重新核对",
  );
  // Announcements may predate the observation. Only information first available
  // after the previous calendar can be added without changing prior decisions.
  for (const row of [...dividends, ...factors]) {
    check(
      timeOf(row.available_at, "新增资料可用时间").slice(0, 10) > last,
      "分红或指标在原截止日之前已可用，请核对原始快照或重新完整导入",
    );
  }
  const through = dates.reduce((max, day) => (day > max ? day : max));
  return {
    ...old,
    calendar: old.calendar.concat(dates),
    instruments: old.instruments.map((item) => (item.end === last ? { ...item, end: through } : item)),
    bars: old.bars.concat(bars),
    dividends: old.dividends.concat(dividends),
    factors: old.factors.concat(factors),
  };
}

export function verifyAppend(current, result, next) {
  const before = current.info,
    after = next.info;
  const original = next.run(result.request);
  check(
    original.stamp.history === result.stamp.history && original.stamp.resultId === result.stamp.resultId,
    "旧区间的资料或成交发生变化，已保留原方案",
  );
  const request = next.request({ ...result.request, end: after.to });
  check(request.start === result.from && request.end === after.to, "当前标的无法覆盖新增区间，请核对存续日期");
  return {
    first: next.data.calendar[before.days],
    last: after.to,
    oldEnd: before.to,
    days: after.days - before.days,
    instruments: after.summaries.filter((row) => row.last > before.to).length,
    bars: next.data.bars.length - current.data.bars.length,
    dividends: next.data.dividends.length - current.data.dividends.length,
    factors: next.data.factors.length - current.data.factors.length,
    code: request.code,
    start: request.start,
  };
}
