import { validationControls } from "./module-validation.js?v=b7c34b8f0f0c";
import {
  h,
  flex,
  heading,
  panel,
  num,
  note,
  tag,
  input,
  label,
  select,
  toggle,
  details,
} from "./elements.js?v=825085204486";
import { catalog, presetNames, describeModule } from "../engine/modules.js?v=ba8140e1594e";
import { layers, layerKeys, modes, ops } from "../engine/policy.js?v=019038348ccf";
import { scopeKind } from "../engine/module-study.js?v=2cb96fa2cea2";
import { condition, control } from "./module-results.js?v=dbebf2a38644";

const field = (name, key, value, min, max, step = 1) =>
  label(name, input("mod~" + key, value, name, "number", `step="${step}" min="${min}" max="${max}"`));
const purpose = {
  regime: "限定可参与的环境",
  entry: "决定何时考虑买入",
  confirm: "为入场提供额外依据",
  veto: "触发后阻止开仓",
  exit: "每日复核，触发后拟卖出并阻止买入",
};
const active = (m, i) => m.index === i;
const picked = (m) => (m.index < 0 ? m.preview : m.recipe.items[m.index]);
const categories = [...new Set(Object.values(catalog).map((d) => d.category))];
const aliases = { rsi: "RSI", zscore: "Z-Score", deviation: "MA", spread: "MA", momentum: "ROC", volatility: "STD" };
const section = (id, title, side = "") => `<div class="ms-section"><b>${id}</b><h3>${h(title)}</h3>${side}</div>`;

function directory(m) {
  const chosen = picked(m);
  const buttons = Object.entries(catalog)
    .filter(([, d]) => !m.category || m.category === d.category)
    .map(([key, d]) => {
      const count = m.recipe.items.filter((r) => r.id === key).length;
      const alias = aliases[key] || "";
      return `<button data-act="mod-select" data-arg="${key}" aria-pressed="${m.index === -1 && key === chosen.id}"
        data-find="${h((d.name + d.category + alias + key + d.description).toLowerCase())}">
        <strong>${h(d.name)}</strong>${alias ? "<small>" + alias + "</small>" : ""}
        <span>${count ? "已用 " + count : layers[d.layer]}</span></button>`;
    });
  return panel(
    section("01", "指标库", tag(Object.keys(catalog).length + " 项")) +
      '<input type="search" aria-label="搜索指标" placeholder="查名称或含义，如 RSI" data-input="mod~query" value="' +
      h(m.query) +
      '">' +
      flex(
        ["", ...categories]
          .map((c) => control("category", c || "全部", { arg: c, selected: c === m.category }))
          .join(""),
        "ms-categories",
      ) +
      '<div class="ms-scroll">' +
      buttons.join("") +
      '<p class="lab-sub" data-zero hidden>未找到指标，换个词或分类试试。</p></div>' +
      "<small>选择一项查看口径，可用不同窗口重复加入。</small>",
    "ms-dir",
  );
}

export function filterModules(root, m) {
  const query = m.query.trim().toLowerCase();
  const zero = root.querySelector("[data-zero]");
  if (!zero) return;
  let found = false;
  for (const b of root.querySelectorAll("[data-find]")) {
    b.hidden = !b.dataset.find.includes(query);
    found ||= !b.hidden;
  }
  zero.hidden = found;
}

function row(m, i) {
  const item = m.recipe.items[i];
  const weight = m.recipe.groups[item.layer].mode === "score" ? " · 权重 " + item.weight : "";
  return `<div class="ms-item ${!item.enabled ? "ms-muted" : ""}">
    <input type="checkbox" aria-label="启用第 ${i + 1} 项" data-input="mod~enabled~${i}" ${item.enabled ? "checked" : ""}>
    ${control("locate", condition(item) + weight, { arg: i, selected: active(m, i) })}
    ${control("remove", "", { arg: i, cls: "bare", title: "移除第 " + (i + 1) + " 项", icon: "close" })}</div>`;
}

export function groupRows(m) {
  const p = m.recipe;
  return layerKeys
    .map((key) => {
      const g = p.groups[key];
      const lines = p.items.map((x, i) => (x.layer === key ? row(m, i) : "")).join("");
      const pick = select("mod~mode~" + key, modes, g.mode, layers[key] + "组合方式");
      const score =
        g.mode === "score" ? field(layers[key] + "达标线（分）", "threshold~" + key, g.threshold, 0.01, 100, 0.01) : "";
      return `<section class="ms-layer ms-${key}"><div class="ms-layer-head">
      <b>${layers[key]}</b>${lines ? pick : "<small>" + (key === "entry" ? "至少启用一项" : "可选") + "</small>"}</div>
      ${lines ? score + lines : ""}</section>`;
    })
    .join("");
}

