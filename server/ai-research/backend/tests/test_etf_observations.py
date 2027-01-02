import unittest
from datetime import date, timedelta
from unittest.mock import patch

import httpx
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app import etf_observations as etf


class Observations(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.db = Session(engine)
        self.addCleanup(engine.dispose)
        self.addCleanup(self.db.close)
        for model in (etf.MarketDaily, etf.MarketValuationDaily, etf.IndustryDaily):
            model.__table__.create(engine)
        self.today = date.today()
        self.period = date(2025, 1, 31)

    def test_only_manufacturing_and_fixed_host(self):
        page = '<a href="./202501/t20250131_1234.html">2025年1月中国采购经理指数运行情况</a>'
        def bulletin(body):
            def respond(request):
                self.assertEqual(request.url.host, "www.stats.gov.cn")
                return httpx.Response(200, text=page if request.url.path.endswith("/") else body)
            with httpx.Client(transport=httpx.MockTransport(respond)) as client:
                return etf.official(client, self.period)
        value = "1月份，制造业采购经理指数（PMI）为<b>51.3</b>%"
        d, item = bulletin("非制造业商务活动指数为53.5%" + value)
        self.assertEqual((d, item["pmi"]), (self.period, 51.3))
        for invalid in ("非制造业商务活动指数为54%", value + value.replace("51.3", "49.1")):
            with self.assertRaises(ValueError):
                bulletin(invalid)

    def test_read_is_inert_and_revisions_are_append_only(self):
        self.assertEqual(etf.history(self.db)["rows"], [])
        self.assertFalse(etf.inspect(self.db.connection()).has_table("etf_observations"))
        etf.Observation.__table__.create(self.db.get_bind())
        def write(pmi, hour, source="国家统计局"):
            data = (self.period, dict(pmi=pmi, source=source, url=""))
            return etf.save(self.db, "pmi", data, f"2025-02-01T{hour}:00:00.000+08:00")
        self.assertTrue(write(49, 10))
        self.assertFalse(write(49, 11))
        self.assertFalse(write(50, 12, "备用"))
        self.assertTrue(write(51, 13))
        self.assertFalse(write(48, 11))
        self.assertEqual([(r["revision"], r["pmi"]) for r in etf.history(self.db)["rows"]], [(1, 49), (2, 51)])

    def test_price_windows_require_synchronous_data(self):
        for i in range(60):
            day = self.today - timedelta(days=i)
            self.db.add(etf.MarketDaily(date=day, index_close=100 if i else 101))
            self.db.add(etf.IndustryDaily(date=day, code="888001", name="甲", close=100 if i else 106))
            if i != 20:
                self.db.add(etf.IndustryDaily(date=day, code="888002", name="乙", close=105))
        self.db.commit()
        d, data = etf.market(self.db, self.today)
        self.assertEqual(d, self.today)
        self.assertEqual([x["excess"] for x in data["industries"]], [5])
        self.assertIsNone(data["erp"])
        self.assertEqual(data["expected"], 31)
        self.assertIsNone(etf.market(self.db, d + timedelta(days=11)))
        etf.Observation.__table__.create(self.db.get_bind())
        with patch.object(etf, "fresh_pmi", side_effect=TimeoutError), patch.object(etf, "collect", return_value=None):
            self.assertEqual(etf.refresh(self.db)["status"], "partial")
            self.assertEqual(etf.refresh(self.db)["updated"], 0)
        self.assertFalse(etf.save(self.db, "market", (d, dict(data, industries=[])), "2099"))
        self.assertEqual(len(etf.history(self.db)["rows"]), 1)

    def test_csi_fallback_requires_same_code_and_dates(self):
        from app.etf_indices import collect, SECTORS
        stamps = [self.today - timedelta(days=i) for i in range(60)]
        def respond(request):
            params = request.url.params
            if "indexCode" in params:
                code = params["indexCode"]
                if code != "000300":
                    return httpx.Response(503)
                return httpx.Response(200, json={"data": [
                    dict(tradeDate=d.strftime("%Y%m%d"), indexCode=code, close=100) for d in stamps]})
            code = params["param"][2:8]
            key = "sh" + code
            dates = stamps if code != "000929" else [d - timedelta(days=1) for d in stamps]
            quote = {key: ["", "", code if code != "000930" else "000000"]}
            return httpx.Response(200, json={"data": {key: {
                "day": [[str(d), 100, 104 if d == self.today else 100] for d in dates], "qt": quote}}})
        with httpx.Client(transport=httpx.MockTransport(respond)) as client:
            period, data = collect(client, self.today, float("inf"))
        self.assertEqual(period, self.today)
        self.assertEqual(set(x["code"] for x in data["industries"]), set(SECTORS)-{"000929", "000930"})
        self.assertTrue(all(x["excess"] == 4 and x["source"] == "腾讯行情" for x in data["industries"]))
        self.assertEqual(data["expected"], 10)
