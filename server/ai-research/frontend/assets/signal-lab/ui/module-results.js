import { startPanel, reviewPanel } from "./module-starts.js?v=4ed0ffcfedb9";
import {
  h,
  flex,
  heading,
  panel,
  btn,
  pct,
  num,
  compact,
  note,
  table,
  ci,
  paint,
  tag,
  details,
} from "./elements.js?v=825085204486";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { catalog, describeModule } from "../engine/modules.js?v=ba8140e1594e";
import { layers, ops, modes } from "../engine/policy.js?v=019038348ccf";

export const control = (a, text, opt = {}) => btn("mod-" + a, text, opt);
const back = () => control("build", "调整组合", { icon: "back" });
const percent = (n) => pct(n, 1, false);
const points = (n) => (n == null ? "—" : (n > 0 ? "+" : "") + num(n) + " 个百分点");
const label = {
  on: "触发",
  off: "未触发",
  unknown: "待定",
  missing: "缺行情",
  blocked: "买入受阻",
  mature: "可比",
  immature: "未到期",
  sell: "拟退出",
  buy: "拟买入",
  wait: "等待",
  hold: "持有",
};
const decision = (v) => (v == null ? "待定" : v ? "触发" : "未触发");
export function condition(item) {
  const meta = catalog[item.id];
  return (
    meta.name +
    "（" +
    (meta.params.age ? "有效期 " + item.params.age + " 天" : Object.values(item.params).join(" / ")) +
    "）" +
    ops[item.op] +
    " " +
    item.right +
    meta.unit +
    (+item.days > 1 ? " · 连续 " + item.days + " 日" : "")
  );
}
function sample(n) {
  return n === 0 ? "无样本" : n + (n < 10 ? " · 样本少" : "");
}
function caption(r) {
  return r.code + " · " + r.from + " 至 " + r.to + " · " + r.days + " 个交易日";
}

// Draw only recorded values. Split paths at unknown quotes, never connect through a gap.
function graph(rows, series, reference, unit, title) {
  const values = rows.flatMap((r) => series.map(([key]) => r[key])).filter(Number.isFinite);
  if (!values.length) return note("当前区间没有可绘制的读数，请核对窗口和行情。");
  const hi = Math.max(reference, ...values),
    lo = Math.min(reference, ...values);
  const x = (i) => (3 + (i * 794) / Math.max(1, rows.length - 1)).toFixed(2);
  const y = (v) => (hi === lo ? 80 : 151 - (142 * (v - lo)) / (hi - lo)).toFixed(2);
  const path = ([key, , color]) => {
    let line = "",
      seen = false;
    const dots = [];
    rows.forEach((r, i) => {
      if (!Number.isFinite(r[key])) {
        seen = false;
        return;
      }
      if (!seen && !Number.isFinite(rows[i + 1]?.[key]))
        dots.push(`<circle cx="${x(i)}" cy="${y(r[key])}" r="3" fill="${color}"/>`);
      line += (seen ? "L" : "M") + x(i) + " " + y(r[key]);
      seen = true;
    });
    return `<path d="${line}" stroke="${color}" fill="none" stroke-width="2" vector-effect="non-scaling-stroke"/>${dots.join("")}`;
  };
  return `<figure class="ms-chart" aria-label="${h(title)}">
    <figcaption>${series
      .map(
        ([key, name, color]) => `<span><i style="background:${color}"></i>${h(name)}
      <b>${rows.at(-1)[key] == null ? "—" : compact(rows.at(-1)[key], 3) + h(unit)}</b></span>`,
      )
      .join("")}</figcaption>
    <div><small>${compact(hi)}${h(unit)}</small><small>${compact(lo)}${h(unit)}</small>
    <svg viewBox="0 0 800 160" preserveAspectRatio="none" role="img" aria-label="${h(title)}">
    <path d="M0 ${y(reference)}H800" stroke="#8795b3" stroke-dasharray="6 4" vector-effect="non-scaling-stroke"/>
    ${series.map(path).join("")}</svg></div>
    <footer><span>${h(rows[0].date)}</span><span>${h(rows.at(-1).date)}</span></footer></figure>`;
}

