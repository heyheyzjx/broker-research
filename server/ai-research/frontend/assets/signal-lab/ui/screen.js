import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { criteria, defaults, exitBoundary, sampleSize } from "../engine/screen.js?v=642f111c4dce";
import { reasons } from "../engine/matching.js?v=f1c113aaee91";
import { layers } from "../engine/policy.js?v=019038348ccf";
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
} from "./elements.js?v=825085204486";

import { costView, costCSV, yearView, yearCSV, trialTable } from "./screen-compare.js?v=d139625abd78";

const states = {
  sell: "复核退出",
  buy: "复核入场",
  hold: "模拟持仓",
  wait: "继续观察",
  missing: "暂缺行情",
  skipped: "未纳入",
};
const tones = { sell: "warn", buy: "ok", hold: "indigo" };
const modes = { proof: "收盘判断", compare: "回测对比", log: "逐次复核", forward: "冻结续验" };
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
    ${note("单只观察按标的计数，共用账户把开仓次数用于全池。默认值是研究假设，调整后按相同本金与费用重新模拟整个区间。")}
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
    const included =
      !filter.value || filter.value === el.dataset.etfItem || el.dataset.closeFlags?.split(" ").includes(filter.value);
    el.hidden = !included || !el.dataset.search.includes(needle);
    if (!el.hidden) count++;
  }
  root.querySelector("[data-etf-empty]").hidden = !!count;
  root.querySelector("[data-etf-count]").textContent = count;
  root.querySelector("[data-etf-outside]").hidden = !root.querySelector('[data-etf-item][aria-pressed="true"]').hidden;
}

const dailyFilters = { changed: "较上日有变化", execution: "开盘有模拟结果", criteria: "筛选达标项变化" };

