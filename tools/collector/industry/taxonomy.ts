// 证券行业的分类体系：类别、标签词表、机构（主体）名录，以及防止张冠李戴的身份词典。
export * from "./business-taxonomy.ts";
// 模型按这里的词表打标签，主题页（topics.json）按标签归类，筛选栏按类别分组。
// 类别的 key 会出现在网址里（/all?category=…），上线后就不要再改；标签和名录可以随时增减。

/**
 * 网页上的类别（筛选栏、卡片角标、RSS 分类订阅）。key 是网址和接口里的身份，上线后不要改。
 * section 是日报里的分节标题；guide 告诉结构抽取模型这一类收什么、和相邻类别的边界在哪。
 * commentary 标出评论类（教程、观点）：日报写过的事又有评论类的后续报道，只占一行快讯（报道它的信源够多时除外）。
 * 没归上类的资料在日报里放进第一个 key 为 industry 的类别所在的节。
 */
export const CATEGORIES = [
  { key: "wealth", tagColor: "indigo", label: "财富管理", section: "财富管理", guide: "投顾与基金投顾、客户分层经营、资产配置工具、财富账户与产品体系、财富管理平台/APP、客户陪伴与服务流程；纯行情观点归观点。" },
  { key: "margin", tagColor: "turquoise", label: "融资融券", section: "融资融券", guide: "两融/信用业务的系统、流程、担保品与风控、标的证券管理、APP 两融功能、转融通等；两融投教若形式内容无新意归其他。" },
  { key: "fintech", tagColor: "blue", label: "金融科技", section: "金融科技", guide: "自研系统、交易与行情终端、AI/大模型落地、数据中台/运营中台、开放 API、信创与鸿蒙适配、智能客服、合规与反欺诈技术。" },
  { key: "cross", tagColor: "violet", label: "交叉实践", section: "交叉实践", guide: "同时服务或影响两个及以上板块的具体实践：两融投顾、两融+财富账户、AI 投顾、智能两融风控、投顾赋能平台、APP 内两融账户诊断等；只涉及一个板块的归对应板块。" },
  { key: "industry", tagColor: "orange", label: "行业动态", section: "行业与监管", guide: "已发生的监管规则变化、公司经营、合作、并购、人事、处罚；新闻由当事人发帖也不变观点。" },
  { key: "insight", tagColor: "purple", label: "观点与复盘", section: "观点与复盘", guide: "解释、判断、主张、趋势回顾、同行案例复盘；讨论市场不自动归行业动态，没有具体做法的思考归这里。", commentary: true },
] as const satisfies ReadonlyArray<{ key: string; tagColor: string; label: string; feedLabel?: string; section: string; guide: string; commentary?: true }>;

/** 证券行业没有类似“新模型发布”的稳定计数，日报报头不显示重点发布数。 */
export const RELEASE: { category: string; tag: string; unit: string } | null = null;

/** 周报月报的总述可以直接写、不必在报道里找到出处的行业通用词（小写）。站名会自动算进去。 */
export const PLAIN_TERMS: readonly string[] = ["ai", "api", "app", "pb", "etf", "lof", "ipo", "ceo", "cfo", "crm", "it", "qmt", "algo", "harmonyos"];

/** 内容理解一步给每篇资料判的内容类型；评分提示词按类型给五个维度不同的权重。 */
export const ITEM_TYPES = [
  "system_launch", "feature_release", "service_practice", "product_launch",
  "regulatory", "industry_event", "research_opinion", "tutorial_explainer",
] as const;

// ── 标签词表 ────────────────────────────────────────────────────────────────────────────

/** 每篇资料的第一个标签必须是这些“分类标签”之一。 */
export const CATEGORY_TAGS = [
  "政策/监管", "行业动态", "研究/复盘", "教程/解读", "其他",
] as const;

