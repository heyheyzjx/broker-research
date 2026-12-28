import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { SITE } from "@aihot/site";
import { cases, localDemoAddress } from "../scripts/demo.ts";
import { projectRoot, projectFiles } from "./source-files.ts";

const read = (file: string) => readFileSync(path.join(projectRoot, file), "utf8");
const sample = parseEnv(read(".env.example"));
const base = { ...sample, DATABASE_URL: "postgres://brief@db:5432/news_brief_demo" };

test("a fresh checkout keeps all live operations off and the demo on loopback", () => {
  for (const flag of ["COLLECT", "MODEL_CALLS", "DINGTALK_CONTENT_PUSH", "FEISHU_INTERNAL", "FEISHU_CONTENT_PUSH", "BAIDU_PUSH", "INDEXNOW_SUBMIT"]) {
    assert.equal(sample[flag + "_ENABLED"], "false", flag);
  }
  for (const key of ["ADMIN_PASSWORD", "POSTGRES_PASSWORD", "SESSION_SECRET", "IMG_PROXY_SIGN_SECRET", "LLM_API_KEY", "LLM_BASE_URL", "LLM_MODEL"]) {
    assert.equal(sample[key], "", key);
  }
  assert.equal(sample.SITE_URL, "http://localhost:3000");
  assert.equal(sample.TRUST_PROXY, "false");
  const compose = read("docker-compose.yml");
  assert.match(compose, /127\.0\.0\.1:\$\{PORT:-3000\}:3000/);
  assert.equal((compose.match(/^ +ports:/gm) ?? []).length, 1);
  assert.doesNotMatch(compose, /--write-local-demo|POSTGRES_PASSWORD:-/);
  assert.ok(projectFiles.includes(".env.example"));
  assert.ok(!projectFiles.includes(".env"));
});

test("local init avoids stdout secrets, CLI keys, overwrites and malformed templates", t => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "news-brief-init-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, ".env");
  const template = path.join(cwd, ".env.example");
  const run = (...args: string[]) => spawnSync(process.execPath, [path.join(projectRoot, "scripts/init-env.ts"), ...args], { encoding: "utf8", cwd });
  writeFileSync(template, read(".env.example") + "\nADMIN_PASSWORD=\n");
  assert.equal(run().status, 1);
  assert.throws(() => statSync(file), /ENOENT/);
  writeFileSync(template, read(".env.example"));
  const flagged = run("--llm-key", "not-a-credential");
  assert.equal(flagged.status, 1);
  assert.ok(!(flagged.stderr + flagged.stdout).includes("not-a-credential"));
  const initialized = run();
  assert.equal(initialized.status, 0);
  const content = readFileSync(file, "utf8");
  const generated = parseEnv(content);
  const values = ["ADMIN_PASSWORD", "POSTGRES_PASSWORD", "SESSION_SECRET", "IMG_PROXY_SIGN_SECRET"].map(k => generated[k]!);
  assert.equal(new Set(values).size, 4);
  for (const v of values) {
    assert.match(v, /^[a-f0-9]{64}$/);
    assert.ok(!(initialized.stdout + initialized.stderr).includes(v));
  }
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0);
  assert.equal(run().status, 1);
  assert.equal(readFileSync(file, "utf8"), content);
});

test("the optional demo reports real classification over five invented examples", () => {
  assert.equal(cases.length, 5);
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
  assert.ok(cases.every(c => c.title.startsWith("【虚构示例】")));
  assert.deepEqual(cases.map(({ businessLine, subTopic, priority }) => [businessLine, subTopic, priority]), [
    ["margin", "product_feature", "P1"], ["margin", "rules_targets", "P0"], ["terminal", null, null],
    ["margin", "education_marketing", "P2"], ["terminal", null, null],
  ]);
});

test("demo writes require exactly the local Compose destination with no enabled external valves", () => {
  assert.doesNotThrow(() => localDemoAddress(base));
  for (const address of ["", "postgres://brief@db:5432/other", "postgres://brief@localhost:5432/news_brief_demo",
    "postgres://brief@outside.example.invalid:5432/news_brief_demo", base.DATABASE_URL + "?host=elsewhere"]) {
    assert.throws(() => localDemoAddress({ ...base, DATABASE_URL: address }));
  }
  for (const key of Object.keys(base).filter(k => k.endsWith("_ENABLED"))) {
    assert.throws(() => localDemoAddress({ ...base, [key]: "true" }));
  }
});

test("site identity, licence files and policy placeholders are present", () => {
  assert.equal(SITE.name, "资讯简报");
  assert.equal(SITE.mcpPrefix, "news_brief");
  assert.match(JSON.parse(read("site/public/openapi-v1.json")).info.description, /local news digest demo/);
  assert.match(read("LICENSE"), /News Brief contributors/);
  assert.ok(read("NOTICE").startsWith(read("LICENSES/AIHOT-NOTICE.txt")));
  assert.ok(read("LICENSE").includes(read("LICENSES/AIHOT-MIT.txt").slice(read("LICENSES/AIHOT-MIT.txt").indexOf("Permission is hereby granted"))));
  assert.match(read("assets/og-fonts/OFL-1.1.txt"), /PERMISSION & CONDITIONS/);
  for (const page of ["privacy", "terms"]) assert.match(read(`site/pages/${page}.md`), /^# .+（待填写）\s+页首说明：\s+> 待填写/);
});

test("history CLI refuses write mode even if an environment model was configured", () => {
  const run = spawnSync(process.execPath, ["scripts/history-worker.ts", "apply", "articles", "2020-01-01T00:00:00.000Z"], {
    encoding: "utf8", cwd: projectRoot, timeout: 15000,
    env: { ...process.env, DATABASE_URL: "postgres://unreachable@127.0.0.1:1/disposable_test",
      MODEL_CALLS_ENABLED: "true", LLM_MODEL: "test-stub", LLM_BASE_URL: "http://127.0.0.1:1", LLM_API_KEY: "test" },
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^HISTORY_PLAN_ONLY/m);
  assert.equal(run.stdout.includes("HISTORY_PLAN"), false);
});
