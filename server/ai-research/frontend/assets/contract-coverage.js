/* Count legal entities in the checked qualification snapshot. Live leads and
 * retained files can inform a review, but do not expand current coverage. */
(function (site) {
    "use strict";
    const labels = new Map([["", "全部资格"], ["indexed", "主合同可对比"], ["original", "主合同待索引"],
        ["related", "仅相关材料"], ["archive", "存档待核"], ["section", "原件待补"], ["pending", "官网栏目待核"]]);
    const kinds = ["contract", "notice", "comparison", "supplement"];
    const text = value => typeof value === "string" && value.trim() && value === value.trim();
    const canonical = s => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
    const order = new Intl.Collator("zh-CN", {numeric:true});
    const indexed = doc => doc.state === "indexed" && Number.isSafeInteger(doc.count) && doc.count > 0;
    function inventory(data, documents) {
        const {registry, sources, records} = data;
        if (!text(registry?.checked) || !Array.isArray(registry.unmatched) || !Array.isArray(sources) ||
            !Array.isArray(records) || sources.length + registry.unmatched.length !== registry.qualified) return null;
        const firms = new Map(), names = new Set(), ids = new Set();
        for (const f of sources) {
            if (!text(f.broker) || firms.has(f.broker) || f.qualified !== registry.checked) return null;
            firms.set(f.broker, {firm:f, legal:f.legal, leads:0, records:[]});
        }
        const rows = [...firms.values(), ...registry.unmatched.map(legal => ({legal, leads:0, records:[]}))];
        for (const row of rows) {
            if (!text(row.legal) || names.has(canonical(row.legal))) return null;
            names.add(canonical(row.legal));
        }
        for (const record of records) {
            const row = firms.get(record.broker);
            if (!row || !text(record.id) || ids.has(record.id)) return null;
            ids.add(record.id);
            if (record.verified === true && kinds.includes(record.kind)) row.records.push(record);
            else if (record.verified === false) row.leads++;
            else return null;
        }
        const files = new Map(), seen = new Set(), duplicates = new Set();
        for (const doc of documents || []) {
            if (seen.has(doc.id)) duplicates.add(doc.id);
            seen.add(doc.id);
            if (doc.retained !== false) continue;
            files.set(doc.catalogId, files.has(doc.catalogId) ? null : doc);
        }
        for (const r of rows) {
            const docs = r.records.map(record => {
                const doc = files.get(record.id);
                return doc && text(doc.id) && !duplicates.has(doc.id) && doc.verified === true && doc.legal === r.legal &&
                    ["broker", "kind", "title", "version", "url", "source", "attachmentNumber", "published", "effective"]
                        .every(key => record[key] === doc[key]) ? doc : null;
            });
            const complete = docs.every(Boolean);
            const mains = complete ? docs.filter(d => d.kind === "contract" && indexed(d)) : [];
            r.counts = kinds.map(kind => r.records.filter(d => d.kind === kind).length);
            r.archiveMissing = !complete;
            const unknown = !complete && r.counts[0] > 0;
            r.ready = unknown ? null : mains.length;
            r.clauses = unknown ? null : mains.reduce((n,d) => n + d.count, 0);
            r.sample = complete && (mains[0] || docs.find(d => d.kind === "contract") || docs[0]);
            r.status = !r.firm ? "pending" : !r.records.length ? "section" : !r.counts[0] ?
                "related" : unknown ? "archive" : mains.length ? "indexed" : "original";
        }
        return rows.sort((a,b) => order.compare(a.legal, b.legal));
    }

    function select(rows, state) {
        const q = canonical(state.q);
        // A full legal name can be the suffix of a different firm's name.
        // Resolve it before applying the status filter, including pending firms.
        const exact = q && rows.find(r => canonical(r.legal) === q);
        const matched = exact ? [exact] : rows.filter(r => !q || canonical(r.legal).includes(q) ||
            [r.firm?.broker, r.firm?.section].some(value => value && canonical(value).includes(q)));
        const counts = new Map([...labels.keys()].map(k => [k, 0]));
        counts.set("", matched.length);
        for (const row of matched) counts.set(row.status, counts.get(row.status) + 1);
        return {counts, items:matched.filter(r => !state.scope || r.status === state.scope)};
    }

    function table(rows, data, address) {
        const header = ["公示全称", "资格核对日", "收录状态", "已核材料", "主合同", "公告", "修订表", "补充协议",
            "可对比主合同", "主合同索引条数", "官网栏目", "栏目地址", "栏目核对日", "待核线索", "增量状态", "目录截止日", "存档匹配"];
        const lines = rows.map(r => [r.legal, data.registry.checked, labels.get(r.status),
            ...[r.records.length, ...r.counts, r.ready, r.clauses].map(n => r.firm && n !== null ? String(n) : ""),
            r.firm?.section, r.firm && address(r.firm.page), r.firm?.checked,
            r.firm && data.updates === "ok" ? String(r.leads) : "", data.updates === "ok" ? "可用" : "待核", data.asOf,
            r.records.length ? (r.archiveMissing ? "待核" : "已核") : ""]);
        return {header, lines};
    }

    function render({box, data, documents, state, node, button, external, address, offer, encodeTable, open, retry}) {
        const rows = inventory(data, documents);
        if (!rows) {
            node(box, "p", "cl-message", "资格清单与材料目录未能核对，暂停统计。请刷新后重试。");
            return;
        }
        const root = node(box, "section", "cv-panel");
        const head = node(root, "div", "cv-heading");
        const title = node(head, "h3", "", "两融合同收录核查");
        title.tabIndex = -1;
        external(head, "资格公示", data.registry.url, "mc-out");
        node(root, "p", "cv-hint", data.registry.checked + " 核过两融资格的 " + rows.length + " 家中，" +
            data.sources.length + " 家已核官网栏目，" + rows.filter(r => r.records.length).length +
            " 家已有核实材料，其中 " + rows.filter(r => r.counts[0]).length +
            " 家有主合同。只计当前目录，待补不代表券商未公布。");
        node(root, "p", "cv-hint", "至少一版主合同已有条款索引才计入可对比。补充协议、公告和修订表单列。" +
            (data.updates === "ok" ? "待核线索不计入原件。" : "增量线索暂不可用。"));
        if (!documents || rows.some(r => r.archiveMissing)) {
            const warn = node(root, "div", "cv-warning");
            node(warn, "span", "", !documents ? "存档暂时无法读取，已核材料仍可查。"
                : "部分原件未能与目录核对，对应券商的索引及跳转已暂停。请刷新重试。");
            if (!documents) button(warn, "重新读取存档", "cl-action", retry);
        }
        const bar = node(root, "div", "cv-bar");
        const search = node(bar, "input", "cv-input");
        search.type = "search";
        search.placeholder = "全称精确匹配，简称或栏目可模糊查";
        search.setAttribute("aria-label", "检索资格清单");
        search.maxLength = 64;
        search.value = (state.get("q") || "").slice(0,64);
        let scope = labels.has(state.get("scope")) ? state.get("scope") : "";
        let page = Number(state.get("page"));
        if (!Number.isSafeInteger(page) || page < 1) page = 1;
        const reset = button(bar, "清空筛选", "cl-action", () => {
            scope = ""; search.value = ""; update(1); search.focus();
        });
        let items;
        const download = button(bar, "导出清单 CSV", "cl-action", () => {
            const {header, lines} = table(items, data, address);
            offer(encodeTable(header, lines), "两融合同收录核查-" + data.registry.checked);
        });
        const tabs = node(root, "div", "cv-tabs");
        const controls = new Map([...labels.keys()].map(k => [k, button(tabs, "", "cv-tab", () => {
            scope = k; update(1);
        })]));
        const count = node(root, "div", "cv-range");
        count.setAttribute("role", "status");
        const list = node(root, "div", "cv-list");
        const pager = node(root, "nav", "cv-pager");
        pager.setAttribute("aria-label", "资格清单翻页");
        const prev = button(pager, "上一页", "cl-action", () => update(page-1,true));
        const current = node(pager, "span");
        const next = button(pager, "下一页", "cl-action", () => update(page+1,true));
        function card(r) {
            const row = node(list, "article", "cv-row");
            const name = node(row, "div", "cv-name");
            node(name, "h4", "", r.legal);
            const status = node(name, "span", "cv-status", labels.get(r.status));
            status.dataset.stage = r.status;
            const detail = node(row, "div", "cv-detail");
            if (r.firm) {
                const summary = r.counts.map((n,i) => ["主合同", "公告", "修订表", "补充协议"][i] + " " + n);
                node(detail, "p", "", summary.join(" · "));
                const extra = r.leads && data.updates === "ok" ? " · 待核线索 " + r.leads : "";
                node(detail, "p", "cv-hint", (r.ready === null ? "主合同索引待核" : r.ready ?
                    "可对比 " + r.ready + " 版主合同 · 已索引 " + r.clauses + " 条" :
                    r.counts[0] ? "主合同索引待补" : "主合同原件待补") + extra +
                    (r.archiveMissing && !r.counts[0] ? " · 相关材料存档待核" : ""));
                external(detail, r.firm.section, r.firm.page, "mc-out");
                if (r.sample) button(row, "版本演进", "cl-action", () => open(r.sample));
            } else node(detail, "p", "cv-hint", "资格已核，官网发布栏目及原件待核。");
        }
        function update(target, move = false) {
            const q = search.value.trim();
            const filtered = select(rows, {q, scope});
            items = filtered.items;
            const size = 12, pages = Math.max(1,Math.ceil(items.length / size));
            page = Math.max(1,Math.min(target, pages));
            const held = filtered.counts.get("archive");
            const partial = key => held > 0 && (key === "indexed" || key === "original");
            for (const [key, tab] of controls) {
                const n = filtered.counts.get(key);
                tab.setAttribute("aria-pressed", String(scope === key));
                tab.textContent = labels.get(key) + " " + (partial(key) ? n ? "已核 " + n : "待核" : n);
            }
            download.disabled = !items.length;
            reset.disabled = !search.value && !scope && page === 1;
            const start = (page-1)*size;
            count.textContent = (partial(scope) ? "已核符合 " + items.length + " 家 · 另有 " + held + " 家主合同存档待核" :
                "符合 " + items.length + " 家") + (pages > 1 ?
                " · 第 " + (start+1) + "–" + Math.min(start+size, items.length) + " 家" : "");
            list.replaceChildren();
            if (!items.length) node(list, "p", "cv-hint", partial(scope) ?
                "待核的主合同暂不能判断索引状态。请查看存档待核清单。" : "没有匹配的券商，请调整关键词或收录状态。");
            else items.slice(start, start+size).forEach(card);
            pager.hidden = pages <= 1;
            prev.disabled = page <= 1;
            next.disabled = page >= pages;
            current.textContent = page + " / " + pages;
            state.delete("scope"); state.delete("page"); state.delete("q");
            if (q) state.set("q", q);
            if (scope) state.set("scope", scope);
            if (page > 1) state.set("page", String(page));
            const params = new URLSearchParams({view:"contracts",category:"coverage"});
            for (const key of ["q","scope","page"]) if (state.has(key)) params.set(key, state.get(key));
            history.replaceState(null, "", "?" + params);
            if (move) {
                title.focus({preventScroll:true});
                title.scrollIntoView({block:"start"});
            }
        }
        search.addEventListener("input", () => update(1));
        update(page);
    }
    if (typeof module !== "undefined" && module.exports) module.exports = {inventory, select, table};
    else site.ContractCoverage = {render};
})(globalThis);
