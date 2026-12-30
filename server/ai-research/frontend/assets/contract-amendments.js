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

    // The worksheet can follow an unrelated form and merged cells occupy
    // multiple physical columns. Match only layouts checked against originals.
    const reasonLayouts = [
        ["xls",1,"修订前","修订后",5,6,7],
        ["xls",2,"修订前","修订后",3,4,5],
        ["xlsx",1,"修订前","修订后",5,7,9],
        ["xlsx",1,"现行条款","修订后条款",2,3,4]
    ];
    function reasonSheet(doc,t) {
        if (doc.kind !== "comparison" || doc.pages !== 0 || t.format !== "margin-amendments/3" ||
            t.noteHeading !== "修订依据或原因") throw Error();
        const layout = reasonLayouts.find(([type,,old,newer,a,b,c]) =>
            type === doc.fileType && old === t.beforeHeading && newer === t.afterHeading &&
            a === t.beforeColumn && b === t.afterColumn && c === t.noteColumn);
        if (!layout) throw Error();
        return layout[1];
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
            const sheet = Object.hasOwn(t, "format") ? reasonSheet(doc,t) : 0;
            const explained = Object.hasOwn(t, "noteHeading") || Object.hasOwn(t, "noteColumn");
            if (!sheet && explained && (doc.kind !== "comparison" || doc.fileType !== "xlsx" ||
                t.beforeHeading.replace(/\s/g, "") !== "原合同条款" ||
                t.afterHeading.replace(/\s/g, "") !== "修改后合同条款" || t.noteHeading !== "修订说明" ||
                ![t.beforeColumn,t.afterColumn,t.noteColumn].every(n => Number.isInteger(n) && n >= 1 && n <= 32) ||
                new Set([t.beforeColumn,t.afterColumn,t.noteColumn]).size !== 3)) throw Error();
            const seen = new Set();
            let lastRow = 3;
            for (const r of t.rows) {
                const key = [doc.id,r.page,r.table,r.row].join(".");
                if (seen.has(key) || ![r.page,r.table,r.row].every(Number.isInteger) ||
                    !(doc.fileType === "pdf" ? r.page >= 1 && r.page <= doc.pages : r.page === 0) ||
                    r.table < 1 || r.row < 1 || ![r.before,r.after,r.label,r.action].every(s => typeof s === "string") ||
                    explained !== Object.hasOwn(r, "note")) throw Error();
                if (sheet) {
                    if (r.table !== sheet || r.row <= lastRow || r.row > 5000 || r.action || r.before === r.after ||
                        typeof r.note !== "string" || Array.from(r.note).length > 2000 ||
                        [r.before,r.after,r.label,r.note].some(s => s.trim() !== s ||
                            /[\p{Cc}\p{Cf}\p{Cs}]/u.test(s.replace(/\n/g,"")))) throw Error();
                    lastRow = r.row;
                } else if (explained) {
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
        const notes = rows.some(({r}) => Object.hasOwn(r, "note"));
        if (notes) fields.push("说明列号","原表列名（说明）","修订说明");
        return encodeTable(fields, rows.map(({doc,t,r}) => [
            doc.legal,doc.broker,doc.title,doc.version,doc.published,doc.effective,doc.checked,
            position(r),r.action,r.label,t.beforeColumn,t.beforeHeading,r.before,
            t.afterColumn,t.afterHeading,r.after,doc.url,doc.source,doc.id,
            ...(notes ? [t.noteColumn ?? "",t.noteHeading ?? "",r.note ?? ""] : [])]));
    }

    // A row number alone cannot pin a quotation after the table was transcribed again.
    const token = item => item.key + "~" + item.doc.amendmentKey;
    function chosenRows(rows, picks) {
        if (picks.length > 4 || new Set(picks).size !== picks.length) return null;
        const options = new Map(rows.map(r => [token(r), r]));
        const result = picks.map(k => options.get(k));
        return result.every(Boolean) ? result : null;
    }

    function create(tools) {
        const {box, node, button, field, encodeTable, offer, initial, files, dates, difference, message,
            request, showHistory, rerender} = tools;
        let state, pending;
        const init = () => ({broker:"", docId:"", query:"", key:"", picks:[], compare:false});

        function save() {
            const params = new URLSearchParams({view:"contracts", category:"amendments"});
            if (state.broker) params.set("mode", state.broker);
            if (state.docId) params.set("tag", state.docId);
            if (state.query) params.set("q", state.query);
            if (state.key) params.set("name", state.key);
            if (state.picks.length) params.set("scope", state.picks.join(","));
            if (state.compare) params.set("tab","across");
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
            if (Object.hasOwn(r, "note")) {
                const note = node(parent, "section", "ca-explanation");
                node(note, "strong", "ce-role", t.noteHeading + " · 原表第 " + t.noteColumn + " 列");
                node(note, "p", "", r.note || "原表此格留空");
            }
            const pair = node(parent, "div", "ce-pair");
            const before = displayed(r.before, doc.fileType === "pdf");
            const after = displayed(r.after, doc.fileType === "pdf");
            const wrapped = before !== r.before || after !== r.after;
            const diff = diffMode && (!Object.hasOwn(r, "note") || (before && after)) && difference(before, after);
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

        function across(chosen) {
            const bar = node(box,"div","cl-heading ca-across-title");
            const title = node(bar,"h3","","修订行对读");
            title.tabIndex = -1;
            const actions = node(bar,"div","cl-actions");
            button(actions,"继续选行","cl-link",()=>{state.compare=false; rerender();});
            button(actions,"导出已选行","cl-action",()=>offer(csv(chosen,encodeTable),"合同修订行对读"));
            node(box,"p","cl-note","每列对应原表一行，按加入顺序排列。不同券商的条号和变更类型各自独立，留空不能推定为新增或删除。");
            const scroll = node(box,"div","ca-across-scroll");
            scroll.tabIndex = 0;
            scroll.setAttribute("role","region");
            scroll.setAttribute("aria-label","左右滚动核对所选修订行");
            const table = node(scroll,"table","ca-across");
            table.setAttribute("aria-label","已选修订行对读");
            table.style.setProperty("--ca-count",chosen.length);
            const head = node(node(table,"thead"),"tr");
            node(head,"th","","原表字段").scope="col";
            const body = node(table,"tbody");
            for (const [i,item] of chosen.entries()) {
                const cell = node(head,"th");
                cell.scope = "col";
                node(cell,"strong","",(i+1)+" · "+item.doc.broker);
                node(cell,"small","",position(item.r));
                button(cell,"定位原行","cl-link",()=>{
                    state = {...init(), picks:state.picks, docId:item.doc.id, broker:item.doc.broker, key:item.key};
                    rerender();
                });
            }
            function line(name, write) {
                const tr = node(body,"tr");
                node(tr,"th","",name).scope="row";
                for (const item of chosen) write(node(tr,"td"),item);
            }
            line("原件",(cell,{doc,r})=>{
                node(cell,"strong","",doc.title);
                node(cell,"small","",doc.legal);
                node(cell,"p","",dates(doc));
                node(cell,"p","", [r.label,r.action].filter(Boolean).join(" · ") || "原表未单列条号或类型");
                files(node(cell,"div","cl-actions"),doc);
            });
            for (const [side,caption] of [["before","修订前"],["after","修订后"],["note","修订说明"]]) {
                line(caption,(cell,{r,t})=>{
                    const column = t[side+"Column"];
                    if (!column) return node(cell,"small","","原表未单列说明");
                    node(cell,"small","",t[side+"Heading"]+" · 原表第 "+column+" 列");
                    node(cell,"p","",r[side] || "原表此格留空");
                });
            }
            title.focus({preventScroll:true});
        }

        function render(rows, docs, all, valid) {
            const chosen = chosenRows(rows, state.picks);
            if (!chosen || state.compare && chosen.length < 2) {
                message(box,"已选修订行有缺失、重复或版本变化。请回到当前存档重新选择。");
                button(box,"查看全部修订","cl-action",reset);
                return;
            }
            if (state.compare) {
                save();
                return across(chosen);
            }
            const names = [...new Set(docs.map(d => d.broker))].sort((x,y) => x.localeCompare(y,"zh-CN"));
            const available = docs.filter(d => !state.broker || d.broker === state.broker);
            if (state.broker && !names.includes(state.broker) || state.docId && !available.some(d => d.id === state.docId)
                || state.key && !select(rows,state).some(x => x.key === state.key)) return missing();
            const context = node(box, "div", "cl-heading ca-context");
            node(context, "h3", "", "官网修订表");
            node(context, "span", "cl-count", names.length + " 家券商 · " + docs.length + " 份原件 · " + rows.length + " 行");
            node(box, "p", "cl-note ca-intro", "仅列已核对的原表行。摘录保留列名与位置，原件的颜色和划线请下载核对。适用范围以完整合同和公告为准。");
            if (rows.some(({doc,r}) => Object.hasOwn(r, "note") && (!state.broker || state.broker === doc.broker) &&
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
            const tray = node(box,"section","ca-picks");
            const area = node(box, "div", "ce-area ca-area");
            function selection() {
                tray.replaceChildren();
                tray.hidden = !state.picks.length;
                if (tray.hidden) return;
                const entries = chosenRows(rows,state.picks);
                const heading = node(tray,"div","cl-heading");
                node(heading,"strong","","已选 "+entries.length+" / 4 行");
                const actions = node(heading,"div","cl-actions");
                button(actions,"清空已选行","cl-link",()=>{state.picks=[]; paint();});
                button(actions,"并排对读","cl-action",()=>{
                    state.compare=true;
                    rerender();
                }).disabled = entries.length < 2;
                const chips = node(tray,"div","cl-actions");
                for (const [index,item] of entries.entries()) {
                    const {doc,r} = item;
                    const text = [doc.broker,doc.published || doc.version,position(r)].filter(Boolean).join(" · ");
                    const remove = button(chips,(index+1)+" · "+text+" ×","cl-topic",()=>{
                        state.picks.splice(index,1);
                        paint();
                    });
                    remove.setAttribute("aria-label","移除第 "+(index+1)+" 行 "+text);
                    remove.title = doc.title;
                }
            }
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
                selection();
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
                const pick = button(steps,"加入对读","cl-action",()=>{
                    const key = token(matches[index]);
                    if (state.picks.includes(key)) state.picks=state.picks.filter(k=>k!==key);
                    else if (state.picks.length < 4) state.picks.push(key);
                    selection();
                    update();
                });
                pick.classList.add("ca-pick");
                const locate = site.ContractLocator?.create(area,{...tools,position},all,matches,
                    i => { index = i; update(); },valid);
                const block = node(area, "article", "ca-item");
                block.setAttribute("aria-live","polite");
                let index = Math.max(0,matches.findIndex(x => x.key === state.key));
                function update() {
                    const selected = matches[index];
                    const picked = state.picks.includes(token(selected));
                    pick.textContent = picked ? "移出对读" : state.picks.length < 4 ? "加入对读" : "已选满 4 行";
                    pick.disabled = !picked && state.picks.length >= 4;
                    chooser.value = state.key = selected.key;
                    number.textContent = (index+1) + " / " + count;
                    prev.disabled = index === 0;
                    next.disabled = index === count-1;
                    toggle.setAttribute("aria-pressed",String(diffMode));
                    block.replaceChildren();
                    detail(block, selected, diffMode);
                    locate?.(selected);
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
                query:(initial.get("q") || "").trim().slice(0,48), key:initial.get("name") || "",
                picks:initial.getAll("scope").flatMap(s=>s.split(",")), compare:initial.get("tab")==="across"};
            if (row) state = {...init(), picks:state?.picks || [], broker:row.broker, docId:row.id, key:position || ""};
            state ??= init();
            if (!docs.length) {
                if (state.docId || state.key || state.broker || state.compare || state.picks.length) return missing();
                save();
                message(box, "尚无已核对的修订行。可在材料目录查找修订对照和变更公告，或在版本演进下载原件。");
                return;
            }
            const waiting = message(box, "正在核对已归档修订表…");
            pending ??= request().then(data => join(docs,data)).catch(error => {pending = null; throw error;});
            pending.then(rows => {
                if (!valid()) return;
                waiting.remove();
                render(rows, docs, all, valid);
            }).catch(() => {
                if (!valid()) return;
                box.replaceChildren();
                message(box,"修订表读取失败或目录已更新。请重试，或刷新页面重新核对存档。");
                button(box,"重试读取修订表","cl-action",rerender);
            });
        }
        return {open};
    }

    if (typeof module !== "undefined" && module.exports) module.exports = {join,select,csv,position,displayed,chosenRows,token};
    else site.ContractAmendments = {create};
})(globalThis);
