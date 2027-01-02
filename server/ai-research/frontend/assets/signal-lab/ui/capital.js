import {
  btn,
  flex,
  heading,
  panel,
  note,
  label,
  input,
  select,
  table,
  empty,
  money,
  pct,
  num,
  compact,
  pager,
  slice,
  h,
} from "./elements.js?v=825085204486";
import { check, own } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { orderStatus } from "../engine/archive.js?v=a32d05b9a7d0";
import { amounts } from "../engine/capital.js?v=99f75e455693";

const scopes = { all: "全部买入尝试", small: "预算不足", failed: "执行未成交", pending: "等待执行", filled: "成交" };
const fields = [
  ["期末权益", (a) => money(a.equity)],
  ["净收益率", (a) => pct(a.result)],
  ["同本金基准", (a) => pct(a.benchmarkPct)],
  ["相对基准", (a) => num(a.excess) + " 个百分点"],
  ["最大回撤", (a) => pct(a.drawdown, 2, false)],
  ["买入尝试", (a) => a.strategy.buys.length],
  ["预算不足", (a) => a.strategy.small],
  ["执行未成交", (a) => a.strategy.failed],
  ["等待执行", (a) => a.strategy.pending],
  ["买入成交", (a) => a.strategy.bought],
  ["基准买入成交", (a) => a.benchmark.bought],
  ["平仓笔数", (a) => a.closed],
  ["持仓日占比", (a) => pct(a.exposure, 1, false)],
  ["双边佣金", (a) => money(a.strategy.charged)],
  ["受最低佣金影响", (a) => a.strategy.minimumCount + " / " + a.strategy.fills + " 笔"],
  ["其中多付佣金", (a) => money(a.strategy.extra)],
  ["多付占本金", (a) => compact(a.extraBps) + " 基点"],
  ["双边滑点", (a) => money(a.slippage)],
];

export function capitalsInput(current, raw) {
  check(typeof raw === "string" && raw.length <= 100, "请填写对照本金");
  const values = raw.split(/[,，、;；]/).map((s) => s.trim());
  check(
    values.every((s) => /^[0-9]{1,9}$/.test(s)),
    "请用逗号分隔 1 至 4 个整元数值",
  );
  return amounts(current, values).slice(1);
}

function active(s) {
  const { data, which, scope, raw } = s.capital;
  check(
    !s.blind &&
      !s.dirty &&
      s.view === "backtest" &&
      s.tab === "sensitivity" &&
      s.sensitivity.kind === "capital" &&
      data &&
      data.runId === s.result.stamp.runId &&
      own(scopes, scope) &&
      Number.isInteger(which) &&
      which >= 0 &&
      which < data.accounts.length,
    "请按当前方案重新核对本金",
  );
  const values = capitalsInput(s.result.request.settings.capital, raw);
  check(
    data.accounts.length === 1 + values.length &&
      data.accounts[0].capital === s.result.request.settings.capital &&
      values.every((v, i) => v === data.accounts[i + 1].capital),
    "本金已更改，请重新核对",
  );
  const account = data.accounts[which];
  const buys = account.strategy.buys.filter(
    (o) =>
      scope === "all" || (scope === "failed" ? !["small", "pending", "filled"].includes(o.status) : o.status === scope),
  );
  return { data, account, buys, scope };
}

