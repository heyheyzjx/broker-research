import { evidence, prepare, wechatAddress, type Material } from "@aihot/backend/publication/repeat-evidence";
import assert from "node:assert/strict";
import { test } from "node:test";
import { identityKeyForUrl, normalizeUrl, tweetIdFromUrl } from "../packages/backend/src/lib/url.ts";

test("X and Twitter status URL variants keep the same material identity", () => {
  for (const host of ["x.com", "twitter.com", "www.x.com", "www.twitter.com", "mobile.twitter.com", "m.twitter.com"]) {
    for (const path of ["/openai/status/1234567890", "/openai/statuses/1234567890", "/i/status/1234567890"]) {
      const url = `https://${host}${path}?s=20#thread`;
      assert.equal(tweetIdFromUrl(url), "1234567890", url);
      assert.equal(identityKeyForUrl(url), "x:1234567890", url);
    }
  }
  assert.equal(tweetIdFromUrl("http://TWITTER.COM/openai/status/1234567890/photo/1"), "1234567890");
});

test("other sites containing a tweet URL keep their own material identity", () => {
  const tweet = "https://x.com/openai/status/1234567890";
  const urls = [
    `https://news.example.org/article/42?related=${tweet}`,
    `https://news.example.org/article/42#${tweet}`,
    `https://news.example.org/archive/${tweet}`,
    "https://notx.com/openai/status/1234567890",
    "https://nottwitter.com/openai/status/1234567890",
    "https://x.com.example.org/openai/status/1234567890",
    "https://x.com@news.example.org/openai/status/1234567890",
  ];
  for (const url of urls) {
    assert.equal(tweetIdFromUrl(url), null, url);
    assert.equal(identityKeyForUrl(url), `url:${normalizeUrl(url)}`, url);
    assert.notEqual(identityKeyForUrl(url), identityKeyForUrl(tweet), url);
  }
});

test("only a complete status id at the expected path identifies a tweet", () => {
  for (const url of [
    "https://x.com/search?q=https://x.com/openai/status/1234567890",
    "https://x.com/archive/openai/status/1234567890",
    "https://x.com/openai/status/1234567890junk",
    "https://x.com/openai/status/",
    "https://x.com/openai/status/not-a-number",
  ])
    assert.equal(tweetIdFromUrl(url), null, url);
});

test("invalid and non-HTTP URLs cannot acquire a tweet identity", () => {
  for (const url of ["not a URL", "x.com/openai/status/1234567890", "ftp://x.com/openai/status/1234567890"]) {
    assert.equal(tweetIdFromUrl(url), null, url);
    assert.equal(identityKeyForUrl(url), null, url);
  }
});

// A readable WeChat short link can omit sn; it is an access parameter, not a different post.
test("WeChat post identity uses the publisher and mid/idx across signatures and short access links", () => {
  const base = "https://mp.weixin.qq.com/s?__biz=publisher%3D%3D&mid=224700001&idx=1";
  for (const url of [
    base + "&sn=first",
    base + "&sn=changed",
    "https://mp.weixin.qq.com/s/short?scene=126&__biz=publisher%3D%3D&mid=224700001&idx=1",
  ])
    assert.equal(identityKeyForUrl(url), "url:" + base);
  for (const url of [
    base.replace("publisher", "another"),
    base.replace("224700001", "224700002"),
    base.replace("idx=1", "idx=2"),
  ])
    assert.notEqual(identityKeyForUrl(url), identityKeyForUrl(base));
  for (const url of [
    "https://mp.weixin.qq.com/s/short",
    "https://example.com/s?__biz=publisher%3D%3D&mid=224700001&idx=1",
  ])
    assert.equal(identityKeyForUrl(url), "url:" + normalizeUrl(url));
});

const wechat = (s: number, publisher = "pub") =>
  "https://mp.weixin.qq.com/s?__biz=" + publisher + "&mid=" + s + "&idx=1";
