import {
  h,
  btn,
  table,
  note,
  heading,
  flex,
  panel,
  stats,
  pct,
  tag,
  select,
  input,
  label,
  toggle,
  details,
  num,
} from "./elements.js?v=825085204486";
import { reasons } from "../engine/matching.js?v=bc99f071907b";
import { reader } from "../engine/market-history.js?v=80035da47396";
import { scopeKind } from "../engine/module-study.js?v=763fe2dd7555";
import { csv } from "../engine/csv.js?v=41569def0cba";

const action = (id, name, opts = {}) => btn("mod-" + id, name, opts);
const back = () => action("rotate-close", "返回组合草稿");
const line = (raw) =>
  raw
    ? raw.date +
      " · 第 " +
      raw.revision +
      " 版 · " +
      raw.available.slice(0, 16).replace("T", " ") +
      " 入库"
    : "无有效观测";
export function observationView(m, s) {
  const data = m.observations;
  const buttons = flex(
    (!s.offline ? action("sync", "同步观测") : "") +
      action("save-market", "下载快照", { disabled: !data?.rows.length }),
  );
  const csi =
    m.rotation.mode === "csi" ||
    (m.rotation.mode === "pool" && data?.rows.some((r) => r.kind === "csi"));
  const family = csi ? "中证" : "申万";
  let body = heading(
    "宏观与" + family + "行业",
    buttons,
    "每天 17:40、20:40 更新 · 北京时间 · 仅在此页读取，不上传标的和持仓",
  );
  if (m.notice) body += note(m.notice, "warn");
  if (data?.rows.length) {
    const last = data.rows.at(-1).available.slice(0, 10);
    const { monthly, market, breadth, state, known, yes } = reader(
      data,
      "23:59",
      csi ? "csi" : "market",
    )(last);
    const list =
      market?.industries.slice().sort((a, b) => b.excess - a.excess) || [];
    body +=
      flex(
        tag(state, "indigo") +
          " " +
          h(last) +
          " 快照 · " +
          yes +
          " 票通过，" +
          known +
          " 项已知 · " +
          h(m.origin),
      ) +
      stats([
        ["制造业 PMI", num(monthly?.pmi), monthly?.source],
        ["股债利差", num(market?.erp), "百分点"],
        [
          "沪深 300 偏离",
          pct(market?.trend),
          "60 日均线 · " + (market?.source || "主站行情"),
        ],
        ["行业广度", pct(breadth), family + "行业指数站上均线"],
      ]) +
      note(
        "月度 · " +
          line(monthly) +
          "。行情 · " +
          line(market) +
          "。共 " +
          data.rows.length +
          " 条快照。这是文件最近一次入库时的状态，回测逐日重读。",
      ) +
      details(
        "行业强弱 · " + list.length + " / " + (market?.expected ?? 0),
        table(
          [
            family + "行业",
            "代码",
            "20 日价格超额（百分点）",
            "60 日均线偏离",
            "来源",
          ],
          list.map((x) => [
            h(x.name),
            h(x.code),
            num(x.excess),
            pct(x.trend),
            h(x.source || "主站申万"),
          ]),
          family + "行业价格强弱",
        ),
      );
  } else
    body += note("暂无快照。可直接用 ETF 行情试算，或读取主站导出的观测文件。");
  return panel(
    body +
      details(
        "观测口径与离线导入",
        note(
          "制造业 PMI ≥ 50、沪深 300 盈利收益率减十年国债收益率 ≥ 3 个百分点、沪深 300 站上 60 日均线、至少一半行业指数站上 60 日均线。三票及以上进攻，两票中性，至多一票防守。缺失可改变分档时待核。PMI 有效 50 个自然日，行情 10 日。",
        ) +
          note(
            "中证指数官网优先，腾讯行情仅补同代码、同日期序列。申万沿用主站采集。行业按价格指数相对沪深 300 的 20 日涨幅差排序。行业指数广度与成分股广度、价格涨幅与含息收益分别使用。资料来自统计局、东方财富及主站已有免费行情。",
          ) +
          flex(
            '<input aria-label="观测文件" type="file" accept=".json" data-market-file>' +
              action("read-market", "读取观测文件"),
          ),
      ),
  );
}

