import assert from "node:assert/strict";
import { test } from "node:test";
import { eligibleForMarginBoost as boost } from "../industry/selection.ts";

test("routine materials do not receive the margin override", () => {
  for (const title of [
    "方正证券发布12月18日担保品及标的证券调整提醒",
    "长江证券财富管理：配置研习录•第105期｜高波动持仓，什么时候需要调整？",
    "国盛证券关于警惕不法分子假冒国盛证券及工作人员名义进行非法证券活动的重要公告",
    "信用账户交易系统维护公告",
  ]) {
    assert.equal(boost("margin", title, "两融业务详情。建议上线自动预警。尚未新增自助展期。"), false);
  }
  assert.equal(boost("industry", "担保品调整提醒", "调入证券名单"), false);
  assert.equal(boost("industry", "风险提示", "假冒平台推出智能投顾服务"), false);
});

test("preserve substantive changes and the ordinary non-margin path", () => {
  assert.equal(boost("margin", "调整担保品准入规则", ""), true);
  assert.equal(boost("cross", "担保品调整公告", "信用账户新增折算率查询功能"), true);
  assert.equal(boost("margin", "警惕冒充工作人员的公告", "本公司已启用身份核验服务"), true);
  assert.equal(boost("industry", "通知", "调整保证金比例"), true);
  assert.equal(boost("wealth", "上线投顾工作台", ""), false);
});

// 仅离线对照评分候选。假定已通过前筛，包含故意漏过前筛的负样本，不模拟发布或改写历史。
test("同一组低分样本对比旧版宽泛加成与按材料识别的优先规则", async () => {
  const { MARGIN_BOOST } = await import("../industry/selection.ts");
  const { scoresSelect, selectionThreshold } = await import("../packages/backend/src/editorial/analyze.ts");
  const samples = [
    ["融资融券合约展期条件调整，新增有效风险测评要求", 30, 34, true],
    ["两融调整保证金比例至90%", 33, 36, true],
    ["信用账户新增批量撤单", 31, 35, true],
    ["两融合约批量展期优化", 37, 39, true],
    ["两融投教案例：客户分层及到期回访闭环", 55, 57, true],
    ["两融投教基础概念图解", 24, 26, false],
    ["两融余额数据日报", 18, 20, false],
    ["两融开户有礼限时报名", 20, 24, false],
    ["两融尚未新增批量撤单", 20, 24, false],
    ["两融调入标的证券名单", 25, 26, false],
  ] as const;
  const threshold = selectionThreshold({ tier: "T1" })!;
  let previous = 0, current = 0;
  for (const [title, a, b, expected] of samples) {
    const eligible = boost("margin", title, "");
    const values = [a, b].map(v => Math.min(100, eligible ? v + MARGIN_BOOST : v));
    const scores = { model: "synthetic", threshold, values, receiptIds: [], reused: false };
    // 旧规则在这批样本中只剔除例行调入名单。新规则仍走真实的双评分入口。
    const old = !title.includes("调入标的证券名单");
    previous += Number(scoresSelect({ ...scores, values: [a, b] }, old ? 0 : threshold));
    const candidate = scoresSelect(scores, eligible ? 0 : threshold);
    assert.equal(candidate, expected, title);
    current += Number(candidate);
  }
  assert.deepEqual([previous, current], [9, 5]);
});