const base: Material = {
  source_id: "news-A",
  url: wechat(1),
  guid: null,
  title: "融资融券网上预约开户操作指南",
  body: null,
  excerpt: null,
  clipped: false,
  media: "[]",
  summary: "手机两融开户包括人脸识别、数字证书、证券交易经验、日均资产校验、知识测评和短信验证。",
};
function compare(a: Partial<Material> = {}, b: Partial<Material> = {}) {
  const first = prepare({ ...base, ...a }),
    second = prepare({ ...base, url: wechat(2), ...b });
  assert.equal(evidence(first, second), evidence(second, first));
  return evidence(first, second);
}
function reject(a: Partial<Material>, b: Partial<Material>) {
  assert.ok([null, "review"].includes(compare(a, b)));
}
const body =
  "客户可用交易客户端查询本金、逾期罚息、合约状态和剩余期限，依次选择信用账户、合约查询、到期提醒，开启后查看短信与站内信，点击明细可导出持仓清单。";
const feedback = { title: "欢迎留下您的意见和建议", summary: "请订阅用户在公众号对话栏提出反馈和建议。" };
test("post identity covers tracking noise, not other posts, accounts, sign-in or off-site URLs", () => {
  assert.equal(compare({}, { url: wechat(1) + "&sn=b", title: "改过展示标题" }), "post");
  assert.equal(
    compare({ url: "https://mp.weixin.qq.com/s/a_7-z?foo=1" }, { url: "https://mp.weixin.qq.com/s/a_7-z?bar=2" }),
    "post",
  );
  assert.equal(
    compare(
      { url: "https://mp.weixin.qq.com/s/short-a", guid: wechat(7) },
      { url: "https://mp.weixin.qq.com/s/short-b", guid: wechat(7) + "&scene=4" },
    ),
    "post",
  );
  reject({ guid: wechat(2), title: "公告 A" }, { guid: wechat(2), title: "公告 B" });
  reject({ guid: wechat(7), title: "公告 A", body: "旧版" }, { guid: wechat(7), title: "公告 A", body: "新版" });
  assert.equal(compare({}, { url: wechat(1, "another") }), null);
  assert.equal(compare({}, { source_id: "unrelated", url: wechat(1) }), null);
  assert.equal(compare({}, { url: wechat(2, "another"), guid: wechat(1) }), null);
  for (const value of [
    "https://mp.weixin.qq.com/s?__biz=pub",
    "https://mp.weixin.qq.com.evil.invalid/s/post",
    "https://mp.weixin.qq.com@evil.invalid/s/post",
    "https://mp.weixin.qq.com/s/",
    wechat(1) + "&idx=2",
    "https://example.org/",
  ]) {
    assert.equal(wechatAddress(value), null);
  }
});
test("service notices require original evidence and matching details, without inventing an entity", () => {
  assert.equal(compare({}, { title: "融资融券网上预约开户指南！" }), "guide");
  assert.equal(compare(feedback, { ...feedback, summary: "本订阅号邀请用户在对话框反馈意见。" }), "feedback");
  reject(feedback, { ...feedback, summary: "本订阅号开通有奖问卷，对话框可反馈。" });
  reject({ title: "常用问题" }, { title: "常用问题" });
  reject({}, { summary: "查看指南，打开公众号。" });
  reject({}, { summary: base.summary + "线上入口已更新" });
  reject({}, { summary: base.summary + "仅限存量客户办理" });
  reject({}, { summary: base.summary + "线下办理" });
  reject({ summary: base.summary + "知识测评80分" }, { summary: base.summary + "知识测评90分" });
  reject({ excerpt: "打开入口甲" }, { excerpt: "打开入口乙" });
  reject({ body: body }, { body: body + "新版另需验证。" });
  reject({ clipped: true }, {});
});
test("covers, identical invitations and summaries are not interchangeable with a full report", () => {
  const ad = { title: "本周话题", excerpt: "本周热点，资讯仅供参考。", summary: base.summary };
  reject(ad, ad);
  const img = (path: string, fmt: string) =>
    JSON.stringify([{ kind: "image", url: "https://mmbiz.qpic.cn/" + path + "/0?wx_fmt=" + fmt }]);
  assert.equal(
    compare({ ...feedback, media: img("same", "png") }, { ...feedback, media: img("same", "jpg") }),
    "feedback",
  );
  reject({ ...feedback, media: img("1", "png") }, { ...feedback, media: img("2", "jpg") });
  reject({ title: "详情见海报", body: "点击图片查看" }, { title: "详情见海报", body: "点击图片查看" });
});
test("a substantive original article repeats across format changes, but a new series issue or date survives", () => {
  const news = { title: "操作说明", body };
  assert.equal(compare(news, { ...news, body: body.replace("查询", "查\n询") }), "body");
  assert.equal(
    compare({ ...news, url: "https://example.invalid/1" }, { ...news, url: "https://example.invalid/2" }),
    "body",
  );
  const long =
    body +
    "下方提供交割查询、明细下载与服务协议说明。核对合同编号和截止日期，特别留意自然日、交易日两种口径。确认业务后再返回持仓页面，账户安全状态正常且登录会话仍有效时，可以选择导出本月和历史区间的往来账单。";
  assert.equal(
    compare(
      { url: "https://example.invalid/p", body: long, title: "查询合约" },
      { url: "https://example.invalid/q", body: long, title: "合约查询帮助" },
    ),
    "body",
  );
  assert.equal(compare({ body: long, title: "如何查合约" }, { body: long, title: "信用交易中的合约查询方式" }), "body");
  for (const [a, b] of [
    ["两融小课堂（十九）", "两融小课堂（二十）"],
    ["信用业务 27", "信用业务 28"],
    ["每日交易参考", "每日交易参考"],
    ["展期指引", "展期指引更新"],
    ["业务汇编上篇", "业务汇编下篇"],
    ["业务 2026-02-01", "业务 2026-03-01"],
    ["开户宝典一", "开户宝典二"],
  ]) {
    reject({ body: long, title: a }, { body: long, title: b });
  }
});

