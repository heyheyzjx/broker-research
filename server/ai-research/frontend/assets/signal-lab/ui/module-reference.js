import { references, referenceRecipe } from "../engine/reference-strategies.js?v=654675fdf1f8";
import { allocationFilters } from "../engine/allocation.js?v=a46583319cff";
import { catalog, describeModule } from "../engine/modules.js?v=ba8140e1594e";
import { layers } from "../engine/policy.js?v=019038348ccf";
import { h, tag, note, details, flex } from "./elements.js?v=825085204486";
import { control, condition } from "./module-results.js?v=dbebf2a38644";

function rows(recipe) {
  return (
    "<ul>" +
    recipe.items.map((item) => "<li><b>" + layers[item.layer] + "</b> " + h(condition(item)) + "</li>").join("") +
    "</ul>"
  );
}
export function referenceList(thresholds, info) {
  const filters = allocationFilters(thresholds);
  const missing = filters.items.map((item) => catalog[item.id].name).filter((name) => !info.factors.includes(name));
  return (
    note(
      "以下是常见交易思路的低频示例。选择只替换工坊草稿，可撤销。使用含息收盘信号，每日优先检查退出，次日开盘模拟成交。资金、费用和额外止损沿用当前研究。",
    ) +
    details(
      "叠加宏观、行业与溢价的七项条件",
      note(
        "沿用配置页最近一次计算的门槛，首次使用为默认值。四项宏观至少通过三项，行业两项同时通过，溢价超过上限否决。请逐只核对数据可用性。",
      ) +
        rows(filters) +
        (missing.length ? note("尚未导入 " + missing.join("、") + "。可先载入基础版。", "warn") : ""),
    ) +
    '<div class="ms-references">' +
    Object.entries(references)
      .map(([key, d]) => {
        const p = referenceRecipe(key);
        const warmup = Math.max(...p.items.map((x) => describeModule(x).warmup + x.days - 1));
        return (
          "<section><div>" +
          tag(d.category, "indigo") +
          " <strong>" +
          h(d.name) +
          "</strong></div><p>" +
          h(d.idea) +
          "</p>" +
          "<small>每 " +
          p.interval +
          " 日复核 · 最长持有 " +
          p.hold +
          " 日 · 冷却 " +
          p.cooldown +
          " 日</small>" +
          details(
            "查看条件 · 基础预热 " + warmup + " 日",
            rows(p) + note("预热是各条件在连续有效样本下所需最长读数期。可能在所选区间之前完成。"),
          ) +
          '<p class="lab-sub">' +
          h(d.risk) +
          "</p>" +
          flex(
            control("reference", "载入草稿", { arg: key, cls: "primary" }) +
              control("reference", "叠加配置条件", { arg: key + "~overlay", disabled: !!missing.length }),
          ) +
          "</section>"
        );
      })
      .join("") +
    "</div>" +
    note("所有周期均为交易日。以上规则为可改写的研究假设，未按历史绩效择优，未模拟跨品种轮动或复刻特定产品。")
  );
}
