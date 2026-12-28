import io
import json
import sys
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

import httpx

with patch.object(sys, "path", [str(Path(__file__).resolve().parents[2] / "ops"), *sys.path]):
    import wechat_compare as trial

APP = ("demo-xy", "星云证券", ("星云通",))
BODY = "登录星云通，进入信用账户点击合约展期"


def post(n, body):
    return SimpleNamespace(title="信用服务", body=body, summary="APP 新增条件单",
        url=f"https://mp.weixin.qq.com/s/{n}", source="星云证券（内部备注）",
        published_at=None, collected_at=None)


def hit(quote):
    return {"app": "demo-xy", "feature": "margin_contract", "quote": quote}


def choice(items):
    return {"finish_reason": "stop", "message": {"content": json.dumps(items)}}


class CompareTests(TestCase):
    def test_same_input_model_sees_negatives_no_rule_output(self):
        other = "打开星云通。进入信用账户点击合约展期"
        posts = [post(1, BODY), post(2, other), post(3, "今日行情 13500000000 https://bad.example/")]
        sent = []

        def handler(request):
            args = json.loads(request.content)
            sent.append(json.loads(args["messages"][1]["content"]))
            body = sent[-1]["正文"]
            return httpx.Response(200, json={"choices": [choice([hit(body)] if "星云通" in body else [])]})

        out = io.StringIO()
        with redirect_stdout(out), httpx.Client(transport=httpx.MockTransport(handler)) as client:
            rows = trial.sample(posts + [posts[0]], 60)
            self.assertTrue(trial.evaluate(rows, [APP], client))
        self.assertEqual(len(sent), 3)
        self.assertEqual(set(sent[0]), {"来源", "标题", "摘要", "正文"})
        for value in ("13500000000", "bad.example", "内部备注", "mp.weixin.qq.com"):
            self.assertNotIn(value, str(sent) + out.getvalue())
        for value in ("'both': 1", "'model_only': 1", "'within_review_gate': 1", "'both_empty': 1"):
            self.assertIn(value, out.getvalue())

    def test_invalid_evidence_and_non_catalog(self):
        row = post(1, BODY)
        for candidate in (hit("虚构的引文"), hit(row.summary), dict(hit(BODY), feature="unknown"),
                          dict(hit(BODY), app="unknown")):
            with self.assertRaises(ValueError):
                trial.parse(choice([candidate]), row, {"demo-xy"})

    def test_limit_and_stop_do_not_treat_errors_as_empty(self):
        calls = []

        def handler(request):
            calls.append(1)
            return httpx.Response(429)

        out = io.StringIO()
        with redirect_stdout(out), httpx.Client(transport=httpx.MockTransport(handler)) as client:
            rows = trial.sample([post(i, BODY) for i in range(8)], 3)
            self.assertEqual(len(rows), 3)
            self.assertFalse(trial.evaluate(rows, [APP], client))
        self.assertEqual(len(calls), 1)
        self.assertIn("429", out.getvalue())
        self.assertNotIn("both_empty", out.getvalue())
