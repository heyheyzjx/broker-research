import test from "node:test";
import assert from "node:assert/strict";
import { make, quote, code } from "./fixture.mjs";
import { defaults } from "../../assets/signal-lab/engine/allocation.js";
import { factors } from "../../assets/signal-lab/engine/allocation-factors.js";
import { compileRecipe } from "../../assets/signal-lab/engine/modules.js";
import { references, referenceRecipe } from "../../assets/signal-lab/engine/reference-strategies.js";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { moduleFile, readModuleFile } from "../../assets/signal-lab/ui/module-book.js";

test("七种基础与配置版策略均可独立编辑、校验文件并还原组合", () => {
  const ids = new Set();
  const names = Object.values(factors).map((x) => x.name);
  for (const [key, spec] of Object.entries(references)) {
    const base = referenceRecipe(key);
    const config = referenceRecipe(key, { ...defaults, pmi: 51 });
    assert.equal(base.name, spec.name);
    assert.equal(config.items[0].right, 51);
    assert.deepEqual(config.items.slice(7), base.items);
    assert.deepEqual(config.groups.entry, base.groups.entry);
    assert.deepEqual(compileRecipe(base).timing, compileRecipe(config, names).timing);
    for (const recipe of [base, config]) {
      assert.ok(recipe.items.length <= 12);
      const file = moduleFile("recipe", recipe);
      assert.deepEqual(readModuleFile(JSON.parse(JSON.stringify(file))).value, recipe);
      ids.add(file.id);
    }
    base.items[0].right = 99;
    assert.notEqual(referenceRecipe(key).items[0].right, 99);
  }
  assert.equal(ids.size, 14);
  for (const invalid of ["__proto__", "toString", ["vote"]]) assert.throws(() => referenceRecipe(invalid));
});

function signals(key, data) {
  const { policy, timing } = compileRecipe(referenceRecipe(key));
  return new Laboratory(data).run({ code, policy, settings: timing }).days;
}
test("通道参照此前收盘，触及前低不算跌破", () => {
  const d = make(80);
  quote(d, 55, 10.4);
  quote(d, 57, 9.5);
  const days = signals("channel", d);
  assert.equal(days[54].checks.entry.pass, null);
  assert.equal(days[55].checks.entry.pass, true);
  assert.equal(days[56].checks.exit.pass, false);
  assert.equal(days[57].checks.exit.pass, true);
});
test("短周期动量为负仍可获得两票，均线退出独立判断", () => {
  const d = make(260);
  quote(d, 252 - 63, 11);
  quote(d, 252, 10.5);
  const { entry, exit } = signals("vote", d)[252].checks;
  assert.equal(entry.pass, true);
  assert.equal(exit.pass, false);
  quote(d, 252 - 126, 11);
  assert.equal(signals("vote", d)[252].checks.entry.pass, false);
});
