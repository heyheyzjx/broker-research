import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const {inventory, select, table} = createRequire(import.meta.url)("../assets/contract-coverage.js");

function sample() {
    const checked = "2025-04-10";
    const sources = ["松源", "晴帆", "碧川", "春风"].map((broker,i) =>
        ({broker, legal:broker+"证券有限公司", qualified:checked, section:"证券金融 "+i}));
    const records = [];
    function add(n,kind,verified=true) {
        records.push({broker:sources[n].broker, id:"r"+records.length, title:kind, kind, verified});
    }
    add(0,"contract"); add(0,"contract"); add(0,"notice"); add(1,"contract");
    add(2,"supplement"); add(2,"comparison"); add(3,"contract",false);
    const documents = records.filter(r => r.verified).map((r,i) => ({...r, catalogId:r.id,
        legal:sources.find(f => f.broker === r.broker).legal, id:"d"+i, retained:false, state:"indexed", count:8}));
    Object.assign(documents[3], {state:"scan"});
    return {data:{registry:{checked, qualified:5, unmatched:["云溪证券有限公司"]}, sources, records}, documents};
}

test("按核过资格的机构分组，版本、附件、补充协议和待核线索各计一次", () => {
    const {data, documents} = sample();
    const before = JSON.stringify(data);
    const rows = inventory(data, documents);
    const byStatus = Object.fromEntries(rows.map(r => [r.status,r]));
    assert.deepEqual(byStatus.indexed.counts,[2,1,0,0]);
    assert.equal(byStatus.indexed.clauses,16);
    assert.equal(byStatus.original.ready,0);
    assert.equal(byStatus.related.clauses,0);
    assert.equal(byStatus.section.leads,1);
    assert.equal(byStatus.pending.firm,undefined);
    assert.equal(JSON.stringify(data),before);
    const {items,counts} = select(rows, {q:"证券 金融", scope:"indexed"});
    assert.equal(counts.get(""),4);
    assert.equal(items.length,1);
    assert.equal(select(rows, {q:"金融２"}).items[0].status,"related");
    assert.equal(select(rows, {q:"云溪"}).items[0].status,"pending");
});

test("全称只取对应法人，简称仍可同时查看同后缀的机构", () => {
    const {data,documents} = sample();
    data.registry.unmatched = ["远松源证券有限公司"];
    const rows = inventory(data, documents);
    const find = (q,scope = "") => select(rows,{q,scope});
    assert.equal(find("松源").items.length, 2);
    assert.deepEqual(find("松 源证券 有限公司").items.map(r => r.status), ["indexed"]);
    assert.equal(find("远松源证券有限公司").items[0].status, "pending");
    const excluded = find("松源证券有限公司","pending");
    assert.equal(excluded.counts.get(""),1);
    assert.equal(excluded.counts.get("pending"),0);
    assert.deepEqual(excluded.items,[]);
    // An exact pending name is not allowed to fall through to a longer confirmed name.
    data.sources[0].legal = "远松源证券有限公司";
    data.registry.unmatched = ["松源证券有限公司"];
    const swapped = inventory(data, documents);
    assert.deepEqual(select(swapped,{q:"松源证券有限公司"}).items.map(r => r.status),["pending"]);
});

test("同名、资格核对日不符、缺行和多份材料占一个编号均停止统计", () => {
    for (const mutate of [
        d => d.registry.qualified++, d => d.registry.unmatched[0]="松 源证券有限公司",
        d => d.sources[0].qualified="2025-04-11", d => d.sources[1].broker=d.sources[0].broker,
        d => d.records[0].broker="不在名录", d => d.records[1].id=d.records[0].id
    ]) {
        const {data,documents} = sample();
        mutate(data);
        assert.equal(inventory(data,documents),null);
    }
});

test("当前存档缺失、复用编号、异名、换附件或归档留存时不推断可比性", () => {
    for (const mutate of [
        a => a.shift(), a => a.push({...a[0],id:"other"}), a => a[1].id=a[0].id,
        a => a[0].retained=true, a => a[0].verified=false, a => a[0].legal=a[3].legal,
        a => a[0].attachmentNumber=2, a => a[0].url="new", a => a[0].kind="supplement",
        a => a[0].version="changed"
    ]) {
        const {data,documents} = sample();
        mutate(documents);
        const rows = inventory(data, documents);
        const held = rows.filter(r => r.status==="archive");
        assert.equal(held.length,1);
        assert.equal(held[0].ready,null);
        assert.equal(held[0].counts[0],2);
        assert.ok(!held[0].sample);
    }
    const {data,documents} = sample();
    documents.push({...documents[0],id:"old",retained:true});
    assert.equal(inventory(data,documents).find(r => r.status==="indexed").ready,2);
});

test("存档离线不抹去目录证据，未知和零在导出中可以区分", () => {
    const {data} = sample();
    const rows = inventory(data,null);
    const {header,lines} = table(rows,data,() => "");
    const line = status => {
        const values = lines.find(l => l[header.indexOf("收录状态")]===status);
        return Object.fromEntries(header.map((name,i) => [name, values[i]]));
    };
    assert.ok(lines.every(l => l.length===header.length));
    assert.equal(rows.filter(r => r.status==="archive").length,2);
    assert.equal(line("存档待核")["可对比主合同"],"");
    assert.equal(line("仅相关材料")["可对比主合同"],"0");
    assert.equal(line("仅相关材料")["存档匹配"],"待核");
    assert.equal(line("原件待补")["存档匹配"],"");
    assert.equal(line("原件待补")["可对比主合同"],"0");
    assert.equal(line("官网栏目待核")["已核材料"],"");
    assert.ok(lines.every(l => l[header.indexOf("待核线索")]===""));
    assert.equal(line("官网栏目待核")["资格核对日"],data.registry.checked);
});