/** 可选的主题标签。前四个对应业务板块，其余是横切视角和具体能力。 */
export const TOPIC_TAGS = [
  "财富管理", "融资融券", "金融科技", "交叉实践", "其他业务",
  "客户服务", "内部赋能", "系统建设", "APP功能", "投顾赋能", "基金投顾",
  "两融业务", "信用账户", "担保品/风控", "适当性管理", "交易系统", "数据中台",
  "运营效率", "AI应用", "智能客服", "开放API", "信创/鸿蒙", "合规科技", "账户诊断", "客户陪伴",
] as const;

/** 可选的实体标签（券商、金融科技服务商与海外机构）。 */
export const ENTITY_TAGS = [
  "中信证券", "国泰海通", "广发证券", "华泰证券", "招商证券", "中金公司", "中国银河", "中信建投", "申万宏源", "国信证券",
  "东方财富证券", "东方证券", "中泰证券", "长江证券", "方正证券", "兴业证券", "光大证券", "东吴证券", "浙商证券", "国金证券",
  "恒生电子", "同花顺", "金证股份", "财富趋势", "顶点软件", "赢时胜", "融航信息", "迅投",
  "Charles Schwab", "Fidelity", "Morgan Stanley", "Goldman Sachs", "J.P. Morgan", "Interactive Brokers", "Robinhood",
  "BlackRock", "Vanguard", "Envestnet", "Plaid", "Betterment", "Wealthfront",
] as const;

/** 模型常写的近义词，统一成词表里的写法。 */
export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  "政策": "政策/监管", "监管": "政策/监管", "法规": "政策/监管", "新规": "政策/监管", "规则变化": "政策/监管",
  "公司动态": "行业动态", "合作": "行业动态", "并购": "行业动态", "人事": "行业动态", "处罚": "行业动态",
  "研究": "研究/复盘", "复盘": "研究/复盘", "案例": "研究/复盘", "案例复盘": "研究/复盘", "同行案例": "研究/复盘",
  "教程": "教程/解读", "解读": "教程/解读", "投教": "教程/解读", "科普": "教程/解读",
  "财富": "财富管理", "理财": "财富管理", "财富管理业务": "财富管理",
  "两融": "两融业务", "信用业务": "两融业务", "证券金融": "两融业务", "融资融券业务": "两融业务",
  "信用账户体系": "信用账户", "担保品": "担保品/风控", "风控": "担保品/风控", "两融风控": "担保品/风控",
  "app": "APP功能", "客户端": "APP功能", "移动端": "APP功能", "手机app": "APP功能",
  "中后台": "内部赋能", "内控": "内部赋能", "员工赋能": "内部赋能", "监控台": "内部赋能", "驾驶舱": "内部赋能",
  "数字化": "系统建设", "数智化": "系统建设", "系统开发": "系统建设", "平台建设": "系统建设",
  "投顾": "投顾赋能", "买方投顾": "基金投顾",
  "适当性": "适当性管理", "交易终端": "交易系统", "核心交易": "交易系统",
  "数据平台": "数据中台", "数据中枢": "数据中台", "运营提效": "运营效率", "降本增效": "运营效率",
  "大模型": "AI应用", "人工智能": "AI应用", "生成式ai": "AI应用", "客服": "智能客服",
  "api": "开放API", "开放接口": "开放API", "信创": "信创/鸿蒙", "鸿蒙": "信创/鸿蒙", "harmonyos": "信创/鸿蒙",
  "合规": "合规科技", "反欺诈": "合规科技", "账户分析": "账户诊断", "陪伴服务": "客户陪伴",
};

/** 标签在读者界面的显示写法；未列出的标签直接显示原值。 */
export const TAG_DISPLAY: Readonly<Record<string, string>> = {
  "研究/复盘": "观点复盘",
  "APP功能": "APP 功能",
  "担保品/风控": "担保品与风控",
  "AI应用": "AI 应用",
  "开放API": "开放 API",
  "信创/鸿蒙": "信创 / 鸿蒙",
};

// ── 机构与主体 ──────────────────────────────────────────────────────────────────────────

