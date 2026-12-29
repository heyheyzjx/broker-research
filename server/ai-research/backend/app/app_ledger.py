"""版本台账的读取路径。先在范围内按正式 APP 身份选版，只为当前页加载展示材料。"""
from datetime import datetime, timedelta
import re

from sqlalchemy import JSON, and_, case, func, or_, true

from app.app_identity import AppMap, trim_version
from app.models import AppFeature, AppVersion as V
from app.app_versions import held_predicate

TRACKED_STORES = ("app_store", "xiaomi", "tencent")


def _stamp(value):
    return value.isoformat() if value else None


def _stats(oldest, newest, year_count, first, last):
    average = (last - first).total_seconds() / 86400 / (year_count - 1) if year_count > 1 else None
    return dict(oldest=_stamp(oldest), newest=_stamp(newest), count=year_count, averageDays=average)


def _sql_page(db, query, now, offset, limit):
    # 仅排序和计数窄列，空页也返回完整统计。一个查询保证统计与所选 ID 一致。
    index = query.cte()
    at = index.c.published_at
    recent = case((at.between(now - timedelta(days=365), now), at))
    page = db.query(index.c.id).order_by(at.desc().nullslast(), index.c.id.desc()).offset(
        offset).limit(limit).subquery()
    aggregate = (func.array_agg(page.c.id) if db.get_bind().dialect.name == "postgresql"
                 else func.json_group_array(page.c.id, type_=JSON))
    ids = db.query(aggregate).select_from(page).scalar_subquery()
    meta = db.query(func.count(index.c.id).label("total"), func.min(at).label("oldest"),
                    func.max(at).label("newest"), func.count(recent).label("year_count"),
                    func.min(recent).label("year_first"), func.max(recent).label("year_last"),
                    ids.label("ids")).one()
    stats = _stats(meta.oldest, meta.newest, meta.year_count, meta.year_first, meta.year_last)
    return meta.ids or [], meta.total, stats


def _matching_rows(rows, mapping, term, collapse, tags):
    """列表和逐版导出共用按正式版本筛选后的原文、标签及折叠判定。"""
    seen = set()
    for row in rows.yield_per(128):
        if tags is not None and mapping.release(row) not in tags:
            continue
        if term or collapse:
            notes = " ".join((row.notes or "").split())
            if term and not any(term in (field or "").lower() for field in (row.version, row.version_code, notes)):
                continue
            if collapse and notes and row.app_key and row.store:
                key = (mapping.key(row.app_key), row.store, row.store_app_id or "", row.package or "", notes)
                if key in seen:
                    continue
                seen.add(key)
        yield row


def _filtered_page(query, mapping, now, offset, limit, term, collapse, tags):
    # 自定义折叠、跨空白匹配和功能证据需要在选版后判定。仅保留命中页与去重键。
    fields = [V.app_key, V.store, V.version]
    if term or collapse:
        fields.extend((V.store_app_id, V.package, V.version_code, V.notes))
    rows = query.add_columns(*fields).order_by(V.published_at.desc().nullslast(), V.id.desc())
    ids = []
    total = year_count = 0
    oldest = newest = first = last = None
    start = now - timedelta(days=365)
    for row in _matching_rows(rows, mapping, term, collapse, tags):
        if offset <= total < offset + limit:
            ids.append(row.id)
        total += 1
        if row.published_at:
            oldest = row.published_at
            newest = newest or oldest
            if start <= oldest <= now:
                first = oldest
                last = last or first
                year_count += 1
    return ids, total, _stats(oldest, newest, year_count, first, last)


def _eligible(db, scoped, mapping, q, quality):
    dialect = db.get_bind().dialect.name
    term = q.strip().lower()
    predicates = []
    if quality:
        predicates.append(V.quality == quality)
    if re.fullmatch(r"v[0-9]+(?:\.[0-9]+){0,6}", term):
        # 同一个分组的版本号一致，精确定位可提前缩小范围。
        scoped = scoped.filter(trim_version(dialect).in_((term[1:], term, "V" + term[1:])))
        term = ""
    elif term and not re.search(r"\s", term):
        # 搜索框中的 %、_ 是字面字符。跨空白短语与前端一样匹配规整后的说明。
        predicates.append(or_(*(column.icontains(term, autoescape=True)
                                for column in (V.version, V.version_code, V.notes))))
        term = ""
    # 只投影是否命中。旧键可能有已撤下的文本，必须先按正式版本选行再检验。
    flags = [and_(*predicates).label("matches")] if predicates else []
    ranked = mapping.release_index(scoped, *flags)
    query = db.query(ranked.c.id, ranked.c.published_at)
    if flags:
        query = query.filter(ranked.c.matches)
    return query, ranked.c.id, term


