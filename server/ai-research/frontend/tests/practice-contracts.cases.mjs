import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {associate, combine, exportRows, subjectPath} = require("../assets/practice-contracts.js");
const search = require("../assets/contract-search.js");
const topic = "展期续期";
const searchKey = "e".repeat(64);
const doc = (tag, broker, more) => ({
    id:tag.repeat(32), broker, legal:broker + "股份有限公司", retained:false, title:"示例协议",
    fileType:"pdf", kind:"contract", count:3, pages:7, state:"indexed", ...more
});
const first = doc("1", "甲证券", {outline:{marks:[{ordinal:2,page:4}]}});
const second = doc("2", "乙证券", {count:0, state:"archive"});
const third = doc("3", "丙证券", {retained:true});
const change = doc("4", "甲证券", {kind:"comparison", count:0, state:"archive", amendmentCount:1});
const library = {checked:"2025-02-03", searchKey, documents:[first, second, third, change]};
const clause = {id:first.id, ordinal:2, snippet:"合约展期", label:"第二条", firstPage:4, lastPage:5};
const response = {
    subject:topic, words:["展期","续期"], searchKey, query:null,
    matches:[{id:change.id, label:"", table:1, row:6, page:2, action:"修改", before:null, after:"合约续期"}, clause]
};

test("合同核对按所选机构顺序保留未收录、无索引与专题未命中，正文与修订表按位置单列", () => {
    const result = combine(search, ["丁证券","乙证券","甲证券","丙证券"], library, topic, response);
    assert.deepEqual(result.firms.map(f => [f.status,f.total,f.hits.length]), [
        ["unknown",0,0], ["unindexed",0,0], ["found",2,2], ["empty",1,0]
    ]);
    const [header,...rows] = exportRows(search, {name:"合约展期"}, result, table => table);
    assert.equal(rows.length, 5);
    const column = key => rows.map(row => row[header.indexOf(key)]);
    assert.ok(rows.every(row => row.length === header.length));
    assert.deepEqual(column("存档编号"), ["","",first.id,change.id,""]);
    assert.deepEqual(column("公示全称"), ["",second.legal,first.legal,first.legal,third.legal]);
    assert.deepEqual(column("同名机构可检索份数"), ["",0,2,2,1]);
    assert.deepEqual(column("修订后首个匹配词"), ["","","","续期",""]);
    assert.ok(column("转写提示")[2].includes("核对第 4 页"));
    assert.ok(column("业务专题").every(t => t === topic));
    assert.ok(column("口径").every(s => s.includes("不能证明")));
});

test("不同法人、集团简称、同一法人多个简称和缺少正式全称均不借用条款", () => {
    for (const broker of ["示例集团","证券","示例证券控股"])
        assert.equal(associate([doc("2",broker)], [broker], [])[0].status, "ambiguous");
    for (const other of [
        doc("5", first.broker, {legal:"其他证券有限公司"}),
        doc("5", "别名证券", {legal:first.legal})
    ]) {
        const result = combine(search, [first.broker],
            {...library, documents:[...library.documents,other]}, topic, response);
        assert.equal(result.firms[0].status, "ambiguous");
        assert.ok(!JSON.stringify(result).includes(first.legal));
        assert.ok(!JSON.stringify(exportRows(search, {name:"示例"}, result, t => t)).includes(first.id));
    }
    assert.equal(associate([{...first,legal:first.broker}], [first.broker], [])[0].status, "ambiguous");
    for (const suffix of ["有限责任公司","有限公司","股份有限公司"])
        assert.equal(associate([{...first, legal:first.broker+suffix}],[first.broker],[])[0].status,"empty");
});

test("不接受跨版本、跨专题、错页、异常 ID 或重复选择，被排除机构不进入核对结果", () => {
    for (const diff of [{searchKey:"b".repeat(64)}, {subject:"争议解决"}, {words:["展期"]},
        {matches:[{...clause, lastPage:8}]}, {matches:[clause, clause]}])
        assert.throws(() => combine(search, [first.broker], library, topic, {...response,...diff}));
    assert.throws(() => associate([{...first, id:"../other"}], [first.broker], []));
    for (const names of [[], ["甲","甲"], ["甲","乙","丙","丁","戊"]]) assert.throws(() => associate([], names, []));
    const only = combine(search, [first.broker], library, topic,
        {...response, matches:[{...clause, id:third.id}]});
    assert.equal(only.firms[0].status,"empty");
    assert.ok(!JSON.stringify(only).includes(third.id));
    const params = new URL(subjectPath(topic, "甲&乙证券"), "https://example.org").searchParams;
    assert.deepEqual(Object.fromEntries(params), {view:"contracts", category:"search", mode:"subject", topic, tag:"甲&乙证券"});
});

test("目录入库先后不代表版本早晚，先看公示日，缺失参照适用日，旧存档靠后", () => {
    const versions = [
        {published:"2026-02-01",retained:true}, {published:"2024-01-02", effective:"2027-02-03"},
        {}, {effective:"2024-03-03"}, {published:"2025-01-02"}
    ].map((v,i) => doc(String(i+1), first.broker, v));
    const ids = versions.map(d => d.id);
    const reply = {...response, matches:ids.map(id => ({...clause, id}))};
    const result = combine(search, [first.broker], {...library,documents:versions},topic,reply);
    assert.deepEqual(result.firms[0].hits.map(r => r.doc.id), [4,3,1,2,0].map(i => ids[i]));
    assert.deepEqual(versions.map(d => d.id), ids);
});
