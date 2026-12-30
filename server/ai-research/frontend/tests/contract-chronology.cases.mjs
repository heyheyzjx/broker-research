import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {plan, load, summarize, table} = require("../assets/contract-chronology.js");
const {pairs, select} = require("../assets/contract-editions.js");

const legal = "演示甲证券股份有限公司";
const doc = (n, overrides = {}) => ({
    legal, id: n.toString(16).padStart(32,"0"), broker:"演示甲证券", kind:"contract", count:2,
    state:"indexed", version:"第"+n+"版", published:"2025-03-"+String(n).padStart(2,"0"),
    effective:"", url:"https://firm.example.org/"+n+".pdf", ...overrides
});
const names = {parallel:"同号", moved:"移动", unpaired:"待配", layout:"排版", same:"一致"};
const read = d => ({
    parts: ["还款方式与担保品划转。","通知期限为"+d.version+"。"].map((body,i) =>
        ({items:[{body, ordinal:i+1, label:"第"+(i+1)+"条", chapter:"业务", section:""}]}))
});
const keys = r => r.steps.map(({older,newer})=>[older.doc.version,newer.doc.version]);

test("按同一公示全称和同一日期依据划分主合同，明细目录不同不能跨排", () => {
    const catalog = (i, index) => doc(i, {published:"", directory:{index, listed:doc(i).published}});
    const source = [doc(2), doc(5), doc(3,{kind:"notice"}), doc(1,{kind:"supplement"}),
        doc(4,{legal:"演示乙证券股份有限公司"}), catalog(6,"A"), catalog(7,"B"), catalog(8,"A"),
        doc(9,{published:"",effective:"2025-03-30"}), doc(10,{published:"",effective:"2025-04-01"}),
        doc(11,{published:"2025-02-30"}), doc(12,{retained:true})];
    const before = structuredClone(source);
    const r = plan(source,legal);
    assert.deepEqual(keys(r), [["第9版","第10版"],["第6版","第8版"],["第2版","第5版"]]);
    assert.deepEqual(keys(plan([...source].reverse(),legal)), keys(r));
    assert.deepEqual([r.total,r.included,r.excluded.length], [9,6,3]);
    assert.deepEqual(source,before);
    assert.throws(()=>plan([...source,source[0]],legal));
    assert.throws(()=>plan(source,""));
});

test("同日多版或中间版无正文时中断，不跨过这些版本生成相邻关系",()=>{
    const r = plan([doc(3), doc(1), doc(2,{state:"scan", count:0}), doc(4), doc(5),
        doc(6,{published:doc(5).published}), doc(7), doc(8)],legal);
    assert.deepEqual(keys(r),[["第7版","第8版"],["第3版","第4版"]]);
    assert.deepEqual(r.excluded.map(x=>x.reason).sort(),
        ["同日多份","同日多份","缺少条款索引","无同口径相邻版本"].sort());
});

test("复用相邻版正文，按两侧原文查找，逐项汇总并导出零匹配与真零",async()=>{
    const inputs = [doc(3),doc(2),doc(1)];
    const {steps}=plan(inputs, legal);
    const calls=[];
    const result=await load(steps,d=>{calls.push(d.id);return read(d);},pairs,()=>true);
    assert.equal(calls.length,3);
    assert.equal(new Set(calls).size,3);
    const all=summarize(result,"",select);
    for(const x of all){
        assert.equal(x.matched,x.total);
        assert.equal(x.attention,1);
        assert.deepEqual(x.counts,{parallel:1,moved:0,unpaired:0,layout:0,same:1});
    }
    for (const [q,n] of [["还款",[1,1]],["第 1 版",[0,1]],["第2版",[1,1]],["第3版",[1,0]],["不存在",[0,0]]]){
        const hits=summarize(result,q,select);
        assert.deepEqual(hits.map(x=>x.matched),n);
        const {fields,lines}=table(hits,q,names);
        assert.deepEqual(lines.map(r=>r[fields.indexOf("匹配项数")]),n.map(String));
        assert.deepEqual(lines.map(r=>r[fields.indexOf("基准存档编号")]),[doc(2).id,doc(1).id]);
        assert.ok(lines.every(r=>r.length===fields.length&&r[fields.indexOf("移动")]==="0"));
    }
});

test("取消、晚到和索引不全均不能导出半份统计",async()=>{
    const {steps}=plan([doc(3),doc(1),doc(2)],legal);
    let valid=true, calls=0;
    const data = await load(steps,d=>{calls++;valid=false;return read(d);},pairs,()=>valid);
    assert.equal(calls,1);
    assert.equal(data,undefined);
    await assert.rejects(load(steps, d=>d.id===doc(1).id ? {parts:[]} : read(d),pairs,()=>true),/数量/);
    await assert.rejects(load(steps, async d=>{
        if(d.id===doc(1).id) throw Object.assign(Error(),{staleReading:true});
        return read(d);
    },pairs,()=>true),{staleReading:true});
});
