"use strict";
window.ContractIntake = (() => {
    const path = "/api/admin/contract-imports";
    const el = name => document.getElementById("ci-" + name);
    const kinds = {contract:"合同全文", comparison:"修订对照", supplement:"补充协议", notice:"公告", other:"其他材料"};
    const add = (node, tag, text) => {
        const child = document.createElement(tag);
        child.textContent = text;
        node.append(child);
        return child;
    };
    let page = 1, initialized = false, sequence = 0, detailSequence = 0;
    async function request(suffix, options = {}) {
        const res = await fetch(path + suffix, {cache:"no-store", ...options});
        const body = await res.json().catch(() => null);
        if (!res.ok || !body) throw new Error(typeof body?.detail === "string" ? body.detail :
            res.status === 413 ? "文件超过服务器上限" : "请求失败，请刷新重试（" + res.status + "）");
        return body;
    }
    function close() {
        ++detailSequence;
        el("review").hidden = true;
        el("review").replaceChildren();
    }
    function field(form, label, type, value, choices) {
        const wrap = add(form, "label", label);
        const input = add(wrap, choices ? "select" : "input", "");
        if (choices) {
            for (const [key,text] of choices) input.add(new Option(text,key));
        } else input.type = type;
        input.value = value || "";
        return input;
    }
    async function review(digest) {
        close();
        const seq = detailSequence;
        const box = el("review");
        box.hidden = false;
        box.textContent = "读取原件信息…";
        box.scrollIntoView({block:"nearest"});
        try {
            const r = await request("/" + digest);
            if (seq !== detailSequence) return;
            box.replaceChildren();
            add(box,"h2",r.name);
            const file = add(box,"a","下载原件 · " + r.media.toUpperCase());
            file.href = path + "/" + digest + "/file";
            add(box,"p","请按签约主体和适用账户核对。无明确版本或生效日可留空。");
            const form = add(box,"form","");
            const group = add(form,"div","");
            group.className = "ci-tools";
            const firms = Array.from(el("firm").options).slice(1).map(o => [o.value,o.text]);
            const legal = field(group,"券商主体","",r.legal,[["","请选择名录主体"],...firms]);
            legal.required = true;
            const kind = field(group,"材料类型","",r.kind,Object.entries(kinds));
            const version = field(group,"版本","text",r.version);
            version.maxLength = 80;
            const effective = field(group,"生效日","date",r.effective);
            const note = field(form,"来源及适用范围（勿填写客户信息或带令牌的网址）","text",r.note);
            note.maxLength = 300;
            const buttons = add(form,"div","");
            buttons.className = "ci-tools";
            const save = add(buttons,"button","确认复核");
            save.className = "ci-primary";
            save.disabled = !firms.length;
            const cancel = add(buttons,"button","关闭");
            cancel.type = "button";
            cancel.onclick = close;
            const msg = add(buttons,"span",firms.length ? "仅管理后台可见" : "未配置资格名录，暂不能确认");
            msg.setAttribute("role","status");
            form.onsubmit = async e => {
                e.preventDefault();
                save.disabled = true;
                try {
                    await request("/"+digest, {method:"PUT", headers:{"Content-Type":"application/json","X-Contract-Action":"admin"},
                        body:JSON.stringify({legal:legal.value,kind:kind.value,version:version.value,
                            effective:effective.value || null,note:note.value,revision:r.revision})});
                    if (seq === detailSequence) close();
                    await list();
                } catch (err) { msg.textContent = err.message; save.disabled = false; }
            };
            const a = r.analysis;
            const sample = add(box,"details","");
            sample.open = true;
            add(sample,"summary","原文节选 · " + a.characters + " 字符 · 仅供核对，表格和删除线以原件为准");
            add(sample,"pre",a.sample.trim() || "未读取到正文，请下载原件人工核对。");
            const clauses = add(box,"details","");
            add(clauses,"summary","识别条款 " + a.clauses.length + " 条");
            for (const row of a.clauses) {
                add(clauses,"strong",[row.chapter,row.label,r.media === "pdf" ? "第"+row.firstPage+"页" : ""].filter(Boolean).join(" · "));
                add(clauses,"pre",row.body);
            }
            box.scrollIntoView({block:"start"});
        } catch (err) { if (seq === detailSequence) box.textContent = err.message; }
    }
    async function list() {
        const seq = ++sequence;
        const selected = el("firm").value;
        const qs = new URLSearchParams({page,legal:selected,pending:el("pending").checked});
        el("total").textContent = "读取中…";
        try {
            const data = await request("?" + qs);
            if (seq !== sequence) return;
            if (page > 1 && !data.items.length) { page--; return list(); }
            el("firm").replaceChildren(new Option("全部券商",""),...data.firms.map(f => new Option(f,f)));
            el("firm").value = selected;
            el("rows").replaceChildren();
            el("total").textContent = data.total ? data.total + " 份 · 第 " + page + " 页" : "暂无符合条件的材料";
            el("prev").disabled = page <= 1;
            el("next").disabled = page * 20 >= data.total;
            for (const r of data.items) {
                const row = add(el("rows"),"div","");
                row.className = "ci-row";
                const name = add(row,"div",r.name);
                add(name,"small",[r.created.slice(0,10),r.media.toUpperCase(),r.reviewer ? "已复核" : "待复核"].join(" · "));
                add(row,"div",r.legal || "主体待确认");
                const meta = add(row,"span",kinds[r.kind] + (r.version ? " · " + r.version : ""));
                add(meta,"small",r.count ? r.count + " 条" : "请核对原件");
                add(row,"button","查看复核").onclick = () => review(r.digest);
            }
        } catch (err) { if (seq === sequence) el("total").textContent = err.message; }
    }
    async function upload() {
        const files = [...el("files").files];
        if (!files.length) { el("status").textContent = "请先选择文件"; return; }
        el("start").disabled = el("files").disabled = true;
        el("log").replaceChildren();
        let done = 0;
        try {
            for (const file of files) {
                el("status").textContent = "正在导入 " + (++done) + " / " + files.length;
                try {
                    if (file.size > 24*1024*1024) throw new Error("超过 24 MiB，请拆分");
                    const results = await request("", {method:"POST",body:file,headers:{
                        "X-File-Name":encodeURIComponent(file.name),"X-Contract-Action":"admin","Content-Type":"application/octet-stream"}});
                    for (const result of results) add(el("log"),"div",result.name + " · " + result.status);
                } catch (err) { add(el("log"),"div",file.name + " · " + err.message); }
            }
            el("status").textContent = "已处理 " + files.length + " 个上传文件，逐项结果如下";
            el("files").value = "";
            el("firm").value = "";
            el("pending").checked = false;
            page = 1;
            await list();
        } finally { el("start").disabled = el("files").disabled = false; }
    }
    function load() {
        if (!initialized) {
            initialized = true;
            el("start").onclick = upload;
            el("prev").onclick = () => { if (page > 1) { page--; list(); } };
            el("next").onclick = () => { page++; list(); };
            el("firm").onchange = el("pending").onchange = () => { page = 1; list(); };
        }
        return list();
    }
    return {load};
})();