test("an invitation has to ask for the same feedback in the same place, even if the editor rewrote it", () => {
  const a = {
    title: "邀请订阅用户在对话栏反馈资讯意见建议",
    summary: "欢迎用户直接在订阅号下方对话栏提出对本资讯产品的意见与建议。资讯仅供参考，投资有风险。",
  };
  const b = {
    title: "两融资讯邀请客户在订阅号对话栏反馈意见",
    summary: "邀请客户在订阅号页面下方对话框提交关于资讯的意见与建议，入市需谨慎。",
  };
  assert.equal(compare(a, b), "feedback");
  assert.equal(compare(a, { ...b, summary: b.summary + "本资讯不构成投资建议。" }), "feedback");
  reject(a, { ...b, title: "邀请客户反馈关于营业部搬迁的建议" });
  reject(a, { ...b, title: "交易系统故障意见反馈" });
  reject(a, { ...b, summary: b.summary + "本月改用邮件收集。" });
  reject(a, { ...b, summary: "请在营业部或客服热线反馈资讯建议。" });
  reject({ title: "投资建议", summary: a.summary }, { title: "投资建议", summary: b.summary });
  reject({ ...a, title: "意见征集截止提醒" }, { ...b, title: "意见征集截止提醒" });
  reject({ ...a, body: "有新规即将施行，欢迎反馈。" }, b);
});

test("the shared appointment procedure survives paraphrasing and retains changed terms", () => {
  const a = {
    summary:
      "在手机APP选择两融预约开户，校验交易经验、日均资产、数字证书、人脸识别，完成4项投教视频、签署、短信校验。测评不低于80分，每日最多3次。",
  };
  const b = {
    title: "两融线上预约开户指南",
    summary:
      "网上办理两融开户，系统核实客户交易经历、日均资产、证书，验证人脸、观看投教视频、短信认证，知识测评80分以上，每天可考3次。",
  };
  assert.equal(compare(a, b), "guide");
  reject(a, { ...b, summary: b.summary.replace("3次", "2次") });
  reject(a, { ...b, summary: b.summary.replace("80分", "70分") });
  reject(a, { ...b, summary: b.summary + "办理仅适用于机构投资者。" });
  reject(a, { ...b, summary: b.summary + "改用新版交易客户端。" });
  reject(a, { ...b, summary: b.summary + "不允许移动端办理。" });
  reject(a, { ...b, summary: b.summary + "开户需另行提交证明。" });
  reject(a, { ...b, title: "两融线上预约开户指南（2026年）" });
});

