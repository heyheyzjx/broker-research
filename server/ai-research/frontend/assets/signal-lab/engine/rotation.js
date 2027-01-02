import {
  check,
  choice,
  fields,
  flag,
  number,
  integer,
  median,
  dateOf,
  cmp,
  idFor,
} from "./common.js?v=028d5d23d73b";
import { marketHistory, reader } from "./market-history.js?v=80035da47396";
import { scopeKind } from "./module-study.js?v=763fe2dd7555";
import { moduleRequest } from "./module-trials.js?v=807fedc09f99";
import { oneSlot, fundedSlots } from "./matching.js?v=bc99f071907b";
import { performance } from "./analytics.js?v=87029b430ac4";

export const rotationDefaults = Object.freeze({
  mode: "pool",
  slots: 1,
  window: 60,
  minGain: 0,
  lead: 2,
  defend: false,
  confirmed: false,
});

// Compile the rank metric into the same point-in-time tape as the user's recipe.
// Do not reconstruct past total returns from today's revised series.
function prepare(lab, request, item, dates, key) {
  const { code, sector } = item;
  const req = lab.request({
    ...request,
    code,
    start: dates[0],
    end: dates.at(-1),
  });
  const { tape, metrics, states } = lab.prepare(req);
  const daily = new Map();
  for (const [j, d] of tape.days.entries()) {
    if (d.date < dates[0]) continue;
    const valid = d.bar && d.bar.status !== "suspended";
    daily.set(d.date, {
      day: {
        date: d.date,
        bar: d.bar,
        openingBar: d.openingBar,
        register: d.register,
      },
      mark: metrics[j].mark,
      score: valid ? metrics[j].values[key] : null,
      exit: states[j].checks.exit.pass === true,
      eligible: states[j].qualified,
    });
  }
  return { code, sector, item: tape.item, daily };
}

function rank(pool, date, cfg, env) {
  const groups = new Map();
  const aliases = new Map();
  for (const row of env?.market?.industries || []) {
    aliases.set(row.code, row);
    aliases.set(row.name, row);
  }
  for (const { code, sector, daily } of pool.values()) {
    const q = daily.get(date);
    if (!Number.isFinite(q?.score)) continue;
    const key = aliases.get(sector)?.code ?? sector;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ code, score: q.score, eligible: q.eligible });
  }
  const rows = [];
  for (const [sector, funds] of groups) {
    const linked = aliases.get(sector);
    const score = env
      ? (linked?.excess ?? null)
      : median(funds.map((x) => x.score));
    const pick = funds
      .filter((x) => x.eligible)
      .sort((a, b) => b.score - a.score || cmp(a.code, b.code))[0];
    const reason =
      score === null
        ? "未匹配有效行业"
        : score <= cfg.minGain
          ? "未过强度线"
          : env && linked.trend <= 0
            ? "低于或持平行业均线"
            : !pick
              ? "无合格 ETF"
              : "";
    rows.push({
      sector,
      name: linked?.name || sector,
      score,
      count: funds.length,
      pick: pick?.code ?? null,
      momentum: pick?.score ?? null,
      reason,
    });
  }
  rows.sort(
    (a, b) =>
      (b.score ?? -Infinity) - (a.score ?? -Infinity) ||
      cmp(a.sector, b.sector),
  );
  const state = env?.state ?? "按草稿";
  const comparable = rows.filter((r) => r.score !== null).length >= 2;
  const top =
    !comparable || (env && state !== "进攻")
      ? null
      : rows.find((r) => !r.reason);
  return {
    state,
    comparable,
    top,
    rows,
    known: env?.known,
    yes: env?.yes,
    market: env?.market?.available,
    monthly: env?.monthly?.available,
  };
}

