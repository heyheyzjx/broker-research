import { stable } from "../engine/common.js?v=028d5d23d73b";
import { csv } from "../engine/csv.js?v=41569def0cba";
import {
  h,
  btn,
  table,
  flex,
  heading,
  label,
  input,
  tag,
  num,
  panel,
  note,
  details,
  pct,
  compact,
} from "./elements.js?v=825085204486";
import { factors } from "../engine/allocation-factors.js?v=e7a17a85cbe5";
import { defaults, macro as voteIds } from "../engine/allocation.js?v=5bf12184bc56";
const button = (key, text, opt = {}) => btn("mod-" + key, text, opt);
const display = (v) => v.reason || compact(v.value) + factors[v.id].unit;
const test = (a, id) => ({ gt: ">", gte: "≥" })[factors[id].op] + " " + a.thresholds[id] + factors[id].unit;
function trace(values) {
  return table(
    ["因子", "取值", "观察日", "实际可用（北京时间）", "修订号", "来源"],
    values.map((v) => [
      factors[v.id].name,
      h(display(v)),
      h(v.period || "—"),
      h(v.available?.slice(0, 19).replace("T", " ") || "—"),
      v.revision || "—",
      h(v.source || "—"),
    ]),
    "配置数据时点",
  );
}
export function allocationView(m, info) {
  const a = m.board,
    current = a.sectors[m.sector];
  const fields = Object.keys(defaults)
    .map((id) => {
      const d = factors[id],
        name = d.name + " " + (d.op === "gt" ? ">" : "≥") + "（" + d.unit + "）";
      return label(name, input("mod~gate~" + id, m.thresholds[id], name, "number", 'step="any"'));
    })
    .join("");
  const summary = panel(
    heading(
      "大类配置 · 从环境到标的",
      button("board-back", "返回指标工坊", { icon: "back" }),
      (info.simulated ? "合成演练" : "导入数据") +
        " · " +
        a.date +
        " " +
        a.at.slice(11, 16) +
        " 北京时间 · 观察截止日取工坊所选区间末日",
    ) +
      '<div class="ms-config">' +
      fields +
      "</div>" +
      flex(
        "<small data-board-status>" +
          (stable(a.thresholds) === stable(m.thresholds)
            ? "门槛只用于研究。溢价率超过上限时否决入场。"
            : "门槛已改，当前结果仍为上次计算。请重算后带入。") +
          "</small>" +
          button("board", "重算配置", { cls: "primary" }),
        "between",
      ) +
      details(
        "导入说明与因子口径",
        note(
          "在数据导入中使用标的清单的 sector 列标注行业。外部指标按下表名称和单位填写，宏观行代码填 *，其他行逐个填写 ETF 代码。观察日、发布日期与可用时间分别记录，逾期值无效。行业和宽基需使用当时成分。",
        ) +
          table(
            ["名称", "范围", "单位", "有效期", "计算口径"],
            Object.values(factors).map((d) => [
              d.name,
              d.shared ? "公共" : "按 ETF",
              d.unit,
              d.age + " 自然日",
              d.description,
            ]),
            "因子填报口径",
          ),
      ),
  );
  const macro = panel(
    heading(
      "01　宏观环境",
      tag(a.state + " · " + a.yes + " / 4 项通过", "indigo"),
      "至少三项通过为进攻，两项为中性，至多一项为防守。未知项可能改变分档时待核。",
    ) +
      '<div class="ms-votes">' +
      a.votes
        .map(
          (v) =>
            "<section><div>" +
            h(factors[v.id].name) +
            tag(v.pass === null ? "待核" : v.pass ? "通过" : "未过", v.pass ? "indigo" : "") +
            "</div><strong>" +
            h(display(v)) +
            "</strong><small>门槛 " +
            h(test(a, v.id)) +
            " · " +
            h(v.period || "未取得") +
            "</small></section>",
        )
        .join("") +
      "</div>" +
      note(
        a.state === "进攻"
          ? "环境允许继续研究行业。ETF 仍需通过入场、确认及风险检查。"
          : "暂停新增风险敞口，仍可研究历史机会。已有仓位继续执行独立退出规则。",
      ) +
      details("核对宏观数据的版本和可用时间", trace(a.votes)) +
      details(
        "环境变化 · 当前分档已连续 " + a.periods.at(-1).days + " 个交易日",
        flex(
          "<small>最近 12 段，表内票数取各段首日。连续天数只看所选区间。</small>" +
            button("periods", "导出全部分段", { icon: "down" }),
          "between",
        ) +
          table(
            ["起始日", "截至", "交易日", "环境", "通过", "待核", ...voteIds.map((k) => factors[k].name)],
            a.periods
              .slice(-12)
              .reverse()
              .map((p) => [p.start, p.end, p.days, p.state, p.yes, p.unknown, ...p.values.map((v) => compact(v))]),
            "宏观环境变化",
          ),
      ),
  );
  const sectors = panel(
    heading(
      "02　行业筛选",
      tag(a.sectors.filter((x) => x.pass).length + " 个行业达标"),
      "先看两项同时达标的行业，再按超额收益排序。排序仅用于浏览。",
    ) +
      (current
        ? table(
            ["行业", "20 日超额（百分点）", "行业广度", "ETF 数", "筛选", "查看标的"],
            a.sectors.map((g, i) => [
              h(g.name || "未分行业"),
              num(g.excess),
              pct(g.breadth, 1, false),
              g.funds.length,
              h(g.reason || (g.pass ? "达标" : "未过")),
              button("sector", "查看 " + (g.name || "未分行业"), { arg: i, selected: i === m.sector }),
            ]),
            "行业筛选",
          )
        : note("所选日期没有符合代码和市场要求的标的。")),
  );
  const funds = current
    ? panel(
        heading(
          "03　" + (current.name || "未分行业") + " · ETF",
          tag(current.funds.length + " 只"),
          "选择标的后，将当前七项门槛及 ETF 动量、波动和均线退出规则带入组合。可撤销替换。",
        ) +
          table(
            ["标的", "代码", "溢价率", "行情", "初筛", "研究"],
            current.funds.map((f) => {
              const reason =
                a.state !== "进攻"
                  ? "环境未放行"
                  : current.reason ||
                    (!current.pass
                      ? "行业未过"
                      : f.quote !== "已收盘"
                        ? f.quote
                        : f.quality.reason || (f.quality.pass ? "溢价偏高" : "可研究"));
              return [
                h(f.name),
                h(f.code),
                h(display(f.quality)),
                h(f.quote),
                h(reason),
                button("allocate", "带入组合", { arg: f.code, disabled: !!current.reason, cls: "subtle" }),
              ];
            }),
            "行业内 ETF",
          ) +
          note(
            "这里只筛选当前候选，并未模拟行业轮动。带入后按单只 ETF 的历史因子逐日回测，事后选中行业可能高估结果。",
          ) +
          current.funds.map((f) => details(f.code + " · 行业与基金数据", trace([...f.reads, f.quality]))).join(""),
      )
    : "";
  return '<div class="ms-board">' + summary + macro + sectors + funds + "</div>";
}

export function periodsCSV(a, info) {
  return csv(
    [
      "数据类型",
      "数据编号",
      "决策时间",
      "起始日",
      "结束日",
      "交易日",
      "环境",
      "首日通过",
      "首日待核",
      ...voteIds.map((k) => factors[k].name + "（首日）"),
      "门槛",
    ],
    a.periods.map((p) => [
      info.simulated ? "合成" : "导入",
      info.dataId,
      a.at.slice(11, 16),
      p.start,
      p.end,
      p.days,
      p.state,
      p.yes,
      p.unknown,
      ...p.values,
      JSON.stringify(a.thresholds),
    ]),
  );
}
