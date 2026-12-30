import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./app-disclosure.cases.mjs";
import "./contract-library.cases.mjs";
import "./contract-coverage.cases.mjs";
import "./contract-editions.cases.mjs";
import "./contract-chronology.cases.mjs";
import "./contract-amendments.cases.mjs";
import "./contract-locator.cases.mjs";
import "./contract-search.cases.mjs";
import "./contract-changes.cases.mjs";
import "./contract-objections.cases.mjs";
import "./contract-intervals.cases.mjs";
import "./contract-conditions.cases.mjs";
import "./practice-contracts.cases.mjs";

const require = createRequire(import.meta.url);
const terminal = require("../assets/broker-terminal.js");

const apps = [
    { app_key: "app-a", broker: "甲证券", app_name: "甲 APP" },
    { app_key: "app-b", broker: "乙证券", app_name: "乙 APP" },
    { app_key: "app-c", broker: "丙证券", app_name: "丙 APP" },
];

test("按功能找应用时，微信和商店线索随 APP 去重且不计入正式覆盖", () => {
    const data = {
        cells: { margin_contract: {
            "app-a": { state: "covered", wechat_count: 1 },
            "app-b": { state: "unknown", wechat_count: 2 },
        }},
        store_hints: [
            { app_key: "app-b", feature_key: "margin_contract" },
            { app_key: "app-c", feature_key: "margin_contract", release_count: 3 },
        ],
    };
    const keys = ["app-a","app-b","app-c","app-c","app-d"];
    assert.equal(terminal.evidenceCount(data,"margin_contract",keys),3);
    assert.equal(terminal.evidenceCount(data,"margin_contract",["app-b","app-d"]),1);
    assert.equal(terminal.evidenceCount(data,"margin_transfer",keys),0);
    assert.equal(terminal.coveredCount("margin_contract",apps,data.cells),1);
});

test("矩阵覆盖数只计 covered，不把 absent/unknown 当作覆盖", () => {
    const cells = {
        margin_order: {
            "app-a": { state: "covered" },
            "app-b": { state: "absent" },
            "app-c": { state: "unknown" },
        },
    };
    assert.equal(terminal.coveredCount("margin_order", apps, cells), 1);
    assert.equal(terminal.coveredCount("missing", apps, cells), 0);
    assert.equal(terminal.cellState({ state: "unexpected" }), "unknown");
});

test("近十二个月统计排除旧记录和未知日期，并计算相邻版本平均间隔", () => {
    const items = [
        { published_at: "2025-12-11T00:00:00Z" },
        { published_at: "2026-03-01T00:00:00Z" },
        { published_at: null },
        { published_at: "2026-01-01T00:00:00Z" },
        { published_at: "2026-01-31T00:00:00Z" },
    ];
    const stats = terminal.calculateVersionStats(items, new Date("2026-12-12T00:00:00Z"));
    assert.equal(stats.count, 3);
    assert.equal(stats.averageDays, 29.5);
    assert.equal(terminal.calculateVersionStats([{ published_at: "2026-01-01T00:00:00Z" }], new Date("2026-12-12T00:00:00Z")).averageDays, null);
});

test("功能对比 CSV 保留证据、转义引号换行并防止公式注入", () => {
    const data = {
        domains: [{ key: "margin", label: "两融十一维" }],
        features: [{ feature_key: "margin_order", domain: "margin", label: "融资买入与融券卖出" }],
        cells: {
            margin_order: {
                "app-a": {
                    wechat_count: 1, wechat_latest: {origin:"body", quote:"=不应执行"},
                    state: "covered", version: "1.2.3", published_at: "2026-01-01",
                    feature: "支持融资买入", evidence: '=HYPERLINK("坏地址","证据，含逗号")', url: "https://example.com/v1",
                },
                "app-b": { state: "absent", feature: "人工核实未覆盖", evidence: "第一行\n第二行" },
            },
        },
    };
    const csv = terminal.buildCompareCsv(data, apps.slice(0, 2));
    assert.ok(csv.includes("原文") && csv.includes("'=不应执行"));
    assert.ok(csv.startsWith("\ufeff\"功能域\",\"feature_key\",\"功能\""));
    assert.ok(csv.includes('"券商名称","APP 名称"'));
    assert.ok(csv.includes('"甲证券","甲 APP"'));
    assert.ok(csv.includes("两融十一维"));
    assert.ok(csv.includes("\"1.2.3\""));
    assert.ok(csv.includes("\"'=HYPERLINK(\"\"坏地址\"\",\"\"证据，含逗号\"\")\""));
    assert.ok(csv.includes("\"第一行\n第二行\""));
    assert.ok(csv.endsWith("\r\n"));
});

test("版本台账与功能时间线使用一致身份，URL 协议限制安全", () => {
    const item = {
        store: "appgallery", app_key: "app-cj", url: "https://example.com/app?id=1",
        version: "13.5.8", version_code: "13508", published_at: "2026-11-01T00:00:00",
    };
    assert.equal(terminal.versionIdentity(item), terminal.versionIdentity({ ...item }));
    assert.notEqual(terminal.versionIdentity(item), terminal.versionIdentity({ ...item, store: "app_store" }));
    assert.equal(terminal.safeUrl("javascript:alert(1)"), "");
    assert.equal(terminal.safeUrl(item.url), item.url);
});

test("同店披露对照按发布时间区分，跳过跨店、同日歧义和缺日期记录", () => {
    const a = {app_key:"a",store:"app_store",version:"2",published_at:"2026-02-01",
        summary:"新说明",disclosures:[{key:"a",label:"展期",quote:"展期申请"}]};
    const b = {...a,version:"1",published_at:"2026-01-01",summary:"旧说明",
        disclosures:[{key:"b",label:"预警",quote:"预警提示"}]};
    const compare = (...older) => terminal.previousDisclosure(a,[a,...older]);
    assert.match(compare(b).result.join(" "), /仅本版提及 · 展期.*仅较早版提及 · 预警/);
    assert.equal(compare({...b,store:"appgallery"}),null);
    assert.equal(compare({...b,package:"other"}),null);
    assert.equal(compare({...b,published_at:null}),null);
    assert.equal(compare(b,{...b,version:"1.1"}),null);
    assert.match(compare({...b,summary:a.summary}).result.join(" "),/说明相同/);
});

