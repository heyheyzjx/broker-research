import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {timeline, earlier, ranges, excerpt, pick, difference} = require("../assets/contract-library.js");

test("时间线以已知日期为准，同日按版号排列，未知日期留后", () => {
    const doc = {legal:"示例机构", version:"10版", kind:"contract", state:"indexed",
        id:"x", count:5, title:"合同", published:"2025-03-08", effective:"", archived:"2025-04-12"};
    const same = {...doc, version:"2版", id:"d"};
    const empty = {...doc, id:"e", published:""};
    const effective = {...empty, id:"f", effective:"2025-01-02"};
    const mixed = [effective, empty, same, doc];
    assert.deepEqual(timeline(mixed), [doc, same, effective, empty]);
    assert.deepEqual(timeline(mixed, true), [effective, same, doc, empty]);
    assert.deepEqual(mixed, [effective, empty, same, doc]);
    assert.equal(earlier([same, {...effective, kind:"notice"}, {...effective, legal:"另一个机构"},
        {...effective, state:"scan"}, empty, effective], doc), effective);
    assert.equal(earlier(mixed, empty), undefined);
    assert.equal(earlier([same, empty], doc), undefined);
});

test("关键词选项只显示一次条号，保留原文、后文引用及手动定位", () => {
    for (const [label, prefix] of [["第三十四条", "第三十四条"], ["第3条", "第 ３ 条"]]) {
        const body = prefix + " 偿还债务时适用第八条。多笔交易的顺序另有约定。";
        const opts = ranges([{ordinal:1, chapter:"清偿", section:"融资", label, body}]);
        const result = pick(opts, "", "偿还");
        assert.equal(result.hits[0].snippet.startsWith("偿还债务"), true);
        assert.equal(result.hits[0].count, 1);
        assert.equal(excerpt(result.part).body, body);
        assert.equal(pick(opts, "a1", "清偿").hits[0].snippet, "章名命中");
        assert.match(pick(opts, "", "第八条").hits[0].snippet, /第八条/);
        assert.match(pick(opts, "", "另有").hits[0].snippet, /^…/);
        assert.equal(excerpt(pick(opts, "a1", "另有").part).body, body);
    }
    const bare = ranges([{ordinal:2, label:"第二条", chapter:"", section:"", body:"第三条另有约定。"}]);
    assert.equal(pick(bare, "", "约定").hits[0].snippet, "第三条另有约定。");
});

test("跨页取整章，跨章同名节不合并，无匹配时不给无依据的条款", () => {
    const part = i => ({ordinal:i, chapter:i < 3 ? "甲章" : "乙章", section:"同名节", label:"第" + i + "条",
        body:"第" + i + "条 " + ["释义：展期","期限约定。申请展期，展期前。","其他约定"][i-1],
        firstPage:i, lastPage:i+1});
    const x = ranges([part(1), part(2), part(3)]);
    assert.deepEqual(x.sections.map(s => s.key), ["s1","s3"]);
    const selected = pick(x,"","展期");
    assert.equal(selected.hits.length, 2);
    assert.equal(selected.part.key, "a2");
    assert.equal(pick(x,"","无此词").part, undefined);
    assert.equal(pick(x,"a33","展期").part, undefined);
    assert.equal(pick(x,"a1","其他").manual, true);
    const selectedChapter = excerpt(pick(x,"c1","").part);
    assert.equal(selectedChapter.pages, "PDF 第 1–3 页");
    assert.ok(!selectedChapter.body.includes("第三条"));
    assert.doesNotMatch(selectedChapter.body,/其他约定/);
});

test("文字标记能还原每一侧，保留数值、标点和完整的多行内容", () => {
    function verify(a,b) {
        const diff = difference(a,b);
        for (const [source, excluded] of [[a,"new"],[b,"old"]])
            assert.equal(diff.chunks.filter(c => c.which !== excluded).map(c => c.text).join(""), source);
        return diff;
    }
    const data = verify("甲方。\n维持比例为125.5%，期限2日。", "甲方。\n维持比例为125.6%，期限3日。");
    assert.equal(data.chunks.filter(c => c.which === "new").map(c => c.text).join(""),"63");
    assert.equal(verify("", "").chunks.length, 0);
    for (const a of ["", "。；。", "\n", "甲方。乙方。", "甲方。甲方。乙方！", "𠮷的比例130%", "<script>"]) {
        for (const b of ["", "\n\n", "甲方。", "甲方。乙方。\n新条文", "甲方。乙方。甲方。", "百分之十五"])
            verify(a,b);
    }
    const large = verify("甲".repeat(50000), "乙".repeat(50000));
    assert.equal(large.coarse, true);
    assert.equal(large.chunks.length, 2);
});