export function rotate(lab, result, args, progress = () => {}) {
  fields(args, ["recipe", "start", "end", "options", "history"], "轮动");
  const cfg = fields(
    { ...rotationDefaults, ...args.options },
    Object.keys(rotationDefaults),
    "轮动设置",
  );
  cfg.slots = integer(cfg.slots, 1, 5, "行业仓位数");
  cfg.mode = choice(cfg.mode, ["pool", "market", "csi"], "行业数据");
  cfg.window = integer(cfg.window, 5, 250, "动量窗口");
  cfg.minGain = number(cfg.minGain, -100, 100, "最低强度");
  cfg.lead = number(cfg.lead, 0, 100, "换仓领先");
  flag(cfg.defend, "防守退出");
  const start = dateOf(args.start),
    end = dateOf(args.end);
  const dates = lab.data.calendar.filter((d) => d >= start && d <= end);
  check(dates.length, "所选区间没有交易日");
  const members = lab.info.summaries.filter(
    (x) =>
      x.sector &&
      x.start <= dates.at(-1) &&
      x.end >= dates[0] &&
      scopeKind(x) !== "other",
  );
  check(
    members.length <= 60 && members.length * dates.length <= 200000,
    "轮动上限 60 只、20 万个标的日，请缩短区间或精简清单",
  );
  check(
    new Set(members.map((x) => x.sector)).size >= 2,
    "至少需要两个行业，请在标的清单填写 sector",
  );
  check(
    members.every((x) => scopeKind(x) === "example") || cfg.confirmed === true,
    "请核实全部标的和历史行业归属",
  );
  const history = cfg.mode !== "pool" ? marketHistory(args.history) : null;
  if (history) {
    check(!lab.data.simulated, "请勿将真实观测与合成行情混用");
    check(
      history.rows.some((r) => r.kind === cfg.mode),
      "没有行情快照",
    );
  }
  const request = moduleRequest(result, args.recipe, lab.info.factors);
  const settings = request.settings;
  const read = history ? reader(history, settings.clock, cfg.mode) : null;
  let key = "轮动收益";
  while (
    lab.info.factors.includes(key) ||
    request.policy.indicators.some((m) => m.name === key)
  )
    key += "_";
  request.policy.indicators.push({
    name: key,
    formula: "roc(total," + cfg.window + ")",
    label: key,
  });
  const pool = new Map();
  for (const item of members) {
    pool.set(item.code, prepare(lab, request, item, dates, key));
    progress(pool.size, members.length + 1);
  }
  const reviews = [];
  let current,
    armed = false,
    rotation = false,
    defense = false;
  function decision(i) {
    if (current?.date !== dates[i])
      current = {
        date: dates[i],
        ...rank(pool, dates[i], cfg, read?.(dates[i])),
      };
    return current;
  }
  function quote(code, i) {
    const asset = pool.get(code),
      q = asset.daily.get(dates[i]);
    check(q, "持仓已超出有效日历，请处理终止上市或缩短区间", code);
    rotation = defense = false;
    if (i % settings.interval === 0) {
      const { top, rows, state } = decision(i);
      const held = rows.find(
        (r) => r.sector === asset.sector || r.name === asset.sector,
      );
      rotation = Boolean(
        top &&
          held?.score != null &&
          top.sector !== held.sector &&
          top.score > held.score + cfg.lead,
      );
      defense = cfg.defend && state === "防守";
    }
    return {
      day: q.day,
      item: asset.item,
      mark: q.mark,
      signal: { checks: { exit: { pass: q.exit || rotation || defense } } },
    };
  }
  function select(i, row) {
    if (!row.review) return null;
    const d = decision(i);
    const chosen = !row.held && !row.cooldown ? (d.top?.pick ?? null) : null;
    const switchOut =
      row.held &&
      row.reason === "exit" &&
      rotation &&
      !pool.get(row.held).daily.get(row.date).exit;
    if (switchOut) armed = true;
    if (!row.held && !row.cooldown) armed = false;
    const action = switchOut
      ? "换出"
      : row.order
        ? defense && row.reason === "exit"
          ? "防守卖出"
          : "卖出"
        : row.held
          ? "持有"
          : row.cooldown
            ? "冷却"
            : chosen
              ? "申买"
              : "等待";
    reviews.push({
      ...d,
      held: row.held,
      chosen,
      action,
      recheck: i % settings.interval !== 0,
    });
    return chosen;
  }
  const book =
    cfg.slots > 1
      ? portfolio(dates, settings, pool, cfg, decision, reviews)
      : oneSlot(dates, settings, quote, select, () => armed);
  // Fixed cash comparator. No selection of the winning ETF as a benchmark.
  for (const row of book.days) row.benchmark = settings.capital;
  const stats = performance(book, settings.capital);
  progress(members.length + 1, members.length + 1);
  return {
    stats,
    reviews,
    book,
    settings,
    options: cfg,
    recipe: args.recipe,
    from: dates[0],
    to: dates.at(-1),
    members: members.map(({ code, name, sector }) => ({ code, name, sector })),
    snapshotId: history ? idFor(history) : null,
  };
}

