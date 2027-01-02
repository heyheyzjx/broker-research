/* 管理概览只在进入页签和手动刷新时取数。 */
window.Operations = (() => {
    const el = id => document.getElementById(id);
    const states = {partial: "部分更新", ok: "成功", failed: "失败", busy: "上批运行中", skipped: "跳过", unknown: "暂无记录"};
    const clock = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    const time = value => value && Number.isFinite(Date.parse(value)) ? clock.format(new Date(value)) : "—";
    function add(parent, tag, text, cls = "") {
        const node = document.createElement(tag);
        node.className = cls;
        node.textContent = text;
        parent.append(node);
        return node;
    }
    function card(label, value, note, warn = false) {
        const box = add(el("ops-cards"), "article", "", "card");
        add(box, "h3", label);
        add(box, "b", value, warn ? "attention" : "");
        add(box, "p", note);
    }
    function summary(t) {
        if (t.empty === "True") return "精选快照为空";
        if (t.projected != null) return "投影 " + t.projected;
        if (t.total != null) return "共 " + t.total + "，新增 " + t.created;
        if (t.features != null) return "功能 " + t.features;
        if (t.industries != null) return "行业 " + t.industries;
        return t.date || "—";
    }
    function taskRows(tasks, warnings) {
        const body = el("task-rows");
        let ok = 0, failed = 0, partial = 0;
        for (const t of tasks || []) {
            const counts = t.today || {};
            const n = (counts.ok || 0) + (counts.failed || 0) + (counts.partial || 0);
            if (!t.heartbeat) {
                ok += counts.ok || 0;
                failed += counts.failed || 0;
                partial += counts.partial || 0;
            }
            const issue = t.late || t.status === "partial" || t.status === "failed" || (t.status === "ok" && t.empty === "True");
            if (issue) warnings.push(t.name + (t.late ? "超时" : states[t.status] && t.status !== "ok" ? states[t.status] : "快照为空"));
            const row = body.insertRow();
            for (const value of [t.name, (t.late ? "超时 · " : "") + states[t.status],
                n ? (counts.ok || 0) + " / " + n : "—", (counts.skipped || 0) + " / " + (counts.busy || 0),
                time(t.finished), time(t.last_ok), summary(t)]) row.insertCell().textContent = value;
            if (issue) row.cells[1].className = "attention";
        }
        if (!tasks?.length) body.insertRow().insertCell().textContent = "任务记录不可用";
        card("今日业务任务成功率", ok + failed + partial ? (100 * ok / (ok + failed + partial)).toFixed(1) + "%" : "暂无统计",
            "成功 " + ok + " 次 · 失败 " + failed + " 次" + (partial ? " · 部分更新 " + partial + " 次" : "") + "（不含调度心跳）", failed + partial > 0);
    }
    const failureText = (counts) => {
        const labels = {connection:"连接异常", timeout:"超时", auth:"认证失败", quota:"限流或额度不足",
            upstream:"上游异常", format:"格式异常", internal:"内部异常", unrecorded:"未记录", other:"其他"};
        return Object.entries(counts || {}).map(([key,n]) => {
            const label = /^http_[345][0-9]{2}$/.test(key) ? "HTTP " + key.slice(5) : labels[key] || "其他";
            return label + " " + n;
        }).join("　");
    };
    function localReview(box) {
        const panel = add(box, "details", "", "ops-local");
        add(panel, "summary", "核对失败版本与同版结果");
        const status = add(panel, "p", "只读核对，不访问模型网关。");
        status.setAttribute("role", "status");
        const content = add(panel, "div");
        const endpoint = "/api/admin/operations/features/local";
        let working = false;
        panel.ontoggle = async () => {
            if (!panel.open || working) return;
            working = true;
            content.replaceChildren();
            status.textContent = "正在核对商店、版本、材料和功能原句…";
            try {
                const data = await App.fetchJson(endpoint);
                if (!panel.isConnected) return;
                const n = data.totals;
                if (!n.failed) {
                    status.textContent = "当前没有抽取失败的版本。";
                    return;
                }
                status.textContent = "失败 " + n.failed + " 条 · 有更新说明 " + n.withNotes + " 条 · 其中有原文线索 " +
                    n.signals + " 条（含两融 " + n.margin + " 条）。线索可以回查，不计入抽取成功数。";
                add(content, "p", failureText(data.reasons));
                const grid = add(content, "div", "", "quality-summary");
                for (const [key, title, note] of [
                    ["verified","可复用","同一产品、日期和版本，材料与已完成结果吻合"],
                    ["model","待抽取","有具体说明，未找到可直接复用的结果"],
                    ["generic","说明笼统","只有套话或本版未披露具体操作"],
                    ["review","需复核","身份、材料或既有结果需核对，保留原记录"]
                ]) {
                    const item = add(grid, "div");
                    add(item, "b", title + "　" + n[key]);
                    add(item, "small", note);
                }
                if (data.batch && data.digest) {
                    const start = add(content, "button", "复用 " + data.batch + " 条已核对结果", "mini-btn");
                    const detail = "本批 " + data.batch + " 条里有 " + data.empty + " 条已确认为空结果，可补回 " +
                        data.features + " 个功能记录。仅补回结果，不请求模型，不修改商店原文。";
                    add(content, "p", detail);
                    start.onclick = async () => {
                        if (working || !confirm(detail + " 是否继续？")) return;
                        working = true;
                        start.disabled = true;
                        status.textContent = "正在重新核对这批版本…";
                        try {
                            const saved = await App.fetchJson(endpoint, {method:"POST",headers:{"X-Feature-Reuse":data.digest}});
                            if (!panel.isConnected) return;
                            content.replaceChildren();
                            status.textContent = "已复用 " + saved.applied + " 条，其中空结果 " + saved.empty +
                                " 条，补回 " + saved.features + " 个功能记录。请刷新概览核对剩余量。";
                        } catch (error) {
                            if (!panel.isConnected) return;
                            content.replaceChildren();
                            status.textContent = error.status===409 ? "台账已变化或任务正在执行，请收起后重新核对。" :
                                "暂时无法确认结果，请刷新概览后重新核对。";
                        } finally { working = false; }
                    };
                }
                const scroll = add(content, "div", "", "ops-scroll");
                const table = add(scroll, "table", "", "adm-table");
                table.setAttribute("aria-label", "各产品的失败记录");
                const header = table.createTHead().insertRow();
                const fields = [["broker","券商"],["name","APP"],["failed","失败"],["verified","可复用"],
                    ["model","待抽取"],["generic","笼统"],["review","需复核"],["signals","原文线索"],["margin","含两融"],["reasons","失败原因"]];
                fields.forEach(([,label]) => { add(header, "th", label).scope = "col"; });
                const body = table.createTBody();
                for (const group of data.groups) {
                    const row = body.insertRow();
                    for (const [key] of fields) row.insertCell().textContent = key === "reasons" ? failureText(group.reasons) : group[key];
                }
            } catch {
                content.replaceChildren();
                status.textContent = "无法读取失败版本，请收起后重新核对。";
            } finally { working = false; }
        };
    }
    function modelPanel(m, apps) {
        const box = el("ops-model");
        add(box, "h3", "APP 文字抽取");
        if (!m) {
            add(box, "p", "暂时无法读取网关状态，已停用模型重试。");
            localReview(box);
            return;
        }
        const retry = add(box, "button", m.requested ? "等待重试" : "重试失败版本", "btn-primary");
        const grid = add(box, "div", "", "quality-summary");
        function metric(title, value, note) {
            const slot = add(grid, "div", "");
            add(slot, "small", title);
            add(slot, "strong", value);
            add(slot, "small", note);
        }
        const status = {online:"可达",quota:"请求受限",offline:"连接失败",stale:"探测过期",auth:"认证失败",http:"响应异常",config:"配置不完整",unlisted:"未列出指定模型"};
        metric("网关连接", status[m.gateway] || "未知", "模型清单检查 " + time(m.checked));
        metric("自动任务", m.worker_tick ? time(m.worker_tick) : "等待运行",
            "最近自动推理成功 " + (m.last_auto_inference ? time(m.last_auto_inference) : "暂无记录"));
        if (m.verification) metric("订阅推理验证", m.verification === "ok" ? "原句核验通过" : "未通过",
            time(m.verified_at) + " · 验证请求不写入功能");
        metric("待处理 / 失败", apps ? apps.pending + " / " + apps.failed : "—",
            apps ? "处理中 " + apps.processing + " 个版本" : "台账不可用");
        const limited = Number.isInteger(m.limit) && m.limit > 0;
        metric("今日文字请求", limited ? m.used + " / " + m.limit : m.used + " 次",
            limited ? "北京时间零点重置" : "不设每日上限，按北京时间统计");
        metric("最近一批", m.finished ? "完成 " + m.completed + " · 失败 " + m.failed + (Number(m.reused) > 0 ? " · 其中复用 " + m.reused : "") : "暂无记录",
            m.finished ? (m.trigger === "manual" ? "手动 " : "自动 ") + time(m.finished) : "网关可达仅代表连接正常");
        if (m.auto_error) add(box, "p", "上次自动推理异常 " + failureText({[m.auto_error]:1}).replace(/ 1$/, "") +
            " · " + time(m.auto_attempted), "attention");
        if (Number(m.held)) add(box,"p","历史版本保留 " + m.held + " 份复核标记。材料未变时跳过重复请求。");
        const reasons = failureText(apps?.reasons);
        if (reasons) add(box, "p", reasons, "attention");
        const hint = m.pause ? "故障退避中，约 " + Math.ceil(m.pause/60) + " 分钟后可重试" :
            limited && m.used >= m.limit ? "今日额度已用完" : m.requested ? "已登记，等待下一轮检查" :
            m.busy ? "正在检查或处理" : m.gateway !== "online" ? "等待网关恢复" : "";
        const msg = add(box, "p", hint || "每 5 分钟检查一次，恢复后自动补处理。每批最多 " + m.size +
            (limited ? " 个版本，手动重试共用今日额度。" : " 个版本，遇到限流会暂停。"));
        msg.setAttribute("role","status");
        retry.disabled = Boolean(hint) || !apps?.failed;
        retry.onclick = async () => {
            if (!confirm("下一轮最多重试 " + Math.min(m.size, apps.failed, limited ? m.limit - m.used : m.size) + " 个失败版本，可能产生模型费用。继续吗？")) return;
            retry.disabled = true;
            try {
                await App.fetchJson("/api/admin/operations/features/retry", {method:"POST",headers:{"X-Feature-Retry":"confirm"}});
                msg.textContent = "已登记，下一轮检查时重试。15 分钟内未执行将自动取消。";
            } catch {
                msg.textContent = "未能确认重试，请刷新查看当前状态。";
            }
        };
        if (!apps || apps.failed) localReview(box);
    }
    function wechatPanel(stats, enabled) {
        const box = el("ops-wechat");
        box.hidden = !enabled;
        if (!enabled) return;
        add(box, "h3", "公众号功能线索");
        if (!stats) return add(box, "p", "公开池快照暂不可用，交易终端仅核对精选。");
        const grid = add(box, "div", "", "quality-summary");
        const n = key => stats[key] || 0;
        const values = [
            ["公开池", n("total") + " 篇", "有可读正文 " + n("body") + " 篇"],
            ["未进入匹配", (n("invalid")+n("duplicate")+n("excluded")) + " 篇",
                "链接不完整 " + n("invalid") + " · 重复 " + n("duplicate") + " · 例行或不确定 " + n("excluded")],
            ["未形成线索", (n("no_feature")+n("unmatched")+n("insufficient")) + " 篇",
                "无功能词 " + n("no_feature") + " · 归属不明 " + n("unmatched") + " · 证据不足 " + n("insufficient")],
            ["待核实线索", n("clues") + " 条", "来自 " + n("accepted") + " 篇 · " + time(stats.updated)],
        ];
        for (const [key, value, note] of values) {
            const slot = add(grid, "div", "");
            add(slot, "small", key);
            add(slot, "strong", value);
            add(slot, "small", note);
        }
        const review = n("review_limit") ? "今日请求 " + n("review_used") + " / " + n("review_limit") +
            " · 本轮失败 " + n("review_errors") : "复核已关闭";
        add(box, "p", "相邻原句候选 " + n("candidates") + " 条 · 模型" + review);
    }
    function render(d) {
        const warnings = d.errors.map(x => x + "不可用");
        const {apps, selected, backup} = d;
        card("主站服务", d.database && d.redis ? "连接正常" : "部分异常",
            "API 正常 · 数据库 " + (d.database ? "正常" : "异常") + " · Redis " + (d.redis ? "正常" : "异常"),
            !d.database || !d.redis);
        taskRows(d.tasks, warnings);
        card("AIHOT 精选投影", selected ? selected.count + " 条" : "不可用",
            "最近采集 " + time(selected?.collected) + " · 最近发布 " + time(selected?.published));
        if (apps?.failed) warnings.push("APP 功能抽取失败 " + apps.failed + " 个版本");
        card("APP 版本功能抽取", apps ? apps.done + " / " + apps.total : "不可用",
            apps ? "待处理 " + apps.pending + " · 处理中 " + apps.processing + " · 失败 " + apps.failed +
            (apps.android ? " · 安卓原句核实 " + apps.android : "") +
            (apps.archived ? " · 仅存档 " + apps.archived : "") +
            " · 最近同步 " + time(apps.observed) + " · 最近抽取 " + time(apps.extracted) : "未取得台账", apps?.failed > 0);
        const mobile=d.android;
        if (mobile && mobile.status!=="disabled") {
            const labels={ok:"正常",review:"待核对",idle:"今日已核对",policy_checked:"已核对访问规则",
                throttled:"商店限流",error:"未完成",policy:"暂缓访问",challenge:"商店要求验证",
                network:"网络异常",unavailable:"商店无响应"};
            card("安卓商店核对", labels[mobile.status] || "等待首次核对",
                "今日 " + mobile.today + " / " + mobile.total + " 款 · 上次完成 " + time(mobile.last_ok) +
                (mobile.pause ? " · 约 " + Math.ceil(mobile.pause/60) + " 分钟后再查" : ""),
                Boolean(mobile.pause || mobile.status==="error"));
        }
        modelPanel(d.model, apps);
        wechatPanel(d.wechat, d.wechat_enabled);
        const attention = backup?.late || backup?.status === "failed";
        if (attention) warnings.push("请核对主站备份");
        card("主站数据库备份", backup?.late ? "超过 36 小时" : states[backup?.status] || "未接入",
             "最近导出成功 " + time(backup?.last_ok) + " · 恢复需单独验证", attention);
        const box = el("ops-feedback");
        const names = {margin:"融资融券",wealth:"财富管理",organization:"经营组织",industry:"行业观察",
            terminal:"交易终端",useful:"有用",irrelevant:"不相关"};
        if (!d.feedback?.length) box.textContent = d.feedback ? "暂无反馈" : "暂未取得反馈";
        const totals = new Map();
        for (const r of d.feedback || []) {
            if (!totals.has(r.line)) totals.set(r.line, {useful:0, irrelevant:0, corrections:0});
            const counts = totals.get(r.line);
            const which = ["useful", "irrelevant"].includes(r.choice) ? r.choice : "corrections";
            counts[which] += r.votes;
        }
        if (totals.size) {
            const table = add(box, "div", "", "quality-summary");
            for (const [line, counts] of totals) {
                const row = add(table, "div", "");
                add(row, "strong", names[line] || "未归类");
                const n = counts.useful + counts.irrelevant;
                const share = n ? (100 * counts.irrelevant / n).toFixed(1) + "%" : "暂无相关性评价";
                add(row, "span", "不相关占比 · " + share);
                add(row, "small", "有用 " + counts.useful + " 票 · 不相关 " + counts.irrelevant +
                    " 票 · 纠错 " + counts.corrections + " 票");
            }
        }
        for (const r of d.feedback || []) {
            const label = names[r.choice] || "其他";
            const action = ["useful","irrelevant"].includes(r.choice) ? label : "建议归入" + label;
            add(box, "p", (names[r.line] || "未归类") + " · " + action + "　" + r.articles + " 篇 / " + r.votes + " 票");
        }
        const market = d.dates["市场行情"];
        for (const [label, date] of Object.entries(d.dates)) {
            const older = date && market && date < market;
            const cell = add(el("ops-dates"), "div", "");
            add(cell, "small", label);
            add(cell, "strong", (date || "暂无记录") + (older ? " · 早于行情" : ""), older ? "attention" : "");
        }
        el("ops-stamp").textContent = "检查时间 " + time(d.checked_at) + "（北京） · 发布标记 " + (d.release || "未设置");
        el("ops-notice").hidden = !warnings.length;
        el("ops-notice").textContent = warnings.join(" ｜ ");
    }
    async function sourceSummary() {
        const box = add(el("ops-cards"), "article", "", "card");
        add(box, "h3", "AIHOT 信源");
        const value = add(box, "b", "读取中…");
        const note = add(box, "p", "");
        try {
            const data = await App.fetchJson("/api/admin/aihot/sources?page=1");
            const totals = data.totals;
            if (totals?.total == null) throw new Error();
            value.textContent = (totals.enabled ?? "—") + " / " + totals.total + " 已启用";
            note.textContent = "失败 " + (totals.failing ?? "—") + " · 降级 " + (totals.degraded ?? "—");
            if (totals.failing || totals.degraded) note.className = "attention";
        } catch {
            value.textContent = "暂不可用";
            note.textContent = "请在信源管理中核对上游状态";
        }
    }
    async function load() {
        const button = el("ops-refresh");
        if (button.disabled) return;
        button.disabled = true;
        el("ops-stamp").textContent = "正在读取运行状态…";
        el("ops-notice").hidden = true;
        for (const id of ["ops-wechat", "ops-model", "ops-cards", "ops-dates", "task-rows", "ops-feedback"]) el(id).replaceChildren();
        try {
            render(await App.fetchJson("/api/admin/operations"));
            await sourceSummary();
        } catch {
            el("ops-stamp").textContent = "无法读取运行概览，请检查服务状态或重新登录。";
        } finally {
            button.disabled = false;
        }
    }
    async function checkFeed() {
        const button = el("feed-check"), results = el("feed-snapshot"), stamp = el("feed-stamp");
        if (button.disabled) return;
        button.disabled = true;
        results.replaceChildren();
        stamp.textContent = "正在读取动态更新状态…";
        try {
            const d = await App.fetchJson("/api/admin/operations/feed", {cache:"no-store"});
            if (!Array.isArray(d.notes) || !d.checked_at || time(d.checked_at) === "—") throw new Error();
            const grid = add(results, "div", "", "feed-stages");
            const stage = (title, last, detail, note) => {
                const group = add(grid, "div");
                add(group, "h4", title);
                add(group, "strong", time(last));
                add(group, "p", detail);
                add(group, "p", note);
            };
            stage("采集调度成功", d.dispatch_ok, "最近执行 " + time(d.dispatch_at),
                "近 1 小时失败 " + d.dispatch_failures + " 次 · 超期信源 " + d.overdue + " 个");
            stage("抓取成功", d.fetched_ok, "最近尝试 " + time(d.fetch_at),
                "成功 " + d.successes + " 次 · 失败 " + d.failures + " 次 · 成功信源 " + d.fetched_sources + " / " + d.sources);
            stage("新稿入库", d.arrival_at, "待处理扫描成功 " + time(d.sweep_ok),
                "新增 " + d.arrived + " 篇 · 待处理 " + d.waiting + " 篇 · 处理失败 " + d.failed + " 篇");
            stage("全部动态首条显示日期", d.first_card_at, "首条排序时间 " + time(d.browse_at),
                "新稿默认可见 " + d.browseable + " 篇 · 仅搜索可见 " + d.search_only + " 篇");
            add(results, "p", "精选稿件最新时间（分组前） " + time(d.selected_at));
            add(results, "p", "新稿去向 · 未生成发布记录 " + d.unpublished + " 篇 · 未公开、未入池或待展示 " +
                d.outside_pool + " 篇。处理状态与展示状态分别统计。");
            const list = add(results, "ul", "", "feed-notes");
            d.notes.forEach(message => add(list, "li", message));
            stamp.textContent = "检查于 " + time(d.checked_at) + "（北京时间） · “—” 表示无记录。次数和篇数默认统计近 24 小时。";
            add(results, "p", "采集与新稿只统计已启用的资讯信源，排除 APP 版本。列表显示全站默认时间排序的稿件日期，补入早期文章时可能不变。");
        } catch {
            results.replaceChildren();
            stamp.textContent = "未读到动态更新状态，请重新登录或检查采集库连接。";
        } finally {
            button.disabled = false;
        }
    }
    return {load, checkFeed};
})();
