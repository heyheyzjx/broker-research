import { h, icon, btn, flex, heading, input, select, label, tag, note, details, tabs } from "./elements.js?v=825085204486";
import { researchModes, scenarios, icons, sections, names } from "./overview.js?v=28be795801a2";

export function appHeader(s) {
  const r = s.result;
  const nav = btn("view", "ETF 筛选", {arg:"screen", icon:"eye", selected:s.view === "screen", disabled:s.blind}) +
    Object.entries(sections)
    .map(([k, v]) =>
      btn("view", v, { arg: k, icon: icons[k], selected: k === s.view, disabled: s.blind && k !== "review" }),
    )
    .join("");
  const workshop = s.view === "study" && s.tab === "workshop" && !s.blind;
  const actions = workshop ? flex(
    btn("data", "数据", {icon:"data"}) + btn("mod-library", "本机库", {icon:"notes"}) +
    btn("mod-save", "保存组合", {arg:"recipe", icon:"save"}) +
    btn("mod-download", "导出组合", {arg:"recipe", icon:"down"}), "top-actions"
  ) : flex(
    btn("data", "数据", { icon: "data", disabled: s.blind, title: "数据管理与导入" }) +
      btn("save", "保存", { icon: "save", disabled: s.blind, title: "保存当前规则" }) +
      btn("export-dialog", "导出", { icon: "down", disabled: s.blind, title: "导出研究资料" }) +
      (s.blind
        ? btn("help", "", { icon: "help", cls: "bare", title: "研究方法与口径" })
        : btn("help", "找工具", { icon: "help", cls: "subtle", title: "按问题找工具与研究方法" })),
    "top-actions",
  );
  const logo =
    '<svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#4845c8"/><path d="m6 22 6-10 5 7 6-12M7 25h18" stroke="white" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2"/><circle cx="23" cy="7" r="2.7" fill="#b9f3e6"/></svg>';
  const src = s.info.simulated ? "合成样本" : "本机数据";
  const top =
    '<div class="lab-top">' +
    flex((s.offline ? logo : "") + "<h2>投研实验室</h2>" + tag(src, s.info.simulated ? "demo" : "ok"), "brand") +
    '<nav aria-label="研究模块" class="lab-nav">' +
    nav +
    "</nav>" +
    actions +
    "</div>";
  if (workshop) return top;
  const run = s.draft;
  const head = flex(
    '<div class="lab-title"><small>研究方案</small>' +
      '<button data-act="templates" title="更换研究模板" ' +
      (s.blind ? "disabled" : "") +
      "><strong>" +
      h(r.request.policy.name) +
      "</strong>" +
      icon("next", 16) +
      "</button></div>" +
      label(s.view === "screen" ? "区间参照标的" : "标的", select("code", names(s), run.code, "研究标的")) +
      label("起始日", input("from", run.start, "回测起始日", "date")) +
      label("截止日", input("until", run.end, "观察截止日", "date")) +
      flex(
        btn("settings", "交易假设", { icon: "cog" }) + btn("run", "运行回测", { cls: "primary", icon: "play" }),
        "act-run",
      ),
    "query",
  );
  const blind = flex(
    "<strong>" +
      h(r.request.policy.name) +
      "</strong>" +
      tag("盲复盘", "indigo") +
      "<span>" +
      h(names(s)[r.code]) +
      " · " +
      r.from +
      " — " +
      r.to +
      "</span>",
    "query blind-query",
  );
  const dirty =
    '<div class="lab-dirty" data-dirty ' +
    (s.dirty ? "" : "hidden") +
    "><span>参数有改动，当前结果仍来自上次运行。</span>" +
    btn("reset", "撤回", { cls: "text" }) +
    btn("run", "重新计算", { cls: "text" }) +
    "</div>";
  return top + (s.view === "library" ? "" : s.blind ? blind : head) + dirty;
}
export function innerTabs(s) {
  if (["library", "review", "screen"].includes(s.view)) return "";
  return s.view === "study"
    ? tabs(researchModes, s.tab, "tab", "sub-nav study-nav")
    : tabs(scenarios, ["relative", "sessions"].includes(s.tab) ? "overview" : s.tab === "rolling" ? "segments" : s.tab, "tab", "sub-nav");
}
export function helpPane() {
  return (
    heading("三步完成一次研究") +
    '<ol class="lab-steps"><li><strong>信号研究</strong><p>先写可检验的假设。组合指标与条件，在“触发后表现”查看同一观察期的均值、胜率和样本数量。</p></li>' +
    "<li><strong>策略回测</strong><p>设定复核间隔、持有日数与交易成本。核对成交与买入持有的差距，逐项停用条件，检查对参数和起点是否敏感。</p></li>" +
    "<li><strong>逐日复盘</strong><p>点曲线、委托或信号日，看当时掌握的资料。进入盲复盘先写判断再看下一天。用冻结续验观察后续，避免用同一段历史反复挑选参数。</p></li></ol>" +
    details(
      "时点与成交",
      "<p>只读取北京时间决策时点前已发布且已可用的资料，历史修订只影响新决策。外部指标按观察日期向前沿用至下一次公布。未复权价格用于模拟成交，total 为含息指数。次日开盘按整手撮合，不计队列深度、现金利息和持仓冲击成本。</p>",
    ) +
    details(
      "窗口与判断复核",
      "<p>点分段区间、核对样本外或核对续验期，可逐日对照计划、成交和个人记录。各段按复核日五层通过计数，只在段内观察随后 20 个交易日。先判断能否观察，再排除重叠。</p><p>费用加倍从账户起始日重新撮合。展开窗口内的“成本、分母与版本”可下载窗口研究包。要保留笔记全文，请从原研究导出完整研究包。</p>",
    ) +
    details(
      "数据与保存",
      "<p>样本完全由程序生成，模拟日历不代表任何真实交易所。导入数据留在当前页面，规则和笔记保留在本地浏览器。要完整复算，请下载并留存研究包。版本标识仅供本地比对，无法证明首次研究时间。</p>",
    ) +
    details(
      "快捷操作",
      "<p>聚焦图表后用方向键逐日切换，Home 和 End 到区间首末。点曲线或拖动日期滑块也可定位。对话框可用 Esc 退出。</p>",
    ) +
    note("仅供个人研究。样本不足、策略筛选偏差、数据误差和未建模的交易限制都可能影响结果。")
  );
}
