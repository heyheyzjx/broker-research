/* 指标总览只在首次获准进入时初始化，切换视图复用图表和表单。 */
window.createSignalOverview = function ($, esc) {
/* ── 恐贪指数 + 温度 ── */
let fgChart = null, tempChart = null;
async function loadCurrent() {
    try {
        const r = await fetch("/api/market/sentiment/current");
        if (!r.ok) throw new Error((await r.json()).detail || r.status);
        const d = await r.json();
        $("error-slot").innerHTML = "";

        const fg = d.fear_greed;
        if (!fgChart) fgChart = Charts.gauge($("fg-gauge"), fg, "恐贪指数");
        else fgChart.setOption({ series: [{ data: [{ value: fg == null ? 0 : fg, name: "恐贪指数" }] }] });

        const lv = $("fg-level");
        lv.textContent = d.fg_level || "--";
        lv.style.color = Charts.fgColor(fg);
        $("fg-date").textContent = "数据日期 " + (d.date || "-") + " · 每交易日 16:40 更新";

        const cmp = d.compare || {};
        $("fg-compare").innerHTML = Object.entries(cmp).map(([k, v]) =>
            `<div class="compare-item">${esc(k)}<b style="color:${Charts.fgColor(v)}">${v == null ? "--" : Math.round(v)}</b></div>`
        ).join("");

        const tp = d.market_temperature;
        if (!tempChart) tempChart = Charts.gauge($("temp-gauge"), tp, "市场温度");
        else tempChart.setOption({ series: [{ data: [{ value: tp == null ? 0 : tp, name: "市场温度" }] }] });
    } catch (e) {
        $("error-slot").innerHTML = `<div class="error-box">市场情绪数据加载失败：${esc(e.message)}。
            首次部署请先在服务器触发回补：<code>curl "http://localhost:8000/market/trigger-backfill"</code></div>`;
    }
}

/* ── 全市场位置（估值 · 股债性价比 · 技术位置） ── */
let valChart = null;
async function loadValuation() {
    const noData = `暂无全市场位置数据，请先触发 <code>curl "http://localhost:8000/market/trigger-valuation-backfill"</code>`;
    try {
        const r = await fetch("/api/market/valuation/current");
        if (!r.ok) {
            if (r.status === 404) {
                $("val-stats").innerHTML = `<div class="bt-empty">${noData}</div>`;
                if (!valChart) $("val-chart").innerHTML = "";
            }
            return;
        }
        const d = await r.json();
        const f2 = v => v == null ? "--" : Number(v).toFixed(2);
        const stat = (label, pct, sub, color) => `<div class="bt-stat">
            <div class="l">${label}</div>
            <div class="v" style="color:${color}">${pct == null ? "--" : Math.round(pct)}</div>
            <div class="l" style="margin-top:4px">${sub}</div>
        </div>`;
        $("val-stats").innerHTML = [
            stat("位置分", d.position_score, "越高越贵 · 越热", Charts.fgColor(d.position_score)),
            stat("沪深300 PE 分位", d.hs300_pe_pct, "PE " + f2(d.hs300_pe), Charts.fgColor(d.hs300_pe_pct)),
            stat("沪深300 PB 分位", d.hs300_pb_pct, "PB " + f2(d.hs300_pb), Charts.fgColor(d.hs300_pb_pct)),
            /* ERP 越高越便宜：配色取反（分位高 → 绿） */
            stat("股债性价比 ERP 分位", d.erp_pct, "ERP " + f2(d.erp), Charts.fgColor(d.erp_pct == null ? null : 100 - d.erp_pct)),
            stat("250 日位置", d.pos_250, "近250日高低区间", Charts.fgColor(d.pos_250)),
            stat("中证500 PE 分位", d.zz500_pe_pct, "PE " + f2(d.zz500_pe), Charts.fgColor(d.zz500_pe_pct)),
        ].join("");
    } catch (e) { /* 数据未回补时静默 */ }

    try {
        const r = await fetch("/api/market/valuation/history?days=750");
        if (!r.ok) {
            if (r.status === 404 && !valChart) $("val-chart").innerHTML = `<div class="bt-empty">${noData}</div>`;
            return;
        }
        const d = await r.json();
        if (!d.items || !d.items.length) return;
        const dates = d.items.map(x => x.date);
        if (!valChart) {
            $("val-chart").innerHTML = "";
            valChart = echarts.init($("val-chart"), null, { renderer: "canvas" });
        }
        valChart.setOption({
            grid: { left: 30, right: 10, top: 36, bottom: 28 },
            legend: { data: ["位置分", "PE 分位", "ERP 分位(反向)"], textStyle: { color: Charts.C.axis, fontSize: 11 }, top: 4 },
            tooltip: { trigger: "axis", textStyle: { fontSize: 12 } },
            xAxis: { type: "category", data: dates, axisLabel: { color: Charts.C.axis, fontSize: 10 } },
            yAxis: { type: "value", min: 0, max: 100, splitLine: { lineStyle: { color: Charts.C.split } }, axisLabel: { color: Charts.C.axis, fontSize: 10 } },
            series: [
                {
                    name: "位置分", type: "line", data: d.items.map(x => x.position_score),
                    showSymbol: false, lineStyle: { width: 2, color: Charts.C.accent }, itemStyle: { color: Charts.C.accent },
                    markLine: {
                        symbol: "none", label: { color: Charts.C.axis, fontSize: 10 },
                        lineStyle: { type: "dashed", color: Charts.C.markLine },
                        data: [{ yAxis: 20, label: { formatter: "20 低位" } }, { yAxis: 80, label: { formatter: "80 高位" } }]
                    }
                },
                {
                    name: "PE 分位", type: "line", data: d.items.map(x => x.hs300_pe_pct),
                    showSymbol: false, lineStyle: { width: 1.2, color: Charts.C.gold }, itemStyle: { color: Charts.C.gold }
                },
                {
                    name: "ERP 分位(反向)", type: "line", data: d.items.map(x => x.erp_pct == null ? null : 100 - x.erp_pct),
                    showSymbol: false, lineStyle: { width: 1.2, color: Charts.C.bear, type: "dashed" }, itemStyle: { color: Charts.C.bear }
                }
            ]
        }, true);
        valChart.resize();
    } catch (e) { /* 静默 */ }
}
window.addEventListener("resize", () => valChart && valChart.resize());

/* ── 指标卡片区（注册表驱动） ── */
const FREQ_LABEL = { d: "日", w: "周", m: "月" };
let registryItems = [];            /* /api/signals/indicators 的 items 缓存 */
const registryByKey = {};          /* key → item */
const cardCharts = {};             /* key → 卡片 spark echarts 实例 */
const cardFreq = {};               /* key → 当前 freq（d/w/m） */
const cardCode = {};               /* key → need_code 指标当前选中的行业代码 */
let industryTargets = [];          /* 行业标的（来自 backtest/options，code 为数字者） */

function disposeCardCharts() {
    Object.values(cardCharts).forEach(c => c && c.dispose());
    Object.keys(cardCharts).forEach(k => delete cardCharts[k]);
}

function drawCardSpark(key, points) {
    const dom = $("spark-" + key);
    if (!dom) return;
    if (cardCharts[key]) { cardCharts[key].dispose(); delete cardCharts[key]; }
    dom.innerHTML = "";
    if (!points || points.length < 2) {
        dom.innerHTML = `<div class="bt-empty" style="padding:10px 0">暂无历史数据</div>`;
        return;
    }
    cardCharts[key] = Charts.spark(dom, points, Charts.C.accent);
}

async function fetchIndHistory(key, freq, code) {
    const qs = new URLSearchParams({ freq: freq || "d", days: 365, code: code || "" });
    const r = await fetch(`/api/signals/indicators/${encodeURIComponent(key)}/history?` + qs.toString());
    if (!r.ok) throw new Error("HTTP " + r.status);
    const d = await r.json();
    return (d.items || []).map(x => [x.date, x.value]);
}

async function loadSignals() {
    const host = $("ind-sections");
    /* 骨架屏 */
    host.innerHTML = `<section class="section">
        <div class="section-head"><h2>指标卡片</h2><span class="sec-note">加载中…</span></div>
        <div class="ind-grid">${Array.from({ length: 8 }, () =>
            `<div class="skeleton" style="height:150px"></div>`).join("")}
        </div>
    </section>`;
    let d;
    try {
        const r = await fetch("/api/signals/indicators");
        if (!r.ok) throw new Error((await r.json()).detail || ("API 返回 " + r.status));
        d = await r.json();
    } catch (e) {
        host.innerHTML = `<section class="section">
            <div class="section-head"><h2>指标卡片</h2></div>
            <div class="error-box">指标注册表加载失败：${esc(e.message)}。该接口由 signals 后端提供，若尚未上线请稍后再试。</div>
        </section>`;
        return;
    }
    registryItems = d.items || [];
    registryItems.forEach(it => { registryByKey[it.key] = it; });
    $("ind-coverage").textContent = "可用指标 " + registryItems.length + " 项" +
        (d.unavailable?.length ? " ｜ 待核对：" + d.unavailable.join("、") : "");

    /* 分组：按接口给出的 groups 顺序，未列名的组追加在后 */
    const groups = Array.isArray(d.groups) && d.groups.length
        ? [...d.groups]
        : [...new Set(registryItems.map(it => it.group))];
    registryItems.forEach(it => { if (!groups.includes(it.group)) groups.push(it.group); });

    disposeCardCharts();
    host.innerHTML = "";
    groups.forEach(g => {
        const list = registryItems.filter(it => it.group === g);
        if (!list.length) return;
        const sec = document.createElement("section");
        sec.className = "section";
        sec.innerHTML = `<div class="section-head"><h2>${esc(g)}</h2><span class="sec-note">${list.length} 个指标</span></div>
            <div class="ind-grid">${list.map(cardHtml).join("")}</div>`;
        host.appendChild(sec);
    });
    if (!host.children.length) {
        host.innerHTML = `<section class="section"><div class="bt-empty">注册表暂无指标</div></section>`;
        return;
    }
    /* 初始 spark（注册表自带日频序列） */
    registryItems.forEach(it => {
        cardFreq[it.key] = "d";
        drawCardSpark(it.key, it.spark);
    });
}

function cardHtml(it) {
    const val = it.value == null ? "--" : it.value;
    const pctl = it.percentile == null ? null : Math.max(0, Math.min(100, it.percentile));
    const needCode = !!it.need_code && industryTargets.length;
    if (needCode && !cardCode[it.key]) cardCode[it.key] = industryTargets[0].code;
    return `<div class="ind-card hover-lift" data-key="${esc(it.key)}">
        <div class="ind-top">
            <span class="ind-name">${esc(it.name)}</span>
            ${needCode ? `<select class="bt-sel ind-code" data-key="${esc(it.key)}">${industryTargets.map(t =>
                `<option value="${esc(t.code)}"${t.code === cardCode[it.key] ? " selected" : ""}>${esc(t.name)}</option>`).join("")}</select>` : ""}
            <span class="ind-freq seg" data-key="${esc(it.key)}">
                <button data-f="d" class="active" type="button">日</button><button data-f="w" type="button">周</button><button data-f="m" type="button">月</button>
            </span>
        </div>
        <div class="ind-value">
            <span class="v num">${val}</span><span class="u">${esc(it.unit || "")}</span>
            <span class="d">${esc(it.date || "")}</span>
        </div>
        <div class="ind-spark" id="spark-${esc(it.key)}"></div>
        <div class="ind-pctl">
            <div class="pctl-track" title="分位 ${pctl == null ? "--" : Math.round(pctl) + "%"}">
                ${pctl == null ? "" : `<div class="pctl-dot" style="left:${pctl}%"></div>`}
            </div>
            <span class="ind-pctl-num">分位 ${pctl == null ? "--" : Math.round(pctl) + "%"}</span>
        </div>
        <div class="ind-desc">${esc(it.desc || "")}</div>
    </div>`;
}

/* 卡片区事件委托：开抽屉 / 切 freq / 切行业 */
$("ind-sections").addEventListener("click", e => {
    const freqBtn = e.target.closest(".ind-freq button");
    if (freqBtn) {
        const key = freqBtn.closest(".ind-freq").dataset.key;
        const f = freqBtn.dataset.f;
        freqBtn.parentElement.querySelectorAll("button").forEach(x => x.classList.toggle("active", x === freqBtn));
        cardFreq[key] = f;
        fetchIndHistory(key, f, cardCode[key])
            .then(points => drawCardSpark(key, points))
            .catch(() => App.toast("历史数据加载失败：" + ((registryByKey[key] || {}).name || key)));
        return;
    }
    if (e.target.closest("select")) return; /* 行业下拉的 change 另处理，点击不开抽屉 */
    const card = e.target.closest(".ind-card");
    if (card) openIndDrawer(card.dataset.key);
});
$("ind-sections").addEventListener("change", e => {
    const sel = e.target.closest(".ind-code");
    if (!sel) return;
    const key = sel.dataset.key;
    cardCode[key] = sel.value;
    fetchIndHistory(key, cardFreq[key] || "d", sel.value)
        .then(points => drawCardSpark(key, points))
        .catch(() => App.toast("历史数据加载失败"));
});

/* ── 指标详情抽屉 ── */
let drawerChart = null;
function openIndDrawer(key) {
    const it = registryByKey[key];
    if (!it) return;
    $("drawer-title").textContent = it.name;
    const freq = cardFreq[key] || "d";
    const pctl = it.percentile == null ? "--" : Math.round(it.percentile) + "%";
    $("drawer-body").innerHTML = `
        <div class="d-sec"><h4>当前读数（${FREQ_LABEL[freq]}线视图）</h4>
            <p><span class="num" style="font-size:24px;font-weight:700">${it.value == null ? "--" : it.value}</span>
            <span style="color:var(--text-dim);font-size:12px;margin-left:8px">${esc(it.unit || "")} · 分位 ${pctl} · ${esc(it.date || "")}</span></p>
        </div>
        <div class="d-sec"><h4>趋势（近 365 天 · ${FREQ_LABEL[freq]}频）</h4>
            <div class="d-chart" id="d-chart"></div>
            <div class="d-meta">${esc(it.direction || "")}${it.range ? " · 量程 " + it.range[0] + " ~ " + it.range[1] : ""}</div>
        </div>
        <div class="d-sec"><h4>释义</h4><p>${esc(it.desc || "暂无")}</p></div>
        <div class="d-sec"><h4>用法</h4><p>${esc(it.usage || "暂无")}</p></div>
        <button class="btn-primary" id="d-goto-bt" type="button">用该指标回测 →</button>`;
    $("backdrop").classList.add("show");
    $("drawer").classList.add("show");
    $("d-goto-bt").addEventListener("click", () => prefillBacktest(key));

    fetchIndHistory(key, freq, cardCode[key])
        .then(points => {
            const dom = $("d-chart");
            if (!dom || !points.length) { if (dom) dom.innerHTML = `<div class="bt-empty">暂无历史数据</div>`; return; }
            if (drawerChart) { drawerChart.dispose(); drawerChart = null; }
            drawerChart = echarts.init(dom, null, { renderer: "canvas" });
            const opt = {
                grid: { left: 36, right: 12, top: 16, bottom: 26 },
                tooltip: { trigger: "axis", textStyle: { fontSize: 12 } },
                xAxis: { type: "category", data: points.map(p => p[0]), axisLabel: { color: Charts.C.axis, fontSize: 10 } },
                yAxis: { type: "value", scale: true, splitLine: { lineStyle: { color: Charts.C.split } }, axisLabel: { color: Charts.C.axis, fontSize: 10 } },
                series: [{
                    name: it.name, type: "line", data: points.map(p => p[1]), showSymbol: false,
                    lineStyle: { width: 1.6, color: Charts.C.accent }, itemStyle: { color: Charts.C.accent },
                    areaStyle: { color: Charts.C.accent, opacity: 0.06 }
                }]
            };
            /* 有量程时画 20%/80% 分位参考带线 */
            if (Array.isArray(it.range) && it.range.length === 2 && it.range[1] > it.range[0]) {
                const lo = it.range[0], span = it.range[1] - it.range[0];
                opt.series[0].markLine = {
                    silent: true, symbol: "none",
                    label: { color: Charts.C.axis, fontSize: 10 },
                    lineStyle: { type: "dashed", color: Charts.C.markLine },
                    data: [
                        { yAxis: lo + span * 0.2, label: { formatter: "20% 低位" } },
                        { yAxis: lo + span * 0.8, label: { formatter: "80% 高位" } }
                    ]
                };
            }
            drawerChart.setOption(opt);
            drawerChart.resize();
        })
        .catch(() => {
            const dom = $("d-chart");
            if (dom) dom.innerHTML = `<div class="bt-empty">历史数据加载失败</div>`;
        });
}
function closeDrawer() {
    $("backdrop").classList.remove("show");
    $("drawer").classList.remove("show");
}
$("backdrop").addEventListener("click", closeDrawer);
$("drawer-close").addEventListener("click", closeDrawer);
document.addEventListener("keydown", e => { if (e.key === "Escape") closeDrawer(); });
window.addEventListener("resize", () => drawerChart && drawerChart.resize());

/* ── 组合回测构造器 ── */
const OPS = [["le", "≤"], ["ge", "≥"], ["gt", ">"], ["lt", "<"]];
let btIndicators = [];      /* /api/signals/backtest/options 的 indicators */
let cbMode = "threshold";
let cbLogic = "and";
let cbHold = 20;
let cbChart = null;

async function loadBtOptions() {
    try {
        const r = await fetch("/api/signals/backtest/options");
        if (!r.ok) throw new Error((await r.json()).detail || ("API 返回 " + r.status));
        const d = await r.json();
        btIndicators = d.indicators || [];
        const targets = d.targets || [];
        industryTargets = targets.filter(t => /^\d/.test(t.code || ""));
        $("cb-target").innerHTML = targets.map(t =>
            `<option value="${esc(t.code)}">${esc(t.name)}</option>`).join("") || `<option value="hs300">沪深300</option>`;
        if (!btIndicators.length) throw new Error("无可回测指标");
        /* 默认两行条件，便于理解用法 */
        addCondRow($("cond-list"));
        addCondRow($("cond-list"));
        addCondRow($("buy-cond-list"));
        addCondRow($("sell-cond-list"), { op: "ge", threshold: 60 });
    } catch (e) {
        $("cb-target").innerHTML = `<option value="hs300">沪深300</option>`;
        $("cb-pane-threshold").innerHTML = `<div class="bt-empty">回测选项加载失败：${esc(e.message)}。接口就绪后可刷新重试。</div>`;
        $("cb-pane-dual").innerHTML = "";
        $("cb-run").disabled = true;
    }
}

function addCondRow(listEl, prefill) {
    const row = document.createElement("div");
    row.className = "bt-cond-row";
    const p = prefill || {};
    row.innerHTML = `<span class="cond-no">条件</span>
        <select class="bt-sel cond-ind">${btIndicators.map(i =>
            `<option value="${esc(i.key)}"${i.key === p.indicator ? " selected" : ""}>${esc(i.name)}</option>`).join("")}</select>
        <select class="bt-sel cond-code" style="display:none"></select>
        <select class="bt-sel cond-op">${OPS.map(([v, t]) =>
            `<option value="${v}"${v === (p.op || "le") ? " selected" : ""}>${t}</option>`).join("")}</select>
        <input class="bt-input cond-th" type="number" step="1" value="${p.threshold != null ? p.threshold : 20}">
        <button class="bt-del" type="button" title="删除条件">✕</button>`;
    listEl.appendChild(row);
    row.querySelector(".bt-del").addEventListener("click", () => row.remove());
    const indSel = row.querySelector(".cond-ind");
    const syncCode = () => {
        const reg = registryByKey[indSel.value];
        const codeSel = row.querySelector(".cond-code");
        if (reg && reg.need_code && industryTargets.length) {
            codeSel.style.display = "";
            codeSel.innerHTML = industryTargets.map(t =>
                `<option value="${esc(t.code)}">${esc(t.name)}</option>`).join("");
        } else {
            codeSel.style.display = "none";
            codeSel.innerHTML = "";
        }
    };
    indSel.addEventListener("change", syncCode);
    syncCode();
    return row;
}

function collectConds(listEl) {
    return [...listEl.querySelectorAll(".bt-cond-row")].map(row => {
        const codeSel = row.querySelector(".cond-code");
        return {
            indicator: row.querySelector(".cond-ind").value,
            code: codeSel.style.display === "none" ? null : (codeSel.value || null),
            op: row.querySelector(".cond-op").value,
            threshold: Number(row.querySelector(".cond-th").value || 0)
        };
    });
}

/* 抽屉「用该指标回测」：滚动到构造器并预填一行条件 */
function prefillBacktest(key) {
    closeDrawer();
    if (!btIndicators.length) { App.toast("回测选项尚未就绪"); return; }
    const listEl = cbMode === "dual" ? $("buy-cond-list") : $("cond-list");
    addCondRow(listEl, { indicator: key, op: "le", threshold: 20 });
    $("combo-section").scrollIntoView({ behavior: "smooth", block: "start" });
    App.toast("已预填条件：" + ((registryByKey[key] || {}).name || key));
}

$("cb-add-cond").addEventListener("click", () => addCondRow($("cond-list")));
$("cb-add-buy").addEventListener("click", () => addCondRow($("buy-cond-list")));
$("cb-add-sell").addEventListener("click", () => addCondRow($("sell-cond-list")));
$("cb-mode").addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    document.querySelectorAll("#cb-mode button").forEach(x => x.classList.toggle("active", x === b));
    cbMode = b.dataset.mode;
    $("cb-pane-threshold").style.display = cbMode === "threshold" ? "" : "none";
    $("cb-pane-dual").style.display = cbMode === "dual" ? "" : "none";
    const showHold = cbMode === "threshold";
    $("cb-hold").style.display = showHold ? "" : "none";
    $("cb-hold-label").style.display = showHold ? "" : "none";
    if (cbChart) setTimeout(() => cbChart.resize(), 0);
});
$("cb-logic").addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    document.querySelectorAll("#cb-logic button").forEach(x => x.classList.toggle("active", x === b));
    cbLogic = b.dataset.logic;
});
$("cb-hold").addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    cbHold = +b.dataset.hold;
    document.querySelectorAll("#cb-hold button").forEach(x => x.classList.toggle("active", x === b));
});
$("cb-run").addEventListener("click", runCombo);