function curve(book) {
  const vals = book.days.map((x) => x.equityPct),
    low = Math.min(...vals, 0),
    high = Math.max(...vals, 0);
  const y = (v) => 8 + (104 * (high - v)) / (high - low || 1);
  const points = vals
    .map(
      (v, i) =>
        ((760 * i) / Math.max(1, vals.length - 1)).toFixed(2) +
        "," +
        y(v).toFixed(2),
    )
    .join(" ");
  return (
    '<svg class="rotation-curve" viewBox="0 0 760 120" role="img" aria-label="扣费后累计收益曲线，虚线为起始本金"><path d="M0 ' +
    y(0) +
    'H760" stroke="#98a3bb" stroke-dasharray="5 4"/><polyline fill="none" stroke="#4f54c9" stroke-width="2" points="' +
    points +
    '"/></svg>'
  );
}
function report(x) {
  const { stats: a, reviews, book } = x;
  const list = reviews.slice(-80).reverse();
  return (
    panel(
      heading(
        "轮动复核",
        flex(
          action("rotate-export", "导出全部明细", { cls: "primary" }) +
            action("rotate-edit", "调整轮动") +
            back(),
        ),
        x.recipe.name +
          " · " +
          x.from +
          " 至 " +
          x.to +
          " · " +
          (x.snapshotId ? "快照 " + x.snapshotId : "ETF 行情分组"),
      ) +
        stats([
          ["扣费后收益", pct(a.returnPct), "含期末持仓"],
          ["最大回撤", pct(a.drawdown)],
          ["平仓胜率", pct(a.winRate), "已平 " + a.n + " 笔"],
          [
            "费用与滑点",
            num(a.cost),
            "未成交 " + a.unfilled + " · 在途 " + a.pending,
          ],
        ]) +
        curve(book) +
        flex(h(x.from) + " · 虚线为起始本金 · " + h(x.to)) +
        note(
          (x.options.slots > 1
            ? x.options.slots + " 仓组合 · "
            : "单仓账户 · ") +
            reviews.length +
            " 次复核 · " +
            reviews.reduce(
              (n, r) => n + (r.switches ?? Number(r.action === "换出")),
              0,
            ) +
            " 次换出信号。平仓笔数少时胜率不稳定。" +
            (a.stale ? "有 " + a.stale + " 天沿用最近估值。" : ""),
        ) +
        (reviews.some((r) => !r.comparable)
          ? note(
              reviews.filter((r) => !r.comparable).length +
                " 次复核不足两个有读数的行业，不开新仓。请核对日期范围、行业归属和预热。",
              "warn",
            )
          : "") +
        (reviews.every((r) => !r.top)
          ? note(
              "没有合格候选。请核对预热、观测时间、行业名称和草稿门槛。",
              "warn",
            )
          : ""),
    ) +
    panel(
      heading(
        "复核与换仓",
        "",
        "最近 80 次 · 行业排名只使用当时可用的收盘数据",
      ) +
        table(
          [
            "复核日",
            "环境",
            "持有",
            "领先行业",
            "得分",
            "候选 ETF",
            "收盘决定",
          ],
          list.map((d) => [
            h(d.date) + (d.recheck ? " 补选" : ""),
            h(d.state),
            h(d.held || "—"),
            h(d.top?.name || "—"),
            num(d.top?.score),
            h(d.top?.pick || "—"),
            tag(d.action),
          ]),
          "轮动复核",
        ) +
        details(
          "查看最近一次行业排序",
          table(
            ["行业", "有读数", "强度", "候选", "未通过原因"],
            list[0].rows.map((r) => [
              h(r.name),
              r.count,
              num(r.score),
              h(r.pick || "—"),
              h(r.reason || "—"),
            ]),
            "轮动候选",
          ),
        ),
    ) +
    (book.ledger
      ? panel(
          heading(
            "期末分仓",
            "",
            "初始资金等分 · 各仓独立结算，未分配或冷却资金留作现金",
          ) +
            table(
              ["仓位", "持有", "份额", "现金", "应收", "市值", "权益"],
              book.ledger
                .slice(-x.options.slots)
                .map((r) => [
                  r.slot,
                  h(r.held || "空仓"),
                  r.qty,
                  num(r.cash),
                  num(r.receivable),
                  num(r.market),
                  num(r.equity),
                ]),
              "分仓对账",
            ),
        )
      : "") +
    panel(
      heading("委托流水", "", "最近 60 笔 · 历史决策不代表实际成交") +
        table(
          ["信号日", "执行日", "代码", "方向", "份额", "成交价", "状态"],
          book.orders
            .slice(-60)
            .reverse()
            .map((o) => [
              h(o.signal),
              h(o.execution || "—"),
              h(o.code),
              o.side === "buy" ? "买" : "卖",
              o.qty,
              num(o.price, 3),
              h(reasons[o.status] || o.status),
            ]),
          "轮动委托",
        ),
    )
  );
}
export function rotationView(m, s) {
  if (m.rotationResult) return report(m.rotationResult);
  const cfg = m.rotation;
  const members = s.info.summaries.filter(
    (x) =>
      scopeKind(x) !== "other" &&
      x.sector &&
      x.start <= m.scope.end &&
      x.end >= m.scope.start,
  );
  const field = (name, k, min, max, step) =>
    label(
      name,
      input(
        "mod~rotation~" + k,
        cfg[k],
        name,
        "number",
        'min="' + min + '" max="' + max + '" step="' + step + '"',
      ),
    );
  return (
    panel(
      heading(
        "跨行业轮动",
        back(),
        m.recipe.name +
          " · " +
          m.scope.start +
          " 至 " +
          m.scope.end +
          " · 每 " +
          m.recipe.interval +
          " 个交易日复核 · 卖后冷却 " +
          m.recipe.cooldown +
          " 日",
      ) +
        note(
          "使用当前组合的买卖条件、持有期与主研究交易成本。按行业数等分初始资金，每仓最多一只，每行业最多一仓，空缺保留现金，不自动再平衡。独立试算，不套用单只 ETF 的历史胜率筛选账户。",
        ) +
        '<div class="ms-config">' +
        label(
          "行业排序",
          select(
            "mod~rotation~mode",
            {
              pool: "ETF 行情 · 行业中位数",
              csi: "自动观测 · 宏观与中证",
              market: "自动观测 · 宏观与申万",
            },
            cfg.mode,
            "行业排序",
          ),
        ) +
        label(
          "最多持有行业数",
          select(
            "mod~rotation~slots",
            {
              1: "1 · 单仓",
              2: "2 · 双行业",
              3: "3 · 三行业",
              4: "4 · 四行业",
              5: "5 · 五行业",
            },
            String(cfg.slots),
            "最多持有行业数",
          ),
        ) +
        field("ETF 动量窗口（日）", "window", 5, 250, 1) +
        field("强度须高于（百分点）", "minGain", -100, 100, 0.1) +
        field("换仓须领先（百分点）", "lead", 0, 100, 0.1) +
        "</div>" +
        (cfg.mode !== "pool"
          ? note(
              "仅进攻档可买，行业须站上 60 日均线且相对沪深 300 的 20 日价格超额通过门槛。请把 sector 填成对应体系的行业代码或表内名称，同一行业统一填写。至少两个行业有有效读数才可开仓。自动观测不替代草稿额外引用的外部因子。",
            ) +
            toggle(
              "mod~rotation~defend",
              cfg.defend,
              "复核日确认为防守时退出已有持仓",
            )
          : note(
              "按当时有读数的 ETF 含息涨幅中位数评估行业，宏观限制沿用草稿本身。优先最强合格行业，再按 ETF 动量和代码选取。",
            )) +
        note(
          "不同业领先超过设定值才发起换仓，同业不追换。先卖，成交并结束冷却后重排，再发买单。买卖均在下一交易日开盘模拟，卖出受阻继续等待。每日检查原有退出条件。",
        ) +
        details(
          "核对观察池 · " + members.length + " 只 · 未填 sector 的标的不参与",
          table(
            ["代码", "ETF", "行业"],
            members.map((x) => [h(x.code), h(x.name), h(x.sector)]),
            "行业归属",
          ),
        ) +
        (members.some((x) => scopeKind(x) !== "example")
          ? toggle(
              "mod~rotation~confirmed",
              cfg.confirmed,
              "已核实全池为沪深 A 股股票 ETF，行业归属在期初已知且区间内不变，交易单位及报价正确",
            )
          : "") +
        flex(
          action("rotate-run", "运行轮动回测", {
            cls: "primary",
            icon: "play",
          }),
        ),
    ) + observationView(m, s)
  );
}

