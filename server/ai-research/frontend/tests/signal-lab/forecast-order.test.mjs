import test from "node:test";
import assert from "node:assert/strict";
import { forecastOrder } from "../../assets/signal-lab/engine/forecast-order.js";
import { calibrate } from "../../assets/signal-lab/engine/analytics.js";
import { scoreHistory } from "../../assets/signal-lab/engine/forecast.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { orderCSV } from "../../assets/signal-lab/ui/forecast-order.js";
import { journalTable } from "../../assets/signal-lab/ui/journal.js";
import { Laboratory } from "../../assets/signal-lab/engine/research.js";
import { template } from "../../assets/signal-lab/engine/templates.js";
import { demonstration } from "../../assets/signal-lab/engine/demo.js";

function data(n = 0) {
  const all = Array.from({ length: n }, (_, i) => ({
    signal: "s" + i, exit: String(2021 + Math.floor(i / 3)) + "-06-04",
    observed: i % 2, gain: 0, rate: [40, 100, 70, 90, 0, 100][i % 6], base: 50,
  }));
  return { overall: { n }, all };
}
function sample(min = 8) {
  const d = demonstration(), code = d.instruments[0].code;
  const result = new Laboratory(d).run({ code, ...template("momentum") });
  const predict = { metric: "动量", bounds: "-3,0,3", min, asOf: result.to, bucketEdges: "40,60,80" };
  const calibration = calibrate(result, { ...predict, bounds: [-3,0,3], bucketEdges: [40,60,80] });
  return { result, info: { simulated: true }, predict, calibration, view: "review", tab: "forecast",
    forecastRank: { scope: "all", focus: "" }, page: 0, index: 0 };
}
function read(s) {
  const [head,...lines] = csvRows(orderCSV(s));
  assert.equal(new Set(head).size,head.length);
  return lines.map((row)=>{
    assert.equal(row.length,head.length);
    return Object.fromEntries(head.map((k,i)=>[k,row[i]]));
  });
}

test("同年、跨年、按年和全期用相同的两组当时估计，年份按平仓，配对数各自加权", () => {
  const h = data(7), saved = structuredClone(h);
  const all = forecastOrder(h);
  assert.deepEqual([all.wins,all.losses,all.total.pairs,all.within.pairs,all.across.pairs],[3,4,12,4,8]);
  assert.deepEqual(all.yearly.map((p)=>p.pairs),[2,2,0]);
  assert.equal(all.total.equal,0);
  assert.equal(all.total.baseEqual,12);
  assert.equal(all.total.baseline,50);
  assert.equal(all.within.auc,100);
  assert.equal(all.yearly[2].auc,null);
  assert.deepEqual(forecastOrder(h,"2023").rows,[]);
  assert.equal(forecastOrder(h,"within","s1").rows.length,2);
  assert.equal(forecastOrder(h,"across","s1").rows.length,2);
  assert.throws(()=>forecastOrder(h,"2022","s1"));
  assert.throws(()=>forecastOrder(h,"all","s0"));
  assert.throws(()=>forecastOrder(h,"not-a-year"));
  assert.deepEqual(saved,h);
});

test("一胜一平、真并列与显示时才相同的预测，逐对和汇总可往返", () => {
  const h = data(2);
  for (const [a,b,side,expected] of [[50.123455,50.123456,1,100],[0,0,0,50],[1,0,-1,0]]) {
    h.all[0].rate=a;
    h.all[1].rate=b;
    const x=forecastOrder(h,"all","s1");
    assert.equal(x.chosen.auc,expected);
    assert.equal(x.chosen.difference,expected-50);
    assert.equal(x.rows[0].order,side);
    assert.equal(x.rows[0].baseOrder,0);
  }
});

test("单边、缺少评分和观察截止前未平仓的记录不补零，口径校验不能取消", () => {
  for (const n of [0,1,4]) {
    const h=data(n);
    h.all.forEach((e)=>{e.observed=1;});
    h.all.push({observed:0,rate:10,base:20,gain:null},{observed:null,rate:100,base:0,gain:null});
    const x=forecastOrder(h);
    assert.equal(x.total.pairs,0);
    assert.deepEqual([x.chosen.auc,x.total.baseline,x.chosen.difference],[null,null,null]);
    assert.deepEqual(x.rows,[]);
    h.overall.n++;
    assert.throws(()=>forecastOrder(h));
  }
  const s=sample(500);
  assert.match(journalTable(s),/没有可组成的配对/);
  assert.doesNotMatch(journalTable(s),/data-act="rank-csv"/);
  assert.throws(()=>orderCSV(s));
});