test("poster prompts, dates, changed documents and text from a footer alone do not establish content identity", () => {
  const title = "服务提示";
  const footer = "风险提示：请投资者仔细审阅合同，充分了解交易规则，正确认识相关风险，谨慎参与业务活动。".repeat(4);
  const poster = { title, body: "本期详见海报。" + footer };
  reject(poster, poster);
  reject({ title, body: footer }, { title, body: footer });
  const long = { title, body: body.repeat(3) };
  reject(long, { ...long, media: JSON.stringify([{ kind: "file", url: "https://example.invalid/rules.pdf" }]) });
  reject({ ...long, title: "两融报告 1-2月" }, { ...long, title: "两融报告 2-3月" });
  reject({ ...long, title: "资管通知（上）" }, { ...long, title: "资管通知（下）" });
  reject({ ...long, title: "1月12日__热点" }, { ...long, title: "01月13日__热点" });
  reject({ ...long, title: "信用账户业务调整" }, { ...long, title: "信用账户业务恢复" });
});

test("keep a revised eligibility bound even when all numeric tokens are unchanged", () => {
  const rule = (condition: string) => ({ summary: base.summary + condition });
  assert.equal(compare(rule("测评不低于80分，每日最多3次。"), rule("测评80分以上，每天可考3次。")), "guide");
  assert.equal(compare(rule("在“示例甲”APP办理。"), rule("通过示例甲手机 APP 办理。")), "guide");
  for (const [before, after] of [
    ["知识测评不低于80分。", "知识测评低于80分。"],
    ["知识测评不低于80分。", "知识测评高于80分。"],
    ["知识测评80分以上。", "知识测评80分以下。"],
    ["测评成绩≥80分。", "测评成绩>80分。"],
    ["日均资产至少50万元。", "日均资产不足50万元。"],
    ["允许每天考3次。", "最多每周考3次。"],
    ["最多3次。", "至少3次。"],
    ["通过“示例甲”APP办理。", "通过“示例乙”APP办理。"],
    ["通过APP办理。", "仅可在柜台办理。"],
    ["允许个人办理。", "不允许个人办理。"],
  ])
    reject(rule(before), rule(after));
});

test("do not conflate separate short links by a recycled GUID when the original material conflicts", () => {
  const a = { url: "https://mp.weixin.qq.com/s/short01", guid: wechat(81), title: "客户服务说明", summary: null };
  const b = { ...a, url: "https://mp.weixin.qq.com/s/short02" };
  reject(a, { ...b, title: "服务时间延期" });
  reject({ ...a, excerpt: "营业网点一" }, { ...b, excerpt: "营业网点二" });
  reject({ ...a, title: "周报" }, { ...b, title: "周报" });
  reject({ ...a, guid: "https://mp.weixin.qq.com/s/shared" }, { ...b, guid: "https://mp.weixin.qq.com/s/shared" });
});

test("keep the eligibility direction, actual client and required steps of a service notice", () => {
  const rule = (suffix: string) => ({ summary: base.summary + suffix });
  assert.equal(
    compare(rule("打开示例甲APP。年龄上限为65岁。"), rule("通过示例甲手机 APP 办理。年龄不超过65岁。")),
    "guide",
  );
  for (const [left, right] of [
    ["通过示例甲APP办理。", "通过示例乙APP办理。"],
    ["选择甲方客户端。", "选择乙方客户端。"],
    ["示例甲手机 APP 受理。", "示例乙手机 APP 受理。"],
    ["适用年龄上限为65岁。", "适用年龄下限为65岁。"],
    ["适用年龄满65岁。", "适用年龄未满65岁。"],
    ["适用年龄满65岁。", "适用年龄不满65岁。"],
    ["须办理视频见证。", "可跳过视频见证。"],
    ["本人需面签。", "本人可免面签。"],
    ["仅接受个人投资者申请。", "个人或机构均可申请。"],
    ["短信为必选项。", "短信为可选项。"],
    ["通过在线入口提交。", "通过营业部提交。"],
    ["登录移动端办理。", "使用电脑端办理。"],
  ]) {
    reject(rule(left), rule(right));
  }
});
