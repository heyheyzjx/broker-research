import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {compile, select, csv} = require("../assets/contract-changes.js");
const id = n => n.toString(16).padStart(32,"0");
function doc(n,links=[],update={}) {
    return {id:id(n),related:links.map(id),broker:"晴湾",legal:"晴湾证券股份有限公司",kind:"notice",
        title:"业务合同",published:"2024-02-29",effective:"",version:"",topics:[],evidence:"",
        verified:true,retained:false,...update};
}

test("原件相互关联后归组，同日同名不会合并，输入顺序不改变定位和原件次序", () => {
    const rows = [doc(1,[2,3],{published:"2024-03-02",title:"修订公告"}),
        doc(2,[1,3],{kind:"comparison",published:""}), doc(3,[1,2],{kind:"contract"}),
        doc(4),doc(5),doc(6,[],{retained:true}),doc(7,[],{verified:false})];
    const input = structuredClone(rows);
    const groups = select(compile(rows),{sort:"latest"});
    assert.deepEqual(groups,select(compile([...rows].reverse()),{sort:"latest"}));
    assert.deepEqual(groups.map(g=>g.docs.map(d=>d.id)),[[id(3),id(1),id(2)],[id(4)],[id(5)]]);
    assert.equal(groups[0].key,id(1));
    assert.equal(groups[0].first,"2024-02-29");
    assert.equal(groups[0].last,"2024-03-02");
    assert.equal(groups[0].hasTable,true);
    assert.deepEqual(rows,input);
    assert.throws(()=>compile([doc(1),doc(1)]));
    assert.throws(()=>compile([doc(1,[],{id:"broken"})]));
});

test("单向、传递、重复、自引、缺件和法人不明的引用不能凑成一次变更", () => {
    for (const rows of [
        [doc(1,[2]),doc(2)],
        [doc(1,[2]),doc(2,[1,3]),doc(3,[2])],
        [doc(1,[2,2]),doc(2,[1]),doc(3,[1,2])],
        [doc(1,[2,1]),doc(2,[1])],
        [doc(1,[2,9]),doc(2,[1])],
        [doc(1,[2]),doc(2,[1],{legal:"另一法人"})],
        [doc(1,[2]),doc(2,[1],{broker:"另一名称"})],
        [doc(1,[2],{legal:""}),doc(2,[1],{legal:""})],
        [doc(1,[2]),doc(2,[1],{retained:true})],
        [doc(1,[2]),doc(2,[1],{related:null})],
        [doc(1,[2]),doc(2,[1],{verified:false})]
    ]) {
        const groups = compile(rows);
        assert.ok(groups.length);
        assert.ok(groups.every(g=>g.unresolved && g.docs.length === 1));
        assert.deepEqual(groups.map(g=>g.key),rows.filter(d=>d.verified && !d.retained).map(d=>d.id));
    }
});

test("排序和筛选不补日期，多个日期保留各自依据，标题与版本按同一份原件匹配", () => {
    const groups = compile([
        doc(1,[2],{published:"2023-02-29",title:"公示文本",effective:"2024-03-31",evidence:"三月底启用"}),
        doc(2,[1],{version:"第二稿",published:"",effective:"2024-04-02",evidence:"二日执行",amendmentCount:1}),
        doc(3,[],{effective:"2024-06-01",evidence:"  "}),
        doc(4,[],{effective:"2024-04-31",evidence:"过期"}),
        doc(5,[],{kind:"contract",published:"2023-01-01",effective:"2023-01-15",evidence:"本月十五日执行",topics:["T+1"]}),
        doc(6,[],{published:"2024-04-30",effective:"2024-07-02",evidence:"七月二日启用"})
    ]);
    const ids = opts => select(groups,opts).map(g=>g.key);
    assert.deepEqual(ids({sort:"effective"}),[6,5,1,3,4].map(id));
    assert.deepEqual(ids({sort:"oldest"}),[5,3,4,6,1].map(id));
    assert.deepEqual(ids({scope:"notice"}),[6,3,4,1].map(id));
    assert.deepEqual(ids({scope:"table"}),[id(1)]);
    assert.deepEqual(ids({scope:"pending"}),[3,4].map(id));
    assert.deepEqual(ids({scope:"text",broker:"晴湾",query:"Ｔ+１"}),[id(5)]);
    assert.deepEqual(ids({scope:"dated"}),[6,5,1].map(id));
    assert.deepEqual(ids({query:"公示文本 第二稿"}),[]);
    assert.deepEqual(ids({query:"第二稿 晴湾"}),[id(1)]);
    assert.deepEqual(ids({broker:"其他券商"}),[]);
    assert.deepEqual(groups[0].applies,["2024-03-31","2024-04-02"]);
    assert.equal(groups[0].last,"");
});

