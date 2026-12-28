// 券商内容的稳定主归属、业务子类和两融展示优先级。模型可以建议，最终由这里的词典裁决。

export const BUSINESS_LINES = [
  { key: "margin", label: "融资融券" },
  { key: "wealth", label: "财富管理" },
  { key: "terminal", label: "交易终端" },
  { key: "organization", label: "经营组织" },
  { key: "industry", label: "行业观察" },
] as const;

export const MARGIN_SUBTOPICS = [
  { key: "quota_rate", label: "额度与利率", priority: "P0" },
  { key: "rules_targets", label: "规则与标的", priority: "P0" },
  { key: "product_feature", label: "产品与功能", priority: "P1" },
  { key: "peer_data", label: "同业数据", priority: "P3" },
  { key: "education_marketing", label: "投教营销", priority: "P2" },
  { key: "other", label: "其他", priority: "P2" },
] as const;

export const WEALTH_SUBTOPICS = [
  { key: "product_shelf", label: "产品与货架" },
  { key: "advisory_allocation", label: "投顾与配置" },
  { key: "segment_acquisition", label: "客群与获客" },
  { key: "operating_data", label: "经营数据" },
  { key: "education", label: "投教内容" },
  { key: "other", label: "其他" },
] as const;

export const BUSINESS_PRIORITIES = ["P0", "P1", "P2", "P3"] as const;
export const BUSINESS_LINE_KEYS = ["margin", "wealth", "terminal", "organization", "industry"] as const;
export const BUSINESS_SUBTOPIC_KEYS = [
  "quota_rate", "rules_targets", "product_feature", "peer_data", "education_marketing",
  "product_shelf", "advisory_allocation", "segment_acquisition", "operating_data", "education", "other",
] as const;

export type BusinessLine = (typeof BUSINESS_LINES)[number]["key"];
export type MarginSubTopic = (typeof MARGIN_SUBTOPICS)[number]["key"];
export type WealthSubTopic = (typeof WEALTH_SUBTOPICS)[number]["key"];
export type BusinessSubTopic = MarginSubTopic | WealthSubTopic;
export type BusinessPriority = (typeof BUSINESS_PRIORITIES)[number];

export interface BusinessClassification {
  businessLine: BusinessLine;
  subTopic: BusinessSubTopic | null;
  priority: BusinessPriority | null;
}

/** L1/L2/L3 可直接认定两融；L4 只是弱信号，必须有已有两融分类佐证。 */
export const MARGIN_SIGNALS = {
  L1: /融资融券|两融|信用账户|信用业务|证券金融|转融通/i,
  L2: /担保品|标的证券|维持担保|保证金比例|折算率|融资利率|融券利率|融资额度|融券额度|融资余额|融券余额|融资规模|融券卖出/i,
  L3: /融资开户|融资交易|融券交易|融资负债|融资合约|融券合约|融资辅助/i,
  L4: /融资买入|信用交易|杠杆交易/i,
} as const;

const MARGIN_SUBTOPIC_RULES: ReadonlyArray<readonly [Exclude<MarginSubTopic, "other">, RegExp]> = [
  ["product_feature", /(?<![A-Za-z])APP(?![A-Za-z])|客户端|功能|系统|平台|产品|工具|计算器|智能|线上|网上预约|自助|入口|查询|办理|上线/i],
  ["quota_rate", /额度|利率|费率|保证金比例|降息|收费|成本/i],
  ["rules_targets", /规则|标的|担保品|折算率|维持担保|保证金|平仓|展期|转融通|监管|风控|适当性|合同|合约|风险/i],
  ["peer_data", /同业|融资余额|融券余额|两融余额|市场概况|每日观察|数据日报|周报|月报|日报|统计|规模|排名|数据/i],
  ["education_marketing", /投教|课堂|学堂|百问|指南|攻略|科普|大赛|活动|直播|营销|推广|开户有礼|图解|知识|入门/i],
];

const WEALTH_SUBTOPIC_RULES: ReadonlyArray<readonly [Exclude<WealthSubTopic, "other">, RegExp]> = [
  ["education", /投教|课堂|学堂|百问|指南|攻略|科普|图解|知识|入门|防诈|反洗钱|风险揭示/i],
  ["operating_data", /经营数据|保有规模|AUM|营收|净利润|市占率|排名|年报|季报|销售规模|客户数/i],
  ["segment_acquisition", /客群|客户分层|获客|拉新|转化|投资者运营|客户经营|高净值|年轻客户|银发|养老客群/i],
  ["advisory_allocation", /投顾|资产配置|组合|定投|配置|顾问/i],
  ["product_shelf", /产品货架|产品体系|基金|ETF|理财|发行|代销|公募|私募|固收|保险|养老金|产品/i],
];

