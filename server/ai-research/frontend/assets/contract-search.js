/* Text search is opt-in. The reviewed library owns identities and navigation. */
(function (site) {
    "use strict";
    const groups = {all:"全部材料", contract:"主合同", supplement:"补充协议", amendment:"修订表"};
    const byName = new Intl.Collator("zh-CN", {numeric:true});
    const unique = rows => new Set(rows.map(r => r.doc.legal)).size;
    const usable = r => r.state === "indexed" && r.count > 0;
    const text = s => typeof s === "string" && s.length > 0 && s.length <= 200;
    const positive = n => Number.isSafeInteger(n) && n > 0;
    const side = hit => hit.before && hit.after ? "修订前后" : hit.before ? "修订前" : "修订后";
    const pageSize = 9;
    const position = hit => hit.ordinal ? hit.label +
        (hit.firstPage ? " · 第 " + hit.firstPage + (hit.lastPage === hit.firstPage ? "" : "–" + hit.lastPage) + " 页" : "")
        : [(hit.page ? "第 " + hit.page + " 页" : ""), "表 " + hit.table, "行 " + hit.row, hit.label].filter(Boolean).join(" · ");

    const exact = (r, fields) => Object.keys(r).length === fields.length && fields.every(k => Object.hasOwn(r,k));
    const clause = ["id","ordinal","label","firstPage","lastPage","snippet"];
    const change = ["id","page","table","row","label","action","before","after"];

    function match(docs, revision, query, data) {
        if (!/^[a-f0-9]{64}$/.test(revision) || data?.searchKey !== revision || data.query !== query ||
            !Array.isArray(data.matches) || data.matches.length > 5000) throw Error();
        const byId = new Map(docs.map((doc,i) => [doc.id,{doc,i}]));
        if (byId.size !== docs.length) throw Error();
        const seen = new Set(), counts = new Map();
        const rows = data.matches.map(hit => {
            const {doc,i} = byId.get(hit.id) || {};
            if (!doc || typeof hit.label !== "string" || hit.label.length > 180) throw Error();
            let key, group;
            if (Object.hasOwn(hit, "ordinal")) {
                if (!exact(hit,clause) || !usable(doc) || !["contract","supplement"].includes(doc.kind) ||
                    !positive(hit.ordinal) || hit.ordinal > doc.count || !text(hit.snippet) ||
                    !Number.isInteger(hit.firstPage) || !Number.isInteger(hit.lastPage) ||
                    hit.firstPage < 0 || hit.lastPage < hit.firstPage || hit.lastPage > doc.pages ||
                    (doc.fileType === "pdf" ? !positive(hit.firstPage) : hit.lastPage !== 0)) throw Error();
                group = doc.kind;
                key = doc.id + ".a" + hit.ordinal;
            } else {
                const n = (counts.get(doc.id) || 0) + 1;
                if (!exact(hit,change) || doc.retained || !["comparison","notice"].includes(doc.kind) ||
                    !positive(doc.amendmentCount) || n > doc.amendmentCount ||
                    !positive(hit.table) || hit.table > 100 || !positive(hit.row) || hit.row > 5000 ||
                    !(doc.fileType === "pdf" ? positive(hit.page) && hit.page <= doc.pages : hit.page === 0) ||
                    !["","新增","增加","删除","修改","修订","调整","变更"].includes(hit.action) ||
                    (["新增","增加"].includes(hit.action) && hit.before !== null) ||
                    (hit.action === "删除" && hit.after !== null) || !(hit.before || hit.after) ||
                    ![hit.before,hit.after].every(v => v === null || text(v))) throw Error();
                group = "amendment";
                key = [doc.id,hit.page,hit.table,hit.row].join(".");
                counts.set(doc.id,n);
            }
            if (seen.has(key)) throw Error();
            seen.add(key);
            return {doc,i,hit,key,group};
        });
        // The library owns publication ordering, then physical locations within a document.
        return rows.sort((a,b) => a.i - b.i || (a.hit.ordinal || 0) - (b.hit.ordinal || 0) ||
            a.hit.page - b.hit.page || a.hit.table - b.hit.table || a.hit.row - b.hit.row);
    }

    function filter(rows, state) {
        const list = rows.filter(r => (state.scope === "all" || r.group === state.scope) &&
            (!state.broker || r.doc.broker === state.broker));
        if (state.byTime || state.broker) return list;
        // Re-rank the filtered set so that even a rarely mentioned issuer appears in round one.
        const ranks = new Map(), batches = [];
        for (const r of list) {
            const count = ranks.get(r.doc.legal) || 0;
            (batches[count] ??= []).push(r);
            ranks.set(r.doc.legal, count+1);
        }
        return batches.flat();
    }

    function csv(list, query, encodeTable) {
        return encodeTable(["关键词","公示全称","券商","材料类型","原件标题","原件版本","发布日期","生效或适用日",
            "旧存档","原件定位","原表标注","正文检索片段","修订前匹配片段","修订后匹配片段","官网原件","出处","存档编号","位置编号"],
        list.map(({doc,hit,group,key}) => [query,doc.legal,doc.broker,groups[group],doc.title,doc.version,
            doc.published,doc.effective,doc.retained ? "是":"否",position(hit),hit.action||"",
            hit.snippet||"",hit.before||"",hit.after||"",doc.url,doc.source,doc.id,key]));
    }

    function create(tools) {
        const {box,node,button,field,message,initial,request,topics,compare,amend,historyFor,offer,encodeTable} = tools;
        let state, run = 0;
        const fresh = () => ({query:"",broker:"",scope:"all",byTime:false,page:1});
        function save() {
            const p = new URLSearchParams({view:"contracts",category:"search"});
            if (state.query) p.set("topic",state.query);
            if (state.broker) p.set("tag",state.broker);
            if (state.scope !== "all") p.set("scope",state.scope);
            if (state.byTime) p.set("sort","dates");
            if (state.page > 1) p.set("page",state.page);
            history.replaceState(null,"","?"+p);
        }
        function open({docs,revision,valid,first}) {
            const indexed = docs.filter(usable);
            const tables = docs.filter(d => !d.retained && d.amendmentCount);
            const names = [...new Set([...indexed,...tables].map(r=>r.broker))].sort(byName.compare);
            if (!names.length) return message(box,"当前存档还没有可检索的条款或修订摘录。可到版本演进查阅原件。");
            if (first) state = {
                query: (initial.get("topic") || "").trim(), broker:initial.get("tag") || "",
                scope: initial.get("scope") || "all", byTime:initial.get("sort")==="dates",
                page:Number(initial.get("page")||"1")
            };
            state ??= fresh();
            const missing = state.broker && !names.includes(state.broker) || !Object.hasOwn(groups,state.scope) ||
                !positive(state.page);
            if (missing) {
                message(box,"原有筛选已失效，请重新选择检索范围。");
                button(box,"清空检索","cl-action",()=>{ state=fresh(); box.replaceChildren(); open({docs,revision,valid}); });
                return;
            }
            const head = node(box,"div","cl-heading");
            node(head,"h3","","跨券商条款检索");
            const sum = (list,k) => list.reduce((n,r)=>n+r[k],0);
            node(head,"span","cl-count",indexed.length+" 份正文 · "+sum(indexed,"count")+" 条 · "+
                tables.length+" 份修订资料 · "+sum(tables,"amendmentCount")+" 行");
            const intro = "关键词用空格分隔，最多 4 个，须在同一条正文或修订表同一侧全部出现。只查已核对文字。";
            const absent = docs.filter(d=>["contract","supplement"].includes(d.kind)&&!usable(d)).length;
            node(box,"p","cl-note cs-note",intro + (absent ? "另有 "+absent+" 份合同或补充协议未建正文索引。" : ""));
            const form = node(box,"form","cs-search");
            const input = node(form,"input","mc-input");
            input.type="search";
            input.maxLength=48;
            input.autocomplete="off";
            input.placeholder="例如 展期 六个月";
            input.setAttribute("aria-label","检索合同正文与修订摘录");
            input.value=state.query;
            const submit=node(form,"button","cl-action cs-submit","检索");
            submit.type="submit";
            const hot=node(box,"div","cl-topics");
            const quick = new Map();
            for (const word of topics) quick.set(word,button(hot,word,"cl-topic",()=>search(word)));
            const result = node(box,"div","cs-result");
            const notice = node(result,"p","cl-note");
            notice.setAttribute("role","status");
            const output=node(result,"div","cs-output");
            form.onsubmit = e => { e.preventDefault(); search(input.value.trim()); };
            function search(query, restoring=false) {
                const ticket = ++run;
                if (!restoring) state={...fresh(),query};
                input.value=query;
                save();
                output.replaceChildren();
                for (const [w,b] of quick) b.setAttribute("aria-pressed",String(w===query));
                if (!query || query.length>48 || query.split(/\s+/u).length>4) {
                    notice.textContent="输入 1 至 4 个关键词，合计不超过 48 字，也可点选上方主题。";
                    return;
                }
                notice.textContent="正在查找与「"+query+"」有关的条款…";
                request(query).then(data=>{
                    if (valid() && ticket===run) showResults(match(docs,revision,query,data));
                }).catch(error=>{
                    if (!valid() || ticket!==run) return;
                    output.replaceChildren();
                    notice.textContent=error?.status===422 ? "检索范围过大或关键词无效，请缩小范围后再试。" :
                        "检索失败或存档目录已更新，请重试或刷新页面。";
                    button(output,"重新检索","cl-action",()=>search(query,true));
                });
            }
            function showResults(rows) {
                const query = state.query;
                const picks=new Map();
                const toolbar=node(output,"div","cl-actions cs-filters");
                const counts = new Map();
                for (const {doc} of rows) counts.set(doc.broker,(counts.get(doc.broker)||0)+1);
                const source=field(toolbar,"限定检索券商",[["","全部命中券商"],
                    ...names.map(n=>[n,n+" · "+(counts.get(n)||0)])],state.broker);
                const scope=field(toolbar,"限定检索材料",Object.entries(groups),state.scope);
                const sort=field(toolbar,"检索排序",[["mix","券商轮排"],["dates","按材料日期"]],state.byTime?"dates":"mix");
                const download=button(toolbar,"导出检索结果","cl-action",()=>offer(csv(filter(rows,state),query,encodeTable),"条款检索"));
                const tray=node(output,"div","cl-actions cs-tray");
                const list=node(output,"div","cs-hits");
                const pages=node(output,"div","cl-actions cs-pages");
                const selected = () => {
                    tray.replaceChildren();
                    if (!picks.size) return;
                    node(tray,"strong","","对比 "+picks.size+" / 4");
                    for (const {doc,hit} of picks.values()) {
                        const b=button(tray,doc.broker+" · "+hit.label+" ×","cl-topic",()=>{
                            picks.delete(doc.id);
                            paint();
                        });
                        b.title="移除 "+doc.title+" "+hit.label;
                    }
                    button(tray,"对比所选条款","cl-action",()=>compare([...picks.values()],query)).disabled=picks.size<2;
                    node(tray,"span","cl-note","每份原件选一条。切换筛选保留选择，重新检索会清空。");
                };
                function renderHit(row) {
                    const {doc,hit,group,key}=row;
                    const item=node(list,"article","cs-hit");
                    const info=node(item,"div","cl-heading");
                    node(info,"strong","",doc.broker);
                    node(info,"span","cs-label",group==="amendment"?side(hit):groups[group]);
                    node(info,"span","cl-count",position(hit));
                    node(item,"div","cl-note cs-caption",[doc.title,doc.version,doc.published && doc.published+" 发布",
                        doc.effective && doc.effective+" 生效或适用",doc.retained && "旧存档"].filter(Boolean).join(" · "));
                    const sample = (label,value) => {
                        if (!value) return;
                        const line=node(item,"p","cs-text");
                        if (label) node(line,"strong","",label+"  ");
                        const needle = query.normalize("NFKC").toLowerCase().split(/\s+/u)[0];
                        const low=value.toLowerCase();
                        const start=low.length===value.length ? low.indexOf(needle) : -1;
                        if (start<0 || !needle) line.append(value);
                        else {
                            line.append(value.slice(0,start));
                            node(line,"mark","",value.slice(start,start+needle.length));
                            line.append(value.slice(start+needle.length));
                        }
                    };
                    sample("",hit.snippet);
                    sample("修订前",hit.before);
                    sample("修订后",hit.after);
                    const actions=node(item,"div","cl-actions");
                    if (group==="amendment") {
                        button(actions,"核对修订行","cl-action",()=>amend(doc,key));
                    } else {
                        button(actions,"查看条款","cl-action",()=>compare([row],query));
                        const active=picks.get(doc.id)?.key===key, replace=picks.has(doc.id);
                        const choose=button(actions,active?"取消选择":replace?"替换同份所选":"加入对比","cl-action cs-pick",()=>{
                            if (active) picks.delete(doc.id); else picks.set(doc.id,row);
                            paint();
                        });
                        choose.setAttribute("aria-pressed",String(active));
                        choose.disabled=!replace && picks.size>=4;
                    }
                    button(actions,"版本演进","cl-link",()=>historyFor(doc));
                }
                function paint() {
                    const matches=filter(rows,state);
                    const n=matches.filter(x=>x.group!=="amendment").length;
                    const total=Math.max(1,Math.ceil(matches.length/pageSize));
                    state.page=Math.min(state.page,total);
                    const start=(state.page-1)*pageSize;
                    save();
                    notice.textContent="「"+query+"」 · "+unique(matches)+" 家券商 · "+n+" 条正文 · "+(matches.length-n)+" 行修订";
                    download.disabled=!matches.length;
                    list.replaceChildren();
                    pages.replaceChildren();
                    selected();
                    if (!matches.length) return message(list,"当前范围内未命中。未收录、未建索引或措辞不同都可能影响结果。");
                    node(list,"p","cl-note","片段按检索格式显示，已规范全半角并合并汉字间排版空白。省略号可能略去其余匹配词。请以原件为准。");
                    for (const row of matches.slice(start,start+pageSize)) renderHit(row);
                    if (total<=1) return;
                    const page = step => { state.page+=step; paint(); result.scrollIntoView({block:"start"}); };
                    button(pages,"上一页","cl-action",()=>page(-1)).disabled=state.page===1;
                    node(pages,"span","cl-count",state.page+" / "+total+" 页 · 共 "+matches.length+" 项");
                    button(pages,"下一页","cl-action",()=>page(1)).disabled=state.page===total;
                }
                source.onchange=scope.onchange=sort.onchange=()=>{
                    Object.assign(state,{broker:source.value,scope:scope.value,byTime:sort.value==="dates",page:1});
                    paint();
                };
                paint();
            }
            search(state.query,true);
        }
        return {open};
    }
    if (typeof module !== "undefined" && module.exports) module.exports={match,filter,csv,position};
    else site.ContractSearch={create};
})(globalThis);