const fmtPct = v => v == null ? "--" : (v > 0 ? "+" : "") + Number(v).toFixed(2) + "%";
const signCls = v => v == null ? "" : (v > 0 ? "pos" : v < 0 ? "neg" : "");

async function runCombo() {
    const body = {
        mode: cbMode,
        execution: $("cb-execution").value,
        logic: cbLogic,
        target: $("cb-target").value || "hs300",
        since: "2020-01-01"
    };
    let conds = [];
    if (cbMode === "threshold") {
        conds = collectConds($("cond-list"));
        if (!conds.length) { App.toast("请至少添加一个条件"); return; }
        body.conditions = conds;
        body.hold = cbHold;
    } else {
        const buy = collectConds($("buy-cond-list"));
        const sell = collectConds($("sell-cond-list"));
        if (!buy.length || !sell.length) { App.toast("买入/卖出条件组各需至少一个条件"); return; }
        body.buy = buy;
        body.sell = sell;
    }
    const btn = $("cb-run");
    btn.disabled = true; btn.textContent = "回测中…";
    $("cb-save").disabled = true;
    $("cb-result").style.display = "";
    try {
        const r = await fetch("/api/signals/backtest/combo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
        });
        if (!r.ok) throw new Error((await r.json()).detail || ("API 返回 " + r.status));
        const d = await r.json();
        if (d.mode === "threshold") renderComboThreshold(d, conds);
        else renderComboDual(d);
        const record = {generated_at: new Date().toISOString(), parameters: body, result: d};
        $("cb-save").disabled = false;
        $("cb-save").onclick = () => {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], {type: "application/json"}));
            link.download = "组合回测-" + record.generated_at.slice(0,10) + ".json";
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        };
    } catch (e) {
        $("cb-meta").innerHTML = "";
        $("cb-stats").innerHTML = "";
        $("cb-chart").innerHTML = `<div class="bt-empty">回测失败：${esc(e.message)}</div>`;
        $("cb-excess").innerHTML = "";
        $("cb-table-wrap").innerHTML = "";
    } finally {
        btn.disabled = false; btn.textContent = "运行回测";
    }
}