/**
 * 机构主题：id → 显示名、卡片上显示的标签（null 表示只用 entity:<id> 归类）、别名。
 * aliases 给结构抽取模型看；orgNames 是机构发消息时开头用的组织名；otherNames 是官方账号、业务或产品品牌。
 * 所有这些名字都用来认出说的是哪家机构，比如把事实的主体对到发布方。
 */
export const ENTITIES: Record<string, { name: string; displayTag: string | null; aliases: string[]; orgNames?: string[]; otherNames?: string[] }> = {
  CITIC: { name: "中信证券", displayTag: "中信证券", aliases: ["CITIC", "CITIC Securities", "中信证券股份有限公司"], orgNames: ["中信证券", "中信证券股份有限公司"], otherNames: ["信e投", "中信证券证券金融"] },
  GTHT: { name: "国泰海通", displayTag: "国泰海通", aliases: ["GTHT", "国泰海通证券", "Guotai Haitong", "国泰君安", "海通证券"], orgNames: ["国泰海通", "国泰海通证券", "国泰君安", "海通证券"], otherNames: ["国泰海通君弘", "国泰君安君弘", "e海通财"] },
  GFSEC: { name: "广发证券", displayTag: "广发证券", aliases: ["GFSEC", "GF Securities", "广发证券股份有限公司"], orgNames: ["广发证券", "广发证券股份有限公司"], otherNames: ["广发易淘金", "易淘金", "广发证券财富管理部"] },
  HTSC: { name: "华泰证券", displayTag: "华泰证券", aliases: ["HTSC", "Huatai Securities", "华泰证券股份有限公司"], orgNames: ["华泰证券", "华泰证券股份有限公司"], otherNames: ["涨乐财富通", "华泰证券AI涨乐", "涨乐省心投"] },
  CMS: { name: "招商证券", displayTag: "招商证券", aliases: ["CMS", "China Merchants Securities", "招商证券股份有限公司"], orgNames: ["招商证券", "招商证券股份有限公司"], otherNames: ["招商证券智远理财", "智远理财", "E招投"] },
  CICC: { name: "中金公司", displayTag: "中金公司", aliases: ["CICC", "中金", "中国国际金融股份有限公司", "China International Capital Corporation"], orgNames: ["中金公司", "中金公司CICC", "中国国际金融股份有限公司"], otherNames: ["中金财富", "中金财富微服务"] },
  CGS: { name: "中国银河", displayTag: "中国银河", aliases: ["CGS", "中国银河证券", "银河证券", "China Galaxy Securities"], orgNames: ["中国银河", "中国银河证券", "中国银河证券股份有限公司"], otherNames: ["中国银河证券财富管理", "中国银河证券证券金融"] },
  CSC: { name: "中信建投", displayTag: "中信建投", aliases: ["CSC", "中信建投证券", "China Securities"], orgNames: ["中信建投", "中信建投证券", "中信建投证券股份有限公司"], otherNames: ["蜻蜓点金", "中信建投优问", "中信建投基金投顾"] },
  SWHY: { name: "申万宏源", displayTag: "申万宏源", aliases: ["SWHY", "申万宏源证券", "Shenwan Hongyuan"], orgNames: ["申万宏源", "申万宏源证券", "申万宏源证券有限公司"], otherNames: ["申万宏源大赢家", "申万宏源财富管理", "申万宏源证券金融"] },
  GXZQ: { name: "国信证券", displayTag: "国信证券", aliases: ["GXZQ", "Guosen Securities", "国信证券股份有限公司"], orgNames: ["国信证券", "国信证券股份有限公司"], otherNames: ["金太阳", "国信金太阳", "国信鑫投顾"] },
  EMSEC: { name: "东方财富证券", displayTag: "东方财富证券", aliases: ["EMSEC", "东方财富", "East Money Securities", "Eastmoney Securities"], orgNames: ["东方财富证券", "东方财富证券股份有限公司"], otherNames: ["东方财富APP", "东方财富证券投教园地"] },
  DFZQ: { name: "东方证券", displayTag: "东方证券", aliases: ["DFZQ", "Orient Securities", "东方证券股份有限公司"], orgNames: ["东方证券", "东方证券发布", "东方证券股份有限公司"], otherNames: ["东方赢家", "东方微证券", "融在东方"] },
  ZTZQ: { name: "中泰证券", displayTag: "中泰证券", aliases: ["ZTZQ", "Zhongtai Securities", "中泰证券股份有限公司"], orgNames: ["中泰证券", "中泰证券股份有限公司"], otherNames: ["中泰齐富通", "齐富通", "中泰证券信用业务"] },
  CJZQ: { name: "长江证券", displayTag: "长江证券", aliases: ["CJZQ", "Changjiang Securities", "长江证券股份有限公司"], orgNames: ["长江证券", "长江证券股份有限公司"], otherNames: ["长江e号", "金长江财智版", "长江证券信用业务部"] },
  FZZQ: { name: "方正证券", displayTag: "方正证券", aliases: ["FZZQ", "Founder Securities", "方正证券股份有限公司"], orgNames: ["方正证券", "方正证券股份有限公司"], otherNames: ["小方", "方正证券小方", "方正证券信用业务"] },
  XYZQ: { name: "兴业证券", displayTag: "兴业证券", aliases: ["XYZQ", "Industrial Securities", "兴业证券股份有限公司"], orgNames: ["兴业证券", "兴业证券股份有限公司"], otherNames: ["知己理财", "优理宝", "兴融·百科"] },
  EBSCN: { name: "光大证券", displayTag: "光大证券", aliases: ["EBSCN", "Everbright Securities", "光大证券股份有限公司"], orgNames: ["光大证券", "光大证券股份有限公司"], otherNames: ["光大证券微资讯", "光大证券金阳光", "金阳光"] },
  DWZQ: { name: "东吴证券", displayTag: "东吴证券", aliases: ["DWZQ", "Soochow Securities", "东吴证券股份有限公司"], orgNames: ["东吴证券", "东吴证券股份有限公司"], otherNames: ["东吴秀财", "东吴财经通"] },
  ZSZQ: { name: "浙商证券", displayTag: "浙商证券", aliases: ["ZSZQ", "Zheshang Securities", "浙商证券股份有限公司"], orgNames: ["浙商证券", "浙商证券股份有限公司"], otherNames: ["浙商汇金谷", "汇金谷"] },
  GJZQ: { name: "国金证券", displayTag: "国金证券", aliases: ["GJZQ", "Sinolink Securities", "国金证券股份有限公司"], orgNames: ["国金证券", "国金证券股份有限公司"], otherNames: ["佣金宝", "国金证券财富管理"] },
  HUNDSUN: { name: "恒生电子", displayTag: "恒生电子", aliases: ["HUNDSUN", "Hundsun Technologies", "恒生电子股份有限公司"], orgNames: ["恒生电子", "恒生电子股份有限公司"], otherNames: ["恒生", "投资赢家", "We6", "UF3.0"] },
  THS: { name: "同花顺", displayTag: "同花顺", aliases: ["THS", "Hithink RoyalFlush", "浙江核新同花顺网络信息股份有限公司", "10jqka"], orgNames: ["同花顺", "核新同花顺", "浙江核新同花顺网络信息股份有限公司"], otherNames: ["同花顺财经", "同花顺理财", "iFinD", "问财"] },
  KINGDOM: { name: "金证股份", displayTag: "金证股份", aliases: ["KINGDOM", "Kingdom Sci-Tech", "金证科技", "深圳市金证科技股份有限公司"], orgNames: ["金证股份", "金证科技", "深圳市金证科技股份有限公司"], otherNames: ["金证", "FS2.5", "A8投资交易"] },
  TDX: { name: "财富趋势", displayTag: "财富趋势", aliases: ["TDX", "通达信", "深圳市财富趋势科技股份有限公司"], orgNames: ["财富趋势", "通达信", "深圳市财富趋势科技股份有限公司"], otherNames: ["通达信软件", "通达信行情"] },
  APEX: { name: "顶点软件", displayTag: "顶点软件", aliases: ["APEX", "Apex Software", "福建顶点软件股份有限公司"], orgNames: ["顶点软件", "福建顶点软件股份有限公司"], otherNames: ["A5核心交易", "IBLive", "WealthONE"] },
  YSS: { name: "赢时胜", displayTag: "赢时胜", aliases: ["YSS", "YSS Tech", "深圳市赢时胜信息技术股份有限公司"], orgNames: ["赢时胜", "深圳市赢时胜信息技术股份有限公司"], otherNames: ["赢时胜信息", "赢时胜AI智能体"] },
  ROHON: { name: "融航信息", displayTag: "融航信息", aliases: ["ROHON", "Rohon", "上海融航信息技术股份有限公司"], orgNames: ["融航信息", "上海融航", "上海融航信息技术股份有限公司"], otherNames: ["融航AMS", "随手易", "随心易"] },
  THINKTRADER: { name: "迅投", displayTag: "迅投", aliases: ["THINKTRADER", "ThinkTrader", "睿智融科", "北京睿智融科控股股份有限公司"], orgNames: ["迅投", "迅投ThinkTrader", "北京睿智融科控股股份有限公司"], otherNames: ["QMT", "迅投QMT", "GT统一交易"] },
  schwab: { name: "Charles Schwab", displayTag: "Charles Schwab", aliases: ["Schwab", "嘉信理财", "嘉信"], orgNames: ["Charles Schwab", "Schwab"], otherNames: ["Charles Schwab Newsroom", "thinkorswim"] },
  fidelity: { name: "Fidelity", displayTag: "Fidelity", aliases: ["Fidelity Investments", "富达投资", "富达"], orgNames: ["Fidelity", "Fidelity Investments"], otherNames: ["Fidelity Newsroom", "Fidelity Wealth"] },
  "morgan-stanley": { name: "Morgan Stanley", displayTag: "Morgan Stanley", aliases: ["摩根士丹利", "Morgan Stanley Wealth Management"], orgNames: ["Morgan Stanley", "Morgan Stanley Wealth Management"], otherNames: ["Morgan Stanley Ideas", "E*TRADE from Morgan Stanley"] },
  "goldman-sachs": { name: "Goldman Sachs", displayTag: "Goldman Sachs", aliases: ["高盛", "Goldman Sachs Group"], orgNames: ["Goldman Sachs", "The Goldman Sachs Group"], otherNames: ["Goldman Sachs Insights", "Goldman Sachs Asset Management"] },
  jpmorgan: { name: "J.P. Morgan", displayTag: "J.P. Morgan", aliases: ["JPMorgan", "JPMorgan Chase", "摩根大通"], orgNames: ["J.P. Morgan", "JPMorgan", "JPMorgan Chase"], otherNames: ["J.P. Morgan Wealth Management", "J.P. Morgan Insights"] },
  IBKR: { name: "Interactive Brokers", displayTag: "Interactive Brokers", aliases: ["IBKR", "盈透证券", "Interactive Brokers Group"], orgNames: ["Interactive Brokers", "Interactive Brokers Group"], otherNames: ["IBKR Campus", "IBKR Newsroom"] },
  robinhood: { name: "Robinhood", displayTag: "Robinhood", aliases: ["Robinhood Markets", "罗宾汉"], orgNames: ["Robinhood", "Robinhood Markets"], otherNames: ["Robinhood Newsroom", "Robinhood Gold"] },
  blackrock: { name: "BlackRock", displayTag: "BlackRock", aliases: ["贝莱德", "BlackRock Inc."], orgNames: ["BlackRock", "BlackRock Inc."], otherNames: ["BlackRock Insights", "Aladdin", "iShares"] },
  vanguard: { name: "Vanguard", displayTag: "Vanguard", aliases: ["先锋领航", "领航投资", "The Vanguard Group"], orgNames: ["Vanguard", "The Vanguard Group"], otherNames: ["Vanguard Insights", "Vanguard Advisor"] },
  envestnet: { name: "Envestnet", displayTag: "Envestnet", aliases: ["Envestnet Inc."], orgNames: ["Envestnet", "Envestnet Inc."], otherNames: ["Envestnet Wealth", "Envestnet Tamarac"] },
  plaid: { name: "Plaid", displayTag: "Plaid", aliases: ["Plaid Inc."], orgNames: ["Plaid", "Plaid Inc."], otherNames: ["Plaid Blog", "Plaid Exchange"] },
  betterment: { name: "Betterment", displayTag: "Betterment", aliases: ["Betterment LLC"], orgNames: ["Betterment", "Betterment LLC"], otherNames: ["Betterment at Work", "Betterment Advisor Solutions"] },
  wealthfront: { name: "Wealthfront", displayTag: "Wealthfront", aliases: ["Wealthfront Corporation"], orgNames: ["Wealthfront", "Wealthfront Corporation"], otherNames: ["Wealthfront Blog", "Wealthfront Advisers"] },
};