def _page(db, scoped, mapping, now, offset, limit, q, quality, collapse, tags):
    query, release_id, term = _eligible(db, scoped, mapping, q, quality)
    if term or collapse or tags is not None:
        return _filtered_page(query.join(V, V.id == release_id), mapping, now, offset, limit, term, collapse, tags)
    return _sql_page(db, query, now, offset, limit)


def _previous_ids(db, scoped, mapping, ids):
    """在筛选前的同店台账取相邻版本。任一端存在同刻多版，放弃推断。"""
    index = mapping.release_index(scoped).c
    group = (index.canonical, index.store, func.coalesce(V.store_app_id, ""), func.coalesce(V.package, ""))
    peers = func.count().over(partition_by=(*group, index.published_at))
    dated = db.query(index.id, index.published_at, peers.label("ties"),
                     index.canonical, index.store, group[2].label("track"), group[3].label("package")).join(
        V, V.id == index.id).filter(index.published_at.isnot(None)).subquery().c
    previous = func.lag(case((dated.ties == 1, dated.id))).over(
        partition_by=(dated.canonical, dated.store, dated.track, dated.package),
        order_by=(dated.published_at, dated.id))
    adjacent = db.query(dated.id, dated.ties, previous.label("earlier")).subquery().c
    return dict(db.query(adjacent.id, adjacent.earlier).filter(
        adjacent.id.in_(ids), adjacent.ties == 1, adjacent.earlier.isnot(None)).all())


def _page_evidence(scoped, mapping, rows, catalog):
    """保留旧记录独有且仍能在当前版本商店原文中核对的引文。"""
    from app.app_features import matched_evidence
    targets = {mapping.release(r): r for r in rows}
    numbers = {r.version.strip() for r in rows if r.store == "app_store" and r.version}
    versions = scoped.with_entities(
        V.id, V.app_key, V.store, V.version, V.store_app_id, V.url,
        AppFeature.feature_key, AppFeature.feature, AppFeature.evidence, AppFeature.url.label("origin")
    ).join(
        AppFeature, AppFeature.app_version_id == V.id).filter(V.features_status == "done")
    wanted = V.id.in_([r.id for r in rows])
    if numbers:
        wanted = or_(wanted, (V.store == "app_store") & trim_version(
            scoped.session.get_bind().dialect.name).in_(numbers))
    evidence, seen = {}, set()
    for feature in versions.filter(wanted).order_by(AppFeature.id.desc()).yield_per(128):
        version = targets.get(mapping.release(feature))
        if version is None or feature.feature_key not in catalog or mapping.disputed(feature, feature.origin):
            continue
        identity = (version.id, feature.feature_key)
        if identity not in seen and matched_evidence(
                version, feature.feature_key, feature.feature, feature.evidence, page=True):
            seen.add(identity)
            evidence.setdefault(version.id, []).append({
                "key": feature.feature_key, "label": catalog[feature.feature_key]["label"],
                "quote": feature.evidence})
    return evidence, seen


def _label(version):
    value = (version or "").strip()
    return value if not value or value.lower().startswith("v") else "v" + value


