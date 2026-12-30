import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {compile, select, count, csv} = require("../assets/contract-intervals.js");
const doc = (n,props={}) => ({id:n.toString(16).padStart(32,"0"),verified:true,retained:false,kind:"notice",
    title:"合同公告",legal:"青湾证券股份有限公司",broker:"青湾",version:"甲版",published:"2024-02-28",
    effective:"2024-03-01",evidence:"自三月一日起适用",...props});
const wording = {page:0,quote:"5个交易日内书面提出，逾期视为同意。",
    steps:[{role:"request",units:["trading"],period:"5个交易日内",action:"书面提出"},
        {role:"silence",units:["unspecified"],period:"逾期",action:"视为同意"}]};

test("公告间隔逐件核算，闰日、年界、同日、跨时区和日期倒序",()=>{
    const list = [doc(1),doc(2,{effective:"2024-02-28",objection:wording}),doc(3,{effective:"2024-03-06"}),
        doc(4,{published:"2023-12-31",effective:"2024-01-08"}),doc(5,{published:"2024-03-02"}),
        doc(6,{published:"2024-03-09",effective:"2024-03-11"})];
    const copy = structuredClone(list);
    const rows = compile(list);
    assert.deepEqual(rows.map(r=>r.days),[2,0,7,8,null,2]);
    assert.deepEqual(rows.map(r=>r.group),["short","same","short","long","reversed","short"]);
    assert.match(rows[4].label,/早于发布 1 天/);
    assert.deepEqual(count(rows),{total:6,firms:1,issuers:1,dated:5,same:1,short:3,long:1,pending:0,reversed:1,median:2});
    assert.equal(count(select(rows,{scope:"same"})).median,0);
    assert.equal(count(rows.slice(2,4)).median,7.5);
    assert.equal(count([rows[4]]).median,null);
    assert.equal(count([]).median,null);
    assert.deepEqual(list,copy);
});

test("只看当前核实的公告，拒绝失效标识、重复原件、破损异议原句",()=>{
    const hidden = [doc(1,{verified:false}),doc(2,{retained:true}),doc(3,{kind:"contract"}),doc(4,{kind:"comparison"}),
        doc(5,{kind:"supplement"}),doc(6,{retained:null}),doc(7,{verified:"true"})];
    assert.deepEqual(compile(hidden),[]);
    for (const d of [doc(1),doc(2,{legal:" "}),doc(2,{broker:""}),doc(3,{id:"?"}),
        doc(4,{objection:{...wording,quote:"书面提出"}})]) assert.throws(()=>compile([doc(1),d]));
});

test("发布日、原文依据和确切日期有缺口时逐项提示，不借附件、异议期、标题或关联公告补日",()=>{
    const rows = compile([doc(1,{published:""}),doc(2,{effective:"",evidence:"五个交易日后",objection:wording}),
        doc(3,{evidence:"   "}),doc(4,{published:"2023-02-29"}),doc(5,{effective:"2024-04-31"}),
        doc(6,{effective:"2024-04-01T00:00:00Z"}),doc(7,{published:"0000-01-01"}),doc(8,{effective:null}),
        doc(9,{published:"",effective:"",title:"2024-02-29起",related:[doc(2).id]})]);
    assert.equal(count(rows).pending,9);
    assert.equal(count(rows).issuers,0);
    assert.ok(rows.every(r=>r.days === null));
    assert.match(rows[8].label,/缺发布日、缺核定适用日/);
    assert.match(rows[2].label,/缺适用日依据/);
    assert.equal(rows[2].applies,"");
    assert.equal(rows[0].applies,"2024-03-01");
    assert.equal(rows[3].published,"");
    assert.equal(rows[4].applies,"");
});

test("按同名不同公示全称、两类口径、异议原句检索，缺值不参与间隔排序",()=>{
    const legal = "青湾证券有限责任公司";
    const values = [doc(1,{effective:"",legal}),doc(2,{objection:wording}),doc(3),doc(4,{effective:"2024-02-28"}),
        doc(5,{effective:"2024-03-07"}),doc(6,{effective:"2024-02-27",legal})];
    const rows = compile(values);
    const ids = options => select(rows,options).map(r=>parseInt(r.doc.id,16));
    assert.deepEqual(ids({sort:"shortest"}),[4,2,3,5,1,6]);
    assert.deepEqual(ids({sort:"longest"}),[5,2,3,4,1,6]);
    assert.deepEqual(select(rows),select(compile(values.reverse())));
    assert.deepEqual(ids({scope:"dated",excerpt:"has",query:"５ 个 交 易"}),[2]);
    assert.deepEqual(ids({scope:"short",excerpt:"none",query:"三月"}),[3]);
    assert.deepEqual(ids({issuer:legal}),[1,6]);
    assert.deepEqual(ids({scope:"long"}),[5]);
    assert.deepEqual(ids({query:"甲版",scope:"reversed"}),[6]);
    assert.equal(count(rows).issuers,1);
    assert.equal(count(rows).firms,2);
});

test("公告导出保留同日字符串 0、两种表述、原句、版本和真实标识，待核只留可证日期",()=>{
    const docs = [doc(1,{effective:"2024-02-28",objection:wording}),doc(2,{effective:"",evidence:"拟修订"}),
        doc(3,{evidence:""}),doc(4,{effective:"2024-02-27"})];
    const out = csv(compile(docs),(keys,lines)=>{
        assert.equal(new Set(keys).size,keys.length);
        assert.ok(lines.every(r=>r.length === keys.length));
        return lines.map(r=>Object.fromEntries(keys.map((k,i)=>[k,r[i]])));
    });
    assert.deepEqual(out.map(r=>r["间隔（自然日）"]),["0","","",""]);
    assert.deepEqual(out.map(r=>r["生效或适用日"]),["2024-02-28","","","2024-02-27"]);
    assert.equal(out[1]["公告摘录"],"拟修订");
    assert.equal(out[0]["时间口径1"],"交易日");
    assert.equal(out[0]["异议表述2"],"未提出异议");
    assert.equal(out[0]["异议完整摘录"],wording.quote);
    assert.equal(out[0]["存档编号"],"d-"+docs[0].id);
    assert.equal(out[0]["版本"],"甲版");
    assert.equal(out[1]["异议摘录收录情况"],"未收录");
});
