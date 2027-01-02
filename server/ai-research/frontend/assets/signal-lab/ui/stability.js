import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { stability } from "../engine/stability.js?v=9d22332e0ccb";
import { btn, details, h, heading, num, paint, stats, table } from "./elements.js?v=825085204486";

const points = (n) =>
  n == null ? "—" : (n > 0 ? "+" : "") + (n !== 0 && Math.abs(n) < 0.005 ? n.toExponential(2) : num(n, 2));
const shade = (n) => paint(n, points(n));
const status = (r) =>
  r.skip ||
  (r.filled ? "有成交" : r.triggered ? "触发未成交" : "未触发") + (r.stale ? " · 缺线 " + r.stale + " 日" : "");
const choice = (m) => m.index + 1 + " · " + m.name;

function chart(data) {
  const max = Math.max(Math.abs(data.all.low), Math.abs(data.all.high));
  const rows = data.rows.map((r) => {
    const value = r.excess;
    const cell =
      value == null
        ? ""
        : '<span class="wc-line" aria-hidden="true"><i class="' +
          (value < 0 ? "wc-down" : "wc-up") +
          '" style="width:' +
          (max ? (50 * Math.abs(value)) / max : 0) +
          '%"></i></span>';
    return (
      '<li><div class="wc-period"><b>第 ' +
      (r.index + 1) +
      " 段</b><small>" +
      h(r.from) +
      " 至 " +
      h(r.until) +
      "</small></div>" +
      '<div class="wc-excess">' +
      cell +
      shade(value) +
      "</div>" +
      '<div class="wc-minus">' +
      (value == null
        ? h(status(r))
        : "<span>去掉本段后均值 " + shade(r.leaveOut) + "</span>" + (r.changed ? "<strong>方向变化</strong>" : "")) +
      "</div>" +
      (value == null
        ? ""
        : '<div class="wc-entry"><small>' +
          h(status(r)) +
          "</small>" +
          btn("window-open", "核对", {
            arg: "test~" + r.index,
            cls: "text",
            title: "核对第 " + (r.index + 1) + " 段样本外账户",
          }) +
          "</div>") +
      "</li>"
    );
  });
  return '<ol class="wc-intervals" aria-label="各段超额和去掉该段后的均值">' + rows.join("") + "</ol>";
}

function attribution(report) {
  const rows = [
    ["所有已检验", report.all],
    ["有成交", report.traded],
    ["无成交", report.idle],
    ["检验期不缺日线", report.complete],
  ];
  const summary = table(
    ["检验口径", "段数", "正 / 零 / 负", "均值", "中位数", "最低", "最高"],
    rows.map(([key, g]) => [
      key,
      g.n,
      [g.positive, g.zero, g.negative].join(" / "),
      shade(g.average),
      shade(g.median),
      shade(g.low),
      shade(g.high),
    ]),
    "不同口径下的样本外超额",
  );
  const candidates = table(
    ["候选序号与名称", "训练达标", "入选", "实际检验", "有成交", "正超额", "均值", "中位数"],
    report.candidates.map((m) => [
      h(choice(m)),
      m.eligible,
      m.picked,
      m.tests.n,
      m.traded,
      m.tests.positive,
      shade(m.tests.average),
      shade(m.tests.median),
    ]),
    "训练入选与样本外表现",
  );
  return details(
    "分开核对有无成交、日线缺失和候选入选情况",
    summary +
      '<p class="lab-sub">无成交也有持有基准。检验期不缺日线只排除缺失行情，保留有日线记录的停牌日。不同口径可重叠。</p>' +
      candidates +
      '<p class="lab-sub">训练达标计通过全部门槛的段数。入选后若无可用日线，计入入选次数，排除在实际检验之外。各候选使用的检验日期可能不同。</p>',
    false,
    "wc-split",
  );
}

