import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";

const require = createRequire(import.meta.url);
const {join,select,csv,position,displayed,chosenRows,token} = require("../assets/contract-amendments.js");

function sample() {
    const docs = ["晴湾","南溪"].map((name,i) => ({
        id: String(i).repeat(32), broker: name+"证券", legal: name+"证券股份有限公司",
        amendmentCount: 2, amendmentKey: String(2+i).repeat(64),
        published:"2025-01-10", url:"https://sample.example.org/verified",
        fileType:i?"docx":"pdf", pages:i?0:1, kind:i?"notice":"comparison"
    }));
    const documents = docs.map(({id,amendmentKey},i) => ({id,amendmentKey,url:"file:///ignored",table:{
        beforeColumn:3,afterColumn:2,beforeHeading:"原文",afterHeading:"修订后",
        rows:[
            {page:i?0:1,table:1,row:4,action:"修改",label:"第四条",before:"保证\n金１２０％",after:"保证金130%"},
            {page:i?0:1,table:1,row:6,action:"删除",label:"展期",before:"展期十日",after:""}
        ]}})).reverse();
    return {docs, data:{documents}};
}

test("修订表按目录版本关联，保留倒序列、原始位置和正文", () => {
    const {docs,data} = sample();
    const rows = join(docs,data);
    assert.deepEqual(rows.map(r => r.doc.broker),["晴湾证券","晴湾证券","南溪证券","南溪证券"]);
    assert.equal(position(rows[0].r),"PDF 第 1 页 · 表 1 · 行 4");
    assert.equal(position(rows[2].r),"表 1 · 行 4");
    const [line] = csv(rows, (fields, raw) => raw.map(cells =>
        Object.fromEntries(fields.map((s,i) => [s,cells[i]]))));
    assert.equal(line["修订前列号"],3);
    assert.equal(line["修订前摘录"],"保证\n金１２０％");
    assert.equal(line["修订后摘录"],"保证金130%");
    assert.equal(line["官网原件"],docs[0].url);
    Object.assign(data.documents[0].table.rows[1], {before:"",after:"展期十日",action:"增加"});
    assert.equal(join(docs,data).at(-1).r.action,"增加");
});

test("检索支持原表两侧、跨行关键词、同一行组合与精确券商范围", () => {
    const {docs,data} = sample(), rows = join(docs,data);
    assert.equal(select(rows,{query:"保证金 120% 130％"}).length,2);
    assert.equal(select(rows,{broker:"南溪证券",query:"展期"}).length,1);
    assert.equal(select(rows,{docId:docs[1].id,query:"第四条"}).length,1);
    assert.equal(select(rows,{query:"删除 保证金"}).length,0);
    assert.equal(select(rows,{query:"130%展期"}).length,0);
    assert.equal(select(rows,{broker:"晴湾证券",docId:docs[1].id}).length,0);
});

test("过时批次、缺失记录、错误页码、空白格或重复位置使整组停止展示", () => {
    for (const mutate of [
        (d,x) => d[0].retained = true, d => d[0].kind = "contract", d => d[0].amendmentCount++,
        (d,x) => x.documents.pop(), (d,x) => x.documents[1] = x.documents[0],
        (d,x) => x.documents[0].amendmentKey = "a".repeat(64),
        (d,x,t) => t.afterColumn = 3, (d,x,t) => t.rows[0].page = 1,
        (d,x,t) => t.rows[1].row = 4, (d,x,t) => t.rows[0].row = 1.5,
        (d,x,t) => t.rows[0].before = "", (d,x,t) => t.rows[1].after = "补写"
    ]) {
        const {docs,data} = sample();
        mutate(docs,data,data.documents[0].table);
        assert.throws(() => join(docs,data));
    }
});

test("PDF 对读只合并汉字间的排版换行，保留原数值、符号和导出", () => {
    const text = "甲方的账\n户维持担\n保 比例不低于1\n20％。\nA\nB\n甲\n1";
    assert.equal(displayed(text, true), "甲方的账户维持担保 比例不低于1\n20％。\nA\nB\n甲\n1");
    assert.equal(displayed(text, false), text);
    const {docs,data} = sample();
    const rows = join(docs,data);
    assert.equal(displayed(rows[0].r.before,true),"保证金１２０％");
    assert.equal(displayed(rows[2].r.before,false),"保证\n金１２０％");
    assert.equal(csv(rows,(_,entries)=>entries)[0][12],"保证\n金１２０％");
});

