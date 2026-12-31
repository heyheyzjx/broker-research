import test from "node:test";
import assert from "node:assert/strict";
import { plan, readAssets } from "./asset-links.mjs";

const prefix = "assets/signal-lab/";
const matching = prefix + "engine/matching.js";
const worker = prefix + "worker.js";
const app = prefix + "ui/app.js";

test("投研主站、工作线程和离线版的同一个模块只使用一份内容版本", () => {
  const changes = plan(readAssets());
  assert.deepEqual([...changes.keys()], [], "请运行 node frontend/tests/signal-lab/asset-links.mjs --write");
});

test("底层算法变化沿所有依赖传到入口，重复更新无改动，换行风格不影响结果", () => {
  const files = readAssets();
  files.set(matching, files.get(matching) + "\n// simulated change\n");
  const changes = plan(files);
  for (const path of [worker, app, "signals.html", prefix + "ui/offline.js"]) assert.ok(changes.has(path), path);
  assert.ok(!changes.has(prefix + "lab.css"));
  const updated = new Map([...files, ...changes]);
  assert.equal(plan(updated).size, 0);
  const other = new Map([...updated].map(([path, src]) => [path, src.replace(/\r?\n/g, "\r\n")]));
  assert.equal(plan(other).size, 0);
});

test("未引用文件、丢失的依赖、环路或不能检查的动态导入不允许半更新", () => {
  const files = readAssets();
  const broken = (path, text) => plan(new Map([...files, [path, text]]));
  assert.throws(() => broken(prefix + "ui/unused.js", ""), /未被页面/);
  assert.throws(() => broken(app, 'import { x } from "./missing.js";'), /未知资源/);
  assert.throws(() => broken(app, 'import { x } from "../worker.js";\nimport("./app.js")'), /循环依赖/);
  for (const statement of [
    "const x = import(variable);",
    'export * from "./missing.js";',
    'import"./missing.js";',
    'export{x}from"./missing.js";',
  ]) assert.throws(() => broken(worker, statement), /未识别/);
  assert.throws(() => broken("signals.html", ""), /入口/);
  files.delete(matching);
  assert.throws(() => plan(files), /未知资源/);
});
