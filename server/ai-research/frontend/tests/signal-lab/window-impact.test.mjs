import test from "node:test";
import assert from "node:assert/strict";
import { cohorts, horizons } from "../../assets/signal-lab/engine/cohorts.js";
import { windowImpact } from "../../assets/signal-lab/engine/window-impact.js";
import { csvRows } from "../../assets/signal-lab/engine/csv.js";
import { cohortView, cohortCSV } from "../../assets/signal-lab/ui/cohorts.js";
import { impactCSV } from "../../assets/signal-lab/ui/window-impact.js";

function tape(count, interval = 1) {
  const days = Array.from({ length: count }, (_, i) => ({
    date: new Date(Date.UTC(2023, 11, 22 + i * 2)).toISOString().slice(0, 10),
    review: i % interval === 0, rejection: i % 3 ? "entry" : null,
    checks: Object.fromEntries(["entry", "regime", "confirm", "veto", "exit"].map((k) =>
      [k, { pass: k === "entry" ? !(i % 3) : ["regime", "confirm"].includes(k) }])),
    status: "normal", canBuy: true, tradedOpen: 100, values: { cash_div: 0 }, close: 100,
  }));
  return { days, request: { settings: { interval } } };
}
function score(values, n, horizon = 1) {
  const { days } = tape(values.length + horizon);
  const rows = values.map((move, i) => ({
    date: days[i].date, start: days[i+1].date, until: days[i+horizon].date,
    status: "mature", bucket: i < n ? "on" : "off", move,
  }));
  const report = { horizon, rows, overall: { on: { n }, off: { n: values.length - n } } };
  return { days, report };
}

test("从复核日的次日开始，窗口末日仍纳入。共用样本不变才合段", () => {
  const {days, report} = score([8, -4, 0, 2], 2, 5);
  const saved = structuredClone(report);
  const d = windowImpact(days, report);
  assert.deepEqual(report, saved);
  assert.equal(d.original, 1);
  assert.equal(d.covered, 8);
  assert.equal(d.peak, 4);
  assert.deepEqual(d.spans.map((p) => [p.on,p.off,p.days,p.after]), [
    [1,0,1,-5], [2,0,1,null], [2,1,1,null], [2,2,2,null], [1,2,1,null], [0,2,1,null], [0,1,1,2],
  ]);
  assert.equal(d.spans[0].from, days[1].date);
  assert.equal(d.spans[3].through, days[5].date);
  assert.equal(d.unavailable, 6);
  assert.equal(d.changed, 1);
  assert.deepEqual([d.min.after, d.max.after], [-5,2]);
  assert.deepEqual(d.samples.slice(d.min.first, d.min.next), [report.rows[0]]);
});

test("窗口总数、分组和涨幅都相同，复核日不同也不能并段，零不算变号", () => {
  const {days, report} = score([2,2,2,2], 2);
  const d = windowImpact(days, report);
  assert.equal(d.spans.length,4);
  assert.equal(d.flips,0);
  assert.equal(d.min.from,days[1].date);
  assert.equal(d.max.from,days[1].date);
  assert.ok(d.spans.every((s) => s.status === "equal"));
  const b = score([10,-10,0,0],2);
  const z = windowImpact(b.days,b.report);
  assert.equal(z.original,0);
  assert.deepEqual(z.spans.map((p) => p.status),["zero","zero","equal","equal"]);
  const tie = score([2,4,2,2],2);
  const m = windowImpact(tie.days,tie.report);
  assert.equal(m.spans[1].status,"zero");
  assert.equal(m.changed,0);
});

test("只在有两组可比时比较。正负半个最小单位按记录精度舍入", () => {
  for (const [value,expected] of [[0.000001,0.000001],[-0.000001,0]]) {
    const {days,report} = score([value,0,0,0],2);
    const d = windowImpact(days,report);
    assert.equal(d.original,expected);
    assert.equal(d.spans[0].after,0);
    assert.equal(d.spans[1].after,value);
  }
  const big = score([50000000000,0.000001,0,0],2);
  assert.equal(windowImpact(big.days,big.report).spans[0].after,0.000001);
  for (const [values,n] of [[[],0],[[1],1],[[1,-2],0],[[17,5],1]]) {
    const {days,report}=score(values,n);
    const r=windowImpact(days,report);
    assert.equal(r.min,null);
    assert.equal(r.max,null);
    assert.equal(r.unavailable,r.covered);
    assert.ok(r.spans.every((p)=>p.status==="missing" && p.after===null));
  }
});

