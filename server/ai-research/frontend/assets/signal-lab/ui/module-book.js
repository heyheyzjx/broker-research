import { ENGINE, check, choice, fields, idFor, list, stable } from "../engine/common.js?v=028d5d23d73b";
import { createRecipe, describeModule, normalizeRecipe } from "../engine/modules.js?v=10331977ad57";

const format = "lab-module/1";
const limit = 30;
const checkKind = (kind) => choice(kind, ["recipe", "item"], "保存类型");

// A file contains only a module or its composition. Pin the meaning of each
// formula and its warmup without accepting executable expressions from a file.
export function moduleFile(kind, raw) {
  checkKind(kind);
  const plan = normalizeRecipe(kind === "recipe" ? raw : { ...createRecipe("blank"), items: [raw] });
  const body = { format, engine: ENGINE, kind, value: kind === "recipe" ? plan : plan.items[0] };
  const definitions = plan.items.map((item) => {
    const { formula, warmup } = describeModule(item);
    return [formula, warmup];
  });
  return { ...body, id: idFor({ body, definitions }) };
}

export function readModuleFile(parsed) {
  fields(parsed, ["format", "engine", "kind", "value", "id"], "指标文件");
  check(parsed.format === format && parsed.engine === ENGINE, "无法识别指标文件版本");
  const { kind, value, id } = moduleFile(parsed.kind, parsed.value);
  check(parsed.id === id && stable(parsed.value) === stable(value), "指标内容或公式定义已变化，请核对原文件");
  return { kind, value };
}

export function moduleBook(owner) {
  function open(kind) {
    checkKind(kind);
    check(typeof owner === "string" && owner.length && owner.trim() === owner, "请先确认本机账号");
    const key = "lab1." + owner + ".modules." + kind;
    const stamp = (files) => idFor({ owner, kind, ids: files.map((f) => f.id) });
    let store, previous;
    try {
      store = globalThis.localStorage;
      previous = store.getItem(key);
    } catch {
      throw new Error("无法读取本机指标库，仍可编辑和下载文件。");
    }
    let files = [];
    // Never fall back to an empty book when a record fails validation.
    if (previous !== null) {
      try {
        const data = fields(JSON.parse(previous), ["files", "stamp"], "本机指标库");
        files = list(data.files, limit, "本机指标库");
        for (const file of files) check(readModuleFile(file).kind === kind, "保存类型错误");
        check(new Set(files.map((f) => f.id)).size === files.length && data.stamp === stamp(files), "记录不一致");
      } catch {
        throw new Error("本机指标库损坏或版本不符，已保留原记录。可先下载当前内容。");
      }
    }
    function write(next) {
      check(next.length <= limit, "本机每类最多保存 30 条，请先导出并移除旧记录");
      const data = JSON.stringify({ files: next, stamp: stamp(next) });
      try {
        if (store.getItem(key) === previous) return store.setItem(key, data);
      } catch {
        throw new Error("浏览器无法写入或空间不足，请先下载文件。");
      }
      throw new Error("本机记录已变化，请重新打开后再试。");
    }
    return { files, write };
  }
  return {
    list(kind) {
      return open(kind).files.map(({ id, value }) => ({ id, value }));
    },
    save(kind, value) {
      const file = moduleFile(kind, value);
      const { files, write } = open(kind);
      const old = files.find((f) => f.id === file.id);
      check(!old || stable(old.value) === stable(file.value), "记录标识重复，请另存文件");
      write([file, ...files.filter((f) => f !== old)]);
      return file.id;
    },
    remove(kind, id) {
      const { files, write } = open(kind);
      const next = files.filter((f) => f.id !== id);
      check(next.length !== files.length, "这条本机记录已不存在");
      write(next);
    },
  };
}
