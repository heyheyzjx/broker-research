import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CATEGORIES, CATEGORY_TAGS, ENTITIES, ENTITY_TAGS, IDENTITY_CONTEXT_ALIASES, IDENTITY_LEXICON,
  ITEM_TYPES, PLAIN_TERMS, PUBLISHER_DOMAINS, RELEASE, TAG_DISPLAY, TAG_SYNONYMS, TOPIC_TAGS,
} from "../industry/taxonomy.ts";

interface TopicFile {
  groups: Array<{ key: string; name: string; blurb: string }>;
  topics: Array<{
    slug: string;
    name: string;
    group: string;
    entityId?: string;
    aliases?: string[];
    tags?: string[];
    definition: string;
  }>;
}

const topicFile = JSON.parse(readFileSync(new URL("../industry/topics.json", import.meta.url), "utf8")) as TopicFile;
const allowedTags = new Set<string>([...CATEGORY_TAGS, ...TOPIC_TAGS, ...ENTITY_TAGS]);
const entityIds = Object.keys(ENTITIES);

function assertUnique(values: readonly string[], label: string) {
  assert.equal(new Set(values).size, values.length, `${label} 必须唯一`);
}

test("六个业务类别和八个内容类型保持方案约定", () => {
  assert.deepEqual(CATEGORIES.map((c) => c.key), ["wealth", "margin", "fintech", "cross", "industry", "insight"]);
  assertUnique(CATEGORIES.map((c) => c.key), "类别 key");
  assertUnique(CATEGORIES.map((c) => c.label), "类别名称");
  assert.ok(CATEGORIES.some((c) => c.key === "industry"));
  assert.deepEqual(ITEM_TYPES, [
    "system_launch", "feature_release", "service_practice", "product_launch",
    "regulatory", "industry_event", "research_opinion", "tutorial_explainer",
  ]);
  assertUnique(ITEM_TYPES, "内容类型");
  assert.equal(RELEASE, null);
});

test("标签、近义词和显示名只引用有效标签", () => {
  assertUnique(CATEGORY_TAGS, "分类标签");
  assertUnique(TOPIC_TAGS, "主题标签");
  assertUnique(ENTITY_TAGS, "实体标签");
  assertUnique([...CATEGORY_TAGS, ...TOPIC_TAGS, ...ENTITY_TAGS], "全部标签");
  for (const tag of CATEGORY_TAGS) assert.ok(tag.trim());
  for (const [alias, tag] of Object.entries(TAG_SYNONYMS)) {
    assert.ok(alias.trim());
    assert.ok(allowedTags.has(tag), `近义词 ${alias} 指向未知标签 ${tag}`);
  }
  assertUnique(Object.keys(TAG_SYNONYMS).map((key) => key.toLowerCase()), "忽略大小写后的近义词");
  for (const [tag, display] of Object.entries(TAG_DISPLAY)) {
    assert.ok(allowedTags.has(tag), `显示名引用未知标签 ${tag}`);
    assert.ok(display.trim());
  }
  assertUnique(PLAIN_TERMS, "通用词");
  for (const term of PLAIN_TERMS) assert.equal(term, term.toLowerCase());
  for (const [id, entity] of Object.entries(ENTITIES)) {
    assert.ok(entity.displayTag === null || (ENTITY_TAGS as readonly string[]).includes(entity.displayTag), `${id} 的 displayTag 无效`);
    for (const name of [entity.name, ...entity.aliases, ...(entity.orgNames ?? []), ...(entity.otherNames ?? [])]) assert.ok(name.trim());
  }
});

