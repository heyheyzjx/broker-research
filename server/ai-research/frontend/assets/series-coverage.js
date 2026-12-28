// 只在管理员主动打开时读取已入库的目录。筛选和导出都使用同一快照。
window.SeriesCoverage = function(showSource) {
    const $ = name => document.getElementById("series-" + name);
    const dialog = $("review"), kind = $("kind"), query = $("query"), issue = $("issue");
    const gap = "区间内缺号待核实", noBody = "已收录但无可用正文", hidden = "已收录但未公开入池";
    const checks = {[gap]:"待核缺号", [noBody]:"无正文", [hidden]:"未入池", "同号多稿":"同号多稿",
        "入池但仅搜索":"仅搜索", "入池但限制原文":"原文受限"};
    const node = (tag, label) => {
        const el = document.createElement(tag);
        if (label !== undefined) el.textContent = label;
        return el;
    };
    let data = null, filtered = [], generation = 0;
    function ranges(numbers) {
        const parts = [];
        for (let i = 0; i < numbers.length; i++) {
            const start = numbers[i];
            while (numbers[i+1] === numbers[i]+1) i++;
            parts.push(start===numbers[i] ? start : start+"–"+numbers[i]);
        }
        return parts.join("、");
    }
    function reasons(g) {
        const groups = new Map();
        for (const n of g[hidden]) {
            const label = g["未入池期号与状态"][n].join("、");
            if (!groups.has(label)) groups.set(label, []);
            groups.get(label).push(n);
        }
        return Array.from(groups, ([label,numbers]) => ranges(numbers)+"（"+label+"）").join("，");
    }
    function card(g) {
        const article = node("article"), header = node("header");
        const source = node("button", g["来源"]);
        source.type = "button";
        source.title = "在信源列表中按名称查找";
        source.onclick = () => {
            dialog.close();
            showSource(g["来源"]);
        };
        if (g["来源"]==="名称待核对") source.disabled = true;
        const meta = [g["类别"],"信源 "+g["本次信源序号"],g["已暂停"]?"已暂停":""].filter(Boolean);
        header.append(source, node("small", meta.join(" · ")));
        article.append(header);
        if (!g["栏目"]) return article;
        const range = g["最早期号"]===g["最晚期号"] ? g["最早期号"] : g["最早期号"]+"–"+g["最晚期号"];
        article.append(node("h3",g["栏目"]+" · 第 "+range+" 期"),
            node("p",`收录 ${g["收录期数"]}　有正文 ${g["有正文期数"]}　公开入池 ${g["公开入池期数"]}　入池且已选 ${g["入池且已选期数"]}`));
        const details = node("dl");
        for (const [key, label] of Object.entries(checks)) {
            if (!g[key].length) continue;
            const item = node("dd",key===hidden ? reasons(g) : ranges(g[key]));
            if (key===gap) item.className = "gap";
            details.append(node("dt",label),item);
        }
        if (details.childElementCount) article.append(details);
        return article;
    }
    function render() {
        if (!data) return;
        const q = query.value.toLowerCase().trim(), other = issue.value==="unmatched";
        kind.disabled = other;
        const groups = other ? data["未识别出栏目的信源"] : data["栏目"];
        filtered = groups.filter(g => (other || ((!kind.value || kind.value===g["类别"]) &&
                (!issue.value || g[issue.value].length))) &&
            (!q || [g["来源"], g["栏目"]].some(v => v && v.toLowerCase().includes(q))));
        const count = $("count");
        count.replaceChildren();
        const metrics = other ? {"未识别系列的信源":filtered.length} : {
            "栏目":filtered.length, "收录":filtered.reduce((n,r)=>n+r["收录期数"],0),
            ...Object.fromEntries([gap,noBody,hidden].map(k=>[checks[k],filtered.reduce((n,r)=>n+r[k].length,0)]))
        };
        for (const [label,n] of Object.entries(metrics)) {
            const value = node("span",label+" ");
            value.append(node("strong",n.toLocaleString("zh-CN")));
            count.append(value);
        }
        $("export").disabled = !filtered.length;
        $("list").replaceChildren(...(filtered.length ? filtered.map(card) : [node("p","没有符合条件的记录")]));
        $("list").scrollTop = 0;
    }
    $("export").onclick = () => {
        if (!filtered.length) return;
        const fields = ["本次信源序号","来源","已暂停"];
        if (issue.value!=="unmatched") fields.push("类别","栏目","最早期号","最晚期号","收录期数","有正文期数",
            "公开入池期数","入池且已选期数", ...Object.keys(checks),"未入池期号与状态");
        const rows = filtered.map(g=>fields.map(k=>{
            if (k==="已暂停") return g[k] ? "是" : "否";
            if (k==="未入池期号与状态") return reasons(g);
            return Array.isArray(g[k]) ? g[k].join("、") : g[k];
        }));
        const cell = x => '"'+String(x).replace(/^\s*[=+@-]/,"'$&").replace(/"/g,'""')+'"';
        const csv = [fields,...rows].map(row=>row.map(cell).join(",")).join("\r\n");
        const link = node("a");
        link.href = URL.createObjectURL(new Blob(["\ufeff",csv],{type:"text/csv;charset=utf-8"}));
        link.download = "公众号系列核对.csv";
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),2000);
    };
    function clear() {
        generation++;
        data = null;
        filtered = [];
        $("filters").hidden = true;
        $("count").replaceChildren();
        $("list").replaceChildren();
        $("stamp").textContent = "";
    }
    async function read() {
        clear();
        const turn = generation;
        $("reload").disabled = true;
        $("stamp").textContent = "正在核对采集库…";
        try {
            const obj = await App.fetchJson("/api/admin/series-coverage",{cache:"no-store"});
            if (turn !== generation || !dialog.open) return;
            const time = new Date(obj["核对时间"]).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false});
            $("stamp").textContent = `北京时间 ${time} · ${obj["有候选稿的信源数"]} 个信源中 ${obj["识别出栏目的信源数"]} 个已识别系列 · 待定栏目 ${obj["待确认栏目数"]} · 题名冲突 ${obj["原题与展示题冲突数"]}`;
            data = obj;
            render();
            $("filters").hidden = false;
        } catch {
            if (turn === generation) {
                clear();
                $("reload").disabled = false;
                $("stamp").textContent = "暂时无法核对采集库，请稍后刷新。";
            }
        } finally {
            if (turn===generation) $("reload").disabled = false;
        }
    }
    $("open").onclick = () => {
        dialog.showModal();
        query.value = kind.value = issue.value = "";
        read();
    };
    $("reload").onclick = read;
    $("close").onclick = ()=>dialog.close();
    dialog.addEventListener("close",()=>{ if (!dialog.open) clear(); });
    query.oninput = kind.onchange = issue.onchange = render;
};