test("动量含盈利和未盈利交易时，从 CSV 回验配对计数、半分并列和按行查看", () => {
  const s=sample(), h=scoreHistory(s.calibration);
  const out=read(s);
  assert.equal(h.overall.n,21);
  assert.equal(out.length,13);
  assert.equal(out[0]["范围配对数"],"104");
  assert.equal(Number(out[0]["范围分组AUC(%)"]),100*51.5/104);
  assert.equal(Number(out[0]["范围基线AUC(%)"]),100*32.5/104);
  for (const r of out) {
    const sig=r["盈利信号日"];
    s.forecastRank.focus=sig;
    const pairs=read(s);
    assert.equal(pairs.length,8);
    assert.ok(pairs.every((p)=>p["盈利信号日"]===sig));
    for (const m of ["分组","基线"]) {
      assert.equal(pairs.filter((p)=>p[m+"排序"]==="盈利较高").length,Number(r[m+"盈利较高"]));
      assert.equal(pairs.filter((p)=>p[m+"排序"]==="并列").length,Number(r[m+"并列"]));
    }
  }
  s.forecastRank={ scope:"within",focus:"" };
  assert.equal(read(s).reduce((n,r)=>n+Number(r["该笔配对数"]),0),31);
  s.forecastRank.scope="across";
  assert.equal(read(s).reduce((n,r)=>n+Number(r["该笔配对数"]),0),73);
  assert.equal(s.calibration.improvement,0.008585);
});

test("更改观察日或参数、错误观察结果、旧界面和盲复盘时不可见或不可导出", () => {
  const s=sample();
  assert.match(journalTable(s),/核对排序|盈利排序/);
  assert.doesNotMatch(journalTable({...s,blind:true}),/rank-toggle|rank-csv|rank-focus/);
  for (const delta of [{view:"study"},{blind:true},{tab:"trades"},{forecastRank:null},
    {predict:{...s.predict,min:1}},{predict:{...s.predict,asOf:s.result.from}}]) {
    assert.throws(()=>orderCSV({...s,...delta}));
  }
  s.calibration.events.find((r)=>r.loss!=null).loss=1.5;
  assert.throws(()=>orderCSV(s));
});

test("按参与交易计数，全年够用也要识别单年只有一对；跨年排除同年才有对照的交易",()=>{
  const s=sample();
  assert.equal(s.calibration.scored,21);
  s.forecastRank.scope="2022";
  assert.match(journalTable(s),/参与配对的交易不足 20 笔/);
  const [d]=read(s);
  assert.deepEqual([d["参与盈利笔数"],d["参与未盈利笔数"],d["范围配对数"]],["1","1","1"]);
  s.forecastRank.scope="2025";
  assert.match(journalTable(s),/没有可组成的配对/);
  assert.throws(()=>orderCSV(s));
  const h=data(4);
  h.all[3].observed=0;
  assert.deepEqual(forecastOrder(h,"across").participating,{wins:1,losses:1});
  assert.deepEqual(forecastOrder(h,"within").participating,{wins:1,losses:2});
});

test("与逐对计数交叉核算每种范围的不同交易数、排序得分与差值",()=>{
  for (let n=2;n<42;n++) {
    const h=data(n);
    const a=forecastOrder(h);
    const wins=h.all.filter(x=>x.observed), others=h.all.filter(x=>!x.observed);
    const all=wins.flatMap(w=>others.map(l=>[w,l]));
    for(const k of ["all","within","across",...a.yearly.map(r=>r.year)]) {
      const pairs=all.filter(([w,l])=>{
        const y=w.exit.slice(0,4),z=l.exit.slice(0,4);
        return k==="all" || (k==="within" && y===z) || (k==="across" && y!==z) || (y===k && z===k);
      });
      const r=forecastOrder(h,k);
      assert.equal(r.participating.wins,new Set(pairs.map(([w])=>w)).size);
      assert.equal(r.participating.losses,new Set(pairs.map(([,l])=>l)).size);
      assert.equal(r.chosen.pairs,pairs.length);
      const points=field=>pairs.reduce((v,[w,l])=>v+Math.sign(w[field]-l[field])+1,0);
      const avg=n=>pairs.length ? 50*n/pairs.length:null;
      assert.equal(r.chosen.auc,avg(points("rate")));
      assert.equal(r.chosen.baseline,avg(points("base")));
      assert.equal(r.chosen.difference,avg(points("rate")-points("base")));
    }
  }
});