function combo(m) {
  const p = m.recipe;
  const enabled = p.items.filter((x) => x.enabled).length;
  return panel(
    section("02", "信号组合", tag(enabled + " / " + p.items.length + " 启用", "indigo")) +
      '<div class="ms-name">' +
      input("mod~name", p.name, "组合名称", "text", 'maxlength="60" placeholder="组合名称"') +
      control("presets", "换模板", { icon: "pulse" }) +
      "</div>" +
      '<div class="ms-layers">' +
      groupRows(m) +
      "</div>" +
      flex(
        control("undo", "撤销替换", { disabled: !m.undo, cls: "text", icon: "back" }) +
          control("clear", "从空白开始", { cls: "text" }),
        "between",
      ) +
      note("前三层同时通过才考虑入场。风险和退出都要明确未触发，未设置的可选层跳过。"),
    "ms-compose",
  );
}

export function formulaNote(item) {
  try {
    const { formula, warmup } = describeModule(item);
    if (catalog[item.id].params.age)
      return (
        "<code>" +
        h(formula) +
        "</code><small>按实际可用时间读取外部指标，自观察日起计自然日。过期或缺失时该条件待定。</small>"
      );
    const days = warmup + Number(item.days) - 1 + Number(["up", "down"].includes(item.op));
    return `<code>${h(formula)}</code><small>最早第 ${warmup} 日有值，第 ${days} 日可确认触发。含息指数用 total 表示。</small>`;
  } catch (e) {
    return '<span role="alert">' + h(e.message) + "</span>";
  }
}
function inspector(m) {
  const item = picked(m),
    d = catalog[item.id],
    g = m.recipe.groups[item.layer];
  const added = m.index >= 0;
  const params = Object.entries(d.params)
    .map(([key, spec]) =>
      field(spec.label + "（" + spec.unit + "）", "param~" + key, item.params[key], spec.min, spec.max, spec.step),
    )
    .join("");
  const cross = ["up", "down"].includes(item.op);
  return panel(
    section("03", d.name, tag(added ? "组合内 · 同步编辑" : "待加入", added ? "indigo" : "")) +
      '<p class="ms-lead">' +
      h(d.description) +
      "</p>" +
      '<div class="ms-fields">' +
      params +
      label("作用层", select("mod~layer", layers, item.layer, "作用层")) +
      label("比较方式", select("mod~op", ops, item.op, "比较方式")) +
      field("阈值（" + d.unit + "）", "right", item.right, -1e10, 1e10, "any") +
      (cross ? label("连续天数", "<span>交叉仅限 1 日</span>") : field("连续天数", "days", item.days, 1, 60)) +
      (g.mode === "score" ? field("层内权重", "weight", item.weight, 1, 1000) : "") +
      "</div>" +
      "<small>" +
      purpose[item.layer] +
      (added && !item.enabled ? " · 当前已停用" : "") +
      "</small>" +
      '<div class="ms-formula" aria-live="polite">' +
      formulaNote(item) +
      "</div>" +
      '<p class="ms-caution">' +
      h(d.caution) +
      "</p>" +
      flex(
        control("single", "单项检验", { icon: "bars" }) +
          (added
            ? control("copy", "复制调参", { icon: "plus", cls: "subtle" })
            : control("add", "加入组合", { icon: "plus", cls: "primary" })),
        "ms-edit-actions",
      ) +
      flex(
        control("save", "保存此指标", { arg: "item", icon: "save", cls: "text" }) +
          control("download", "导出指标", { arg: "item", cls: "text", icon: "down" }),
        "between",
      ),
    "ms-inspector",
  );
}

