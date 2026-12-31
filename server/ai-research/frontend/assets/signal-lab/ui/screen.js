import { check } from "../engine/common.js";
import { csv } from "../engine/csv.js";
import { criteria, defaults, sampleSize } from "../engine/screen.js";
import { reasons } from "../engine/matching.js?v=screen1";
import { layers } from "../engine/policy.js";
import {
  h,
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
  label,
  opt,
  heading,
  tabs,
  table,
  pager,
  slice,
  details,
} from "./elements.js";

const states = {
  sell: "复核退出",
  buy: "复核入场",
  hold: "模拟持仓",
  wait: "继续观察",
  missing: "暂缺行情",
  skipped: "未纳入",
};
const tones = { sell: "warn", buy: "ok", hold: "indigo" };
const modes = { proof: "收盘判断", compare: "回测对比", log: "逐次复核" };
const failed = {
  minimum: "样本不足",
  rate: "胜率偏低",
  floor: "区间下限偏低",
  profit: "剔除最大盈利后不赚钱",
  drawdown: "回撤超限",
  entries: "开仓达上限",
};
const rate = (v) => pct(v, 1, false);
const why = (v) => v.fails.map((k) => failed[k]).join("、");
const status = (row) => (row.skipped ? "skipped" : row.current.status);
const badge = (key) => tag(states[key], tones[key]);

function summary(row, rule) {
  if (row.skipped) return row.skipped;
  const { current: d, latest: v } = row;
  const quote = d.quote === "suspended" ? "今日停牌" : d.quote === "unavailable" ? "缺少当日日线" : "";
  if (d.pending?.side === "sell")
    return (
      (quote ? quote + "。" : "") +
      reasons[d.pending.reason] +
      (d.reason === "retry" ? "，卖单顺延。" : "。") +
      "下个交易日复核卖出 " +
      num(d.pending.qty, 0) +
      " 份。"
    );
  if (d.pending?.side === "buy")
    return "次日开盘模拟买入 " + num(d.pending.qty, 0) + " 份，限价 " + num(d.pending.limit, 4) + " 元。";
  if (d.status === "hold") return "已持有 " + num(d.qty, 0) + " 份，尚未触发退出。持仓期间不加仓。";
  if (d.status === "missing") return quote + (d.qty ? "，仍有 " + num(d.qty, 0) + " 份模拟持仓。" : "，暂缓开仓。");
  if (d.reason === "screened") return "原策略触发，筛选未通过。" + why(v) + "。";
  if (d.reason === "interval") return "今日不复核入场，距下次复核还有 " + num(d.nextReviewIn, 0) + " 个交易日。";
  if (d.reason === "cooldown") return "仍在冷却期，暂不开仓。";
  if (v.n < rule.minimum)
    return (reasons[d.reason] || "原策略未触发") + "，还需要 " + (rule.minimum - v.n) + " 笔原策略平仓。";
  return (reasons[d.reason] || "原策略未触发") + "，继续等待。";
}

export function screenSettings(rule = defaults) {
  const fields = Object.entries(criteria)
    .map(([k, [title, lo, hi]]) =>
      label(title, `<input name="${k}" type="number" min="${lo}" max="${hi}" step="1" required value="${h(rule[k])}">`),
    )
    .join("");
  return `<form data-form="etf-settings">
    ${note("每只 ETF 独立计算。默认值是研究假设，调整后会用相同本金与费用重新模拟整个区间。")}
    <div class="etf-fields">${fields}</div>
    ${note("固定使用原策略最近 " + sampleSize + " 笔已平仓交易。去掉最大一笔盈利后，剩余净盈亏仍需为正。仅本次会话生效。")}
    <div class="etf-actions">${btn("etf-defaults", "填回默认值")}<button type="submit" class="lab-button primary">应用并重算</button></div>
  </form>`;
}

