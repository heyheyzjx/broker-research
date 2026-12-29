import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {match,filter,csv,position} = require("../assets/contract-search.js");

const rev = "a".repeat(64);
const contract = {kind:"contract",state:"indexed",count:4,pages:8,fileType:"pdf",broker:"南溪",legal:"南溪证券股份有限公司"};
const docs = [
    {...contract,id:"a"}, {...contract,id:"b",kind:"supplement",retained:true},
    {...contract,id:"d",broker:"晴湾",legal:"晴湾证券有限公司",pages:0,fileType:"docx"},
    {...contract,id:"e",kind:"comparison",state:"original",count:0,amendmentCount:2}
];
const clause = (id,ordinal) => ({id,ordinal,label:"第"+ordinal+"条",snippet:"利率",firstPage:id==="d"?0:1,lastPage:id==="d"?0:2});
const amendment = {id:"e",page:4,table:1,row:2,label:"标准",action:"修改",before:"利率将变更",after:null};
const search = (matches,items=docs,extra={}) => match(items,rev,"利率",{matches,query:"利率",searchKey:rev,...extra});

test("search binds submitted words, library revision, document, type and position", () => {
    const hit = clause("a",1);
    const run = (patch={},over={}) => search([{...hit,...patch}],[{...docs[0],...over}]);
    for (const patch of [{before:"利率"},{label:4},{ordinal:"1"},{ordinal:5},{ordinal:0},{snippet:""},{firstPage:0},
        {lastPage:9},{lastPage:0},{firstPage:3},{firstPage:0,lastPage:0},{id:"c"}]) assert.throws(()=>run(patch));
    for (const patch of [{kind:"notice"},{state:"scan"},{fileType:"docx"}]) assert.throws(()=>run({},patch));
    assert.throws(()=>search([hit,hit]));
    assert.throws(()=>search([hit],docs,{searchKey:"b".repeat(64)}));
    assert.throws(()=>search([hit],docs,{query:"通知"}));
    assert.throws(()=>search([hit],[...docs,...docs]));
    assert.throws(()=>search([hit],docs,{matches:null}));
    assert.deepEqual(search([]),[]);
});

test("never present a pre-change excerpt as an amendment in force", () => {
    const run = (patch={},over={}) => search([{...amendment,...patch}],[{...docs.at(-1),...over}]);
    for (const patch of [{ordinal:2},{action:"新增"},{action:"删除",after:"变更"},{action:"未知"},
        {page:9},{page:0},{row:0},{row:5001},{table:101},{snippet:"同一条"},{before:null}]) assert.throws(()=>run(patch));
    for (const patch of [{kind:"contract"},{retained:true},{amendmentCount:0}]) assert.throws(()=>run({},patch));
    assert.throws(()=>search([amendment,amendment]));
    assert.equal(run({page:0},{fileType:"docx",pages:0})[0].key,"e.0.1.2");
    const rows=search([amendment,{...amendment,row:3,action:"新增",before:null,after:"利率"},clause("b",2)]);
    const lines=csv(rows,"利率",(headers,cells)=>cells.map(row=>Object.fromEntries(headers.map((h,i)=>[h,row[i]]))));
    assert.deepEqual(lines.map(r=>[r.位置编号,r.正文检索片段,r.修订前匹配片段,r.修订后匹配片段,r.旧存档]),[
        ["b.a2","利率","","","是"],["e.4.1.2","","利率将变更","","否"],["e.4.1.3","","","利率","否"]
    ]);
    assert.match(lines[1].原件定位,/第 4 页 · 表 1 · 行 2/);
    assert.equal(position(clause("d",1)),"第1条");
});

test("interleave legal issuers after filtering; preserve physical row order within each document", () => {
    const rows=search([amendment,clause("a",2),clause("b",1),clause("d",1),clause("a",1),clause("d",3)]);
    const keys=opts=>filter(rows,{scope:"all",...opts}).map(r=>r.key);
    assert.deepEqual(keys({}),["a.a1","d.a1","a.a2","d.a3","b.a1","e.4.1.2"]);
    assert.deepEqual(keys({byTime:true}),["a.a1","a.a2","b.a1","d.a1","d.a3","e.4.1.2"]);
    assert.deepEqual(keys({scope:"supplement"}),["b.a1"]);
    assert.deepEqual(keys({scope:"amendment",broker:"晴湾"}),[]);
    assert.deepEqual(keys({broker:"南溪"}),["a.a1","a.a2","b.a1","e.4.1.2"]);
    assert.deepEqual(keys({scope:"contract"}),["a.a1","d.a1","a.a2","d.a3"]);
});
