/* 公开档案与私人观察独立读取。导出只使用公开响应。 */
window.AppArchive = (() => {
    "use strict";
    const $ = id => document.getElementById(id);
    const sources = {app_store:"苹果", xiaomi:"小米", wechat:"公众号"};
    const stores = ["app_store","xiaomi"];
    const validURL = value => {
        if (demo || !value || /[\\\r\n]/.test(value)) return "";
        try {
            const url = new URL(value);
            if ((url.protocol==="https:" || url.protocol==="http:") && !url.username && !url.password) return url.href;
        } catch {}
        return "";
    };
    let index = new Map(), counts = new Map();
    function buildIndex() {
        index = new Map(data.apps.map(app=>[app.key,app]));
        counts = new Map(data.apps.map(app=>[app.key,{rank:0, total:{}, disclosed:{}}]));
        for (const e of data.events) {
            const r = counts.get(e.app);
            if (!r) continue;
            r.total[e.source] = (r.total[e.source] || 0) + 1;
            if (e.kind === "商店披露" && stores.includes(e.source))
                r.disclosed[e.source] = (r.disclosed[e.source] || 0) + 1;
            r.rank = Math.max(r.rank, r.disclosed[e.source] ? 2 : 1);
        }
    }
    const api = "/api/admin/app-observations";
    const form = $("arc-form"), editor = $("arc-editor");
    const demo = !!document.querySelector("[data-preview]");
    let data, editing, notes = [], ticket = 0, admin = false;
    function add(parent, tag, text, cls) {
        const el = document.createElement(tag);
        el.textContent = text;
        if (cls) el.className = cls;
        parent.append(el);
        return el;
    }
    const broker = key => index.get(key)?.broker || "—";
    function identity(parent,key) {
        const pair = add(parent,"div","","app-pair");
        add(pair,"span",broker(key));
        add(pair,"span",name(key));
    }
    const name = key => index.get(key)?.name || key;
    const topic = () => data.topics.find(t => t.key === $("arc-topic").value);
    const chosen = key => (!$("arc-broker").value || broker(key) === $("arc-broker").value) && (!$("arc-app").value || key === $("arc-app").value);
    const apps = () => data.apps.filter(a => chosen(a.key));
    function events(visible) {
        const keys = new Set(visible.map(a => a.key));
        const source = $("arc-source").value;
        return data.events.filter(e => keys.has(e.app) && (!source || e.source === source));
    }
    function fill(select, entries, value) {
        select.replaceChildren(...entries.map(item => new Option(item.name, item.key)));
        if (entries.some(item => item.key === value)) select.value = value;
    }
    function stats(app, source) {
        const r = counts.get(app.key), n = r.total[source] || 0;
        if (source === "wechat") return n ? n + " 条线索" : "—";
        if (!app.stores[source]) return "无记录";
        return r.disclosed[source] ? r.disclosed[source] + " 版披露" : n ? "待核实" : "未见披露";
    }
    function comparison() {
        const minimum = $("arc-disclosed").checked ? 2 : 0;
        return apps().filter(app=>counts.get(app.key).rank>=minimum)
            .sort((a,b)=>counts.get(b.key).rank-counts.get(a.key).rank);
    }
    $("arc-disclosed").onchange = () => draw();
    $("arc-reset").onclick = () => {
        $("arc-disclosed").checked = false;
        $("arc-source").value = "";
        BrokerTerminal.pairSelectors($("arc-broker"),$("arc-app"),data.apps,"",true);
        draw();
    };
    function timing(event) {
        return (event.comparisons || []).map(c => {
            const prefix = sources[c.store] + "同号版本";
            if (c.ambiguous) return prefix + "有多条记录，日期待核实";
            if (c.days == null) return prefix + "与文章缺少可比日期";
            const when = c.days === 0 ? "同日" : (c.days > 0 ? "晚于发布 " : "早于发布 ") + Math.abs(c.days) + " 天";
            return prefix + " " + c.published + " · 文章" + when;
        }).join("；");
    }
    function draw() {
        $("arc-heading").textContent = topic().name + " · 同业对比";
        $("arc-status").textContent = topic().question;
        const matrix = $("arc-matrix"), audit = $("arc-audit");
        matrix.replaceChildren();
        audit.replaceChildren();
        const visible = comparison();
        const withNotes = visible.filter(a=>counts.get(a.key).rank===2);
        const total = key=>visible.filter(a=>counts.get(a.key).disclosed[key]).length;
        $("arc-count").textContent = [
            visible.length+" 款 APP", withNotes.length+" 款有披露",
            "苹果 "+total("app_store")+" 款", "小米 "+total("xiaomi")+" 款",
            "公众号涉及 "+visible.filter(a=>counts.get(a.key).total.wechat).length+" 款"
        ].join(" · ");
        appendApps(visible,0);
        if (!visible.length) add(add(matrix,"tr",""),"td","没有符合条件的 APP").colSpan = 5;
        const details = $("arc-details");
        const ensure = () => {
            if (audit.children.length) return;
            for (const app of visible) {
                const names = stores.filter(k=>app.stores[k]);
                for (const source of names.length ? names : ["app_store"]) {
                    const quality = app.stores[source], tr = add(audit,"tr","");
                    add(tr,"td",app.broker || "—");
                    add(tr,"td",app.name);
                    add(tr,"td",sources[source]);
                    for (const value of quality ? [quality.clear+" / "+quality.count,quality.missing_date,
                        quality.missing_id,quality.latest || "未知"] : ["暂无记录","—","—","—"]) add(tr,"td",value);
                }
            }
        };
        details.ontoggle = () => { if (details.open) ensure(); };
        if (details.open || visible.length<=20) ensure();
        $("arc-export").disabled = !visible.length;
        $("arc-source").onchange = () => drawEvents(visible);
        drawEvents(visible);
        drawNotes();
    }
    function appendApps(visible,start) {
        const matrix = $("arc-matrix"), end = Math.min(visible.length,start + 20);
        for (const app of visible.slice(start,end)) {
            const row = add(matrix,"tr","");
            add(row,"td",app.broker || "—");
            const label = add(row,"td","");
            const icon = add(label,"span","","app-mark");
            icon.setAttribute("aria-hidden","true");
            add(icon,"span",(app.broker || app.name).slice(0,2));
            if (app.icon) {
                const img = add(icon,"img","");
                img.alt = "";
                img.loading = "lazy";
                img.src = app.icon;
            }
            add(label,"button",app.name,"arc-link").onclick = () => {
                BrokerTerminal.pairSelectors($("arc-broker"),$("arc-app"),data.apps,app.key,true);
                draw();
            };
            for (const key of Object.keys(sources)) {
                const value = stats(app,key);
                const evidence = add(row,"td",value,value.includes("版披露") ? "arc-hit" : "");
                evidence.dataset.label = sources[key];
            }
        }
        const more = $("arc-more-apps");
        more.hidden = end >= visible.length;
        more.textContent = "显示更多 APP（还剩 "+(visible.length-end)+" 款）";
        more.onclick = () => appendApps(visible,end);
    }
    function drawEvents(visible) {
        const timeline = $("arc-events"), materials = events(visible);
        timeline.replaceChildren();
        if (!materials.length) add(timeline,"p","该范围暂未发现相关材料。","terminal-note");
        appendEvents(materials,0);
    }
    function appendEvents(materials,start) {
        const timeline = $("arc-events"), end = Math.min(materials.length,start+12);
        for (const event of materials.slice(start,end)) {
            const item = add(timeline,"article","");
            identity(item,event.app);
            add(item,"small",[event.published || "发布日期未知",sources[event.source],
                event.version ? "v" + String(event.version).trim().replace(/^v/i, "") : "版本未知",event.kind].join(" · "));
            add(item,"p",event.quote);
            const detail = ["发现于 " + (event.discovered || "未知日期")];
            if (event.caveat) detail.push(event.caveat);
            else if (event.repeated) detail.push("重复说明");
            if (event.source === "wechat") detail.push(event.candidates.length ?
                "同号候选 " + event.candidates.map(s => sources[s]).join("、") + "，未确认对应关系" : "未绑定版本");
            add(item,"small",detail.join(" · "));
            if (timing(event)) add(item,"p",timing(event),"terminal-note");
            if (event.version && stores.includes(event.source)) {
                const a = add(item,"a","查看该版 ↗");
                const params = new URLSearchParams({tab:"versions",appKey:event.app,store:event.source,version:event.version});
                a.href = "/broker-terminal.html?" + params;
                a.target = "_blank";
                a.rel = "noopener noreferrer";
            }
            if (validURL(event.url)) {
                const a = add(item,"a","核对原文 ↗");
                a.href = validURL(event.url);
                a.target = "_blank";
                a.rel = "noopener noreferrer";
            }
        }
        const more = $("arc-more");
        more.hidden = end>=materials.length;
        more.textContent = "显示更多材料（还剩 "+(materials.length-end)+" 条）";
        more.onclick = () => appendEvents(materials,end);
    }
    function drawNotes() {
        const list = $("arc-list");
        list.replaceChildren();
        if (!admin || !data) return;
        for (const n of notes.filter(n => n.topic === topic().key && chosen(n.app_key))) {
            const item = add(list,"article","");
            identity(item,n.app_key);
            add(item,"small",[n.observed_on,n.platform,n.version || "版本未知",n.finding].join(" · "));
            add(item,"p",n.note);
            add(item,"button","编辑").onclick = () => edit(n);
            add(item,"button","删除").onclick = async () => {
                if (!confirm("永久删除这条个人记录？")) return;
                try {
                    await App.fetchJson(noteUrl(n),{method:"DELETE"});
                    await readNotes();
                } catch (e) { $("arc-private-status").textContent = e.message; }
            };
        }
        if (!list.childElementCount) add(list,"small","当前筛选下暂无个人记录。未找到入口也可以记录，不会被判为没有此功能。");
    }
    async function readNotes() {
        try {
            notes = await App.fetchJson(api,{cache:"no-store"});
            $("arc-private-status").textContent = demo ? "模拟环境仅供试填，预览重启后清空。请勿输入真实资料。" : "";
            drawNotes();
        } catch {
            $("arc-private-status").textContent = "未能读取个人记录，请刷新检查。";
        }
    }
    const noteUrl = n => api + "/" + n.id + "?revision=" + n.revision;
    function edit(note) {
        editing = note;
        form.reset();
        $("arc-title").textContent = note ? "编辑体验" : "记录体验";
        $("arc-error").textContent = "";
        const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai"}).format(new Date());
        form.elements.observed_on.max = today;
        BrokerTerminal.pairSelectors($("note-broker"),form.elements.app_key,data.apps,note?.app_key || $("arc-app").value,false);
        fill(form.elements.topic,data.topics,note?.topic || topic().key);
        for (const key of ["version","platform","observed_on","finding","note"]) {
            if (note) form.elements[key].value = note[key];
        }
        if (!note) form.elements.observed_on.value = today;
        editor.showModal();
    }
    $("arc-cancel").onclick = () => editor.close();
    $("arc-new").onclick = () => edit(null);
    form.onsubmit = async e => {
        e.preventDefault();
        const payload = Object.fromEntries(new FormData(form));
        if (!payload.note.trim()) { $("arc-error").textContent = "请填写体验内容"; return; }
        $("arc-save").disabled = true;
        try {
            await App.fetchJson(editing ? noteUrl(editing) : api, {method:editing ? "PUT" : "POST",
                headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
            editor.close();
            BrokerTerminal.pairSelectors($("arc-broker"),$("arc-app"),data.apps,payload.app_key,true);
            $("arc-topic").value = payload.topic;
            await load();
        } catch (e) { $("arc-error").textContent = "保存失败 · " + e.message; }
        finally { $("arc-save").disabled = false; }
    };
    $("arc-export").onclick = () => {
        const visible = comparison();
        // A single rectangular table keeps the comparison and filtered timeline machine-readable.
        const scope = sources[$("arc-source").value] || "全部来源";
        const header = ["数据范围","记录类型","功能","券商名称","APP 名称","产品标识",
            "苹果商店","小米商店","公众号线索","时间线范围","来源","发布日期","发现日",
            "版本线索","分类","原文或标题","链接","待核实原因","同号版本时间差（仅供参考）"];
        const prefix = (type,key) => [demo ? "模拟数据 · 仅供预览" : "公开材料",type,topic().name,
            broker(key),name(key),key];
        const rows = [header];
        for (const app of visible) {
            const row = [...prefix("应用汇总",app.key), ...Object.keys(sources).map(s=>stats(app,s)),scope];
            rows.push(row.concat(Array(header.length-row.length).fill("")));
        }
        for (const e of events(visible)) {
            rows.push([...prefix("时间线",e.app),"","","",scope,sources[e.source],e.published,e.discovered,
                e.version,e.kind,e.quote,validURL(e.url),e.caveat,timing(e)]);
        }
        const csv = rows.map(r=>r.map(BrokerTerminal.csvCell).join(",")).join("\r\n")+"\r\n";
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}));
        a.download = topic().name + "-公开对比.csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href),1000);
    };
    async function load() {
        const current = ++ticket;
        $("arc-public").hidden = true;
        $("arc-new").hidden = true;
        $("arc-export").disabled = true;
        $("arc-status").textContent = "正在读取功能档案…";
        const key = $("arc-topic").value || "extend";
        try {
            const [result,me] = await Promise.all([App.fetchJson("/api/broker/apps/archive?topic="+encodeURIComponent(key)),
                App.identity()]);
            if (current !== ticket) return;
            data = {...result, events:result.events.filter(e => Object.hasOwn(sources, e.source)).map(e => ({
                ...e, candidates:(e.candidates || []).filter(key => stores.includes(key)),
                comparisons:(e.comparisons || []).filter(c => stores.includes(c.store))
            }))};
            buildIndex();
            admin = me.user.is_admin;
            fill($("arc-topic"),data.topics,key);
            BrokerTerminal.pairSelectors($("arc-broker"),$("arc-app"),data.apps,$("arc-app").value,true);
            $("arc-personal").hidden = !admin;
            $("arc-new").hidden = !admin || !data.apps.length;
            $("arc-export").disabled = !data.apps.length;
            $("arc-public").hidden = false;
            draw();
            if (admin) await readNotes();
        } catch (e) {
            if (current === ticket) $("arc-status").textContent = "读取失败 · " + e.message;
        }
    }
    if (demo) $("arc-tip").textContent = "仅用虚构内容试填。预览重启后清空，勿填写任何真实个人或账户资料。";
    $("arc-topic").onchange = load;
    $("arc-app").onchange = () => { if (data && !$("arc-public").hidden) draw(); };
    return {load};
})();
