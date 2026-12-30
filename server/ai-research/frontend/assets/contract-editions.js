/* Compare the archived articles in two contracts. Only exact, unique wording can
 * bridge different article numbers. A same-number comparison is not a legal mapping.
 */
(function (site) {
    "use strict";
    const labels = {
        attention: "优先核对", parallel: "同号文字差异", moved: "条号或章节变化",
        unpaired: "待配对", layout: "排版差异", same: "文字一致", all: "全部"
    };
    const priority = new Set(["parallel", "moved", "unpaired"]);
    const normalized = text => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
    // Ignore breaks around Chinese prose, never between digits or Latin tokens.
    const compact = text => (text || "").trim().replace(/\s+/g, (gap, i, s) =>
        /[\u3400-\u9fff。；，：！？）】》]/.test(s[i - 1]) || /[\u3400-\u9fff（［【《]/.test(s[i + gap.length]) ? "" : gap);
    const heading = text => compact(text).replace(/^(第[0-9０-９零一二三四五六七八九十百〇]{1,8}[章节])、/, "$1");
    const title = c => [c.chapter, c.section, c.label].filter(Boolean).join(" · ");
    const pages = c => !c?.firstPage ? "" : [c.firstPage, c.firstPage === c.lastPage ? "" : c.lastPage].filter(Boolean).join("–");

    function groups(ordered) {
        const groups = new Map(), seen = new Set();
        for (const row of ordered) {
            if (!row.legal || row.kind !== "contract" || row.state !== "indexed" ||
                !row.count || !row.id || seen.has(row.id)) continue;
            if (!groups.has(row.legal)) groups.set(row.legal, []);
            groups.get(row.legal).push(row);
            seen.add(row.id);
        }
        for (const [key, list] of groups) if (list.length < 2) groups.delete(key);
        return groups;
    }

    function wording(c) {
        // Do not strip a second reference or join two numeric columns.
        const end = c.body.indexOf("条") + 1;
        return compact(end && normalized(c.body.slice(0, end)) === normalized(c.label)
            ? c.body.slice(end) : c.body);
    }

    function classify(a, b) {
        if (!a || !b) return "unpaired";
        const position = a.ordinal === b.ordinal && heading(a.chapter) === heading(b.chapter) &&
            heading(a.section) === heading(b.section);
        if (wording(a) !== wording(b)) return position ? "parallel" : "unpaired";
        if (!position) return "moved";
        return ["body", "label", "chapter", "section"].every(k => a[k] === b[k]) ? "same" : "layout";
    }

    function inventory(clauses) {
        if (!clauses.length) throw Error("缺少条款");
        const occurrences = new Map();
        for (const [i, c] of clauses.entries()) {
            if (c.ordinal !== i + 1 || !c.label || !c.body) throw Error("条款或顺序待核实");
            const key = wording(c);
            occurrences.set(key, occurrences.has(key) ? null : c);
        }
        return occurrences;
    }

    function pairs(left, right) {
        const a = inventory(left), b = inventory(right);
        const used = new Set(), mapped = new Map(), rows = [];
        const add = (l, r) => rows.push({
            left: l, right: r, kind: classify(l, r), key: "a" + (l?.ordinal || 0) + ".a" + (r?.ordinal || 0)
        });
        // Reserve both sides before comparing any ordinals. A new article can
        // occupy the number of one whose original wording now occurs later.
        for (const [body, l] of a) {
            const r = b.get(body);
            if (l && r && (l.ordinal === r.ordinal || body.length >= 8)) {
                mapped.set(l, r);
                used.add(r);
            }
        }
        for (const l of left) {
            const candidate = right[l.ordinal - 1];
            let r = mapped.get(l);
            if (!r && candidate && !used.has(candidate) && classify(l, candidate) !== "unpaired") {
                r = candidate;
                used.add(r);
            }
            add(l, r);
        }
        for (const r of right) if (!used.has(r)) add(null, r);
        return rows;
    }

    function select(rows, scope, query) {
        const token = normalized(query);
        return rows.filter(row => {
            if (scope === "attention" ? !priority.has(row.kind) : scope !== "all" && row.kind !== scope) return false;
            return !token || [row.left, row.right].some(c =>
                c && [c.label, c.chapter, c.section, c.body].some(v => v && normalized(v).includes(token)));
        });
    }

    // These short snippets help locate the first differing characters. The
    // reading panes and per-clause export retain the original archived text.
    function previews(row) {
        const [a,b] = [row.left,row.right].map(c => c ? Array.from(wording(c)) : []);
        let k = 0;
        if (row.kind === "parallel") while (k < a.length && a[k] === b[k]) k++;
        return [a,b].map(x => {
            if (!x.length) return "";
            const start = Math.max(0,k-12);
            return (start ? "…" : "") + x.slice(start,start+48).join("") + (x.length > start+48 ? "…" : "");
        });
    }

    function table(docs, rows, query, includePreview = true) {
        const transcribed = docs.some(d => d.outline);
        const notes = (doc, c) => doc.outline && c ? ["按 PDF 字形转写", ...(c.checks || [])
            .map(m => "原件疑字 · 第 " + m.page + " 页「" + m.quote + "」")].join(" · ") : "";
        const columns = ["合同", "版本", "发布", "生效或适用", "存档编号", "入库", "原件", "章", "节", "条号", "页码"];
        const fields = ["公示全称", ...(includePreview ? ["关键词"] : []), "核对类型", ...["基准", "对照"].flatMap(prefix => columns.map(k => prefix + k)),
            ...(includePreview ? ["基准节选", "对照节选"] : []), ...(transcribed ? ["基准转写提示", "对照转写提示"] : [])];
        const side = (doc, c) => [doc.title, doc.version, doc.published, doc.effective, doc.id, doc.archived,
            doc.url, c?.chapter || "", c?.section || "", c?.label || "", pages(c)];
        const lines = rows.map(r => [docs[0].legal, ...(includePreview ? [query] : []), labels[r.kind],
            ...side(docs[0], r.left), ...side(docs[1], r.right), ...(includePreview ? previews(r) : []),
            ...(transcribed ? [notes(docs[0], r.left), notes(docs[1], r.right)] : [])]);
        return {fields, lines};
    }

    // Directory dates are separate from publication and effectiveness.
    const listing = d => d.kind === "contract" && !d.retained && !d.published && !d.effective ? d.directory : null;

    // Repeated characters may admit several equally good alignments. Use one
    // deterministic orientation per pair; this ordering has no legal meaning.
    function editionDifference(docs, row, difference) {
        const {left, right} = row;
        const key = d => (d.published || d.effective || listing(d)?.listed || "") + ":" + d.id;
        if (row.kind !== "parallel" || key(docs[0]) < key(docs[1])) return difference(left.body,right.body);
        const {chunks,coarse} = difference(right.body,left.body);
        const opposite = {same:"same", old:"new", new:"old"};
        return {coarse, chunks:chunks.map(p => ({which:opposite[p.which], text:p.text}))};
    }

    // Navigation uses the existing raw diff, never the normalized matching key.
    function changeRuns({chunks}) {
        const runs = [], cursor = [0,0];
        let active;
        for (const [j,part] of chunks.entries()) {
            const n = Array.from(part.text).length;
            if (part.which === "same") {
                if (n >= 8 || /[。！？；\n]/u.test(part.text)) active = null;
            } else if (!active) {
                active = {first:j, from:[...cursor], marked:[false,false]};
                runs.push(active);
            }
            if (part.which !== "new") cursor[0] += n;
            if (part.which !== "old") cursor[1] += n;
            if (part.which !== "same") {
                // Adjacent insertions may contain a short equal gap. A non-empty
                // span can therefore have no marked text on one side.
                active.marked[part.which === "old" ? 0 : 1] = true;
                active.to = [...cursor];
            }
        }
        return runs;
    }

    function changeTable(docs, row, diff) {
        const base = table(docs, [row], "", false);
        const texts = [row.left, row.right].map(c => Array.from(c.body));
        const detail = ["前置字符数", "片段字符数", "上文", "片段", "下文"];
        const sources = docs.map(listing);
        if (sources.some(Boolean)) detail.push("明细目录列示日期", "栏目首页列示日期", "目录核对日", "明细目录", "栏目首页");
        const fields = [...base.fields, "标记范围", "改动段",
            ...["基准","对照"].flatMap(prefix => detail.map(k => prefix + k))];
        const dates = sources.map(p => sources.some(Boolean) ?
            [p?.listed, p?.overview, p?.checked, p?.index, p?.front].map(v => v ?? "") : []);
        const lines = changeRuns(diff).map((run,k) => [
            ...base.lines[0], diff.coarse ? "含整段标记" : "文字对照", String(k+1),
            ...texts.flatMap((s,i) => {
                const a = run.from[i], b = run.to[i];
                return [String(a), String(b-a), s.slice(Math.max(0,a-16),a).join(""),
                    s.slice(a,b).join(""), s.slice(b,b+16).join(""), ...dates[i]];
            })
        ]);
        return {fields, lines};
    }

    function create(tools) {
        const {box, node, button, field, encodeTable, offer, initial, read, files, caption, dates,
            difference, message, rerender, compare, lookup, showHistory, types} = tools;
        let position = null, sequence = null;
        let state = {ids: [], scope: "attention", query: "", key: ""};
        const reset = docs => {
            sequence = null;
            state = {ids: docs.map(r => r.id), scope: "attention", query: "", key: ""};
        };
        const change = docs => { reset(docs); rerender(); };
        const remember = () => {
            const params = new URLSearchParams({view: "contracts", category: "editions", tag: state.ids.join(".")});
            if (sequence) {
                params.set("mode", "sequence");
                if (sequence.query) params.set("q", sequence.query);
                history.replaceState(null, "", "?" + params);
                return;
            }
            if (state.scope !== "attention") params.set("scope", state.scope);
            if (state.query) params.set("q", state.query);
            if (state.key) params.set("name", state.key);
            const segment = position?.key === state.key ? position.segment : state.segment;
            if (state.key && segment > 0) params.set("page", String(segment+1));
            history.replaceState(null, "", "?" + params);
        };
        const choose = (list, doc, prior) => {
            const right = doc || list[0];
            const left = [prior, ...list].find(r => r && r.id !== right.id && list.includes(r));
            return [left, right];
        };

        function chooser(firms, docs) {
            const bar = node(box, "div", "cl-heading ce-tools");
            const firmsList = [...firms].map(([k, rows]) => [k, rows[0].broker + " · " + rows.length + " 份"]);
            const issuer = field(bar, "整版对照券商", firmsList, docs[0].legal);
            issuer.onchange = () => {
                const current = sequence;
                reset(choose(firms.get(issuer.value)));
                sequence = current;
                rerender();
            };
            if (site.ContractChronology) {
                button(bar, sequence ? "返回整版对照" : "历版变动", "cl-action ch-toggle", () => {
                    // The active edit is normally held by the rendered pair.
                    if (!sequence && position && position.key === state.key) state.segment = position.segment;
                    sequence = sequence ? null : {query:state.query};
                    rerender();
                    box.querySelector(".ch-toggle")?.focus({preventScroll:true});
                });
            }
            if (sequence) return;
            position = null;
            button(bar, "交换两版", "cl-action", () => {
                // Same-number text comparisons are symmetric, even after filtering.
                reset([docs[1], docs[0]]);
                if (position) {
                    state.key = position.key;
                    state.segment = position.segment;
                }
                rerender();
            });
            button(bar, "查看版本演进", "cl-link", () => showHistory(docs[1]));
            const [a, b] = docs;
            const dated = a.published && b.published && a.published !== b.published;
            node(bar, "span", "cl-note", dated
                ? (a.published < b.published ? "基准发布较早" : "基准发布较晚") + "，适用日期请核对原件。"
                : "发布日期缺失或相同，仅按两份材料对照，不推定先后。");
            const row = node(box, "div", "ce-pair");
            docs.forEach((r,i) => {
                const card = node(row, "section", "ce-doc");
                const side = i ? "对照" : "基准";
                const bar = node(card, "div", "cl-actions");
                node(bar, "strong", "ce-role", side);
                const choices = firms.get(r.legal).filter(d => d.id !== docs[1-i].id);
                const names = choices.map(d => [d.id, caption(d) + " · " + d.count + " 条 · " + d.id.slice(0,8)]);
                const menu = field(bar, side + "合同版本", names, r.id);
                menu.onchange = () => change(docs.map((d,j) => i === j ? lookup(menu.value) : d));
                node(card, "div", "ce-title", r.title);
                node(card, "div", "cl-note", dates(r) + " · " + r.count + " 条");
                if (r.outline) node(card, "div", "cl-note", "按 PDF 字形转写，使用前请核对存档原件。");
                files(node(card, "div", "cl-actions"), r);
                const related = r.related.map(lookup).filter(d => d && d.legal === r.legal &&
                    ["comparison","notice"].includes(d.kind));
                if (related.length) {
                    const refs = node(card, "div", "cl-references");
                    for (const d of related) {
                        const open = button(refs, types[d.kind] + " · " + caption(d), "cl-link", () => showHistory(d));
                        open.title = d.title;
                    }
                }
            });
        }

        function navigate(bar, docs, item, diff, runs, markers) {
            const sides = [item.left, item.right].map(c => Array.from(c.body));
            const options = runs.map((r,k) => {
                const previews = sides.map((s,i) => {
                    const a = r.from[i], b = r.to[i];
                    if (a === b) return "〔空〕";
                    const segment = s.slice(a, Math.min(a+15,b)).join("").replace(/\s/gu,"·");
                    return segment + (b-a > 15 ? "…" : "");
                });
                return [String(k), "第 " + (k+1) + " 段 · " + previews.join(" → ")];
            });
            let current = 0;
            const menu = field(bar, "选择条内改动", options, "0");
            const prev = button(bar,"前一段","cl-action",() => jump(current-1));
            const next = button(bar,"后一段","cl-action",() => jump(current+1));
            const status = node(bar,"span","cl-count");
            status.setAttribute("role","status");
            button(bar,"导出本条改动","cl-action",() => {
                const {fields, lines} = changeTable(docs, item, diff);
                offer(encodeTable(fields, lines), "合同条内改动");
            });
            function jump(k, update = true) {
                if (!markers[k]) return;
                for (const side of markers[current]) for (const mark of side) mark.classList.remove("ce-active");
                current = k;
                position = {key:item.key, segment:k};
                if (update) {
                    state.key = item.key;
                    remember();
                }
                menu.value = String(k);
                prev.disabled = k === 0;
                next.disabled = k === runs.length-1;
                status.textContent = (k+1) + " / " + runs.length + " 段";
                for (const side of markers[k]) for (const mark of side) mark.classList.add("ce-active");
                for (const [mark] of markers[k]) {
                    const pane = mark.parentElement;
                    pane.scrollTop += mark.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight/3;
                }
            }
            menu.onchange = () => jump(Number(menu.value));
            jump(markers[state.segment] ? state.segment : 0, false);
        }

        function reading(parent, docs, item) {
            const {left, right, kind} = item;
            const line = node(parent, "div", "cl-heading");
            node(line, "h3", "", labels[kind]);
            if (left && right) button(line, "转到条款对比", "cl-link", () => compare(docs, left, right));
            if (kind === "unpaired") message(parent, "未找到可直接对应的位置，可能涉及改号、拆分或合并。不能据此判断新增或删除。");
            if (kind === "moved") node(parent, "p", "cl-note", "扣除条首编号与排版空白后，正文文字相同。请核对章节、条号和引用关系。");
            const diff = left && right && left.body !== right.body ? editionDifference(docs, item, difference) : null;
            if (diff) node(parent, "p", "cl-note", diff.coarse ? "长段采用整段标记，请核对两侧原文。" :
                "划线为基准独有文字，下划线为对照独有文字。空格和换行也会被标记。");
            const runs = kind === "parallel" && diff ? changeRuns(diff) : [];
            const markers = runs.map(() => [[],[]]);
            const bar = runs.length && node(parent, "div", "cl-heading ce-runs");
            if (bar) node(parent, "p", "cl-note", "竖线标出本段在没有增删文字一侧的起点。相隔不足 8 字且未跨句末、分号或换行的改动合并显示，段数仅用于定位。");
            const panes = node(parent, "div", "ce-pair");
            [left,right].forEach((c,i) => {
                const card = node(panes, "div", "ce-side");
                const which = i ? "对照" : "基准";
                node(card, "div", "cl-date", which + " · " + caption(docs[i]));
                if (!c) return message(card, "这侧没有选定条文。");
                node(card, "strong", "ce-heading", title(c));
                if (pages(c)) node(card, "div", "cl-pages", "PDF 第 " + pages(c) + " 页");
                for (const mark of c.checks || [])
                    node(card, "div", "cl-proofreader", "原件疑字 · 第 " + mark.page + " 页「" + mark.quote + "」按原样收录。");
                const text = node(card, "div", "cl-prose cl-inline");
                text.tabIndex = 0;
                text.setAttribute("aria-label", which + "合同 " + c.label);
                if (!diff) {
                    text.textContent = c.body;
                    return;
                }
                let k = -1;
                for (const [j,part] of diff.chunks.entries()) {
                    if (runs[k+1]?.first === j) {
                        k++;
                        if (!runs[k].marked[i]) {
                            const pin = node(text, "span", "ce-anchor");
                            pin.setAttribute("aria-hidden","true");
                            markers[k][i].push(pin);
                        }
                    }
                    if (part.which === "same") text.append(document.createTextNode(part.text));
                    else if (part.which === (i ? "new" : "old")) {
                        const mark = node(text, i ? "ins" : "del", "", part.text);
                        if (k >= 0) markers[k][i].push(mark);
                    }
                }
            });
            if (state.segment != null && !markers[state.segment])
                message(line, "链接指定的改动段不可用，请重新核对位置。");
            if (bar) navigate(bar, docs, item, diff, runs, markers);
            delete state.segment;
        }

        function review(docs, rows) {
            const bar = node(box, "div", "cl-heading ce-tools");
            const search = node(bar, "form", "cl-search");
            const input = node(search, "input");
            input.type = "search";
            input.maxLength = 48;
            input.placeholder = "查找章名、条号或正文";
            input.setAttribute("aria-label", "在两版合同中查找");
            input.value = state.query;
            node(search, "button", "cl-action", "查找").type = "submit";
            const setQuery = text => {
                state.query = text.trim().slice(0,48);
                input.value = state.query;
                state.key = "";
                paint();
            };
            search.onsubmit = e => {e.preventDefault(); setQuery(input.value);};
            button(search, "清空", "", () => setQuery(""));
            const save = button(bar, "导出对照清单", "cl-action", () => {
                const {fields, lines} = table(docs, select(rows, state.scope, state.query), state.query);
                offer(encodeTable(fields, lines), "合同整版对照");
            });
            const tabs = node(box, "div", "cl-topics ce-filters");
            const out = node(box, "div", "ce-area");

            function paint() {
                position = null;
                tabs.replaceChildren();
                const subset = select(rows,"all",state.query);
                for (const [scope,label] of Object.entries(labels)) {
                    const total = select(subset,scope,"").length;
                    const b = button(tabs, label + " " + total, "cl-topic", () => {
                        state.scope = scope;
                        state.key = "";
                        paint();
                        tabs.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
                    });
                    b.setAttribute("aria-pressed", String(scope === state.scope));
                }
                out.replaceChildren();
                const filtered = select(subset,state.scope,"");
                save.disabled = !filtered.length;
                const missing = state.key && !filtered.some(v => v.key === state.key);
                if (missing || !filtered.length) {
                    delete state.segment;
                    message(out, missing ? "指定位置不在当前结果中，请重新选择。" :
                        "当前筛选没有匹配项。请检查关键词或查看其他类型。");
                    if (subset.length) button(out, "查看全部匹配", "cl-action", () => {
                        state.scope = "all"; state.key = ""; paint();
                    });
                    remember();
                    return;
                }
                const list = node(out, "details", "ce-catalog");
                node(list,"summary","","浏览核对清单 · " + filtered.length + " 项");
                list.ontoggle = () => {
                    if (!list.open || list.querySelector(".ce-list")) return;
                    node(list,"p","cl-note","节选省略排版空白。同号文字差异从首处差异附近截取，选择一行核对两侧原文。");
                    const preview = node(list,"div","ce-list");
                    for (const row of filtered) {
                        const pick = button(preview,"","", () => {
                            state.key = row.key;
                            paint();
                            out.querySelector("select").focus({preventScroll:true});
                            out.scrollIntoView({block:"start"});
                        });
                        const side = node(pick,"span");
                        node(side,"strong","",labelOf(row));
                        node(side,"small","",labels[row.kind]);
                        for (const sample of previews(row)) node(pick,"span","",sample || "待配对");
                    }
                };
                const head = node(out, "div", "cl-actions ce-switch");
                const options = filtered.map(row => [row.key, labelOf(row) + " · " + labels[row.kind]]);
                const index = state.key ? filtered.findIndex(row => row.key === state.key) : 0;
                const menu = field(head, "选择核对位置", options, filtered[index].key);
                menu.onchange = () => { state.key = menu.value; paint(); out.querySelector("select").focus({preventScroll:true}); };
                node(head, "span", "cl-count", (index+1) + " / " + filtered.length);
                for (const delta of [-1,1]) {
                    const move = button(head,delta < 0 ? "上一处" : "下一处", "", () => {
                        state.key = filtered[index+delta].key;
                        paint();
                        const target = out.querySelector('[data-move="' + delta + '"]:enabled') || out.querySelector("select");
                        target.focus({preventScroll:true});
                    });
                    move.dataset.move = String(delta);
                    move.disabled = !filtered[index+delta];
                }
                reading(out, docs, filtered[index]);
                remember();
            }

            function labelOf({left,right}) {
                const lc = left?.label || "待配对", rc = right?.label || "待配对";
                return lc === rc ? lc : lc + " → " + rc;
            }
            paint();
            node(box, "p", "cl-note ce-help", "优先核对包括同号差异、位置变化和待配对。不同条号只匹配两版中均唯一且不少于 8 个字符的相同正文。其余按同章同节同号查看。条号相同不代表含义相同，清单中一项可对应一条或两条原文。仅供定位，请以合同原件和修订公告为准。");
        }

        function open({firms, first, row, prior, broker, valid, showSequence}) {
            if (!firms.size) {
                message(box, "还没有同一法人可供对照的两份合同。可在版本演进查看原件。");
                return;
            }
            if (first) {
                const scope = initial.get("scope");
                state = {ids: initial.has("tag") ? initial.get("tag").split(".") : [],
                    scope: Object.hasOwn(labels, scope) ? scope : "attention",
                    query: (initial.get("q") || "").trim().slice(0,48), key: initial.get("name") || ""};
                if (initial.get("mode") === "sequence") {
                    if (!site.ContractChronology || !state.ids.length || state.key || initial.has("page")) {
                        message(box, "历版变动入口不可用，请重新选择同一券商的两份合同。");
                        button(box, "重新选择合同", "cl-action", () => change(choose([...firms.values()][0])));
                        return;
                    }
                    sequence = {query: state.query};
                }
                if (state.key && initial.has("page")) {
                    const page = initial.get("page");
                    state.segment = /^[1-9]\d{0,5}$/.test(page) ? Number(page)-1 : -1;
                }
            }
            if (row && firms.get(row.legal)?.includes(row)) {
                reset(choose(firms.get(row.legal), row, prior));
                if (showSequence && site.ContractChronology) sequence = {query:""};
            }
            if (!state.ids.length && !state.key) {
                const lists = [...firms.values()];
                reset(choose(lists.find(rows => rows[0].broker === broker) || lists[0]));
            }
            const docs = state.ids.map(lookup);
            if (docs.length !== 2 || docs[0] === docs[1] || !docs.every(r => r && firms.get(docs[0]?.legal)?.includes(r))) {
                message(box, "链接中的两份合同不具备同一法人整版对照条件。");
                button(box, "重新选择合同", "cl-action", () => change(choose([...firms.values()][0])));
                return;
            }

            chooser(firms, docs);
            remember();
            if (sequence) {
                site.ContractChronology.open({
                    box, node, button, message, read, offer, encodeTable, caption, valid, labels, pairs, select,
                    archive: tools.archive, legal: docs[0].legal, current: sequence, remember, retry: rerender,
                    choose({older, newer}, scope) {
                        const query = sequence.query;
                        reset([older.doc, newer.doc]);
                        state.scope = scope;
                        state.query = query;
                        rerender();
                        box.querySelector(".ch-toggle")?.focus({preventScroll:true});
                    }
                });
                return;
            }
            const hint = node(box,"p","cl-hint","正在读取两份存档…");
            Promise.all(docs.map(read)).then(versions => {
                if (!valid()) return;
                const rows = pairs(...versions.map(v => v.parts.map(p => p.items[0])));
                hint.remove();
                review(docs, rows);
            }).catch(error => {
                if (!valid()) return;
                hint.remove();
                if (error?.staleReading) {
                    message(box, "目录与正文版本不一致，请刷新后核对。");
                    button(box, "刷新页面", "cl-action", () => location.reload());
                    return;
                }
                message(box,"暂时无法同时核对两份完整条款，请重试或下载原件。");
                button(box,"重新核对","cl-action",rerender);
            });
        }

        return {open};
    }

    if (typeof module !== "undefined" && module.exports) module.exports = {pairs, classify, select, groups, table, changeRuns, changeTable, editionDifference};
    else site.ContractEditions = {create, groups};
})(globalThis);
