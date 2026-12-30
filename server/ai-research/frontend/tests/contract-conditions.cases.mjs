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

test("强平分项同时披露卖出顺序和决定权，分开筛选、合并导出，旧表不增列",()=>{
    const input=source(), d=input[0][0], packet=input[2].documents.find(x=>x.id===d.id);
    const a="平仓卖出顺序原则上按照甲、乙的顺序进行", b="享有对平仓顺序的全权决定权";
    const quote="（二）乙方实施平仓时，"+a+"；乙方基于不同状况"+b+"；";
    d.conditionCount++;
    packet.items.push({topic:"closeout",ordinal:9,label:"第九条",firstPage:1,lastPage:1,
        quote,marks:[{role:"execution",unit:"assets",text:a},{role:"execution",unit:"discretion",text:b}]});
    const rows=reviewed(...input);
    const first=select(rows,"","assets","甲、乙");
    assert.equal(first.length,1);
    assert.deepEqual(select(rows,"","discretion",""),first);
    assert.equal(select(rows,"","debts","").length,0);
    assert.equal(first[0].parts.map(x=>x.text).join(""),quote);
    const enc=(fields,lines)=>lines.map(line=>Object.fromEntries(fields.map((k,i)=>[k,line[i]])));
    const [value]=csv(first,enc);
    assert.equal(value["强平执行原话"],a+"　/　"+b);
    assert.equal(value["条文摘录（已合并空白）"],quote);
    assert.match(value["转写提示"],/调整权及例外/);
    assert.equal(csv(rows.filter(x=>x.item.topic==="renewal"),enc)[0]["强平执行原话"],undefined);
    for (const change of [
        x=>x.marks.reverse(),x=>x.marks.pop(),x=>x.marks.shift(),
        x=>x.marks[0].role="term",x=>x.marks[1].unit="funds",
        x=>x.marks[0].unit="__proto__",x=>x.quote+="此为无效。",
        x=>x.quote=x.quote.replace(a,a+a),x=>x.quote=x.quote.replace("乙方基于","乙方不同意基于"),
        x=>x.quote=x.quote.replace("平仓","<平仓>"),
        x=>{x.quote="客户平仓前，乙方说明常规顺序。";x.marks=[{role:"execution",unit:"discretion",text:"乙方说明常规顺序"}];}
    ]) {
        const altered=structuredClone(input);
        change(altered[2].documents.find(t=>t.id===d.id).items.at(-1));
        assert.throws(()=>reviewed(...altered));
    }
});

test("强平同句可包含不同动作，负债顺序与卖出次序各自筛选，截断的双标记须拒绝",()=>{
    const sale = "强制平仓顺序原则上按市值自大至小依次卖出";
    const priority = "原则上按先偿还融资债务后偿还融券债务";
    const first = "首先使用投资者信用资金账户内的现金直接还款";
    const securities = "剔除停牌证券，原则上按甲、乙的先后顺序执行平仓";
    const both = "先归还融资债务、后归还融券债务";
    const methods = "原则上首先使用投资者信用账户内的现金直接还款，不足部分，再使用卖券还款";
    for (const [a,b,p,q,quote] of [
        ["debts","assets",priority,sale,"强制平仓时，不同种类的债务"+priority+"的先后顺序执行平仓；"+sale+"。"],
        ["funds","assets",first,securities,"融资业务的强制平仓，"+first+"，不足部分，"+securities+"。"],
        ["debts","funds",both,methods,"同时存在融资债务和融券债务的，按照"+both+"的顺序进行平仓；融资业务的强制平仓："+methods+"。"]
    ]) {
        const input=source(), d=input[0][0], packet=input[2].documents.find(x=>x.id===d.id);
        const item={topic:"closeout",ordinal:9,label:"第九条",firstPage:1,lastPage:1,
            quote, marks:[{role:"execution",unit:a,text:p},{role:"execution",unit:b,text:q}]};
        packet.items.push(item);
        d.conditionCount++;
        const rows=reviewed(...input);
        assert.equal(select(rows,"",a,"").length,1);
        assert.equal(select(rows,"",b,"").length,1);
        assert.equal(rows.filter(x=>x.item.topic==="closeout").length,1);
        assert.deepEqual(select(rows,"",a,"")[0].parts.filter(x=>x.role).map(x=>x.text),[p,q]);
        for (const mark of item.marks) {
            packet.items[packet.items.length-1]={...item,marks:[mark]};
            assert.throws(()=>reviewed(...input));
        }
    }
});

