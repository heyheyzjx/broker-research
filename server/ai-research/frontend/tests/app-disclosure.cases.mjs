import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const { records, group, stamp, exportData } = req("../assets/app-disclosure-history.js");
const { csvCell } = req("../assets/broker-terminal.js");
const selected = [{ app_key:"a",app_name:"甲端",broker:"甲" },{ app_key:"b",app_name:"=乙端",broker:"乙" }];
const key = "margin_credit";
const page = (items,store_hints=[],wechat=[])=>({
    offset:0,feature_key:key,items,version_total:items.length,
    store_hints,store_total:store_hints.length,wechat,wechat_total:wechat.length,
});
const release = (app_key,date,extra={})=>({
    app_key,version:"1.0",store:"app_store",published_at:date,url:"https://example.org/path",
    features:[{feature_key:key,text_verified:true,evidence:"新增授信额度查询",feature:"授信查询"}], ...extra,
});
const hint = {app_key:"a",version:"1.1",store:"app_store",feature_key:key,quote:"申请信用额度",published_at:"2025-04-22"};
const article = {app_key:"b",feature_key:key,source:"演示",title:"栏目",quote:"申请方式",published_at:"2025-04-23"};
const read = (data,android=false)=>records(data,key,selected,android);

test("按北京时间分季，越过季末、闰年和无日期分别处理",()=>{
    for (const raw of ["2026-03-31T16:00:00","2026-04-01T00:00:00+08:00","2026-03-31T16:00:00.001Z"])
        assert.deepEqual(stamp(raw),{quarter:"2026 Q2",day:"2026-04-01"});
    assert.equal(stamp("2026-12-31T16:00Z").quarter,"2027 Q1");
    assert.equal(stamp("2024-02-29").quarter,"2024 Q1");
    for (const raw of ["2025-02-29","2026-04-31","2024-05-00",null,0,"now","2025-01-01T42:01","2026-03-31T24:00:00Z"])
        assert.equal(stamp(raw).quarter,"日期待确认");
});

test("应用列保留选择顺序，同季要求不同应用同时命中同类材料，跨店同号和同名构建分开",()=>{
    const mi = {store:"xiaomi",id:1,version_code:"110"};
    const rows=read(page([
        release("a","2025-05-01",mi),release("a","2025-05-01",{...mi,id:2,version_code:"120"}),
        release("a",null),release("b",null),release("b","2025-04-01",{version:"2.0"}),
        release("a","2025-02-01",{version:"0.8"}),release("c","2025-01-01"),
    ],[hint],[article]));
    const all=group(rows,2,{kind:"confirmed"});
    assert.deepEqual(all.list.map(r=>r.quarter),["2025 Q2","2025 Q1","日期待确认"]);
    assert.equal(all.common,1);
    assert.equal(all.shown.length,6);
    const shared=group(rows,2,{kind:"confirmed",shared:true});
    assert.deepEqual(shared.list[0].columns.map(column=>column.length),[2,1]);
    assert.equal(shared.shown.length,3);
    for (const keyword of ["2025-05-01","2025/05/01"])
        assert.equal(group(rows,2,{kind:"confirmed",keyword}).shown.length,2);
    assert.equal(group(rows,2,{kind:"confirmed",keyword:"2025 q2"}).shown.length,3);
    assert.equal(group(rows,2,{kind:"confirmed",keyword:"120"}).shown.length,1);
    assert.equal(group(rows,2,{kind:"confirmed",store:"xiaomi",shared:true}).shown.length,0);
    assert.equal(group(rows,2,{kind:"confirmed",keyword:"1.0",shared:true}).shown.length,0);
    assert.equal(group(rows,2,{kind:"clue",shared:true}).shown.length,0);
    assert.equal(group(rows,2,{kind:"wechat",shared:true}).shown.length,0);
    assert.equal(group(rows,2,{kind:"wechat"}).shown[0].version,"");
    assert.throws(()=>group(rows,2,{kind:"wechat",store:"xiaomi"}));
});

test("历史摘录按核验状态分列，公众号不串到安卓，原句和链接只从指定资料导出",()=>{
    const raw = page([
        release("a","2025-02-01",{store:"xiaomi",id:9}),
        release("a","2025-02-01",{features:[{feature_key:key,evidence:"旧记录"}]}),
        release("b","2025-03-01",{url:"https://user:pass@example.org/"}),
    ],[{...hint,quotes:["Ａ","@待核"]}],[article]);
    assert.equal(read(raw,true).length,1);
    const rows = read(raw);
    const visible = group(rows,2,{kind:"confirmed"});
    assert.equal(visible.shown.length,2);
    assert.equal(group(rows,2,{kind:"archive"}).shown.length,1);
    assert.equal(group(rows,2,{kind:"clue",keyword:"待核"}).shown[0].evidence,"Ａ\n@待核");
    const text=exportData(visible,selected,key,"额度",csvCell,true);
    assert.match(text,/https:\/\/example.org\/path/);
    assert.match(text,/'=乙端/);
    assert.doesNotMatch(text,/待核|旧记录|申请方式|user|pass/);
    assert.doesNotMatch(exportData(visible,selected,key,"额度",csvCell,false),/https:/);
});

test("历史商店和缺版本号的发布按原件区分，不影响其他商店",()=>{
    const old=release("a","2025-03-31",{store:"appgallery",id:1});
    const fresh=release("a","2025-03-31",{version:null,id:2});
    const raw=page([old,fresh,{...fresh,id:3}]);
    const rows=read(raw);
    assert.equal(group(rows,2,{kind:"archive",store:"appgallery"}).shown.length,1);
    assert.equal(group(rows,2,{kind:"confirmed"}).shown.length,2);
    assert.deepEqual(read(raw,true),[]);
    assert.throws(()=>read(page([old,old])));
});

test("缺页、错位、错原件标识或重复发布记录拒绝混入",()=>{
    const raw=page([release("a","2025-01-01")]);
    for (const bad of [
        {...raw,version_total:7}, {...raw,feature_key:"another"}, {...raw,offset:1},
        page([raw.items[0],raw.items[0]]),page([raw.items[0]],[{...hint,version:"1.0"}]),
        page([release("a",null,{features:[{feature_key:"else",evidence:"无关"}]})]),
        page([release("a",null,{store:"xiaomi"})]),
        page([release("a",null,{store:"xiaomi",id:2}),release("a",null,{store:"xiaomi",id:2})]),
    ]) assert.throws(()=>read(bad));
    assert.throws(()=>records(raw,key,[selected[0],selected[0]]));
    assert.throws(()=>records(raw,key,[selected[0]]));
    assert.throws(()=>group(read(raw),2,{kind:"constructor"}));
});
