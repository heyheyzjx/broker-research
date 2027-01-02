import { h, btn, table, note, heading, flex, panel, pct, tag, select, input, label, details, num } from "./elements.js?v=825085204486";
import { catalog } from "../engine/modules.js?v=ba8140e1594e";
import { layers, ops } from "../engine/policy.js?v=019038348ccf";
import { csv } from "../engine/csv.js?v=41569def0cba";
const action = (key, text, opt = {}) => btn("mod-" + key, text, opt);
export function validationControls(m) {
  const axes = {};
  m.recipe.items.forEach((item, i) => {
    if (item.enabled) axes[i] = i + 1 + " · " + layers[item.layer] + " · " + catalog[item.id].name + " " + ops[item.op];
  });
  return details(
    "参数稳定性与样本外验证",
    note("在查看完整回测前预留最后一段。仅调整一个条件的阈值，训练段检验原值和两侧各两档。步长按指标单位填写。") +
      '<div class="ms-config">' +
      label("待检验条件", select("mod~validate~axis", axes, m.validation.axis, "待检验条件")) +
      label(
        "阈值步长",
        input("mod~validate~step", m.validation.step, "阈值步长", "number", 'min="0.000001" step="any"'),
      ) +
      label(
        "预留交易日",
        input("mod~validate~reserve", m.validation.reserve, "预留交易日", "number", 'min="20" max="2500"'),
      ) +
      "</div>" +
      action("train", "仅运行训练段", { disabled: !Object.keys(axes).length, cls: "primary" }),
  );
}
const accounts = { base: "原组合", filtered: "低频筛选" };
function results(rows, rule, title) {
  return table(
    ["阈值", "账户", "净收益", "最大回撤", "盈利 / 平仓", "平仓胜率", "交易成本", "期末份额"],
    rows.flatMap((row) =>
      Object.entries(accounts).map(([key, name]) => {
        const s = row[key];
        return [
          (row.move === 0 ? "原值 " : "") + h(row.value),
          name,
          s.filled ? pct(s.returnPct) : "未成交",
          pct(s.drawdown, 2, false),
          s.n ? s.wins + " / " + s.n : s.filled ? "未平仓" : "—",
          s.n >= rule.minimum ? pct(s.winRate, 1, false) : "样本不足",
          num(s.cost) + " 元",
          num(s.qty, 0),
        ];
      }),
    ),
    title,
  );
}
function sensitivity(rows, key, rule) {
  const samples = rows.map((r) => r[key]).filter((s) => s.n >= rule.minimum);
  if (samples.length < 2) return accounts[key] + "仅 " + samples.length + " 档满足平仓要求，无法比较。";
  const returns = samples.map((s) => s.returnPct),
    rates = samples.map((s) => s.winRate);
  return (
    accounts[key] +
    "有 " +
    samples.length +
    " 档达到门槛，其中 " +
    samples.filter((s) => s.returnPct > 0).length +
    " 档盈利。净收益 " +
    pct(Math.min(...returns)) +
    " 至 " +
    pct(Math.max(...returns)) +
    "，平仓胜率 " +
    pct(Math.min(...rates), 1, false) +
    " 至 " +
    pct(Math.max(...rates), 1, false) +
    "。"
  );
}
export function validationView(m, info) {
  const a = m.training,
    item = m.recipe.items[a.index],
    d = catalog[item.id];
  return (
    '<div class="ms-board">' +
    panel(
      heading(
        "阈值稳定性 · " + d.name,
        flex(action("build", "调整组合") + action("validation-csv", "导出明细", { icon: "down" })),
        (info.simulated ? "合成演练 · " : "") +
          a.code +
          " · " +
          m.recipe.name +
          " · " +
          layers[item.layer] +
          " " +
          ops[item.op] +
          " " +
          item.right +
          d.unit +
          " · 步长 " +
          a.step,
      ) +
        note(
          "每档从相同本金开始，重新计算费用及低频筛选样本。胜率仅显示至少 " +
            a.rule.minimum +
            " 笔平仓的账户。不同档位共享行情，不能合并统计。",
        ),
    ) +
    panel(
      heading("01　训练段", tag("5 档对照", "indigo"), a.start + " 至 " + a.cutoff) +
        results(a.rows, a.rule, "训练段阈值对照") +
        note(sensitivity(a.rows, "base", a.rule) + sensitivity(a.rows, "filtered", a.rule)),
    ) +
    panel(
      heading(
        "02　样本外验证",
        a.test ? tag("已查看") : action("reveal", "仅验证原值", { cls: "primary" }),
        a.next + " 至 " + a.end + " · " + a.reserve + " 个交易日",
      ) +
        (a.test
          ? results([{ ...a.test, value: item.right, move: 0 }], a.rule, "预留段原值")
          : note("预留段尚未计算。验证只运行原值，不按训练收益挑选参数。")) +
        note(
          "独立起算资金和复核周期，保留此前指标预热，平仓与低频样本从零开始。若已看过这段行情或据此反复调参，应另留新数据验证。",
        ),
    ) +
    "</div>"
  );
}
export function validationCSV(m, info) {
  const a = m.training;
  const rows = a.test ? [...a.rows, { ...a.test, move: 0, value: a.rows[2].value, test: true }] : a.rows;
  return csv(
    [
      "数据类型",
      "数据编号",
      "组合试验",
      "标的",
      "区段",
      "开始",
      "结束",
      "条件序号",
      "阈值",
      "账户",
      "成交单数",
      "净收益%",
      "最大回撤%",
      "平仓",
      "盈利",
      "胜率%",
      "费用",
      "原配置",
      "低频门槛",
      "原始交易设置",
    ],
    rows.flatMap((r) =>
      Object.entries(accounts).map(([k, name]) => {
        const s = r[k];
        return [
          info.simulated ? "合成" : "导入",
          info.dataId,
          a.id,
          a.code,
          r.test ? "样本外" : "训练",
          r.test ? a.next : a.start,
          r.test ? a.end : a.cutoff,
          a.index + 1,
          r.value,
          name,
          s.filled,
          s.returnPct,
          s.drawdown,
          s.n,
          s.wins,
          s.winRate,
          s.cost,
          JSON.stringify(m.recipe),
          JSON.stringify(a.rule),
          JSON.stringify(a.settings),
        ];
      }),
    ),
  );
}
