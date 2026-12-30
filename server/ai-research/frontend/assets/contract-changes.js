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

    const periods = [
        ["next","未来"], ["recent","近 30 天"], ["earlier","更早"], ["unknown","日期待核"]
    ];

    // Dates belong to documents. An effective date on an attachment cannot date its covering notice.
    function calendar(groups, asOf, {broker, query, kind} = {}) {
        if (!day(asOf)) throw Error("missing reference date");
        const rows = [];
        const counts = Object.fromEntries(periods.map(([k]) => [k,0]));
        const words = str(query).split(/\s+/).filter(Boolean);
        for (const group of groups) {
            if (broker && broker !== group.broker) continue;
            for (const doc of group.docs) {
                if (kind && kind !== doc.kind) continue;
                const applies = effective(doc);
                if (!applies && doc.kind !== "notice") continue;
                const pub = day(doc.published);
                const text = str([doc.legal,doc.broker,doc.title,doc.version,doc.evidence,pub,applies,...(doc.topics || [])].join(" "));
                if (words.some(word => !text.includes(word))) continue;
                // Both operands are calendar dates in the issuer's timezone, parsed at UTC midnight.
                const delta = applies ? (Date.parse(applies) - Date.parse(asOf)) / 86400000 : null;
                const period = delta === null ? "unknown" : delta > 0 ? "next" : delta >= -29 ? "recent" : "earlier";
                counts[period]++;
                rows.push({doc, group, period, delta, applies, pub});
            }
        }
        const rank = new Map(periods.map(([k],i) => [k,i]));
        rows.sort((a,b) => rank.get(a.period) - rank.get(b.period) ||
            (a.period === "next" ? 1 : -1) * a.applies.localeCompare(b.applies) ||
            Number(!a.pub) - Number(!b.pub) || b.pub.localeCompare(a.pub) ||
            cn.compare(a.doc.legal,b.doc.legal) || a.doc.id.localeCompare(b.doc.id));
        return {rows, counts, asOf};
    }

    function datesCSV(rows, asOf, encodeTable) {
        const names = Object.fromEntries(periods);
        return encodeTable(["核对日","日期分段","相对核对日","相隔自然日","券商","法人","材料类别","原件标题","版本",
            "发布日期","生效或适用日","原文依据","官网原文","组定位","原件定位"],
            rows.map(({doc,group,period,delta,applies,pub}) => [
                asOf,names[period],delta == null ? "" : delta > 0 ? "之后" : delta < 0 ? "之前" : "当天",
                delta == null ? "" : String(Math.abs(delta)),doc.broker,doc.legal,TYPES[doc.kind],doc.title,doc.version,
                pub,applies,doc.evidence,doc.url,"g-"+group.key,"d-"+doc.id
            ]));
    }

    function create({box,node,button,field,message,encodeTable,offer,initial,files,source,historyFor,amend,read,asOf}) {
        let groups, issuers, state, agenda, retained, warning = "";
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

        function calendarView(records, first) {
            const init = key => first ? initial.get(key) || "" : "";
            const invalid = init("mode") && !issuers.includes(init("mode"));
            agenda ??= {
                broker: first ? invalid ? "" : init("mode") : state.broker,
                kind: Object.hasOwn(TYPES,init("subTopic")) ? init("subTopic") : "",
                period: periods.some(([k])=>k === init("scope")) ? init("scope") : "",
                query:init("topic").trim().slice(0,64), page:Number(init("page")) || 1
            };
            function grouped(g) {
                if (g) {
                    Object.assign(state, {broker:g.broker, scope:"all", query:"", sort:"latest", page:1, open:g.key});
                    warning = "";
                }
                box.replaceChildren();
                open(records,false);
                const target = g && document.getElementById("cl-group-"+g.key);
                const el = target?.parentElement?.querySelector("button[aria-expanded]") || box.querySelector("button");
                el?.focus({preventScroll:true});
                (target?.parentElement || box).scrollIntoView({block:"start"});
            }
            const header = node(box,"div","cl-heading");
            node(header,"h3","","适用日历");
            button(header,"按材料组查看","cl-link",()=>grouped());
            if (site.ContractIntervals) button(header,"公告间隔","cl-link",()=>supplement(records,false,true));
            if (!day(asOf)) {
                message(box,"缺少有效核对日，暂时无法划分相对日期。请按材料组查看原件。");
                return;
            }
            node(box,"p","cl-note","核对日 "+asOf+"（北京时间）。按生效或适用日列出有原文依据的材料，公告缺日期时列为待核。每份单独计数，近 30 天含核对日。请结合适用对象与后续修订判断效力。");
            if (invalid) message(box,"原链接中的券商不在当前可见材料中，已清除券商筛选。");
            const form = node(box,"form","cl-calendar-filters");
            const firm = field(form,"日历券商",[["","全部券商"],...issuers.map(n=>[n,n])],agenda.broker);
            const type = field(form,"日历材料类别",[["","全部材料"],...Object.entries(TYPES)],agenda.kind);
            const input = node(form,"input","mc-search");
            input.type = "search";
            input.setAttribute("aria-label","日历内查找");
            input.placeholder = "标题、日期或依据";
            input.maxLength = 64;
            input.value = agenda.query;
            button(form,"查找","cl-action").type = "submit";
            button(form,"重置日历","cl-link",()=>{
                firm.value = type.value = input.value = "";
                agenda.period = "";
                filter();
            });
            form.onsubmit = e => { e.preventDefault(); filter(); };
            firm.onchange = type.onchange = () => filter();
            const bar = node(box,"div","cl-periods");
            bar.setAttribute("role","group");
            bar.setAttribute("aria-label","按适用日筛选");
            const body = node(box,"div","cl-calendar-body");
            function filter(next = agenda.period) {
                Object.assign(agenda,{broker:firm.value,kind:type.value,query:input.value.trim(),page:1,period:next});
                paint();
            }
            function paint(move = false) {
                const {rows, counts} = calendar(groups,asOf,agenda);
                const matched = agenda.period ? rows.filter(r => r.period === agenda.period) : rows;
                const pages = Math.ceil(matched.length/size);
                agenda.page = Math.max(1,Math.min(pages,Number.isSafeInteger(agenda.page) ? agenda.page : 1));
                const params = new URLSearchParams({view:"contracts",category:"changes",name:"dates"});
                for (const [k,v] of [["mode",agenda.broker],["subTopic",agenda.kind],["scope",agenda.period],
                    ["topic",agenda.query],["page",agenda.page > 1 && agenda.page]]) if (v) params.set(k,v);
                history.replaceState(null,"","?"+params);
                bar.replaceChildren();
                for (const [k,title] of [["","全部日期"],...periods]) {
                    const count = k ? counts[k] : rows.length;
                    const b = button(bar,"","cl-period",()=>{
                        filter(k);
                        bar.querySelector("button[aria-pressed=true]").focus({preventScroll:true});
                    });
                    b.setAttribute("aria-pressed",String(agenda.period === k));
                    node(b,"span","",title);
                    node(b,"strong","",String(count));
                }
                body.replaceChildren();
                const row = node(body,"div","cl-heading cl-file-count");
                const summary = node(row,"span","cl-count",new Set(matched.map(r=>r.doc.legal)).size+" 家券商 · "+matched.length+" 份材料");
                summary.tabIndex = -1;
                summary.setAttribute("role","status");
                button(row,"导出日历明细","cl-link",()=>offer(datesCSV(matched,asOf,encodeTable),
                    "合同适用日历-"+asOf+".csv")).disabled = !matched.length;
                if (!matched.length) message(body,"这个时间范围内没有匹配材料。可更改时间范围或重置日历。");
                const list = node(body,"ol","cl-agenda");
                for (const {doc,group,delta,applies,pub} of matched.slice((agenda.page-1)*size,agenda.page*size)) {
                    const li = node(list,"li","cl-date-event");
                    const when = node(li,"div","cl-date-label");
                    node(when,"strong","",applies || "日期待核");
                    node(when,"span",delta > 0 ? "cl-applies" : "cl-date",
                        delta == null ? "未确认适用日" : delta === 0 ? "核对日当天" : delta > 0 ? delta+" 天后" : -delta+" 天前");
                    const info = node(li,"div","cl-date-info");
                    const meta = node(info,"div","mc-meta");
                    node(meta,"strong","",doc.broker);
                    node(meta,"span","mc-kind mc-"+doc.kind,TYPES[doc.kind]);
                    node(meta,"span","cl-date",pub ? pub+" 发布" : "发布日未注明");
                    node(info,"h4","",doc.title);
                    if (doc.evidence) node(info,"blockquote","cl-proof",doc.evidence);
                    const actions = node(info,"div","cl-actions");
                    button(actions,"查看材料组","cl-action",()=>grouped(group));
                    files(actions,doc);
                    source(info,doc);
                }
                if (pages>1) {
                    const pager = node(body,"nav","mc-pages");
                    function go(i) { agenda.page = i; paint(true); }
                    button(pager,"上一页","",()=>go(agenda.page-1)).disabled = agenda.page===1;
                    node(pager,"span","",agenda.page+" / "+pages);
                    button(pager,"下一页","",()=>go(agenda.page+1)).disabled = agenda.page===pages;
                }
                if (move) {
                    summary.focus({preventScroll:true});
                    row.scrollIntoView({block:"start"});
                }
            }
            paint();
        }

        function supplement(records, first, intervals = false) {
            box.replaceChildren();
            const back = () => {
                box.replaceChildren();
                open(records,false);
                box.querySelector("button")?.focus({preventScroll:true});
            };
            try {
                const view = intervals ? site.ContractIntervals : site.ContractObjections;
                view.open({box,node,button,field,message,encodeTable,offer,files,source,
                    historyFor,back,initial:first ? initial : null},records);
            } catch {
                box.replaceChildren();
                message(box,intervals ? "公告间隔暂时无法核对。请返回变更追踪查看原件，或刷新重试。" :
                    "异议摘录暂时无法核实。请返回变更追踪查看公告原件，或刷新重试。");
                button(box,"返回变更追踪","cl-link",back);
            }
        }

        function open(records,first,dates = false,review = false,intervals = false) {
            const measuring = first && initial.get("name") === "intervals";
            const reviewing = first && initial.get("name") === "objections";
            const dated = first && initial.get("name") === "dates";
            if (!groups) {
                groups = compile(records);
                retained = records.filter(d=>d.retained).length;
                issuers = [...new Set(groups.map(g=>g.broker))].sort(cn.compare);
                const value = key => first && !dated && !reviewing && !measuring ? initial.get(key) || "" : "";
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
            if (measuring || intervals) return supplement(records,first,true);
            if (reviewing || review) return supplement(records,first);
            if (dated || dates) return calendarView(records,first);
            const title = node(box,"div","cl-heading");
            node(title,"h3","","变更追踪");
            const actions = node(title,"div","cl-actions");
            if (site.ContractObjections) button(actions,"异议对读","cl-action",()=>supplement(records,false));
            if (site.ContractIntervals) button(actions,"公告间隔","cl-action",()=>supplement(records,false,true));
            button(actions,"适用日历","cl-action",()=>{
                box.replaceChildren();
                calendarView(records,false);
                box.querySelector("button")?.focus({preventScroll:true});
            });
            button(actions,"返回券商年表","cl-link",()=>historyFor());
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
    if (typeof module !== "undefined" && module.exports) module.exports = {compile,select,csv,calendar,datesCSV};
    else site.ContractChanges = {create};
})(globalThis);