export function filterDirectory(root) {
  const filter = root.querySelector("[data-etf-state]");
  if (!filter) return;
  const needle = root.querySelector("[data-etf-query]").value.trim().toUpperCase();
  let count = 0;
  for (const el of root.querySelectorAll("[data-etf-item]")) {
    el.hidden = !!((filter.value && filter.value !== el.dataset.etfItem) || !el.dataset.search.includes(needle));
    if (!el.hidden) count++;
  }
  root.querySelector("[data-etf-empty]").hidden = !!count;
  root.querySelector("[data-etf-count]").textContent = count;
  root.querySelector("[data-etf-outside]").hidden = !root.querySelector('[data-etf-item][aria-pressed="true"]').hidden;
}

function directory({ screen, screenSearch, screenFilter }) {
  const { rows, focus } = screen;
  const options = { "": "全部状态" };
  const items = Object.keys(states)
    .map((k) => {
      const group = rows.filter((r) => status(r) === k);
      if (group.length) options[k] = states[k] + " (" + group.length + ")";
      return group
        .map((r) => {
          const key = h(r.code);
          return `<button type="button" data-act="etf-choose" data-arg="${key}" data-etf-item="${k}"
        data-search="${h((r.code + " " + r.name).toUpperCase())}" aria-pressed="${focus.code === r.code}" ${r.skipped ? "disabled" : ""}>
        <span>${h(r.name || r.code)}</span><small>${key}</small>${badge(k)}
        ${r.skipped ? "<small>" + h(r.skipped) + "</small>" : ""}
      </button>`;
        })
        .join("");
    })
    .join("");
  return panel(
    `<div class="etf-line"><h3>观察池</h3><span><b data-etf-count>${rows.length}</b> / ${rows.length}</span></div>
    <div class="etf-filters"><input type="search" aria-label="查找 ETF" placeholder="代码或名称" data-etf-query value="${h(screenSearch)}">
    <select data-etf-state aria-label="按判断筛选">${opt(options, screenFilter)}</select></div>
    <div class="etf-items">${items}<p data-etf-empty hidden>没有匹配的标的，试试清空条件。</p></div>`,
    "etf-directory",
  );
}

function proofLine(v, key, title, value, target) {
  const missing = !v.n && ["rate", "floor", "profit"].includes(key);
  const ok = !v.fails.includes(key);
  return `<li><span>${title}</span><b>${missing ? "—" : value}</b><small>${target}</small>${
    missing ? tag("待积累") : ok ? tag("通过", "ok") : tag("未通过", "warn")
  }</li>`;
}

function proof(f, rule) {
  const { latest: v, current: d, checks } = f;
  const checklist = Object.entries(layers)
    .map(([key, title]) => {
      const veto = ["veto", "exit"].includes(key);
      const pass = checks[key].pass;
      const st = pass == null ? "缺数据" : veto ? (pass ? "触发" : "未触发") : pass ? "通过" : "未通过";
      return `<div><small>${title}</small><b class="${pass === !veto ? "etf-ok" : ""}">${st}</b></div>`;
    })
    .join("");
  const sample = f.sample.slice().reverse();
  return `<div class="etf-line"><h4>原策略条件</h4>${btn("etf-review", "复盘原策略", { arg: v.date, cls: "text", after: "arrow" })}</div>
    <div class="etf-layers">${checklist}</div>
    <div class="etf-line"><h4>入场筛选</h4><small>${v.firstExit ? h(v.firstExit) + " 至 " + h(v.lastExit) + " 平仓" : "尚无平仓"}</small></div>
    <ul class="etf-checks">
      ${proofLine(v, "minimum", "已平仓样本", v.n + " 笔", "至少 " + rule.minimum + " 笔")}
      ${proofLine(v, "rate", "扣费后胜率", rate(v.winRate), "≥ " + rule.rate + "%")}
      ${proofLine(v, "floor", "95% 区间下限", rate(v.interval?.[0]), "≥ " + rule.floor + "%")}
      ${proofLine(v, "profit", "去掉最大盈利", money(v.withoutTop), "净盈亏 > 0")}
      ${proofLine(v, "drawdown", "原策略当前回撤", rate(v.drawdown), "≤ " + rule.drawdown + "%")}
      ${proofLine(v, "entries", "近期已开仓", v.entries + " 次", "252 日内最多 " + rule.entries + " 次")}
    </ul>
    ${note("前四项取原策略最近 " + sampleSize + " 笔已平仓交易。95% Wilson 区间反映历史胜率的不确定性，交易可能相关，不能当成未来胜率。")}
    ${details(
      "查看原策略平仓样本 (" + v.n + ")",
      v.n
        ? table(
            ["买入", "卖出", "持有日", "退出原因", "净盈亏", "净收益率"],
            sample.map((t) => [
              h(t.entry),
              h(t.exit),
              t.days,
              h(reasons[t.reason]),
              paint(t.pnl, money(t.pnl)),
              paint(t.returnPct),
            ]),
            "原策略入场证据",
          )
        : empty("尚无平仓"),
    )}
    ${details(
      "开仓次数与退出规则",
      note(
        "假设次日开仓，只统计筛选账户此前 251 个交易日实际成交的买单。委托未成交不占次数。持仓期间、退出及卖单顺延不受这六项限制。" +
          (d.qty ? "当前模拟持有 " + num(d.qty, 0) + " 份。" : ""),
      ),
    )}
  `;
}

