import { h, flex, btn, table, note, heading, details } from "./elements.js?v=825085204486";
import { check } from "../engine/common.js?v=028d5d23d73b";

export function subscriptions(value) {
  if (!value.trim()) return [];
  const items = value
    .trim()
    .split(/\n+/)
    .map((line) => {
      const pair = line.trim().split(/[\s,，]+/);
      check(
        pair.length === 2 &&
          /^(?:5[168]\d|159)\d{3}$/.test(pair[0]) &&
          !/^(?:511|513|518|519|510900)/.test(pair[0]) &&
          /^[\u3400-\u9fffA-Za-z0-9_.－-]{1,32}$/.test(pair[1]),
        "每行请填一个沪深股票 ETF 代码和行业，空格分隔",
      );
      return { code: pair[0], sector: pair[1] };
    });
  check(
    items.length <= 20 &&
      new Set(items.map((x) => x.code)).size === items.length,
    "最多 20 只，代码不可重复",
  );
  return items;
}

export function archivePane(data, msg) {
  const { items, pending, running, checked } = data;
  const rows = items.map((x) => [
    '<label class="lab-check"><input type="checkbox" data-fund="' +
      h(x.code) +
      '" ' +
      (!x.last ? "disabled" : x.error || x.gap ? "" : "checked") +
      ">" +
      h(x.code) +
      "</label>",
    h(x.name || "—") + "<br>" + h(x.sector),
    x.last ? h(x.first) + "<br>" + h(x.last) : "—",
    x.last ? x.count + " / " + x.events : "—",
    (x.error ? h(x.error) + "<br>" : "") +
      (x.last
        ? h(x.source) + " · " + h(x.stamp.slice(0, 16).replace("T", " "))
        : "待更新") +
      (x.split ? "<br>折算或拆分 " + h(x.split) : "") +
      (x.gap ? "<br>历史缺口 " + h(x.gap) : ""),
  ]);
  const edit =
    '<label>每行填代码和行业，空格分隔 · 最多 20 只<textarea rows="5" data-fund-list aria-label="ETF 订阅清单" placeholder="六位代码 行业代码或名称">' +
    h(items.map((x) => x.code + " " + x.sector).join("\n")) +
    "</textarea></label>" +
    note(
      "仅支持沪深 A 股股票 ETF。请先核实跟踪指数。用于中证或申万轮动时，行业填相应代码并保留前导零。清空保存将停止自动更新。",
    ) +
    '<label class="lab-check"><input data-fund-confirm type="checkbox">确认替换本站管理员共享清单。仅保存代码和行业，行情源会收到代码。</label>' +
    flex(btn("fund-save", "保存并安排更新", { cls: "primary" }));
  return (
    heading(
      "自动行情库",
      btn("fund-open", "刷新状态"),
      "每天 18:20、21:20 · 北京时间 · 最近核验 " +
        h(checked?.slice(0, 16).replace("T", " ") || "暂无"),
    ) +
    (msg ? note(msg) : "") +
    (pending || running
      ? note(running ? "正在核验，稍后刷新状态。" : "已安排，等待后台处理。")
      : "") +
    (rows.length
      ? table(
          ["选取", "ETF / 行业", "起止日期", "日线 / 分红", "来源与状态"],
          rows,
          "历史行情",
        ) +
        flex(
          btn("fund-read", "预览选中数据", { cls: "primary" }) +
            btn("data", "返回数据管理"),
        )
      : "") +
    note(
      "使用未复权日线和天天基金现金分红。按沪深 300 行情对齐交易日，最早从 2017 年起。遇拆分或缺口只用之后的连续区间。请核对截止日、缺口和旧版提示后再使用。",
    ) +
    (rows.length ? details("编辑自动更新清单", edit) : edit)
  );
}