test("原表说明独立参与检索、混合导出保留空白，缺列和错位均停止", () => {
    function explained() {
        const {docs,data} = sample(), table = data.documents[0].table;
        Object.assign(docs[1], {kind:"comparison", fileType:"xlsx"});
        Object.assign(table, {beforeHeading:"原合同条款", afterHeading:"修改后合同条款",
            noteHeading:"修订说明", noteColumn:4});
        table.rows.forEach((r,i) => Object.assign(r, {action:"", note:i ? "明确适用条件" : "调整担保要求"}));
        Object.assign(table.rows[1], {before:"",after:"办理手续"});
        return {docs,data,table};
    }
    const {docs,data} = explained();
    const rows = join(docs,data);
    assert.deepEqual(select(rows,{query:"条件 办理"}),[rows[3]]);
    const tableOf = (fields,raw) => raw.map(r => Object.fromEntries(fields.map((s,i) => [s,r[i]])));
    assert.ok(!("修订说明" in csv(rows.slice(0,2),tableOf)[0]));
    const lines = csv(rows,tableOf);
    assert.equal(lines[0]["说明列号"],"");
    assert.equal(lines[2]["修订说明"],"调整担保要求");
    assert.equal(lines[3]["原表标注"],"");
    assert.equal(lines[3]["原表列名（说明）"],"修订说明");
    for (const mutate of [
        t => t.noteColumn=3,t => delete t.noteColumn,t => delete t.noteHeading,
        t => t.afterHeading="修订说明",t => t.rows[1].note=" ",t => t.rows[1].action="新增",
        t => t.rows[1].after="", t => delete t.rows[1].note, t => t.rows[1].table=2
    ]) {
        const {docs,data,table} = explained();
        mutate(table);
        assert.throws(() => join(docs,data));
    }
});

test("修订依据按原表与物理列定位，空白说明仍有列号，单侧空白不自动判定增删", () => {
    for (const [fileType, sheet, beforeColumn, afterColumn, noteColumn] of
        [["xls",1,5,6,7], ["xls",2,3,4,5], ["xlsx",1,5,7,9], ["xlsx",1,2,3,4]]) {
        const {docs,data} = sample(), t = data.documents[1].table;
        Object.assign(docs[0], {fileType, pages:0});
        Object.assign(t, {format:"margin-amendments/3", beforeColumn, afterColumn, noteColumn,
            beforeHeading:beforeColumn === 2 ? "现行条款" : "修订前",
            afterHeading:beforeColumn === 2 ? "修订后条款" : "修订后", noteHeading:"修订依据或原因"});
        Object.assign(t.rows[0], {page:0, table:sheet, before:"", action:"", note:"修订细节"});
        Object.assign(t.rows[1], {page:0, table:sheet, action:"", note:""});
        const rows = join(docs,data);
        assert.equal(rows.length,4);
        assert.deepEqual(select(rows,{query:"细节"}),[rows[0]]);
        assert.equal(position(rows[1].r), "表 "+sheet+" · 行 6");
        const [line] = csv([rows[1]], (cols,values) => [Object.fromEntries(cols.map((s,i)=>[s,values[0][i]]))]);
        assert.equal(line["说明列号"],noteColumn);
        assert.equal(line["修订说明"],"");
        assert.equal(line["原表标注"],"");
        assert.equal(line["修订后摘录"],"");
        for (const breakTable of [
            v => delete v.format, v => v.format="margin-amendments/4", v => v.noteColumn++,
            v => delete v.noteHeading, v => v.beforeHeading="修订后", v => v.rows[1].action="删除",
            v => v.rows[1].table=3-sheet, v => v.rows[0].row=3, v => v.rows[0].after="",
            v => delete v.rows[1].note, v => v.rows[0].note=" ", v => v.rows[0].note=null,
            v => v.rows[1].before=" ", v => v.rows.reverse(), v => v.rows[1].note="时间\u202e点"
        ]) {
            const copy = structuredClone(data);
            breakTable(copy.documents[1].table);
            assert.throws(() => join(docs,copy));
        }
        assert.throws(() => join([{...docs[0],fileType:fileType==="xls"?"xlsx":"xls"},docs[1]],data));
        assert.throws(() => join([{...docs[0],kind:"notice"},docs[1]],data));
    }
});

test("对读可跨原件和筛选，按加入顺序逐行绑定存档编号、位置与修订摘录版本", () => {
    const {docs,data} = sample();
    const rows = join(docs,data);
    const picked = [rows[3],rows[0],rows[2],rows[1]].map(token);
    const result = chosenRows(rows,picked);
    assert.deepEqual(result.map(x=>x.r.row),[6,4,4,6]);
    assert.deepEqual(chosenRows(rows.slice().reverse(),picked), result);
    assert.deepEqual(chosenRows(rows,[]),[]);
    assert.deepEqual(chosenRows(rows,picked.slice(0,1)),[rows[3]]);
    const exportRows = csv(result,(_fields, values)=>values);
    assert.deepEqual(exportRows.map(r=>r[1]),result.map(x=>x.doc.broker));
    assert.deepEqual(exportRows.map(r=>r[12]),result.map(x=>x.r.before));
    assert.deepEqual(exportRows.map(r=>r[15]),result.map(x=>x.r.after));
});

test("已选修订行更新、缺失、重复或超限时整组停止，不替换为相近项", () => {
    const {docs,data} = sample();
    const rows = join(docs,data);
    const pins = rows.map(token);
    assert.equal(chosenRows(rows.slice(1),pins), null);
    assert.equal(chosenRows(rows,[pins[1],pins[1]]), null);
    assert.equal(chosenRows(rows,[...pins,"extra"]), null);
    assert.equal(chosenRows(rows,["",pins[0]]), null);
    assert.equal(chosenRows(rows,[rows[0].key]), null);
    assert.equal(chosenRows(rows,[pins[0].replace(".1.1.4~",".1.1.7~")]), null);
    docs[0].amendmentKey="a".repeat(64);
    assert.equal(chosenRows(rows,pins), null);
});
