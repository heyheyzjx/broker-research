"""Synthetic, optional and edition-bound condition excerpts."""
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
from unittest import TestCase
from unittest.mock import patch

from fastapi.testclient import TestClient
import sqlalchemy as sa

from app import contract_archive as archive, contract_conditions as conditions, contract_store as store
from app import margin_contracts
from app.main import app
from test_contract_library import pack, RAW, BASE
from test_margin_contracts import FULL


TERM = "乙方同意的，每次展期期限不得超过180天（自然日），且不得超过合同期限。"
TAKE = "当甲方信用账户维持担保比例超过250％时，可申请提取担保物，但提取后维持担保比例不得低于提取线。"
PAGES = ["第一条 总则。\n第二条 指定方式申请。" + TERM[:15], TERM[15:] + "\n第三条 释义。" + TAKE + "\n第四条 责任。"]
ENDPOINT = BASE + "?conditions=true"


def data(modify=None, raw=RAW, pages=PAGES):
    def add(doc):
        row = doc["records"][1]
        row["conditions"] = dict(
            format="contract-conditions/1", legal=FULL, digest=sha256(raw).hexdigest(),
            text=sha256(json.dumps(pages, ensure_ascii=False).encode()).hexdigest(),
            items=[dict(topic="renewal", ordinal=2, quote=TERM, firstPage=1, lastPage=2),
                   dict(topic="withdrawal", ordinal=3, quote=TAKE, firstPage=2, lastPage=2)])
        if modify:
            modify(row["conditions"], doc)
    return pack(original=raw, pages=pages, modify=add)


