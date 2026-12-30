"""Synthetic revision tables. Never put published documents in tests."""
from copy import deepcopy
from io import BytesIO
import json
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient
import sqlalchemy as sa
from sqlalchemy.pool import StaticPool

from app import contract_amendments as amendments, contract_store as store, contract_archive as archive
from app import margin_contracts as catalog
from app.main import app
from test_contract_library import BASE, RAW, pack
from test_margin_contracts import FULL, fixture


def revised(doc):
    record = doc["records"][1]
    record.update(kind="comparison", amendments=dict(
        format="margin-amendments/1", digest=record["digest"], legal=FULL,
        beforeColumn=3, beforeHeading="原文", afterColumn=2, afterHeading="2025 年 1 月版",
        rows=[dict(page=1, table=1, row=3, action="修改", label="第三条", before="比例 120%。", after="比例 125%。"),
              dict(page=1, table=1, row=5, action="新增", label="", before="", after="展期以通知为准。"),
              dict(page=2, table=1, row=1, action="删除", label="附表", before="按照旧附表执行。", after="")]
    ))
    return record["amendments"]


def pair(original=RAW, **fields):
    def revise(doc):
        revised(doc).update(fields)
    return pack(original=original, pages=[], state="original", count=0, modify=revise)


class AmendmentCatalog(TestCase):
    def test_metadata_never_includes_rows_or_raw_hash_and_aliases_must_agree(self):
        doc = fixture()
        revised(doc)
        alias = deepcopy(doc["records"][1])
        alias["url"] += "?file=2"
        doc["records"].append(alias)
        rows = catalog.listing(doc)[2]
        self.assertEqual(len(rows), 2)
        self.assertNotIn("amendments", str(rows))
        self.assertNotIn("125%", json.dumps(rows))
        alias["amendments"]["rows"][0]["before"] = "比例 100%。"
        with self.assertRaises(ValueError):
            catalog.listing(doc)
        del alias["amendments"]
        with self.assertRaises(ValueError):
            store.scope(doc)

    def test_invalid_identity_columns_heading_location_and_empty_cell_policy(self):
        for patch_fields in (dict(format="unknown"), dict(legal="其他"), dict(digest="d"*64),
                             dict(beforeHeading="修订后"), dict(afterHeading="2025年13月版"),
                             dict(afterHeading="原文"), dict(beforeColumn=2), dict(afterColumn=True),
                             dict(url="unreviewed"), dict(rows=[]), dict(rows=None)):
            with self.subTest(patch_fields), self.assertRaises(ValueError):
                pair(**patch_fields)
        for fields in (dict(row=0), dict(table=True), dict(page=1.0), dict(label="<\u202e"),
                       dict(action="删除"), dict(action="未知"), dict(before=""), dict(before="  "),
                       dict(before="比例 125%。"), dict(after="a"*6001), dict(href="outside")):
            doc = fixture()
            revised(doc)["rows"][0].update(fields)
            with self.subTest(fields), self.assertRaises(ValueError):
                store.scope(doc)
        for mode in ("duplicate", "reverse", "contract", "excess"):
            doc = fixture()
            rows = revised(doc)["rows"]
            if mode == "duplicate":
                rows.append(rows[-1])
            elif mode == "reverse":
                rows.reverse()
            elif mode == "excess":
                rows[:] = [dict(rows[0], row=i+1, after="x"*5000) for i in range(101)]
            else:
                doc["records"][1]["kind"] = "contract"
            with self.subTest(mode), self.assertRaises(ValueError):
                store.scope(doc)

    def test_unpaginated_positions_are_not_invented(self):
        data = revised(fixture())
        for media in ("docx", "xls", "xlsx", "html"):
            with self.assertRaises(ValueError):
                amendments.check_file(data, media, 0)
        for r in data["rows"]:
            r["page"] = 0
        data["rows"][1].update(action="增加")
        data["rows"][2].update(table=2)
        amendments.validate(data, FULL, "b"*64, "notice")
        amendments.check_file(data, "docx", 0)
        amendments.check_file(data, "xls", 0)
        with self.assertRaises(ValueError):
            amendments.check_file(data, "pdf", 2)

    def test_reason_layouts_keep_blank_cells_and_physical_worksheet_positions(self):
        for media, sheet, before, after, columns in (
            ("xls", 1, "修订前", "修订后", (5, 6, 7)),
            ("xls", 2, "修订前", "修订后", (3, 4, 5)),
            ("xlsx", 1, "修订前", "修订后", (5, 7, 9)),
            ("xlsx", 1, "现行条款", "修订后条款", (2, 3, 4)),
        ):
            with self.subTest(media=media, sheet=sheet, columns=columns):
                data = revised(fixture())
                data.update(format="margin-amendments/3", beforeHeading=before, afterHeading=after,
                            noteHeading="修订依据或原因", beforeColumn=columns[0], afterColumn=columns[1],
                            noteColumn=columns[2], rows=[
                                dict(page=0, table=sheet, row=4, label="一", action="", before="", after="旧例", note=""),
                                dict(page=0, table=sheet, row=6, label="二", action="", before="条文", after="", note="甲"),
                                dict(page=0, table=sheet, row=7, label="", action="", before="甲", after="乙", note="")])

                def validate(candidate, kind="comparison"):
                    return amendments.validate(candidate, FULL, "b"*64, kind)

                self.assertEqual(validate(data), len("一旧例二条文甲甲乙"))
                amendments.check_file(data, media, 0)
                shown = amendments.public_table(data)
                self.assertEqual(shown, {k: v for k, v in data.items() if k not in {"digest", "legal"}})
                for wrong in {"pdf", "docx", "xls", "xlsx"} - {media}:
                    with self.assertRaises(ValueError):
                        amendments.check_file(data, wrong, 0)
                with self.assertRaises(ValueError):
                    amendments.check_file(data, media, 1)
                with self.assertRaises(ValueError):
                    validate(data, "notice")
                for override in (dict(noteColumn=columns[2] + 1), dict(afterColumn=float(columns[1])),
                                 dict(noteHeading="修订说明"), dict(beforeHeading=after, afterHeading=before),
                                 dict(format="margin-amendments/2"), dict(format="margin-amendments/1")):
                    with self.assertRaises(ValueError):
                        validate({**data, **override})
                for override in (dict(table=3-sheet), dict(row=3), dict(page=1), dict(action="新增"),
                                 dict(after=""), dict(before="旧例"), dict(note=None), dict(note=" "),
                                 dict(note="伪\u202e造"), dict(note="甲"*2001)):
                    case = deepcopy(data)
                    case["rows"][0].update(override)
                    with self.assertRaises(ValueError):
                        validate(case)
                case = deepcopy(data)
                del case["rows"][0]["note"]
                with self.assertRaises(ValueError):
                    validate(case)

    def test_separate_explanation_column_never_infers_a_change_type(self):
        data = revised(fixture())
        data.update(format="margin-amendments/2", beforeHeading="原合同条款", afterHeading="修改后合同条款",
                    noteColumn=4, noteHeading="修订说明", rows=[
                        dict(page=0, table=1, row=8, label="", action="", before="甲", after="乙", note="口径调整"),
                        dict(page=0, table=1, row=9, label="", action="", before="", after="丙", note="明确适用范围")])
        self.assertEqual(amendments.validate(data, FULL, "b"*64, "comparison"), len("甲乙口径调整丙明确适用范围"))
        amendments.check_file(data, "xlsx", 0)
        for media in ("docx", "pdf", "xls"):
            with self.assertRaises(ValueError):
                amendments.check_file(data, media, 0)
        exposed = amendments.public_table(data)
        self.assertEqual(exposed["noteColumn"], 4)
        self.assertEqual(exposed["rows"][1]["action"], "")
        self.assertEqual(exposed["rows"][1]["before"], "")
        self.assertNotIn("digest", exposed)
        self.assertNotIn("noteHeading", amendments.public_table(revised(fixture())))
        for override in (dict(noteColumn=3), dict(noteColumn=2), dict(noteColumn=True),
                         dict(noteHeading="新增"), dict(format="margin-amendments/1"),
                         dict(beforeHeading="修改后合同条款"), dict(afterHeading="原文")):
            with self.subTest(override=override), self.assertRaises(ValueError):
                amendments.validate({**data, **override}, FULL, "b"*64, "comparison")
        with self.assertRaises(ValueError):
            amendments.validate(data, FULL, "b"*64, "notice")
        for override in (dict(action="新增"), dict(after=""), dict(before="丙"), dict(page=1), dict(table=2),
                         dict(note=""), dict(note=None), dict(note="过长"*1001), dict(note="行\t号")):
            case = deepcopy(data)
            case["rows"][1].update(override)
            with self.subTest(field=list(override)), self.assertRaises(ValueError):
                amendments.validate(case, FULL, "b"*64, "comparison")


