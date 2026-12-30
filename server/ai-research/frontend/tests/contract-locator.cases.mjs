import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";

const require = createRequire(import.meta.url);
const {check, csv, normalize} = require("../assets/contract-locator.js");
const {ranges, excerpt} = require("../assets/contract-library.js");
const {position} = require("../assets/contract-amendments.js");

const legal = "晴湾证券股份有限公司";
const doc = {legal, id:"table", broker:"晴湾证券", kind:"comparison", amendmentKey:"e".repeat(64)};
const book = {legal, id:"book", broker:doc.broker, kind:"contract", count:1, version:"样例版",
    state:"indexed", fileType:"pdf", pages:3, readingKey:"a".repeat(64)};
const after = "客户应当于通知之日起十五个交易日内归还资金。";
const before = after.replace("十五","十");
const entry = (a=after, b=before, row=3) => ({doc, t:{afterColumn:2,beforeColumn:3,afterHeading:"新文",beforeHeading:"旧文"},
    r:{row,page:1,table:2,before:b,after:a}});
const clause = (body, extra={}) => ({body, label:"第二条", ordinal:1, firstPage:2,lastPage:3, ...extra});
const hit = async (text, needle=after) => (await check([entry(needle)], [doc,book],
    ()=>ranges([clause(text)]), ()=>true)).records[0].sides[1].hits;

test("修订定位分方向读取同法人各版，保留前后列、原始换行、页区间和无命中的一侧",async()=>{
    const one = {...book, id:"v1", broker:"旧简称"};
    const skip = [{...book,id:"sample",kind:"supplement"},{...book,id:"old",retained:true},
        {...book,id:"s",state:"scan"},{...book,id:"other",legal:"同简称的其他法人"}];
    const raw = after.replace("客户","客 \n户").replace("交易","交\n易");
    const calls = [];
    const result = await check([entry(),entry("按合同的其他约定办理必要的手续。","",4)],
        [doc,book,one,...skip],d=>{
            calls.push(d.id);
            return ranges([clause(d===one?before:"第二条  "+raw)]);
        },()=>true);
    assert.deepEqual(calls,["book","v1"]);
    const [l,r] = result.records[0].sides;
    assert.equal(l.hits[0].doc.id,"v1");
    assert.equal(r.hits[0].doc,book);
    assert.equal(r.hits[0].bounded,true);
    const lines = csv(result,{encodeTable:(header,rows)=>rows.map(row=>{
        assert.equal(row.length,header.length);
        return Object.fromEntries(header.map((k,i)=>[k,row[i]]));
    }),excerpt,position});
    assert.deepEqual(lines.map(x=>x["列号"]),[3,2,3,2]);
    assert.equal(lines[1]["条文页码"],"PDF 第 2–3 页");
    assert.equal(lines[1]["合同内首处原文"],raw);
    assert.equal(lines[1]["修订摘录"],after);
    assert.equal(lines[0]["合同存档编号"],"v1");
    assert.equal(lines[1]["修订定位"],"PDF 第 1 页 · 表 2 · 行 3");
    assert.equal(lines[2]["文字定位（不判断适用）"],"原格留空");
    assert.equal(lines[3]["文字定位（不判断适用）"],"未在单条中定位");
});

test("文字定位不跨条拼接，不吞数字间距、语义符号、否定词，也不截取较长数字",async()=>{
    const result = await check([entry()],[doc,{...book,count:2}],()=>ranges([
        clause(after.slice(0,11)),clause(after.slice(11),{ordinal:2})]),()=>true);
    assert.equal(result.records[0].sides[1].hits.length,0);
    for (const different of [before,after.replace("内","外"),after.replace("应当","不应当"),
        after.replace("。","；"),after.replace("十五","十 五")]) assert.deepEqual(await hit(different),[]);
    for (const [a,b] of [["1 30%","130%"],["Ａ Ｂ","ＡＢ"],["2 .0","2.0"],["５\n０","５０"],
        ["1"+" ".repeat(40000)+"0","10"],["二、","二."],["ABC","abc"],["-1","1"]]) {
        assert.notEqual(normalize(a),normalize(b));
        assert.deepEqual(await hit("通知时约定到期数额"+a+"。","通知时约定到期数额"+b+"。"),[]);
    }
    assert.deepEqual(await hit("125%"+after,"25%"+after),[]);
    assert.deepEqual(await hit(after+"130",after+"13"),[]);
});

test("句中定位需核上下文，每版每条只标首处，UTF-16 原文偏移可重放",async()=>{
    const found = await hit("🌱附加条件不"+after+after);
    assert.equal(found.length,1);
    assert.equal(found[0].bounded,false);
    assert.equal(found[0].start,"🌱附加条件不".length);
    const quote = "收到📨通知后三个交易日内完成还款。";
    const [h] = await hit("第二条 "+quote.replace("知","知\n"),quote);
    assert.equal(h.part.items[0].body.slice(h.start,h.end),quote.replace("知","知\n"));
    assert.equal((await hit(after+"但另有约定。",after.slice(0,-1)))[0].bounded,false);
    const {records} = await check([entry()],[doc,book,{...book,id:"b2",count:2}],
        d=>ranges(d===book?[clause(after)]:[clause(after),clause(after,{ordinal:2})]),()=>true);
    assert.deepEqual(records[0].sides[1].hits.map(h=>h.doc.id),["book","b2","b2"]);
});

test("短句、留空和省略均不请求主合同，缺索引保留零值",async()=>{
    const run = (items,docs)=>check(items,[doc,...docs],()=>assert.fail("意外读取"),()=>true);
    const result = await run([entry("短句",""),entry("甲……"+after,"..."+after,4)],[book]);
    assert.deepEqual(result.records.flatMap(r=>r.sides.map(s=>s.skip)),["empty","short","partial","partial"]);
    const other = await run([entry()],[]);
    const lines = csv(other,{position, excerpt, encodeTable:(_,rows)=>rows});
    assert.deepEqual(lines.map(l=>l.slice(7,9)),Array(2).fill(["0","无同法人主合同索引"]));
});

test("身份冲突、读本过期或条文定位缺失整份拒绝，切换后终止后续读取",async()=>{
    const run = (docs,read=()=>assert.fail("unexpected"),items=[entry()])=>check(items,[doc,...docs],read,()=>true);
    for (const docs of [[book,{...book,legal:"异名"}],[{...book,readingKey:""}],[{...book,count:0}]])
        await assert.rejects(()=>run(docs));
    await assert.rejects(()=>run([book],undefined,[entry(),{...entry(),doc:{...doc,id:"other"}}]));
    for (const invalid of [{ordinal:2},{firstPage:0},{lastPage:1},{lastPage:4},{firstPage:2.1},{label:" "},{body:""}]) {
        await assert.rejects(()=>run([book,{...book,id:"v2"}],
            d=>ranges([clause(after, d===book?{}:invalid)])));
    }
    const word = {...book,fileType:"docx",pages:0};
    const good = await run([word],()=>ranges([clause(after,{firstPage:0,lastPage:0})]));
    assert.equal(good.inspected,1);
    await assert.rejects(()=>run([book],()=>ranges([])));
    await assert.rejects(()=>run([book],()=>{throw Error("stale");}));
    let read = 0;
    const closed = await check([entry()],[doc,book,{...book,id:"v2"}],()=>{
        read++; return ranges([clause(after)]);
    },()=>!read);
    assert.equal(closed,undefined);
    assert.equal(read,1);
});