const WEALTH_SIGNAL = /财富管理|基金投顾|买方投顾|财富账户|产品货架|资产配置|客户陪伴|财富客户|理财师|基金销售|基金代销|公募投顾|私人财富|家族办公室|投顾/i;
const TERMINAL_SIGNAL = /交易终端|行情终端|交易客户端|交易系统|智能交易|量化交易|QMT|PB系统|(?<![A-Za-z])APP(?![A-Za-z])|客户端|网上交易|手机证券|信创|鸿蒙/i;
const ORGANIZATION_SIGNAL = /经营组织|企业文化|公司文化|品牌|获奖|喜报|获评|排名|党建|公益|招聘|战略合作|签约|人事|高管|董事长|总经理|社会责任|员工|慰问|清廉|廉洁|ESG|营收|净利润|年报|季报|收购|并购/i;

// 标题、正文和模型标签可能各自提到不同业务。只用相邻的业务与动作作出优先判断。
const ACCOUNT = /(?:^|\s)(?:来源[:：]?\s*)?[\u4e00-\u9fff]{2,10}证券(?:证券金融|信用业务|融资融券|财富管理|金融科技|科技金融)(?=\s|[:：]|基于|发布|表示|指出|介绍|撰文|$)/gu;
const DOWNLOAD = /(?:请|可|建议)?(?:通过)?(?:登录|下载|打开|关注|扫描二维码下载)[^\n，,。；;]{0,16}(?:app|客户端)(?=\s*(?:了解|查阅|查看|获取|查询|下载|关注|[。；;，,\n]|$))[^\n，,。；;]{0,30}/giu;
const UNRELATED = /(?:不涉及|不适用于|不含|不包括|不提供|不支持)(?:融资融券|两融|信用账户)(?:业务|交易|服务)?(?=[。\n，,；;\s]|$)/gu;
const DISCLAIMER = /(?:风险提示|风险揭示|免责声明|温馨提醒|特别提示)\s*[:：]\s*(?:[^。！？；\n]{0,52})?(?:融资融券|两融|信用交易)(?:业务|交易|投资)?(?:具?有|存在|面临|的)?(?:较高|较大|一定|高|特殊|杠杆)?风险[^。！？；\n，,]*(?:[,，](?:详情|具体|请)[^。！？；\n，,]{0,30}(?:风险揭示|谨慎参与)[^。！？；\n，,]*)?/gu;
const OTHER_MARKET = /普通交易|普通账户|基金账户|理财账户|期货|期权|外汇|保证金外汇|贵金属|虚拟货币|合约交易所|信用卡|信用债|融资租赁|股权融资|债券融资|企业融资|银行贷款|新增贷款/;
const COMPANY_FUNDING = /(?:公司|集团|企业|创投|创业|生态|产业|项目|初创|科创|本轮|本次发行|上市主体|社会|行业直接).{0,32}融资(?:规模|额度|利率|余额)|社会融资规模/;
const EXPLICIT = /融资融券|两融|信用账户|信用持仓|信用委托|融资合约|融券合约|融券卖出|券源预约|卖券还款|买券还券|维持担保|转融通/;
const ROUTINE_DATA = /(?:融资|融券|两融)余额.{0,8}(?:统计|日报|周报|月报|快报|播报|排行|创(?:新|历史)高)|数据(?:日|周|月)报|(?:两融|融资融券)(?:日报|周报|月报|早报|晚报|快报|速递|每日观察|余额.{0,6}(?:日报|周报|统计|播报|每日速读|每日跟踪|数据快报|早报))|(?:融资|融券|两融)余额.{0,10}(?:环比|同比|上升|下降|增长|回升|截至)|(?:两融|融资融券)(?:交易)?数据(?:简报|汇总|统计|速览)|每日两融/;
const LESSON = /投教(?:课堂|小课堂|专栏|知识|案例|基础|科普)|投教$|基础知识|百问百答|业务问答|知识问答|小课堂|学习园地|投资者教育|开户有礼|限时(?:活动|报名)|基础概念|图解|操作指南|常见(?:问题|解答)/;
const UNCERTAIN = /尚未|并未|未(?:支持|能|上线|新增|披露|启用|增加|优化|开通|开放|推出|提供|调整|实现|变更|修订|接入)|暂不|暂缓|不支持|不涉及|不再|没有|取消|撤销|撤回|暂停|停止|下线|敬请期待|假冒|冒用|仿冒|冒充|据传|传言|模拟|假设|建议|期待|有望|可借鉴|是否|能否|希望|拟于|即将|拟(?:新增|上线|支持|推出|调整)|计划(?:新增|上线|推出|调整)/;
// APP 公告常将“信用账户”简写为“信用”。仅接证券操作，不匹配征信、信用卡或笼统的改版。
const CREDIT_OPERATION = /信用(?:智能条件单|条件单|网格条件单|批量交易|集中度查询|合约(?:展期|查询)|资产负债|大宗(?:交易|业务)|新股申购|银证转账|现金还款|卖出撤单|投资账单|历史成交|负债|授信额度)|融资定价买入条件单|专项融资买入|专项融券|还款还券|可融券查询|合约展期批量展期/;
const CREDIT_DETAIL = /融券专区|条件单|试算|测算|月度结息|买卖点|持仓|委托|批量(?:卖出|交易|撤单)|信用转账|现金还息|负债|成交|撤单|盈亏|融资可用|融券可用|合约|拆单|维保比例|适当性(?:管理|匹配)|新股申购|盘后|利息券|涨跌停价格|卖券还息|网格交易|北交所/;
const CREDIT_SCREEN = /两融专区|信用(?:账户|交易)首页|持仓|止盈止损|转股|批量买|拆单|还息|仅还利息|申购新股|预约打新|成交(?:提醒|记录|汇总)|账户分析|BS点|算法交易|闪电下单|盈亏|涨跌停价|估算|维保比例|倒计时|合约展期|还款(?:方式|顺序)|券源|自动还款/i;
const PRACTICE = /客户分层.{0,14}(?:触达|到期回访|回访闭环|追保通知)|(?:客户|账户)分群.{0,12}(?:到期提醒|差异化服务)/;
const ACTION = /新增|上线|增加|启用|推出|试点|升级|接入|优化|支持|改版|引入|开通/;
const TOOL = /自动预警|试算|测算|计算器|自助(?:还款|查询|办理|展期)|(?:批量|在线|一键|自助)(?:展期|办理|还款|撤单|划转|提交|买入|卖出)|折算率查询|身份核验|反诈系统|自动拦截|持仓诊断|投顾工作台|审批流程|利息券|券源预约|预约融券|担保品划转|负债查询|合约查询|信用打新|条件单|网格交易|信用大宗交易|盘后委托|追保提醒|授信申请|还款顺序|个股交易明细|维保比例预警|信用账单/;
function creditOperation(clause: string): boolean {
  if (CREDIT_OPERATION.test(clause)) return true;
  if (!ACTION.test(clause)) return false;
  if ((EXPLICIT.test(clause) || /信用业务/.test(clause)) && CREDIT_SCREEN.test(clause)) return true;
  const i = clause.indexOf("信用交易");
  if (i >= 0 && CREDIT_DETAIL.test(clause.slice(Math.max(0, i - 12), i + 22))) return true;
  return /信用账单.{0,8}改版|信用新增已清仓股票查询/.test(clause);
}