function creditCases() {
    const args=source(), [docs,,report]=args;
    function add(i,quote,spans) {
        const d=docs[i];
        d.conditionCount++;
        report.documents.find(r=>r.id===d.id).items.push({
            topic:"credit",ordinal:5,label:"第五条",firstPage:1,lastPage:2,quote,
            marks:spans.map(([unit,text])=>({role:"creditChange", unit,text}))
        });
    }
    const reduce="乙方调整、取消甲方的授信额度";
    const notice="应按照本合同约定的方式及时通知甲方";
    const prior="调整、取消授信额度前已经发生的融资融券交易仍然有效";
    const request="如客户要求调整其授信额度，应向乙方发起调整额度的申请，报乙方审批";
    add(0,reduce+"，"+notice+"；"+prior+"，遇约定的提前到期情形依约处理。",
        [["reduce",reduce],["notice",notice],["prior",prior]]);
    add(1,"三、"+request+"。",[["request",request]]);
    return args;
}

test("授信调额按动作分列，同一版的通知、额度变动和旧交易不互相代替，旧专题导出不增加列",()=>{
    const rows=reviewed(...creditCases());
    const group=rows.filter(r=>r.item.topic==="credit");
    assert.equal(group.length,2);
    const first=select(rows,"","notice","提前到期");
    assert.equal(first.length,1);
    assert.deepEqual(select(rows,"","prior",""),first);
    assert.deepEqual(select(rows,"","reduce",""),first);
    assert.deepEqual(select(rows,"","request","审批"),[group[1]]);
    assert.equal(select(rows,"","adjust","").length,0);
    const encode=(fields,entries)=>entries.map(a=>Object.fromEntries(fields.map((k,i)=>[k,a[i]])));
    const [a,b]=csv(group,encode);
    assert.equal(a["调额约定原话"],group[0].item.marks.map(m=>m.text).join("　/　"));
    assert.equal(a["结果通知原话"],group[0].item.marks[1].text);
    assert.equal(a["调整前的交易或合约原话"],group[0].item.marks[2].text);
    assert.equal(a["客户申请原话"],"");
    assert.match(a["条文摘录（已合并空白）"],/提前到期/);
    assert.match(b["客户申请原话"],/报乙方审批$/);
    assert.equal(b["结果通知原话"],"");
    assert.equal(b["自行调增限制原话"],undefined);
    assert.equal(csv(rows.filter(x=>x.item.topic==="withdrawal"),encode)[0]["客户申请原话"],undefined);
});

test("拒绝错列、负义调额、半句与多余动作，原始资料和合同仍按版本绑定",()=>{
    for (const change of [
        x=>x.marks.reverse(), x=>x.marks.pop(), x=>x.marks.shift(), x=>x.marks.splice(1,1),
        x=>x.marks[0].unit="__proto__", x=>x.marks[1].role="execution", x=>x.marks[0].unit="request",
        x=>x.quote=x.quote.replace("乙方","乙方不得"), x=>x.quote=x.quote.replace("甲方的","丙方的"),
        x=>x.marks[0].text="乙方调整", x=>x.quote=x.quote.replace("，","，乙方取消授信，"),
        x=>x.quote=x.quote.replace("，","，甲方也可调整授信额度，"),
        x=>x.marks.push({role:"creditChange",unit:"prior",text:x.marks[2].text}),
        x=>x.quote=x.quote.replace("，","，<注>"),
        x=>x.quote=x.quote.replace("，","，未同意，"),
    ]) {
        const args=creditCases();
        change(args[2].documents.find(d=>d.id===args[0][0].id).items.at(-1));
        assert.throws(()=>reviewed(...args));
    }
});

