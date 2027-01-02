import {
  ENGINE,
  check,
  fields,
  number,
  integer,
  choice,
  list,
  flag,
  clone,
  stable,
  idFor,
  dateOf,
  round,
  own,
  codeOf,
} from "./common.js?v=028d5d23d73b";
import { historyId, manifest, normalize, tape, datesFor } from "./data.js?v=8b84e139099c";
import { evaluate } from "./formulas.js?v=fa72b92035b1";
import { model, settings, signals, layers, layerKeys, ruleLabel, orderFields } from "./policy.js?v=019038348ccf";
import { simulate } from "./matching.js?v=48eec8d683e9";
import { pressureAccount, pressureDifference, pressureLimit, pressureTerms } from "./cost-pressure.js?v=0e2372b28194";
import { tradeSummary, performance, funnel, signalSample } from "./analytics.js?v=87029b430ac4";
import { accountWindow } from "./segments.js?v=a9f0998bc439";

function normalizeRun(data, raw) {
  fields(raw, ["code", "start", "end", "policy", "settings"], "研究参数");
  const code = codeOf(raw.code, "研究标的");
  const sessions = datesFor(data, code);
  const from = dateOf(raw.start || sessions[0], "回测起点");
  const through = dateOf(raw.end || sessions.at(-1), "观察截止");
  const start = sessions.find((d) => d >= from),
    end = sessions.findLast((d) => d <= through);
  check(from <= through && start && end && start <= end, "区间与标的有效交易日没有交集", code);
  const names = [...new Set(data.factors.filter((f) => f.code === code || f.code === "*").map((f) => f.name))];
  const policy = model(raw.policy, names);
  return { code, start, end, policy, settings: settings(raw.settings) };
}
const pick = (r) => ({ ...r, policy: clone(r.policy), settings: { ...r.settings } });
export function firstDifference(base, variant) {
  const listA = base.orders,
    listB = variant.orders;
  for (let i = 0; i < Math.max(listA.length, listB.length); i++) {
    const a = listA[i],
      b = listB[i];
    if (
      !a ||
      !b ||
      a.side !== b.side ||
      a.signal !== b.signal ||
      a.execution !== b.execution ||
      a.status !== b.status
    ) {
      return { day: [a?.signal, b?.signal].filter(Boolean).sort()[0], base: a ?? null, other: b ?? null };
    }
  }
  return null;
}
export function ablations(req) {
  const variants = [];
  for (const k of layerKeys) {
    const rules = req.policy.layers[k].rules;
    rules.forEach((r, i) => {
      if (!r.enabled) return;
      const q = pick(req);
      q.policy.layers[k].rules[i].enabled = false;
      const allEntryRemoved = k === "entry" && !q.policy.layers[k].rules.some((v) => v.enabled);
      if (allEntryRemoved)
        q.policy.layers[k].rules = [{ left: "close", op: "gt", right: 0, days: 1, weight: 1, enabled: true }];
      variants.push({
        title: layers[k] + " · 停用 " + ruleLabel(r) + (allEntryRemoved ? "（入场放行）" : ""),
        request: q,
      });
    });
  }
  return variants;
}
function tune(request, key, value) {
  const changed = pick(request);
  const params = changed.policy.parameters;
  if (key.startsWith("param.") && own(params, key.slice(6))) params[key.slice(6)] = value;
  else {
    check(own(orderFields, key), "选择可调整的数值参数");
    changed.settings[key] = value;
    if (key === "interval") check(request.settings.offset < value, "复核间隔不能小于或等于当前偏移，请先把偏移设为 0");
  }
  return changed;
}
function fieldName(k) {
  return k.startsWith("param.") ? k.slice(6) : orderFields[k]?.[0] || k;
}
export function candidates(req, config) {
  if (config.kind === "ablation") return ablations(req);
  if (config.kind === "phase")
    return Array.from({ length: req.settings.interval }, (_, offset) => ({
      request: tune(req, "offset", offset),
      title: "首次偏移 " + offset + " 日",
      x: offset,
    }));
  if (config.kind === "parameters") {
    const { axis, axis2 } = config;
    check(
      typeof axis === "string" && (!axis2 || (typeof axis2 === "string" && axis !== axis2)),
      "两个轴应选择不同参数",
    );
    function values(v) {
      const ns = list(v, 12, "测试值", 1).map((n) => number(n, -1e10, 1e10, "测试值"));
      check(new Set(ns).size === ns.length, "请去除重复测试值");
      return ns;
    }
    const x = values(config.values),
      y = axis2 ? values(config.values2) : [null];
    check(x.length * y.length <= 60, "组合过多，单次至多 60 组");
    return y.flatMap((b) =>
      x.map((a) => {
        const q = tune(req, axis, a);
        return {
          title: fieldName(axis) + " " + a + (axis2 ? " · " + fieldName(axis2) + " " + b : ""),
          request: axis2 ? tune(q, axis2, b) : q,
          x: a,
          y: b,
        };
      }),
    );
  }
  if (config.kind === "cost") {
    return [0, 1.5, 2, 3].map((mult) => {
      const q = pick(req);
      for (const k of ["feeBps", "minimum", "slipTicks"]) {
        const precision = { feeBps: 10, minimum: 100, slipTicks: 1 }[k];
        // Settings have already passed the step check. Scale integer units so half steps round up.
        q.settings[k] = Math.round(Math.round(q.settings[k] * precision) * mult) / precision;
      }
      return { title: mult === 0 ? "零摩擦参考" : "费用与滑点 × " + mult, request: q, x: mult };
    });
  }
  if (config.kind === "universe") {
    check(new Set(config.codes).size === config.codes.length, "标的重复");
    return list(config.codes, 80, "标的", 1)
      .filter((c) => c !== req.code)
      .map((code) => ({ title: code, request: { ...req, code } }));
  }
  check(config.kind === "models", "未知实验类型");
  return list(config.models, 5, "对照策略", 1).map(({ policy, settings: cfg }) => ({
    title: policy.name,
    request: {
      ...req,
      policy,
      settings: { ...settings(cfg), ...sameCosts(req.settings) },
    },
  }));
}
function sameCosts(cfg) {
  return { capital: cfg.capital, feeBps: cfg.feeBps, minimum: cfg.minimum, slipTicks: cfg.slipTicks, clock: cfg.clock };
}
function runId(req, sourceId) {
  return idFor({ engine: ENGINE, request: req, history: sourceId });
}
function receipt(result) {
  return idFor({
    summary: result.stats,
    orders: result.orders,
    events: result.events,
    trades: result.trades,
    curve: result.days.map((r) => [
      r.date,
      r.equity,
      r.benchmark,
      r.decision,
      r.reason,
      r.order,
      r.execution,
      r.qualified,
    ]),
  });
}