const POLICY = /(?:调整|修订|变更|降低|上调|下调|改革|新增).{0,12}(?:准入规则|业务规则|折算率计算方式|计算机制|保证金比例|融资利率|展期条件|风险测评要求|集中度限制|授信标准)|(?:展期条件|风险测评要求|准入规则|融资利率|业务规则|折算率计算方式|保证金比例|集中度限制|授信标准)(?:将|正式)?(?:下调|上调|调整|变更|修订|降低|提高)/;

function substantialAction(clause: string): boolean {
  if (UNCERTAIN.test(clause) || (OTHER_MARKET.test(clause) && !EXPLICIT.test(clause))) return false;
  if (POLICY.test(clause) || PRACTICE.test(clause) || (ACTION.test(clause) && creditOperation(clause))) return true;
  const hit = TOOL.exec(clause);
  if (!hit) return false;
  const left = Math.max(0, hit.index - 18);
  const right = hit.index + hit[0].length;
  return ACTION.test(clause.slice(left, hit.index)) || ACTION.test(clause.slice(right, right + 10));
}

export function hasBusinessChange(text: string): boolean {
  return text.normalize("NFKC").split(/[。！？!?；;，,\n]/u).some(substantialAction);
}

/** 不改原文。消除署名与格式化风险告知，保留含明确两融操作的同文其他段落。 */
export function marginContext(text: string, categorized: boolean) {
  const raw = text.normalize("NFKC").trim();
  const clean = raw.replace(ACCOUNT, " ").replace(DISCLAIMER, " ").replace(UNRELATED, " ")
    .replace(DOWNLOAD, (line) => EXPLICIT.test(line) || TOOL.test(line) ? line : " ").trim();
  const parts = clean
    .replace(/((?:优化信用交易|信用交易(?:升级|全新升级|优化|更新)))[，,]\s*(?=支持批量(?:卖出|交易|撤单))/gu, "$1 ")
    .split(/[。！？!?；;，,\n]/u);
  const substance: string[] = [];
  let excluded = raw !== clean;
  for (const part of parts) {
    if ((OTHER_MARKET.test(part) || COMPANY_FUNDING.test(part)) && !EXPLICIT.test(part)) {
      excluded = true;
      continue;
    }
    if (EXPLICIT.test(part) || creditOperation(part) || MARGIN_SIGNALS.L1.test(part) || MARGIN_SIGNALS.L2.test(part)
        || MARGIN_SIGNALS.L3.test(part) || (categorized && MARGIN_SIGNALS.L4.test(part))) substance.push(part);
  }
  const title = clean.split("\n", 1)[0] ?? "";
  const signal = substance.length > 0;
  // 连续的标题和说明中可以先给业务名称，下一句再讲功能，但不能从另一项业务借变化。
  const standalone = signal && parts.some(part => !/普通账户|普通交易|理财产品|基金账户|期权|期货|信用债/.test(part)
    && /担保品|合约|授信|展期|折算率|券源|还券|信用交易|还款|维保比/.test(part) && substantialAction(part));
  const update = substance.some(substantialAction) || standalone;
  const denied = !update && substance.some(part => UNCERTAIN.test(part));
  const topic = substance.join("\n");
  const relevant = signal || (categorized && !excluded && !!clean);
  const reference = !update && (ROUTINE_DATA.test(title) || LESSON.test(title) || denied || /信用交易(?:全新)?(?:改版|升级|更新)/.test(title));
  const feature = update && substance.some(part => ACTION.test(part) && !UNCERTAIN.test(part) && creditOperation(part));
  const explicit = substance.some(part => EXPLICIT.test(part) || /保证金比例|担保品|转融通|融资买入/.test(part));
  return { clean, title, topic, signal, relevant, update, reference, feature, explicit };
}

