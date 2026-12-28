"use strict";

window.HistoryCoverage = function (findSource) {
    const el = name => document.getElementById("history-" + name);
    const dialog=el("review"), query=el("query"), kind=el("kind"), route=el("route");
    const types = {wechat:"公众号", web:"网页", rss:"其他 RSS", other:"其他来源"};
    const actions = {feed:"核对公众号订阅", page:"核对网页原文", analysis:"复核已有材料", listed:"保留在架内容",
        document:"核对附件", html:"检查已存网页", busy:"等待采集", paused:"信源已暂停", review:"人工核实"};
    const reasons = {received:"已返回", pending:"等待返回", unknown:"结果未知", limit:"限流", gateway:"网关异常",
        timeout:"超时", length:"输出截断", auth:"认证异常", network:"网络异常", released:"回执已释放", other:"其他异常"};
    const columns=["信源","建议","待处理","命中关键词","仅标题","仅摘要","正文或帖子"];
    const digits=n=>n.toLocaleString("zh-CN");
    const clock=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai", year:"numeric",month:"2-digit",day:"2-digit",
        hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
    const time=value=>value ? clock.format(new Date(value)) : "暂无";
    for(const [value,label] of Object.entries(types)) kind.add(new Option(label,value));
    for(const [value,label] of Object.entries(actions)) route.add(new Option(label,value));

    let data, rows=[], serial=0;
    function node(tag, label) {
        const item=document.createElement(tag);
        if(label!==undefined) item.textContent=label;
        return item;
    }
    function headline(d) {
        const active=d.total-d.protected;
        const percentage=active ? ((d.pending?Math.min(99.99,d.done*100/active):100)).toFixed(2)+"%" : "无可重评文章";
        const meter=node("progress");
        meter.max=active || 1;
        meter.value=d.done;
        meter.setAttribute("aria-label","已完成占可重评稿件比例");
        const parts=[
            ["已完成 · "+percentage,digits(d.done)+" / "+digits(active)+" 篇", "共 "+digits(d.total)+" 篇 · 保护 "+digits(d.protected)+" 篇"],
            ["待处理", digits(d.pending)+" 篇", "已完成中待归组 "+digits(d.grouping)+" 篇"],
            ["已完成中的入池与精选", digits(d.pool)+" / "+digits(d.picked)+" 篇", "近 15 分钟写入 "+digits(d.recent)+" 篇"]
        ];
        const metrics=el("metrics");
        metrics.replaceChildren();
        for(const [caption,amount,note] of parts) {
            const card=node("div");
            card.append(node("span",caption),node("strong",amount),node("small",note));
            metrics.append(card);
        }
        metrics.firstChild.append(meter);
        el("stamp").textContent=`北京时间 · 首次发现和入库均早于 ${time(d.cutoff)} · 核对于 ${time(d.observed)}`;
        const usage=el("usage");
        usage.querySelector("summary").textContent=`最近写入 ${time(d.lastWrite)} · 模型请求 ${digits(d.calls)} 次`;
        const tokens=d.metered?digits(d.tokens)+" tokens":"暂无用量";
        usage.querySelector("p").textContent=(d.lastCall?`最近请求 ${time(d.lastCall)}，${reasons[d.reason]}。`:"")+
            `已计量 ${digits(d.metered)} 次，${tokens}，缺用量 ${digits(d.calls-d.metered)} 次。仅计本轮有标记的请求，每篇可能调用多次。未查询服务器进程状态。`;
    }
    function amounts(r) {return [r.count,r.focus,r.title,r.excerpt,r.material];}
    function render() {
        if(!data) return;
        const search=query.value.trim().toLowerCase();
        rows=data.gaps.filter(r=>(!kind.value || kind.value===r.kind) && (!route.value || route.value===r.route) &&
            r.name.toLowerCase().includes(search)).sort((a,b)=>b.focus-a.focus || b.count-a.count || a.slot-b.slot);
        const grid=el("list"), head=node("div");
        for(const name of columns) head.append(node("b",name));
        grid.replaceChildren(head);
        grid.scrollTop=0;
        let total=0, hits=0;
        for(const r of rows) {
            total+=r.count;
            hits+=r.focus;
            const row=node("article"), source=node("div");
            const input=r.name==="待核对信源" ? node("span",r.name) : node("button",r.name);
            if(input.tagName==="BUTTON") {
                input.type="button";
                input.title="在信源管理中查看";
                input.onclick=()=>{dialog.close();findSource(r.name);};
            }
            source.append(input,node("small",types[r.kind]+" · "+r.slot));
            row.append(source,node("span",actions[r.route]));
            for(const [i,value] of amounts(r).entries()) {
                const cell=node("span");
                cell.append(node("small",columns[i+2]), node("b",digits(value)));
                row.append(cell);
            }
            grid.append(row);
        }
        if(!total) grid.append(node("p",data.pending?"没有匹配的待处理稿件":"当前版本已无待处理稿件"));
        el("count").textContent=`${new Set(rows.map(r=>r.slot)).size} 个信源 · ${digits(total)} 篇待处理 · ${digits(hits)} 篇命中关键词`;
        el("export").disabled=!total;
    }
    function save() {
        const cell=value=>{
            const s=String(value);
            return '"'+(/^\s*[+=@-]/.test(s)?"'":"")+s.replaceAll('"','""')+'"';
        };
        const records=[["核对时间（北京）","本次信源序号","类型",...columns],
            ...rows.map(r=>[time(data.observed),r.slot,types[r.kind],r.name,actions[r.route],...amounts(r)])];
        const csv=records.map(row=>row.map(cell).join(",")).join("\r\n");
        const link=node("a");
        link.download="历史重评待处理信源.csv";
        link.href=URL.createObjectURL(new Blob(["\ufeff",csv],{type:"text/csv;charset=utf-8"}));
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),5000);
    }
    async function read() {
        const id=++serial;
        el("reload").disabled=true;
        data=null;rows=[];
        el("stamp").textContent="正在核对当前修订与模型回执…";
        for(const k of ["summary","filters","footer"]) el(k).hidden=true;
        el("list").replaceChildren();
        try {
            const value=await App.fetchJson("/api/admin/history-coverage",{cache:"no-store"});
            if(id!==serial) return;
            if(value.report!=="history-d-v1" || !Array.isArray(value.gaps)) throw Error();
            data=value;
            headline(value);
            render();
            for(const k of ["summary","filters","footer"]) el(k).hidden=false;
        } catch {
            if(id===serial) el("stamp").textContent="暂时无法核对进度，请检查采集端版本与连接后重试。";
        } finally {
            if(id===serial) el("reload").disabled=false;
        }
    }
    function clear() {query.value=kind.value=route.value="";}
    el("open").onclick=()=>{clear();dialog.showModal();read();};
    el("close").onclick=()=>dialog.close();
    dialog.onclose=()=>{++serial;data=null;rows=[];el("usage").open=false;el("list").replaceChildren();};
    el("reload").onclick=read;
    el("reset").onclick=()=>{clear();render();};
    el("export").onclick=save;
    query.oninput=kind.onchange=route.onchange=render;
};
