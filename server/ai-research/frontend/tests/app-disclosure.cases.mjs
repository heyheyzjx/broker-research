import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const { records, group, stamp, exportData, around, exportAround } = req("../assets/app-disclosure-history.js");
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

test("按北京时间跨季、分别选前后最近一日，与季度和检索不互相改写",()=>{
    const rows=read(page([
        release("a","2026-03-31T15:59:59Z"), release("b","2026-03-31T16:00:00Z"),
        release("b","2026-03-30",{version:"0.9"}), release("b","2026-01-01",{version:"0.8"}),
        release("b","2026-04-03",{version:"1.2"}), release("a","2026-04-30",{version:"1.5"}),
        release("a","2026-05-01",{version:"1.6"}),
    ]));
    const anchor=rows.find(x=>x.column===0 && x.version==="1.0");
    const before=structuredClone(rows);
    const opt={kind:"confirmed",keyword:"2026-03-31"};
    const original=exportData(group(rows,2,opt),selected,key,"额度",csvCell,false);
    const r=around(rows,2,anchor,30);
    assert.deepEqual(r.list.map(x=>x.gaps),[[0,null],[null,1],[30,1]]);
    assert.deepEqual(r.shown.map(x=>x.version),["1.0","0.9","1.5","1.0"]);
    assert.deepEqual(r.list.map(x=>x.active),[1,1,2]);
    assert.deepEqual(around(rows,2,anchor,7).list[2].gaps,[null,1]);
    assert.deepEqual(rows,before);
    assert.equal(exportData(group(rows,2,opt),selected,key,"额度",csvCell,false),original);
});
test("参照版置顶，其他同日版本与前后并列构建全留，其他商店、未核旧摘录和线索不入选",()=>{
    const build=(id,date="2024-02-29",who="b")=>release(who,date,{id,store:"xiaomi",version_code:String(400+id)});
    const rows=read(page([
        build(1),build(2),build(3),build(4,"2024-02-28","a"),build(5,"2024-02-28","a"),
        build(6,"2024-03-01","a"),build(7,"2024-03-01","a"),
        build(8,null),build(9,"2024-02-30"),release("a","2024-02-29"),
        release("a",null,{version:"0.4"}),release("a","2024-02-29",{id:10,store:"appgallery"}),
        {...build(11,"2024-02-29","a"),features:[{feature_key:key,evidence:"旧提取"}]},
    ],[{...hint,id:12,store:"xiaomi",published_at:"2024-02-29"}],[article]));
    const ref=rows.find(r=>r.build==="403");
    const before=structuredClone(rows);
    const result=around(rows,2,ref,90);
    assert.deepEqual(result.shown.map(x=>x.build),["403","401","402","404","405","406","407"]);
    assert.deepEqual(result.missing,[0,2]);
    assert.deepEqual(rows,before);
    for (const row of rows.filter(r=>!r.quarter.includes(" Q") || r.kind!=="confirmed"))
        assert.throws(()=>around(rows,2,row,7));
    for (const bad of [0,1,6,8,NaN,Infinity,"90",366]) assert.throws(()=>around(rows,2,ref,bad));
    assert.throws(()=>around(rows,2,{...ref},7));
    assert.throws(()=>around(rows,1,ref,30));
    assert.throws(()=>around(rows,5,ref,30));
});
test("可独立核对 CSV 的列顺序、参照记录、空位和待核数，公式加保护，预览不带地址",()=>{
    const rows=read(page([
        release("b","2025-01-01",{version:"=x", features:[
            {feature_key:key,text_verified:true,evidence:"- 新增额度查询",feature:"查询"},
        ]}),release("a","2024-12-31",{version:"@foo"}),
        release("a","2024-12-30",{version:"unused"}),release("b","2025-02-29",{version:"invalid"}),
    ]));
    const out=around(rows,2,rows[0],365);
    const csv=exportAround(out,selected,key,"额度",csvCell,false);
    const lines=csv.trimEnd().split("\r\n");
    assert.equal(lines.length,7);
    assert.ok(csv.startsWith("\uFEFF"));
    assert.doesNotMatch(csv,/invalid|unused|example\.org/);
    const cells=lines.slice(1).map(s=>s.slice(1,-1).split('","'));
    for (const [i,c] of cells.entries()) {
        assert.equal(c.length,25);
        assert.equal(c[4],"'=乙端");
        assert.equal(c[7],"'=x");
        assert.equal(c[11],String(i%2+1));
        assert.equal(c[24],String(i%2));
    }
    assert.deepEqual(cells.map(c=>c[16]),["","0","1","","",""]);
    assert.deepEqual(cells.map(c=>c[20]),["","是","否","","",""]);
    assert.equal(cells[2][18],"'@foo");
    assert.equal(cells[1][22],"'- 新增额度查询");
    assert.equal(rows[0].evidence,"- 新增额度查询");
    assert.equal(exportAround(out,selected,key,"额度",csvCell,true).match(/example\.org/g).length,2);
});
test("同一款应用有邻版不计成第二款，闰年跨年 365 天也要检查边界",()=>{
    const apps=selected.concat([{app_key:"c"},{app_key:"d"}]);
    const rows=records(page([
        release("d","2024-03-01"),release("a","2023-03-01"),release("d","2023-03-02",{version:"0.5"}),
        release("b","2025-03-02"),release("c",null),
    ]),key,apps);
    const r=around(rows,4,rows[1],365);
    assert.deepEqual(r.list.map(s=>s.active),[1,1,0]);
    assert.deepEqual(r.shown.map(x=>x.column),[3,3]);
    assert.deepEqual(r.missing,[0,0,1,0]);
    assert.deepEqual(r.list[1].gaps,[null,null,null,365]);
});
