// A source may post the same service notice again under a new article ID. A generated headline,
// ranking score, link to the channel, shared poster or teaser alone is never proof of a repeat.
import { wechatPostUrl } from "../lib/url.ts";

export type Evidence = "post" | "body" | "feedback" | "guide";
export interface Material {
  source_id: string;
  url: string;
  guid: string | null;
  title: string;
  publishedLocal?: string | null;
  publisherName?: string | null;
  author?: string | null;
  excerpt: string | null;
  body: string | null;
  clipped: boolean;
  media: string;
  summary: string | null;
}

export function wechatAddress(value: string | null) {
  if (!value || !/^https?:\/\/mp\.weixin\.qq\.com\/s(?:\/[^/?#]+|\?)/i.test(value)) return null;
  const u = URL.parse(value);
  if (!u || u.username || u.password || u.host !== "mp.weixin.qq.com") return null;
  // Multiple, conflicting copies of an identity field are ambiguous.
  if (["__biz", "mid", "idx"].some((k) => new Set(u.searchParams.getAll(k)).size > 1)) return null;
  const post = wechatPostUrl(value);
  if (post) return post;
  return /^\/s\/[a-zA-Z0-9_-]+$/.test(u.pathname) ? u.pathname : null;
}

// Keep numbers, minus signs, qualifiers, case, and word boundaries. Remove formatting between
// Chinese characters, not arbitrary whitespace from identifiers, prices or numeric expressions.
function clean(raw: string | null) {
  return (raw ?? "")
    .normalize("NFKC")
    .replace(/[\u200b\u2060\ufeff]/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "")
    .trim();
}
function heading(title: string) {
  return clean(title)
    .replace(/[!。]+$/gu, "")
    .replace(/[「」【】]/gu, "")
    .replace(/^(?:重发|转发|转载)[ :|丨·]+/, "");
}
const series =
  /(?:第?[零〇一二两三四五六七八九十百千\d]+[期讲集篇辑章回课问号季]|[（(][上中下续零〇一二两三四五六七八九十百千\d]+[）)]|[上下]篇|系列|连载|每日|每周|每月|日报|周报|月报|早报|晚报|早参|午评|收评|复盘|日历|行情|快讯|策略|答题|竞赛|直播|研报|活动)/u;
const numbered =
  /(?:第[零〇一二两三四五六七八九十百千]+|[上下中]集|[零〇一二两三四五六七八九十百千]+[月日年]|[零〇一二两三四五六七八九十百千]+(?=[:、号])|[零〇一二两三四五六七八九十百千]+$)/gu;
const update =
  /(?:新增|变更|变动|更新|上调|下调|调整|修订|新版|升级|改版|纠正|更正|版本|暂停|恢复|恢复办理|停止|下线|上线|优化|取消|启用|施行|生效|截至|截止|限时|延期|变为|改为|不再|首次|补充通知)/u;
const feedback = /(?:意见|反馈|留言|读者来信|您的(?:声音|心声|建议)|欢迎.{0,6}建议|提出.{0,5}建议)/u;
// We only generalize across differently worded invitations to comment on the subscription product.
const reader =
  /邀请|欢迎|诚邀|征求|提出|读者|用户|订阅|客户|您的|意见(?:与|和)?建议|意见反馈|反馈意见|意见征集|意见箱/u;
const publication = /资讯|本刊|推送|本号内容|订阅内容|栏目内容|资讯产品/u;
const excluded =
  /问卷|有奖|抽奖|投诉|举报|征集活动|调查|奖励|报名|征求意见稿|投资建议|开户|交易系统|故障|[邮信]箱|邮件|热线|客服|电话|搬迁|营业部|权益|福利|二维码|投票|有礼|功能建议|活动|直播|联系方式|新渠道/u;
const guide = /(?:预约.{0,6}开户|开户.{0,6}预约)/u;
const instructions = /(?:指南|指引|教程|流程|操作步骤|手册|攻略|如何办理|操作说明)/u;
const details = [
  /数字证书/,
  /人脸|刷脸/,
  /日均资产/,
  /交易经验|交易经历/,
  /风险揭示/,
  /风险测评|风险评估/,
  /知识(?:测试|测评|评估|测验)/,
  /短信/,
  /黑名单/,
  /视频/,
  /身份证/,
  /电子签名|签署/,
  /征信/,
];
const qualifying = /\d+(?:[.\-:/]\d+)*(?:%|万|元|次|岁|日|年|分|月|个交易日|个月|小时|分钟)?/gu;
// A headline may retain the same number while changing a condition. Compare the direction,
// inclusion of the boundary and the measurement period. Normalize only equivalent expressions.
function periodOf(value: string, left: string) {
  if (!value.endsWith("次")) return "";
  if (/每周|一周|单周/.test(left)) return "week";
  if (/每月|单月/.test(left)) return "month";
  if (/每天|每日|一天|单日/.test(left)) return "day";
  return "";
}
function boundary(left: string, right: string, period: string) {
  if (/(?:未满|未达|不足|不满)$/.test(left)) return "lt";
  if (/(?:上限|最高|最多)(?:为|是|[:：])?$/.test(left)) return "le";
  if (/(?:下限|最低|最少)(?:为|是|[:：])?$/.test(left) || /年?满$/.test(left)) return "ge";
  if (/(?:不低于|不少于|至少|不小于|>=|≥)$/.test(left) || /^(?:元)?(?:以上|及以上)/.test(right)) return "ge";
  if (/(?:不高于|不超过|至多|不大于|<=|≤)$/.test(left) || /^(?:元)?(?:以下|及以下)/.test(right)) return "le";
  if (/(?:不到|低于|小于|少于|<)$/.test(left)) return "lt";
  if (/(?:高于|超过|大于|多于|>)$/.test(left)) return "gt";
  return period === "day" ? "le" : "";
}
function constraints(t: string) {
  const out = new Set<string>();
  for (const m of t.replace(/\d+项(?:投资者教育|投教)?视频/g, "").matchAll(qualifying)) {
    const left = m.input.slice(Math.max(0, m.index - 14), m.index).trimEnd();
    const right = m.input.slice(m.index + m[0].length, m.index + m[0].length + 6).trimStart();
    const period = periodOf(m[0], left);
    out.add([m[0], boundary(left, right, period), period].join(":"));
  }
  return out;
}
// When only summaries supply the name of an app, require independent mention in both cards.
// Handle both quoted names and constructions such as “通过示例甲手机 APP 办理”.
function clients(t: string) {
  const names = new Set<string>();
  for (const m of t.matchAll(/[“「《"]([^”」》"\n]{1,28})[”」》"]\s*(?:手机)?\s*(?:APP|客户端)/gi)) names.add(m[1]);
  for (const m of t.matchAll(/(?:APP(?![a-z])|客户端)/gi)) {
    const before = t.slice(Math.max(0, m.index - 48), m.index).trimEnd();
    const part = before
      .split(/[\s,。:；;、()“”「」《》"]|登录|登陆|进入|使用|通过|打开|下载|前往|安装|选择|在|经/u)
      .at(-1)!;
    const name = part.replace(/(?:手机|移动端)$/u, "");
    if (
      name.length >= 2 &&
      !/^(?:移动|证券|手机端|交易|网上交易|官方|证券公司|公司|券商|本公司|本券商|线上|网上|两融|客户端)$/u.test(name)
    )
      names.add(name);
  }
  return names;
}
// A changed exception, scope or handling channel can reverse the instructions without changing
// any of the numbers or the overall list of steps. Leave these uncertain pairs for review.
const exception =
  /免于|豁免|可免|免除|免办|跳过|略过|非必选|可选项|可选步骤|自愿|不必|不需|取消|例外|[只仅](?:接受|面向|对|供(?!参考|投资者参考|阅读参考|学习|借鉴)|支持|准许|允许)|机构客户|或机构|机构及|自然人专属|营业部|网点|电脑端|桌面端|PC端|小程序|线下|柜台|临柜|现场办理/iu;
function sameConditions(a: string, b: string) {
  if (exception.test(a) || exception.test(b)) return false;
  for (const name of clients(a)) if (!b.includes(name)) return false;
  for (const name of clients(b)) if (!a.includes(name)) return false;
  const videos = (s: string) => s.match(/(\d+)项(?:投资者教育|投教)?视频/)?.[1];
  if (videos(a) && videos(b) && videos(a) !== videos(b)) return false;
  const left = constraints(a),
    right = constraints(b);
  // A sparse third summary cannot bridge incompatible thresholds or dates.
  if (left.size !== right.size || [...left].some((x) => !right.has(x))) return false;
  return ![a, b].some(
    (t) =>
      update.test(t) ||
      /[零〇一二两三四五六七八九十百千]{1,9}[年月日万分岁次]|\d{4}年|\d+月\d+日|无需|不支持|停止受理|仅限|仅可|不得|不再|暂不|不可|不允许|改用|另行|仅适用|额外|增加|未开放|尚未|不适用|机构投资者|专业投资者|补交|补办|补充|须至|限于|明日起|今日起|下周起|暂停|迁移|新增入口|改至|改由|改成/.test(
        t,
      ),
  );
}
function invitation(t: string) {
  return (
    feedback.test(t) &&
    /订阅号|公众号|本号/.test(t) &&
    /对话[栏框窗]|消息[栏框]|输入框|直接回复|后台留言/.test(t) &&
    !excluded.test(t.replace(/不构成(?:任何)?投资建议/gu, ""))
  );
}
function steps(t: string) {
  return guide.test(t) && /融资融券|两融|信用账户/.test(t) && /手机|网上|线上|APP|移动端/i.test(t);
}
function attachments(raw: string) {
  if (!raw || raw === "[]") return "[]";
  // Ignore delivery-only WeChat CDN parameters. A different image, PDF or inline media stays different.
  try {
    const media = JSON.parse(raw);
    if (!Array.isArray(media)) return raw;
    for (const row of media) {
      if (row?.kind !== "image" || typeof row.url !== "string") continue;
      const u = URL.parse(row.url);
      if (!u || u.hostname !== "mmbiz.qpic.cn" || !/^https?:$/.test(u.protocol)) continue;
      for (const key of ["wx_fmt", "wxfrom", "wx_lazy", "wx_co", "scene"]) u.searchParams.delete(key);
      u.hash = "";
      row.url = u.toString();
    }
    return JSON.stringify(media);
  } catch {
    return raw;
  }
}
function serviceKey(t: string) {
  return t
    .replace(/网上|在线|线上/g, "网上")
    .replace(/两融/g, "融资融券")
    .replace(/操作(?=指南|指引|教程|流程)/g, "")
    .replace(/指引|教程/g, "指南");
}

// A repost may include the publisher's timestamp in the extracted page header.
// Keep the raw body intact. Only consider a full clock that can be checked against the
// source publication time. A publication time is never inferred from discovery or scoring.
function stampedCopy(body: string, title: string, material: Material) {
  const published = material.publishedLocal;
  if (!published || !/^20\d\d-\d\d-\d\d \d\d:\d\d:\d\d$/u.test(published) || body.length < 180) return null;
  const stamps = body.matchAll(
    /(?<!\d)(20\d\d)([-./年])(\d{1,2})([-./月])(\d{1,2})(日?)(\s+)(\d{1,2}):(\d\d)(?::(\d\d))?(?![\d:]|[.]\d)/gu,
  );
  let result: string | null = null;
  for (const m of stamps) {
    const [token, year, sep, month, middle, day, suffix, , hour, minute, second] = m;
    if (sep === "年" ? middle !== "月" || suffix !== "日" : middle !== sep || suffix !== "") continue;
    const clock = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")} ${hour.padStart(2, "0")}:${minute}`;
    if (second ? clock + ":" + second !== published : clock !== published.slice(0, 16)) continue;
    if (result !== null) return null;

    const before = body.slice(0, m.index);
    const after = body.slice(m.index + token.length);
    const labelled = /(?:发布时间|发布于|发表于|发文时间|发表时间|推送时间)[: ]*$/u.test(before);
    // Only recognise a standalone masthead or an explicitly labelled footer.
    // A timestamp embedded in policy language (including the opening sentence) is material.
    if (before.length > 160 && !(labelled && after.length <= 64)) return null;
    const source = clean(material.publisherName ?? null);
    const author = clean(material.author ?? null);
    // Without a publisher label require a verifiable byline or a service masthead.
    const byline = [title, source, author].filter((s) => s.length >= 2 && s.length <= 120 && before.includes(s));
    if (!labelled && !byline.length && (before.trim() || !guide.test(title) || !instructions.test(title))) return null;
    let lead = before;
    for (const name of byline.sort((a, b) => b.length - a.length)) lead = lead.replaceAll(name, "");
    lead = lead.replace(
      /微信公众号|公众号|微信号|微信|来源|原创|作者|发布于|发表于|发布时间|发文时间|发表时间|推送时间|北京时间|阅读原文|阅读更多/gu,
      "",
    );
    if (!labelled && /[\p{L}\p{N}]/u.test(lead)) return null;
    if (
      /^[\s，,。:：;；()【】\[\]·]*([至到起前后]|之[前后]|以[前后]|生效|执行|开始|截止|止|办理|实施|开放|暂停|结束|有效|启用|受理|关闭|恢复|调整|[-—~–])/u.test(
        after,
      )
    )
      return null;
    if (
      /(?:即日起|今天|今日|本日|次日|昨日|明日|明天|下周|本周|当日起|当天起|发布之日|发布日期|发文之日|推送之日|公告之日|发布日起|自发布|本月起|限时)/u.test(
        body,
      )
    )
      return null;
    result = JSON.stringify([before, sep, !!second, after]);
  }
  return result;
}

export function prepare(m: Material) {
  const address = wechatAddress(m.url);
  const guid = address && wechatAddress(m.guid);
  const accounts = new Set<string>();
  for (const link of [m.url, m.guid]) {
    if (link && wechatAddress(link)) {
      const account = new URL(link).searchParams.get("__biz");
      if (account) accounts.add(account);
    }
  }
  const title = heading(m.title);
  const body = clean(m.body);
  const excerpt = clean(m.excerpt);
  const original = [title, body || excerpt].join(" ");
  const description = original + " " + clean(m.summary);
  // Do not use a risk disclaimer or a common poster lead-in to establish a content match.
  const text = body.replace(/(?:免责声明|风险提示|以上内容仅供参考|点击阅读原文)[\s\S]*$/u, "").trim();
  const article = text.length >= 60 && !/详见(?:海报|图片|附录|附件)|扫码|见下图|点击(?:图片|海报)/.test(text);
  const variety = article ? new Set(text).size : 0;
  // Require a specific publisher topic and corroboration for text-poor service posts.
  // A summary may veto a proposed fold. It cannot establish the topic on its own.
  const topic =
    feedback.test(original) && invitation(description) && (reader.test(original) || invitation(body))
      ? "feedback"
      : guide.test(original) && instructions.test(original) && steps(description)
        ? "guide"
        : null;
  return {
    stamped:
      !m.clipped &&
      address &&
      accounts.size === 1 &&
      title.length >= 6 &&
      !update.test(title) &&
      article &&
      variety >= 55
        ? stampedCopy(body, title, m)
        : null,
    source: m.source_id,
    account: [...accounts][0],
    mixed: accounts.size > 1,
    address,
    guid,
    title,
    body,
    excerpt,
    clipped: m.clipped,
    media: attachments(m.media),
    description,
    topic,
    prose: article && variety >= 30,
    substantial: article && text.length >= 160 && variety >= 55,
    outreach:
      topic === "feedback" &&
      feedback.test(title) &&
      reader.test(title) &&
      publication.test(description) &&
      /邀请|欢迎|提出|征求|提交/.test(description) &&
      /资讯|本刊|对话[栏框窗]|订阅号|公众号/.test(title),
    key: serviceKey(title),
    series: series.test(title),
    dates: [...(title.match(qualifying) ?? []), ...(title.match(numbered) ?? [])].join("|"),
  };
}
export type Prepared = ReturnType<typeof prepare>;

export function evidence(a: Prepared, b: Prepared): Evidence | "review" | null {
  if (
    a.source !== b.source ||
    !!a.address !== !!b.address ||
    a.mixed ||
    b.mixed ||
    (a.account && b.account && a.account !== b.account)
  )
    return null;
  if (a.address && a.address === b.address) return "post";
  // A feed GUID may be recycled. Distinct complete article IDs, dates or concrete material
  // take precedence over a shared redirect GUID. A short permalink may refer to the long one.
  const redirect =
    a.address &&
    b.address &&
    (a.address.startsWith("/") || b.address.startsWith("/")) &&
    (a.address === b.guid || a.guid === b.address || (a.guid && !a.guid.startsWith("/") && a.guid === b.guid));
  if (!a.title || !b.title || a.clipped || b.clipped || a.dates !== b.dates) return null;
  const title = a.title === b.title;

  if (a.series || b.series) return null;
  if (a.body && b.body && a.body !== b.body) {
    // Identical remaining material and the same publishing account are both required.
    // A common headline, summary, cover, or a date-like string alone cannot satisfy this.
    if (
      title &&
      !a.dates &&
      a.account &&
      a.account === b.account &&
      a.stamped &&
      a.stamped === b.stamped &&
      a.media === b.media &&
      a.excerpt === b.excerpt
    )
      return a.topic === "guide" && b.topic === "guide" ? "guide" : "body";
    return null;
  }
  const sameBody = !!a.body && a.body === b.body;
  const conflicted = !sameBody && a.excerpt && b.excerpt && a.excerpt !== b.excerpt;
  if (redirect && a.media === b.media && !conflicted && (title || (sameBody && a.prose))) return "post";
  if (sameBody && a.media === b.media) {
    if (title && a.prose && (a.body.length >= 120 || a.media === "[]")) return "body";
    // A new heading is allowed only for genuinely identical, substantial publisher prose.
    if (a.substantial && (a.address || a.media === "[]") && !update.test(a.title + b.title) && !a.dates) return "body";
  }
  // Text-poor service rules apply to verified WeChat article URLs only.
  if (!a.address) return null;
  const sameService =
    !!a.topic &&
    a.topic === b.topic &&
    (a.key === b.key || (sameBody && a.body.length >= 24) || (a.outreach && b.outreach));
  if (conflicted) return null;
  if (!sameService) return title && a.title.length >= 8 ? "review" : null;
  if (!sameConditions(a.description, b.description) || a.media !== b.media) return "review";
  // Text available on just one side must not silently overwrite a change in the actual notice.
  if (
    Boolean(a.body) !== Boolean(b.body) &&
    !(a.topic === "guide" ? steps(a.body || b.body) : invitation(a.body || b.body))
  )
    return "review";
  if (
    a.topic === "feedback" &&
    ((feedback.test(a.title) && feedback.test(b.title)) || (sameBody && invitation(a.body)))
  )
    return "feedback";
  if (
    a.topic === "guide" &&
    guide.test(a.title) &&
    guide.test(b.title) &&
    details.filter((pattern) => pattern.test(a.description) && pattern.test(b.description)).length >= 4
  )
    return "guide";
  return "review";
}