/* 结果明示行：回测区间 + 条件描述 + 标的 */
function renderComboMeta(d) {
    const parts = [];
    if (d.effective_range && d.effective_range.start) {
        parts.push(`<span>区间 ${esc(d.effective_range.start)} ~ ${esc(d.effective_range.end || "")}</span>`);
    }
    if (d.conditions_desc) parts.push(`<span>条件：${esc(d.conditions_desc)}</span>`);
    parts.push("<span>标的：" + esc(d.target_name) + "</span>");
    parts.push(d.execution === "next_close" ? "下一交易日收盘成交" : "信号日收盘成交（旧口径）");
    $("cb-meta").innerHTML = parts.join("<span>｜</span>");
}

/* 阈值统计结果（结构同 /api/market/backtest + effective_range/conditions_desc） */
function renderComboThreshold(d, conds) {
    renderComboMeta(d);
    const stats = d.stats;
    if (!stats || !stats.count) {
        $("cb-stats").innerHTML = "";
        $("cb-chart").innerHTML = `<div class="bt-empty">没有满足成交与完整持有期要求的信号</div>`;
        $("cb-excess").innerHTML = "";
        $("cb-table-wrap").innerHTML = "";
        if (cbChart) { cbChart.dispose(); cbChart = null; }
        return;
    }
    const cells = [
        ["完整样本", stats.count, ""],
        ["胜率", stats.win_rate == null ? "--" : stats.win_rate.toFixed(1) + "%", signCls(stats.win_rate - 50)],
        ["平均收益", fmtPct(stats.avg_ret), signCls(stats.avg_ret)],
        ["超额收益", stats.excess == null ? "--" : (stats.excess > 0 ? "+" : "") + stats.excess.toFixed(2) + "pct", signCls(stats.excess)],
        ["最大", fmtPct(stats.max_ret), "pos"],
        ["最小", fmtPct(stats.min_ret), "neg"],
    ];
    $("cb-stats").innerHTML = cells.map(([l, v, c]) =>
        `<div class="bt-stat"><div class="l">${l}</div><div class="v ${c}">${v}</div></div>`).join("");

    /* 条件曲线与信号散点 */
    const dates = (d.series || []).map(x => x.date);
    const dateSet = new Set(dates);
    const sigPts = (d.signals || [])
        .filter(s => dateSet.has(s.date) && s.fwd_ret != null)
        .map(s => ({
            value: [s.date, s.value],
            itemStyle: { color: s.fwd_ret >= 0 ? Charts.C.bear2 : Charts.C.bull }
        }));
    if (!cbChart) {
        $("cb-chart").innerHTML = "";
        cbChart = echarts.init($("cb-chart"), null, { renderer: "canvas" });
    }
    const lineSeries = {
        name: "指标", type: "line", data: (d.series || []).map(x => x.value),
        showSymbol: false, lineStyle: { width: 1.4, color: Charts.C.gold }, itemStyle: { color: Charts.C.gold }
    };
    // 组合曲线是 0/1 条件值，不能在这里画原始指标的数值阈值。
    cbChart.setOption({
        grid: { left: 34, right: 16, top: 24, bottom: 28 },
        tooltip: {
            trigger: "axis", textStyle: { fontSize: 12 },
            formatter: ps => {
                const p = ps[0];
                const sig = (d.signals || []).find(s => s.date === p.axisValue && s.fwd_ret != null);
                let html = `${p.axisValue}<br>条件值 <b>${p.data}</b>`;
                if (sig) html += `<br>信号日 · ${d.hold}日收益 <b style="color:${sig.fwd_ret >= 0 ? Charts.C.bear2 : Charts.C.bull}">${fmtPct(sig.fwd_ret)}</b>`;
                return html;
            }
        },
        xAxis: { type: "category", data: dates, axisLabel: { color: Charts.C.axis, fontSize: 10 } },
        yAxis: { type: "value", scale: true, splitLine: { lineStyle: { color: Charts.C.split } }, axisLabel: { color: Charts.C.axis, fontSize: 10 } },
        series: [
            lineSeries,
            { name: "信号", type: "scatter", data: sigPts, symbolSize: 7, tooltip: { show: false } }
        ]
    }, true);
    cbChart.resize();

    /* 信号明细表（倒序 20 行） */
    const rows = [...(d.signals || [])].reverse().slice(0, 20);
    $("cb-excess").innerHTML = "";
    $("cb-table-wrap").innerHTML = `<table>
        <thead><tr><th>信号日</th><th>买入日</th><th>卖出日</th><th>条件值</th><th>${d.hold}日收益</th></tr></thead>
        <tbody>${rows.map(s => `<tr>
            <td class="num">${esc(s.date)}</td>
            <td class="num">${esc(s.entry_date || "—")}</td>
            <td class="num">${esc(s.exit_date || "—")}</td>
            <td class="num">${s.value == null ? "--" : s.value}</td>
            <td class="num ${signCls(s.fwd_ret)}">${fmtPct(s.fwd_ret)}</td>
        </tr>`).join("")}</tbody>
    </table>`;
}