function curve(f) {
  const rows = f.curve;
  let high = 0,
    low = 0;
  for (const [, a, b] of rows) {
    high = Math.max(high, a, b);
    low = Math.min(low, a, b);
  }
  if (low === high) {
    low = -1;
    high = 1;
  }
  const y = (v) => (6 + (188 * (high - v)) / (high - low)).toFixed(2);
  const path = (k) =>
    rows
      .map((r, i) => (i ? "L" : "M") + ((i * 900) / Math.max(1, rows.length - 1)).toFixed(2) + " " + y(r[k]))
      .join("");
  const ticks = [high, (high + low) / 2, low];
  return `<figure class="etf-chart">
      <figcaption class="etf-line"><h4>累计收益率</h4><span>筛选后 <b>${pct(f.filtered.returnPct)}</b>　原策略 <b>${pct(f.base.returnPct)}</b></span></figcaption>
      <div class="etf-plot"><div>${ticks.map((x) => "<small>" + rate(x) + "</small>").join("")}</div>
      <svg viewBox="0 0 900 200" preserveAspectRatio="none" role="img" aria-label="从区间初始资金起算，紫色实线为筛选后，灰色虚线为原策略">
        ${ticks.map((x) => `<path d="M0 ${y(x)}h900" stroke="#e7eaf5"/>`).join("")}
        <path d="M0 ${y(0)}h900" stroke="#b7c1d8"/>
        <path d="${path(2)}" vector-effect="non-scaling-stroke" stroke="#7987a4" stroke-dasharray="5 3" stroke-width="1.75"/>
        <path d="${path(1)}" vector-effect="non-scaling-stroke" stroke="currentColor" stroke-width="2.2"/>
      </svg></div>
      <div class="etf-line"><small>${h(rows[0][0])}</small><small>${h(rows.at(-1)[0])}</small></div>
    </figure>`;
}