function marginSubTopic(text: string, title: string, topic: string, update: boolean, feature: boolean): { subTopic: MarginSubTopic; priority: BusinessPriority } {
  let matched: MarginSubTopic;
  if (update && PRACTICE.test(topic)) matched = "other";
  else if (!update && LESSON.test(title)) matched = "education_marketing";
  else if (!update && ROUTINE_DATA.test(title)) matched = "peer_data";
  else if (POLICY.test(title) && !TOOL.test(title)) matched = /融资利率|保证金比例|授信标准/.test(title) ? "quota_rate" : "rules_targets";
  else if (feature || (update && TOOL.test(text))) matched = "product_feature";
  else matched = MARGIN_SUBTOPIC_RULES.find(([, pattern]) => pattern.test(topic || text))?.[0] ?? "other";
  return { subTopic: matched, priority: MARGIN_SUBTOPICS.find((x) => x.key === matched)!.priority };
}

function wealthSubTopic(text: string): WealthSubTopic {
  return WEALTH_SUBTOPIC_RULES.find(([, pattern]) => pattern.test(text))?.[0] ?? "other";
}

/** 主归属固定按 margin → wealth → terminal → organization → industry 单选。 */
export function classifyBusiness(input: { text: string; category?: string | null; tags?: readonly string[] }): BusinessClassification {
  const raw = input.text.trim();
  const tags = input.tags ?? [];
  const taggedMargin = input.category === "margin" || tags.some((tag) => ["融资融券", "两融业务", "信用账户", "担保品/风控"].includes(tag));
  const context = marginContext(raw, taggedMargin);
  const text = context.clean;
  if (context.relevant) return { businessLine: "margin", ...marginSubTopic(context.clean, context.title, context.topic, context.update, context.feature) };
  if (input.category === "wealth" || WEALTH_SIGNAL.test(text) || tags.includes("财富管理")) {
    return { businessLine: "wealth", subTopic: wealthSubTopic(text), priority: null };
  }
  if (input.category === "fintech" || TERMINAL_SIGNAL.test(text)) return { businessLine: "terminal", subTopic: null, priority: null };
  if (ORGANIZATION_SIGNAL.test(text)) return { businessLine: "organization", subTopic: null, priority: null };
  return { businessLine: "industry", subTopic: null, priority: null };
}

export function isBusinessLine(value: unknown): value is BusinessLine {
  return typeof value === "string" && (BUSINESS_LINES as readonly { key: string }[]).some((x) => x.key === value);
}

export function isBusinessSubTopic(value: unknown): value is BusinessSubTopic {
  return typeof value === "string" && [...MARGIN_SUBTOPICS, ...WEALTH_SUBTOPICS].some((x) => x.key === value);
}

export function isBusinessPriority(value: unknown): value is BusinessPriority {
  return typeof value === "string" && (BUSINESS_PRIORITIES as readonly string[]).includes(value);
}
