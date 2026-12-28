import test from "node:test";
import assert from "node:assert/strict";
import sourcesPackage from "../industry/sources.json" with { type: "json" };

const sources = sourcesPackage.sources;

test("broker source ids are unique and use supported kinds", () => {
  const ids = sources.map((source) => source.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const source of sources) {
    assert.ok(["rss", "web_list", "json_list", "external"].includes(source.kind));
    assert.ok(!["x_search", "mp_account"].includes(source.kind));
    assert.equal(source.site_fulltext, false);
    assert.equal(source.syndicate_fulltext, false);
  }
});

test("RSS samples have absolute feed URLs and no empty WeRSS placeholders", () => {
  for (const source of sources.filter((source) => source.kind === "rss")) {
    const value: unknown = "feedUrl" in source.config ? source.config.feedUrl : null;
    if (typeof value !== "string") throw new Error("RSS feedUrl must be a string");
    assert.ok(new URL(value).protocol === "https:");
    assert.ok(!value.includes("we-mp-rss"), "WeRSS sources are added only after real feed verification");
  }
});

test("web lists have item selectors and start disabled until preview", () => {
  for (const source of sources.filter((source) => source.kind === "web_list")) {
    assert.ok(source.config.url);
    assert.ok(source.config.itemSelector);
    assert.ok(source.config.linkSelector);
    assert.equal(source.enabled, false);
  }
});

test("AppGallery samples are disabled, use only fixture ids and preserve empty update notes", () => {
  const expected = new Map([
    ["app-demo-a-appgallery", "C90000001"],
    ["app-demo-b-appgallery", "C90000002"],
    ["app-demo-c-appgallery", "C90000003"],
  ]);
  const samples = sources.filter((source) => source.id.endsWith("-appgallery"));
  assert.equal(samples.length, expected.size);
  for (const source of samples) {
    const appId = expected.get(source.id);
    assert.ok(appId, `unverified source ${source.id}`);
    assert.equal(source.enabled, false);
    assert.equal(source.config.url, `https://updates.example.invalid/snapshot?appId=${appId}`);
    assert.equal(source.config.allowSingleItem, true);
    assert.equal(source.config.store, "appgallery");
    assert.equal(source.config.platform, "android");
    assert.deepEqual(source.config.summaryPaths, ["updateNotes"]);
    assert.equal(source.config.summaryIsBody, true);
    assert.equal(source.config.noDetailOnEmptySummary, true);
    assert.ok(source.config.urlTemplate?.includes("?v={versionName}&versionCode={versionCode}"));
  }
});

test("the offline distribution only ships explicit, disabled, fictional examples", () => {
  assert.deepEqual(new Set(sources.map(s => s.kind)), new Set(["rss", "web_list", "json_list"]));
  for (const source of sources) {
    assert.equal(source.enabled, false);
    assert.ok(source.name.startsWith("示例 · "));
    assert.ok(source.id.startsWith("demo-") || source.id.startsWith("app-demo-"));
    assert.equal("owner_entity_id" in source, false);
    const urls = Object.values(source.config).flat().filter((entry): entry is string =>
      typeof entry === "string" && entry.includes("://"));
    assert.ok(urls.length > 0);
    for (const value of urls) {
      const target = new URL(value);
      assert.equal(target.protocol, "https:");
      assert.ok(target.hostname.endsWith(".example.invalid"));
      assert.equal(target.username + target.password, "");
    }
  }
});