function directory({ screen, screenSearch, screenFilter }) {
  const { rows, focus } = screen;
  const options = { "": "全部状态" };
  const flags = Object.keys(dailyFilters);
  if (rows.some((r) => r.change)) {
    for (const k of flags) options[k] = dailyFilters[k] + " (" + rows.filter((r) => r.change?.[k]).length + ")";
  }
  const items = Object.keys(states)
    .map((k) => {
      const group = rows.filter((r) => status(r) === k);
      if (group.length) options[k] = states[k] + " (" + group.length + ")";
      return group
        .map((r) => {
          const key = h(r.code);
          const changes = flags.filter((k) => r.change?.[k]).join(" ");
          const extra = changes ? ` data-close-flags="${changes}"` : "";
          return `<button type="button" data-act="etf-choose" data-arg="${key}" data-etf-item="${k}"${extra}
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

function opening(order) {
  if (!order) return "无上日待执行委托";
  const side = order.side === "buy" ? "买入" : "卖出";
  return order.status === "filled"
    ? side + " " + num(order.qty, 0) + " 份，成交价 " + num(order.price, 4) + " 元"
    : side + "未成交，" + reasons[order.status];
}

function daySignal(row) {
  if (row.quote === "suspended") return "停牌";
  if (row.quote === "unavailable") return "缺报价";
  return row.qualified ? "满足" : "未满足";
}

function closeComparison({ current, latest, change }) {
  if (!change) return "";
  const { prior, execution } = change;
  const labels = [];
  if (execution) labels.push("开盘模拟" + opening(execution));
  if (change.status !== current.status) labels.push(states[change.status] + " → " + states[current.status]);
  if (change.qualified !== current.qualified) labels.push("原策略条件转为" + daySignal(current));
  if (change.criteria) labels.push("筛选达标项变化");
  const record = (v) => (v.n ? v.wins + " / " + v.n : "无样本");
  const net = (v) => (v.n ? money(v.withoutTop) : "—");
  return details(
    "上日对照 · " + (labels.join("　") || "收盘状态和达标项未变"),
    table(
      ["收盘", prior.date, latest.date],
      [
        ["模拟状态", states[change.status], states[current.status]],
        ["持有份额", num(change.qty, 0), num(current.qty, 0)],
        ["原策略条件", daySignal(change), daySignal(current)],
        ["盈利 / 已平仓", record(prior), record(latest)],
        ["原策略胜率", rate(prior.winRate), rate(latest.winRate)],
        ["95% 区间下限", rate(prior.interval?.[0]), rate(latest.interval?.[0])],
        ["去掉最大盈利", net(prior), net(latest)],
        ["原策略回撤", rate(prior.drawdown), rate(latest.drawdown)],
        ["此前 251 日开仓", prior.entries, latest.entries],
        ["未过项", why(prior) || "无", why(latest) || "无"],
      ],
      "相邻交易日收盘判断",
    ) +
      note("开盘模拟结果仅对应上个交易日的委托。按独立账户核对，条件满足仍受仓位、复核日和冷却期约束。") +
      btn("etf-export", "导出全池收盘对照", { arg: "changes", icon: "down" }),
    false,
    "etf-close",
  );
}

function proofLine(v, key, title, value, target) {
  const missing = !v.n && ["rate", "floor", "profit"].includes(key);
  const ok = !v.fails.includes(key);
  return `<li><span>${title}</span><b>${missing ? "—" : value}</b><small>${target}</small>${
    missing ? tag("待积累") : ok ? tag("通过", "ok") : tag("未通过", "warn")
  }</li>`;
}

function trialLine(v) {
  const result = v.fails.length ? "未过项为" + why(v) : "四项样本条件均达标";
  return "试算后盈利 " + v.wins + " / " + v.n + " 笔，95% 胜率区间下限 " +
    pct(v.interval[0], 2, false) + "，剔除最大盈利后净盈亏 " + money(v.withoutTop) + "。" + result + "。";
}

function nextClose(f, rule) {
  const result = exitBoundary(f.sample, rule);
  if (!result) return note("样本金额过大，无法精确到分，暂不试算下一笔平仓。");
  const { dropped, minimum, trial, best } = result;
  const window = dropped
    ? "会先移出 " + dropped.exit + " 平仓的那一笔（净盈亏 " + money(dropped.pnl) + "）。"
    : "会保留已有的 " + f.sample.length + " 笔平仓。";
  const boundary = minimum === null ? "再赢一笔也不够"
    : minimum > 0 ? "至少净赚 " + money(minimum / 100)
    : minimum < 0 ? "净亏不超过 " + money(-minimum / 100) + " 仍可达标"
    : "不亏即可达标";
  return details(
    "再平一笔 · 四项样本条件 · " + boundary,
    note(window + (minimum === null
      ? "即使新添最大盈利，仍会有未过项，包括" + why(best) + "。"
      : "按分计算，持平不计盈利。新的一笔若成为最大盈利，也会在第四项中剔除。")) +
      label("假设下一笔扣费后净盈亏（元）", '<input data-etf-edge type="text" maxlength="16" value="0.00" autocomplete="off">') +
      '<output aria-live="polite">' + h(trialLine(trial)) + "</output>" +
      note("只试算前四项样本条件，亏损填负数。回撤、开仓次数和原策略条件仍需单独判断。试算不保存，不改变信号或模拟交易。"),
    false,
    "etf-edge",
  );
}

export function updateTrial(field, screen) {
  const raw = field.value.trim();
  const output = field.closest(".etf-edge").querySelector("output");
  if (!/^[+-]?\d{1,12}(?:\.\d{1,2})?$/.test(raw)) {
    output.textContent = "请输入净盈亏，整数部分最多十二位，最多两位小数。";
    return;
  }
  const result = exitBoundary(screen.focus.sample, screen.rule, Math.round(Number(raw) * 100));
  output.textContent = result ? trialLine(result.trial) : "试算金额过大，无法精确到分。";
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
    ${nextClose(f, rule)}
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

export function accountCurve(rows, aName, aReturn, bName, bReturn) {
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
      <figcaption class="etf-line"><h4>累计收益率</h4><span>${h(aName)} <b>${pct(aReturn)}</b>　${h(bName)} <b>${pct(bReturn)}</b></span></figcaption>
      <div class="etf-plot"><div>${ticks.map((x) => "<small>" + rate(x) + "</small>").join("")}</div>
      <svg viewBox="0 0 900 200" preserveAspectRatio="none" role="img" aria-label="从区间初始资金起算，紫色实线为${h(aName)}，灰色虚线为${h(bName)}">
        ${ticks.map((x) => `<path d="M0 ${y(x)}h900" stroke="#e7eaf5"/>`).join("")}
        <path d="M0 ${y(0)}h900" stroke="#b7c1d8"/>
        <path d="${path(2)}" vector-effect="non-scaling-stroke" stroke="#7987a4" stroke-dasharray="5 3" stroke-width="1.75"/>
        <path d="${path(1)}" vector-effect="non-scaling-stroke" stroke="currentColor" stroke-width="2.2"/>
      </svg></div>
      <div class="etf-line"><small>${h(rows[0][0])}</small><small>${h(rows.at(-1)[0])}</small></div>
    </figure>`;
}

function pairs(head, stats, a, b, columns = ["筛选后", "原策略"]) {
  return table(
    ["指标", ...columns],
    stats.map(([name, render]) => [name, render(a), render(b)]),
    head,
  );
}
const entryLabels = { allowed: "放行", rejected: "其他项未过", early: "样本不足", absent: "当日未判断" };
function entryReview({ entryReview: review }) {
  if (!review) return "";
  if (!review.deals.length) return note("原策略还没有平仓交易，暂时无法按买入信号日复核筛选结果。");
  const { sections, unmatched, deals } = review;
  const skipped = sections.find((r) => r.group === "rejected");
  const headline = skipped.n
    ? `达到最少平仓笔数后仍未通过筛选的 ${skipped.n} 笔，原策略后来盈利 ${skipped.wins} 笔、持平 ${skipped.flat} 笔、亏损 ${skipped.losses} 笔，合计净盈亏 ${money(skipped.pnl)}。`
    : "原策略的已平仓交易里，暂时没有达到最少平仓笔数后仍未通过筛选的样本。";
  return details(
    "原策略的 " + deals.length + " 笔平仓，买入信号当天筛选通过了吗？",
    note(headline) +
      table(
        ["信号日判断", "平仓", "盈 / 平 / 亏", "胜率", "95% 区间", "净盈亏", "剔除最大盈利后"],
        sections.map((r) => [
          entryLabels[r.group],
          r.n,
          r.wins + " / " + r.flat + " / " + r.losses,
          r.n ? rate(r.winRate) : "—",
          r.n ? ci(r.interval) : "—",
          r.n ? paint(r.pnl, money(r.pnl)) : "—",
          r.n ? paint(r.withoutTop, money(r.withoutTop)) : "—",
        ]),
        "原策略已平仓交易的筛选分组",
      ) +
      note("只计原策略的平仓盈亏，已计费用和分红，按组剔除最大盈利。未达到最少平仓笔数时单列为样本不足。放行后仍可能未成交。") +
      note("两账户持仓和冷却期可能不同，当日未判断就不算拒绝。另有 " + unmatched +
        " 次判断未匹配原策略平仓，可能包含重复触发。组间盈亏差不能直接当作筛选收益。") +
      btn("etf-export", "导出逐笔对照", { arg: "entries", icon: "down" }),
    false,
    "etf-entry-review",
  );
}

const shortCriteria = { minimum: "最少平仓", rate: "胜率", floor: "区间下限", drawdown: "回撤上限", entries: "开仓上限" };

function neighbors(f, rule) {
  const description = "一次只改一项。笔数、次数增减 1，百分比增减 1 个百分点。各组从同日起独立回测，不改当前设置。";
  if (!f.neighbors) return flex(btn("etf-neighbors", "检查门槛敏感性")) + note(description);
  const { rows } = f.neighbors;
  const differences = rows.filter((r) => r.first).length;
  const changed = rows.filter((r) => r.status !== rows[0].status).length;
  function setting({ field, value }) {
    if (!field) return "当前设置";
    const suffix = field === "minimum" ? "笔" : field === "entries" ? "次" : "%";
    return h(shortCriteria[field]) + " <span>" + h(rule[field] + "→" + value + suffix) + "</span>";
  }
  return details(
    `门槛敏感性 · ${rows.length - 1} 种微调，${differences} 种改变入场判断，${changed} 种改变截止日状态`,
    note(description) +
      trialTable(
        ["调整项", "首次分歧", "截止日状态", "开仓 / 平仓", "胜率与 95% 区间", "累计收益", "最大回撤"],
        rows.map((r) => [
          setting(r), h(r.first ?? (r.field ? "无分歧" : "—")), badge(r.status),
          r.entries + " / " + r.closed, r.closed ? rate(r.winRate) + " <small>" + ci(r.interval) + "</small>" : "暂无平仓",
          paint(r.returnPct), rate(r.drawdown),
        ]),
        "筛选门槛逐项调整后的独立账户",
      ) +
      note("首次分歧指收盘时一组放行、一组未通过的第一天。放行仍可能无法成交。胜率只看扣费后平仓，样本越少，区间通常越宽。各组共用一段历史，不能当作独立样本挑选最优参数。") +
      btn("etf-export", "导出门槛对照", { arg: "neighbors", icon: "down" }),
    true,
    "etf-neighbors",
  );
}

function compare(f, rule) {
  const { base: b, filtered: a, tail } = f;
  return (
    accountCurve(f.curve, "筛选后", f.filtered.returnPct, "原策略", f.base.returnPct) +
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
    yearView(f.years) +
    neighbors(f, rule) +
    costView(f.costs, badge, why) +
    entryReview(f) +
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

export function checkpointNotes(r, rule) {
  const { n, wins, interval, withoutTop } = r.sample;
  if (!n) return "尚无新信号完成买卖，暂不评价胜率。";
  if (n < rule.minimum) return "还差 " + (rule.minimum - n) + " 笔新信号平仓，才够冻结时设定的最低样本数。";
  if (wins * 100 < n * rule.rate) return "这段新交易的胜率低于冻结目标。";
  if (interval[0] < rule.floor) return "观察胜率已到目标，但估计区间的下限仍偏低。";
  if (withoutTop <= 0) return "扣除最大一笔盈利后不再赚钱，需检查单笔依赖。";
  return "本段平仓达到样本量和胜率要求，扣除最大盈利后仍为正。还需结合净值和回撤判断。";
}

function followUp({ focus, follow }) {
  const tools = flex(
    btn("etf-save", "冻结当前方案", { icon: "freeze" }) +
      btn("etf-open", "导入冻结文件", { icon: "upload" }) +
      (follow ? btn("etf-report", "导出续验结果", { icon: "down" }) : ""),
  );
  const current = "当前方案 · " + focus.code + " · 截至 " + focus.latest.date;
  const instructions = note(
    "先冻结当前标的、原策略、成本及低频条件。补入后续日线后，把截止日向后移并重新运行，再选择同一标的导入原文件。全程在本机计算。",
  );
  if (!follow)
    return (
      heading(current, tools) +
      instructions +
      note("文件用于核对冻结日以前的数据和两本账。若导出前已看过后面的行情，结果只作历史复核。")
    );
  const { filtered: a, base: b, checkpoint: file, tests } = follow;
  const { rule } = file;
  const action = tests.length
    ? "冻结后有 " + tests.length + " 次开仓判断，放行 " + a.entries.admitted + " 次，成交 " + a.entries.filled + " 次。"
    : "冻结后没有新的开仓判断。";
  const title =
    (file.simulated ? "合成示例" : "本地数据") +
    " · 冻结于 " +
    file.cutoff +
    " · " +
    a.window.sessions +
    " 个新增交易日";
  return (
    heading(current, tools) +
    `<div class="etf-verdict" data-etf-follow><strong>${h(title)}</strong><small>${h(action)}${h(checkpointNotes(a, rule))}</small></div>` +
    (follow.sameSettings
      ? ""
      : note("当前设置与原文件有差异。以下只用文件中的起点、规则和成本，当前方案保持不变。", "warn")) +
    followTables(file, a, b, follow.difference)
  );
}

export function followTables(file, a, b, difference) {
  const { request, rule } = file;
  const pooled = file.format === "lab-etf-pool-checkpoint/1";
  const columns = pooled ? ["代码升序", "代码降序"] : undefined;
  const line = (x) =>
    x.carried
      ? (pooled ? h(x.carried.code) + " · " : "") +
        (x.carried.side === "buy" ? "买入" : "卖出") +
        " · " +
        (x.carried.status === "filled" ? "已成交" : "未成交")
      : "无委托";
  return (
    note(
      "续验区间 " +
        a.window.from +
        " 至 " +
        a.window.until +
        "。冻结目标为至少 " +
        rule.minimum +
        " 笔平仓，胜率 ≥ " +
        rule.rate +
        "%，95% 区间下限 ≥ " +
        rule.floor +
        "%。",
    ) +
    pairs(
      "冻结后新增的入场信号",
      [
        ["新买单成交 / 发单", (r) => r.entries.filled + " / " + r.entries.submitted],
        ["不足一手未发单", (r) => r.entries.tooSmall],
        ["未成交 / 仍待执行", (r) => r.entries.failed + " / " + r.entries.pending],
        [
          "未成交原因",
          (r) =>
            Object.entries(r.missed)
              .map(([key, n]) => h(reasons[key]) + " × " + n)
              .join(" · ") || "—",
        ],
        ["新开仓尚未卖出", (r) => r.entries.open],
        ["盈利 / 已平仓", (r) => r.sample.wins + " / " + r.sample.n],
        ["扣费后胜率", (r) => (r.sample.n ? rate(r.sample.winRate) : "暂无平仓")],
        ["95% 胜率区间", (r) => ci(r.sample.interval)],
        ["新平仓净盈亏", (r) => (r.sample.n ? money(r.sample.pnl) : "—")],
        ["剔除最大盈利后", (r) => (r.sample.n ? money(r.sample.withoutTop) : "—")],
      ],
      a,
      b,
      columns,
    ) +
    note(
      "只统计冻结日后发出买入信号并已卖出的交易。冻结日挂单、旧持仓和未了结交易不计入胜率。交易可能相关，胜率区间仅作参考。",
    ) +
    `<h4>连续账户 · 同期净收益相差 ${num(difference)} 个百分点</h4>` +
    pairs(
      "冻结日收盘起的连续账户",
      [
        ["起始份额", (r) => num(r.window.startQty, 0)],
        ["原委托结果", line],
        ["原信号在本期平仓", (r) => r.window.carried],
        ["期初权益", (r) => money(r.window.opening)],
        ["期末权益", (r) => money(r.window.closing)],
        ["原持仓贡献", (r) => money(r.attributionCents.held / 100)],
        ["冻结日买单贡献", (r) => money(r.attributionCents.queued / 100)],
        ["后续新信号贡献", (r) => money(r.attributionCents.fresh / 100)],
        ["本段净盈亏", (r) => paint(r.window.pnl, money(r.window.pnl))],
        ["扣费后净收益", (r) => paint(r.window.net)],
        ["区间最大回撤", (r) => rate(r.window.drawdown)],
        ["期末份额", (r) => num(r.window.qty, 0)],
      ],
      a,
      b,
      columns,
    ) +
    note(
      "从冻结日收盘权益起算，含此前仓位、待执行订单、分红和浮动盈亏。买入持有同期收益 " +
        pct(a.window.benchmark) +
        "。",
    ) +
    details(
      "冻结时的执行条件",
      note(
        "自 " +
          request.start +
          " 起，每 " +
          request.settings.interval +
          " 个交易日复核。原策略当前回撤上限 " +
          rule.drawdown +
          "%，每 252 个交易日最多开仓 " +
          rule.entries +
          " 次。费率 " +
          request.settings.feeBps +
          " 个基点，最低佣金 " +
          money(request.settings.minimum) +
          "，滑点 " +
          request.settings.slipTicks +
          " 个价位。",
      ) +
        note(
          "冻结编号 " + file.id + "。文件可在本地复算，不能证明冻结时间或未来胜率。查看过后续数据时按历史复核解读。",
        ),
    ) +
    (a.closed.length
      ? details(
          pooled ? "升序账户的新平仓 · 最近十笔" : "筛选后的新平仓 · 最近十笔",
          table(
            [...(pooled ? ["代码"] : []), "信号", "买入", "卖出", "退出原因", "净盈亏"],
            a.closed
              .slice(-10)
              .reverse()
              .map((t) => [
                ...(pooled ? [h(t.code)] : []),
                h(t.signal),
                h(t.entry),
                h(t.exit),
                h(reasons[t.reason]),
                money(t.pnl),
              ]),
            "续验新平仓",
          ),
        )
      : "")
  );
}

export function screenView(s) {
  if (s.dirty || !s.screen || s.blind) return panel(empty("等待重新计算", "请先运行回测或撤回修改。"));
  const { focus: f, rule, rows } = s.screen;
  const { latest: v, current: d } = f;
  const active = rows.find((r) => r.code === f.code);
  const name = active.name;
  const n = rows.filter((r) => !r.skipped).length;
  const sub = "截至 " + v.date + " · 同期可比 " + n + " / " + rows.length + " · 每只 ETF 独立模拟";
  const actions =
    btn("study-tab", "指标工坊", {arg:"workshop", icon:"pulse"}) +
    btn("etf-portfolio", "共用账户", { cls: "primary", title: "全部同期标的共用一份本金与开仓额度" }) +
    btn("etf-settings", "调整条件", { icon: "cog" }) +
    btn("etf-export", "导出全部标的", { arg: "pool", icon: "down" });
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
        closeComparison(active) +
        tabs(modes, s.screenPane, "etf-pane", "etf-switch") +
        (s.screenPane === "forward"
          ? followUp(s.screen)
          : s.screenPane === "compare"
            ? compare(f, rule)
            : s.screenPane === "log"
              ? logbook(s, f)
              : proof(f, rule)),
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
  if (kind === "changes") {
    const columns = ["状态", "份额", "原策略条件", ...fields];
    const snapshot = (r, v) => (v ? [states[r.status], r.qty, daySignal(r), ...evidence(v)] : columns.map(() => null));
    return csv(
      [
        ...headers,
        "上日",
        "较上日有变化",
        "备注",
        ...columns.map((k) => "上日" + k),
        "本日开盘模拟",
        "原委托份额",
        "模拟成交价",
        ...columns.map((k) => "本日" + k),
      ],
      rows.map((r) => {
        const c = r.change;
        return [
          ...series(r),
          c?.prior.date,
          c ? (c.changed ? "是" : "否") : null,
          r.skipped || (c ? "" : "无上个交易日"),
          ...snapshot(c, c?.prior),
          c ? opening(c.execution) : null,
          c?.execution?.qty,
          c?.execution?.price,
          ...snapshot(r.current, r.latest),
        ];
      }),
    );
  }
  if (["costs", "years", "neighbors"].includes(kind)) {
    const report = focus[kind];
    const label = { costs: "交易成本", years: "年度表现", neighbors: "门槛敏感性" }[kind];
    check(!s.screen.pooled && report?.key === key && report?.code === focus.code, "请先检查当前标的的" + label);
    const first = series(rows.find((r) => r.code === focus.code));
    if (kind === "costs") return costCSV(report, headers, first, states, why);
    if (kind === "years") return yearCSV(report, headers, first);
    return csv(
      [...headers, "调整项", "原值", "新值", "首次分歧", "截止日状态", "入场判断次数", "放行次数",
        "开仓次数", "平仓笔数", "盈利笔数", "扣费后胜率%", "95%下限%", "95%上限%", "累计收益%", "最大回撤%"],
      report.rows.map((r) => [
        ...first, r.field ? criteria[r.field][0] : "当前设置", r.field ? rule[r.field] : null, r.value, r.first,
        states[r.status], r.tested, r.passed, r.entries, r.closed, r.wins, r.winRate, r.interval?.[0], r.interval?.[1],
        r.returnPct, r.drawdown,
      ]),
    );
  }
  if (kind === "entries") {
    check(focus.entryReview?.deals.length, "当前标的没有可对照的原策略平仓");
    const first = series(rows.find((r) => r.code === focus.code));
    return csv(
      [...headers, "原策略买入信号日", "原策略买入日", "原策略卖出日", "原策略净盈亏", "原策略净收益率%",
        "信号日判断", "筛选账户买单结果", ...fields],
      focus.entryReview.deals.map((t) => {
        const d = t.index === null ? null : focus.decisions[t.index];
        return [
          ...first, t.signal, t.entry, t.exit, t.pnl, t.returnPct, entryLabels[t.group],
          d ? outcome(d) : null, ...(d ? evidence(d) : fields.map(() => null)),
        ];
      }),
    );
  }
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
