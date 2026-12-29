"""Android-only public samples. No real publication, subscription, or network needed."""
from copy import deepcopy
from datetime import date, datetime
from hashlib import sha256
import json
import os
import unittest
from unittest.mock import patch
from uuid import uuid4

import httpx
import redis
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import android_sync as sync
from app.android_apps import PREFIX
from app.android_margin import RULES, disclosures, version_text
from app.android_pages import parse_page
from app.android_updates import append_pairs, check_ownership, validate
from app.app_features import extract_pending, feature_catalog_map, feature_matrix, feature_timeline
from app.app_ledger import version_page
from app.models import AppFeature, AppFeatureState, AppVersion as V, Base

K = "test-android"
A = dict(broker="示例证券", app_name="演示手机端", trackId="910000008")
PAIR = dict(xiaomi="发行主体", tencent="发行主体", package="invalid.example.client",
            track=A["trackId"], binding="apple_id")
DAY = "2025-02-02"
NOTES = "【新增】两融交易新增浮动授信额度申请功能。2. 新增信用网络投票。"


def sample(notes=NOTES):
    return {K: dict(identity=PAIR.copy(), pages={
        store: dict(observed=DAY, date=DAY, version="1.0" if store == "xiaomi" else "2.0",
                    notes=notes if store == "xiaomi" else "", page_sha256=sha256(store.encode()).hexdigest())
        for store in PREFIX})}


def page(store, *, package=None, issuer=None, suffix=None, notes=NOTES):
    package = package or PAIR["package"]
    name = issuer or PAIR[store]
    if store == "xiaomi":
        return (f'<div><div>包名</div><div>{package}</div><div>版本号</div><div>1.0</div>'
                f'<div>开发者</div><div>{name}</div><div>更新时间</div><div>{DAY}</div></div>'
                '<h3 class="special-h3">应用介绍</h3><p class="pslide">新增两融智能订单</p>'
                f'<h3 class="special-h3">新版特性</h3><p class="pslide">{notes}</p>').encode()
    ref = 'https://itunes.apple.com/cn/app/id' + PAIR["track"] if suffix is None else suffix
    data = dict(pkg_name=package, developer=name, ios_url=ref, version_name="2.0",
                update_time="1738454400", description="新增两融智能订单")
    obj = {"props": {"pageProps": {"dynamicCardResponse": {"data": {"components": [
        {"data": {"name": "GameDetail", "itemData": [data]}},
    ]}}}}}
    return ('<script id="__NEXT_DATA__">' + json.dumps(obj) + '</script>').encode()


