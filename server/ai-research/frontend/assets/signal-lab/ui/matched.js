import { check, own } from "../engine/common.js?v=028d5d23d73b";
import { horizons } from "../engine/cohorts.js?v=ccdf753c4769";
import { csv } from "../engine/csv.js?v=d7caccf4bccc";
import {
  h, label, select, btn, flex, heading, panel, stats, paint, pct, note, num, table, empty, slice, pager,
} from "./elements.js?v=825085204486";

const groups = { all: "仅一侧达标", left: "仅甲达标", right: "仅乙达标" };
const samples = { current: "本期限可比", common: "五档共同样本" };
const outcomes = {
  all: "全部分歧日", used: "计入本组", ahead: "达标侧领先", equal: "两侧持平", behind: "达标侧落后",
  single: "本档可比但不在共同样本", unavailable: "本档不可比",
};
const states = { mature: "可观察", missing: "行情不足或期末停牌", blocked: "次日不可买", immature: "未满期" };
const side = { left: "甲", right: "乙" };
const above = (g) => g > 0 ? "ahead" : g < 0 ? "behind" : "equal";
const chosen = (row, span, sample) =>
  row.moves[span].gap != null && (sample === "current" || row.shared);

export function matchChange(m, key, value) {
  if (key === "days") {
    const i = horizons.findIndex((d) => String(d) === value);
    if (i < 0) return false;
    m.days = horizons[i];
  } else {
    const lists = { group: groups, sample: samples, outcome: outcomes };
    if (!own(lists, key) || !own(lists[key], value)) return false;
    m[key] = value;
  }
  if (key !== "outcome") m.outcome = "all";
  return true;
}

function read(s) {
  const { data: t, match: m } = s.paired || {};
  const a = m?.report;
  check(
    s.view === "study" && s.tab === "scan" && !s.dirty && !s.blind && t && a &&
      a.runId === s.result.stamp.runId && a.runId === t.activeRun &&
      s.result.stamp.dataId === t.dataId && s.result.stamp.ruleId === t.ruleId &&
      a.first === t.a.runId && a.second === t.b.runId &&
      a.rows.length === t.totals.left + t.totals.right &&
      own(groups, m.group) && own(samples, m.sample) && own(outcomes, m.outcome) && horizons.includes(m.days),
    "请重新核对分歧日",
  );
  const k = horizons.indexOf(m.days);
  const summary = a.stats[m.group];
  const stat = summary[k][m.sample];
  const rows = [];
  let included = 0, total = 0;
  for (const r of a.rows) {
    check(t.days[r.i]?.date === r.date && t.days[r.i].bucket === r.bucket, "复核日期与标的未对齐");
    if (m.group !== "all" && r.bucket !== m.group) continue;
    total++;
    const move = r.moves[k];
    const keep = chosen(r, k, m.sample);
    if (keep) included++;
    const state = move.gap == null ? "unavailable" : !r.shared ? "single" : "common";
    if (m.outcome !== "all" && m.outcome !== state &&
        !(keep && (m.outcome === "used" || m.outcome === above(move.gap)))) continue;
    rows.push({
      date: r.date, side: side[r.bucket], state, keep, ...move,
      start: t.days[r.i + 1]?.date, until: t.days[r.i + m.days]?.date,
    });
  }
  check(included === stat.n && stat.ahead + stat.equal + stat.behind === included, "入组数与日期不一致");
  return { t, m, summary, stat, rows, total };
}

const title = (r) => r.state === "common" ? "五档可比" : outcomes[r.state];
export function matchedCSV(s, overview) {
  const { t, m, summary, rows, total } = read(s);
  const prefix = ["甲", "乙", "模拟数据", "数据标识", "规则标识", "当前研究", "甲回放", "乙回放",
    "共同起点", "共同终点", "决策时点", "分歧范围", "分歧日数"];
  const common = [t.a.code, t.b.code, t.simulated ? "是" : "否", t.dataId, t.ruleId, t.activeRun,
    t.a.runId, t.b.runId, t.from, t.to, t.a.clock, groups[m.group], total];
  if (overview) {
    return csv(
      [...prefix, "交易日数", "样本", "计入数", "未计入", "与前一已计窗口重叠", "达标侧领先", "持平", "达标侧落后", "达标侧平均差百分点"],
      summary.flatMap((row) => Object.entries(samples).map(([key, name]) => {
        const a = row[key];
        return [...common, row.horizon, name, a.n, total - a.n, a.overlap, a.ahead, a.equal, a.behind, a.mean];
      })),
    );
  }
  const labels = (name) => ["观察状态", "次日开盘", "期末收盘", "买入后每份除息", "含息涨跌%"].map((k) => name + k);
  const values = (o) => [states[o.status], o.open, o.close, o.dividend, o.move];
  return csv(
    [...prefix, "交易日数", "样本", "明细筛选", "复核日", "达标侧", "次日", "期末", "样本状态", "计入均值",
      ...labels("甲"), ...labels("乙"), "达标侧差百分点"],
    rows.map((r) => [...common, m.days, samples[m.sample], outcomes[m.outcome], r.date, r.side, r.start, r.until,
      title(r), r.keep ? "是" : "否", ...values(r.x), ...values(r.y), r.gap]),
  );
}

