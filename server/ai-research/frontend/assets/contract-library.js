/* Contract editions come from the reviewed archive, not from live web pages.
 * No model or external search is involved in article matching or comparison.
 */
(function (site) {
    "use strict";
    const URL_BASE = "/api/broker/margin-contracts/library";
    const TOPICS = ["展期", "维持担保比例", "追加担保", "强制平仓", "保证金", "利率", "还款", "通知", "变更", "争议"];
    const MAX_COLUMNS = 4;
    const order = new Intl.Collator("zh-CN", {numeric: true});
    const listingEvidence = row => row.kind === "contract" && !row.retained && !row.published && !row.effective ?
        row.directory : undefined;
    const dateOf = row => row.published || row.effective || listingEvidence(row)?.listed || "";
    const ready = row => row?.state === "indexed" && row.count > 0;
    const id = value => /^[a-f0-9]{32}$/.test(value);
    const oneLine = str => str.replace(/\s+/g, " ").trim();
    const shorten = (s, n) => s.length > n ? s.slice(0, n) + "…" : s;

    // An explicit, reciprocal announcement is separate evidence. Never borrow a sibling notice's dates.
    function directNotice(doc, byId) {
        if (!doc?.legal || doc.retained || doc.kind !== "contract" || !doc.source || !doc.id) return null;
        const notices = (doc.related || []).map(key => byId.get(key)).filter(n =>
            n && n.kind === "notice" && !n.retained && n.legal === doc.legal &&
            doc.source === n.url && n.related?.includes(doc.id));
        return notices.length === 1 ? notices[0] : null;
    }

    function dateReview(docs, byId, encodeTable) {
        return encodeTable(["证券公司", "公示全称", "主合同", "版本", "本件发布日", "本件生效或适用日",
            "本件原文依据", "明细目录列示日期", "栏目首页列示日期", "目录核对日", "明细目录", "栏目首页",
            "直接关联公告", "公告发布日", "公告所列生效或适用日", "公告原文依据", "公告地址", "公告存档编号",
            "主合同地址", "官网出处", "存档编号", "存档状态"],
            docs.filter(r => r.kind === "contract").map(r => {
                const n = directNotice(r, byId);
                const p = listingEvidence(r);
                return [r.broker, r.legal, r.title, r.version, r.published, r.effective, r.evidence,
                    p?.listed, p?.overview, p?.checked, p?.index, p?.front, n?.title, n?.published,
                    n?.effective, n?.evidence, n?.url, n?.id, r.url, r.source, r.id, r.retained ? "同址旧存档" : "当前存档"]
                    .map(x => x ?? "");
            }));
    }

    function timeline(records, oldest = false) {
        const dir = oldest ? 1 : -1;
        return [...records].sort((a, b) =>
            Number(!dateOf(a)) - Number(!dateOf(b)) ||
            dir * (dateOf(a).localeCompare(dateOf(b)) || order.compare(a.version, b.version)) ||
            Number(b.kind === "contract") - Number(a.kind === "contract") ||
            dir * a.archived.localeCompare(b.archived) || order.compare(a.title, b.title) || a.id.localeCompare(b.id));
    }

    function earlier(ordered, doc) {
        // A second publication on the same day does not imply precedence.
        return ordered.find(r => ready(r) && r.legal === doc.legal && r.kind === doc.kind &&
            listingEvidence(r)?.index === listingEvidence(doc)?.index &&
            dateOf(r) && dateOf(doc) && dateOf(r) < dateOf(doc));
    }

    function articleLabel(c) {
        const lead = oneLine(c.body).replace(/^第\s*[\d０-９零一二三四五六七八九十百〇两壹贰叁肆伍陆柒捌玖拾佰\s]+条\s*/, "");
        return c.label + "  " + shorten(lead, 26);
    }

    function ranges(clauses) {
        // Groups are contiguous runs. An identically titled section elsewhere stays separate.
        const parts = [], chapters = [], sections = [];
        let chapter, section;
        for (const c of clauses) {
            if (c.chapter !== (chapter?.title || "")) {
                chapter = null;
                section = null;
                if (c.chapter) {
                    chapter = {key: "c" + c.ordinal, title: c.chapter, items: []};
                    chapters.push(chapter);
                }
            }
            chapter?.items.push(c);
            if (c.section !== (section?.title || "")) {
                section = null;
                if (c.section) {
                    section = {key: "s" + c.ordinal, title: c.section, items: []};
                    sections.push(section);
                }
            }
            section?.items.push(c);
            parts.push({key: "a" + c.ordinal, title: articleLabel(c), items: [c]});
        }
        return {parts, chapters, sections};
    }

    function byPage(parts, doc) {
        const pages = new Map();
        if (doc.fileType !== "pdf" || !Number.isInteger(doc.pages) || doc.pages < 1 || doc.pages > 1000) return pages;
        let previous = 0;
        for (const part of parts) {
            const {firstPage, lastPage} = part.items[0];
            if (!Number.isInteger(firstPage) || !Number.isInteger(lastPage) || firstPage < 1 || firstPage < previous ||
                lastPage < firstPage || lastPage > doc.pages) return new Map();
            for (let i = firstPage; i <= lastPage; i++) {
                if (!pages.has(i)) pages.set(i, []);
                pages.get(i).push(part);
            }
            previous = lastPage;
        }
        return pages;
    }

    function readRanges(row, data) {
        if (row.readingKey !== data.readingKey || (row.readingKey !== undefined || row.outline) &&
            (!/^[a-f0-9]{64}$/.test(row.readingKey) || row.pages !== data.pages || data.state !== "indexed"))
            throw Object.assign(new Error("正文版本已变动"), {staleReading: true});
        if (data.id !== row.id || data.clauses.length !== row.count || !data.clauses.length ||
            !!row.outline !== !!data.outline) throw Error();
        if (!row.outline) return ranges(data.clauses);
        const notes = data.outline.marks;
        if (!Array.isArray(notes) || notes.length !== row.outline.marks.length) throw Error();
        const clauses = data.clauses.map(c => ({...c, checks: []}));
        for (const [i, note] of notes.entries()) {
            const {ordinal, page, quote} = note;
            const c = clauses[ordinal - 1], source = row.outline.marks[i];
            if (source.ordinal !== ordinal || source.page !== page || c?.ordinal !== ordinal ||
                !Number.isSafeInteger(page) || !(c.firstPage <= page && page <= c.lastPage) ||
                typeof quote !== "string" || !quote || !c.body.includes(quote)) throw Error();
            c.checks.push(note);
        }
        return ranges(clauses);
    }

    function excerpt(part) {
        const list = part.items;
        const head = list[0], tail = list.at(-1);
        const number = list.length === 1 ? head.label : head.label + "至" + tail.label;
        const pages = !head.firstPage ? "" : "PDF 第 " + head.firstPage +
            (head.firstPage === tail.lastPage ? "" : "–" + tail.lastPage) + " 页";
        return {number, pages, location: [head.chapter, part.key[0] === "c" ? "" : head.section, number]
            .filter(Boolean).join(" · "), body: list.map((c, i) =>
                (part.key[0] === "c" && c.section && c.section !== list[i - 1]?.section
                    ? c.section + "\n" : "") + c.body).join("\n\n")};
    }

    function occurrences(body, term) {
        if (!term) return [];
        const starts = [];
        let from = 0;
        while (from < body.length) {
            const next = body.indexOf(term, from);
            if (next === -1) break;
            starts.push(next);
            from = next + term.length;
        }
        return starts;
    }

    function hitPreview(c, start) {
        if (start < 0) return "章名命中";
        // The option already prints the label. Adjust only the display window,
        // never the search offsets, clause text, cross-references or exports.
        const end = c.body.indexOf("条") + 1;
        const first = c.body.slice(0, end).normalize("NFKC").replace(/\s/g, "");
        const skip = first === c.label ? end : 0;
        const from = Math.max(skip, start - 8);
        return (from > skip ? "…" : "") + shorten(oneLine(c.body.slice(from)), 26);
    }

    function suggestions(parts, term) {
        if (!term) return [];
        const hits = [];
        for (const part of parts) {
            const c = part.items[0];
            const locations = occurrences(c.body, term);
            const heading = c.chapter.includes(term) || c.section.includes(term);
            if (!locations.length && !heading) continue;
            const start = locations[0] ?? -1;
            const rank = (heading ? 4 : 0) + (start >= 0 && start <= 24 ? 8 : 0) +
                Math.min(7, locations.length) - (/释义|定义|术语/.test(c.chapter + c.body.slice(0, 16)) ? 12 : 0);
            hits.push({part, rank, snippet: hitPreview(c, start), count: locations.length});
        }
        return hits.sort((a, b) => b.rank - a.rank || a.part.items[0].ordinal - b.part.items[0].ordinal);
    }

    function pick(options, key, query) {
        const hits = suggestions(options.parts, query);
        const requested = [...options.parts, ...options.chapters, ...options.sections].find(p => p.key === key);
        // Don't substitute an unrelated provision on a missing match or invalid saved selection.
        const part = key ? requested : query ? hits[0]?.part : options.parts[0];
        return {hits, part, manual: !!requested};
    }

    // Keep every character in the two original readings, including punctuation and numbers.
    // Compare changed spans within matched sentences where possible. Bound CPU and memory
    // for very long chapters by falling back to a single clearly labelled replacement.
    function difference(oldText, newText) {
        const chunks = [];
        let budget = 1600000, coarse = false;
        function emit(which, text) {
            if (!text) return;
            if (chunks.at(-1)?.which === which) chunks.at(-1).text += text;
            else chunks.push({which, text});
        }
        function align(x, y, sentences) {
            if (x === y) return emit("same", x);
            if (!x || !y) {
                emit("old", x);
                emit("new", y);
                return;
            }
            const tokens = s => sentences ? s.match(/[^。！？；\n]*[。！？；\n]|[^。！？；\n]+$/gu) || [] : Array.from(s);
            const a = tokens(x), b = tokens(y);
            let i = 0, j = 0, n = a.length, m = b.length;
            while (i < n && j < m && a[i] === b[j]) { i++; j++; }
            emit("same", a.slice(0, i).join(""));
            while (n > i && m > j && a[n - 1] === b[m - 1]) { n--; m--; }
            function replace(a0, b0) {
                const removed = a.slice(a0, i).join(""), added = b.slice(b0, j).join("");
                if (sentences && removed && added) align(removed, added, false);
                else { emit("old", removed); emit("new", added); }
            }
            const width = m - j + 1, cost = (n - i + 1) * width;
            if (i === n || j === m || cost > budget) {
                if (i < n && j < m) coarse = true;
                const a0 = i, b0 = j;
                i = n; j = m;
                replace(a0, b0);
            } else {
                budget -= cost;
                const lens = new Uint32Array(cost);
                const offset = i * width + j;
                const pos = (p, q) => p * width + q - offset;
                for (let p = n - 1; p >= i; p--)
                    for (let q = m - 1; q >= j; q--)
                        lens[pos(p, q)] = a[p] === b[q] ? 1 + lens[pos(p + 1, q + 1)] :
                            Math.max(lens[pos(p + 1, q)], lens[pos(p, q + 1)]);
                while (i < n || j < m) {
                    const a0 = i, b0 = j;
                    while ((i < n || j < m) && (i === n || j === m || a[i] !== b[j])) {
                        if (i < n && (j === m || lens[pos(i + 1, j)] >= lens[pos(i, j + 1)])) i++;
                        else j++;
                    }
                    replace(a0, b0);
                    if (i < n && j < m) { emit("same", a[i]); i++; j++; }
                }
            }
            emit("same", a.slice(n).join(""));
        }
        align(oldText, newText, true);
        return {chunks, coarse};
    }

    function coverage(rows) {
        const texts = rows.filter(ready);
        const firms = items => new Set(items.map(r=>r.legal)).size;
        const main = texts.filter(r=>r.kind === "contract");
        const extra = texts.filter(r=>r.kind === "supplement");
        const label = items => firms(items)+" 家 "+items.length+" 份";
        const retained = texts.filter(r=>r.retained).length;
        return "可按条对比 "+label(texts)+"，其中主合同 "+label(main)+"、补充协议 "+label(extra)+
            (retained ? "，含同址旧存档 "+retained+" 份" : "");
    }

    function setup(opts) {
        const {root, nav, box, directory, signal, initial, restore, selectedBroker, sources, asOf,
            node, button, field, external, address, TYPES, encodeTable, offer} = opts;
        const modes = [["", "材料目录"], ["history", "版本演进"], ["search", "条款检索"], ["compare", "条款对比"], ["editions", "整版对照"], ["amendments", "修订表"]];
        const directoryData = opts.catalog;
        const coverageState = initial.get("category") === "coverage" ? new URLSearchParams(initial) : new URLSearchParams();
        if (directoryData?.registry?.qualified) {
            modes.push(["coverage", "收录核查"]);
            nav.classList.add("has-coverage");
        }
        const tabs = new Map(modes.map(([key, label]) => [key, button(nav, label, "cl-mode", () => show(key))]));
        const cache = new Map();
        let view = "", serial = 0, metadata, all, byId, firms, comparable;
        let broker = "", focus = "", oldest = initial.get("sort") === "oldest", textsOnly = initial.get("scope") === "texts";
        let query = initial.get("category") === "compare" ? (initial.get("topic") || "").trim().slice(0, 48) : TOPICS[0];
        let columns = [], badLink = false;
        const incoming = initial.get("category");
        let editionGroups, revisions, amendments, search, revision, changes, conditions, questionState;
        const size = bytes => bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.ceil(bytes / 1024) + " KB";
        const valid = token => !signal.aborted && token === serial && root.isConnected;
        const dates = r => [r.published ? r.published + " 发布" : "发布日未注明", r.effective && r.effective + " 生效或适用",
            listingEvidence(r) && "明细目录 " + listingEvidence(r).listed].filter(Boolean).join("  ·  ");
        const caption = r => [r.version || r.published || r.effective || "未标版本",
            listingEvidence(r) ? "目录 " + listingEvidence(r).listed : r.version && dateOf(r),
            r.retained && "旧存档", r.archived && r.retained && r.archived].filter(Boolean).join(" · ");

        function save() {
            if (signal.aborted || !view) return;
            const q = new URLSearchParams({view: "contracts", category: view});
            if (view === "history") {
                if (broker) q.set("mode", broker);
                if (focus) q.set("tag", focus);
                if (oldest) q.set("sort", "oldest");
                if (textsOnly) q.set("scope", "texts");
            } else {
                if (columns.length) q.set("tag", columns.map(c => c.row.id).join("."));
                if (columns.some(c => c.key)) q.set("name", columns.map(c => c.key).join("."));
                if (query) q.set("topic", query);
            }
            history.replaceState(null, "", "?" + q);
        }

        async function load() {
            if (metadata) return metadata;
            metadata = site.App.fetchJson(URL_BASE, {signal, cache: "no-store"}).then(data => {
                if (signal.aborted) return;
                if (!Array.isArray(data.documents) || data.documents.some(r => !id(r.id))) throw Error();
                all = timeline(data.documents);
                revision = data.searchKey;
                byId = new Map(all.map(doc => [doc.id, doc]));
                comparable = all.filter(ready);
                editionGroups = site.ContractEditions?.groups(comparable) || new Map();
                firms = new Map([...sources.keys()].map(name => [name, []]));
                for (const row of all) {
                    if (!firms.has(row.broker)) firms.set(row.broker, []);
                    firms.get(row.broker).push(row);
                }
                const rank = name => firms.get(name).filter(ready).length;
                firms = new Map([...firms].sort(([a, x], [b, y]) => rank(b) - rank(a) ||
                    y.length - x.length || order.compare(a, b)));
            }).catch(err => { metadata = null; throw err; });
            return metadata;
        }

        function read(r) {
            if (!cache.has(r.id)) {
                const promise = site.App.fetchJson(URL_BASE + "/" + r.id, {signal, cache: "no-store"}).then(data => {
                    return readRanges(r, data);
                }).catch(err => { cache.delete(r.id); throw err; });
                if (cache.size >= 12) cache.delete(cache.keys().next().value);
                cache.set(r.id, promise);
            }
            return cache.get(r.id);
        }

        function files(parent, row) {
            const a = node(parent, "a", "cl-download", "下载存档 · " + row.fileType.toUpperCase() + " " + size(row.size));
            a.href = URL_BASE + "/" + row.id + "/file";
            a.download = "";
            a.title = row.legal + " · " + row.title + " · " + row.archived + " 入库";
            const label = row.attachmentNumber ? "官网公告 · 附件 " + row.attachmentNumber : "官网原文";
            external(parent, label, row.url, "cl-original");
        }

        function source(parent, row) {
            const what = row.fileType === "txt" ? "网页可见文字" : row.fileType === "html.txt" ? "网页源码" : "官方附件";
            node(parent, "span", "cl-source", row.archived + " 入库 · " + what +
                (row.pages ? " · " + row.pages + " 页" : ""));
        }

        function message(parent, text) {
            const p = node(parent, "p", "cl-hint", text);
            p.setAttribute("role", "status");
            return p;
        }

        function openChapter(row, prior, key = "") {
            if (!ready(row)) return;
            const items = prior ? [prior, row] : [row];
            columns = items.map(r => ({row: r, key}));
            query = prior ? TOPICS[0] : "";
            show("compare", {scroll: true});
        }

        function selectBroker(value) {
            badLink = false;
            broker = value;
            focus = "";
            renderHistory();
        }

        function dateEvidence(body, row) {
            const p = listingEvidence(row);
            const notice = directNotice(row, byId);
            if (!p && !notice) return;
            const note = node(body, "div", "cl-date-proof");
            if (p) {
                node(note, "strong", "", "官网目录核对");
                const refs = node(note, "div", "cl-references");
                external(refs, "明细目录 " + p.listed, p.index, "cl-original");
                external(refs, "栏目首页 " + p.overview, p.front, "cl-original");
                node(note, "p", "cl-note", (p.listed !== p.overview ? "两处日期不一致。" : "") +
                    "明细日期仅辅助排序，发布日和生效日待核。目录核对日 " + p.checked);
            } else {
                node(note, "strong", "", "对应公告");
                const refs = node(note, "div", "cl-references");
                button(refs, notice.title, "cl-link", () => {
                    textsOnly = false;
                    focus = notice.id;
                    renderHistory();
                });
                node(note, "div", "cl-date", [notice.published ? notice.published + " 发布" : "公告发布日未注明",
                    notice.effective ? "公告所列生效或适用日 " + notice.effective : "公告适用日待核"].join("  ·  "));
                if (notice.evidence) node(note, "blockquote", "cl-proof", notice.evidence);
            }
        }

        function renderHistory() {
            box.replaceChildren();
            if (!firms.has(broker)) broker = firms.keys().next().value;
            const series = firms.get(broker);
            const controls = node(box, "div", "cl-history-tools");
            const selector = field(controls, "选择演进券商",
                [...firms].map(([name, rows]) => [name, name + "  ·  " + rows.length + " 份"]), broker);
            selector.onchange = () => selectBroker(selector.value);
            const kind = field(controls, "演进材料类别", [["", "全部材料"], ["texts", "合同与补充协议"]], textsOnly ? "texts" : "");
            kind.onchange = () => { textsOnly = !!kind.value; selectBroker(broker); };
            const sort = field(controls, "演进时间顺序", [["", "从新到旧"], ["oldest", "从旧到新"]], oldest ? "oldest" : "");
            sort.onchange = () => { oldest = !!sort.value; renderHistory(); };
            if (site.ContractChanges) {
                button(controls,"变更追踪","cl-action",()=>show("changes",{scroll:true}));
                if (site.ContractObjections)
                    button(controls,"异议对读","cl-action",()=>show("changes",{scroll:true,review:true}));
                button(controls,"适用日历","cl-link",()=>show("changes",{scroll:true,dates:true}));
                if (site.ContractIntervals)
                    button(controls,"公告间隔","cl-link",()=>show("changes",{scroll:true,intervals:true}));
            }
            const visible = timeline(series.filter(r => !textsOnly || r.kind === "contract" || r.kind === "supplement"), oldest);
            const intro = node(box, "div", "cl-headline");
            const top = node(intro, "div", "cl-heading");
            const owner = sources.get(broker);
            node(top, "h3", "", owner?.legal || series[0].legal);
            node(top, "span", "cl-count", series.filter(r => r.kind === "contract").length + " 份合同 · " +
                series.filter(ready).length + " 份可按条查阅 · " + series.filter(r => r.kind === "notice").length + " 份公告");
            if (owner) external(top, owner.section, owner.page, "cl-original");
            if (!series.length) {
                message(intro, "这家券商的官网栏目已经核对，尚无已归档的合同或变更材料。可通过上方链接查阅官网。");
                save();
                return;
            }
            const indexedDates = visible.some(listingEvidence);
            const contracts = visible.filter(r => r.kind === "contract");
            if (contracts.length) {
                const candidate = contracts.find(d => editionGroups.get(d.legal)?.includes(d));
                if (candidate && site.ContractChronology && contracts.every(d => d.legal === candidate.legal)) {
                    button(controls, "历版变动", "cl-action", () =>
                        show("editions", {row:candidate, sequence:true, scroll:true}));
                }
                button(controls, "导出主合同日期", "cl-link",
                    () => offer(dateReview(contracts, byId, encodeTable), "主合同日期核对"));
            }
            node(intro, "p", "cl-note", "按发布日期排列，未注明时用生效或适用日" +
                (indexedDates ? "，两者均缺时参考标明的官网明细目录日期" : "") +
                "，其余放在最后。同日按版本标注排序。收录的最新版本未必适用于你的账户。");
            const linked = contracts.filter(d => directNotice(d, byId)).length;
            if (linked) node(intro, "p", "cl-note", linked + " 份主合同可核对直接出处公告。公告日期单独列出，不补填到合同。");
            const line = node(box, "div", "cl-timeline");
            let last = null, selected;
            const jump = new Set();
            for (const r of visible) {
                const year = dateOf(r).slice(0, 4) || "未注明日期";
                if (last !== year) {
                    last = year;
                    node(line, "h4", "cl-year", year);
                }
                const card = node(line, "article", "cl-event");
                card.tabIndex = -1;
                jump.add(r.id);
                if (r.id === focus) {
                    selected = card;
                    card.classList.add("cl-target");
                }
                const rail = node(card, "div", "cl-stamp");
                node(rail, "time", "", dateOf(r) || "日期待核");
                node(rail, "span", "", r.published ? "发布" : r.effective ? "生效或适用" :
                    listingEvidence(r) ? "目录列示" : "未注明");
                const body = node(card, "div", "cl-event-body");
                const meta = node(body, "div", "mc-meta");
                node(meta, "span", "mc-kind mc-" + r.kind, TYPES[r.kind]);
                if (r.version) node(meta, "strong", "cl-version", r.version);
                if (r.retained) node(meta, "span", "mc-pending", "同址旧存档");
                if (r.effective && r.published) node(meta, "span", "cl-date", r.effective + " 生效或适用");
                node(body, "h3", "", r.title);
                if (r.evidence) node(body, "blockquote", "cl-proof", r.evidence);
                if (r.topics.length) node(body, "p", "mc-topics", r.topics.join("  ·  "));
                if (r.state === "scan" || !ready(r) && ["contract", "supplement"].includes(r.kind))
                    node(body, "p", "cl-note", r.state === "scan" ? "扫描件，尚无可核对的条款文字。" : "未可靠识别条款边界，请查阅存档。");
                if (r.kind === "contract") dateEvidence(body, r);
                if (r.outline) {
                    const marks = r.outline.marks;
                    const notes = node(body, "div", "cl-proofreader");
                    node(notes, "strong", "", "按 PDF 字形转写");
                    node(notes, "span", "", marks.length ? " 原件有疑字，按原样收录。点击核对" : " 使用前请核对原件");
                    for (const m of marks)
                        button(notes, "第 " + m.page + " 页 · 第 " + m.ordinal + " 条", "cl-link",
                            () => openChapter(r, null, "a" + m.ordinal));
                }
                const links = node(body, "div", "cl-actions");
                if (r.amendmentCount && !r.retained)
                    button(links, "查看修订表 " + r.amendmentCount + " 行", "cl-action cl-to-amendments",
                        () => show("amendments", {row: r, scroll: true}));
                if (ready(r)) {
                    button(links, "查阅 " + r.count + " 条", "cl-action", () => openChapter(r));
                    const prev = earlier(series, r);
                    if (editionGroups.get(r.legal)?.includes(r))
                        button(links, "整版对照", "cl-action cl-to-editions", () =>
                            show("editions", {row: r, prior: prev, scroll: true}));
                    if (prev) {
                        const b = button(links, listingEvidence(r) ? "按目录对比前一份" : "与较早版本对比", "cl-action", () => openChapter(r, prev));
                        b.title = (listingEvidence(r) ? "第 1 列目录日期较早，实际适用顺序待核 · " :
                            "第 1 列为已收录的较早版本 · ") + caption(prev);
                    }
                }
                files(links, r);
                const related = r.related.map(k => byId.get(k)).filter(x => x && x.legal === r.legal);
                if (related.length) {
                    const links = node(body, "div", "cl-references");
                    node(links, "span", "", "关联材料");
                    for (const d of related) {
                        const b = button(links, TYPES[d.kind] + " · " + caption(d) +
                            (d.effective ? " · " + d.effective + " 起适用" : ""), "cl-link", () => {
                            textsOnly = false;
                            focus = d.id;
                            renderHistory();
                        });
                        b.title = d.title;
                    }
                }
                source(body, r);
            }
            if (badLink) message(intro, "所选材料暂不在可见存档中。");
            if (!visible.length) message(line, "还没有这家券商的合同文本或补充协议，可切换到全部材料查看公告。");
            if (!jump.has(focus)) focus = "";
            save();
            if (selected) {
                selected.focus({preventScroll: true});
                selected.scrollIntoView({block: "center"});
            }
        }

        function available(place) {
            return comparable.filter(r => !columns.some((c, i) => i !== place && c.row.id === r.id));
        }

        function appendColumn() {
            const pool = available(columns.length);
            const row = pool.find(d => columns.every(c => c.row.legal !== d.legal)) || pool[0];
            if (row && columns.length < MAX_COLUMNS) columns.push({row, key: ""});
        }

        function group(select, label, options) {
            if (!options.length) return;
            const list = node(select, "optgroup");
            list.label = label;
            for (const [value, text] of options) node(list, "option", "", text).value = value;
        }

        function command(place, key, run) {
            return () => {
                badLink = false;
                run();
                if (!columns.length) appendColumn();
                renderCompare({place: Math.min(columns.length - 1, place), key});
            };
        }

        function selectors(parent, col, i) {
            const doc = col.row, n = i + 1;
            const nav = node(parent, "div", "cl-colhead");
            node(nav, "span", "cl-pos", i ? "对照 " + i : "基准");
            if (i) button(nav, "设为基准", "cl-link", command(0, "company", () => {
                columns.splice(i, 1);
                columns.unshift(col);
            }));
            if (columns.length > 1)
                button(nav, "移除", "cl-link", command(i, "company", () => columns.splice(i, 1)))
                    .setAttribute("aria-label", "移除第 " + n + " 列");
            const pool = available(i);
            const choices = [...new Set(pool.map(r => r.broker))].sort(order.compare);
            const issuer = field(parent, "第 " + n + " 列券商", choices.map(name => [name, name]), doc.broker);
            issuer.classList.add("cl-company");
            issuer.onchange = command(i, "company", () => {
                columns[i] = {row: pool.find(r => r.broker === issuer.value), key: ""};
            });
            const versions = pool.filter(r => r.broker === doc.broker);
            const labels = versions.map(caption);
            const version = field(parent, "第 " + n + " 列合同版本", versions.map((r, j) => {
                const label = labels[j];
                return [r.id, labels.indexOf(label) === labels.lastIndexOf(label) ? label :
                    label + " · " + r.title + " · " + r.id.slice(0, 6)];
            }), doc.id);
            version.classList.add("cl-edition");
            version.onchange = command(i, "edition", () => {
                columns[i] = {row: byId.get(version.value), key: ""};
            });
            node(parent, "strong", "cl-doc-title", doc.title);
            node(parent, "span", "cl-sm", dates(doc) + " · " + doc.count + " 条");
            const links = node(parent, "div", "cl-actions");
            files(links, doc);
            button(links, "看演进", "cl-link", () => show("history", {row: doc, scroll: true}));
        }

        function pageGuide(parent, i, col, opts, part) {
            const pages = byPage(opts.parts, col.row);
            if (!pages.size) return;
            const panel = node(parent, "details", "cl-guide");
            node(panel, "summary", "", "按 PDF 页码查条款");
            node(panel, "div", "cl-sm", "按文件页序，含跨页条款。仅列已定位的页，选择后查阅整条。");
            const start = part?.items[0].firstPage;
            const select = field(panel, "第 " + (i + 1) + " 列 PDF 页码",
                [...pages].map(([n, list]) => [String(n), "第 " + n + " 页  ·  " + list.length + " 条"]),
                String(start || pages.keys().next().value));
            const links = node(panel, "div", "cl-page-links");
            function update() {
                links.replaceChildren();
                for (const entry of pages.get(Number(select.value))) {
                    const c = entry.items[0];
                    const label = (c.firstPage < Number(select.value) ? "续 · " : "") + entry.title;
                    const b = button(links, label, "cl-link", command(i, "part", () => { col.key = entry.key; }));
                    if (entry.key === part?.key) b.setAttribute("aria-current", "true");
                }
            }
            select.onchange = update;
            panel.ontoggle = () => { if (panel.open && !links.childElementCount) update(); };
        }

        function provision(parent, i, col, opts, choice) {
            const {hits, part} = choice;
            const select = field(parent, "第 " + (i + 1) + " 列章节或条款", [], "");
            select.classList.add("cl-part");
            const first = query ? (hits.length ? "关键词首选 · " + hits[0].part.items[0].label : "无匹配，手动选择章节或条款") :
                "从第一条开始";
            node(select, "option", "", first).value = "";
            if (col.key && !part) node(select, "option", "", "所选条目已不可用").value = col.key;
            group(select, "含「" + query + "」的段落或章名", hits.map(h =>
                [h.part.key, h.part.items[0].label + "  " + h.snippet]));
            group(select, "整章", opts.chapters.map(c => [c.key, c.title + "（" + c.items.length + " 条）"]));
            group(select, "整节", opts.sections.map(s => [s.key, s.items[0].chapter + " · " + s.title]));
            const suggested = new Set(hits.map(h => h.part.key));
            group(select, hits.length ? "其他条款" : "逐条选择",
                opts.parts.filter(p => !suggested.has(p.key)).map(p => [p.key, p.title]));
            select.value = col.key;
            select.onchange = command(i, "part", () => { col.key = select.value; });
            const text = (choice.manual ? "手动选取" : query ? "关键词定位" : "按原文顺序") +
                (query ? " · 全文命中 " + hits.length + " 条" : "");
            node(parent, "div", "cl-sm", text);
            if (col.row.outline) node(parent, "div", "cl-sm", "按 PDF 字形转写，使用前请核对存档原件。");
            pageGuide(parent, i, col, opts, part);
            if (!part) return;
            const selected = excerpt(part);
            const locator = node(parent, "div", "cl-location");
            node(locator, "strong", "", selected.location);
            if (selected.pages) node(locator, "span", "cl-pages", selected.pages);
        }

        function reading(parent, col, selected, i) {
            if (!selected) {
                message(parent, col.key ? "条款定位已失效，请重新选择。" : "未命中该词。可换个说法或手动选择。");
                return;
            }
            for (const m of selected.checks)
                node(parent, "div", "cl-proofreader", "原件疑字 · 第 " + m.page + " 页「" + m.quote + "」按原样收录，请核对 PDF。");
            const body = selected.body;
            const hits = occurrences(body, query);
            const strip = node(parent, "div", "cl-reading-head");
            node(strip, "span", "cl-label", col.row.broker + " · " + selected.number);
            const label = node(strip, "span", "cl-sm");
            const region = node(parent, "div", "cl-prose");
            region.setAttribute("aria-label", "第 " + (i + 1) + " 列 " + col.row.broker + " " + selected.number);
            region.tabIndex = 0;
            const marks = [];
            let last = 0, active = 0;
            for (const offset of hits) {
                region.append(document.createTextNode(body.slice(last, offset)));
                marks.push(node(region, "mark", "cl-hit", query));
                last = offset + query.length;
            }
            region.append(document.createTextNode(body.slice(last)));
            const move = step => {
                marks[active]?.classList.remove("cl-current");
                active = (active + step + hits.length) % hits.length;
                label.textContent = (active + 1) + " / " + hits.length + " 处";
                const mark = marks[active];
                mark.classList.add("cl-current");
                region.scrollTop += mark.getBoundingClientRect().top - region.getBoundingClientRect().top -
                    Math.floor(region.clientHeight / 3);
            };
            if (hits.length) {
                if (hits.length > 1) {
                    button(strip, "上处", "cl-link", () => move(-1));
                    button(strip, "下处", "cl-link", () => move(1));
                }
                move(0);
            } else label.textContent = query ? "所选正文未命中" : body.length + " 字符";
            if (body.length > 420) {
                const b = button(strip, "展开", "cl-link", () => {
                    const large = region.classList.toggle("cl-expanded");
                    b.textContent = large ? "收起" : "展开";
                    b.setAttribute("aria-expanded", String(large));
                    if (!large && hits.length) move(0);
                });
                b.setAttribute("aria-expanded", "false");
            }
        }

        function differences(parent, selections) {
            if (!selections[0] || !selections.slice(1).some(Boolean)) return;
            const aside = node(parent, "section", "cl-diffs");
            node(aside, "h3", "", "与基准的文字差异");
            node(aside, "p", "cl-note", "划线表示仅见于基准，下划线表示仅见于对照。页眉、空格和换行也可能造成差异。请核对合同原件及修订公告。");
            selections.slice(1).forEach((s, i) => {
                if (!s) return;
                const item = node(aside, "details", "cl-diff");
                const title = (r, n) => r.broker + " · " + caption(r) + " · " + n;
                node(item, "summary", "", title(columns[0].row, selections[0].number) + "  →  " + title(columns[i + 1].row, s.number));
                let ready = false;
                item.ontoggle = () => {
                    if (ready || !item.open) return;
                    ready = true;
                    if (selections[0].body === s.body) return message(item, "两段存档文字一致。");
                    const {chunks, coarse} = difference(selections[0].body, s.body);
                    if (coarse) message(item, "长段落的差异按整段标记。");
                    const text = node(item, "div", "cl-prose cl-inline");
                    text.tabIndex = 0;
                    for (const c of chunks) {
                        if (c.which === "same") text.append(document.createTextNode(c.text));
                        else node(text, c.which === "old" ? "del" : "ins", "", c.text);
                    }
                };
            });
        }

        function csv(selections) {
            const hasOutline = columns.some(c => c.row.outline);
            const rows = columns.flatMap(({row}, i) => {
                const s = selections[i];
                // Stay inside common spreadsheet cell limits without truncating a chapter.
                const segments = Array.from(s?.body || "");
                const output = [];
                for (let j = 0; j < Math.max(segments.length, 1); j += 14000)
                    output.push([i ? "对照 " + i : "基准", row.legal, row.title, row.version,
                        row.published, row.effective, row.archived, row.id, query, s ? "已选" : "未选到条款",
                        s?.location, s?.pages, String(output.length + 1), segments.slice(j, j + 14000).join(""), row.url,
                        ...(!hasOutline ? [] : [row.outline ? "按 PDF 字形转写" : "",
                            (s?.checks || []).map(m => "第 " + m.page + " 页「" + m.quote + "」").join("、")])]);
                return output;
            });
            offer(encodeTable(["列", "公示全称", "原件标题", "版本", "发布", "生效或适用", "入库", "存档编号",
                "关键词", "定位", "章节与条款", "原件页码", "分段", "存档文字", "官网原件",
                ...(hasOutline ? ["转写方式", "原件疑字（整段）"] : [])], rows), "两融合同条款对比");
        }

        function renderCompare(target) {
            box.replaceChildren();
            if (!columns.length) {
                message(box, badLink ? "链接中的合同不在当前可比范围内。" :
                    "还没有可定位条款的合同，可到版本演进下载原件。");
                if (badLink && comparable.length)
                    button(box, "重新选择合同", "cl-action", () => show("compare"));
                save();
                return;
            }
            if (site.ContractConditions && all.some(d => d.conditionCount)) {
                const entry = node(box, "div", "cl-actions cc-entry");
                node(entry, "span", "cl-note", "查看展期、担保物提取和追保期限的原文，可按版本并排对读。");
                button(entry, conditions ? "返回关键条件对读" : "关键条件对读", "cl-action",
                    () => show("conditions", {scroll:true}));
            }
            const toolbar = node(box, "div", "cl-compare-tools");
            const form = node(toolbar, "form", "cl-search");
            const input = node(form, "input");
            input.type = "search";
            input.maxLength = 48;
            input.value = query;
            input.placeholder = "按关键词定位章节和条款";
            input.setAttribute("aria-label", "在所选合同中查找");
            const run = term => {
                query = term.trim().slice(0, 48);
                for (const c of columns) c.key = "";
                renderCompare({key: "search"});
            };
            form.onsubmit = e => { e.preventDefault(); run(input.value); };
            node(form, "button", "cl-action", "查找").type = "submit";
            button(form, "清空", "", () => run(""));
            const actions = node(toolbar, "div", "cl-actions");
            const add = button(actions, "＋ 添加合同", "cl-action", command(columns.length, "company", appendColumn));
            add.disabled = columns.length >= Math.min(MAX_COLUMNS, comparable.length);
            const download = button(actions, "导出对比 CSV", "", null);
            download.disabled = true;
            const topics = node(box, "div", "cl-topics");
            for (const topic of TOPICS) {
                const b = button(topics, topic, "cl-topic", () => run(topic));
                b.setAttribute("aria-pressed", String(query === topic));
            }
            const help = node(box, "p", "cl-note", coverage(comparable) +
                "。最多选 4 份。每列可分别选整章、整节或单条。关键词仅用于定位，条号相同不代表含义相同。");
            if (badLink) message(box, "部分已选存档不可用，请重新核对所选合同。");
            const preferred = selectedBroker();
            if (preferred && !comparable.some(d => d.broker === preferred))
                message(box, preferred + "暂时没有可按条对比的合同，以下为当前可选的其他券商。");
            const scroll = node(box, "div", "cl-scroll");
            scroll.tabIndex = 0;
            scroll.setAttribute("role", "region");
            scroll.setAttribute("aria-label", "合同条款对比，可横向滚动");
            const table = node(scroll, "table", "cl-grid");
            table.style.setProperty("--cl-n", String(columns.length));
            node(table, "caption", "cl-caption", "合同版本与条款原文对比");
            const headers = node(node(table, "thead"), "tr");
            const tbody = node(table, "tbody");
            const controls = node(tbody, "tr");
            const text = node(tbody, "tr");
            const results = columns.map((c, i) => {
                const th = node(headers, "th");
                th.scope = "col";
                selectors(th, c, i);
                const position = node(controls, "td", "cl-position");
                const cell = node(text, "td", "cl-reading");
                message(position, "正在读取条款…");
                return {position, cell, th};
            });
            if (columns.length > 1)
                node(help, "span", "cl-narrow", " 左右滑动切换合同。");
            const column = results[target?.place];
            const reveal = () => {
                if (target?.key === "search") input.focus({preventScroll: true});
                if (!column) return;
                const control = (target.key === "part" ? column.position : column.th).querySelector(".cl-" + target.key);
                if (!control) return;
                control.focus({preventScroll: true});
                const {left, right} = control.getBoundingClientRect();
                const bounds = scroll.getBoundingClientRect();
                if (left < bounds.left || right > bounds.right) scroll.scrollLeft += left - bounds.left - 16;
            };
            reveal();
            save();
            const version = ++serial;
            const picks = Array(columns.length).fill(null);
            let failures = 0;
            Promise.all(columns.map(async (c, i) => {
                const {position, cell} = results[i];
                try {
                    const ranges = await read(c.row);
                    if (!valid(version)) return;
                    const choice = pick(ranges, c.key, query);
                    position.replaceChildren();
                    provision(position, i, c, ranges, choice);
                    picks[i] = choice.part && {...excerpt(choice.part), checks: choice.part.items.flatMap(c => c.checks || [])};
                    reading(cell, c, picks[i], i);
                    if (target?.key === "part" && target.place === i) reveal();
                } catch (error) {
                    if (!valid(version)) return;
                    failures++;
                    position.replaceChildren();
                    if (error?.staleReading) {
                        message(position, "目录与正文版本不一致，请刷新后核对。");
                        button(position, "刷新页面", "", () => location.reload());
                        return;
                    }
                    message(position, "本份条款暂不可用。");
                    button(position, "重试", "", () => renderCompare());
                }
            })).then(() => {
                if (!valid(version)) return;
                if (!failures && picks.some(Boolean)) {
                    download.disabled = false;
                    download.onclick = () => csv(picks);
                }
                differences(box, picks);
            });
        }

        function initialPicks() {
            const requested = (initial.get("tag") || "").split(".").slice(0, MAX_COLUMNS);
            const keys = (initial.get("name") || "").split(".");
            for (const [index, value] of requested.entries()) {
                if (!value) continue;
                const row = byId.get(value);
                if (ready(row) && !columns.some(c => c.row.id === row.id)) {
                    const key = /^[acs][1-9]\d{0,2}$/.test(keys[index] || "") ? keys[index] : "";
                    if (keys[index] && !key) badLink = true;
                    columns.push({row, key});
                } else badLink = true;
            }
        }

        async function show(mode, opts = {}) {
            const previous = view;
            view = mode;
            const token = ++serial;
            const activeTab = mode === "changes" ? "history" : mode === "conditions" ? "compare" : mode;
            for (const [key, item] of tabs) item.setAttribute("aria-pressed", String(key === activeTab));
            for (const element of directory) element.hidden = !!mode;
            box.hidden = !mode;
            box.replaceChildren();
            if (!mode) {
                restore();
                return;
            }

            if (mode === "coverage") {
                if (!site.ContractCoverage) {
                    message(box, "无法加载收录核查。请刷新重试。");
                    return;
                }
                message(box, "正在核对当前目录与存档…");
                let documents;
                try {
                    await load();
                    documents = all;
                } catch { /* The checked directory can still be read independently. */ }
                if (!valid(token)) return;
                box.replaceChildren();
                site.ContractCoverage.render({box, data:directoryData, documents, state:coverageState,
                    node, button, external, address, encodeTable, offer,
                    retry:() => show("coverage"), open:row => {
                        show("history", {row});
                        nav.scrollIntoView({block:"start"});
                    }});
                return;
            }
            message(box, "正在读取合同存档…");
            try {
                await load();
            } catch {
                if (!valid(token)) return;
                box.replaceChildren();
                message(box, "合同存档暂时无法读取，仍可在材料目录查看官网原文。");
                button(box, "重新读取存档", "cl-action", () => show(mode, opts));
                return;
            }
            if (!valid(token)) return;
            box.replaceChildren();
            if (!all.length && (mode !== "history" || !firms.size)) {
                message(box, "尚无可用存档，请在材料目录查看已核材料。");
                return;
            }
            const catalog = opts.record && all.find(r => r.catalogId === opts.record.id && !r.retained);
            const row = opts.row || catalog;
            badLink = !!opts.record && !row;
            if (mode === "conditions") {
                const state = opts.questions ? (questionState || new URLSearchParams({topic:"questions"})) :
                    (opts.first ? initial : conditions) || new URLSearchParams();
                if (!site.ContractConditions || !revision) {
                    message(box,"关键条件暂时不可用，可在条款对比中查看原件。");
                    return;
                }
                message(box,"正在核对原文版本…");
                try {
                    const report = await site.App.fetchJson(URL_BASE+"?conditions=true", {signal,cache:"no-store"});
                    if (!valid(token)) return;
                    const rows = site.ContractConditions.reviewed(all,revision,report);
                    box.replaceChildren();
                    site.ContractConditions.open({
                        box, node, button, field, message, files, source, offer, encodeTable,
                        preferred:selectedBroker(), questionState,
                        back: () => show("compare", {scroll:true}),
                        save(q) {
                            if (!valid(token)) return;
                            conditions = q;
                            if (q.get("topic") === "questions") questionState = q;
                            history.replaceState(null,"","?"+q);
                        },
                        compare(selected) {
                            columns = selected.map(r=>({row:r.doc, key:"a"+r.item.ordinal}));
                            query = "";
                            show("compare", {scroll:true});
                        }
                    },all,rows,state,revision);
                } catch {
                    if (!valid(token)) return;
                    box.replaceChildren();
                    message(box,"暂时无法核对条件和原件版本。请刷新页面后重试。");
                    button(box,"返回条款对比","cl-link",()=>show("compare"));
                }
                if (opts.scroll) nav.scrollIntoView({block:"start"});
                return;
            }
            if (mode === "changes") {
                if (!site.ContractChanges) {
                    message(box, "变更追踪暂时无法加载。请刷新重试，或在版本演进查看原件。");
                    return;
                }
                changes ??= site.ContractChanges.create({
                    box, node, button, field, message, encodeTable, offer, initial, files, source, asOf,
                    historyFor: doc => show("history",{row:doc,scroll:true}),
                    amend: doc => show("amendments",{row:doc,scroll:true}),
                    read: doc => openChapter(doc)
                });
                try {
                    changes.open(all,opts.first,opts.dates,opts.review,opts.intervals);
                } catch {
                    box.replaceChildren();
                    message(box,"无法确认原件关联。请在版本演进中逐份核对。");
                }
                if (opts.scroll) nav.scrollIntoView({block:"start"});
                return;
            }
            if (mode === "search") {
                if (!site.ContractSearch || !revision) {
                    message(box, "条款检索暂时无法加载。请刷新重试，或先选择合同进行条款对比。");
                    return;
                }
                search ??= site.ContractSearch.create({
                    box, node, button, field, message, initial, topics: TOPICS, offer, encodeTable,
                    request: (q, business) => site.App.fetchJson(URL_BASE + (business ? "?subject=" : "?search=") +
                        encodeURIComponent(q), {signal, cache:"no-store"}),
                    historyFor: doc => show("history", {row: doc, scroll:true}),
                    amend: (doc, key) => show("amendments", {row:doc, amendment:key, scroll:true}),
                    compare: rows => {
                        columns = rows.map(r=>({row:r.doc, key:"a"+r.hit.ordinal}));
                        query = "";
                        show("compare", {scroll:true});
                    }
                });
                search.open({docs:all,revision,first:opts.first,valid:()=>valid(token)});
                return;
            }
            if (mode === "amendments") {
                if (!site.ContractAmendments) {
                    message(box, "修订表暂时无法加载。请刷新重试，或先在版本演进中下载原件。");
                    return;
                }
                amendments ??= site.ContractAmendments.create({
                    box, node, button, field, encodeTable, offer, initial, files, dates, difference, message, read, excerpt,
                    request: () => site.App.fetchJson(URL_BASE + "?amendments=true", {signal, cache: "no-store"}),
                    rerender: () => show("amendments"),
                    showHistory: doc => show("history", {row: doc})
                });
                amendments.open({all, first: opts.first, row, position:opts.amendment, valid: () => valid(token)});
                if (opts.scroll) nav.scrollIntoView({block: "start"});
                return;
            }
            if (mode === "editions") {
                if (!site.ContractEditions) {
                    message(box, "整版对照暂时无法加载。请刷新重试，或先查阅版本演进和条款对比。");
                    return;
                }
                revisions ??= site.ContractEditions.create({
                    box, node, button, field, encodeTable, offer, initial, read, files, caption, dates,
                    difference, message, types: TYPES, archive: all, lookup: key => byId.get(key),
                    rerender: () => show("editions"),
                    showHistory: doc => show("history", {row: doc}),
                    compare(docs, left, right) {
                        columns = docs.map((row, i) => ({row, key: "a" + (i ? right : left).ordinal}));
                        query = "";
                        show("compare", {scroll: true});
                    }
                });
                revisions.open({firms: editionGroups, first: opts.first, row, prior: opts.prior, showSequence:opts.sequence,
                    broker: broker || selectedBroker(), valid: () => valid(token)});
                if (opts.scroll) nav.scrollIntoView({block: "start"});
                return;
            }
            if (mode === "history") {
                if (opts.first) focus = initial.get("tag") || "";
                else if (row) focus = row.id;
                else if (!previous && selectedBroker()) focus = "";
                if (focus && !byId.has(focus)) badLink = true;
                broker = row?.broker || byId.get(focus)?.broker || (!previous && selectedBroker()) || broker;
                if (focus) textsOnly = textsOnly && ["contract", "supplement"].includes(byId.get(focus)?.kind);
                renderHistory();
            } else {
                if (opts.first) initialPicks();
                if (opts.record && !ready(row)) return show("history", opts);
                if (row) columns = [{row, key: ""}];
                if (!columns.length && !badLink) {
                    const preferred = comparable.find(r => r.broker === selectedBroker());
                    if (preferred) columns.push({row: preferred, key: ""});
                    else appendColumn();
                    appendColumn();
                } else if (row && opts.record) appendColumn();
                renderCompare();
            }
            if (opts.scroll && mode === "compare")
                nav.scrollIntoView({block: "start"});
        }

        if (incoming !== "changes" && incoming !== "conditions" && !modes.some(([key]) => key === incoming && key)) {
            tabs.get("").setAttribute("aria-pressed", "true");
            box.hidden = true;
            // Measure the directory rail after the mode buttons have their final height.
            restore();
        } else show(incoming, {first: true});
        return {
            open: (mode, record) => show(mode, {record, scroll:true}),
            questions: () => show("conditions", {questions:true, scroll:true})
        };
    }

    if (typeof module !== "undefined" && module.exports) {
        module.exports = {timeline, earlier, directNotice, dateReview, ranges, excerpt, suggestions, pick, difference, coverage, byPage, readRanges};
    } else site.ContractLibrary = {setup};
})(globalThis);
