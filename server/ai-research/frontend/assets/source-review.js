"use strict";

window.SourceReview = function (searchSources) {
    const $ = id => document.getElementById(id);
    const dialog = $("src-review"), query = $("review-query"), filter = $("review-filter");
    const themes = {margin:"融资融券", wealth:"财富管理", fintech:"金融科技", observation:"同业观察"};
    const stages = {review_overlap:"需核对现有栏目", pending_identity:"主体待核对", backup:"备选"};
    const filters = {
        sites: {all:"全部机构", exact:"两融 + HTTPS 同款", margin:"有两融原文", https:"登记 HTTPS", http:"仅登记 HTTP", missing:"未登记有效域名"},
        accounts: {all:"全部方向", ...themes}
    };
    const esc = value => App.esc(String(value || "")).replaceAll('"',"&quot;");
    let data, tab = "sites", shown = 10, busy = false;

    function siteRow(row) {
        const site = row.host ? `<code>${esc(row.host)}</code> <small>${row.scheme==="https"?"HTTPS":"HTTP 待核"}</small>` :
            '<span class="review-dim">无有效域名</span>';
        const sample = row.sample;
        const params = sample && new URLSearchParams({
            tab:"versions", appKey:row.app_key, store:sample.store, version:sample.version
        });
        const quote = sample ? `<p class="review-quote">${esc(sample.label)} · ${esc(sample.quote)}
            <a href="/broker-terminal.html?${esc(params)}" target="_blank" rel="noopener noreferrer">${sample.store==="xiaomi"?"小米":"iOS"} ${esc(sample.version)} ↗</a></p>` : "";
        return `<div class="review-app">
            <div><a target="_blank" rel="noopener noreferrer" href="https://apps.apple.com/cn/app/id${encodeURIComponent(row.track)}">${esc(row.app)} ↗</a>
                <small>${esc(row.issuer)}</small></div>
            <div>${site}${quote}</div>
        </div>`;
    }
    function card(item) {
        const label = tab === "sites" ? (item.margin?"两融原文待核":"") : themes[item.group]+" · "+stages[item.status];
        const detail = tab === "sites" ? item.apps.map(siteRow).join("") :
            `<p>${esc(item.note || "核对账号主体、近期样文及新增信息。")}</p>`;
        return `<article>
            <div class="review-head"><strong>${esc(item.name)}</strong><small>${esc(label)}</small>
            <button type="button" class="mini-btn" data-existing="${esc(item.name)}">查已有信源</button></div>
            ${detail}
        </article>`;
    }
    function render(more = false) {
        $("review-more").hidden = true;
        if (!data) return;
        const sites = tab === "sites";
        const needle = query.value.trim().toLowerCase();
        const value = filter.value;
        const records = sites ? data.organizations.map(item => {
            const apps = item.apps.filter(app => {
                if (value === "exact") return app.margin && app.scheme === "https";
                if (value === "margin") return app.margin;
                if (value === "https") return app.scheme === "https";
                if (value === "http") return !item.https && app.scheme === "http";
                if (value === "missing") return !item.site;
                return true;
            });
            return {...item, apps, margin:apps.some(app => app.margin)};
        }) : data.accounts;
        const results = records.filter(item => {
            if (sites ? !item.apps.length : value !== "all" && item.group !== value) return false;
            if (!needle) return true;
            return [item.name, ...(sites ? item.apps.flatMap(a=>[a.host,a.app,a.issuer,a.sample?.quote,a.sample?.label]) :
                [item.note, themes[item.group]])].some(t => t && t.toLowerCase().includes(needle));
        });
        const size = Math.min(shown, results.length);
        const list = $("review-list");
        if (!more) {
            list.replaceChildren();
            list.scrollTop = 0;
        }
        const first = list.children.length;
        list.insertAdjacentHTML("beforeend", results.slice(first,size).map(card).join(""));
        if (!size) list.innerHTML = '<p class="empty">没有符合条件的线索</p>';
        $("review-more").hidden = size >= results.length;
        $("review-more").textContent = `再看 ${Math.min(10,results.length-size)} 条`;
        const scope = sites ? `${data.organizations.filter(o=>o.site).length} 家机构登记了 ${data.domains} 个域名` :
            `共 ${data.accounts.length} 个候选账号`;
        $("review-summary").textContent = `${data.observed} · ${scope} · 命中 ${results.length}，显示 ${size}`;
        if (more && list.children[first]) list.children[first].scrollIntoView({block:"start"});
    }
    function reset() {
        shown = 10;
        render();
    }
    function switchTab(value) {
        tab = value;
        for (const button of dialog.querySelectorAll("[data-review-tab]"))
            button.setAttribute("aria-pressed", String(button.dataset.reviewTab === tab));
        query.value = "";
        query.placeholder = tab === "sites" ? "机构、APP、域名或示例功能" : "账号名称或方向";
        filter.replaceChildren(...Object.entries(filters[tab]).map(([id,title])=>new Option(title,id)));
        $("review-note").textContent = tab === "sites"
            ? "域名来自 Apple 发行登记，业务线索来自本地更新说明。核对主体、栏目和采集许可后再决定是否接入。"
            : "候选名称需要核对账号主体、微信 biz ID 和样文。查已有信源只按名称搜索，结果可能包含同名账号。";
        reset();
    }
    dialog.addEventListener("click", event=>{
        const button = event.target.closest("button");
        if (!button) return;
        if (button.dataset.reviewTab) switchTab(button.dataset.reviewTab);
        if (button.dataset.existing) {
            dialog.close();
            searchSources(button.dataset.existing);
        }
    });
    query.oninput = filter.onchange = reset;
    $("review-close").onclick = () => dialog.close();
    $("review-more").onclick = () => { shown += 10; render(true); };
    $("src-review-open").onclick = async () => {
        dialog.showModal();
        if (busy) return;
        busy = true;
        data = null;
        $("review-list").replaceChildren();
        $("review-more").hidden = true;
        $("review-summary").textContent = "读取本地登记与更新说明…";
        try {
            data = await App.fetchJson("/api/admin/source-review");
            render();
        } catch {
            data = null;
            $("review-summary").textContent = "候选资料暂时不可用，请关闭后重试。";
        } finally {
            busy = false;
        }
    };
    switchTab(tab);
};
