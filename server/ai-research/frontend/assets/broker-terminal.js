/* 交易终端多视图。纯函数同时导出给 Node 测试；浏览器加载后自动挂载。 */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === "object" && module.exports) module.exports = api;
    if (root) root.BrokerTerminal = api;
    if (root && root.document) {
        if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", api.mount);
        else api.mount();
    }
})(typeof window !== "undefined" ? window : globalThis, function (root) {
    "use strict";

    const DAY_MS = 86400000;
    const STATE_LABEL = { covered: "已覆盖", absent: "未覆盖", unknown: "未披露" };
    const QUALITY_LABEL = { valid: "有说明 · 待核实", vague: "笼统说明", duplicate: "重复说明", undisclosed: "未披露" };
    const VALID_TABS = new Set(["matrix", "compare", "evolution", "versions", "watch", "archive"]);

    function listedVersions(app) {
        const store=app.latest_store;
        return (store==="xiaomi" || store==="tencent" ? app[store] : app.app_store) || 0;
    }
    function list(value) { return Array.isArray(value) ? value : []; }
    function text(value) { return value == null ? "" : String(value); }
    function escapeHtml(value) {
        return text(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
    }
    function normalizeApp(app) {
        const raw = app || {};
        const store = raw.store || raw.latest_store || (/(appgallery|huawei)/i.test(raw.url || "") ? "appgallery" : "app_store");
        return {
            ...raw,
            app_key: raw.app_key || raw.source_id || "",
            app_name: raw.app_name || raw.broker || raw.app_key || raw.source_id || "未命名 APP",
            broker: raw.broker || "",
            store,
            platform: raw.platform || (store === "app_store" ? "ios" : "android"),
        };
    }
    function appLabel(app) { return normalizeApp(app).app_name; }
    function pairSelectors(broker,app,entries,key,all) {
        const rows=entries.map(a=>({key:a.app_key||a.key,broker:a.broker||"—",name:a.app_name||a.name}));
        const brokers=[...new Set(rows.map(a=>a.broker))].sort((a,b)=>a.localeCompare(b,"zh-CN"));
        broker.replaceChildren(new Option("全部券商",""),...brokers.map(n=>new Option(n,n)));
        broker.value=rows.find(a=>a.key===key)?.broker||"";
        const fill=()=>{
            const options=rows.filter(a=>!broker.value||a.broker===broker.value);
            app.replaceChildren(...options.map(a=>new Option(a.name,a.key)));
            if(all||options.length!==1)app.prepend(new Option(all?"全部 APP":"请选择 APP","",true,true));
            if(broker.value && options.length===1)app.value=options[0].key;
        };
        broker.onchange=()=>{fill();app.dispatchEvent(new Event("change"));};
        fill();
        if(rows.some(a=>a.key===key))app.value=key;
        app.oninput=()=>{
            broker.value=rows.find(a=>a.key===app.value)?.broker||"";
            if(!app.value) fill();
        };
    }
    function cellState(cell) {
        const state = cell && cell.state;
        return state === "covered" || state === "absent" ? state : "unknown";
    }
    const KIND_LABEL = { status:"覆盖状态不同", disclosure:"证据表述不同", gap:"部分待核实或未披露",
        unknown:"均未披露", same:"覆盖状态相同" };
    function comparisonKind(cells) {
        const states = new Set(cells.map(cellState));
        if (states.has("covered") && states.has("absent")) return "status";
        if (states.has("unknown")) return states.size === 1 ? "unknown" : "gap";
        const quotes = cells.filter(c => cellState(c) === "covered")
            .map(c => text(c.evidence).replace(/\s+/g," ").trim()).filter(Boolean);
        return new Set(quotes).size > 1 ? "disclosure" : "same";
    }
    function originLabel(cell) {
        if (cellState(cell) === "unknown") return "";
        if (cell.evidence_source === "manual") return "人工核验";
        return cell.store ? storeLabel(cell.store) : "";
    }
    function coveredCount(featureKey, apps, cells) {
        return list(apps).reduce((count, app) => {
            const key = normalizeApp(app).app_key;
            return count + (cellState(cells && cells[featureKey] && cells[featureKey][key]) === "covered" ? 1 : 0);
        }, 0);
    }
    const knownStores = ["app_store","xiaomi","tencent"];
    function storeLabel(store) {
        if(store==="xiaomi") return "小米应用商店";
        if(store==="tencent") return "应用宝";
        return store === "app_store" ? "Apple App Store" : store === "appgallery" ? "华为应用市场" : text(store) || "商店待确认";
    }
    function safeUrl(value) {
        try {
            const url = new URL(text(value));
            return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
        } catch (e) { return ""; }
    }
    function dateValue(value) {
        if (!value) return null;
        const time = new Date(typeof value==="string" && /^\d{4}-\d\d-\d\dT/.test(value) && !/(Z|[+-]\d\d:\d\d)$/.test(value)?value+"Z":value).getTime();
        return Number.isFinite(time) ? time : null;
    }
    const shanghaiDate = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
    function formatDate(value) {
        const time = dateValue(value);
        if (time === null) return "日期待确认";
        return shanghaiDate.format(time);
    }
    function versionIdentity(item) {
        const row = item || {};
        if ((row.store || "app_store") === "app_store" && row.app_key && row.version)
            return ["app_store",row.app_key,row.version.trim()].join("|");
        // The ledger and timeline identify an Android release by the same record.
        // Equal display versions on the same date need not be the same build.
        return JSON.stringify([row.store || "app_store", row.app_key || "", row.id ?? null,
            row.version || "", row.version_code ?? null, row.url || "", row.published_at || ""]);
    }
    function calculateVersionStats(items, now) {
        const end = now instanceof Date ? now.getTime() : Number(now);
        const endTime = Number.isFinite(end) ? end : Date.now();
        const startTime = endTime - 365 * DAY_MS;
        const dates = list(items).map(item => dateValue(item && item.published_at))
            .filter(time => time !== null && time >= startTime && time <= endTime)
            .sort((a, b) => a - b);
        return {
            count: dates.length,
            averageDays: dates.length > 1 ? (dates[dates.length - 1] - dates[0]) / (dates.length - 1) / DAY_MS : null,
        };
    }
    function csvCell(value) {
        let out = text(value);
        if (/^[\t\r\n]|^[\s\x00-\x1f]*[=+\-@＝＋－＠]/.test(out)) out = "'" + out;
        return `"${out.replace(/"/g, '""')}"`;
    }
    function clueOrigin(row) {
        const label = ({body:"原文", title:"标题", summary:"摘要"})[row?.origin] || "";
        return row?.reviewed ? label + " · 模型复核" : label;
    }
    const hintIndexes = new WeakMap();
    function storeHint(data, feature, key) {
        const rows = data?.store_hints;
        if (!Array.isArray(rows)) return undefined;
        if (!hintIndexes.has(rows)) {
            const index = new Map();
            for (const row of rows) {
                if (!index.has(row.feature_key)) index.set(row.feature_key, new Map());
                index.get(row.feature_key).set(row.app_key, row);
            }
            hintIndexes.set(rows, index);
        }
        return hintIndexes.get(rows).get(feature)?.get(key);
    }
    function hasEvidence(data, featureKey, key) {
        const cell=data?.cells?.[featureKey]?.[key];
        return cellState(cell)!=="unknown" || !!cell?.wechat_count || !!storeHint(data,featureKey,key);
    }
    function evidenceCount(data, featureKey, keys) {
        return new Set(keys.filter(key=>hasEvidence(data,featureKey,key))).size;
    }
    // Rank only by the availability of material. A clue never counts as a confirmed feature.
    function rankProducts(data, apps, features) {
        const rated = apps.map(app => {
            const key = app.app_key;
            let margin = 0, total = 0, verified = 0, recent = 0;
            for (const f of features) {
                const id = f.feature_key, cell = data.cells?.[id]?.[key];
                const hint = storeHint(data, id, key);
                if (cellState(cell) !== "unknown") verified++;
                else if (!cell?.wechat_count && !hint) continue;
                if (f.domain === "margin") margin++;
                total++;
                recent = Math.max(recent, dateValue(cell?.verified_at || cell?.published_at) || 0,
                    dateValue(hint?.published_at) || 0, dateValue(cell?.wechat_latest?.published_at) || 0);
            }
            return {app, margin, total, verified, recent};
        });
        rated.sort((a,b) => b.margin-a.margin || b.verified-a.verified || b.total-a.total || b.recent-a.recent);
        // Give each broker its own first column before another product of the same broker.
        const first = [], other = [], empty = [], seen = new Set();
        for (const row of rated) {
            const org = row.app.broker || row.app.app_key;
            if (!row.total) { empty.push(row); continue; }
            (seen.has(org) ? other : first).push(row);
            seen.add(org);
        }
        return {ordered: [...first, ...other, ...empty].map(r => r.app),
            counts: new Map(rated.map(r=>[r.app.app_key, r.total])), withMaterial: rated.length-empty.length};
    }

    // Keep the latest Android quote even if the all-store view has a newer disclosure.
    function androidView(data) {
        if (!data) return null;
        const cells = data.android_cells || {};
        const keys = new Set(Object.values(cells).flatMap(row => Object.keys(row)));
        return {apps:list(data.apps).filter(a => keys.has(a.app_key)), features:data.features,
            domains:data.domains, cells, store_hints:[], android:true};
    }

    function rankedRows(data, features, apps) {
        const keys = apps.map(a => a.app_key);
        return features.map(f => ({f, count: evidenceCount(data, f.feature_key, keys)}))
            .sort((a,b) => b.count - a.count).map(row => row.f);
    }

    function comparisonLabel(data, feature, keys) {
        const cells = keys.map(k => data.cells?.[feature]?.[k]);
        const kind = comparisonKind(cells);
        const pending = cells.filter((cell,i) => cellState(cell) === "unknown" &&
            (cell?.wechat_count || storeHint(data, feature, keys[i]))).length;
        return kind === "unknown" && pending ? "仅有待核线索" : KIND_LABEL[kind];
    }

    function matrixCsv(data, apps, features) {
        const rows = [["券商名称", ...apps.map(a => a.broker)], ["APP 名称", ...apps.map(a => a.app_name)],
            ["产品标识", ...apps.map(a => a.app_key)]];
        for (const f of features) {
            rows.push([f.label, ...apps.map(a => {
                const cell=data.cells?.[f.feature_key]?.[a.app_key], hint=storeHint(data, f.feature_key, a.app_key);
                const status = cellState(cell), lines = [];
                if (status !== "unknown" || (!hint && !cell?.wechat_count)) lines.push(STATE_LABEL[status]);
                if (status !== "unknown") {
                    lines.push(...[originLabel(cell), cell.version || cell.version_code, cell.published_at || cell.verified_at,
                        cell.feature, cell.evidence, safeUrl(cell.url)].filter(Boolean));
                }
                if (hint) lines.push(...["商店原文 · 待核实", storeLabel(hint.store || "app_store"), hint.version, hint.published_at,
                    ...quotes(hint), safeUrl(hint.url)].filter(Boolean));
                if (cell?.wechat_count) {
                    const post = cell.wechat_latest || {};
                    lines.push(...["公众号线索 · 待核实", post.title, post.published_at, post.quote,
                        safeUrl(post.url)].filter(Boolean));
                }
                return [...new Set(lines)].join("\n");
            })]);
        }
        return "\ufeff" + rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
    }

    function versionLabel(value) {
        const number = text(value).trim();
        return number && !/^v/i.test(number) ? "v"+number : number;
    }
    const releaseNumber = /^\d+(?:\.\d+){0,6}$/;
    function exactVersion(term) {
        const s=text(term).trim();
        return /^v/i.test(s) && releaseNumber.test(s.slice(1)) ? s.slice(1) : "";
    }
    // The ledger is newest first. Collapse repeats only inside the same verified listing.
    function selectNotes(items, term, distinct) {
        const needle = text(term).trim().toLowerCase();
        const exact = exactVersion(needle);
        const seen = new Set();
        return items.filter(row => {
            const notes = text(row.summary).trim().replace(/\s+/g, " ");
            if (exact && text(row.version).trim().replace(/^v/i,"") !== exact) return false;
            if (needle && !exact && ![row.version, row.version_code, notes].some(
                    value => text(value).toLowerCase().includes(needle))) return false;
            if (!distinct || !notes || !row.app_key || !row.store) return true;
            const id = JSON.stringify([row.app_key, row.store, row.store_app_id || "", row.package || "", notes]);
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
        });
    }
    function versionMatches(timeline, label) {
        const rows = new Map();
        for (const row of list(timeline?.items)) rows.set(versionIdentity(row), row);
        for (const hint of list(timeline?.store_hints)) {
            if (!hint.app_key || !hint.version || !hint.feature_key || !hint.quote) continue;
            const id = versionIdentity(hint);
            if (!rows.has(id)) rows.set(id, {...hint, store:hint.store || "app_store", features:[
                {feature_key:hint.feature_key, label:label + " · 待核实", hint:true, evidence:quotes(hint).join(" / ")}
            ]});
        }
        return [...rows.values()];
    }
    function quotes(row) {
        return list(row?.quotes).length ? row.quotes : [row?.quote].filter(Boolean);
    }
    function evidenceGroups(rows, distinct) {
        const byText = new Map(), groups = [];
        for (const row of list(rows)) {
            const values = quotes(row).map(q => text(q).trim().replace(/\s+/g, " "));
            const id = JSON.stringify([row.app_key, row.store || "app_store", row.feature_key, values]);
            const merge = distinct && row.app_key && values.length;
            if (merge && byText.has(id)) byText.get(id).also.push(row);
            else {
                const group = {row, also:[]};
                if (merge) byText.set(id, group);
                groups.push(group);
            }
        }
        return groups;
    }
    function truncated(data) {
        return data?.version_total > list(data?.items).length || data?.store_total > list(data?.store_hints).length ||
            data?.wechat_total > list(data?.wechat).length;
    }
    // 连续两页重叠一条。数据在读取中发生位移时，不能把缺行的材料当作完整导出。
    const timelineFields = [["items","version_total"],["store_hints","store_total"],["wechat","wechat_total"]];
    const ledgerFields = [["items","total"]];
    function checkPage(page, offset, size, fields, previous) {
        if (page.offset !== offset) throw new Error("历史分页不可用，请重新读取");
        for (const [key, count] of fields) {
            const total = page[count], rows = page[key];
            if (!Number.isSafeInteger(total) || total < 0 || !Array.isArray(rows) ||
                    rows.length !== Math.max(0, Math.min(size, total-offset)) ||
                    (previous && (previous[count] !== total || (rows.length &&
                    JSON.stringify(rows[0]) !== JSON.stringify(previous[key][offset]))))) {
                throw new Error("历史记录已变化，请重新读取");
            }
        }
    }
    async function completeHistory(first, read, fields, size) {
        if (!Number.isSafeInteger(size) || size < 2) throw new Error('分页长度无效');
        checkPage(first, 0, size, fields);
        const total = Math.max(...fields.map(([, key])=>first[key]));
        if (total <= size) return first;
        const data = {...first};
        for (const [key] of fields) data[key] = first[key].slice();
        for (let offset=size-1; offset+1<total; offset+=size-1) {
            const page = await read(offset);
            checkPage(page, offset, size, fields, data);
            for (const [key] of fields) data[key].push(...page[key].slice(1));
        }
        return data;
    }
    function evolutionRows(timeline, key, term, source, appFor) {
        const needle = text(term).trim().toLowerCase();
        const select = (kind, records) => source !== "all" && kind !== source ? [] : list(records).filter(row => {
            if (key && row.app_key !== key) return false;
            if (!needle) return true;
            const app = appFor(row.app_key);
            return [app.broker, app.app_name, versionLabel(row.version), row.title, row.source,
                    kind !== "wechat" && storeLabel(row.store || "app_store"),
                    ...quotes(row), ...list(row.features).flatMap(f => [f.feature, f.evidence])]
                .some(value => text(value).toLowerCase().includes(needle));
        });
        return {versions:select("version",timeline?.items), store:select("store",timeline?.store_hints),
            wechat:select("wechat",timeline?.wechat)};
    }
    function evolutionCsv(rows, label, appFor) {
        const data = [["券商名称","APP 名称","功能","来源","状态","版本","日期（北京时间）","原文或证据","链接"]];
        function add(row,source,status,evidence) {
            const app = appFor(row.app_key);
            data.push([app.broker,app.app_name,label,source,status,row.version||row.version_code||"",
                formatDate(row.published_at),evidence,safeUrl(row.url)||""]);
        }
        for (const row of rows.versions) add(row,storeLabel(row.store),"已确认",
            list(row.features).map(f=>f.evidence||f.feature).filter(Boolean).join("\n"));
        for (const row of rows.store) add(row,storeLabel(row.store || "app_store"),"待核实",quotes(row).join("\n"));
        for (const row of rows.wechat) add(row,row.source||"公众号","待核实",row.quote||row.title);
        return "\ufeff"+data.map(row=>row.map(csvCell).join(",")).join("\r\n")+"\r\n";
    }
    function downloadCsv(csv, name) {
        saveCsv(new root.Blob([csv], { type: "text/csv;charset=utf-8" }), name);
    }
    function saveCsv(blob, name) {
        const link = root.document.createElement("a");
        const url = root.URL.createObjectURL(blob);
        link.href=url;
        link.download= name + "-" + new Date().toISOString().slice(0,10) + ".csv";
        root.document.body.appendChild(link);
        link.click();
        link.remove();
        root.setTimeout(()=>root.URL.revokeObjectURL(url), 1000);
    }
    // Export the selected scope, including versions whose identical notes were folded on screen.
    function ledgerExportPath(scope) {
        const input = new URLSearchParams(scope.split("?")[1]);
        const query = new URLSearchParams();
        for (const key of ["store","appKey","broker","q","quality","featureKey"]) {
            if (input.get(key)) query.set(key,input.get(key));
        }
        return "/api/broker/apps/versions.csv?" + query;
    }
    function buildCompareCsv(data, apps) {
        const source = data || {};
        const domainLabels = Object.fromEntries(list(source.domains).map(domain => [domain.key, domain.label || domain.key]));
        const rows=[["功能域","feature_key","功能","对比结果","券商名称","APP 名称","状态","证据版本","日期","功能表述","证据","原文","来源","待核实公众号线索数","最近线索标题","发文日期","线索链接","线索依据","相关片段","待核实商店原文","线索版本","商店链接","线索来源","另见商店"]];
        for(const feature of list(source.features)){
            const cells=list(apps).map(app=>source.cells?.[feature.feature_key]?.[normalizeApp(app).app_key]);
            const kind=comparisonLabel(source,feature.feature_key, apps.map(a=>normalizeApp(a).app_key));
            cells.forEach((c,i)=>{
                const a=normalizeApp(apps[i]);
                const hint=storeHint(source,feature.feature_key,a.app_key);
                rows.push([domainLabels[feature.domain]||feature.domain||"",feature.feature_key,feature.label,kind,
                    a.broker,a.app_name,cellState(c)==="unknown" && (hint || c?.wechat_count) ? "待核实" : STATE_LABEL[cellState(c)],c?.version||c?.version_code||"",c?.published_at||c?.verified_at||"",
                    c?.feature||"",c?.evidence||"",c?.url||"",originLabel(c),c?.wechat_count||0,
                    c?.wechat_latest?.title||"",c?.wechat_latest?.published_at||"",c?.wechat_latest?.url||"",
                    clueOrigin(c?.wechat_latest),c?.wechat_latest?.quote||"",quotes(hint).join("\n"),hint?.version||"",safeUrl(hint?.url),
                    hint ? storeLabel(hint.store || "app_store") : "",hint?.other_store ? storeLabel(hint.other_store) : ""]);
            });
        }
        return "\ufeff" + rows.map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
    }

    // Compare disclosures only within one store listing. Never infer a release from missing evidence.
    function previousDisclosure(row, ledger) {
        if (!row || !row.app_key || !row.store || !row.published_at) return null;
        // The ledger serializes naive UTC timestamps. Keep ordering independent of browser time zone.
        const published = r => /(?:Z|[+-]\d\d:\d\d)$/.test(r.published_at) ? r.published_at : r.published_at + "Z";
        const at = Date.parse(published(row));
        const same = ledger.filter(r => r.app_key === row.app_key && r.store === row.store &&
            (r.store_app_id || "") === (row.store_app_id || "") && (r.package || "") === (row.package || "") &&
            r.published_at && Date.parse(published(r)) <= at);
        const older = same.filter(r => Date.parse(published(r)) < at)
            .sort((a,b) => Date.parse(published(b)) - Date.parse(published(a)));
        const prev = older[0];
        const version = r => r.version || r.version_code;
        if (!prev || !version(row) || !version(prev) || String(version(row)) === String(version(prev)) ||
            same.filter(r => Date.parse(published(r)) === at).length !== 1 ||
            (older[1] && Date.parse(published(older[1])) === Date.parse(published(prev)))) return null;
        const labels = r => new Map(list(r.disclosures).filter(q => q.key && q.label && q.quote).map(q => [q.key, q.label]));
        const current = labels(row), before = labels(prev);
        const delta = (a,b) => [...a].filter(([k]) => !b.has(k)).map(([,label]) => label);
        const result = ["对照同店较早记录 " + version(prev) + " · " + formatDate(published(prev))];
        if (row.summary && row.summary.trim() === (prev.summary || "").trim()) {
            result.push("两次更新说明相同，具体变化待核实。");
        } else if (!current.size || !before.size) {
            result.push("至少一版缺少功能引文，无法判断功能变化。");
        } else {
            const added = delta(current, before), absent = delta(before, current);
            if (added.length) result.push("仅本版提及 · " + added.join("、"));
            if (absent.length) result.push("仅较早版提及 · " + absent.join("、"));
            result.push(added.length || absent.length ? "披露差异不能证明功能上线或下线。" : "两版引文涉及的功能项相同。");
        }
        return {result, previous:prev.summary || "未披露更新说明"};
    }

    function mount() {
        if (!root.document || !root.App) return;
        const document = root.document;
        const $ = id => document.getElementById(id);
        if (!$("panel-matrix")) return;
        root.App.startClock("clock-time", "clock-date");

        const state = {
            tab: "watch",
            catalogApps: [],
            appMap: new Map(),
            features: [],
            domains: [],
            matrixData: null,
            page: 0,
            marginOnly: false,
            matrixSort: "research",
            collapsed: new Set(),
            compareKeys: [],
            compareData: null,
            compareLoadedKey: "",
            compareScope: "all",
            evolutionKey: "",
            evolutionDays: 365,
            evolutionAppKey: "",
            evolutionData: null,
            versionItems: [],
            versionFeatureItems: [],
            versionLoadedKey: "",
        };
        const serial = { compare: 0, evolution: 0, versions: 0 };
        const params = new URLSearchParams(root.location.search);
        if (VALID_TABS.has(params.get("tab"))) state.tab = params.get("tab");
        if(params.get("tab")==="stores")state.tab="versions";
        const requestedCompare = text(params.get("appKeys")).split(",").filter(Boolean).slice(0, 4);
        if (requestedCompare.length >= 2) state.compareKeys = requestedCompare;
        if (params.get("featureKey")) state.evolutionKey = params.get("featureKey");
        if (["365", "1095", "0"].includes(params.get("days"))) state.evolutionDays = Number(params.get("days"));

        function showError(message) {
            const box = $("terminal-error");
            box.textContent = message;
            box.hidden = false;
        }
        function clearError() { $("terminal-error").hidden = true; }
        function errorHtml(action, error) {
            return `<div class="error-box terminal-inline-error">${escapeHtml(action)}失败：${escapeHtml(error && error.message || error)}</div>`;
        }
        function orderedDomains() {
            return [...state.domains].sort((a,b) => Number(b.key === "margin") - Number(a.key === "margin"));
        }
        function featureMap() { return new Map(state.features.map(feature => [feature.feature_key, feature])); }
        function appFor(key) { return state.appMap.get(key) || normalizeApp({ app_key: key, app_name: key }); }
        function appName(key) { return appLabel(appFor(key)); }
        function mark(key) {
            const app = appFor(key);
            const img = app.icon && app.icon.startsWith("/api/broker/apps/icon?ref=")
                ? '<img alt="" loading="lazy" src="' + escapeHtml(app.icon) + '">' : "";
            return '<span class="app-mark" aria-hidden="true"><span>' +
                escapeHtml((app.broker || app.app_name).slice(0,2)) + '</span>' + img + '</span>';
        }
        document.addEventListener("error", e => {
            if (e.target.matches?.(".app-mark img")) e.target.remove();
        }, true);
        function cellFor(data, featureKey, appKey) {
            return data && data.cells && data.cells[featureKey] && data.cells[featureKey][appKey] || null;
        }
        function featureTitle(featureKey) {
            const feature = featureMap().get(featureKey);
            return feature ? feature.label : featureKey;
        }
        function updateUrl() {
            if (!root.history || !root.history.replaceState) return;
            if (state.tab !== "archive" && !state.catalogApps.length) return;
            const query = new URLSearchParams();
            query.set("tab", state.tab);
            // Only catalog keys and exact versions are shareable. Never append free text.
            if (state.tab === "compare" && comparing && state.compareKeys.length >= 2) {
                query.set("appKeys", state.compareKeys.join(","));
                if ($("compare-feature").value) query.set("featureKey", $("compare-feature").value);
                if (state.compareScope !== "all") query.set("scope",state.compareScope);
                if ($("compare-margin-only").checked) query.set("margin","1");
                if ($("compare-android").checked) query.set("store","xiaomi");
            }
            if (state.tab === "versions") {
                if ($("version-app").value) query.set("appKey",$("version-app").value);
                if ($("version-store").value!=="app_store") query.set("store",$("version-store").value);
                if ($("version-feature").value) query.set("featureKey",$("version-feature").value);
                const v=exactVersion($("version-search").value);
                if (v) query.set("version",v);
            }
            if (state.tab === "matrix") {
                if ($("matrix-feature").value) query.set("featureKey",$("matrix-feature").value);
                if (state.marginOnly) query.set("margin","1");
                if ($("matrix-android").checked) query.set("store","xiaomi");
            }
            if (state.tab === "evolution") {
                if (state.evolutionKey) query.set("featureKey", state.evolutionKey);
                query.set("days", String(state.evolutionDays));
                if (state.evolutionAppKey) query.set("appKey", state.evolutionAppKey);
            }
            const suffix = query.toString();
            if (root.location.search!=="?"+suffix) root.history.replaceState(null, "", root.location.pathname + "?" + suffix);
        }

        function cellHtml(data, feature, app) {
            const appKey = normalizeApp(app).app_key;
            const cell = cellFor(data, feature.feature_key, appKey) || {};
            const status = cellState(cell);
            const version = cell.version || cell.version_code || "";
            const date = cell.published_at || cell.verified_at || "";
            const featureText = cell.feature || "";
            const evidence = cell.evidence === featureText ? "" : cell.evidence || "";
            const hint = cell.wechat_count ? "公众号线索 " + cell.wechat_count + " · 待核实" : "";
            const store=storeHint(data,feature.feature_key,appKey);
            const wechat=cell.wechat_latest?.quote || cell.wechat_latest?.title;
            const storeTitle=store ? [storeLabel(store.store || "app_store"), versionLabel(store.version),
                store.other_store && "另见"+storeLabel(store.other_store),
                store.release_count > 1 && "共 "+store.release_count+" 版", "待核实"].filter(Boolean).join(" · ") : "";
            const stateLabel = status === "unknown" && (hint || store) ? "" : STATE_LABEL[status];
            const title = [appName(appKey), feature.label, stateLabel, hint, wechat, storeTitle, store?.quote, version && `版本 ${version}`,
                date && `日期 ${formatDate(date)}`, featureText, evidence && `证据：${evidence}`].filter(Boolean).join("\n");
            return `<td><button type="button" class="term-cell state-${status}" data-feature-key="${escapeHtml(feature.feature_key)}" data-app-key="${escapeHtml(appKey)}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">
                ${stateLabel ? `<span class="cell-state">${stateLabel}</span>` : ""}
                ${hint ? `<span class="cell-clue">${escapeHtml(hint)}</span><span class="cell-evidence">${escapeHtml(wechat||"")}</span>` : ""}
                ${store ? `<span class="cell-clue">${escapeHtml(storeTitle)}</span><span class="cell-evidence">${escapeHtml(quotes(store).join(" / "))}</span>` : ""}
                ${version ? `<span class="cell-version">${escapeHtml(versionLabel(version))}</span>` : ""}
                ${featureText ? `<span class="cell-feature">${escapeHtml(featureText)}</span>` : ""}
                ${evidence ? `<span class="cell-evidence">证据：${escapeHtml(evidence)}</span>` : ""}
                <span class="cell-date">${escapeHtml([originLabel(cell), date && formatDate(date)].filter(Boolean).join(" · "))}</span>
            </button></td>`;
        }

        // Measure only the currently mounted tables. Scrolling down a feature list does not remeasure columns.
        const viewportObserver = root.ResizeObserver && new root.ResizeObserver(entries=>{
            // Showing the navigation changes the table height. Write outside the observation cycle.
            root.requestAnimationFrame(()=>{
                for (const {target} of entries) if (target.isConnected) updateColumns(target);
            });
        });
        function updateColumns(box) {
            const nav=box.querySelector(".column-nav");
            if (!nav || !box.clientWidth) return;
            const limit=box.scrollWidth-box.clientWidth;
            nav.hidden=limit<=2;
            if (nav.hidden) return;
            const heads=box.querySelectorAll(".app-heading");
            const width=heads[0].getBoundingClientRect().width;
            if (!(width>0)) return;
            const shown=Math.min(heads.length,Math.max(1,Math.round((box.clientWidth-nav.parentElement.offsetWidth)/width)));
            const first=1+Math.max(0,Math.min(heads.length-shown,Math.round(box.scrollLeft/width)));
            const label=(shown===1 ? first : first+"–"+(first+shown-1))+" / "+heads.length;
            const meter=nav.querySelector(".column-range");
            if (meter.textContent!==label) meter.textContent=label;
            nav.querySelector('[data-shift="-1"]').disabled=box.scrollLeft<=1;
            nav.querySelector('[data-shift="1"]').disabled=box.scrollLeft>=limit-1;
        }
        function watchColumns() {
            viewportObserver?.disconnect();
            for (const box of document.querySelectorAll(".matrix-scroll,.compare-scroll")) {
                if (!box.querySelector(".column-nav")) continue;
                let left=null;
                box.onscroll=()=>{
                    if (left===box.scrollLeft) return;
                    left=box.scrollLeft;
                    updateColumns(box);
                };
                if (viewportObserver) viewportObserver.observe(box);
                else updateColumns(box);
            }
        }

        function tableHtml(data, features, apps, options) {
            const type=options?.compare?"compare":"matrix";
            const headings=apps.map((app,index)=>{
                const a=appFor(app.app_key), key=escapeHtml(a.app_key);
                const count=options?.counts?.get(a.app_key) || 0;
                const pick=options?.compare ? "" : `<div class="matrix-actions"><button type="button" data-pick="${key}">＋ 对比</button>
                    <span>${count ? count+" 项有资料" : "暂无资料"}</span></div>`;
                return `<th scope="col" class="app-heading">${escapeHtml(a.broker||"—")}
                    ${options?.compare&&!index?'<small>基准应用</small>':""}
                    <button type="button" class="view-app" data-action="versions" data-key="${key}"${data.android ? ' data-store="xiaomi"' : ""}>${product(a.app_key)}</button>${pick}</th>`;
            }).join("");
            const rows=features.map(f=>{
                const cells=(options?.filteredApps || apps).map(a=>cellFor(data,f.feature_key,a.app_key));
                const group = options?.filteredApps || apps;
                const leads = group.filter((a,i)=>cellState(cells[i])==="unknown" &&
                    (cells[i]?.wechat_count || storeHint(data,f.feature_key,a.app_key))).length;
                const summary = options?.compare ? comparisonLabel(data,f.feature_key,group.map(a=>a.app_key)) :
                    `已覆盖 ${cells.filter(c=>cellState(c)==="covered").length}/${cells.length}`;
                const hint = escapeHtml(summary)+(leads ? `<span class="lead-total">待核实 ${leads} 款</span>` : "");
                const name = escapeHtml(f.label);
                const history=options?.compare && root.AppDisclosureHistory ?
                    `<button type="button" class="row-focus" data-history="${escapeHtml(f.feature_key)}">逐版对读</button>` : "";
                const label=options?.compare ? name : `<button type="button" class="row-focus" data-row-focus="${escapeHtml(f.feature_key)}" aria-pressed="${$("matrix-feature").value===f.feature_key}" title="按这项功能筛选 APP">${name}</button>`;
                return `<tr><th scope="row" data-feature="${escapeHtml(f.feature_key)}">${label}<span class="feature-coverage">${hint}</span>${history}</th>
                    ${apps.map(a=>cellHtml(data,f,a)).join("")}</tr>`;
            }).join("");
            const region=escapeHtml((options?.domain || "") + (options?.compare ? "功能对比" : "功能矩阵"));
            const nav=apps.length<2 ? "" : `<div class="column-nav" hidden>
                <span class="column-range" aria-live="polite"></span>
                <button type="button" data-shift="-1" aria-label="上一款 APP">‹</button>
                <button type="button" data-shift="1" aria-label="下一款 APP">›</button></div>`;
            return `<div class="${type}-scroll" role="region" aria-label="${region}" tabindex="0"><table class="${type}-table evidence-grid" style="--apps:${apps.length}">
                <thead><tr><th scope="col">功能项${nav}</th>${headings}</tr></thead><tbody>${rows}</tbody></table></div>`;
        }

        function view(tab) {
            const data = tab === "matrix" ? state.matrixData : state.compareData;
            return $(tab+"-android").checked ? androidView(data) : data;
        }
        function sourceFilter(tab, active) {
            const toggle=$(tab+"-android"), margin=$(tab+"-margin-only");
            toggle.checked=active;
            if (active) margin.checked=true;
            margin.disabled=active;
            if (tab==="matrix") state.marginOnly=margin.checked;
        }
        function openCell(cell, tab) {
            const {featureKey, appKey}=cell.dataset;
            const data=view(tab), result=data?.cells?.[featureKey]?.[appKey];
            if (!data?.android) return openEvolution(featureKey, appKey);
            pickVersionApp(appKey);
            setVersionStore("xiaomi");
            $("version-feature").value=result ? featureKey : "";
            $("version-quality").value="";
            $("version-search").value=versionLabel(result?.version);
            $("version-distinct").checked=false;
            activateTab("versions");
        }
        function featurePicker(id, marginOnly, data) {
            const el=$(id), previous=el.value;
            const apps=data && list(data.apps).map(app=>app.app_key);
            const options=state.features.filter(f=>!marginOnly || f.domain==="margin").map(f=>{
                const count=apps ? " · "+evidenceCount(data,f.feature_key,apps)+" 款" : "";
                return new Option(f.label+count,f.feature_key);
            });
            el.replaceChildren(el.options[0],...options);
            if(options.some(option=>option.value===previous)) el.value=previous;
        }
        function sortedFeatures(features, apps) {
            const order = new Map(state.features.map((feature, index) => [feature.feature_key, index]));
            const cells = view("matrix")?.cells;
            return [...features].sort((a, b) => {
                if (state.matrixSort !== "catalog") {
                    const ca = coveredCount(a.feature_key, apps, cells);
                    const cb = coveredCount(b.feature_key, apps, cells);
                    if (ca !== cb) return state.matrixSort === "covered-desc" ? cb - ca : ca - cb;
                }
                return (order.get(a.feature_key) || 0) - (order.get(b.feature_key) || 0);
            });
        }

        let matrixGroup=[], matrixRange=null;
        const picked = new Set();
        function updatePicks() {
            $("matrix-picks").hidden=!picked.size;
            $("picks-count").textContent=`已选 ${picked.size} / 4`;
            $("picks-compare").disabled=picked.size<2;
            $("picks-apps").innerHTML=[...picked].map(key=>
                `<button type="button" data-remove-pick="${escapeHtml(key)}" aria-label="移除${escapeHtml(appName(key))}">${escapeHtml(appName(key))}<span aria-hidden="true">×</span></button>`).join("");
            for (const button of $("matrix-content").querySelectorAll("[data-pick]")) {
                const key=button.dataset.pick, active=picked.has(key);
                button.setAttribute("aria-pressed",String(active));
                button.disabled=!active && picked.size>=4;
                button.textContent=active ? "✓ 已选" : "＋ 对比";
                button.setAttribute("aria-label",(active?"移出对比":"加入对比")+appName(key));
            }
        }
        function matrixCompare(keys, focus) {
            if (keys.length<2) return;
            selectApps(keys);
            comparing=true;
            state.compareScope=$("compare-scope").value=focus ? "all" : "material";
            $("compare-margin-only").checked=state.marginOnly;
            sourceFilter("compare",$("matrix-android").checked);
            featurePicker("compare-feature",state.marginOnly);
            $("compare-feature").value=focus;
            activateTab("compare");
        }
        function renderMatrix() {
            if (!state.matrixData) return;
            const data = view("matrix");
            const query = $("matrix-search").value.toLowerCase().trim();
            const focus = $("matrix-feature").value;
            const relevant = state.features.filter(f => (!state.marginOnly || f.domain==="margin") &&
                (!focus || f.feature_key===focus));
            const matched = list(data.apps).map(normalizeApp).filter(a =>
                match(appFor(a.app_key),query) && (!focus || hasEvidence(data,focus,a.app_key)));
            const ranking=rankProducts(data,matched,relevant);
            const all = state.matrixSort==="research" ? ranking.ordered : matched;
            const perGroup = $("panel-matrix").clientWidth >= 1330 ? 6 : 4;
            const pages=Math.ceil(all.length/perGroup);
            state.page = Math.max(0, Math.min(pages-1,state.page));
            const first = state.page * perGroup;
            const apps = all.slice(first, first + perGroup);
            matrixGroup=apps.slice(0,4).map(a=>a.app_key);
            $("matrix-compare").hidden=!focus || matrixGroup.length<2;
            $("matrix-compare").textContent=apps.length>4 ? "对比本组前 4 款" : `对比本组 ${apps.length} 款`;
            $("matrix-material").disabled=!!focus;
            const jump=$("matrix-jump");
            $("matrix-prev").hidden = $("matrix-next").hidden = jump.hidden = pages<=1;
            $("matrix-prev").disabled = first === 0;
            $("matrix-next").disabled = first + apps.length >= all.length;
            jump.replaceChildren(...Array.from({length:pages},(_,i)=>new Option(`第 ${i+1} / ${pages} 组`,String(i))));
            jump.value=String(state.page);
            if (!apps.length) {
                $("matrix-content").innerHTML = '<div class="empty">当前筛选下暂无匹配的 APP 资料</div>';
                watchColumns();
                $("matrix-summary").textContent = "0 款 APP";
                $("matrix-export").disabled=true;
                matrixRange=null;
                return;
            }
            const domains = orderedDomains().filter(domain => !state.marginOnly || domain.kind === "margin" || domain.key === "margin");
            const byGroup=$("matrix-material").checked && !focus;
            const rows=[];
            const html = domains.map(domain => {
                const selected=relevant.filter(f => f.domain===domain.key &&
                    (!byGroup || apps.some(a=>hasEvidence(data,f.feature_key,a.app_key))));
                const features = state.matrixSort==="research" ? rankedRows(data, selected, apps) : sortedFeatures(selected, all);
                if (!features.length) return "";
                rows.push(...features);
                const collapsed = state.collapsed.has(domain.key);
                return `<section class="domain-group ${collapsed ? "collapsed" : ""}" data-domain-section="${escapeHtml(domain.key)}">
                    <button type="button" class="domain-toggle" data-domain="${escapeHtml(domain.key)}" aria-expanded="${!collapsed}">
                        <strong>${escapeHtml(domain.label || domain.key)}</strong><span>${features.length} 项功能</span><span class="domain-chevron">⌄</span>
                    </button>
                    <div class="domain-body">${collapsed ? "" : tableHtml(data, features, apps, {domain:domain.label,filteredApps:byGroup ? apps : all,counts:ranking.counts})}</div>
                </section>`;
            }).join("");
            matrixRange={apps:byGroup ? apps : all, features:rows};
            $("matrix-export").disabled=!rows.length;
            $("matrix-export").textContent=byGroup ? "导出本组" : "导出矩阵";
            $("matrix-export").title=`导出 ${matrixRange.apps.length} 款 APP 的 ${rows.length} 项功能，包含已折叠分组`;
            $("matrix-content").innerHTML = html || '<div class="empty">本组暂无匹配资料，可切换分组或取消筛选。</div>';
            watchColumns();
            $("matrix-summary").textContent = (data.android?"小米已披露 · ":"") + `第 ${first+1}–${first+apps.length} 款，共 ${all.length} 款 · ${ranking.withMaterial} 款有资料 · ${rows.length} 项功能`;
            updatePicks();
        }

        const followApi = "/api/broker/apps/follows";
        let follows = null, followRequest, comparing = params.has("appKeys");
        const pending = new Set();
        function star(key) {
            const on = !!follows?.has(key);
            return `<button type="button" class="watch-star" data-follow="${escapeHtml(key)}" aria-pressed="${on}" aria-label="${on?"取消关注":"关注"}${escapeHtml(appFor(key).app_name)}" ${!follows || pending.has(key)?"disabled":""}>${on?"★":"☆"}</button>`;
        }
        function product(key) {
            return mark(key) + escapeHtml(appFor(key).app_name);
        }
        function pair(key) {
            return `<div class="app-pair"><span>${escapeHtml(appFor(key).broker || "—")}</span><span>${product(key)}</span></div>`;
        }
        function match(app,query) {
            return [app.broker,app.app_name,app.initials,app.app_key].join(" ").toLowerCase()
                .replace(/\s/g,"").includes(query.toLowerCase().replace(/\s/g,""));
        }
        function listTable(apps,mode) {
            const action=(key,title,op,disabled=false)=>`<button class="terminal-button" type="button" data-action="${op}" data-key="${escapeHtml(key)}" ${disabled?"disabled":""}>${title}</button>`;
            const rows=apps.map((a,j)=>{
                const k=a.app_key;
                const op=mode==="chosen" ? ((j ? action(k,"设为基准","base") : '<strong>基准应用</strong>') + action(k,"移除","remove"))
                    : mode==="watch" ? action(k,"对比","start") : action(k,"＋ 添加","add",state.compareKeys.length>=4);
                return `<tr><td>${star(k)}</td><td>${escapeHtml(a.broker || "—")}</td>
                    <td><button class="view-app" type="button" data-action="versions" data-key="${escapeHtml(k)}">${product(k)}</button></td>
                    <td>${escapeHtml(a.version || "—")}${a.latest_store ? `<small>${escapeHtml(storeLabel(a.latest_store))}</small>` : ""}</td><td>${a.published_at?formatDate(a.published_at):"—"}</td>
                    <td>${escapeHtml(listedVersions(a))}</td><td>${op}</td></tr>`;
            }).join("");
            return rows ? `<table class="app-index"><thead><tr><th>关注</th><th>券商名称</th><th>APP 名称</th><th>最新版本</th><th>最近更新</th><th>收录版本</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table>` : "";
        }
        // 速览只保存当前筛选的页尾。多看一页时复核边界，避免写入新版本后出现重复和漏行。
        let digestRequest = 0, digestState, digestTimer;
        function updateCard(r) {
            const app=appFor(r.app_key), note=text(r.summary).trim();
            const chars=Array.from(note);
            const body=chars.length>140 ? `<details><summary><span>${escapeHtml(chars.slice(0,140).join(""))}… 展开</span></summary>${escapeHtml(note)}</details>`
                : escapeHtml(note || "未披露更新说明");
            const store=knownStores.includes(r.store)?r.store:"app_store";
            const target=exactVersion(versionLabel(r.version))?` data-version="${escapeHtml(r.version)}"`:"";
            return `<article class="watch-update">
                <div>${formatDate(r.published_at)}<br>${escapeHtml(versionLabel(r.version || r.version_code) || "版本待确认")}</div>
                <span>${escapeHtml(app.broker || "—")}<small>${escapeHtml(storeLabel(store))}</small></span>
                <button type="button" class="view-app" data-action="versions" data-key="${escapeHtml(r.app_key)}" data-store="${store}"${target}>${mark(r.app_key)}<span>${escapeHtml(app.app_name)}<small>版本记录 →</small></span></button>
                <div class="watch-note">${body}</div>
            </article>`;
        }
        async function renderDigest(more=false) {
            const id=++digestRequest, previous=more?digestState:null;
            const list=$("watch-list"), count=$("watch-count"), button=$("watch-more");
            const store=$("watch-store").value;
            const params=new URLSearchParams({
                days:$("watch-days").value, store, mine:String($("watch-only").checked),
                app:$("watch-search").value.trim(), q:$("watch-keyword").value.trim(),
                margin:String($("watch-margin").checked)
            });
            const offset=previous ? previous.shown-1 : 0;
            const limit=previous ? 31 : 30;
            params.set("offset",String(offset));
            params.set("limit",String(limit));
            button.hidden=true;
            if(!previous){
                digestState=null;
                list.innerHTML='<div class="loading">正在读取更新说明…</div>';
                count.textContent="";
            }
            try {
                const data=await root.App.fetchJson("/api/broker/apps/updates?"+params,{cache:"no-store"});
                if (id !== digestRequest) return;
                checkPage(data,offset,limit,ledgerFields);
                if(previous && (previous.total!==data.total || previous.apps!==data.apps ||
                        JSON.stringify(previous.last)!==JSON.stringify(data.items[0]))) {
                    return renderDigest();
                }
                const cards=data.items.slice(previous?1:0).map(updateCard).join("");
                if(previous) list.insertAdjacentHTML("beforeend",cards);
                else list.innerHTML=cards || '<div class="empty">当前范围没有匹配的更新记录</div>';
                const shown=offset+data.items.length;
                digestState={last:data.items.at(-1),total:data.total,apps:data.apps,shown};
                button.hidden=shown>=data.total;
                count.textContent=`${data.apps} 款 APP · ${data.total} 条更新`+
                    (button.hidden?"":` · 已显示 ${shown} 条`);
            } catch {
                if (id !== digestRequest) return;
                if(previous) {
                    button.hidden=false;
                    root.App.toast("读取失败，已保留当前内容。可再次加载。");
                    return;
                }
                list.innerHTML='<div class="empty">更新说明读取失败 <button type="button" class="terminal-button">重试</button></div>';
                list.querySelector("button").onclick=renderWatch;
            }
        }
        function watchInput() {
            if ($("watch-days").hidden) return renderWatch();
            ++digestRequest;
            clearTimeout(digestTimer);
            $("watch-more").hidden=true;
            digestTimer=setTimeout(renderWatch,220);
        }
        function renderWatch() {
            clearTimeout(digestTimer);
            if (!$("watch-days").hidden) return renderDigest();
            digestState=null;
            $("watch-more").hidden = true;
            const sort=$("watch-sort").value;
            const apps=state.catalogApps.filter(a=>(!$("watch-only").checked || follows?.has(a.app_key)) &&
                match(a,$("watch-search").value)).sort((a,b)=>{
                    if(sort==="broker") return (a.broker||"").localeCompare(b.broker||"","zh-CN");
                    if(sort==="count" && listedVersions(a)!==listedVersions(b)) return listedVersions(b)-listedVersions(a);
                    return (dateValue(b.published_at)||0)-(dateValue(a.published_at)||0);
                });
            ++digestRequest;
            $("watch-list").innerHTML=listTable(apps,"watch") || '<div class="empty">没有匹配的应用</div>';
            $("watch-count").textContent=follows ? "已关注 " + state.catalogApps.filter(a=>follows.has(a.app_key)).length : "";
        }
        function renderComparePicker() {
            const choices=state.catalogApps.filter(a=>!state.compareKeys.includes(a.app_key) &&
                (!$("compare-only").checked || follows?.has(a.app_key)) && match(a,$("compare-search").value));
            $("compare-selected").innerHTML=listTable(compareApps(),"chosen");
            $("selected-total").textContent=state.compareKeys.length+" / 4";
            $("compare-start").disabled=state.compareKeys.length<2;
            $("compare-start").textContent=comparing?"调整应用":"开始对比";
            $("add-box").hidden=comparing;
            $("result-tools").hidden=$("compare-content").hidden=!comparing;
            $("compare-app-picker").innerHTML=comparing?"":listTable(choices,"add")||'<p class="empty">没有匹配的未选应用</p>';
        }
        function syncStars() {
            document.querySelectorAll("[data-follow]").forEach(el=>{ el.outerHTML=star(el.dataset.follow); });
            $("watch-only").disabled=$("compare-only").disabled=!follows;
            if(state.tab==="watch")renderWatch();
            if(state.tab==="compare")renderComparePicker();
        }
        function fetchFollows() {
            if (follows || followRequest) return;
            followRequest=root.App.fetchJson(followApi,{cache:"no-store"}).then(keys=>{
                follows=new Set(keys);
                $("follow-error").hidden=true;
                if(!$("watch-only").dataset.changed) $("watch-only").checked=state.catalogApps.some(a=>follows.has(a.app_key));
            }).catch(()=>{ $("follow-error").hidden=false; })
                .finally(()=>{ followRequest=null; syncStars(); });
        }
        async function follow(key) {
            if(!follows || pending.has(key))return;
            pending.add(key);
            const following=!follows.has(key);
            syncStars();
            try {
                await root.App.fetchJson(followApi+"/"+encodeURIComponent(key),{
                    method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({following})
                });
                if(following) follows.add(key);
                else follows.delete(key);
                if(!follows.size) $("watch-only").checked=false;
            } catch { root.App.toast("关注状态未确认，请刷新后核对"); }
            finally { pending.delete(key); syncStars(); }
        }
        function selectApps(keys,run=false) {
            ++serial.compare;
            state.compareKeys=[...new Set(keys)].slice(0,4);
            comparing=run && state.compareKeys.length>=2;
            // 基准只决定展示顺序，应用集合未变时沿用同一份证据。
            if([...state.compareKeys].sort().join(",")!==state.compareLoadedKey) state.compareData=null;
            $("compare-export").disabled=true;
            $("compare-search").value="";
            renderComparePicker();
            updateUrl();
            if(comparing)loadCompare();
        }
        function bindDirectory() {
            $("retry-follows").onclick=fetchFollows;
            function switchWatch(digest) {
                $("watch-digest").setAttribute("aria-pressed",String(digest));
                $("watch-apps").setAttribute("aria-pressed",String(!digest));
                $("watch-sort").hidden = digest;
                for(const key of ["days","keyword","store","margin-label"]) $("watch-"+key).hidden=!digest;
                renderWatch();
            }
            $("watch-apps").onclick=()=>switchWatch(false);
            $("watch-digest").onclick=()=>switchWatch(true);
            $("watch-days").onchange=renderWatch;
            $("watch-keyword").oninput=$("watch-search").oninput=watchInput;
            $("watch-more").onclick=()=>renderDigest(true);
            $("watch-margin").onchange=$("watch-store").onchange=renderWatch;
            $("watch-sort").onchange=renderWatch;
            $("watch-only").onchange=()=>{$("watch-only").dataset.changed="1";renderWatch();};
            $("compare-only").onchange=renderComparePicker;
            $("compare-start").onclick=()=>selectApps(state.compareKeys,!comparing);
            document.querySelector("main").addEventListener("click",event=>{
                const shift=event.target.closest(".column-nav [data-shift]");
                if (shift) {
                    const box=shift.closest(".matrix-scroll,.compare-scroll");
                    const step=box.querySelector(".app-heading").getBoundingClientRect().width;
                    box.scrollLeft=(Math.round(box.scrollLeft/step)+Number(shift.dataset.shift))*step;
                    updateColumns(box);
                    return;
                }
                const btn=event.target.closest("[data-follow],[data-action]");
                if(!btn)return;
                const {action,key}=btn.dataset;
                if(btn.dataset.follow)return follow(btn.dataset.follow);
                const rest=state.compareKeys.filter(k=>k!==key);
                if(action==="add")selectApps([...rest,key]);
                if(action==="remove")selectApps(rest);
                if(action==="base")selectApps([key,...rest],comparing);
                if(action==="start"){
                    selectApps([key,...rest]);
                    activateTab("compare");
                }
                if(action==="versions"){
                    pickVersionApp(key);
                    const app=appFor(key);
                    setVersionStore(btn.dataset.store || app.latest_store || (!app.app_store && app.xiaomi ? "xiaomi" : "app_store"));
                    $("version-quality").value=$("version-feature").value="";
                    $("version-search").value=versionLabel(btn.dataset.version);
                    $("version-distinct").checked=false;
                    activateTab("versions");
                }
            });
        }
        function compareFeatures(data) {
            return list(data.features).filter(feature => {
                if ($("compare-margin-only").checked && feature.domain !== "margin") return false;
                if ($("compare-feature").value && feature.feature_key!==$("compare-feature").value) return false;
                if (state.compareScope === "material" || state.compareScope === "multiple") {
                    return evidenceCount(data,feature.feature_key,state.compareKeys) >= (state.compareScope==="multiple" ? 2 : 1);
                }
                if (state.compareScope === "leads" || state.compareScope === "unknown") {
                    const hasInfo=evidenceCount(data,feature.feature_key,state.compareKeys)>0;
                    return hasInfo===(state.compareScope==="leads") && state.compareKeys.every(
                        key=>cellState(cellFor(data,feature.feature_key,key))==="unknown");
                }
                return state.compareScope === "all" || comparisonKind(state.compareKeys.map(
                    key => cellFor(data, feature.feature_key, key))) === state.compareScope;
            });
        }
        function compareApps() { return state.compareKeys.map(appFor); }
        function renderCompare() {
            const data = view("compare");
            if (!data) return;
            const apps = compareApps();
            const domains = orderedDomains();
            const visible = rankedRows(data,compareFeatures(data),apps);
            let rows = 0;
            const html = domains.map(domain => {
                const features = visible.filter(feature => feature.domain === domain.key);
                if (!features.length) return "";
                const table = tableHtml(data, features, apps, { compare: true, domain: domain.label });
                rows += features.length;
                return `<section class="compare-domain"><h3 class="compare-domain-title">${escapeHtml(domain.label || domain.key)}</h3><div class="domain-body compare-domain">${table}</div></section>`;
            }).join("");
            $("compare-content").innerHTML = html || '<div class="empty">没有符合筛选条件的功能</div>';
            watchColumns();
            const shared=visible.filter(f=>evidenceCount(data,f.feature_key,state.compareKeys)>=2).length;
            $("compare-summary").textContent = (data.android?"小米已披露 · ":"") + `${apps.length} 款 APP · ${rows} 项功能 · ${shared} 项有多款资料`;
            $("compare-export").disabled = !rows;
        }

        async function loadCompare() {
            if (state.compareKeys.length < 2 || state.compareKeys.length > 4) return;
            const key = [...state.compareKeys].sort().join(",");
            if (state.compareLoadedKey === key && state.compareData) { renderCompare(); return; }
            const requestId = ++serial.compare;
            $("compare-content").innerHTML = '<div class="loading">正在读取所选 APP 的功能证据…</div>';
            watchColumns();
            $("compare-export").disabled = true;
            try {
                const data = state.matrixData || await root.App.fetchJson(`/api/broker/apps/features/matrix?days=0&compact=true&appKeys=${encodeURIComponent(state.compareKeys.join(","))}`);
                if (requestId !== serial.compare) return;
                state.compareData = data;
                state.compareLoadedKey = key;
                list(data.apps).map(normalizeApp).forEach(app => { if (!state.appMap.has(app.app_key)) state.appMap.set(app.app_key, app); });
                clearError();
                renderCompare();
            } catch (error) {
                if (requestId !== serial.compare) return;
                $("compare-content").innerHTML = errorHtml("功能对比读取", error);
                $("compare-summary").textContent = "读取失败";
            }
        }

        // Keep the index in the same order as the visible cards, including
        // collapsed store quotes. Never use it for server counts or exports.
        function releaseStart(row, kind, control="") {
            const post = kind === "post";
            const version = post ? "" : versionLabel(row.version || (kind !== "hint" && row.version_code) || "");
            const label = kind === "hint" ? "—" : "未知";
            const store = post ? "发文日期" : storeLabel(row.store || (kind === "hint" ? "app_store" : ""));
            return `<article class="release-row" tabindex="-1" data-release-key="${escapeHtml(row.app_key)}">
                <div class="release-when">${post ? "" : "<b>" + escapeHtml(version || label) + "</b>"}
                <time>${formatDate(row.published_at)}</time><span class="release-store">${escapeHtml(store)}</span>${control}</div>
                <div class="release-body">`;
        }

        function clearDirectory(id) {
            const nav = $(id);
            nav.replaceChildren();
            nav.hidden = true;
            nav.onclick = null;
        }
        function releaseDirectory(id, filter) {
            clearDirectory(id);
            const nav = $(id);
            const cards = [...nav.nextElementSibling.querySelectorAll(".release-row")];
            if (cards.length < 2) return;
            const title = nav.getAttribute("aria-label");
            const choices = [], links = [];
            let previous = "";
            for (const [i, card] of cards.entries()) {
                const section = card.closest("section[id],#evolution-content");
                const heading = section?.querySelector(":scope > h3")?.textContent || "";
                const app = appFor(card.dataset.releaseKey);
                const identity = [...new Set([app.broker, app.app_name].filter(Boolean))].join(" · ");
                const when = card.querySelector(".release-when");
                const version = when.querySelector("b")?.textContent;
                const date = when.querySelector("time").textContent;
                const origin = when.querySelector(".release-store").textContent.replace(/^Apple App Store$/, "App Store");
                const meta = [date, version, origin].filter(Boolean).join(" · ");
                const caption = [heading, identity, meta].filter(Boolean).join(" · ");
                if (heading && heading !== previous) links.push(`<strong>${escapeHtml(heading)}</strong>`);
                previous = heading;
                choices.push(`<option value="${i}">${escapeHtml(caption)}</option>`);
                links.push(`<button type="button" data-jump="${i}" aria-label="${escapeHtml(caption)}">
                    <span>${escapeHtml(identity)}</span><small>${escapeHtml(meta)}</small></button>`);
            }
            nav.innerHTML = `<div class="release-index-top">
                <b>${escapeHtml(title)} <span>${cards.length}</span></b>
                <select class="bt-sel" aria-label="${escapeHtml(title)}">
                <option value="">${escapeHtml(title)} · 已显示 ${cards.length} 条</option>${choices.join("")}</select>
                <button type="button" data-top>回到筛选</button></div>
                <div class="release-links">${links.join("")}</div>`;
            const select = nav.querySelector("select");
            function go(target) {
                target.focus({preventScroll:true});
                target.scrollIntoView({block:"start"});
            }
            select.onchange = () => {
                if (select.value) go(cards[Number(select.value)]);
                select.value = "";
            };
            nav.onclick = event => {
                const button = event.target.closest("button");
                if (!button) return;
                if (button.hasAttribute("data-top")) return go($(filter));
                nav.querySelector("[aria-current]")?.removeAttribute("aria-current");
                button.setAttribute("aria-current", "location");
                go(cards[Number(button.dataset.jump)]);
            };
            nav.hidden = false;
        }

        function renderWechat(rows) {
            const box = $("wechat-clues");
            box.hidden = !rows.length;
            box.innerHTML = rows.length ? `<h3>公众号线索 · 待核实</h3>` + rows.map(row => {
                const link = safeUrl(row.url);
                const title = escapeHtml(row.title);
                const quote = row.quote && row.quote !== row.title ? `<p>${escapeHtml(row.quote)}</p>` : "";
                const byline = [row.source,clueOrigin(row)].filter(Boolean).join(" · ");
                return `${releaseStart(row, "post")}${pair(row.app_key)}
                    ${link ? `<a class="original-link" rel="noopener noreferrer" target="_blank" href="${escapeHtml(link)}">${title} ↗</a>` : title}
                    ${quote}<div class="terminal-note">${escapeHtml(byline)}</div></div></article>`;
            }).join("") : "";
        }
        let evolutionShown = 12;
        function selectedEvolution() {
            return evolutionRows(state.evolutionData, state.evolutionAppKey,
                $("evolution-search").value, $("evolution-source").value, appFor);
        }
        function versionJump(row, label) {
            const store = knownStores.includes(row.store) ? row.store : "app_store";
            const version = knownStores.includes(row.store || "app_store") && exactVersion(versionLabel(row.version))
                ? ` data-version="${escapeHtml(row.version)}"` : "";
            return `<button type="button" class="terminal-button" data-action="versions" data-key="${escapeHtml(row.app_key)}" data-store="${store}"${version}>${escapeHtml(label)}</button>`;
        }
        function renderEvolution(more=false) {
            if (!state.evolutionData) return;
            if (!more) evolutionShown = 12;
            const rows = selectedEvolution();
            const groups = evidenceGroups(rows.store,$("evolution-distinct").checked);
            const hints = groups.slice(0,evolutionShown);
            const items = rows.versions.slice(0,evolutionShown);
            renderWechat(rows.wechat.slice(0,evolutionShown));
            const total = rows.versions.length + rows.store.length + rows.wechat.length;
            const extra = [groups,rows.versions,rows.wechat].reduce((n,r) => n+Math.max(0,r.length-evolutionShown),0);
            $("evolution-tail").hidden=!extra;
            $("evolution-more").textContent=`显示更多（还剩 ${extra} 组）`;
            $("evolution-export").disabled=!total;
            $("store-clues").hidden = !hints.length;
            $("store-clues").innerHTML = hints.length ? "<h3>商店原文 · 待核实</h3>"+hints.map(({row,also})=>{
                const url=safeUrl(row.url);
                const links = also.length ? `<details class="same-evidence"><summary>相同原文还见于 ${also.length} 个版本</summary>${
                    also.map(other=>versionJump(other,`${versionLabel(other.version)} · ${formatDate(other.published_at)}`)).join("")}</details>` : "";
                return `${releaseStart(row, "hint")}${pair(row.app_key)}
                    ${quotes(row).map(q=>`<p>${escapeHtml(q)}</p>`).join("")}${links}
                    ${versionJump(row, "查看该版")}
                    ${url?`<a class="original-link" rel="noopener noreferrer" target="_blank" href="${escapeHtml(url)}">查看原文 ↗</a>`:""}</div></article>`;
            }).join("") : "";
            const apps = new Set([...rows.versions,...rows.store,...rows.wechat].map(r=>r.app_key).filter(Boolean));
            statsBox("evo-stats",[["相关 APP",apps.size],["已确认版本",rows.versions.length],
                ["商店待核版本",rows.store.length],["公众号线索",rows.wechat.length]]);
            $("evolution-summary").textContent = rows.store.length>groups.length
                ? `已合并 ${rows.store.length-groups.length} 条相同原文，导出保留逐版记录` : "";
            $("evolution-app").value = state.evolutionAppKey;
            $("evolution-app-filter").hidden = !state.evolutionAppKey;
            $("evolution-app-name").innerHTML = state.evolutionAppKey ? pair(state.evolutionAppKey) : "";
            if (!items.length) {
                $("evolution-content").innerHTML = total ? "" : '<div class="empty">当前筛选下没有匹配证据</div>';
            } else $("evolution-content").innerHTML = `<h3>已确认版本</h3><div class="timeline-list">${items.map(item => {
                const url = safeUrl(item.url);
                return `${releaseStart(item, "confirmed")}<div class="pick-title">${pair(item.app_key)}${star(item.app_key)}
                    ${versionJump(item, "查看该版")}</div>
                    <div class="timeline-features">${list(item.features).map(feature => `<div class="timeline-feature"><div class="timeline-feature-name">${escapeHtml(feature.feature || featureTitle(feature.feature_key))}</div>${feature.evidence ? `<div class="evidence-text">证据：${escapeHtml(feature.evidence)}</div>` : ""}</div>`).join("") || '<div class="version-no-notes">该版本未披露具体功能证据</div>'}</div>
                    ${url ? `<a class="original-link" href="${escapeHtml(url)}" target="_blank" rel="noopener">查看原始版本记录 ↗</a>` : ""}
                </div></article>`;
            }).join("")}</div>`;
            releaseDirectory("evolution-index", "evolution-feature");
        }

        // 页面内短时复用。时间线保留三个范围，较大的版本列表仅保留一份。
        function recentReads(limit, read = url=>root.App.fetchJson(url)) {
            const reads = new Map();
            const cached = url => {
                const entry = reads.get(url);
                if (entry && Date.now() - entry.time < 60000) return entry.request;
                const request = read(url).catch(error => {
                    if (reads.get(url)?.request === request) reads.delete(url);
                    throw error;
                });
                reads.delete(url);
                reads.set(url, {time: Date.now(), request});
                if (reads.size > limit) reads.delete(reads.keys().next().value);
                return request;
            };
            cached.clear=()=>reads.clear();
            cached.forget=url=>reads.delete(url);
            return cached;
        }
        const readTimeline = recentReads(3);
        const readVersions = recentReads(1);
        const readChannels = recentReads(2);
        function channelAction(key) {
            const app = appFor(key);
            return knownStores.filter(s=>Number(app[s])>0).length>1;
        }
        function setVersionStore(value) {
            const select=$("version-store");
            select.value=value==="all" || knownStores.includes(value) ? value : "app_store";
            // 应用宝仅归档版本号，没有用于功能核对的更新说明。
            const useTags=select.value!=="tencent";
            $("version-feature").parentElement.hidden=!useTags;
            if (!useTags) $("version-feature").value="";
        }
        let channelRequest=0;
        async function showChannels() {
            const key=$("version-app").value;
            if(!key)return;
            const request=++channelRequest;
            const dialog=$("channel-dialog"),body=$("channel-body");
            body.textContent="正在核对各商店版本…";
            if(!dialog.open)dialog.showModal();
            try {
                const data=await readChannels("/api/broker/apps/channels?appKey="+encodeURIComponent(key));
                if(request!==channelRequest||!dialog.open)return;
                if(data?.app_key!==key||!Array.isArray(data.items))throw new Error("版本来源与所选产品不符");
                const sections=data.items.filter(row=>knownStores.includes(row.store)).map(row=>{
                    const link=safeUrl(row.url);
                    const same=row.apple_match?.version;
                    const jump=exactVersion(versionLabel(row.version));
                    return `<section>
                        <h4>${escapeHtml(storeLabel(row.store))}</h4>
                        <div><span class="channel-version">${escapeHtml(versionLabel(row.version)||"无版本号")}</span>
                        <br><time>${formatDate(row.published_at)} · 收录 ${Number(row.total)} 条</time></div>
                        <p class="channel-blurb">${escapeHtml(row.summary||"仅有版本信息，未收录更新说明")}</p>
                        ${same&&exactVersion(versionLabel(same))?`<button type="button" class="channel-same" data-store="app_store" data-number="${escapeHtml(same)}">与 iOS ${escapeHtml(versionLabel(same))} 说明相同 ›</button>`:""}
                        <div class="channel-links"><button type="button" class="terminal-button" data-store="${row.store}" data-number="${escapeHtml(jump)}">${jump?"查看该版":"查看历次更新"}</button>
                        ${link?`<a rel="noopener noreferrer" target="_blank" class="original-link" href="${escapeHtml(link)}">商店原页 ↗</a>`:""}</div>
                    </section>`;
                });
                body.innerHTML=`<div class="pick-title">${pair(key)}</div>
                    <p class="terminal-note">各店分别显示最近收录的一版。同号或相同文案不能证明两端功能一致。</p>
                    <div class="channel-grid">${sections.join("")||"暂无版本记录"}</div>`;
            } catch(error) {
                if(request!==channelRequest||!dialog.open)return;
                readChannels.clear();
                body.innerHTML=errorHtml("商店核对",error)+'<button type="button" class="terminal-button" data-retry>重试</button>';
            }
        }

        const readFullTimeline = recentReads(2, async url=>{
            try {
                return await completeHistory(await readTimeline(url),
                    offset=>root.App.fetchJson(url+"&offset="+offset), timelineFields, 500);
            } catch (error) {
                // 后续页变化时也要丢弃原首屏，否则立即重试仍会用过期边界。
                readTimeline.clear();
                throw error;
            }
        });
        async function timelineFor(featureKey, days, appKey, refresh=false) {
            const url=`/api/broker/apps/features/timeline?featureKey=${encodeURIComponent(featureKey)}&days=${days}&limit=500`;
            if (refresh) {
                readTimeline.forget(url);
                readFullTimeline.forget(url);
            }
            const first=await readTimeline(url);
            if (appKey && truncated(first)) {
                const scoped=await readFullTimeline(url+"&appKey="+encodeURIComponent(appKey));
                return {data:scoped, scoped:true};
            }
            return {data:await readFullTimeline(url), scoped:false};
        }
        async function loadEvolution() {
            clearDirectory("evolution-index");
            if (!state.evolutionKey) {
                $("evolution-content").innerHTML = '<div class="empty">功能目录为空，暂无可查看的功能演进</div>';
                return;
            }
            state.evolutionData = null;
            $("evolution-tools").hidden = $("evolution-tail").hidden = true;
            const requestId = ++serial.evolution;
            $("store-clues").hidden = $("wechat-clues").hidden = true;
            $("evo-stats").replaceChildren();
            $("evolution-summary").textContent = "";
            $("evolution-app-filter").hidden = true;
            $("evolution-content").innerHTML = '<div class="loading">正在读取功能演进…</div>';
            try {
                const result = await timelineFor(state.evolutionKey,state.evolutionDays,state.evolutionAppKey);
                if (requestId !== serial.evolution) return;
                state.evolutionData=result.data;
                state.evolutionScoped=result.scoped;
                $("evolution-tools").hidden=false;
                clearError();
                renderEvolution();
            } catch (error) {
                if (requestId !== serial.evolution) return;
                $("evolution-content").innerHTML = errorHtml("功能演进读取", error);
                $("evolution-summary").textContent = "读取失败";
                const retry = document.createElement("button");
                retry.type = "button";
                retry.className = "terminal-button";
                retry.textContent = "重新读取";
                retry.onclick = loadEvolution;
                $("evolution-content").append(retry);
            }
        }

        function openEvolution(featureKey, appKey) {
            if (!featureKey) return;
            state.evolutionKey = featureKey;
            state.evolutionAppKey = appKey || "";
            $("evolution-feature").value = featureKey;
            $("evolution-days").value="0";
            state.evolutionDays=0;
            $("evolution-search").value="";
            $("evolution-source").value="all";
            activateTab("evolution");
        }

        function versionFeatureMap() {
            const map = new Map();
            state.versionFeatureItems.forEach(item => map.set(versionIdentity(item), list(item.features)));
            return map;
        }

        function filteredVersions() {
            const quality = $("version-quality").value;
            const featureKey = $("version-feature").value;
            const featureIds = new Set(state.versionFeatureItems.map(versionIdentity));
            return state.versionItems.filter(item => {
                if ($("version-broker").value && appFor(item.app_key).broker !== $("version-broker").value) return false;
                if (quality && (item.quality || "undisclosed") !== quality) return false;
                if (featureKey && !featureIds.has(versionIdentity(item))) return false;
                return true;
            }).sort((a, b) => (dateValue(b.published_at) || 0) - (dateValue(a.published_at) || 0));
        }

        let countShown=15, versionsReady=false;
        function pickVersionApp(key) {
            pairSelectors($("version-broker"),$("version-app"),state.catalogApps,key,true);
        }
        function statsBox(id,fields) {
            $(id).innerHTML=fields.map(([name,value])=>`<div class="version-stat"><strong>${escapeHtml(value)}</strong><span>${name}</span></div>`).join("");
        }
        function renderVersions() {
            if (!versionsReady) return;
            const checked = new Set([...$("versions-content").querySelectorAll("[data-version-id]:checked")].map(el=>el.dataset.versionId));
            const remote=state.versionRemote;
            const selected=remote ? state.versionItems : filteredVersions();
            const items=remote ? selected : selectNotes(selected, $("version-search").value, $("version-distinct").checked);
            const stats=remote ? remote.stats : calculateVersionStats(items, new Date());
            const dates=remote ? [stats.newest,stats.oldest].map(dateValue).filter(x=>x!==null) :
                items.map(x=>dateValue(x.published_at)).filter(x=>x!==null);
            const total=remote ? remote.total : items.length;
            const single=!!$("version-app").value;
            statsBox("version-stats",[
                ["距最近更新",dates.length?Math.max(0,Math.floor((Date.now()-Math.max(...dates))/DAY_MS))+" 天":"—"],
                ["近一年收录版本数",stats.count],
                ["最早收录版本发布日期",dates.length?formatDate(Math.min(...dates)):"—"]
            ]);
            if (!exporting) {
                versionExport.disabled = !total;
                versionExport.textContent = $("version-distinct").checked ? "逐版导出（含合并项）" : "导出逐版 CSV";
            }
            $("version-total").textContent=total+" 条"+(total>countShown ? " · 已显示 "+countShown+" 条":"")+
                (single && $("version-store").value!=="all" && stats.averageDays!==null?" · 平均间隔 "+stats.averageDays.toFixed(1)+" 天":"");
            const more=$("more-versions");
            more.hidden=total<=countShown;
            more.textContent="加载更多（还剩 "+Math.max(0,total-countShown)+" 条）";
            more.onclick=moreVersions;
            $("compare-versions").disabled=true;
            const features=versionFeatureMap();
            $("versions-content").innerHTML=items.slice(0,countShown).map(item=>{
                const k=escapeHtml(item.app_key);
                const clues=list(item.store_hints).map(h=>({...h, hint:true, label:h.label+" · 待核实",
                    evidence:list(h.quotes).join(" / ")}));
                const tags=item.match ? [item.match] : features.get(versionIdentity(item)) || [...list(item.disclosures), ...clues];
                const links=tags.map(f=>`<button class="version-feature-tag" type="button" data-feature-key="${escapeHtml(f.feature_key||f.key)}" data-app-key="${k}">${escapeHtml(f.label||f.feature)}</button>`).join("");
                const check = `<label><input type="checkbox" data-version-id="${Number(item.id)}" ${checked.has(String(item.id))?"checked":""}> 对比</label>`;
                return `${releaseStart(item, "version", check)}<div class="pick-title">${pair(item.app_key)}${star(item.app_key)}
                    <button class="terminal-button" data-action="start" data-key="${k}">功能对比</button></div>
                    ${links?'<div class="version-feature-tags">'+links+'</div>':""}
                    ${storeCard(item,single,tags)}</div></article>`;
            }).join("") || '<div class="empty">当前条件下暂无版本记录</div>';
            releaseDirectory("versions-index", "version-broker");
            versionSelection();
        }
        function selectedVersions(){
            return [...$("versions-content").querySelectorAll("[data-version-id]:checked")].map(input=>
                state.versionItems.find(item=>String(item.id)===input.dataset.versionId));
        }
        function versionSelection() {
            const selected=selectedVersions();
            $("compare-versions").disabled=selected.length!==2;
            $("versions-content").querySelector(".inline-diff")?.remove();
            if(selected.length===2){
                const button = document.createElement("button");
                button.type="button";
                button.className="terminal-button inline-diff";
                button.textContent="版本对比";
                button.onclick=compareVersions;
                $("versions-content").querySelectorAll("[data-version-id]:checked")[1].closest(".release-when").append(button);
            }
            const valid=new Set(state.versionItems.filter(item=>!selected.length||item.app_key===selected[0].app_key).map(x=>String(x.id)));
            for(const input of $("versions-content").querySelectorAll("[data-version-id]")){
                input.disabled=!input.checked&&(selected.length===2||!valid.has(input.dataset.versionId));
            }
        }
        function compareVersions() {
            const rows=selectedVersions();
            if(rows.length!==2||rows[0].app_key!==rows[1].app_key)return;
            $("diff-text").innerHTML=pair(rows[0].app_key)+rows.map(r=>`<section><h4>${escapeHtml(storeLabel(r.store))} · ${escapeHtml(versionLabel(r.version||r.version_code))} · ${formatDate(r.published_at)}</h4>
                <p class="store-notes">${escapeHtml(r.summary||"未披露更新说明")}</p></section>`).join("");
            $("diff-dialog").showModal();
        }

        const versionLimit = 30;
        let basePage, searchTimer, activeSearch, exporting;
        const versionExport = $("version-export");
        versionExport.hidden = !!document.querySelector("[data-preview]");
        function resetExport() {
            exporting?.abort();
            exporting = null;
            versionExport.disabled = true;
            versionExport.textContent = "导出逐版 CSV";
        }
        async function exportVersions() {
            if (!versionsReady || exporting || versionExport.hidden || versionExport.disabled) return;
            const task = exporting = new AbortController();
            const url = ledgerExportPath(filteredUrl(versionScope()));
            const label = versionExport.textContent;
            versionExport.disabled = true;
            versionExport.textContent = "正在导出…";
            try {
                const res = await root.fetch(url, {signal:task.signal, credentials:"same-origin",
                    cache:"no-store", redirect:"error"});
                if (!res.ok || !/^text\/csv\b/i.test(res.headers.get("Content-Type") || "")) {
                    throw new Error("请核对登录状态和交易终端权限后重试");
                }
                const rows = Number(res.headers.get("X-Export-Rows"));
                if (!Number.isSafeInteger(rows) || rows < 1) throw new Error("记录已变化，请刷新后再试");
                const file = await res.blob();
                if (!file.size) throw new Error("文件为空，请重试");
                if (exporting !== task) return;
                saveCsv(file, "APP版本演进-" + rows + "条");
                clearError();
            } catch (error) {
                if (exporting === task) showError("版本导出失败 · " + error.message);
            } finally {
                if (exporting === task) {
                    exporting = null;
                    versionExport.textContent = label;
                    versionExport.disabled = false;
                }
            }
        }
        function versionScope() {
            const query = new URLSearchParams({days:"0", limit:String(versionLimit)});
            query.set("store",$("version-store").value==="all"?"tracked":$("version-store").value);
            if ($("version-app").value) {
                query.set("appKey",$("version-app").value);
                query.set("adjacent","true");
            } else if ($("version-broker").value) query.set("broker",$("version-broker").value);
            return "/api/broker/apps?"+query;
        }
        function filteredUrl(url) {
            const query = new URLSearchParams();
            for (const [key, name] of [["q","search"],["quality","quality"],["featureKey","feature"]]) {
                const value=$("version-"+name).value.trim();
                if (value) query.set(key,value);
            }
            if ($("version-distinct").checked) query.set("collapse","true");
            return query.size ? url+"&"+query : url;
        }
        function hasLocalPage(url) {
            return basePage?.url === url && Date.now()-basePage.time < 60000 && basePage.data.total <= versionLimit;
        }
        async function loadVersions() {
            resetExport();
            root.clearTimeout(searchTimer);
            activeSearch?.abort();
            updateUrl();
            countShown=15;
            const appKey = $("version-app").value;
            const featureKey = $("version-feature").value;
            $("read-channels").hidden=!appKey||!channelAction(appKey);
            const requestId = ++serial.versions;
            const url = versionScope();
            $("show-evidence").parentElement.hidden = !appKey;
            const key=JSON.stringify([url,featureKey]);
            if (hasLocalPage(url) && !state.versionRemote && state.versionLoadedKey===key) {
                versionsReady=true;
                renderVersions();
                return;
            }
            versionsReady=false;
            clearDirectory("versions-index");
            $("version-stats").replaceChildren();
            $("version-total").textContent = "";
            $("more-versions").hidden = $("compare-versions").disabled = true;
            $("more-versions").disabled=false;
            $("versions-content").innerHTML = '<div class="loading">正在读取版本台账…</div>';
            try {
                const first = hasLocalPage(url) ? basePage.data : await readVersions(url);
                if (requestId !== serial.versions) return;
                checkPage(first,0,versionLimit,ledgerFields);
                if (basePage?.data!==first) basePage={url,data:first,time:Date.now()};
                let page=first, timeline=null, remote=null;
                if (first.total > versionLimit) {
                    const next=filteredUrl(url);
                    if (url!==next) {
                        activeSearch=new AbortController();
                        page=await root.App.fetchJson(next,{signal:activeSearch.signal,cache:'no-store'});
                        if (requestId !== serial.versions) return;
                        checkPage(page,0,versionLimit,ledgerFields);
                    }
                    remote={url:next, stats:page.stats, total:page.total};
                } else if (featureKey) {
                    timeline=(await timelineFor(featureKey,0,appKey)).data;
                    if (requestId !== serial.versions) return;
                }
                state.versionItems = page.items.slice();
                state.versionRemote = remote;
                state.versionFeatureItems = versionMatches(timeline, featureTitle(featureKey));
                state.versionLoadedKey = key;
                versionsReady = true;
                clearError();
                renderVersions();
            } catch (error) {
                if (requestId !== serial.versions) return;
                $("versions-content").innerHTML = errorHtml("版本演进读取", error);
                $("version-stats").replaceChildren();
                $("version-total").textContent = "—";
                retryVersionPage();
            }
        }
        function retryVersionPage() {
            const button=$("more-versions");
            button.hidden=false;
            button.textContent="从头重新读取";
            button.onclick=()=>{readVersions.clear(); basePage=null; loadVersions();};
        }
        async function moreVersions() {
            if (!versionsReady) return;
            const remote=state.versionRemote;
            if (!remote || countShown+15 <= state.versionItems.length || remote.total===state.versionItems.length) {
                countShown+=15;
                renderVersions();
                return;
            }
            const id=serial.versions;
            const button=$("more-versions");
            button.disabled=true;
            button.textContent="正在读取…";
            const offset=state.versionItems.length-1;
            try {
                const page=await root.App.fetchJson(remote.url+"&offset="+offset);
                if (id!==serial.versions) return;
                checkPage(page,offset,versionLimit,ledgerFields,{total:remote.total,items:state.versionItems});
                state.versionItems.push(...page.items.slice(1));
                countShown+=15;
                clearError();
                renderVersions();
            } catch (error) {
                if (id!==serial.versions) return;
                showError("版本读取中断 · "+error.message);
                retryVersionPage();
            } finally {
                if (id===serial.versions) button.disabled=false;
            }
        }
        function searchVersions() {
            resetExport();
            root.clearTimeout(searchTimer);
            updateUrl();
            if (hasLocalPage(versionScope())) return loadVersions();
            ++serial.versions;
            activeSearch?.abort();
            versionsReady=false;
            $("more-versions").hidden=true;
            $("compare-versions").disabled=true;
            $("version-total").textContent="正在搜索全部版本…";
            searchTimer=root.setTimeout(loadVersions,250);
        }

        function storeCard(row,single,tags) {
            const quality = row.quality === "duplicate" ? "重复说明 · 不视为新增" :
                QUALITY_LABEL[row.notes_quality || row.quality] || "待核对";
            const link = safeUrl(row.url);
            const ledger = row.previous === undefined ? state.versionItems : row.previous ? [row,row.previous] : [];
            const comparison = single && previousDisclosure(row, ledger);
            const history = list(row.revisions);
            const hints = tags.filter(f=>f.hint);
            const quotes = list(row.disclosures).filter(q=>tags.some(f=>(f.feature_key||f.key)===q.key));
            const qualityClass = row.quality === "duplicate" ? "duplicate" : row.notes_quality || row.quality || "undisclosed";
            return '<span class="quality-badge quality-' + escapeHtml(qualityClass) + '">' + escapeHtml(quality) + '</span>' +
                (row.archived_only && row.store==="app_store" ? '<span class="quality-badge" title="补录自商店版本历史，尚未经过模型抽取">历史补录</span>' : '') +
                ($("show-logs").checked ? '<p class="store-notes">' + escapeHtml(row.summary || "未披露更新说明") + '</p>' : '') +
                (single && !$("show-evidence").checked ? "" : hints.map(h=>'<p class="store-quote"><strong>'+escapeHtml(h.label)+'</strong> · '+escapeHtml(h.evidence)+'</p>').join("") +
                    quotes.map(q=>'<p class="store-quote"><strong>'+escapeHtml(q.label)+'</strong> · '+escapeHtml(q.quote)+'</p>').join("") +
                    (single && row.store==="app_store" && !quotes.length && !hints.length ? '<p class="terminal-note">暂无可对照的原文引句，具体功能待核实。</p>' : "")) +
                (!single ? '<button type="button" class="terminal-button" data-action="versions" data-key="' + escapeHtml(row.app_key) + '" data-store="' + escapeHtml(row.store) + '">查看历次更新</button>' : comparison ? '<details class="version-notes store-previous"><summary>' +
                    escapeHtml(comparison.result[0]) + '</summary><p>' + escapeHtml(comparison.previous) +
                    '</p><strong>' + escapeHtml(comparison.result.slice(1).join(" ")) + '</strong></details>' :
                    '<p class="terminal-note">暂无可确定先后顺序的同店较早版本。</p>') +
                (history.length ? '<details class="version-notes"><summary>说明修订记录 · ' + history.length + '</summary>' +
                    history.map(h => '<p>' + formatDate(h.observed_at) + ' 观察到 · ' +
                        escapeHtml(h.notes || "未披露") + '</p>').join("") + '</details>' : "") +
                (single ? '<p class="terminal-note">最近观察 ' + formatDate(row.observed_at) + '</p>' : '') +
                (link ? '<a class="original-link" rel="noopener" target="_blank" href="' +
                    escapeHtml(link) + '">核对商店原文 ↗</a>' : "");
        }
        let matrixRequest, catalogRequest;
        async function activateTab(tab) {
            if (!VALID_TABS.has(tab)) return;
            if (tab !== "versions" && exporting) resetExport();
            clearError();
            state.tab = tab;
            document.querySelectorAll(".terminal-tabs [data-tab]").forEach(button => {
                const active = button.dataset.tab === tab;
                button.classList.toggle("active", active);
                button.setAttribute("aria-selected", String(active));
                button.tabIndex = active ? 0 : -1;
            });
            VALID_TABS.forEach(name => { $(`panel-${name}`).hidden = name !== tab; });
            updateUrl();
            if (tab === "archive") return root.AppArchive.load();
            try {
                await catalogReady();
                fetchFollows();
                if (state.tab !== tab) return;
                if (tab === "matrix") {
                    matrixRequest ||= root.App.fetchJson("/api/broker/apps/features/matrix?days=0&compact=true");
                    state.matrixData = await matrixRequest;
                    if (state.tab === tab) {
                        featurePicker("matrix-feature",state.marginOnly,view("matrix"));
                        renderMatrix();
                    }
                    return;
                }
            } catch (error) {
                matrixRequest = null;
                if (state.tab === tab) showError("数据读取失败，请重新点击标签重试 · " + error.message);
                return;
            }
            if(tab==="watch")renderWatch();
            else if(tab==="compare"){renderComparePicker();if(comparing)loadCompare();}
            else if (tab === "evolution") loadEvolution();
            else if (tab === "versions") loadVersions();
        }

        function bindEvents() {
            bindDirectory();
            $("versions-content").onchange=versionSelection;
            $("compare-versions").onclick=compareVersions;
            for(const id of ["show-logs","show-evidence"]) $(id).onchange=renderVersions;
            const tabs = document.querySelector(".terminal-tabs");
            tabs.addEventListener("keydown", event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                const buttons = [...tabs.querySelectorAll("button[data-tab]:enabled")];
                const current = buttons.indexOf(event.target);
                if (current < 0) return;
                event.preventDefault();
                const next = current + (event.key === "ArrowRight" ? 1 : -1);
                const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
                    (next + buttons.length) % buttons.length;
                buttons[index].focus();
                activateTab(buttons[index].dataset.tab);
            });
            tabs.addEventListener("click", event => {
                const button = event.target.closest("button[data-tab]");
                if (button) activateTab(button.dataset.tab);
            });
            for (const tab of ["matrix","compare"]) {
                $(tab+"-android").onchange=event=>{
                    sourceFilter(tab,event.target.checked);
                    if (tab==="matrix") state.collapsed.delete("margin");
                    $(tab+"-margin-only").dispatchEvent(new Event("change"));
                };
            }
            $("matrix-margin-only").addEventListener("change", event => {
                state.marginOnly = event.target.checked;
                featurePicker("matrix-feature",state.marginOnly,view("matrix"));
                updateUrl();
                state.page=0;
                renderMatrix();
            });
            $("matrix-feature").onchange=()=>{
                state.page=0;
                updateUrl();
                const selected=featureMap().get($("matrix-feature").value);
                if (selected) state.collapsed.delete(selected.domain);
                renderMatrix();
            };
            $("matrix-compare").onclick=()=>matrixCompare(matrixGroup,$("matrix-feature").value);
            $("picks-apps").onclick=event=>{
                const remove=event.target.closest("[data-remove-pick]");
                if (!remove) return;
                picked.delete(remove.dataset.removePick);
                updatePicks();
            };
            $("picks-clear").onclick=()=>{picked.clear();updatePicks();};
            $("picks-compare").onclick=()=>matrixCompare([...picked],$("matrix-feature").value);
            $("matrix-export").onclick=()=>{
                if (!matrixRange?.features.length) return;
                const data=view("matrix");
                downloadCsv(matrixCsv(data,matrixRange.apps,matrixRange.features),data.android?"安卓两融矩阵":"券商APP功能矩阵");
            };
            $("matrix-jump").onchange=event=>{state.page=Number(event.target.value);renderMatrix();};
            $("matrix-sort").onchange=event=>{state.matrixSort=event.target.value;state.page=0;renderMatrix();};
            $("matrix-content").addEventListener("click", event => {
                const pick=event.target.closest("[data-pick]");
                if (pick) {
                    const key=pick.dataset.pick;
                    if (picked.has(key)) picked.delete(key);
                    else if (picked.size<4) picked.add(key);
                    updatePicks();
                    return;
                }
                const filter=event.target.closest("[data-row-focus]");
                if (filter) {
                    const select=$("matrix-feature");
                    select.value=select.value===filter.dataset.rowFocus ? "" : filter.dataset.rowFocus;
                    select.dispatchEvent(new Event("change"));
                    select.focus();
                    return;
                }
                const domain = event.target.closest(".domain-toggle");
                if (domain) {
                    const key = domain.dataset.domain;
                    if (state.collapsed.has(key)) state.collapsed.delete(key); else state.collapsed.add(key);
                    renderMatrix();
                    return;
                }
                const cell = event.target.closest(".term-cell");
                if (cell) openCell(cell,"matrix");
            });
            const inspect=root.AppDisclosureHistory?.create($("reading-dialog"), async (feature,refresh)=>{
                const result=await timelineFor(feature,0,"",refresh);
                return result.data;
            },downloadCsv,csvCell);
            $("compare-content").addEventListener("click", event => {
                const history=event.target.closest("[data-history]");
                if (history && inspect) {
                    const key=history.dataset.history;
                    if (comparing && state.tab==="compare" && featureMap().has(key))
                        inspect(key,featureTitle(key),compareApps(),$("compare-android").checked);
                    return;
                }
                const cell = event.target.closest(".term-cell");
                if (cell) openCell(cell,"compare");
            });
            $("matrix-material").onchange=renderMatrix;
            $("matrix-search").oninput = () => { state.page = 0; renderMatrix(); };
            $("matrix-prev").onclick = () => { state.page--; renderMatrix(); };
            $("matrix-next").onclick = () => { state.page++; renderMatrix(); };
            const search = $("compare-search");
            search.oninput = renderComparePicker;
            search.onkeydown = e => {
                if (e.isComposing) return;
                if (e.key === "Enter") $("compare-app-picker").querySelector('[data-action="add"]')?.click();
                if (e.key === "Escape") { search.value = ""; renderComparePicker(); }
            };
            $("compare-run").onclick = () => selectApps([]);
            $("compare-scope").addEventListener("change", event => { state.compareScope = event.target.value; updateUrl(); renderCompare(); });
            $("compare-margin-only").onchange=()=>{
                featurePicker("compare-feature",$("compare-margin-only").checked);
                updateUrl();
                renderCompare();
            };
            $("compare-feature").onchange=()=>{ updateUrl(); renderCompare(); };
            $("compare-export").addEventListener("click", () => {
                const data=view("compare");
                if (!data) return;
                const features=rankedRows(data,compareFeatures(data),compareApps());
                downloadCsv(buildCompareCsv({...data, features},compareApps()), data.android?"安卓两融对比":"券商APP功能对比");
            });
            $("evolution-search").oninput=() => renderEvolution();
            $("evolution-source").onchange=$("evolution-distinct").onchange=() => renderEvolution();
            $("evolution-more").onclick=() => { evolutionShown+=12; renderEvolution(true); };
            $("evolution-export").onclick=() => {
                if (!state.evolutionData) return;
                const label = featureTitle(state.evolutionKey);
                downloadCsv(evolutionCsv(selectedEvolution(), label, appFor), "功能演进-"+label);
            };
            $("evolution-feature").addEventListener("change", event => {
                state.evolutionKey = event.target.value;
                loadEvolution();
                updateUrl();
            });
            $("evolution-days").addEventListener("change", event => { state.evolutionDays = Number(event.target.value); loadEvolution(); updateUrl(); });
            $("evolution-app").onchange = () => {
                state.evolutionAppKey = $("evolution-app").value;
                updateUrl();
                if (!state.evolutionData || state.evolutionScoped || truncated(state.evolutionData)) loadEvolution();
                else renderEvolution();
            };
            $("evolution-app-clear").onclick = () => {
                $("evolution-app").value = "";
                $("evolution-app").onchange();
            };
            $("version-app").addEventListener("change", () => {
                // A jump targets the previous product's release. Retain a keyword, not that version.
                if (exactVersion($("version-search").value)) $("version-search").value="";
                loadVersions();
            });
            $("version-store").onchange=()=>{
                setVersionStore($("version-store").value);
                if(exactVersion($("version-search").value))$("version-search").value="";
                loadVersions();
            };
            $("read-channels").onclick=showChannels;
            $("channel-body").onclick=event=>{
                if(event.target.closest("[data-retry]"))return showChannels();
                const button=event.target.closest("button[data-store]");
                if(!button)return;
                $("channel-dialog").close();
                setVersionStore(button.dataset.store);
                $("version-search").value=versionLabel(button.dataset.number);
                $("version-feature").value=$("version-quality").value="";
                $("version-distinct").checked=false;
                loadVersions();
            };
            $("version-feature").addEventListener("change",loadVersions);
            $("version-quality").onchange = $("version-distinct").onchange = loadVersions;
            versionExport.onclick = exportVersions;
            $("version-search").oninput = searchVersions;
            $("versions-content").addEventListener("click", event => {
                const tag = event.target.closest(".version-feature-tag");
                if (tag) openEvolution(tag.dataset.featureKey, tag.dataset.appKey);
            });
        }

        function catalogReady() {
            if (!catalogRequest) catalogRequest = initCatalog().catch(error => {
                catalogRequest = null;
                throw error;
            });
            return catalogRequest;
        }
        async function initCatalog() {
            const catalog = await root.App.fetchJson("/api/broker/apps/catalog?lite=true");
            state.catalogApps = list(catalog.apps).map(normalizeApp);
            state.features = list(catalog.features);
            state.domains = list(catalog.domains);
            state.features.sort((a,b) => Number(b.domain === "margin") - Number(a.domain === "margin"));
            state.catalogApps.forEach(app => state.appMap.set(app.app_key, app));
            for (const app of state.catalogApps) {
                $("evolution-app").add(new Option([app.broker,app.app_name].filter((x,i,a)=>x && a.indexOf(x)===i).join(" · "),app.app_key));
            }
            const appKey = state.appMap.has(params.get("appKey")) ? params.get("appKey") : "";
            const featureKey = featureMap().has(params.get("featureKey")) ? params.get("featureKey") : "";
            if (state.tab === "evolution") state.evolutionAppKey = appKey;
            state.compareKeys = [...new Set(state.compareKeys.filter(key => state.appMap.has(key)))];
            if (!featureMap().has(state.evolutionKey)) state.evolutionKey = state.features[0]?.feature_key || "";
            $("evolution-days").value = String(state.evolutionDays);
            $("evolution-feature").innerHTML = state.features.map(feature => `<option value="${escapeHtml(feature.feature_key)}">${escapeHtml(feature.label)}</option>`).join("");
            $("evolution-feature").value = state.evolutionKey;
            const android=params.get("store")==="xiaomi";
            const margin = state.tab === "compare" && (params.get("margin")==="1" || android);
            sourceFilter("compare",state.tab==="compare" && android);
            $("compare-margin-only").checked=margin;
            featurePicker("compare-feature",margin);
            if (state.tab === "compare") {
                const scope = params.get("scope");
                if ([...$("compare-scope").options].some(o=>o.value===scope)) {
                    state.compareScope=$("compare-scope").value=scope;
                }
                if (!margin || featureMap().get(featureKey)?.domain==="margin") $("compare-feature").value=featureKey;
            }
            if (state.tab==="matrix") {
                $("matrix-margin-only").checked=params.get("margin")==="1";
                sourceFilter("matrix",android);
                featurePicker("matrix-feature",state.marginOnly);
                if (!state.marginOnly || featureMap().get(featureKey)?.domain==="margin") $("matrix-feature").value=featureKey;
            }
            $("version-store").parentElement.hidden=!state.catalogApps.some(a=>a.xiaomi||a.tencent) && !params.has("store");
            $("version-feature").innerHTML = '<option value="">全部进阶功能</option>' + state.features.map(feature => `<option value="${escapeHtml(feature.feature_key)}">${escapeHtml(feature.label)}</option>`).join("");
            pickVersionApp(state.tab === "versions" ? appKey : "");
            if (state.tab === "versions") {
                $("version-feature").value=featureKey;
                setVersionStore(params.get("store"));
                const version=versionLabel(params.get("version"));
                if (exactVersion(version)) $("version-search").value=version;
            }
            if(state.compareKeys.length<2)comparing=false;
            updateUrl();
            renderComparePicker();
            clearError();
        }
        bindEvents();
        activateTab(state.tab);
    }

    return {
        mount, pairSelectors, comparisonKind, previousDisclosure, selectNotes, versionMatches,
        evolutionRows, evolutionCsv, evidenceGroups, truncated, evidenceCount, completeHistory,
        coveredCount, rankProducts, rankedRows, androidView, matrixCsv, comparisonLabel, versionLabel,
        calculateVersionStats,
        buildCompareCsv, csvCell, ledgerExportPath,
        versionIdentity,
        cellState,
        normalizeApp,
        appLabel,
        safeUrl,
        formatDate,
    };
});
