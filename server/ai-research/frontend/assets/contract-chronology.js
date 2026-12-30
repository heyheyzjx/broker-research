/* Opt-in review of adjacent main contracts for a single legal entity.
 * Sequence dates describe the archived sources, never legal succession. */
(function(site) {
    "use strict";
    const sources = {published:"发布日", effective:"生效或适用日", directory:"明细目录日期"};
    const kinds = ["parallel", "moved", "unpaired", "layout", "same"];

    // A missing index and a date collision are barriers, not versions to skip.
    // Do not compare dates from two unrelated directory pages or date types.
    function plan(archive, legal) {
        if (!legal) throw Error("缺少公示全称");
        const tracks = new Map(), excluded = [], seen = new Set();
        let total = 0;
        for (const doc of archive) {
            if (!doc.id || seen.has(doc.id)) throw Error("存档编号异常");
            seen.add(doc.id);
            if (doc.legal !== legal || doc.kind !== "contract") continue;
            total++;
            if (doc.retained) {
                excluded.push({doc, reason:"同址旧存档"});
                continue;
            }
            const type = doc.published ? "published" : doc.effective ? "effective" : "directory";
            const date = type === "directory" ? doc.directory?.listed : doc[type];
            const index = type === "directory" ? doc.directory?.index : "";
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
                new Date(date).toISOString().slice(0,10) !== date || (type === "directory" && !index)) {
                excluded.push({doc, reason:"日期依据不足"});
                continue;
            }
            const key = type + ":" + index;
            if (!tracks.has(key)) tracks.set(key, new Map());
            const dates = tracks.get(key);
            if (!dates.has(date)) dates.set(date, []);
            dates.get(date).push({doc, type, date});
        }
        const steps = [];
        const included = new Set();
        for (const dates of tracks.values()) {
            let last = null;
            const eligible = [];
            for (const date of [...dates.keys()].sort()) {
                const group = dates.get(date);
                const item = group[0];
                if (group.length > 1 || item.doc.state !== "indexed" || !(item.doc.count > 0)) {
                    for (const {doc} of group) excluded.push({doc, reason:group.length > 1 ? "同日多份" : "缺少条款索引"});
                    last = null;
                    continue;
                }
                eligible.push(item.doc);
                if (last) {
                    steps.push({older:last, newer:item});
                    included.add(last.doc);
                    included.add(item.doc);
                }
                last = item;
            }
            for (const doc of eligible) {
                if (!included.has(doc)) excluded.push({doc, reason:"无同口径相邻版本"});
            }
        }
        steps.sort((a,b) => b.newer.date.localeCompare(a.newer.date) || a.newer.doc.id.localeCompare(b.newer.doc.id));
        return {steps, excluded, total, included: included.size};
    }

    // Resolve each required index once. Nothing is published until all pairs reconcile.
    async function load(steps, read, pairs, valid) {
        const cache = new Map(), result = [];
        for (const {older, newer} of steps) {
            const versions = [];
            for (const {doc} of [older, newer]) {
                if (!valid()) return;
                if (!cache.has(doc.id)) {
                    const version = await read(doc);
                    if (!valid()) return;
                    const clauses = version.parts.map(p => p.items[0]);
                    if (clauses.length !== doc.count) throw Error("条款数量不一致");
                    cache.set(doc.id, clauses);
                }
                versions.push(cache.get(doc.id));
            }
            result.push({older, newer, rows:pairs(...versions)});
        }
        return result;
    }

    function summarize(versions, query, select) {
        return versions.map(({older, newer, rows}) => {
            const matches = select(rows, "all", query);
            const counts = Object.fromEntries(kinds.map(kind => [kind, 0]));
            for (const row of matches) counts[row.kind]++;
            const attention = counts.parallel + counts.moved + counts.unpaired;
            return {older, newer, counts, attention, matched:matches.length, total:rows.length};
        });
    }

    function table(items, query, labels) {
        const fields = ["公示全称", "关键词", "日期口径",
            ...["基准", "对照"].flatMap(side => ["版本", "排序日", "发布日", "生效或适用日", "明细目录", "存档编号", "原件"]
                .map(name => side + name)),
            "对照项数", "匹配项数", "优先核对", ...kinds.map(k => labels[k])];
        const side = ({doc, type, date}) => [doc.version, date, doc.published, doc.effective,
            type === "directory" ? doc.directory.index : "", doc.id, doc.url];
        const lines = items.map(({older, newer, counts, attention, matched, total}) => [
            newer.doc.legal, query, sources[newer.type], ...side(older), ...side(newer),
            ...[total, matched, attention, ...kinds.map(k => counts[k])].map(String)
        ]);
        return {fields, lines};
    }

    function open(options) {
        const {box, node, button, message, read, offer, encodeTable, caption, valid, labels, pairs, select,
            archive, legal, current, remember, choose, retry} = options;
        const shell = node(box, "div", "ch-archive");
        const hint = node(shell, "p", "cl-hint", "正在逐份核对主合同条款…");
        function show(versions) {
            const bar = node(shell, "div", "cl-heading ce-tools");
            const form = node(bar, "form", "cl-search");
            const input = node(form, "input");
            input.type = "search";
            input.maxLength = 48;
            input.placeholder = "章名、条号或正文，如展期";
            input.setAttribute("aria-label", "在历版主合同中查找");
            input.value = current.query;
            node(form,"button","cl-action","查找").type = "submit";
            button(form, "清空", "", () => search(""));
            const download = button(bar, "导出历版汇总", "cl-action", () => {
                if (!valid()) return;
                const {fields, lines} = table(items, current.query, labels);
                offer(encodeTable(fields, lines), "历版变动汇总");
            });
            const applied = node(shell, "div", "cl-note");
            const topics = node(shell, "div", "cl-topics");
            for (const word of ["展期", "利率", "追加担保", "强制平仓", "还款", "通知"])
                button(topics, word, "cl-topic", () => search(word));
            const out = node(shell, "div", "ch-results");

            let items = [];
            function search(value) {
                if (!valid()) return;
                current.query = value.trim().slice(0,48);
                input.value = current.query;
                out.hidden = false;
                download.disabled = false;
                remember();
                items = summarize(versions, current.query, select);
                out.replaceChildren();
                const hit = items.filter(step => step.matched).length;
                applied.textContent = (current.query ? "已查找「" + current.query + "」" : "全部条款") +
                    " · 匹配 " + hit + " / " + items.length + " 组，汇总保留零匹配的版本。";
                for (const item of items) {
                    const {older, newer, attention, counts, matched} = item;
                    const row = node(out, "section", "ch-step");
                    const head = node(row, "div", "ch-dates");
                    node(head, "small", "cl-note", sources[newer.type]);
                    node(head, "strong", "", older.date + " → " + newer.date);
                    node(head, "span", "cl-note", (older.doc.version || "未标版本") +
                        " → " + (newer.doc.version || "未标版本"));
                    const actions = node(row, "div", "ch-counts");
                    for (const scope of ["attention", ...kinds]) {
                        const n = scope === "attention" ? attention : counts[scope];
                        const label = labels[scope] + " " + n;
                        const b = button(actions,label,scope === "attention" ? "cl-action" : "",
                            () => { if (valid()) choose(item, scope); });
                        b.disabled = !n;
                        b.setAttribute("aria-label", older.date + " 至 " + newer.date + " " + label);
                    }
                    const link = button(row, "查看两版 " + matched + " 项", "cl-link",
                        () => { if (valid()) choose(item, "all"); });
                    link.disabled = !matched;
                }
            }
            input.oninput = () => {
                download.disabled = input.value.trim() !== current.query;
                out.hidden = download.disabled;
                if (download.disabled) applied.textContent = "关键词已修改，点查找后更新下方结果。";
                else search(current.query);
            };
            form.onsubmit = e => { e.preventDefault(); search(input.value); };
            search(current.query);
        }

        async function start() {
            const report = plan(archive, legal);
            node(shell, "p", "cl-note", legal + " · " + report.total + " 份主合同，" +
                report.included + " 份可按同一日期口径对照，共 " + report.steps.length + " 组。");
            node(shell, "p", "cl-note", "优先核对包含同号文字差异、条号或章节变化与待配对项。点击数量查看两版原文。相邻仅指本库同一日期口径下的相邻存档，不推定合同效力或继承关系。");
            if (report.excluded.length) {
                const more = node(shell, "details", "ch-excluded");
                node(more, "summary", "", "未纳入 " + report.excluded.length + " 份");
                for (const {doc, reason} of report.excluded)
                    node(more, "div", "cl-note", caption(doc) + " · " + doc.title + " · " + reason);
            }
            if (!report.steps.length) {
                hint.textContent = "没有可按同一口径排序的相邻主合同，可以返回整版对照手动选取。";
                return;
            }
            const versions = await load(report.steps, read, pairs, valid);
            if (!valid()) return;
            hint.remove();
            show(versions);
        }
        start().catch(error => {
            if (!valid()) return;
            shell.replaceChildren();
            if (error?.staleReading) {
                message(shell, "目录与正文版本不一致，请刷新后核对。");
                button(shell, "刷新页面", "cl-action", () => location.reload());
            } else {
                message(shell, "历版条款未能全部核对，暂不显示统计。");
                button(shell,"重新核对","cl-action",retry);
            }
        });
    }

    if (typeof module !== "undefined" && module.exports) module.exports = {plan, load, summarize, table};
    else site.ContractChronology = {open};
})(globalThis);
