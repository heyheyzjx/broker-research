/* One set of selected contracts across the business questions. A missing
 * excerpt always occupies the original column, including in a download. */
(function (site) {
    "use strict";
    const questions = [
        ["renewal", "每次展期可以延长多久？"],
        ["withdrawal", "提取担保物前后各有什么要求？"],
        ["cure", "触发追保后，何时须补足或恢复？"],
        ["interest", "融资金额和利率怎样计息？"],
        ["repayment", "偿还融资款时，先还哪一笔？"],
        ["shareReturn", "能用哪些方式还券，有何附加条件？"],
        ["credit", "谁能调额度，怎样确认结果？"],
        ["closeout", "强制平仓时，谁决定处置顺序？"]
    ];
    const limit = 4;
    const missing = d => d.state === "indexed" ? "本项尚无已核摘录" : "本版尚无条款索引";
    const label = d => [d.version, d.published ? d.published+" 发布" :
        d.directory?.listed && d.directory.listed+" 列示", d.effective && d.effective+" 生效或适用"]
        .filter(Boolean).join(" · ") || "未标版本和日期";

    function restore(index, params, revision) {
        if (!params.has("tag") && !params.has("scope")) return {docs:[], focus:""};
        const ids = params.has("tag") ? params.get("tag").split(".") : [];
        const focus = params.get("scope") || "";
        if (params.get("name") !== revision || params.getAll("name").length !== 1 ||
            params.getAll("tag").length > 1 || params.getAll("scope").length > 1 ||
            ids.length > limit || new Set(ids).size !== ids.length || ids.some(id=>!index.byId.has(id)) ||
            (focus && !questions.some(([topic])=>topic === focus))) return null;
        return {docs:ids.map(id=>index.byId.get(id)), focus};
    }

    function group(index, docs, focus = "") {
        if (docs.length > limit || new Set(docs).size !== docs.length ||
            docs.some(d=>!d || index.byId.get(d.id) !== d)) throw Error("请核对所选主合同");
        const result = questions.filter(([key])=>!focus || focus === key);
        if (!result.length) throw Error("问题已变，请重新选择");
        return result.map(([key, text])=>{
            const cells = docs.map(d=>index.quotes.get(d.id).get(key) || null);
            return {key, text, cells, count:cells.filter(Boolean).length};
        });
    }

    function csv(index, docs, focus, {topics,encodeTable,stamp,special}) {
        if (!docs.length) throw Error("请先选择主合同");
        const out = [];
        for (const {key,text,cells} of group(index,docs,focus)) {
            cells.forEach((r,i)=>{
                const d = docs[i];
                out.push([text,topics[key],i+1,d.legal,d.title,d.version,d.published,d.directory?.listed,
                    d.effective,r ? "已核摘录" : missing(d),r?.item.label,r ? stamp(r.item) : "",
                    r?.item.quote,r ? special(r) : "",d.archived,"d-"+d.id,
                    d.readingKey ? "t-"+d.readingKey : "",d.url,d.attachmentNumber]);
            });
        }
        return encodeTable(["问题","专题","列序","公示全称","主合同","版本","本件发布日","明细目录列示日",
            "生效或适用日","核对状态","条号","定位","原文摘录","转写提示","入库日","存档编号","文本编号","官网原文","附件序号"],out);
    }

    function open(ctx, index, params, revision) {
        const {node,button,body,field,topics,highlight,origin,files,source,compare,save,offer,preferred,showTopic} = ctx;
        const restored = restore(index,params,revision);
        const docs = restored?.docs || [];
        let focus = restored?.focus || "";
        const actors = index.actors;
        const candidates = actors.filter(a=>index.byLegal.get(a).some(d=>d.broker===preferred));
        const initial = candidates.length === 1 ? candidates[0] : "";
        const heading = node(body,"div","cl-heading cq-head");
        node(heading,"h3","","按问题查合同");
        node(body,"p","cl-note","选择 1 至 4 份主合同，横向核对相同问题。同一家可选多个版本。日期仅用于查找，适用版本及例外以原件为准。");
        if (!restored) node(body,"p","mc-warn","无法完整核对链接中的原件或问题，已取消整组选择。").setAttribute("role","status");
        if (preferred && !initial)
            node(body,"p","cl-note","当前券商未匹配到唯一的主合同归属。请按公示全称另选。");
        const controls = node(body,"div","cq-fields");
        function labelField(text) {
            const wrap = node(controls,"label");
            node(wrap,"span","cl-date",text);
            return wrap;
        }
        const firm = field(labelField("公示全称"),"问题对读券商",[["","请选择券商"],...actors.map(a=>[a,a+" · "+index.byLegal.get(a).length+" 份"])],initial);
        const edition = field(labelField("合同版本"),"问题对读版本",[],"");
        const add = button(controls,"加入对读","cl-action",()=>{
            const doc = index.byId.get(edition.value);
            if (!doc || doc.legal !== firm.value || docs.includes(doc) || docs.length >= limit) return;
            docs.push(doc);
            render();
            (docs.length === limit ? scope : firm).focus({preventScroll:true});
        });
        function refresh() {
            const pool = index.byLegal.get(firm.value)||[];
            edition.replaceChildren();
            node(edition,"option","",pool.length ? "请选择版本" : "请先选择券商").value = "";
            for (const d of pool) {
                const text = [label(d),d.title,d.id.slice(0,8)].join(" · ");
                const option = node(edition,"option","",docs.includes(d) ? "已选 · "+text : text);
                option.value = d.id;
                option.disabled = docs.includes(d);
            }
            const unused = pool.filter(d=>!docs.includes(d));
            if (unused.length === 1) edition.value = unused[0].id;
            edition.disabled = !unused.length || docs.length >= limit;
            firm.disabled = docs.length >= limit;
            enable();
        }
        function enable() { add.disabled = edition.disabled || !edition.value; }
        firm.onchange = refresh;
        edition.onchange = enable;
        const tray = node(body,"div","cl-actions cq-picks");
        const toolbar = node(body,"div","cl-actions cq-tools");
        const scope = field(toolbar,"聚焦合同问题",[["","全部问题"],...questions.map(([k,t])=>[k,topics[k]+" · "+t])],focus);
        scope.onchange = ()=>{focus = scope.value; render();};
        const download = button(toolbar,"导出问题对读","cl-link",()=>{
            if (docs.length) offer(csv(index,docs,focus,ctx),"合同问题对读-"+(topics[focus]||"全部"));
        });
        const clear = button(toolbar,"清空版本","cl-link",()=>{
            docs.length = 0;
            render();
            firm.focus();
        });
        const summary = node(body,"p","cl-note");
        summary.setAttribute("role","status");
        const result = node(body,"div","co-tray cq-result");

        function render() {
            const groups = group(index,docs,focus);
            refresh();
            tray.replaceChildren();
            node(tray,"strong","", "已选 "+docs.length+" / "+limit);
            docs.forEach((d,i)=>{
                const remove = button(tray,(i+1)+" · "+d.broker+" · "+label(d)+" ×","co-remove",()=>{
                    docs.splice(i,1);
                    render();
                    firm.focus({preventScroll:true});
                });
                remove.setAttribute("aria-label","移除第 "+(i+1)+" 列 "+d.legal+" "+label(d));
            });
            clear.disabled = download.disabled = !docs.length;
            const covered = groups.reduce((sum,g)=>sum+g.count,0);
            summary.textContent = docs.length ?
                docs.length+" 份合同 · "+groups.length+" 个问题 · 已核摘录 "+covered+" / "+(docs.length*groups.length)+
                "。缺少摘录不代表没有约定。导出保留当前列序和空缺。" :
                "可先看各问题有多少份已核摘录，进入专题筛选原句。";
            result.replaceChildren();
            if (docs.length) table(groups);
            else {
                const list = node(result,"div","cq-menu");
                for (const {key,text} of groups) {
                    const count = [...index.quotes.values()].filter(m=>m.has(key)).length;
                    const card = node(list,"div");
                    node(card,"strong","",text);
                    const foot = node(card,"div","cl-actions");
                    node(foot,"span","cl-date",topics[key]+" · 已核 "+count+" 份");
                    if (count) button(foot,"进入专题","cl-link",()=>showTopic(key))
                        .setAttribute("aria-label","进入"+topics[key]+"专题");
                }
            }
            const q = new URLSearchParams({view:"contracts",category:"conditions",topic:"questions",name:revision});
            if (docs.length) q.set("tag",docs.map(d=>d.id).join("."));
            if (focus) q.set("scope",focus);
            save(q);
        }

        function table(groups) {
            const jumps = node(result,"div","co-jumps cq-jumps-"+docs.length);
            jumps.setAttribute("role","group");
            jumps.setAttribute("aria-label","按问题定位合同列");
            node(jumps,"span","cl-date","横向定位");
            const scroll = node(result,"div","co-scroll");
            scroll.tabIndex = 0;
            scroll.setAttribute("role","region");
            scroll.setAttribute("aria-label","各版合同按问题对读");
            const grid = node(scroll,"table","co-table co-cols-"+docs.length);
            node(grid,"caption","",focus ? topics[focus]+" · 按选择顺序排列" : "按问题逐项对读 · 按选择顺序排列");
            const tr = node(node(grid,"thead"),"tr");
            node(tr,"th","","问题").scope = "col";
            docs.forEach((d,i)=>{
                const col = node(tr,"th");
                col.scope = "col";
                node(col,"strong","",(i+1)+" · "+d.broker);
                node(col,"div","cl-date",label(d));
                const jump = button(jumps,String(i+1),"",()=>{
                    jumps.scrollIntoView({block:"start"});
                    scroll.scrollLeft += col.getBoundingClientRect().left - tr.cells[0].getBoundingClientRect().right;
                });
                jump.setAttribute("aria-label","按问题定位第 "+(i+1)+" 列 "+d.legal);
            });
            const rows = node(grid,"tbody");
            const links = node(rows,"tr");
            node(links,"th","","主合同").scope = "row";
            for (const d of docs) {
                const td = node(links,"td");
                node(td,"strong","",d.legal);
                node(td,"div","",d.title);
                const actions = node(td,"div","cl-actions");
                files(actions,d);
                source(td,d);
            }
            for (const {key,text,cells,count} of groups) {
                const line = node(rows,"tr");
                const title = node(line,"th");
                title.scope = "row";
                node(title,"strong","",topics[key]);
                node(title,"div","cl-date",text);
                if (count === docs.length && count >= 2)
                    button(title,"对比整条","cl-link",()=>compare(cells)).setAttribute("aria-label","对比"+topics[key]+"整条");
                for (const [i,r] of cells.entries()) {
                    const td = node(line,"td");
                    if (!r) node(td,"span","cl-date",missing(docs[i]));
                    else {
                        highlight(td,r);
                        origin(td,r);
                    }
                }
            }
        }
        render();
    }

    if (typeof module !== "undefined" && module.exports) module.exports = {group,restore,csv};
    else site.ContractQuestions = {open};
})(globalThis);
