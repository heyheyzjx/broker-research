import test from "node:test";
import assert from "node:assert/strict";
import { createModule, createRecipe, normalizeRecipe } from "../../assets/signal-lab/engine/modules.js";
import { moduleBook, moduleFile, readModuleFile } from "../../assets/signal-lab/ui/module-book.js";

function storage(t, options = {}) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const map = new Map();
  const api = {
    getItem: (key) => map.get(key) ?? null,
    setItem(key, value) {
      if (options.full) throw Error("quota");
      map.set(key, value);
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      if (options.denied) throw Error("blocked");
      return api;
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  return map;
}

function deviation(window = 120) {
  const item = createModule("deviation");
  item.params.window = window;
  return item;
}

test("指标与组合只导出规范化内容，空草稿和单项也能独立恢复", () => {
  for (const style of ["blank", "trend", "score", "pullback"]) {
    const raw = createRecipe(style);
    raw.interval = String(raw.interval);
    const file = moduleFile("recipe", raw);
    const expected = normalizeRecipe(raw);
    assert.deepEqual(readModuleFile(JSON.parse(JSON.stringify(file))), { kind: "recipe", value: expected });
    assert.equal(file.id, moduleFile("recipe", expected).id);
  }
  const item = deviation("120");
  const file = moduleFile("item", item);
  item.params.window = 30;
  assert.deepEqual(readModuleFile(file), { kind: "item", value: deviation() });
  assert.match(file.id, /^[0-9a-f]{16}$/);
  assert.equal(file.id, moduleFile("item", deviation()).id);
  assert.notEqual(file.id, moduleFile("item", deviation(30)).id);
});

test("拒绝版本、参数、标识与未知字段异常，表单能归一化不代表文件可以被改写", () => {
  const file = moduleFile("item", deviation());
  for (const change of [
    { format: "future" },
    { engine: "unknown" },
    { id: "x" },
    { kind: "constructor" },
    { kind: "recipe" },
    { account: 42 },
    { value: deviation(20) },
    { value: deviation("120") },
    { value: null },
    { value: { ...file.value, params: { window: 120, hidden: 1 } } },
    JSON.parse('{"__proto__":{"injected":true}}'),
  ])
    assert.throws(() => readModuleFile({ ...file, ...change }));
  for (const bad of [null, [], {}, ""]) assert.throws(() => readModuleFile(bad));
  assert.throws(() => moduleFile("unknown", deviation()));
  assert.throws(() => moduleFile("item", deviation(Infinity)));
  assert.throws(() => moduleFile("item", { ...deviation(), code: "x" }));
  assert.throws(() => moduleFile("recipe", { ...createRecipe("blank"), notes: [] }));
});

test("同名不同参数保留，重存置顶，页面间按最新内容增删，账号与离线模式隔离", (t) => {
  storage(t);
  const a = moduleBook("admin-1"),
    tab = moduleBook("admin-1"),
    b = moduleBook("admin-2");
  const first = a.save("item", deviation());
  const other = tab.save("item", deviation(40));
  assert.deepEqual(
    a.list("item").map((row) => row.id),
    [other, first],
  );
  assert.equal(a.save("item", deviation("120")), first);
  assert.deepEqual(
    tab.list("item").map((row) => row.id),
    [first, other],
  );
  tab.list("item")[0].value.params.window = 55;
  assert.deepEqual(a.list("item")[0].value, deviation());
  assert.deepEqual(b.list("item"), []);
  assert.deepEqual(moduleBook("offline").list("item"), []);
  assert.throws(() => b.remove("item", first));
  b.save("item", deviation());
  tab.remove("item", first);
  assert.deepEqual(a.list("item"), [{ id: other, value: deviation(40) }]);
  assert.deepEqual(b.list("item"), [{ id: first, value: deviation() }]);
  assert.throws(() => a.remove("item", first));
  assert.throws(() => a.list("plans"));
});

test("每类最多三十条，满额仍可重存，不能静默挤掉旧条目", (t) => {
  storage(t);
  const a = moduleBook("offline");
  const make = (n) => ({ ...createRecipe("blank"), name: "同名策略", items: [deviation(n)] });
  for (let n = 2; n < 32; n++) {
    a.save("item", deviation(n));
    a.save("recipe", make(n));
  }
  assert.throws(() => a.save("recipe", make(50)), /30/);
  assert.throws(() => a.save("item", deviation(50)), /30/);
  a.save("recipe", make(2));
  assert.equal(a.list("recipe")[0].value.items[0].params.window, 2);
  assert.equal(a.list("recipe").length, 30);
  assert.equal(a.list("item").length, 30);
});

test("损坏或被截断的本机数据不能被当成空记录覆盖", (t) => {
  const map = storage(t);
  const a = moduleBook("admin-1");
  const id = a.save("item", deviation());
  const [[key, original]] = map;
  for (const bad of ["", "{", "null", "[]", original.replace("120", "121"), original.replace(id, "x")]) {
    map.set(key, bad);
    assert.throws(() => a.list("item"));
    assert.throws(() => a.save("item", deviation(20)));
    assert.throws(() => a.remove("item", id));
    assert.equal(map.get(key), bad);
  }
  assert.deepEqual(a.list("recipe"), []);
});

test("存储受限时仅本机保存受影响，导出与恢复仍可用", (t) => {
  const flags = { denied: true };
  storage(t, flags);
  const book = moduleBook("offline");
  assert.throws(() => book.list("item"), /本机/);
  assert.throws(() => book.save("item", deviation()), /本机/);
  const { value } = readModuleFile(moduleFile("item", deviation()));
  assert.deepEqual(value, deviation());
  flags.denied = false;
  book.save("item", value);
  flags.full = true;
  assert.throws(() => book.save("item", deviation(20)), /空间/);
  assert.deepEqual(
    book.list("item").map((r) => r.value),
    [value],
  );
});

test("不能把另一账号的整份存储认作自己的记录，删除时保留并发修改", (t) => {
  const map = storage(t);
  const a = moduleBook("admin-1"),
    b = moduleBook("admin-2");
  const id = a.save("item", deviation());
  b.save("item", deviation(40));
  const [[key, original], [, other]] = map;
  map.set(key, other);
  assert.throws(() => a.list("item"));
  map.set(key, original);
  a.save("item", deviation(30));
  const updated = map.get(key);
  let calls = 0;
  globalThis.localStorage.getItem = () => {
    if (++calls === 2) map.set(key, updated);
    return map.get(key);
  };
  map.set(key, original);
  assert.throws(() => a.remove("item", id), /已变化/);
  assert.equal(map.get(key), updated);
});
