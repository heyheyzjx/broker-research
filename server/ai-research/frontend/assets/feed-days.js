/* 只读核对。按信源切换时间窗口时重查，筛选、选行和逐日导出均使用当前快照。 */
(() => {
    "use strict";
    const articles = {
        arrived: "入库", browseable: "默认可见", search_only: "仅搜索可见",
        outside_pool: "未公开、未入池或待展示", unpublished: "无发布记录", failed_unpublished: "失败且无发布记录",
    };
    const holds = {
        unresolved: "结果未决", not_found: "HTTP 404", auth_error: "HTTP 401 / 403",
        throttled: "HTTP 429", connection: "网络或超时", bad_output: "输出异常", other: "其他失败",
    };
    const calls = {
        calls: "分析请求", received: "有返回", request_failed: "请求失败",
        request_unknown: "结果未知", in_progress: "请求中",
    };
    const fetches = {
        fetch_ok: "抓取成功", fetch_failed: "抓取失败", not_feed: "非订阅文档", feed_syntax: "订阅解析失败",
        fetch_denied: "访问受限", fetch_network: "连接异常", fetch_other: "其他抓取失败",
    };
    const recovery = {
        recovered_visible: "其中补稿默认可见", recovered_search: "其中补稿仅搜索可见",
        recovered_outside: "其中补稿未公开、未入池或待展示",
    };
    const regular = { regular_verified: "常规分析有回执", regular_visible: "其中常规分析默认可见" };
    const recoveryDetail = {
        recovered_selected: "补稿默认可见中已精选", recovered_blocked: "补稿中筛选排除",
        recovered_ineligible: "补稿中通过筛选但未入池",
    };
    const fields = { ...articles, ...holds, ...calls, ...fetches, ...recovery, ...regular, ...recoveryDetail };
    const keys = Object.keys(fields);
    const cn = new Intl.DateTimeFormat("zh-CN", {timeZone: "Asia/Shanghai", year: "numeric",
        month: "2-digit", day: "2-digit", hourCycle: "h23", hour: "2-digit", minute: "2-digit"});
    const fmt = n => n.toLocaleString("zh-CN");
    const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
    const chinaDay = value => new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 10);
    const totalFor = (d, parts) => parts.reduce((n, key) => n + d[key], 0);
    const blockers = Object.keys(holds);
    const failures = Object.keys(fetches).filter(k => !["fetch_ok", "fetch_failed"].includes(k));
    function validCounts(d, columns) {
        return columns.every(k => Number.isSafeInteger(d[k]) && d[k] >= 0)
            && d.arrived === d.browseable + d.search_only + d.outside_pool + d.unpublished
            && d.failed_unpublished <= d.unpublished && d.failed_unpublished === totalFor(d, blockers)
            && d.fetch_failed === totalFor(d, failures)
            && d.recovered_visible <= d.browseable && d.recovered_search <= d.search_only
            && d.recovered_outside <= d.outside_pool && d.recovered_selected <= d.recovered_visible
            && d.recovered_blocked + d.recovered_ineligible <= d.recovered_outside;
    }
    function valid(report) {
        const when = Date.parse(report?.checked_at);
        if (!Number.isFinite(when) || !Array.isArray(report.days) || report.days.length !== 31) return false;
        const china = when + 8 * 3600000;
        return report.days.every((d, i) => d?.day === new Date(china - i * 86400000).toISOString().slice(0, 10)
            && validCounts(d, keys)
            && d.calls === d.received + d.request_failed + d.request_unknown + d.in_progress
            && d.regular_visible + d.recovered_visible <= d.browseable
            && d.regular_visible <= d.regular_verified
            && d.regular_verified - d.regular_visible + d.recovered_search + d.recovered_outside
                <= d.search_only + d.outside_pool);
    }
    function download(rows) {
        const lines = [["北京时间", ...Object.values(fields)].join(","),
            ...rows.map(day => [day.day, ...keys.map(key => day[key])].join(","))];
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob(["\ufeff", lines.join("\r\n")], {type: "text/csv;charset=utf-8"}));
        link.download = `动态核对-${rows.at(-1).day}-${rows[0].day}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
    function group(title, data, labels, unit, empty = "") {
        const parts = Object.entries(labels).filter(([key]) => !empty || data[key]);
        const dl = parts.map(([key, label]) => `<div><dt>${label}</dt><dd>${fmt(data[key])} ${unit}</dd></div>`).join("");
        return `<section><h5>${title}</h5>${dl ? `<dl>${dl}</dl>` : `<p>${empty}</p>`}</section>`;
    }
    function recoveryNote(d) {
        const n = d.recovered_visible + d.recovered_search + d.recovered_outside;
        if (!n) return "<p>当前发布记录中未查到匹配的补稿。</p>";
        const rest = d.recovered_outside - d.recovered_blocked - d.recovered_ineligible;
        const split = d.recovered_outside ? `<br>其中筛选排除 ${fmt(d.recovered_blocked)} 篇
            · 通过筛选但未入池 ${fmt(d.recovered_ineligible)} 篇 · 其他 ${fmt(rest)} 篇` : "";
        return `<p class="fd-recovered"><strong>入库稿件中的补稿 ${fmt(n)} 篇</strong>
            · 默认可见 ${fmt(d.recovered_visible)} 篇（含精选 ${fmt(d.recovered_selected)} 篇）
            · 仅搜索可见 ${fmt(d.recovered_search)} 篇 · 未公开、未入池或待展示 ${fmt(d.recovered_outside)} 篇${split}</p>`;
    }
    function regularNote(d, rows) {
        const last = rows?.find(r => r.regular_verified)?.day;
        const suffix = last ? ` · 最近入库日 ${last}` : "";
        if (!d.regular_verified) {
            return `<p class="fd-regular">${d.arrived ? "暂未核实到有常规分析回执的稿件。" : "没有入库稿件可供核对。"}</p>`;
        }
        return `<p class="fd-regular"><strong>常规分析有回执 ${fmt(d.regular_verified)} 篇</strong>
            · 其中默认可见 ${fmt(d.regular_visible)} 篇${suffix}</p>`;
    }
    function detail(row) {
        return `<div class="fd-tools"><h4>${row.day} 的记录</h4>
            <button type="button" class="mini-btn" data-source-day>查看当日信源</button></div>
            <p role="status" data-source-message hidden></p>
            ${regularNote(row)}
            ${recoveryNote(row)}
            <div class="fd-grid">
                ${group("当日入库稿件的当前去向", row, articles, "篇")}
                ${group("其中失败且无发布记录的原因", row, holds, "篇", "当日没有此类失败稿。")}
                ${group("当日发起的资讯分析", row, calls, "次")}
                ${group("当日已结束的抓取", row, fetches, "次")}
            </div>`;
    }
    function note(totals) {
        const items = [];
        if (totals.unresolved) items.push("结果未决的稿件可能已发往上游，请核实回执后再处理。");
        if (totals.not_found) items.push("出现 404，先核对资讯采集进程的地址、模型和路由。APP 抽取成功不能证明资讯通道可用。");
        if (totals.throttled) items.push("存在限流记录，请核对暂停状态和剩余额度。");
        if (totals.not_feed || totals.feed_syntax) items.push("部分响应不是有效订阅，请分别核对返回格式和订阅服务状态。");
        return items.length ? `<ul class="feed-notes">${items.map(s => `<li>${s}</li>`).join("")}</ul>` : "";
    }

    const periods = selected => [7,14,31].map(n =>
        `<option value="${n}" ${n === selected ? "selected" : ""}>近 ${n} 天</option>`).join("");
    const summary = items => `<div class="fd-sum">${items.map(([k, n, unit]) =>
        `<div>${k}<strong>${fmt(n)} ${unit}</strong></div>`).join("")}</div>`;

    // Keep the selected record visible without scrolling the admin page or its tabs.
    function picker(box, opener, item, show, back) {
        const list = box.querySelector("[data-days-list]");
        const panel = box.querySelector("#fd-detail");
        let selected;
        function choose(row, button) {
            selected = row;
            list.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
            button.setAttribute("aria-pressed", "true");
            show(panel, row);
        }
        function center() {
            const button = list.querySelector("[aria-pressed=true]");
            if (button && list.clientHeight) list.scrollTop = button.offsetTop - (list.clientHeight - button.offsetHeight) / 2;
        }
        new ResizeObserver(center).observe(list);
        box.querySelector("[data-close]").onclick = () => {
            if (back) return back();
            box.hidden = true;
            box.replaceChildren();
            document.getElementById(opener).focus();
        };
        return rows => {
            const current = rows.includes(selected) ? selected : rows.find(row => row.failed_unpublished) || rows[0];
            list.replaceChildren();
            panel.replaceChildren();
            for (const row of rows) {
                const b = document.createElement("button");
                b.type = "button";
                b.className = "fd-item";
                b.setAttribute("aria-controls", "fd-detail");
                b.setAttribute("aria-pressed", "false");
                item(b, row);
                b.onclick = () => choose(row, b);
                list.append(b);
                if (row === current) choose(row, b);
            }
            center();
        };
    }

    // Retain the actual day picker, CSV snapshot and selected date. Only commit a complete drill-down.
    async function openDay(box, panel, row, findSource) {
        const button = panel.querySelector("[data-source-day]");
        const message = panel.querySelector("[data-source-message]");
        if (button.disabled) return;
        button.disabled = true;
        message.hidden = false;
        message.textContent = "正在核对当日信源…";
        try {
            const data = await App.fetchJson("/api/admin/operations/feed/days/" + row.day + "/sources", {cache: "no-store"});
            if (!box.contains(button)) return;
            const view = document.createElement("div");
            const previous = document.createDocumentFragment();
            const back = () => {
                if (!box.contains(view)) return;
                box.replaceChildren(previous);
                button.focus();
            };
            window.showFeedSources(view, data, 1, null, findSource, {row, back});
            message.hidden = true;
            previous.append(...box.childNodes);
            box.append(view);
            view.querySelector("[data-close]").focus();
        } catch {
            message.textContent = "未读到当日信源。请重试，跨日后可重新按日核对。";
        } finally {
            button.disabled = false;
        }
    }

    window.showFeedDays = (box, report, findSource) => {
        if (!valid(report)) throw new Error("缺少日期或计数");
        const span = cn.format(new Date(report.checked_at));
        const { days } = report;
        box.innerHTML = `<div class="fd-tools">
            <h4>逐日核对</h4>
            <label>范围 <select data-days>${periods(14)}</select></label>
            <button class="mini-btn" type="button" data-export>导出所选日期 CSV</button>
            <button class="mini-btn" type="button" data-close>收起</button>
        </div>
        <p>截至 ${span}（北京时间）。按入库日统计，当前可见量会随补稿、撤回或展示时间变化。</p>
        <div data-totals aria-live="polite"></div>
        <div class="fd-body">
            <div>
                <div class="fd-head"><span>入库日</span><span>入库</span><span>可见</span><span>失败未发</span></div>
                <div data-days-list role="group" aria-label="按入库日查看去向"></div>
            </div>
            <div id="fd-detail" aria-live="polite" aria-atomic="true"></div>
        </div>
        <p>“失败未发”只统计处理失败且无发布记录的稿件，包含结果未决的情况。能否重试还需检查原文、人工操作和回执。</p>
        <p>常规分析与补稿都按当前发布记录指向的稿件和修订核对。常规分析须有实际返回的回执，排除补稿和历史重评，可能包含人工重试。最近入库日不代表任务执行时间。</p>
        <p>稿件和抓取只看当前启用的资讯信源。分析按请求发起日计算，包含补稿、重试和多个处理步骤，排除历史重评、回放和 APP 抽取。收到返回后，稿件仍可能被筛掉。</p>`;

        const find = sel => box.querySelector(sel);
        const period = find("[data-days]");
        const render = picker(box, "feed-by-day", (b, row) => {
            b.dataset.day = row.day;
            b.setAttribute("aria-label", `${row.day} 入库 ${row.arrived} 可见 ${row.browseable} 失败未发 ${row.failed_unpublished}`);
            b.innerHTML = `<span>${row.day}</span><span>${fmt(row.arrived)}</span><span>${fmt(row.browseable)}</span>
                <span class="${row.failed_unpublished ? "fd-alert" : ""}">${fmt(row.failed_unpublished)}</span>`;
        }, (panel, row) => {
            panel.innerHTML = detail(row);
            panel.querySelector("[data-source-day]").onclick = () => openDay(box, panel, row, findSource);
        });
        function draw() {
            const rows = days.slice(0, Number(period.value));
            const totals = Object.fromEntries(keys.map(k => [k, sum(rows, k)]));
            const big = [["入库", totals.arrived, "篇"], ["当前默认可见", totals.browseable, "篇"],
                ["失败未发", totals.failed_unpublished, "篇"], ["其中未决", totals.unresolved, "篇"],
                ["分析有返回", totals.received, "次"], ["抓取失败", totals.fetch_failed, "次"]];
            find("[data-totals]").innerHTML = summary(big) + regularNote(totals, rows) + recoveryNote(totals) + note(totals);
            render(rows);
            find("[data-export]").onclick = () => download(rows);
        }
        period.onchange = draw;
        draw();
    };

    const sourceKeys = keys.filter(k => !Object.hasOwn(calls, k) && !Object.hasOwn(regular, k));
    const lastFailed = row => row.latest !== null && row.latest !== "ok";
    const latestText = row => row.latest === null ? "无抓取结果" :
        lastFailed(row) ? fetches[row.latest] : row.fetch_failed ? "失败后抓取成功" : "抓取成功";
    const sourceMetrics = {
        "有失败未发": r => r.failed_unpublished,
        "有未决稿": r => r.unresolved,
        "上次抓取失败": lastFailed,
        "抓取均失败": r => r.fetch_failed && !r.fetch_ok,
        "失败后抓取成功": r => r.fetch_failed && r.latest === "ok",
        "无抓取结果": r => r.latest === null,
    };
    const reasons = {
        "有补稿被筛选排除": ["recovered_blocked", "筛选排除"],
        "有补稿通过筛选但未入池": ["recovered_ineligible", "未入池"],
        "有补稿默认可见": ["recovered_visible", "补稿可见"],
        ...Object.fromEntries(Object.entries(holds).map(([key, label]) =>
            [key === "unresolved" ? "有未决稿" : label, [key, label]])),
    };
    const filters = { "全部信源": () => true, ...sourceMetrics,
        ...Object.fromEntries(Object.entries(reasons).map(([label, [key]]) => [label, r => r[key]])) };
    function fitsDay(report, day) {
        const age = (Date.parse(chinaDay(report.checked_at)) - Date.parse(day)) / 86400000;
        return age >= 0 && age < 31 && report.sources.every(row =>
            [row.last_at, row.last_ok_at].every(v => !v || chinaDay(v) === day));
    }
    function validSource(row) {
        const date = v => v === null || Number.isFinite(Date.parse(v));
        return row && typeof row.id === "string" && row.id && typeof row.name === "string" && typeof row.kind === "string"
            && validCounts(row, sourceKeys) && date(row.last_at) && date(row.last_ok_at)
            && (row.latest === null) === (row.last_at === null) && (row.fetch_ok === 0) === (row.last_ok_at === null)
            && (row.latest === null || row.latest === "ok" ||
                (Object.hasOwn(fetches, row.latest) && row.latest !== "fetch_ok" && row.latest !== "fetch_failed" && row[row.latest]));
    }
    function describeSource(panel, row, findSource) {
        const time = v => v ? cn.format(new Date(v)) : "期间无记录";
        panel.innerHTML = `<div class="fd-tools"><h4>${App.esc(row.name)}</h4></div>
            <p>${App.esc(row.kind)} · ${App.esc(row.id)}</p>
            <p>最近抓取 · ${latestText(row)} · ${time(row.last_at)}<br>最近抓取成功 · ${time(row.last_ok_at)}</p>
            ${note(row)}
            <div class="fd-grid">
                ${group("入库稿件的当前去向", row, articles, "篇")}
                ${group("期间已结束的抓取", row, fetches, "次")}
                ${group("其中失败未发的原因", row, holds, "篇", "期间没有此类失败稿。")}
                <section><h5>其中由补稿处理</h5>${recoveryNote(row)}</section>
            </div>`;
        if (/^[a-z0-9][a-z0-9-]{2,79}$/.test(row.id)) {
            const go = document.createElement("button");
            go.type = "button";
            go.textContent = "按编号查信源";
            go.className = "mini-btn";
            go.onclick = () => findSource(row.id);
            panel.querySelector(".fd-tools").append(go);
        }
    }
    function focusSummary(rows, original) {
        const totals = Object.fromEntries(sourceKeys.map(k => [k, sum(rows, k)]));
        const changed = sourceKeys.some(k => totals[k] !== original[k]);
        return summary([["入库", totals.arrived, "篇"], ["默认可见", totals.browseable, "篇"],
            ["失败未发", totals.failed_unpublished, "篇"], ["其中未决", totals.unresolved, "篇"],
            ["其中 404", totals.not_found, "篇"], ["补稿筛选排除", totals.recovered_blocked, "篇"]])
            + (changed ? "<p><strong>与逐日记录的统计已有变化。</strong>本页采用刚查到的结果，返回后可重新按日核对。</p>" : "");
    }
    window.showFeedSources = (box, report, span, reload, findSource, focus) => {
        const rows = report?.sources;
        const day = focus?.row.day;
        if (!Array.isArray(rows) || report.span !== span || (focus ? span !== 1 || report.day !== day :
            ![7,14,31].includes(span) || report.day != null) ||
            !Number.isFinite(Date.parse(report.checked_at)) || !rows.every(validSource) ||
            (day && !fitsDay(report, day)) ||
            new Set(rows.map(r => r.id)).size !== rows.length) throw new Error("信源记录不完整");
        box.innerHTML = `<div class="fd-tools"><h4>${day ? day + " · " : ""}信源核对 · ${fmt(rows.length)} 个</h4>
            ${day ? "" : `<label>范围 <select data-period>${periods(span)}</select></label>`}
            <button type="button" class="mini-btn" data-close>${day ? "返回逐日记录" : "收起"}</button></div>
            <p>截至 ${cn.format(new Date(report.checked_at))}（北京时间）。只看当前启用的资讯信源。抓取按发起时间排序，排除运行中和跳过的记录。成功抓取后稿件仍可能处理失败。</p>
            <div data-totals></div>
            <p>上方按全部信源统计。各项可重叠，抓取和入库分别核对。</p>
            <div class="fd-tools">
                <input type="search" class="bt-input" placeholder="搜索名称或编号" aria-label="搜索信源名称或编号">
                <select aria-label="按信源状态筛选" data-filter>${Object.keys(filters).map(k => `<option>${k}</option>`).join("")}</select>
                <span data-matched role="status"></span>
            </div>
            <div class="fd-body">
                <div data-days-list role="group" aria-label="选择信源查看去向"></div>
                <div id="fd-detail" aria-live="polite"></div>
            </div>`;
        const find = sel => box.querySelector(sel);
        const count = label => rows.filter(filters[label]).length;
        find("[data-totals]").innerHTML = day ? focusSummary(rows, focus.row) :
            summary(Object.keys(sourceMetrics).map(label => [label, count(label), "个"]));
        const search = find("input"), status = find("[data-filter]");
        const render = picker(box, "feed-by-source", (b, row) => {
            b.dataset.source = row.id;
            const [key, label] = reasons[status.value] || ["failed_unpublished", "失败未发"];
            const highlight = key !== "recovered_visible" && key !== "recovered_blocked" && row[key];
            b.innerHTML = `<span><strong>${App.esc(row.name)}</strong><small>${App.esc(row.id)}</small></span>
                <span class="${highlight ? "fd-alert" : ""}">${label} ${fmt(row[key])} 篇
                <small>${latestText(row)}</small></span>`;
        }, (panel, row) => describeSource(panel, row, findSource), focus?.back);
        function draw() {
            const query = search.value.trim().toLowerCase();
            const subset = rows.filter(r => filters[status.value](r) && (r.name + " " + r.id).toLowerCase().includes(query));
            const key = reasons[status.value]?.[0];
            if (key) subset.sort((a, b) => b[key] - a[key]);
            find("[data-matched]").textContent = subset.length ? `匹配 ${fmt(subset.length)} 个信源` : "没有符合条件的信源";
            render(subset);
        }
        if (!day) find("[data-period]").onchange = e => reload(Number(e.target.value));
        search.oninput = status.onchange = draw;
        draw();
    };
})();
