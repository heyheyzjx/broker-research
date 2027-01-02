import { rotationDefaults } from "../engine/rotation.js?v=db31df079cd6";
import { marketHistory } from "../engine/market-history.js?v=80035da47396";
import { rotationView, rotationFiles } from "./rotation.js?v=730912a055cd";
import { referenceRecipe } from "../engine/reference-strategies.js?v=494c55086066";
import { referenceList } from "./module-reference.js?v=bde1e378e613";
import { validationView, validationCSV } from "./module-validation.js?v=b7c34b8f0f0c";
import { defaults as gates, allocationRecipe } from "../engine/allocation.js?v=370d036bf7b7";
import { allocationView, periodsCSV } from "./allocation.js?v=2b73815dbc01";
import { startsCSV, reviewCSV } from "./module-starts.js?v=4ed0ffcfedb9";
import { check, clone, own, stable } from "../engine/common.js?v=028d5d23d73b";
import { createModule, createRecipe, normalizeRecipe } from "../engine/modules.js?v=ba8140e1594e";
import { defaults } from "../engine/screen.js?v=6c8080e85f1b";
import { scopeKind } from "../engine/module-study.js?v=763fe2dd7555";
import { download, readJSON, zip } from "./files.js?v=c0abab29035b";
import { moduleBook, moduleFile, readModuleFile } from "./module-book.js?v=70f2073b7da6";
import {
  builder,
  formulaNote,
  filterModules,
  groupRows,
  libraryPane,
  templateList,
} from "./module-builder.js?v=a574d4ad7ea5";
import {
  condition,
  combinationCSV,
  combinationReport,
  singleCSV,
  singleReport,
} from "./module-results.js?v=dbebf2a38644";

