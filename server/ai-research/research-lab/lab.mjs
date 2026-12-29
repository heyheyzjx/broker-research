// Node 22.18+ or 24. Use the same engine as the browser worker. Never fetch quotes or update the input.
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import assert from "node:assert/strict";
import { check, ENGINE } from "../frontend/assets/signal-lab/engine/common.js";
import { Laboratory } from "../frontend/assets/signal-lab/engine/research.js";
import { study, calibrate, stability } from "../frontend/assets/signal-lab/engine/analytics.js";
import { segments } from "../frontend/assets/signal-lab/engine/segments.js";
import { demonstration } from "../frontend/assets/signal-lab/engine/demo.js";
import { fromCSV, columns } from "../frontend/assets/signal-lab/engine/csv.js";
import { template, templateNames } from "../frontend/assets/signal-lab/engine/templates.js";
import {
  recipe,
  readRecipe,
  packageReport,
  sourceFiles,
  ledgerFiles,
  verifyReport,
} from "../frontend/assets/signal-lab/engine/archive.js";

const help = `投研实验室 · ${ENGINE}
  node lab.mjs demo <新目录>
  node lab.mjs csv <五表目录> <新目录> --raw --source 名称 [--simulated] [--code 代码]
  node lab.mjs run <快照.json> <新目录> [--rule 方案.json | --template 模板名] [--code 代码] [--start 日期] [--end 日期]
  node lab.mjs verify <研究包.json> [--step N]
  node lab.mjs freeze <研究包.json> <截止日> <新文件.json>
  node lab.mjs extend <新快照.json> <冻结文件.json> <新目录> [--end 日期]
模板名 ${Object.keys(templateNames).join(" / ")}
日期使用 YYYY-MM-DD。verify 默认完整复算，指定 --step 时按间隔追加历史截断复算，1 为逐日核对。
输出必须指向新文件或新目录，避免覆盖旧研究。`;
function read(path, max = 120) {
  check(statSync(path).isFile() && statSync(path).size <= max * 1024 * 1024, "文件过大或不是常规文件");
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  check(!text.includes("�"), "需要 UTF-8 文本");
  return text;
}
function file(path) {
  try {
    return JSON.parse(read(path));
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error("无效的 JSON 文件");
    throw e;
  }
}
function out(path, value) {
  const str = typeof value === "string" ? value : JSON.stringify(value);
  writeFileSync(path, str, { flag: "wx", mode: 0o600 });
}
function writeDir(path, items) {
  mkdirSync(path, { mode: 0o700 });
  for (const [name, body] of Object.entries(items)) {
    check(!/[\/\\]/.test(name) && !name.startsWith("."), "输出文件名无效");
    out(join(path, name), body);
  }
}
export function exportRun(lab, r) {
  const metric = r.request.policy.indicators[0]?.name || "close",
    bounds = [];
  const files = {
    "report.json": packageReport(lab, r),
    ...ledgerFiles(r),
    "years.json": segments(lab, r, { mode: "year" }),
    "quarters.json": segments(lab, r, { mode: "quarter" }),
    "events.json": study(r.days, { metric }),
    "forecast.json": calibrate(r, { metric, bounds, min: 8 }),
    "stability.json": stability(r, { metric, bounds, trim: 1 }),
  };
  return files;
}
const overview = (r) => ({
  engine: ENGINE,
  simulated: r.stamp.simulated,
  run: r.stamp.runId,
  observations: r.days.length,
  from: r.from,
  to: r.to,
  filled: r.stats.filled,
  closed: r.stats.n,
  pending: r.stats.pending,
  stale: r.stats.stale,
});
export function replayChecks(lab, result, step = 0) {
  let checked = 0;
  const cfg = { metric: "close", bounds: [], min: 1 };
  const labels = calibrate(result, cfg);
  for (const e of labels.events) {
    const n = result.trades.filter((t) => t.exit <= e.signal);
    check(
      n.length === e.baseN && n.length === e.n && n.filter((t) => t.pnl > 0).length === e.wins,
      "预测样本时间不一致",
      e.signal,
    );
  }
  if (step) {
    check(Number.isInteger(step) && step >= 1, "复算间隔必须为正整数");
    for (let i = 0; i < result.days.length; i++) {
      if (i % step && i !== result.days.length - 1) continue;
      const day = result.days[i],
        short = lab.run({ ...result.request, end: day.date });
      try {
        assert.deepEqual(short.days.at(-1), day);
        assert.deepEqual(short.benchmark.days.at(-1), result.benchmark.days[i]);
        assert.deepEqual(
          short.trades,
          result.trades.filter((t) => t.exit <= day.date),
        );
        assert.deepEqual(
          short.events,
          result.events.filter((e) => e.date <= day.date),
        );
        assert.deepEqual(calibrate(short, cfg), calibrate(result, { ...cfg, asOf: day.date }));
      } catch {
        throw new Error(day.date + " · 截断历史与全段回放不一致");
      }
      checked++;
    }
  }
  return { checked, forecasts: labels.events.length };
}
function main() {
  const str = { type: "string" },
    flag = { type: "boolean" };
  const {
    positionals: [action, ...args],
    values: v,
  } = parseArgs({
    allowPositionals: true,
    options: {
      help: flag,
      raw: flag,
      simulated: flag,
      template: str,
      rule: str,
      source: str,
      code: str,
      start: str,
      end: str,
      step: str,
    },
  });
  if (!action || v.help) {
    console.log(help);
    return;
  }
  const specs = {
    demo: [1],
    csv: [2, "raw", "source", "code", "simulated"],
    run: [2, "rule", "template", "code", "start", "end"],
    verify: [1, "step"],
    freeze: [3],
    extend: [3, "end"],
  };
  check(
    Object.hasOwn(specs, action) &&
      args.length === specs[action][0] &&
      Object.keys(v).every((k) => specs[action].includes(k)),
    "命令或参数无效，请查看 --help",
  );
  if (action === "verify" || action === "freeze") {
    const packet = file(args[0]),
      lab = new Laboratory(packet.data);
    const { result } = verifyReport(lab, packet);
    if (action === "freeze") {
      const end = args[1];
      check(result.from <= end && end <= result.to, "冻结日必须在研究期内");
      const shot = lab.freeze({ ...result.request, end });
      out(args[2], shot);
      return { frozen: shot.id, cutoff: shot.cutoff };
    }
    const step = v.step == null ? 0 : Number(v.step);
    check(v.step == null || (Number.isInteger(step) && step >= 1), "复算间隔必须为正整数");
    return { verified: true, ...overview(result), ...replayChecks(lab, result, step) };
  }
  if (action === "csv") {
    check(v.raw === true && v.source?.trim(), "仅接受未复权日线，请明确 --raw 及 --source");
    const tables = {};
    for (const key of Object.keys(columns)) {
      const path = join(args[0], key + ".csv");
      if (existsSync(path)) tables[key] = read(path, 32);
    }
    check(tables.bars, "日线 bars.csv 缺失");
    const lab = new Laboratory(
      fromCSV(tables, { unadjusted: true, simulated: v.simulated, source: v.source, code: v.code }),
    );
    writeDir(args[1], sourceFiles(lab.data, lab.info));
    return {
      snapshot: lab.info.dataId,
      sessions: lab.info.days,
      simulated: lab.info.simulated,
      warnings: lab.info.warnings.length,
    };
  }
  const lab = new Laboratory(action === "demo" ? demonstration() : file(args[0]));
  if (action === "extend") {
    const { result, stats } = lab.extend(file(args[1]), v.end);
    writeDir(args[2], { ...exportRun(lab, result), "extension.json": stats });
    return { continued: stats.id, ...overview(result) };
  }
  check(!v.rule || !v.template, "模板和规则文件只能选用一种");
  const code = v.code || lab.data.instruments[0].code;
  if (!v.code && !v.rule && action === "run") check(lab.data.instruments.length === 1, "多标的快照请指定 --code");
  const req = v.rule ? readRecipe(file(v.rule)) : { code, ...template(v.template || "trend") };
  for (const k of ["code", "start", "end"]) if (v[k]) req[k] = v[k];
  const result = lab.run(req);
  const files = exportRun(lab, result);
  if (action === "demo") {
    Object.assign(files, sourceFiles(lab.data, lab.info));
    for (const k of Object.keys(templateNames))
      files[k + ".json"] = recipe({ request: lab.request({ code, ...template(k) }) });
  }
  writeDir(action === "demo" ? args[0] : args[1], files);
  return overview(result);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const res = main();
    if (res) console.log(JSON.stringify(res));
  } catch (e) {
    process.exitCode = 1;
    console.error(e.code === "EEXIST" ? "输出已存在，未覆盖已有研究。" : e.message);
  }
}