def channel_snapshot(db, app_key):
    """按需对读同产品各店最新版本。只取各店一条原文及相同文案的 iOS 版本号。"""
    channels = TRACKED_STORES
    mapping = AppMap(db)
    scoped = db.query(V).filter(V.app_key.in_(mapping.expand([app_key])), V.store.in_(channels))
    canonical = mapping.release_index(scoped)
    index = canonical.c
    rank = func.row_number().over(partition_by=index.store,
                                  order_by=(index.published_at.desc().nullslast(), index.id.desc()))
    numbered = db.query(index.id, rank.label("rank"),
                        func.count().over(partition_by=index.store).label("total")).subquery()
    items = {}
    for row in db.query(V.store, V.version, V.version_code, V.published_at, V.notes, V.url,
                        numbered.c.total).join(numbered, numbered.c.id == V.id).filter(numbered.c.rank == 1):
        items[row.store] = dict(store=row.store, version=row.version or row.version_code, total=row.total,
                                published_at=_stamp(row.published_at), summary=row.notes, url=row.url)
    with_notes = {r["summary"] for k, r in items.items() if k != "app_store" and (r["summary"] or "").strip()}
    if with_notes and "app_store" in items:
        # 在数据库内回查历史，旧版本可能比第一页更早。不同平台的记录仍分别展示。
        position = func.row_number().over(partition_by=V.notes,
                                            order_by=(V.published_at.desc().nullslast(), V.id.desc()))
        matched = db.query(V.notes, V.version, V.published_at, position.label("position")).join(
            canonical, index.id == V.id).filter(index.store == "app_store", V.notes.in_(with_notes)).subquery()
        for match in db.query(matched).filter(matched.c.position == 1):
            for k, r in items.items():
                if k != "app_store" and r["summary"] == match.notes:
                    r["apple_match"] = dict(version=match.version, published_at=_stamp(match.published_at))
    return dict(app_key=mapping.key(app_key), items=[items[k] for k in channels if k in items])


# 速览只用字面搜索缩小阅读范围，未经过功能抽取的版本不会因此标为已披露。
MARGIN_TERMS = ("两融", "融资融券", "融资买入", "融券卖出", "信用账户", "信用交易", "信用持仓",
                "信用委托", "信用合约", "负债合约", "合约展期", "还款还券", "卖券还款", "买券还券",
                "直接还款", "担保品", "维保比例", "维保率", "维持担保比例", "可用保证金", "融券券源")


def update_digest(db, *, user_id, days, store, app, q, margin, offset, limit):
    """先选正式版本，再过滤说明。仅取命中页的文本，关注范围从当前账号取得。"""
    from app.models import AppFollow
    from app.app_icons import listings
    from app.app_identity import catalog

    mapping = AppMap(db)
    keys = None
    if user_id is not None:
        keys = {mapping.key(k) for k, in db.query(AppFollow.app_key).filter_by(user_id=user_id)}
    product = "".join(app.lower().split())
    if product:
        matches = {r["app_key"] for r in listings(db, catalog())
                   if product in "".join("".join((r.get(f) or "") for f in (
                       "broker", "app_name", "initials", "app_key")).lower().split())}
        keys = matches if keys is None else keys & matches

    empty = dict(offset=offset, total=0, apps=0, items=[])
    rows = db.query(V).filter(V.store.in_(TRACKED_STORES) if store == "tracked" else V.store == store)
    if keys is not None:
        if not keys:
            return empty
        rows = rows.filter(V.app_key.in_(mapping.expand(keys)))
    filters = []
    if q:
        filters.append(V.notes.icontains(q, autoescape=True))
    if margin:
        filters.append(or_(*(V.notes.contains(term) for term in MARGIN_TERMS)))
    flags = [and_(*filters).label("matched")] if filters else []
    ranked = mapping.release_index(rows, *flags).c
    now = datetime.utcnow()
    selection = db.query(ranked.id, ranked.canonical, ranked.published_at).filter(
        ranked.published_at.between(now - timedelta(days=days), now))
    if filters:
        selection = selection.filter(ranked.matched)
    index = selection.cte()
    counts = db.query(func.count(index.c.id).label("total"),
                      func.count(func.distinct(index.c.canonical)).label("apps")).subquery()
    page = db.query(index.c.id, index.c.canonical).order_by(
        index.c.published_at.desc(), index.c.id.desc()).offset(offset).limit(limit).subquery()
    # 同一语句读取数量和正文，最后一页之后的请求也保留统计。
    results = db.query(counts.c.total, counts.c.apps, page.c.canonical, V.id, V.store,
                       V.published_at, V.version, V.version_code, V.notes).select_from(counts).outerjoin(
        page, true()).outerjoin(V, V.id == page.c.id).order_by(V.published_at.desc(), V.id.desc()).all()
    return dict(offset=offset, total=results[0].total, apps=results[0].apps, items=[
        dict(id=r.id, app_key=r.canonical, store=r.store, published_at=_stamp(r.published_at),
             version=r.version, version_code=r.version_code, summary=r.notes or "")
        for r in results if r.id is not None])