export function singleReport(r, inRecipe) {
  const { item, trail } = r,
    meta = catalog[item.id];
  const head = heading(condition(item), flex(back() + control("csv", "导出窗口", { icon: "down" })), caption(r));
  const tools = inRecipe
    ? control("build", "返回组合", { icon: "back" })
    : control("add", "加入组合", { cls: "primary", icon: "plus" });
  return panel(
    head +
      flex(
        tag("单项检验", "indigo") +
          tag("末日" + decision(trail.at(-1).pass)) +
          "<span>最近 " +
          trail.length +
          " 日 · 虚线为阈值 " +
          h(item.right + meta.unit) +
          "</span>",
      ) +
      graph(trail, [["value", meta.name, "#504aca"]], item.right, meta.unit, "指标最近读数") +
      note(
        "仅观察该条件本身，忽略所在层、启用开关和权重。每 " +
          r.interval +
          " 个交易日复核，自首个复核日起等距取互不重叠的窗口。",
      ) +
      table(
        [
          "持有期",
          "取样间隔",
          "触发样本",
          "未触发样本",
          "触发后均值",
          "未触发均值",
          "均值差",
          "触发后上涨占比",
          "未触发上涨占比",
        ],
        r.horizons.map((t) => [
          t.horizon + " 日",
          t.step + " 日",
          sample(t.on.n),
          sample(t.off.n),
          paint(t.on.mean),
          paint(t.off.mean),
          paint(t.diff, points(t.diff)),
          percent(t.on.winRate),
          percent(t.off.winRate),
        ]),
        "单项触发与未触发对照",
      ) +
      note(
        "次日开盘到期末收盘，含应得现金分红，未扣交易成本。上涨占比只衡量标的涨跌。风险条件触发后收益更低，也可能有研究价值。",
      ) +
      details(
        "查看不可用窗口和取样口径",
        table(
          ["持有期", "全部", "信号待定", "未到期", "买入受阻", "行情不全"],
          r.horizons.map((t) => [
            t.horizon + " 日",
            t.total,
            t.counts.unknown,
            t.counts.immature,
            t.counts.blocked,
            t.counts.missing,
          ]),
          "单项不可用窗口",
        ) + note("不同期限使用各自固定的首组日期，缺失时不递补。每组少于 10 个窗口时提示样本少，这只是一项阅读提醒。"),
      ) +
      startPanel(r) +
      flex(tools, "end"),
    "ms-report",
  );
}

const kpi = [
  ["区间净收益", (a) => paint(a.returnPct)],
  ["最大回撤", (a) => percent(a.drawdown)],
  ["平仓胜率", (a) => percent(a.winRate)],
  ["盈利 / 平仓", (a) => a.wins + " / " + a.n],
  ["95% 胜率区间", (a) => ci(a.interval)],
  ["已实现净盈亏", (a) => num(a.pnl) + " 元"],
  ["年均平仓", (a) => (a.perYear == null ? "不足一年" : num(a.perYear, 1) + " 笔")],
  ["交易成本", (a) => num(a.cost) + " 元"],
  ["期末持有", (a) => num(a.qty, 0) + " 份"],
];
function compare(r, pin) {
  const accounts = [r.base, r.filtered],
    headers = ["同一段行情", "本次组合", "本次 · 低频筛选"];
  if (pin) {
    accounts.push(pin.base, pin.filtered);
    headers.push("对照组合", "对照 · 低频筛选");
  }
  return table(
    headers,
    kpi.map(([name, show]) => [name, ...accounts.map(show)]),
    "账户对照",
    "ms-accounts",
  );
}

function explain(r) {
  const { settings: g, rule: l } = r;
  return (
    "每 " +
    g.interval +
    " 日复核，最多持有 " +
    g.hold +
    " 日，卖后冷却 " +
    g.cooldown +
    " 日。低频账户使用原组合最近 20 笔平仓，至少 " +
    l.minimum +
    " 笔，胜率 ≥ " +
    l.rate +
    "%，95% 区间下限 ≥ " +
    l.floor +
    "%，剔除最大盈利后净赚，原账户当前回撤 ≤ " +
    l.drawdown +
    "%，每 252 日最多开仓 " +
    l.entries +
    " 次。独立资金模拟，卖出不受入场筛选限制。"
  );
}

