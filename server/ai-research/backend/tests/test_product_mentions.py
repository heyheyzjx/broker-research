"""多产品共存时，公众号线索必须指向单一终端。"""
from collections import Counter
from datetime import datetime
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.app_features import feature_matrix, feature_timeline
from app.app_identity import catalog
from app.app_wechat import (ProductIndex, _BRANDS, analyze, app_list, product_signature)
from app.models import AppVersion, Base, InfoItem
from app.observed_apps import archive_directory
from app.routers.app_archive import archive


def message(source, title, i=1):
    return SimpleNamespace(title=title, source=source, summary="", url=f"https://mp.weixin.qq.com/s/demo{i}",
                           published_at=datetime(2026, 12, 4), collected_at=None)


class ProductMentions(TestCase):
    def setUp(self):
        self.apps = {row["source_id"]: row for row in catalog()} | archive_directory()
        self.directory = [(key, row["broker"], (row["app_name"],)) for key, row in self.apps.items()]
        self.index = ProductIndex(self.directory)

    def test_explicit_catalog_names_and_multi_product_ambiguity(self):
        counts = Counter(broker for _, broker, _ in self.directory)
        for key, broker, (name,) in self.directory:
            source = broker + "融资融券"
            with self.subTest(name=name):
                if counts[broker] > 1:
                    self.assertIsNone(self.index.resolve(source, "本公司 APP 新增两融合约展期"))
                    if name in (broker, broker+"证券", broker+"APP"):
                        continue
                matched = self.index.resolve(source, "登录" + name + " APP，支持合约展期")
                self.assertEqual(matched[0], key)
        for broker, names in [
                ("方正证券", "小方 APP 和大方 APP"),
                ("华泰证券", "涨乐财富通、涨乐APP"),
                ("中金公司", "中金财富 E-Space 及中金财富"),
                ("长江证券", "长江同花顺手机炒股及同花顺"),
                ("东方财富", "东方财富证券通达信版与东方财富证券APP")]:
            self.assertIsNone(self.index.resolve(broker, names + "均支持两融合约展期"))

    def test_no_assumed_product_or_unrelated_issuer(self):
        self.assertIsNone(self.index.resolve("方正证券", "小方面有变化，APP 支持两融合约展期"))
        self.assertIsNone(self.index.resolve("长江证券", "登录国金佣金宝 APP"))
        self.assertIsNone(self.index.resolve("长江证券与国金证券", "登录长江e号"))
        self.assertIsNone(self.index.resolve("证券时报", "长江e号 APP 新增两融合约展期"))
        self.assertIsNone(ProductIndex([("app-xy", "星云证券", ("星云通",))]).resolve("星云证券", "登录星云通"))
        self.assertIsNone(ProductIndex([("legacy:old", "云岫证券", ("云岫通",))]).resolve("云岫证券", "云岫通"))
        # 未补录的兄弟产品也不能被误归给唯一已入库的产品。
        subset = ProductIndex([("app-cj", "长江证券", ("长江e号",))])
        self.assertIsNone(subset.resolve("长江证券", "长小牛 APP 新增两融合约展期"))
        self.assertEqual(subset.resolve("长江证券", "长江 Ｅ 号 ＡＰＰ")[0], "app-cj")

    def test_registered_short_names_are_not_free_text(self):
        for key, alias in _BRANDS.items():
            app = self.apps[key]
            self.assertIn(alias.casefold(), app["app_name"].casefold())
            self.assertEqual(self.index.resolve(app["broker"], alias+" APP")[0], key)
        for key, issuer, name in [
                ("app-fz", "方正证券", "小方"), ("app-ht", "华泰证券", "涨乐财富通"),
                ("app-cn-801000006", "国联民生证券", "国联民生尊宝"),
                ("app-cn-801000007", "东北证券", "东北证券同花顺")]:
            row, = analyze([message(issuer, "登录"+name+" APP 进入信用账户点击合约展期")],
                           self.directory)["rows"]
            self.assertEqual((row["app_key"], row["feature_key"]), (key, "margin_contract"))
            self.assertNotIn("version", row)

    def test_supplement_invalidates_ambiguous_cached_assignment_in_every_view(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        db = self.enterContext(Session(engine))
        def add(key, name):
            db.add(AppVersion(app_key=key, app_name=name, broker="方正证券", store="app_store", platform="ios",
                              external_version_id="1.2", version="1.2", url="https://example.org/"+key))
            db.commit()
        add("app-fz", "小方")
        previous = app_list(db)
        data = analyze([message("方正证券", "APP 支持两融合约展期")], previous)
        self.assertTrue(data["rows"])
        data["products"] = product_signature(previous)
        self.enterContext(patch("app.wechat_pool.snapshot", return_value=data))
        add("related-801000005", "大方-方正证券")
        for i, title in enumerate(["APP 支持两融合约展期", "小方 APP 支持两融合约展期",
                                    "大方 APP 和小方 APP 都支持两融合约展期"], 1):
            db.add(InfoItem(**vars(message("方正证券", title, i)), status="正常", is_featured=1,
                            pre_screen_reason="AIHOT 精选投影"))
        db.commit()
        current = app_list(db)
        self.assertNotEqual(data["products"], product_signature(current))
        self.assertEqual(product_signature(current), product_signature(reversed(current)))
        cell, = feature_matrix(db, days=0, compact=True)["cells"]["margin_contract"].values()
        self.assertEqual((cell["state"], cell["wechat_count"]), ("unknown", 1))
        row, = feature_timeline(db, feature_key="margin_contract", days=0)["wechat"]
        entry, = archive(db, "extend")["events"]
        self.assertEqual((row["url"], row["app_key"]), (entry["url"], "app-fz"))
        self.assertTrue(entry["url"].endswith("/demo2"))
        self.assertFalse(feature_timeline(db, feature_key="margin_contract", days=0,
                                          app_key="related-801000005")["wechat"])