test("机构、官网域名和身份词典完整且相互引用", () => {
  assert.deepEqual(entityIds, [
    "CITIC", "GTHT", "GFSEC", "HTSC", "CMS", "CICC", "CGS", "CSC", "SWHY", "GXZQ",
    "EMSEC", "DFZQ", "ZTZQ", "CJZQ", "FZZQ", "XYZQ", "EBSCN", "DWZQ", "ZSZQ", "GJZQ",
    "HUNDSUN", "THS", "KINGDOM", "TDX", "APEX", "YSS", "ROHON", "THINKTRADER",
    "schwab", "fidelity", "morgan-stanley", "goldman-sachs", "jpmorgan", "IBKR", "robinhood",
    "blackrock", "vanguard", "envestnet", "plaid", "betterment", "wealthfront",
  ]);
  assertUnique(entityIds, "机构 id");
  assert.deepEqual(IDENTITY_LEXICON.map((entry) => entry.id), entityIds);
  assertUnique(IDENTITY_LEXICON.map((entry) => entry.id), "身份词典 id");
  assert.deepEqual(PUBLISHER_DOMAINS.map((entry) => entry.entityId), entityIds);
  assertUnique(PUBLISHER_DOMAINS.map((entry) => entry.entityId), "官网机构 id");
  assertUnique(PUBLISHER_DOMAINS.flatMap((entry) => entry.domains), "官网域名");
  for (const entry of IDENTITY_LEXICON) {
    assert.ok(ENTITIES[entry.id], `身份词典引用未知机构 ${entry.id}`);
    assert.ok(entry.patterns.length > 0);
    for (const pattern of entry.patterns) assert.equal(pattern.global, false, "身份正则不携带全局状态");
  }
  for (const entry of PUBLISHER_DOMAINS) {
    assert.ok(ENTITIES[entry.entityId], `域名引用未知机构 ${entry.entityId}`);
    assert.ok(entry.domains.length > 0);
  }
  for (const entry of IDENTITY_CONTEXT_ALIASES) assert.ok(ENTITIES[entry.entityId], `上下文别名引用未知机构 ${entry.entityId}`);
});

test("主题三组完整，机构与标签引用均可解析", () => {
  assert.deepEqual(topicFile.groups.map((group) => group.key), ["company", "field", "genre"]);
  assertUnique(topicFile.groups.map((group) => group.key), "主题组 key");
  assertUnique(topicFile.topics.map((topic) => topic.slug), "主题 slug");
  const groupKeys = new Set(topicFile.groups.map((group) => group.key));
  for (const topic of topicFile.topics) {
    assert.ok(groupKeys.has(topic.group), `${topic.slug} 的主题组无效`);
    assert.ok(topic.name.trim() && topic.definition.trim());
    if (topic.group === "company") {
      assert.ok(topic.entityId && ENTITIES[topic.entityId], `${topic.slug} 引用未知机构`);
      assert.equal(topic.tags, undefined);
    } else {
      assert.equal(topic.entityId, undefined);
      assert.ok(topic.tags && topic.tags.length > 0, `${topic.slug} 缺少标签`);
      assertUnique(topic.tags, `${topic.slug} 的标签`);
      for (const tag of topic.tags!) assert.ok(allowedTags.has(tag), `${topic.slug} 引用未知标签 ${tag}`);
    }
  }
  assert.deepEqual(topicFile.topics.filter((topic) => topic.group === "company").map((topic) => topic.entityId), entityIds);
  assert.deepEqual(topicFile.topics.filter((topic) => topic.group === "field").map((topic) => topic.name), [
    "财富管理", "融资融券", "金融科技", "交叉实践", "客户服务", "内部赋能", "系统建设", "APP 功能",
  ]);
  assert.deepEqual(topicFile.topics.filter((topic) => topic.group === "genre").map((topic) => topic.name), [
    "APP 新功能", "政策监管", "观点复盘",
  ]);
});

test("相近机构名称不会互相误认", () => {
  const cases: Array<[string, string[]]> = [
    ["中信证券上线信用账户工具", ["CITIC"]],
    ["中信建投证券更新蜻蜓点金", ["CSC"]],
    ["中信银行发布手机银行功能", []],
    ["东方证券更新东方赢家", ["DFZQ"]],
    ["东方财富证券发布两融周报", ["EMSEC"]],
    ["兴业证券升级知己理财", ["XYZQ"]],
    ["Morgan Stanley updates its adviser platform", ["morgan-stanley"]],
    ["J.P. Morgan updates its wealth tools", ["jpmorgan"]],
    ["JPMorgan Chase publishes a technology review", ["jpmorgan"]],
    ["恒生电子升级财富管理系统", ["HUNDSUN"]],
    ["恒生银行更新手机银行", []],
    ["同花顺财经与同花顺理财发布功能说明", ["THS"]],
    ["金证股份发布核心交易系统", ["KINGDOM"]],
    ["财富趋势更新通达信终端", ["TDX"]],
  ];
  for (const [text, expected] of cases) {
    const actual = IDENTITY_LEXICON.filter((entry) => entry.patterns.some((pattern) => pattern.test(text))).map((entry) => entry.id);
    assert.deepEqual(actual, expected, text);
  }
});
