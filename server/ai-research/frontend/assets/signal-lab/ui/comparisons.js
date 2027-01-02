import { carryView } from "./carry.js?v=1b7099d9d7da";
import { traceView } from "./rule-trace.js?v=13b4178e4054";
import { capitalView } from "./capital.js?v=88762d4030f4";
import { pressureView } from "./cost-pressure.js?v=61f509bd34f8";
import { revisionsView } from "./vintages.js?v=cd3dbf926135";
import { timingView, timingResults } from "./timing.js?v=4553c968a76c";
import {
  h,
  btn,
  flex,
  heading,
  panel,
  stats,
  num,
  compact,
  pct,
  paint,
  money,
  color,
  note,
  tabs,
  table,
  jump,
  details,
  input,
  select,
  label,
  toggle,
  tag,
  pager,
  slice,
} from "./elements.js?v=825085204486";
import { sampleSummary, accountTable, points } from "./evidence.js?v=7053beaa4702";
import { stabilityView } from "./stability.js?v=29f5841c1051";
import { fixedView } from "./fixed-review.js?v=bbb5070b5349";
import { check, idFor } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { orderStatus, sides } from "../engine/archive.js?v=a32d05b9a7d0";
import { orderFields } from "../engine/policy.js?v=019038348ccf";
import { templateNames } from "../engine/templates.js?v=ec1916d2be66";

const changeText = (o) => (o ? o.signal + " " + sides[o.side] + " · " + orderStatus(o) : "无对应委托");
const axisNames = (s) =>
  Object.fromEntries([
    ...Object.keys(s.result.request.policy.parameters).map((k) => ["param." + k, "参数 · " + k]),
    ...[
      "hold",
      "stop",
      "take",
      "trail",
      "interval",
      "allocation",
      "slipTicks",
      "feeBps",
      "minimum",
      "cooldown",
      "limitPct",
    ].map((k) => [k, orderFields[k][0]]),
  ]);