test("跨页条款在每个涉及页面出现一次，缺页不借用相邻条款，非 PDF 和错位页码不定位", () => {
    const {byPage} = require("../assets/contract-library.js");
    const parts = [[2,3], [3,3], [3,4], [6,6]].map(([firstPage,lastPage], i) =>
        ({key: "a" + (i+1), items: [{firstPage, lastPage}]}));
    const pdf = {fileType: "pdf", pages: 6};
    const map = byPage(parts, pdf);
    assert.deepEqual([...map.keys()], [2,3,4,6]);
    assert.deepEqual(map.get(3).map(x => x.key), ["a1","a2","a3"]);
    assert.deepEqual(map.get(4).map(x => x.key), ["a3"]);
    assert.equal(byPage(parts, {...pdf, pages: 5}).size, 0);
    assert.equal(byPage(parts, {...pdf, fileType: "doc"}).size, 0);
    assert.equal(byPage([...parts].reverse(), pdf).size, 0);
    assert.equal(byPage([{items:[{firstPage: 0, lastPage: 1}]}], pdf).size, 0);
    assert.equal(byPage([{items:[{firstPage: 1, lastPage: Infinity}]}], pdf).size, 0);
});

test("目录与正文同号同条数仍核对版本及疑字实际位置，旧接口只有两边都无版本号时可用", () => {
    const {readRanges} = require("../assets/contract-library.js");
    const common = {id:"one", count:1, state:"indexed", pages:2};
    const clauses = [{ordinal:1,body:"第一条 申请期限",label:"第一条",chapter:"",section:"",firstPage:2,lastPage:2}];
    assert.equal(readRanges(common,{...common,clauses}).parts.length,1);
    const mark = {ordinal:1,page:2};
    const index = {...common,readingKey:"a".repeat(64),outline:{marks:[mark]}};
    const quote = {...mark,quote:"申请期限"};
    const text = {...index,clauses,outline:{marks:[quote]}};
    assert.deepEqual(readRanges(index,text).parts[0].items[0].checks,[quote]);
    assert.equal(clauses[0].checks,undefined);
    for (const change of [{readingKey:"b".repeat(64)}, {readingKey:undefined}, {pages:3}])
        assert.throws(() => readRanges(index,{...text,...change}), e=>e.staleReading);
    assert.throws(() => readRanges(common,text), e=>e.staleReading);
    for (const bad of [[],[{...quote,quote:"改写文字"}],[{...quote,page:1}],[{...quote,ordinal:2}]])
        assert.throws(() => readRanges(index,{...text,outline:{marks:bad}}));
});

test("官网列示日期只在无发布与适用日期时辅助排序，较早版本限定同一目录", () => {
    const r = {id:"a", legal:"样本机构", title:"测试合同", retained:false, kind:"contract",
        directory:{index:"https://example.org/docs", listed:"2024-03-19", overview:"2021-01-01"},
        published:"", effective:"", state:"indexed", count:2, version:"甲", archived:"2025-01-02"};
    const next = {...r, id:"b", directory:{...r.directory,listed:"2024-04-10"}};
    const other = {...r, id:"c", directory:{...r.directory,index:"https://example.org/more",listed:"2024-03-22"}};
    const timely = {...r, id:"d", published:"2024-03-25"};
    const old = {...r, id:"e", retained:true};
    const list = [other, next, old, r, timely];
    assert.deepEqual(timeline(list), [next, timely, other, r, old]);
    assert.deepEqual(timeline(list, true), [r, other, timely, next, old]);
    assert.equal(earlier(timeline(list), next), r);
    assert.equal(earlier(timeline(list), timely), undefined);
    assert.equal(earlier(timeline(list), old), undefined);
    assert.equal(earlier(timeline(list), other), undefined);
    assert.equal(r.published, "");
});

test("公告日期必须保留出处，只承认同法人、直接出处、唯一且双向关联的公告", () => {
    const {directNotice, dateReview} = require("../assets/contract-library.js");
    const r = {id:"c", legal:"示例机构", kind:"contract", title:"示例合同", url:"https://example.org/contract",
        published:"", effective:"", related:["n"], source:"https://example.org/n"};
    const n = {id:"n", legal:r.legal, kind:"notice", url:r.source, related:["c"], evidence:"仅适用于新客户。",
        effective:"2024-04-15", published:"2024-04-09"};
    const byId = x => new Map([["c",r], ["n",x]]);
    assert.equal(directNotice(r,byId(n)), n);
    for (const variant of [{retained:true},{kind:"comparison"},{legal:"另一家机构"},{related:[]},{url:r.url}])
        assert.equal(directNotice(r,byId({...n,...variant})), null);
    const many = byId(n);
    many.set("m",{...n,id:"m"});
    for (const variant of [{related:["n","m"]},{related:[]},{retained:true},{source:r.url},{kind:"notice"}])
        assert.equal(directNotice({...r,...variant},many), null);
    const records = dateReview([r,n,{...r, retained:true, id:"old"}],byId(n),(keys,items)=>
        items.map(row => {
            assert.equal(row.length, keys.length);
            return Object.fromEntries(keys.map((k,i) => [k, row[i]]));
        }));
    assert.equal(records.length, 2);
    assert.equal(records[0]["本件生效或适用日"], "");
    assert.equal(records[0]["公告所列生效或适用日"], n.effective);
    assert.equal(records[0]["公告原文依据"], n.evidence);
    assert.equal(records[1]["公告地址"], "");
    assert.equal(records[1]["存档状态"], "同址旧存档");
});
