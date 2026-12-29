import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {reviewed,select,restore,csv} = require("../assets/contract-conditions.js");
const key = "a".repeat(64);
function source() {
    const docs = [0,1,2,3,4].map(i=>({id:String(i).padStart(32,"0"),conditionCount:2,version:"示例"+i,
        legal:"示例有限责任公司",broker:"示例",title:"演示合同",verified:true,kind:"contract",retained:false,
        count:27,fileType:i===4 ? "docx" : "pdf",state:"indexed",readingKey:key,pages:i===4 ? 0 : 9}));
    const term = "每次展期不得超过180天（自然日）";
    const line = "每次展期期限不得超过证券交易所规定的期限";
    const before = "维持担保比例超过250％";
    const after = "提取后维持担保比例不得低于提取线";
    const report = {searchKey:key,documents:docs.map((d,i)=>{
        const pos = {firstPage:i===4 ? 0 : 2,lastPage:i===4 ? 0 : 3};
        return {id:d.id,readingKey:key,items:[
            {topic:"renewal",ordinal:8,label:"第八条",...pos,quote:line+"。经甲方按约申请，"+term+"。另有约定的，"+term+"。",
                marks:[{text:line,role:"term",unit:"rule"},...Array(2).fill({text:term,role:"term",unit:"calendar"})]},
            {topic:"withdrawal",ordinal:18,label:"第十八条",...pos,quote:"若"+before+"，可以申请提取。"+after+"。",
                marks:[{unit:"percent",role:"before",text:before},{unit:"line",role:"after",text:after}]}
        ]};
    }).reverse()};
    return [docs,key,report];
}

test("以原件顺序排版，混合口径可各自命中，标记不会改写重复原话",()=>{
    const input = source();
    const rows = reviewed(...input).filter(r=>r.item.topic==="renewal");
    assert.deepEqual(rows.map(r=>r.doc.id),input[0].map(d=>d.id));
    assert.equal(select(rows,"示例","calendar","180 天").length,5);
    assert.equal(select(rows,"","rule","示例1").length,1);
    assert.equal(select(rows,"","days","").length,0);
    assert.equal(rows[0].parts.map(p=>p.text).join(""),rows[0].item.quote);
    assert.deepEqual(rows[0].parts.filter(p=>p.role),rows[0].item.marks);
    const picks = rows.map(r=>r.doc.id);
    assert.deepEqual(restore(rows,picks.slice(2).reverse().join(".")),rows.slice(2).reverse());
    for (const s of [picks.join("."),"old",picks[0]+"."+picks[0]]) assert.equal(restore(rows,s),null);
});

test("过期、缺行、同址旧档、标记不匹配、条号或跨页不符，都不能生成对读表",()=>{
    for (const change of [
        (a,b)=>b.searchKey="b".repeat(64), (a,b)=>b.documents.pop(), a=>a[0].conditionCount=1,
        a=>a[0].readingKey="c".repeat(64), a=>a[0].kind="supplement", a=>a[0].retained=true,
        a=>a[0].verified=false, a=>a[0].state="scan", a=>a[0].pages=2, a=>a[1].id=a[0].id,
        (a,b)=>b.documents[0].id=b.documents[1].id, (a,b)=>b.documents[0].items[0].firstPage=1,
        (a,b,c)=>c.ordinal=28, (a,b,c)=>c.label="", (a,b,c)=>c.marks.reverse(), (a,b,c)=>c.quote="已变更。",
        (a,b,c)=>c.marks[0].role="term", (a,b,c)=>c.marks[0].unit="days", (a,b,c)=>c.topic="renewal"
    ]) {
        const [docs,revision,data] = source();
        change(docs,data,data.documents[1].items[1]);
        assert.throws(()=>reviewed(docs,revision,data),/不符/);
    }
});

test("提取条件和提取后的要求分别导出，保留正文、定位、文字版本和转写提示",()=>{
    const args = source();
    args[0][0].outline = {marks:[{ordinal:18,page:2}]};
    const rows = reviewed(...args).filter(r=>r.item.topic==="withdrawal");
    assert.equal(select(rows,"","line","250%").length,5);
    const out = csv(rows,(fields,lines)=>lines.map(line=>Object.fromEntries(fields.map((k,i)=>[k,line[i]]))));
    assert.equal(out[0]["提取条件原话"],"维持担保比例超过250％");
    assert.equal(out[0]["提取后原话"],"提取后维持担保比例不得低于提取线");
    assert.equal(out[0]["每次展期原话"],"");
    assert.equal(out[0]["条文摘录（已合并空白）"],rows[0].item.quote);
    assert.equal(out[0]["页码"],"PDF 第 2–3 页");
    assert.match(out.at(-1)["页码"],/无固定页码/);
    assert.match(out[0]["转写提示"],/原件疑字/);
    assert.equal(out[0]["文字版本"],"t-"+key);
});

