import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import { forecastOrder } from "../engine/forecast-order.js?v=c50e9a65ea93";
import { rows as forecasts } from "./forecast.js?v=2f7e5cabdccc";
import {
  btn, color, details, empty, flex, h, heading, jump, label, note, num, pager, paint, pct, select, slice, stats, table,
} from "./elements.js?v=825085204486";

const order = (side) => (side > 0 ? "盈利较高" : side < 0 ? "未盈利较高" : "并列");
const format = (v) => pct(v, 2, false);
const gap = (v) => {
  if (v == null) return "—";
  if (v !== 0 && Math.abs(v) < 0.005) return v > 0 ? "略高于 0" : "略低于 0";
  return (v > 0 ? "+" : "") + num(v);
};
const scopeName = (value) => ({ all: "全部配对", within: "同年配对", across: "跨年配对" })[value] ||
  value + " 年内";
const level = (v) => pct(v, 6, false);
const rate = (e) => [e.signal, e.exit, e.label, e.rate, e.base];
const rateLabels = (prefix) => ["信号日", "平仓日", "组别", "分组估计(%)", "基线估计(%)"].map((s) => prefix + s);

function report(s, history) {
  check(s.view === "review" && s.tab === "forecast" && s.forecastRank && !s.blind, "请先打开盈利排序复核");
  const { scope, focus } = s.forecastRank;
  return forecastOrder(history || forecasts(s), scope, focus);
}

export function orderCSV(s) {
  const r = report(s);
  check(r.rows.length, "没有可导出的盈利与未盈利配对");
  const { stamp, code, from } = s.result, a = s.calibration;
  const fields = ["研究编号", "规则编号", "数据编号", "数据来源", "标的", "回测起日", "观察截至", "分组指标",
    "指标界线", "至少平仓", "概率界线(%)", "配对范围", "参与盈利笔数", "参与未盈利笔数", "范围配对数", "范围分组AUC(%)", "范围基线AUC(%)", "范围差(百分点)"];
  const base = [stamp.runId, stamp.ruleId, stamp.dataId, s.info.simulated ? "合成样本" : "本机数据",
    code, from, a.asOf, a.metric, a.bounds.join(","), a.min, a.bucketEdges.join(","), scopeName(r.scope),
    r.participating.wins, r.participating.losses, r.chosen.pairs, r.chosen.auc, r.chosen.baseline, r.chosen.difference];
  if (r.active) {
    const fixed = rate(r.active.winner);
    return csv(
      [...fields, ...rateLabels("盈利"), ...rateLabels("未盈利"), "分组排序", "基线排序"],
      r.rows.map((i) => [...base, ...fixed, ...rate(i.other), order(i.order), order(i.baseOrder)]),
    );
  }
  return csv(
    [...fields, ...rateLabels("盈利"), "该笔配对数", "分组盈利较高", "分组并列", "分组未盈利较高",
      "基线盈利较高", "基线并列", "基线未盈利较高"],
    r.rows.map((i) => [...base, ...rate(i.winner), i.pairs, i.higher, i.equal, i.lower,
      i.baseHigher, i.baseEqual, i.baseLower]),
  );
}

function scores(r) {
  return table(
    ["核对项", "分组", "基线"],
    [
      ["盈利估计更高", num(r.higher, 0), num(r.baseHigher, 0)],
      ["两笔并列", num(r.equal, 0), num(r.baseEqual, 0)],
      ["未盈利估计更高", num(r.lower, 0), num(r.baseLower, 0)],
      ["AUC", format(r.auc), format(r.baseline)],
    ],
    "配对计数",
    "rank-counts",
  );
}
function byYear(r) {
  return details(
    "按平仓年份核对排序",
    table(
      ["平仓年", "盈利 / 未盈利", "配对", "分组 AUC", "基线 AUC", "差（百分点）"],
      r.yearly.map((y) => [h(y.year), y.wins + " / " + y.losses, num(y.pairs, 0),
        format(y.auc), format(y.baseline), paint(y.difference, gap(y.difference))]),
      "各平仓年内配对",
    ) + note("只在同年内配对。合计按配对数加权，每年首次或最后一次交易可能不在观察范围。"),
  );
}