// Rank once for the whole portfolio. A sector held at this close cannot be
// reserved elsewhere even if its exit order was submitted today.
function portfolio(dates, settings, pool, cfg, decision, reviews) {
  const armed = new Set();
  function quote(code, i) {
    const asset = pool.get(code),
      q = asset.daily.get(dates[i]);
    check(q, "持仓已超出有效日历，请处理终止上市或缩短区间", code);
    const defense =
      i % settings.interval === 0 && cfg.defend && decision(i).state === "防守";
    return {
      day: q.day,
      item: asset.item,
      mark: q.mark,
      signal: { checks: { exit: { pass: q.exit || defense } } },
    };
  }
  function allocate(i, slots) {
    const choices = slots.map(() => ({}));
    const regular = i % settings.interval === 0;
    const free = slots.filter(
      (x) => !x.held && !x.cooldown && (regular || armed.has(x.slot)),
    );
    if (!regular && !free.length) return choices;
    const d = decision(i);
    const held = slots
      .filter((x) => x.held)
      .map((x) => {
        const sector = pool.get(x.held).sector;
        return {
          ...x,
          group: d.rows.find((r) => r.sector === sector || r.name === sector),
          sector,
        };
      });
    const next = d.top
      ? d.rows.filter(
          (r) =>
            !r.reason &&
            !held.some((x) => x.sector === r.sector || x.sector === r.name),
        )
      : [];
    const actions = [];
    for (const x of free) {
      armed.delete(x.slot);
      const pick = next.shift();
      if (!pick) continue;
      choices[x.slot - 1].buy = pick.pick;
      actions.push(x.slot + " 申买 " + pick.pick);
    }
    if (regular) {
      // A vacant sleeve cooling down or an existing exit already accounts
      // for capacity. Don't liquidate another industry for the same spot.
      const target = next;
      const weakest = held
        .filter((x) => !x.order && x.group?.score != null)
        .sort((a, b) => a.group.score - b.group.score || a.slot - b.slot);
      const vacancies = cfg.slots - free.length - weakest.length;
      for (const x of weakest) {
        const candidate = target[vacancies];
        if (!candidate || candidate.score <= x.group.score + cfg.lead) break;
        choices[x.slot - 1].sell = true;
        armed.add(x.slot);
        actions.push(x.slot + " 换出 " + x.held);
        target.splice(vacancies, 1);
      }
    }
    for (const x of held) if (x.order) actions.push(x.slot + " 卖出 " + x.held);
    reviews.push({
      ...d,
      recheck: !regular,
      held: held.map((x) => x.held).join(" / "),
      chosen: choices
        .map((x) => x.buy)
        .filter(Boolean)
        .join(" / "),
      switches: choices.filter((x) => x.sell).length,
      action: actions.join(" · ") || (held.length ? "持有" : "等待"),
    });
    return choices;
  }
  return fundedSlots(dates, settings, cfg.slots, quote, allocate);
}