test("追保条件与客户期限成对出现，通知日不能代替期限",()=>{
    const args = source();
    const trigger = "维持担保比例低于补仓线时", response = "客户须在次一交易日内补充担保物";
    const record = {topic:"cure",ordinal:5,label:"第五条",firstPage:2,lastPage:3,trigger,response,
        quote:"当"+trigger+"，于当日发出通知，"+response+"。",
        marks:[{text:trigger,unit:"basis",role:"trigger"},{text:response,unit:"session",role:"response"}]};
    args[0][0].conditionCount=3;
    const index = args[2].documents.findIndex(p=>p.id===args[0][0].id);
    assert.ok(index>0);
    args[2].documents[index].items.push(record);
    const moved = structuredClone(args);
    moved[2].documents[0].items.push(moved[2].documents[index].items.pop());
    assert.throws(()=>reviewed(...moved));
    const rows=reviewed(...args);
    const found=select(rows,"","session","补充");
    assert.equal(found.length,1);
    assert.equal(found[0].parts.map(p=>p.text).join(""),record.quote);
    const encode=(keys,rows)=>rows.map(r=>Object.fromEntries(keys.map((k,i)=>[k,r[i]])));
    assert.equal(csv(found,encode)[0]["补足或恢复期限原话"], response);
    assert.equal(csv(found,encode)[0]["追保触发原话"], trigger);
    assert.equal(csv(rows.filter(r=>r.item.topic==="renewal"),encode)[0]["追保触发原话"],undefined);
    for (const change of [
        r=>r.marks.pop(),r=>r.response="于当日发出通知",r=>r.marks[1].text="于当日发出通知",
        r=>r.marks.reverse(),r=>r.marks[1].unit="basis",r=>r.marks[0].unit="session"
    ]) {
        const bad=structuredClone(args);
        change(bad[2].documents[index].items[2]);
        assert.throws(()=>reviewed(...bad));
    }
});

test("融资计息的两处原文与折算口径一致，旧主题导出列保持不变",()=>{
    const input=source();
    const [docs,,data]=input;
    for(const [i,packet] of data.documents.entries()){
        docs.find(d=>d.id===packet.id).conditionCount++;
        const daily=i===0;
        const rate=daily ? "融资日利率" : "融资年利率÷365";
        packet.items.push({topic:"interest",ordinal:20,label:"第二十条",
            firstPage:i?3:0,lastPage:i?3:0,quote:"融资利息=融资金额×"+rate,
            marks:[{role:"principal",unit:"operand",text:"融资金额"},
                {role:"rate",unit:daily?"daily":"per365",text:rate}]});
    }
    const found=reviewed(...input).filter(r=>r.item.topic==="interest");
    assert.equal(select(found,"","per365","÷365").length,4);
    assert.equal(select(found,"","per360","").length,0);
    const enc=(keys,rows)=>rows.map(r=>Object.fromEntries(keys.map((k,i)=>[k,r[i]])));
    const [row]=csv(select(found,"","daily",""),enc);
    const definition=structuredClone(input);
    const excerpt=definition[2].documents[1].items.at(-1);
    excerpt.marks.shift();
    excerpt.quote="具体计算标准如下：其中：融资日利率="+excerpt.marks[0].text;
    assert.equal(reviewed(...definition).length,15);
    assert.equal(row["融资金额依据原文"],"融资金额");
    assert.equal(row["利率与折算原文"],"融资日利率");
    assert.match(row["转写提示"],/求和符号/);
    assert.equal(csv(reviewed(...input).filter(r=>r.item.topic==="withdrawal"),enc)[0]["融资金额依据原文"],undefined);
    for (const change of [
        r=>r.marks.pop(), r=>r.marks.reverse(), r=>r.marks[1].unit="per360", r=>r.quote+="2",
        r=>r.marks.shift(),r=>r.marks[0].text="融资",r=>r.quote+="÷360",r=>r.quote+="×融资天数×计算天数",
        r=>r.quote=r.quote.replace("融资利息","融券费用"),r=>r.marks[0].unit="per365",
    ]) {
        const bad=structuredClone(input);
        change(bad[2].documents[1].items.at(-1));
        assert.throws(()=>reviewed(...bad));
    }
});