// The workshop owns an independent draft, and never writes the current study
// until the operator explicitly adopts a tested combination.
export function createWorkshop({ s, observations, owner, $, compute, toast, modal, close, render, rerun }) {
  const book = moduleBook(owner);
  const m = {
    recipe: createRecipe(),
    rotation: { ...rotationDefaults },
    thresholds: { ...gates },
    validation: { axis: "", step: 1, reserve: 120 },
    index: 1,
    preview: createModule("momentum"),
    query: "",
    category: "",
    pane: "compose",
  };
  const current = () => (m.index < 0 ? m.preview : m.recipe.items[m.index]);
  const active = () => !s.blind && !s.dirty && s.view === "study" && s.tab === "workshop";
  function clearResults() {
    m.rotating = m.rotationResult = null;
    m.rotation.confirmed = false;
    m.single = m.report = m.pin = m.board = m.training = null;
  }
  function enter(rule) {
    const { request: r, stamp } = s.result;
    const key = stable([stamp.dataId, stamp.runId]);
    const limits = rule || defaults;
    if (m.key === key) {
      if (stable(m.limits) !== stable(limits)) {
        clearResults();
        m.limits = clone(limits);
      }
      return;
    }
    const row =
      s.info.summaries.find((x) => x.code === r.code && scopeKind(x) !== "other") ||
      s.info.summaries.find((x) => scopeKind(x) !== "other");
    m.key = key;
    m.limits = clone(limits);
    m.scope = { code: row?.code || "", start: r.start, end: r.end, confirmed: false };
    if (row && row.code !== r.code) {
      m.scope.start = row.first || row.start;
      m.scope.end = row.last || row.end;
    }
    clearResults();
  }
  function view() {
    if (m.rotating) return rotationView(m, s);
    if (m.training) return validationView(m, s.info);
    if (m.board) return allocationView(m, s.info);
    if (m.report) return combinationReport(m.report, m.pin);
    if (m.single) return singleReport(m.single, m.index >= 0);
    return builder(m, s);
  }
  const refresh = () => filterModules($(".lab-view"), m);
  // Only restore invalid drafts for controls going out of view. The engine
  // and JSON reader always reject invalid values, even in inactive groups.
  const prior = new WeakMap();
  function scoreField(target, key, v) {
    const n = Number(v);
    const valid = key === "weight" ? Number.isInteger(n) && n >= 1 && n <= 1000 : n >= 0.01 && n <= 100;
    if (valid) prior.delete(target);
    else if (!prior.has(target)) prior.set(target, target[key]);
    target[key] = v;
  }
  function resetHiddenScores() {
    const p = m.recipe;
    const restore = (target, key) => {
      if (!prior.has(target)) return;
      target[key] = prior.get(target);
      prior.delete(target);
    };
    for (const [layer, g] of Object.entries(p.groups)) {
      if (g.mode !== "score" || !p.items.some((x) => x.layer === layer)) restore(g, "threshold");
    }
    for (const x of [...p.items, m.preview]) {
      if (p.groups[x.layer].mode !== "score") restore(x, "weight");
    }
  }
  function show(pane = m.pane, move = false) {
    resetHiddenScores();
    const scroll = $(".ms-scroll")?.scrollTop || 0;
    m.pane = pane;
    m.single = m.report = m.training = null;
    render(move);
    $(".ms-scroll").scrollTop = scroll;
    if (!move && $(".ms-switch").offsetHeight) $(".ms-switch").scrollIntoView({ block: "nearest" });
  }
  function replace(recipe, undo = false) {
    m.undo = undo ? null : m.recipe;
    m.recipe = recipe;
    m.index = recipe.items.length ? 0 : -1;
    m.preview = createModule("momentum");
    close();
    show(m.index < 0 ? "dir" : "compose", true);
    toast(undo ? "已恢复替换前的草稿" : "已载入工坊，可继续调整");
  }
  function preview(value) {
    close();
    m.preview = value;
    m.index = -1;
    show("inspector");
  }
  function edit(node, changed) {
    if (!active() || m.single || m.report) return;
    const [, field, key] = node.dataset.input.split("~");
    const click = node.type === "checkbox" || node.tagName === "SELECT";
    // Replacing a focused number input can fire a final change event from
    // the outgoing node. Consume each control through just one event.
    if (click !== changed) return;
    const v = node.type === "checkbox" ? node.checked : node.value;
    const p = m.recipe,
      item = current();
    if (field === "rotation" && own(m.rotation, key)) {
      m.rotation[key] = v;
      if (key === "mode") render();
      return;
    }
    if (field === "validate" && own(m.validation, key)) {
      m.validation[key] = v;
      return;
    }
    if (field === "gate" && m.board && own(gates, key)) {
      m.thresholds[key] = v;
      $("[data-board-status]").textContent = "门槛已改，当前结果仍为上次计算。请重算后带入。";
      return;
    }
    if (field === "query") {
      m.query = v;
      refresh();
      return;
    }
    if (field === "code") {
      const row = s.info.summaries.find((r) => r.code === v && scopeKind(r) !== "other");
      check(row, "标的超出工坊范围");
      clearResults();
      m.scope = { ...m.scope, code: v, confirmed: false };
      if (m.scope.end < (row.first || row.start) || m.scope.start > (row.last || row.end)) {
        m.scope.start = row.first || row.start;
        m.scope.end = row.last || row.end;
      }
      return show();
    }
    if (["start", "end", "confirmed"].includes(field)) {
      if (m.scope[field] !== v) {
        clearResults();
        m.scope[field] = v;
        const pin = $('[data-act="mod-unpin"]');
        if (pin) {
          $(".ms-sample .lab-sub").textContent = "样本已更改，对照已清除。";
          pin.remove();
        }
      }
      return;
    }
    if (["name", "interval", "hold", "cooldown"].includes(field)) p[field] = v;
    else if (field === "enabled" && p.items[key]) p.items[key].enabled = v;
    else if (field === "threshold" && own(p.groups, key)) scoreField(p.groups[key], field, v);
    else if (field === "mode" && own(p.groups, key)) p.groups[key].mode = v;
    else if (field === "param" && own(item.params, key)) item.params[key] = v;
    else if (field === "weight") scoreField(item, field, v);
    else if (["op", "right", "layer", "days"].includes(field)) {
      item[field] = v;
      if (field === "op" && ["up", "down"].includes(v)) item.days = 1;
    } else return;
    if (click) return show();
    if (["param", "right", "days", "weight"].includes(field)) {
      $(".ms-formula").innerHTML = formulaNote(item);
      if (m.index >= 0) {
        const target = $('[data-act="mod-locate"][data-arg="' + m.index + '"]');
        const replacement = document.createElement("div");
        replacement.innerHTML = groupRows(m);
        const row = replacement.querySelector('[data-act="mod-locate"][data-arg="' + m.index + '"]');
        if (target && row) target.textContent = row.textContent;
      }
    }
  }

  function library() {
    modal("本机指标与组合", libraryPane(book), "modules");
  }
  function restore({ kind, value }) {
    if (kind === "item") return preview(value);
    replace(value);
  }
  async function action(act, arg) {
    check(active(), "请返回指标工坊");
    const p = m.recipe;
    switch (act) {
      case "rotate":
      case "sync": {
        m.rotating = true;
        m.notice = "";
        if (observations && (act === "sync" || m.origin !== "本机文件")) {
          try {
            m.observations = marketHistory(await observations());
            m.origin = "主站自动更新";
          } catch {
            m.notice = "本次同步未成功。只可使用已载入的快照或 ETF 行情模式。";
          }
        }
        if (active()) render(act === "rotate");
        return;
      }
      case "save-market":
        return download("ETF-market.json", m.observations);
      case "read-market": {
        const data = marketHistory(await readJSON($("[data-market-file]").files[0], 20));
        if (!active()) return;
        m.observations = data;
        m.notice = "";
        m.origin = "本机文件";
        return render();
      }
      case "rotate-close":
        m.rotating = false;
        m.rotationResult = null;
        return show(m.pane, true);
      case "rotate-edit":
        m.rotationResult = null;
        return render(true);
      case "rotate-run": {
        check(m.rotation.mode === "pool" || m.observations, "请先同步或导入观测快照");
        const report = await compute("rotate", {
          start: m.scope.start, end: m.scope.end, options: m.rotation, recipe: normalizeRecipe(p),
          history: m.rotation.mode !== "pool" ? m.observations : null,
        });
        if (!active()) return;
        m.rotationResult = report;
        return render(true);
      }
      case "rotate-export":
        return download("ETF-rotation.zip", zip(rotationFiles(m.rotationResult, m.observations, s.info.dataId)), "application/zip");
      case "train": {
        const recipe = normalizeRecipe(p);
        const report = await compute("trainVariants", {
          scope: m.scope,
          recipe,
          limits: m.limits,
          ...m.validation,
          axis: $('[data-input="mod~validate~axis"]').value,
        });
        if (!active()) return;
        m.training = report;
        return render(true);
      }
      case "reveal": {
        const a = m.training;
        check(a, "请先计算训练段");
        const test = await compute("revealValidation", { id: a.id });
        if (!active() || m.training !== a) return;
        a.test = test;
        render();
        $(".ms-board .lab-panel:last-child")?.scrollIntoView({ block: "nearest" });
        return;
      }
      case "validation-csv":
        check(m.training, "请先计算训练段");
        return download(m.training.code + "-validation.csv", validationCSV(m, s.info), "text/csv;charset=utf-8");
      case "board": {
        const report = await compute("allocation", {
          start: m.scope.start,
          end: m.scope.end,
          thresholds: m.thresholds,
        });
        if (!active()) return;
        m.board = report;
        m.thresholds = { ...report.thresholds };
        m.sector = 0;
        return render(true);
      }
      case "periods":
        check(m.board && stable(m.board.thresholds) === stable(m.thresholds), "请先重算配置");
        return download("regimes-" + m.board.date + ".csv", periodsCSV(m.board, s.info), "text/csv;charset=utf-8");
      case "board-back":
        m.thresholds = { ...m.board.thresholds };
        m.board = null;
        return show(m.pane, true);
      case "sector":
        check(m.board?.sectors[+arg], "行业已变化，请重算配置");
        m.sector = +arg;
        render();
        $(".ms-board .lab-panel:last-child")?.scrollIntoView({ block: "nearest" });
        return;
      case "allocate": {
        const group = m.board?.sectors[m.sector];
        check(group && !group.reason && group.funds.some((f) => f.code === arg), "标的或行业信息不完整");
        check(stable(m.board.thresholds) === stable(m.thresholds), "门槛已修改，请先重算配置");
        const draft = allocationRecipe(m.board.thresholds);
        if (m.scope.code !== arg) {
          m.scope = { ...m.scope, code: arg, confirmed: false };
          clearResults();
        }
        m.board = null;
        return replace(draft);
      }
      case "build":
        return show(m.pane, true);
      case "pane":
        return show(arg);
      case "category":
        m.category = arg;
        m.query = "";
        show("dir");
        $(".ms-scroll").scrollTop = 0;
        return;
      case "select":
        return preview(createModule(arg));
      case "locate":
        check(p.items[+arg], "未找到该指标");
        m.index = +arg;
        return show("inspector", !!m.report);
      case "add":
      case "copy": {
        check(p.items.length < 12, "组合已达 12 项，请先移除不需要的条件");
        const item = moduleFile("item", current()).value;
        p.items.push(item);
        m.index = p.items.length - 1;
        show(act === "add" ? "compose" : "inspector", !!m.single);
        toast(act === "add" ? "已加入组合，编辑参数会同步生效" : "已复制，请调整窗口或阈值，避免重复条件");
        return;
      }
      case "remove": {
        const i = +arg;
        check(p.items[i], "指标已移除");
        if (m.index === i) {
          m.preview = p.items[i];
          m.index = -1;
        } else if (m.index > i) m.index--;
        p.items.splice(i, 1);
        return show("compose");
      }
      case "references":
        return modal("ETF 策略参考库", referenceList(m.thresholds, s.info), "modules");
      case "reference": {
        const [key, extra] = arg.split("~");
        return replace(referenceRecipe(key, extra === "overlay" ? m.thresholds : null));
      }
      case "presets":
        return modal("选择研究起点", templateList(), "modules");
      case "preset":
        return replace(createRecipe(arg));
      case "clear":
        return replace(createRecipe("blank"));
      case "undo":
        if (m.undo) return replace(m.undo, true);
        return;
      case "save":
      case "download": {
        const val = arg === "item" ? current() : p;
        if (act === "save") {
          book.save(arg, val);
          return toast(arg === "item" ? "已保存单个指标及条件" : "组合已保存到本机库");
        }
        const file = moduleFile(arg, val);
        return download("ETF-" + arg + "-" + file.id + ".json", file);
      }
      case "library":
        return library();
      case "load": {
        const [kind, id] = arg.split("~");
        const row = book.list(kind).find((x) => x.id === id);
        check(row, "未找到本机记录，请重新打开");
        return restore({ kind, value: row.value });
      }
      case "delete": {
        const [kind, id] = arg.split("~");
        if (window.confirm("从本机库移除此记录？当前草稿不变。")) {
          book.remove(kind, id);
          library();
        }
        return;
      }
      case "read": {
        const data = readModuleFile(await readJSON($("[data-module-file]").files[0], 0.25));
        if (active() && $("dialog")?.open) restore(data);
        return;
      }
      case "single": {
        const r = await compute("testIndicator", { scope: m.scope, item: current(), interval: p.interval });
        m.single = r;
        m.report = null;
        return render(true);
      }
      case "trial": {
        const recipe = normalizeRecipe(p);
        const report = await compute("testCombination", { scope: m.scope, recipe, limits: m.limits });
        m.report = { ...report, recipe, id: moduleFile("recipe", recipe).id.slice(0, 8) };
        m.single = null;
        return render(true);
      }
      case "pin":
        check(m.report, "请先运行组合回测");
        m.pin = m.report;
        show("compose", true);
        return toast("对照已固定。调整或载入另一组合后，再次运行即可比较。");
      case "unpin":
        m.pin = null;
        return render();
      case "review-starts": {
        const report = m.report;
        check(report, "请先运行组合回测");
        const rows = await compute("reviewStarts", { scope: m.scope, recipe: report.recipe, limits: report.rule });
        if (!active() || m.report !== report) return;
        check(
          stable(rows[0].base) === stable(report.base) && stable(rows[0].filtered) === stable(report.filtered),
          "原起点与本次回测不一致，请重新运行",
        );
        report.starts = rows;
        render();
        $(".ms-review-starts")?.scrollIntoView({ block: "nearest" });
        return;
      }
      case "review-export": {
        const r = m.report;
        check(r?.starts, "请先检验复核起点");
        return download(r.code + "-reviews-" + r.to + ".csv", reviewCSV(r, s.info), "text/csv;charset=utf-8");
      }
      case "starts": {
        const r = m.single;
        check(r, "请先完成单项检验");
        return download(
          r.code + "-starts-" + r.to + ".csv",
          startsCSV(r, s.info, condition(r.item)),
          "text/csv;charset=utf-8",
        );
      }
      case "csv": {
        const r = m.single || m.report;
        check(r, "请先完成一次计算");
        const contents = m.single ? singleCSV(r, s.info) : combinationCSV(r, m.pin, s.info);
        return download(
          r.code + "-" + (m.single ? "indicator" : "combination") + "-" + r.to + ".csv",
          contents,
          "text/csv;charset=utf-8",
        );
      }
      case "use":
        check(m.report, "请先运行组合回测");
        return rerun(m.report.request);
    }
  }
  return { enter, view, action, edit, refresh };
}
