// Local maintenance for the browser module graph. Tests only read the plan.
// No dependencies, no bundling and no changes to the contents served by the CLI.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { pathToFileURL } from "node:url";

const ui = new URL("../../", import.meta.url);
const base = "assets/signal-lab/";
const entry = "signals.html";
const roots = [base + "ui/app.js", base + "worker.js", base + "lab.css"];
const hash = (body) => createHash("sha256").update(body.replaceAll("\r\n", "\n")).digest("hex").slice(0, 12);

// This site uses relative, named ESM imports and literal dynamic imports.
// Reject unrecognised spellings instead of changing arbitrary quoted strings.
const edge = /(^[ \t]*import\s+\{[^{};]*\}\s+from\s+|\bimport\s*\(\s*)(["'])(\.\.?\/[\w./-]+\.js)(?:\?v=[\w.-]+)?\2/gm;
const start = /(["'])\/(assets\/signal-lab\/[\w./-]+\.(?:css|js))(?:\?v=[\w.-]+)?\1/g;

export function plan(files) {
  const active = new Set();
  const next = new Map();
  const tags = new Map();
  function visit(path) {
    if (tags.has(path)) return tags.get(path);
    if (active.has(path)) throw new Error("循环依赖 " + path);
    if (!files.has(path) || !path.startsWith(base)) throw new Error("未知资源 " + path);
    active.add(path);
    const text = files.get(path);
    let count = 0;
    const body = text.replace(edge, (_, stmt, quote, module) => {
      count++;
      const target = posix.join(posix.dirname(path), module);
      return stmt + quote + module + "?v=" + visit(target) + quote;
    });
    const references = text.match(/\bimport\b(?!\s*\.)|\bexport\s*(?:\*|\{[^}]*\}\s*from\b)/g);
    if (path.endsWith(".js") && count !== (references?.length ?? 0))
      throw new Error("存在未识别的模块引用 " + path);
    active.delete(path);
    next.set(path, body);
    tags.set(path, hash(body));
    return tags.get(path);
  }
  const linked = [];
  next.set(
    entry,
    files.get(entry).replace(start, (_, q, path) => {
      linked.push(path);
      return q + "/" + path + "?v=" + visit(path) + q;
    }),
  );
  if (linked.sort().join() !== [...roots].sort().join()) throw new Error("页面入口不匹配");
  visit(base + "ui/offline.js");
  for (const name of files.keys()) {
    if (!next.has(name)) throw new Error("未被页面或离线版引用 " + name);
    if (next.get(name) === files.get(name)) next.delete(name);
  }
  return next;
}

export function readAssets() {
  const paths = [entry, base + "lab.css", base + "worker.js"];
  for (const dir of ["engine", "ui"]) {
    const prefix = base + dir + "/";
    for (const file of readdirSync(new URL(prefix, ui), { withFileTypes: true })) {
      if (file.isFile() && file.name.endsWith(".js")) paths.push(prefix + file.name);
    }
  }
  return new Map(paths.map((path) => [path, readFileSync(new URL(path, ui), "utf8")]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const changed = plan(readAssets());
  if (process.argv[2] === "--write") {
    for (const [path, contents] of changed) writeFileSync(new URL(path, ui), contents);
    console.log("更新资源引用", changed.size);
  } else {
    console.log("待更新文件", changed.size);
    if (changed.size) process.exitCode = 1;
  }
}