/* 双阈值策略结果（结构同 /api/market/strategy-bt） */
function renderComboDual(d) {
    renderComboMeta(d);
    /* 基准配色（函数内惰性引用 Charts.C，避免顶层依赖 defer 脚本） */
    const BENCH_COLOR = { "沪深300": Charts.C.dim, "上证指数": Charts.C.gold, "中证500": Charts.C.teal };
    const stats = d.stats;
    if (!stats || !stats.trade_count) {
        $("cb-stats").innerHTML = "";
        $("cb-chart").innerHTML = `<div class="bt-empty">该条件下回测区间内无完整交易</div>`;
        $("cb-excess").innerHTML = "";
        $("cb-table-wrap").innerHTML = "";
        if (cbChart) { cbChart.dispose(); cbChart = null; }
        return;
    }
    const cells = [
        ["交易次数", stats.trade_count, ""],
        ["胜率", stats.win_rate == null ? "--" : stats.win_rate.toFixed(1) + "%", signCls(stats.win_rate - 50)],
        ["平均每笔收益", fmtPct(stats.avg_ret), signCls(stats.avg_ret)],
        ["总收益", fmtPct(stats.total_ret), signCls(stats.total_ret)],
        ["年化", fmtPct(stats.annual_ret), signCls(stats.annual_ret)],
        ["最大回撤", stats.max_drawdown == null ? "--" : stats.max_drawdown.toFixed(2) + "%", "neg"],
    ];
    $("cb-stats").innerHTML = cells.map(([l, v, c]) =>
        `<div class="bt-stat"><div class="l">${l}</div><div class="v ${c}">${v}</div></div>`).join("");

    /* 净值曲线：策略 + 基准（归一 1.0 起），买卖点标注在策略线上 */
    const equity = d.equity || [];
    const dates = equity.map(x => x.date);
    const navByDate = new Map(equity.map(x => [x.date, x.nav]));
    const benchNames = Object.keys(stats.bench_total || {});
    const series = [{
        name: "策略净值", type: "line", data: equity.map(x => x.nav),
        showSymbol: false, lineStyle: { width: 2.2, color: Charts.C.accent },
        itemStyle: { color: Charts.C.accent }, z: 3
    }];
    benchNames.forEach(n => series.push({
        name: n, type: "line", data: equity.map(x => (x.bench || {})[n]),
        showSymbol: false, lineStyle: { width: 1.1, color: BENCH_COLOR[n] || Charts.C.dim },
        itemStyle: { color: BENCH_COLOR[n] || Charts.C.dim }
    }));
    const buys = [], sells = [];
    (d.trades || []).forEach(t => {
        if (navByDate.has(t.buy_date)) buys.push({ value: [t.buy_date, navByDate.get(t.buy_date)] });
        if (t.sell_date && navByDate.has(t.sell_date)) sells.push({ value: [t.sell_date, navByDate.get(t.sell_date)] });
    });
    series.push({ name: "买入", type: "scatter", data: buys, symbol: "triangle", symbolSize: 9,
                  itemStyle: { color: Charts.C.bear2 }, z: 5, tooltip: { show: false } });
    series.push({ name: "卖出", type: "scatter", data: sells, symbol: "triangle", symbolRotate: 180, symbolSize: 9,
                  itemStyle: { color: Charts.C.bull }, z: 5, tooltip: { show: false } });

    if (!cbChart) {
        $("cb-chart").innerHTML = "";
        cbChart = echarts.init($("cb-chart"), null, { renderer: "canvas" });
    }
    cbChart.setOption({
        grid: { left: 44, right: 16, top: 30, bottom: 28 },
        legend: { textStyle: { color: Charts.C.axis, fontSize: 11 }, top: 2, itemWidth: 14 },
        tooltip: {
            trigger: "axis", textStyle: { fontSize: 12 },
            valueFormatter: v => v == null ? "--" : Number(v).toFixed(3)
        },
        xAxis: { type: "category", data: dates, axisLabel: { color: Charts.C.axis, fontSize: 10 } },
        yAxis: { type: "value", scale: true, splitLine: { lineStyle: { color: Charts.C.split } }, axisLabel: { color: Charts.C.axis, fontSize: 10 } },
        series
    }, true);
    cbChart.resize();

    /* 超额小字卡 */
    const excess = stats.excess || {};
    $("cb-excess").innerHTML = ["沪深300", "上证指数", "中证500"]
        .filter(n => excess[n] != null)
        .map(n => `<span>相对${n} <b class="${signCls(excess[n])}">${fmtPct(excess[n])}</b></span>`)
        .join("<span>｜</span>");

    /* 交易明细表（倒序 20 行） */
    const rows = [...(d.trades || [])].reverse().slice(0, 20);
    $("cb-table-wrap").innerHTML = `<table>
        <thead><tr><th>买入日</th><th>买入值</th><th>卖出日</th><th>卖出值</th><th>收益</th><th>持有交易日</th></tr></thead>
        <tbody>${rows.map(t => `<tr>
            <td class="num">${esc(t.buy_date)}</td>
            <td class="num">${t.buy_value == null ? "--" : t.buy_value}</td>
            <td class="num">${t.open ? '<span style="color:var(--accent)">持仓中</span>' : esc(t.sell_date)}</td>
            <td class="num">${t.sell_value == null ? "--" : t.sell_value}</td>
            <td class="num ${signCls(t.ret)}">${fmtPct(t.ret)}</td>
            <td class="num">${t.holding_days}</td>
        </tr>`).join("")}</tbody>
    </table>`;
}
window.addEventListener("resize", () => cbChart && cbChart.resize());

