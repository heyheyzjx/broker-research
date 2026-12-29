/* 做法对读只处理公开证据。保留材料、口径与机构的对应关系，避免将其他业务算成两融。 */
(function (root) {
    "use strict";
    const normalize = text => String(text || "").normalize("NFKC").toLowerCase();
    const distinct = values => [...new Set(values)];
    const byBroker = rows => distinct(rows.map(row => row.broker));
    const steps = [
        ["credit","开户与授信",["credit"],"开户与调额各需要哪些授权和审批？"],
        ["collateral","担保品划转",["collateral"],"哪些证券可以划转，提交后如何查询结果？"],
        ["order","信用委托",["order","entry"],"涉及哪些委托方式和账户，失败后如何处理？"],
        ["position","持仓与负债",["position","debt"],"能否从持仓和负债汇总追到合约明细？"],
        ["extension","合约展期",["extension"],"哪些合约可以申请，审批进度在哪里查询？"],
        ["repay","还款还券",["repay"],"可否指定合约，如何确认偿还顺序和金额？"],
        ["risk","风险与提醒",["risk"],"按什么条件触发，如何触达客户并留存记录？"]
    ].map(([key, name, scenes, question]) => ({key, name, scenes, question}));
    const stepByScene = new Map(steps.flatMap(step => step.scenes.map(scene => [scene, step])));
    const stores = {app_store:"Apple App Store", xiaomi:"小米应用商店"};
    const safeURL = value => {
        try {
            const u = new URL(value);
            return /^(http|https):$/.test(u.protocol) && !u.username && !u.password && !value.includes("\\") ? u.href : null;
        } catch { return null; }
    };
    const versionLabel = value => "v" + String(value).trim().replace(/^v/i, "");
    const hasDisclosureDay = r => r.disclosed !== false && (r.kind !== "news" || r.disclosed === true);
    const dateLabel = r => hasDisclosureDay(r) ? "披露日" : "收录日";
    const disclosedDay = r => hasDisclosureDay(r) ? r.day : "";
    const collectedDay = r => r.collected || (hasDisclosureDay(r) ? "" : r.day);
    const statedScope = r => r.audience || r.condition || "未明确";
    const restrictedStage = r => r.clue || ["预告待核实","试点或灰度","范围受限"].includes(r.stage);
    function origin(row) {
        if (row.kind === "app") {
            const label = row.provenance === "xiaomi" ? "小米应用商店版本说明" : "App Store 版本说明";
            return restrictedStage(row) ? label + " · " + row.stage : label;
        }
        const field = {title:"AIHOT 标题", summary:"AIHOT 摘要"}[row.provenance] || "公开动态";
        return field + (row.verified ? " · 已核验原文片段" : " · 线索待核对");
    }
    function storeQuery(value) {
        return value === "xiaomi" || value === "app_store";
    }
    function versionPath(row) {
        if (!row.app_key || !storeQuery(row.provenance) || !/^v?\d+(?:\.\d+){0,6}$/i.test(row.version || "")) return "";
        const query = new URLSearchParams({tab:"versions", appKey:row.app_key, store:row.provenance, version:row.version});
        return "/broker-terminal.html?" + query;
    }
    function evidencePath(row) {
        const path = row.kind === "app" ? versionPath(row) :
            row.kind === "news" && row.id ? "/broker-research.html?" + new URLSearchParams({
                workspace:"practices", scene:row.scene, source:"news", brokers:row.broker, selected:row.id
            }) : "";
        if (!path || !root) return path;
        return /^https?:$/.test(root.location.protocol) ? safeURL(new URL(path, root.location.origin).href) : "";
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
        const products = new Map((data.products || []).map(item => [item.app_key, item]));
        return data.records.filter(row => !data.sources || data.sources[row.kind] === "ok").map(row => {
            const storeId = products.get(row.app_key)?.stores[row.provenance] || "";
            const search = normalize([names.get(row.scene), stepByScene.get(row.scene)?.name, row.broker,
                row.app_name, row.app_key, storeId, row.version, row.source, row.title, row.quote, row.rule ? "规则" : "",
                row.effective, row.condition, row.audience, row.stage, row.action, ...row.mentions].join(" "));
            return {...row, search, storeId};
        }).sort((a, b) => b.day.localeCompare(a.day));
    }
    function filter(rows, query, kind) {
        const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
        return rows.filter(row => (!kind || row.kind === kind || (storeQuery(kind) && row.kind === "app" && row.provenance === kind)) && terms.every(term => row.search.includes(term)));
    }
    // asOf 是服务端给出的北京时间日期。只做日历运算，不使用浏览器的本地时区。
    const offsetDay = (day, n) => new Date(Date.parse(day + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
    function within(rows, day, days) {
        if (!days) return rows;
        const first = offsetDay(day, 1 - days);
        return rows.filter(r => r.day >= first && r.day <= day);
    }
    function periods(data, days, source = "") {
        if (![7, 30, 90, 365].includes(days)) throw new RangeError("请选择两期的天数");
        const end = data.asOf;
        const start = offsetDay(end, 1 - days);
        const priorEnd = offsetDay(end, -days);
        const priorStart = offsetDay(end, 1 - 2 * days);
        const key = storeQuery(source) ? "app" : source;
        let warning = "";
        if (data.since && data.since > priorStart) warning = "可读日期不足两期";
        else if (key ? data.sources[key] !== "ok" : Object.values(data.sources).includes("unavailable"))
            warning = "所选来源暂不完整";
        return {start, end, priorStart, priorEnd, warning};
    }
    const periodLabels = {current:"本期", prior:"上期", undated:"仅收录日"};
    const stateLabels = {current:"仅本期有", prior:"仅上期有", same:"两期同文", changed:"材料有别", partial:"暂缓比较"};
    function periodName(row, span) {
        if (row.reference || !row.day || row.day < span.priorStart || row.day > span.end) return "";
        if (!hasDisclosureDay(row)) return "undated";
        return row.day >= span.start ? "current" : "prior";
    }
    function splitPeriods(rows, span) {
        const parts = {current:[], prior:[], undated:[]};
        for (const row of rows) {
            const key = periodName(row, span);
            if (key) parts[key].push(row);
        }
        return parts;
    }
    // 跨期核对原句与披露口径。忽略转载次数和版本号，保留产品、阶段和适用条件。
    function periodSignature(r) {
        return JSON.stringify([
            r.broker, r.scene, r.kind, r.kind === "app" ? r.app_key : [r.report || r.source, r.provenance, r.title],
            r.quote, r.stage, !!r.rule, r.action, r.condition, r.effective, r.audience
        ]);
    }
    function periodMatches(rows, span) {
        const {current, prior} = splitPeriods(rows, span);
        const now = new Set(current.map(periodSignature)), before = new Set(prior.map(periodSignature));
        const matches = new Map();
        for (const [items, other, key] of [[current,before,"current"],[prior,now,"prior"]]) {
            for (const r of items) {
                matches.set(r, span.warning ? "partial" : other.has(periodSignature(r)) ? "same" : key);
            }
        }
        return matches;
    }
    function periodCell(items, span) {
        const {current, prior} = splitPeriods(items, span);
        const now = editions(current).length, before = editions(prior).length;
        const cell = {current, prior, now, before, state:""};
        if (!now && !before) return cell;
        if (span.warning) cell.state = "partial";
        else if (!before || !now) cell.state = now ? "current" : "prior";
        else cell.state = [...periodMatches(items, span).values()].every(v => v === "same") ? "same" : "changed";
        return cell;
    }
    function editions(rows) {
        const groups = new Map();
        for (const row of rows) {
            const id = JSON.stringify([periodSignature(row), hasDisclosureDay(row),
                row.kind === "news" && !row.report ? row.id : null]);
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
            const strength = rows => rows.some(r => r.kind === "app" && !restrictedStage(r) && hasDisclosureDay(r)) ? "app" :
                rows.length && rows.every(r => r.disclosed === false) ? "undated" :
                rows.some(r => r.rule) ? "rule" :
                rows.some(r => r.stage === "进展待核实") ? "news" :
                rows.some(r => r.stage === "试点或灰度") ? "pilot" :
                rows.some(r => r.stage === "范围受限") ? "limited" : rows.length ? "plan" : "";
            const states = cells.map(strength);
            return {name, cells, states, different: new Set(states).size > 1};
        });
    }
    function periodMatrix(scene, groups, picked, span) {
        return [null, ...scene.checks].map(name => {
            const cells = picked.map(org => {
                const items = groups.get(org) || [];
                return periodCell(name ? items.filter(r => r.mentions.includes(name)) : items, span);
            });
            const states = cells.map(c => c.state);
            return {name:name || "整个场景", cells, states,
                different: states.some(state => ["current", "prior", "changed"].includes(state))};
        });
    }
    function csvTable(table) {
        const protect = value => {
            const s = String(value ?? "");
            const prefix = /^[\s\uFEFF]*[=+\-@＝＋－＠]/.test(s) || /^[\t\r\n]/.test(s) ? "'" : "";
            return '"' + prefix + s.replaceAll('"', '""') + '"';
        };
        return "\uFEFF" + table.map(line => line.map(protect).join(",")).join("\r\n");
    }
    function csv(scene, rows, span = null, changesOnly = false) {
        const table = [["业务场景", "材料类别", "机构", "APP 名称", "版本", "日期", "日期口径", "来源", "标题", "披露阶段",
                        "证据来源", "动作", "生效日表述（待核实）", "适用条件",
                        "证据提及", "证据", "借鉴问题", "公开链接或资讯编号"]];
        if (span) table[0].push("所属期间", "本期起", "本期止", "上期起", "上期止", "机构在本场景的材料对照", "原句与披露口径对照");
        table[0].push("APP 标识", "商店标识", "披露日", "首次收录", "适用范围", "回查入口");
        const states = new Map();
        const matches = span && periodMatches(rows, span);
        if (span) {
            rows = rows.filter(r => r.scene === scene.key && matches.has(r));
            if (changesOnly) rows = rows.filter(r => matches.get(r) !== "same");
            for (const [org, items] of group(rows)) states.set(org, stateLabels[periodCell(items, span).state]);
        }
        for (const r of rows) {
            table.push([scene.name, r.reference ? "其他业务借鉴" : r.rule ? "两融规则" : "两融披露", r.broker, r.app_name, r.version, r.day, dateLabel(r),
                        r.source, r.title, r.stage, origin(r), r.action, r.effective, r.condition, r.mentions.join("、"), r.quote, r.reference,
                        safeURL(r.url) || (r.id ? "资讯 " + r.id : "")]);
            if (span) table[table.length-1].push(periodLabels[periodName(r, span)], span.start, span.end,
                span.priorStart, span.priorEnd, states.get(r.broker), stateLabels[matches.get(r)]);
            table[table.length-1].push(r.app_key, r.storeId, disclosedDay(r), collectedDay(r), r.audience, evidencePath(r));
        }
        return csvTable(table);
    }

    const auditLabels = {
        version:"版本原句", verified:"已核原句", lead:"仅线索", undated:"仅收录日",
        empty:"无证据", outside:"目录未覆盖", conflict:"产品冲突", failed:"来源故障"
    };
    function evidenceLevel(row) {
        if (!hasDisclosureDay(row)) return "undated";
        if (restrictedStage(row)) return "lead";
        return row.kind === "app" ? "version" : row.verified ? "verified" : "lead";
    }
    function auditRows(data, rows, picked, source = "", from = "", query = "") {
        const all = [], channels = [], buckets = new Map();
        const allowed = kind => data.sources[kind] === "ok" &&
            (!source || (storeQuery(source) ? "app" : source) === kind);
        const products = new Map();
        if (allowed("app")) {
            for (const product of data.products || []) {
                if (picked.includes(product.broker)) products.set(product.app_key, product);
            }
        }
        function key(item, step) {
            return JSON.stringify([item.broker, step.key, item.kind,
                item.kind === "app" ? [item.app_key, item.provenance] : null]);
        }
        for (const r of rows) {
            const step = stepByScene.get(r.scene);
            if (!step || r.reference || !allowed(r.kind) || !picked.includes(r.broker) ||
                (storeQuery(source) && r.provenance !== source) || r.day < from || r.day > data.asOf) continue;
            // 离线档案可能只提供有原句的产品。
            if (r.kind === "app" && !data.products) {
                if (!products.has(r.app_key)) products.set(r.app_key, {
                    broker:r.broker, app_key:r.app_key, app_name:r.app_name, stores:{}
                });
                products.get(r.app_key).stores[r.provenance] = r.storeId;
            }
            const id = key(r, step);
            if (!buckets.has(id)) buckets.set(id, []);
            buckets.get(id).push(r);
        }
        for (const broker of picked) {
            for (const [kind, label] of [["news","公开动态"],["app","APP 更新"]]) {
                if ((!source || (storeQuery(source) ? "app" : source) === kind) && data.sources[kind] === "unavailable")
                    channels.push({broker, kind, source:label, level:"failed"});
            }
            if (allowed("news")) channels.push({broker, kind:"news", source:"公开动态"});
            if (!allowed("app")) continue;
            const releases = [];
            for (const app of products.values()) {
                if (broker !== app.broker) continue;
                for (const [store, storeId] of Object.entries(app.stores)) {
                    if (!storeQuery(store) || (storeQuery(source) && source !== store)) continue;
                    releases.push({broker, kind:"app", app_name:app.app_name, app_key:app.app_key,
                        provenance:store, storeId, source:stores[store]});
                }
            }
            if (releases.length) channels.push(...releases);
            else channels.push({broker, kind:"app", source:stores[source] || "APP 更新", level:"outside"});
        }
        // 冲突材料不得归入任何业务或参与跨期比较，只展示目录中的产品和商店。
        const issues = new Map();
        for (const issue of data.conflicts || []) {
            const app = products.get(issue.app_key);
            if (!app || issue.day < from || issue.day > data.asOf || (storeQuery(source) && issue.provenance !== source)) continue;
            const label = stores[issue.provenance];
            const storeId = app.stores[issue.provenance];
            if (!storeId || !label) continue;
            const text = normalize([app.broker, app.app_name, app.app_key, label, storeId].join(" "));
            if (!normalize(query).trim().split(/\s+/).every(term => text.includes(term))) continue;
            const id = JSON.stringify([issue.app_key, issue.provenance]);
            if (!issues.has(id)) issues.set(id, {broker:app.broker, app_name:app.app_name, app_key:app.app_key,
                source:label, storeId, level:"conflict", items:[], dates:new Set(), lastDay:issue.day});
            const unit = issues.get(id);
            unit.dates.add(issue.day);
            if (issue.day > unit.lastDay) unit.lastDay = issue.day;
        }
        all.push(...issues.values());
        for (const step of steps) {
            for (const channel of channels) {
                const items = buckets.get(key(channel, step)) || [];
                // 同一目录项内的预告、未核实线索和无披露日记录不可借用另一版本的证明。
                if (!items.length) all.push({...channel, step, level:channel.level || "empty", items});
                for (const level of ["version","verified","lead","undated"]) {
                    const batch = items.filter(r => evidenceLevel(r) === level);
                    if (batch.length) all.push({...channel, step, level, first:batch[0], items:batch});
                }
            }
        }
        return all;
    }
    // A broker's Apple announcement cannot establish a later pilot on Android.
    // A provider without a usable name cannot establish continuity either.
    function trailChannel(r) {
        if (r.kind === "news" && r.source?.trim()) return ["news", r.source];
        if (r.kind === "app" && r.app_key && storeQuery(r.provenance))
            return ["app", r.app_key, r.provenance, r.storeId || ""];
        return null;
    }
    const trailLabels = {changed:"表述有变", repeated:"多日同文", single:"单日披露", undated:"仅收录日"};
    const trailOrder = Object.keys(trailLabels);
    const trailDate = r => {
        const day = disclosedDay(r);
        return day && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
            new Date(day).toISOString().startsWith(day) ? day : "";
    };
    function trailText(r) {
        return JSON.stringify([r.quote, r.stage, r.action, r.condition, r.effective, r.audience, !!r.rule,
            r.kind === "news" ? r.provenance : "", !!r.clue]);
    }

    // Compare sets, never infer an order among posts released on the same day.
    // An item with several operations is visible on each affected path.
    function trails(rows, picked, from, to) {
        const groups = new Map();
        for (const r of rows) {
            const step = stepByScene.get(r.scene), channel = trailChannel(r);
            if (!step || r.reference || !picked.includes(r.broker) || !channel || !r.quote ||
                !r.day || r.day < from || r.day > to ||
                hasDisclosureDay(r) && !trailDate(r)) continue;
            const operations = distinct(r.mentions.filter(Boolean));
            if (!operations.length) operations.push("");
            for (const operation of operations) {
                const key = JSON.stringify([r.broker, r.scene, channel, operation, !!r.rule]);
                if (!groups.has(key)) groups.set(key, {broker:r.broker, scene:r.scene,
                    step, operation, timeline:new Map(), undated:[]});
                const group = groups.get(key);
                if (!hasDisclosureDay(r)) {
                    group.undated.push(r);
                    continue;
                }
                if (!group.timeline.has(r.day)) group.timeline.set(r.day, []);
                group.timeline.get(r.day).push(r);
            }
        }
        for (const g of groups.values()) {
            let before;
            g.changes = 0;
            g.days = Array.from(g.timeline.keys()).sort().map(day => {
                const batch = g.timeline.get(day);
                const texts = new Set(batch.map(trailText));
                const changed = !!before && (texts.size !== before.size || [...texts].some(t=>!before.has(t)));
                const label = !before ? "首个披露日" : changed ? "表述有变" : "与前次相同";
                if (changed) g.changes++;
                before = texts;
                return {day, batch, label};
            });
            g.level = !g.days.length ? "undated" : g.days.length === 1 ? "single" : g.changes ? "changed" : "repeated";
            g.items = [...g.days.flatMap(day=>day.batch), ...g.undated];
        }
        return [...groups.values()].sort((a,b)=>trailOrder.indexOf(a.level)-trailOrder.indexOf(b.level) ||
            (b.days.at(-1)?.day || "").localeCompare(a.days.at(-1)?.day || "") ||
            picked.indexOf(a.broker)-picked.indexOf(b.broker) || steps.indexOf(a.step)-steps.indexOf(b.step));
    }

    function trailCSV(units, from, to, scenes) {
        const names = new Map(scenes.map(s=>[s.key, s.name]));
        const output = [["轨迹序号","机构","环节","场景","细分操作","起日","止日","核查结果","不同披露日","表述变化次数",
            "披露日序号","对照前次","披露日","收录日","来源","APP 名称","APP 标识","商店标识","版本","披露阶段","材料性质",
            "证据类型","适用范围","适用条件","生效日表述","标题","原句或线索","回查入口","商店原页"]];
        units.forEach((unit, i)=>{
            const entries = [...unit.days, {batch:unit.undated,label:"无披露日，未比较"}];
            entries.forEach(({batch,label,day}, n)=>{
                for (const r of batch) output.push([i+1,unit.broker,unit.step.name,names.get(r.scene),unit.operation || "未细分",
                    from,to,trailLabels[unit.level],unit.days.length,unit.changes,day ? n+1 : "",label,day,collectedDay(r),
                    r.source,r.app_name,r.app_key,r.storeId,r.version,r.stage,r.rule ? "两融规则" : "两融披露",
                    origin(r),statedScope(r),r.condition,r.effective,r.title,r.quote,evidencePath(r) || "入口待核实",
                    r.kind === "app" ? safeURL(r.url) : ""]);
            });
        });
        return csvTable(output);
    }

    function meetingRows(rows, picked, span, changesOnly = true) {
        const items = rows.filter(r => stepByScene.has(r.scene) && picked.includes(r.broker));
        const matches = periodMatches(items, span);
        const agenda = new Map(), context = new Map();
        for (const row of items) {
            if (!matches.has(row)) continue;
            const step = stepByScene.get(row.scene);
            const operation = row.mentions.join("、");
            const id = JSON.stringify([step.key, row.broker, row.scene, operation]);
            // 对照结果使用完整议题核对阶段，隐藏两期同文不能抹去持续的限制。
            if (!context.has(id)) context.set(id, []);
            context.get(id).push(row);
            if (changesOnly && matches.get(row) === "same") continue;
            if (!agenda.has(id)) agenda.set(id, {step, broker:row.broker, operation, items:[]});
            agenda.get(id).items.push(row);
        }
        for (const [id, item] of agenda) {
            const cell = periodCell(item.items, span);
            const all = context.get(id);
            const channels = all.map(trailChannel);
            const {prior, current} = splitPeriods(all, span);
            const transition = cell.state === "changed" && item.operation && channels.every(Boolean) &&
                distinct(channels.map(c=>JSON.stringify(c))).length === 1 &&
                prior.every(r => r.stage === "预告待核实") && current.every(r => r.stage === "试点或灰度");
            item.label = transition ? "预告 → 试点或灰度" : stateLabels[cell.state];
            item.parts = cell;
            item.question = span.warning ? "来源或日期不全，补齐材料后两期披露是否仍有差异？" :
                all.some(r => r.stage === "范围受限") ? "范围限制适用哪些版本，后续是否有调整？" :
                item.items.some(restrictedStage) ? "预告或试点涉及哪些客户和版本，是否已有后续公告？" :
                item.items.some(r => r.rule) ? "适用条件与生效日期能否从正式公告中核实？" :
                item.step.question;
        }
        return [...agenda.values()].sort((a,b) => steps.indexOf(a.step) - steps.indexOf(b.step) ||
            picked.indexOf(a.broker) - picked.indexOf(b.broker));
    }
    const reviewCount = units => units.reduce((sum, unit) => sum + Math.max(1, unit.items.length), 0);
    function reviewCSV(units, span, from, asOf) {
        const includeConflict = units.some(u => u.level === "conflict");
        const table = [[span ? "周会议题" : "核查项", "业务环节", "机构", "对照结果", "提及做法", "待核实问题",
            "本期起", "本期止", "上期起", "上期止", "所属期间", "APP 名称", "APP 标识", "商店标识", "来源", "版本",
            "披露日", "收录日", "披露阶段", "证据类型", "适用范围", "适用条件", "生效日表述", "标题", "证据", "回查入口", "商店原页"]];
        if (includeConflict) table[0].push("最近冲突材料日期", "冲突天数", "标识口径");
        units.forEach((unit, index) => {
            for (const row of unit.items.length ? unit.items : [null]) {
                table.push([index + 1, unit.step?.name || "目录核查", unit.broker, unit.label || auditLabels[unit.level],
                    unit.operation || row?.mentions.join("、"), unit.question, span?.start || from, asOf,
                    span?.priorStart, span?.priorEnd, span && row ? periodLabels[periodName(row, span)] : "",
                    row?.app_name || unit.app_name, row?.app_key || unit.app_key, row?.storeId || unit.storeId,
                    row?.source || unit.source, row?.version, row && disclosedDay(row), row && collectedDay(row),
                    row?.stage, row && origin(row), row && statedScope(row), row?.condition, row?.effective,
                    row?.title, row?.quote, row && (evidencePath(row) || "入口待核实"), row?.kind === "app" ? safeURL(row.url) : ""]);
                if (includeConflict) table.at(-1).push(unit.lastDay, unit.dates?.size,
                    unit.level === "conflict" ? "仅目录标识，冲突材料未归属" : "");
            }
        });
        return csvTable(table);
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

    function mount(host, {read, original, offline = false, openVersion, loadContracts}) {
        const params = new URLSearchParams(location.search);
        let data, records, controller, contractController;
        let sceneKey = params.get("scene") || "", picked = (params.get("brokers") || "").split(",").filter(Boolean);
        let manual = picked.length > 0;
        let references = params.get("scope") === "reference", differences = false, onlyPicked = false;
        let review = ["audit","meeting","trail"].includes(params.get("scope")) ? params.get("scope") : "";
        let stepKey = review && steps.some(s => s.key === params.get("step")) ? params.get("step") : "";
        const levels = review === "trail" ? trailLabels : review === "audit" ? auditLabels : {};
        let level = Object.hasOwn(levels, params.get("view")) ? params.get("view") : "";
        let page = review && /^\d{1,5}$/.test(params.get("page")) ? Math.max(1, Number(params.get("page"))) : 1;
        let comparing = params.get("scope") === "periods" || review === "meeting";
        let changesOnly = review === "meeting" ? params.get("view") !== "all" : comparing && params.get("view") === "changes";
        const toolbar = el(host, "form", "", "pc-toolbar");
        toolbar.setAttribute("role", "search");
        const search = el(toolbar, "input");
        search.type = "search";
        search.maxLength = 80;
        search.placeholder = "搜券商、APP 或操作，如 批量划转";
        search.setAttribute("aria-label", "检索所有业务场景");
        search.value = (params.get("q") || "").slice(0, 80);
        const period = select(toolbar, "时间范围", [["0","全部时间"],["365","近 365 天"],["90","近 90 天"],["30","近 30 天"],["7","近 7 天"]], params.get("days"));
        if (comparing && !Number(period.value)) period.value = "30";
        const source = select(toolbar, "披露来源", [["","全部来源"],["app","APP 版本说明"],["news","公开动态"]], params.get("source"));
        source.hidden = offline;
        const clear = button(toolbar, "重置", () => {
            search.value = source.value = sceneKey = "";
            picked = [];
            manual = differences = onlyPicked = references = comparing = changesOnly = false;
            review = stepKey = level = "";
            page = 1;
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
            if (review) {
                url.set("scope", review);
                if (stepKey) url.set("step", stepKey);
                if (review === "meeting" && !changesOnly) url.set("view", "all");
                if ((review === "audit" || review === "trail") && level) url.set("view", level);
                if (page > 1) url.set("page", page);
            } else if (comparing) {
                url.set("scope", "periods");
                if (changesOnly) url.set("view", "changes");
            }
            if (references) url.set("scope", "reference");
            else if (picked.length) url.set("brokers", picked.join(","));
            history.replaceState(null, "", "?" + url);
        }
        async function load() {
            contractController?.abort();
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
                const android = status.app === "ok" && (records.some(r => r.kind === "app" && r.provenance === "xiaomi")
                    || data.products?.some(p => p.stores.xiaomi));
                const requested = source.value || params.get("source");
                const choices = [["","全部来源"]];
                if (status.app === "ok") choices.push(["app","APP 版本说明"]);
                if (android || (status.app === "ok" && storeQuery(requested)))
                    choices.push(["app_store","仅苹果商店"],["xiaomi","仅小米商店"]);
                if (status.news === "ok") choices.push(["news","公开动态"]);
                // 已选来源发生读取故障时保留选择，避免静默换成另一来源。
                if (status.app === "unavailable" && (requested === "app" || storeQuery(requested)))
                    choices.push([requested, (stores[requested] || "APP 更新") + "暂不可用"]);
                if (status.news === "unavailable" && requested === "news") choices.push(["news","公开动态暂不可用"]);
                source.replaceChildren(...choices.map(([v,label])=>new Option(label,v)));
                source.hidden = choices.length < 3 && !Object.values(status).includes("unavailable");
                source.value = (!source.hidden && choices.some(([v])=>v === requested)) ? requested : "";
                state.textContent = messages.join(" · ");
                if (Object.values(status).includes("unavailable")) {
                    button(state, "重新读取", load, "pc-text");
                }
                body.hidden = false;
                refresh();
                const id = params.get("selected");
                if (id && !review && !references && !comparing) {
                    const items = records.filter(r => r.kind === "news" && !r.reference && r.id === id &&
                        r.scene === sceneKey && picked.includes(r.broker));
                    if (items.length) evidence(items, "公开动态 · " + items[0].broker, search);
                    else el(state, "span", "对应动态目前无法回查，仍待核实。");
                }
            } catch {
                if (current.signal.aborted) return;
                state.textContent = "暂时无法读取对读材料。";
                button(state, "重试", load, "pc-text");
            }
        }
        function modes(box, hasRefs = false) {
            const switcher = el(box, "div", "", "pc-switch");
            const options = [["direct","两融披露"],["periods","两期对读"],["audit","证据核查"],["trail","披露轨迹"],["meeting","周会清单"]];
            if (hasRefs) options.push(["reference","其他业务借鉴"]);
            for (const [value, label] of options) {
                const b = button(switcher, label, () => {
                    if (b.getAttribute("aria-pressed") === "true") return;
                    const next = ["audit","meeting","trail"].includes(value) ? value : "";
                    if (!manual && !next && !review && comparing !== (value === "periods")) picked = [];
                    if (review && !next && stepKey) sceneKey = stepKey;
                    comparing = value === "periods" || value === "meeting";
                    references = value === "reference";
                    if (comparing && !Number(period.value)) period.value = "30";
                    review = next;
                    changesOnly = value === "meeting";
                    level = "";
                    page = 1;
                    if (!review) stepKey = "";
                    refresh();
                    panel.querySelector('.pc-switch [aria-pressed="true"]')?.focus({preventScroll:true});
                });
                pressed(b, value === (review || (comparing ? "periods" : references ? "reference" : "direct")));
            }
        }
        function showPeriods(box, span, undated, scope) {
            const dates = el(box, "div", "", "pc-periods");
            for (const [label, from, to] of [["本期",span.start,span.end],["上期",span.priorStart,span.priorEnd]]) {
                const part = el(dates, "p");
                el(part, "strong", label);
                el(part, "span", from + " 至 " + to);
            }
            if (span.warning) el(box, "p", span.warning + "，暂缓比较。可核对已读取的材料。", "pc-warning");
            if (undated.length) {
                const open = button(box, scope + "另有 " + editions(undated).length + " 条仅有收录日，未计入两期",
                    () => evidence(undated, scope + " · 仅收录日", open), "pc-text pc-undated");
            }
        }
        function refresh(filterChanged = false) {
            contractController?.abort();
            if (!data) return;
            const days = Number(period.value);
            const span = comparing ? periods(data, days, source.value) : null;
            for (const option of period.options) {
                option.disabled = review === "meeting" && option.value === "0";
                if (option.value !== "0") option.text = (span ? "每期 " : "近 ") + option.value + " 天";
            }
            const visible = filter(within(records, data.asOf, span ? days * 2 : days), search.value, source.value);
            side.replaceChildren();
            panel.replaceChildren();
            if (review) {
                body.classList.remove("pc-empty");
                if (!data.scenes.some(s => s.key === sceneKey)) sceneKey = steps[0].key;
                drawReview(visible, span, days);
                return;
            }
            const options = data.scenes.map(s => {
                const rows = visible.filter(r => r.scene === s.key && (!span || (!r.reference && hasDisclosureDay(r))));
                return {scene:s, rows, count:byBroker(rows.filter(r => !r.reference)).length};
            });
            let option = options.find(o => o.scene.key === sceneKey);
            if (!option || (!manual && ((!option.rows.length && search.value.trim()) ||
                    (filterChanged && (references ? !option.rows.length : !option.count))))) {
                option = options.find(o => o.count) || options.find(o => o.rows.length) || option || options[0];
            }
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
                manual = differences = onlyPicked = changesOnly = false;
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
            const single = span ? visible.filter(r => r.scene === scene.key && r.day >= span.start) : rows;
            const refs = single.filter(row => row.reference);
            if (!refs.length) references = false;
            else if (!span && !direct.length && (!data.brokers?.length || (filterChanged && !manual))) references = true;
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
            modes(box, !!refs.length);
            if (references) {
                el(box, "p", "其他业务的做法，仅供研究，不计入两融披露。", "pc-warning");
                button(actions, "导出借鉴", () => download(scene.name + "-借鉴-" + data.asOf, csv(scene, refs)));
                list(scene, refs, true);
                return;
            }
            if (span) {
                const undated = visible.filter(r => r.scene === scene.key && periodName(r, span) === "undated");
                showPeriods(box, span, undated, "本场景");
            }
            const pick = el(box, "div", "", "pc-pick");
            const tableArea = el(box, "div", "", "pc-table-area");
            const history = el(panel, "section", "", "pc-history card");
            const exportButton = button(actions, span ? "导出两期" : "导出对读", () => {
                const chosen = direct.filter(row => picked.includes(row.broker));
                const suffix = span ? "-两期-" + span.priorStart + "-" : "-对读-";
                download(scene.name + suffix + data.asOf, csv(scene, chosen, span, changesOnly));
            });
            exportButton.title = "导出所选机构在本场景中的全部匹配证据";
            const picker = button(actions, "调整机构", () => dialog(scene, available, draw, picker), "primary");
            picker.disabled = !available.size;
            function addContractCheck() {
                const view = el(box, "section", "", "pc-contract-check");
                view.setAttribute("aria-label", "同名机构合同原文");
                view.id = "pc-contract-check";
                view.hidden = true;
                tableArea.before(view);
                const toggle = button(pick, "核对合同", async () => {
                    contractController?.abort();
                    view.replaceChildren();
                    view.hidden = !view.hidden;
                    toggle.setAttribute("aria-expanded", String(!view.hidden));
                    toggle.textContent = view.hidden ? "核对合同" : "收起合同";
                    if (view.hidden) return;
                    const {signal} = contractController = new AbortController();
                    const firms = [...picked];
                    const active = () => !signal.aborted && view.isConnected;
                    view.textContent = "正在加载合同核对…";
                    try {
                        const tool = await loadContracts();
                        if (!active()) return;
                        view.replaceChildren();
                        tool.mount(view, {
                            el, button, link, select, scene, picked:firms,
                            search:tool.search, read:tool.read, signal, download, encode:csvTable
                        });
                    } catch (_) {
                        if (active()) view.textContent = "组件加载失败，请收起后再试。";
                    }
                });
                toggle.setAttribute("aria-controls", view.id);
                toggle.setAttribute("aria-expanded", "false");
            }
            function draw() {
                contractController?.abort();
                box.querySelector(".pc-contract-check")?.remove();
                save();
                pick.replaceChildren();
                tableArea.replaceChildren();
                history.replaceChildren();
                const selected = direct.filter(row => picked.includes(row.broker));
                el(pick, "strong", "已选 " + picked.length + " / " + available.size + " 家");
                exportButton.disabled = !selected.length;
                const empty = picked.length && picked.every(org => missing(org) === "APP 目录未覆盖")
                    ? "APP 目录未覆盖" : missing();
                if (!span) el(pick, "span", selected.length ? "共 " + editions(selected).length + " 条证据" : empty);
                history.hidden = !picked.length || (span && !selected.length);
                if (!picked.length) {
                    el(tableArea, "p", "可调整机构或筛选范围。未发现披露不代表不支持。", "pc-note");
                    return;
                }
                const toggle = el(pick, "label");
                const check = el(toggle, "input");
                check.type = "checkbox";
                check.disabled = span ? !!span.warning || !selected.length : picked.length < 2;
                check.checked = !check.disabled && (span ? changesOnly : differences);
                toggle.append(span ? "只看两期差异" : "只看差异");
                check.onchange = () => {
                    if (span) changesOnly = check.checked;
                    else differences = check.checked;
                    draw();
                    pick.querySelector("input").focus({preventScroll:true});
                };
                if (span) {
                    const matches = periodMatches(selected, span);
                    const include = row => !check.checked || matches.get(row) !== "same";
                    const shown = selected.filter(include);
                    const parts = splitPeriods(shown, span);
                    const columns = new Map(picked.map(org => [org, available.get(org).filter(include)]));
                    const rows = periodMatrix(scene, columns, picked, span);
                    history.hidden = exportButton.disabled = !shown.length;
                    exportButton.title = check.checked ? "只导出两期未匹配的材料" : "导出所选机构在本场景的两期材料";
                    const show = (items, title, trigger) => {
                        pairedEvidence(history, scene, items, matches, title, trigger, () => show(parts));
                    };
                    table(scene, available, tableArea, rows, check.checked, show);
                    if (shown.length) show(parts);
                    return;
                }
                if (loadContracts && !offline) addContractCheck();
                table(scene, available, tableArea, matrix(scene, available, picked), check.checked);
                const subset = onlyPicked ? direct.filter(r => picked.includes(r.broker)) : direct;
                list(scene, subset, false, history, () => {
                    onlyPicked = !onlyPicked;
                    draw();
                    history.querySelector("input")?.focus({preventScroll:true});
                });
            }
            draw();
        }
        function drawReview(visible, span, days) {
            const direct = visible.filter(r => !r.reference && stepByScene.has(r.scene));
            const groups = group(direct);
            const available = new Map(groups);
            for (const broker of data.brokers || []) if (!available.has(broker)) available.set(broker, []);
            picked = distinct(picked.filter(b => available.has(b))).slice(0, 4);
            if (!picked.length) {
                picked = choose(groups, []);
                if (!picked.length && !span && data.sources.app === "ok")
                    picked = distinct((data.products || []).map(p => p.broker)).slice(0, 3);
            }
            const from = days ? offsetDay(data.asOf, 1 - days) : data.since || "";
            const historyView = review === "trail";
            const captionLabel = span ? "议题" : historyView ? "轨迹" : "核查";
            const all = historyView ? trails(direct, picked, from, data.asOf) :
                span ? meetingRows(direct, picked, span, changesOnly) :
                auditRows(data, direct, picked, source.value, from, search.value);
            const stepItems = all.filter(item => !stepKey || item.step?.key === stepKey);
            const units = stepItems.filter(item => !level || item.level === level);
            const size = 8, pages = Math.max(1, Math.ceil(units.length / size));
            page = Math.min(page, pages);
            save();
            function reset(focus) {
                page = 1;
                refresh();
                if (focus) host.querySelector(focus)?.focus({preventScroll:true});
            }
            const heading = el(side, "div");
            el(heading, "strong", "业务环节");
            el(heading, "span", span ? "议题数" : historyView ? "轨迹数" : "核查项");
            const options = [{key:"", name:"全部环节"}, ...steps].map(s => [s.key, s.name,
                all.filter(item => (!s.key || item.step?.key === s.key) && (!level || item.level === level)).length]);
            const quick = el(side, "label", "", "pc-quick");
            el(quick, "strong", "业务环节");
            const selector = select(quick, "选择业务环节", options.map(([key,name,n]) => [key,name + " · " + n + " 项"]), stepKey);
            function changeStep(key, focus) {
                stepKey = key;
                if (stepKey && level === "conflict") level = "";
                reset(focus);
            }
            selector.onchange = () => changeStep(selector.value, ".pc-quick select");
            const choices = el(side, "div", "", "pc-choice");
            for (const [key, name, count] of options) {
                const b = button(choices, name, () => changeStep(key, '.pc-choice [aria-pressed="true"]'));
                el(b, "span", String(count));
                pressed(b, key === stepKey);
            }
            const box = el(panel, "section", "", "card pc-comparison pc-review");
            const title = el(box, "div", "", "pc-heading");
            const caption = el(title, "div");
            el(caption, "h2", span ? "两融周会清单" : historyView ? "两融披露轨迹" : "七项业务证据核查");
            el(caption, "p", picked.join("、") || "选择机构后查看材料");
            const actions = el(title, "div", "", "pc-controls");
            const exportButton = button(actions, span ? "导出清单" : historyView ? "导出轨迹" : "导出核查", () => {
                if (historyView) return download("两融披露轨迹-"+data.asOf, trailCSV(units,from,data.asOf,data.scenes));
                download((span ? "两融周会清单-" : "两融证据核查-") + data.asOf, reviewCSV(units, span, from, data.asOf));
            });
            exportButton.disabled = !units.length;
            const picker = button(actions, "调整机构", () => dialog({name:"七项业务"}, available,
                () => reset(".pc-review .primary"), picker), "primary");
            picker.disabled = !available.size;
            modes(box);
            if (span) {
                const extra = direct.filter(r => picked.includes(r.broker) && periodName(r, span) === "undated" &&
                    (!stepKey || stepByScene.get(r.scene).key === stepKey));
                showPeriods(box, span, extra, "所选机构");
            } else {
                const date = from ? from + " 至 " + data.asOf : "截至 " + data.asOf;
                el(box, "p", date + (historyView ?
                    "。同一机构、来源和操作按披露日排列，APP 分产品与商店。同日多条仅预览一条，可核对全部。每项操作单列，导出含所有页。" :
                    "，按机构、产品和来源核查。无证据仅指当前筛选未见材料。"), "pc-note");
                if (historyView) el(box,"p","只比较当前筛选中的表述与适用条件。首个日期仅指所见材料，变化不代表功能上线或下线。","pc-note");
                const statuses = el(box, "div", "", "pc-levels");
                for (const [key, label] of Object.entries({"":"全部", ...(historyView ? trailLabels : auditLabels)})) {
                    const count = key ? stepItems.filter(item => item.level === key).length : stepItems.length;
                    if (key && !count && level !== key) continue;
                    const b = button(statuses, label + " " + count, () => { level = key; reset('.pc-levels [aria-pressed="true"]'); });
                    pressed(b, key === level);
                }
            }
            const meta = el(box, "div", "", "pc-pick pc-review-count");
            meta.tabIndex = -1;
            const lines = reviewCount(units);
            el(meta, "strong", units.length + " 项" + captionLabel + " · 导出 " + lines + " 行");
            if (span) {
                const toggle = el(meta, "label");
                const input = el(toggle, "input");
                input.type = "checkbox";
                input.disabled = !!span.warning;
                input.checked = changesOnly && !input.disabled;
                input.onchange = () => { changesOnly = input.checked; reset(".pc-review-count input"); };
                toggle.append("只看两期差异");
            }
            if (!units.length) {
                const empty = el(box, "div", "", "pc-blank");
                el(empty, "p", span && changesOnly && !span.warning ?
                    "未见两期差异。可取消勾选查看同文，或在证据核查中查看缺口。" :
                    "当前筛选没有匹配项。请检查机构、业务环节和来源。");
                return;
            }
            const list = el(box, "div", "", span || historyView ? "pc-briefs" : "pc-audit");
            const offset = (page - 1) * size;
            for (const item of units.slice(offset, offset + size)) {
                if (historyView) trailEntry(list, item);
                else if (span) briefEntry(list, item, span);
                else auditEntry(list, item);
            }
            if (pages > 1) {
                const nav = el(box, "div", "", "pc-review-pages");
                const go = n => {
                    page += n;
                    refresh();
                    const heading = panel.querySelector(".pc-review-count");
                    heading.focus({preventScroll:true});
                    heading.scrollIntoView({block:"start"});
                };
                button(nav, "上一页", () => go(-1)).disabled = page === 1;
                el(nav, "span", page + " / " + pages);
                button(nav, "下一页", () => go(1)).disabled = page === pages;
            }
            el(box, "p", historyView ? "仅有收录日的材料不计入轨迹日期。预告、试点、范围限制需回到原文核实。" :
                span ? "仅对照披露内容。预告、试点和商店说明均需核实适用范围。同文合并阅读，导出保留每份材料。" :
                "核查按来源分列，仅有收录日的材料不参加两期对读。产品冲突只列目录项，不归入业务。", "pc-note");
        }
        function trailEntry(list, item) {
            const card = el(list,"article","","pc-brief pc-trail");
            const head = el(card,"div","","pc-heading");
            const first = item.items[0];
            const scene = data.scenes.find(s=>s.key===item.scene)?.name || item.step.name;
            const caption = el(head,"h3",item.broker);
            el(caption,"span",scene + " · " + (item.operation || "未细分"));
            el(head,"span",trailLabels[item.level],"pc-level pc-level-" + item.level);
            el(card,"p",[first.app_name,first.source,first.storeId,first.rule && "两融规则",
                item.days.length+" 个披露日",item.changes+" 次表述变化"].filter(Boolean).join(" · "),"pc-note");
            function dayRow(host, entry) {
                const {day,batch,label} = entry;
                const line = el(host,"div","","pc-trail-day");
                el(line,"time",day);
                const content = el(line,"div");
                const r = batch[0];
                const versions = distinct(batch.map(r=>r.version).filter(Boolean));
                el(content,"strong",[label,versions.length && (versions.length===1 ? versionLabel(versions[0]) :
                    versions.length+" 个版本"),r.stage].filter(Boolean).join(" · "));
                el(content,"p",r.quote);
                if (r.audience || r.condition) el(content,"small","适用范围 · " + statedScope(r));
                const b = button(line,"核对当日 "+batch.length+" 条",()=>evidence(batch, item.broker+" · "+day,b),"pc-text");
            }
            if (item.days.length) dayRow(card,item.days[0]);
            if (item.days.length > 2) {
                const more = el(card,"details");
                el(more,"summary","中间 "+(item.days.length-2)+" 个披露日");
                more.ontoggle = () => {
                    if (!more.open || more.childElementCount>1) return;
                    for (const entry of item.days.slice(1,-1)) dayRow(more,entry);
                };
            }
            if (item.days.length > 1) dayRow(card,item.days.at(-1));
            if (item.undated.length) {
                const b = button(card,"仅有收录日 "+item.undated.length+" 条，未比较",
                    ()=>evidence(item.undated,item.broker + " · 仅有收录日",b),"pc-text");
            }
        }
        function auditEntry(list, item) {
            const row = el(list, "article", "", "pc-audit-row");
            const title = el(row, "div");
            const step = item.step?.name || "目录核查";
            el(title, "small", step);
            el(title, "h3", item.broker);
            const product = el(row, "div");
            el(product, "strong", item.app_name || item.source);
            if (item.app_name) el(product, "small", item.source + " · " + item.app_key);
            const content = el(row, "div");
            const r = item.first;
            if (r) {
                const details = [r.version && versionLabel(r.version), r.stage, dateLabel(r) + " " + r.day];
                if (disclosedDay(r) && collectedDay(r)) details.push("收录日 " + collectedDay(r));
                const line = el(content, "small", "", "pc-audit-date");
                for (const text of details.filter(Boolean)) el(line, "span", text);
                el(content, "p", r.quote);
            } else {
                const notes = {conflict:"目录商店标识 " + item.storeId + " · 最近冲突材料 " + item.lastDay +
                        "，共 " + item.dates?.size + " 天。", failed:"来源暂不可读，无法判断。",
                    outside:"当前目录未覆盖这家机构或商店。", empty:"当前筛选未见对应材料。"};
                el(content, "small", notes[item.level]);
            }
            const proof = el(row, "div", "", "pc-audit-status");
            el(proof, "span", auditLabels[item.level], "pc-level pc-level-" + item.level);
            if (r) {
                const b = button(proof, "核对 " + item.items.length + " 份", () => {
                    evidence(item.items, step + " · " + item.broker, b);
                }, "pc-text");
                b.setAttribute("aria-label", [item.broker, step, item.app_name, item.source, b.textContent].filter(Boolean).join(" · "));
            }
        }
        function briefEntry(list, item, span) {
            const row = el(list, "article", "", "pc-brief");
            const head = el(row, "div", "", "pc-heading");
            const title = item.step.name + " · " + item.broker;
            const h = el(head, "h3", title);
            if (item.operation) el(h, "span", item.operation);
            el(head, "strong", item.label, "pc-level pc-level-" + item.parts.state);
            const bands = el(row, "div", "", "pc-bands");
            for (const key of ["current","prior"]) {
                const band = el(bands, "div");
                const items = item.parts[key];
                if (!items.length) {
                    const caption = el(band, "small");
                    el(caption, "strong", periodLabels[key]);
                    caption.append(span.warning ? "材料待补" : "未见对应披露");
                    continue;
                }
                // 两类来源同时出现时各列最近一条，范围仅随该条材料展示。
                const sample = distinct(items.map(r => r.kind)).map(kind => items.find(r => r.kind === kind));
                for (const first of sample) {
                    const block = el(band, "div");
                    const caption = el(block, "small");
                    if (first === sample[0]) el(caption, "strong", periodLabels[key]);
                    caption.append([first.app_name || first.source, first.version && versionLabel(first.version),
                        first.stage, first.day].filter(Boolean).join(" · "));
                    el(block, "p", first.quote);
                    el(block, "small", "适用范围 · " + statedScope(first));
                }
                if (items.length > sample.length) el(band, "small", "另有 " + (items.length - sample.length) + " 份材料");
            }
            const foot = el(row, "footer");
            const question = el(foot, "p");
            el(question, "strong", "待核实");
            question.append(item.question);
            const proof = button(foot, "核对 " + item.items.length + " 份材料", () => evidence(item.items, title, proof, span));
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
        function table(scene, groups, area, rows, diffOnly, showPair = null) {
            const pager = el(area, "div", "", "pc-columns");
            const prev = button(pager, "‹ 上一列", () => turn(-1));
            const counter = el(pager, "span");
            const next = button(pager, "下一列 ›", () => turn(1));
            const wrap = el(area, "div", "", "pc-scroll");
            wrap.tabIndex = 0;
            wrap.setAttribute("role", "region");
            wrap.setAttribute("aria-label", scene.name + (showPair ? "两期对读表" : "对读表"));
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
            const labels = {app:"版本提及", rule:"规则待核实", news:"动态提及", pilot:"试点或灰度", limited:"范围受限", plan:"预告", undated:"仅收录日"};
            const displayed = rows.filter(r => diffOnly ? r.different : r.states.some(Boolean));
            if (!displayed.length) {
                const empty = showPair ? "本次筛选未见有披露日的材料" : "证据未提及细分操作";
                const td = el(row(cells, "操作细节"), "td", diffOnly ? "暂未发现披露差异" : empty);
                td.colSpan = picked.length;
            }
            for (const test of displayed) {
                const tr = row(cells, test.name);
                test.cells.forEach((items, i) => {
                    const td = el(tr, "td");
                    if (showPair) {
                        if (!items.state) {
                            const label = diffOnly && groups.get(picked[i]).length ? "无差异材料" : missing(picked[i]);
                            el(td, "span", label, "pc-absent");
                            return;
                        }
                        const title = picked[i] + " · " + test.name;
                        const counts = "本期 " + items.now + " · 上期 " + items.before;
                        const b = button(td, "", () => showPair(items, title, b), "pc-pair pc-pair-" + items.state);
                        el(b, "strong", stateLabels[items.state]);
                        el(b, "span", counts);
                        b.setAttribute("aria-label", [title,stateLabels[items.state],counts,"对读原句"].join("，"));
                        b.setAttribute("aria-controls", "pc-compared-evidence");
                        return;
                    }
                    const label = labels[test.states[i]];
                    if (!label) el(td, "span", missing(picked[i]), "pc-absent");
                    else {
                        const b = button(td, label, () => evidence(items, picked[i] + " · " + test.name, b),
                                         "pc-proof pc-" + test.states[i]);
                        b.setAttribute("aria-label", picked[i] + " · " + test.name + " · " + label + "，查看证据");
                    }
                });
            }
            if (!showPair) latestRow();
            function latestRow() {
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
            const scope = diffOnly ? "表格、原句与导出均已排除两期同文。" : "按披露日对照，同一 APP 的同文及同题同摘要的转载每期计一次。";
            el(area, "p", showPair ?
                scope + "点击格子核对两期原句，材料差异不能证明功能上线或下线。" :
                "按所选期间汇总，点击提及项可核对证据。未发现披露不代表不支持。", "pc-note");
        }
        function pairedEvidence(box, scene, parts, matches, title, trigger, reset) {
            box.replaceChildren();
            box.id = "pc-compared-evidence";
            const head = el(box, "div", "", "pc-heading");
            const heading = el(head, "h2", title || scene.name + " · 已选机构");
            heading.tabIndex = -1;
            if (trigger) {
                const nav = el(head, "div", "", "pc-controls");
                button(nav, "返回对读表", () => trigger.focus());
                button(nav, "查看全部已选", () => {
                    reset();
                    box.querySelector("h2").focus();
                });
            }
            const pair = el(box, "div", "", "pc-paired");
            for (const key of ["current", "prior"]) {
                const col = el(pair, "section");
                const items = editions(parts[key]);
                el(col, "h3", periodLabels[key] + " · " + items.length + " 条证据");
                if (items.length) pagedEntries(col, items, false, matches);
                else el(col, "p", "本次筛选未见对应材料", "pc-note");
            }
            if (trigger) {
                heading.focus({preventScroll:true});
                heading.scrollIntoView({block:"start"});
            }
        }
        window.addEventListener("resize", () => panel.querySelector(".pc-scroll")?.onscroll());
        function evidence(items, title, trigger, span = null) {
            const modal = el(host, "dialog", "", "pc-picker pc-evidence");
            modal.setAttribute("aria-label", title);
            const bar = el(modal, "div", "", "pc-heading");
            el(bar, "h2", title);
            button(bar, "关闭", () => modal.close());
            const details = el(modal, "div", "", "pc-detail-scroll");
            const verified = items.filter(r => r.verified).length;
            if (span) {
                const parts = splitPeriods(items, span);
                for (const key of ["current","prior"]) {
                    if (!parts[key].length) continue;
                    el(details, "h3", periodLabels[key] + " · " + parts[key].length + " 份材料", "pc-detail-period");
                    pagedEntries(details, editions(parts[key]), false);
                }
            } else pagedEntries(details, editions(items), false);
            modal.onclose = () => {
                modal.remove();
                if (review === "audit" && items.filter(r => r.verified).length !== verified) {
                    refresh();
                    panel.querySelector(".pc-review-count")?.focus({preventScroll:true});
                } else trigger.focus({preventScroll:true});
            };
            modal.showModal();
        }
        function record(container, batch, match) {
            const item = batch[0];
            const box = el(container, "article", "", "pc-entry");
            const info = el(box, "header");
            const time = el(info, "time", dateLabel(item) + " " + item.day);
            time.dateTime = item.day;
            el(info, "strong", item.broker);
            if (item.app_name) el(info, "span", item.app_name);
            el(info, "span", item.version ? versionLabel(item.version) : item.stage, "pc-stage");
            if (match) el(info, "span", stateLabels[match], "pc-stage pc-match");
            if (item.title && item.quote !== item.title) el(box, "h3", "AIHOT 标题 · " + item.title);
            entriesByNode.set(box, item);
            el(box, "p", caption(item), "pc-note pc-origin");
            el(box, "blockquote", item.quote);
            if (item.audience) el(box, "p", "适用范围 · " + item.audience);
            if (item.effective) el(box, "p", "生效日表述（待核实） · " + item.effective);
            if (item.condition) el(box, "p", "适用条件 · " + item.condition);
            el(box, "p", [item.app_key && "APP 标识 " + item.app_key, item.storeId && "商店标识 " + item.storeId,
                hasDisclosureDay(item) ? "收录日 " + (collectedDay(item) || "未提供") : "披露日未提供"].filter(Boolean).join(" · "), "pc-metadata");
            if (batch.length > 1) {
                const same = el(box, "details", "", "pc-repeats");
                const stores = distinct(batch.map(r=>r.source)).join("、");
                el(same, "summary", "另有 " + (batch.length - 1) + " 条同文记录 · " + stores);
                for (const r of batch.slice(1)) {
                    const entry = el(same, "p");
                    const label = [dateLabel(r) + " " + r.day, r.source, r.version && versionLabel(r.version),
                        r.storeId, disclosedDay(r) && collectedDay(r) && "收录日 " + collectedDay(r)].filter(Boolean).join(" · ");
                    if (r.kind === "news") {
                        entry.append(label + "　");
                        originalLink(entry, r);
                        continue;
                    }
                    if (offline && openVersion) button(entry, label, () => openVersion(r), "pc-text");
                    else if (offline) entry.textContent = label;
                    else if (versionPath(r)) link(entry, label + " ↗", versionPath(r));
                    else entry.textContent = label + " · 版本入口待核实";
                }
            }
            const actions = el(box, "footer");
            el(actions, "span", item.source);
            if (item.kind === "app") {
                const url = safeURL(item.url);
                if (url) link(actions, "商店原页 ↗", url);
                if (offline && openVersion) button(actions, "查看完整说明", () => openVersion(item), "pc-text");
                if (!offline) {
                    if (versionPath(item)) link(actions, "查看该版 ↗", versionPath(item));
                    else el(actions, "span", "版本入口待核实");
                    if (item.feature_key) {
                        const query = new URLSearchParams({tab:"evolution", appKey:item.app_key, days:"0", featureKey:item.feature_key});
                        link(actions, "功能演进 ↗", "/broker-terminal.html?" + query);
                    }
                }
            } else originalLink(actions, item);
        }
        function originalLink(actions, item) {
            if (urls.has(item.id)) {
                link(actions, "查看原文 ↗", urls.get(item.id));
            } else if (original) {
                const b = button(actions, "核对原文", async () => {
                    b.disabled = true;
                    try {
                        const detail = await original(item.id);
                        if (!b.isConnected) return;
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
            pagedEntries(box, items, borrowed);
        }
        function pagedEntries(box, items, borrowed, matches) {
            const container = el(box, "div", "", "pc-entries");
            let count = 0;
            const more = button(box, "查看更多", () => append(true), "pc-more");
            const prompts = new Set();
            function append(userAction) {
                const size = Math.min(items.length, count + 8);
                const start = count;
                for (; count < size; count++) {
                    const item = items[count][0];
                    if (borrowed && !prompts.has(item.reference)) {
                        el(container, "p", item.reference, "pc-idea");
                        prompts.add(item.reference);
                    }
                    record(container, items[count], matches?.get(item));
                }
                more.hidden = count >= items.length;
                if (userAction) {
                    const target = container.querySelectorAll("article")[start];
                    target.tabIndex = -1;
                    target.focus({preventScroll:true});
                }
            }
            append(false);
        }
        toolbar.onsubmit = e => { e.preventDefault(); refresh(); };
        function changeFilter() {
            if (!manual) picked = [];
            page = 1;
            refresh(true);
        }
        search.oninput = source.onchange = changeFilter;
        period.onchange = () => {
            if (!Number(period.value)) {
                comparing = false;
                if (review === "meeting") review = "audit";
            }
            changeFilter();
        };
        load();
    }
    const api = {origin, absence, mount, filter, prepare, choose, group, csv, safeURL, matrix, within, editions,
                 periods, periodCell, periodMatches, splitPeriods, periodMatrix, auditRows, meetingRows, reviewCSV, reviewCount, trails, trailCSV};
    if (typeof module === "object" && module.exports) module.exports = api;
    if (root) root.PracticeStudy = api;
})(typeof window === "undefined" ? null : window);
