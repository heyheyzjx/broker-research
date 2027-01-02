import { check, clone, fields } from "./common.js?v=028d5d23d73b";
import { compileRecipe } from "./modules.js?v=ba8140e1594e";
import { closeStatus, limits, pairedAccounts } from "./screen.js?v=642f111c4dce";
import { performance } from "./analytics.js?v=87029b430ac4";

// The preview and the eventual full run must have the same clock, contract,
// allocation and execution costs. Only the three timing terms are editable here.
function plan(result, recipe, factors) {
  const { policy, timing, bindings } = compileRecipe(recipe, factors);
  const settings = { ...result.request.settings, ...timing, offset: 0, trigger: "level" };
  return { request: { ...result.request, policy, settings }, bindings };
}

export function moduleRequest(result, recipe, factors = []) {
  return plan(result, recipe, factors).request;
}

// Use the full tape for indicator warmup, but count only closes in the research
// period. A suspension may carry a numeric reference price, not an observation.
function observations({ name, layer, index }, { reference, prepared }) {
  const trail = [];
  let known = 0,
    met = 0,
    now = null,
    streak = 0;
  for (const d of reference.days) {
    const t = reference.preheat + d.index;
    const line = prepared.states[t].checks[layer].lines[index];
    const available = d.status !== "suspended" && d.status !== "unavailable";
    const pass = available ? line.pass : null;
    if (pass !== null) known++;
    if (pass) met++;
    if (d.index >= reference.days.length - 60) {
      const value = available ? prepared.metrics[t].values[name] : null;
      trail.push({ date: d.date, value, pass });
      now = available ? line.now : null;
      streak = available ? line.streak : 0;
    }
  }
  const { value, pass } = trail.at(-1);
  return { name, layer, index, value, pass, now, streak, known, met, trail };
}

export function trialSummary({ reference, account, tested, passed }, settings) {
  return { base: reference.stats, filtered: performance(account, settings.capital), tested, passed };
}

// Equally spaced trading days for display only, including both endpoints.
// The full series is used for all performance and drawdown figures.
function curve({ reference, account }) {
  const count = reference.days.length,
    n = Math.min(count, 300);
  return Array.from({ length: n }, (_, j) => {
    const i = n === 1 ? 0 : Math.round((j * (count - 1)) / (n - 1));
    const d = reference.days[i];
    return { date: d.date, base: d.equityPct, filtered: account.days[i].equityPct, benchmark: d.benchmarkPct };
  });
}

// Compare signal states even between entry reviews. A difference is neither
// an order nor evidence that the change caused an executed trade.
function firstChange(full, trial) {
  for (const d of full.reference.days) {
    const i = full.reference.preheat + d.index;
    const a = full.prepared.states[i],
      b = trial.prepared.states[i];
    if (a.qualified !== b.qualified || a.checks.exit.pass !== b.checks.exit.pass) return d.date;
  }
  return null;
}

// Use the actual end-of-day positions, including orders delayed or refused
// at the open. The two accounts can first diverge on different dates.
function positionChange(before, after) {
  return before.days.find((d, i) => d.qty !== after.days[i].qty)?.date ?? null;
}

export function moduleTrials(lab, result, args, progress = () => {}) {
  fields(args, ["recipe", "limits"], "组合试算");
  const rule = limits(args.limits);
  const { request: raw, bindings } = plan(result, args.recipe, lab.info.factors);
  const request = lab.request(raw);
  check(
    request.code === result.request.code &&
      request.start === result.request.start &&
      request.end === result.request.end,
    "试算范围与当前研究不符，请先运行回测",
  );
  const { policy, settings } = request;
  const entries = policy.layers.entry.rules.filter((r) => r.enabled).length;
  const skips = bindings.map(({ layer, index }) => {
    if (!policy.layers[layer].rules[index].enabled) return "disabled";
    return layer === "entry" && entries === 1 ? "only_entry" : null;
  });
  const count = 1 + skips.filter((x) => !x).length;
  let done = 0;
  // Share the lab's work quota across the full combination and every
  // omission. Calling lab.run() in this loop would reset it for each case.
  lab.work = 0;
  const full = pairedAccounts(lab, request, rule, false);
  progress(++done, count);
  const { reference, account, prepared } = full;
  const last = reference.days.at(-1);
  const checks = prepared.states[reference.preheat + last.index].checks;
  const latest = {
    quote: last.status,
    qualified: last.qualified,
    rejection: last.rejection,
    base: closeStatus(last),
    filtered: closeStatus(account.days.at(-1)),
    review: last.review,
    nextReviewIn: last.nextReviewIn,
  };
  const items = bindings.map((binding, i) => {
    const skip = skips[i];
    let without = null;
    if (!skip) {
      // Recalculate the unfiltered trade sample too. Keeping the original
      // sample here would give the second account another strategy's history.
      const candidate = clone(request);
      candidate.policy.layers[binding.layer].rules[binding.index].enabled = false;
      const trial = pairedAccounts(lab, lab.request(candidate), rule, false);
      without = {
        ...trialSummary(trial, settings),
        first: firstChange(full, trial),
        positions: {
          base: positionChange(full.reference, trial.reference),
          filtered: positionChange(full.account, trial.account),
        },
      };
      progress(++done, count);
    }
    return { ...observations(binding, full), skip, without };
  });
  return {
    code: request.code,
    from: request.start,
    to: request.end,
    days: reference.days.length,
    benchmarkBought: reference.benchmark.orders.some((x) => x.side === "buy" && x.status === "filled"),
    settings,
    rule,
    ...trialSummary(full, settings),
    latest,
    checks: clone(checks),
    items,
    nav: curve(full),
  };
}
