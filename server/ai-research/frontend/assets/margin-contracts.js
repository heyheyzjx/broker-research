/* 仅查看已核对业务资格的机构。原文地址由服务端约束，检索和导出只用当前用户收到的材料。 */
(function (site) {
    "use strict";
    const TYPES = {
        contract: "合同文本", notice: "变更公告", comparison: "修订对照", supplement: "补充协议"
    };
    const SIZE = 8;
    const human = value => String(value || "").normalize("NFKC").trim().toLowerCase();
    const cn = (a, b) => a.localeCompare(b, "zh-CN");
    function select(rows, state, firms) {
        const terms = human(state.q).split(/\s+/).filter(Boolean);
        return rows.filter(r => {
            if (state.broker && r.broker !== state.broker) return false;
            if (state.year && (r.published.slice(0, 4) || "undated") !== state.year) return false;
            if (state.kind === "leads" ? r.verified : !r.verified || state.kind && state.kind !== r.kind)
                return false;
            if (!terms.length) return true;
            const text = human([r.broker, firms?.get(r.broker)?.legal, r.title, r.version, TYPES[r.kind], slot(r),
                r.published, r.effective, r.directory?.listed, r.directory?.overview, ...r.topics, r.evidence].join(" "));
            return terms.every(term => text.includes(term));
        }).sort((a, b) => {
            const key = state.sort === "effective" ? "effective" : "published";
            return b[key].localeCompare(a[key]) || b.published.localeCompare(a.published)
                || b.collected.localeCompare(a.collected) || cn(a.broker, b.broker)
                || Number(a.kind !== "notice") - Number(b.kind !== "notice") || cn(a.title, b.title)
                || a.id.localeCompare(b.id);
        });
    }

    function address(href) {
        try {
            const url = new URL(href);
            if (/^https?:$/.test(url.protocol) && !url.username && !url.password && !url.port)
                return url.href;
        } catch { /* Ignore invalid links. */ }
        return "";
    }

    function encodeTable(fields, lines) {
        function quote(raw) {
            let s = String(raw || "");
            if (/^[\s\x00-\x1f\x7f]*[=+\-@＝＋－＠]/.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
            return '"' + s.replaceAll('"', '""') + '"';
        }
        return "\ufeff" + [fields, ...lines].map(line => line.map(quote).join(",")).join("\r\n") + "\r\n";
    }

    const slot = row => row?.attachmentNumber ? "公告附件 " + row.attachmentNumber : "";

    function csv(items, records, firms) {
        const fields = ["券商", "公示全称", "资格核对日", "材料状态", "类别", "标题", "版本标注", "发布日",
            "生效或适用日", "收录日", "原件核对日", "主题", "原文依据", "官网原件", "出处", "关联原件"];
        const withNumbers = items.some(r => r.attachmentNumber ||
            r.related.some(key => records.get(key)?.attachmentNumber));
        if (withNumbers) fields.push("公告内附件序号", "关联原件定位");
        const hasDates = items.some(r => r.directory);
        if (hasDates) fields.push("明细目录列示日期", "栏目首页列示日期", "目录核对日", "明细目录", "栏目首页");
        const lines = items.map(r => {
            const firm = firms.get(r.broker);
            return [r.broker, firm.legal, firm.qualified, r.verified ? "已核原件" : "待核线索",
                TYPES[r.kind], r.title, r.version, r.published, r.effective, r.collected, r.checked,
                r.topics.join("、"), r.evidence, address(r.url), address(r.source),
                r.related.map(id => address(records.get(id)?.url)).filter(Boolean).join(" | "),
                ...(withNumbers ? [r.attachmentNumber || "", r.related.map(id => {
                    const other = records.get(id);
                    return slot(other) || other?.title;
                }).join(" | ")] : []),
                ...(hasDates ? [r.directory?.listed, r.directory?.overview, r.directory?.checked,
                    address(r.directory?.index), address(r.directory?.front)] : [])];
        });
        return encodeTable(fields, lines);
    }

    function coverage(registry, firms, counts) {
        const fields = ["公示全称", "资格核对日", "收录状态", "官网栏目", "栏目地址", "栏目核对日",
            "合同文本", "变更公告", "修订对照", "补充协议", "待核线索"];
        const rows = [...firms.values()].map(f => {
            const n = counts.get(f.broker);
            return [f.legal, registry.checked, n.contract ? "已收录合同文本" : n.published ?
                "仅有其他原件" : "已核栏目，原件待补", f.section, address(f.page), f.checked,
                ...Object.keys(TYPES).map(k => String(n[k])), String(n.leads)];
        });
        for (const name of registry.unmatched)
            rows.push([name, registry.checked, "官网栏目待核", ...Array(fields.length - 3).fill("")]);
        return encodeTable(fields, rows.sort((a, b) => cn(a[0], b[0])));
    }

    function node(parent, tag, className, text) {
        const e = document.createElement(tag);
        if (className) e.className = className;
        if (text != null) e.textContent = text;
        parent.append(e);
        return e;
    }
    function button(parent, label, cls, run) {
        const e = node(parent, "button", cls, label);
        e.type = "button";
        e.onclick = run;
        return e;
    }
    function external(parent, title, href, cls) {
        const url = address(href);
        if (!url) return;
        const a = node(parent, "a", cls, title + " ↗");
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.referrerPolicy = "no-referrer";
        a.href = url;
        a.title = title + " · " + new URL(url).hostname + "（在新窗口打开）";
    }
    function field(parent, name, choices, value) {
        const e = node(parent, "select", "mc-select");
        e.setAttribute("aria-label", name);
        for (const [key, label] of choices) node(e, "option", "", label).value = key;
        e.value = value;
        return e;
    }
    function mount(host, data, signal) {
        const {records, sources} = data;
        const byId = new Map(records.map(r => [r.id, r]));
        const firms = new Map(sources.map(r => [r.broker, r]));
        const publication = records.filter(r => r.verified);
        const names = [...firms.keys()];
        const counts = new Map(names.map(n => [n, {published: 0, leads: 0,
            contract: 0, notice: 0, comparison: 0, supplement: 0}]));
        for (const r of records) {
            const n = counts.get(r.broker);
            if (r.verified) {
                n.published++;
                n[r.kind]++;
            } else n.leads++;
        }
        names.sort((a, b) => Number(!counts.get(a).published) - Number(!counts.get(b).published) || cn(a, b));
        const tabs = [["", "全部原件"], ...Object.entries(TYPES), ["leads", "待核线索"]];
        const years = [...new Set(records.filter(r => r.published).map(r => r.published.slice(0, 4)))].sort().reverse();
        const options = [["", "全部发布年份"], ...years.map(y => [y, y + " 年发布"])];
        if (records.some(r => !r.published)) options.push(["undated", "未注明发布日"]);
        const route = new URLSearchParams(location.search);
        const params = route.get("category") === "coverage" ? new URLSearchParams() : route;
        const state = {
            broker: firms.has(params.get("mode")) ? params.get("mode") : "",
            q: (params.get("q") || "").slice(0, 96),
            year: options.find(([id]) => id === params.get("scope"))?.[0] || "",
            kind: tabs.find(([id]) => id === params.get("tab"))?.[0] || "",
            sort: params.get("sort") === "effective" ? "effective" : "",
            page: Math.max(1, Math.trunc(Number(params.get("page")) || 1))
        };
        host.replaceChildren();
        const root = node(host, "section", "mc-root");
        root.setAttribute("aria-label", "两融合同与变更动态");
        const head = node(root, "div", "mc-intro");
        const title = node(head, "div", "mc-heading");
        node(title, "h2", "", "两融合同");
        const contractCount = [...counts.values()].filter(n => n.contract).length;
        const noticeCount = publication.filter(r => r.kind === "notice").length;
        node(title, "span", "mc-summary", `${contractCount} 家有合同文本 · ${noticeCount} 份变更公告`);
        const info = node(head, "details", "mc-help");
        node(info, "summary", "", "收录范围与日期");
        node(info, "p", "", "只纳入证券业协会公示具有融资融券资格的机构。按官网原件核对，保留历史版本。未找到仅说明本次查到的材料有限。");
        node(info, "p", "", "发布日取自官网，生效或适用日以原文明确表述为准。未注明的日期留空。适用版本请核对本人签约记录和券商最新公告。");
        node(info, "p", "", "待核线索来自已收录的公开官网动态，单独展示。搜索范围包括券商、材料标题、版本、日期、主题与所列原文依据。");
        if (data.registry) {
            const {checked, total, qualified, review, unmatched, url} = data.registry;
            node(info, "p", "", checked + " 核对公示名单 " + total + " 家，确认两融资格 " + qualified +
                " 家，资格待核 " + review + " 家。已匹配官网栏目 " + sources.length + " 家。");
            if (unmatched.length) {
                const todo = node(info, "details", "mc-todo");
                node(todo, "summary", "", "官网栏目待核 · " + unmatched.length + " 家");
                node(todo, "p", "", unmatched.join("、"));
            }
            const actions = node(info, "div", "mc-coverage-actions");
            external(actions, "证券公司基本信息公示", url, "mc-out");
            if (qualified) button(actions, "导出已核两融资格券商清单", "mc-cover", () =>
                offer(coverage(data.registry, firms, counts), "两融合同收录范围-" + checked));
        }
        if (data.updates === "unavailable") {
            node(root, "p", "mc-warn", "暂时无法读取新增公告线索，仍可查看已核原件。").setAttribute("role", "status");
        }
        if (!sources.length) {
            node(root, "p", "mc-empty", "暂无已核实资格并匹配官网的券商。");
            return;
        }
        const nav = node(root, "div", "cl-nav");
        nav.setAttribute("role", "group");
        nav.setAttribute("aria-label", "两融合同视图");
        const box = node(root, "div", "cl-pane");
        const tools = node(root, "div", "mc-tools");
        const input = node(tools, "input", "mc-search");
        input.setAttribute("aria-label", "搜索合同与变更");
        input.type = "search";
        input.placeholder = "搜券商、合同名称、条款关键词…";
        input.maxLength = 96;
        input.value = state.q;
        const broker = field(tools, "按券商筛选", [["", "全部券商"], ...names.map(n => [n, n])], state.broker);
        const year = field(tools, "发布年份", options, state.year);
        const sort = field(tools, "日期排序", [["", "按发布日降序"], ["effective", "按生效日降序"]], state.sort);
        const reset = button(tools, "重置", "mc-reset", clear);
        const layout = node(root, "div", "mc-layout");
        const rail = node(layout, "aside", "mc-rail");
        const railHead = node(rail, "div", "mc-rail-head");
        node(railHead, "strong", "", "券商目录");
        node(railHead, "span", "", "原件总数");
        const railList = node(rail, "div", "mc-rail-list");
        const links = new Map();
        for (const name of ["", ...names]) {
            const b = button(railList, "", "mc-firm", () => setBroker(name));
            node(b, "span", "", name || "全部券商");
            node(b, "span", "mc-count", name ? counts.get(name).published : publication.length);
            links.set(name, b);
        }
        const main = node(layout, "div", "mc-main");
        const tabsEl = node(main, "div", "mc-tabs");
        tabsEl.setAttribute("role", "group");
        tabsEl.setAttribute("aria-label", "材料类别");
        const filters = new Map(tabs.map(([id, label]) => {
            const tab = button(tabsEl, label, "mc-tab", () => { state.kind = id; update(); });
            return [id, {tab, number: node(tab, "span", "mc-num")}];
        }));
        const chosen = node(main, "div", "mc-chosen");
        const bar = node(main, "div", "mc-bar");
        const summary = node(bar, "span", "mc-results");
        summary.setAttribute("role", "status");
        summary.tabIndex = -1;
        const download = button(bar, "导出 CSV", "mc-save", save);
        const list = node(main, "div", "mc-rows");
        const pager = node(main, "nav", "mc-pages");
        pager.setAttribute("aria-label", "合同翻页");
        let filtered;
        function clear() {
            Object.assign(state, {broker: "", kind: "", q: "", sort: "", year: ""});
            input.value = broker.value = sort.value = year.value = "";
            update();
        }
        function setBroker(value) {
            state.broker = broker.value = value;
            update();
        }
        function save() {
            if (signal.aborted || !filtered.length) return;
            offer(csv(filtered, byId, firms), "两融合同-" + (state.kind === "leads" ? "待核线索-" : "") + data.asOf);
        }
        function offer(body, filename) {
            if (signal.aborted) return;
            const href = URL.createObjectURL(new Blob([body], {type: "text/csv;charset=utf-8"}));
            const link = node(root, "a");
            link.href = href;
            link.download = filename + ".csv";
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(href), 1500);
        }
        function showSource() {
            chosen.replaceChildren();
            const firm = firms.get(state.broker);
            chosen.hidden = !firm && state.kind !== "leads";
            if (firm) {
                const line = node(chosen, "div", "mc-line");
                node(line, "strong", "", firm.legal);
                node(line, "span", "", "融资融券资格核对于 " + firm.qualified);
                external(line, firm.section, firm.page, "mc-out");
            }
            if (state.kind === "leads") {
                node(chosen, "p", "", data.updates === "ok"
                    ? "下列线索尚未核对原件，不能据此判断合同已经变更。"
                    : data.updates === "disabled" ? "此环境未接入官网动态。" : "新增线索暂不可用。");
            }
        }
        function draw(r) {
            const el = node(list, "article", "mc-item");
            const date = node(el, "div", "mc-date");
            node(date, "span", "", r.published ? "发布" : r.collected ? "收录" : "发布日");
            node(date, "b", "", r.published || r.collected || "未注明");
            if (r.effective) node(date, "span", "mc-effective", r.effective + (r.effective > data.asOf ? " 起适用" : " 生效或适用"));
            const item = node(el, "div", "mc-body");
            const meta = node(item, "div", "mc-meta");
            if (state.broker) node(meta, "strong", "", r.broker);
            else {
                const go = button(meta, r.broker, "mc-choose", () => setBroker(r.broker));
                go.title = "只看" + r.broker + "的资料";
            }
            node(meta, "span", "mc-kind mc-" + r.kind, TYPES[r.kind]);
            if (!r.verified) node(meta, "span", "mc-pending", "待核");
            if (r.attachmentNumber) node(meta, "span", "mc-version", slot(r));
            if (r.version) node(meta, "span", "mc-version", r.version);
            const h = node(item, "h3");
            external(h, r.title, r.url, "mc-title");
            if (r.directory) {
                const p = r.directory;
                const proof = node(item, "div", "cl-date-proof");
                node(proof, "strong", "", "目录列示 · 发布与生效日期待核");
                const refs = node(proof, "div", "mc-links");
                external(refs, "明细目录 " + p.listed, p.index, "mc-out");
                external(refs, "栏目首页 " + p.overview, p.front, "mc-out");
            }
            if (r.evidence) node(item, "blockquote", "mc-evidence", r.evidence);
            if (r.topics.length) node(item, "div", "mc-topics", r.topics.join("  ·  "));
            const refs = node(item, "div", "mc-links");
            if (r.verified) {
                button(refs, "版本与存档", "cl-link", () => library.open("history", r));
                if (["contract", "supplement"].includes(r.kind))
                    button(refs, "条款对比", "cl-link", () => library.open("compare", r));
            }
            for (const id of r.related) {
                const link = byId.get(id);
                if (link?.verified && link.broker === r.broker)
                    external(refs, [TYPES[link.kind], link.version, slot(link)].filter(Boolean).join(" "), link.url, "mc-related");
            }
            if (r.source && r.source !== r.url) external(refs, "官网出处", r.source, "mc-out");
            if (r.checked) node(refs, "span", "mc-check", "核对 " + r.checked);
        }
        function update(page = 1, move = false) {
            if (signal.aborted) return;
            const originals = select(records, {...state, kind: ""}, firms);
            const leads = select(records, {...state, kind: "leads"}, firms);
            filtered = state.kind === "leads" ? leads : state.kind ? originals.filter(r => r.kind === state.kind) : originals;
            const pages = Math.max(1, Math.ceil(filtered.length / SIZE));
            state.page = Math.min(page, pages);
            const url = new URLSearchParams({view: "contracts"});
            for (const [key, value] of [["mode", state.broker], ["tab", state.kind], ["q", state.q],
                    ["sort", state.sort], ["scope", state.year], ["page", state.page > 1 && state.page]]) if (value) url.set(key, value);
            history.replaceState(null, "", "?" + url);
            for (const [name, el] of links) el.setAttribute("aria-pressed", String(name === state.broker));
            for (const [key, values] of filters) {
                values.tab.setAttribute("aria-pressed", String(state.kind === key));
                values.number.textContent = key === "leads" ? leads.length : key ?
                    originals.filter(r => r.kind === key).length : originals.length;
            }
            showSource();
            const from = (state.page - 1) * SIZE;
            const current = filtered.slice(from, from + SIZE);
            const firmsFound = new Set(filtered.map(r => r.broker)).size;
            summary.textContent = `${firmsFound} 家券商 · ${filtered.length} 份材料` +
                (pages > 1 ? ` · 第 ${from + 1}–${from + current.length} 份` : "");
            download.disabled = !filtered.length;
            reset.disabled = !state.broker && !state.q && !state.kind && !state.sort && !state.year && state.page === 1;
            list.replaceChildren();
            current.forEach(draw);
            if (!current.length) {
                const empty = node(list, "div", "mc-empty");
                node(empty, "p", "", state.kind === "leads" && data.updates !== "ok"
                    ? "当前无法确认是否有新线索。" : "当前条件下暂无材料，可调整筛选或前往券商官网核对。");
                if (!reset.disabled) button(empty, "清空筛选", "mc-reset", clear);
            }
            pager.replaceChildren();
            if (pages > 1) {
                button(pager, "上一页", "", () => update(state.page - 1, true)).disabled = state.page === 1;
                node(pager, "span", "", `${state.page} / ${pages}`);
                button(pager, "下一页", "", () => update(state.page + 1, true)).disabled = state.page === pages;
            }
            if (previousBroker !== state.broker) {
                previousBroker = state.broker;
                revealBroker();
            }
            if (move) {
                summary.focus({preventScroll: true});
                summary.scrollIntoView({block: "center"});
            }
        }
        input.oninput = () => { state.q = input.value; update(); };
        broker.onchange = () => setBroker(broker.value);
        year.onchange = () => { state.year = year.value; update(); };
        sort.onchange = () => { state.sort = sort.value; update(); };
        // Keep the selected firm within the visible part of this list. Do not scroll the page
        // or move focus on searches, deep links, or switching from the mobile selector.
        function revealBroker() {
            const active = links.get(state.broker);
            if (!active || !railList.clientHeight) return;
            const available = window.innerHeight - railList.getBoundingClientRect().top - 20;
            railList.style.setProperty("--mc-available", Math.max(160, Math.floor(available)) + "px");
            const height = railList.clientHeight;
            const top = active.offsetTop - railList.scrollTop;
            if (top < 0 || top + active.offsetHeight > height)
                railList.scrollTop = active.offsetTop - (height - active.offsetHeight) / 2;
        }
        let previousBroker;
        window.addEventListener("resize", revealBroker, {signal});
        info.addEventListener("toggle", revealBroker, {signal});
        const restore = () => { update(state.page); revealBroker(); };
        const directory = [tools, layout];
        if (site.ContractGrid?.build && site.ContractQuestions && site.ContractConditions)
            directory.push(button(title,"按问题查合同","cl-action cq-open",()=>library.questions()));
        const library = site.ContractLibrary.setup({root, nav, box, directory, initial: route, sources: firms, asOf: data.asOf, catalog: data, address,
            selectedBroker: () => state.broker, restore, signal, node, button, field, external, TYPES, encodeTable, offer});
    }
    if (typeof module !== "undefined" && module.exports) module.exports = {address, select, csv};
    else site.MarginContracts = {mount};
})(globalThis);