export function rotationFiles(x, history, dataId) {
  const { book, reviews, ...config } = x;
  return {
    "settings.json": JSON.stringify({ dataId, ...config }, null, 2),
    ...(x.snapshotId ? { "observations.json": JSON.stringify(history) } : {}),
    "reviews.csv": csv(
      [
        "日期",
        "环境",
        "有效票",
        "通过票",
        "行情入库",
        "月度入库",
        "持仓",
        "动作",
        "申买",
        "行业",
        "行业分",
        "候选",
        "动量",
        "限制",
      ],
      reviews.flatMap((d) =>
        (d.rows.length ? d.rows : [{}]).map((r) => [
          d.date,
          d.state,
          d.known,
          d.yes,
          d.market,
          d.monthly,
          d.held,
          d.action,
          d.chosen,
          r.sector,
          r.score,
          r.pick,
          r.momentum,
          r.reason,
        ]),
      ),
    ),
    ...(book.ledger
      ? {
          "sleeves.csv": csv(
            [
              "日期",
              "仓位",
              "持仓",
              "份额",
              "现金",
              "应收",
              "市值",
              "权益",
              "盈亏",
              "浮盈",
              "冷却",
              "委托",
              "执行",
            ],
            book.ledger.map((r) => [
              r.date,
              r.slot,
              r.held,
              r.qty,
              r.cash,
              r.receivable,
              r.market,
              r.equity,
              r.realized,
              r.floating,
              r.cooldown,
              r.order,
              r.execution,
            ]),
          ),
        }
      : {}),
    "orders.csv": csv(
      [
        "信号日",
        "执行日",
        "代码",
        "方向",
        "份额",
        "价格",
        "费用",
        "滑点",
        "状态",
        "仓位",
        "仓内序号",
        "原因",
      ],
      book.orders.map((o) => [
        o.signal,
        o.execution,
        o.code,
        o.side,
        o.qty,
        o.price,
        o.fee,
        o.slip,
        reasons[o.status],
        o.slot ?? 1,
        o.id,
        reasons[o.reason],
      ]),
    ),
    "account.csv": csv(
      [
        "日期",
        "持仓",
        "份额",
        "可用现金",
        "应收分红",
        "权益",
        "收益率",
        "回撤",
        "委托",
        "执行",
      ],
      book.days.map((d) => [
        d.date,
        d.held,
        d.qty,
        d.cash,
        d.receivable,
        d.equity,
        d.equityPct,
        d.drawdown,
        d.order,
        d.execution,
      ]),
    ),
  };
}