def version_scope(db, *, days, broker, app_key, store, feature_key):
    from app.app_features import ledger_tags
    mapping = AppMap(db)
    now = datetime.utcnow()
    since = now - timedelta(days=days) if days else None
    scope = mapping.expand([app_key]) if app_key else None
    scoped = db.query(V)
    if since:
        scoped = scoped.filter(V.published_at >= since)
    if broker:
        scoped = scoped.filter(mapping.broker_filter(broker))
    if scope:
        scoped = scoped.filter(V.app_key.in_(scope))
    if store == "tracked":
        scoped = scoped.filter(V.store.in_(TRACKED_STORES))
    elif store:
        scoped = scoped.filter(V.store == store)
    tags = ledger_tags(db, mapping, feature_key, scope, since) if feature_key else None
    return mapping, now, scoped, tags


def version_page(db, *, days, broker, app_key, store, limit, offset, q, quality, collapse,
                 feature_key, adjacent):
    from app.app_features import feature_catalog_map, mobile_proof, note_signals
    from app.app_versions import base_notes_quality
    mapping, now, scoped, tags = version_scope(
        db, days=days, broker=broker, app_key=app_key, store=store, feature_key=feature_key)
    ids, total, stats = _page(db, scoped, mapping, now, offset, limit, q, quality, collapse, tags)
    response = {"total": total, "offset": offset, "days": days, "stats": stats, "items": []}
    if not ids:
        return response
    columns = [V.id, V.app_key, V.broker, V.app_name, V.store, V.platform, V.version, V.version_code,
               V.url, V.notes, V.published_at, V.quality, V.features_status, V.store_app_id, V.package]
    if app_key:
        columns.extend([mobile_proof(), V.raw_payload["_notes_history"].label("history"), V.last_observed_at,
                        held_predicate().label("archived_only")])
    compare = app_key and adjacent and (total > limit or offset or q or quality or collapse or feature_key)
    earlier = _previous_ids(db, scoped, mapping, ids) if compare else {}
    selected = set(ids)
    rows = db.query(*columns).filter(V.id.in_(selected.union(earlier.values())), mapping.available()).order_by(
        V.published_at.desc().nullslast(), V.id.desc()).all()
    by_id = {r.id: r for r in rows} if earlier else {}
    if app_key:
        catalog = feature_catalog_map()
        evidence, seen = _page_evidence(scoped, mapping, rows, catalog)
    for row in rows:
        if row.id not in selected:
            continue
        identity = mapping.identity(row)
        item = {
            "id": row.id, "title": f"{identity['app_name']} {_label(row.version or row.version_code)} 更新",
            "url": row.url, "source": (identity["broker"] or "") + "APP更新",
            "published_at": _stamp(row.published_at), "summary": row.notes, "overall_score": None,
            **identity,
            "store": row.store, "platform": row.platform,
            "store_app_id": row.store_app_id, "package": row.package,
            "version": row.version, "version_code": row.version_code,
            "quality": row.quality, "features_status": row.features_status,
        }
        if app_key and row.archived_only:
            item.update(archived_only=True, date_precision="day")
        if tags is not None:
            item["match"] = tags[mapping.release(row)]
        if compare:
            prev = by_id.get(earlier.get(row.id))
            item["previous"] = None if not prev else dict(
                app_key=mapping.key(prev.app_key), store=prev.store, store_app_id=prev.store_app_id,
                package=prev.package, version=prev.version, version_code=prev.version_code,
                published_at=_stamp(prev.published_at), summary=prev.notes, disclosures=evidence.get(prev.id, []))
        if app_key:
            item.update(
                notes_quality=base_notes_quality(row.notes),
                revisions=[r for r in row.history if isinstance(r, dict)
                           and (not r.get("url") or isinstance(r["url"], str) and not mapping.disputed(row, r["url"]))]
                          if isinstance(row.history, list) else [],
                observed_at=row.last_observed_at.isoformat() + "Z",
                store_hints=[dict(key=k, label=catalog[k]["label"], quotes=quotes)
                             for k, quotes in note_signals(row, catalog).items() if (row.id, k) not in seen],
                disclosures=evidence.get(row.id, []))
        response["items"].append(item)
    return response
