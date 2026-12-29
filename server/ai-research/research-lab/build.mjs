// node build.mjs <destination.html>   (esbuild on PATH)
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
const folder = dirname(fileURLToPath(import.meta.url));
const source = resolve(folder, "../frontend/assets/signal-lab");
const file = resolve(process.argv[2] || "research-lab.html");
if (extname(file) !== ".html") throw new Error("输出文件请使用 .html");
const bundle = (entry, settings = []) =>
  execFileSync(
    "esbuild",
    [
      entry,
      "--target=es2022",
      "--charset=utf8",
      "--legal-comments=none",
      "--bundle",
      "--format=iife",
      "--minify",
      ...settings,
    ],
    { encoding: "utf8", cwd: source, maxBuffer: 10 ** 7 },
  ).trim();
const encode = (x) => JSON.stringify(x).replaceAll("<", "\\u003c");
const worker = bundle("worker.js");
const ui = bundle("ui/offline.js", ["--global-name=SignalLab"]);
const css = readFileSync(resolve(source, "lab.css"), "utf8");
const script = ui + "\nSignalLab.openResearch(" + encode(worker) + ");";
if (/<\/script/i.test(script) || /<\/style/i.test(css)) throw new Error("发现无效的 HTML 终止标记");
const integrity = createHash("sha256").update(script).digest("base64");
const csp =
  "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; script-src 'sha256-" +
  integrity +
  "'; worker-src blob:; connect-src 'none'; img-src data: blob:; object-src 'none'";
const page = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>投研实验室 · 信号、回测与复盘</title>
<style>html { color-scheme: light; background:#f5f7fb; }
body{margin:0}
body>.lab-workspace {width:min(1380px, calc(100% - clamp(24px, 6vw, 88px)));margin:0 auto;padding:20px 0 max(50px,env(safe-area-inset-bottom))}
@media(max-width:640px){body>.lab-workspace{padding-top:10px}}
${css}</style>
</head>
<body>
<main class="lab-workspace" id="investment-lab" aria-label="投研实验室">
<h1>投研实验室</h1><p>请下载完整 HTML 文件，用支持 JavaScript 和 Web Worker 的浏览器打开。演练数据为人工合成。</p>
</main>
<script>${script}</script>
</body>
</html>\n`;
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, page);
console.log("READY", file, Buffer.byteLength(page), "bytes");
