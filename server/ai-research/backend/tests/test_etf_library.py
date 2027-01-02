from datetime import date
import unittest
from unittest.mock import patch

import httpx
from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import Session

from app import etf_library as lib, etf_quotes as q

CODE = "510001"
DATES = ["2026-05-06", "2026-05-07", "2026-05-08", "2026-05-11"]
BARS = [[d, 1, 1, 1, 1, 100] for d in DATES]
ITEM = dict(code=CODE, sector="000928")
CASH = [[*DATES[1:], .123]]


def fake():
    return q.assemble(CODE, "样本ETF", DATES, BARS, CASH, date.min, "测试")


class History(unittest.TestCase):
    def setUp(self):
        engine = create_engine("sqlite://")
        self.db = Session(engine)
        self.addCleanup(engine.dispose)
        self.addCleanup(self.db.close)

    def test_cash_header_units_and_identity(self):
        def table(*rows):
            return "<table>" + "".join("<tr>" + "".join("<td>"+x+"</td>" for x in row) +
                                       "</tr>" for row in rows) + "</table>"
        page = "<title>虚构(510001)基金分红送配</title> 暂无分红" + table(
            ("年份", "权益登记日", "除息日", "每10份分红", "分红发放日"),
            ("2026年", DATES[1], DATES[2], "每10份派现金1.2300元", DATES[3])) + table(
            ("年份", "拆分折算日", "拆分类型", "拆分折算比例"), ("暂无拆分信息!",))
        self.assertEqual(q.corporate(page, CODE), (date.min, CASH))
        for bad in (page.replace("每10份", "每份"), page.replace(CODE, "159001"),
                    page.replace(DATES[1], DATES[2]), page[:-15]):
            with self.assertRaises(ValueError):
                q.corporate(bad, CODE)
        info = "基金全称样本交易型开放式指数基金基金简称样本ETF基金代码510001（主代码）基金类型指数型-股票"
        self.assertEqual(q.fund_name(info, CODE), "样本ETF")
        with self.assertRaises(ValueError):
            q.fund_name(info.replace("样本", "港股"), CODE)

    def test_split_and_gaps_never_synthesize(self):
        for bars, split in ((BARS, date.fromisoformat(DATES[1])), (BARS[:1]+BARS[2:], date.min)):
            item = q.assemble(CODE, "样本", DATES, bars, CASH, split, "测试")
            self.assertEqual(item["bars"], BARS[2:])
            self.assertEqual(item["cash"], [])
        with self.assertRaises(ValueError):
            q.assemble(CODE, "样本", DATES, BARS[:-1], CASH, date.min, "测试")

    def test_exact_price_required_for_volume_patch(self):
        def respond(req):
            item = dict(qt={"sh510001": ["", "", CODE]}, day=[[DATES[0], "1", "1", "1", "1", "2.000"]])
            return httpx.Response(200, json=dict(code=0, data={"sh510001": item}))
        raw = [dict(day=DATES[0], open=1, close=1, high=1, low=1, volume=0)]
        with httpx.Client(transport=httpx.MockTransport(respond)) as c:
            q.repair_volume(c, "sh510001", raw, date(2026, 5, 8))
            self.assertEqual(raw[0]["volume"], 200)
            with self.assertRaises(ValueError):
                q.repair_volume(c, "sh510001", [dict(raw[0], volume=0, high=2)], date(2026, 5, 8))

    def test_admin_watch_set(self):
        db = self.db
        self.assertEqual(lib.status(db)["items"], [])
        self.assertFalse(inspect(db.connection()).has_table(lib.Archive.__tablename__))
        for items in ([ITEM, ITEM], [dict(ITEM, code="511001")], [dict(ITEM, sector="<tag>")],
                      [dict(ITEM, url="file")], [dict(ITEM, code="../")]):
            with self.assertRaises(ValueError):
                lib.change(db, items, "")
        version = lib.change(db, [ITEM], "")
        with self.assertRaises(ValueError):
            lib.change(db, [], "")
        self.assertTrue(lib.refresh(db, "stale")["skipped"])
        with patch.object(q, "calendar", return_value=(DATES, "测试")), patch.object(q, "load", return_value=fake()) as fetch:
            self.assertEqual(lib.refresh(db, version)["status"], "ok")
            original = lib.snapshot(db, [CODE], version)
            self.assertEqual(original["dividends"][0]["cash"], .123)
            self.assertEqual(original["instruments"][0]["sector"], "000928")
            fetch.return_value = dict(fake(), cash=[])
            self.assertEqual(lib.refresh(db)["status"], "failed")
            self.assertTrue(lib.status(db)["items"][0]["error"])
            fetch.side_effect = httpx.ReadTimeout("error")
            self.assertEqual(lib.refresh(db)["status"], "failed")
            self.assertEqual(lib.snapshot(db, [CODE], version)["dividends"], original["dividends"])
        lib.change(db, [], version)
        with self.assertRaises(ValueError):
            lib.snapshot(db, [CODE], version)

    def test_task_rechecks_watch_list(self):
        version = lib.change(self.db, [ITEM], "")
        def replace(*args):
            lib.change(self.db, [], version)
            return fake()
        with patch.object(q, "calendar", return_value=(DATES, "测试")), patch.object(q, "load", replace):
            self.assertTrue(lib.refresh(self.db, version)["skipped"])
        self.assertFalse(lib.status(self.db)["items"])
        self.assertIsNone(self.db.get(lib.Archive, CODE))