function available(s) {
  const current = s.result.request.policy.name;
  return [
    ...Object.entries(templateNames)
      .filter(([k, n]) => n !== current)
      .map(([k, n]) => ["template." + k, n]),
    ...s.library.slice(0, 15).map((r, i) => ["saved." + i, r.title + " · " + r.stamp.ruleId.slice(0, 5)]),
  ];
}
function alternatives(s) {
  return (
    '<div class="lab-compare-choices">' +
    tag(s.result.request.policy.name + " · 当前", "indigo") +
    available(s)
      .map(([k, n]) => toggle("compare~" + k, s.comparisons.includes(k), n))
      .join("") +
    "</div>"
  );
}
function tradeDiff(experiment) {
  const rows = experiment.results.flatMap((r) =>
    r.difference ? [[h(r.title), h(changeText(r.difference.base)), h(changeText(r.difference.other))]] : [],
  );
  return rows.length
    ? details(
        "首个交易路径差异 · " + rows.length + " 组",
        table(["对照", "当前方案", "变更后"], rows, "交易路径差异", "descriptive") +
          note("按委托日期、方向、执行日及状态逐笔比较。仅价格或数量变化时不算路径变化。"),
      )
    : "";
}
function matrix(s) {
  const exp = s.experiment;
  const cfg = s.sensitivity;
  if (!exp || exp.kind !== "parameters" || !cfg.axis2) return "";
  const variants = exp.results.slice(1);
  const xs = [...new Set(variants.map((r) => r.x))],
    ys = [...new Set(variants.map((r) => r.y))];
  const max = Math.max(...variants.map((r) => Math.abs(r.stats.returnPct)), 1);
  const rows = ys.map((y) => [
    compact(y),
    ...xs.map((x) => {
      const i = exp.results.findIndex((r) => r.x === x && r.y === y);
      const ret = exp.results[i].stats.returnPct;
      const wash = Math.round(6 + 22 * Math.abs(ret / max)) / 100;
      return (
        '<button type="button" data-act="variant" data-arg="' +
        i +
        '" style="background:rgba(' +
        (ret > 0 ? "207,63,73" : "13,133,109") +
        "," +
        wash +
        ')" aria-label="' +
        h(exp.results[i].title) +
        '">' +
        pct(ret) +
        "</button>"
      );
    }),
  ]);
  const headers = [axisNames(s)[cfg.axis2] + " / " + axisNames(s)[cfg.axis], ...xs.map((x) => compact(x))];
  return panel(
    heading("参数组合的净收益", "", "点选一个组合，查看它的完整回放。") + table(headers, rows, "参数组合", "heat"),
  );
}
function results(s) {
  const x = s.experiment;
  if (!x) return "";
  const { results: rs } = x;
  const variants = rs.slice(1).filter((r) => r.stats);
  const changes = variants.map((r) => r.stats.returnPct);
  const floor = Math.min(...changes),
    ceiling = Math.max(...changes);
  const subtitle = changes.length
    ? changes.length +
      " 组对照，收益区间 " +
      pct(floor) +
      " 至 " +
      pct(ceiling) +
      "。保留所有结果，不自动采用样本内最高值。"
    : "";
  return (
    matrix(s) +
    (x.kind === "cost" ? pressureView(s) : "") +
    panel(
      heading("与当前方案对比", btn("export-experiment", "导出 CSV", { icon: "down" }), subtitle) +
        table(
          [
            "方案",
            "净收益",
            "差值 / 百分点",
            "最大回撤",
            "平仓胜率",
            "胜 / 平仓",
            "年均笔数",
            "成本",
            "未成交",
            "回放",
          ],
          rs.map((r, i) => {
            if (r.skipped) return [h(r.title), h(r.skipped), ...Array(8).fill("—")];
            const t = r.stats;
            return [
              h(r.title) +
                (i && x.kind === "ablation"
                  ? "<br>" +
                    btn("trace-run", "停用前后", {
                      arg: i,
                      cls: "text",
                      title: "逐日对读第 " + i + " 组",
                      selected: s.trace?.data?.condition.slot === i,
                    })
                  : ""),
              paint(t.returnPct),
              paint(r.change, (r.change > 0 ? "+" : "") + num(r.change)),
              pct(t.drawdown, 2, false),
              pct(t.winRate, 1, false),
              t.wins + " / " + t.n,
              num(t.perYear, 1),
              money(t.cost),
              t.unfilled,
              i ? btn("variant", "载入", { arg: i, cls: "text", after: "arrow" }) : tag("参照"),
            ];
          }),
          "方案对照",
          "",
          0,
        ) +
        tradeDiff(x),
    )
  );
}
export function experiments(s) {
  const tab = s.tab;
  let head;
  if (tab === "compare") {
    head =
      heading(
        "多方案对照",
        "",
        "最多六组。使用相同标的、区间、本金、费用、滑点和决策时间，各自沿用持有、委托及风控参数。",
      ) +
      alternatives(s) +
      flex(btn("experiment", "运行对照", { arg: "models", icon: "play", cls: "primary" }), "end");
  } else if (tab === "ablation") {
    head =
      heading(
        "逐项停用条件",
        "",
        "每次只停用一个已启用条件，其他参数保持不变。入场层唯一条件被停用时，改为价格有效即放行。",
      ) + flex(btn("experiment", "检验每个条件", { arg: "ablation", icon: "play", cls: "primary" }), "end");
  } else {
    const c = s.sensitivity;
    const intro = {
      revisions: "只用首版与按时纳入修订各重演一次。相同的决策时间、规则和费用，比较信号、成交和持仓的变化。",
      capital: "按各档本金独立回测，查看整手约束、投入比例和最低佣金对实际成交的影响。",
      timing: "同一标的、区间、规则和成本，只改每天决策的时间。核对哪些资料晚到，信号与成交有何变化。",
      parameters: "一次调整一个或两个参数。用逗号分隔测试值，最多 60 个组合。",
      cost: "对佣金、最低佣金和滑点施加 0、1.5、2、3 倍压力。佣金取到 0.1 基点，最低佣金取到分，滑点取整档。半档向上取整。",
      phase: "复核间隔保持 " + s.result.request.settings.interval + " 日，依次平移首次复核日，比较启动时点的影响。",
    }[c.kind];
    const names = axisNames(s);
    const controls =
      heading(
        "稳定性检验",
        tabs({ parameters: "参数", cost: "费用压力", capital: "本金对照", phase: "复核起点", timing: "决策时点", revisions: "首版对照" }, c.kind, "experiment-kind", "small"),
      ) +
      '<p class="lab-note">' +
      h(intro) +
      "</p>";
    if (c.kind === "revisions") return revisionsView(s, controls);
    if (c.kind === "capital") return capitalView(s, controls);
    if (c.kind === "timing") return panel(controls + timingView(s)) + timingResults(s);
    head = controls +
      (c.kind === "parameters"
        ? '<div class="lab-axis">' +
          label("参数一", select("sensitive~axis", names, c.axis, "参数一")) +
          label("取值", input("sensitive~values", c.values, "参数一取值", "text", 'maxlength="144"')) +
          label("参数二", select("sensitive~axis2", { "": "不使用", ...names }, c.axis2, "参数二")) +
          (c.axis2
            ? label("取值", input("sensitive~values2", c.values2, "参数二取值", "text", 'maxlength="144"'))
            : "") +
          "</div>"
        : "") +
      flex(btn("experiment", "开始检验", { arg: c.kind, icon: "play", cls: "primary" }), "end");
  }
  return panel(head) + results(s) + (tab === "ablation" && s.experiment?.kind === "ablation" ? traceView(s) : "");
}
function walkMatrix(s) {
  const w = s.walk;
  if (!w) return "";
  const valid = w.windows.filter((r) => !r.skipped);
  const ahead = valid.filter((r) => r.outcome.excess > 0).length;
  const sub = w.windows.length
    ? "完整窗口 " +
      w.windows.length +
      " 段，跳过 " +
      (w.windows.length - valid.length) +
      " 段。各段独立重置，收益不拼接。"
    : "当前没有完整的检验窗口。";
  const omitted = w.omitted;
  const cards = w.windows.map((r, i) => {
    const chosen = r.selected == null ? null : r.scores[r.selected];
    const t = r.outcome;
    const label = !t
      ? "跳过"
      : !t.filled && r.sample.triggered
        ? "触发未成交"
        : t.excess > 0
          ? "超过持有"
          : t.excess < 0
            ? "低于持有"
            : "持平";
    return (
      '<div class="walk-window">' +
      flex(
        "<strong>第 " +
          (i + 1) +
          " 段</strong>" +
          tag(label, t && t.excess > 0 ? "ok" : "quiet") +
          (chosen ? "<b>" + h(chosen.name) + "</b>" : "") +
          (t ? btn("window-open", "核对样本外", { cls: "text", arg: "test~" + i, after: "arrow" }) : ""),
        "wrap",
      ) +
      flex(
        "<span>训练 " +
          r.from +
          " — " +
          r.until +
          "</span>" +
          "<span>检验 " +
          r.testFrom +
          " — " +
          r.testUntil +
          "</span>",
        "wrap lab-sub",
      ) +
      (t
        ? accountTable(
            [
              ["训练期", chosen.stats],
              ["样本外", t],
            ],
            "第 " + (i + 1) + " 段训练与样本外",
          ) +
          flex(
            "<span>样本外触发 " +
              r.sample.triggered +
              " 次，可观察 " +
              r.sample.observable +
              " 次，去重叠后纳入 " +
              r.sample.n +
              " 次。</span>" +
              btn("walk-open", "载入检验期", { cls: "text", arg: i, after: "arrow" }),
            "between wrap lab-sub",
          )
        : '<p class="lab-sub">' +
          h(r.skipReason) +
          "。" +
          (r.benchmark == null ? "同期持有缺少可用行情" : "同期持有 " + pct(r.benchmark)) +
          "，不计策略收益。</p>") +
      details(
        "训练期的候选与筛选依据",
        table(
          [
            "候选",
            "核对",
            "状态",
            "胜 / 平仓",
            "胜率下界",
            "最大回撤",
            "净收益",
            "持有",
            "超额（百分点）",
            "成本",
            "成交",
            "评分",
            "回放",
          ],
          r.scores.map((a) => [
            h(a.name),
            btn("window-open", "看训练期", { arg: "train~" + i + "~" + a.index, cls: "text" }),
            h(a.failed.join(" · ") || (r.selected === a.index ? "入选" : "通过")),
            a.stats.wins + " / " + a.stats.n,
            a.stats.interval ? pct(a.stats.interval[0], 1, false) : "—",
            pct(a.stats.drawdown, 2, false),
            paint(a.stats.returnPct),
            paint(a.stats.benchmark),
            points(a.stats.excess),
            money(a.stats.cost),
            a.stats.filled,
            num(a.score),
            btn("train-open", "载入", { arg: i + "~" + a.index, cls: "text" }),
          ]),
          "候选依据",
        ),
        !t && i === 0,
      ) +
      "</div>"
    );
  });
  return panel(
    heading(
      "样本外结果",
      flex(
        btn("export-walk-csv", "窗口 CSV", { icon: "down" }) + btn("export-walk", "完整明细 JSON", { icon: "down" }),
        "wrap",
      ),
      sub,
    ) +
      (valid.length
        ? stats(
            [
              ["实际检验", valid.length + " 段"],
              ["超过持有", ahead + " / " + valid.length],
              ["负超额", valid.filter((r) => r.outcome.excess < 0).length + " 段"],
              ["没有成交", valid.filter((r) => !r.outcome.filled).length + " 段"],
            ],
            "compact",
          )
        : "") +
      (omitted
        ? note(
            omitted.reason +
              " · " +
              omitted.from +
              " 至 " +
              omitted.until +
              " 共 " +
              omitted.sessions +
              " 日，需要 " +
              omitted.required +
              " 日。",
          )
        : "") +
      (valid.length
        ? '<p class="lab-sub">触发按复核日五层通过计数，只在各段内观察随后 20 个交易日。超额按策略净收益减同期持有计算。</p>'
        : "") +
      fixedView(s) +
      stabilityView(s) +
      cards.join(""),
  );
}
export function walkForward(s) {
  const c = s.gate;
  const fields = [
    ["train", "训练日数", 10, 9000],
    ["test", "检验日数", 2, 4000],
    ["min", "平仓至少（笔）", 1, 1000],
    ["drawdown", "回撤上限（%）", 0, 100],
    ["lower", "胜率下界至少（%）", 0, 100],
  ];
  return (
    panel(
      heading(
        "滚动前推",
        tag("仅训练期筛选", "indigo"),
        "先设门槛，再对下一段不可见数据做独立检验。每段重置本金和仓位，保留指标预热。",
      ) +
        alternatives(s) +
        '<div class="lab-orders">' +
        fields
          .map(([k, title, min, max]) =>
            label(title, input("gate~" + k, c[k], title, "number", 'min="' + min + '" max="' + max + '"')),
          )
          .join("") +
        label(
          "训练范围",
          select("gate~mode", { rolling: "固定长度滚动", expanding: "从起点扩展" }, c.mode, "训练范围"),
        ) +
        "</div>" +
        flex(
          toggle("gate~requireExcess", c.requireExcess, "训练期须跑赢买入持有") +
            btn("walk", "执行前推", { cls: "primary", icon: "play" }),
          "between wrap",
        ) +
        details(
          "筛选与评分规则",
          "<p>训练期必须同时满足最少平仓数、Wilson 95% 胜率下界、最大回撤与所选超额要求。达标后，按净收益减最大回撤排序，同分时优先回撤小的方案，再按候选顺序。无合格候选就跳过，全程不使用检验期结果择优。</p><p>各段不拼接成连续净值，窗口末尾标记持仓市值。多次观察或调整门槛会削弱样本外独立性。需要持续观察时可先冻结规则。</p>",
        ),
    ) + walkMatrix(s)
  );
}
export function frozen(s) {
  const current = s.result;
  const p = s.extension;
  return (
    panel(
      heading("冻结研究规则", "", "将截止日以前能看到的数据、回测参数与决策记录绑定在同一个文件中。") +
        flex(
          label(
            "冻结截止日",
            input(
              "freezeDate",
              s.freezeDate,
              "冻结截止日",
              "date",
              'min="' + current.from + '" max="' + current.to + '"',
            ),
          ) + btn("freeze", "下载冻结文件", { icon: "freeze", cls: "primary" }),
          "controls",
        ) +
        note(
          "保管原数据快照和冻结文件。导入包含后续日期的快照后，选择冻结文件。系统先重算旧区间，匹配后再延续仓位、现金与待执行委托。",
        ) +
        heading("接续检验") +
        flex(
          btn("open-freeze", "选择冻结文件并续验", { icon: "upload" }) +
            btn("data", "导入新快照", { cls: "text", after: "arrow" }),
          "wrap",
        ) +
        details(
          "冻结的适用范围",
          "<p>记录本机重算所用的版本标识，防止无意改动。它无法证明研究者从未看过后续数据，也没有第三方可信时间戳。追加历史修订须标注明确的新可用时间。</p>",
        ),
    ) +
    (p
      ? panel(
          heading(
            "续验结果",
            flex(
              btn("window-open", "核对续验期", { arg: "extension", cls: "subtle", after: "arrow" }) +
                btn("test-tab", "查看连续回放", { arg: "overview", cls: "text" }),
              "wrap",
            ),
            p.start + " 至 " + p.end + " · 承接 " + p.entryQty + " 份持仓",
          ) +
            stats([
              ["续验收益", pct(p.returnPct), "起始权益 " + money(p.opening)],
              ["同期持有", pct(p.benchmark), "沿用原基准仓位"],
              ["续验平仓", p.later.n + " 笔", "另有跨期 " + p.crossing + " 笔"],
              ["续验胜率", pct(p.later.winRate, 1, false), "剔除冻结前信号"],
            ]) +
            carryView(s) +
            accountTable([["承接冻结账户", p.window]], "续验账户表现") +
            sampleSummary(p.window.sample, p.window) +
            note(
              "仅统计冻结日之后的交易日。触发按五层通过计数，观察期按段内 20 日去重叠。续验胜率只用冻结后形成并已平仓的交易。",
            ),
        )
      : "")
  );
}

