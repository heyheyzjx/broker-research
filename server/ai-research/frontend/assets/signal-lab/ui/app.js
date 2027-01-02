import { archivePane, subscriptions } from "./fund-archive.js?v=ad7e9524974f";
import { check, clone, ident, own, number } from "../engine/common.js?v=028d5d23d73b";
import { template } from "../engine/templates.js?v=ec1916d2be66";
import { orderFields } from "../engine/policy.js?v=019038348ccf";
import { reviewNote, readRecipe, recipe } from "../engine/archive.js?v=0ed18f07e4a2";
import { csv, fileNames } from "../engine/csv.js?v=41569def0cba";

import { download, zip, readFile, readJSON, localBook, dataPane, exportPane, library } from "./files.js?v=c0abab29035b";
import { h, num, compact, flex, heading, table, jump, tag, btn } from "./elements.js?v=825085204486";
import { appHeader, innerTabs, helpPane } from "./header.js?v=ec0aa2065c5c";
import { focusTool, guidePane, question, showTools } from "./questions.js?v=1b921597eb9f";
import { holdingCSV, holdingLocation } from "./holdings.js?v=61183015ba0b";
import { relativeView, relativeCSV } from "./relative.js?v=24d687142a12";
import { sessionView, sessionCSV } from "./sessions.js?v=3bbba8b308f8";
import { rollingView, rollingCSV, rollingSpec } from "./rolling.js?v=3a5ff2ce48a9";
import { levelView, levelCSV } from "./levels.js?v=a556a34e6017";
import { cohortView, cohortCSV } from "./cohorts.js?v=4cc747812031";
import { impactCSV } from "./window-impact.js?v=ddb27c167666";
import { runCSV } from "./trigger-runs.js?v=354cc143ff1d";
import { episodesCSV } from "./episodes.js?v=02971d3fe4a5";
import { balanceCSV } from "./calendar-balance.js?v=c9683f22384b";
import { trajectoryCSV, updateTrajectory } from "./trajectory.js?v=dfe96768e40f";
import { drawdownCSV, pathCSV } from "./drawdowns.js?v=b0a7ab01e7b3";
import { riskView, ratioCSV } from "./relative-risk.js?v=b1d7c0d8696c";
import { draw, cursor, point } from "./chart.js?v=d5f6879acad9";
import { names, overview, dayPanel } from "./overview.js?v=28be795801a2";
import { assumptions, design, templatePane, events, eventsCSV, scan } from "./design.js?v=6ecce680326d";
import { carryCSV } from "./carry.js?v=1aef88c175ab";
import { pairedCSV } from "./paired.js?v=d2e341a2000d";
import { matchedCSV, matchChange } from "./matched.js?v=cf40f187c775";
import { touchCSV } from "./first-touch.js?v=991c539fd2a5";
import { executionCSV } from "./disposition.js?v=299d89eaf98b";
import { experiments, walkForward, frozen, segmentView, segmentsCSV, walkCSV } from "./comparisons.js?v=61d1068726f9";
import { pressureCSV } from "./cost-pressure.js?v=61f509bd34f8";
import { traceCSV } from "./rule-trace.js?v=8d904a07c2c5";
import { revisionCSV } from "./vintages.js?v=3a184d0aff6f";
import { capitalCSV, capitalsInput } from "./capital.js?v=1d4dda057f3e";
import { suggestions } from "../engine/capital.js?v=f34211a02393";
import { timingCSV } from "./timing.js?v=8a3a6e7d1930";
import { stabilityCSV } from "./stability.js?v=29f5841c1051";
import { fixedCSV, fixedSpec } from "./fixed-review.js?v=f89ea72a436c";
import { evidence, evidenceState, evidenceList, evidenceCSV, windowSpec } from "./evidence.js?v=d78cabef3ec9";
import { journal, journalTable, tradeCard, dayExplanation, noteEditor, outcomesCSV } from "./journal.js?v=5b6cf4710e9f";
import { matches as currentEstimate } from "../engine/forecast.js?v=18d755ee87d9";
import { forecastCSV } from "./forecast.js?v=b9b98368fc3d";
import { orderCSV } from "./forecast-order.js?v=457901c7125a";
import { exitsCSV, sameGroups } from "./exits.js?v=3ec5f2dd0eb8";
import { decisionsCSV } from "./decisions.js?v=af46b220ca41";
import { disagreementCSV } from "./disagreement.js?v=c50eca585ff0";

