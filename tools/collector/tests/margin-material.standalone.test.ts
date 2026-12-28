import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyBusiness } from "../industry/business-taxonomy.ts";
import { eligibleForMarginBoost as boost, routineNotice } from "../industry/selection.ts";

test("其他交易市场和公司融资不因同词获得信用业务优先权", () => {
  for (const title of [
    "股指期货保证金比例调整", "关于期权保证金比例的修订", "能源期货交易保证金比例今日调整",
    "信用债融资规模增长", "某科创公司披露全年融资规模", "集团融资额度上调", "社会融资规模增量",
    "期权交易标的证券名单调整", "本轮融资利率下调", "银行贷款融资余额变化", "融资租赁业务融资余额",
  ]) {
    const body = "请登录 APP 查看最新公告。";
    assert.equal(boost("industry", title, body), false, title);
    assert.equal(boost("margin", title, body), false, title);
    assert.equal(classifyBusiness({ text: title+"\n"+body, category: "margin" }).businessLine, "industry", title);
  }
  assert.equal(classifyBusiness({ text:"信用交易与期权交易同步升级。两融上线合约查询。" }).businessLine, "margin");
  assert.equal(boost("cross", "两融账户与普通账户同时升级", "信用账户新增批量撤单"), true);
});

test("页尾风险告知、署名和客户端指引不改变主业务", () => {
  for (const footer of [
    "风险提示：融资融券业务存在较高风险，详情以风险揭示为准。",
    "风险提示：融资融券交易风险较高，请谨慎参与。",
    "免责声明：信用交易具有一定风险，谨慎投资。",
    "本服务不涉及融资融券业务。", "来源：东北证券证券金融", "中信建投证券证券金融发布",
  ]) {
    assert.equal(boost("cross", "智能投顾工作台上线", footer), false, footer);
    assert.deepEqual(classifyBusiness({ text:"智能投顾工作台上线\n"+footer, category:"wealth" }),
      { businessLine:"wealth", subTopic:"advisory_allocation", priority:null }, footer);
    assert.equal(classifyBusiness({ text:"新版交易 APP 上线\n"+footer }).businessLine, "terminal", footer);
  }
  assert.equal(classifyBusiness({ text:"Apple 发布软件工具" }).businessLine, "industry");
  assert.equal(classifyBusiness({ text:"关于调整融资利率的通知\n请登录 APP 查询最新公告。", category:"margin" }).subTopic, "quota_rate");
  assert.equal(boost("cross", "手机端支持两融批量还款", "风险提示：融资融券业务有风险。"), true);
});

test("日报与基础问答保留归类，实质性规则或工具变化可优先", () => {
  for (const [title, topic] of [
    ["两融余额数据日报", "peer_data"], ["两融余额每日速读", "peer_data"], ["融资融券交易数据统计", "peer_data"],
    ["两融业务百问百答（二十七）", "education_marketing"], ["融资融券基础知识图解", "education_marketing"],
    ["两融开户有礼", "education_marketing"], ["信用账户操作指南", "education_marketing"],
  ]) {
    const body = "信用账户合约到期前如何使用 APP 查询利率？";
    const out = classifyBusiness({ text: title+"\n"+body, category:"margin" });
    assert.equal(out.businessLine, "margin");
    assert.equal(out.subTopic, topic, title);
    assert.equal(boost("margin",title,body),false,title);
    assert.equal(boost("margin",title,"信用账户新增批量还款功能"),true,title);
  }
  for (const body of ["手机端支持担保品批量划转", "信用账户新增批量撤单", "新版客户端支持折算率查询", "两融合约批量展期优化"]) {
    const title = "两融担保品名单调整";
    assert.equal(routineNotice(title,body),false,body);
    assert.equal(boost("margin",title,body),true,body);
    assert.equal(classifyBusiness({ text: title+"\n"+body }).subTopic,"product_feature",body);
  }
  for (const body of ["没有新增批量撤单", "尚未支持合约查询", "普通账户新增批量撤单", "下月拟上线自助展期", "建议推出担保品划转"]) {
    assert.equal(routineNotice("两融标的证券调整",body),true,body);
    assert.equal(boost("margin","两融标的证券调整",body),false,body);
  }
  assert.equal(boost("margin","两融业务",""),true);
  assert.equal(boost("margin","只有标签，没有业务表述",""),false);
  assert.equal(boost("industry","信用账户新增批量撤单",""),true);
  assert.equal(boost("industry","关于调整融资融券业务规则的公告",""),true);
});

test("信用操作缩写有明确交易场景才归入两融功能", () => {
  for (const title of [
    "信用条件单全新上线，涵盖时间条件单、止盈止损", "信用银证转账增加流水汇总", "【新增】信用交易试算功能",
    "新增专项融券功能", "2、优化信用交易，支持批量交易操作", "条件单也支持信用交易了",
    "信用交易首页新增月度结息提醒", "新增信用交易首页展示当日参考盈亏", "信用交易支持科创板盘后委托",
    "信用交易新增适当性匹配", "新增信用合约展期申请", "信用账户新增批量撤单", "新增信用交易批量卖出",
    "【两融专区】全新上线 集两融预约开户、两融数据看板、投教知识于一体", "新增普通及信用业务的账户分析功能",
  ]) {
    assert.deepEqual(classifyBusiness({ text: title, category: "cross" }),
      { businessLine: "margin", subTopic: "product_feature", priority: "P1" }, title);
    assert.equal(boost("cross", title, ""), true, title);
  }
  for (const title of [
    "信用交易", "信用交易全新改版", "信用支持修改成本价", "海外杠杆交易", "企业信用评级新增查询入口",
    "信用卡账单改版", "信用债撤单优化", "征信平台升级支持查询信用记录", "新增普通交易，只讨论信用交易",
    "期货合约展期批量展期优化", "期权交易支持批量交易，信用交易升级", "公司融资规模统计",
  ]) {
    assert.notEqual(classifyBusiness({ text: title }).businessLine, "margin", title);
    assert.equal(boost("industry", title, ""), false, title);
  }
  assert.equal(classifyBusiness({ text: "信用交易", category: "margin" }).businessLine, "margin");
  assert.equal(boost("margin", "信用交易全新改版", ""), false);
  assert.equal(boost("cross", "信用交易尚未支持科创板盘后委托", ""), false);
});

test("非业务动作不借用同稿中其他板块的上线信息", () => {
  for (const body of [
    "新增投顾工作台", "新增期货合约试算", "尚未上线身份核验。另已新增投顾工作台",
    "基金账户新增自动还款", "账户诊断升级。建议开通自助展期", "请关注下载 APP 了解最新动态",
  ]) {
    assert.equal(boost("margin", "两融标的证券调整提醒", body), false, body);
    assert.equal(boost("margin", "融资余额统计", body), false, body);
  }
  assert.equal(boost("cross", "中国证券金融公司发布年度报告", ""), false);
  assert.equal(boost("margin", "关于警惕假冒平台的公告", "身份核验尚未上线。投顾工作台升级"), false);
});
