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
  icon,
  input,
  select,
  label,
  toggle,
  tag,
  pager,
  slice,
} from "./elements.js";
import { reasons } from "../engine/matching.js";
import { sides } from "../engine/archive.js";
import { orderFields } from "../engine/policy.js";
import { templateNames } from "../engine/templates.js";

const changeText = (o) => (o ? o.signal + " " + sides[o.side] + " · " + reasons[o.status] : "无对应委托");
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
              h(r.title),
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
      parameters: "一次调整一个或两个参数。用逗号分隔测试值，最多 60 个组合。",
      cost: "对佣金、最低佣金和滑点施加 0、1.5、2、3 倍压力。滑点取整至最近一档。",
      phase: "复核间隔保持 " + s.result.request.settings.interval + " 日，依次平移首次复核日，比较启动时点的影响。",
    }[c.kind];
    const names = axisNames(s);
    head =
      heading(
        "稳定性检验",
        tabs({ parameters: "参数", cost: "费用压力", phase: "复核起点" }, c.kind, "experiment-kind", "small"),
      ) +
      '<p class="lab-note">' +
      h(intro) +
      "</p>" +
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
  return panel(head) + results(s);
}
function walkMatrix(s) {
  const w = s.walk;
  if (!w) return "";
  const valid = w.windows.filter((r) => !r.skipped);
  const ahead = valid.filter((r) => r.outcome.excess > 0).length;
  const caption =
    "共 " +
    w.windows.length +
    " 段，通过训练门槛 " +
    w.selected +
    " 段" +
    (w.selected ? "，其中 " + ahead + " 段在后续区间超过持有基准" : "") +
    (w.unused ? "。末尾 " + w.unused + " 日尚不足一个完整窗口" : "");
  const cards = w.windows.map((r, i) => {
    const outcome = r.outcome;
    const item = r.selected == null ? null : w.models[r.selected];
    return (
      '<div class="walk-window">' +
      flex(
        "<strong>第 " +
          (i + 1) +
          " 段</strong>" +
          tag(r.skipped ? "跳过" : "入选", r.skipped ? "quiet" : "ok") +
          "<span>训练 " +
          r.from +
          " — " +
          r.until +
          "</span>" +
          icon("arrow", 14) +
          "<span>检验 " +
          r.testFrom +
          " — " +
          r.testUntil +
          "</span>",
        "wrap",
      ) +
      (item
        ? flex(
            "<b>" +
              h(item.policy.name) +
              "</b> · 净收益 " +
              paint(outcome.returnPct) +
              "　持有 " +
              paint(r.benchmark) +
              "　回撤 " +
              pct(outcome.drawdown, 2, false) +
              "　平仓 " +
              outcome.n +
              " 笔" +
              btn("walk-open", "检验期复盘", { cls: "text", arg: i, after: "arrow" }),
            "wrap",
          )
        : '<p class="lab-sub">训练期无合格方案。同期持有收益 ' + h(pct(r.benchmark)) + "，不计算策略收益。</p>") +
      details(
        "训练期的候选与筛选依据",
        table(
          ["候选", "胜 / 平仓", "胜率下界", "最大回撤", "净收益", "评分", "状态", "核对"],
          r.scores.map((a) => [
            h(a.name),
            a.stats.wins + " / " + a.stats.n,
            a.stats.interval ? pct(a.stats.interval[0], 1, false) : "—",
            pct(a.stats.drawdown, 2, false),
            paint(a.stats.returnPct),
            num(a.score),
            h(a.failed.join(" · ") || (r.selected === a.index ? "入选" : "通过")),
            btn("train-open", "复算", { arg: i + "~" + a.index, cls: "text" }),
          ]),
          "候选依据",
        ),
        i === 0,
      ) +
      "</div>"
    );
  });
  return panel(heading("样本外结果", btn("export-walk", "下载检验明细", { icon: "down" }), caption) + cards.join(""));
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
            btn("test-tab", "查看连续回放", { arg: "overview", cls: "text" }),
            p.start + " 至 " + p.end + " · 承接 " + p.entryQty + " 份持仓",
          ) +
            stats([
              ["续验收益", pct(p.returnPct), "起始权益 " + money(p.opening)],
              ["同期持有", pct(p.benchmark), "沿用原基准仓位"],
              ["续验平仓", p.later.n + " 笔", "另有跨期 " + p.crossing + " 笔"],
              ["续验胜率", pct(p.later.winRate, 1, false), "剔除冻结前信号"],
            ]),
        )
      : "")
  );
}

export function segmentView(s) {
  const data = s.segments;
  const initial = panel(
    heading(
      "分段检验",
      data ? btn("export-segments", "导出 CSV", { icon: "down" }) : "",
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
                "controls",
              )
            : ""),
        "between wrap",
      ),
  );
  if (!data) return initial;
  const { rows, worst, worstNet, positive, ahead } = data;
  const current = rows.slice().reverse(),
    shown = slice(current, s);
  const selected = shown.map((r, i) => [
    h(r.label),
    jump(r.from),
    jump(r.until),
    num(r.sessions, 0),
    paint(r.net),
    paint(r.benchmark),
    paint(r.excess, (r.excess > 0 ? "+" : "") + num(r.excess)),
    pct(r.drawdown, 2, false),
    paint(r.fresh),
    paint(r.freshBenchmark),
    btn("segment-run", "独立复算", { cls: "text", arg: rows.length - 1 - s.page * 12 - i }),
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
    num(r.fees + r.slippage),
    r.wins + " / " + r.n,
    r.carried,
    r.bottom ? jump(r.bottom) : "—",
  ]);
  return (
    initial +
    panel(
      heading(
        "连续账户",
        tag(rows.length + " 段", "indigo"),
        "从上段期末权益开始，保留持仓、分红应收、未成交委托和复核节奏。",
      ) +
        stats(
          [
            ["正收益", positive + " / " + rows.length],
            ["超过持有", ahead + " / " + rows.length],
            ["最弱区间", worst],
            ["该段收益", pct(worstNet), "", color(worstNet)],
          ],
          "compact",
        ) +
        table(
          [
            "区间",
            "起始日",
            "末日",
            "交易日",
            "连续收益",
            "同期持有",
            "超额（百分点）",
            "段内回撤",
            "独立收益",
            "独立持有",
            "操作",
          ],
          selected,
          "分段收益",
        ) +
        pager(s, rows.length) +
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
              "交易成本",
              "胜 / 平仓",
              "跨段平仓",
              "回撤谷底",
            ],
            cash,
            "分段账本",
          ) +
            note(
              "区间盈亏等于已实现收益变化与浮盈变化之和。已计入应收分红、滑点和佣金，勿重复加减。跨段平仓按入场信号早于本段、平仓落在本段统计。",
            ),
        ) +
        note(
          "连续收益可以按顺序复合。独立复算会重置本金、持仓和复核起点，并重新计算持有基准。首尾可能不足整段，已观察过的历史拆分不等于独立样本外验证。",
        ),
    )
  );
}