class Pages(unittest.TestCase):
    def test_only_the_adjacent_change_log_is_allowed(self):
        for store in PREFIX:
            released = parse_page(page(store), store, PAIR, date.fromisoformat(DAY))
            self.assertEqual(released["notes"], NOTES if store == "xiaomi" else "")
            for values in [dict(package="invalid.other.mobile"), dict(issuer="另一个主体")]:
                with self.assertRaises(ValueError):
                    parse_page(page(store, **values), store, PAIR, date.today())
        for notes in ["软件简介 新增信用网络投票", "这是一款支持担保品划转的应用", "应用介绍 支持融资融券"]:
            self.assertEqual(parse_page(page("xiaomi", notes=notes), "xiaomi", PAIR, date.today())["notes"], "")
        for raw in [page("xiaomi") * 2, page("xiaomi").replace(b"pslide", b"missing"),
                    page("xiaomi", notes="<a>新增信用条件单</a>")]:
            with self.assertRaises(ValueError):
                parse_page(raw, "xiaomi", PAIR, date.today())

    def test_legacy_identifiers_are_data_never_destinations(self):
        for pattern in ("http://itunes.apple.com/cn/app/demo/id", "https://itunes.apple.com/us/app/demo/id",
                        "https://apps.apple.com/cn/app/id"):
            r = parse_page(page("tencent", suffix=pattern+PAIR["track"]), "tencent", PAIR, date.today())
            self.assertEqual(r["version"], "2.0")
        for address in ["", "https://itunes.apple.com/cn/app/id1",
                        "https://example.invalid/app/id910000008", "https://itunes.apple.com/other/id910000008",
                        "https://itunes.apple.com@app.invalid/app/id910000008"]:
            with self.assertRaises(ValueError):
                parse_page(page("tencent", suffix=address), "tencent", PAIR, date.today())

    def test_quote_and_account_boundaries(self):
        catalog = feature_catalog_map()
        self.assertEqual({k for k, _, _ in RULES}, {k for k in catalog if k.startswith("margin_")})
        for prefix in ("模拟账户", "暂不支持", "未新增", "停止", "已取消", "即将上线", "建议",
                       "普通账户", "信用债", "投融资", "期权", "计划新增", "预告", "是否"):
            self.assertFalse(disclosures(prefix + "新增两融条件单", "1.0"), prefix)
        for notes in ("新增条件单。两融升级", "信用卡支持网络投票", "近期更新 新增两融条件单",
                      "v2.0 新增两融条件单", "是否支持两融条件单？", "新增普通账户网格交易，两融交易体验提升",
                      "两融交易支持查询。普通账户新增网络投票", "新增融资融券业务小课堂", "新增融资融券标识",
                      "新增网络投票，信用账户适用范围另行通知", "两融预约拍照问题修复"):
            self.assertEqual(disclosures(notes, "1.0"), [], notes)
        text = "v1.0 新增两融条件单 2、两融条件单优化。v2.0 新增信用网络投票"
        self.assertEqual(disclosures(text, "1.0"), [("margin_smart", "信用条件单", "新增两融条件单")])
        self.assertEqual([k for k, _, _ in disclosures("新增两融偿还息费查询、到期合约提醒", "1.0")],
                         ["margin_rate", "margin_notify"])
        self.assertEqual(version_text("内容\x00新增信用条件单"), "")


