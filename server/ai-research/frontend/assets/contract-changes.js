/* Use the visible archive only. Same dates and similar titles never establish a link. */
(function (site) {
    "use strict";
    const TYPES = {notice:"变更公告", contract:"合同文本", comparison:"修订对照", supplement:"补充协议"};
    const scopes = [["notice","含变更公告"],["all","全部材料组"],["table","有修订表"],["dated","有生效或适用日依据"],
        ["pending","含公告 · 生效日待核"],["text","不含公告"]];
    const sorts = [["latest","最近发布在前"],["oldest","最早发布在前"],["effective","生效或适用日从新到旧"]];
    const size = 6;
    const cn = new Intl.Collator("zh-CN", {numeric:true});
    const ascending = (a,b) => Number(!a) - Number(!b) || a.localeCompare(b);
    const str = s => String(s || "").normalize("NFKC").toLowerCase().trim();
    const day = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) &&
        new Date(s).toISOString().slice(0,10) === s ? s : "";
    const effective = d => d.evidence?.trim() ? day(d.effective) : "";
    const table = d => d.kind === "comparison" || d.amendmentCount > 0;

    function pack(list, unresolved) {
        const docs = [...list].sort((a,b) => ascending(day(a.published),day(b.published)) ||
            Number(b.kind === "notice") - Number(a.kind === "notice") || cn.compare(a.title,b.title) || a.id.localeCompare(b.id));
        const dates = docs.map(d => day(d.published)).filter(Boolean);
        const applies = Array.from(new Set(docs.map(effective).filter(Boolean))).sort();
        const notices = docs.filter(d => d.kind === "notice");
        return {docs, unresolved, key:docs.map(d=>d.id).sort()[0], broker:docs[0].broker, legal:docs[0].legal,
            first:dates[0] || "", last:dates.at(-1) || "", applies, notices, hasTable:docs.some(table),
            headline:(notices.filter(d=>day(d.published)).at(-1) || notices[0] || docs[0]).title};
    }

    function compile(records) {
        const ids = new Set();
        for (const d of records) {
            if (!/^[a-f0-9]{32}$/.test(d.id) || ids.has(d.id)) throw Error("archive identity");
            ids.add(d.id);
        }
        const docs = records.filter(d => !d.retained && d.verified === true);
        const byId = new Map(docs.map(d=>[d.id,d]));
        const links = new Map(docs.map(d=>[d.id,new Set()]));
        const broken = new Set();
        for (const d of docs) {
            const outgoing = new Set();
            if (!Array.isArray(d.related)) {
                broken.add(d.id);
                continue;
            }
            for (const key of d.related) {
                const next = byId.get(key);
                if (!next || !d.legal || d.legal !== next.legal || d.broker !== next.broker ||
                    key === d.id || outgoing.has(key)) {
                    broken.add(d.id);
                    continue;
                }
                outgoing.add(key);
                links.get(d.id).add(key);
                links.get(key).add(d.id);
            }
        }
        const seen = new Set(), result = [];
        for (const doc of docs) {
            if (seen.has(doc.id)) continue;
            // Find the whole component before trusting any pair. With valid distinct references,
            // outdegree N-1 on every member proves a complete reciprocal set.
            const group = [doc];
            seen.add(doc.id);
            for (const d of group) {
                for (const key of links.get(d.id)) {
                    if (seen.has(key)) continue;
                    seen.add(key);
                    group.push(byId.get(key));
                }
            }
            if (group.every(d => !broken.has(d.id) && d.related.length === group.length - 1))
                result.push(pack(group,false));
            else for (const d of group) result.push(pack([d],true));
        }
        return result;
    }

    function select(groups, {broker,scope,sort,query}) {
        const words = str(query).split(/\s+/).filter(Boolean);
        const key = g => sort === "oldest" ? g.first : sort === "effective" ?
            (g.applies.length === 1 ? g.applies[0] : "") : g.last;
        return groups.filter(g => {
            if (broker && broker !== g.broker) return false;
            if (scope === "notice" && !g.notices.length || scope === "text" && g.notices.length ||
                scope === "table" && !g.hasTable || scope === "dated" && !g.applies.length ||
                scope === "pending" && (!g.notices.length || g.applies.length)) return false;
            return !words.length || g.docs.some(d => {
                const text = str([d.legal,d.broker,d.title,d.version,d.evidence,...(d.topics || [])].join(" "));
                return words.every(word => text.includes(word));
            });
        }).sort((a,b) => compareDates(key(a),key(b)) || cn.compare(a.legal,b.legal) || a.key.localeCompare(b.key));
        function compareDates(a,b) {
            return Number(!a) - Number(!b) || (sort === "oldest" ? 1 : -1) * a.localeCompare(b);
        }
    }

    function csv(groups,encodeTable) {
        return encodeTable(["组定位","法人","关联情况","材料类别","原件标题","版本","发布日期","生效或适用日",
            "原文依据","官网原文","入库日","原件定位"],groups.flatMap(g => g.docs.map(d => [
            "g-" + g.key,g.legal,g.unresolved ? "关联待核" : g.docs.length === 1 ? "单份材料" : "相互关联",
            TYPES[d.kind],d.title,d.version,day(d.published),effective(d),d.evidence,d.url,d.archived,"d-" + d.id
        ])));
    }

    function create({box,node,button,field,message,encodeTable,offer,initial,files,source,historyFor,amend,read}) {
        let groups, issuers, state, retained, warning = "";
        const save = () => {
            const p = new URLSearchParams({view:"contracts",category:"changes"});
            for (const [key,value] of [["mode",state.broker],["scope",state.scope],["sort",state.sort],
                ["topic",state.query],["page",state.page > 1 && state.page],["tag",state.open]])
                if (value) p.set(key,value);
            history.replaceState(null,"","?" + p);
        };

        function detail(parent,d) {
            const item = node(parent,"li","cl-file-detail");
            const meta = node(item,"div","mc-meta");
            node(meta,"span","mc-kind mc-"+d.kind,TYPES[d.kind]);
            node(meta,"span","cl-date",day(d.published) ? day(d.published)+" 发布" : "发布日未注明");
            if (d.version) node(meta,"span","cl-version",d.version);
            node(item,"h4","",d.title);
            if (effective(d)) node(item,"strong","cl-applies",effective(d)+" 生效或适用");
            if (d.evidence) node(item,"blockquote","cl-proof",d.evidence);
            const links = node(item,"div","cl-actions");
            if (d.amendmentCount > 0)
                button(links,"查看修订表","cl-action",()=>amend(d));
            if (d.state === "indexed" && d.count > 0)
                button(links,"读条款","cl-action",()=>read(d));
            files(links,d);
            button(links,"在年表中定位","cl-link",()=>historyFor(d));
            source(item,d);
        }

        function card(list,g) {
            const item = node(list,"article","cl-file-group");
            const head = node(item,"div","cl-file-head");
            const stamp = node(head,"div","cl-file-stamp");
            node(stamp,"strong","",g.broker);
            node(stamp,"span","cl-date",g.first ? (g.first === g.last ? g.first+" 发布" : g.first+" 至 "+g.last) : "发布日未注明");
            const center = node(head,"div","cl-file-caption");
            const meta = node(center,"div","mc-meta");
            for (const [kind,label] of Object.entries(TYPES)) {
                const count = g.docs.filter(d=>d.kind === kind).length;
                if (count) node(meta,"span","mc-kind mc-"+kind,label+(count > 1 ? " × "+count : ""));
            }
            if (g.hasTable && !g.docs.some(d=>d.kind==="comparison")) node(meta,"span","cl-date","内含修订表");
            if (g.unresolved) node(meta,"span","mc-pending","关联待核");
            node(center,"h4","",g.headline);
            node(center,"span",g.applies.length ? "cl-applies" : "cl-date",
                g.applies.length > 1 ? "多项日期，逐份核对" :
                g.applies.length ? "生效或适用日  "+g.applies[0]+" · 见原件依据" : "生效或适用日待核");
            const toggle = button(head,"","cl-action",() => {
                state.open = state.open === g.key ? "" : g.key;
                for (const child of list.children) child.querySelector("ol").hidden = true;
                list.querySelectorAll("button[aria-expanded=true]").forEach(b => collapse(b));
                render();
                save();
                toggle.focus({preventScroll:true});
                if (toggle.getBoundingClientRect().top < 72) head.scrollIntoView({block:"start"});
            });
            toggle.dataset.label = "展开 "+g.docs.length+" 份";
            const contents = node(item,"ol","cl-file-list");
            contents.id = "cl-group-"+g.key;
            toggle.setAttribute("aria-controls",contents.id);
            function collapse(b) {
                b.setAttribute("aria-expanded","false");
                b.textContent = b.dataset.label;
            }
            function render() {
                contents.hidden = state.open !== g.key;
                if (contents.hidden) return collapse(toggle);
                toggle.setAttribute("aria-expanded","true");
                toggle.textContent = "收起";
                if (!contents.childNodes.length) for (const d of g.docs) detail(contents,d);
            }
            render();
        }

        function open(records,first) {
            if (!groups) {
                groups = compile(records);
                retained = records.filter(d=>d.retained).length;
                issuers = [...new Set(groups.map(g=>g.broker))].sort(cn.compare);
                const value = key => first ? initial.get(key) || "" : "";
                state = {broker:value("mode"), scope:value("scope") || "notice", sort:value("sort") || "latest",
                    query:value("topic").trim().slice(0,64), page:Number(value("page")) || 1, open:value("tag")};
                if (state.broker && !issuers.includes(state.broker)) {
                    warning = "原链接中的券商不在当前可见材料中，已清除券商筛选。";
                    state.broker = "";
                    state.open = "";
                }
                if (!scopes.some(([v])=>v === state.scope)) state.scope = "notice";
                if (!sorts.some(([v])=>v === state.sort)) state.sort = "latest";
            }
            const title = node(box,"div","cl-heading");
            node(title,"h3","","变更追踪");
            button(title,"返回券商年表","cl-link",()=>historyFor());
            node(box,"p","cl-note","只合并同一法人、组内原件彼此关联的材料。区间取已知发布日。生效或适用日逐份列明，缺失或多日期的组按生效日排序时置后。" +
                (retained ? "同址旧存档 "+retained+" 份，见券商年表。" : ""));
            const form = node(box,"form","cl-change-filters");
            const broker = field(form,"变更券商",[["","全部券商"],...issuers.map(n=>[n,n])],state.broker);
            const scope = field(form,"变更材料范围",scopes,state.scope);
            const sort = field(form,"变更时间顺序",sorts,state.sort);
            const query = node(form,"input","mc-search");
            query.type = "search";
            query.setAttribute("aria-label","查找变更材料");
            query.placeholder = "券商、标题、版本或依据";
            query.maxLength = 64;
            query.value = state.query;
            const run = button(form,"筛选","cl-action");
            run.type = "submit";
            button(form,"清空筛选","cl-link",() => {
                broker.value = query.value = "";
                sort.value = "latest";
                scope.value = "all";
                update();
            });
            const panel = node(box,"div","cl-change-panel");
            form.onsubmit = event => { event.preventDefault(); update(); };
            broker.onchange = scope.onchange = sort.onchange = update;
            function update() {
                Object.assign(state,{broker:broker.value,scope:scope.value,sort:sort.value,query:query.value.trim(),page:1,open:""});
                warning = "";
                paint();
            }
            function paint(move) {
                panel.replaceChildren();
                const rows = select(groups,state);
                const pages = Math.ceil(rows.length/size);
                state.page = Math.max(1,Math.min(pages,Number.isSafeInteger(state.page) ? state.page : 1));
                if (state.open) {
                    const idx = rows.findIndex(g=>g.key === state.open);
                    if (idx >= 0) state.page = Math.floor(idx/size)+1;
                    else {
                        warning = "当前范围无法定位原材料组，请重新筛选。";
                        state.open = "";
                    }
                }
                save();
                if (warning) message(panel,warning);
                const line = node(panel,"div","cl-heading cl-file-count");
                const summary = node(line,"span","cl-count",new Set(rows.map(g=>g.legal)).size+" 家券商 · "+
                    rows.length+" 组 · "+rows.reduce((n,g)=>n+g.docs.length,0)+" 份原件 · "+
                    rows.filter(g=>g.applies.length).length+" 组有日期依据");
                summary.setAttribute("role","status");
                summary.tabIndex = -1;
                button(line,"导出全部匹配原件清单","cl-link",()=>
                    offer(csv(rows,encodeTable),"合同变更清单.csv")).disabled = !rows.length;
                if (!rows.length) message(panel,"没有匹配的材料组。可清空筛选查看全部材料。");
                const list = node(panel,"div","cl-file-groups");
                for (const g of rows.slice((state.page-1)*size,state.page*size)) card(list,g);
                if (pages > 1) {
                    const pager = node(panel,"nav","mc-pages");
                    function page(i) { state.open = ""; state.page = i; warning = ""; paint(true); }
                    button(pager,"上一页","",()=>page(state.page-1)).disabled = state.page === 1;
                    node(pager,"span","",state.page+" / "+pages);
                    button(pager,"下一页","",()=>page(state.page+1)).disabled = state.page === pages;
                }
                if (move) {
                    summary.focus({preventScroll:true});
                    line.scrollIntoView({block:"start"});
                }
            }
            paint();
        }
        return {open};
    }
    if (typeof module !== "undefined" && module.exports) module.exports = {compile,select,csv};
    else site.ContractChanges = {create};
})(globalThis);
