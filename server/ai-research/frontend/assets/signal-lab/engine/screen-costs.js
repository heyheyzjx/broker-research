import { activeScreen, closeStatus, pairedAccounts } from "./screen.js?v=4f8f2f794eea";
import { candidates } from "./research.js?v=152631dd5f5d";
import { performance } from "./analytics.js?v=f22181957f40";
import { pressureAccount, pressureDifference, pressureLimit, pressureTerms } from "./cost-pressure.js?v=b099f97d5e86";

// Compare only closes at which both accounts actually considered an entry.
// After a fill or a cooldown the other account may no longer be eligible.
function decisions(original, trial) {
  let common = 0, changed = 0, first = null;
  for (const entry of trial) {
    const base = original.get(entry.date);
    if (!base) continue;
    common++;
    if (Boolean(base.fails.length) === Boolean(entry.fails.length)) continue;
    changed++;
    first ??= { date: entry.date, base, trial: entry };
  }
  return { common, changed, first };
}

export function screenCosts(lab, result, input, progress = () => {}) {
  const { request, rule } = activeScreen(lab, result, input);
  const { capital, slipTicks } = request.settings;
  const scenarios = [
    { title: "当前设置", request },
    ...[1, 2].map(extra => ({
      title: "滑点 +" + extra + " 档",
      request: { ...request, settings: { ...request.settings, slipTicks: slipTicks + extra } },
    })),
    ...candidates(request, { kind: "cost" }),
  ];
  const seen = new Map(), rows = [];
  let original, ledger;
  for (const { title, request: candidate } of scenarios) {
    const terms = pressureTerms(candidate.settings);
    const id = JSON.stringify(terms);
    const skipped = pressureLimit(terms);
    if (skipped) rows.push({ title, terms, skipped });
    else if (seen.has(id)) {
      const earlier = seen.get(id);
      rows.push({ ...earlier, title, same: earlier.title });
    } else {
      // Prices and signals can be cached. Both cash ledgers and the closed
      // sample used by the gate depend on the exact transaction costs.
      const q = lab.request(candidate);
      const { account, records, tested, passed } = pairedAccounts(lab, q, rule, true);
      const stats = performance(account, capital);
      const book = pressureAccount({ ...account, stats }, capital);
      ledger ??= book;
      original ??= new Map(records.map(d => [d.date, d]));
      const diff = pressureDifference(ledger, book);
      const row = {
        title, terms, tested, passed, ...decisions(original, records),
        position: diff.first, different: diff.different, delta: diff.delta.net,
        entries: stats.n + Number(stats.qty > 0), closed: stats.n,
        status: closeStatus(account.days.at(-1)),
        wins: stats.wins, winRate: stats.winRate, interval: stats.interval,
        returnPct: stats.returnPct, drawdown: stats.drawdown, equity: stats.equity,
        realized: stats.realized, floating: stats.floating, cost: stats.cost,
      };
      seen.set(id, row);
      rows.push(row);
    }
    progress(rows.length, scenarios.length);
  }
  return { key: input.key, code: request.code, rows };
}