export function segmentView(s) {
  const data = s.segments;
  const initial = panel(
    heading(
      "分段检验",
      flex(
        btn("test-tab", "滚动区间", { arg: "rolling", after: "arrow" }) +
          (data ? btn("export-segments", s.independent ? "导出独立账户 CSV" : "导出连续账户 CSV", { icon: "down" }) : ""),
        "wrap",
      ),
      "把持仓从前段带入，或每段从现金起步。指标均保留此前的预热，交易成本与当前方案一致。",
    ) +
      flex(
        tabs(
          { year: "年度", quarter: "季度", month: "月度", cut: "自定分界日" },
          s.period.mode,
          "period-mode",
          "small",
        ) +
          (s.period.mode === "cut"
            ? flex(
                label(
                  "前段截止",
                  input(
                    "period-cut",
                    s.period.cutoff,
                    "前段截止",
                    "date",
                    'min="' + s.result.from + '" max="' + s.result.to + '"',
                  ),
                ) + btn("segments", "检验", { cls: "primary" }),
                "controls segment-cut",
              )
            : ""),
        "between wrap",
      ),
  );
  if (!data) return initial;
  const rows = data.rows.map((r, index) => ({ ...(s.independent ? r.independent : r), index, label: r.label }));
  const worst = rows.reduce((a, b) => (a.net <= b.net ? a : b));
  const shown = slice(rows.slice().reverse(), s);
  const selected = shown.map((r) => [
    btn("window-open", r.label, { cls: "text", arg: "segment~" + r.index, after: "arrow" }),
    paint(r.net),
    points(r.excess),
    paint(r.benchmark),
    pct(r.drawdown, 2, false),
    money(r.cost),
    r.filled,
    r.n,
    r.unfilled,
    r.pending,
    s.independent ? r.from : jump(r.from),
    s.independent ? r.until : jump(r.until),
    num(r.sessions, 0),
    ...(s.independent ? [btn("segment-run", "载入", { cls: "text", arg: r.index })] : []),
  ]);
  const cash = shown.map((r) => [
    h(r.label),
    num(r.startQty, 0),
    num(r.qty, 0),
    num(r.opening),
    num(r.closing),
    paint(r.pnl, num(r.pnl)),
    paint(r.realized, num(r.realized)),
    paint(r.floatingChange, num(r.floatingChange)),
    num(r.income),
    num(r.fees),
    num(r.slippage),
    r.wins + " / " + r.n,
    r.carried,
    r.bottom ? (s.independent ? r.bottom : jump(r.bottom)) : "—",
  ]);
  return (
    initial +
    panel(
      heading(
        "分段结果",
        tabs(
          { continuous: "连续账户", independent: "独立账户" },
          s.independent ? "independent" : "continuous",
          "segment-account",
          "small",
        ),
        s.independent
          ? "每段重置本金、持仓和复核起点，持有基准也从头计算。点击区间查看计划与执行。"
          : "承接上期持仓、应收分红、待执行委托和复核节奏。点击区间查看计划与执行。",
      ) +
        stats(
          [
            ["正收益", rows.filter((r) => r.net > 0).length + " / " + rows.length],
            ["超过持有", rows.filter((r) => r.excess > 0).length + " / " + rows.length],
            ["最弱区间", worst.label],
            ["该段收益", pct(worst.net), "", color(worst.net)],
          ],
          "compact",
        ) +
        table(
          [
            "区间",
            "净收益",
            "超额（百分点）",
            "同期持有",
            "最大回撤",
            "成本",
            "成交",
            "平仓",
            "未成交",
            "待执行",
            "起始日",
            "末日",
            "交易日",
            ...(s.independent ? ["回放"] : []),
          ],
          selected,
          "分段收益",
          "account-metrics",
        ) +
        pager(s, rows.length) +
        details(
          "各段触发与有效样本",
          table(
            ["区间", "触发", "可观察", "纳入", "重叠排除", "观察期未满", "次日受限", "缺数或停牌"],
            shown.map(({ label, sample: v }) => [
              h(label),
              v.triggered,
              v.observable,
              v.n,
              v.skipped,
              v.immature,
              v.blocked,
              v.missing,
            ]),
            "分段样本核对",
          ) + note("触发按复核日五层通过计数。每段仅观察当段内的 20 个交易日，按信号先后去重叠。"),
        ) +
        details(
          "持仓、分红和盈亏核对",
          table(
            [
              "区间",
              "期初份额",
              "期末份额",
              "期初权益",
              "期末权益",
              "区间盈亏",
              "已实现变化",
              "浮盈变化",
              "确认分红",
              "佣金",
              "滑点",
              "胜 / 平仓",
              "跨段平仓",
              "回撤谷底",
            ],
            cash,
            "分段账本",
          ) +
            note(
              "区间盈亏等于已实现收益变化与浮盈变化之和。已计入应收分红、滑点和佣金。成交按执行日，跨段平仓按入场信号早于本段、平仓落在本段统计。",
            ),
        ) +
        note("仅连续收益可按顺序复合。首尾可能不足整段，已观察过的历史拆分不等于独立样本外验证。"),
    )
  );
}

