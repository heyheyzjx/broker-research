import { candidates } from "./research.js?v=73cf4d2f108e";
import { limits, pairedAccounts } from "./screen.js?v=dd112aa12958";
import { check, dateOf, fields, integer, number, clone, idFor } from "./common.js?v=028d5d23d73b";
import { datesFor } from "./data.js?v=8b84e139099c";
import { indicatorGrids } from "./cohorts.js?v=141a0a384ef7";
import { createRecipe, normalizeRecipe } from "./modules.js?v=ba8140e1594e";
import { moduleTrials, moduleRequest, trialSummary } from "./module-trials.js?v=d20aadb8d289";

// Imported instrument rows do not contain a verified underlying asset type.
// Reject incompatible identifiers and require confirmation for the actual product.
// A simulated dataset flag alone must not waive the product check for a real ticker.
export function scopeKind(row) {
  if (/^SAMPLE-\d+$/.test(row.code) && row.venue === "模拟") return "example";
  const code = row.code.match(/^(?:(SH|SZ)\.?)?((?:5[168]\d|159)\d{3})(?:\.(SH|SZ|XSHG|XSHE))?$/);
  if (!code || (code[1] && code[3]) || /^(?:511|513|518|519|510900)/.test(code[2])) return "other";
  const sh = code[2].startsWith("5");
  const market = sh
    ? ["SH", "XSHG", "SSE", "上交所", "上海", "沪市"]
    : ["SZ", "XSHE", "SZSE", "深交所", "深圳", "深市"];
  if (
    ![...market, "CN", "沪深", "沪深交易所"].includes(row.venue.toUpperCase()) ||
    !market.includes(code[1] || code[3] || market[0])
  )
    return "other";
  if (
    /QDII|REITS?|联接|H股|S&?P500|贵金属(?!股)|中概|沪港深|恒指|港通|纳斯达克|纳指|标普|道琼斯|港股|恒生|香港|跨境|美股|日经|德国|越南|海外|货币|现金管理|国债|债券|转债|短债|信用债|政金债|同业存单|商品|黄金(?!股)|白银|原油|豆粕|有色期货/i.test(
      row.name.normalize("NFKC").replace(/\s+/g, ""),
    )
  )
    return "other";
  return "confirm";
}

function context(lab, result, scope) {
  fields(scope, ["code", "start", "end", "confirmed"], "工坊样本");
  const row = lab.info.summaries.find((x) => x.code === scope.code);
  check(row && scopeKind(row) !== "other", "仅对沪深场内 A 股股票 ETF 或演示标的开放");
  check(scopeKind(row) === "example" || scope.confirmed === true, "请先核对标的是否为 A 股股票 ETF");
  const days = datesFor(lab.data, row.code);
  const from = dateOf(scope.start, "起始日"),
    to = dateOf(scope.end, "截止日");
  const start = days.find((d) => d >= from),
    end = days.findLast((d) => d <= to);
  check(start && end && start <= end, "所选区间没有该标的的交易日");
  return { request: { ...result.request, code: row.code, start, end } };
}

function comparison(lab, result, args) {
  fields(args, ["scope", "recipe", "limits"], "组合回测");
  const current = context(lab, result, args.scope);
  const request = lab.request(moduleRequest(current, args.recipe, lab.info.factors));
  return { current, request };
}

export function testCombination(lab, result, args, progress) {
  const { current, request } = comparison(lab, result, args);
  const report = moduleTrials(lab, current, { recipe: args.recipe, limits: args.limits }, progress);
  return { ...report, request };
}