function specification(p) {
  const g = p.settings;
  return (
    note(explain(p)) +
    table(
      ["作用层", "指标条件", "组合逻辑", "权重", "状态"],
      p.recipe.items.map((x) => {
        const rule = p.recipe.groups[x.layer];
        return [
          layers[x.layer],
          h(condition(x)),
          modes[rule.mode] + (rule.mode === "score" ? " " + rule.threshold + " 分" : ""),
          rule.mode === "score" ? x.weight : "—",
          x.enabled ? "启用" : "停用",
        ];
      }),
      "配方明细",
    ) +
    note(
      "初始资金 " +
        num(g.capital) +
        " 元 · 投入上限 " +
        g.allocation +
        "% · 单边佣金 " +
        g.feeBps +
        " 基点，最低 " +
        g.minimum +
        " 元 · 单边滑点 " +
        g.slipTicks +
        " 档 · 买价上浮上限 " +
        g.limitPct +
        "% · 固定止损 " +
        g.stop +
        "% · 止盈 " +
        g.take +
        "% · 持仓回撤退出 " +
        g.trail +
        "% · 决策时间 " +
        g.clock +
        "。",
    )
  );
}

export function combinationReport(r, pin) {
  const { latest, recipe } = r;
  const quote = latest.quote === "unavailable" ? "缺行情" : latest.quote === "suspended" ? "停牌" : "有行情";
  const reach = latest.qualified ? "满足全部入场要求" : (layers[latest.rejection] || quote) + " · 未放行";
  const keys = [
    ["benchmark", r.benchmarkBought ? "买入持有" : "持有基准未建仓，仅现金", "#8490a8"],
    ["base", "本次组合", "#5146ca"],
    ["filtered", "低频筛选", "#05816a"],
  ];
  const summary =
    heading(recipe.name, flex(back() + control("csv", "导出对照", { icon: "down" })), caption(r)) +
    flex(
      tag("组合回测", "indigo") +
        tag("末日" + quote) +
        tag(latest.review ? "入场复核日" : "非入场复核日") +
        "<span>" +
        h(reach) +
        " · 组合" +
        label[latest.base] +
        " · 低频账户" +
        label[latest.filtered] +
        "</span>",
    ) +
    graph(r.nav, keys, 0, "%", "累计净收益对比") +
    note(
      "收益曲线最多等距显示 300 个交易日，统计使用完整账本。低频账户评估 " +
        r.tested +
        " 次入场，放行 " +
        r.passed +
        " 次。" +
        (!r.filtered.n ? "低频账户尚无平仓，暂无胜率。" : "") +
        (r.base.n < r.rule.minimum ? "原组合平仓样本尚不足，低频账户不会开仓。" : ""),
    ) +
    heading(
      "同条件对照",
      flex(
        control("pin", pin ? "替换对照" : "固定为对照", { icon: "freeze" }) + (pin ? control("unpin", "取消对照") : ""),
      ),
    ) +
    (pin
      ? note("对照为「" + pin.recipe.name + "」 · 编号 " + pin.id + "。已固定相同标的、区间、交易成本和低频门槛。")
      : "") +
    compare(r, pin) +
    details("本次参数与费用 · " + r.id, specification(r)) +
    (pin ? details("对照参数与费用 · " + pin.id, specification(pin)) : "") +
    note("胜率仅统计实际平仓，区间只作样本提示。同一历史反复选择组合不能证明未来收益。") +
    flex(control("use", "采用组合并运行完整回测", { icon: "play", cls: "primary" }), "end") +
    note("采用后将替换当前研究规则和复核节奏，可继续查看成交、逐日复盘或 ETF 筛选。原有本机存档不变。");
  const rows = r.items.map((x, i) => {
    const item = recipe.items[i],
      w = x.without;
    const both = (fn) =>
      w
        ? '<div class="ms-pair"><span>组合 ' + fn("base") + "</span><span>低频 " + fn("filtered") + "</span></div>"
        : "—";
    const change = (key, field) => w[key][field] - r[key][field];
    return [
      layers[x.layer],
      control("locate", condition(item), { arg: i, cls: "text" }),
      x.value == null ? "—" : compact(x.value, 4) + h(catalog[item.id].unit),
      !item.enabled ? "已停用" : decision(x.pass),
      item.enabled ? x.met + " / " + x.known : "—",
      x.skip === "only_entry" ? "唯一入场条件" : x.skip ? "已停用" : w.first || "无分歧",
      both((key) => w.positions[key] || "相同"),
      both((key) => paint(change(key, "returnPct"), points(change(key, "returnPct")))),
      both((key) => points(change(key, "drawdown"))),
      both((key) => percent(w[key].winRate) + " / " + w[key].n + " 笔"),
    ];
  });
  return (
    panel(summary, "ms-report") +
    reviewPanel(r) +
    panel(
      heading("逐项移除后，结果改变了吗？") +
        note(
          "停用一项后从头重跑两个账户。差值为移除后减去完整组合。首次判断变化含非复核日，持仓按每日收盘份额核对。回撤差为正表示风险加大。",
        ) +
        table(
          [
            "作用层",
            "调整条件",
            "末日读数",
            "条件状态",
            "触发 / 可判日",
            "首次判断变化",
            "首次持仓变化",
            "净收益差",
            "最大回撤差",
            "移除后胜率 / 平仓",
          ],
          rows,
          "模块贡献对照",
        ) +
        note("同层加权时会重新分配权重。组合中的作用相互影响，各项差额不能相加。"),
      "ms-report",
    )
  );
}

