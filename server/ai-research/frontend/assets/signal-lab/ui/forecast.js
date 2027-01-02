import { btn, color, details, flex, h, label, note, num, paint, select, stats, table } from "./elements.js?v=825085204486";
import { matches, scoreHistory, scoreSlice } from "../engine/forecast.js?v=18d755ee87d9";
import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { reasons } from "../engine/matching.js?v=bc99f071907b";

export function rows(s) {
  check(matches(s.predict, s.calibration), "请按当前参数重新复核");
  const h = scoreHistory(s.calibration);
  const selected = s.forecastPeriod || "all";
  const options = { all: "全部买入委托", scored: "可评分", pending: "未评分" };
  if (h.recent) options.recent = "最近 20 笔可评分";
  if (h.without) options.without = "剔除 " + h.without.excluded + " 年";
  for (const y of h.periods) options[y.year] = y.year + " 年平仓";
  return { ...h, options, selected, visible: scoreSlice(h, selected) };
}

export function resultLabel(e) {
  if (e.status === "closed") return e.observed ? "盈利" : "未盈利";
  return { pending: "待执行", open: "尚未平仓" }[e.status] || reasons[e.status] || "未成交";
}

function why(e) {
  if (e.gain !== null) return "可评分";
  if (e.status !== "closed") return resultLabel(e);
  return e.value == null ? "信号日指标缺失" : "同组样本不足";
}

export function forecastCSV(s) {
  check(!s.blind && s.view === "review" && s.tab === "forecast", "请先打开概率复核");
  const { visible, options, selected } = rows(s);
  check(visible.length, "筛选后没有记录");
  const a = s.calibration,
    { stamp, code, from } = s.result;
  return csv(
    [
      "研究编号",
      "规则编号",
      "数据编号",
      "数据来源",
      "标的",
      "回测起日",
      "观察截至",
      "历史分组指标",
      "指标界线",
      "至少平仓",
      "概率界线(%)",
      "范围",
      "信号日",
      "当时指标",
      "组别",
      "同组最近平仓",
      "同组胜",
      "同组样本",
      "同组估计(%)",
      "基线样本",
      "基线估计(%)",
      "截至观察日",
      "平仓日",
      "是否盈利",
      "评分状态",
      "分组误差",
      "基线误差",
      "误差改善",
    ],
    visible.map((e) => [
      stamp.runId,
      stamp.ruleId,
      stamp.dataId,
      s.info.simulated ? "合成样本" : "本机数据",
      code,
      from,
      a.asOf,
      a.metric,
      a.bounds.join(","),
      a.min,
      a.bucketEdges.join(","),
      options[selected],
      e.signal,
      e.value,
      e.label,
      e.priorLast,
      e.wins,
      e.n,
      e.rate,
      e.baseN,
      e.base,
      resultLabel(e),
      e.exit,
      e.observed,
      why(e),
      e.loss,
      e.naive,
      e.gain,
    ]),
  );
}

export function periodsView(s, report) {
  const { overall, periods, recent, without, options, selected, visible } = report;
  const annual = periods.map((y) => [
    h(y.year),
    paint(y.improvement, num(y.improvement, 6)),
    y.n,
    y.better + " / " + y.worse,
    num(y.group, 4),
    num(y.baseline, 4),
    h(y.from),
    h(y.to),
  ]);
  const fmt = (x) => (x ? num(x.improvement, 6) : "—");
  const improving = periods.filter((p) => p.improvement > 0).length;
  return (
    (overall.n
      ? details(
          "按平仓年份检查误差改善",
          stats(
            [
              ["改善年份", improving + " / " + periods.length, "只计有配对评分的年份"],
              [
                "最近 20 笔",
                fmt(recent),
                recent ? recent.from + " 起" : "可评分不足 20 笔",
                color(recent?.improvement),
              ],
              [
                "剔除贡献最大年",
                fmt(without),
                without ? "去掉 " + without.excluded + " 年后余 " + without.n + " 笔" : "至少要两个年份",
                color(without?.improvement),
              ],
            ],
            "compact",
          ) +
            table(
              ["平仓年", "平均改善", "可评分", "改善 / 变差", "分组误差", "基线误差", "首笔平仓", "末笔平仓"],
              annual,
              "逐年预测误差",
            ) +
            note(
              "年度、最近和剔除结果只看两种方法都能评分的交易。逐笔用基线误差减分组误差，正值表示改善，打平计入样本。按各年改善总和选贡献最大年，并列取最早。仅剔除评分，不重训。首尾年可能不完整。",
            ) +
            (without && overall.improvement > 0 && without.improvement <= 0
              ? note("去掉 " + without.excluded + " 年后，分组的总体误差优势不再成立。", "warn")
              : ""),
          true,
        )
      : "") +
    flex(
      label("逐笔范围", select("forecast-period", options, selected, "逐笔范围")) +
        note("截至 " + s.calibration.asOf + " · " + visible.length + " 笔，仅筛选下方明细") +
        (s.blind ? "" : btn("forecast-csv", "导出逐笔 CSV", { disabled: !visible.length })),
      "controls",
    )
  );
}
