import test from "node:test";
import assert from "node:assert/strict";
import { findTools, question, guidePane, focusTool } from "../../assets/signal-lab/ui/questions.js";
import { scenarios, researchModes, reviewModes } from "../../assets/signal-lab/ui/overview.js";

const keys = (text, scope) => findTools(text, scope).map((q) => q.key);

test("问题入口只指向现有工具，两个同名的 sessions 页面有不同归属", () => {
  const targets = {
    study: Object.keys(researchModes),
    backtest: [...Object.keys(scenarios), "sessions", "relative", "rolling"],
    review: [...Object.keys(reviewModes), "outcomes", "holdings"],
    library: ["plans"],
  };
  const all = findTools("");
  assert.equal(all.length, 41);
  assert.equal(new Set(all.map((q) => q.key)).size, all.length);
  for (const q of all) {
    assert.equal(question(q.key), q);
    assert.ok(keys(q.title).includes(q.key), q.title);
    assert.ok(!q.path.includes("undefined"));
    assert.ok(targets[q.view].includes(q.tab));
  }
  for (const [view, tabs] of Object.entries(targets))
    assert.deepEqual(new Set(findTools("", view).map((q) => q.tab)), new Set(tabs));
  assert.match(question("overnight").path, /策略回测.*开盘前后/);
  assert.match(question("sessions").path, /逐日复盘.*逐日记录/);
});

test("常见问句、别名、全角字符、组合词及否定词保持指向", () => {
  for (const text of ["信号为什么没成交", "信号触发了为什么没有成交", "未成交  信号", "停牌", "委托 失败"])
    assert.deepEqual(keys(text), ["unfilled"], text);
  assert.deepEqual(keys("未成交", "review"), ["orders"]);
  assert.deepEqual(keys("多次触发是否重复"), ["episodes"]);
  assert.deepEqual(keys("回撤多久能恢复"), ["ratio", "account"]);
  assert.deepEqual(keys("盈利排序"), ["order"]);
  assert.deepEqual(keys("ＡｕＣ"), ["order"]);
  assert.deepEqual(keys("bRiEr"), ["forecast"]);
  assert.deepEqual(keys("同一天 窗口"), ["impact"]);
  assert.deepEqual(keys("未成交", "backtest"), []);
  assert.deepEqual(keys("不相干的问题"), []);
  assert.deepEqual(keys("<IMG src=x onerror=1>"), []);
  for (const key of ["run", "__proto__", "constructor", "save", "export", "0", "https://example.invalid"]) {
    assert.equal(question(key), undefined);
    assert.deepEqual(keys("", key), []);
  }
  assert.ok(guidePane(true).includes("上次回测"));
});

test("同页切换子视图不串用状态，原始规则和草稿保持原样", () => {
  const draft = { settings: { hold: 5 } };
  const s = { draft, dirty: true, sensitivity: { kind: "cost" }, outcomes: { horizon: 12, mode: "blind" } };
  const go = (key) => {
    const { view, tab } = question(key);
    Object.assign(s, { view, tab });
    focusTool(s, key);
    assert.equal(s.draft, draft);
    assert.equal(s.dirty, true);
  };
  for (const key of ["episodes", "impact", "runs", "balance", "episodes", "cohorts"]) {
    go(key);
    assert.equal(!!s.balance, key === "balance");
    assert.equal(!!s.runs, key === "episodes" || key === "runs");
    assert.equal(!!s.runs?.episodes, key === "episodes");
    assert.equal(!!s.impact, key === "impact");
  }
  for (const key of ["touch", "unfilled", "events"]) {
    go(key);
    assert.equal(s.eventExec, key === "unfilled");
    assert.equal(s.eventTouch, key === "touch");
  }
  s.experiment = { kind: "cost" };
  go("cost");
  assert.equal(s.experiment.kind, "cost");
  go("capital");
  assert.equal(s.sensitivity.kind, "capital");
  assert.equal(s.experiment, null);
  for (const key of ["ratio", "account"]) {
    go(key);
    assert.equal(s.riskMode, key);
  }
  go("vs");
  assert.deepEqual(s.outcomes, { view: "compare", horizon: 12, mode: "blind" });
  go("disagreement");
  assert.equal(s.outcomes.view, "disagreement");
  assert.deepEqual(draft, { settings: { hold: 5 } });
});
