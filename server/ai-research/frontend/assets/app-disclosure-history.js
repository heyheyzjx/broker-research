/* 跨 APP 按季度读同一功能的原文。只读取公开时间线，排除私人观察和手工结论。 */
(function(root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    else root.AppDisclosureHistory = api;
})(typeof window === "object" ? window : globalThis, function() {
    "use strict";
    const kinds = {confirmed:"本版文字可核", archive:"历史提取待核", clue:"商店待核线索", wechat:"公众号线索"};
    const stores = {app_store:"Apple App Store", xiaomi:"小米应用商店", appgallery:"华为应用市场"};
    const clean = s => typeof s === "string" ? s.trim() : "";
    const unchecked = "日期待确认";
    const zone = new Intl.DateTimeFormat("en-CA",{
        timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"
    });

    function stamp(value) {
        const blank = {day:unchecked,quarter:unchecked};
        const raw = clean(value);
        if (!/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(raw)) return blank;
        const date = new Date(raw.slice(0,10)+"T00:00:00Z");
        if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10)!==raw.slice(0,10)) return blank;
        const when = new Date(raw.includes("T") && !/(Z|[+-]\d\d:\d\d)$/.test(raw) ? raw+"Z" : raw);
        if (!Number.isFinite(when.getTime())) return blank;
        const {year,month,day} = Object.fromEntries(zone.formatToParts(when).map(x=>[x.type,x.value]));
        return {day:[year,month,day].join("-"),quarter:year+" Q"+Math.ceil(Number(month)/3)};
    }

    function trustedLink(url) {
        if (!/^https?:\/\//i.test(clean(url)) || /[\\\x00-\x1f]/.test(url)) return "";
        try {
            const link = new URL(url);
            if (/^https?:$/.test(link.protocol) && !link.username && !link.password) return link.href;
        } catch {}
        return "";
    }

    function requireMatch(ok) {
        if (!ok) throw new Error("该功能的资料已变化，请重新读取");
    }

    function records(data, feature, apps, android = false) {
        const map = new Map(apps.map((app, column)=>[app.app_key, column]));
        requireMatch(apps.length >= 2 && apps.length <= 4 && map.size === apps.length &&
            apps.every(a=>clean(a.app_key)) && clean(feature) && data?.feature_key === feature);
        const rows = [], releases = new Set();
        function append(raw, kind) {
            if (!map.has(raw.app_key)) return;
            const article = kind === "wechat";
            const store = article ? "" : raw.store;
            if (android && store !== "xiaomi") return;
            let evidence, context;
            if (kind === "confirmed") {
                requireMatch(Array.isArray(raw.features) && raw.features.length === 1 &&
                    raw.features[0].feature_key === feature);
                const item = raw.features[0];
                evidence = clean(item.evidence);
                context = clean(item.feature);
                if (item.text_verified !== true || store === "appgallery") kind = "archive";
            } else {
                requireMatch(raw.feature_key === feature);
                const parts = raw.quotes?.length ? raw.quotes : [raw.quote];
                evidence = parts.map(clean).filter(Boolean).join("\n");
                context = article ? clean(raw.title) : "";
            }
            requireMatch(evidence || ((article || kind === "archive") && context));
            if (!article) {
                requireMatch(Object.hasOwn(stores, store));
                const byNumber = store === "app_store" && clean(raw.version);
                requireMatch(byNumber || (Number.isSafeInteger(raw.id) && raw.id > 0));
                const key = JSON.stringify([raw.app_key,store,byNumber || raw.id]);
                requireMatch(!releases.has(key));
                releases.add(key);
            }
            const version = article ? "" : clean(raw.version);
            const build = article ? "" : clean(raw.version_code);
            const source = article ? clean(raw.source) || "公众号" : stores[store];
            rows.push({
                ...stamp(raw.published_at), column:map.get(raw.app_key), kind, source, store, version, build,
                evidence, context, link:trustedLink(raw.url),
            });
        }
        for (const [field,total,kind] of [["items","version_total","confirmed"],["store_hints","store_total","clue"],
                                          ["wechat","wechat_total","wechat"]]) {
            requireMatch(data.offset === 0 && Array.isArray(data[field]) && data[field].length === data[total]);
            data[field].forEach(row=>append(row,kind));
        }
        // A shared date does not prove the release order of two builds.
        return rows.sort((a,b)=>a.day===b.day ? a.column-b.column : a.day===unchecked ? 1 :
            b.day===unchecked ? -1 : a.day>b.day ? -1 : 1);
    }

    function group(rows, count, {kind, store, keyword, shared}) {
        requireMatch(Object.hasOwn(kinds,kind) && (!store || (kind!=="wechat" && Object.hasOwn(stores,store))));
        const term = clean(keyword).toLowerCase();
        const quarters = new Map();
        for (const row of rows) {
            if (kind !== row.kind || (store && store !== row.store)) continue;
            if (term && ![row.source,row.context,row.evidence,row.version,row.build,row.day,row.day.replaceAll("-","/"),row.quarter]
                .some(s=>s.toLowerCase().includes(term))) continue;
            let q = quarters.get(row.quarter);
            if (!q) {
                q = {quarter:row.quarter,columns:Array.from({length:count},()=>[]),active:0};
                quarters.set(row.quarter,q);
            }
            const column = q.columns[row.column];
            if (!column.length) q.active++;
            column.push(row);
        }
        const all = [...quarters.values()];
        const common = all.filter(q=>q.active >= 2 && q.quarter !== unchecked);
        const list = shared ? common : all;
        return {list, common:common.length, shown:list.flatMap(q=>q.columns.flat())};
    }

    function exportData(result, apps, feature, label, cell, allowLinks) {
        const header = ["功能","功能标识","季度（北京时间）","发布日期（北京时间）","应用序号","券商","APP",
            "应用标识","类别","来源","版本","构建号","功能说明或标题","证据摘录","原始链接"];
        const lines = result.shown.map(row=>{
            const app = apps[row.column];
            return [label,feature,row.quarter,row.day,row.column+1,app.broker,app.app_name,app.app_key,
                kinds[row.kind],row.source,row.version,row.build,row.context,row.evidence,allowLinks ? row.link : ""];
        });
        return "\uFEFF"+[header,...lines].map(cells=>cells.map(cell).join(",")).join("\r\n")+"\r\n";
    }

    const limits = [7,30,90,365];
    const eligible = r => r.kind === "confirmed" && (r.store === "app_store" || r.store === "xiaomi");
    const dated = r => eligible(r) && typeof r.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.day) && Number.isFinite(Date.parse(r.day)) &&
        new Date(r.day).toISOString().slice(0,10) === r.day;

    // Start from the full, verified timeline. A keyword or quarter filter here could hide the nearest date.
    function around(rows, count, anchor, span) {
        requireMatch(Number.isInteger(count) && count >= 2 && count <= 4 &&
            limits.includes(span) && rows.includes(anchor) && dated(anchor));
        const time = Date.parse(anchor.day);
        const list = ["同日","此前最近","此后最近"].map(label=>({
            label, columns:Array.from({length:count},()=>[]), gaps:Array(count).fill(null),
        }));
        const missing = Array(count).fill(0);
        for (const row of rows) {
            if (!eligible(row) || row.store !== anchor.store) continue;
            const app = row.column;
            requireMatch(Number.isInteger(app) && app >= 0 && app < count);
            if (!dated(row)) {
                missing[app]++;
                continue;
            }
            const days = (Date.parse(row.day)-time)/86400000;
            const gap = Math.abs(days);
            if (gap > span) continue;
            const group = list[days === 0 ? 0 : days < 0 ? 1 : 2];
            if (group.gaps[app] == null || gap < group.gaps[app]) {
                group.columns[app] = [];
                group.gaps[app] = gap;
            }
            if (group.gaps[app] === gap) group.columns[app].push(row);
        }
        // Preserve every release on a tied date, even different builds with identical notes.
        const focus = list[0].columns[anchor.column];
        focus.unshift(...focus.splice(focus.indexOf(anchor),1));
        for (const item of list) item.active = item.columns.filter(col=>col.length).length;
        return {anchor,span,list,missing,shown:list.flatMap(item=>item.columns.flat())};
    }

    function exportAround(result, apps, feature, label, cell, allowLinks) {
        const {anchor,span,list,missing}=result;
        const start=apps[anchor.column];
        const header=["功能","功能标识","同一商店","参照券商","参照 APP","参照标识","参照日（北京时间）",
            "参照版本","参照构建号","前后各（自然日）","相对参照日","应用序号","券商","APP","应用标识",
            "收录情况","相隔自然日","发布日期（北京时间）","版本","构建号","是否参照记录","功能说明",
            "证据摘录","原始链接","该应用日期待核数（各行重复）"];
        const prefix=[label,feature,anchor.source,start.broker,start.app_name,start.app_key,anchor.day,
            anchor.version,anchor.build,span];
        const lines=[];
        for (const item of list) item.columns.forEach((items,i)=>{
            const app=apps[i];
            for (const r of items.length ? items : [null]) {
                lines.push([...prefix,item.label,i+1,app.broker,app.app_name,app.app_key,r ? "本版文字可核" : "范围内未见",
                    item.gaps[i],r?.day,r?.version,r?.build,r ? r===anchor ? "是" : "否" : "",r?.context,r?.evidence,
                    allowLinks ? r?.link : "",missing[i]]);
            }
        });
        return "\uFEFF"+[header,...lines].map(cells=>cells.map(cell).join(",")).join("\r\n")+"\r\n";
    }

    const messages = {
        confirmed:"可在该版更新文字中逐字找到证据。日期为商店发布日，不能据此推断功能首次上线或当前仍可用。",
        archive:"保留历史提取结论。未在同一版本的更新文字中逐字核对，可能来自图片或旧材料，不计作文字证据。",
        clue:"版本说明中出现相关措辞，尚待核实。这里不把线索计作功能覆盖。",
        wechat:"按公众号发文日列出。没有将发文绑定到某一 APP 版本，需回原文复核。"
    };
    function create(dialog, read, save, cell) {
        const $ = id=>dialog.querySelector("#reading-"+id);
        const content=$("content"), exportButton=$("export"), source=$("source"), kind=$("kind");
        const shared=$("shared"), search=$("search"), bar=$("bar"), counts=$("counts");
        const allowLinks=!document.querySelector("[data-preview]");
        const quarterTools=kind.closest(".reading-tools");
        const nearTools=document.createElement("div");
        nearTools.className="reading-tools";
        nearTools.hidden=true;
        quarterTools.after(nearTools);
        let serial=0, active=null, nearby=null;
        const add=(parent,tag,text,cls)=>{
            const node=document.createElement(tag);
            if (cls) node.className=cls;
            node.textContent=text;
            parent.append(node);
            return node;
        };
        const button=(parent,text,onClick)=>{
            const el=add(parent,"button",text,"terminal-button");
            el.type="button";
            el.onclick=onClick;
            return el;
        };
        const draft=()=>({
            kind:kind.value, store:kind.value==="wechat" ? "" : source.value,
            keyword:search.value, shared:shared.checked,
        });
        function endAround() {
            nearby=null;
            quarterTools.hidden=false;
            nearTools.hidden=true;
            nearTools.replaceChildren();
        }
        function clear() {
            endAround();
            active=null;
            bar.hidden=true;
            exportButton.disabled=true;
            content.replaceChildren();
            counts.textContent="";
            $("jumps").replaceChildren();
            $("help").textContent="";
        }
        const link=(parent,row,anchor)=>{
            const box=add(parent,"article","","reading-record");
            const time = row.day === unchecked ? unchecked : row.day.replaceAll("-","/");
            if (row === anchor) add(box,"b","参照版","reading-anchor");
            add(box,"small",time+" · "+row.source);
            if (row.version || row.build) add(box,"strong",[row.version && "版本 "+row.version,
                row.build && "构建 "+row.build].filter(Boolean).join(" · "));
            if (row.context && row.context !== row.evidence)
                add(box,"div",row.context,"reading-context");
            if (row.evidence) add(box,"p",row.evidence);
            if (row.link && allowLinks) {
                const el=add(box,"a",row.kind === "wechat" ? "查看原文 ↗" : "查看商店来源 ↗");
                el.target="_blank";
                el.rel="noopener noreferrer";
                el.href=row.link;
            }
            if (!anchor && dated(row)) {
                const pick=button(box,"以此版对读",()=>inspect(row,pick));
                pick.title="对读同一商店前后的披露";
            }
        };
        function inspect(anchor,trigger) {
            if (!active || !dialog.open || nearby || !dated(anchor)) return;
            const {apps,rows,feature,title}=active;
            const jumps=$("jumps"), help=$("help");
            const snapshot={content:content.firstElementChild,barTop:bar.scrollTop,top:content.scrollTop,left:content.scrollLeft,
                buttons:[...jumps.children],help:help.textContent,count:counts.textContent};
            nearby=snapshot;
            quarterTools.hidden=true;
            nearTools.hidden=false;
            const firm=apps[anchor.column];
            add(nearTools,"strong",[firm.broker,firm.app_name,anchor.source,anchor.day,anchor.version,
                anchor.build && "构建 "+anchor.build].filter(Boolean).join(" · "),"reading-start");
            const span=add(nearTools,"select","","bt-sel");
            span.setAttribute("aria-label","参照日前后范围");
            for (const n of limits) span.add(new Option("前后各 "+n+" 天",String(n)));
            span.value="30";
            function compare() {
                if (!active || !dialog.open || nearby!==snapshot) return;
                const result=around(rows,apps.length,anchor,Number(span.value));
                const undecided=result.missing.reduce((n,v)=>n+v,0);
                help.textContent="同一功能、同一商店。每款列同日及此前、此后各最近一个披露日，同日多版均保留。按北京时间算自然日，不限原关键词和季度。披露日不能证明上线先后，未见记录不能推断不支持。";
                counts.textContent=result.shown.length+" 条 · "+new Set(result.shown.map(r=>r.column)).size+
                    " 款 APP"+(undecided ? " · 日期待核 "+undecided+" 条" : "");
                content.replaceChildren();
                jumps.replaceChildren();
                drawTable(result,apps,"相近日期",anchor);
                content.scrollTo(0,0);
                const table=content.querySelector("table");
                const th=table.tHead.rows[0].cells[anchor.column+1];
                if (th.offsetLeft+th.offsetWidth>content.clientWidth)
                    content.scrollLeft=th.offsetLeft-table.tHead.rows[0].cells[0].offsetWidth;
                exportNear.onclick=()=>{
                    if (nearby===snapshot && active && dialog.open)
                        save(exportAround(result,apps,feature,title,cell,allowLinks),"相近日期-"+title+"-"+anchor.day);
                };
            }
            const exportNear=button(nearTools,"导出日期对读",null);
            button(nearTools,"返回季度",()=>{
                if (!active || !dialog.open || nearby!==snapshot) return;
                endAround();
                help.textContent=snapshot.help;
                counts.textContent=snapshot.count;
                content.replaceChildren(snapshot.content);
                jumps.replaceChildren(...snapshot.buttons);
                content.scrollTo(snapshot.left,snapshot.top);
                bar.scrollTop=snapshot.barTop;
                trigger.focus({preventScroll:true});
            });
            span.onchange=compare;
            compare();
            bar.scrollTop=0;
            span.focus({preventScroll:true});
        }
        function draw() {
            if (!active || !dialog.open || nearby) return;
            const {apps,rows,android}=active;
            const opt=draft();
            const result=group(rows,apps.length,opt);
            exportButton.disabled=!result.shown.length;
            source.disabled=android || opt.kind==="wechat";
            source.hidden=opt.kind==="wechat";
            $("help").textContent=messages[opt.kind]+" 同季指至少两款在同一自然季度有本类匹配材料，缺日期的记录单列。";
            counts.textContent=result.shown.length+" 条 · "+new Set(result.shown.map(r=>r.column)).size+
                " 款 APP · 同季 "+result.common+" 个";
            const jumps=$("jumps");
            jumps.replaceChildren();
            content.replaceChildren();
            content.scrollTo(0,0);
            if (!result.shown.length) {
                add(content,"p","所选应用在此范围内没有匹配记录。可更换类别或清空筛选，缺少记录不能推断不支持。","empty");
                return;
            }
            drawTable(result,apps,kinds[opt.kind]);
        }
        function drawTable(result,apps,name,anchor=null) {
            const jumps=$("jumps");
            const table=add(content,"table","","reading-table");
            table.setAttribute("aria-label",$("title").textContent+" · "+name);
            const header=table.createTHead().insertRow();
            add(header,"th",anchor ? "相对日期" : "季度").scope="col";
            apps.forEach((app,i)=>{
                const th=add(header,"th","");
                th.scope="col";
                add(th,"small",app.broker);
                add(th,"div",(i+1)+" · "+app.app_name);
                if (anchor && result.missing[i]) add(th,"small","日期待核 "+result.missing[i]+" 条");
                const go=button(jumps,String(i+1),()=>{
                    content.scrollLeft=th.offsetLeft-header.cells[0].offsetWidth;
                });
                go.setAttribute("aria-label","定位第"+(i+1)+"列 "+app.app_name);
            });
            const body=table.createTBody();
            for (const q of result.list) {
                const row=body.insertRow();
                const h=add(row,"th",anchor ? q.label : q.quarter);
                h.scope="row";
                add(h,"small",q.active+" 款");
                for (const [i,records] of q.columns.entries()) {
                    const td=row.insertCell();
                    if (!records.length) add(td,"span",anchor ? "范围内未见" : "无记录","reading-none");
                    else if (anchor && q.gaps[i]) add(td,"b","相隔 "+q.gaps[i]+" 天","reading-gap");
                    records.slice(0,2).forEach(r=>link(td,r,anchor));
                    if (records.length>2) {
                        const extra=add(td,"details","");
                        add(extra,"summary","另 "+(records.length-2)+" 条");
                        extra.addEventListener("toggle",()=>{
                            if (extra.open && extra.childElementCount===1) records.slice(2).forEach(r=>link(extra,r,anchor));
                        });
                    }
                }
            }
        }
        function reset() {
            search.value="";
            shared.checked=false;
            source.value=active.android ? "xiaomi" : "";
            draw();
        }
        async function open(feature,title,apps,android,refresh=false) {
            const id=++serial;
            clear();
            if (!dialog.open) dialog.showModal();
            $("title").textContent=title+" · 逐版对读";
            add(content,"div","正在核对所选应用历次披露…","loading");
            try {
                const snapshot=await read(feature,refresh);
                if (id!==serial || !dialog.open) return;
                const rows=records(snapshot,feature,apps,android);
                active={feature,title,apps,android,rows};
                kind.replaceChildren();
                for (const [key,name] of Object.entries(kinds)) {
                    if (android && key==="wechat") continue;
                    kind.add(new Option(name+" · "+rows.filter(r=>r.kind===key).length,key));
                }
                // Start with verified evidence. Never silently promote a clue into this filter.
                kind.value="confirmed";
                bar.hidden=false;
                reset();
            } catch {
                if (id!==serial || !dialog.open) return;
                clear();
                add(content,"div","没有读到完整且一致的功能记录。","empty");
                button(content,"重新读取",()=>open(feature,title,apps,android,true));
            }
        }
        dialog.addEventListener("close",()=>{
            if (!dialog.open) { ++serial; clear(); }
        });
        exportButton.onclick=()=>{
            if (!dialog.open || !active || nearby) return;
            const {apps,rows,feature,title}=active;
            const result=group(rows,apps.length,draft());
            if (result.shown.length)
                save(exportData(result,apps,feature,title,cell,allowLinks),"逐版对读-"+title);
        };
        kind.onchange=source.onchange=shared.onchange=draw;
        search.oninput=draw;
        $("reset").onclick=reset;
        return open;
    }
    return {create,records,group,exportData,stamp,around,exportAround};
});