const grid = require("../assets/contract-grid.js");
test("版本条件一览只看同一法人当前归档的主合同，原文相同不外推到整条",()=>{
    const [docs,k,data]=source();
    const rows=reviewed(docs,k,data);
    const [left,right,other]=docs;
    other.legal="另一家法人";
    const missing={...left,id:"f".repeat(32),conditionCount:null};
    const index=grid.build([...docs,missing,{...missing,kind:"notice"},{...missing,retained:true}],rows);
    assert.equal(index.actors.length,2);
    assert.equal(index.byId.size,6);
    const topics={renewal:"展期",withdrawal:"提取",interest:"融资计息"};
    const results=grid.pair(index,[left,right],topics);
    assert.equal(results[2].kind,"absent");
    assert.equal(results[1].kind,"equal");
    const pair=grid.pair(index,[missing,left],topics);
    assert.deepEqual(pair.map(x=>x.kind),["partial","partial","absent"]);
    assert.equal(grid.pair(index,[left],topics)[0].kind,"single");
    assert.equal(grid.recover(index,left.id+"."+other.id),null);
    assert.equal(grid.recover(index,left.id+"."+left.id),null);
    assert.equal(grid.recover(index,left.id+"."+missing.id+"."+right.id),null);
    assert.deepEqual(grid.recover(index,left.id+"."+missing.id),[left,missing]);
    assert.throws(()=>grid.pair(index,[left,other],topics));
    assert.throws(()=>grid.build(docs,rows.concat(rows[0])));
    assert.throws(()=>grid.build(docs,[{...rows[0],doc:{...rows[0].doc}}]));
    const output=grid.matrixCSV(index,[left,missing],{topics,stamp:()=>"页",special:()=>"",
        encodeTable:(keys,records)=>records.map(r=>Object.fromEntries(keys.map((k,i)=>[k,r[i]])))});
    assert.equal(output.length,6);
    assert.equal(output[1]["原文摘录"],"未摘录");
    assert.equal(output[1]["存档编号"],"d-"+missing.id);
    assert.equal(output[0]["原文摘录"],pair[0].cells[1].item.quote);
    pair[0].cells[1].item.quote+="另句。";
    assert.equal(grid.pair(index,[left,right],topics)[0].kind,"diff");
});
test("仅按同一种日期和同一明细目录找最近参照，同日、缺日或最近有多件时不猜顺序",()=>{
    const [a,b,c,d,e]=source()[0];
    a.published="2024-04-01";b.published="2024-02-29";c.published="2024-04-01";
    d.effective="2024-03-01";e.published="2024-02-29";
    assert.equal(grid.previous([c,d,b,a],a),b);
    assert.equal(grid.previous([b,c,d,e,a],a),null);
    assert.equal(grid.previous([a,d,c],a),null);
    assert.equal(grid.previous([b],d),null);
    assert.equal(grid.previous([b],{...a,published:"2024-02-30"}),null);
    const old={...e,directory:{index:"i",listed:"2020-01-01"},published:""};
    const latest={...a,directory:{index:"i",listed:"2023-01-01"},published:""};
    assert.equal(grid.previous([old],latest),old);
    assert.equal(grid.previous([{...old,directory:{...old.directory,index:"other"}}],latest),null);
    assert.equal(grid.previous([{...old,legal:"另一个主体"}],latest),null);
});

test("还款只按原句内核过的场景筛选，保留编号与天数的间隔",()=>{
    const input=source(), d=input[0][0], packet=input[2].documents.find(x=>x.id===d.id);
    const phrase="对于多笔融资交易";
    const quote=phrase+"，乙方有权要求甲方按以下顺序偿还债务：1. 22个自然日（含）内到期的合约依次偿还；2.再依次偿还本券；3.剩余部分按到期日偿还。";
    const match={topic:"repayment",ordinal:9,label:"第九条",firstPage:1,lastPage:1,
        quote,marks:[{role:"scenario",unit:"loans",text:phrase}]};
    d.conditionCount++;
    packet.items.push(match);
    const rows=reviewed(...input);
    const found=select(rows,"","loans","22个自然日");
    assert.equal(found.length,1);
    assert.equal(found[0].parts.map(x=>x.text).join(""),quote);
    assert.equal(select(rows,"","cash","").length,0);
    const enc=(fields,lines)=>lines.map(line=>Object.fromEntries(fields.map((k,i)=>[k,line[i]])));
    const [row]=csv(found,enc);
    assert.equal(row["还款场景原话"],phrase);
    assert.equal(row["条文摘录（已合并空白）"],quote);
    assert.equal(csv(rows.filter(x=>x.item.topic==="withdrawal"),enc)[0]["还款场景原话"],undefined);
    for (const change of [a=>a.marks[0].unit="cash",a=>a.marks.push(a.marks[0]),
        a=>a.marks[0].text="对于多笔融资合约",a=>a.quote=a.quote.replace("1. 22","1.22"),
        a=>a.quote=a.quote.replace("1. 22","1. 2 2"),a=>a.quote=a.quote.replace("1. 22","1.\n22"),
        a=>a.quote=a.quote.replace("1. 22","1. 22<"),a=>a.quote=a.quote.replace("1. 22","1. 2\u200b2"),
        a=>a.marks[0].role="rate",a=>a.quote+="还有例外。",a=>a.marks[0].unit="toString"]) {
        const fresh=structuredClone(input);
        change(fresh[2].documents.find(x=>x.id===d.id).items.at(-1));
        assert.throws(()=>reviewed(...fresh));
    }
});