/** 摘要和标题里出现的机构，必须在原文里也出现过；相近名称使用完整称谓或明确词边界。 */
export const IDENTITY_LEXICON: ReadonlyArray<{ id: string; name: string; patterns: RegExp[] }> = [
  { id: "CITIC", name: "中信证券", patterns: [/中信证券|\bCITIC(?:\s+Securities)?\b/i, /信e投/i] },
  { id: "GTHT", name: "国泰海通", patterns: [/国泰海通|国泰君安|海通证券|\bGTHT\b|\bGuotai\s+Haitong\b|\bGuotai\s+Junan\b|\bHaitong\s+Securities\b/i] },
  { id: "GFSEC", name: "广发证券", patterns: [/广发证券|\bGFSEC\b|\bGF\s+Securities\b/i, /易淘金/i] },
  { id: "HTSC", name: "华泰证券", patterns: [/华泰证券|\bHTSC\b|\bHuatai\s+Securities\b/i, /涨乐财富通|涨乐省心投/i] },
  { id: "CMS", name: "招商证券", patterns: [/招商证券|\bCMS\b|\bChina\s+Merchants\s+Securities\b/i] },
  { id: "CICC", name: "中金公司", patterns: [/中金公司|中国国际金融|\bCICC\b|\bChina\s+International\s+Capital\b/i, /中金财富/i] },
  { id: "CGS", name: "中国银河", patterns: [/中国银河(?:证券)?|银河证券|\bCGS\b|\bChina\s+Galaxy\s+Securities\b/i] },
  { id: "CSC", name: "中信建投", patterns: [/中信建投|\bCSC\b|\bChina\s+Securities\b/i, /蜻蜓点金/i] },
  { id: "SWHY", name: "申万宏源", patterns: [/申万宏源|\bSWHY\b|\bShenwan\s+Hongyuan\b/i] },
  { id: "GXZQ", name: "国信证券", patterns: [/国信证券|\bGXZQ\b|\bGuosen\s+Securities\b/i, /金太阳/i] },
  { id: "EMSEC", name: "东方财富证券", patterns: [/东方财富证券|东方财富|\bEMSEC\b|\bEast\s*Money(?:\s+Securities)?\b/i] },
  { id: "DFZQ", name: "东方证券", patterns: [/东方证券|\bDFZQ\b|\bOrient\s+Securities\b/i, /东方赢家|东方微证券/i] },
  { id: "ZTZQ", name: "中泰证券", patterns: [/中泰证券|\bZTZQ\b|\bZhongtai\s+Securities\b/i, /齐富通/i] },
  { id: "CJZQ", name: "长江证券", patterns: [/长江证券|\bCJZQ\b|\bChangjiang\s+Securities\b/i, /长江e号/i] },
  { id: "FZZQ", name: "方正证券", patterns: [/方正证券|\bFZZQ\b|\bFounder\s+Securities\b/i, /方正证券小方/i] },
  { id: "XYZQ", name: "兴业证券", patterns: [/兴业证券|\bXYZQ\b|\bIndustrial\s+Securities\b/i, /知己理财|优理宝/i] },
  { id: "EBSCN", name: "光大证券", patterns: [/光大证券|\bEBSCN\b|\bEverbright\s+Securities\b/i, /金阳光/i] },
  { id: "DWZQ", name: "东吴证券", patterns: [/东吴证券|\bDWZQ\b|\bSoochow\s+Securities\b/i, /东吴秀财/i] },
  { id: "ZSZQ", name: "浙商证券", patterns: [/浙商证券|\bZSZQ\b|\bZheshang\s+Securities\b/i, /汇金谷/i] },
  { id: "GJZQ", name: "国金证券", patterns: [/国金证券|\bGJZQ\b|\bSinolink\s+Securities\b/i, /佣金宝/i] },
  { id: "HUNDSUN", name: "恒生电子", patterns: [/恒生电子|\bHUNDSUN(?:\s+Technologies)?\b/i] },
  { id: "THS", name: "同花顺", patterns: [/同花顺|核新同花顺|\bTHS\b|\bHithink\s+RoyalFlush\b|\bRoyalFlush\b|\b10jqka\b|\biFinD\b/i] },
  { id: "KINGDOM", name: "金证股份", patterns: [/金证股份|金证科技|深圳市金证|\bKINGDOM\b|\bKingdom\s+Sci[-\s]?Tech\b/i] },
  { id: "TDX", name: "财富趋势（通达信）", patterns: [/通达信|财富趋势|\bTDX\b/i] },
  { id: "APEX", name: "顶点软件", patterns: [/顶点软件|福建顶点|\bAPEX\b|\bApex\s+Software\b/i] },
  { id: "YSS", name: "赢时胜", patterns: [/赢时胜|\bYSS(?:\s+Tech)?\b/i] },
  { id: "ROHON", name: "融航信息", patterns: [/融航信息|上海融航|\bROHON\b/i] },
  { id: "THINKTRADER", name: "迅投 ThinkTrader", patterns: [/迅投|睿智融科|\bTHINKTRADER\b|\bQMT\b/i] },
  { id: "schwab", name: "Charles Schwab", patterns: [/嘉信理财|\bCharles\s+Schwab\b|\bSchwab\b/i, /\bthinkorswim\b/i] },
  { id: "fidelity", name: "Fidelity", patterns: [/富达投资|\bFidelity(?:\s+Investments)?\b/i] },
  { id: "morgan-stanley", name: "Morgan Stanley", patterns: [/摩根士丹利|\bMorgan\s+Stanley\b/i] },
  { id: "goldman-sachs", name: "Goldman Sachs", patterns: [/高盛|\bGoldman\s+Sachs\b/i] },
  { id: "jpmorgan", name: "J.P. Morgan", patterns: [/摩根大通|\bJ\.?\s*P\.?\s*Morgan\b|\bJPMorgan(?:\s+Chase)?\b/i] },
  { id: "IBKR", name: "Interactive Brokers", patterns: [/盈透证券|\bInteractive\s+Brokers\b|\bIBKR\b/i] },
  { id: "robinhood", name: "Robinhood", patterns: [/罗宾汉|\bRobinhood\b/i] },
  { id: "blackrock", name: "BlackRock", patterns: [/贝莱德|\bBlackRock\b/i, /\bAladdin\b|\biShares\b/i] },
  { id: "vanguard", name: "Vanguard", patterns: [/先锋领航|领航投资|\bVanguard\b/i] },
  { id: "envestnet", name: "Envestnet", patterns: [/\bEnvestnet\b/i] },
  { id: "plaid", name: "Plaid", patterns: [/\bPlaid\b/i] },
  { id: "betterment", name: "Betterment", patterns: [/\bBetterment\b/i] },
  { id: "wealthfront", name: "Wealthfront", patterns: [/\bWealthfront\b/i] },
];

