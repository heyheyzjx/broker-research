import hashlib
import unittest
from unittest.mock import patch

from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from app.dedup import make_fingerprint
from app.models import Base, InfoItem
from app.tasks_aihot import project_aihot_page, project_aihot_selected


def raw_item(title="投顾工作台", url="https://example.com/a1", source="AIHOT"):
    return {
        "id": "a1", "title": title, "summary": "摘要",
        "source": {"name": source}, "links": {"original": url},
        "category": "wealth", "tags": ["内部赋能"], "score": 80,
        "selected": True, "publishedAt": "2026-11-01T00:00:00Z",
    }


class AIHOTProjectionTests(unittest.TestCase):
    def test_normalized_fingerprint_matches_stored_identity(self):
        cases = [
            (" 【融 资】ETF（A-1）! ", "https://example.invalid/a", "融资etfa1"),
            ("…【】", "HTTPS://Example.invalid/Path/?key=1#section", "https://example.invalid/path"),
            (None, "https://EXAMPLE.invalid/Path/#note", "https://example.invalid/path"),
            ("", "", ""),
        ]
        for title, url, stored in cases:
            with self.subTest(title=title):
                self.assertEqual(make_fingerprint(title, url), hashlib.sha256(stored.encode()).hexdigest())

    def make_db(self, all_tables=False):
        engine = create_engine("sqlite:///:memory:")
        if all_tables:
            Base.metadata.create_all(engine)
        else:
            InfoItem.__table__.create(engine)
        return engine, sessionmaker(bind=engine)()

    def test_projection_is_idempotent_and_updates_score(self):
        engine, db = self.make_db()
        raw = raw_item()
        self.assertEqual(project_aihot_page(db, [raw]), 1)
        raw["score"] = 88
        self.assertEqual(project_aihot_page(db, [raw]), 1)
        row = db.query(InfoItem).one()
        self.assertEqual(row.overall_score, 88)
        self.assertEqual(row.business_domain, "wealth")
        self.assertEqual(row.direction, "internal")
        db.close()
        engine.dispose()

    def test_routine_does_not_enter_snapshot_or_erase_history(self):
        engine, db = self.make_db()
        raw = raw_item("两融担保品调整公告")
        self.assertEqual(project_aihot_page(db, [raw]), 0)
        self.assertEqual(db.query(InfoItem).count(), 0)
        changed = dict(raw, summary="上线担保品折算率试算功能")
        self.assertEqual(project_aihot_page(db, [changed]), 1)
        existing = db.query(InfoItem).one()
        project_aihot_page(db, [raw])
        self.assertEqual(existing.is_featured, 0)
        self.assertEqual(existing.summary, changed["summary"])
        self.assertEqual(db.query(InfoItem).count(), 1)
        db.close()
        engine.dispose()

    def test_two_margin_data_tools_and_newsletters(self):
        engine, db = self.make_db()
        self.addCleanup(engine.dispose)
        self.addCleanup(db.close)
        post = "https://mp.weixin.qq.com/s?__biz=A&mid=23&idx=3"
        first = raw_item("新版两融数据查询功能上线", post)
        self.assertEqual(project_aihot_page(db, [first]), 1)
        old = db.query(InfoItem).one()
        old.user_note = "保留"
        old.is_favorite = 1
        for title in ("融资融券数据周报", "两融数据看板", "两融数据查询功能尚未上线",
                      "两融数据查询功能即将上线", "两融数据查询功能操作指南"):
            self.assertEqual(project_aihot_page(db, [raw_item(title, post)]), 0)
            self.assertEqual(old.is_featured, 0)
        self.assertEqual((old.user_note, old.title, old.is_favorite), ("保留", first["title"], 1))
        self.assertEqual(project_aihot_page(db, [raw_item("两融数据服务", post) |
                                                 {"summary": "信用账户新增负债汇总查询"}]), 1)
        self.assertEqual(old.is_featured, 1)
        self.assertEqual(db.query(InfoItem).count(), 1)

    def test_explicit_feature_inside_digest_keeps_its_original_editorial_choice(self):
        engine, db = self.make_db()
        self.addCleanup(engine.dispose)
        self.addCleanup(db.close)
        post = "https://mp.weixin.qq.com/s?__biz=G&mid=31&idx=2"
        news = raw_item("融资融券数据周报", post) | {"summary": "信用银证转账增加流水汇总"}
        self.assertEqual(project_aihot_page(db, [news]), 1)
        row = db.query(InfoItem).one()
        row.user_note = "保留原笔记"
        initial = row.id
        for changed in [dict(news, selected=False), dict(news, summary="信用账户即将支持利息券发放"),
                        dict(news, summary="两融业务。普通账户新增批量撤单"),
                        dict(news, summary="信用交易条件单使用指南")]:
            self.assertEqual(project_aihot_page(db, [changed]), 0)
            self.assertFalse(row.is_featured)
        self.assertEqual(project_aihot_page(db, [news]), 1)
        self.assertEqual((db.query(InfoItem).one().id, row.user_note, row.is_featured), (initial, "保留原笔记", 1))

    def test_projection_batch_preserves_unmanaged_rows_and_matches_exact_app(self):
        engine, db = self.make_db()
        self.addCleanup(engine.dispose)
        self.addCleanup(db.close)
        own = InfoItem(title="保留自有稿", url="https://example.com/private",
                       fingerprint=make_fingerprint("保留自有稿"), is_favorite=1)
        url = "https://apps.apple.com/cn/app/id1234?v=1.2"
        name = "同名更新"
        old = InfoItem(title=name, url=url, fingerprint=make_fingerprint(name),
                       score_json={"vision_summary": "历史识图"}, pre_screen_reason="AIHOT 精选投影")
        db.add_all([old, own])
        db.flush()
        batch = [raw_item("保留自有稿"), raw_item(name, url.replace("1234", "2345"), "券商APP更新"),
                 raw_item(name, url, "券商APP更新")]
        self.assertEqual(project_aihot_page(db, batch), 2)
        self.assertEqual(old.url, url)
        self.assertEqual(old.score_json["vision_summary"], "历史识图")
        self.assertEqual((own.url, own.is_favorite), ("https://example.com/private", 1))
        self.assertEqual(db.query(InfoItem).count(), 3)

    def test_repeated_projection_has_bounded_queries_and_no_updates(self):
        engine, db = self.make_db()
        self.addCleanup(engine.dispose)
        self.addCleanup(db.close)
        db.autoflush = False
        rows = [raw_item("标题" + str(i), f"https://mp.weixin.qq.com/s?__biz=A&mid={i}&idx=1")
                for i in range(1, 266)]
        rows.append(rows[0])
        project_aihot_page(db, rows)
        db.commit()
        statements = []
        event.listen(engine, "before_cursor_execute",
                     lambda conn, cur, sql, *args: statements.append(sql.split()[0]))
        project_aihot_page(db, rows)
        self.assertLessEqual(statements.count("SELECT"), 6)
        self.assertFalse({"INSERT", "UPDATE", "DELETE"} & set(statements))
        self.assertEqual(db.query(InfoItem).count(), len(rows) - 1)

    def test_projection_preserves_version_notes(self):
        engine, db = self.make_db()
        raw = raw_item(source="长江证券APP更新")
        project_aihot_page(db, [raw])
        row = db.query(InfoItem).one()
        row.score_json = {**row.score_json, "version_notes": "逐版本识图", "vision_summary": "旧识图"}
        db.commit()
        raw["score"] = 91
        project_aihot_page(db, [raw])
        self.assertEqual(row.score_json["version_notes"], "逐版本识图")
        self.assertEqual(row.score_json["vision_summary"], "旧识图")
        self.assertEqual(row.score_json["attentionScore"], 91)
        db.close()
        engine.dispose()

    def test_wechat_identity_is_independent_of_score_date_and_generated_title(self):
        engine, db = self.make_db()
        self.addCleanup(engine.dispose)
        self.addCleanup(db.close)
        base = "https://mp.weixin.qq.com/s?__biz=A&mid=21&idx="
        first = raw_item("业务提醒", base+"1&sn=old")
        legacy = InfoItem(title=first["title"], url=first["links"]["original"],
                          fingerprint=make_fingerprint(first["title"]), pre_screen_reason="AIHOT 精选投影")
        db.add(legacy)
        db.flush()
        project_aihot_page(db, [first, raw_item("业务提醒", base+"2")])
        again = raw_item("重写后的业务提醒", base+"1&sn=new&scene=1")
        again["publishedAt"] = "2026-11-11T01:00:00Z"
        project_aihot_page(db, [again])
        self.assertEqual(db.query(InfoItem).count(), 2)
        self.assertEqual(legacy.title, again["title"])
        self.assertEqual(legacy.published_at.day, 1)

    def test_app_fingerprint_includes_store_url(self):
        engine, db = self.make_db()
        first = raw_item(title="同名版本", url="https://apps.apple.com/cn/app/id1?v=1.0.0", source="长江证券APP更新")
        second = raw_item(title="同名版本", url="https://appgallery.huawei.com/app/C1?v=1.0.0", source="长江证券APP更新")
        project_aihot_page(db, [first, second])
        self.assertEqual(db.query(InfoItem).count(), 2)
        self.assertEqual(len({row.fingerprint for row in db.query(InfoItem).all()}), 2)
        db.close()
        engine.dispose()

    def test_snapshot_uses_opaque_next_page_and_no_initial_page(self):
        engine, db = self.make_db()
        calls = []

        def response(path, params=None):
            calls.append(dict(params or {}))
            if len(calls) == 1:
                return {"items": [raw_item()], "hasMore": True, "nextPage": "opaque-token"}
            return {"items": [raw_item("第二条"), raw_item("第三条")], "hasMore": False}

        with patch.dict("os.environ", {"AIHOT_BROKER_ENABLED": "true"}), \
                patch("app.tasks_aihot.SessionLocal", return_value=db), \
                patch("app.tasks_aihot.get_json", side_effect=response):
            result = project_aihot_selected()
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["projected"], 3)
        self.assertNotIn("page", calls[0])
        self.assertEqual(calls[1]["page"], "opaque-token")
        db.close()
        engine.dispose()

    def test_invalid_second_page_keeps_previous_batch(self):
        engine, db = self.make_db(all_tables=True)
        self.addCleanup(engine.dispose)
        self.addCleanup(db.close)
        db.add(InfoItem(title="旧投影", url="https://example.com/old", fingerprint="old",
                        pre_screen_reason="AIHOT 精选投影"))
        db.commit()
        first = {"items": [raw_item()], "hasMore": True, "nextPage": "token", "cursor": "v1"}
        for bad in (first, {"hasMore": False}, {"items": []},
                    {"hasMore": False, "cursor": "v1", "items": [dict(raw_item(), links={})]},
                    {"hasMore": False, "cursor": "v1", "items": [dict(raw_item(), selected=False)]},
                    {"items": [], "cursor": "v2", "hasMore": False},
                    {"items": [], "cursor": "v1", "hasMore": False, "count": 1}):
            with self.subTest(bad=bad), patch.dict("os.environ", AIHOT_BROKER_ENABLED="true"), \
                    patch("app.tasks_aihot.SessionLocal", return_value=db), \
                    patch("app.tasks_aihot.get_json", side_effect=[first, bad]):
                with self.assertRaises(ValueError):
                    project_aihot_selected()
                self.assertEqual(db.query(InfoItem).one().title, "旧投影")

    def test_duplicate_in_one_page_without_autoflush(self):
        engine, db = self.make_db(all_tables=True)
        self.addCleanup(engine.dispose)
        self.addCleanup(db.close)
        db.autoflush = False
        project_aihot_page(db, [raw_item(), raw_item()])
        self.assertEqual(db.query(InfoItem).count(), 1)

    def test_overlap_skips_before_fetch(self):
        engine, db = self.make_db()
        self.addCleanup(engine.dispose)
        with patch.dict("os.environ", AIHOT_BROKER_ENABLED="true"), \
                patch("app.tasks_aihot.SessionLocal", return_value=db), \
                patch("app.tasks_aihot.acquire_batch", return_value=False), \
                patch("app.tasks_aihot.get_json") as fetch:
            self.assertEqual(project_aihot_selected()["reason"], "busy")
            fetch.assert_not_called()

    def test_withdrawal_keeps_notes_and_version_evidence_without_exposing_stale_items(self):
        from app.events_agg import aggregate_events
        from app.models import AppVersion, AppFeature

        engine, db = self.make_db(all_tables=True)
        self.addCleanup(engine.dispose)
        self.addCleanup(db.close)
        records = [InfoItem(title=f"稿件{i}", url=f"https://example.org/{i}", fingerprint=str(i),
                            pre_screen_reason="AIHOT 精选投影", is_featured=1) for i in range(135)]
        records[0].is_favorite = 1
        records[1].user_note = "收藏理由"
        records[-1].user_feedback = "赞同"
        version = AppVersion(store="app_store", app_key="app-cj", platform="ios",
                             external_version_id="1", url="https://example.org/app")
        db.add_all(records + [version, InfoItem(title="其他来源", fingerprint="native")])
        db.flush()
        db.add(AppFeature(item_id=records[3].id, app_version_id=version.id,
                          feature_key="margin_contract", evidence="信用合约明细"))
        db.add(AppFeature(item_id=records[4].id, feature_key="legacy"))
        db.commit()
        with patch.dict("os.environ", AIHOT_BROKER_ENABLED="true"), \
                patch("app.tasks_aihot.SessionLocal", return_value=db), \
                patch("app.tasks_aihot.get_json", return_value={"items": [], "hasMore": False}):
            self.assertEqual(project_aihot_selected()["pruned"], 132)
            self.assertEqual(project_aihot_selected()["pruned"], 0)
        self.assertEqual(db.query(InfoItem).count(), 4)
        self.assertFalse(db.query(InfoItem).filter_by(is_featured=1).count())
        self.assertIsNotNone(db.query(InfoItem).filter_by(user_note="收藏理由").one())
        feat = db.query(AppFeature).one()
        self.assertTrue(feat.app_version_id)
        self.assertIsNone(feat.item_id)
        with patch("app.events_agg._embeddings", return_value=[None]) as embed:
            aggregate_events(db)
        self.assertEqual(embed.call_args.args[0], ["其他来源\n"])

    def test_empty_snapshot_prunes_and_warns(self):
        engine, db = self.make_db(all_tables=True)
        db.add(InfoItem(
            title="旧投影", url="https://example.com/old", fingerprint="old",
            pre_screen_reason="AIHOT 精选投影"))
        db.commit()
        with patch.dict("os.environ", {"AIHOT_BROKER_ENABLED": "true"}), \
                patch("app.tasks_aihot.SessionLocal", return_value=db), \
                patch("app.tasks_aihot.get_json", return_value={"items": [], "hasMore": False}), \
                self.assertLogs("app.tasks_aihot", level="WARNING") as logs:
            result = project_aihot_selected()
        self.assertEqual(result["pruned"], 1)
        self.assertTrue(result["empty"])
        self.assertEqual(db.query(InfoItem).count(), 0)
        self.assertTrue(any("快照为空" in line for line in logs.output))
        db.close()
        engine.dispose()

    def test_skipped_when_aihot_disabled(self):
        with patch.dict("os.environ", {"AIHOT_BROKER_ENABLED": "false"}), \
                patch("app.tasks_aihot.get_json") as upstream:
            self.assertEqual(project_aihot_selected(), {"skipped": True})
        upstream.assert_not_called()


if __name__ == "__main__":
    unittest.main()