const status = (o) => orderStatus({ ...o, side: "buy" });
export function capitalCSV(s, kind) {
  const { data: d, account, buys, scope } = active(s),
    cfg = s.result.request.settings;
  const header = [
    "当前研究编号",
    "行情",
    "标的",
    "起日",
    "止日",
    "每手份额",
    "投入上限%",
    "限价上浮%",
    "单边佣金基点",
    "最低佣金",
    "单边滑点档",
    "本金",
  ];
  const meta = (a) => [
    d.runId,
    d.simulated ? "模拟" : "导入",
    d.code,
    d.from,
    d.to,
    d.lot,
    cfg.allocation,
    cfg.limitPct,
    cfg.feeBps,
    cfg.minimum,
    cfg.slipTicks,
    a.capital,
  ];
  if (kind === "accounts")
    return csv(
      [
        ...header,
        "当前本金",
        "期末权益",
        "净收益率%",
        "同本金基准%",
        "相对基准百分点",
        "最大回撤%",
        "买入尝试",
        "预算不足",
        "执行未成交",
        "等待执行",
        "买入成交",
        "基准买入尝试",
        "基准预算不足",
        "基准买入成交",
        "平仓笔数",
        "持仓日占比%",
        "双边成交",
        "双边佣金",
        "因最低佣金多付笔数",
        "其中多付佣金",
        "多付占本金基点",
        "双边滑点",
      ],
      d.accounts.map((a, i) => {
        const t = a.strategy,
          b = a.benchmark;
        return [
          ...meta(a),
          i ? "否" : "是",
          a.equity,
          a.result,
          a.benchmarkPct,
          a.excess,
          a.drawdown,
          t.buys.length,
          t.small,
          t.failed,
          t.pending,
          t.bought,
          b.attempts,
          b.small,
          b.bought,
          a.closed,
          a.exposure,
          t.fills,
          t.charged,
          t.minimumCount,
          t.extra,
          a.extraBps,
          a.slippage,
        ];
      }),
    );
  check(kind === "buys" && buys.length, "没有可导出的买入记录");
  return csv(
    [
      ...header,
      "范围",
      "委托编号",
      "下单日",
      "限价",
      "可用预算",
      "最小非零份额",
      "起订预算",
      "预算缺口",
      "委托份额",
      "限价含佣",
      "执行日",
      "状态",
      "成交价",
      "成交金额",
      "实际佣金",
    ],
    buys.map((o) => [
      ...meta(account),
      scopes[scope],
      o.id,
      o.signal,
      o.limit,
      o.budget,
      o.minQty,
      o.need,
      o.gap,
      o.qty,
      o.reserved,
      o.execution,
      status(o),
      o.price,
      o.gross,
      o.fee,
    ]),
  );
}

function results(s) {
  const { data: d, account, buys, scope } = active(s);
  const names = Object.fromEntries(d.accounts.map((a, i) => [i, (i ? "对照 " : "当前 ") + money(a.capital)]));
  const summary =
    heading(
      "各档本金表现",
      btn("capital-csv", "导出各档", { arg: "accounts", icon: "download" }),
      "当前方案排在首列，各档都重新撮合买入持有基准。",
    ) +
    table(
      ["核对项", ...Object.values(names)],
      fields.map(([title, render]) => [title, ...d.accounts.map(render)]),
      "各档本金表现",
    ) +
    note("预算不足在信号日即确定。执行未成交另计停牌、价格限制等。基准买入成交为 0 时，基准仍持有现金。") +
    note("多付佣金按每次买卖实扣与单笔按比例四舍五入到分的差额累计，已含在双边佣金内。分母为全部成交笔数。");
  const ctl =
    heading(
      "逐笔核对买入预算",
      btn("capital-csv", "导出买入", { arg: "buys", icon: "download", disabled: !buys.length }),
      "每手 " + num(d.lot, 0) + " 份。按委托限价和佣金预留，执行时再按成交价计费。",
    ) +
    flex(
      label("查看账户", select("capital~which", names, s.capital.which, "查看本金账户")) +
        label("买入结果", select("capital~scope", scopes, scope, "买入结果")),
    ) +
    note("起订预算须同时满足未取整的限价、整手份额和含佣扣款，并能生成金额大于零的委托。缺口按单笔可用预算计算。");
  const detail = buys.length
    ? table(
        ["下单日", "结果", "起订预算", "预算", "缺口", "委托份额", "限价", "限价含佣", "执行日", "成交金额", "佣金"],
        slice(buys, s).map((o) => [
          h(o.signal),
          h(status(o)),
          money(o.need),
          money(o.budget),
          o.gap ? money(o.gap) : "—",
          num(o.qty, 0),
          compact(o.limit, 4),
          o.qty ? money(o.reserved) : "—",
          h(o.execution || "—"),
          money(o.gross),
          money(o.fee),
        ]),
        "策略买入预算",
      ) + pager(s, buys.length)
    : empty(account.strategy.buys.length ? "该账户没有符合条件的买入尝试" : "该账户没有买入尝试");
  return "<div data-capital-results>" + panel(summary) + panel(ctl + detail, "capital-ledger") + "</div>";
}

export function capitalView(s, controls) {
  const cfg = s.result.request.settings;
  return (
    panel(
      controls +
        flex(
          label("对照本金（元）", input("capital~raw", s.capital.raw, "对照本金", "text", 'maxlength="100"')) +
            btn("capital-run", "重算各档", { icon: "play", cls: "primary" }),
        ) +
        note(
          "当前本金 " +
            money(cfg.capital) +
            "。另填 1 至 4 档整元金额，用逗号隔开。规则、投入上限、费用、决策时间和区间保持一致。",
        ),
    ) + (s.capital.data && !s.dirty ? results(s) : "")
  );
}
