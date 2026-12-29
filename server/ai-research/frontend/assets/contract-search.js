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

    // A business subject is a fixed set of literal alternatives. The server
    // identifies the set it used, so a legacy or late reply cannot pass for it.
    const subjects = ["授信与额度","合约期限","展期续期","利率与费用","保证金比例与余额","担保品折算","维持担保比例","集中度","追加担保","强制平仓","还款还券","担保物转出","通知送达","合同变更","争议解决"];

    function visiblePhrase(text, words) {
        if (!text) return "";
        let choice = "", at = text.length;
        for (const word of words) {
            const index = text.indexOf(word);
            if (index >= 0 && (index < at || (index === at && choice.length < word.length))) {
                choice = word;
                at = index;
            }
        }
        return choice;
    }

    function forSubject(docs, revision, name, reply) {
        const words = reply?.words;
        if (!subjects.includes(name) || reply?.subject !== name || !Array.isArray(words) ||
            words.length < 1 || words.length > 24 || new Set(words).size !== words.length ||
            !words.every(w => typeof w === "string" && /^[\u3400-\u9fff]{2,16}$/.test(w))) throw Error();
        const rows = match(docs, revision, null, reply);
        for (const {hit} of rows)
            for (const part of [hit.snippet, hit.before, hit.after])
                if (part && !visiblePhrase(part, words)) throw Error();
        return rows;
    }

    // Include searchable editions with no hit in the denominator. An unindexed
    // scan or a notice with no reviewed row is outside the scope of this count.
    function reach(docs, rows, scope) {
        const firms = new Map();
        for (const doc of docs) {
            const group = usable(doc) ? doc.kind :
                !doc.retained && doc.amendmentCount ? "amendment" : null;
            if (!group || (scope !== "all" && scope !== group)) continue;
            if (!firms.has(doc.legal)) firms.set(doc.legal, {
                broker:doc.broker, legal:doc.legal, total:0, old:0, files:new Set(),
                main:0, supplement:0, prior:0, next:0, both:0
            });
            const row = firms.get(doc.legal);
            row.total++;
            if (doc.retained) row.old++;
        }
        for (const {doc, hit, group} of rows) {
            if (scope !== "all" && scope !== group) continue;
            const entry = firms.get(doc.legal);
            entry.files.add(doc.id);
            if (group === "amendment") entry[hit.before && hit.after ? "both" : hit.before ? "prior" : "next"]++;
            else entry[group === "contract" ? "main" : "supplement"]++;
        }
        return [...firms.values()].sort((a,b) => Number(!a.files.size) - Number(!b.files.size) ||
            byName.compare(a.broker,b.broker));
    }

    function reachCSV(list, name, scope, words, encodeTable) {
        return encodeTable(["业务专题","检索词（任一）","材料范围","公示全称","券商","可检索份数","其中旧存档",
            "命中份数","主合同条数","补充协议条数","仅修订前行数","仅修订后行数","前后均有行数"],
        // The common encoder treats numeric zero as a missing cell.
        list.map(x => [name, words.join("、"), groups[scope], x.legal, x.broker,
            ...[x.total, x.old, x.files.size, x.main, x.supplement, x.prior, x.next, x.both].map(String)]));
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

    function outlineHint(doc, hit) {
        if (!doc.outline || !hit.ordinal) return "";
        const pages = doc.outline.marks.filter(m => m.ordinal === hit.ordinal).map(m => m.page);
        return "按 PDF 字形转写" + (pages.length ? " · 原件疑字请核对第 " + pages.join("、") + " 页" : "");
    }

    function csv(list, query, encodeTable, words=null) {
        const transcribed = list.some(({doc, hit}) => outlineHint(doc, hit));
        const heading=words?["业务专题","检索词（任一）","正文首个匹配词","修订前首个匹配词","修订后首个匹配词"]:["关键词"];
        const fields=hit => words?[query,words.join("、"), ...[hit.snippet, hit.before, hit.after]
            .map(part=>visiblePhrase(part, words))]:[query];
        return encodeTable([...heading,"公示全称","券商","材料类型","原件标题","原件版本","发布日期","生效或适用日",
            "旧存档","原件定位","原表标注","正文检索片段","修订前匹配片段","修订后匹配片段","官网原件","出处","存档编号","位置编号",
            ...(transcribed ? ["转写提示"] : [])],
        list.map(({doc,hit,group,key}) => [...fields(hit),doc.legal,doc.broker,groups[group],doc.title,doc.version,
            doc.published,doc.effective,doc.retained ? "是":"否",position(hit),hit.action||"",
            hit.snippet||"",hit.before||"",hit.after||"",doc.url,doc.source,doc.id,key,...(transcribed ? [outlineHint(doc, hit)] : [])]));
    }

    function create(tools) {
        const {box,node,button,field,message,initial,request,topics,compare,amend,historyFor,offer,encodeTable} = tools;
        let state, run = 0;
        const fresh = () => ({query:"",business:false,broker:"",scope:"all",byTime:false,page:1});
        function save() {
            const p = new URLSearchParams({view:"contracts",category:"search"});
            if (state.query) p.set("topic",state.query);
            if (state.business) p.set("mode","subject");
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
                business: initial.get("mode")==="subject", query: (initial.get("topic") || "").trim(), broker:initial.get("tag") || "",
                scope: initial.get("scope") || "all", byTime:initial.get("sort")==="dates",
                page:Number(initial.get("page")||"1")
            };
            state ??= fresh();
            const missing = state.business && !subjects.includes(state.query) || state.broker && !names.includes(state.broker) || !Object.hasOwn(groups,state.scope) ||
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
            const bar=node(box,"div","cs-subjects");
            node(bar,"strong","","按业务找条款");
            const picker=field(bar,"选择合同业务专题",[["","选择专题"],...subjects.map(t=>[t,t])],"");
            picker.onchange=()=>search(picker.value,false,!!picker.value);
            node(bar,"span","cl-note","同一主题多种写法，匹配任一词即可。");
            const result = node(box,"div","cs-result");
            const notice = node(result,"p","cl-note");
            notice.setAttribute("role","status");
            const output=node(result,"div","cs-output");
            form.onsubmit = e => { e.preventDefault(); search(input.value.trim()); };
            function search(query, restoring=false, business=false) {
                const ticket = ++run;
                if (!restoring) state={...fresh(),query,business};
                input.value=business ? "" : query;
                picker.value=business ? query : "";
                save();
                output.replaceChildren();
                for (const [w,b] of quick) b.setAttribute("aria-pressed",String(!business && w===query));
                if (!query || query.length>48 || query.split(/\s+/u).length>4) {
                    notice.textContent="输入 1 至 4 个关键词，合计不超过 48 字，也可点选上方主题。";
                    return;
                }
                notice.textContent="正在查找与「"+query+"」有关的条款…";
                request(query,business).then(data=>{
                    if (!valid() || ticket!==run) return;
                    if (business) showResults(forSubject(docs,revision,query,data),data.words);
                    else showResults(match(docs,revision,query,data));
                }).catch(error=>{
                    if (!valid() || ticket!==run) return;
                    output.replaceChildren();
                    notice.textContent=error?.status===422 ?
                        (business ? "该专题无法完整列出，请改用关键词检索。" : "检索范围过大或关键词无效，请缩小范围后再试。") :
                        "检索失败或存档目录已更新，请重试或刷新页面。";
                    button(output,"重新检索","cl-action",()=>search(query,true,business));
                });
            }
            function showResults(rows, words=null) {
                const {query,business} = state;
                if (business) {
                    const evidence=node(output,"div","cs-evidence");
                    node(evidence,"strong","","匹配任一词");
                    node(evidence,"span","",words.join("、"));
                    node(evidence,"p","cl-note","同一条款或修订行只计一次。命中仅供定位，未命中也可能是措辞不同。各版本含历史资料，适用规则请核对原件。");
                }
                const distribution=business ? node(output,"details","cs-distribution") : null;
                const picks=new Map();
                const toolbar=node(output,"div","cl-actions cs-filters");
                const counts = new Map();
                for (const {doc} of rows) counts.set(doc.broker,(counts.get(doc.broker)||0)+1);
                const source=field(toolbar,"限定检索券商",[["","全部命中券商"],
                    ...names.map(n=>[n,n+" · "+(counts.get(n)||0)])],state.broker);
                const scope=field(toolbar,"限定检索材料",Object.entries(groups),state.scope);
                const sort=field(toolbar,"检索排序",[["mix","券商轮排"],["dates","按材料日期"]],state.byTime?"dates":"mix");
                const download=button(toolbar,"导出检索结果","cl-action",()=>offer(csv(filter(rows,state),query,encodeTable,words),"条款检索"));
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
                function overview() {
                    if (!business) return;
                    distribution.replaceChildren();
                    const list = reach(docs, rows, state.scope);
                    const heading = node(distribution,"summary","cs-summary");
                    node(heading,"strong","","各家命中分布");
                    node(heading,"span","cl-count",groups[state.scope]+" · "+
                        list.filter(x=>x.files.size).length+" / "+list.length+" 家");
                    if (!list.length) return message(distribution,"此类材料还没有可检索的存档。");
                    const line = node(distribution,"div","cl-actions cs-wide");
                    node(line,"span","cl-note","按材料范围统计所有可检索券商。选券商查看下方原文片段。");
                    button(line,"导出专题分布","cl-action",()=>
                        offer(reachCSV(list,query,state.scope,words,encodeTable),"合同专题分布"));
                    const panel = node(distribution,"div","cs-firms");
                    for (const x of list) {
                        const b = button(panel,"","cs-firm",()=>{
                            source.value=state.broker===x.broker?"":x.broker;
                            source.onchange();
                            source.focus({preventScroll:true});
                            toolbar.scrollIntoView({block:"start"});
                        });
                        b.setAttribute("aria-pressed", String(state.broker===x.broker));
                        b.title=x.legal;
                        node(b,"strong","",x.broker);
                        node(b,"span","cl-count","命中 "+x.files.size+" / "+x.total+" 份"+
                            (x.old?" · 含旧存档 "+x.old+" 份":""));
                        const details = [];
                        if (x.main) details.push("主合同 "+x.main+" 条");
                        if (x.supplement) details.push("补充协议 "+x.supplement+" 条");
                        if (x.prior) details.push("仅修订前 "+x.prior+" 行");
                        if (x.next) details.push("仅修订后 "+x.next+" 行");
                        if (x.both) details.push("前后均有 "+x.both+" 行");
                        node(b,"span","cl-note",details.join(" · ") || "未命中");
                    }
                }
                function renderHit(row) {
                    const {doc,hit,group,key}=row;
                    const item=node(list,"article","cs-hit");
                    const info=node(item,"div","cl-heading");
                    node(info,"strong","",doc.broker);
                    node(info,"span","cs-label",group==="amendment"?side(hit):groups[group]);
                    node(info,"span","cl-count",position(hit));
                    node(item,"div","cl-note cs-caption",[doc.title,doc.version,doc.published && doc.published+" 发布",
                        doc.effective && doc.effective+" 生效或适用",doc.retained && "旧存档"].filter(Boolean).join(" · "));
                    const hint = outlineHint(doc, hit);
                    if (hint) node(item, "div", "cl-proofreader", hint);
                    const sample = (label,value) => {
                        if (!value) return;
                        const line=node(item,"p","cs-text");
                        if (label) node(line,"strong","",label+"  ");
                        const needle = business ? visiblePhrase(value,words) : query.normalize("NFKC").toLowerCase().split(/\s+/u)[0];
                        const low=business ? value : value.toLowerCase();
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
                    overview();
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
            search(state.query,true,state.business);
        }
        return {open};
    }
    if (typeof module !== "undefined" && module.exports) module.exports={match,filter,csv,position,subjects,forSubject,reach,reachCSV,outlineHint};
    else site.ContractSearch={create,subjects,forSubject,position,csv,outlineHint};
})(globalThis);
