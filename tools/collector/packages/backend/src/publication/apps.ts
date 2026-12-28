// Public APP version records from the explicit app-* source set, independently of editorial selection.
import { sql } from "../db.ts";

type AppUpdateRow = {
  id: string; title: string; url: string; published_at: Date | null; summary: string | null;
  source: string; source_id: string; config: Record<string, unknown> | null; raw: Record<string, unknown> | null;
};

function rawFields(row: AppUpdateRow): Record<string, unknown> {
  const raw = row.raw ?? {};
  const nested = raw.raw;
  return nested && typeof nested === "object" && !Array.isArray(nested)
    ? { ...raw, ...(nested as Record<string, unknown>) }
    : raw;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim()
    : typeof value === "number" && Number.isFinite(value) ? String(value) : null;
}

function queryValue(url: string, keys: string[]): string | null {
  try {
    const parsed = new URL(url);
    for (const key of keys) {
      const value = parsed.searchParams.get(key);
      if (value) return value;
    }
  } catch { /* Stored material URLs are normally absolute; metadata remains nullable otherwise. */ }
  return null;
}

export function appUpdateMetadata(row: AppUpdateRow) {
  const raw = rawFields(row);
  const config = row.config ?? {};
  const configUrl = text(config.url) ?? "";
  const appGallery = /appgallery|huawei/i.test(`${configUrl} ${row.url} ${text(raw.store) ?? ""}`);
  const store = text(raw.store) ?? text(config.store) ?? (appGallery ? "appgallery" : "app_store");
  const platform = text(raw.platform) ?? text(config.platform) ?? (store === "app_store" ? "ios" : "android");
  const storeAppId = text(raw.storeAppId) ?? text(raw.appId) ?? text(raw.trackId)
    ?? /[?&]id=(\d+)/.exec(configUrl)?.[1]
    ?? /apps\.apple\.com\/[^/]+\/app\/id(\d+)/.exec(row.url)?.[1]
    ?? /appgallery\.huawei\.com\/app\/(C\d+)/.exec(row.url)?.[1]
    ?? null;
  return {
    appKey: store === "appgallery" && row.source_id.endsWith("-appgallery")
      ? row.source_id.slice(0, -"-appgallery".length) : row.source_id,
    sourceId: row.source_id,
    store,
    platform,
    storeAppId,
    package: text(raw.package) ?? text(raw.packageName),
    version: text(raw.version) ?? text(raw.versionName) ?? queryValue(row.url, ["v", "versionName", "versionCode"]),
    versionCode: text(raw.versionCode) ?? queryValue(row.url, ["versionCode"]),
  };
}

export async function loadAppUpdates(opts: { page?: number; limit?: number } = {}) {
  const page = Math.max(1, Math.floor(opts.page ?? 1));
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 1500), 1), 2000);
  const offset = (page - 1) * limit;
  // app-* is the explicit APP registry. Other JSON feeds must not leak into the terminal dataset.
  const sourceSet = sql`s.id LIKE 'app-%'`;
  const [rows, count] = await Promise.all([
    sql<AppUpdateRow[]>`SELECT a.id, a.title, a.url, a.published_at,
      coalesce(nullif(a.excerpt,''), a.body_text) AS summary,
      s.name AS source, s.id AS source_id, s.config, a.raw
      FROM articles a JOIN sources s ON s.id = a.source_id
      WHERE ${sourceSet}
      ORDER BY a.published_at DESC NULLS LAST, a.id DESC
      LIMIT ${limit} OFFSET ${offset}`,
    sql<{ total: number }[]>`SELECT count(*) AS total
      FROM articles a JOIN sources s ON s.id = a.source_id WHERE ${sourceSet}`,
  ]);
  const total = Number(count[0]?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / limit));
  return {
    items: rows.map(r => ({
      id: r.id, title: r.title, url: r.url, source: r.source,
      publishedAt: r.published_at, summary: r.summary,
      ...appUpdateMetadata(r),
    })),
    page,
    pageSize: limit,
    total,
    pageCount,
    nextPage: page < pageCount ? page + 1 : null,
  };
}