export class Laboratory {
  constructor(raw) {
    this.data = normalize(raw);
    this.info = manifest(this.data);
    this.cache = new Map();
    this.tapes = new Map();
    this.work = 0;
  }
  request(req) {
    return normalizeRun(this.data, req);
  }
  prepare(req) {
    // The evaluation clock and the visible end are part of the cache key.
    const id = stable([req.code, req.settings.clock, req.end, req.policy]);
    if (this.cache.has(id)) return this.cache.get(id);
    const key = [req.code, req.settings.clock, req.end].join("|");
    if (!this.tapes.has(key)) {
      if (this.tapes.size >= 2) this.tapes.delete(this.tapes.keys().next().value);
      this.tapes.set(key, tape(this.data, req.code, req.settings.clock, req.end));
    }
    const series = this.tapes.get(key);
    const { metrics, labels, warmup, work } = evaluate(series, req.policy);
    this.work += work;
    check(this.work <= 240000000, "计算量超过本轮上限，请减少组合数或缩短区间");
    const states = signals(series, metrics, req.policy);
    const prepared = { tape: series, metrics, labels, warmup, states };
    const max = series.days.length > 5000 ? 1 : series.days.length > 2000 ? 2 : 5;
    while (this.cache.size >= max) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(id, prepared);
    return prepared;
  }
  quick(req, prepared = this.prepare(req)) {
    const result = simulate(prepared, req.settings, req.start, req.end, { compact: true });
    result.stats = performance(result, req.settings.capital);
    return result;
  }
  run(raw) {
    this.work = 0;
    const request = this.request(raw);
    const prepared = this.prepare(request);
    const result = simulate(prepared, request.settings, request.start, request.end);
    result.stats = performance(result, request.settings.capital);
    const history = historyId(this.data, request.code, request.end, request.settings.clock);
    const counts = funnel(result.days);
    const sufficient = Object.values(prepared.warmup).every((n) => n <= result.preheat);
    const proof = receipt(result);
    return {
      ...result,
      request,
      labels: prepared.labels,
      warmup: prepared.warmup,
      counts,
      sufficient,
      stamp: {
        engine: ENGINE,
        dataId: this.info.dataId,
        history,
        ruleId: idFor(request.policy),
        runId: runId(request, history),
        resultId: proof,
        simulated: this.info.simulated,
      },
    };
  }
  experiment(raw, config, notify = () => {}) {
    this.work = 0;
    const req = this.request(raw);
    const variants = [{ title: "当前方案", request: req }, ...candidates(req, config)];
    const results = [];
    let first = null,
      reference = null;
    for (const [i, v] of variants.entries()) {
      const terms = config.kind === "cost" ? pressureTerms(v.request.settings) : null;
      const skipped = terms && i ? pressureLimit(terms) : "";
      if (skipped) {
        results.push({ title: v.title, x: v.x, y: null, pressure: { terms }, skipped });
        notify(i + 1, variants.length);
        continue;
      }
      try {
        const q = this.request(v.request);
        const sim = this.quick(q);
        first ??= sim;
        const s = sim.stats;
        let pressure;
        if (terms) {
          const account = pressureAccount(sim, q.settings.capital);
          reference ??= account;
          pressure = { terms, ...pressureDifference(reference, account) };
        }
        results.push({
          title: v.title,
          x: v.x ?? null,
          y: v.y ?? null,
          request: q,
          stats: s,
          change: round(s.returnPct - first.stats.returnPct),
          difference: firstDifference(first, sim),
          ...(pressure ? { pressure } : {}),
          // The scan should not re-simulate (and re-prepare evicted series for) every symbol.
          ...(config.kind === "universe"
            ? {
                decision: sim.days.at(-1).decision,
                reason: sim.days.at(-1).reason,
                qualified: sim.days.reduce((n, d) => n + Number(d.qualified && d.review), 0),
              }
            : {}),
        });
      } catch (err) {
        if (!i || config.kind !== "universe" || err.name !== "ResearchError") throw err;
        results.push({ title: v.title, skipped: err.message });
      }
      notify(i + 1, variants.length);
    }
    return { kind: config.kind, results };
  }
  freeze(raw) {
    const result = this.run(raw);
    const packet = {
      format: "lab-freeze/1",
      engine: ENGINE,
      request: result.request,
      history: result.stamp.history,
      curve: result.stamp.resultId,
      cutoff: result.to,
      initialEquity: result.days.at(-1).equity,
    };
    return { ...packet, id: idFor(packet) };
  }
  extend(record, through = null) {
    fields(record, ["format", "engine", "request", "history", "curve", "cutoff", "initialEquity", "id"], "冻结文件");
    const { id, ...body } = record;
    check(
      record.format === "lab-freeze/1" && record.engine === ENGINE && id === idFor(body),
      "冻结记录不完整或版本不匹配",
    );
    const replay = this.freeze(record.request);
    check(stable(record) === stable(replay), "冻结前的数据、规则或回放结果有变，请用原数据与原规则复核");
    const current = this.run({ ...record.request, end: through || null });
    check(current.to > record.cutoff, "尚无冻结日之后的新交易日");
    const rows = current.days.filter((d) => d.date > record.cutoff);
    const origin = current.days.at(-rows.length - 1);
    const later = current.trades.filter((t) => t.signal > record.cutoff);
    const carried = current.trades.filter((t) => t.signal <= record.cutoff && t.exit > record.cutoff);
    const window = accountWindow(current, current.days.length - rows.length);
    return {
      result: current,
      stats: {
        id,
        cutoff: record.cutoff,
        start: rows[0].date,
        end: current.to,
        opening: origin.equity,
        closing: rows.at(-1).equity,
        crossing: carried.length,
        entryQty: origin.qty,
        pending: window.enteringOrder,
        returnPct: round((rows.at(-1).equity / origin.equity - 1) * 100),
        benchmark: round((rows.at(-1).benchmark / origin.benchmark - 1) * 100),
        later: tradeSummary(later),
        window,
      },
    };
  }
  windowAnalysis(result, from, continuous) {
    // Stop both runs at the same close so an order on that day stays pending.
    // In continuous mode the cost change applies from the original account start.
    dateOf(from, "窗口起始日");
    flag(continuous, "是否连续账户");
    const start = result.days.findIndex((d) => d.date === from);
    check(continuous || start === 0, "独立账户应从窗口起始日重置");
    const summary = accountWindow(result, start);
    const variant = candidates(result.request, { kind: "cost" }).find((v) => v.x === 2);
    let stress = null,
      stressError = null;
    try {
      const request = this.request(variant.request);
      stress = accountWindow({ ...this.quick(request), request }, start);
    } catch (error) {
      if (error.name !== "ResearchError") throw error;
      stressError = error.message;
    }
    return { format: "lab-window/1", continuous, summary, stress, stressError };
  }
  walk(raw, config, notify = () => {}) {
    this.work = 0;
    const base = this.request(raw);
    const models = [
      base,
      ...(config.models?.length
        ? candidates(base, { kind: "models", models: config.models }).map((v) => this.request(v.request))
        : []),
    ];
    const train = integer(config.train, 10, 9000, "训练天数"),
      test = integer(config.test, 2, 4000, "检验天数");
    const min = integer(config.min, 1, 1000, "训练最少平仓笔数");
    const dd = number(config.drawdown, 0, 100, "容许回撤"),
      lower = number(config.lower, 0, 100, "胜率下界");
    const requireExcess = flag(config.requireExcess ?? false, "超额门槛");
    const mode = choice(config.mode ?? "rolling", ["rolling", "expanding"], "前推方式");
    const dates = datesFor(this.data, base.code).filter((d) => d >= base.start && d <= base.end);
    const n = Math.max(0, Math.floor((dates.length - train) / test));
    check(n <= 24, "最多支持 24 个完整检验窗口，请调整训练和检验天数");
    const unused = n ? dates.length - train - n * test : dates.length;
    const omitted = unused
      ? {
          from: dates.at(-unused),
          until: dates.at(-1),
          sessions: unused,
          required: n ? test : train + test,
          reason: n ? "尾段不足一个检验窗口" : "数据不足，无法组成训练期和检验期",
        }
      : null;
    check(
      models.length * (train + test) * n * (mode === "expanding" ? Math.max(n / 2, 1) : 1) <= 750000,
      "训练规模过大，请减少候选或窗口数",
    );
    const windows = Array.from({ length: n }, (_, i) => {
      const cut = train + i * test;
      return {
        from: dates[mode === "rolling" ? i * test : 0],
        until: dates[cut - 1],
        testFrom: dates[cut],
        testUntil: dates[cut + test - 1],
        scores: [],
      };
    });
    // No end-of-data selection: features are computed chronologically, the cash ledger is reset per window.
    // Compute the locked candidate scorecard first. Never expose held-out results to the selector.
    models.forEach((request, j) => {
      if (!n) return;
      const prepared = this.prepare(request);
      for (const w of windows) {
        const r = this.quick({ ...request, start: w.from, end: w.until }, prepared);
        const s = r.stats,
          failed = [];
        if (s.n < min) failed.push("平仓样本不足");
        if (s.interval && s.interval[0] < lower) failed.push("胜率下界不足");
        if (s.drawdown > dd) failed.push("回撤超限");
        if (requireExcess && s.excess <= 0) failed.push("未超过基准");
        w.scores.push({
          index: j,
          name: request.policy.name,
          stats: s,
          sample: signalSample(r.days),
          failed,
          score: round(s.returnPct - s.drawdown),
        });
      }
      notify(j + 1, models.length + n);
    });
    for (const [j, w] of windows.entries()) {
      const pool = w.scores
        .filter((s) => !s.failed.length)
        .sort((a, b) => b.score - a.score || a.stats.drawdown - b.stats.drawdown || a.index - b.index);
      const selected = pool[0] ?? null;
      w.selected = selected?.index ?? null;
      const request = { ...models[w.selected ?? 0], start: w.testFrom, end: w.testUntil };
      const reference = this.quick(request);
      const missing = reference.stats.stale === reference.days.length;
      w.skipReason = !selected
        ? w.scores.every((a) => a.stats.stale === a.stats.sessionCount)
          ? "训练期无可用日线"
          : "训练期无合格候选"
        : missing
          ? "检验期无可用日线"
          : null;
      w.skipped = !!w.skipReason;
      w.benchmark = missing ? null : reference.stats.benchmark;
      w.outcome = w.skipped ? null : reference.stats;
      w.sample = w.skipped ? null : signalSample(reference.days);
      notify(models.length + j + 1, models.length + n);
    }
    return {
      windows,
      models,
      train,
      test,
      min,
      drawdown: dd,
      lower,
      mode,
      requireExcess,
      unused,
      omitted,
      selected: windows.filter((w) => w.selected != null).length,
      evaluated: windows.filter((w) => !w.skipped).length,
    };
  }
}
