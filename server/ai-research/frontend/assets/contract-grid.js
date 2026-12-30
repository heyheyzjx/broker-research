/* Edition order comes from the archive timeline. Only compare reviewed, literal quotations. */
(function (site) {
    "use strict";
    const collator = new Intl.Collator("zh-CN",{numeric:true});
    const states = {single:"本版摘录", absent:"未摘录", partial:"摘录不全", equal:"摘录相同", diff:"摘录不同"};
    const date = value => /^\d{4}-\d\d-\d\d$/.test(value) &&
        Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);

    // Effective dates, publication dates and the dates in one detail directory
    // are separate series. Do not borrow a notice date or order by the file name.
    function basis(d) {
        if (d.published) return date(d.published) ? ["发布",d.published] : null;
        if (d.effective) return date(d.effective) ? ["生效或适用",d.effective] : null;
        const p = d.directory;
        return p && p.index && date(p.listed) ? ["目录列示",p.listed,p.index] : null;
    }

    function previous(list, d) {
        const b = basis(d);
        if (!b) return null;
        const eligible = [];
        for (const other of list) {
            if (d.id === other.id || other.legal !== d.legal) continue;
            const a = basis(other);
            if (!a || a[0] !== b[0] || a[2] !== b[2] || a[1] >= b[1]) continue;
            eligible.push([a[1],other]);
        }
        eligible.sort((x,y)=>y[0].localeCompare(x[0]));
        if (!eligible.length || eligible[1]?.[0] === eligible[0][0]) return null;
        return eligible[0][1];
    }

    function build(all, rows) {
        const byId = new Map(), byLegal = new Map(), quotes = new Map();
        for (const d of all) {
            if (d.kind !== "contract" || !d.legal || d.verified !== true || d.retained !== false) continue;
            if (!/^[a-f0-9]{32}$/.test(d.id) || byId.has(d.id)) throw Error("主合同标识冲突");
            byId.set(d.id,d);
            if (!byLegal.has(d.legal)) byLegal.set(d.legal,[]);
            byLegal.get(d.legal).push(d);
            quotes.set(d.id,new Map());
        }
        for (const r of rows) {
            const q = quotes.get(r.doc.id);
            if (!q || r.doc !== byId.get(r.doc.id) || q.has(r.item.topic)) throw Error("原件与摘录不一致");
            q.set(r.item.topic,r);
        }
        const actors = [...byLegal.keys()].sort((a,b)=>
            byLegal.get(b).length-byLegal.get(a).length || collator.compare(a,b));
        return {byId,byLegal,quotes,actors};
    }

    function pair(index, versions, topics) {
        const {byId,quotes} = index;
        if (!Array.isArray(versions) || ![1,2].includes(versions.length) ||
            versions.some(d=>!d || byId.get(d.id)!==d || d.legal!==versions[0].legal) ||
            new Set(versions).size !== versions.length) throw Error("请核对主合同版本");
        return Object.entries(topics).map(([topic,label])=>{
            const cells = versions.map(d=>quotes.get(d.id).get(topic) || null);
            const known = cells.filter(Boolean);
            const kind = !known.length ? "absent" : known.length !== cells.length ? "partial" :
                cells.length === 1 ? "single" :
                known[0].item.quote === known[1].item.quote ? "equal" : "diff";
            return {topic,label,cells,kind};
        });
    }

    function overview(index, topics) {
        const cards = [];
        for (const legal of index.actors) {
            const pool = index.byLegal.get(legal);
            for (const d of pool) {
                const ref = previous(pool,d);
                if (!ref) continue;
                const versions = [d,ref];
                const cells = pair(index,versions,topics);
                cards.push({versions,diff:cells.filter(r=>r.kind==="diff").map(r=>r.label),
                    missing:cells.filter(r=>r.kind==="absent" || r.kind==="partial").map(r=>r.label)});
            }
        }
        return cards.sort((a,b)=>b.diff.length-a.diff.length);
    }

    function recover(index, value) {
        const ids = value.split(".");
        const docs = ids.map(id=>index.byId.get(id));
        if (![1,2].includes(ids.length) || new Set(ids).size!==ids.length ||
            docs.some(d=>!d || d.legal!==docs[0]?.legal)) return null;
        return docs;
    }

    function matrixCSV(index, versions,{topics,encodeTable,stamp,special}) {
        const result = [];
        for (const {label,kind,cells} of pair(index,versions,topics)) {
            cells.forEach((r,i)=>{
                const d = versions[i];
                result.push([label,states[kind],i+1,d.legal,d.title,d.version,d.published,d.effective,
                    d.directory?.listed,d.directory?.index,d.archived,"d-"+d.id,
                    d.readingKey ? "t-"+d.readingKey : "",r?.item.label,r ? stamp(r.item) : "",
                    r ? r.item.quote : "未摘录",r ? special(r) : "",d.url,d.attachmentNumber]);
            });
        }
        return encodeTable(["条件","原句核对","列序","公示全称","主合同","版本","本件发布日","生效或适用日",
            "明细目录列示日","明细目录","入库日","存档编号","文本编号","条号","定位","原文摘录","转写提示",
            "官网原文","附件序号"],result);
    }

    function open(context,all,rows,params,revision) {
        const {body,node,button,field,files,source,offer,compare,save,topics,highlight,stamp,special} = context;
        const index = build(all,rows);
        const {byId,byLegal,actors} = index;
        const multi = actors.filter(a=>byLegal.get(a).length>1);
        const sequence = d=>byLegal.get(d.legal);
        const list = node(body,"div","cm-fields");
        const who = field(list,"一览券商",[["","请选择证券公司"],...actors.map(a=>[a,a+" · "+byLegal.get(a).length+" 份"])],"");
        node(body,"p","cl-note",actors.length+" 家有主合同，其中 "+multi.length+" 家有多个版本。"+
            "只核对所摘文字，摘录相同不保证条文相同，未摘录也不代表没有约定。");
        const view = node(body,"div","cm-pair");
        let picked = [];
        function name(d) {
            const b = basis(d);
            return [sequence(d).indexOf(d)+1+" · "+(d.version || d.title),b ? b[1]+" "+b[0] : "日期待核"].join(" · ");
        }
        function show(first,focus) {
            const other = previous(sequence(first),first);
            picked = other ? [first,other] : [first];
            draw(focus);
        }
        function replace(chosen,focus) {
            picked = chosen;
            draw(focus);
        }
        function menu() {
            const cards = overview(index,topics);
            if (!cards.length) {
                node(view,"p","cl-note","暂时没有可自动配对的存档，请从上方选择券商逐份核对。");
                return;
            }
            const differences = cards.filter(c=>c.diff.length).length;
            const incomplete = cards.filter(c=>c.missing.length).length;
            node(view,"h4","cm-total","可按日期配对 "+cards.length+" 组 · "+differences+" 组有摘录不同 · "+
                incomplete+" 组摘录不全");
            node(view,"p","cl-note","按摘录不同的项目数排列。仅在同一法人、同一日期口径下取较早且最近的一件。"+
                "同一明细目录的列示日只辅助排序。文字不同可能来自摘录范围、标点或表述差异。");
            const panel = node(view,"div","cm-list");
            const more = button(view,"查看更多版本","cl-link",append);
            let pos = 0;
            function append() {
                for (const {versions,diff,missing} of cards.slice(pos,pos+8)) {
                    const [a,b] = versions;
                    const card = node(panel,"article","cm-preview");
                    const entry = node(card,"div","cl-actions");
                    node(entry,"strong","",a.broker);
                    const go = button(entry,"核对这两版","cl-link",()=>{
                        replace(versions);
                        const select = view.querySelector("select");
                        select.focus({preventScroll:true});
                        select.scrollIntoView({block:"center"});
                    });
                    go.setAttribute("aria-label","核对 "+a.legal+" "+name(a)+" 与 "+name(b));
                    node(card,"div","cl-date",name(a)+" 与 "+name(b));
                    if (diff.length) node(card,"div","cm-diff","摘录不同 · "+diff.join("、"));
                    else node(card,"div","cl-date","未见成对摘录有文字差异");
                    if (missing.length) node(card,"div","cl-date","摘录不全 · "+missing.join("、"));
                    pos++;
                }
                more.hidden = pos>=cards.length;
            }
            append();
        }
        function draw(focus) {
            view.replaceChildren();
            const q = new URLSearchParams({view:"contracts",category:"conditions",topic:"versions",name:revision});
            if (picked.length) q.set("tag",picked.map(d=>d.id).join("."));
            save(q);
            const [left,right] = picked;
            who.value = left?.legal || "";
            if (!left) return menu();
            const docs = sequence(left);
            const bar = node(view,"div","cm-fields");
            const main = field(bar,"主看版本",docs.map(d=>[d.id,"主看 · "+name(d)]),left.id);
            const alt = field(bar,"参照版本",[["","不选参照版本"],...docs.filter(d=>d!==left).map(d=>[d.id,"参照 · "+name(d)])],right?.id || "");
            alt.disabled = docs.length===1;
            main.onchange = ()=>show(byId.get(main.value),"left");
            alt.onchange = ()=>replace(alt.value ? [left,byId.get(alt.value)] : [left],"right");
            if (focus) (focus==="left" ? main : alt).focus({preventScroll:true});
            const earlier = previous(docs,left);
            const explanation = right && earlier===right ?
                "参照为同一"+(basis(left)[0]==="目录列示" ? "明细目录内" : basis(left)[0]+"口径中")+"较早且最近的一份存档。" :
                right ? "按所选顺序展示，不推定新旧关系。" :
                docs.length===1 ? "此法人目前只有一份已核主合同。" :
                "可手选参照版本。日期不明、口径不一或较早日期有多份时不自动配对。";
            node(view,"p","cl-note",explanation+" 更换主看版本会重新选择参照。目录日期只用于排列。");
            const actions = node(view,"div","cl-actions");
            button(actions,"全部版本组","cl-link",()=>{
                replace([]);
                who.focus({preventScroll:true});
                who.scrollIntoView({block:"center"});
            });
            if (right) button(actions,"交换主看和参照","cl-action",()=>replace([right,left],"left"));
            if (earlier && earlier!==right) button(actions,"恢复较早参照","cl-link",()=>show(left,"left"));
            button(actions,"导出版本条件","cl-link",()=>offer(matrixCSV(index,picked,context),"两融合同-版本条件"));
            const data = pair(index,picked,topics);
            const count = key=>data.filter(d=>d.kind===key).length;
            const countLabel = right ? "摘录不同 "+count("diff")+" 项 · 相同 "+count("equal")+" 项 · 缺摘录 "+
                (count("absent")+count("partial"))+" 项" : "本版有摘录 "+count("single")+" 项";
            node(view,"strong","cm-total",countLabel).setAttribute("role","status");
            const jumps = node(view,"div","co-jumps");
            const scroll = node(view,"div","co-scroll");
            scroll.tabIndex = 0;
            scroll.setAttribute("role","region");
            scroll.setAttribute("aria-label","同一券商版本条件一览");
            const table = node(scroll,"table","co-table co-cols-"+picked.length);
            node(table,"caption","",left.legal+" · 版本条件一览");
            const head = node(node(table,"thead"),"tr");
            node(head,"th","","核对项").scope = "col";
            picked.forEach((d,i)=>{
                const col = node(head,"th");
                col.scope = "col";
                const title = i ? "参照" : "主看";
                node(col,"strong","",title+" · "+(d.version || d.title));
                const key = basis(d);
                node(col,"div","cl-date",key ? key[1]+" "+key[0] : "日期待核");
                if (right) button(jumps,title,"",()=>{
                    jumps.scrollIntoView({block:"start"});
                    scroll.scrollLeft += col.getBoundingClientRect().left - head.cells[0].getBoundingClientRect().right;
                }).setAttribute("aria-label","转到"+title+"版本");
            });
            const tbody = node(table,"tbody");
            for (const {cells,label,kind} of data) {
                const row = node(tbody,"tr");
                const th = node(row,"th");
                th.scope = "row";
                node(th,"div","",label);
                node(th,"div","cl-date cm-"+kind,states[kind]);
                if (right && cells.every(Boolean))
                    button(th,"整条对比","cl-link",()=>compare(cells)).setAttribute("aria-label",label+"整条对比");
                for (const r of cells) {
                    const cell = node(row,"td");
                    if (!r) {
                        node(cell,"span","cl-date","未摘录");
                        continue;
                    }
                    node(cell,"span","cl-date",r.item.label+" · "+stamp(r.item));
                    highlight(cell,r);
                    if (special(r)) node(cell,"div","cl-date",special(r));
                    button(cell,"查看整条","cl-link",()=>compare([r]));
                }
            }
            const links = node(tbody,"tr");
            node(links,"th","","原件").scope = "row";
            for (const d of picked) {
                const cell = node(links,"td");
                node(cell,"strong","",d.title);
                node(cell,"div","cl-date",d.effective ? d.effective+" 生效或适用" : "生效或适用日待核");
                files(cell,d);
                source(cell,d);
            }
        }
        who.onchange = ()=>who.value ? show(byLegal.get(who.value)[0]) : replace([]);
        if (params.has("tag")) {
            const docs = params.get("name")===revision && params.getAll("tag").length===1 &&
                params.getAll("name").length===1 && recover(index,params.get("tag"));
            if (!docs) node(view,"p","cl-note","存档批次或指定版本无法核对，请重新选择券商。");
            else replace(docs);
        } else replace([]);
    }
    if (typeof module !== "undefined" && module.exports) module.exports = {build,pair,recover,previous,matrixCSV,overview};
    else site.ContractGrid = {open,build};
})(globalThis);
