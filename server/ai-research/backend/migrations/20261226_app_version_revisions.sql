-- PostgreSQL 16+. 当前记录仍由 app_versions 提供。这里只存变更前的原件。
-- 先备份，按主站手工迁移流程执行一次。异常、重复执行、超时均整笔回滚。
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '20s';
SET LOCAL TIME ZONE 'UTC';
SET LOCAL search_path = pg_catalog, public;

CREATE TABLE public.app_version_revisions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- 不能级联删除。原行被移除后仍能按原 ID 核查。
    app_version_id integer NOT NULL,
    change_type text NOT NULL CHECK (change_type IN ('legacy', 'superseded', 'removed')),
    archived_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    app_key text,
    store text,
    platform text,
    external_version_id text,
    store_app_id text,
    package text,
    broker text,
    app_name text,
    version text,
    version_code text,
    published_at timestamp,
    url text,
    notes text,
    last_observed_at timestamp
);
CREATE INDEX app_version_revisions_lookup ON public.app_version_revisions (app_version_id, id DESC);

CREATE FUNCTION public.archive_app_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    INSERT INTO public.app_version_revisions (
        app_version_id, change_type, app_key, store, platform, external_version_id,
        store_app_id, package, broker, app_name, version, version_code,
        published_at, url, notes, last_observed_at
    ) VALUES (
        OLD.id, CASE WHEN TG_OP = 'DELETE' THEN 'removed' ELSE 'superseded' END,
        OLD.app_key, OLD.store, OLD.platform, OLD.external_version_id, OLD.store_app_id,
        OLD.package, OLD.broker, OLD.app_name, OLD.version, OLD.version_code,
        OLD.published_at, OLD.url, OLD.notes, OLD.last_observed_at
    );
    RETURN NULL;
END;
$$;

-- 与旧历史的复制处于同一写入边界。最近观察时间、抽取进度和载荷变化均不新增版本。
CREATE TRIGGER app_version_archive_change
AFTER UPDATE OF app_key, store, platform, external_version_id, store_app_id, package,
    broker, app_name, version, version_code, published_at, url, notes ON public.app_versions
FOR EACH ROW WHEN (
    (OLD.app_key, OLD.store, OLD.platform, OLD.external_version_id, OLD.store_app_id, OLD.package,
     OLD.broker, OLD.app_name, OLD.version, OLD.version_code, OLD.published_at, OLD.url, OLD.notes)
    IS DISTINCT FROM
    (NEW.app_key, NEW.store, NEW.platform, NEW.external_version_id, NEW.store_app_id, NEW.package,
     NEW.broker, NEW.app_name, NEW.version, NEW.version_code, NEW.published_at, NEW.url, NEW.notes)
)
EXECUTE FUNCTION public.archive_app_version();
CREATE TRIGGER app_version_archive_removal
AFTER DELETE ON public.app_versions
FOR EACH ROW EXECUTE FUNCTION public.archive_app_version();

-- 旧记录只有说明、观察时间、链接和版本号。不能反推当时的产品标识或发布日期。
INSERT INTO public.app_version_revisions
    (app_version_id, change_type, version, url, notes, last_observed_at)
SELECT v.id, 'legacy', entry->>'version', entry->>'url', entry->>'notes',
       CASE WHEN (entry->>'observed_at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$'
            AND pg_input_is_valid(entry->>'observed_at','timestamptz')
            THEN (entry->>'observed_at')::timestamptz AT TIME ZONE 'UTC' END
FROM public.app_versions AS v
CROSS JOIN LATERAL json_array_elements(
    CASE WHEN json_typeof(v.raw_payload::json->'_notes_history') = 'array'
         THEN v.raw_payload::json->'_notes_history' ELSE '[]'::json END
) WITH ORDINALITY AS h(entry, ordinal)
WHERE json_typeof(entry->'notes') = 'string'
ORDER BY v.id, h.ordinal;

-- 仅供内部按版本 ID 核查，不作为公开列表、精选、模型待办或功能证据的输入。
CREATE VIEW public.app_version_history WITH (security_invoker = true) AS
SELECT id AS app_version_id, NULL::bigint AS revision_id, 'current'::text AS change_type,
       app_key, store, platform, external_version_id, store_app_id, package, broker,
       app_name, version, version_code, published_at, url, notes, last_observed_at
FROM public.app_versions
UNION ALL
SELECT app_version_id, id, change_type, app_key, store, platform, external_version_id,
       store_app_id, package, broker, app_name, version, version_code, published_at,
       url, notes, last_observed_at
FROM public.app_version_revisions;
COMMIT;
