/* 做法对读只处理公开证据。保留材料、口径与机构的对应关系，避免将其他业务算成两融。 */
(function (root) {
    "use strict";
    const normalize = text => String(text || "").normalize("NFKC").toLowerCase();
    const distinct = values => [...new Set(values)];
    const byBroker = rows => distinct(rows.map(row => row.broker));
    const safeURL = value => {
        try {
            const u = new URL(value);
            return /^(http|https):$/.test(u.protocol) && !u.username && !u.password && !value.includes("\\") ? u.href : null;
        } catch { return null; }
    };
    const versionLabel = value => "v" + String(value).trim().replace(/^v/i, "");
    const dateLabel = r => r.disclosed === false ? "收录日" : "披露日";
    function origin(row) {
        if (row.kind === "app") return row.provenance === "xiaomi" ? "小米应用商店版本说明" : "App Store 版本说明";
        const field = {title:"AIHOT 标题", summary:"AIHOT 摘要"}[row.provenance] || "公开动态";
        return field + (row.verified ? " · 已核验原文片段" : " · 线索待核对");
    }
    function storeQuery(value) {
        return value === "xiaomi" || value === "app_store";
    }
    function versionPath(row) {
        const query = new URLSearchParams({tab:"versions", appKey:row.app_key, store:row.provenance, version:row.version});
        return "/broker-terminal.html?" + query;
    }
    function absence(data, source, broker) {
        if (storeQuery(source)) source = "app";
        if (Object.entries(data.sources).some(([key, state]) => (!source || key === source) && state === "unavailable"))
            return "数据暂不可用";
        if (broker && source === "app" && data.sources.app === "ok" && data.appBrokers && !data.appBrokers.includes(broker))
            return "APP 目录未覆盖";
        return "未发现披露";
    }
    function prepare(data) {
        const names = new Map(data.scenes.map(scene => [scene.key, scene.name]));
        return data.records.map(row => ({
            ...row, search: normalize([names.get(row.scene), row.broker, row.app_name, row.version,
                row.source, row.title, row.quote, row.rule ? "规则" : "", row.effective, row.condition, row.action, ...row.mentions].join(" "))
        })).sort((a, b) => b.day.localeCompare(a.day));
    }
    function filter(rows, query, kind) {
        const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
        return rows.filter(row => (!kind || row.kind === kind || (storeQuery(kind) && row.kind === "app" && row.provenance === kind)) && terms.every(term => row.search.includes(term)));
    }
    function within(rows, day, days) {
        if (!days) return rows;
        const first = new Date(Date.parse(day + "T00:00:00Z") - (days - 1) * 86400000).toISOString().slice(0, 10);
        return rows.filter(r => r.day >= first && r.day <= day);
    }
    function editions(rows) {
        const groups = new Map();
        for (const row of rows) {
            const id = JSON.stringify(row.kind === "app" ? [row.app_key, row.quote] : [row.id, row.provenance, row.quote]);
            if (!groups.has(id)) groups.set(id, []);
            groups.get(id).push(row);
        }
        return [...groups.values()];
    }
    function group(rows) {
        const map = new Map();
        for (const row of rows) {
            if (row.reference) continue;
            if (!map.has(row.broker)) map.set(row.broker, []);
            map.get(row.broker).push(row);
        }
        return map;
    }
    function choose(groups, requested) {
        const picked = distinct(requested.filter(broker => groups.has(broker))).slice(0, 4);
        if (picked.length) return picked;
        // 优先最近有明确操作的披露。其余优先展示不同操作的机构。
        const seen = new Set();
        for (let i = 0; i < Math.min(3, groups.size); i++) {
            let best, score = -1;
            for (const [broker, rows] of groups) {
                if (picked.includes(broker)) continue;
                const all = distinct(rows.flatMap(r => r.mentions));
                const weight = i ? all.filter(k => !seen.has(k)).length * 2 + Number(all.length > 0)
                                 : Number(all.length > 0);
                if (weight > score) { best = broker; score = weight; }
            }
            picked.push(best);
            groups.get(best).forEach(row => row.mentions.forEach(k => seen.add(k)));
        }
        return picked;
    }
    function matrix(scene, groups, picked) {
        return scene.checks.map(name => {
            const cells = picked.map(org => groups.get(org).filter(row => row.mentions.includes(name)));
            const strength = rows => rows.some(r => r.kind === "app") ? "app" :
                rows.some(r => r.rule) ? "rule" :
                rows.some(r => r.stage === "进展待核实") ? "news" :
                rows.some(r => r.stage === "试点或灰度") ? "pilot" : rows.length ? "plan" : "";
            const states = cells.map(strength);
            return {name, cells, states, different: new Set(states).size > 1};
        });
    }
    function csv(scene, rows) {
        const protect = value => {
            const s = String(value ?? "");
            const prefix = /^[\s\uFEFF]*[=+\-@＝＋－＠]/.test(s) || /^[\t\r\n]/.test(s) ? "'" : "";
            return '"' + prefix + s.replaceAll('"', '""') + '"';
        };
        const table = [["业务场景", "材料类别", "机构", "APP 名称", "版本", "日期", "日期口径", "来源", "标题", "披露阶段",
                        "证据来源", "动作", "生效日表述（待核实）", "适用条件",
                        "证据提及", "证据", "借鉴问题", "公开链接或资讯编号"]];
        for (const r of rows) {
            table.push([scene.name, r.reference ? "其他业务借鉴" : r.rule ? "两融规则" : "两融披露", r.broker, r.app_name, r.version, r.day, dateLabel(r),
                        r.source, r.title, r.stage, origin(r), r.action, r.effective, r.condition, r.mentions.join("、"), r.quote, r.reference,
                        safeURL(r.url) || (r.id ? "资讯 " + r.id : "")]);
        }
        return "\uFEFF" + table.map(line => line.map(protect).join(",")).join("\r\n");
    }

    function el(parent, tag, text = "", cls = "") {
        const node = document.createElement(tag);
        node.className = cls;
        node.textContent = text;
        parent.append(node);
        return node;
    }
    function button(parent, label, action, cls = "") {
        const node = el(parent, "button", label, cls);
        node.type = "button";
        node.onclick = action;
        return node;
    }
    function link(parent, label, href) {
        const a = el(parent, "a", label);
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        return a;
    }
    function select(parent, label, options, value) {
        const node = el(parent, "select");
        node.setAttribute("aria-label", label);
        for (const [val, text] of options) node.add(new Option(text, val));
        if (options.some(([v]) => value === v)) node.value = value;
        return node;
    }
    const pressed = (b, state) => b.setAttribute("aria-pressed", String(state));
    function download(name, text) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([text], {type:"text/csv;charset=utf-8"}));
        a.download = name + ".csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    }

    function mount(host, {read, original, offline = false, openVersion}) {
        const params = new URLSearchParams(location.search);
        let data, records, visible, controller;
        let sceneKey = params.get("scene") || "", picked = (params.get("brokers") || "").split(",").filter(Boolean);
        let manual = picked.length > 0;
        let references = params.get("scope") === "reference", differences = false, onlyPicked = false;
        const toolbar = el(host, "form", "", "pc-toolbar");
        toolbar.setAttribute("role", "search");
        const search = el(toolbar, "input");
        search.type = "search";
        search.maxLength = 80;
        search.placeholder = "搜券商、APP 或操作，如 批量划转";
        search.setAttribute("aria-label", "检索所有业务场景");
        search.value = (params.get("q") || "").slice(0, 80);
        const period = select(toolbar, "时间范围", [["0","全部时间"],["365","近一年"],["90","近 90 天"],["30","近 30 天"]], params.get("days"));
        const source = select(toolbar, "披露来源", [["","全部来源"],["app","APP 版本说明"],["news","公开动态"]], params.get("source"));
        source.hidden = offline;
        const clear = button(toolbar, "重置", () => {
            search.value = source.value = sceneKey = "";
            picked = [];
            manual = differences = onlyPicked = references = false;
            period.value = "0"; refresh();
        }, "pc-reset");
        const state = el(host, "p", "", "pc-state");
        state.setAttribute("role", "status");
        const body = el(host, "div", "", "pc-layout");
        const side = el(body, "aside", "", "pc-scenes card");
        const panel = el(body, "div", "", "pc-panel");
        const urls = new Map();
        const entriesByNode = new WeakMap();
        const caption = item => origin(item) + (item.action ? " · " + item.action : "");

        const missing = broker => absence(data, source.value, broker);
        function save() {
            if (offline) return;
            const url = new URLSearchParams({workspace:"practices",scene:sceneKey});
            if (period.value !== "0") url.set("days", period.value);
            if (source.value) url.set("source", source.value);
            if (search.value.trim()) url.set("q", search.value.trim());
            if (references) url.set("scope", "reference");
            else if (picked.length) url.set("brokers", picked.join(","));
            history.replaceState(null, "", "?" + url);
        }
        async function load() {
            controller?.abort();
            const current = controller = new AbortController();
            panel.replaceChildren();
            side.replaceChildren();
            body.hidden = true;
            state.textContent = "正在核对公开记录…";
            data = null;
            try {
                const result = await read(0, current.signal);
                if (current.signal.aborted) return;
                urls.clear();
                records = prepare(result);
                data = result;
                const status = data.sources;
                const messages = [];
                if (status.news === "unavailable") messages.push("公开动态暂不可用");
                if (status.news === "disabled") messages.push("公开动态未启用");
                if (status.app === "unavailable") messages.push("APP 更新暂不可用");
                if (status.app === "restricted") messages.push("当前账号仅显示公开动态");
                const android = status.app === "ok" && records.some(r => r.kind === "app" && r.provenance === "xiaomi");
                const requested = source.value || params.get("source");
                const choices = [["","全部来源"]];
                if (status.app === "ok") choices.push(["app","APP 版本说明"]);
                if (android) choices.push(["app_store","仅苹果商店"],["xiaomi","仅小米商店"]);
                if (status.news === "ok") choices.push(["news","公开动态"]);
                source.replaceChildren(...choices.map(([v,label])=>new Option(label,v)));
                source.hidden = choices.length < 3;
                source.value = (!source.hidden && choices.some(([v])=>v === requested)) ? requested : "";
                state.textContent = messages.join(" · ");
                if (Object.values(status).includes("unavailable")) {
                    button(state, "重新读取", load, "pc-text");
                }
                body.hidden = false;
                refresh();
            } catch {
                if (current.signal.aborted) return;
                state.textContent = "暂时无法读取对读材料。";
                button(state, "重试", load, "pc-text");
            }
        }
        function refresh(filterChanged = false) {
            if (!data) return;
            visible = filter(within(records, data.asOf, Number(period.value)), search.value, source.value);
            const options = data.scenes.map(s => {
                const rows = visible.filter(r => r.scene === s.key);
                return {scene:s, rows, count:byBroker(rows.filter(r => !r.reference)).length};
            });
            let option = options.find(o => o.scene.key === sceneKey);
            if (!option || (!manual && ((!option.rows.length && search.value.trim()) ||
                    (filterChanged && (references ? !option.rows.length : !option.count))))) {
                option = options.find(o => o.count) || options.find(o => o.rows.length) || option || options[0];
            }
            side.replaceChildren();
            panel.replaceChildren();
            if (!option) {
                body.classList.add("pc-empty");
                const box = el(panel, "div", "", "card pc-blank");
                el(box, "h2", "没有匹配的披露");
                el(box, "p", "可调整关键词或时间范围。未找到记录不代表不支持该功能。");
                button(box, "清除筛选", () => clear.click());
                sceneKey = "";
                save();
                return;
            }
            body.classList.remove("pc-empty");
            sceneKey = option.scene.key;
            const heading = el(side, "div");
            el(heading, "strong", "业务场景");
            el(heading, "span", "机构数");
            const entries = options.filter(o => o.rows.length || data.brokers?.length);
            function changeScene(key, focus) {
                sceneKey = key;
                picked = [];
                manual = differences = onlyPicked = false;
                references = entries.some(o => o.scene.key === key && !o.count && o.rows.length);
                refresh();
                side.querySelector(focus)?.focus({preventScroll:true});
            }
            const quick = el(side, "label", "", "pc-quick");
            el(quick, "strong", "业务场景");
            const selector = select(quick, "选择业务场景", entries.map(o => [o.scene.key,
                o.scene.name + " · " + (o.count ? o.count+" 家" : o.rows.length ? "仅借鉴" : "未见披露")]), sceneKey);
            selector.onchange = () => changeScene(selector.value, "select");
            const choices = el(side, "div", "", "pc-choice");
            for (const o of entries) {
                const b = button(choices, o.scene.name, () => changeScene(o.scene.key, '[aria-pressed="true"]'));
                el(b, "span", o.count ? String(o.count) : o.rows.length ? "借鉴" : "—");
                pressed(b, o === option);
            }
            const {scene, rows} = option;
            const direct = rows.filter(row => !row.reference);
            const refs = rows.filter(row => row.reference);
            if (!refs.length) references = false;
            else if (!direct.length && (!data.brokers?.length || (filterChanged && !manual))) references = true;
            const groups = group(direct);
            const available = new Map(groups);
            for (const broker of data.brokers || []) if (!available.has(broker)) available.set(broker, []);
            picked = picked.filter(b => available.has(b));
            picked = picked.length ? distinct(picked).slice(0, 4) : choose(groups, []);
            save();
            const box = el(panel, "section", "", "card pc-comparison");
            const title = el(box, "div", "", "pc-heading");
            const name = el(title, "div");
            el(name, "h2", scene.name);
            el(name, "p", scene.question);
            const actions = el(title, "div", "", "pc-controls");
            if (refs.length) {
                const switcher = el(box, "div", "", "pc-switch");
                for (const [value, label, n] of [[false,"两融披露",editions(direct).length],[true,"其他业务借鉴",editions(refs).length]]) {
                    const b = button(switcher, label + " " + n, () => {
                        references = value;
                        refresh();
                        panel.querySelector('.pc-switch [aria-pressed="true"]').focus({preventScroll:true});
                    });
                    pressed(b, value === references);
                }
            }
            if (references) {
                el(box, "p", "其他业务的做法，仅供研究，不计入两融披露。", "pc-warning");
                button(actions, "导出借鉴", () => download(scene.name + "-借鉴-" + data.asOf, csv(scene, refs)));
                list(scene, refs, true);
                return;
            }
            const pick = el(box, "div", "", "pc-pick");
            const tableArea = el(box, "div", "", "pc-table-area");
            const history = el(panel, "section", "", "pc-history card");
            const exportButton = button(actions, "导出对读", () => {
                const chosen = direct.filter(row => picked.includes(row.broker));
                download(scene.name + "-对读-" + data.asOf, csv(scene, chosen));
            });
            exportButton.title = "导出所选机构在本场景中的全部匹配证据";
            const picker = button(actions, "调整机构", () => dialog(scene, available, draw, picker), "primary");
            picker.disabled = !available.size;
            function draw() {
                save();
                pick.replaceChildren();
                tableArea.replaceChildren();
                history.replaceChildren();
                const n = editions(direct.filter(row => picked.includes(row.broker))).length;
                el(pick, "strong", "已选 " + picked.length + " / " + available.size + " 家");
                exportButton.disabled = !n;
                const empty = picked.length && picked.every(org => missing(org) === "APP 目录未覆盖")
                    ? "APP 目录未覆盖" : missing();
                el(pick, "span", n ? "共 " + n + " 条证据" : empty);
                if (!picked.length) {
                    el(tableArea, "p", "可调整机构或筛选范围。未发现披露不代表不支持。", "pc-note");
                    return;
                }
                const rows = matrix(scene, available, picked);
                const toggle = el(pick, "label");
                const check = el(toggle, "input");
                check.type = "checkbox";
                check.disabled = picked.length < 2;
                check.checked = !check.disabled && differences;
                toggle.append("只看差异");
                check.onchange = () => {
                    differences = check.checked;
                    draw();
                    pick.querySelector("input").focus({preventScroll:true});
                };
                table(scene, available, tableArea, rows, check.checked);
                const subset = onlyPicked ? direct.filter(r => picked.includes(r.broker)) : direct;
                list(scene, subset, false, history, () => {
                    onlyPicked = !onlyPicked;
                    draw();
                    history.querySelector("input")?.focus({preventScroll:true});
                });
            }
            draw();
        }
        function dialog(scene, groups, onSave, trigger) {
            const modal = el(host, "dialog", "", "pc-picker");
            modal.setAttribute("aria-label", "选择对读机构");
            const selection = new Set(picked);
            el(modal, "h2", "选择对读机构");
            el(modal, "p", scene.name + " · 至多选择 4 家");
            const items = el(modal, "div", "", "pc-options");
            const bottom = el(modal, "div", "", "pc-bottom");
            const number = el(bottom, "span");
            number.setAttribute("role", "status");
            button(bottom, "取消", () => modal.close());
            const apply = button(bottom, "确认", () => {
                manual = true;
                picked = [...selection];
                modal.close();
                onSave();
            }, "primary");
            function update() {
                number.textContent = "已选 " + selection.size + " 家";
                apply.disabled = !selection.size;
                for (const input of items.querySelectorAll("input")) input.disabled = !input.checked && selection.size >= 4;
            }
            for (const [name, rows] of groups) {
                const label = el(items, "label");
                const input = el(label, "input");
                input.type = "checkbox";
                input.checked = selection.has(name);
                input.onchange = () => {
                    if (input.checked) selection.add(name);
                    else selection.delete(name);
                    update();
                };
                el(label, "strong", name);
                el(label, "span", !rows.length ? missing(name) : distinct(rows.map(r => r.app_name).filter(Boolean)).join(" / ") || "公开动态");
            }
            update();
            modal.onclose = () => { modal.remove(); trigger.focus({preventScroll:true}); };
            modal.showModal();
        }
        function table(scene, groups, area, rows, diffOnly) {
            const pager = el(area, "div", "", "pc-columns");
            const prev = button(pager, "‹ 上一列", () => turn(-1));
            const counter = el(pager, "span");
            const next = button(pager, "下一列 ›", () => turn(1));
            const wrap = el(area, "div", "", "pc-scroll");
            wrap.tabIndex = 0;
            wrap.setAttribute("role", "region");
            wrap.setAttribute("aria-label", scene.name + "对读表");
            const grid = el(wrap, "table");
            grid.style.setProperty("--columns", picked.length);
            const head = el(el(grid, "thead"), "tr");
            const index = el(head, "th", "对比项");
            index.scope = "col";
            const row = (body, label) => {
                const tr = el(body, "tr");
                el(tr, "th", label).scope = "row";
                return tr;
            };
            for (const org of picked) {
                const th = el(head, "th");
                th.scope = "col";
                el(th, "strong", org);
                const apps = distinct(groups.get(org).map(r => r.app_name).filter(Boolean));
                el(th, "span", !groups.get(org).length ? missing(org) : apps.join(" / ") || "公开动态");
            }
            const cells = el(grid, "tbody");
            const labels = {app:"版本提及", rule:"规则待核实", news:"动态提及", pilot:"试点或灰度", plan:"预告"};
            const displayed = rows.filter(r => diffOnly ? r.different : r.states.some(Boolean));
            if (!displayed.length) {
                const td = el(row(cells, "操作细节"), "td", diffOnly ? "暂未发现披露差异" : "证据未提及细分操作");
                td.colSpan = picked.length;
            }
            for (const test of displayed) {
                const tr = row(cells, test.name);
                test.cells.forEach((items, i) => {
                    const td = el(tr, "td");
                    const label = labels[test.states[i]];
                    if (!label) el(td, "span", missing(picked[i]), "pc-absent");
                    else {
                        const b = button(td, label, () => evidence(items, picked[i] + " · " + test.name, b),
                                         "pc-proof pc-" + test.states[i]);
                        b.setAttribute("aria-label", picked[i] + " · " + test.name + " · " + label + "，查看证据");
                    }
                });
            }
            const latest = row(cells, "最近记录");
            for (const org of picked) {
                const items = groups.get(org);
                const first = items[0];
                const td = el(latest, "td", "", "pc-preview");
                if (!first) {
                    el(td, "span", missing(org), "pc-absent");
                    continue;
                }
                entriesByNode.set(td, first);
                el(td, "small", caption(first), "pc-origin");
                el(td, "small", dateLabel(first) + " " + first.day + " · " + (first.version ? versionLabel(first.version) : first.stage));
                el(td, "p", first.quote);
                const n = editions(items).length;
                const b = button(td, n > 1 ? "核对证据 (" + n + ")" : "核对证据",
                                 () => evidence(items, org + " · " + scene.name, b), "pc-text");
            }
            function turn(direction) {
                wrap.scrollLeft += direction * Math.ceil(head.children[1].getBoundingClientRect().width);
            }
            function updateColumns() {
                pager.hidden = wrap.scrollWidth <= wrap.clientWidth + 1;
                prev.disabled = wrap.scrollLeft <= 1;
                next.disabled = wrap.scrollWidth - wrap.clientWidth - wrap.scrollLeft <= 1;
                const edge = index.getBoundingClientRect().right + 1;
                const end = wrap.getBoundingClientRect().right - 1;
                const active = [...head.children].slice(1).filter(th => {
                    const cell = th.getBoundingClientRect();
                    return (cell.left + cell.right) / 2 >= edge && (cell.left + cell.right) / 2 <= end;
                });
                counter.textContent = active.map(th => th.firstChild.textContent).join(" · ");
            }
            wrap.onscroll = updateColumns;
            updateColumns();
            el(area, "p", "按所选期间汇总，点击提及项可核对证据。未发现披露不代表不支持。", "pc-note");
        }
        window.addEventListener("resize", () => panel.querySelector(".pc-scroll")?.onscroll());
        function evidence(items, title, trigger) {
            const modal = el(host, "dialog", "", "pc-picker pc-evidence");
            modal.setAttribute("aria-label", title);
            const bar = el(modal, "div", "", "pc-heading");
            el(bar, "h2", title);
            button(bar, "关闭", () => modal.close());
            const details = el(modal, "div", "", "pc-entries");
            for (const batch of editions(items)) record(details, batch);
            modal.onclose = () => { modal.remove(); trigger.focus({preventScroll:true}); };
            modal.showModal();
        }
        function record(container, batch) {
            const item = batch[0];
            const box = el(container, "article", "", "pc-entry");
            const info = el(box, "header");
            const time = el(info, "time", dateLabel(item) + " " + item.day);
            time.dateTime = item.day;
            el(info, "strong", item.broker);
            if (item.app_name) el(info, "span", item.app_name);
            el(info, "span", item.version ? versionLabel(item.version) : item.stage, "pc-stage");
            if (item.title && item.quote !== item.title) el(box, "h3", "AIHOT 标题 · " + item.title);
            entriesByNode.set(box, item);
            el(box, "p", caption(item), "pc-note pc-origin");
            el(box, "blockquote", item.quote);
            if (item.effective) el(box, "p", "生效日表述（待核实） · " + item.effective);
            if (item.condition) el(box, "p", "适用条件 · " + item.condition);
            if (batch.length > 1) {
                const same = el(box, "details", "", "pc-repeats");
                const stores = distinct(batch.map(r=>r.source)).join("、");
                el(same, "summary", "另有 " + (batch.length - 1) + " 条同文记录 · " + stores);
                for (const r of batch.slice(1)) {
                    const label = [r.day,r.source,versionLabel(r.version)].join(" · ");
                    const entry = el(same, "p");
                    if (offline && openVersion) button(entry, label, () => openVersion(r), "pc-text");
                    else if (offline) entry.textContent = label;
                    else link(entry, label + " ↗", versionPath(r));
                }
            }
            const actions = el(box, "footer");
            el(actions, "span", item.source);
            if (item.kind === "app") {
                const url = safeURL(item.url);
                if (url) link(actions, "商店原页 ↗", url);
                if (offline && openVersion) button(actions, "查看完整说明", () => openVersion(item), "pc-text");
                if (!offline) {
                    link(actions, "查看该版 ↗", versionPath(item));
                    if (item.feature_key) {
                        const query = new URLSearchParams({tab:"evolution", appKey:item.app_key, days:"0", featureKey:item.feature_key});
                        link(actions, "功能演进 ↗", "/broker-terminal.html?" + query);
                    }
                }
            } else if (urls.has(item.id)) {
                link(actions, "查看原文 ↗", urls.get(item.id));
            } else if (original) {
                const b = button(actions, "核对原文", async () => {
                    b.disabled = true;
                    try {
                        const detail = await original(item.id);
                        const url = safeURL(detail.url);
                        if (url) {
                            urls.set(item.id, url);
                            for (const row of records) {
                                if (row.id === item.id && Array.isArray(detail.verified) && detail.verified.includes(row.quote)) row.verified = true;
                            }
                            for (const label of host.querySelectorAll(".pc-origin")) {
                                const row = entriesByNode.get(label.parentNode);
                                if (row?.id === item.id) label.textContent = caption(row);
                            }
                            const a = link(actions, "查看原文 ↗", url);
                            if (document.activeElement === b) a.focus();
                            b.remove();
                        } else b.textContent = "暂无公开原文";
                    } catch {
                        b.textContent = "重新获取原文";
                        b.disabled = false;
                    }
                }, "pc-text");
            }
        }
        function list(scene, rows, borrowed, container, onScope) {
            const items = editions(rows);
            const box = container || el(panel, "section", "", "pc-history card");
            const head = el(box, "div", "", "pc-heading");
            el(head, "h2", (borrowed ? "借鉴案例" : "披露记录") + " · " + items.length);
            if (onScope) {
                const option = el(head, "label");
                const toggle = el(option, "input");
                toggle.type = "checkbox";
                toggle.checked = onlyPicked;
                toggle.onchange = onScope;
                option.append("只看已选机构");
            }
            const entries = el(box, "div", "", "pc-entries");
            let count = 0;
            const more = button(box, "查看更多", () => append(true), "pc-more");
            const prompts = new Set();
            function append(userAction) {
                const size = Math.min(items.length, count + 8);
                const start = count;
                for (; count < size; count++) {
                    const item = items[count][0];
                    if (borrowed && !prompts.has(item.reference)) {
                        el(entries, "p", item.reference, "pc-idea");
                        prompts.add(item.reference);
                    }
                    record(entries, items[count]);
                }
                more.hidden = count >= items.length;
                if (userAction) {
                    const target = entries.querySelectorAll("article")[start];
                    target.tabIndex = -1;
                    target.focus({preventScroll:true});
                }
            }
            append(false);
        }
        toolbar.onsubmit = e => { e.preventDefault(); refresh(); };
        function changeFilter() {
            if (!manual) picked = [];
            refresh(true);
        }
        search.oninput = source.onchange = period.onchange = changeFilter;
        load();
    }
    const api = {origin, absence, mount, filter, prepare, choose, group, csv, safeURL, matrix, within, editions};
    if (typeof module === "object" && module.exports) module.exports = api;
    if (root) root.PracticeStudy = api;
})(typeof window === "undefined" ? null : window);