/* ── 多空趋势（同花顺信号点复现） ── */
const TREND_GROUP_LABEL = { index: "指数", industry: "行业", ticker: "个股/ETF" };
const TREND_GROUP_ORDER = ["index", "industry", "ticker"];
let trendChart = null;

async function loadTrendCurrent() {
    try {
        const r = await fetch("/api/trend/current");
        if (!r.ok) return;
        const d = await r.json();
        $("trend-summary").innerHTML = TREND_GROUP_ORDER.map(g => {
            const items = d[g] || [];
            const nLong = items.filter(x => x.last_signal === "多").length;
            const nShort = items.filter(x => x.last_signal === "空").length;
            const fresh = items.filter(x => x.last_signal_date === d.date);
            const freshTxt = fresh.length
                ? fresh.slice(0, 4).map(x => {
                    const sig = `<b style="color:${x.last_signal === "多" ? "var(--bull)" : "var(--bear)"}">${x.last_signal}</b>`;
                    return `${esc(x.name)}${sig}`;
                  }).join("、") + (fresh.length > 4 ? ` 等${fresh.length}个` : "")
                : "无";
            return `<div class="bt-stat">
                <div class="l">${TREND_GROUP_LABEL[g]}（${items.length}）</div>
                <div class="v"><span style="color:var(--bull)">多 ${nLong}</span> · <span style="color:var(--bear)">空 ${nShort}</span></div>
                <div class="l" style="margin-top:4px">当日信号：${freshTxt}</div>
            </div>`;
        }).join("");
    } catch (e) { /* 数据未回补时静默，明细图会提示 */ }
}