function pairs(head, stats, a, b) {
  return table(
    ["指标", "筛选后", "原策略"],
    stats.map(([name, render]) => [name, render(a), render(b)]),
    head,
  );
}
function compare(f) {
  const { base: b, filtered: a, tail } = f;
  return (
    curve(f) +
    pairs(
      "同区间回测对比",
      [
        ["扣费后累计收益", (r) => paint(r.returnPct)],
        ["最大回撤", (r) => rate(r.drawdown)],
        ["开仓次数", (r) => r.n + Number(r.qty > 0)],
        ["平仓笔数", (r) => r.n],
        ["胜率", (r) => (r.n ? rate(r.winRate) : "暂无平仓")],
        ["95% 胜率区间", (r) => ci(r.interval)],
        ["平均盈亏比", (r) => num(r.payoff)],
        ["最大连亏", (r) => r.maxLossStreak],
        ["已实现净盈亏", (r) => paint(r.realized, money(r.realized))],
        ["未平仓盈亏", (r) => paint(r.floating, money(r.floating))],
        ["持仓时间占比", (r) => rate(r.exposure)],
        ["佣金与滑点", (r) => money(r.cost)],
      ],
      a,
      b,
    ) +
    note(
      "两套账户独立撮合，同本金、同交易假设。累计收益包含持仓浮盈亏，胜率只计平仓。同期买入持有收益 " +
        pct(b.benchmark) +
        "。",
    ) +
    (tail
      ? details(
          "最近三分之一区间 · " + tail.base.from + " 至 " + tail.base.until,
          pairs(
            "后段对照",
            [
              ["期初份额", (r) => num(r.startQty, 0)],
              ["区间净收益", (r) => paint(r.net)],
              ["区间最大回撤", (r) => rate(r.drawdown)],
              ["盈利 / 平仓", (r) => r.wins + " / " + r.n],
              ["来自期初持仓的平仓", (r) => r.carried],
              ["期末份额", (r) => num(r.qty, 0)],
            ],
            tail.filtered,
            tail.base,
          ) + note("沿用期初持仓和现金，观察后段稳定性。这里仍是历史复算，不能替代事先锁定规则的样本外验证。"),
        )
      : "") +
    details(
      "筛选后的交易 (" + f.trades.length + " 笔平仓)",
      f.trades.length
        ? table(
            ["信号日", "买入", "卖出", "退出原因", "净盈亏", "净收益率"],
            f.trades
              .slice()
              .reverse()
              .map((t) => [
                h(t.signal),
                h(t.entry),
                h(t.exit),
                h(reasons[t.reason]),
                paint(t.pnl, money(t.pnl)),
                paint(t.returnPct),
              ]),
            "筛选后平仓",
          )
        : empty("尚无平仓", a.qty ? "仍有模拟持仓。" : ""),
    )
  );
}

const logs = { all: "全部", passed: "放行", rejected: "未通过" };
function outcome(v) {
  return v.fails.length ? "未发单" : reasons[v.status] || v.status;
}
function logbook(s, f) {
  const list = f.decisions
    .filter((v) => s.screenLog === "all" || (s.screenLog === "passed") === !v.fails.length)
    .reverse();
  const issued = f.orders.filter((o) => o.side === "buy" && o.status === "filled").length;
  const per = 10;
  return (
    heading(
      "入场判断记录",
      btn("etf-export", "导出本标的明细", { arg: "log", disabled: !f.tested, icon: "down" }),
      "触发 " + f.tested + " 次 · 通过 " + f.passed + " 次 · 买入成交 " + issued + " 次",
    ) +
    tabs(logs, s.screenLog, "etf-log", "etf-switch") +
    (list.length
      ? table(
          ["信号日", "原策略样本", "当时胜率", "95% 区间", "入场判断", "次日结果"],
          slice(list, s, per).map((v) => [
            btn("etf-review", v.date, { arg: v.date, cls: "text", title: "复盘原策略 " + v.date }),
            v.n,
            rate(v.winRate),
            ci(v.interval),
            v.fails.length ? h(why(v)) : tag("通过", "ok"),
            h(outcome(v)),
          ]),
          "按收盘日逐次复核",
          "etf-log",
        ) + pager(s, list.length, per)
      : empty("没有符合条件的记录")) +
    note(
      "仅记录空仓且通过原策略入场条件、冷却期和复核日限制的信号。点击日期查看原策略，筛选后账户的持仓可能不同。导出包含本标的全部入场判断。",
    )
  );
}

