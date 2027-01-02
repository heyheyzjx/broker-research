import { check, stable } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import { pressureTerms, pressureLimit } from "../engine/cost-pressure.js?v=0e2372b28194";
import { h, jump, money, paint, heading, panel, table, note, details } from "./elements.js?v=825085204486";

export function pressureReport(s) {
  check(
    !s.blind &&
      s.view === "backtest" &&
      s.tab === "sensitivity" &&
      s.sensitivity?.kind === "cost" &&
      s.experiment?.kind === "cost",
    "请先完成费用压力检验",
  );
  const scenarios = s.experiment.results;
  const base = scenarios[0];
  check(
    base?.stats && stable(base.request) === stable(s.result.request) && base.stats.equity === s.result.stats.equity,
    "方案已变化，请重新检验费用",
  );
  const seen = new Map();
  const rows = scenarios.map((r) => {
    const { terms, first, different, delta } = r.pressure;
    const key = stable(terms);
    const same = seen.get(key);
    if (r.skipped) {
      check(!r.stats && !r.request && r.skipped === pressureLimit(terms), "未执行原因已变动");
      return { ...r, terms };
    }
    const cfg = r.request.settings;
    check(
      !pressureLimit(terms) &&
        key === stable(pressureTerms(cfg)) &&
        stable({ ...r.request, settings: { ...cfg, ...base.pressure.terms } }) === stable(base.request),
      "费用参数与回测不一致",
    );
    check(
      Number.isSafeInteger(different) &&
        different >= 0 &&
        different <= r.stats.sessionCount &&
        !!different === !!first &&
        (!first || first.base !== first.trial) &&
        delta.price + delta.income + delta.fee + delta.slip === delta.net &&
        delta.net === Math.round(r.stats.equity * 100) - Math.round(base.stats.equity * 100),
      "档位差额与账户不符",
    );
    if (!same) seen.set(key, r.title);
    return { ...r, terms, first, different, delta, same };
  });
  return { rows, distinct: seen.size };
}

export function pressureCSV(s) {
  const { rows } = pressureReport(s);
  const { request, stamp, code } = s.result;
  return csv(
    [
      "研究编号",
      "方案",
      "起始",
      "截至",
      "收益率%",
      "最大回撤%",
      "胜率%",
      "平仓笔数",
      "总成本",
      "与原方案首个交易路径差异",
      "标的",
      "数据类型",
      "单边佣金(基点)",
      "最低佣金(元)",
      "单边滑点(档)",
      "未执行原因",
      "相同参数的首档",
      "持仓份额不同天数",
      "首次份额不同日",
      "当天原方案份额",
      "当天本档份额",
      "价格盈亏差(元)",
      "分红差(元)",
      "佣金影响(元)",
      "滑点影响(元)",
      "期末权益差(元)",
    ],
    rows.map((r) => [
      stamp.runId,
      r.title,
      request.start,
      request.end,
      r.stats?.returnPct,
      r.stats?.drawdown,
      r.stats?.winRate,
      r.stats?.n,
      r.stats?.cost,
      r.difference?.day,
      code,
      stamp.simulated ? "合成样本" : "本机数据",
      r.terms.feeBps,
      r.terms.minimum,
      r.terms.slipTicks,
      r.skipped,
      r.same,
      r.different,
      r.first?.date,
      r.first?.base,
      r.first?.trial,
      ...["price", "income", "fee", "slip", "net"].map((k) => (r.delta ? r.delta[k] / 100 : null)),
    ]),
  );
}

export function pressureView(s) {
  const { rows, distinct } = pressureReport(s);
  const skipped = rows.filter((r) => r.skipped).length;
  const comparable = rows.filter((r) => !r.skipped);
  const same = comparable.length - distinct;
  const signed = (key) => (r) => paint(r.delta[key], money(r.delta[key] / 100));
  const metrics = [
    ["单边佣金（基点）", (r) => r.terms.feeBps],
    ["最低佣金（元）", (r) => r.terms.minimum],
    ["单边滑点（档）", (r) => r.terms.slipTicks],
    ["价格盈亏差", signed("price")],
    ["分红差", signed("income")],
    ["佣金影响", signed("fee")],
    ["滑点影响", signed("slip")],
    ["期末权益差", signed("net")],
    ["份额不同天数", (r) => r.different],
    ["首次份额不同日", (r) => jump(r.first?.date)],
    ["首日份额（原 → 本档）", (r) => (r.first ? r.first.base + " → " + r.first.trial : "—")],
  ];
  return panel(
    heading(
      "费用与持仓差额",
      "",
      "含当前方案共执行 " + comparable.length + " 档，实际有 " + distinct + " 组不同参数。各项金额均与当前方案比较。",
    ) +
      (skipped
        ? note(
            rows
              .filter((r) => r.skipped)
              .map((r) => r.title + " 未执行，" + r.skipped + "。")
              .join(""),
          )
        : "") +
      (same
        ? note(
            "取整或原费率为零会产生相同档位。" +
              comparable
                .filter((r) => r.same)
                .map((r) => r.title + " 与" + r.same + "参数相同。")
                .join(""),
          )
        : "") +
      table(
        ["对比项", ...comparable.map((r) => (r.x == null ? "当前方案" : !r.x ? "零摩擦" : "× " + r.x))],
        metrics.map(([title, value]) => [h(title), ...comparable.map(value)]),
        "各档费用与持仓差额",
      ) +
      details(
        "怎样核对权益差",
        "<p>每档以同一本金独立撮合。按实际持仓计算价格盈亏，成交金额按开盘价还原，分红按应收确认。佣金和滑点影响取原方案支出减本档支出，节省为正。四项之和等于本档期末权益减原方案期末权益。</p>" +
          "<p>费用可能改变可买手数，滑点还可能使委托无法成交。份额比较看每天收盘，包含尚未平仓的持仓。点首次不同日期复盘当前方案，用下表的载入按钮切换到相应档位。下表的交易路径只比较委托方向、日期、执行日和状态。</p>",
      ),
    "cost-pressure",
  );
}