test("跨年、停牌、缺交易数据、待定、不可买、现金分红和固定起点与直接逐日排除一致", () => {
  for (const h of horizons) for (const interval of [1,3,10]) {
    const result=tape(176,interval), {days}=result;
    for (const [i,day] of days.entries()) day.close=90+(13*i)%21;
    days[3].values.cash_div=1;
    days[8].canBuy=false;
    days[19].status="suspended";
    days[24].checks.regime.pass=null;
    days[25].close=null;
    days[26].status="unavailable";
    for (const phase of [0,1,Math.ceil(h/interval)]) {
      const sample=cohorts(result,{horizon:h,phase});
      const d=windowImpact(days,sample);
      const all=sample.rows.filter(r=>r.status==="mature");
      if (phase) assert.ok(d.peak<=1);
      let count=0;
      for (const {date} of days) {
        const rows=all.filter(r=>r.start<=date && date<=r.until);
        const span=d.spans.find(p=>p.from<=date && date<=p.through);
        if (!rows.length) { assert.equal(span,undefined); continue; }
        count++;
        assert.deepEqual(d.samples.slice(span.first,span.next),rows);
        const group=(key)=>all.filter(x=>!rows.includes(x) && x.bucket===key);
        const on=group("on"),off=group("off");
        const avg=(g)=>g.reduce((a,r)=>a+r.move,0)/g.length;
        assert.deepEqual([span.leftOn,span.leftOff],[on.length,off.length]);
        if (on.length && off.length) assert.ok(Math.abs(avg(on)-avg(off)-span.after)<0.00000051);
        else assert.equal(span.after,null);
      }
      assert.equal(count,d.covered);
    }
  }
});

test("拒绝移位、重复复核日、非原精度、缺失分组和无效日历", () => {
  const {days,report}=score([8,3,5,4],2);
  const change=(p)=>({...report,rows:[{...report.rows[0],...p},...report.rows.slice(1)]});
  for (const x of [{bucket:"other"},{date:days[1].date},{start:days[0].date},{until:days[2].date},
    {status:"unknown"},{move:0.0000001},{move:NaN},{move:null}]) {
    assert.throws(()=>windowImpact(days,change(x)));
  }
  assert.throws(()=>windowImpact(days.toReversed(),report));
  assert.throws(()=>windowImpact(days.slice(0,4),report));
  assert.throws(()=>windowImpact(days,{...report,horizon:2}));
  assert.throws(()=>windowImpact(days,{...report,overall:{on:{n:0},off:{n:4}}}));
});

test("筛选仅改变区间清单，点开导出当前排除的原行，盲复盘与过期选择不能导出", () => {
  const result=tape(13);
  Object.assign(result,{to:result.days.at(-1).date,code:"A1",
    stamp:{dataId:"d",runId:"r",ruleId:"code",simulated:true}});
  const s={view:"study",tab:"cohorts",cohort:{mode:"all",horizon:5,phase:0,year:"",filter:"off"},result,page:0};
  const before=cohortCSV(s,true);
  s.impact={filter:"all",selected:""};
  const csv=()=>csvRows(impactCSV(s),"排除样本");
  const [cols,...rows]=csv();
  assert.ok(rows.length>5 && rows.every(r=>r.length===cols.length));
  assert.match(cohortView(s),/排除后变号/);
  s.impact.filter="shared";
  const [, first, ...rest]=csv();
  assert.ok(rest.length<rows.length-1);
  s.impact.selected=first[cols.indexOf("区间首日")];
  assert.match(cohortView(s),/均值差由/);
  const [detail,...records]=csv();
  assert.ok(records.every(r=>r.length===detail.length && r[0]==="r"));
  assert.deepEqual(records.map(r=>r[detail.indexOf("分组")]),["触发","未触发"]);
  assert.equal(cohortCSV(s,true),before);
  s.blind=true;
  assert.throws(csv);
  s.blind=false;
  s.impact.filter="missing";
  assert.throws(csv);
  s.impact.selected="";
  for (const side of ["min", "max"]) {
    s.impact.edge=side;
    const [,row]=csv();
    const title=side==="min" ? "全部区间最低" : "全部区间最高";
    assert.equal(row[cols.indexOf("区间筛选")],title);
    assert.ok(cohortView(s).includes(title));
    assert.match(cohortView(s),/均值差由/);
  }
  s.tab="events";
  assert.throws(csv);
});

test("原页浮点差为零而精确半数进位，复核页及导出同时交代两种口径", () => {
  const result=tape(4);
  result.days[1].close=100.000002;
  result.days[2].close=100.000003;
  Object.assign(result,{to:result.days.at(-1).date,code:"A1",
    stamp:{dataId:"d",runId:"r",ruleId:"code",simulated:true}});
  const cohort={mode:"all",horizon:1,phase:0,year:"",filter:"all"};
  const s={view:"study",tab:"cohorts",cohort,result,page:0,impact:{filter:"all",selected:""}};
  const prior=cohortCSV(s,false);
  const r=cohorts(result,cohort);
  assert.equal(r.overall.diff,0);
  assert.equal(windowImpact(result.days,r).original,0.000001);
  assert.match(cohortView(s),/原页浮点差为 0，按原记录精确重算为 \+0\.000001/);
  for(const edge of ["", "max"]) {
    s.impact.edge=edge;
    const [cols,...rows]=csvRows(impactCSV(s),"窗口");
    assert.ok(rows.length);
    for(const row of rows) {
      assert.equal(row[cols.indexOf("原页浮点差(百分点)")],"0");
      assert.equal(row[cols.indexOf("排除前精确重算差(百分点)")],"0.000001");
    }
  }
  assert.equal(prior,cohortCSV(s,false));
});