async function loadTrendObjects() {
    const r = await fetch("/api/trend/objects");
    if (!r.ok) return;
    const d = await r.json();
    const sel = $("trend-object");
    sel.innerHTML = TREND_GROUP_ORDER
        .filter(g => (d[g] || []).length)
        .map(g => `<optgroup label="${TREND_GROUP_LABEL[g]}">` +
            d[g].map(o => `<option value="${g}|${esc(o.code)}">${esc(o.name)}（${esc(o.code)}）</option>`).join("") +
            `</optgroup>`).join("");
    if (sel.options.length) {
        /* 默认选沪深300，没有则第一项 */
        const hs300 = [...sel.options].find(o => o.value === "index|sh000300");
        if (hs300) sel.value = hs300.value;
        loadTrendHistory();
    }
}

$("trend-object").addEventListener("change", () => { loadTrendHistory(); });

async function loadTrendHistory() {
    const v = $("trend-object").value;
    if (!v) return;
    const [objectType, code] = v.split("|");
    const r = await fetch(`/api/trend/history?object_type=${objectType}&code=${encodeURIComponent(code)}&days=250`);
    if (!r.ok) {
        $("trend-chart").innerHTML = `<div class="bt-empty">多空趋势数据加载失败，首次部署请先触发 <code>curl "http://localhost:8000/trend/trigger-backfill"</code></div>`;
        return;
    }
    const d = await r.json();
    const dates = d.items.map(x => x.date);
    const closeByDate = new Map(d.items.map(x => [x.date, x.close]));
    const longs = d.items.filter(x => x.signal === "多").map(x => ({ value: [x.date, closeByDate.get(x.date)] }));
    const shorts = d.items.filter(x => x.signal === "空").map(x => ({ value: [x.date, closeByDate.get(x.date)] }));

    if (!trendChart) {
        $("trend-chart").innerHTML = "";
        trendChart = echarts.init($("trend-chart"), null, { renderer: "canvas" });
    }
    trendChart.setOption({
        grid: { left: 50, right: 40, top: 30, bottom: 28 },
        legend: { data: ["收盘", "VAR2", "VAR3均线"], textStyle: { color: Charts.C.axis, fontSize: 11 }, top: 2, itemWidth: 14 },
        tooltip: { trigger: "axis", textStyle: { fontSize: 12 } },
        xAxis: { type: "category", data: dates, axisLabel: { color: Charts.C.axis, fontSize: 10 } },
        yAxis: [
            { type: "value", scale: true, splitLine: { lineStyle: { color: Charts.C.split } }, axisLabel: { color: Charts.C.axis, fontSize: 10 } },
            { type: "value", min: 0, max: 100, splitLine: { show: false }, axisLabel: { color: Charts.C.axis, fontSize: 10 } }
        ],
        series: [
            { name: "收盘", type: "line", data: d.items.map(x => x.close), showSymbol: false,
              lineStyle: { width: 1.6, color: Charts.C.text }, itemStyle: { color: Charts.C.text }, z: 3 },
            { name: "VAR2", type: "line", yAxisIndex: 1, data: d.items.map(x => x.var2), showSymbol: false,
              lineStyle: { width: 1.1, color: Charts.C.gold }, itemStyle: { color: Charts.C.gold } },
            { name: "VAR3均线", type: "line", yAxisIndex: 1, data: d.items.map(x => x.var3_ma), showSymbol: false,
              lineStyle: { width: 1.1, color: Charts.C.accent, type: "dashed" }, itemStyle: { color: Charts.C.accent } },
            { name: "多", type: "scatter", data: longs, symbol: "triangle", symbolSize: 10,
              itemStyle: { color: Charts.C.bull }, z: 5, tooltip: { show: false } },
            { name: "空", type: "scatter", data: shorts, symbol: "triangle", symbolRotate: 180, symbolSize: 10,
              itemStyle: { color: Charts.C.bear }, z: 5, tooltip: { show: false } }
        ]
    }, true);
    trendChart.resize();
}
window.addEventListener("resize", () => trendChart && trendChart.resize());

return {closeDrawer, loadBtOptions, loadCurrent, loadValuation, loadSignals, loadTrendCurrent, loadTrendObjects};
};