test("目录只统计进阶能力，不再保留基础功能切换入口", () => {
    const catalog = require("../../backend/app/data/app_feature_catalog.json");
    const keys = new Set(catalog.features.map(f => f.feature_key));
    assert.equal(keys.size, 49);
    assert.equal(catalog.features.filter(f=>f.domain==="margin").length,25);
    assert.equal(catalog.features.filter(f=>!f.rule_only).length,20);
    assert.deepEqual(catalog.features.filter(f=>f.rule_only).map(f=>f.feature_key).sort(),
        ["account_notice","account_online","account_pnl","account_report","account_risk","account_transfer","terminal_search","trade_batch","trade_fast","wealth_combo","wealth_contact","wealth_invest",
         "ai_screen","ai_service","ai_watch","margin_after_hours","margin_bank","margin_beijing","margin_block","margin_conversion","margin_coupon","margin_entry","margin_fills","margin_service","margin_special","margin_subscription","margin_suitability","margin_vote","trade_split"].sort());
    for(const key of ["margin_credit","margin_smart","margin_calculator","margin_positions"])
        assert.ok(catalog.features.some(f => f.feature_key === key && f.domain === "margin"));
    for (const key of ["trade_stock_order", "trade_ipo", "quote_kline", "margin_order"])
        assert.ok(!keys.has(key));
    for (const key of ["margin_contract", "trade_algo", "margin_risk"])
        assert.ok(keys.has(key));
});

test("功能覆盖、引文区别、缺失证据各自分类", () => {
    const a = {state:"covered",feature:"智能提示",evidence:"实时 提醒"};
    const b = {...a,feature:"风险提示",evidence:"实时   提醒"};
    assert.equal(terminal.comparisonKind([a,b]),"same");
    assert.equal(terminal.comparisonKind([a,{...b,evidence:"盘后提醒"}]),"disclosure");
    assert.equal(terminal.comparisonKind([a,null]),"gap");
    assert.equal(terminal.comparisonKind([null,undefined]),"unknown");
    assert.equal(terminal.comparisonKind([a,null,{state:"absent"}]),"status");
});

test("按关键词或版本号查说明，相同文本仅在同一产品同一商店内合并", () => {
    const row = {app_key:"a",store:"app_store",version:"2.0",summary:"新增  两融试算"};
    const data=[row,{...row,version:"1.1",summary:"新增 两融试算"},
        {...row,app_key:"b"},{...row,store:"appgallery"},{...row,summary:""},{...row,summary:""}];
    assert.equal(terminal.selectNotes(data,"两融",true).length,3);
    assert.equal(terminal.selectNotes(data,"",true).length,5);
    assert.deepEqual(terminal.selectNotes(data," 1.1 ",true),[data[1]]);
    assert.equal(terminal.selectNotes(data,"两融",false).length,4);
});

test("同版引文优先，未核实商店线索不覆盖已确认的版本标签", () => {
    const a = {app_key:"a",version:"1.0",features:[{feature_key:"margin_credit",feature:"额度申请"}]};
    const clue = {app_key:"a",version:"1.0",feature_key:"margin_credit",quote:"新增授信额度申请"};
    const result=terminal.versionMatches({items:[a],store_hints:[clue,{...clue,version:"2.0"}]},"授信与额度");
    assert.equal(result.length,2);
    assert.equal(result[0],a);
    assert.equal(result[1].features[0].hint,true);
    assert.match(result[1].features[0].label,/待核实/);
});

test("同日同名安卓版本的证据只归对应记录，线索与已核摘录分开", () => {
    const a = {app_key:"app-a",store:"xiaomi",version:"1.0",url:"https://example.org/a",published_at:"2026-05-01",
        version_code:"301",id:4,features:[{feature_key:"margin_credit"}]};
    const b = {...a,id:5,version_code:"302",feature_key:"margin_credit",quote:"新增两融授信额度申请"};
    assert.notEqual(terminal.versionIdentity(a),terminal.versionIdentity({...a,id:5}));
    assert.notEqual(terminal.versionIdentity(a),terminal.versionIdentity({...a,version_code:"999"}));
    assert.notEqual(terminal.versionIdentity({...a,id:undefined}),terminal.versionIdentity({...b,id:undefined}));
    const rows = terminal.versionMatches({items:[a],store_hints:[b]},"授信");
    assert.deepEqual(rows.map(x=>[x.id,!!x.features[0].hint]),[[4,false],[5,true]]);
    assert.equal(terminal.versionIdentity({...a,store:"app_store"}),terminal.versionIdentity({...b,store:"app_store"}));
});

test("相同版本和说明按商店区分，演进、矩阵与比较 CSV 保留来源", () => {
    const note={app_key:"app-a",feature_key:"margin_contract",version:"9.5.9",quote:"信用合约查询"};
    const mi={...note,store:"xiaomi",other_store:"app_store"};
    const timeline={store_hints:[mi,note]};
    const feature={feature_key:note.feature_key,label:"合约"};
    const lookup=()=>apps[0];
    assert.equal(terminal.evidenceGroups(timeline.store_hints,true).length,2);
    assert.deepEqual(terminal.versionMatches(timeline,"合约").map(r=>r.store),["xiaomi","app_store"]);
    const rows=terminal.evolutionRows(timeline,"","小米","store",lookup);
    assert.deepEqual(rows.store,[mi]);
    assert.match(terminal.evolutionCsv(rows,"合约",lookup),/小米应用商店/);
    const data={store_hints:[mi],features:[feature]};
    assert.match(terminal.matrixCsv(data,apps,[feature]),/小米应用商店/);
    assert.match(terminal.buildCompareCsv(data,apps),/小米应用商店","Apple App Store/);
});