export function builder(m, s) {
  const { scope: q, recipe: p } = m,
    g = s.result.request.settings;
  const rows = s.info.summaries.filter((r) => scopeKind(r) !== "other");
  const names = Object.fromEntries(rows.map((r) => [r.code, r.name + " · " + r.code]));
  const real = rows.find((r) => r.code === q.code);
  const context = real
    ? scopeKind(real) === "example"
      ? ""
      : toggle("mod~confirmed", q.confirmed, "我已核实 " + q.code + " 为跟踪境内 A 股的股票 ETF，交易单位和报价无误")
    : note("没有匹配的沪深股票 ETF。请在数据中核对市场、代码和基金类型。", "warn");
  const filter = m.limits;
  const head = panel(
    heading(
      "A 股 ETF · 低频组合",
      flex(
        (m.pin ? control("unpin", "取消对照", { cls: "text" }) : "") +
          control("references", "策略参考库", { icon: "notes" }) +
          control("rotate", "跨行业轮动 · 数据更新", {cls:"subtle"}) +
          control("board", "宏观 → 行业 → ETF", { cls: "subtle" }) +
          control("library", "载入组合", { icon: "notes" }) +
          control("trial", "组合回测", { icon: "play", cls: "primary" }),
      ),
      m.pin
        ? "已固定对照 · " + m.pin.recipe.name + " · " + m.pin.id + "，切换标的或起止日会清除对照。"
        : "先检验一个条件，再将多个指标组合。试算不会覆盖当前研究。",
    ) +
      '<div class="ms-scope">' +
      label("研究标的", select("mod~code", names, q.code, "工坊标的")) +
      label("起始日", input("mod~start", q.start, "工坊起始日", "date")) +
      label("截止日", input("mod~end", q.end, "工坊截止日", "date")) +
      field("入场复核（日）", "interval", p.interval, 5, 60) +
      field("最长持有（日）", "hold", p.hold, 1, 2500) +
      field("卖出冷却（日）", "cooldown", p.cooldown, 0, 250) +
      "</div>" +
      context +
      validationControls(m) +
      details(
        "成交假设与低频筛选门槛",
        note(
          "首日开始，每隔指定交易日收盘复核入场，退出逐日判断，次日开盘模拟成交。沿用当前研究的资金、费用和风控。仅适用于沪深场内 A 股股票 ETF，实际产品须自行核验。",
        ) +
          note(
            "本金 " +
              num(g.capital) +
              " 元 · 投入上限 " +
              g.allocation +
              "% · 单边佣金 " +
              g.feeBps +
              " 基点，最低 " +
              g.minimum +
              " 元 · 滑点 " +
              g.slipTicks +
              " 档 · 每 252 日低频账户最多开仓 " +
              filter.entries +
              " 次。可在 ETF 筛选中调整门槛。",
          ),
      ),
    "ms-sample",
  );
  const steps = flex(
    [
      ["dir", "指标库"],
      ["compose", "组合"],
      ["inspector", "参数与检验"],
    ]
      .map(([k, t]) => control("pane", t, { arg: k, selected: m.pane === k }))
      .join(""),
    "ms-switch",
  );
  return (
    head +
    steps +
    `<div class="ms-builder" data-pane="${m.pane}">${directory(m)}${combo(m)}${inspector(m)}</div>` +
    flex(
      "<small>组合最多 12 项。保存到本浏览器，换设备请导出文件。</small>" +
        control("trial", "组合回测", { icon: "play", cls: "primary" }),
      "between ms-foot",
    )
  );
}

export function templateList() {
  const text = {
    pullback: "趋势未破时，回落后反弹是否更可靠？",
    trend: "中期均线向上，再突破前高，能否跟上行情？",
    score: "动量、量能和趋势效率加权，能否减少误触发？",
    blank: "自行添加指标，至少启用一条入场条件。",
  };
  return (
    '<div class="template-grid">' +
    Object.entries(presetNames)
      .map(
        ([k, name]) =>
          `<button class="template-item" data-act="mod-preset" data-arg="${k}"><strong>${name}</strong><p>${text[k]}</p></button>`,
      )
      .join("") +
    "</div>" +
    note("载入后仅替换工坊草稿，可撤销上一次替换。示例参数未经实盘验证。")
  );
}
export function libraryPane(book) {
  function entries(kind) {
    try {
      const saved = book.list(kind);
      if (!saved.length) return "<p class='lab-sub'>本机暂无记录</p>";
      return saved
        .map(({ id, value }) => {
          const desc =
            kind === "recipe"
              ? (value.name || "未命名") + " · " + value.items.length + " 项 · 每 " + value.interval + " 日"
              : condition(value) + " · " + layers[value.layer];
          return flex(
            "<div><strong>" +
              h(desc) +
              "</strong><small>" +
              id.slice(0, 8) +
              "</small></div>" +
              flex(
                control("load", "载入", { arg: kind + "~" + id }) +
                  control("delete", "删除", { arg: kind + "~" + id, cls: "text" }),
              ),
            "between ms-record",
          );
        })
        .join("");
    } catch (e) {
      return note(e.message, "warn");
    }
  }
  return (
    note("本机库按当前账号保存。文件仅含指标或组合设置，行情、持仓和回测结果需另存研究包。") +
    flex(
      '<input type="file" aria-label="指标或组合文件" data-module-file accept=".json,application/json">' +
        control("read", "读取文件"),
      "ms-file",
    ) +
    heading("我的组合") +
    entries("recipe") +
    heading("我的指标") +
    entries("item")
  );
}