export function screenView(s) {
  if (s.dirty || !s.screen || s.blind) return panel(empty("等待重新计算", "请先运行回测或撤回修改。"));
  const { focus: f, rule, rows } = s.screen;
  const { latest: v, current: d } = f;
  const name = rows.find((r) => r.code === f.code).name;
  const n = rows.filter((r) => !r.skipped).length;
  const sub = "截至 " + v.date + " · 同期可比 " + n + " / " + rows.length + " · 每只 ETF 独立模拟";
  const actions =
    btn("etf-settings", "调整条件", { icon: "cog" }) + btn("etf-export", "导出全部标的", { arg: "pool", icon: "down" });
  const headline = `<div class="etf-line"><div><h3>${h(name)} <small>${h(f.code)}</small></h3></div>${badge(d.status)}</div>
    <p data-etf-outside hidden class="lab-help">当前标的已被观察池条件隐藏。仍显示上次选择的判断，请从结果中选择标的或清空筛选。</p>
    <div class="etf-verdict"><strong>${h(summary(f, rule))}</strong>
      <small>${h(v.date)} ${d.quote === "suspended" ? "停牌参考价" : "收盘"}　${d.close == null ? "缺报价" : num(d.close, 4) + " 元"}　·　原策略近 ${v.n} 笔平仓，盈利 ${v.wins} 笔</small>
    </div>`;
  return `<section class="etf-board">
    ${heading("低频 ETF 信号", flex(actions), sub)}
    <div class="etf-layout">${directory(s)}
    ${panel(
      headline +
        tabs(modes, s.screenPane, "etf-pane", "etf-switch") +
        (s.screenPane === "compare" ? compare(f) : s.screenPane === "log" ? logbook(s, f) : proof(f, rule)),
      "etf-right",
    )}
    </div>
  </section>`;
}

export function screenCSV(s, kind) {
  check(!s.blind && !s.dirty && s.screen && s.view === "screen", "请先重新运行 ETF 筛选");
  const { rows, rule, key, focus } = s.screen;
  const headers = [
    "筛选标识",
    "数据标识",
    "策略标识",
    "样本性质",
    "区间开始",
    "截止日",
    ...Object.values(criteria).map((f) => f[0]),
    "标的",
    "名称",
  ];
  const series = (r) => [
    key,
    s.info.dataId,
    s.result.stamp.ruleId,
    s.info.simulated ? "合成示例" : "本机数据",
    s.result.from,
    s.result.to,
    ...Object.keys(criteria).map((k) => rule[k]),
    r.code,
    r.name,
  ];
  const fields = [
    "原策略平仓样本",
    "盈利笔数",
    "胜率%",
    "95%下限%",
    "95%上限%",
    "去最大盈利后净盈亏",
    "当时回撤%",
    "此前251日开仓",
    "筛选未过原因",
  ];
  const evidence = (v) => [
    v.n,
    v.wins,
    v.winRate,
    v.interval?.[0],
    v.interval?.[1],
    v.n ? v.withoutTop : null,
    v.drawdown,
    v.entries,
    why(v),
  ];
  if (kind === "log") {
    const first = series(rows.find((r) => r.code === focus.code));
    return csv(
      [...headers, "信号日", ...fields, "入场判断", "委托编号", "次日结果", "尝试日", "申报份额"],
      focus.decisions.map((v) => [
        ...first,
        v.date,
        ...evidence(v),
        v.fails.length ? "未通过" : "通过",
        v.order,
        outcome(v),
        v.execution,
        v.qty,
      ]),
    );
  }
  check(kind === "pool", "未知导出类型");
  const metrics = [
    "原策略收益%",
    "筛选后收益%",
    "筛选后最大回撤%",
    "筛选后平仓",
    "筛选后胜率%",
    "入场判断次数",
    "放行次数",
  ];
  return csv(
    [...headers, "当前状态", "说明", ...fields, ...metrics],
    rows.map((r) => [
      ...series(r),
      states[status(r)],
      summary(r, rule),
      ...(r.skipped
        ? Array(fields.length + metrics.length).fill(null)
        : [
            ...evidence(r.latest),
            r.base.returnPct,
            r.filtered.returnPct,
            r.filtered.drawdown,
            r.filtered.n,
            r.filtered.winRate,
            r.tested,
            r.passed,
          ]),
    ]),
  );
}
