import { check, stable } from "./common.js?v=028d5d23d73b";
import { fixedReview } from "./fixed-review.js?v=f49d8227d09a";
import { fromCSV, parseCSV } from "./csv.js?v=d7caccf4bccc";
import { appendDays, verifyAppend } from "./append.js?v=f28340263537";
import { inspectValue } from "./data.js?v=651ec9bc4559";
import { sessions } from "./sessions.js?v=4a0d4bae4d7d";
import { screen, screenDetail, screenNeighbors } from "./screen.js?v=4f8f2f794eea";
import { screenCosts } from "./screen-costs.js?v=83c33943c757";
import { screenYears } from "./screen-years.js?v=534d37041149";
import { portfolio } from "./portfolio.js?v=14cd57faf6bb";
import { saveScreen, extendScreen } from "./forward-screen.js?v=22e3aaf9dc50";
import { savePool, extendPool } from "./forward-pool.js?v=a135885044f0";
import { compareCapital } from "./capital.js?v=31a5413c5d31";
import { compareTiming } from "./timing.js?v=738df89a0206";
import { pairedStudy } from "./paired.js?v=b84f48252d2b";
import { matchedStudy } from "./matched.js?v=df50e960bb1f";
import { ruleTrace } from "./rule-trace.js?v=5aa959a72a02";
import { compareRevisions } from "./vintages.js?v=bb42c808760e";
import { segments } from "./segments.js?v=61da07cefc1f";
import { Laboratory } from "./research.js?v=152631dd5f5d";
import { template } from "./templates.js?v=90141fcd247f";
import { demonstration } from "./demo.js?v=85fa07301786";
import { calibrate, stability, study } from "./analytics.js?v=f22181957f40";
import { verifyReport, packageReport, sourceFiles, ledgerFiles, recipe, readRecipe } from "./archive.js?v=3c6a9eeab8f5";

import { testIndicator, testCombination, reviewStarts } from "./module-study.js?v=ed70a1d93dfe";

// One value per live account. A later walk replaces the earlier scorecard, and
// a fresh account cannot reuse it even if both runs have identical settings.
const latestWalk = new WeakMap();