function returnCases() {
    const args=creditCases(), [docs,,report]=args;
    const buy=["buyBack","买券还券"], direct=["deliver","直接还券"];
    const timing=["nextSession","自次一交易日起"], cash=["cashTerms","现金偿还（经乙方同意）"];
    const add=(i,quote,highlights)=>{
        docs[i].conditionCount++;
        report.documents.find(r=>r.id===docs[i].id).items.push({
            topic:"shareReturn",ordinal:5,label:"第五条",firstPage:1,lastPage:2,quote,
            marks:highlights.map(([unit,text])=>({role:"settlement",unit,text}))
        });
    };
    add(0,"甲方融券卖出后，可以选择买券还券、直接还券或"+cash[1]+"的方式偿还融券负债。",[buy,direct,cash]);
    add(1,"客户融券卖出后，"+timing[1]+"可以通过直接还券或买券还券的方式偿还融券负债。",[timing,direct,buy]);
    return args;
}

test("还券分列与原文次序无关，未写起算日和现金约定的字段留空，旧专题不加列",()=>{
    const rows=reviewed(...returnCases());
    const group=rows.filter(r=>r.item.topic==="shareReturn");
    assert.equal(group.length,2);
    for (const key of ["deliver","buyBack"]) assert.deepEqual(select(rows,"",key,""),group);
    assert.deepEqual(select(rows,"","nextSession",""),[group[1]]);
    assert.deepEqual(select(rows,"","cashTerms","同意"),[group[0]]);
    assert.deepEqual(select(rows,"","multiple",""),[]);
    const encode=(head,values)=>values.map(r=>{
        assert.equal(r.length,head.length);
        assert.equal(new Set(head).size,head.length);
        return Object.fromEntries(head.map((k,i)=>[k,r[i]]));
    });
    const [a,b]=csv(group,encode);
    assert.equal(a["买券还券原话"],b["买券还券原话"]);
    assert.equal(a["直接还券原话"],b["直接还券原话"]);
    assert.equal(a["现金偿还条件原话"],"现金偿还（经乙方同意）");
    assert.equal(a["次一交易日起原话"],"");
    assert.equal(b["现金偿还条件原话"],"");
    assert.equal(b["次一交易日起原话"],"自次一交易日起");
    assert.equal(b["调额约定原话"],undefined);
    assert.match(a["转写提示"],/不表示优先顺序/);
    assert.match(b["条文摘录（已合并空白）"],/直接还券或买券还券/);
    assert.equal(csv(rows.filter(r=>r.item.topic==="credit"),encode)[0]["直接还券原话"],undefined);
    assert.equal(csv(rows,encode).filter(r=>r["直接还券原话"]).length,2);
});

test("多笔默认顺序和无法交易的原话完整保留，不接受未核的分号续句",()=>{
    for (const [unit,text] of [
        ["multiple","对于存在多笔融券交易时，按系统默认顺序还款，优先偿还先到期的债务"],
        ["blocked","融券卖出的证券暂停交易或其他无法交易的状态的，另行约定偿还方式"],
    ]) {
        const args=returnCases();
        const item=args[2].documents.find(r=>r.id===args[0][1].id).items.at(-1);
        item.quote="（五）"+item.quote.slice(0,-1)+"，"+text+"。";
        item.marks.push({role:"settlement",unit,text});
        assert.equal(select(reviewed(...args),"",unit,"").length,1);
        item.quote=item.quote.slice(0,-1)+"；";
        assert.throws(()=>reviewed(...args));
    }
});

test("还券摘录拒绝省略现金条件、倒置角色、强平、日序篡改与截短标记",()=>{
    for (const mutate of [
        x=>x.marks.reverse(), x=>x.marks.pop(), x=>x.marks[1].unit="cash", x=>x.marks[0].role="scenario",
        x=>x.marks[2].text="现金偿还", x=>x.marks.push({...x.marks[0]}),
        x=>x.quote=x.quote.replace("甲方","乙方"), x=>x.quote=x.quote.replace("融券卖出","融资买入"),
        x=>x.quote=x.quote.replace("可以","不得"), x=>x.quote=x.quote.replace("经乙方","未经乙方"),
        x=>x.quote=x.quote.replace("可以","自次一交易日起可以"), x=>x.quote=x.quote.replace("负债","负债但仅限强平"),
        x=>x.quote="暂不适用："+x.quote, x=>x.quote=x.quote.replace("。","；")
    ]) {
        const args=returnCases();
        const row=args[2].documents.find(r=>r.id===args[0][0].id);
        mutate(row.items.at(-1));
        assert.throws(()=>reviewed(...args));
    }
});

