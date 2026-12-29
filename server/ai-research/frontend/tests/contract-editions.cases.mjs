import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";

const require = createRequire(import.meta.url);
const {pairs, classify, select, table, groups} = require("../assets/contract-editions.js");

function list(words, chapter = "第一章") {
    return words.map((text, i) => {
        const label = "第" + (i+1) + "条";
        return {ordinal: i+1, label, chapter, section: "", body: label + " " + text, firstPage: i+2, lastPage: i+3};
    });
}

const doc = {kind:"contract", state:"indexed", count:3, legal:"演示甲证券股份有限公司",
    version:"甲版", broker:"演示甲证券", id:"a".repeat(32), published:"2024-07-28", effective:"",
    title:"业务合同", url:"https://sample.example.org/a", archived:"2026-01-21"};
const other = {...doc, id:"b".repeat(32), version:"乙版", published:"2025-08-05"};

test("整版对照只在同一法人有至少两份已索引主合同时可用", () => {
    const rows = [doc, other, {...doc, id:"c", legal: "示例乙证券股份有限公司"}, {...other, id:"d", state:"scan"},
        {...other, id:"e", kind:"supplement"}, {...other, id:"f", kind:"comparison"},
        {...other, id:"g", count:0}, {...other, id:"h", legal:""}, {...doc}];
    assert.deepEqual([...groups(rows)], [[doc.legal,[doc,other]]]);
    assert.equal(groups([doc,{...doc}]).size, 0);
});

test("插入条款后，唯一相同文字优先配对，每一边的原条款恰好出现一次", () => {
    const a = list(["保留原件。","在约定时限内归还融资款项。","到期应核对所持证券市值。","比率为 130%。"]);
    const b = list(["保留原件。","新增一项材料。","在约定时限内归还融资款项。","到期应核对所持证券市值。","比率为 135%。"]);
    const copy = structuredClone([a,b]);
    const rows = pairs(a,b);
    assert.deepEqual(rows.filter(r=>r.kind==="moved").map(r=>r.key), ["a2.a3","a3.a4"]);
    assert.equal(rows.filter(r=>r.kind==="same").length,1);
    assert.equal(rows.filter(r=>r.kind==="unpaired").length,3);
    assert.equal(select(rows, "attention", "").length,5);
    for (const [side, input] of [["left",a],["right",b]]) {
        assert.deepEqual(rows.flatMap(r=>r[side]?[r[side]]:[]).sort((x,y)=>x.ordinal-y.ordinal),input);
    }
    assert.deepEqual([a,b],copy);
});

test("同号只做文字核对，章名改变和重复短句不会当成可靠的异号对应", () => {
    const a=list(["需通知客户。","需通知客户。","比率为130%。"]);
    const b=list(["通知。","变更。","比率为135%。","需通知客户。"]);
    const rows = pairs(a,b);
    assert.equal(rows.some(r=>r.kind==="moved"),false);
    assert.equal(select(rows,"parallel","135%").length,1);
    assert.equal(select(rows,"parallel","１３０％")[0].key,"a3.a3");
    const x=list(["应当及时通知客户。"],"第一章");
    const y=list(["应当及时通知客户。"],"第二章");
    assert.equal(classify(x[0],y[0]), "moved");
    y[0].body += "另见附件。";
    assert.equal(pairs(x,y).length,2);
    assert.equal(select(pairs(x,y),"unpaired","第二章").length,1);
});

test("排版差别单列，保留百分比、否定词、前缀引用与数字内部空格", () => {
    const clause = s=>list([s])[0];
    assert.equal(classify(clause("甲方\n可申请。"),clause("甲方可申请。")), "layout");
    for (const [x,y] of [["1 3%","13%"],["130%","130‰"],["可以","不可以"],["-12.3%","12.3%"],
        ["到期前3日","到期前３日"],["第一条的约定","的约定"],["编号AB CD","编号ABCD"]]) {
        assert.equal(classify(clause(x),clause(y)), "parallel");
    }
    assert.throws(()=>pairs([{...clause("文字"),ordinal:3}],[clause("文字")]));
    assert.throws(()=>pairs([],[]));
});