class Pairs(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("app.android_updates.directory", return_value={K: (A, PAIR)}))
        self.enterContext(patch("app.android_apps.directory", return_value={K: (A, PAIR)}))
        self.engine = create_engine("sqlite:///:memory:")
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.factory = sessionmaker(bind=self.engine, autoflush=False)
        self.db = self.enterContext(self.factory())

    def matrix(self):
        return feature_matrix(self.db, days=0, compact=True)

    def ledger(self):
        return version_page(self.db, days=0, broker=None, app_key=K, store="xiaomi", limit=20,
                            offset=0, q="", quality=None, collapse=False, feature_key=None, adjacent=True)

    def test_append_both_replay_without_models_and_read_back(self):
        with patch("app.app_features._model_features") as model:
            result = append_pairs(self.db, sample())
            self.db.commit()
            self.assertEqual((result["versions"], result["disclosures"]), (2, 2))
            replay = append_pairs(self.db, sample())
            self.assertEqual((replay["versions"], replay["disclosures"]), (0, 0))
            self.assertEqual(extract_pending(self.db), 0)
            model.assert_not_called()
        self.assertEqual(self.db.query(V).count(), 2)
        self.assertIsNone(self.db.query(V).filter_by(store="tencent").one().notes)
        self.assertEqual(self.matrix()["android_cells"]["margin_vote"][K]["version"], "1.0")
        self.assertEqual(len(self.ledger()["items"][0]["disclosures"]), 2)
        timeline = feature_timeline(self.db, days=0, feature_key="margin_credit")
        self.assertEqual(timeline["version_total"], 1)
        self.assertEqual(timeline["items"][0]["store"], "xiaomi")
        self.assertEqual(timeline["store_total"], 0)

    def test_same_title_date_and_url_do_not_transfer_evidence_between_builds(self):
        append_pairs(self.db, sample())
        row = self.db.query(V).filter_by(store="xiaomi").one()
        row.version_code = "301"
        clone = V(**{k: getattr(row, k) for k in (
            "app_key", "app_name", "broker", "published_at", "version", "store", "store_app_id",
            "url", "notes", "platform", "raw_payload", "package")},
            version_code="302", external_version_id="other-build", features_status="pending")
        self.db.add(clone)
        self.db.commit()
        lookup = feature_timeline(self.db, days=0, feature_key="margin_credit")
        verified, = lookup["items"]
        hint, = lookup["store_hints"]
        self.assertEqual((verified["id"], verified["version_code"]), (row.id, "301"))
        self.assertIs(verified["features"][0]["text_verified"], True)
        self.assertEqual((hint["id"], hint["version_code"]), (clone.id, "302"))
        self.assertEqual({(r["id"], r["version_code"]) for r in self.ledger()["items"]},
                         {(row.id, "301"), (clone.id, "302")})
        self.assertNotIn("raw_payload", verified)
        self.assertNotIn("raw_payload", hint)

    def test_other_store_newer_and_manual_priority(self):
        append_pairs(self.db, sample())
        v = V(app_key=K, **{k: A[k] for k in ("app_name","broker")}, store="app_store", platform="ios",
              url="https://example.invalid/newer", version="3", published_at=datetime(2025,7,1),
              features_status="done", external_version_id="3", notes="信用额度申请")
        self.db.add(v)
        self.db.flush()
        self.db.add(AppFeature(app_version_id=v.id, feature_key="margin_credit", domain="margin",
                               feature="新披露", evidence=v.notes, published_at=v.published_at))
        self.db.commit()
        out = self.matrix()
        self.assertEqual(out["cells"]["margin_credit"][K]["store"], "app_store")
        self.assertEqual(out["android_cells"]["margin_credit"][K]["store"], "xiaomi")
        self.db.add(AppFeatureState(app_key=K, feature_key="margin_credit", state="absent", verified_at=datetime.now(),
                                   note="人工核实", evidence_url="https://example.invalid/review"))
        self.db.commit()
        self.assertEqual(self.matrix()["cells"]["margin_credit"][K]["evidence_source"], "manual")
        self.assertNotIn("margin_credit", self.matrix()["android_cells"])

    def test_changed_page_and_identity_do_not_mutate_either_side(self):
        item = sample()
        append_pairs(self.db, item)
        self.db.commit()
        changed = deepcopy(item)
        changed[K]["pages"]["xiaomi"]["notes"] += "新增信用条件单"
        changed[K]["pages"]["tencent"]["version"] = "2.1"
        self.assertEqual(append_pairs(self.db, changed)["counts"], {"review": 1})
        self.assertEqual(self.db.query(V).count(), 2)
        v = self.db.query(V).filter_by(store="xiaomi").one()
        v.package = "conflict"
        self.db.commit()
        self.assertEqual(append_pairs(self.db, item)["counts"], {"identity_conflict": 1})
        self.assertEqual(self.matrix()["feature_count"], 0)
        self.assertEqual(self.ledger()["items"][0]["disclosures"], [])
        self.assertFalse(feature_timeline(self.db, days=0, domain="margin")["items"])

    def test_reject_stale_date_forgery_and_repeated_change_log(self):
        for field, value in [("observed", "2025-01-01"), ("page_sha256", "X"*64),
                             ("notes", "这是一款应用"), ("version", "bad")]:
            bad = sample()
            bad[K]["pages"]["xiaomi"][field] = value
            with self.assertRaises(ValueError):
                validate(bad)
        bad = sample()
        bad[K]["pages"]["tencent"]["notes"] = NOTES
        with self.assertRaises(ValueError):
            validate(bad)
        with patch("app.wechat_pool.ledger_rows", return_value=[(True,)]):
            with self.assertRaises(ValueError):
                check_ownership()
        same = sample()
        append_pairs(self.db, same)
        same[K]["pages"]["xiaomi"]["version"] = "1.1"
        result = append_pairs(self.db, same)
        self.assertEqual((result["versions"], result["disclosures"]), (1,0))
        self.assertEqual(self.db.query(V).filter_by(version="1.1").one().quality, "duplicate")

    def test_transaction_rollback(self):
        with patch("app.app_features.stage_features", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                with self.db.begin():
                    append_pairs(self.db, sample())
        self.assertFalse(self.db.query(V).count())
        self.assertFalse(self.db.query(AppFeature).count())


@unittest.skipUnless(os.getenv("RECOVERY_TEST_REDIS"), "isolated Redis required")
class StoreRound(unittest.TestCase):
    def setUp(self):
        self.cache = redis.Redis.from_url(os.environ["RECOVERY_TEST_REDIS"], decode_responses=True)
        self.addCleanup(self.cache.close)
        self.prefix = "unit:" + uuid4().hex + ":"
        self.addCleanup(self.clear)
        self.engine = create_engine("sqlite:///:memory:")
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.factory = sessionmaker(bind=self.engine, autoflush=False)
        self.enterContext(patch.dict(os.environ, APP_ANDROID_RELEASES="1"))
        self.enterContext(patch.multiple(sync, SERVICE=self.prefix, STATE=self.prefix+"state",
                                        redis_client=self.cache, SessionLocal=self.factory))
        for module in ("android_sync", "android_apps", "android_updates"):
            self.enterContext(patch("app."+module+".directory", return_value={K:(A,PAIR)}))
        self.owner = self.enterContext(patch.object(sync, "check_ownership"))
        self.calls = []
        self.policy = b"User-Agent: *\nAllow: /"
        self.code = 200
        self.client_type = httpx.Client
        self.http = self.enterContext(patch.object(sync.httpx, "Client",
                return_value=httpx.Client(transport=httpx.MockTransport(self.fetch))))

    def clear(self):
        keys = list(self.cache.scan_iter(match=self.prefix+"*"))
        if keys:
            self.cache.delete(*keys)

    def fetch(self, request):
        self.calls.append(str(request.url))
        self.assertFalse(request.headers.get("authorization"))
        self.assertFalse(request.headers.get("cookie"))
        if request.url.path == "/robots.txt":
            return httpx.Response(200, content=self.policy, headers={"Set-Cookie":"tracking=demo"})
        st = next(s for s in PREFIX if str(request.url) == PREFIX[s] + PAIR["package"])
        return httpx.Response(self.code, content=page(st),
                              headers={"Content-Type":"text/html", "Retry-After":"4500"})

    def advance(self):
        self.cache.delete(self.prefix+"interval")
        for store in PREFIX:
            self.cache.expire(self.prefix+"robots:"+store, 40000)
        self.http.return_value = self.client_type(transport=httpx.MockTransport(self.fetch))
        return sync.tick()

    def test_one_pair_per_interval_with_policy_and_idempotence(self):
        self.assertEqual(sync.tick()["status"], "policy_checked")
        self.assertEqual(sync.tick()["status"], "early")
        self.assertTrue(all(url.endswith("/robots.txt") for url in self.calls))
        self.assertEqual(self.advance(), dict(status="ok", disclosures=2, versions=2))
        self.owner.assert_called_once()
        self.assertEqual(self.advance()["status"], "idle")
        self.assertEqual(len(self.calls), 4)
        self.assertEqual(sync.snapshot()["today"], 1)

    def test_stops_on_quota_and_respects_robots(self):
        self.policy=b"User-agent: *\nDisallow: /"
        self.assertEqual(sync.tick()["status"], "policy")
        self.assertEqual(sync.tick()["status"], "paused")
        self.assertEqual(len(self.calls), 1)
        self.clear()
        self.policy=b"User-agent: *\nAllow: /"
        self.assertEqual(self.advance()["status"], "policy_checked")
        self.code=429
        self.assertEqual(self.advance()["status"], "throttled")
        self.assertGreater(sync.snapshot()["pause"], 4400)
        self.owner.assert_not_called()

    def test_no_traffic_default_or_redirect(self):
        with patch.dict(os.environ, APP_ANDROID_RELEASES="0"):
            self.assertEqual(sync.tick()["status"], "disabled")
            self.http.assert_not_called()
        self.assertEqual(sync.tick()["status"], "policy_checked")
        self.code=302
        self.assertEqual(self.advance()["status"], "unavailable")
        self.assertEqual(len(self.calls), 3)
        self.owner.assert_not_called()
