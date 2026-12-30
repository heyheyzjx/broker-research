/* Only archived, reviewed excerpts. Do not infer deadlines or substitute an effective date. */
(function (site) {
    "use strict";
    const measures = {trading:"交易日", working:"工作日", calendar:"自然日", unspecified:"日（类型未注明）",
        fixed:"明确日期", effective:"生效日前"};
    const roles = {reference:"援引条款", request:"提出意见或办理", silence:"未提出异议"};
    const limit = 4, size = 6;
    const cn = new Intl.Collator("zh-CN", {numeric:true});
    const fold = text => text.normalize("NFKC").toLowerCase().replace(/\s/g,"");
    const labels = step => step.units.map(k => measures[k]).join("、");
    const applies = d => d.effective && d.evidence?.trim() ? d.effective : "";
    const pageLabel = d => d.objection.page ? "PDF 第 " + d.objection.page + " 页" : "";

    function reviewed(records) {
        const ids = new Set();
        const rows = records.filter(d => d.kind === "notice" && d.verified === true && d.retained === false &&
            d.objection != null);
        for (const d of rows) {
            const {steps, quote, page} = d.objection;
            if (!/^[0-9a-f]{32}$/.test(d.id) || ids.has(d.id) || !d.broker || !d.legal || !d.published ||
                !Number.isSafeInteger(page) || page < 0 || (d.fileType === "pdf" ? !(page && page <= d.pages) : page) ||
                !quote || typeof quote !== "string" || !Array.isArray(steps) || !steps.length || steps.length > 2 ||
                new Set(steps.map(s => s.role)).size !== steps.length ||
                !steps.every(s => Object.hasOwn(roles,s.role) && s.period && quote.includes(s.period) &&
                    s.action && quote.includes(s.action) && Array.isArray(s.units) && s.units.length &&
                    s.units.every(k => Object.hasOwn(measures,k)))) throw Error("Invalid notice excerpt");
            ids.add(d.id);
        }
        return rows.sort((a,b) => b.published.localeCompare(a.published) || cn.compare(a.broker,b.broker) ||
            a.id.localeCompare(b.id));
    }

    function select(rows, {broker, scope, query}) {
        const search = fold(query || "");
        return rows.filter(d => (!broker || d.broker === broker) &&
            (!scope || (scope === "multiple" ? d.objection.steps.length > 1 :
                d.objection.steps.some(s => s.units.includes(scope)))) &&
            (!search || [d.legal,d.broker,d.title,d.version,d.published,d.objection.quote].some(t => t && fold(t).includes(search))));
    }

    function restore(rows, tag) {
        if (!tag) return [];
        const ids = tag.split(".");
        const byId = new Map(rows.map(d => [d.id,d]));
        if (ids.length > limit || new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) return null;
        return ids.map(id => byId.get(id));
    }

    function csv(rows, encode) {
        // One row per publication, including both statements and any conditions outside them.
        const fields = n => ["表述","时间口径","期限摘录","办理或条件摘录"].map(s=>s+n);
        const cells = t => t ? [roles[t.role],labels(t),t.period,t.action] : ["","","",""];
        return encode(["券商","公示全称","公告","版本","发布日","生效或适用日","日期依据",...fields(1),...fields(2),
            "公告原文片段（已合并空白）","原件页码","入库日","官网原文","存档编号"],
        rows.map(d=>[d.broker,d.legal,d.title,d.version,d.published,applies(d),applies(d) ? d.evidence : "",
            ...cells(d.objection.steps[0]),...cells(d.objection.steps[1]),d.objection.quote,
            pageLabel(d),d.archived,d.url,"d-"+d.id]));
    }

    function open({box,node,button,field,message,encodeTable,offer,files,source,historyFor,back,initial},records) {
        const rows = reviewed(records);
        const issuers = [...new Set(rows.map(d => d.broker))].sort(cn.compare);
        const val = key => initial?.get(key) || "";
        const scopes = [["","全部期限口径"],...Object.entries(measures),["multiple","两处期限表述"]];
        const picked = restore(rows,val("tag"));
        let selected = picked || [], page = Number(val("page")), tableOpen = val("sort") === "compare" && selected.length >= 2;
        const save = () => {
            const p = new URLSearchParams({view:"contracts",category:"changes",name:"objections"});
            for (const [k,v] of [["mode",issuer.value],["scope",scope.value],["topic",search],
                ["page",page>1 && page],["tag",selected.map(d=>d.id).join(".")],["sort",tableOpen && "compare"]])
                if (v) p.set(k,v);
            history.replaceState(null,"","?"+p);
        };
        const heading = node(box,"div","cl-heading");
        node(heading,"h3","","异议对读");
        button(heading,"返回变更追踪","cl-link",back);
        node(box,"p","cl-note","按公告原话对读异议期限、提交方式和附带要求。摘录合并了空白，未代算截止日。请以适用版本及官网原件为准。");
        const active = records.filter(d=>d.kind === "notice" && d.verified && !d.retained).length;
        node(box,"p","cl-note","当前 "+active+" 份公告中，已核 "+rows.length+" 份，涉及 "+issuers.length+
            " 家券商。未摘录的公告仍可查看，不能据此判断是否允许提出异议。");
        if (!picked) message(box,"所选公告已变动或链接不完整，已清空选择，请从当前材料重新选择。");
        if (val("mode") && !issuers.includes(val("mode")) || !scopes.some(([k])=>k === val("scope")))
            message(box,"原链接中的券商或时间口径不可用，已移除对应筛选。");

        const form = node(box,"form","co-filters");
        const issuer = field(form,"异议公告券商",[["","全部券商"],...issuers.map(n=>[n,n])],val("mode"));
        if (issuer.selectedIndex < 0) issuer.value = "";
        const scope = field(form,"异议期限口径",scopes,val("scope"));
        if (scope.selectedIndex < 0) scope.value = "";
        const query = node(form,"input","mc-search");
        query.type = "search";
        query.maxLength = 64;
        let search = val("topic").trim().slice(0,64);
        query.value = search;
        query.placeholder = "检索寄送、注销、清偿等原话";
        query.setAttribute("aria-label","搜索异议公告和摘录");
        const submit = button(form,"筛选","cl-action");
        submit.type = "submit";
        function update() {
            search = query.value.trim();
            query.value = search;
            page = 1;
            paint();
        }
        form.onsubmit = ev => { ev.preventDefault(); update(); };
        issuer.onchange = scope.onchange = update;
        button(form,"清空筛选","cl-link",()=>{ query.value = scope.value = issuer.value = ""; update(); });
        const tray = node(box,"section","co-tray");
        tray.setAttribute("aria-label","已选异议公告");
        const result = node(box,"div","co-results");
        let toggles = new Map();

        function links(parent,d) {
            const actions = node(parent,"div","cl-actions");
            files(actions,d);
            button(actions,"在年表中定位","cl-link",()=>historyFor(d));
            source(parent,d);
        }

        function stepView(parent,t) {
            if (labels(t) !== t.period) node(parent,"span","co-key",labels(t));
            node(parent,"strong","co-time",t.period);
            node(parent,"div","co-act",t.action);
        }

        function compare() {
            const wrap = node(tray,"div","co-scroll");
            wrap.tabIndex = 0;
            wrap.setAttribute("role","region");
            wrap.setAttribute("aria-label","异议期限及办理要求横向对读");
            const table = node(wrap,"table","co-table co-cols-"+selected.length);
            node(table,"caption","","按选择顺序排列 · 同行对照相同类型的表述");
            const jumps = node(tray,"div","co-jumps");
            wrap.before(jumps);
            jumps.setAttribute("aria-label","横向定位公告列");
            jumps.setAttribute("role","group");
            node(jumps,"span","cl-date","横向定位");
            const headers = node(node(table,"thead"),"tr");
            node(headers,"th","","核对项").scope = "col";
            for (const d of selected) {
                const h = node(headers,"th");
                h.scope = "col";
                node(h,"strong","",d.broker);
                node(h,"div","cl-date",d.published+" 发布");
                const jump = button(jumps,String(jumps.children.length),"",()=>{
                    jumps.scrollIntoView({block:"start"});
                    wrap.scrollLeft += h.getBoundingClientRect().left - headers.firstChild.getBoundingClientRect().right;
                });
                jump.setAttribute("aria-label","定位第 "+jump.textContent+" 列 "+d.broker+" "+d.published);
            }
            const body = node(table,"tbody");
            function line(title,render) {
                const row = node(body,"tr");
                node(row,"th","",title).scope = "row";
                for (const d of selected) render(node(row,"td"),d);
            }
            line("公告", (cell,d)=>{
                node(cell,"div","",d.title);
                if (d.version) node(cell,"span","cl-date",d.version);
                node(cell,"div","cl-date",d.legal);
            });
            for (const [key,name] of Object.entries(roles)) {
                const pick = d => d.objection.steps.find(t => t.role === key);
                if (selected.some(pick)) line(name, (cell,d)=>{
                    if (pick(d)) stepView(cell,pick(d));
                    else node(cell,"span","cl-note","未单列此类表述");
                });
            }
            line("生效或适用", (cell,d)=>{
                node(cell,"div","",applies(d) || "日期待核");
                if (applies(d)) node(cell,"span","cl-date",d.evidence);
            });
            line("原文片段", (cell,d)=>{
                if (pageLabel(d)) node(cell,"div","cl-date",pageLabel(d));
                node(cell,"div","",d.objection.quote);
            });
            line("原件",links);
        }

        function renderSelection(move = false) {
            tray.replaceChildren();
            if (selected.length < 2) tableOpen = false;
            for (const [d,b] of toggles) {
                const on = selected.includes(d);
                b.textContent = on ? "移出对读" : "加入对读";
                b.setAttribute("aria-pressed",String(on));
                b.disabled = !on && selected.length >= limit;
            }
            const tools = node(tray,"div","cl-actions");
            const title = node(tools,"strong","","已选 "+selected.length+" / "+limit);
            title.tabIndex = -1;
            title.setAttribute("aria-live","polite");
            const show = button(tools, tableOpen ? "收起对读" : "并排对读","cl-action",()=>{
                tableOpen = !tableOpen;
                renderSelection(true);
            });
            show.disabled = selected.length < 2;
            show.setAttribute("aria-expanded",String(tableOpen));
            button(tools,"导出已选","cl-link",()=>offer(csv(selected,encodeTable),"异议对读-已选公告")).disabled = !selected.length;
            button(tools,"清空选择","cl-link",()=>{ selected = []; renderSelection(true); }).disabled = !selected.length;
            const chips = node(tray,"div","cl-actions");
            if (!selected.length) node(chips,"span","cl-note","可跨页选择 2 至 4 份公告，对读同一家不同版本或不同券商的要求。");
            for (const d of selected) {
                const chip = button(chips,d.broker+" · "+d.published+" ×","co-remove",()=>{
                    selected = selected.filter(r => r !== d);
                    renderSelection(true);
                });
                chip.title = d.title;
                chip.setAttribute("aria-label","移除 "+d.broker+" "+d.published+" "+d.title);
            }
            if (tableOpen) compare();
            save();
            if (move) {
                title.focus({preventScroll:true});
                tray.scrollIntoView({block:"start"});
            }
        }

        function paint(move=false) {
            const found = select(rows, {broker:issuer.value,scope:scope.value,query:search});
            const pages = Math.max(1,Math.ceil(found.length/size));
            page = Number.isSafeInteger(page) && page>0 ? Math.min(pages,page) : 1;
            result.replaceChildren();
            const tools = node(result,"div","cl-actions cl-file-count");
            const summary = node(tools,"span","cl-count","筛选结果  "+new Set(found.map(d=>d.broker)).size+
                " 家券商 · "+found.length+" 份公告");
            summary.setAttribute("role","status");
            summary.tabIndex = -1;
            button(tools,"导出筛选结果","cl-action",()=>offer(csv(found,encodeTable),"异议对读-筛选结果")).disabled = !found.length;
            if (!found.length) message(result,rows.length ? "没有符合筛选的公告。可清空筛选，已选材料会保留。" : "暂无已核对的异议摘录。");
            toggles = new Map();
            const list = node(result,"div","cl-file-groups");
            for (const d of found.slice((page-1)*size,page*size)) {
                const card = node(list,"article","cl-file-group co-item");
                const head = node(card,"div","cl-file-head");
                const stamp = node(head,"div","cl-file-stamp");
                node(stamp,"strong","",d.broker);
                node(stamp,"span","cl-date",d.published+" 发布");
                if (d.version) node(stamp,"span","cl-date",d.version);
                const text = node(head,"div","cl-file-caption");
                node(text,"h4","",d.title);
                for (const t of d.objection.steps) {
                    const detail = node(text,"div","co-step");
                    node(detail,"span","cl-note",roles[t.role]);
                    stepView(detail,t);
                }
                const toggle = button(head,"","cl-action",()=>{
                    if (selected.includes(d)) selected = selected.filter(v=>v!==d);
                    else if (selected.length < limit) selected.push(d);
                    renderSelection();
                });
                toggles.set(d,toggle);
                const proof = node(card,"details","cl-file-detail");
                node(proof,"summary","",["核对原文",pageLabel(d),applies(d) ? "生效或适用 "+applies(d) : "日期待核"].filter(Boolean).join(" · "));
                node(proof,"blockquote","cl-proof",d.objection.quote);
                if (applies(d)) node(proof,"p","cl-note","日期依据  "+d.evidence);
                links(proof,d);
            }
            if (pages > 1 || found.length >= 2) {
                const pager = node(result,"nav","mc-pages");
                if (pages > 1) {
                    const turn = delta => { page += delta; paint(true); };
                    button(pager,"上一页","",()=>turn(-1)).disabled = page === 1;
                    node(pager,"span","",page+" / "+pages);
                    button(pager,"下一页","",()=>turn(1)).disabled = page === pages;
                }
                button(pager,"回到已选","cl-link",()=>tray.scrollIntoView({block:"start"}));
            }
            renderSelection();
            if (move) {
                summary.focus({preventScroll:true});
                tools.scrollIntoView({block:"start"});
            }
        }
        paint();
        if (!initial) issuer.focus({preventScroll:true});
    }
    const excerpts = {reviewed,restore,roles,labels};
    if (typeof module !== "undefined" && module.exports) module.exports = {...excerpts,select,csv};
    else site.ContractObjections = {...excerpts,open};
})(globalThis);
