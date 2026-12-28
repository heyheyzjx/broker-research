// npm run demo shows the actual classifier's decisions without opening a database.
// The opt-in import is permitted only in a fresh local Compose database with unmodified fixtures.
import { isDeepStrictEqual } from "node:util";
import { BUSINESS_LINES, MARGIN_SUBTOPICS, classifyBusiness } from "@aihot/industry/business-taxonomy";
import fixture from "../industry/sources.json" with { type: "json" };

const examples = [
  { key: "extension", source: "app-demo-a-appgallery", title: "APP 上线两融合约批量展期进度查询",
    summary: "演示终端 A 在信用合约页按申请批次汇总办理结果。展开批次可以查看单笔合约状态。", tags: ["融资融券", "APP功能"], selected: true },
  { key: "targets", source: "demo-notices", title: "融资融券标的名单调整，新增生效日查询",
    summary: "公告栏用两张样表列出调入和调出项目，按生效日筛选，便于核对两期差异。", tags: ["融资融券", "标的证券"], selected: true },
  { key: "grid", source: "app-demo-b-appgallery", title: "交易终端支持网格交易的暂停与恢复",
    summary: "演示终端 B 的策略清单新增暂停和恢复按钮，确认页展示本次操作影响的任务。", tags: ["APP功能", "交易终端"], selected: true },
  { key: "contract", source: "demo-brief", title: "两融小课堂（第一期）如何查看信用合约",
    summary: "简报通讯用一条虚构合约演示如何阅读到期日、合约编号和办理状态，便于区分投教与产品更新。", tags: ["融资融券", "投资者教育"], selected: false },
  { key: "orders", source: "app-demo-c-appgallery", title: "交易终端新增条件单撤单确认和委托筛选",
    summary: "演示终端 C 可以按委托状态筛选条件单。点击撤单后，确认页会显示触发条件和委托数量。", tags: ["APP功能", "交易终端"], selected: false },
];

export const cases = examples.map(entry => ({
  ...entry, id: `brief-demo-${entry.key}`, title: `【虚构示例】${entry.title}`,
  ...classifyBusiness({ text: `${entry.title} ${entry.summary}`, tags: entry.tags }),
}));

export function localDemoAddress(env: NodeJS.ProcessEnv) {
  const input = env.DATABASE_URL ?? "";
  if (!/^postgres(?:ql)?:\/\/brief(?::[0-9a-f]+)?@db:5432\/news_brief_demo$/.test(input)) {
    throw new Error("需要本地演示容器的专用数据库。");
  }
  if (env.COLLECT_ENABLED !== "false" || env.MODEL_CALLS_ENABLED !== "false" ||
      Object.entries(env).some(([key, value]) => key.endsWith("_ENABLED") && value === "true")) {
    throw new Error("仅支持已关闭外部操作的本地演示容器。");
  }
}

async function importExamples() {
  localDemoAddress(process.env);
  const { closeDb, sql } = await import("@aihot/backend/db");
  try {
    const { publishArticleTx } = await import("@aihot/backend/publication/publish");
    const count = await sql.begin(async tx => {
      await tx`LOCK TABLE sources, articles IN SHARE ROW EXCLUSIVE MODE NOWAIT`;
      const [db] = await tx`SELECT current_database() AS db, current_user AS role`;
      if (db?.db !== "news_brief_demo" || db.role !== "brief") throw new Error("需要专用演示库。");
      const sources = await tx`SELECT id, name, kind, enabled, config, site_fulltext, syndicate_fulltext,
        owner_entity_id, tier, participation_mode, tags, interval_minutes FROM sources`;
      if (sources.length !== fixture.sources.length || !fixture.sources.every(s =>
        s.enabled === false && s.name.startsWith("示例 · ") && s.site_fulltext === false && s.syndicate_fulltext === false &&
        isDeepStrictEqual({ ...sources.find(row => row.id === s.id) }, { ...s, owner_entity_id: null }))) {
        throw new Error("只可在保留原始示例信源的库中导入。");
      }
      const rows = await tx`SELECT id, url, title FROM articles LIMIT ${cases.length + 1}`;
      if (rows.length === cases.length && cases.every(c => rows.some(r =>
          r.id === c.id && r.url === `https://read.example.invalid/${c.key}` && r.title === c.title))) return 0;
      if (rows.length) throw new Error("已有其他或不完整的资料，已取消导入。");
      for (const [i, item] of cases.entries()) {
        const { id, title, summary, businessLine, subTopic, priority, tags, selected } = item;
        const at = new Date(Date.now() - (i + 1) * 900_000);
        const category = businessLine === "margin" ? "margin" : "fintech";
        const reason = subTopic === "product_feature" ? "同一批申请里也可能有不同结果，批次汇总和单笔状态值得分开比较。"
          : subTopic === "rules_targets" ? "核对名单时同时查看变更内容与生效日期，可以区分已生效和待生效的调整。"
          : "暂停与恢复是两个不同的操作，适合对照各终端在确认页展示的信息。";
        await tx`INSERT INTO articles(id, source_id, identity_key, url, title, discovered_at, timeline_at,
            published_at, revision, body_status, processing_state, grouping_status, grouped_at, body_text, excerpt)
          VALUES (${id}, ${item.source}, ${id}, ${`https://read.example.invalid/${item.key}`}, ${title}, ${at}, ${at},
            ${at}, 1, 'ok', 'analyzed', 'complete', ${at}, ${summary}, ${summary})`;
        // The classification is computed. Fictional editorial picks carry no model score.
        await tx`INSERT INTO analyses(article_id, input_revision, origin, relevance, category, business_line,
            sub_topic, priority, tags, title_zh, summary_zh, reason_zh, score, selected, output)
          VALUES (${id}, 1, 'rule', 'pass', ${category}, ${businessLine}, ${subTopic}, ${priority}, ${tags},
            ${title}, ${summary}, ${selected ? reason : null}, NULL, ${selected},
            ${tx.json({ scope: "single", demo: true })})`;
        const record = await publishArticleTx(tx, id, { releasedAt: at });
        if (record?.selected !== selected || record.visibility !== "public") throw new Error("演示发布校验失败。");
      }
      return cases.length;
    });
    console.log(`已新增 ${count} 篇虚构示例。未启用采集或模型。`);
  } finally { await closeDb(); }
}

if (import.meta.main) {
  if (process.argv.length === 2) {
    console.table(cases.map(item => ({
      示例: item.title, 业务: BUSINESS_LINES.find(line => line.key === item.businessLine)?.label,
      子类: MARGIN_SUBTOPICS.find(topic => topic.key === item.subTopic)?.label ?? "—", 优先级: item.priority ?? "—",
    })));
  } else if (process.argv.length === 3 && process.argv[2] === "--write-local-demo") {
    try { await importExamples(); }
    catch { console.error("示例导入中止。请使用全新本地演示库、默认信源和关闭外部操作的配置，详见 docs/deploy.md。"); process.exitCode = 1; }
  } else {
    console.error("用法 npm run demo，或在本地演示容器内指定 --write-local-demo。");
    process.exitCode = 1;
  }
}