class Conditions(TestCase):
    def setUp(self):
        self.engine = sa.create_engine("sqlite://", connect_args={"check_same_thread": False},
                                       poolclass=sa.pool.StaticPool).execution_options(
            schema_translate_map={store.SCHEMA: None})
        self.addCleanup(self.engine.dispose)
        with self.engine.begin() as con:
            archive.install(con)

    def load(self, value):
        scope, bundle = value
        with self.engine.begin() as con:
            return archive.ingest(con, scope, BytesIO(bundle))

    def test_customer_deadline_and_trigger_are_distinct_from_notification_and_sale(self):
        trigger = "维持担保比例低于平仓线时"
        response = "甲方应在通知规定的期限内追加担保物"
        quote = f"当{trigger}，乙方于T+1日发出通知，{response}，否则乙方可于T+3日强制平仓。"
        item = dict(topic="cure", ordinal=4, firstPage=2, lastPage=2, quote=quote, trigger=trigger, response=response)
        pages = [PAGES[0], PAGES[1] + quote]

        def add(proof, _):
            proof["format"] = "contract-conditions/2"
            proof["items"].append(item)

        case = data(add, pages=pages)
        self.load(case)
        with self.engine.connect() as con:
            report = store.condition_report(con, case[0])
        rows = report["documents"][0]["items"]
        self.assertEqual([r["topic"] for r in rows], ["renewal", "withdrawal", "cure"])
        self.assertEqual(rows[-1]["marks"], [dict(role="trigger", unit="basis", text=trigger),
                                             dict(role="response", unit="specified", text=response)])
        self.assertEqual(rows[-1]["quote"], quote)
        with self.assertRaises(ValueError):
            data(lambda p, _: p["items"].append(item), pages=pages)
        with self.assertRaises(ValueError):
            data(lambda p, _: p.update(format="contract-conditions/2"))
        for patch in (dict(trigger=trigger[:-1]), dict(response="乙方于T+1日发出通知"),
                      dict(response=response[:-2]), dict(trigger=response, response=trigger), dict(force=1)):
            def changed(proof, doc):
                add(proof, doc)
                proof["items"][-1] = dict(item, **patch)
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                data(changed, pages=pages)

    def test_deadline_marks_require_the_customer_act_and_an_intact_time(self):
        trigger = "维持担保比例低于平仓线但不低于紧急平仓线"

        def marked(value):
            return conditions.markers(dict(topic="cure", quote=f"若{trigger}，{value}。",
                                           trigger=trigger, response=value))

        duty = "甲方须在次一交易日内追加担保物"
        with self.assertRaises(ValueError):
            marked("甲方须在次交易日内追加担保物")
        other = f"若{trigger}，{duty}。否则按约处理，不再另行通知。"
        self.assertEqual(conditions.markers(dict(topic="cure", quote=other, trigger=trigger,
                                                 response=duty))[-1]["unit"], "session")
        for duty, unit in [("甲方应在T+1日收盘前追加担保物", "close"),
                           ("甲方应在2个交易日内追加担保物", "session"),
                           ("客户须在次一交易日（T+1日）内补充担保物", "session"),
                           ("甲方须在T＋2日14：20前追加保证金", "clock"),
                           ("甲方须在T+1日14:00前补足担保物（现金到账不能晚于15:00）", "clock"),
                           ("要求甲方在通知规定的期限内，采取补充担保物等措施", "specified")]:
            self.assertEqual(marked(duty)[-1], dict(role="response", unit=unit, text=duty))
        for bad in ("乙方应在T+1日通知甲方补足担保物", "甲方应在T+1日收盘前不得追加担保物",
                    "甲方须在下下个交易日内追加担保物", "甲方应在第次一交易日14:50前追加担保物",
                    "甲方须在一个交易日（T+1日）内（T+2日）追加担保物",
                    "甲方应在T+1交易日内追加担保物的规定作废", "甲方应在T+1交易日内追加担保物申请",
                    "甲方须在交易日内补充担保物", "甲方须在T+2日26:00前补充担保物",
                    "甲方须在T+1日收盘前补充担保物或由乙方强制平仓", "甲方应在1个交易日内通知乙方补足担保物",
                    "甲方应在T+1日14:10前补充担保物（另有约定", "甲方未能在次一交易日内补充担保物"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                marked(bad)

    def test_return_shares_keeps_cash_proviso_and_does_not_mistake_financing_for_stock(self):
        cash = "现金偿还（经甲乙双方协商一致）"
        words = "甲方从事融券交易的，可以选择买券还券、直接还券或" + cash + "的方式偿还向乙方融入的证券。"
        item = dict(topic="shareReturn", ordinal=4, quote=words, firstPage=2, lastPage=2)

        def add(packet, _):
            packet["format"] = "contract-conditions/7"
            packet["items"].append(item)

        def passage(line):
            return [PAGES[0], PAGES[1] + "融资部分可使用现金直接还款。" + line]

        for line in (words+words, "甲方选择提前清偿时，" + words, "旧版：" + words, words.replace(cash, "现金偿还")):
            with self.subTest(line=line), self.assertRaises(ValueError):
                self.load(data(add, pages=passage(line)))
        pages = passage(words)
        for change in (lambda p, d: p["items"].append(item),
                       lambda p, d: (add(p, d), p["items"].append(dict(item))),
                       lambda p, d: (add(p, d), p.update(format="contract-conditions/6"))):
            with self.assertRaises(ValueError):
                data(change, pages=pages)
        values = data(add, pages=pages)
        self.load(values)
        with self.engine.connect() as con:
            row = store.condition_report(con, values[0])["documents"][0]["items"][-1]
        self.assertEqual(row["quote"], words)
        self.assertEqual(row["marks"], [
            dict(role="settlement", unit=unit, text=text)
            for unit, text in (("buyBack", "买券还券"), ("deliver", "直接还券"), ("cashTerms", cash))
        ])

    def test_return_cannot_start_inside_an_unrelated_or_negative_clause(self):
        first = "甲方从事融券交易的，可以选择买券还券或直接还券的方式偿还融券负债。"
        fourth = "四、甲方融券卖出后，自次一交易日起可通过买券还券或直接还券的方式偿还融券负债。"
        direct = "客户融券卖出证券后，可以通过直接还券或买券还券的方式向乙方偿还融入证券。"

        def match(prefix, quote):
            item = dict(topic="shareReturn", ordinal=1, quote=quote, firstPage=1, lastPage=1)
            conditions.match_clause(item, "第一条" + prefix + quote, 1, 1, "第一条")

        prefix = "说明。甲方从事融资交易的，可以选择卖券还款或直接还款方式偿还对乙方所负融资债务；"
        match(prefix, first)
        for left, quote in (
            (prefix.replace("可以", "不得"), first),
            (prefix.replace("融资交易", "融券交易"), first),
            (prefix, fourth),
            ("甲方无法偿还对乙方所负融资债务；", first),
            ("二、其他约定；", fourth),
            ("发生强制平仓时；", fourth),
            ("甲方无权向乙方偿还融入资金：", direct),
            ("第三人向乙方偿还融入资金：", direct),
        ):
            with self.subTest(left=left, quote=quote), self.assertRaises(ValueError):
                match(left, quote)

    def test_return_shares_order_does_not_create_priority_or_a_date(self):
        def tag(text):
            return [(m["unit"],m["text"]) for m in conditions.markers(dict(topic="shareReturn",quote=text))]

        methods = "直接还券或买券还券"
        start = "甲方融券卖出后，"
        words = start + "可通过" + methods + "的方式向乙方偿还融入证券"
        output = [("deliver", "直接还券"), ("buyBack", "买券还券")]
        self.assertEqual(tag(words + "。"), output)
        self.assertEqual(tag(words.replace(start, start + "自次一交易日起") + "。"),
                         [("nextSession", "自次一交易日起"), *output])
        for proviso, unit in (
            ("，对于存在多笔融券交易时，按系统默认顺序还款，优先偿还先到期的债务", "multiple"),
            ("，融券卖出的证券暂停交易或其他无法交易的状态的，另行约定偿还方式", "blocked"),
        ):
            head = "（五）" + words + proviso
            self.assertEqual(tag(head + "。")[-1], (unit, proviso[1:]))
            with self.assertRaises(ValueError):
                tag(head + "；")
        segment = "（五）" + words + "；"
        proof = dict(topic="shareReturn", ordinal=1, quote=segment, firstPage=1, lastPage=1)
        intro = "第一条前项。"
        conditions.match_clause(proof, intro + segment + "（六）示例。", 1, 1, "第一条")
        for body in (intro + segment, intro + segment + "需确认。", intro + segment + "（七）其他。"):
            with self.assertRaises(ValueError):
                conditions.match_clause(proof, body, 1, 1, "第一条")
        for text in (
            "仅强平时" + words, "乙方可选择" + methods + "平仓", "甲方可通过" + methods + "追加担保物",
            words.replace("甲方", "乙方"), words.replace("向乙方", "向甲方"), words.replace("可通过", "不得通过"),
            words.replace("融券卖出", "融资买入"), words.replace("证券", "资金"), words + "，本款不适用",
            words.replace("可通过", "可自当日起通过"), words.replace(methods, methods + "或现金偿还"),
            words.replace(methods, "直接还券或直接还券"), words.replace(methods, "先直接还券再买券还券"),
        ):
            with self.subTest(text=text), self.assertRaises(ValueError):
                tag(text + "。")

    def test_credit_terms_in_one_numbered_part_retain_entire_notice_and_prior_debt(self):
        action = "根据评级结果调减或取消甲方的授信额度"
        record = "调整后的授信额度以乙方交易系统的记录为准"
        prior = "调减或取消授信额度前已经发生的融资融券交易仍然有效"
        proviso = "，约定的提前到期情形除外"
        quote = "二、乙方有权根据甲方资信变化等因素对甲方重新进行信用评级，" + action + "，" + record + "；" + prior + proviso + "；"
        item = dict(topic="credit", ordinal=4, quote=quote, firstPage=2, lastPage=2)

        def add(packet, _):
            packet["format"] = "contract-conditions/6"
            packet["items"].append(item)

        before, after = "授信约定：一、说明；", "三、其他。"
        pages = [PAGES[0], PAGES[1] + before + quote + after]
        for line in (before[:-1] + "，" + quote + after, before + quote + "但另有约定；" + after,
                     before + quote + "四、例外。", before + quote + after + quote + after):
            with self.subTest(line=line), self.assertRaises(ValueError):
                self.load(data(add, pages=[PAGES[0], PAGES[1] + line]))
        for change in (lambda p, d: p["items"].append(item),
                       lambda p, d: (add(p, d), p["items"].append(dict(item)))):
            with self.assertRaises(ValueError):
                data(change, pages=pages)
        values = data(add, pages=pages)
        self.load(values)
        with self.engine.connect() as con:
            row = store.condition_report(con, values[0])["documents"][0]["items"][-1]
        self.assertEqual(row["quote"], quote)
        self.assertEqual(row["marks"], [dict(role="creditChange", unit=k, text=v)
                                         for k, v in (("reduce", action), ("record", record), ("prior", prior))])

    def test_credit_change_does_not_approve_requests_or_erase_exceptions(self):
        def tag(text):
            return [m["unit"] for m in conditions.markers(dict(topic="credit", quote=text))]

        terms = "乙方有权根据甲方资信变化等因素，调整甲方的授信额度"
        applications = "如客户要求调整其授信额度，应向乙方发起调整额度的申请，报乙方审批。"
        before = "乙方调整、取消甲方的授信额度，应按照本合同约定的方式及时通知甲方；"
        existing = "调整、取消授信额度前已经发生的融资融券交易仍然有效。"
        limit = "乙方有权随时调减授信额度，并及时通知甲方，除非甲方申请，乙方不得自行调增甲方授信额度，按约办理。"
        self.assertEqual(tag("第五条" + applications), ["request"])
        self.assertEqual(tag(terms + "。"), ["adjust"])
        self.assertEqual(tag("（七）" + before + existing), ["reduce", "notice", "prior"])
        self.assertEqual(tag(limit), ["reduce", "notice", "increase"])
        self.assertEqual(tag("乙方主动调整或甲方申请调整授信额度时，须确认最新数额。"), ["adjust", "request"])
        self.assertEqual(tag("乙方有权随时根据甲方资信对甲方授信额度进行重新评估，根据评估情况适时调减或取消甲方已获得的授信额度，"
                             "甲方应当随时通过交易系统自行查询授信额度变化情况，另按约办理。"), ["reduce", "lookup"])
        for text in (
            applications.replace("报乙方审批", "已自动批准"), applications.replace("客户", "乙方"),
            limit.replace("不得", "可以"), limit.replace("除非甲方申请", "甲方无须申请"),
            before + existing.replace("融资融券", "融资"), before + existing.replace("有效", "无效"),
            terms + "，乙方将取消甲方的授信额度。", terms + "，甲方有权调整授信额度。",
            terms + "，此规定作废。", terms.replace("调整", "不得调整") + "。", "旧版：" + applications,
            before + existing + "新句。", terms + "，" + terms + "。", terms + "，无需通知甲方。",
            "甲方违约的，乙方可以调低信用额度。", terms.replace("授信额度", "可用余额") + "。",
        ):
            with self.subTest(text=text), self.assertRaises(ValueError):
                tag(text)

    def test_issuer_actions_and_earlier_debts_keep_their_actors(self):
        passage = ("乙方调整、取消甲方的授信额度，应按照本合同约定的方式及时通知甲方；"
                   "调整、取消授信额度前已经发生的融资融券交易仍然有效，若乙方根据本合同约定要求提前到期的，甲方应提前了结该交易。")
        proof = dict(topic="credit", quote=passage)
        self.assertEqual([m["unit"] for m in conditions.markers(proof)], ["reduce", "notice", "prior"])
        for actor, names in [("甲方", ("乙方", "丙方")), ("乙方", ("甲方", "丙方")), ("融资融券", ("期权",))]:
            for pos in range(len(passage)):
                if passage.startswith(actor, pos):
                    for name in names:
                        wrong = passage[:pos] + name + passage[pos + len(actor):]
                        with self.subTest(pos=pos, name=name), self.assertRaises(ValueError):
                            conditions.markers(dict(proof, quote=wrong))

    def test_closeout_quote_requires_execution_and_preserves_exceptions(self):
        order = "平仓卖出顺序原则上按照甲、乙的顺序进行"
        power = "享有对平仓顺序的全权决定权"
        quote = "（二）乙方实施平仓时，" + order + "；乙方基于不同状况" + power + "；"
        item = dict(topic="closeout", ordinal=4, quote=quote, firstPage=2, lastPage=2)

        def add(packet, _):
            packet["format"] = "contract-conditions/5"
            packet["items"].append(item)

        before = "强制平仓约定：（一）按约处理；"
        after = "（三）其他约定。"
        for line in (before.replace("强制平仓", "一般处置") + quote + after,
                     before[:-1] + "，" + quote + after,
                     before + quote + "仅在某日除外；" + after, before + quote + after.replace("三", "四"),
                     before + quote + after + quote + after):
            with self.subTest(line=line), self.assertRaises(ValueError):
                self.load(data(add, pages=[PAGES[0], PAGES[1] + line]))
        pages = [PAGES[0], PAGES[1] + before + quote + after]
        with self.assertRaises(ValueError):
            data(lambda p, d: p["items"].append(item), pages=pages)
        values = data(add, pages=pages)
        self.load(values)
        with self.engine.connect() as con:
            row = store.condition_report(con, values[0])["documents"][0]["items"][-1]
        self.assertEqual(row["quote"], quote)
        self.assertEqual(row["marks"], [dict(role="execution", unit="assets", text=order),
                                        dict(role="execution", unit="discretion", text=power)])

    def test_closeout_action_not_voluntary_repayment_or_denied_power(self):
        def tag(text):
            return conditions.markers(dict(topic="closeout", quote=text))

        paired = [
            ("debts", "assets", "不同种类的债务原则上按先偿还融资债务后偿还融券债务的先后顺序执行平仓；本次强制平仓顺序原则上按市值自大至小依次卖出。"),
            ("funds", "assets", "融资业务的强制平仓，首先使用投资者信用账户内的现金直接还款，不足部分，剔除停牌证券，原则上按甲、乙的先后顺序执行平仓。"),
            ("debts", "funds", "同时存在融资债务和融券债务的，按照先归还融资债务、后归还融券债务的顺序进行平仓；融资业务的强制平仓：原则上首先使用投资者信用资金账户内的现金直接还款，不足部分，再使用卖券还款。"),
        ]
        for first, second, quote in paired:
            a, b = tag(quote)
            if "不足部分" in quote:
                long_form = quote.replace("不足部分", "不足归还负债部分")
                self.assertEqual([m["unit"] for m in tag(long_form)], [first, second])
                for bad in ("不足部分，本约定不适用", "不足以证明", "不足归还负债，不得平仓"):
                    with self.subTest(bad=bad), self.assertRaises(ValueError):
                        tag(quote.replace("不足部分", bad))
            self.assertEqual([a["unit"], b["unit"]], [first, second])
            self.assertLess(quote.index(a["text"]), quote.index(b["text"]))
        phrase = "乙方有权自主选择平仓的品种和顺序"
        for unit, text in [
            ("discretion", "出现强制平仓条件时，" + phrase + "，甲方不得就强制平仓执行时间提出异议。"),
            ("discretion", "乙方基于不同状况享有对平仓顺序的全权决定权。"),
            ("debts", "实施强制平仓时，不同种类的债务原则上按先偿还融资债务后偿还融券债务的先后顺序执行平仓。"),
            ("debts", "同时存在融资债务和融券债务的，按照先归还融资债务、后归还融券债务的顺序进行平仓。"),
            ("funds", "融资负债平仓时，采用以下顺序：原则上为先直接还款，再卖券还款；依约处理。"),
            ("choice", "强制平仓时乙方有权自主选择券种、数量、申报价格、时间。"),
        ]:
            with self.subTest(quote=text):
                mark, = tag(text)
                self.assertEqual((mark["role"], mark["unit"]), ("execution", unit))
                self.assertIn(mark["text"], text)
        for text in (
            "甲方不同意" + phrase + "。", phrase + "，但不得采取该措施。",
            phrase + "，本条不适用。", phrase + "，本条已撤销。",
            "不足归还负债部分，" + phrase + "。",
            phrase + "，" + phrase + "。", phrase + "。附注。",
            "乙方无权自主选择平仓的品种和顺序。", "强制平仓时，乙方说明常规顺序。",
            "客户主动平仓时乙方有权自主选择券种、数量、申报价格、时间。",
            "乙方执行平仓时，平仓卖出顺序原则上按照乙、甲的顺序进行。",
            "不同种类的债务原则上按先归还融资债务后归还融券负债的先后顺序执行平仓。",
            "不同种类的债务原则上按先归还融资债务后偿还融券债务的先后顺序执行平仓。",
            "偿还融资负债时，先发生先偿还。", "强制平仓时，依约定的顺序进行平仓。",
            "同时存在融资债务和融券债务的，按照先归还融资债务、后归还融券债务的顺序进行还款。",
        ):
            with self.subTest(quote=text), self.assertRaises(ValueError):
                tag(text)

    def test_repayment_record_anchors_a_method_not_an_inferred_date(self):
        examples = [
            ("sale", "选择卖券还款方式",
             "甲方选择卖券还款方式卖出信用证券账户内证券所得价款，若未指定合约，则按到期日依次偿还。"),
            ("cash", "选择“现金直接还款”方式",
             "甲方选择“现金直接还款”方式偿还融资负债的，将按照融资“先发生先偿还”的原则逐笔偿还。"),
            ("loans", "对于多笔融资合约",
             "除甲方指定合约外，对于多笔融资合约，甲方应按融资交易发生时间的先后顺序首先偿还发生在先的债务。"),
            ("sold", "卖出信用账户内融资买入尚未了结合约的证券所得价款",
             "客户卖出信用账户内融资买入尚未了结合约的证券所得价款，应当先偿还其融资欠款；"
             "客户未了结相关融券交易前，融券卖出所得资金除买券还券外不得另作他用。"),
        ]
        for unit, phrase, quote in examples:
            with self.subTest(unit=unit):
                self.assertEqual(conditions.markers(dict(topic="repayment", quote=quote)),
                                 [dict(role="scenario", unit=unit, text=phrase)])
        bad = [
            examples[3][2].replace("应当", "不得"),
            examples[1][2].replace("现金直接还款", "买券还券"),
            examples[1][2].replace("融资负债", "融券负债"),
            examples[0][2].replace("甲方选择", "甲方禁止选择"),
            examples[0][2].replace("选择", "未选择"),
            examples[0][2].replace("选择", "建议不要选择"),
            examples[0][2].replace("选择", "已撤销选择"),
            examples[0][2].replace("依次偿还", "不依次偿还"),
            examples[0][2].replace("依次偿还", "另外讨论；融券合约优先偿还"),
            examples[0][2].replace("依次偿还", "不再依次偿还"),
            examples[0][2].replace("依次偿还", "依次偿还的约定失效"),
            examples[2][2] * 2,
            "对于同一标的的多笔融券交易，先偿还到期日在前的债务。",
            "甲方可以采用卖券还款或直接还款，其中指定合约优先偿还。",
            "对于多笔融资合约，甲方应按融资交易新规定，先偿还罚息。",
        ]
        for quote in bad:
            with self.subTest(quote=quote), self.assertRaises(ValueError):
                conditions.markers(dict(topic="repayment", quote=quote))

    def test_repayment_retains_numbered_item_separator_on_both_sides(self):
        quote = ("对于多笔融资交易，乙方有权要求甲方按以下顺序偿还债务：1. 22个自然日（含）内到期的合约依次偿还；"
                 "2.再依次偿还本券；3.剩余部分按到期日偿还。")
        raw = quote.replace("22个", "22 个")
        item = dict(topic="repayment", ordinal=4, quote=quote, firstPage=2, lastPage=2)

        def add(packet, _):
            packet["format"] = "contract-conditions/4"
            packet["items"].append(item)

        pages = [PAGES[0], PAGES[1] + raw]
        for text in (raw.replace("1. 22", "1.22"), raw.replace("22 ", "2 2 "), raw.replace("22", "32")):
            with self.subTest(text=text), self.assertRaises(ValueError):
                self.load(data(add, pages=[PAGES[0], PAGES[1] + text]))
        for altered in ("1.22", "1. 2 2", "1. 22 ", "1 . 22"):
            with self.assertRaises(ValueError):
                conditions.markers(dict(item, quote=quote.replace("1. 22", altered)))
        with self.assertRaises(ValueError):
            data(lambda p, _: p["items"].append(item), pages=pages)
        values = data(add, pages=pages)
        self.load(values)
        with self.engine.connect() as con:
            result = store.condition_report(con, values[0])["documents"][0]["items"][-1]
        self.assertEqual(result["quote"], quote)
        self.assertEqual(result["marks"], [dict(role="scenario", unit="loans", text="对于多笔融资交易")])

    def test_interest_operands_do_not_cross_into_lending_fees(self):
        amount = "融资金额"
        rate = "融资年利率÷365"
        formula = "融资利息=" + amount + "×" + rate
        pages = [*PAGES[:-1], PAGES[-1] + "计算方式：" + formula + "；融券费用=示例。"]
        item = dict(topic="interest", ordinal=4, firstPage=2, lastPage=2, quote=formula)

        def extra(packet, _):
            packet["format"] = "contract-conditions/3"
            packet["items"].append(item)

        values = data(extra, pages=pages)
        self.load(values)
        with self.engine.connect() as con:
            report = store.condition_report(con, values[0])
        result = report["documents"][0]["items"][-1]
        self.assertEqual(result["marks"], [dict(role="principal", unit="operand", text=amount),
                                            dict(role="rate", unit="per365", text=rate)])
        self.assertEqual(result["quote"], formula)
        with self.assertRaises(ValueError):
            data(lambda p, _: p.update(format="contract-conditions/3"))
        with self.assertRaises(ValueError):
            data(lambda p, _: p["items"].append(item), pages=pages)
        for fake in (formula.replace("融资利息", "融券费用"), formula + "0", formula + ".1",
                     formula.replace("年", "罚息年"), formula.replace("÷", "+"),
                     formula.replace("金额", "费率"), formula + "×罚息", formula.replace("365", "3 65")):
            with self.assertRaises(ValueError):
                conditions.markers(dict(item, quote=fake))

    def test_day_factor_is_single_and_never_part_of_a_daily_definition(self):
        start = "融资利息=融资金额×融资年利率"
        for ok in [start + "×实际融资天数/360", start + "/360×融资天数"]:
            self.assertEqual(conditions.markers(dict(topic="interest", quote=ok))[-1]["unit"], "per360")
        for fake in [start + "×实际融资天数/360×融资天数",
                     "具体计算标准如下：其中：融资日利率=融资年利率×融资天数/360",
                     "融资利息=（每日融资负债余额×融资日利率）其中，融资日利率=融资利率/360×计算天数"]:
            with self.subTest(fake), self.assertRaises(ValueError):
                conditions.markers(dict(topic="interest", quote=fake))

    def test_interest_requires_intact_boundaries_and_original_line_for_a_following_number(self):
        q = "融资利息=应收融资款×融资年利率/360"
        item = dict(topic="interest", ordinal=4, firstPage=2, lastPage=2, quote=q)
        header = "第四条 计算公式："

        def validate(text):
            conditions.match_clause(item, text, 2, 2, "第四条")

        validate(header + q)
        validate(header + q + "\n2、融券费用另计。")
        for tail in ["2、融券费用另计。", " 2、融券费用另计。", "\n2、计息方法。", "0", ".5", "\n.2", "。"+q]:
            with self.assertRaises(ValueError, msg=tail):
                validate(header + q + tail)
        for value in ["原方案：", "旧计算方式：", "按原规定计算公式：", "此前计算公式：", "修订前计算方式：", "举例说明：", "不适用以下计算公式："]:
            with self.assertRaises(ValueError):
                validate("第四条 " + value + q + "。")
        with self.assertRaises(ValueError):
            validate(header + q.replace("360", "3\n60"))

    def test_daily_interest_uses_no_inferred_denominator(self):
        for day in ["融资日利率", "融资利率（天）"]:
            quote = "融资利息=Σ（融资金额×" + day + "）"
            last = conditions.markers(dict(topic="interest", quote=quote))[-1]
            self.assertEqual(last, dict(role="rate", unit="daily", text=day))

    def test_wording_preserves_unit_and_before_after_scope(self):
        for text, unit in [
            ("每次展期期限不超过八个月。", "months"),
            ("每次展期时间不超过180天。", "days"),
            ("每次展期期限不得超过证券交易所规定的最长期限。", "rule"),
            ("每次展期期限不得超过证券交易所规定的期限（当前为6个月）。", "months"),
            (TERM, "calendar"),
        ]:
            proof = conditions.markers(dict(topic="renewal", quote="最近90天内无违约的，" + text))
            self.assertEqual([(p["role"], p["unit"]) for p in proof], [("term", unit)])
            self.assertNotIn("90天", proof[0]["text"])
        take = conditions.markers(dict(topic="withdrawal", quote=TAKE))
        self.assertEqual(take, [
            dict(role="before", unit="percent", text="维持担保比例超过250％"),
            dict(role="after", unit="line", text="提取后维持担保比例不得低于提取线")])
        for text in ["合约期限六个月，到期可以申请展期。", "展期申请日前180天内无强制平仓记录。",
                     "初始合约期限为半年，每次展期期限不超过180天（交易日）。"]:
            with self.assertRaises(ValueError):
                conditions.markers(dict(topic="renewal", quote=text))

    def test_no_application_rule_from_post_transfer_or_prohibition(self):
        for text in [
            "提取后维持担保比例高于300%，可以继续融资。",
            "提取后维持担保比例高于300%，可申请再次提取。",
            "当维持担保比例超过300％，不得提取资金。",
            "当不满足维持担保比例超过300％，不允许申请提取资金。",
            "提取后另有约定的，不适用维持担保比例不得低于300%的要求。",
        ]:
            with self.subTest(text=text), self.assertRaises(ValueError):
                conditions.markers(dict(topic="withdrawal", quote=text))
        for broken in ("3 .00", "3. 00", "3\n. 00", "30 0"):
            self.assertNotIn("3.00", conditions.condensed(broken))
            self.assertNotIn("300", conditions.condensed(broken))
        self.assertEqual(conditions.condensed("维持 担保比 例300.01％"), "维持担保比例300.01％")

    def test_catalog_rejects_wrong_proof_and_conflicting_same_edition(self):
        for change in [
            lambda p: p.update(legal="未核实"),
            lambda p: p.update(digest="b" * 64),
            lambda p: p.update(text="x"),
            lambda p: p.update(extra=1),
            lambda p: p["items"][0].update(ordinal=True),
            lambda p: p["items"][1].update(firstPage=False),
            lambda p: p["items"][1].update(firstPage=3),
            lambda p: p["items"][1].update(topic="renewal"),
            lambda p: p["items"][0].update(quote="<b>" + TERM),
            lambda p: p["items"][0].update(quote=TERM[:-1]),
        ]:
            with self.assertRaises(ValueError):
                data(lambda p, _: change(p))

        def duplicate(_, doc):
            row = deepcopy(doc["records"][1])
            row["url"] += "/mirror"
            row.pop("conditions")
            doc["records"].append(row)
        with self.assertRaises(ValueError):
            data(duplicate)

    def test_misordered_quotes_truncation_wrong_pages_and_text_fail_atomically(self):
        for change in [
            lambda p: p.update(text="a" * 64),
            lambda p: p["items"][0].update(quote=TERM.split("，", 1)[1]),
            lambda p: p["items"][0].update(quote=TERM.replace("180", "179")),
            lambda p: p["items"][0].update(lastPage=1),
            lambda p: p["items"][0].update(firstPage=2),
            lambda p: p["items"][1].update(ordinal=2),
            lambda p: p["items"][1].update(ordinal=999),
        ]:
            with self.assertRaises(ValueError):
                self.load(data(lambda p, _: change(p)))
        # Do not approve a number spliced across a page or between columns.
        split = TERM.index("180") + 1
        with self.assertRaises(ValueError):
            self.load(data(pages=[PAGES[0] + TERM[15:split], PAGES[1][split-15:]]))
        for altered in [TAKE + TAKE, TAKE.replace("250", "2 50")]:
            with self.assertRaises(ValueError):
                self.load(data(pages=[PAGES[0], PAGES[1].replace(TAKE, altered)]))
        with self.engine.begin() as con:
            for table in (store.files, store.editions, store.batches, store.articles):
                self.assertEqual(con.scalar(sa.select(sa.func.count()).select_from(table)), 0)

    def test_report_is_lazy_batch_read_only_and_pinned_to_current_pages(self):
        value = data()
        scope = value[0]
        self.load(value)
        self.assertTrue(self.load(value)["repeat"])
        statements = []
        sa.event.listen(self.engine, "before_cursor_execute", lambda a, b, q, *_: statements.append(q))
        with self.engine.begin() as con:
            directory = store.library(con, scope)
            row, = (r for r in directory["documents"] if r["kind"] == "contract")
            self.assertEqual(row["conditionCount"], 2)
            self.assertNotIn("conditions", row)
            self.assertNotIn(TERM, str(directory))
            statements.clear()
            result = store.condition_report(con, scope)
            self.assertEqual(result["searchKey"], directory["searchKey"])
            doc, = result["documents"]
            self.assertEqual(set(doc), {"items", "readingKey", "id"})
            self.assertEqual(doc["readingKey"], row["readingKey"])
            self.assertEqual([r["quote"] for r in doc["items"]], [TERM, TAKE])
            self.assertEqual([r["label"] for r in doc["items"]], ["第二条", "第三条"])
            self.assertNotIn(sha256(RAW).hexdigest(), str(result))
            self.assertEqual(len(statements), 3)
            self.assertTrue(all(q.startswith("SELECT") and ".content" not in q for q in statements))
            update = store.articles.update().where(store.articles.c.ordinal == 2)
            con.execute(update.values(label="第三条"))
            with self.assertRaises(ValueError):
                store.condition_report(con, scope)
            con.execute(update.values(label="第二条", body="第三条 总则。" + TERM))
            with self.assertRaises(ValueError):
                store.condition_report(con, scope)
            con.execute(update.values(body="第二条 新版。"))
            with self.assertRaises(ValueError):
                store.condition_report(con, scope)

    def test_reads_reject_type_drift_even_when_dict_equality_hides_it(self):
        value = data()
        scope = value[0]
        self.load(value)
        uid, = [key for key, row in scope.records.items() if "conditions" in row]
        with self.engine.begin() as con:
            for altered in (True, 1.0):
                entry = deepcopy(scope.records[uid])
                entry["conditions"]["items"][0]["firstPage"] = altered
                self.assertEqual(entry, scope.records[uid])
                con.execute(store.citations.update().where(store.citations.c.edition == uid).values(provenance=entry))
                for read in (store.condition_report, store.library):
                    with self.assertRaises(ValueError):
                        read(con, scope)

    def test_same_original_without_opt_in_new_bytes_and_previous_catalog(self):
        old = data()
        self.load(old)
        same = pack(pages=PAGES)
        self.load(same)
        new = pack(original=RAW + b" replacement", pages=PAGES)
        self.load(new)
        with self.engine.begin() as con:
            self.assertEqual(len(store.condition_report(con, old[0])["documents"]), 1)
            for s, _ in [same, new]:
                self.assertEqual(store.condition_report(con, s)["documents"], [])
                self.assertTrue(all("conditionCount" not in d for d in store.library(con, s)["documents"]))

    def test_endpoint_uses_existing_permission_and_separates_search_and_amendments(self):
        seen = []
        scope, content = data(lambda _, doc: seen.append(deepcopy(doc)))
        self.load((scope, content))
        self.assertNotIn("conditions", str(margin_contracts.listing(seen[0])[2]))
        user = {"id": 7, "username": "read", "menus": [], "is_admin": False}
        client = TestClient(app)
        with patch("app.main.current_user", return_value=user), patch("app.deps.engine", self.engine), \
                patch.object(store, "active", return_value=scope) as active:
            self.assertEqual(client.get(ENDPOINT).status_code, 403)
            active.assert_not_called()
            user["menus"] = [dict(code="broker-margin", path="/broker-margin.html")]
            response = client.get(ENDPOINT)
            self.assertEqual(response.status_code, 200)
            self.assertIn("no-store", response.headers["cache-control"])
            self.assertEqual(len(response.json()["documents"]), 1)
            for extra in ("amendments=true", "search=合同", "subject=展期续期"):
                self.assertEqual(client.get(ENDPOINT + "&" + extra).status_code, 422)
