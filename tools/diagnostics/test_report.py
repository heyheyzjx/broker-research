import unittest
import report


def fixture():
    return dict(utc="2026-12-15 12:30",health=True,available_mib=512,swap_used_mib=128,
                disk_free_mib=20000,checkout="unknown",tables=list(report.TABLES[:-1]),active_admins=1,
                containers={name:["running","none","0"] for name in report.CONTAINERS},
                stores={"app_store":["100","12","1","4","2026-12-15 12:00"]})


class ReportTests(unittest.TestCase):
    def test_optional_data(self):
        result, ok = report.summary(fixture())
        self.assertTrue(ok)
        self.assertIn("个人记录表 未确认存在", result)
        self.assertIn("appgallery|无记录",result)

    def test_incomplete(self):
        for k,v in (("health",False),("active_admins",None),("tables",None),("stores",{})):
            self.assertFalse(report.summary({**fixture(),k:v})[1])
        data = fixture()
        data["containers"]["db"] = ["running","unhealthy","1"]
        self.assertFalse(report.summary(data)[1])

    def test_no_untrusted_output(self):
        data = fixture()
        data["tables"].append("private")
        data["unexpected"] = "private"
        self.assertNotIn("private",report.summary(data)[0])
        for key in ["utc","disk_free_mib","checkout"]:
            with self.assertRaises(ValueError):
                report.summary({**data,key:"private\n::warning::bad"})

    def test_old_report_and_incomplete_diagnostics(self):
        self.assertIn("基础巡检", report.summary(fixture())[0])
        diag = dict(worker="unknown", event="unavailable", history=[""], apple=[""], attempt=[""])
        text, ok = report.summary(dict(fixture(), diagnostics=diag))
        self.assertTrue(ok)
        self.assertEqual(text.count("统计未读到"),3)
        self.assertNotIn("已完成 0",text)


    def test_feature_state_refuses_unknown_strings(self):
        diag = dict(worker="absent", event="INCOMPLETE", history=[""], apple=[""], attempt=[""],
                    release=["accepted","v2290-demo1234"],features=["0"]*15,
                    recovery=["legacy","offline","12","15","0","4","1","3"])
        text, ok = report.summary(dict(fixture(), diagnostics=diag))
        self.assertTrue(ok)
        self.assertIn("主站配置 legacy", text)
        self.assertIn("今日已记账 12", text)
        self.assertIn("退避剩余 15", text)
        self.assertNotIn("其他 HTTP", text)
        for k,v in [("features",["1"]*15),("features",["0"]*14+["bad"]),
                    ("release",["accepted","/secret"]), ("release",["secret","none"]),
                    ("recovery",["legacy","secret"]+["0"]*6)]:
            with self.assertRaises(ValueError):
                report.summary(dict(fixture(),diagnostics=dict(diag,**{k:v})))

    def test_v230_archive_state_and_markers(self):
        diag = dict(worker="absent", event="INCOMPLETE", history=[""], apple=[""], attempt=[""],
                    release=["accepted","v2300-demo5678"], features=["0"]*15, recovery=[""],
                    archive=["347","3","6","8","2"])
        def check(**values):
            return report.summary(dict(fixture(), diagnostics=dict(diag, **values)))
        text, ok = check()
        self.assertTrue(ok)
        self.assertIn("V2.30 最近发布步骤 accepted", text)
        new, healthy = check(release=["accepted", "v2310-demo9000"])
        self.assertTrue(healthy)
        self.assertIn("V2.31 最近发布步骤 accepted", new)
        self.assertIn("历史说明 3 · 变更前 6 · 移除前 8", text)
        self.assertTrue(check(release=["collector","v2300-demo5678"])[1])
        self.assertIn("资源不足或已有任务", check(release=["restored","v2300-demo5678","load"])[0])
        with self.assertRaises(ValueError):
            check(release=["restored","v2300-demo5678","SECRET"])
        self.assertFalse(check(archive=[""])[1])
        self.assertFalse(check(archive=["347","3","6","8","1"])[1])
        with self.assertRaises(ValueError):
            check(archive=["secret","1","2","3","4"])

    def test_http_breakdown_validated_and_backwards_compatible(self):
        diag = dict(worker="absent",event="INCOMPLETE",history=[""],attempt=[""],apple=[""],
                    release=["accepted","v2290-demo1234"],
                    recovery=["app","online","12","0","0","4","3","1"])
        counts = "4|4|1|0|0|0|1|0|0|0|3|0|0|2|0".split("|")
        def render(extra):
            return report.summary(dict(fixture(), diagnostics=dict(diag,features=counts+extra)))[0]
        self.assertNotIn("HTTP 明细", render([]))
        summary = render(["404=2,503=1"])
        self.assertIn("APP 独立", summary)
        self.assertIn("HTTP 明细 404 × 2 · 503 × 1",summary)
        for value in ("404=1,404=2","404=1,503=SECRET","401=1","200=3","none","http_404=3","404=-3"):
            with self.assertRaises(ValueError):
                render([value])

    def test_source_totals_and_candidate_scope(self):
        summary = ["12040","40","9000","3000","0","2898","100","2","1200","1200","0",""]
        # Illustrative breakdown, no feeds or stored material in the report.
        counts = ["92","1787","5","1787","2","1","85","980","81","220","51","11","0"]
        diag = dict(worker="absent",event="INCOMPLETE",attempt=[""],apple=[""])
        def render(extra):
            return report.summary(dict(fixture(),diagnostics=dict(diag,history=summary+extra)))[0]
        self.assertNotIn("订阅核对候选",render([]))
        text = render(counts)
        for wanted in ("缺正文 2998 篇","网页列表 1787","旧修订有文字 1","订阅核对候选 980 篇","其他 RSS 11"):
            self.assertIn(wanted,text)
        for i, value in ((0,"secret"),(1,"1786"),(5,"1788"),(8,"86"),(9,"981"),(10,"221")):
            with self.assertRaises(ValueError):
                render(counts[:i]+[value]+counts[i+1:])
        with self.assertRaises(ValueError):
            render(counts[:-1])

    def test_isolated_launch_failures_never_echo_untrusted_text(self):
        for code in ("BASELINE_STOP","ENTRY_MISMATCH","RELEASE_BUSY"):
            self.assertEqual(report.parse_event(("HISTORY_"+code+" ignored secret").encode()), code)

    def test_only_fixed_event_categories(self):
        self.assertEqual(report.parse_event(b"HISTORY_DEFER secret\nHISTORY_STOP outage Error"), "STOP outage")
        self.assertEqual(report.parse_event(b"HISTORY_WAIT secret\nHISTORY_RESUME 429"), "RESUME")
        self.assertEqual(report.parse_event(b'HISTORY_WAIT {"http":429}'), "WAIT rate_limit")
        self.assertEqual(report.parse_event(b'HISTORY_WAIT {"reason":"secret"}'), "WAIT")
        self.assertEqual(report.parse_event(b"HISTORY_STOP secret Error"), "unavailable")
        diag = dict(worker="running",event="WAIT",history=[""],apple=["0"]*4,attempt=["","none"])
        data = dict(fixture(), diagnostics=diag)
        self.assertIn("等待重试",report.summary(data)[0])
        for field, value in [("worker","secret"), ("event","STOP secret"), ("attempt",["","secret"]),
                             ("history", ["0"]*11 + ["secret"]), ("apple",["1","2","3","secret"])]:
            with self.assertRaises(ValueError):
                report.summary(dict(data,diagnostics=dict(diag,**{field:value})))