/** 这些域名上的文章，发布方就是对应的机构（托管平台不算）。 */
export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [
  { entityId: "CITIC", domains: ["citics.com", "cs.ecitic.com"] },
  { entityId: "GTHT", domains: ["gtht.com", "gtja.com", "htsec.com"] },
  { entityId: "GFSEC", domains: ["gf.com.cn"] },
  { entityId: "HTSC", domains: ["htsc.com.cn", "htsc.com"] },
  { entityId: "CMS", domains: ["cmschina.com"] },
  { entityId: "CICC", domains: ["cicc.com", "cicc.com.cn"] },
  { entityId: "CGS", domains: ["chinastock.com.cn"] },
  { entityId: "CSC", domains: ["csc108.com"] },
  { entityId: "SWHY", domains: ["swhysc.com"] },
  { entityId: "GXZQ", domains: ["guosen.com.cn"] },
  { entityId: "EMSEC", domains: ["18.cn", "xzsec.com"] },
  { entityId: "DFZQ", domains: ["dfzq.com.cn"] },
  { entityId: "ZTZQ", domains: ["zts.com.cn"] },
  { entityId: "CJZQ", domains: ["cjsc.com.cn"] },
  { entityId: "FZZQ", domains: ["foundersc.com"] },
  { entityId: "XYZQ", domains: ["xyzq.com.cn"] },
  { entityId: "EBSCN", domains: ["ebscn.com"] },
  { entityId: "DWZQ", domains: ["dwzq.com.cn"] },
  { entityId: "ZSZQ", domains: ["stocke.com.cn"] },
  { entityId: "GJZQ", domains: ["gjzq.com.cn"] },
  { entityId: "HUNDSUN", domains: ["hundsun.com"] },
  { entityId: "THS", domains: ["10jqka.com.cn", "myhexin.com"] },
  { entityId: "KINGDOM", domains: ["szkingdom.com"] },
  { entityId: "TDX", domains: ["tdx.com.cn"] },
  { entityId: "APEX", domains: ["apexsoft.com.cn"] },
  { entityId: "YSS", domains: ["ysstech.com"] },
  { entityId: "ROHON", domains: ["rohon.net"] },
  { entityId: "THINKTRADER", domains: ["thinktrader.net"] },
  { entityId: "schwab", domains: ["schwab.com"] },
  { entityId: "fidelity", domains: ["fidelity.com"] },
  { entityId: "morgan-stanley", domains: ["morganstanley.com"] },
  { entityId: "goldman-sachs", domains: ["goldmansachs.com"] },
  { entityId: "jpmorgan", domains: ["jpmorgan.com", "jpmorganchase.com"] },
  { entityId: "IBKR", domains: ["interactivebrokers.com"] },
  { entityId: "robinhood", domains: ["robinhood.com"] },
  { entityId: "blackrock", domains: ["blackrock.com", "ishares.com"] },
  { entityId: "vanguard", domains: ["vanguard.com"] },
  { entityId: "envestnet", domains: ["envestnet.com"] },
  { entityId: "plaid", domains: ["plaid.com"] },
  { entityId: "betterment", domains: ["betterment.com"] },
  { entityId: "wealthfront", domains: ["wealthfront.com"] },
];

/** 原文里的这些写法也算提到了对应机构。 */
export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [
  { entityId: "CITIC", pattern: /\bcitics95548\b/i },
  { entityId: "GTHT", pattern: /\bGTHT_(?:SECURITIES|OFFICIAL)\b/i },
  { entityId: "GFSEC", pattern: /\bgf95575\b|\bGFWealth\b/i },
  { entityId: "CMS", pattern: /\bcmszylc\b/i },
  { entityId: "CICC", pattern: /\bCICC_(?:Corporation|wm)\b/i },
  { entityId: "THS", pattern: /\bths518\b/i },
];