// Isolate the predicate from its intended role. A risk condition is tested
// as an event too, so a negative subsequent return can be informative.
export function testIndicator(lab, result, args) {
  fields(args, ["scope", "item", "interval"], "单项检验");
  const current = context(lab, result, args.scope);
  const recipe = normalizeRecipe({
    ...createRecipe("blank"),
    name: "单项观察",
    interval: args.interval,
    items: [args.item],
  });
  const item = recipe.items[0];
  recipe.items = [{ ...item, layer: "entry", enabled: true }];
  const report = lab.run(moduleRequest(current, recipe, lab.info.factors));
  const name = report.request.policy.layers.entry.rules[0].left;
  const observations = report.days.map((d) => {
    const valid = !["suspended", "unavailable"].includes(d.status);
    return { date: d.date, value: valid ? d.values[name] : null, pass: valid ? d.checks.entry.pass : null };
  });
  return {
    code: report.code,
    from: report.from,
    to: report.to,
    item,
    interval: recipe.interval,
    clock: report.request.settings.clock,
    days: observations.length,
    trail: observations.slice(-60),
    horizons: [5, 20, 60].map((horizon) => {
      // Select the first phase before looking at outcomes. Missing observations
      // never promote the next date into the sample.
      const { overall, step, rows, sensitivity } = indicatorGrids(report, horizon);
      return { horizon, ...overall, step, rows, sensitivity };
    }),
  };
}

// Keep the price tape and first funding date fixed. Shifting the beginning of
// the selected interval instead would discard some of the common risk period.
export function reviewStarts(lab, result, args, progress = () => {}) {
  const { request } = comparison(lab, result, args);
  const rule = limits(args.limits);
  const days = datesFor(lab.data, request.code);
  const count = days.indexOf(request.end) - days.indexOf(request.start) + 1;
  const variants = candidates(request, { kind: "phase" }).slice(0, count);
  lab.work = 0;
  const rows = [];
  for (const { request: variant, x: offset } of variants) {
    const { settings } = variant;
    const pair = pairedAccounts(lab, lab.request(variant), rule, false);
    const first = pair.reference.days[offset]?.date;
    check(first, "复核日期超出所选区间");
    rows.push({ offset, first, ...trialSummary(pair, settings) });
    progress(rows.length, variants.length);
  }
  return rows;
}

// Keep the five neighbouring settings in the training interval only. The
// second operation has no parameter picker and evaluates only the frozen draft.
const frozen = new WeakMap();
export function trainVariants(lab, result, args, progress = () => {}) {
  frozen.delete(result);
  fields(args, ["scope", "recipe", "limits", "axis", "step", "reserve"], "留段检验");
  const current = context(lab, result, args.scope);
  const recipe = normalizeRecipe(args.recipe);
  const rule = limits(args.limits);
  const { code, start, end } = current.request;
  const days = datesFor(lab.data, code).filter((d) => d >= start && d <= end);
  const reserve = integer(args.reserve, 20, 2500, "预留交易日");
  check(days.length - reserve >= 60, "训练段至少需要 60 个交易日，请延长样本或缩短预留期");
  const cutoff = days.at(-reserve - 1),
    next = days.at(-reserve);
  const index = recipe.items.findIndex((item, i) => item.enabled && args.axis === String(i));
  check(index >= 0, "请选择已启用的条件");
  const step = number(args.step, 0.000001, 1e9, "阈值间距");
  const original = recipe.items[index].right;
  const rows = [];
  const values = new Set();
  lab.work = 0;
  let target;
  for (const move of [-2, -1, 0, 1, 2]) {
    const candidate = clone(recipe);
    const value = move === 0 ? original : Number((original + step * move).toPrecision(15));
    check(!values.has(value), "阈值间距过小");
    values.add(value);
    candidate.items[index].right = value;
    const request = lab.request({ ...moduleRequest(current, candidate, lab.info.factors), end: cutoff });
    if (move === 0) target = { ...request, start: next, end };
    const pair = pairedAccounts(lab, request, rule, false);
    rows.push({ move, value, ...trialSummary(pair, request.settings) });
    progress(rows.length, 5);
  }
  const id = idFor({ target, cutoff, rule, index, step });
  frozen.set(result, { id, target, rule });
  return { id, code, start, cutoff, next, end, reserve, rule, index, step, rows, settings: target.settings };
}
export function revealValidation(lab, result, args) {
  fields(args, ["id"], "留段验证");
  const saved = frozen.get(result);
  check(saved && args.id === saved.id, "组合或样本已变化，请重新运行训练段");
  const { target, rule } = saved;
  lab.work = 0;
  const pair = pairedAccounts(lab, target, rule, false);
  return trialSummary(pair, target.settings);
}
