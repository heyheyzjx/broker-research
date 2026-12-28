import { hasBusinessChange, marginContext } from "./business-taxonomy.ts";

// 精选的门槛。评分标准本身写在 prompts/selection-score.md；这里只决定“多少分算入选”。
// 每篇资料由评分模型独立打两次分（0–100），两次之和 ≥ 2 × 门槛才成为精选候选；
// 确认新闻身份与新增价值后，由发布规则决定展示（见 docs/selection.md），卡片上显示两次的平均分。
// 门槛按信源分级区分：官方一手信源的门槛低一些，媒体和个人的高一些；信源类别再把某些官方信源的门槛抬高。
// 改了门槛或评分提示词，用 scripts/eval-selection.ts 在你自己标注的样本上重跑一遍，再决定上线（见 docs/selection.md）。

export const SELECTION = {
  /**
   * 信源分级 → 入选门槛（平均分）。分级在后台“信源”里给每个源设置：
   *   T1 官方一手（官网、官方博客、机构）· T1_5 官方账号、准官方创作者 · T2 媒体与个人
   * 分级 EXCLUDE_MP 以及这里没有列出的分级，不参与精选评分（只进“全部动态”）。
   */
  thresholds: { T1: 58, T1_5: 62, T2: 74 } as Record<string, number>,
  /**
   * 信源类别 → 门槛下限。分级只说明来源是不是官方、一手；日常内容以营销或投教为主的官方信源，
   * 可在后台“信源”里给它一个类别，把门槛抬到不低于这里的数。
   * 只抬不降：分级门槛本来就更高的（媒体）不受影响。没有类别的信源只按分级。
   *   marketing_heavy 营销与投教为主的官方号
   */
  classes: {
    always_select: { label: "无条件入选（APP 版本更新等）", threshold: 0 },
    marketing_heavy: { label: "营销与投教为主的官方号", threshold: 72 },
  } as Record<string, { label: string; threshold: number }>,
  /**
   * 没入选、但平均分高于这个数的资料，也用精选的写法（内容理解：标题、摘要、推荐理由）来写，
   * 其余用更便宜的“标题摘要翻译”。
   */
  understandFloor: 48,
  /**
   * 浏览“全部动态”（网页列表、接口和 RSS 的全部模式）只出平均分不低于这个数的资料，没评上分的照常出；
   * 搜索仍覆盖全部。这是证券行业评分标准的初值，后续用标注样本校准。
   */
  browseFloor: 38,
} as const;

/** 重点业务加成：结构化步骤判定内容属于融资融券板块时，每次评分加这么多分（显示分与入选判定同步抬高；0-100 封顶）。 */
export const MARGIN_BOOST = 8;

/** 只决定是否享受两融加成。例行资讯保留普通双评分，不删除原文。 */
export function eligibleForMarginBoost(category: string | null, title: string, body: string): boolean {
  const context = marginContext(title + "\n" + body, category === "margin");
  if (context.reference || !context.relevant) return false;
  if (category !== "margin" && !context.explicit && !context.update) return false;
  // 已归入两融的防骗公告，必须另有实际启用的核验或拦截手段。
  const verified = category === "margin" && fraudPrevention(context.clean);
  if (!context.signal && !verified) return false;
  return !isRoutine(title, context.update || verified);
}

function fraudPrevention(text: string): boolean {
  return /身份核验|反诈系统|自动拦截/.test(text) && text.split(/[。！？!?；;，,\n]/u)
    .some(part => /身份核验|反诈系统|自动拦截/.test(part) && hasBusinessChange(part));
}

export function routineNotice(title: string, body: string): boolean {
  const context = marginContext(title + "\n" + body, true);
  return isRoutine(title, context.update || fraudPrevention(context.clean));
}

function isRoutine(title: string, change: boolean): boolean {
  const subject = title.normalize("NFKC").replace(/\s+/g, "");
  const list = /担保品|担保证券|充抵保证金证券|标的证券|两融标的|折算率/.test(subject)
    && /调整|调入|调出|剔除|名单更新|名单变更|新增标的/.test(subject);
  const notice = /投教小?课堂|配置研习|投资者教育专栏|停机维护|系统维护公告|休市安排/.test(subject)
    || (/假冒|冒充|冒用|非法荐股|非法证券活动/.test(subject) && /警惕|公告|声明|提醒|谨防/.test(subject));
  return (list || notice) && !change;
}