test("每份原件独占一行，组内不传递生效日，全部原文交给统一编码器", () => {
    const groups = compile([doc(1,[2],{effective:"2024-12-01",evidence:"=依据",title:"＋标题"}),
        doc(2,[1],{kind:"contract",title:"@第二行"}), doc(3,[],{retained:true})]);
    const rows = csv(groups,(fields,lines)=>lines.map(line=>Object.fromEntries(fields.map((key,i)=>[key,line[i]]))));
    assert.equal(rows.length,2);
    assert.equal(rows[0].原件标题,"＋标题");
    assert.equal(rows[0].原文依据,"=依据");
    assert.equal(rows[0].生效或适用日,"2024-12-01");
    assert.equal(rows[1].原件标题,"@第二行");
    assert.equal(rows[1].生效或适用日,"");
    assert.equal(rows[1].组定位,"g-"+id(1));
    assert.equal(rows[1].原件定位,"d-"+id(2));
});

const {calendar, datesCSV} = require("../assets/contract-changes.js");
const {coverage} = require("../assets/contract-library.js");
test("按每份材料的日期依据统计，闰日与跨年窗口使用核对日，不借用同组材料的日期", () => {
    const dated = (number,date,opts={}) => doc(number,[],{effective:date,evidence:"原句 "+date,...opts});
    const input = [doc(1,[2,3]),doc(2,[1,3],{kind:"contract",effective:"2024-02-29",evidence:"合同自当日执行"}),
        doc(3,[1,2],{kind:"comparison"}),dated(4,"2024-03-30"),dated(5,"2024-03-29"),dated(6,"2024-03-01"),
        dated(7,"2024-02-28"),dated(8,"2024-02-30"),dated(9,"2024-04-01",{evidence:" "}),
        dated(10,"2024-03-31",{verified:false}),dated(11,"2024-08-01",{retained:true}),
        dated(12,"2024-04-02",{kind:"supplement"}),dated(13,"2024-04-03",{kind:"contract",evidence:""})];
    const groups = compile(input);
    const before = structuredClone(groups);
    const {rows,counts} = calendar(groups,"2024-03-29");
    assert.deepEqual(counts,{next:2,recent:3,earlier:1,unknown:3});
    assert.deepEqual(rows.map(r=>r.delta),[1,4,0,-28,-29,-30,null,null,null]);
    assert.deepEqual(rows.map(r=>r.doc.id),[4,12,5,6,2,7,1,8,9].map(id));
    assert.equal(rows.find(r=>r.doc.id===id(1)).applies,"");
    assert.equal(rows.find(r=>r.doc.id===id(2)).group.key,id(1));
    assert.deepEqual(calendar(compile(input.reverse()),"2024-03-29").rows,rows);
    assert.deepEqual(groups,before);
    assert.throws(()=>calendar(groups,"2023-02-29"));
    assert.throws(()=>calendar(groups,""));
    assert.deepEqual(calendar(compile([dated(1,"2024-12-31"),dated(2,"2025-01-02")]),"2025-01-01")
        .rows.map(r=>r.delta),[1,-1]);
});

test("日历搜索只匹配同一原件，导出保留当天零值和未披露的空值",()=>{
    const input = [doc(1,[2],{effective:"2025-01-27",evidence:"利率调整",title:"修订公告"}),
        doc(2,[1],{title:"旧版合同",evidence:"维持担保比例"}),
        doc(3,[],{broker:"海屿",legal:"海屿证券",kind:"comparison",effective:"2025-01-01",evidence:"对照表"})];
    const groups = compile(input);
    const run = opts => calendar(groups,"2025-01-27",opts).rows;
    assert.equal(run({query:"利率 旧版"}).length,0);
    assert.equal(run({query:"２０２５-０１-２７ 利率"})[0].doc.id,id(1));
    assert.equal(run({broker:"海屿",kind:"notice"}).length,0);
    assert.equal(run({broker:"海屿",kind:"comparison"}).length,1);
    const rows = datesCSV(run(),"2025-01-27",(_,lines)=>lines);
    assert.deepEqual(rows.map(row=>row.slice(2,4)),[["当天","0"],["之前","26"],["",""]]);
    assert.deepEqual(rows.map(row=>row.at(-1)),[1,3,2].map(n=>"d-"+id(n)));
});

test("按法人区分主合同、补充协议与旧存档，扫描件不计作可按条对比",()=>{
    const first={kind:"contract",state:"indexed",count:2};
    const extra={kind:"supplement",state:"indexed",count:1};
    const rows = [doc(1,[],first),doc(2,[],extra),doc(3,[],{...first,retained:true}),
        doc(4,[],{...extra,legal:"海屿证券"}),doc(5,[],{...first,state:"scan",legal:"东屿证券"})];
    assert.equal(coverage(rows),"可按条对比 2 家 4 份，其中主合同 1 家 2 份、补充协议 2 家 2 份，含同址旧存档 1 份");
});