// A study is isolated to the current tab. A failed preview or backtest never overwrites the active run.
export class Workspace {
  stage(input) {
    this.candidate = null;
    let raw = input;
    if (input.format === "csv") raw = fromCSV(input.files, input.meta);
    else if (input.format === "append") raw = appendDays(this.lab, this.full, input);
    else if (input.format === "factors") {
      check(this.lab, "请先载入日线");
      const rows = parseCSV(input.csv, "factors");
      check(rows.length > 0, "外部指标没有有效数据");
      raw = {
        ...this.lab.data,
        simulated: this.lab.data.simulated || input.simulated === true,
        factors: [...this.lab.data.factors, ...rows],
      };
    } else if (input.format === "example") raw = demonstration();
    const report = raw.format === "lab-report/1" ? raw : null;
    const lab = new Laboratory(report ? report.data : raw);
    const imported = report ? verifyReport(lab, report) : null;
    const change = input.format === "append" ? verifyAppend(this.lab, this.full, lab) : null;
    this.candidate = { lab, imported, base: change ? this.full : null };
    return {
      info: lab.info,
      verified: !!imported,
      ...(change && { change }),
      sample: (change ? lab.data.bars.filter((row) => row.date > change.oldEnd) : lab.data.bars).slice(0, 4),
      notes: imported?.notes?.length ?? 0,
    };
  }
  load(keep, expected) {
    check(this.candidate, "请先预览数据");
    const { lab, imported, base } = this.candidate;
    let result = imported?.result;
    if (base || expected != null) {
      check(base && base === this.full && expected === lab.info.dataId, "方案或预览已变，请重新核对新增交易日");
      result = lab.run({ ...base.request, end: lab.info.to });
    } else if (!result) {
      const req = this.full?.request;
      const code = lab.info.summaries.find((r) => r.code === req?.code)?.code || lab.info.summaries[0].code;
      result = lab.run(keep && req ? { ...req, start: null, end: null, code } : { code, ...template("trend") });
    }
    this.lab = lab;
    this.full = this.result = result;
    this.candidate = null;
    return { info: lab.info, result, notes: imported?.notes ?? [], analysis: imported?.analysis ?? null };
  }
  handle(type, args = {}, progress = () => {}) {
    if (this.full && this.full !== this.result) {
      check(["back", "blind", "vintage", "estimate", "groups"].includes(type), "请先结束盲复盘");
    }
    if (type === "start") {
      this.stage({ format: "example" });
      return this.load(false);
    }
    if (type === "preview") return this.stage(args);
    if (type === "accept") return this.load(!!args.keep, args.extended);
    if (type === "discard") {
      this.candidate = null;
      return true;
    }
    if (type === "example") {
      const lab = new Laboratory(demonstration());
      return sourceFiles(lab.data, lab.info);
    }
    check(this.lab && this.result, "请先导入数据");
    const { lab, result, full } = this;
    switch (type) {
      case "testIndicator":
        return testIndicator(lab, result, args);
      case "reviewStarts":
        return reviewStarts(lab, result, args, progress);
      case "testCombination":
        return testCombination(lab, result, args, progress);
      case "run": {
        const next = lab.run(args);
        this.full = this.result = next;
        return next;
      }
      case "back":
        this.result = full;
        return full;
      case "blind": {
        const idx = full.days.findIndex((d) => d.date === args.date);
        check(idx >= 0, "请选择观察日期");
        this.result = lab.run({ ...full.request, end: args.date });
        return this.result;
      }
      case "vintage": {
        check(
          result.days.some((d) => d.date === args.date),
          "请在本次回测的交易日内查阅",
        );
        return inspectValue(lab.data, result.code, args.date, result.request.settings.clock);
      }
      case "estimate":
        return calibrate(result, args);
      case "segments":
        return segments(lab, result, args);
      case "window": {
        const request = lab.request(args.request);
        check(
          request.code === result.code &&
            request.settings.clock === result.request.settings.clock &&
            request.start >= result.from &&
            request.end <= result.to,
          "请在本次研究的标的、决策时间和日期范围内核对窗口",
        );
        const replay = lab.run(request);
        const audit = lab.windowAnalysis(replay, args.from, args.continuous);
        // A window replay has its own run ID. Never attach the main journal to it.
        return args.report ? packageReport(lab, replay, [], audit) : { result: replay, ...audit };
      }
      case "groups":
        return stability(result, args);
      case "events":
        return study(result.days, args);
      case "closingScreen":
      case "screen":
        return screen(lab, result, args, progress, type === "closingScreen");
      case "portfolio":
        return portfolio(lab, result, args, progress);
      case "savePool":
        return savePool(lab, result, args, progress);
      case "extendPool":
        return extendPool(lab, result, args, progress);
      case "closingDetail":
      case "screenDetail":
        return screenDetail(lab, result, args, type === "closingDetail");
      case "screenNeighbors":
        return screenNeighbors(lab, result, args, progress);
      case "screenCosts":
        return screenCosts(lab, result, args, progress);
      case "screenYears":
        return screenYears(lab, result, args);
      case "saveScreen":
        return saveScreen(lab, result, args);
      case "extendScreen":
        return extendScreen(lab, result, args);
      case "scan": {
        const codes = lab.info.summaries.map((r) => r.code);
        const all = lab.experiment(result.request, { kind: "universe", codes }, progress);
        return all.results.map((r) => {
          if (r.skipped) return { code: r.title, skipped: r.skipped };
          return {
            code: r.request.code,
            start: r.request.start,
            end: r.request.end,
            decision: r.decision,
            reason: r.reason,
            request: r.request,
            qualified: r.qualified,
            stats: r.stats,
          };
        });
      }
      case "matched":
        return matchedStudy(lab, result, args);
      case "paired":
        return pairedStudy(lab, result, args);
      case "ruleTrace":
        return ruleTrace(lab, result, args);
      case "sessions":
        return sessions(result, lab.data);
      case "capital":
        return compareCapital(lab, result, args.values, progress);
      case "timing":
        return compareTiming(lab, result, args.clock);
      case "revisions":
        return compareRevisions(lab, result, args);
      case "experiment":
        return lab.experiment(result.request, args, progress);
      case "walk-fixed":
        check(
          latestWalk.has(result) && latestWalk.get(result) === stable(args.walk),
          "前推结果与本轮计算不符，请重新执行前推",
        );
        return fixedReview(lab, result, args);
      case "walk": {
        const walk = lab.walk(result.request, args, progress);
        latestWalk.set(result, stable(walk));
        return walk;
      }
      case "freeze":
        return lab.freeze({ ...result.request, end: args.date || result.to });
      case "extend": {
        check(full === result, "请先结束盲复盘");
        const response = lab.extend(args.file, args.through);
        this.result = this.full = response.result;
        return response;
      }
      case "validateRecipe":
        return lab.request(readRecipe(args));
      case "recipe":
        return recipe(result);
      case "snapshot":
        return lab.data;
      case "manifest":
        return lab.info;
      case "report":
        return packageReport(lab, result, args.notes || [], args.analysis);
      case "sources":
        return sourceFiles(lab.data, lab.info);
      case "tables":
        return ledgerFiles(result, args.notes || []);
      default:
        check(false, "未知研究操作");
    }
  }
}