const sampleColumns = ["触发", "20日可观察", "20日纳入", "排除重叠", "次日受限", "缺数或停牌", "观察期未满"];
const sampleValues = (v) => [v?.triggered, v?.observable, v?.n, v?.skipped, v?.blocked, v?.missing, v?.immature];

export function segmentsCSV(s) {
  check(!s.blind, "请先结束盲复盘");
  const { stamp, code } = s.result;
  return csv(
    [
      "研究编号",
      "账户",
      "区间",
      "起始日期",
      "截止日期",
      "交易日",
      "期初份额",
      "期末份额",
      "期初权益",
      "期末权益",
      "净收益%",
      "持有%",
      "超额(百分点)",
      "段内回撤%",
      "谷底日期",
      "盈亏",
      "已实现变化",
      "浮盈变化",
      "确认分红",
      "佣金",
      "滑点",
      "跨段平仓",
      "胜",
      "平仓",
      "标的",
      "数据类型",
      "规则编号",
      "数据编号",
      "成本",
      "成交",
      "未成交",
      "待执行",
      ...sampleColumns,
    ],
    s.segments.rows
      .slice()
      .reverse()
      .map((row) => {
        const r = s.independent ? row.independent : row;
        return [
          stamp.runId,
          s.independent ? "独立" : "连续",
          row.label,
          r.from,
          r.until,
          r.sessions,
          r.startQty,
          r.qty,
          r.opening,
          r.closing,
          r.net,
          r.benchmark,
          r.excess,
          r.drawdown,
          r.bottom,
          r.pnl,
          r.realized,
          r.floatingChange,
          r.income,
          r.fees,
          r.slippage,
          r.carried,
          r.wins,
          r.n,
          code,
          stamp.simulated ? "合成样本" : "本机数据",
          stamp.ruleId,
          stamp.dataId,
          r.cost,
          r.filled,
          r.unfilled,
          r.pending,
          ...sampleValues(r.sample),
        ];
      }),
  );
}

