/* 只使用当前管理员按需获取的聚合计数。选择日期、查看细项和导出均在本页完成。 */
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
    const fields = { ...articles, ...holds, ...calls, ...fetches, ...recovery };
    const keys = Object.keys(fields);
    const cn = new Intl.DateTimeFormat("zh-CN", {timeZone: "Asia/Shanghai", year: "numeric",
        month: "2-digit", day: "2-digit", hourCycle: "h23", hour: "2-digit", minute: "2-digit"});
    const fmt = n => n.toLocaleString("zh-CN");
    function valid(report) {
        const when = Date.parse(report?.checked_at);
        if (!Number.isFinite(when) || !Array.isArray(report.days) || report.days.length !== 31) return false;
        const china = when + 8 * 3600000;
        return report.days.every((d, i) => d?.day === new Date(china - i * 86400000).toISOString().slice(0, 10)
            && keys.every(k => Number.isSafeInteger(d[k]) && d[k] >= 0)
            && d.recovered_visible <= d.browseable && d.recovered_search <= d.search_only
            && d.recovered_outside <= d.outside_pool);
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
    function group(title, data, labels, unit, omitZero = false) {
        const parts = Object.entries(labels).filter(([key]) => !omitZero || data[key]);
        const dl = parts.map(([key, label]) => `<div><dt>${label}</dt><dd>${fmt(data[key])} ${unit}</dd></div>`).join("");
        return `<section><h5>${title}</h5>${dl ? `<dl>${dl}</dl>` : "<p>当日没有此类失败稿。</p>"}</section>`;
    }
    function recoveryNote(d) {
        const n = d.recovered_visible + d.recovered_search + d.recovered_outside;
        if (!n) return "<p>当前发布记录中未查到匹配的补稿。</p>";
        return `<p class="fd-recovered"><strong>入库稿件中的补稿 ${fmt(n)} 篇</strong> · 默认可见 ${fmt(d.recovered_visible)} 篇
            · 仅搜索可见 ${fmt(d.recovered_search)} 篇 · 未公开、未入池或待展示 ${fmt(d.recovered_outside)} 篇</p>`;
    }
    function detail(row) {
        return `<h4>${row.day} 的记录</h4>
            ${recoveryNote(row)}
            <div class="fd-grid">
                ${group("当日入库稿件的当前去向", row, articles, "篇")}
                ${group("其中失败且无发布记录的原因", row, holds, "篇", true)}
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

    window.showFeedDays = (box, report) => {
        if (!valid(report)) throw new Error("缺少日期或计数");
        const span = cn.format(new Date(report.checked_at));
        const { days } = report;
        box.innerHTML = `<div class="fd-tools">
            <h4>逐日核对</h4>
            <label>范围 <select data-days>${[7,14,31].map(n => `<option value="${n}" ${n === 14 ? "selected" : ""}>近 ${n} 天</option>`).join("")}</select></label>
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
        <p>补稿计入上方稿件总数，只统计当前发布记录仍引用同一篇、同一修订且带补稿标记的分析。判断日常通道是否恢复，还要核对新稿的处理记录。</p>
        <p>稿件和抓取只看当前启用的资讯信源。分析按请求发起日计算，包含补稿、重试和多个处理步骤，排除历史重评、回放和 APP 抽取。收到返回后，稿件仍可能被筛掉。</p>`;

        const find = sel => box.querySelector(sel);
        const period = find("[data-days]");
        const list = find("[data-days-list]");
        const panel = find("#fd-detail");
        let selected;
        function choose(day) {
            selected = day;
            for (const button of list.children) button.setAttribute("aria-pressed", String(button.dataset.day === day.day));
            panel.innerHTML = detail(day);
        }
        // Keep the selected date visible without scrolling the admin page or its tabs.
        function center() {
            const button = list.querySelector("[aria-pressed=true]");
            if (button && list.clientHeight) {
                list.scrollTop = button.offsetTop - (list.clientHeight - button.offsetHeight) / 2;
            }
        }
        function draw() {
            const rows = days.slice(0, Number(period.value));
            const totals = Object.fromEntries(keys.map(k => [k, rows.reduce((sum, row) => sum + row[k], 0)]));
            const big = [["入库", totals.arrived, "篇"], ["当前默认可见", totals.browseable, "篇"],
                ["失败未发", totals.failed_unpublished, "篇"], ["其中未决", totals.unresolved, "篇"],
                ["分析有返回", totals.received, "次"], ["抓取失败", totals.fetch_failed, "次"]];
            find("[data-totals]").innerHTML = `<div class="fd-sum">${big.map(([k, n, unit]) =>
                `<div>${k}<strong>${fmt(n)} ${unit}</strong></div>`).join("")}</div>${recoveryNote(totals)}${note(totals)}`;
            list.replaceChildren();
            for (const row of rows) {
                const b = document.createElement("button");
                b.type = "button";
                b.dataset.day = row.day;
                b.setAttribute("aria-controls", "fd-detail");
                b.setAttribute("aria-label", `${row.day} 入库 ${row.arrived} 可见 ${row.browseable} 失败未发 ${row.failed_unpublished}`);
                b.innerHTML = `<span>${row.day}</span><span>${fmt(row.arrived)}</span><span>${fmt(row.browseable)}</span>
                    <span class="${row.failed_unpublished ? "fd-alert" : ""}">${fmt(row.failed_unpublished)}</span>`;
                b.onclick = () => choose(row);
                list.append(b);
            }
            choose(rows.includes(selected) ? selected : rows.find(row => row.failed_unpublished) || rows[0]);
            center();
            find("[data-export]").onclick = () => download(rows);
        }
        find("[data-close]").onclick = () => {
            box.hidden = true;
            box.replaceChildren();
            document.getElementById("feed-by-day").focus();
        };
        period.onchange = draw;
        draw();
        new ResizeObserver(center).observe(list);
    };
})();
