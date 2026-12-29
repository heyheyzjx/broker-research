/* Optional cross-check from the practices desk. Contract evidence stays separate. */
(function (site) {
    "use strict";
    const base = "/api/broker/margin-contracts/library";
    const suggestions = {
        collateral:"担保物转出", credit:"授信与额度", debt:"合约期限", extension:"展期续期",
        repay:"还款还券", estimate:"保证金比例与余额", fees:"利率与费用", risk:"维持担保比例"
    };
    const labels = {
        unknown:"未找到同名机构", ambiguous:"归属待核对", unindexed:"尚无可检索材料",
        empty:"专题未命中", found:"有对应原文"
    };
    const kind = {contract:"主合同", supplement:"补充协议", amendment:"修订表"};
    const relation = "合同独立检索，须核对版本与适用期，不能证明具体客户端功能或当期适用性";
    const order = "按发布日期倒序，缺失时参考适用日，旧存档靠后";
    const subjectPath = (topic, name) => "/broker-margin.html?" + new URLSearchParams({
        view:"contracts", category:"search", mode:"subject", topic, tag:name
    });
    const indexed = d => d.state === "indexed" && d.count > 0 || !d.retained && d.amendmentCount > 0;
    const id = value => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
    const firm = full => full.replace(/(?:股份有限公司|有限责任公司|有限公司)$/, "");

    // A product label or group name alone must not attribute another company's contract.
    function associate(docs, picked, matches) {
        if (!Array.isArray(picked) || picked.length < 1 || picked.length > 4 ||
            new Set(picked).size !== picked.length || picked.some(b => typeof b !== "string" || !b)) throw Error();
        if (!Array.isArray(docs) || docs.some(d => !id(d.id) || typeof d.legal !== "string" ||
            !d.legal || typeof d.broker !== "string" || !d.broker)) throw Error();
        return picked.map(broker => {
            const list = docs.filter(d => d.broker === broker);
            const result = {broker, legal:"", total:0, hits:[], status:"unknown"};
            if (!list.length) return result;
            const full = list[0].legal;
            if (!/^.+证券$/.test(broker) || firm(full) !== broker || full === broker ||
                docs.some(d => (d.broker === broker) !== (d.legal === full))) {
                result.status = "ambiguous";
                return result;
            }
            result.legal = full;
            const usable = new Set(list.filter(indexed).map(d => d.id));
            result.total = usable.size;
            result.hits = matches.filter(r => r.doc.legal === full && r.doc.broker === broker && usable.has(r.doc.id));
            result.status = !usable.size ? "unindexed" : result.hits.length ? "found" : "empty";
            return result;
        });
    }

    function combine(search, picked, library, topic, reply) {
        const {documents, searchKey} = library;
        const date = doc => doc.published || doc.effective || "";
        const ordered = [...documents].sort((a,b) =>
            Number(!!a.retained) - Number(!!b.retained) || date(b).localeCompare(date(a)));
        const matches = search.forSubject(ordered, searchKey, topic, reply);
        const firms = associate(ordered, picked, matches);
        return {firms, topic, words:reply.words, checked:library.checked};
    }

    function exportRows(search, scene, report, encode) {
        const {firms, topic, words, checked} = report;
        const all = firms.flatMap(r => r.hits);
        return search.csv(all, topic, (head, rows) => {
            const table = [["对读场景","所选机构","合同核对","库内核对日","同名机构可检索份数","口径","材料排序", ...head]];
            let position = 0;
            for (const r of firms) {
                const verified = r.status !== "unknown" && r.status !== "ambiguous";
                const prefix = [scene.name, r.broker, labels[r.status], checked, verified ? r.total : "", relation, order];
                if (!r.hits.length) {
                    const cells = Array(head.length).fill("");
                    cells[0] = topic;
                    cells[1] = words.join("、");
                    cells[head.indexOf("公示全称")] = r.legal;
                    table.push([...prefix, ...cells]);
                }
                for (const _ of r.hits) table.push([...prefix, ...rows[position++]]);
            }
            if (position !== rows.length) throw Error();
            return encode(table);
        }, words);
    }

    function mount(box, ctx) {
        const {el, button, link, select, scene, picked, search, read, signal, download, encode} = ctx;
        const controls = el(box, "div", "", "pc-contract-fields");
        const choices = [["","选择合同专题"], ...search.subjects.map(s => [s,s])];
        const picker = select(controls, "合同核对专题", choices, suggestions[scene.key] || "");
        const save = button(controls, "导出合同核对", () => {
            if (!report || signal.aborted) return;
            download(scene.name + "-" + report.topic + "-合同核对", exportRows(search, scene, report, encode));
        });
        save.disabled = true;
        const status = el(box, "p", "", "pc-note");
        status.setAttribute("role", "status");
        const results = el(box, "div", "", "pc-contract-results");
        let report, pending;
        const cancel = () => pending?.abort();
        signal.addEventListener("abort", cancel, {once:true});

        function article(list, row) {
            const {doc, hit, group} = row;
            const item = el(list, "li");
            const header = el(item, "div", "", "pc-contract-place");
            el(header, "strong", (doc.retained ? "旧存档 · " : "") + kind[group] + " · " + search.position(hit));
            link(header, "下载原件", base + "/" + doc.id + "/file");
            el(item, "p", [doc.title, doc.version, doc.published ? doc.published + " 发布" : "",
                doc.effective ? doc.effective + " 适用" : "适用日待核"].filter(Boolean).join(" · "), "pc-note");
            if (group === "amendment") {
                if (hit.before) el(item, "p", "修订前 · " + hit.before);
                if (hit.after) el(item, "p", "修订后 · " + hit.after);
                if (!hit.before || !hit.after) el(item, "p", "仅列命中一侧，另一侧请核对原表。", "pc-note");
            } else {
                el(item, "p", hit.snippet);
                const hint = search.outlineHint(doc, hit);
                if (hint) el(item, "p", hint, "pc-warning");
            }
        }

        function groupView(r) {
            const block = el(results, "article");
            const top = el(block, "div", "", "pc-contract-place");
            el(top, "strong", r.broker);
            if (!r.hits.length) {
                el(top, "span", labels[r.status]);
                if (r.legal) el(block, "p", r.legal + " · 可检索 " + r.total + " 份", "pc-note");
                if (r.status === "ambiguous") el(block, "p", "机构简称和归档法人尚未一一对应。", "pc-note");
                return;
            }
            const rows = r.hits;
            const files = new Set(rows.map(x => x.doc.id)).size;
            const changes = rows.filter(x => x.group === "amendment").length;
            link(top, "到合同库查看", subjectPath(report.topic, r.broker));
            el(block, "p", r.legal, "pc-note");
            el(block, "p", "命中 " + files + " / " + r.total + " 份 · 正文 " + (rows.length - changes) +
                " 条 · 修订 " + changes + " 行");
            const list = el(block, "ol");
            let shown = 0;
            const more = button(block, "", () => {
                const next = shown;
                reveal(5);
                const row = list.children[next];
                row.tabIndex = -1;
                row.focus();
            }, "pc-text");
            function reveal(n) {
                const end = Math.min(shown + n, rows.length);
                while (shown < end) article(list, rows[shown++]);
                more.textContent = "继续查看 · 还剩 " + (rows.length - shown) + " 条";
                more.hidden = shown === rows.length;
            }
            reveal(1);
        }

        async function reload() {
            cancel();
            const topic = picker.value;
            report = null;
            save.disabled = true;
            results.replaceChildren();
            if (!topic || signal.aborted) {
                status.textContent = "选择一个专题核对已选机构的合同和修订表。";
                return;
            }
            const request = pending = new AbortController();
            const current = () => !signal.aborted && !request.signal.aborted && box.isConnected;
            status.textContent = "正在核对存档与检索结果…";
            try {
                const library = await read(base, request.signal);
                if (!current()) return;
                if (Array.isArray(library.documents) && !library.documents.length) {
                    status.textContent = "合同库尚无可查存档。";
                    return;
                }
                const reply = await read(base + "?subject=" + encodeURIComponent(topic), request.signal);
                if (!current()) return;
                report = combine(search, picked, library, topic, reply);
                status.textContent = "合同库核对日 " + report.checked + " · 检索词命中其一即可（" + report.words.join("、") +
                    "）。只按所选机构和专题核对，含历史版。上方日期和来源只筛做法。" +
                    order + "。命中不能证明功能已上线或合同当前适用。";
                for (const r of report.firms) groupView(r);
                save.disabled = false;
            } catch (err) {
                if (!current()) return;
                cancel();
                results.replaceChildren();
                report = null;
                if (err?.status === 403) status.textContent = "当前账号没有合同库访问权限。";
                else if (err?.status === 422) {
                    status.textContent = "专题不可用或结果过多，请到合同库按关键词检索。";
                    link(results, "合同库关键词检索", "/broker-margin.html?view=contracts&category=search");
                } else {
                    status.textContent = "合同库暂时不可用或版本已更新，请重新核对。";
                    button(results, "重新核对", reload, "pc-text");
                }
            }
        }
        picker.onchange = reload;
        reload();
    }

    const api = {mount, associate, combine, exportRows, subjectPath};
    if (typeof module === "object" && module.exports) module.exports = api;
    else site.PracticeContracts = api;
})(globalThis);