test("清单保留两侧标识、定位、原件和筛选词，单边待核不填另一侧原文", () => {
    const rows = pairs(list(["甲方。"]),list(["乙方。","第二笔合约。"]));
    const {fields,lines} = table([doc,other], rows, "=合约");
    assert.equal(lines.length,2);
    assert.ok(lines.every(r=>r.length===fields.length));
    const get = k=>lines[1][fields.indexOf(k)];
    assert.equal(get("关键词"),"=合约");
    assert.equal(get("基准存档编号"),doc.id);
    assert.equal(get("对照存档编号"),other.id);
    assert.equal(get("基准条号"),"");
    assert.equal(get("对照条号"),"第2条");
    assert.equal(get("对照页码"),"3–4");
    assert.equal(get("对照原件"),other.url);
});

test("章序号后的分隔符变化与句间换行属于排版，章名标点和公式符号保留", () => {
    const a=list(["甲方。\n乙方。","余额＝资产＋Σ （金额×比例）。","下限为120%。"],"第三章 权益与义务");
    const b=list(["甲方。乙方。","余额＝资产＋Σ（金额×比例）。","下限为130%。"],"第三章、权益与义务");
    assert.deepEqual(pairs(a,b).map(r=>r.kind), ["layout","layout","parallel"]);
    assert.equal(classify(a[0], {...b[0],chapter:"第三章、权益、义务"}),"moved");
    assert.equal(classify(a[1], {...b[1],body:b[1].body.replace("＋","－")}),"parallel");
});

test("长排版空白逐段处理，数字与英文列之间的原始分隔不可吞并", () => {
    const pad = " \t".repeat(10000);
    const x = list(["金额" + pad + "100元", "1" + pad + "3%", "USD" + pad + "CNY"]);
    const y = list(["金额100元", "13%", "USD CNY"]);
    assert.deepEqual(pairs(x,y).map(r => r.kind), ["layout", "parallel", "parallel"]);
});

test("整版对照的字形提示与原句、版本和条款位置对应", () => {
    const a=list(["办理申请","同日确认"]), b=list(["办理申请","次日确认"]);
    a[1].checks=[{page:3,quote:"同日确认"}];
    const item = {...doc,outline:{marks:[{page:3,ordinal:2}]}};
    for (const rev of [false,true]) {
        const {fields,lines} = table(rev?[other,item]:[item,other],rev?pairs(b,a):pairs(a,b),"");
        const values=lines.map(row=>Object.fromEntries(fields.map((k,i)=>[k,row[i]])));
        assert.equal(values.length,2);
        const active = rev?"对照":"基准", prior = rev?"基准":"对照";
        assert.equal(values[0][active+"转写提示"],"按 PDF 字形转写");
        assert.match(values[1][active+"转写提示"], /第 3 页「同日确认」/);
        assert.equal(values[1][prior+"转写提示"],"");
        assert.doesNotMatch(values[1][active+"节选"],/疑字/);
    }
});

const {difference} = require("../assets/contract-library.js");
const {changeRuns, changeTable} = require("../assets/contract-editions.js");

test("条内改动按码点定位，双向重建原文，转写和出处随版本移动", () => {
    const a = list(["📎比例为118%。双方应当妥善保管凭证。另行通知。签署时提供有效证件。限时3日。以通知为准。"])[0];
    const b = list(["📎比例为114%。双方应当妥善保管凭证。签署时提供有效证件。限时5日。以通知为准。另有约定。"])[0];
    a.checks = [{page:2, quote:"比例"}];
    const base = {...doc,outline:true};
    for (const [left,right,docs,i] of [[a,b,[base,other],0],[b,a,[other,base],1]]) {
        const diff = difference(left.body,right.body);
        const runs = changeRuns(diff);
        const out = changeTable(docs,{left,right,kind:"parallel"},diff);
        assert.ok(!out.fields.includes("基准节选"));
        assert.ok(out.lines.every(line => line.length === out.fields.length));
        const record = Object.fromEntries(out.fields.map((k,j) => [k,out.lines[0][j]]));
        const prefix = i ? "对照" : "基准";
        assert.equal(record[prefix+"存档编号"],base.id);
        assert.match(record[prefix+"转写提示"], /第 2 页「比例」/);
        assert.deepEqual(runs[0].from, [10,10]);
        assert.equal(out.lines.length,runs.length);
        assert.ok(runs.some(r => r.to[i] === r.from[i]));
        assert.ok(runs.some(r => r.to[1-i] === r.from[1-i]));
        for (const j of [0,1]) {
            const raw = Array.from([left,right][j].body);
            const target = Array.from([right,left][j].body);
            for (const {from,to} of [...runs].reverse()) {
                raw.splice(from[j],to[j]-from[j],...target.slice(from[1-j],to[1-j]));
            }
            assert.deepEqual(raw,target);
        }
    }
});