export function stabilityView(s) {
  if (s.blind || !s.walk?.windows.length) return "";
  const report = stability(s.walk);
  const { all, traded, sensitivity } = report;
  const title = heading(
    "样本外稳健性",
    btn("export-stability", "逐段复核 CSV", { icon: "down" }),
    "每个已检验窗口权重相同。超额按策略净收益减去同期持有收益计算，单位为百分点。",
  );
  let verdict;
  if (!all.n) verdict = "所有窗口均跳过，无法计算超额。可核对各段的训练门槛和行情。";
  else if (!sensitivity) verdict = "只有一段完成检验，无法判断结果是否依赖这一段。";
  else {
    const changes = sensitivity.changed;
    verdict =
      (changes.length
        ? "分别去掉第 " + changes.map((i) => i + 1).join("、") + " 段，剩余窗口的平均超额会改变方向或转为零。"
        : "每次去掉一段，剩余窗口的平均超额仍" + (all.average > 0 ? "为正。" : all.average < 0 ? "为负。" : "为零。")) +
      "均值范围 " +
      points(sensitivity.low) +
      " 至 " +
      points(sensitivity.high) +
      " 个百分点。";
  }
  if (all.n && !traded.n) verdict += "各段均未成交，超额来自现金与持有基准的差异。";
  else if (traded.n && Math.sign(traded.average) !== Math.sign(all.average))
    verdict += "仅看有成交的窗口，平均超额的正负或零值也有变化。";
  const kpis = !all.n
    ? ""
    : stats(
        [
          ["平均超额", points(all.average), all.n + " 段计入"],
          ["中位超额", points(all.median), "正超额 " + all.positive + " 段"],
          ["有成交均值", points(traded.average), traded.n + " 段计入"],
          ["无成交均值", points(report.idle.average), report.idle.n + " 段计入"],
        ],
        "wc-stats",
      );
  return (
    '<section class="lab-stability">' +
    title +
    kpis +
    '<p class="wc-verdict">' +
    h(verdict) +
    "</p>" +
    (all.n ? chart(report) : "") +
    '<p class="lab-sub">逐次只去掉一个检验结果，保留原有入选方案。跳过和不足一段的尾部均不参与。方向按未格式化均值判断，不能据此推断未来表现。</p>' +
    attribution(report) +
    "</section>"
  );
}

export function stabilityCSV(s) {
  check(!s.blind && !s.dirty && s.walk?.windows.length, "请先完成完整区间的前推检验");
  const report = stability(s.walk);
  const { mode, train, test, min, lower, drawdown, requireExcess } = s.walk;
  return csv(
    [
      "研究编号",
      "标的",
      "训练方式",
      "初始训练日数",
      "检验日数",
      "最少平仓",
      "胜率下界门槛%",
      "回撤上限%",
      "要求正超额",
      "完整窗口",
      "训练起始",
      "训练截止",
      "检验起始",
      "检验截止",
      "候选序号",
      "入选策略",
      "规则编号",
      "检验状态",
      "触发",
      "成交",
      "缺线日数",
      "净收益%",
      "持有%",
      "超额(百分点)",
      "计入段数",
      "全部均值(百分点)",
      "剔除本段后均值(百分点)",
      "方向变化",
      "有成交段数",
      "有成交均值(百分点)",
      "本段训练日数",
    ],
    report.rows.map((r) => {
      const w = s.walk.windows[r.index];
      const m = r.selected === null ? null : report.candidates[r.selected];
      return [
        s.result.stamp,
        s.result.code,
        mode === "rolling" ? "滚动" : "扩展",
        train,
        test,
        min,
        lower,
        drawdown,
        requireExcess ? "是" : "否",
        r.index + 1,
        w.from,
        w.until,
        r.from,
        r.until,
        m ? m.index + 1 : null,
        m?.name,
        m?.id,
        status(r),
        r.triggered,
        r.filled,
        r.stale,
        r.net,
        r.benchmark,
        r.excess,
        report.all.n,
        report.all.average,
        r.leaveOut,
        r.changed == null ? null : r.changed ? "是" : "否",
        report.traded.n,
        report.traded.average,
        w.scores[0].stats.sessionCount,
      ];
    }),
  );
}