const sampleType = (r) => (r.simulated ? "合成样本" : "导入行情");
export function singleCSV(r, source) {
  const name = condition(r.item),
    formula = describeModule(r.item).formula;
  return csv(
    [
      "数据类型",
      "数据编号",
      "标的",
      "区间开始",
      "区间结束",
      "决策时间",
      "指标",
      "公式",
      "复核间隔",
      "持有期",
      "取样间隔",
      "复核日",
      "触发",
      "状态",
      "次日",
      "期末",
      "含息涨跌幅%",
    ],
    r.horizons.flatMap((t) =>
      t.rows.map((x) => [
        sampleType(source),
        source.dataId,
        r.code,
        r.from,
        r.to,
        r.clock,
        name,
        formula,
        r.interval,
        t.horizon,
        t.step,
        x.date,
        label[x.bucket],
        label[x.status],
        x.start,
        x.until,
        x.move,
      ]),
    ),
  );
}

export function combinationCSV(r, pin, source) {
  const rows = [];
  function push(p, which, omit, out) {
    for (const key of ["base", "filtered"]) {
      const a = out[key];
      rows.push([
        sampleType(source),
        source.dataId,
        p.code,
        p.from,
        p.to,
        which,
        p.id,
        p.recipe.name,
        omit,
        key === "base" ? "组合" : "低频筛选",
        a.returnPct,
        a.drawdown,
        a.n,
        a.wins,
        a.winRate,
        a.interval?.[0],
        a.interval?.[1],
        a.pnl,
        a.cost,
        a.qty,
        out.first,
        out.positions?.[key],
        out.tested,
        out.passed,
        JSON.stringify(p.recipe),
        JSON.stringify(p.settings),
        JSON.stringify(p.rule),
      ]);
    }
  }
  for (const [p, which] of [
    [r, "本次"],
    [pin, "对照"],
  ]) {
    if (!p) continue;
    push(p, which, "完整", p);
    for (const [i, x] of p.items.entries())
      if (x.without) push(p, which, layers[x.layer] + " · " + condition(p.recipe.items[i]), x.without);
  }
  return csv(
    [
      "数据类型",
      "数据编号",
      "标的",
      "区间开始",
      "区间结束",
      "版本",
      "组合编号",
      "组合名",
      "移除条件",
      "账户",
      "净收益%",
      "最大回撤%",
      "平仓数",
      "盈利数",
      "胜率%",
      "区间下限%",
      "区间上限%",
      "已实现净盈亏",
      "成本",
      "期末份额",
      "首次判断变化",
      "首次持仓变化",
      "筛选次数",
      "放行次数",
      "组合JSON",
      "交易假设JSON",
      "筛选JSON",
    ],
    rows,
  );
}
