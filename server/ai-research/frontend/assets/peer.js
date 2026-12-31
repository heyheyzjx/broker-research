(() => {
    "use strict";
    const $ = id => document.getElementById(id);
    if (new URLSearchParams(location.search).get("workspace") === "practices") {
        $("study-actions").hidden = $("peer-base").hidden = true;
        $("practice-room").hidden = false;
        const [first, second] = $("workspaces").querySelectorAll("a");
        first.removeAttribute("aria-current");
        second.setAttribute("aria-current", "page");
        const host = $("practice-room");
        host.textContent = "正在加载做法对读…";
        async function loadContracts() {
            const [module, helpers] = await Promise.all([
                App.loadAsset(host.dataset.contracts, "PracticeContracts"),
                App.loadAsset(host.dataset.search, "ContractSearch"),
            ]);
            return {
                mount: module.mount, search: helpers,
                read: (url, signal) => App.fetchJson(url, {signal, cache:"no-store"})
            };
        }
        Promise.all([App.loadAsset(host.dataset.style), App.loadAsset(host.dataset.module, "PracticeStudy"), App.ready]).then(([, study, me]) => {
            if (!me) return;
            const allowed = me?.user?.is_admin === true ||
                me?.menus?.some(m => m.path === "/broker-margin.html");
            host.replaceChildren();
            study.mount(host, {
                loadContracts: allowed ? loadContracts : undefined,
                read: (days, signal) => App.fetchJson("/api/broker/practices?days=" + days, {signal}),
                original: id => App.fetchJson("/api/broker/research/" + encodeURIComponent(id)),
            });
        }).catch(() => { host.textContent = "对读组件加载失败，请刷新页面。"; });
        return;
    }
    const basis = row => row.evidence ? (row.provenance === "summary" ? "AIHOT 摘要" : "AIHOT 标题") + " · 线索待核对 · " + row.evidence : "";
    const form = $("filters"), fields = form.elements;
    const tools = document.querySelectorAll(".peer-tools button");
    for (const tool of tools) {
        tool.onclick = () => {
            for (const button of tools) {
                const open = button === tool && button.getAttribute("aria-expanded") === "false";
                button.setAttribute("aria-expanded", String(open));
                $(button.getAttribute("aria-controls")).hidden = !open;
            }
        };
    }
    let data, pendingResearch, generation = 0;
    const params = new URLSearchParams(location.search);
    const select = (name, placeholder, options, value) => {
        const input = fields[name];
        input.replaceChildren(new Option(placeholder, ""));
        if (value && !options.includes(value)) options.push(value);
        for (const item of options) input.add(new Option(item, item));
        input.value = value || "";
    };
    function add(parent, tag, text, cls = "") {
        const item = document.createElement(tag);
        item.textContent = text;
        item.className = cls;
        parent.append(item);
        return item;
    }
    function button(parent, text, action, chosen = false) {
        const b = add(parent, "button", text, chosen ? "picked" : "");
        b.type = "button";
        b.onclick = action;
        return b;
    }
    function choose(key, value) {
        fields[key].value = value;
        load();
    }
    // 仅在当前页面内保留选择，换筛选或翻页时按公开资讯 ID 去重。
    const picks = new Map(), sources = new Map();
    const dialog = $("report"), body = $("report-body");
    function refreshPicks() {
        $("basket").textContent = "讨论清单 · " + picks.size;
        for (const tag of $("reading-index").querySelectorAll("[data-discussion]")) {
            tag.hidden = !picks.has(tag.dataset.discussion);
        }
        for (const b of document.querySelectorAll("[data-pick]")) {
            const saved = picks.has(b.dataset.pick);
            b.textContent = saved ? "已加入讨论" : "加入讨论";
            b.classList.toggle("saved", saved);
            b.setAttribute("aria-pressed", String(saved));
        }
    }
    function pickButton(parent, row) {
        const id = String(row.id);
        const b = button(parent, "", () => {
            if (picks.has(id)) picks.delete(id);
            else picks.set(id, row);
            refreshPicks();
        });
        b.dataset.pick = id;
    }
    function download(lines, name) {
        const a = document.createElement("a");
        const sample = document.querySelector("[data-preview]") ? "模拟数据 · 仅供开发预览\n" : "";
        a.href = URL.createObjectURL(new Blob([sample + lines.join("\n")], {type: "text/plain;charset=utf-8"}));
        a.download = name + ".txt";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    function entry(row) {
        return [row.title, row.day + " · " + row.source + " · " + (row.action ? row.stage : "普通资讯"),
            [...new Set([...row.orgs, ...row.domains, ...row.views, ...row.steps, ...row.tech])].join(" / "),
            row.summary, basis(row), "资讯编号 " + row.id, () => sources.get(String(row.id)) || "原文待核对",
            row.action ? "核实问题 · " + row.question : ""];
    }
    function caseIndex(rows, lines) {
        const groups = new Map();
        rows.forEach((row, i) => {
            if (!row.domains.includes("融资融券")) return;
            for (const step of new Set(row.steps.length ? row.steps : ["环节待核实"])) {
                if (!groups.has(step)) groups.set(step, []);
                groups.get(step).push({row, i});
            }
        });
        if (!groups.size) return;
        const section = add(body, "section", "", "case-index");
        const title = "两融案例对照";
        const note = "按业务环节列出讨论清单中的两融线索。一篇可涉及多个环节，机构提及与实际落地情况需逐项核实。";
        add(section, "h3", title);
        add(section, "p", note, "meta");
        lines.push("", title, note);
        for (const [step, entries] of groups) {
            const heading = step + " · " + entries.length + " 条";
            add(section, "h4", heading);
            lines.push("", heading);
            for (const {row, i} of entries) {
                const org = row.orgs.join("、") || "机构待核实";
                const stage = row.action ? row.stage : "普通资讯";
                const label = "第 " + (i + 1) + " 篇 · " + org + " · " + stage;
                const jump = button(section, label + "　" + row.title, () => {
                    const target = body.querySelectorAll("article")[i];
                    target.focus();
                    target.scrollIntoView({block:"nearest"});
                });
                jump.className = "case-jump";
                lines.push(label + " · " + row.title + " · " + row.day);
            }
        }
        lines.push("", "案例线索与核实问题");
    }

    function showReport(isBrief) {
        body.replaceChildren();
        const title = isBrief ? $("brief").textContent.replace("查看", "同业") : "讨论清单";
        $("report-title").textContent = title;
        const lines = [title, "仅供研究，引用前需核对原文。提及不代表已上线。"];
        const rows = isBrief ? data.briefing.highlights : Array.from(picks.values());
        if (isBrief) {
            const info = data.briefing;
            const labels = {q:"关键词", domain:"领域", view:"视角", org:"机构", step:"环节", technology:"技术",
                            selected:"仅看精选", cases:"仅看创新候选"};
            const filters = Object.entries(labels).filter(([key]) => fields[key].type === "checkbox" ? fields[key].checked : params.get(key))
                .map(([key, name]) => ["selected","cases"].includes(key) ? name : name + " " + params.get(key));
            const range = data.from + " 至 " + data.to + " · " + (filters.join(" / ") || "全部资讯");
            const stats = "全部结果 " + data.total + " 篇，创新候选 " + data.cases + " 篇。融资融券 " +
                data.margin + " 篇，财富管理 " + info.wealth + " 篇，金融科技 " + data.fintech + " 篇。";
            const counts = obj => Object.entries(obj).map(([k,n]) => k + " " + n).join(" · ") || "暂无";
            const steps = "候选环节 · " + counts(info.steps);
            const stages = "候选进展 · " + counts(info.stages);
            const note = "按筛选结果跨页统计，领域与环节可重叠。每个环节最多列一篇不同的候选，依次优先两融、精选和近期资讯。";
            lines.push(range, stats, steps, stages, note);
            add(body,"p",range,"meta");
            add(body,"p",stats,"overview");
            add(body,"p",steps);
            add(body,"p",stages);
            add(body,"h3","建议核实的线索");
            add(body,"p",note + " 引用前请核对原文。","meta");
        } else {
            add(body,"p","已选 " + rows.length + " 篇，跨页和切换筛选时保留。刷新或关闭页面会清空，请先下载讨论提纲。","overview");
            caseIndex(rows, lines);
        }
        if (!rows.length) add(body,"p",isBrief ? "暂无可按业务环节列出的候选。" : "点击资讯卡片上的「加入讨论」即可添加。");
        rows.forEach((row,i) => {
            const box = add(body,"article","");
            box.tabIndex = -1;
            const label = (i + 1) + ". " + (isBrief ? row.step + " · " : "");
            const [headline,meta,...details] = entry(row);
            add(box,"strong",label + headline);
            add(box,"small",meta,"meta");
            add(box,"p",row.summary);
            if (row.evidence) add(box,"p",basis(row));
            add(box,"p","待核实 · " + row.question);
            const actions = add(box,"div","","actions");
            if (isBrief) pickButton(actions,row);
            else button(actions,"移除",() => {
                picks.delete(String(row.id));
                showReport(false);
            });
            evidenceButton(actions,row);
            lines.push("",label + headline,meta,...details);
            if (!isBrief) lines.push("服务对象与原流程：","同业变化与适用条件：","待验证假设：","衡量指标与下一步：");
        });
        refreshPicks();
        const save = $("export-report");
        save.textContent = isBrief ? "下载" + title : "下载讨论提纲";
        save.disabled = !isBrief && !rows.length;
        save.onclick = () => download(lines.map(line => typeof line === "function" ? line() : line), isBrief ? title + "-" + data.from + "-" + data.to : "同业讨论提纲");
        if (!dialog.open) {
            dialog.showModal();
            body.scrollTop = 0;
        }
    }
    $("brief").onclick = () => showReport(true);
    $("basket").onclick = () => showReport(false);
    $("close-report").onclick = () => dialog.close();
    function card(row, i) {
        const box = add($("stream"), "article", "", "card");
        const line = add(box, "header", "", "reading-line");
        add(line, "small", [row.day, row.source, row.domains[0]].filter(Boolean).join(" · "), "meta");
        const open = button(line, "研读", () => read(i, true));
        open.setAttribute("aria-label", "研读第 " + (i + 1) + " 篇");
        add(box, "h2", row.title);
        if ((row.selected && !fields.selected.checked) || row.action) {
            const tags = add(box, "div", "", "tags");
            if (row.selected && !fields.selected.checked) add(tags, "span", "精选", "chosen");
            if (row.action) add(tags, "span", (row.practice ? "具体做法 · " : "创新候选 · ") + row.stage, "case");
        }
        if (row.summary) add(box, "p", row.summary);
        const context = [...new Set([...row.steps, ...row.views, ...row.tech])];
        if (context.length) add(box, "div", context.join(" · "), "reading-context");
        if (row.action) {
            const details = add(box, "details", "", "basis");
            add(details, "summary", "研究依据");
            if (row.evidence) add(details, "p", basis(row));
            if (row.domains.includes("融资融券") && row.reason && !row.reason.includes("无直接系统借鉴点")) add(details, "p", "模型建议 · " + row.reason, "reason");
            add(details, "p", row.question, "question");
        }
        const actions = add(box, "div", "", "actions");
        for (const org of row.orgs) button(actions, org, () => choose("org", org));
        pickButton(actions,row);
        evidenceButton(actions, row);
    }

    // Both layouts use the same cards, including any open evidence and pending link lookups.
    const pane = $("reading-pane"), index = $("reading-index"), stream = $("stream");
    const modes = $("reading-modes"), step = $("reading-step"), contents = index.querySelector("nav");
    const desktop = matchMedia("(min-width: 1100px)");
    let reader = false, position = 0;
    function revealIndex() {
        if (!index.open) return;
        const current = contents.children[position];
        if (!current) return;
        const row = current.getBoundingClientRect(), bounds = contents.getBoundingClientRect();
        if (row.top < bounds.top) contents.scrollTop += row.top - bounds.top;
        else if (row.bottom > bounds.bottom) contents.scrollTop += row.bottom - bounds.bottom;
    }
    function read(i, focus = false) {
        if (!stream.children[i]) return;
        if (!contents.childElementCount) {
            for (const [n, row] of data.items.entries()) {
                const jump = button(contents, "", () => read(n, true));
                const line = add(jump, "small", (n + 1) + " · " + (row.day || "日期待核"));
                add(line, "b", "已选").dataset.discussion = String(row.id);
                add(jump, "span", row.title);
            }
            refreshPicks();
        }
        reader = true;
        position = i;
        pane.classList.add("in-reader");
        index.hidden = step.hidden = false;
        index.open = desktop.matches;
        modes.children[0].setAttribute("aria-pressed", "false");
        modes.children[1].setAttribute("aria-pressed", "true");
        for (const [n, card] of Array.from(stream.children).entries()) {
            card.hidden = n !== i;
            contents.children[n].setAttribute("aria-current", String(n === i));
        }
        const count = data.items.length;
        index.querySelector("summary span").textContent = count + " 篇";
        step.firstElementChild.disabled = !i;
        step.lastElementChild.disabled = i === count - 1;
        step.querySelector("span").textContent = "本页 " + (i + 1) + " / " + count;
        revealIndex();
        if (focus) {
            const heading = stream.children[i].querySelector("h2");
            heading.tabIndex = -1;
            heading.focus({preventScroll:true});
            $("research-page").scrollIntoView({block:"start"});
        }
    }
    function showStream() {
        pane.classList.remove("in-reader");
        index.hidden = step.hidden = true;
        modes.children[0].setAttribute("aria-pressed", "true");
        modes.children[1].setAttribute("aria-pressed", "false");
        for (const card of stream.children) card.hidden = false;
    }
    modes.children[0].onclick = () => {
        if (!reader) return;
        reader = false;
        showStream();
        stream.children[position].querySelector("header button").focus({preventScroll:true});
        stream.children[position].scrollIntoView({block:"nearest"});
    };
    modes.children[1].onclick = () => read(position, true);
    step.firstElementChild.onclick = () => read(position - 1, true);
    step.lastElementChild.onclick = () => read(position + 1, true);
    index.ontoggle = revealIndex;
    desktop.onchange = () => { index.open = desktop.matches; };
    function evidenceButton(actions, row) {
        const link = url => {
            const a = add(actions, "a", "查看原文 ↗");
            a.href = url;
            a.rel = "noopener noreferrer";
            a.target = "_blank";
        };
        if (sources.has(String(row.id))) return link(sources.get(String(row.id)));
        const evidence = button(actions, "核对原文", async () => {
            evidence.disabled = true;
            try {
                const {url} = await App.fetchJson("/api/broker/research/" + encodeURIComponent(row.id));
                if (!url || !["http:", "https:"].includes(new URL(url).protocol)) {
                    evidence.textContent = "无公开原文";
                    return;
                }
                sources.set(String(row.id),url);
                link(url);
                evidence.remove();
            } catch {
                evidence.disabled = false;
                evidence.textContent = "重试获取原文";
            }
        });
    }
    function renderActivity(d) {
        const host = $("activity-grid");
        if (fields.domain.value && fields.domain.value !== "融资融券") {
            button(host, "切换至融资融券领域", () => choose("domain", "融资融券"));
            return;
        }
        if (!d.comparison?.length) {
            add(host, "p", "暂无同时识别出机构和业务环节的两融候选。");
            return;
        }
        const table = add(host, "table", "");
        table.setAttribute("aria-label", "机构与两融业务环节对照");
        const head = add(add(table, "thead", ""), "tr", "");
        for (const label of ["机构", "去重篇数", ...d.steps]) add(head, "th", label).scope = "col";
        const body = add(table, "tbody", "");
        for (const {org, total, steps} of d.comparison) {
            const tr = add(body, "tr", "");
            add(tr, "th", org).scope = "row";
            add(tr, "td", total);
            for (const step of d.steps) {
                const cell = add(tr, "td", steps[step] ? "" : "—");
                if (!steps[step]) continue;
                const jump = button(cell, steps[step], () => {
                    fields.q.value = params.get("q") || "";
                    fields.org.value = org;
                    fields.domain.value = "融资融券";
                    fields.cases.checked = true;
                    fields.step.value = step;
                    load();
                });
                jump.setAttribute("aria-label", org + " · " + step + " · " + steps[step] + " 篇");
            }
        }
    }

    function render(d) {
        const views = Object.keys(d.matrix);
        select("view", "全部视角", [...views], params.get("view"));
        const grid = $("matrix");
        add(grid, "span", "");
        for (const v of views) add(grid, "span", v);
        for (const domain of d.domains) {
            add(grid, "span", domain);
            for (const v of views) {
                const active = params.get("domain") === domain && params.get("view") === v;
                const b = button(grid, d.matrix[v][domain], () => {
                    fields.domain.value = active ? "" : domain;
                    choose("view", active ? "" : v);
                }, active);
                b.setAttribute("aria-label", domain + " · " + v);
            }
        }
        select("domain", "全部领域", d.domains, params.get("domain"));
        select("technology", "全部技术", d.technologies, params.get("technology"));
        select("step", "全部环节", d.steps, params.get("step"));
        select("org", "全部机构", d.orgs.map(x => x[0]), params.get("org"));
        renderActivity(d);
        const metrics = [["当前结果", d.total, ""], ["融资融券", d.margin, "融资融券"],
                         ["金融科技", d.fintech, "金融科技"], ["创新候选", d.cases, "cases"]];
        for (const [label, n, key] of metrics) {
            const active = key === "cases" ? fields.cases.checked : key === fields.domain.value;
            const b = button($("metrics"), label, () => {
                if (key === "cases") fields.cases.checked = !fields.cases.checked;
                else fields.domain.value = key;
                load();
            }, active);
            b.setAttribute("aria-pressed", String(active));
            add(b, "b", n);
        }
        $("notice").textContent = d.from + " 至 " + d.to + " · " +
            (fields.org.value || "全部机构") + " · " + d.total + " 条";
        if (!d.total) add($("stream"), "article", "未找到符合条件的动态，试试放宽筛选范围。", "card");
        d.items.forEach(card);
        modes.hidden = !d.items.length;
        if (reader && d.items.length) read(0);
        refreshPicks();
        $("brief").textContent = fields.days.value === "7" ? "查看周报" : "查看简报";
        $("brief").disabled = !d.briefing || !d.total;
        for (const [name, count] of d.orgs.slice(0, 10)) {
            const picked = fields.org.value === name;
            const b = button($("rank"), name, () => choose("org", picked ? "" : name), picked);
            add(b, "strong", count);
        }
        if (!d.orgs.length) $("rank").textContent = "暂无机构匹配";
        if (d.pages > 1) {
            button($("pages"), "上一页", () => load(d.page - 1, false, true)).disabled = d.page === 1;
            add($("pages"), "span", d.page + " / " + d.pages);
            button($("pages"), "下一页", () => load(d.page + 1, false, true)).disabled = d.page === d.pages;
        }
        $("download").disabled = !d.items.length;
    }
    async function load(page = 1, initial = false, turn = false) {
        const current = ++generation;
        pendingResearch?.abort();
        pendingResearch = new AbortController();
        if (!initial) {
            for (const k of [...params.keys()]) params.delete(k);
            for (const [key, value] of new FormData(form)) if (value) params.set(key, value);
            params.set("page", page);
            history.replaceState(null, "", "?" + params);
        }
        $("brief").disabled = true;
        $("download").disabled = true;
        for (const id of ["stream","metrics","pages","rank","matrix","activity-grid"]) $(id).replaceChildren();
        contents.replaceChildren();
        position = 0;
        modes.hidden = true;
        showStream();
        $("notice").textContent = "正在读取公开资讯…";
        try {
            const result = await App.fetchJson("/api/broker/research?" + params, {signal: pendingResearch.signal});
            if (current !== generation) return;
            data = result;
            render(data);
            if (turn) $("research-page").scrollIntoView({block:"start"});
        } catch (e) {
            if (current !== generation) return;
            $("notice").textContent = "读取失败 · " + e.message;
            button($("stream"), "重新加载", () => load(1, true));
        }
    }
    $("download").onclick = () => {
        const text = ["同业研究清单 · " + data.from + " 至 " + data.to + " · 第 " + data.page + " 页",
            "候选仅供核实，未获取的链接请回到工作台查看。", location.href];
        for (const row of data.items) text.push("", row.title, row.day + " · " + row.source,
            [...row.orgs, ...row.domains, ...row.steps, ...row.tech].join(" / "), row.summary,
            sources.get(String(row.id)) || "资讯编号 " + row.id, basis(row), row.action ? "核实问题：" + row.question : "", "研究备注：");
        download(text, "同业研究-" + data.to + "-" + data.page);
    };
    form.onsubmit = e => { e.preventDefault(); load(); };
    form.onchange = e => { if (e.target.name !== "q") load(); };
    $("clear").onclick = () => { form.reset(); load(); };
    fields.days.value = params.get("days") || "7";
    fields.q.value = params.get("q") || "";
    fields.selected.checked = params.get("selected") === "true";
    fields.cases.checked = params.get("cases") === "true";
    load(1, true);
})();