function ledger(s, r) {
  const active = r.active?.winner, per = slice(r.rows, s);
  if (!r.rows.length) return empty("这一范围内没有可组成的配对", "可换一个年份，或查看所有交易的误差。");
  const body = active
    ? table(
        ["未盈利信号日", "分组排序", "基线排序", "平仓日", "分组估计", "基线估计", "组别"],
        per.map(({ other, order: group, baseOrder }) => [jump(other.signal), order(group), order(baseOrder),
          jump(other.exit), level(other.rate), level(other.base), h(other.label)]),
        "与所选盈利交易配对的未盈利交易",
      )
    : table(
        ["盈利信号日", "未盈利对照", "分组盈利较高 / 并列", "基线盈利较高 / 并列", "平仓日", "分组估计", "基线估计", "组别"],
        per.map((i) => [jump(i.winner.signal),
          btn("rank-focus", num(i.pairs, 0) + " 笔", { cls: "text", arg: i.winner.signal,
            title: "核对 " + i.winner.signal + " 的未盈利对照" }),
          i.higher + " / " + i.equal, i.baseHigher + " / " + i.baseEqual, jump(i.winner.exit),
          level(i.winner.rate), level(i.winner.base), h(i.winner.label)]),
        "按盈利交易核对排序",
      );
  const title = active
    ? heading("核对 " + active.signal + " 的 " + r.active.pairs + " 笔对照",
        btn("rank-focus", "返回盈利明细"), "盈利交易于 " + active.exit + " 平仓。分组估计 " + level(active.rate) +
        "，基线估计 " + level(active.base) + "。逐对比较当时的估计。")
    : note("每笔有对照的盈利交易只列一次。“较高”指盈利交易的估计更高。点对照笔数看配对，点日期复盘。");
  return '<div class="rank-ledger" tabindex="-1">' + title +
    flex(btn("rank-csv", active ? "导出本笔配对" : "导出盈利明细", { icon: "down" }), "controls") +
    body + pager(s, r.rows.length) + "</div>";
}

export function orderView(s, history) {
  const r = report(s, history), p = r.chosen;
  const scopes = { all: scopeName("all"), within: scopeName("within"), across: scopeName("across") };
  for (const y of r.yearly) scopes["year-" + y.year] = scopeName(y.year);
  const key = Object.hasOwn(scopes, r.scope) ? r.scope : "year-" + r.scope;
  const choice = label("配对范围", select("rank-scope", scopes, key, "配对范围"));
  const { wins, losses } = r.participating;
  const small = !p.pairs ? "只有盈利和未盈利交易都出现，才有可计算的排序。" :
    wins + losses < 20 ? "参与配对的交易不足 20 笔，结果对少数交易特别敏感。" :
      Math.min(wins, losses) === 1 ? "有一侧只有一笔交易，所有配对都与它有关。" : "";
  const groups = [r.total, r.within, r.across];
  const rows = [
    ["配对数", ...groups.map((part) => num(part.pairs, 0))],
    ["分组 AUC", ...groups.map((part) => format(part.auc))],
    ["基线 AUC", ...groups.map((part) => format(part.baseline))],
    ["差（百分点）", ...groups.map((part) => paint(part.difference, gap(part.difference)))],
  ];
  return (
    '<div class="rank-view">' +
    heading("高胜率估计能区分盈利交易吗", "",
      "只用截至 " + s.calibration.asOf + " 双方均可评分的 " + history.overall.n + " 笔平仓交易。按当时估计排序，不重新训练。") +
    note("每笔盈利交易与每笔未盈利交易配对。盈利交易的估计更高计 1 分，并列计半分，较低计 0 分。平均得分为 AUC，50% 表示两种顺序得分相等。持平归入未盈利。") +
    table(["核对项", "全部", "同年", "跨年"], rows, "同年与跨年排序", "rank-groups") +
    note("全期 " + r.wins + " 笔盈利 × " + r.losses + " 笔未盈利。同一交易可能多次参与，配对数不能当作独立样本量。" +
      "跨年的估计受行情和可用历史变化影响。排序无法说明概率是否准确或策略是否赚钱。") +
    (r.yearly.length ? byYear(r) : "") +
    flex(choice + note("仅改变下方配对计数与导出。"), "controls") +
    '<div aria-live="polite">' +
    stats([
      ["当前配对", num(p.pairs, 0), wins + " 笔盈利 · " + losses + " 笔未盈利"],
      ["分组 AUC", format(p.auc), "用同组历史胜率"],
      ["基线 AUC", format(p.baseline), "用全部历史胜率"],
      ["差（百分点）", gap(p.difference), "分组减基线", color(p.difference)],
    ], "compact") +
    (small ? note(small, "warn") : "") + "</div>" +
    (p.pairs ? scores(p) : "") +
    ledger(s, r) + "</div>"
  );
}