const questionView = require("../assets/contract-questions.js");
function questionSet() {
    const [all,rev,report] = source();
    all[2].legal = "另一示例股份有限公司";
    all[1].conditionCount--;
    report.documents.find(x=>x.id===all[1].id).items.splice(0,1);
    report.documents = report.documents.filter(x=>x.id!==all[4].id);
    delete all[4].conditionCount;
    all[4].state="scan";
    const rows = reviewed(all,rev,report);
    return [grid.build(all,rows), all];
}

test("按问题跨公司选版，同简称、同一公司多版和中间缺项分别占原列",()=>{
    const [index, all] = questionSet();
    const pick = [all[2],all[1],all[0],all[4]];
    const groups = questionView.group(index,pick);
    assert.equal(groups.length,8);
    const entry = groups.find(g=>g.key==="renewal");
    assert.equal(entry.count,2);
    assert.deepEqual(entry.cells.map(r=>r?.doc||null),[all[2],null,all[0],null]);
    const ctx = {
        topics:Object.fromEntries(groups.map(g=>[g.key,g.text])),
        encodeTable:(keys,rows)=>rows.map(row=>Object.fromEntries(keys.map((k,i)=>[k,row[i]]))),
        special:()=>"转写提示",stamp:r=>r.label
    };
    const out = questionView.csv(index,pick,"",ctx);
    assert.equal(out.length,32);
    assert.deepEqual(out.slice(0,4).map(r=>r["核对状态"]),["已核摘录","本项尚无已核摘录","已核摘录","本版尚无条款索引"]);
    assert.deepEqual(out.slice(0,4),questionView.csv(index,pick,"renewal",ctx));
    for (const [i,row] of out.entries()) {
        const col = i % 4;
        assert.equal(row["公示全称"],pick[col].legal);
        assert.equal(row["存档编号"],"d-"+pick[col].id);
        assert.equal(row["列序"],col+1);
        const original = groups[Math.floor(i/4)].cells[col];
        assert.equal(row["原文摘录"],original?.item.quote);
        assert.equal(row["转写提示"],original?"转写提示":"");
    }
    assert.throws(()=>questionView.csv(index,[],"",ctx));
    assert.throws(()=>questionView.group(index,[...all]));
    assert.throws(()=>questionView.group(index,[pick[0],pick[0]]));
    assert.throws(()=>questionView.group(index,[{...pick[0]}]));
    assert.throws(()=>questionView.group(index,pick,"constructor"));
});

test("问题链接只恢复同批次可核的完整选择，缺项、重复参数、旧原件、无效问题和超量整组取消",()=>{
    const [index, all] = questionSet();
    const ids = all.map(x=>x.id), tag = ids.slice(1,5).reverse().join(".");
    const q = new URLSearchParams({name:key,tag,scope:"renewal"});
    const load = p=>questionView.restore(index,p,key);
    assert.deepEqual(load(q),{docs:all.slice(1,5).reverse(),focus:"renewal"});
    assert.deepEqual(load(new URLSearchParams()),{docs:[],focus:""});
    for (const id of ["",ids.join("."),ids[0]+".",ids[0]+"."+ids[0],ids[0]+".deadbeef","f".repeat(32)])
        assert.equal(load(new URLSearchParams({name:key,tag:id})),null);
    for (const field of ["tag","scope","name"]) {
        const p = new URLSearchParams(q);
        p.append(field,p.get(field));
        assert.equal(load(p),null);
    }
    for (const data of [{name:key,tag,scope:"__proto__"},{tag},{tag,name:"b".repeat(64)}])
        assert.equal(load(new URLSearchParams(data)),null);
    const [docs] = source();
    docs[1].retained=true;
    docs[2].verified=false;
    docs[3].kind="notice";
    assert.equal(questionView.restore(grid.build(docs,[]),q,key),null);
});