test("按应用和全部原句折叠相同说明，逐版搜索和导出不受折叠影响", () => {
    const base = {app_key:"app-a",feature_key:"margin_contract",version:"5.22.0",published_at:"2026-01-01T17:01:00",
        quote:"新增负债查询",quotes:["新增负债查询","支持提前展期"],url:"https://example.org/first"};
    const hints = [base, {...base,version:"5.21.0"}, {...base,version:"5.20.0",quotes:undefined},
        {...base,app_key:"app-b",version:"5.19.1"}];
    const groups = terminal.evidenceGroups(hints,true);
    assert.equal(groups.length,3);
    assert.deepEqual(groups[0].also,[hints[1]]);
    assert.equal(terminal.evidenceGroups(hints,false).length,4);
    const timeline = {store_hints:hints,store_total:4,items:[{...base,store:"app_store",version:"5.00.0",
        features:[{feature:"已确认",evidence:"查看负债"}]}],wechat:[{app_key:"app-a",title:"=1+2",url:"javascript:bad"}]};
    const lookup = key => apps.find(a=>a.app_key===key);
    const select = (key,term,source) => terminal.evolutionRows(timeline,key,term,source,lookup);
    const result = select("app-a","提前展期","store");
    assert.deepEqual(result,{versions:[],wechat:[],store:hints.slice(0,2)});
    assert.equal(select("","乙证券","all").store.length,1);
    assert.equal(select("","查看负债","version").versions.length,1);
    const csv = terminal.evolutionCsv(select("app-a","","all"), "合约", lookup);
    assert.match(csv,/5\.21\.0/);
    assert.match(csv,/支持提前展期/);
    assert.match(csv,/2026\/01\/02/);
    assert.match(csv,/'=1\+2/);
    assert.doesNotMatch(csv,/javascript:bad/);
    assert.equal(terminal.truncated(timeline),false);
    assert.equal(terminal.truncated({...timeline,store_total:5}),true);
    assert.equal(terminal.truncated({...timeline,version_total:2}),true);
    assert.equal(terminal.truncated({...timeline,wechat_total:3}),true);
});

test("从功能原文直达完整版本号，避免说明里引用的旧版本和前导零变体", () => {
    const versions = [{version:"9.04.001"},{version:"9.04.0010"},{version:"9.04.1"},
        {version:"10.0",summary:"修复 v9.04.001 的问题"}];
    assert.deepEqual(terminal.selectNotes(versions,"v9.04.001",false), [versions[0]]);
    assert.equal(terminal.selectNotes(versions,"9.04.001",false).length,3);
});

// 同业工作台复用交易终端已核对的版本记录。
const practice = require("../assets/practices.js");
const sampleScene = {key:"extension", name:"合约展期", checks:["批量申请", "自助查询", "审批"]};
const releases = practice.prepare({scenes: [sampleScene], records: [
    {kind:"app", scene:"extension", day:"2026-12-26", broker:"甲证券", app_key:"a", app_name:"甲 APP",
     version:"3.0", quote:"两融展期体验优化", mentions:[]},
    {kind:"app", scene:"extension", day:"2026-12-13", broker:"乙证券", app_key:"b", app_name:"乙 APP",
     version:"2.0", quote:"新增两融批量展期", mentions:["批量申请"]},
    {kind:"app", scene:"extension", day:"2026-12-12", broker:"乙证券", app_key:"b", app_name:"乙 APP",
     version:"1.0", quote:"新增两融批量展期", mentions:["批量申请"]},
    {kind:"news", scene:"extension", day:"2026-12-11", broker:"丙证券", id:"3", stage:"试点或灰度",
     quote:"两融试点合约展期查询", mentions:["自助查询"]},
    {kind:"news", scene:"extension", day:"2026-12-11", broker:"丙证券", id:"3", stage:"预告待核实",
     quote:"两融将上线展期审批", mentions:["审批"]},
    {kind:"news", scene:"extension", day:"2026-12-08", broker:"丁证券", id:"4", stage:"进展待核实",
     quote:"信用账户新增批量展期", mentions:["批量申请"]},
    {kind:"news", scene:"extension", day:"2026-12-08", broker:"戊证券", id:"5",
     quote:"智能客服上线", mentions:[], reference:"研究自助查询"},
]});

test("对读将具体操作放在首位，剔除其他业务借鉴，保留试点和预告阶段", () => {
    const groups = practice.group(releases);
    assert.equal(groups.size, 4);
    assert.deepEqual(practice.choose(groups, []), ["乙证券", "丙证券", "丁证券"]);
    const chosen = practice.choose(groups, ["甲证券","丙证券","丙证券","戊证券","乙证券"]);
    assert.deepEqual(chosen, ["甲证券","丙证券","乙证券"]);
    const rows = practice.matrix(sampleScene, groups, chosen);
    assert.deepEqual(rows.map(r => r.states), [["","","app"],["","pilot",""],["","plan",""]]);
    assert.equal(rows[0].cells[2].length, 2);
    assert.equal(rows[0].different, true);
    assert.equal(practice.matrix(sampleScene, groups, ["乙证券"])[0].different, false);
});
test("对读只合并同一产品引用的相同原句，导出保留版本、机构和安全字段", () => {
    assert.equal(practice.editions(releases).length, 6);
    const result = practice.csv(sampleScene, [...releases, {...releases[0], quote:'  ＝DDE("a,b")', title:"=2+3"}]);
    assert.ok(result.includes('"乙证券","乙 APP","2.0"'));
    assert.ok(result.includes('"乙证券","乙 APP","1.0"'));
    assert.ok(result.includes('"其他业务借鉴"'));
    assert.ok(result.includes('"\u0027  ＝DDE(""a,b"")"'));
    assert.ok(result.includes('"\u0027=2+3"'));
    for (const url of ["javascript:alert(1)", "https://user@host.invalid", "http://bad\\test", null]) {
        assert.equal(practice.safeURL(url), null);
    }
});
test("对读检索跨字段匹配全角英文，日期包含首尾两天", () => {
    assert.equal(practice.filter(releases, "乙 ａｐｐ 批量", "app").length, 2);
    assert.equal(practice.filter(releases, "乙 批量", "news").length, 0);
    assert.equal(practice.within(releases, "2026-12-26", 15).length, 3);
    assert.equal(practice.within(releases, "2026-12-26", 0).length, releases.length);
});

const snapshot = {asOf:"2026-12-26", since:null, sources:{news:"ok",app:"ok"}};
const weekPair = practice.periods(snapshot, 7);
test("两期使用相邻等长自然日，包含边界、跨年和闰日，不读取未来日期", () => {
    assert.deepEqual(weekPair, {priorStart:"2026-12-13", priorEnd:"2026-12-19",
        start:"2026-12-20", end:"2026-12-26", warning:""});
    for (const days of [7, 30, 90, 365]) {
        for (const asOf of ["2024-03-03","2026-01-01","2026-12-31"]) {
            const span = practice.periods({...snapshot, asOf}, days);
            const day = n => new Date(Date.parse(asOf) - n * 86400000).toISOString().slice(0,10);
            const rows = [day(-1), day(0), day(days-1), day(days), day(2*days-1), day(2*days)]
                .map(value => ({...releases[0],day:value}));
            const result = practice.splitPeriods(rows,span);
            assert.deepEqual(result.current,rows.slice(1,3));
            assert.deepEqual(result.prior,rows.slice(3,5));
            assert.equal(result.undated.length,0);
        }
    }
    for (const n of [0, 1, -30, 7.1, 366, NaN]) assert.throws(() => practice.periods(snapshot,n), RangeError);
});

test("对照按机构、场景和提及项分开，保留单边与无细分项的材料，借鉴和仅收录日不计入", () => {
    const collected = {...releases[3], day:weekPair.end, disclosed:false};
    const borrow = {...releases.at(-1), day:weekPair.priorStart, disclosed:true};
    const parts = practice.splitPeriods([...releases, collected, borrow], weekPair);
    assert.deepEqual(parts.undated,[collected]);
    const groups = practice.group([...parts.current,...parts.prior]);
    assert.deepEqual([...groups.keys()],["甲证券","乙证券"]);
    const rows = practice.periodMatrix(sampleScene, groups, ["甲证券","乙证券","丙证券"],weekPair);
    assert.deepEqual(rows.map(r=>r.states), [["current","prior",""],["","prior",""],["","",""],["","",""]]);
    assert.deepEqual(rows.map(r=>r.different), [true,true,false,false]);
    assert.equal(rows[1].cells[1].before,1);
    assert.equal(rows[1].cells[1].now,0);
    assert.equal(practice.periodCell([collected,borrow],weekPair).state,"");
});

test("同一产品双店同文按期计一次，但不同产品、预告转试点、规则和条件变化不能当作同文", () => {
    const old = {...releases[1], provenance:"app_store"};
    const now = {...old, day:weekPair.start, version:"4.0"};
    const mi = {...now,provenance:"xiaomi"};
    const same = practice.periodCell([mi,now,old],weekPair);
    assert.deepEqual([same.state,same.now,same.before,same.current.length],["same",1,1,2]);
    for (const patch of [{broker:"其他证券"},{app_key:"another"}, {quote:"新增单笔展期"}, {condition:"仅专业投资者"},
                         {effective:"1月1日起"}, {rule:true}, {action:"暂停"}]) {
        assert.equal(practice.periodCell([{...mi,...patch},old],weekPair).state,"changed");
    }
    const plan = {...releases[3],day:weekPair.priorEnd,disclosed:true,stage:"预告待核实"};
    const trial = {...plan,id:"7",day:weekPair.start,stage:"试点或灰度"};
    assert.equal(practice.periodCell([plan,trial], weekPair).state, "changed");
    assert.equal(practice.periodCell([plan,{...trial,stage:plan.stage}], weekPair).state, "same");
    const periodRows = practice.periodMatrix(sampleScene, practice.group([old,now,mi]),["乙证券"],weekPair);
    assert.equal(periodRows.filter(r=>r.different).length,0);
});

test("来源故障或可读窗口不满两期时不判差异，单选可读来源仍可核对", () => {
    const partial = {...snapshot, sources:{news:"unavailable",app:"ok"}};
    for (const data of [partial, {...snapshot,since:"2026-12-14"}]) {
        const span = practice.periods(data,7);
        assert.ok(span.warning);
        const [row] = practice.periodMatrix(sampleScene,practice.group(releases),["乙证券"],span);
        assert.equal(row.different,false);
        assert.equal(row.cells[0].state,"partial");
        assert.equal(row.cells[0].before,1);
        assert.match(practice.csv(sampleScene,releases,span),/暂缓比较/);
    }
    for (const store of ["app","xiaomi","app_store"]) assert.equal(practice.periods(partial,7,store).warning,"");
    const restricted = {...snapshot, sources:{news:"ok",app:"restricted"}};
    assert.equal(practice.periods(restricted,7,"news").warning,"");
    assert.ok(practice.periods(restricted,7,"app").warning);
    assert.equal(practice.periods({...snapshot,since:weekPair.priorStart},7).warning,"");
});

test("差异模式排除两期同文，规则变化和单边证据仍可追溯", () => {
    const old = releases[1];
    const now = {...old, day:weekPair.start, version:"3.0"};
    const extra = {...now,quote:"支持两融单笔展期"};
    const prior = {...old,quote:"仅限符合要求的账户"};
    const rows = [old,now,extra,prior];
    const matches = practice.periodMatches(rows,weekPair);
    assert.deepEqual(rows.map(r=>matches.get(r)),["same","same","current","prior"]);
    const delta = practice.csv(sampleScene,rows,weekPair,true);
    assert.equal(delta.split("\r\n").length,3);
    assert.ok(delta.includes("支持两融单笔展期") && delta.includes("仅限符合要求的账户"));
    assert.ok(!delta.includes(old.quote));
    assert.match(delta,/"材料有别","仅本期有"/);
    assert.match(delta,/"材料有别","仅上期有"/);
    const single = practice.csv(sampleScene, [old,now,extra],weekPair,true);
    assert.equal(single.split("\r\n").length,2);
    assert.match(single,/"仅本期有","仅本期有"/);
});

test("两期导出按场景和日期逐条保留来源与版本，继续防公式和危险链接", () => {
    const prior = {...releases[1],provenance:"app_store",source:"Apple",url:"javascript:bad",title:"=F(1)"};
    const current = {...prior,day:weekPair.end, version:"3.1", url:"https://example.org/version"};
    const raw = [prior, current, {...current,provenance:"xiaomi",source:"小米"},
        {...current,scene:"order",quote:"其他场景"}, {...current,reference:"跨业务"}, {...current,disclosed:false},
        {...current,day:"2025-01-01"}];
    const csv = practice.csv(sampleScene,raw,weekPair);
    const lines = csv.split("\r\n");
    assert.equal(lines.length,4);
    assert.match(lines[1],/"上期","2026-12-20","2026-12-26","2026-12-13","2026-12-19","两期同文"/);
    assert.match(lines[2],/"3.1".*"本期"/);
    assert.match(lines[3],/小米.*https:\/\/example.org\/version/);
    assert.ok(csv.includes('"\'=F(1)"'));
    assert.doesNotMatch(csv,/javascript:bad|其他场景|跨业务|2025-01-01/);
});

test("对读区分线索、核验和商店版本说明，规则条件随证据导出", () => {
    const rule = {kind:"news", provenance:"summary", rule:true, action:"调整", effective:"12月21日",
        condition:"风险测评为积极型或激进型", quote:"两融展期条件调整", mentions:["规则与适用条件"]};
    const text = practice.csv(sampleScene, [rule, {...rule, provenance:"title", verified:true}, ...releases]);
    for (const label of ["AIHOT 摘要 · 线索待核对", "AIHOT 标题 · 已核验原文片段", "App Store 版本说明",
                         "两融规则", "12月21日", rule.condition]) assert.ok(text.includes(label), label);
    assert.ok(!text.includes("原句"));
});

test("来源故障优先于缺失，只有明确的 APP 目录才判断覆盖", () => {
    const data = {sources:{news:"ok", app:"ok"}, appBrokers:["甲证券"]};
    assert.equal(practice.absence(data, "", "乙证券"), "未发现披露");
    assert.equal(practice.absence(data, "app", "乙证券"), "APP 目录未覆盖");
    assert.equal(practice.absence(data, "xiaomi"), "未发现披露");
    assert.equal(practice.absence(data, "xiaomi", "甲证券"), "未发现披露");
    assert.equal(practice.absence({...data, appBrokers:null}, "app", "乙证券"), "未发现披露");
    data.sources.app = "unavailable";
    assert.equal(practice.absence(data, "", "乙证券"), "数据暂不可用");
    assert.equal(practice.absence(data, "news", "乙证券"), "未发现披露");
});

const checkedOrg = "示例机构";
const directory = {
    ...snapshot, scenes:[sampleScene],
    products:[
        {broker:checkedOrg, app_key:"a", app_name:"示例甲", stores:{app_store:"801", xiaomi:"invalid.one"}},
        {broker:checkedOrg, app_key:"b", app_name:"示例乙", stores:{app_store:"802"}}
    ],
    conflicts:[weekPair.start,weekPair.end,weekPair.priorEnd].map(day=>({app_key:"b", provenance:"app_store", day}))
};
const appRecord = {...releases[1], broker:checkedOrg, app_key:"a", app_name:"示例甲", version:"2.0", scene:"extension",
    day:weekPair.start, collected:weekPair.end, mentions:["批量展期"], stage:"版本说明", provenance:"app_store", source:"苹果"};
const newsRecord = {kind:"news", broker:checkedOrg, scene:"order", title:"信用交易", source:"示例渠道",
    id:"public-a", provenance:"summary", day:weekPair.start, disclosed:true, stage:"进展待核实",
    quote:"信用交易新增批量下单", mentions:["批量委托"]};

test("核查按七个环节、产品与商店独立列缺口，冲突不归入业务，仅收录日另外列示", () => {
    const records = practice.prepare({...directory, records:[
        appRecord, {...appRecord,version:"2.1",disclosed:false}, {...appRecord,version:"2.2",day:weekPair.priorEnd},
        newsRecord, {...newsRecord,scene:"position",id:"p",verified:true,quote:"新增持仓明细"},
        {...newsRecord,scene:"debt",id:"d",verified:true,quote:"新增负债查询"},
        {...newsRecord,scene:"entry",id:"e"}, {...appRecord,reference:"其他业务"},
        {...newsRecord,scene:"service"}, {...appRecord,app_key:"b",quote:"未来资料",day:"2026-12-27"}
    ]});
    const rows = practice.auditRows(directory, records, [checkedOrg],"",weekPair.start);
    assert.deepEqual([...new Set(rows.map(r=>r.step?.name).filter(Boolean))],
        ["开户与授信","担保品划转","信用委托","持仓与负债","合约展期","还款还券","风险与提醒"]);
    assert.equal(rows.length, 7 * 4 + 2);
    assert.equal(rows.filter(r=>r.level==="empty").length, 25);
    assert.equal(rows.find(r=>r.level==="conflict").items.length, 0);
    assert.equal(rows.find(r=>r.level==="conflict").storeId, "802");
    assert.equal(rows.find(r=>r.level==="conflict").dates.size, 2);
    assert.equal(rows.find(r=>r.level==="conflict").lastDay, weekPair.end);
    assert.equal(rows.find(r=>r.level==="version").first.storeId, "801");
    assert.equal(rows.find(r=>r.level==="verified").items.length, 2);
    assert.equal(rows.find(r=>r.level==="lead").items.length, 2);
    assert.equal(rows.find(r=>r.level==="undated").first.version, "2.1");
    const csv = practice.reviewCSV(rows, null, weekPair.start, weekPair.end);
    assert.equal(csv.split("\r\n").length, 1 + practice.reviewCount(rows));
    assert.match(csv,/产品冲突/);
    assert.match(csv,/"2026-12-26","2","仅目录标识/);
    assert.match(csv,/"2026-12-20","2026-12-26","版本说明"/);
    assert.match(csv,/store=app_store&version=2.0/);
    assert.doesNotMatch(csv,/未来资料|其他业务|"2.2"/);
    const store = practice.auditRows(directory, records, [checkedOrg],"xiaomi");
    assert.equal(store.length, 7);
    assert.ok(store.every(r=>r.level==="empty" && r.storeId==="invalid.one"));
    assert.equal(practice.filter(records,"801", "app").length, 4);
    const scoped = practice.auditRows(directory, [appRecord,{...appRecord, version:"3.0", clue:true, stage:"预告待核实"}], [checkedOrg],"app");
    assert.equal(scoped.find(r=>r.level==="lead").first.version,"3.0");
    assert.equal(scoped.find(r=>r.level==="version").items.length,1);
    const ambiguous = practice.auditRows(directory,[{...appRecord,version:"体验版"}],[checkedOrg],"app");
    assert.match(practice.reviewCSV(ambiguous,null,"",weekPair.end),/入口待核实/);
});

test("新闻同文转载按期合并，仍保留来源；同题、范围或阶段不同不能合并", () => {
    const article = {...newsRecord,report:1};
    const republication = {...article,id:"copy",source:"转载渠道"};
    const prior = {...article,id:"prior",day:weekPair.priorEnd};
    assert.equal(practice.editions([article,republication]).length,1);
    assert.equal(practice.periodCell([prior,republication],weekPair).state,"same");
    assert.equal(practice.meetingRows([article,republication,prior],[checkedOrg],weekPair).length,0);
    for (const change of [{report:2},{stage:"试点或灰度"},{audience:"部分营业部"},{quote:"信用交易新增批量撤单"}]) {
        const other = {...republication,...change};
        assert.equal(practice.editions([article,other]).length,2);
        assert.equal(practice.periodCell([prior,other],weekPair).state,"changed");
    }
    assert.equal(practice.editions([newsRecord,{...newsRecord,id:"similar"}]).length,2);
    const all = practice.meetingRows([article,republication,prior],[checkedOrg],weekPair,false);
    const csv = practice.reviewCSV(all,weekPair,"",weekPair.end);
    assert.equal(csv.split("\r\n").length,4);
    for (const id of ["public-a","copy","prior"]) assert.ok(csv.includes("selected="+id));
});

test("周会按业务动作列示阶段变化、范围和问题，筛选后逐条导出原始记录", () => {
    const prior = {...newsRecord,id:"before",day:weekPair.priorEnd,stage:"预告待核实"};
    const now = {...newsRecord,id:"after",stage:"试点或灰度",audience:"仅限部分客户",quote:" =1+2"};
    const appPrior = {...appRecord, day:weekPair.priorStart};
    const twin = {...appRecord, provenance:"xiaomi",source:"小米"};
    const inputs = [appRecord,appPrior,twin,prior,now,{...now,day:weekPair.priorEnd,disclosed:false,quote:"日期未知"},
        {...now,broker:"未选机构"}, {...now,reference:"借鉴"}, {...now,scene:"market",quote:"非七类业务"}];
    const delta = practice.meetingRows(inputs,[checkedOrg],weekPair);
    assert.equal(delta.length,1);
    assert.equal(delta[0].label,"预告 → 试点或灰度");
    assert.match(delta[0].question,/试点/);
    assert.equal(delta[0].items.length,2);
    const csv = practice.reviewCSV(delta,weekPair,"",weekPair.end);
    assert.equal(csv.split("\r\n").length,3);
    assert.match(csv,/"' =1\+2"/);
    assert.match(csv,/仅限部分客户/);
    assert.doesNotMatch(csv,/未选机构|日期未知|借鉴|非七类业务|小米/);
    const all = practice.meetingRows(inputs,[checkedOrg],weekPair,false);
    assert.equal(all.length,2);
    assert.equal(practice.reviewCount(all),5);
    assert.equal(all[1].label,"两期同文");
    assert.equal(all[1].parts.now,1);
    const unrelated = practice.meetingRows([prior,{...now,source:"其他渠道"}],[checkedOrg],weekPair);
    assert.equal(unrelated[0].label,"材料有别");
});

test("来源故障暂缓周会判断；只读账号不显示产品目录、店内材料或冲突", () => {
    const partial = {...directory,sources:{news:"unavailable",app:"ok"}};
    const span = practice.periods(partial,7);
    const records = practice.prepare({...partial,records:[appRecord,newsRecord]});
    assert.equal(records.length,1);
    const meeting = practice.meetingRows(records,[checkedOrg],span);
    assert.equal(meeting[0].label,"暂缓比较");
    assert.doesNotMatch(practice.reviewCSV(meeting,span,"",span.end),/仅本期有|仅上期有/);
    const sources = practice.auditRows(partial,records,[checkedOrg]);
    assert.equal(sources.filter(r=>r.level==="failed").length,7);
    const restricted = {...directory,sources:{news:"ok",app:"restricted"}};
    const allowed = practice.prepare({...restricted,records:[appRecord,newsRecord]});
    assert.deepEqual(allowed.map(r=>r.kind),["news"]);
    const rows = practice.auditRows(restricted,allowed,[checkedOrg]);
    assert.equal(rows.length,7);
    assert.doesNotMatch(practice.reviewCSV(rows,null,"",weekPair.end),/苹果|小米|801|示例甲|产品冲突|broker-terminal/);
});

test("超过单次上限的演进按来源分别拼接，合并原文不丢导出行", async () => {
    const fields=[["items","version_total"],["store_hints","store_total"],["wechat","wechat_total"]];
    const totals=[1003, 1, 500];
    const calls=[];
    function read(offset) {
        const batch={offset};
        fields.forEach(([key,n],i)=>{
            batch[n]=totals[i];
            batch[key]=Array.from({length:Math.max(0,Math.min(totals[i]-offset,500))},(_,j)=>
                ({app_key:"app-a",version:String(offset+j),quote:"新增信用账户合约展期",feature_key:"margin_contract"}));
        });
        return batch;
    }
    const first=read(0);
    const result=await terminal.completeHistory(first,async offset=>{
        calls.push(offset);
        return read(offset);
    },fields,500);
    assert.deepEqual(calls,[499,998]);
    assert.equal(first.items.length,500);
    assert.equal(terminal.truncated(result),false);
    assert.equal(result.items.at(-1).version,"1002");
    assert.equal(result.wechat.length,500);
    assert.equal(result.store_hints.length,1);
    assert.equal(new Set(result.items.map(x=>x.version)).size,1003);
    const lines=terminal.evolutionCsv({versions:result.items,store:result.store_hints,wechat:result.wechat},
        "合约",()=>apps[0]).trim().split("\r\n");
    assert.equal(lines.length,1505);
});

test("读取到缺页、错位、总数变化或断网时不交付局部明细，允许从首屏重试",async()=>{
    const first={total:5,offset:0,items:[1,2,3]};
    const fields=[["items","total"]];
    const next={total:5,offset:2,items:[3,4,5]};
    const go=read=>terminal.completeHistory(first,read,fields,3);
    for(const bad of [{...next,items:[3]}, {...next,items:[2,4,5]}, {...next,total:6}, {...next,offset:0}]) {
        await assert.rejects(go(async()=>bad),/重新读取/);
    }
    await assert.rejects(go(async()=>{throw Error("断网");}),/断网/);
    assert.deepEqual(first.items,[1,2,3]);
    assert.deepEqual((await go(async()=>next)).items,[1,2,3,4,5]);
    assert.deepEqual((await terminal.completeHistory({total:0,items:[],offset:0},
        ()=>assert.fail("空结果多发一次请求"),fields,3)).items,[]);
});

test("两融资料优先显示不同券商，无资料产品后置，排序不代表核实结果", () => {
    const more={app_key:"app-d",broker:apps[1].broker,app_name:"同门"};
    const features=[{feature_key:"margin_contract",domain:"margin"}, {feature_key:"margin_risk",domain:"margin"},
        {feature_key:"trade_grid",domain:"trade"}];
    const data={cells:{
        margin_contract: {"app-b": {wechat_count: 1}, "app-d": {state:"covered"}},
        trade_grid: {"app-a": {state:"covered"}},
    }, store_hints:[{app_key:"app-d", feature_key:"margin_risk"}]};
    const all=[...apps,more], snapshot=structuredClone(all);
    const ranked=terminal.rankProducts(data,all,features);
    assert.deepEqual(ranked.ordered,[more,apps[0],apps[1],apps[2]]);
    assert.deepEqual(all,snapshot);
    assert.equal(ranked.withMaterial,3);
    assert.equal(ranked.counts.get("app-d"),2);
    assert.equal(ranked.counts.get("app-b"),1);
    assert.deepEqual(terminal.rankedRows(data,[...features].reverse(),[more, apps[1]]),features);
    assert.equal(terminal.comparisonLabel(data,"margin_contract",["app-b","app-c"]),"仅有待核线索");
    assert.equal(terminal.comparisonLabel(data,"margin_risk",["app-a","app-c"]),"均未披露");
});

test("矩阵导出按列分产品，保留原句并区分待核实、未披露和正式证据", () => {
    const data={cells:{f:{"app-a":{state:"covered", feature:"已确认",evidence_source:"manual"},
        "app-b":{wechat_count:1,wechat_latest:{title:"操作方法",quote:"打开信用合约"}}}},
        store_hints:[{app_key:"app-b",feature_key:"f",version:"V1.3",quotes:['查询"信用"合约',"批量展期"],
            url:"javascript:bad"}]};
    const rows=terminal.matrixCsv(data,[{...apps[0],broker:" =1+2"},...apps.slice(1)],[{label:"合约",feature_key:"f"}]);
    assert.ok(rows.startsWith("\ufeff\"券商名称\",\"' =1+2\",\"乙证券\",\"丙证券\"\r\n"));
    assert.ok(rows.includes('"合约","已覆盖\n人工核验\n已确认","商店原文 · 待核实\nApple App Store\nV1.3\n查询""信用""合约\n批量展期'));
    assert.ok(rows.endsWith('公众号线索 · 待核实\n操作方法\n打开信用合约","未披露"\r\n'));
    assert.ok(!rows.includes("javascript:"));
});

test("整数版和自带 V 的版本能精确查回，显示前缀只加一次", () => {
    const versions=[{version:"V3.09"},{version:"v3.090"},{version:"7"},{version:"70"}];
    assert.deepEqual(terminal.selectNotes(versions,"v3.09",false),[versions[0]]);
    assert.deepEqual(terminal.selectNotes(versions,"v7",false),[versions[2]]);
    assert.deepEqual(versions.map(r=>terminal.versionLabel(r.version)),["V3.09","v3.090","v7","v70"]);
});

test("版本导出跟随搜索与商店过滤，保留设备上尚未加载的版本和显示时合并的记录", () => {
    const path = terminal.ledgerExportPath("/api/broker/apps?days=0&store=xiaomi&appKey=app-cc&limit=30&adjacent=true"+
        "&q=%25_%26%2B%3F&quality=duplicate&collapse=true&featureKey=margin_contract&offset=31");
    const url = new URL(path,"https://example.org");
    assert.equal(url.pathname,"/api/broker/apps/versions.csv");
    assert.deepEqual(Object.fromEntries(url.searchParams),{store:"xiaomi",appKey:"app-cc",q:"%_&+?",
        quality:"duplicate",featureKey:"margin_contract"});
    assert.equal(terminal.ledgerExportPath("/api/broker/apps?store=tracked&broker=ABC"),
        "/api/broker/apps/versions.csv?store=tracked&broker=ABC");
    for (const value of ["=1"," -2","\t文本"," \ufeff＋1","＠cmd","\u0001@text"]) {
        assert.equal(terminal.csvCell(value), "\"'" + value + "\"");
    }
    assert.equal(terminal.csvCell('文本，换行\n"原文"'),'"文本，换行\n""原文"""');
});

test("安卓两融只采用同一商店的已核实原句，跨平台新版本与候选线索不覆盖该原句", () => {
    const data = {apps, cells:{margin_smart:{"app-a":{feature:"另一平台", store:"app_store"}}},
        store_hints:[{app_key:"app-c",feature_key:"margin_smart",quote:"另一条线索"}],
        android_cells:{margin_smart:{"app-a":{feature:"信用智能委托",store:"xiaomi",state:"covered"}}}};
    const narrow = terminal.androidView(data);
    assert.deepEqual(narrow.apps, [apps[0]]);
    assert.equal(narrow.cells.margin_smart["app-a"].store, "xiaomi");
    assert.equal(narrow.cells.margin_smart["app-a"].feature, "信用智能委托");
    assert.deepEqual(narrow.store_hints, []);
    assert.equal(data.cells.margin_smart["app-a"].feature, "另一平台");
    assert.equal(terminal.androidView({...data,android_cells:undefined}).apps.length,0);
});

test("周会不能将苹果预告与安卓试点拼作同一条进展", () => {
    const before = {...appRecord,day:weekPair.priorStart,stage:"预告待核实",clue:true};
    const after = {...appRecord,stage:"试点或灰度",clue:true};
    const label = changed=>practice.meetingRows([before,{...after,...changed}],[checkedOrg],weekPair)[0].label;
    assert.equal(label({}),"预告 → 试点或灰度");
    assert.equal(label({provenance:"xiaomi",source:"小米"}),"材料有别");
    assert.equal(label({app_key:"b"}),"材料有别");
    assert.equal(label({storeId:"999"}),"材料有别");
    assert.equal(label({provenance:""}),"材料有别");
    const still = {...appRecord,quote:"仅限专业投资者",stage:"范围受限"};
    const rows = [before, after, still, {...still,day:weekPair.priorEnd}];
    for (const changes of [false, true]) {
        const [entry] = practice.meetingRows(rows, [checkedOrg], weekPair, changes);
        assert.equal(entry.label,"材料有别");
        assert.match(entry.question,/范围限制/);
        assert.equal(entry.items.length,changes ? 2 : 4);
        assert.equal(practice.reviewCSV([entry],weekPair,"",weekPair.end).includes(still.quote), !changes);
    }
});

test("披露轨迹按机构、场景、具体操作及渠道独立核对，按日期而非版本号排序", () => {
    const records=practice.prepare({...directory,records:[
        {...appRecord,day:weekPair.priorStart,version:"3.0"},
        {...appRecord,day:weekPair.priorEnd,quote:"批量展期限定账户",stage:"试点或灰度",audience:"部分客户"},
        appRecord,{...appRecord,version:"2.2"},
        {...appRecord,provenance:"xiaomi",source:"小米",version:"2.3"},
        {...appRecord,disclosed:false,version:"3.1"},
        {...appRecord,app_key:"b",app_name:"示例乙",disclosed:false},
        {...appRecord,broker:"未选机构"},{...appRecord,reference:"其他业务"},
        {...appRecord,day:"2026-12-31",quote:"未来"},{...appRecord,scene:"other"},
        {...appRecord,day:"2026-11-31",quote:"无效日期"},
        {...newsRecord,scene:"extension",mentions:["批量展期","在线办理","在线办理"],quote:"=不执行"},
        {...newsRecord,scene:"extension",mentions:["批量展期"],source:"转载渠道"},
    ]});
    const units=practice.trails(records.reverse(),[checkedOrg],weekPair.priorStart,weekPair.end);
    assert.equal(units.length,6);
    const first=units[0];
    assert.equal(first.level,"changed");
    assert.deepEqual(first.days.map(d=>d.day),[weekPair.priorStart,weekPair.priorEnd,weekPair.start]);
    assert.equal(first.changes,2);
    assert.equal(first.undated.length,1);
    assert.equal(first.days[2].batch.length,2);
    assert.equal(units.filter(u=>u.level==="undated").length,1);
    assert.equal(units.filter(u=>u.level==="single").length,4);
    assert.equal(units.find(u=>u.items[0].provenance==="xiaomi").items[0].storeId,"invalid.one");
    const csv=practice.trailCSV(units,"",weekPair.end,directory.scenes);
    assert.match(csv,/仅收录日/);
    assert.match(csv,/无披露日，未比较/);
    assert.match(csv,/'=不执行/);
    assert.doesNotMatch(csv,/未选机构|其他业务|未来|无效日期/);
    assert.equal(csv.split("\r\n").length,practice.reviewCount(units)+1);
});

test("同日不按先后推断阶段，同文增加版本、倒序输入、收录日和核验状态不改变日间判断", () => {
    const x=appRecord, y={...appRecord,version:"3.2",stage:"预告待核实",clue:true};
    const previous=[x,y].map(r=>({...r,day:weekPair.priorStart,version:"1.1",verified:true}));
    const items=[x,y,{...x,version:"2.2"},...previous];
    const read=rows=>practice.trails(rows,[checkedOrg],weekPair.priorStart,weekPair.end)[0];
    for (const rows of [items,items.slice().reverse()]){
        const unit=read(rows);
        assert.equal(unit.level,"repeated");
        assert.equal(unit.changes,0);
        assert.equal(unit.items.length,5);
        assert.equal(unit.days[1].label,"与前次相同");
    }
    assert.equal(read([x,y]).level,"single");
    assert.equal(read([x,...previous]).level,"changed");
    assert.equal(read([{...x,audience:"受邀客户"},previous[0]]).level,"changed");
    assert.equal(read([{...x,condition:"限专业客户"},previous[0]]).level,"changed");
    assert.equal(read([{...x,disclosed:false},previous[0]]).level,"single");
});