class AmendmentDatabase(TestCase):
    def setUp(self):
        self.engine = sa.create_engine("sqlite://", connect_args={"check_same_thread": False},
                                      poolclass=StaticPool).execution_options(schema_translate_map={store.SCHEMA: None})
        self.addCleanup(self.engine.dispose)
        with self.engine.begin() as con:
            archive.install(con)

    def load(self, scope, payload):
        with self.engine.begin() as con:
            return archive.ingest(con, scope, BytesIO(payload))

    def test_page_outside_original_rolls_back_and_rows_survive_exact_replay(self):
        def outside(doc):
            revised(doc)["rows"][-1]["page"] = 3
        with self.assertRaises(ValueError):
            self.load(*pack(pages=[], state="original", count=0, modify=outside))
        with self.engine.connect() as con:
            for table in store.TABLES.tables.values():
                self.assertEqual(con.scalar(sa.select(sa.func.count()).select_from(table)), 0)
        first, raw = pair()
        self.assertEqual(self.load(first, raw)["clauses"], 0)
        self.assertTrue(self.load(first, raw)["repeat"])
        with self.engine.connect() as con:
            rows = store.library(con, first)["documents"]
            doc = next(r for r in rows if "amendmentCount" in r)
            self.assertNotIn("125%", str(rows))
            self.assertNotIn("amendments", str(rows))
            self.assertEqual(doc["amendmentCount"], 3)
            payload = store.library(con, first, amendments=True)["documents"]
            self.assertEqual(len(payload), 1)
            table = payload[0]
            self.assertEqual((table["id"], table["amendmentKey"]), (doc["id"], doc["amendmentKey"]))
            self.assertEqual(table["table"]["rows"][0]["after"], "比例 125%。")
            self.assertNotIn("digest", str(payload))
            self.assertEqual(store.read(con, first, doc["id"], True)[1], RAW)

    def test_retracted_snapshot_and_replacement_at_same_url(self):
        a = pair()
        b = pair(RAW + b" B")
        c = pair(RAW + b" B", afterHeading="修订后")
        def without_table(doc):
            doc["records"][1].update(kind="comparison")
        d = pack(original=RAW + b" B", pages=[], state="original", count=0, modify=without_table)
        for snapshot in (a, b, c, d):
            self.load(*snapshot)
        with self.engine.connect() as con:
            first, second, revised_heading, none = [
                store.library(con, current, amendments=True)["documents"] for current, _ in (a, b, c, d)]
            self.assertEqual([len(first), len(second), len(revised_heading), len(none)], [1, 1, 1, 0])
            self.assertNotEqual(first[0]["id"], second[0]["id"])
            self.assertNotEqual(second[0]["amendmentKey"], revised_heading[0]["amendmentKey"])
            self.assertEqual(second[0]["id"], revised_heading[0]["id"])
            self.assertFalse(any("amendmentCount" in r for r in store.library(con, d[0])["documents"]))

    def test_on_demand_endpoint_inherits_access_and_no_store(self):
        scope, raw = pair()
        self.load(scope, raw)
        client = TestClient(app)
        user = {"id": 7, "username": "read", "menus": [], "is_admin": False}
        url = BASE + "?amendments=true"
        with patch.object(store, "active", return_value=scope) as active, patch("app.deps.engine", self.engine):
            for identity, status in [(None, 401), (user, 403)]:
                with patch("app.main.current_user", return_value=identity):
                    self.assertEqual(client.get(url).status_code, status)
                    active.assert_not_called()
            user["menus"] = [dict(code="broker-margin", path="/broker-margin.html")]
            with patch("app.main.current_user", return_value=user):
                self.assertNotIn("125%", client.get(BASE).text)
                data = client.get(url)
                self.assertEqual(data.headers["cache-control"], "private, no-store")
                self.assertEqual(data.json()["documents"][0]["table"]["beforeColumn"], 3)
