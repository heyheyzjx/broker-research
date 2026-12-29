/* Only transcribed rows tied to the currently authorised archive are shown here. */
(function (site) {
    "use strict";
    const topics = ["展期", "保证金", "维持担保比例", "强制平仓", "利率", "还款", "违约", "通知"];
    const compact = text => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    const unique = rows => new Set(rows.map(r => r.doc.legal)).size;
    const position = r => (r.page ? "PDF 第 " + r.page + " 页 · " : "") +
        "表 " + r.table + " · 行 " + r.row;
    const short = text => text.length > 42 ? text.slice(0, 41) + "…" : text;

    // PDF cells often wrap a CJK word in different places on the two sides.
    // Never join numbers or Latin tokens. The plain view and CSV keep all breaks.
    function displayed(text, isPDF) {
        if (!isPDF) return text;
        return text.replace(/(\p{Script=Han})([ \n]+)(?=\p{Script=Han})/gu,
            (match, first, space) => space.includes("\n") ? first : match);
    }

    function join(docs, response) {
        // Never use download URLs, titles or display identities from the secondary response.
        const tables = response.documents;
        if (!Array.isArray(tables) || tables.length !== docs.length) throw Error();
        const byId = new Map(tables.map(item => [item.id, item]));
        if (byId.size !== tables.length || new Set(docs.map(d => d.id)).size !== docs.length) throw Error();
        const result = [];
        for (const doc of docs) {
            const item = byId.get(doc.id), t = item?.table;
            if (doc.retained || !["comparison","notice"].includes(doc.kind) ||
                !/^[a-f0-9]{64}$/.test(doc.amendmentKey) || doc.amendmentKey !== item?.amendmentKey ||
                !Array.isArray(t?.rows) || !t.rows.length || t.rows.length !== doc.amendmentCount ||
                ![t.beforeHeading,t.afterHeading].every(s => typeof s === "string" && s.trim()) ||
                t.beforeColumn === t.afterColumn ||
                ![t.beforeColumn,t.afterColumn].every(n => Number.isInteger(n) && n > 0)) throw Error();
            const explained = Object.hasOwn(t, "noteHeading") || Object.hasOwn(t, "noteColumn");
            if (explained && (doc.kind !== "comparison" || doc.fileType !== "xlsx" ||
                t.beforeHeading.replace(/\s/g, "") !== "原合同条款" ||
                t.afterHeading.replace(/\s/g, "") !== "修改后合同条款" || t.noteHeading !== "修订说明" ||
                ![t.beforeColumn,t.afterColumn,t.noteColumn].every(n => Number.isInteger(n) && n >= 1 && n <= 32) ||
                new Set([t.beforeColumn,t.afterColumn,t.noteColumn]).size !== 3)) throw Error();
            const seen = new Set();
            for (const r of t.rows) {
                const key = [doc.id,r.page,r.table,r.row].join(".");
                if (seen.has(key) || ![r.page,r.table,r.row].every(Number.isInteger) ||
                    !(doc.fileType === "pdf" ? r.page >= 1 && r.page <= doc.pages : r.page === 0) ||
                    r.table < 1 || r.row < 1 || ![r.before,r.after,r.label,r.action].every(s => typeof s === "string") ||
                    explained !== Object.hasOwn(r, "note")) throw Error();
                if (explained) {
                    if (typeof r.note !== "string" || !r.note.trim() || r.note.length > 4000 ||
                        r.table !== 1 || r.action || !r.after.trim() || r.before.trim() !== r.before ||
                        r.before === r.after) throw Error();
                } else if (!r.before.trim() !== ["新增","增加"].includes(r.action) || !r.after.trim() !== (r.action === "删除")) throw Error();
                seen.add(key);
                const index = [doc.legal, doc.broker, doc.title, doc.version, doc.published, doc.effective,
                    r.label, r.action, r.before, r.after, r.note].map(s => compact(s || "")).join(" ");
                result.push({doc, t, r, key, index});
            }
        }
        return result;
    }

    function select(rows, {broker, docId, query}) {
        const terms = (query || "").trim().split(/\s+/u).map(compact).filter(Boolean);
        return rows.filter(x => (!broker || x.doc.broker === broker) && (!docId || x.doc.id === docId)
            && terms.every(t => x.index.includes(t)));
    }

    function csv(rows, encodeTable) {
        const fields = ["公示全称","券商","原件标题","版本标注","发布日期","生效或适用日","材料核对日",
            "原件定位","原表标注","原表条款","修订前列号","原表列名（前）","修订前摘录",
            "修订后列号","原表列名（后）","修订后摘录","官网原件","出处","存档编号"];
        const notes = rows.some(({r}) => r.note);
        if (notes) fields.push("说明列号","原表列名（说明）","修订说明");
        return encodeTable(fields, rows.map(({doc,t,r}) => [
            doc.legal,doc.broker,doc.title,doc.version,doc.published,doc.effective,doc.checked,
            position(r),r.action,r.label,t.beforeColumn,t.beforeHeading,r.before,
            t.afterColumn,t.afterHeading,r.after,doc.url,doc.source,doc.id,
            ...(notes ? [t.noteColumn ?? "",t.noteHeading ?? "",r.note ?? ""] : [])]));
    }

    function create(tools) {
        const {box, node, button, field, encodeTable, offer, initial, files, dates, difference, message,
            request, showHistory, rerender} = tools;
        let state, pending;
        const init = () => ({broker:"", docId:"", query:"", key:""});

        function save() {
            const params = new URLSearchParams({view:"contracts", category:"amendments"});
            if (state.broker) params.set("mode", state.broker);
            if (state.docId) params.set("tag", state.docId);
            if (state.query) params.set("q", state.query);
            if (state.key) params.set("name", state.key);
            history.replaceState(null, "", "?" + params);
        }

        function reset() {
            state = init();
            rerender();
        }

        function missing() {
            message(box, "当前存档中没有链接指定的修订位置。请重新选择材料。");
            button(box, "查看全部修订", "cl-action", reset);
        }

        function detail(parent, {doc,t,r}, diffMode) {
            const headline = node(parent, "div", "cl-heading ca-owner");
            node(headline, "strong", "", doc.broker);
            node(headline, "span", "cl-date", dates(doc));
            node(parent, "h3", "ca-title", doc.title);
            const links = node(parent, "div", "cl-actions ca-links");
            node(links, "strong", "ca-location", position(r));
            button(links, "版本演进", "cl-link", () => showHistory(doc));
            files(links, doc);
            if (r.action || r.label) node(parent, "p", "ca-label", [r.action,r.label].filter(Boolean).join(" · "));
            if (r.note) {
                const note = node(parent, "section", "ca-explanation");
                node(note, "strong", "ce-role", t.noteHeading + " · 原表第 " + t.noteColumn + " 列");
                node(note, "p", "", r.note);
            }
            const pair = node(parent, "div", "ce-pair");
            const before = displayed(r.before, doc.fileType === "pdf");
            const after = displayed(r.after, doc.fileType === "pdf");
            const wrapped = before !== r.before || after !== r.after;
            const diff = diffMode && (!r.note || before) && difference(before, after);
            for (const side of ["before","after"]) {
                const old = side === "before";
                const name = old ? "修订前" : "修订后";
                const card = node(pair, "section", "ce-side ca-" + side);
                node(card, "strong", "ce-role", name);
                node(card, "div", "cl-date", "原表第 " + t[side+"Column"] + " 列 · " + t[side+"Heading"]);
                if (!r[side]) {
                    node(card, "p", "cl-note", r.action ? "原表此格留空，变更形式标为“" + r.action + "”。" :
                        "原表此格留空，未单列变更类型。请结合修订说明和原件核对。");
                    continue;
                }
                const text = node(card, "div", "cl-prose cl-inline");
                text.tabIndex = 0;
                text.setAttribute("aria-label", name + "摘录");
                if (!diff) text.textContent = r[side];
                else for (const part of diff.chunks) {
                    if (part.which === "same") text.append(document.createTextNode(part.text));
                    else if (part.which === (old ? "old" : "new")) node(text, old ? "del" : "ins", "", part.text);
                }
            }
            if (diff) {
                const hint = before === after ? "合并汉字间换行后两侧文字相同。" :
                    diff.coarse ? "文字较长，已按整段标记。" : "划线和下划线由系统标出文字差异。";
                node(parent, "p", "cl-note", hint + (wrapped ? "已合并汉字间的换行，关闭标记可查看摘录。" : ""));
            }
        }

        function render(rows, docs) {
            const names = [...new Set(docs.map(d => d.broker))].sort((x,y) => x.localeCompare(y,"zh-CN"));
            const available = docs.filter(d => !state.broker || d.broker === state.broker);
            if (state.broker && !names.includes(state.broker) || state.docId && !available.some(d => d.id === state.docId)
                || state.key && !select(rows,state).some(x => x.key === state.key)) return missing();
            const context = node(box, "div", "cl-heading ca-context");
            node(context, "h3", "", "官网修订表");
            node(context, "span", "cl-count", names.length + " 家券商 · " + docs.length + " 份原件 · " + rows.length + " 行");
            node(box, "p", "cl-note ca-intro", "仅列已核对的原表行。摘录保留列名与位置，原件的颜色和划线请下载核对。适用范围以完整合同和公告为准。");
            if (rows.some(({doc,r}) => r.note && (!state.broker || state.broker === doc.broker) &&
                (!state.docId || state.docId === doc.id))) {
                node(box, "p", "cl-note", "可搜索同一行的修订说明。说明单独列出，条款检索和差异标记只使用条款文字。");
            }
            const filters = node(box, "div", "ca-filters");
            const broker = field(filters, "修订表券商", [["","全部券商"], ...names.map(n => [n,n])], state.broker);
            const doc = field(filters, "修订表原件", [["","全部原件"], ...available.map(d =>
                [d.id, d.broker + " · " + (d.published || d.version || "日期待核") + " · " + d.title])], state.docId);
            broker.onchange = () => {
                Object.assign(state,{broker:broker.value, docId:"", key:""});
                rerender();
            };
            doc.onchange = () => {
                Object.assign(state,{docId:doc.value, key:""});
                rerender();
            };
            const search = node(filters, "form", "cl-search");
            const input = node(search, "input");
            input.type = "search";
            input.maxLength = 48;
            input.value = state.query;
            input.placeholder = "查条号、关键词或数值";
            input.setAttribute("aria-label","检索修订表");
            node(search, "button", "cl-action", "查找").type = "submit";
            button(search, "重置", "", reset);
            const quick = node(box, "div", "cl-topics ca-topics");
            const area = node(box, "div", "ce-area ca-area");
            const chips = new Map();
            let diffMode = true;
            const find = text => {
                state.query = text.trim().slice(0,48);
                state.key = "";
                input.value = state.query;
                paint();
            };
            search.onsubmit = e => {e.preventDefault(); find(input.value);};
            for (const topic of ["",...topics]) {
                chips.set(topic,button(quick, topic || "全部主题", "cl-topic", () => find(topic)));
            }

            function paint() {
                const matches = select(rows, state);
                for (const [topic,b] of chips) b.setAttribute("aria-pressed", String(topic === state.query));
                area.replaceChildren();
                if (!matches.length) {
                    save();
                    message(area, "这些已核修订行中没有匹配项。可换关键词，或重置后查阅其他材料。");
                    return;
                }
                const top = node(area, "div", "cl-heading");
                const count = matches.length;
                node(top, "strong", "ca-result", unique(matches) + " 家券商 · " +
                    new Set(matches.map(x => x.doc.id)).size + " 份原件 · " + count + " 行匹配");
                const actions = node(top, "div", "cl-actions");
                const toggle = button(actions, "标出差异", "cl-topic", () => { diffMode = !diffMode; update(); });
                button(actions, "导出匹配行", "cl-action", () => offer(csv(matches, encodeTable), "合同修订表"));
                const bar = node(area, "div", "cl-heading ce-switch ca-switch");
                const label = ({doc,r}) => [doc.broker, doc.published || doc.version, position(r),
                    r.action, short((r.label || r.after || r.before).replace(/\s+/g," "))].filter(Boolean).join(" · ");
                const chooser = field(bar, "选择修订行", matches.map(x => [x.key, label(x)]), "");
                const steps = node(bar, "div", "cl-actions");
                const prev = button(steps, "上一行", "", () => { index--; update(); });
                const number = node(steps, "span", "cl-count");
                const next = button(steps, "下一行", "", () => { index++; update(); });
                const block = node(area, "article", "ca-item");
                block.setAttribute("aria-live","polite");
                let index = Math.max(0,matches.findIndex(x => x.key === state.key));
                function update() {
                    const selected = matches[index];
                    chooser.value = state.key = selected.key;
                    number.textContent = (index+1) + " / " + count;
                    prev.disabled = index === 0;
                    next.disabled = index === count-1;
                    toggle.setAttribute("aria-pressed",String(diffMode));
                    block.replaceChildren();
                    detail(block, selected, diffMode);
                    save();
                }
                chooser.onchange = () => {index = chooser.selectedIndex; update();};
                update();
            }
            paint();
        }

        function open({all, row, first, valid, position}) {
            const docs = all.filter(d => d.amendmentCount > 0 && !d.retained);
            if (first) state = {broker:initial.get("mode") || "", docId:initial.get("tag") || "",
                query:(initial.get("q") || "").trim().slice(0,48), key:initial.get("name") || ""};
            if (row) state = {...init(), broker:row.broker, docId:row.id, key:position || ""};
            state ??= init();
            if (!docs.length) {
                if (state.docId || state.key || state.broker) return missing();
                save();
                message(box, "尚无已核对的修订行。可在材料目录查找修订对照和变更公告，或在版本演进下载原件。");
                return;
            }
            const waiting = message(box, "正在核对已归档修订表…");
            pending ??= request().then(data => join(docs,data)).catch(error => {pending = null; throw error;});
            pending.then(rows => {
                if (!valid()) return;
                waiting.remove();
                render(rows, docs);
            }).catch(() => {
                if (!valid()) return;
                box.replaceChildren();
                message(box,"修订表读取失败或目录已更新。请重试，或刷新页面重新核对存档。");
                button(box,"重试读取修订表","cl-action",rerender);
            });
        }
        return {open};
    }

    if (typeof module !== "undefined" && module.exports) module.exports = {join,select,csv,position,displayed};
    else site.ContractAmendments = {create};
})(globalThis);
