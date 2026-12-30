/* Compare two dates on the same reviewed notice. Never infer an objection deadline. */
(function (site) {
    "use strict";
    const common = typeof module !== "undefined" && module.exports;
    const objection = common ? require("./contract-objections.js") : site.ContractObjections;
    const scopes = [["","全部间隔"],["dated","可计算"],["same","同日"],["short","1–7 天"],
        ["long","8 天及以上"],["pending","日期待核"],["reversed","适用日较早"]];
    const sorts = [["","最近发布在前"],["shortest","间隔从短到长"],["longest","间隔从长到短"]];
    const excerpts = [["","全部公告"],["has","有异议摘录"],["none","未收录异议摘录"]];
    const cn = new Intl.Collator("zh-CN",{numeric:true});
    const fold = value => String(value ?? "").normalize("NFKC").toLowerCase().replace(/\s/g,"");
    const size = 8;

    function day(value) {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return "";
        const time = Date.parse(value);
        return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === value ? value : "";
    }

    function measure(d) {
        const published = day(d.published), effective = day(d.effective);
        const issues = [];
        if (!published) issues.push(d.published ? "发布日无效" : "缺发布日");
        if (!effective) issues.push(d.effective ? "适用日无效" : "缺核定适用日");
        else if (!d.evidence?.trim()) issues.push("缺适用日依据");
        const applies = effective && d.evidence?.trim() ? effective : "";
        // The public catalog supplies civil dates. Subtraction uses midnight UTC, independent of device timezone.
        const delta = issues.length ? null : (Date.parse(applies)-Date.parse(published))/86400000;
        const days = delta != null && delta >= 0 ? delta : null;
        const group = delta == null ? "pending" : delta < 0 ? "reversed" :
            days === 0 ? "same" : days <= 7 ? "short" : "long";
        const label = group === "pending" ? issues.join("、") : group === "reversed" ?
            "适用早于发布 "+(-delta)+" 天，待核" : days === 0 ? "同日 · 0 天" : days+" 天";
        return {doc:d,published,applies,days,group,label};
    }

    function compile(records) {
        const seen = new Set(), rows = [];
        for (const d of records) {
            if (typeof d.id !== "string" || !/^[a-f0-9]{32}$/.test(d.id) || seen.has(d.id)) throw Error("archive id");
            seen.add(d.id);
            if (d.kind !== "notice" || d.verified !== true || d.retained !== false) continue;
            if (!d.legal?.trim() || !d.broker?.trim() || !d.title?.trim()) throw Error("notice identity");
            rows.push(measure(d));
        }
        objection.reviewed(rows.map(r=>r.doc));
        return rows;
    }

    function select(rows, {issuer,scope,excerpt,query,sort} = {}) {
        const q = fold(query);
        return rows.filter(({doc:d,group,days}) => (!issuer || d.legal === issuer) &&
            (!scope || (scope === "dated" ? days != null : group === scope)) &&
            (!excerpt || (excerpt === "has" ? !!d.objection : !d.objection)) &&
            (!q || [d.legal,d.broker,d.title,d.version,d.published,d.effective,d.evidence,d.objection?.quote]
                .some(s=>fold(s).includes(q)))).sort((a,b)=>{
            if (sort === "longest" || sort === "shortest") {
                if ((a.days == null) !== (b.days == null)) return a.days == null ? 1 : -1;
                if (a.days !== b.days) return (a.days-b.days)*(sort === "longest" ? -1 : 1);
            }
            return b.published.localeCompare(a.published) || cn.compare(a.doc.legal,b.doc.legal) ||
                a.doc.id.localeCompare(b.doc.id);
        });
    }

    function count(rows) {
        const measurable = rows.filter(r=>r.days != null);
        const firms = values => new Set(values.map(r=>r.doc.legal)).size;
        const totals = {same:0,short:0,long:0,reversed:0,pending:0};
        for (const r of rows) totals[r.group]++;
        const days = measurable.map(r=>r.days).sort((a,b)=>a-b);
        const mid = days.length / 2;
        const median = days.length ? (days[Math.floor(mid)]+days[Math.ceil(mid)-1])/2 : null;
        return {...totals,total:rows.length,firms:firms(rows),dated:days.length,issuers:firms(measurable),median};
    }

    const pageLabel = d => d.objection?.page ? "PDF 第 "+d.objection.page+" 页" : "";
    const steps = d => d.objection?.steps || [];
    function csv(rows,encode) {
        const headers = n => ["异议表述","时间口径","期限原句","办理或条件原句"].map(k=>k+n);
        const step = s => s ? [objection.roles[s.role],objection.labels(s),s.period,s.action] : ["","","",""];
        return encode(["券商","公示全称","公告","版本","公告发布日","生效或适用日","间隔（自然日）","核对结果",
            "公告摘录","异议摘录收录情况",...headers(1),...headers(2),"异议完整摘录","摘录页码","入库日","官网原文","存档编号"],
        rows.map(({doc:d,published,applies,days,label})=>[d.broker,d.legal,d.title,d.version,published,applies,
            days == null ? "" : String(days),label,d.evidence,d.objection ? "已收录" : "未收录",
            ...step(steps(d)[0]),...step(steps(d)[1]),d.objection?.quote,pageLabel(d),d.archived,d.url,"d-"+d.id]));
    }

    function open({box,node,button,field,message,encodeTable,offer,files,source,historyFor,back,initial},records) {
        const rows = compile(records);
        const byId = new Map(rows.map(r=>[r.doc.id,r]));
        const picked = objection.restore(rows.map(r=>r.doc),initial?.get("tag"));
        let selected = (picked || []).map(d=>byId.get(d.id));
        let comparing = selected.length >= 2 && initial?.get("tab") === "compare";
        const header = node(box,"div","cl-heading");
        node(header,"h3","","公告间隔");
        button(header,"返回变更追踪","cl-link",back);
        node(box,"p","cl-note","逐份核对同一公告的发布日与生效或适用日。两日相减，同日计 0 天。日期待核、适用早于发布的公告单列。异议期限按原文另看，不据此推算截止日或判断合同效力。");
        if (!picked) message(box,"链接中的公告选择已失效，已清空选择。");
        if (!rows.length) return message(box,"暂无已归档且核实的变更公告。");
        const form = node(box,"form","ci-form");
        const issuers = [...new Set(rows.map(r=>r.doc.legal))].sort(cn.compare);
        let invalid = false;
        function filter(key,label,items) {
            let value = initial?.get(key) || "";
            if (!items.some(([v])=>v===value)) { invalid = true; value = ""; }
            return field(form,label,items,value);
        }
        const firm = filter("mode","公告公示全称",[["","全部券商"],...issuers.map(n=>[n,n])]);
        const periods = filter("scope","公告日期间隔",scopes);
        const extra = filter("subTopic","异议摘录收录情况",excerpts);
        const order = filter("sort","公告间隔排序",sorts);
        const input = node(form,"input","mc-search");
        input.type = "search";
        input.maxLength = 64;
        input.placeholder = "券商、标题、版本、日期或摘录";
        input.setAttribute("aria-label","查找公告及摘录");
        let query = input.value = (initial?.get("topic") || "").slice(0,64).trim();
        let page = Number(initial?.get("page")) || 1;
        button(form,"筛选","cl-action").type = "submit";
        button(form,"清空筛选","cl-link",()=>{
            firm.value = periods.value = extra.value = order.value = input.value = "";
            update();
        });
        if (invalid) message(box,"链接中有无法识别的筛选，已清除对应条件。");
        form.onsubmit = event => { event.preventDefault(); update(); };
        firm.onchange = periods.onchange = extra.onchange = order.onchange = update;
        const stats = node(box,"div","ci-summary");
        stats.setAttribute("role","status");
        const tray = node(box,"div","co-tray ci-tray");
        const result = node(box,"div","ci-results");
        const toggles = new Map();

        function save() {
            const params = new URLSearchParams({view:"contracts",category:"changes",name:"intervals"});
            for (const [k,v] of [["mode",firm.value],["scope",periods.value],["subTopic",extra.value],["sort",order.value],
                ["topic",query],["page",page>1 && page],["tag",selected.map(r=>r.doc.id).join(".")],["tab",comparing && "compare"]])
                if (v) params.set(k,v);
            history.replaceState(null,"","?"+params);
        }

        function links(parent,d) {
            const actions = node(parent,"div","cl-actions");
            files(actions,d);
            button(actions,"在年表中定位","cl-link",()=>historyFor(d));
            source(parent,d);
        }
        function excerpt(parent,d) {
            if (!d.objection) return node(parent,"span","cl-note","未收录异议摘录");
            for (const s of steps(d)) {
                const p = node(parent,"p","ci-term");
                node(p,"span","co-key",objection.roles[s.role]+" · "+objection.labels(s));
                node(p,"strong","",s.period);
                node(p,"span","co-act",s.action);
            }
            const details = node(parent,"details");
            node(details,"summary","","异议完整摘录 "+pageLabel(d));
            node(details,"p","",d.objection.quote);
        }
        function compare() {
            const jumps = node(tray,"div","co-jumps");
            node(jumps,"span","cl-note","定位公告列");
            const wrap = node(tray,"div","co-scroll");
            wrap.tabIndex = 0;
            wrap.setAttribute("role","region");
            wrap.setAttribute("aria-label","并排核对公告间隔与原文");
            const table = node(wrap,"table","co-table co-cols-"+selected.length);
            node(table,"caption","","按选择顺序排列 · 已选公告保留至移除，不随筛选变化");
            const head = node(node(table,"thead"),"tr");
            const label = node(head,"th","","核对项");
            label.scope = "col";
            selected.forEach(({doc:d,published},index)=>{
                const h = node(head,"th","",d.broker);
                h.scope = "col";
                node(h,"div","cl-date",published || "发布日待核");
                const jump = button(jumps,String(index+1),"",()=>{
                    jumps.scrollIntoView({block:"start"});
                    wrap.scrollLeft += h.getBoundingClientRect().left-label.getBoundingClientRect().right;
                });
                jump.setAttribute("aria-label","第 "+(index+1)+" 列 "+d.broker+" "+published);
            });
            const body = node(table,"tbody");
            function line(caption,draw) {
                const tr = node(body,"tr");
                node(tr,"th","",caption).scope = "row";
                for (const row of selected) draw(node(tr,"td"),row,row.doc);
            }
            line("间隔（自然日）",(cell,r)=>node(cell,"strong","ci-days",r.label));
            line("生效或适用日",(cell,r)=>node(cell,"span","",r.applies || "待核"));
            line("公告",(cell,r,d)=>{
                node(cell,"div","",d.legal);
                node(cell,"div","",d.title);
                if (d.version) node(cell,"div","cl-date",d.version);
            });
            line("公告摘录",(cell,r,d)=>node(cell,"div","",d.evidence || "未收录"));
            line("异议安排",(cell,r,d)=>excerpt(cell,d));
            line("原件",(cell,r,d)=>links(cell,d));
        }

        function selection(focus) {
            tray.replaceChildren();
            const tools = node(tray,"div","cl-actions");
            const count = node(tools,"strong","","已选 "+selected.length+" / 4");
            count.setAttribute("aria-live","polite");
            const toggle = button(tools,comparing ? "收起对读" : "并排对读","cl-action",()=>{
                comparing = !comparing;
                selection(true);
            });
            toggle.disabled = selected.length < 2;
            toggle.setAttribute("aria-expanded",String(comparing));
            button(tools,"导出已选","cl-link",()=>offer(csv(selected,encodeTable),"已选公告间隔")).disabled = !selected.length;
            button(tools,"清空已选","cl-link",()=>{
                selected = []; comparing = false; selection(true);
            }).disabled = !selected.length;
            const list = node(tray,"div","cl-actions");
            if (!selected.length) node(list,"span","cl-note","可跨券商、跨页选择 2 至 4 份公告。");
            for (const r of selected) {
                const label = r.doc.broker+" · "+(r.published || "发布日待核");
                const remove = button(list,label+" ×","co-remove",()=>choose(r,true));
                remove.setAttribute("aria-label","移除 "+label+" "+r.doc.title);
                remove.title = r.doc.title;
            }
            if (comparing) compare();
            for (const [r,b] of toggles) {
                const active = selected.includes(r);
                b.disabled = !active && selected.length >= 4;
                b.setAttribute("aria-pressed",String(active));
                b.textContent = active ? "移除" : "选入对读";
            }
            save();
            if (focus) {
                const target = toggle.disabled ? tray : toggle;
                target.focus({preventScroll:true});
                tray.scrollIntoView({block:"start"});
            }
        }

        function choose(row,focus=false) {
            if (selected.includes(row)) selected = selected.filter(r=>r!==row);
            else if (selected.length < 4) selected.push(row);
            if (selected.length < 2) comparing = false;
            selection(focus);
        }

        function item(r) {
            const d = r.doc;
            const entry = node(result,"article","ci-entry");
            const title = node(entry,"div","cl-heading");
            node(title,"h4","",d.broker);
            node(title,"strong","ci-days",r.label);
            const toggle = button(title,"选入对读","cl-action",()=>choose(r));
            toggles.set(r,toggle);
            const dates = node(entry,"div","ci-dates");
            node(dates,"span","","发布 "+(r.published || "待核"));
            node(dates,"span","","生效或适用 "+(r.applies || "待核"));
            node(entry,"div","ci-title",d.title);
            node(entry,"div","cl-note",[d.legal,d.version].filter(Boolean).join(" · "));
            if (d.evidence) node(entry,"div","cl-date-proof",d.evidence);
            excerpt(entry,d);
            links(entry,d);
        }

        function update() {
            page = 1;
            query = input.value.trim().slice(0,64);
            paint();
        }

        function paint(move=false) {
            const found = select(rows,{issuer:firm.value,scope:periods.value,excerpt:extra.value,sort:order.value,query});
            const s = count(found);
            stats.replaceChildren();
            node(stats,"strong","",s.firms+" 家 · "+s.total+" 份公告");
            node(stats,"span","","可计算 "+s.dated+" 份（"+s.issuers+" 家）");
            node(stats,"span","","间隔中位数 "+(s.median == null ? "—" : s.median+" 天"));
            node(stats,"div","cl-note","同日 "+s.same+" · 1–7 天 "+s.short+" · 8 天及以上 "+s.long+
                " · 日期待核 "+s.pending+" · 适用日较早 "+s.reversed);
            result.replaceChildren();
            toggles.clear();
            const pages = Math.max(1,Math.ceil(found.length/size));
            if (!Number.isSafeInteger(page) || page < 1 || page > pages) page = 1;
            const bar = node(result,"div","cl-actions");
            const info = node(bar,"span","cl-count","第 "+page+" / "+pages+" 页");
            info.tabIndex = -1;
            button(bar,"导出筛选结果","cl-link",()=>offer(csv(found,encodeTable),"公告间隔核对")).disabled = !found.length;
            button(bar,"查看已选","cl-link",()=>selection(true));
            if (!found.length) message(result,"没有符合条件的公告，可清空筛选后重试。");
            for (const r of found.slice((page-1)*size,page*size)) item(r);
            if (pages>1) {
                const pagesBar = node(result,"nav","mc-pages");
                button(pagesBar,"上一页","",()=>{ page--; paint(true); }).disabled = page === 1;
                node(pagesBar,"span","",page+" / "+pages);
                button(pagesBar,"下一页","",()=>{ page++; paint(true); }).disabled = page === pages;
            }
            selection(false);
            if (move) {
                info.focus({preventScroll:true});
                result.scrollIntoView({block:"start"});
            }
        }
        tray.tabIndex = -1;
        paint();
        if (!initial) firm.focus({preventScroll:true});
    }

    if (common) module.exports = {compile,select,count,csv};
    else site.ContractIntervals = {open};
})(globalThis);
