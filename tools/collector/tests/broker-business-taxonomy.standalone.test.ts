import { STRUCTURE_SYSTEM } from "../packages/backend/src/editorial/analyze.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  BUSINESS_LINES,
  BUSINESS_PRIORITIES,
  MARGIN_SUBTOPICS,
  WEALTH_SUBTOPICS,
  classifyBusiness,
} from "../industry/business-taxonomy.ts";

test("business taxonomy exposes stable keys, labels and priority order", () => {
  assert.deepEqual(BUSINESS_LINES.map((x) => x.key), ["margin", "wealth", "terminal", "organization", "industry"]);
  assert.deepEqual(BUSINESS_LINES.map((x) => x.label), ["融资融券", "财富管理", "交易终端", "经营组织", "行业观察"]);
  assert.deepEqual(MARGIN_SUBTOPICS.map((x) => [x.key, x.label]), [
    ["quota_rate", "额度与利率"], ["rules_targets", "规则与标的"], ["product_feature", "产品与功能"],
    ["peer_data", "同业数据"], ["education_marketing", "投教营销"], ["other", "其他"],
  ]);
  assert.deepEqual(WEALTH_SUBTOPICS.map((x) => [x.key, x.label]), [
    ["product_shelf", "产品与货架"], ["advisory_allocation", "投顾与配置"], ["segment_acquisition", "客群与获客"],
    ["operating_data", "经营数据"], ["education", "投教内容"], ["other", "其他"],
  ]);
  assert.deepEqual(BUSINESS_PRIORITIES, ["P0", "P1", "P2", "P3"]);
});

test("primary business ownership is unique and margin always outranks wealth", () => {
  const appMargin = classifyBusiness({ text: "券商 APP 上线两融担保品查询功能，同时服务财富客户", category: "cross", tags: ["财富管理", "融资融券"] });
  assert.deepEqual(appMargin, { businessLine: "margin", subTopic: "product_feature", priority: "P1" });
  const marginAndWealth = classifyBusiness({ text: "两融账户新增基金投顾资产配置入口", category: "wealth" });
  assert.equal(marginAndWealth.businessLine, "margin");
  assert.notEqual(marginAndWealth.businessLine, "wealth");
});

test("weak market financing words do not turn strategy or company news into margin", () => {
  assert.deepEqual(classifyBusiness({ text: "市场策略：融资买入力量增强，建议关注成长板块", category: "insight" }), {
    businessLine: "industry", subTopic: null, priority: null,
  });
  assert.deepEqual(classifyBusiness({ text: "行业公司机会：某公司完成新一轮融资并拓展业务", category: "industry" }), {
    businessLine: "industry", subTopic: null, priority: null,
  });
  assert.deepEqual(classifyBusiness({ text: "宏观新闻：央行宣布最新货币政策安排", category: "insight" }), {
    businessLine: "industry", subTopic: null, priority: null,
  });
  assert.deepEqual(classifyBusiness({ text: "公司荣获年度文化品牌奖并开展公益活动", category: "industry" }), {
    businessLine: "organization", subTopic: null, priority: null,
  });
});

test("margin subtopics and P0-P3 follow business substance", () => {
  assert.deepEqual(classifyBusiness({ text: "融资融券每日观察：融资余额和融券余额小幅回升", category: "margin" }), {
    businessLine: "margin", subTopic: "peer_data", priority: "P3",
  });
  assert.deepEqual(classifyBusiness({ text: "关于调整融资利率和保证金比例的通知", category: "margin" }), {
    businessLine: "margin", subTopic: "quota_rate", priority: "P0",
  });
  assert.deepEqual(classifyBusiness({ text: "信用账户担保品功能上线，可在线查询折算率", category: "margin" }), {
    businessLine: "margin", subTopic: "product_feature", priority: "P1",
  });
  assert.deepEqual(classifyBusiness({ text: "融资融券投教小课堂开讲", category: "margin" }), {
    businessLine: "margin", subTopic: "education_marketing", priority: "P2",
  });
  assert.deepEqual(classifyBusiness({ text: "融资融券业务焕新升级", category: "margin" }), {
    businessLine: "margin", subTopic: "other", priority: "P2",
  });
});

test("wealth has its own subtopics and never receives a margin priority", () => {
  assert.deepEqual(classifyBusiness({ text: "财富管理平台上线基金与 ETF 产品货架", category: "wealth" }), {
    businessLine: "wealth", subTopic: "product_shelf", priority: null,
  });
  assert.deepEqual(classifyBusiness({ text: "买方投顾发布资产配置组合", category: "wealth" }), {
    businessLine: "wealth", subTopic: "advisory_allocation", priority: null,
  });
  assert.deepEqual(classifyBusiness({ text: "财富管理品牌服务全面升级", category: "wealth" }), {
    businessLine: "wealth", subTopic: "other", priority: null,
  });
  assert.deepEqual(classifyBusiness({ text: "新版交易终端 APP 上线智能下单功能", category: "fintech" }), {
    businessLine: "terminal", subTopic: null, priority: null,
  });
});

test("结构提示词与实际两融分类共用子类、标签和优先级", () => {
  for (const { key, label, priority } of MARGIN_SUBTOPICS) {
    assert.ok(STRUCTURE_SYSTEM.includes(`${key}=${label}（${priority}）`));
  }
});