test("近邻改动并段的边界、输入空白与长文粗标不会改变原文", () => {
    const chunks = gap => ({chunks:[{which:"old",text:" "},{which:"same",text:gap},{which:"new",text:"乙"}]});
    assert.equal(changeRuns(chunks("一二三四五六📎")).length,1);
    for (const gap of ["一二三四五六📎八","。","；","\n"]) assert.equal(changeRuns(chunks(gap)).length,2);
    assert.deepEqual(changeRuns(difference("甲","甲")),[]);
    const [left,right] = ["甲","乙"].map(s => list([s.repeat(1800)])[0]);
    const diff = difference(left.body,right.body);
    assert.ok(diff.coarse);
    const {fields,lines} = changeTable([doc,other],{left,right,kind:"parallel"},diff);
    assert.equal(lines.length,1);
    assert.equal(lines[0][fields.indexOf("标记范围")],"含整段标记");
    assert.equal(lines[0][fields.indexOf("基准片段")],"甲".repeat(1800));
});

test("等长对齐有歧义时，交换同号条文仍定位同一段并保留两侧每个字符", () => {
    const {editionDifference} = require("../assets/contract-editions.js");
    const alternate = {...other, published: ""};
    for (const [a,b] of [[doc,other], [doc,{...other,published:doc.published}],
        [{...doc,published:"",directory:{listed:"2022-03-01"}}, {...alternate,directory:{listed:"2021-06-12"}}],
        [{...doc,published:""},alternate]]) {
        for (const [x,y] of [["甲方通知乙方。乙方通知甲方。","乙方通知甲方。双方应当协商。"],
            ["📎甲    乙。甲。","乙。甲  乙。"], ["甲".repeat(1600), "乙".repeat(1600)]]) {
            const left=list([x])[0], right=list([y])[0];
            const forward = editionDifference([a,b], {left,right,kind:"parallel"}, difference);
            const backward = editionDifference([b,a], {left:right,right:left,kind:"parallel"}, difference);
            assert.equal(forward.coarse, backward.coarse);
            const flip = {same:"same",old:"new",new:"old"};
            assert.deepEqual(forward.chunks, backward.chunks.map(p=>({...p,which:flip[p.which]})));
            const fields = d => changeRuns(d).map(r => [r.from,r.to]);
            assert.deepEqual(fields(forward), fields(backward).map(pair => pair.map(offsets => offsets.reverse())));
            for (const [body,skip] of [[left.body,"new"],[right.body,"old"]])
                assert.equal(forward.chunks.filter(p=>p.which!==skip).map(p=>p.text).join(""),body);
        }
    }
});

test("条内改动分列目录时间，不覆盖发布日，不复用同址旧件的栏目日期", () => {
    const directory={listed:"2022-02-12",overview:"2022-02-15",checked:"2025-01-01",
        index:"https://sample.example.org/index",front:"https://sample.example.org/home"};
    const a={...doc,published:"",directory};
    const left=list(["前。"])[0],right=list(["后。"])[0];
    for (const b of [{...other,directory},{...other,published:"",retained:true,directory}]) {
        const detail=changeTable([a,b],{left,right,kind:"parallel"},difference(left.body,right.body));
        const get=field=>detail.lines[0][detail.fields.indexOf(field)];
        assert.equal(get("基准发布"),"");
        assert.equal(get("基准生效或适用"),"");
        assert.equal(get("基准明细目录列示日期"),directory.listed);
        assert.equal(get("基准栏目首页列示日期"),directory.overview);
        assert.equal(get("基准明细目录"),directory.index);
        assert.equal(get("对照发布"),b.published);
        assert.equal(get("对照明细目录列示日期"),"");
    }
});

test("连续的单侧增删夹有相同短串时，对侧片段非空也要标出起点", () => {
    const a="定义。甲。", b="定义。乙甲丙。";
    for (const [i,d] of [difference(a,b), difference(b,a)].entries()) {
        const runs = changeRuns(d);
        assert.equal(runs.length,1);
        assert.equal(runs[0].to[i]-runs[0].from[i],1);
        assert.equal(runs[0].marked[i],false);
        assert.equal(runs[0].marked[1-i],true);
    }
});
