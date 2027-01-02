import {
  h,
  btn,
  flex,
  heading,
  panel,
  num,
  compact,
  pct,
  paint,
  note,
  table,
  jump,
  details,
  icon,
  ci,
  input,
  select,
  label,
  toggle,
  empty,
  tag,
  namesOf,
  pager,
  slice,
} from "./elements.js?v=825085204486";
import { functions, inputs } from "../engine/formulas.js?v=fa72b92035b1";
import { check } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { layers, layerKeys, ops, modes, orderFields } from "../engine/policy.js?v=019038348ccf";
import { reasons } from "../engine/matching.js?v=f1c113aaee91";
import { templateNames } from "../engine/templates.js?v=ec1916d2be66";
import { orderStatus, decisions } from "../engine/archive.js?v=a32d05b9a7d0";
import { flowPanel, names } from "./overview.js?v=56053dbd3520";
import { pairedView } from "./paired.js?v=1e83f472bbc3";
import { touchPane } from "./first-touch.js?v=17f09b535fc9";
import { eventModes, executionPane } from "./disposition.js?v=f12790445ee0";
import { sampleSummary, observationLabels } from "./evidence.js?v=7053beaa4702";

export function assumptions(s) {
  const cfg = s.draft.settings;
  function items(keys) {
    return (
      '<div class="lab-orders">' +
      keys
        .map((k) => {
          const [name, unit, min, max, step] = orderFields[k];
          return label(
            name,
            flex(
              input("setting~" + k, cfg[k], name, "number", 'min="' + min + '" max="' + max + '" step="' + step + '"') +
                "<span>" +
                unit +
                "</span>",
              "unit-field",
            ),
          );
        })
        .join("") +
      "</div>"
    );
  }
  return (
    '<div class="lab-settings">' +
    heading("账户与成交") +
    items(["capital", "allocation", "limitPct", "feeBps", "minimum", "slipTicks"]) +
    note(
      "一个基点等于万分之一。信号日按限价和佣金确定整手数量，次日开盘计入滑点后超限则买单失效。卖出遇到限制时逐日顺延。",
    ) +
    heading("复核与风控") +
    items(["interval", "offset", "hold", "stop", "take", "trail", "cooldown"]) +
    '<div class="lab-orders">' +
    label("决策时间 · 北京", input("setting~clock", cfg.clock, "决策时间", "time", 'min="15:00" max="23:59"')) +
    label(
      "入场触发",
      select("setting~trigger", { level: "每次满足", edge: "复核时由否转是" }, cfg.trigger, "入场触发"),
    ) +
    "</div>" +
    note(
      "入场按复核间隔检查，首次偏移从回测起点算起。风险控制与退出每日收盘判断，下一交易日执行。止损、止盈和回撤设为 0 表示关闭。冷却含卖出日。",
    ) +
    details(
      "成交模型的边界",
      "<p>单标的单仓、无杠杆、不计现金利息。以首份可用日线的开盘价模拟成交，不模拟集合竞价排队、市场冲击或部分成交。费率已含自定的综合成本，未另计税费。止损按日终持仓净值判断，无法保护日内或隔夜跳空。</p><p>当日可用日线缺失时不撮合。停牌、涨停买入、跌停卖出按未成交处理。限价按最小报价向下取整，卖单使用开盘价减滑点。登记日收盘确认份额，除息日计入应收，到账日收盘后可用。</p>",
    ) +
    "</div>"
  );
}
export function design(s) {
  const body = s.draft.policy;
  const selects = Object.fromEntries([
    ...Object.entries(inputs),
    ...s.info.factors.map((n) => [n, n]),
    ...body.indicators.filter((i) => i.name).map((i) => [i.name, i.name]),
  ]);
  const options =
    '<datalist id="lab-variables">' +
    [...Object.keys(selects), ...s.params.map((x) => x.key)]
      .map((k) => '<option value="' + h(k) + '"></option>')
      .join("") +
    "</datalist>";
  const date = s.result.days[s.index];
  const params = s.params
    .map((p, i) =>
      flex(
        input("param~" + i + "~key", p.key, "参数名 " + (i + 1), "text", 'maxlength="32"') +
          input("param~" + i + "~value", p.value, "参数值 " + (i + 1), "number", 'step="any"') +
          btn("del-param", "", { icon: "close", arg: i, title: "删除参数 " + (i + 1), cls: "bare" }),
        "param-pair",
      ),
    )
    .join("");
  const ids = body.indicators
    .map((item, i) => {
      const k = "metric~" + i + "~";
      return (
        '<div class="formula-row">' +
        input(k + "name", item.name, "指标名 " + (i + 1), "text", 'maxlength="32" placeholder="如 动量"') +
        input(
          k + "formula",
          item.formula,
          "指标公式 " + (i + 1),
          "text",
          'maxlength="240" placeholder="如 roc(total,20)" spellcheck="false"',
        ) +
        '<span class="numeric">' +
        (s.dirty ? "待计算" : compact(date.values[item.name], 5)) +
        "</span>" +
        btn("del-metric", "", { arg: i, icon: "close", title: "删除指标 " + (i + 1), cls: "bare" }) +
        "</div>"
      );
    })
    .join("");
  const first = panel(
    heading("研究假设", btn("templates", "选择模板", { icon: "pulse" })) +
      '<div class="idea-grid">' +
      label("规则名", input("policy~name", body.name, "规则名", "text", 'maxlength="60"')) +
      label(
        "想验证什么",
        input(
          "policy~hypothesis",
          body.hypothesis,
          "研究假设",
          "text",
          'maxlength="300" placeholder="在什么条件下，预计会发生什么？"',
        ),
      ) +
      "</div>",
  );
  const fields = Object.entries(inputs)
    .map(([k, v]) => "<code>" + k + "</code> " + v)
    .concat(s.info.factors.map((k) => "<code>" + h(k) + "</code> 外部指标"))
    .join("　");
  const formulas = panel(
    heading(
      "自定义指标",
      btn("add-metric", "添加指标", { icon: "plus", disabled: body.indicators.length >= 20 }),
      "使用原始行情、含息指数或自己导入的指标",
    ) +
      '<div class="formula-row formula-head"><span>名称</span><span>计算公式</span><span>' +
      h(date.date) +
      "</span></div>" +
      ids +
      details(
        "可用字段与函数",
        "<p>" +
          fields +
          "</p><p>total 从 100 开始，按除息日每份现金和收盘价计算含息变动。涨跌幅和分位的单位为百分数。缺失值或除以零时跳过判断。</p>" +
          table(
            ["函数", "示例与定义"],
            Object.entries(functions).map(([k, v]) => [k, h(v)]),
            "函数参考",
            "descriptive",
          ) +
          "<p>支持四则运算、括号和指标间引用。窗口可填 1 至 750 的整数或参数名。连续天数按交易日确认，条件不成立或当日缺数据都会打断连续记录。</p>",
      ) +
      heading(
        "可调参数",
        btn("add-param", "添加参数", { cls: "text", icon: "plus", disabled: s.params.length >= 20 }),
      ) +
      (params
        ? '<div class="param-grid">' + params + "</div>"
        : '<p class="lab-sub">可把数字改成参数名，测试不同窗口或阈值。</p>'),
  );
  const groups = layerKeys
    .map((key, i) => {
      const g = body.layers[key],
        prefix = "group~" + key + "~";
      const rules = g.rules
        .map((r, j) => {
          const p = "rule~" + key + "~" + j + "~",
            name = layers[key] + " " + (j + 1);
          const vars = { ...selects };
          if (!Object.hasOwn(vars, r.left)) vars[r.left] = "待核 · " + r.left;
          return (
            '<div class="condition ' +
            (r.enabled ? "" : "off") +
            '">' +
            '<input type="checkbox" data-input="' +
            p +
            'enabled" aria-label="启用' +
            name +
            '" ' +
            (r.enabled ? "checked" : "") +
            ">" +
            select(p + "left", vars, r.left, name + " 左值") +
            select(p + "op", ops, r.op, name + " 比较方式") +
            input(p + "right", r.right, name + " 比较值", "text", 'list="lab-variables" placeholder="数值或指标"') +
            "<label>" +
            input(p + "days", r.days, name + " 连续天数", "number", 'min="1" max="60"') +
            " 日</label>" +
            (g.mode === "score"
              ? "<label>权重 " +
                input(p + "weight", r.weight, name + " 权重", "number", 'min="1" max="1000"') +
                "</label>"
              : "") +
            btn("del-rule", "", { icon: "close", title: "删除" + name, arg: key + "~" + j, cls: "bare" }) +
            "</div>"
          );
        })
        .join("");
      return (
        '<div class="condition-layer">' +
        flex(
          "<strong><small>0" +
            (i + 1) +
            "</small>" +
            layers[key] +
            "</strong>" +
            flex(
              (g.rules.length ? select(prefix + "mode", modes, g.mode, layers[key] + " 组合") : "") +
                (g.mode === "score"
                  ? "<label>至少 " +
                    input(
                      prefix + "threshold",
                      g.threshold,
                      layers[key] + " 分数线",
                      "number",
                      'min="0.01" max="100"',
                    ) +
                    " 分</label>"
                  : "") +
                btn("add-rule", "加条件", { arg: key, icon: "plus", cls: "text", disabled: g.rules.length >= 12 }),
              "tight",
            ),
          "between",
        ) +
        (rules || '<p class="lab-sub">' + (key === "entry" ? "需至少启用一个入场条件" : "未设置") + "</p>") +
        "</div>"
      );
    })
    .join("");
  return (
    first +
    '<div class="design-grid"><div>' +
    formulas +
    panel(
      heading("信号组合", "", "前三层须通过，风险否决和退出须明确未触发。") +
        options +
        groups +
        flex(btn("reset", "撤回未运行修改") + btn("run", "运行回测", { cls: "primary", icon: "play" }), "end"),
    ) +
    "</div>" +
    "<aside>" +
    panel(
      heading("检验思路") +
        '<p class="lab-note">先检验信号是否有区分度，再核对实际能否成交。最后用未参与选择的数据复核。</p>' +
        btn("study-tab", "看触发后表现", { arg: "events", cls: "subtle wide", after: "arrow" }) +
        btn("test-tab", "逐项停用条件", { arg: "ablation", cls: "wide", after: "arrow" }) +
        btn("test-tab", "测试参数稳定性", { arg: "sensitivity", cls: "wide", after: "arrow" }),
    ) +
    flowPanel(s) +
    note("当前统计基于最近一次成功运行。条件停用后不参与判定和加权。") +
    "</aside></div>"
  );
}
export function templatePane(s) {
  return (
    '<div class="template-grid">' +
    Object.entries(templateNames)
      .map(
        ([k, n]) =>
          '<button class="template-item" data-act="load-template" data-arg="' +
          k +
          '"><strong>' +
          n +
          icon("next") +
          "</strong><p>" +
          h(
            {
              trend: "中期均线向上，短期涨幅确认",
              momentum: "用一段时间的含息涨幅决定是否持有",
              rebound: "上涨环境里等待阶段回撤和短期反弹",
              oversold: "长期均线上方出现短期超卖",
              score: "量、价、动量和强弱按权重打分",
            }[k],
          ) +
          "</p></button>",
      )
      .join("") +
    "</div>" +
    note("模板会载入对应的持有、复核和风控参数。资金、费率、滑点与决策时点沿用当前输入。模板仅供研究。")
  );
}
function eventRows(s) {
  check(!s.blind, "请先结束盲复盘");
  const e = s.events;
  const days = new Map(s.result.days.map((d) => [d.date, d]));
  return e.points
    .concat(e.excluded)
    .filter((p) => !s.filter || s.filter === p.status)
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((p) => {
      const d = days.get(p.date);
      const order = d.order ? s.result.orders[d.order - 1] : null;
      return { ...p, decision: decisions[d.decision], execution: order ? orderStatus(order) : reasons[d.reason] };
    });
}
export function eventsCSV(s) {
  const { stamp, code, to } = s.result;
  const e = s.events;
  return csv(
    [
      "研究编号",
      "规则编号",
      "数据编号",
      "标的",
      "数据类型",
      "研究截止日",
      "信号口径",
      "观察日数",
      "排除重叠",
      "信号日",
      "观察至",
      "观察状态",
      "指标",
      "指标值",
      "标的含息涨跌(%)",
      "最大不利(%)",
      "最大有利(%)",
      "策略动作",
      "委托结果或原因",
    ],
    eventRows(s).map((p) => [
      stamp.runId,
      stamp.ruleId,
      stamp.dataId,
      code,
      stamp.simulated ? "合成样本" : "本机数据",
      to,
      eventModes[e.mode],
      e.focus,
      e.separate ? "是" : "否",
      p.date,
      p.until,
      observationLabels[p.status],
      e.metric,
      p.value,
      p.move,
      p.worst,
      p.best,
      p.decision,
      p.execution,
    ]),
  );
}
export function events(s) {
  const e = s.events;
  const opts = s.eventConfig;
  const controls = flex(
    label("信号口径", select("event~mode", eventModes, opts.mode, "信号口径")) +
      (s.eventExec || s.eventTouch
        ? ""
        : label("相关性指标", select("event~metric", namesOf(s.result), opts.metric, "相关性指标"))) +
      label(
        "查看持有期",
        select("event~focus", { 1: "1 日", 5: "5 日", 10: "10 日", 20: "20 日", 60: "60 日" }, opts.focus, "持有期"),
      ) +
      toggle("event~separate", opts.separate, "剔除重叠信号"),
    "controls",
  );
  const title = heading(
    s.eventTouch ? "先触及上界还是下界" : s.eventExec ? "信号触发后的成交去向" : "条件触发后，价格怎么走",
    e
      ? flex(
          (s.eventExec ? "" : btn("touch-view", s.eventTouch ? "返回价格观察" : "查看触线顺序")) +
            (s.eventTouch ? "" : btn("event-view", s.eventExec ? "返回价格观察" : "查看成交去向")),
        )
      : "",
    s.eventTouch
      ? "从信号次日开盘观察含息价格。仅复核历史路径，不模拟止盈、止损或成交。"
      : s.eventExec
        ? "按所选信号统计，点击去向查看每一笔。"
        : "按所选口径观察信号。成交与平仓取自全期策略账户，独立计数。",
  );
  if (!e) return panel(title + controls);
  if (s.eventTouch) return touchPane(s, title + controls);
  if (s.eventExec) return executionPane(s, title + controls);
  const rows = e.rows.map((r) => [
    btn("horizon", r.h + " 日", { arg: r.h, cls: "text" }),
    r.n,
    paint(r.mean),
    paint(r.baseline.mean),
    paint(r.diff, r.diff == null ? "—" : (r.diff > 0 ? "+" : "") + num(r.diff)),
    pct(r.winRate, 1, false),
    ci(r.interval),
    paint(r.mae),
    paint(r.mfe),
    num(r.ic, 3),
  ]);
  const points = eventRows(s);
  return (
    panel(
      title +
        controls +
        sampleSummary(
          e.rows.find((r) => r.h === e.focus),
          s.result.stats,
        ) +
        table(
          [
            "持有期",
            "纳入",
            "均值",
            "同期均值",
            "差值 / 百分点",
            "上涨比例",
            "95% 区间",
            "平均不利",
            "平均有利",
            "秩相关",
          ],
          rows,
          "持有期研究",
          "",
          e.rows.findIndex((x) => x.h === opts.focus),
        ) +
        details(
          "各期样本数与统计口径",
          table(
            [
              "持有期",
              "触发",
              "可观察",
              "纳入",
              "重叠排除",
              "观察期未满",
              "次日受限",
              "缺数或停牌",
              "同期样本",
              "秩相关样本",
            ],
            e.rows.map((r) => [
              r.h + " 日",
              r.triggered,
              r.observable,
              r.n,
              r.skipped,
              r.immature,
              r.blocked,
              r.missing,
              r.baseline.n,
              r.icN,
            ]),
            "观察样本核对",
          ) +
            "<p>可观察数由纳入和重叠排除组成。再加上观察期未满、次日不可买、行情缺失或期末停牌，即为全部触发。</p>" +
            "<p>从下一交易日开盘到第 N 日收盘，计入期间应得现金分红，忽略佣金、滑点和资金约束。1 日只描述当日变化，无法用于 T+1 当天平仓。</p><p>同期均值覆盖可观察的复核日。剔除重叠时只筛选信号组。秩相关为所有可观察复核日指标值与随后变化的 Spearman 系数。重叠样本可能相关，区间仅供描述。结果不参与信号生成。</p>",
        ),
    ) +
    panel(
      heading(
        e.focus + " 日观察明细",
        flex(
          select("event-filter", { "": "全部触发", ...observationLabels }, s.filter, "筛选观察状态") +
            btn("export-events", "导出筛选结果", { icon: "down", disabled: !points.length }),
          "tight wrap outcome-tools",
        ),
        eventModes[e.mode] + " · 共 " + points.length + " 条 · 点击信号日查看当时的判断。",
      ) +
        (points.length
          ? table(
              [
                "信号日",
                "观察状态",
                "变化",
                "策略动作",
                "委托结果或原因",
                "观察至",
                namesOf(s.result)[e.metric] || e.metric,
                "最大不利",
                "最大有利",
              ],
              slice(points, s).map((p) => [
                jump(p.date),
                h(observationLabels[p.status]),
                paint(p.move),
                h(p.decision),
                h(p.execution),
                jump(p.until),
                compact(p.value, 5),
                paint(p.worst),
                paint(p.best),
              ]),
              "触发后表现",
            ) + pager(s, points.length)
          : s.filter
            ? empty("本筛选下没有记录")
            : empty("当前口径没有信号", "可切换到仅入场层，或查看首个阻断条件。")),
    )
  );
}
export function scan(s) {
  if (s.paired && !s.dirty) return pairedView(s);
  const rows = s.scanned || [];
  const intro = heading(
    "同一规则，逐个标的观察",
    btn("scan", "重新扫描", { icon: "pulse" }),
    "各自按可用日期独立模拟。选另一标的做同区间对照，两侧从共同起点重新记账。",
  );
  return panel(
    intro +
      (rows.length
        ? table(
            ["标的", "实际区间", "最近收盘判断", "原因", "通过日", "平仓", "策略净收益", "持有", "最大回撤", "操作"],
            rows.map((r, i) =>
              r.skipped
                ? [h(r.code), h(r.skipped), ...Array(8).fill("—")]
                : [
                    h(names(s)[r.code]),
                    h(r.start + " – " + r.end),
                    h(decisions[r.decision]),
                    h(reasons[r.reason] || "—"),
                    r.qualified,
                    r.stats.n,
                    paint(r.stats.returnPct),
                    paint(r.stats.benchmark),
                    pct(r.stats.drawdown, 2, false),
                    flex((r.code === s.result.code ? tag("当前标的") :
                      btn("paired-run", "同区间对照", { arg: i })) +
                      btn("scan-open", "复盘", { arg: i, cls: "text", after: "arrow" })),
                  ],
            ),
            "跨标的观察",
          )
        : empty("正在逐个核算")) +
      note("不同样本的起止日期与披露时点可能不同。该表展示规则迁移效果，不代表可同时持有的组合收益。"),
  );
}