export function walkCSV(s) {
  check(!s.blind, "请先结束盲复盘");
  const { stamp, code } = s.result;
  const { windows, omitted, models } = s.walk;
  const rows = windows.slice();
  if (omitted) rows.push({ testFrom: omitted.from, testUntil: omitted.until, skipReason: omitted.reason });
  const metrics = [
    "净收益%",
    "持有%",
    "超额(百分点)",
    "最大回撤%",
    "成本",
    "成交",
    "平仓",
    "未成交",
    "待执行",
    ...sampleColumns,
  ];
  const values = (a, sample, benchmark = null) => [
    a?.returnPct,
    a?.benchmark ?? benchmark,
    a?.excess,
    a?.drawdown,
    a?.cost,
    a?.filled,
    a?.n,
    a?.unfilled,
    a?.pending,
    ...sampleValues(sample),
  ];
  return csv(
    [
      "研究编号",
      "标的",
      "数据类型",
      "数据编号",
      "段次",
      "训练起始日",
      "训练截止日",
      "检验或跳过起始日",
      "检验或跳过截止日",
      "入选方案",
      "入选规则编号",
      "跳过原因",
      ...metrics.map((k) => "训练" + k),
      ...metrics.map((k) => "样本外" + k),
    ],
    rows.map((w, i) => {
      const pick = w.selected == null ? null : w.scores[w.selected];
      return [
        stamp.runId,
        code,
        stamp.simulated ? "合成样本" : "本机数据",
        stamp.dataId,
        i + 1,
        w.from,
        w.until,
        w.testFrom,
        w.testUntil,
        pick?.name,
        pick ? idFor(models[w.selected].policy) : null,
        w.skipReason,
        ...values(pick?.stats, pick?.sample),
        ...values(w.outcome, w.sample, w.benchmark),
      ];
    }),
  );
}