export function launch(root, { worker, owner, observations = null, funds = null, offline = false, startScreen = false, onView = null }) {
  const book = localBook(owner);
  let screenUI, screenRule, portfolioUI, workshop;
  const s = {
    offline,
    hasFunds: !!funds,
    loading: true,
    view: "backtest",
    tab: "overview",
    library: book.library(),
    notes: [],
    preview: null,
    dirty: false,
    blind: false,
    mode: "equity",
    zoom: 0,
    zoomStart: null,
    page: 0,
    filter: "",
    groupIds: null,
  };
  root.classList.add("siglab");
  root.innerHTML =
    '<div data-stage></div><div data-error role="alert" hidden></div><div data-notice role="status" hidden></div>' +
    '<div class="lab-busy" data-loading hidden role="status">正在计算…</div>' +
    '<dialog aria-labelledby="lab-dialog-title"><div class="lab-modal-head"><h2 id="lab-dialog-title"></h2>' +
    btn("close", "", { title: "关闭", icon: "close", cls: "bare" }) +
    '</div><div data-body></div><div data-modal-error role="alert" hidden></div></dialog>';
  const $ = (selector) => root.querySelector(selector);
  const stage = $("[data-stage]"),
    dialog = $("dialog"),
    loading = $("[data-loading]");
  let timer = 0,
    serial = 0,
    busy = false,
    pending = null,
    currentModal = "";
  function toast(msg) {
    const el = $("[data-notice]");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => (el.hidden = true), 3600);
  }
  function error(e) {
    const dest = dialog.open ? $("[data-modal-error]") : $("[data-error]");
    dest.hidden = false;
    dest.replaceChildren(document.createTextNode(e?.message || "未能完成操作"));
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "知道了";
    close.onclick = () => {
      dest.hidden = true;
    };
    dest.append(close);
  }
  function clearError() {
    $("[data-error]").hidden = true;
    $("[data-modal-error]").hidden = true;
  }
  function modal(title, content, mode = "") {
    currentModal = mode;
    dialog.toggleAttribute("data-window", mode === "window");
    $("#lab-dialog-title").textContent = title;
    $("[data-body]").innerHTML = content;
    clearError();
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  function close() {
    if (dialog.open) dialog.close();
    currentModal = "";
    s.evidence = null;
    $("[data-body]").replaceChildren();
  }
  function busyLabel(msg = "正在计算…") {
    loading.textContent = msg;
  }
  function compute(type, args = {}) {
    check(!pending, "请等待上一项计算完成");
    return new Promise((resolve, reject) => {
      const id = ++serial;
      pending = { id, resolve, reject };
      try {
        worker.postMessage({ id, type, args });
      } catch (e) {
        pending = null;
        reject(e);
      }
    });
  }
  worker.onmessage = ({ data }) => {
    if (data.id !== pending?.id) return;
    if (data.progress) {
      busyLabel("正在核算 " + data.progress.join(" / "));
      return;
    }
    const { resolve, reject } = pending;
    pending = null;
    if (data.error) reject(new Error(data.error));
    else resolve(data.value);
  };
  worker.onerror = () => {
    const e = new Error("研究引擎无法载入，请重新打开页面或使用完整离线文件。");
    if (pending) {
      pending.reject(e);
      pending = null;
    } else error(e);
  };
  async function guard(fn) {
    if (busy) return;
    clearError();
    busy = true;
    busyLabel();
    root.setAttribute("aria-busy", "true");
    const delay = setTimeout(() => {
      loading.hidden = false;
    }, 160);
    try {
      await fn();
    } catch (e) {
      error(e);
    } finally {
      clearTimeout(delay);
      loading.hidden = true;
      busy = false;
      root.removeAttribute("aria-busy");
    }
  }
  const observer = new ResizeObserver((entries) => {
    for (const e of entries) if (e.target.isConnected && e.contentRect.width > 0 && !s.loading) draw(e.target, s);
  });
  function refreshPlot() {
    const plot = $("[data-plot]");
    if (!plot) return;
    observer.observe(plot);
    if (plot.clientWidth > 0) draw(plot, s);
  }
  function frame() {
    if (s.view === "screen") {
      if (s.screen?.pooled && !s.blind && !s.dirty) return portfolioUI.portfolioView(s);
      return screenUI.screenView(s);
    }
    if (s.view === "study" && s.tab === "workshop") return workshop.view();
    if (s.view === "study" && s.tab === "levels") return levelView(s);
    if (s.view === "study" && s.tab === "cohorts") return cohortView(s);
    if (s.view === "study") return s.tab === "events" ? events(s) : s.tab === "scan" ? scan(s) : design(s);
    if (s.view === "review") return journal(s);
    if (s.view === "library") return library(s);
    if (s.tab === "drawdowns") return riskView(s);
    if (s.tab === "walk") return walkForward(s);
    if (s.tab === "rolling") return rollingView(s);
    if (s.tab === "segments") return segmentView(s);
    if (s.tab === "freeze") return frozen(s);
    if (s.tab === "relative") return relativeView(s);
    if (s.tab === "sessions") return sessionView(s);
    if (s.tab === "overview") return overview(s);
    return experiments(s);
  }
  function render(move = false) {
    observer.disconnect();
    const scroll = $(".etf-items")?.scrollTop || 0;
    stage.innerHTML =
      appHeader(s) +
      innerTabs(s) +
      '<div class="lab-view">' +
      frame() +
      "</div>" +
      '<footer class="lab-bottom"><span>' +
      h(s.info.simulated ? "合成示例，仅用于验证计算" : "仅供个人研究 · 未复权成交模拟") +
      "</span>" +
      "<span>" +
      (s.view === "study" && s.tab === "workshop"
        ? "独立试算 · 采用后进入当前研究 · "
        : num(s.result.days.length, 0) + " 个交易日 · 预热 " + num(s.result.preheat, 0) + " 日 · ") +
      h(s.result.stamp.engine) +
      "</span></footer>";
    for (const active of stage.querySelectorAll('.lab-tabs [aria-pressed="true"]')) {
      const menu = active.parentElement;
      const overflow = active.getBoundingClientRect().right - menu.getBoundingClientRect().right;
      if (overflow > 0) menu.scrollLeft += overflow + 12;
    }
    if (s.view === "screen" && $(".etf-items")) {
      screenUI.filterDirectory(stage);
      $(".etf-items").scrollTop = scroll;
    }
    if (s.view === "study" && s.tab === "workshop") workshop.refresh();
    onView?.(s.view);
    refreshPlot();
    if (move) root.scrollIntoView({ block: "start" });
  }
  function resetDraft() {
    s.draft = clone(s.result.request);
    s.params = Object.entries(s.draft.policy.parameters).map(([key, value]) => ({ key, value }));
    s.dirty = false;
  }
  function markDirty() {
    s.dirty = true;
    if (s.view === "screen") $(".lab-view").innerHTML = frame();
    const el = $("[data-dirty]");
    if (el) el.hidden = false;
    root.querySelectorAll(".formula-row .numeric").forEach((e) => (e.textContent = "待计算"));
  }
  function pendingRequest() {
    const req = clone(s.draft);
    req.policy.parameters = Object.create(null);
    for (const { key, value } of s.params) {
      const name = ident(key, "参数名");
      check(!own(req.policy.parameters, name), "参数名重复 · " + name);
      req.policy.parameters[name] = number(value, -1e10, 1e10, "参数 " + name);
    }
    return req;
  }
  function resetExecution() {
    s.execFilter = { stage: "all", status: "all", page: 0 };
    resetTouch();
  }
  function resetTouch(change = {}) {
    s.touch = { gain: 300, loss: 200, ...s.touch, page: 0, filter: "eligible", date: "", ...change };
  }
  function touchActive() {
    return !s.blind && s.view === "study" && s.tab === "events" && s.eventTouch && !!s.events;
  }
  function runsActive() {
    return !s.blind && s.view === "study" && s.tab === "cohorts" && s.runs && !s.balance;
  }
  function setRunFilter(kind) {
    check(runsActive() && !s.runs.episodes, "请先打开首次与连续触发");
    s.runs.kind = kind;
    clearPage();
    render();
    $('[data-input="runs~kind"]').focus({ preventScroll: true });
    $(".runs-ledger").scrollIntoView({ block: "start" });
  }
  function clearPage() {
    s.page = 0;
    s.filter = "";
    s.groupIds = null;
    s.exitFilter = null;
  }
  const selectMetric = (r) =>
    r.request.policy.indicators.find((x) => /涨幅|动量|回撤|反弹|强弱|强度/.test(x.name))?.name ||
    r.request.policy.indicators[0]?.name ||
    "close";
  function activate(result, importedNotes = null, analysis = null) {
    s.loading = false;
    s.blind = false;
    s.screen = null;
    s.screenPane = "proof";
    s.screenLog = "all";
    s.screenSearch = s.screenFilter = "";
    s.result = result;
    s.restoredWindow = analysis;
    s.info ??= {};
    s.noteKey = result.stamp.runId;
    s.notes = importedNotes?.length ? importedNotes : book.notes(s.noteKey);
    s.outcomes = {
      view: "history",
      band: "all",
      mode: s.notes.some((n) => n.mode === "review") && !s.notes.some((n) => n.mode === "blind") ? "review" : "blind",
      horizon: 20,
      separate: true,
    };
    s.fullDates = result.days.map((d) => d.date);
    s.index = result.days.length - 1;
    s.zoom = 0;
    s.zoomStart = null;
    s.mode = "equity";
    s.experiment = null;
    s.trace = null;
    s.holdings = { key: "", filter: "all" };
    s.pathDay = null;
    s.balance = null;
    s.runs = null;
    s.impact = null;
    s.cohort = { mode: "all", horizon: 20, phase: 0, year: "", filter: "all" };
    s.events = null;
    s.eventExec = false;
    s.eventTouch = false;
    s.touch = null;
    resetExecution();
    s.riskMode = "account";
    s.risk = { sort: "depth", state: "all", selected: null, page: 0 };
    s.ratioRisk = { ...s.risk };
    s.scanned = null;
    s.paired = null;
    s.fixed = s.walk = null;
    s.extension = null;
    s.groups = null;
    s.calibration = s.forecastRank = null;
    const metric = selectMetric(result);
    s.rolling = { span: 20, offset: -1, quality: "daily", year: "", outcome: "all", sort: "last" };
    s.sessionReport = null;
    s.sessions = { account: "account", scope: "all", sort: "last", year: "all" };
    s.relative = { group: "directions", key: "", sort: "last" };
    s.levels = { metric, lookback: 60, horizon: 20, signal: "any", phase: 0, year: "", filter: "all" };
    s.chartMetric = metric;
    s.eventConfig = { mode: "all", metric, separate: true, focus: 20 };
    const bounds = /强弱|强度|RSI/i.test(metric) ? "30,50,70" : /回撤/.test(metric) ? "-8,-4,-2" : "-3,0,3";
    s.attribution = { metric, bounds, trim: 1 };
    s.predict = { metric, bounds, min: 8, asOf: result.to, bucketEdges: "40,60,80" };
    const count = result.days.length,
      train = Math.max(10, Math.floor(count * 0.45)),
      test = Math.max(2, Math.floor((count - train) / 4));
    s.gate = { train, test, min: 15, lower: 45, drawdown: 20, requireExcess: false, mode: "rolling" };
    s.freezeDate = result.days[Math.floor((count - 1) * 0.7)].date;
    s.segments = null;
    s.independent = false;
    s.period = { mode: "year", cutoff: s.freezeDate };
    s.vintages = { scope: "both", view: "days", filter: "all", data: null };
    s.capital = { raw: suggestions(result.request.settings.capital), which: 0, scope: "all", data: null };
    s.timing = {
      clock: result.request.settings.clock === "16:00" ? "18:00" : "16:00",
      data: null,
      view: "days",
      scope: "all",
    };
    s.sensitivity = {
      kind: "parameters",
      axis: "hold",
      values: spread(result.request.settings.hold, 1, 2500, 1),
      axis2: "",
      values2: "",
    };
    s.comparisons = ["template.trend", "template.momentum", "template.rebound"].filter(
      (k) => template(k.slice(9)).policy.name !== result.request.policy.name,
    );
    clearPage();
    resetDraft();
  }
  function setup({ info, result, notes, analysis }) {
    s.info = info;
    activate(result, notes, analysis);
    s.view = "backtest";
    s.tab = "overview";
    s.preview = null;
    render();
  }
  function activeRisk() {
    return s.riskMode === "ratio" ? s.ratioRisk : s.risk;
  }
  function cleanOnly() {
    check(!s.dirty, "当前有未运行的修改。请先运行回测，或撤回修改。");
  }
  function spread(v, min, max, step) {
    const down = Math.max(step, Math.abs(v) * 0.25);
    const vals = [v - 2 * down, v - down, v, v + down, v + 2 * down].map((x) =>
      Math.max(min, Math.min(max, Number((Math.round(x / step) * step).toFixed(6)))),
    );
    return [...new Set(vals)].join(", ");
  }
  function samples(k) {
    if (!k) return "";
    if (k.startsWith("param.")) {
      const name = k.slice(6),
        v = Number(s.result.request.policy.parameters[name]);
      return spread(v, Number.isInteger(v) && v > 0 ? 1 : -1e8, 1e8, Number.isInteger(v) ? 1 : 0.1);
    }
    const [, , min, max, step] = orderFields[k];
    return spread(s.result.request.settings[k], min, max, step);
  }
  function splitNumbers(v, allowEmpty = false) {
    if (allowEmpty && !String(v).trim()) return [];
    return String(v)
      .split(/[,，、;]/)
      .map((x) => number(x.trim(), -1e15, 1e15, "测试值"));
  }
  function comparisonModels() {
    return s.comparisons.map((key) => {
      const [kind, id] = key.split(".");
      if (kind === "template") return template(id);
      const row = s.library[+id];
      check(row, "保存的方案已变，请重新选择");
      return readRecipe(row.recipe);
    });
  }
  async function runScreen(rule) {
    cleanOnly();
    check(!s.blind, "请先结束盲复盘");
    screenUI ??= await import("./screen.js?v=268d8828d4b2");
    const pooled = s.screen?.pooled;
    const report = await compute("closingScreen", rule);
    s.screen = report;
    screenRule = report.rule;
    s.screenSearch = s.screenFilter = "";
    s.screenLog = "all";
    clearPage();
    if (pooled) await openPortfolio();
  }
  async function openPortfolio() {
    portfolioUI ??= await import("./portfolio.js?v=98b932173a05");
    const screen = s.screen;
    screen.portfolio ??= await compute("portfolio", { key: screen.key });
    screen.pooled = true;
    screen.ledger = "actions";
  }
  async function openTab(view, tab, move = false, tool = null) {
    const previous = s.tab;
    if (view !== "review") check(!s.blind, "请先结束盲复盘");
    const mode = tab || { screen:"screen", study: "editor", backtest: "overview", review: "trades", library: "plans" }[view];
    if (view === "study" && mode === "workshop") {
      cleanOnly();
      if (!workshop) {
        const { createWorkshop } = await import("./workshop.js?v=c4a8b77abc82");
        workshop = createWorkshop({s, observations, owner, $, compute, toast, modal, close, render, rerun});
      }
      workshop.enter(screenRule);
    }
    if (view === "screen") {
      cleanOnly();
      if (!s.screen) await runScreen(screenRule);
    }
    if (mode === "outcomes" || mode === "holdings") check(!s.blind, "请先结束盲复盘");
    if (view === "backtest" && mode === "sessions" && !s.sessionReport)
      s.sessionReport = await compute("sessions");
    if (view === "study" && mode === "events") s.events = await compute("events", s.eventConfig);
    if (view === "study" && mode === "scan") s.scanned = await compute("scan");
    if (view === "review" && mode === "forecast") await predict();
    if (view === "backtest" && mode === "segments" && !s.segments && s.period.mode !== "cut")
      s.segments = await compute("segments", s.period);
    if (view === "review" && mode === "attribution") await group();
    if (previous !== mode) s.trace = s.experiment = null;
    if (view !== "study" || mode !== "cohorts") {
      s.balance = null;
      s.runs = null;
      s.impact = null;
    }
    s.paired = null;
    s.view = view;
    s.tab = mode;
    clearPage();
    if (tool) {
      focusTool(s, tool.key);
      close();
    }
    render(move);
    if (tool) {
      const dest = $(view === "review" ? ".review-sheet" : ".lab-view");
      dest.tabIndex = -1;
      dest.focus({ preventScroll: true });
      dest.scrollIntoView({ block: "start" });
    }
  }
  async function rerun(req) {
    const screening = s.view === "screen";
    const result = await compute("run", req);
    close();
    activate(result);
    s.view = "backtest";
    s.tab = "overview";
    render(true);
    if (screening) await openTab("screen", null, true);
    toast("回测完成 · " + result.days.length + " 个交易日，" + result.trades.length + " 笔已平仓");
  }
  async function group() {
    s.groups = await compute("groups", { ...s.attribution, bounds: splitNumbers(s.attribution.bounds, true) });
  }
  async function predict() {
    s.forecastPeriod = "all";
    s.forecastRank = null;
    s.calibration = await compute("estimate", {
      ...s.predict,
      bounds: splitNumbers(s.predict.bounds, true),
      bucketEdges: splitNumbers(s.predict.bucketEdges, true),
    });
  }
  function go(index, { fresh = false } = {}) {
    const n = s.result.days.length;
    s.index = Math.min(n - 1, Math.max(0, index));
    if (fresh) s.zoomStart = null;
    const plot = $("[data-plot]");
    if (!plot) return;
    if (fresh) draw(plot, s);
    else cursor(plot, s);
    $("[data-day]").innerHTML = dayPanel(s);
    const pick = $('[data-input="jump-date"]');
    if (pick) pick.value = s.result.days[s.index].date;
    const journalPane = $("[data-journal]");
    if (journalPane && ["sessions", "orders", "trades", "dividends", "outcomes", "holdings"].includes(s.tab)) {
      const date = s.result.days[s.index].date;
      for (const row of journalPane.querySelectorAll("tbody tr")) {
        row.classList.toggle(
          "is-marked",
          Array.from(row.querySelectorAll(s.tab === "outcomes" ? 'th [data-act="jump"]' : '[data-act="jump"]')).some(
            (b) => b.dataset.arg === date,
          ),
        );
      }
    }
  }
  function jumpDate(day, filter = null) {
    const idx = s.result.days.findIndex((r) => r.date === day);
    check(idx >= 0, "请选择当前回测中的交易日");
    close();
    s.index = idx;
    s.zoomStart = null;
    if (s.view !== "review" || filter) {
      s.view = "review";
      s.tab = "sessions";
      clearPage();
      s.filter = filter || "";
      const available = s.result.days.filter((d) => !s.filter || (d.review && d.rejection === s.filter)).reverse();
      s.page = Math.max(0, Math.floor(available.findIndex((d) => d.date === day) / 12));
      render(true);
    } else {
      go(idx, { fresh: true });
      $("[data-plot]").scrollIntoView({ block: "center" });
    }
  }
  async function blind(index) {
    const date = s.fullDates[index];
    if (!date) return;
    const val = await compute("blind", { date });
    s.blind = true;
    s.screen = null;
    s.trace = null;
    s.sessionReport = null;
    s.timing.data = s.vintages.data = s.capital.data = null;
    s.result = val;
    s.index = val.days.length - 1;
    s.predict.asOf = date;
    s.tab = "trades";
    s.zoomStart = null;
    clearPage();
    s.groups = s.calibration = null;
    resetDraft();
    render();
  }
  let archive;
  async function openArchive(msg = "") {
    const value = await funds();
    if (!dialog.open) return;
    archive = value;
    modal("ETF 日线与分红", archivePane(value, msg), "funds");
  }
  function viewData() {
    modal("数据管理", dataPane(s), "data");
  }
  async function preview(args) {
    s.preview = await compute("preview", args);
    viewData();
  }
  function chooseFile(type, target = null) {
    const el = document.createElement("input");
    el.type = "file";
    el.accept = ".json,application/json";
    el.hidden = true;
    (dialog.open ? dialog : root).append(el);
    el.oncancel = () => el.remove();
    el.onchange = () =>
      guard(async () => {
        const file = el.files?.[0];
        el.remove();
        if (!file) return;
        if (type === "etf" || type === "etf-pool") {
          cleanOnly();
          const screen = s.screen;
          const pooled = type === "etf-pool";
          check(
            !s.blind && s.view === "screen" && screen?.key === target.key &&
            (pooled ? screen.pooled && screen.portfolio?.screenKey === target.key :
              !screen.pooled && s.screenPane === "forward" && screen.focus.code === target.code),
            pooled ? "请重新选择共用账户" : "请重新选择要续验的标的",
          );
          const field = pooled ? "poolFollow" : "follow";
          if (screen[field]) {
            delete screen[field];
            render();
          }
          screen[field] = await compute(pooled ? "extendPool" : "extendScreen", {...target, file: await readJSON(file, 2)});
          render();
          if (pooled) $(".book-follow").scrollIntoView({block:"start"});
          return;
        }
        const raw = await readJSON(file, type === "report" ? 120 : 2);
        if (type === "report") await preview(raw);
        else if (type === "recipe") await loadPlan(raw);
        else {
          const ext = await compute("extend", { file: raw });
          activate(ext.result);
          s.extension = ext.stats;
          s.view = "backtest";
          s.tab = "freeze";
          render();
        }
      });
    el.click();
  }
  async function loadPlan(rule) {
    const req = readRecipe(rule);
    const current = names(s);
    const code = own(current, req.code) ? req.code : s.result.code;
    const same = code === req.code;
    const request = { ...req, code, start: same ? req.start : s.result.from, end: same ? req.end : s.result.to };
    const ready = await compute("validateRecipe", recipe({ request }));
    close();
    s.draft = clone(ready);
    s.params = Object.entries(s.draft.policy.parameters).map(([key, value]) => ({ key, value }));
    s.view = "study";
    s.tab = "editor";
    s.dirty = true;
    render(true);
    toast(same ? "已载入草稿，请确认区间后运行。" : "未找到原标的，已保留当前研究对象。");
  }
  async function exportFile(kind) {
    if (kind !== "example") cleanOnly();
    const prefix = s.result.code + "-" + s.result.to + "-";
    const notes = s.notes;
    const val = await compute(kind, { notes, analysis: kind === "report" ? s.restoredWindow : null });
    const zipped = ["tables", "sources", "example"].includes(kind);
    if (zipped) download((kind === "example" ? "signal-lab-" : prefix) + kind + ".zip", zip(val), "application/zip");
    else download(prefix + kind + ".json", val);
    toast("已生成导出文件");
  }
  function savePlan() {
    cleanOnly();
    const r = s.result;
    const old = s.library.find((x) => x.id === r.stamp.runId);
    const item = {
      id: r.stamp.runId,
      stamp: r.stamp,
      recipe: recipe(r),
      stats: r.stats,
      title: r.request.policy.name,
      saved: new Date().toISOString(),
    };
    const next = [item, ...s.library.filter((o) => o.id !== item.id)];
    book.put(next);
    s.library = next;
    // Saved choices use library indexes, which can change when a plan moves to the front.
    if (s.comparisons.some((k) => k.startsWith("saved."))) {
      s.comparisons = s.comparisons.filter((k) => k.startsWith("template."));
      s.fixed = s.walk = null;
      if (s.experiment?.kind === "models") s.experiment = null;
    }
    if (s.view === "library" || s.tab === "walk" || s.tab === "compare") render();
    toast(old ? "本机已有相同研究，已更新摘要。" : "已保存规则、参数和摘要，完整数据请另行导出。");
  }
  function scanActive() {
    return !s.blind && !s.dirty && s.view === "study" && s.tab === "scan";
  }
  function filterPair(value) {
    s.paired.filter = value;
    clearPage();
    render();
    $('[data-input="paired~filter"]').focus({ preventScroll: true });
    $(".pair-ledger").scrollIntoView({ block: "start" });
  }
  function traceActive() {
    return !s.blind && s.view === "backtest" && s.tab === "ablation" && s.experiment?.kind === "ablation";
  }
  function revisionsActive() {
    return !s.blind && s.view === "backtest" && s.tab === "sensitivity" && s.sensitivity.kind === "revisions";
  }
  function capitalActive() {
    return !s.blind && s.view === "backtest" && s.tab === "sensitivity" && s.sensitivity.kind === "capital";
  }
  function timingActive() {
    return !s.blind && s.view === "backtest" && s.tab === "sensitivity" && s.sensitivity.kind === "timing";
  }
  function edit(e) {
    const node = e.target;
    const input = node.dataset?.input;
    if (!input || s.loading || busy) return;
    const [kind, k, i, f] = input.split("~");
    const v = node.type === "checkbox" ? node.checked : node.value;
    const changed = e.type === "change";
    const p = s.draft.policy;
    let dirty = true;
    switch (kind) {
      case "mod":
        if (!s.blind && s.view === "study" && s.tab === "workshop") workshop.edit(node, changed);
        return;
      case "setting":
        settingsDraft[k] = v;
        return;
      case "policy":
        p[k] = v;
        break;
      case "param":
        s.params[k][i] = v;
        break;
      case "metric":
        p.indicators[k][i] = v;
        if (i === "name") p.indicators[k].label = v;
        break;
      case "group":
        p.layers[k][i] = v;
        break;
      case "rule":
        p.layers[k].rules[i][f] = v;
        break;
      case "code": {
        s.draft.code = v;
        const info = s.info.summaries.find((r) => r.code === v);
        if (info && (info.first > s.draft.end || info.last < s.draft.start)) {
          s.draft.start = info.first;
          s.draft.end = info.last;
          $('[data-input="from"]').value = info.first;
          $('[data-input="until"]').value = info.last;
        }
        break;
      }
      case "from":
        s.draft.start = v;
        break;
      case "until":
        s.draft.end = v;
        break;
      case "cursor":
        go(+v);
        return;
      case "jump-date":
        if (changed && v) jumpDate(v);
        return;
      case "freezeDate":
        s.freezeDate = v;
        return;
      case "period-cut":
        s.period.cutoff = v;
        s.segments = null;
        removeOutput();
        $('[data-act="export-segments"]')?.remove();
        return;
      case "outcomes":
        if (changed && !s.blind && own(s.outcomes, k)) {
          s.outcomes[k] = k === "horizon" ? Number(v) : v;
          clearPage();
          updateJournal();
          $('[data-input="' + input + '"]')?.focus({ preventScroll: true });
        }
        return;
      case "filter":
        if (changed) {
          s.filter = v;
          s.page = 0;
          updateJournal();
          $('[data-input="filter"]')?.focus({ preventScroll: true });
        }
        return;
      case "chartMetric":
        if (changed) {
          s.chartMetric = v;
          refreshPlot();
        }
        return;
      case "match":
        if (changed && scanActive() && s.paired?.match && !currentModal && matchChange(s.paired.match, k, v)) {
          clearPage();
          render();
          $('[data-input="match~' + k + '"]').focus({ preventScroll: true });
        }
        return;
      case "paired":
        if (changed && k === "filter" && scanActive() && s.paired && !s.paired.match) filterPair(v);
        return;
      case "trace":
        if (changed && k === "filter" && traceActive() && s.trace) {
          s.trace.filter = v;
          clearPage();
          render();
          $('[data-input="trace~filter"]').focus({ preventScroll: true });
        }
        return;
      case "revisions":
        if (!revisionsActive() || !changed) return;
        if (k === "scope") {
          s.vintages.scope = v;
          s.vintages.data = null;
          $("[data-revisions-results]")?.remove();
          clearPage();
        } else if (k === "filter" && s.vintages.data) {
          s.vintages.filter = v;
          clearPage();
          render();
          $('[data-input="revisions~filter"]').focus({ preventScroll: true });
        }
        return;
      case "capital":
        if (!capitalActive()) return;
        if (k === "raw") {
          s.capital.raw = v;
          s.capital.data = null;
          $("[data-capital-results]")?.remove();
          clearPage();
        } else if (s.capital.data && changed && ["which", "scope"].includes(k)) {
          s.capital[k] = k === "which" ? Number(v) : v;
          clearPage();
          render();
          $('[data-input="capital~' + k + '"]')?.focus({ preventScroll: true });
        }
        return;
      case "timing":
        if (!timingActive()) return;
        if (k === "clock") {
          s.timing.clock = v;
          s.timing.data = null;
          $("[data-timing-results]")?.remove();
          clearPage();
        } else if (k === "scope" && changed) {
          s.timing.scope = v;
          clearPage();
          render();
          $('[data-input="timing~scope"]').focus({ preventScroll: true });
        }
        return;
      case "sensitive":
        s.sensitivity[k] = v;
        s.experiment = null;
        if (changed && (k === "axis" || k === "axis2")) {
          s.sensitivity[k === "axis" ? "values" : "values2"] = samples(v);
          render();
        } else if (changed) removeOutput();
        return;
      case "compare":
        if (!changed) return;
        if (v && s.comparisons.length >= 5) {
          node.checked = false;
          throw new Error("最多选择 5 个额外方案");
        }
        s.comparisons = s.comparisons.filter((x) => x !== k);
        if (v) s.comparisons.push(k);
        s.fixed = s.walk = s.experiment = null;
        removeOutput();
        return;
      case "gate":
        s.gate[k] = v;
        s.fixed = s.walk = null;
        if (changed) removeOutput();
        return;
      case "attr": {
        if (!own(s.attribution, k) || s.attribution[k] === v) return;
        s.attribution[k] = v;
        s.groups = null;
        const old = $("[data-attribution]");
        if (old) old.textContent = "参数已更改，请重新分组。";
        return;
      }
      case "exit-scope":
        if (changed && s.tab === "attribution" && s.exitFilter && !s.blind) {
          s.exitFilter = v;
          s.page = 0;
          updateJournal();
          $('[data-input="exit-scope"]').focus({ preventScroll: true });
        }
        return;
      case "pred": {
        if (!own(s.predict, k) || s.predict[k] === v) return;
        s.predict[k] = v;
        s.calibration = s.forecastRank = null;
        s.page = 0;
        const prior = $("[data-prediction]");
        if (prior) prior.textContent = "参数已更改，按当前条件重新复核后显示结果。";
        return;
      }
      case "rank-scope":
        if (changed && s.forecastRank && !s.blind && s.view === "review" && s.tab === "forecast" &&
            currentEstimate(s.predict, s.calibration)) {
          Object.assign(s.forecastRank, { scope: v.replace(/^year-/, ""), focus: "", parent: 0 });
          s.page = 0;
          updateJournal();
          $('[data-input="rank-scope"]').focus({ preventScroll: true });
        }
        return;
      case "forecast-period":
        if (changed && s.tab === "forecast" && currentEstimate(s.predict, s.calibration)) {
          s.forecastPeriod = v;
          s.page = 0;
          updateJournal();
          $('[data-input="forecast-period"]').focus({ preventScroll: true });
        }
        return;
      case "window-filter":
        if (changed) {
          s.evidence.filter = v;
          s.evidence.page = 0;
          updateEvidenceList();
          $('[data-input="window-filter"]').focus({ preventScroll: true });
        }
        return;
      case "risk":
        if (changed && !s.blind && s.tab === "drawdowns" && (k === "state" || k === "sort")) {
          Object.assign(activeRisk(), { [k]: v, selected: null, page: 0 });
          render();
          $('[data-input="' + input + '"]').focus({ preventScroll: true });
        }
        return;
      case "holdings":
        if (changed && !s.blind && (k === "filter" || k === "key")) {
          if (k === "filter") s.holdings.key = "";
          s.holdings[k] = v;
          s.page = 0;
          updateJournal();
          $('[data-input="' + input + '"]').focus({ preventScroll: true });
        }
        return;
      case "path-day":
        if (!s.blind && s.view === "study" && s.tab === "cohorts") s.pathDay = updateTrajectory(node);
        return;
      case "rolling":
        if (changed && !s.blind && s.view === "backtest" && s.tab === "rolling" && own(s.rolling, k)) {
          if (["span", "offset", "quality"].includes(k)) Object.assign(s.rolling, { year: "", outcome: "all" });
          if (k === "span") Object.assign(s.rolling, { span: Number(v), offset: -1 });
          else if (k === "offset") s.rolling.offset = v === "any" ? -1 : Number(v.slice(1));
          else if (k === "year") s.rolling.year = v === "all" ? "" : v.slice(1);
          else s.rolling[k] = v;
          clearPage();
          render();
          $('[data-input="' + input + '"]').focus({ preventScroll: true });
        }
        return;
      case "sessions":
        if (changed && !s.blind && s.view === "backtest" && s.tab === "sessions" && own(s.sessions, k)) {
          s.sessions[k] = v;
          clearPage();
          render();
          $('[data-input="' + input + '"]').focus({ preventScroll: true });
        }
        return;
      case "relative":
        if (changed && !s.blind && s.view === "backtest" && s.tab === "relative" && own(s.relative, k)) {
          s.relative[k] = v;
          if (k === "group") s.relative.key = "";
          clearPage();
          render();
          $('[data-input="' + input + '"]').focus({ preventScroll: true });
        }
        return;
      case "level":
        if (changed && !s.blind && s.view === "study" && s.tab === "levels" && own(s.levels, k)) {
          if (k === "horizon") s.levels.phase = 0;
          if (k !== "filter" && k !== "year") Object.assign(s.levels, { year: "", filter: "all" });
          s.levels[k] = ["lookback", "horizon", "phase"].includes(k) ? Number(v) : v;
          clearPage();
          render();
          $('[data-input="' + input + '"]').focus({ preventScroll: true });
        }
        return;
      case "episodes":
        if (changed && k === "filter" && runsActive() && s.runs.episodes) {
          s.runs.episodes.filter = v;
          s.runs.episodes.selected = "";
          clearPage();
          render();
          $('[data-input="episodes~filter"]').focus({ preventScroll: true });
        }
        return;
      case "runs":
        if (changed && k === "kind") setRunFilter(v);
        return;
      case "balance":
        if (
          changed &&
          !s.blind &&
          s.view === "study" &&
          s.tab === "cohorts" &&
          s.balance &&
          ["minimum", "grain", "weighting"].includes(k)
        ) {
          s.balance[k] = k === "minimum" ? Number(v) : v;
          s.balance.selected = "";
          clearPage();
          render();
          $('[data-input="' + input + '"]').focus({ preventScroll: true });
        }
        return;
      case "impact-filter":
        if (changed && !s.blind && s.view === "study" && s.tab === "cohorts" && s.impact) {
          Object.assign(s.impact, { filter: v, selected: "", edge: "" });
          clearPage();
          render();
          $('[data-input="impact-filter"]').focus({ preventScroll: true });
          $(".cohort-ledger").scrollIntoView({ block: "start" });
        }
        return;
      case "cohort":
        if (changed && !s.blind && own(s.cohort, k)) {
          if (k === "horizon") s.cohort.phase = 0;
          if (k === "horizon" || k === "mode" || k === "phase") {
            s.pathDay = null;
            if (s.balance) s.balance.selected = "";
            if (s.impact) Object.assign(s.impact, { filter: "all", selected: "", edge: "", back: 0, parent: 0 });
            if (s.runs) s.runs.kind = "all";
            s.cohort.year = "";
            s.cohort.filter = "all";
          }
          s.cohort[k] = k === "horizon" || k === "phase" ? Number(v) : v;
          clearPage();
          render();
          $('[data-input="' + input + '"]').focus({ preventScroll: true });
        }
        return;
      case "touch":
        if (changed && touchActive() && (k === "gain" || k === "loss")) {
          resetTouch({ [k]: Number(v) });
          render();
          $('[data-input="' + input + '"]').focus({ preventScroll: true });
        }
        return;
      case "exec-status":
        if (changed) {
          s.execFilter.status = v;
          s.execFilter.page = 0;
          render();
          $('[data-input="exec-status"]').focus({ preventScroll: true });
        }
        return;
      case "event-filter":
        if (changed) {
          s.filter = v;
          s.page = 0;
          render();
          $('[data-input="event-filter"]').focus({ preventScroll: true });
        }
        return;
      case "event":
        if (changed) {
          s.eventConfig[k] = k === "focus" ? +v : v;
          guard(async () => {
            s.events = await compute("events", s.eventConfig);
            resetExecution();
            clearPage();
            render();
          });
        }
        return;
      default:
        dirty = false;
    }
    if (dirty) markDirty();
    if (changed && kind === "rule" && f === "enabled") node.closest(".condition")?.classList.toggle("off", !v);
    if (changed && kind === "group" && i === "mode") render();
    if (changed && ((kind === "metric" && i === "name") || (kind === "param" && i === "key"))) refreshVariableOptions();
  }
  function removeOutput() {
    const body = $(".lab-view");
    if (body && !s.blind && s.view === "backtest") {
      for (const el of [...body.children].slice(1)) el.remove();
    }
  }
  function refreshVariableOptions() {
    // Do not rewrite dependent conditions automatically. An unresolved reference must fail validation.
    const next = document.createElement("div");
    next.innerHTML = design(s);
    const list = $("#lab-variables");
    if (list) list.replaceChildren(...next.querySelector("#lab-variables").children);
    for (const sel of stage.querySelectorAll('select[data-input$="~left"]')) {
      const replacement = next.querySelector('select[data-input="' + sel.dataset.input + '"]');
      sel.replaceChildren(...replacement.children);
    }
  }
  function updateJournal() {
    const el = $("[data-journal]");
    if (el) el.innerHTML = journalTable(s);
    else render();
  }
  function showEvidence() {
    const e = s.evidence;
    modal(e.title, evidence(s), "window");
    if (e.expanded) dialog.querySelector("details").open = true;
    dialog.scrollTop = e.scroll;
  }
  function updateEvidenceList() {
    $("[data-window-list]").innerHTML = evidenceList(s);
  }
  function evidenceDetail(title, content, mode = "window-detail") {
    if (currentModal === "window") {
      s.evidence.scroll = dialog.scrollTop;
      s.evidence.expanded = dialog.querySelector("details").open;
    }
    modal(title, btn("window-back", "返回窗口", { icon: "back", cls: "text" }) + content, mode);
  }
  function noteDate() {
    return currentModal === "window-note" ? s.evidence.noteDate : s.result.days[s.index].date;
  }
  function writeNote(next, removed = null) {
    next.sort((a, b) => a.date.localeCompare(b.date));
    if (!s.notes.length && next.length) s.outcomes.mode = next[0].mode;
    s.notes = next;
    let saveError;
    try {
      book.write(s.noteKey, next, removed);
    } catch (e) {
      saveError = e;
    }
    if (currentModal === "window-note") {
      if (removed) s.evidence.page = s.evidence.scroll = 0;
      showEvidence();
    } else close();
    if (s.view === "library") render();
    if (s.view === "review" && (s.tab === "outcomes" || (s.tab === "sessions" && s.filter === "notes"))) {
      s.page = 0;
      updateJournal();
    }
    if (saveError) error(saveError);
    else toast("已更新本机笔记。");
  }
  function training(signal) {
    const c = s.calibration;
    const entry = c.events.find((t) => t.signal === signal);
    const days = new Map(s.result.days.map((d) => [d.date, d]));
    const records = s.result.trades.filter((t) => {
      const v = days.get(t.signal)?.values[c.metric];
      return t.exit <= signal && v != null && c.bounds.filter((k) => v >= k).length === entry.band;
    });
    check(entry.n === records.length, "样本数不一致，需重新计算。");
    return (
      heading(
        signal + " · 历史同组",
        tag(records.length + " 笔", "indigo"),
        c.metric + " " + entry.label + " · 仅含该信号出现时已平仓的交易",
      ) +
      table(
        ["编号", "信号日", "平仓日", "信号值", "净盈亏"],
        records.map((t) => [
          t.id,
          jump(t.signal),
          jump(t.exit),
          compact(days.get(t.signal).values[c.metric], 5),
          num(t.pnl),
        ]),
        "已知历史样本",
      )
    );
  }
  function conditionEdit(act, arg) {
    const body = s.draft.policy;
    const [key, index] = arg.split("~");
    let focus = null;
    if (act === "add-param") {
      focus = "param~" + s.params.length + "~key";
      s.params.push({ key: "", value: 20 });
    } else if (act === "del-param") s.params.splice(+arg, 1);
    else if (act === "add-metric") {
      focus = "metric~" + body.indicators.length + "~name";
      body.indicators.push({ name: "", label: "", formula: "" });
    } else if (act === "del-metric") body.indicators.splice(+arg, 1);
    else if (act === "add-rule") {
      const rules = body.layers[key].rules;
      focus = "rule~" + key + "~" + rules.length + "~left";
      rules.push({ left: "close", op: "gt", right: 0, days: 1, weight: 1, enabled: true });
    } else if (act === "del-rule") body.layers[key].rules.splice(+index, 1);
    markDirty();
    render();
    if (focus) $('[data-input="' + focus + '"]')?.focus();
  }
  function exportExperiment() {
    if (s.experiment?.kind === "cost") {
      cleanOnly();
      download(s.result.code + "-comparison.csv", pressureCSV(s), "text/csv;charset=utf-8");
      return;
    }
    const data = csv(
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
      ],
      s.experiment.results.map((t) => [
        s.result.stamp.runId,
        t.title,
        t.request.start,
        t.request.end,
        t.stats.returnPct,
        t.stats.drawdown,
        t.stats.winRate,
        t.stats.n,
        t.stats.cost,
        t.difference?.day,
      ]),
    );
    download(s.result.code + "-comparison.csv", data, "text/csv;charset=utf-8");
  }
  let settingsDraft = null;
  async function moveBy(n) {
    const index = s.index + n;
    if (s.blind && index === s.result.days.length) {
      await blind(index);
      return;
    }
    go(index);
  }
  async function screenAction(act, arg) {
    cleanOnly();
    check(!s.blind && s.screen && s.view === "screen", "请先运行 ETF 筛选");
    const {key, focus} = s.screen;
    if (act.startsWith("etf-pool-")) {
      check(s.screen.pooled && s.screen.portfolio?.screenKey === key, "请先重新计算共用账户");
    }
    switch (act) {
      case "etf-portfolio":
        await openPortfolio();
        break;
      case "etf-individual":
        s.screen.pooled = false;
        break;
      case "etf-ledger":
        s.screen.ledger = arg;
        break;
      case "etf-book-export":
        return download("ETF共用账户-" + key + "-" + arg + ".csv", portfolioUI.portfolioCSV(s, arg), "text/csv;charset=utf-8");
      case "etf-pool-save": {
        const file = await compute("savePool", {key});
        return download("ETF观察池-" + file.request.end + "-冻结-" + file.id + ".json", file);
      }
      case "etf-pool-open":
        return chooseFile("etf-pool", {key});
      case "etf-pool-report": {
        const report = s.screen.poolFollow;
        check(report, "请先导入观察池冻结文件");
        return download("ETF观察池-" + report.end + "-续验-" + report.checkpoint.id + ".json", report);
      }
      case "etf-settings":
      case "etf-defaults":
        return modal("低频入场条件",screenUI.screenSettings(act === "etf-defaults" ? undefined : screenRule),"etf");
      case "etf-years":
      case "etf-costs":
      case "etf-neighbors": {
        check(!s.screen.pooled && s.screenPane === "compare", "请先打开单只 ETF 的回测对比");
        const kind = act.slice(4);
        const method = { costs: "screenCosts", years: "screenYears", neighbors: "screenNeighbors" }[kind];
        const report = await compute(method, { key, code: focus.code });
        check(report.key === s.screen?.key && s.screen.focus === focus && report.code === focus.code,
          "标的或筛选条件已变化，请重新检查");
        focus[kind] = report;
        break;
      }
      case "etf-export": {
        const names = { log: focus.code + "-逐次复核", entries: focus.code + "-原策略平仓对照",
          neighbors: focus.code + "-门槛敏感性", costs: focus.code + "-低频交易成本",
          years: focus.code + "-年度复核", changes: "ETF收盘对照" };
        return download((names[arg] || "ETF观察池") + "-" + key + ".csv", screenUI.screenCSV(s,arg), "text/csv;charset=utf-8");
      }
      case "etf-save": {
        const file = await compute("saveScreen", {key, code: focus.code});
        return download(focus.code + "-" + file.cutoff + "-低频冻结-" + file.id + ".json", file);
      }
      case "etf-open":
        return chooseFile("etf", {key, code:focus.code});
      case "etf-report": {
        const report = s.screen.follow;
        check(s.screenPane === "forward" && report?.checkpoint.request.code === focus.code, "请先导入当前标的的冻结文件");
        return download(focus.code + "-" + report.end + "-低频续验-" + report.checkpoint.id + ".json", report);
      }
      case "etf-choose":
        if (focus.code !== arg) {
          s.screen.focus = await compute("closingDetail", { key, code:arg });
          delete s.screen.follow;
        }
        break;
      case "etf-pane":
        s.screenPane = arg;
        break;
      case "etf-log":
        s.screenLog = arg;
        break;
      case "etf-review":
        if (focus.code !== s.result.code) activate(await compute("run", {...s.result.request,code:focus.code}));
        return jumpDate(arg);
      default:
        return;
    }
    clearPage();
    render();
    const el = s.screen.pooled ? $(".etf-book") : $(".etf-right");
    if (["etf-neighbors", "etf-costs", "etf-years"].includes(act)) {
      const summary = el.querySelector("." + act + " summary");
      summary?.scrollIntoView({block:"center"});
      summary?.focus({preventScroll:true});
    }
    if (act === "etf-ledger") $(".etf-records").scrollIntoView({block:"start"});
    if (act === "etf-portfolio" || act === "etf-individual") {
      $(".etf-board").scrollIntoView({block:"start"});
      $('[data-act="' + (s.screen.pooled ? "etf-individual" : "etf-portfolio") + '"]').focus({preventScroll:true});
    }
    if (act === "etf-choose" && el.getBoundingClientRect().top > innerHeight * .55)
      el.scrollIntoView({block:"start"});
    const current = el.querySelector('[data-act="' + act + '"][aria-pressed="true"]');
    current?.focus({preventScroll:true});
  }
  async function action(act, arg) {
    if (act.startsWith("mod-")) {
      check(!s.blind && !s.dirty && s.view === "study" && s.tab === "workshop", "请先打开指标工坊");
      return workshop.action(act.slice(4),arg);
    }
    if (act.startsWith("etf-")) return screenAction(act,arg);
    switch (act) {
      case "close":
        return close();
      case "help": {
        if (s.blind) return modal("研究方法", helpPane(), "help");
        modal("按问题找工具", guidePane(s.dirty), "guide");
        showTools(dialog);
        $("[data-guide-query]").focus({ preventScroll: true });
        return;
      }
      case "guide-methods":
        if (!s.blind && currentModal === "guide") {
          modal("研究方法", btn("help", "返回找工具", { icon: "back", cls: "text" }) + helpPane(), "help");
          $('dialog [data-act="help"]').focus({ preventScroll: true });
        }
        return;
      case "guide-all":
        if (!s.blind && currentModal === "guide") {
          const offset = dialog.querySelectorAll(".tool-route").length;
          showTools(dialog, true);
          dialog.querySelectorAll(".tool-route")[offset]?.focus();
        }
        return;
      case "guide-reset":
        if (!s.blind && currentModal === "guide") {
          $("[data-guide-query]").value = $("[data-guide-scope]").value = "";
          showTools(dialog);
          $("[data-guide-query]").focus();
        }
        return;
      case "guide-go": {
        const target = question(arg);
        if (!s.blind && currentModal === "guide" && dialog.open && target)
          return openTab(target.view, target.tab, false, target);
        return;
      }
      case "fund-open":
        return openArchive();
      case "fund-save": {
        check($("[data-fund-confirm]").checked, "请先确认替换清单");
        const result = await funds({version:archive.version, items:subscriptions($("[data-fund-list]").value)});
        return openArchive(result.queued ? "清单已保存。" : "清单已保存。即时调度失败，请等待定时更新。");
      }
      case "fund-read": {
        const codes = [...dialog.querySelectorAll("[data-fund]:checked")].map(node=>node.dataset.fund);
        check(codes.length, "请先勾选就绪的标的");
        const snapshot = await funds({version:archive.version,codes});
        if (dialog.open && currentModal === "funds") return preview(snapshot);
        return;
      }
      case "data":
        s.dataTab = "source";
        return viewData();
      case "data-tab":
        s.dataTab = arg;
        return viewData();
      case "example":
        return preview({ format: "example" });
      case "export-dialog":
        cleanOnly();
        return modal("导出本次研究", exportPane(s), "export");
      case "export":
        return exportFile(arg);
      case "save":
        return savePlan();
      case "view":
        return openTab(arg, null, true);
      case "tab":
        return openTab(s.view, arg);
      case "show-outcomes":
        await openTab("review", "outcomes");
        $(".review-sheet").scrollIntoView({ block: "start" });
        return;
      case "export-disagreement":
        cleanOnly();
        check(s.view === "review" && s.tab === "outcomes" && s.outcomes.view === "disagreement" && !s.blind, "请先打开分歧复核");
        download(
          s.result.code + "-分歧-" + s.outcomes.horizon + "d-" + s.outcomes.mode + ".csv",
          disagreementCSV(s),
          "text/csv;charset=utf-8",
        );
        return;
      case "export-decisions":
        cleanOnly();
        check(s.view === "review" && s.tab === "outcomes" && s.outcomes.view === "compare" && !s.blind, "请先打开判断对照");
        download(
          s.result.code + "-对照-" + s.outcomes.horizon + "d-" + s.outcomes.mode + ".csv",
          decisionsCSV(s),
          "text/csv;charset=utf-8",
        );
        return;
      case "export-outcomes":
        cleanOnly();
        download(
          s.result.code + "-" + s.outcomes.horizon + "d-" + s.outcomes.mode + ".csv",
          outcomesCSV(s),
          "text/csv;charset=utf-8",
        );
        return;
      case "outcome-note": {
        check(!s.blind, "请先结束盲复盘");
        const index = s.result.days.findIndex((d) => d.date === arg);
        check(index >= 0, "笔记不在本次研究内");
        go(index, { fresh: true });
        return modal("复盘笔记", noteEditor(s), "note");
      }
      case "study-tab":
        return openTab("study", arg, true);
      case "test-tab":
        return openTab("backtest", arg, true);
      case "settings":
        settingsDraft = clone(s.draft.settings);
        return modal(
          "交易假设",
          assumptions(s) +
            flex(
              btn("close", "取消") +
                btn("apply-settings", "保留到草稿") +
                btn("run", "运行回测", { cls: "primary", icon: "play" }),
              "end sticky wrap",
            ),
          "settings",
        );
      case "apply-settings":
        s.draft.settings = settingsDraft;
        close();
        markDirty();
        render();
        return;
      case "templates":
        return modal("研究模板", templatePane(s), "templates");
      case "load-template": {
        const base = template(arg);
        const conf = s.draft.settings;
        for (const k of ["capital", "feeBps", "minimum", "slipTicks", "clock"]) base.settings[k] = conf[k];
        s.draft = { ...s.draft, ...base };
        s.params = Object.entries(s.draft.policy.parameters).map(([key, value]) => ({ key, value }));
        close();
        markDirty();
        return openTab("study", "editor", true);
      }
      case "run": {
        const req = pendingRequest();
        if (currentModal === "settings") req.settings = settingsDraft;
        return rerun(req);
      }
      case "reset":
        resetDraft();
        render();
        return;
      case "add-param":
      case "del-param":
      case "add-metric":
      case "del-metric":
      case "add-rule":
      case "del-rule":
        return conditionEdit(act, arg);
      case "chart-mode":
        s.mode = arg;
        render();
        return;
      case "zoom":
        s.zoom = +arg;
        s.zoomStart = null;
        render();
        return;
      case "step":
        return moveBy(+arg);
      case "event-step": {
        for (let i = s.index + +arg; i >= 0 && i < s.result.days.length; i += +arg) {
          if (s.result.days[i].order) {
            go(i, { fresh: true });
            return;
          }
        }
        return toast(+arg > 0 ? "已到最后一条委托" : "前面没有委托了");
      }
      case "fixed-open":
      case "window-open": {
        cleanOnly();
        const spec = act === "fixed-open"
          ? fixedSpec(s, arg)
          : arg.startsWith("rolling~") ? rollingSpec(s, arg.slice(8)) : windowSpec(s, arg);
        const replay = arg === "restored" ? { result: s.result, ...s.restoredWindow } : await compute("window", spec);
        s.evidence = evidenceState(spec, replay);
        return showEvidence();
      }
      case "window-back":
        return showEvidence();
      case "window-day":
      case "jump": {
        if (!s.evidence) return jumpDate(arg);
        const result = s.evidence.result;
        const index = result.days.findIndex((d) => d.date === arg);
        check(index >= 0, "日期不在本次回放内");
        const source = await compute("vintage", { date: arg });
        return evidenceDetail(arg + " · 信号依据", dayExplanation({ ...s, result, index }, source));
      }
      case "window-trade":
        return evidenceDetail("交易拆解", tradeCard({ ...s, result: s.evidence.result }, arg));
      case "window-note": {
        check(!s.blind, "请先结束盲复盘");
        const index = s.result.days.findIndex((d) => d.date === arg);
        check(index >= 0, "笔记不在本次研究内");
        s.evidence.noteDate = arg;
        return evidenceDetail("原研究 · 复盘笔记", noteEditor({ ...s, index }), "window-note");
      }
      case "window-report": {
        const { request, from, continuous } = s.evidence;
        const report = await compute("window", { request, from, continuous, report: true });
        download(request.code + "-" + request.end + "-window.json", report);
        return;
      }
      case "export-window":
        download(
          s.result.code + "-" + s.evidence.summary.until + "-execution.csv",
          evidenceCSV(s),
          "text/csv;charset=utf-8",
        );
        return;
      case "blocked":
        return jumpDate(s.result.counts.layers.find((x) => x.key === arg).first, arg);
      case "explain":
        return modal(arg + " · 信号依据", dayExplanation(s, await compute("vintage", { date: arg })), "detail");
      case "risk-mode":
        if (s.blind || s.tab !== "drawdowns" || !["account", "ratio"].includes(arg)) return;
        s.riskMode = arg;
        render();
        $('[data-act="risk-mode"][aria-pressed="true"]').focus({ preventScroll: true });
        return;
      case "risk-select":
        if (s.blind || s.tab !== "drawdowns") return;
        activeRisk().selected = Number(arg);
        render();
        $(".dd-detail").scrollIntoView({ block: "start" });
        return;
      case "risk-export":
      case "risk-days": {
        cleanOnly();
        if (s.blind || s.tab !== "drawdowns") return;
        const daily = act === "risk-days", ratio = s.riskMode === "ratio";
        download(
          s.result.code + (ratio ? "-relative" : "") + (daily ? "-drawdown-days.csv" : "-drawdowns.csv"),
          ratio ? ratioCSV(s, daily) : daily ? pathCSV(s) : drawdownCSV(s),
          "text/csv;charset=utf-8",
        );
        return;
      }
      case "page":
        if (s.view === "screen" && (s.screen?.pooled || s.screenPane === "log") && !s.dirty && !currentModal) {
          s.page = Number(arg);
          render();
          $(s.screen?.pooled ? ".etf-records" : ".etf-right").scrollIntoView({block:"start"});
          return;
        }
        if (s.view === "backtest" && s.tab === "freeze" && s.extension && !currentModal) {
          s.page = Number(arg);
          render();
          $(".carry-lots").scrollIntoView({ block: "start" });
          return;
        }
        if (scanActive() && s.paired && !currentModal) {
          s.page = Number(arg);
          render();
          $(".pair-ledger").scrollIntoView({ block: "start" });
          return;
        }
        if (traceActive() && s.trace && !currentModal) {
          s.page = Number(arg);
          render();
          $(".trace-ledger").scrollIntoView({ block: "start" });
          return;
        }
        if (revisionsActive() && s.vintages.data && !currentModal) {
          s.page = Number(arg);
          render();
          $(".vintage-ledger").scrollIntoView({ block: "start" });
          return;
        }
        if (capitalActive() && s.capital.data && !currentModal) {
          s.page = Number(arg);
          render();
          $(".capital-ledger")?.scrollIntoView({ block: "start" });
          return;
        }
        if (timingActive() && s.timing.data && !currentModal) {
          s.page = Number(arg);
          render();
          $(".timing-ledger").scrollIntoView({ block: "start" });
          return;
        }
        if (s.view === "backtest" && s.tab === "rolling" && !s.blind && !currentModal) {
          s.page = Number(arg);
          render();
          $(".roll-ledger").scrollIntoView({ block: "start" });
          return;
        }
        if (touchActive() && !currentModal) {
          s.touch.page = Number(arg);
          s.touch.date = "";
          render();
          $(".touch-list").scrollIntoView({ block: "start" });
          return;
        }
        if (s.view === "study" && s.tab === "events" && s.eventExec && !currentModal) {
          s.execFilter.page = Number(arg);
          render();
          $(".exec-list").scrollIntoView({ block: "start" });
          return;
        }
        if (s.view === "study" && s.tab === "levels" && !s.blind && !currentModal) {
          s.page = Number(arg);
          render();
          $(".level-ledger").scrollIntoView({ block: "start" });
          return;
        }
        if (s.view === "study" && s.tab === "cohorts" && !currentModal) {
          s.page = Number(arg);
          render();
          $(".cohort-ledger").scrollIntoView({ block: "start" });
          return;
        }
        if (s.view === "backtest" && s.tab === "sessions" && !currentModal) {
          s.page = Number(arg);
          render();
          $(".session-ledger").scrollIntoView({ block: "start" });
          return;
        }
        if (s.view === "backtest" && s.tab === "relative" && !currentModal) {
          s.page = Number(arg);
          render();
          $(".rel-ledger").scrollIntoView({ block: "start" });
          return;
        }
        if (s.view === "backtest" && s.tab === "drawdowns" && !currentModal) {
          Object.assign(activeRisk(), { page: Number(arg), selected: null });
          render();
          $(".dd-list").scrollIntoView({ block: "start" });
          return;
        }
        if (currentModal === "window") {
          s.evidence.page = +arg;
          updateEvidenceList();
          $("[data-window-list]").scrollIntoView({ block: "start" });
          return;
        }
        s.page = +arg;
        updateJournal();
        if (s.tab === "attribution" && s.exitFilter) $(".exit-ledger")?.scrollIntoView({ block: "start" });
        if (s.tab === "forecast" && s.forecastRank) $(".rank-ledger")?.scrollIntoView({ block: "start" });
        return;
      case "cohort-impact": {
        check(!s.blind && s.view === "study" && s.tab === "cohorts" && !s.balance && !s.runs,
          "请先打开触发与未触发");
        const current = s.impact;
        s.impact = current ? null : { filter: "all", selected: "", back: 0, parent: s.page };
        s.page = current ? current.parent : 0;
        render();
        $('[data-act="cohort-impact"]').focus({ preventScroll: true });
        if (s.impact) $(".impact-sheet").scrollIntoView({ block: "start" });
        return;
      }
      case "impact-edge":
      case "impact-span":
        check(!s.blind && s.view === "study" && s.tab === "cohorts" && s.impact, "请先核对窗口重叠");
        if (arg && !s.impact.selected && !s.impact.edge) s.impact.back = s.page;
        s.impact.selected = act === "impact-span" ? arg : "";
        s.impact.edge = act === "impact-edge" ? arg : "";
        s.page = arg ? 0 : s.impact.back;
        render();
        $(".cohort-ledger").scrollIntoView({ block: "start" });
        return;
      case "impact-csv":
        cleanOnly();
        download(
          s.result.code + "-" + s.cohort.horizon + "d-" + (s.impact?.edge || s.impact?.selected || "windows") + ".csv",
          impactCSV(s), "text/csv;charset=utf-8",
        );
        return;
      case "cohort-runs":
        check(!s.blind && s.view === "study" && s.tab === "cohorts" && !s.balance && !s.impact, "请先打开触发与未触发");
        s.runs = s.runs ? null : { kind: "all" };
        clearPage();
        render();
        $('[data-act="cohort-runs"]').focus({ preventScroll: true });
        if (s.runs) $(".runs-sheet").scrollIntoView({ block: "start" });
        return;
      case "runs-episodes": {
        check(runsActive(), "请先打开首次与连续触发");
        const current = s.runs.episodes;
        s.runs.episodes = current ? null : { filter: "all", selected: "", returnPage: s.page };
        s.page = current?.returnPage || 0;
        render();
        $('[data-act="runs-episodes"]').focus({ preventScroll: true });
        $(current ? ".runs-sheet" : ".episodes-sheet").scrollIntoView({ block: "start" });
        return;
      }
      case "episode-select": {
        check(runsActive() && s.runs.episodes, "请先打开逐段核对成交");
        const current = s.runs.episodes;
        const prior = current.selected;
        if (arg) current.listPage = s.page;
        current.selected = arg || "";
        s.page = arg ? 0 : current.listPage || 0;
        render();
        const buttons = root.querySelectorAll('[data-act="episode-select"]');
        Array.from(buttons).find((b) => b.dataset.arg === (arg ? "" : prior))?.focus({ preventScroll: true });
        $(".episodes-ledger").scrollIntoView({ block: "start" });
        return;
      }
      case "export-episodes":
        cleanOnly();
        download(s.result.code + "-episodes.csv", episodesCSV(s), "text/csv;charset=utf-8");
        return;
      case "runs-kind":
        setRunFilter(arg);
        return;
      case "export-runs":
        cleanOnly();
        download(
          s.result.code + "-" + s.cohort.horizon + "d-runs-" + arg + ".csv",
          runCSV(s, arg === "days"),
          "text/csv;charset=utf-8",
        );
        return;
      case "cohort-balance":
        check(!s.blind && s.view === "study" && s.tab === "cohorts" && !s.runs && !s.impact, "请先打开触发与未触发");
        s.balance = s.balance ? null : { grain: "quarter", minimum: 1, weighting: "equal", selected: "" };
        clearPage();
        render();
        $('[data-act="cohort-balance"]').focus({ preventScroll: true });
        if (s.balance) $(".balance-sheet").scrollIntoView({ block: "start" });
        return;
      case "balance-period":
        check(!s.blind && s.view === "study" && s.tab === "cohorts" && s.balance, "请先打开同期对照");
        if (arg) s.balance.back = s.page;
        s.balance.selected = arg || "";
        s.page = arg ? 0 : s.balance.back || 0;
        render();
        $(".balance-ledger").scrollIntoView({ block: "start" });
        return;
      case "export-balance":
        cleanOnly();
        download(
          s.result.code + "-" + s.cohort.horizon + "d-balance-" + arg + ".csv",
          balanceCSV(s, arg === "days"),
          "text/csv;charset=utf-8",
        );
        return;
      case "cohort-year":
        check(!s.blind, "请先结束盲复盘");
        Object.assign(s.cohort, { year: arg, filter: "all" });
        clearPage();
        render();
        $('[data-input="cohort~year"]').focus({ preventScroll: true });
        $(".cohort-ledger").scrollIntoView({ block: "start" });
        return;
      case "export-holdings":
        cleanOnly();
        download(s.result.code + "-holdings-" + arg + ".csv", holdingCSV(s, arg === "days"), "text/csv;charset=utf-8");
        return;
      case "export-path":
        cleanOnly();
        download(
          s.result.code + "-" + s.cohort.horizon + "d-path-" + arg + ".csv",
          trajectoryCSV(s, arg === "sample"),
          "text/csv;charset=utf-8",
        );
        return;
      case "level-open":
      case "level-year":
        check(!s.blind && s.view === "study" && s.tab === "levels", "请先打开指标分层");
        Object.assign(
          s.levels,
          act === "level-open" ? { year: "", filter: "tier" + arg } : { year: arg, filter: "all" },
        );
        clearPage();
        render();
        $(act === "level-open" ? '[data-input="level~filter"]' : '[data-input="level~year"]').focus({
          preventScroll: true,
        });
        $(".level-ledger").scrollIntoView({ block: "start" });
        return;
      case "rolling-group":
      case "rolling-year": {
        check(!s.blind && s.view === "backtest" && s.tab === "rolling", "请先打开滚动区间");
        const year = act === "rolling-year";
        if (!year) s.rolling.offset = Number(arg);
        Object.assign(s.rolling, { year: year ? arg : "", outcome: "all" });
        clearPage();
        render();
        $(year ? '[data-input="rolling~year"]' : '[data-input="rolling~offset"]').focus({ preventScroll: true });
        $(year ? ".roll-ledger" : ".roll-config").scrollIntoView({ block: "start" });
        return;
      }
      case "rolling-csv":
        cleanOnly();
        check(!s.blind && s.view === "backtest" && s.tab === "rolling", "请先打开滚动区间");
        download(
          s.result.code + "-" + s.rolling.span + "d-rolling-" + arg + ".csv",
          rollingCSV(s, arg === "detail"),
          "text/csv;charset=utf-8",
        );
        return;
      case "rel-days":
        check(!s.blind && s.view === "backtest" && s.tab === "relative", "请先打开超额拆解");
        s.relative.key = arg;
        clearPage();
        render();
        $('[data-input="relative~key"]').focus({ preventScroll: true });
        $(".rel-ledger").scrollIntoView({ block: "start" });
        return;
      case "session-csv":
        cleanOnly();
        return download(s.result.code + "-sessions-" + arg + ".csv", sessionCSV(s, arg), "text/csv;charset=utf-8");
      case "export-relative":
        cleanOnly();
        check(!s.blind && s.view === "backtest" && s.tab === "relative", "请先打开超额拆解");
        download(
          s.result.code + "-relative-" + arg + ".csv",
          relativeCSV(s, arg === "detail"),
          "text/csv;charset=utf-8",
        );
        return;
      case "export-levels":
        cleanOnly();
        check(!s.blind && s.view === "study" && s.tab === "levels", "请先打开指标分层");
        download(
          s.result.code + "-" + s.levels.horizon + "d-levels-" + arg + ".csv",
          levelCSV(s, arg === "detail"),
          "text/csv;charset=utf-8",
        );
        return;
      case "export-cohorts":
        cleanOnly();
        download(
          s.result.code + "-" + s.cohort.horizon + "d-cohorts-" + arg + ".csv",
          cohortCSV(s, arg === "detail"),
          "text/csv;charset=utf-8",
        );
        return;
      case "touch-view":
        check(!s.blind && s.view === "study" && s.tab === "events" && !s.eventExec && s.events, "请先打开触发后表现");
        s.eventTouch = !s.eventTouch;
        render();
        $('[data-act="touch-view"]').focus({ preventScroll: true });
        return;
      case "touch-filter":
        if (!touchActive()) return;
        resetTouch({ filter: arg });
        render();
        $('.touch-list [aria-pressed="true"]').focus({ preventScroll: true });
        return;
      case "touch-detail": {
        if (!touchActive()) return;
        const previous = s.touch.date;
        s.touch.date = arg;
        render();
        const node = arg
          ? $('.touch-path [data-act="touch-detail"]')
          : $('[data-act="touch-detail"][data-arg="' + previous + '"]');
        node?.focus({ preventScroll: true });
        (arg ? $(".touch-path") : node)?.scrollIntoView({ block: arg ? "start" : "center" });
        return;
      }
      case "export-touch":
        cleanOnly();
        download(
          s.result.code + "-" + s.events.focus + "d-" + (arg === "path" ? s.touch.date + "-path" : "touch") + ".csv",
          touchCSV(s, arg === "path"),
          "text/csv;charset=utf-8",
        );
        return;
      case "event-view":
        check(!s.blind && s.view === "study" && s.tab === "events" && s.events, "请先打开触发后表现");
        s.eventExec = !s.eventExec;
        render();
        $('[data-act="event-view"]').focus({ preventScroll: true });
        return;
      case "exec-stage":
        s.execFilter.stage = arg;
        s.execFilter.page = 0;
        render();
        $('.exec-stage[aria-pressed="true"]').focus({ preventScroll: true });
        return;
      case "export-execution":
        cleanOnly();
        download(s.result.code + "-" + s.events.focus + "d-execution.csv", executionCSV(s), "text/csv;charset=utf-8");
        return;
      case "export-events":
        cleanOnly();
        download(s.result.code + "-" + s.events.focus + "d-events.csv", eventsCSV(s), "text/csv;charset=utf-8");
        return;
      case "horizon":
        s.eventConfig.focus = +arg;
        s.events = await compute("events", s.eventConfig);
        resetExecution();
        clearPage();
        render();
        return;
      case "scan":
        cleanOnly();
        s.scanned = await compute("scan");
        s.paired = null;
        render();
        return;
      case "match-run": {
        const pair = s.paired;
        if (!scanActive() || !pair || pair.match || currentModal) return;
        const t = pair.data;
        const report = await compute("matched", {
          code: t.b.code, runId: t.activeRun, first: t.a.runId, second: t.b.runId,
        });
        if (!scanActive() || pair !== s.paired || currentModal || s.result.stamp.runId !== report.runId) return;
        pair.match = { report, group: "all", days: 20, sample: "current", outcome: "all", back: s.page };
        clearPage();
        render();
        $(".match-head").scrollIntoView({ block: "start" });
        $('[data-act="match-close"]').focus({ preventScroll: true });
        return;
      }
      case "match-close":
        if (scanActive() && s.paired?.match && !currentModal) {
          s.page = s.paired.match.back;
          s.paired.match = null;
          render();
          $('[data-act="match-run"]').focus();
        }
        return;
      case "match-days":
        if (scanActive() && s.paired?.match && !currentModal && matchChange(s.paired.match, "days", arg)) {
          clearPage();
          render();
          $('[data-act="match-days"][aria-pressed="true"]').focus({ preventScroll: true });
          $(".match-ledger").scrollIntoView({ block: "start" });
        }
        return;
      case "match-summary":
      case "match-export": {
        if (!scanActive() || !s.paired?.match || currentModal) return;
        const full = act === "match-summary";
        return download(
          s.result.code + "-matched-" + s.paired.data.b.code + (full ? "-summary" : "-" + s.paired.match.days) + ".csv",
          matchedCSV(s, full), "text/csv;charset=utf-8",
        );
      }
      case "paired-run": {
        cleanOnly();
        const list = s.scanned, slot = Number(arg);
        const code = list?.[slot]?.request?.code;
        check(scanActive() && code && code !== s.result.code, "请选择另一个可回放的标的");
        const data = await compute("paired", { code, runId: s.result.stamp.runId });
        if (!scanActive() || list !== s.scanned || s.result.stamp.runId !== data.activeRun) return;
        s.paired = { data, slot, filter: "review" };
        clearPage();
        render();
        $(".pair-start").scrollIntoView({ block: "start" });
        $('[data-act="paired-close"]').focus({ preventScroll: true });
        return;
      }
      case "paired-close": {
        if (!scanActive() || !s.paired) return;
        const slot = s.paired.slot;
        s.paired = null;
        clearPage();
        render();
        $('[data-act="paired-run"][data-arg="' + slot + '"]')?.focus();
        return;
      }
      case "paired-export":
        cleanOnly();
        check(scanActive() && s.paired, "请先对照两个标的");
        return download(s.result.code + "-pair-" + s.paired.data.b.code + ".csv", pairedCSV(s), "text/csv;charset=utf-8");
      case "paired-group":
        if (scanActive() && s.paired && !s.paired.match) filterPair(arg);
        return;
      case "scan-open":
        cleanOnly();
        return rerun(s.scanned[+arg].request);
      case "trace-run": {
        cleanOnly();
        const list = s.experiment;
        const slot = Number(arg);
        check(traceActive() && list.results[slot]?.stats && slot > 0, "请先逐项检验条件");
        const data = await compute("ruleTrace", { slot, runId: s.result.stamp.runId });
        if (!traceActive() || list !== s.experiment || data.a.runId !== s.result.stamp.runId) return;
        const picked = list.results[slot];
        check(
          data.condition.title === picked.title &&
            data.b.returnPct === picked.stats.returnPct &&
            data.b.filled === picked.stats.filled,
          "复算与停用方案不符，请重新检验",
        );
        s.trace = { data, filter: data.totals.qualified ? "qualified" : data.totals.changed ? "changed" : "all" };
        clearPage();
        render();
        $(".trace-summary").scrollIntoView({ block: "start" });
        return;
      }
      case "trace-close": {
        if (!traceActive() || !s.trace) return;
        const slot = s.trace.data.condition.slot;
        s.trace = null;
        clearPage();
        render();
        $('[data-act="trace-run"][data-arg="' + slot + '"]')?.focus();
        return;
      }
      case "trace-export":
        cleanOnly();
        check(traceActive() && s.trace, "请先选择停用条件");
        return download(
          s.result.code + "-rule-" + s.trace.data.condition.slot + ".csv",
          traceCSV(s),
          "text/csv;charset=utf-8",
        );
      case "revisions-run": {
        cleanOnly();
        check(revisionsActive(), "请先进入首版对照");
        const { scope } = s.vintages;
        const data = await compute("revisions", { scope });
        if (!revisionsActive() || scope !== s.vintages.scope || data.b.runId !== s.result.stamp.runId) return;
        s.vintages = { scope, data, view: "days", filter: "all" };
        clearPage();
        render();
        $("[data-revisions-results]").scrollIntoView({ block: "start" });
        return;
      }
      case "revisions-view":
        cleanOnly();
        check(revisionsActive() && s.vintages.data && ["days", "records"].includes(arg), "请选择修订明细");
        s.vintages.view = arg;
        s.vintages.filter = "all";
        clearPage();
        render();
        $(".vintage-ledger").scrollIntoView({ block: "start" });
        return;
      case "revisions-export":
        cleanOnly();
        return download(s.result.code + "-revisions-" + s.vintages.scope + "-" + s.vintages.view + ".csv",
          revisionCSV(s), "text/csv;charset=utf-8");
      case "capital-run": {
        cleanOnly();
        check(capitalActive(), "请先打开本金对照");
        const raw = s.capital.raw;
        const values = capitalsInput(s.result.request.settings.capital, raw);
        const data = await compute("capital", { values });
        if (!capitalActive() || s.capital.raw !== raw || data.runId !== s.result.stamp.runId) return;
        s.capital = { raw, data, which: 0, scope: "all" };
        clearPage();
        render();
        $("[data-capital-results]")?.scrollIntoView({ block: "start" });
        return;
      }
      case "capital-csv":
        cleanOnly();
        return download(s.result.code + "-capital-" + arg + ".csv", capitalCSV(s, arg), "text/csv;charset=utf-8");
      case "timing-run": {
        cleanOnly();
        check(timingActive(), "请先进入决策时点对照");
        const clock = s.timing.clock;
        const data = await compute("timing", { clock });
        s.timing = { clock, data, view: "days", scope: "all" };
        clearPage();
        render();
        $("[data-timing-results]").scrollIntoView({ block: "start" });
        return;
      }
      case "timing-view":
        check(timingActive() && s.timing.data && ["days", "records"].includes(arg), "请选择时点明细");
        s.timing.view = arg;
        s.timing.scope = "all";
        clearPage();
        render();
        $(".timing-ledger").scrollIntoView({ block: "start" });
        return;
      case "timing-export":
        cleanOnly();
        return download(s.result.code + "-clocks-" + s.timing.view + ".csv", timingCSV(s), "text/csv;charset=utf-8");
      case "experiment-kind":
        clearPage();
        s.sensitivity.kind = arg;
        s.experiment = null;
        render();
        return;
      case "experiment": {
        cleanOnly();
        const cfg = { kind: arg };
        if (arg === "models") cfg.models = comparisonModels();
        if (arg === "parameters") {
          const { axis, axis2, values, values2 } = s.sensitivity;
          Object.assign(cfg, {
            axis,
            axis2,
            values: splitNumbers(values),
            values2: axis2 ? splitNumbers(values2) : [],
          });
        }
        s.experiment = await compute("experiment", cfg);
        s.trace = null;
        if (arg === "ablation") clearPage();
        render();
        return;
      }
      case "export-experiment":
        return exportExperiment();
      case "variant": {
        cleanOnly();
        const selected = s.experiment.results[+arg];
        check(selected?.request && !selected.skipped, "此档未执行，无法载入");
        return rerun(selected.request);
      }
      case "walk":
        cleanOnly();
        s.walk = await compute("walk", { ...s.gate, models: comparisonModels() });
        s.fixed = null;
        render();
        return;
      case "period-mode": {
        const conf = { ...s.period, mode: arg };
        s.segments = arg === "cut" ? null : await compute("segments", conf);
        s.period = conf;
        s.page = 0;
        return render();
      }
      case "segments":
        s.segments = await compute("segments", s.period);
        s.page = 0;
        return render();
      case "segment-account":
        s.independent = arg === "independent";
        return render();
      case "segment-run": {
        cleanOnly();
        const row = s.segments.rows[Number(arg)];
        return rerun({ ...s.result.request, start: row.from, end: row.until });
      }
      case "export-segments":
        cleanOnly();
        download(
          s.result.code + (s.independent ? "-independent.csv" : "-continuous.csv"),
          segmentsCSV(s),
          "text/csv;charset=utf-8",
        );
        return;
      case "check-fixed": {
        cleanOnly();
        const origin = s.walk;
        check(!s.blind && origin?.evaluated, "请先检验样本外窗口");
        const report = await compute("walk-fixed", { walk: origin, runId: s.result.stamp.runId });
        check(!s.blind && !s.dirty && origin === s.walk, "前推设置已变化，请重新执行前推");
        s.fixed = { origin, report };
        render();
        $(".lab-fixed")?.focus();
        return;
      }
      case "export-fixed":
        cleanOnly();
        download(s.result.code + "-fixed.csv", fixedCSV(s), "text/csv;charset=utf-8");
        return;
      case "export-stability":
        cleanOnly();
        download(s.result.code + "-stability.csv", stabilityCSV(s), "text/csv;charset=utf-8");
        return;
      case "export-walk-csv":
        cleanOnly();
        download(s.result.code + "-walk.csv", walkCSV(s), "text/csv;charset=utf-8");
        return;
      case "export-walk":
        cleanOnly();
        download(s.result.code + "-walk.json", { stamp: s.result.stamp, ...s.walk });
        return;
      case "train-open":
      case "walk-open": {
        cleanOnly();
        const [i, j] = arg.split("~");
        const row = s.walk.windows[i],
          test = act === "walk-open";
        return rerun({
          ...s.walk.models[test ? row.selected : +j],
          start: test ? row.testFrom : row.from,
          end: test ? row.testUntil : row.until,
        });
      }
      case "freeze":
        cleanOnly();
        check(s.freezeDate >= s.result.from && s.freezeDate <= s.result.to, "冻结日应在当前研究区间内");
        download(s.result.code + "-" + s.freezeDate + "-freeze.json", await compute("freeze", { date: s.freezeDate }));
        return;
      case "carry-day": {
        cleanOnly();
        check(!s.blind && s.extension && s.view === "backtest" && s.tab === "freeze", "请先打开续验结果");
        const index = s.result.days.findIndex((d) => d.date === arg);
        check(index >= 0, "日期不在连续账户内");
        const source = await compute("vintage", { date: arg });
        return modal(
          arg + " · 续验依据",
          btn("jump", "进入完整复盘", { arg, cls: "text", after: "arrow" }) + dayExplanation({ ...s, index }, source),
          "detail",
        );
      }
      case "carry-csv":
        cleanOnly();
        download(s.result.code + "-" + s.result.to + "-carry.csv", carryCSV(s), "text/csv;charset=utf-8");
        return;
      case "open-freeze":
        cleanOnly();
        return chooseFile("freeze");
      case "path-session": {
        check(s.view === "review" && s.tab === "holdings", "请先打开持仓路径");
        s.page = holdingLocation(s, arg);
        go(
          s.result.days.findIndex((r) => r.date === arg),
          { fresh: true },
        );
        updateJournal();
        const cell = $('.hp-days .is-marked [data-act="jump"]');
        cell.focus({ preventScroll: true });
        cell.scrollIntoView({ block: "center", inline: "nearest" });
        return;
      }
      case "position-path": {
        const t = s.result.trades.find((trade) => trade.id === Number(arg));
        check(t && !s.blind && !s.evidence, "请在完整回测中查看持仓");
        close();
        s.holdings = { filter: "all", key: "p" + t.buyOrder };
        await openTab("review", "holdings");
        $(".review-sheet").scrollIntoView({ block: "start" });
        return;
      }
      case "trade":
        return modal("交易拆解", tradeCard(s, arg), "trade");
      case "note":
        return modal("复盘笔记", noteEditor(s), "note");
      case "remove-note": {
        check(!s.blind, "请先结束盲复盘");
        const prior = s.notes.find((n) => n.date === noteDate());
        if (confirm("删除这一天的复盘笔记？"))
          writeNote(
            s.notes.filter((n) => n !== prior),
            prior,
          );
        return;
      }
      case "toggle-blind":
        cleanOnly();
        if (!s.blind) return blind(s.index);
        {
          const index = s.index,
            notes = s.notes;
          activate(await compute("back"), notes, s.restoredWindow);
          s.index = index;
          s.view = "review";
          s.tab = "trades";
          render();
          return;
        }
      case "reveal":
        return blind(s.result.days.length);
      case "group":
        await group();
        s.page = 0;
        updateJournal();
        return;
      case "exit-filter":
        check(!s.blind && s.tab === "attribution" && s.view === "review", "请先打开盈亏归因");
        s.exitFilter = arg;
        s.page = 0;
        updateJournal();
        if (arg !== "all") $(".exit-ledger")?.scrollIntoView({ block: "center" });
        return;
      case "exit-close":
        s.exitFilter = null;
        s.page = 0;
        updateJournal();
        return;
      case "exits-csv":
        download(s.result.code + "-exits-" + s.result.to + ".csv", exitsCSV(s), "text/csv;charset=utf-8");
        return;
      case "group-show":
        check(s.tab === "attribution" && sameGroups(s.attribution, s.groups), "请重新分组");
        s.groupIds = arg.split(",").map(Number);
        s.tab = "trades";
        s.page = 0;
        s.filter = "";
        render();
        return;
      case "clear-group":
        clearPage();
        updateJournal();
        return;
      case "predict":
        await predict();
        s.page = 0;
        updateJournal();
        return;
      case "rank-toggle":
      case "rank-focus": {
        check(!s.blind && s.view === "review" && s.tab === "forecast" && currentEstimate(s.predict, s.calibration),
          "请按当前参数重新复核");
        const rank = s.forecastRank;
        if (act === "rank-toggle") {
          s.forecastRank = rank ? null : { scope: "all", focus: "", page: s.page, parent: 0 };
          s.page = rank ? rank.page : 0;
        } else {
          check(rank, "请先打开盈利排序复核");
          if (arg) rank.parent = s.page;
          rank.focus = arg;
          s.page = arg ? 0 : rank.parent;
        }
        updateJournal();
        const node = act === "rank-toggle" ? $('[data-act="rank-toggle"]') : $(".rank-ledger");
        node.focus({ preventScroll: true });
        node.scrollIntoView({ block: "start" });
        return;
      }
      case "rank-csv": {
        const content = orderCSV(s);
        const suffix = s.forecastRank.focus ? "-pairs-" + s.forecastRank.focus : "-order";
        download(s.result.code + "-forecast-" + s.predict.asOf + suffix + ".csv", content, "text/csv;charset=utf-8");
        return;
      }
      case "forecast-csv":
        download(s.result.code + "-forecast-" + s.predict.asOf + ".csv", forecastCSV(s), "text/csv;charset=utf-8");
        return;
      case "training":
        check(s.tab === "forecast" && currentEstimate(s.predict, s.calibration), "请按当前参数重新复核");
        return modal("概率样本核查", training(arg), "training");
      case "load-plan":
        return loadPlan(s.library[+arg].recipe);
      case "download-plan":
        download("rule-" + s.library[+arg].id + ".json", s.library[+arg].recipe);
        return;
      case "remove-plan": {
        const old = s.library[+arg];
        if (!confirm("移除已保存的方案「" + old.title + "」？不会删除笔记。")) return;
        const items = s.library.filter((x) => x.id !== old.id);
        book.put(items);
        s.library = items;
        s.comparisons = s.comparisons.filter((k) => k.startsWith("template."));
        s.fixed = s.walk = s.experiment = null;
        return render();
      }
      case "discard":
        await compute("discard");
        s.preview = null;
        return viewData();
      case "accept": {
        const change = s.preview?.change;
        if (change) cleanOnly();
        const screen = change && s.view === "screen" ? s.screen : null;
        const keep = !!$('[data-input="keep"]')?.checked;
        const loaded = await compute("accept", change ? { extended: s.preview.info.dataId } : { keep });
        close();
        setup(loaded);
        if (screen) {
          await runScreen(screen.rule);
          if (screen.pooled) await openPortfolio();
          const code = screen.focus.code;
          if (code !== s.screen.focus.code && s.screen.rows.some(r => r.code === code && !r.skipped))
            s.screen.focus = await compute("closingDetail", {key:s.screen.key, code});
          await openTab("screen", null, true);
        }
        if (change) toast("已追加 " + change.days + " 个交易日。请下载更新后的快照。");
        return;
      }
      case "pick-report":
        return chooseFile("report");
      case "pick-recipe":
        return chooseFile("recipe");
    }
  }
  async function submit(form) {
    if (form.dataset.form === "etf-settings") {
      check(currentModal === "etf" && s.view === "screen","请先打开筛选条件");
      await runScreen(Object.fromEntries(new FormData(form)));
      close();
      render();
      toast("已按新条件重新计算观察池");
      return;
    }
    if (form.dataset.form === "note") {
      const read = (k) => form.querySelector('[data-input="note~' + k + '"]').value;
      const date = noteDate();
      const prior = s.notes.find((n) => n.date === date);
      check(!s.blind || date === s.result.to, "盲复盘只能记录最新揭晓日的判断");
      const note = reviewNote({
        date,
        action: read("action"),
        confidence: read("confidence"),
        thesis: read("thesis"),
        review: s.blind ? "" : read("review"),
        saved: new Date().toISOString(),
        mode: s.blind ? "blind" : "review",
      });
      check(!s.blind || !prior, "当天已有笔记，盲复盘时不会展示或覆盖旧记录。");
      if (prior && prior.mode === "blind" && !s.blind) {
        check(
          prior.action === note.action && prior.confidence === note.confidence && prior.thesis === note.thesis,
          "请保留原盲复盘判断，可在事后复核栏补充意见。",
        );
        note.mode = "blind";
        note.saved = prior.saved;
      }
      return writeNote([...s.notes.filter((n) => n.date !== date), note]);
    }
    const data = new FormData(form);
    if (form.dataset.form === "factors") {
      return preview({ format: "factors", csv: await readFile(data.get("factors")), simulated: data.has("simulated") });
    }
    const files = {};
    for (const key of Object.keys(fileNames)) {
      const file = data.get(key);
      if (file?.name) files[key] = await readFile(file);
    }
    if (form.dataset.form === "append") {
      cleanOnly();
      return preview({format: "append", base: s.info.dataId, files, confirmed: data.has("confirmed")});
    }
    const meta = Object.fromEntries(
      ["code", "name", "source", "tick", "lot"].map((k) => [k, data.get(k)?.trim() || ""]),
    );
    meta.simulated = data.has("simulated");
    meta.unadjusted = data.has("unadjusted");
    return preview({ format: "csv", files, meta });
  }
  const controller = new AbortController();
  function on(target, event, fn) {
    target.addEventListener(event, fn, { signal: controller.signal });
  }
  on(root, "submit", (e) => {
    e.preventDefault();
    guard(() => submit(e.target));
  });
  on(root, "input", (e) => {
    if (s.view === "screen" && s.screen && e.target.matches("[data-etf-edge]"))
      return screenUI.updateTrial(e.target, s.screen);
    if (s.view !== "screen" || !e.target.matches("[data-etf-query],[data-etf-state]")) return;
    s.screenSearch = $("[data-etf-query]").value;
    s.screenFilter = $("[data-etf-state]").value;
    screenUI.filterDirectory(stage);
  });
  on(root, "click", (e) => {
    const node = e.target.closest("[data-act]");
    if (!node || node.disabled || !root.contains(node)) return;
    e.preventDefault();
    guard(() => action(node.dataset.act, node.dataset.arg || ""));
  });
  on(dialog, "input", (e) => {
    if (!busy && currentModal === "guide" && e.target.matches("[data-guide-query],[data-guide-scope]"))
      showTools(dialog);
  });
  on(dialog, "keydown", (e) => {
    if (busy || e.key !== "Enter" || e.isComposing || currentModal !== "guide" || !e.target.matches("[data-guide-query]"))
      return;
    e.preventDefault();
    const hits = dialog.querySelectorAll(".tool-route");
    if (hits.length === 1) hits[0].click();
    else hits[0]?.focus();
  });
  on(dialog, "cancel", (e) => {
    e.preventDefault();
    if (!busy) close();
  });
  for (const type of ["input", "change"])
    on(root, type, (e) => {
      try {
        edit(e);
      } catch (err) {
        error(err);
      }
    });
  on(root, "keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || busy || !e.target.matches("[data-plot]")) return;
    const delta = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: 1, ArrowDown: -1, PageUp: 20, PageDown: -20 };
    if (own(delta, e.key)) {
      e.preventDefault();
      guard(() => moveBy(delta[e.key]));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      go(e.key === "Home" ? 0 : s.result.days.length - 1, { fresh: true });
    }
  });
  let drag = null;
  on(root, "pointerdown", (e) => {
    const plot = e.target.closest("[data-plot]");
    if (!plot?._axes || e.button !== 0 || busy || drag != null) return;
    drag = e.pointerId;
    plot.setPointerCapture(e.pointerId);
    plot.focus({ preventScroll: true });
    go(point(plot, e));
  });
  on(root, "pointermove", (e) => {
    if (drag == null || e.pointerId !== drag || busy) return;
    const plot = e.target.closest("[data-plot]");
    if (!plot?._axes) return;
    const index = point(plot, e);
    if (index !== s.index) go(index);
  });
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
    on(root, event, (e) => {
      if (drag === e.pointerId) drag = null;
    });
  guard(async () => {
    setup(await compute("start"));
    if (startScreen) await openTab("screen");
  });
  return {
    dismiss: close,
    enterScreen() {
      if (s.view !== "screen") guard(() => openTab("screen"));
    },
    destroy() {
      controller.abort();
      observer.disconnect();
      worker.terminate();
      worker.onmessage = worker.onerror = null;
      pending = null;
      clearTimeout(timer);
      close();
      root.replaceChildren();
    },
  };
}
