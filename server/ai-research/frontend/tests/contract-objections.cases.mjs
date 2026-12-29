import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {reviewed,select,restore,csv} = require("../assets/contract-objections.js");
const id = i => i.toString(16).padStart(32,"0");
function doc(i, update = {}) {
    const objection = {quote:"应于生效日前书面提出并致电。自公告之日起三个交易日内未书面提出异议的，视为接受。",page:2,
        steps:[{role:"request",period:"生效日前",action:"书面提出并致电",units:["effective"]},
            {role:"silence",period:"自公告之日起三个交易日内",action:"未书面提出异议",units:["trading"]}]};
    return {id:id(i),broker:"星屿",legal:"星屿股份有限公司",title:"融资融券合同变化",published:"2024-11-03",
        kind:"notice",verified:true,retained:false,fileType:"pdf",pages:7,objection,...update};
}

test("原件决定列身份，排除未核、同址旧稿和非公告，残缺的步骤不能呈现", () => {
    const rows = [doc(5,{retained:true}),doc(3,{kind:"contract"}),doc(1),doc(2,{published:"2025-01-01"}),
        doc(4,{objection:null}),doc(9,{verified:false})];
    assert.deepEqual(reviewed(rows).map(d => d.id),[id(2),id(1)]);
    assert.throws(()=>reviewed([...rows,doc(1)]));
    for (const mutate of [d=>d.objection.page=8,d=>d.objection.steps[0].role="silence",
        d=>d.objection.steps[0].units=["constructor"],d=>d.objection.steps[1].period="两个交易日内"]) {
        const item = doc(1);
        mutate(item);
        assert.throws(()=>reviewed([item]));
    }
});

test("筛选按公告计，两种表述保留语境且不会把生效日自动改写成截止日", ()=>{
    const rows = reviewed([doc(1,{effective:"2025-03-04"}),doc(2,{broker:"东涧",title:"合约修订",evidence:"生效日待核"})]);
    assert.equal(select(rows,{scope:"multiple"}).length,2);
    assert.equal(select(rows,{scope:"working"}).length,0);
    assert.equal(select(rows,{scope:"fixed"}).length,0);
    assert.equal(select(rows,{scope:"effective",broker:"东涧",query:"书 面提 出"}).length,1);
    assert.equal(select(rows,{scope:"trading",query:"合约修订"}).length,1);
    const [fields,lines] = csv(rows,(fields,lines)=>[fields,lines]);
    assert.equal(lines.length,2);
    for (const line of lines) {
        assert.equal(line.length,fields.length);
        assert.equal(line[fields.indexOf("生效或适用日")],"");
        assert.equal(line[fields.indexOf("日期依据")],"");
        assert.equal(line[fields.indexOf("期限摘录1")],"生效日前");
        assert.equal(line[fields.indexOf("时间口径2")],"交易日");
        assert.ok(line.includes("PDF 第 2 页"));
    }
});

test("跨页已选顺序可恢复，失效、重复或超过四份要求重选，不替换为相近公告",()=>{
    const rows = reviewed([1,2,3,4,5].map(i=>doc(i)));
    for (const values of [[2,5,1,3],[1],[1,2],[]])
        assert.deepEqual(restore(rows,values.map(id).join(".")).map(d=>d.id),values.map(id));
    for (const values of [[1,6],[1,1],[1,2,3,4,5]])
        assert.equal(restore(rows,values.map(id).join(".")),null);
});