function points(value, exact = false) {
  if (value == null) return "—";
  return paint(value, pct(value, exact || (value && Math.abs(value) < 0.001) ? 6 : 3).replace("%", ""));
}

function cell(x, who, r) {
  return "<div><strong>" + (r.side === who ? "达标" : "未达标") + " · " +
    (x.status === "mature" ? paint(x.move, pct(x.move, 6)) : states[x.status]) + "</strong>" +
    (x.status === "mature"
      ? "<span>开盘 " + h(x.open) + " → 收盘 " + h(x.close) + "</span><span>每份除息 " + num(x.dividend, 6) + "</span>"
      : "") + "</div>";
}

export function matchedView(s) {
  const { t, m, summary, stat, rows, total } = read(s);
  const pick = (key, name, choices) => label(name, select("match~" + key, choices, m[key], name));
  const headingBlock = heading(
    "分歧日对照",
    btn("match-close", "返回同区间对照", { icon: "prev" }),
    "甲 " + t.a.code + " · 乙 " + t.b.code + " · " + t.from + " 至 " + t.to,
  );
  const meanCell = (a) => points(a.mean) + "<small>" + a.n + " 次</small>";
  const grid = table(
    ["窗口", "本期限可比", "五档共同"],
    summary.map((p) => [
      btn("match-days", p.horizon + " 日", { arg: p.horizon, selected: m.days === p.horizon }),
      meanCell(p.current), meanCell(p.common),
    ]),
    "不同期限的达标侧平均差，单位为百分点",
    "pair-summary match-means", horizons.indexOf(m.days),
  );
  const lead = heading(
    "达标侧平均差 · 百分点",
    btn("match-summary", "导出五档", { icon: "down" }),
    "同日仅一侧达标。仅甲用甲减乙，仅乙用乙减甲。正值代表达标侧相对领先。",
  );
  const explain = "本期限要求两侧都可观察。五档共同再限定 1、5、10、20、60 日均可比，" +
    "会排除较近的复核日。共同样本用到事后资料，只用于复核。";
  const tiles = stats([
    ["计入均值", stat.n + " / " + total, samples[m.sample]],
    ["达标侧领先", stat.ahead + " 次", "持平 " + stat.equal + " 次 · 落后 " + stat.behind + " 次"],
    ["窗口重叠", stat.overlap + " 次", "与前一次计入的窗口重叠"],
  ]);
  const details = heading(
    m.days + " 日逐次核对",
    btn("match-export", "导出明细", { icon: "down", disabled: !rows.length }),
    "明细筛选共 " + rows.length + " 个分歧日，筛选不改变均值",
  );
  const captions = '<div class="pair-caption"><b>甲 · ' + h(t.a.code) + "</b><b>乙 · " + h(t.b.code) + "</b></div>";
  const records = slice(rows, s).map((r) =>
    '<article class="pair-day"><header><strong>' + h(r.date) + " · 仅" + r.side + "达标</strong>" +
    "<span>" + (r.gap == null ? "本档不可比" : "相差 " + points(r.gap, true) + " 个百分点") + "</span></header>" +
    '<p class="lab-sub">' + h((r.start || "待开盘") + " 至 " + (r.until || "未满期") +
      " · " + title(r) + (r.keep ? " · 已计入" : " · 未计入")) + "</p><div>" +
    cell(r.x, "甲", r) + cell(r.y, "乙", r) + "</div></article>",
  ).join("");
  return panel(
    headingBlock + flex(pick("group", "达标方向", groups) + pick("sample", "明细样本", samples), "match-picks") +
      lead + grid + note(explain), "match-head",
  ) + panel(
    details + tiles + note("从次日开盘到期末收盘，含买入后除息。两侧均按可买条件核对，不扣费。" +
      "重叠窗口可能共享行情，不能视作独立样本或账户收益。") +
    pick("outcome", "明细筛选", outcomes) +
    (rows.length ? captions + records + pager(s, rows.length) :
      empty("该筛选没有分歧日", "可改选其他方向、期限或查看全部分歧日。")), "pair-ledger match-ledger",
  );
}
