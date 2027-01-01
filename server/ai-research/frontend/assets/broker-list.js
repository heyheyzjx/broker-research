/* 券商动态共享列表：全部/精选、业务线、子类、搜索、排序、分页与机构详情。 */
(function () {
    "use strict";

    const BUSINESS_LINES = [
        ["margin", "融资融券"],
        ["wealth", "财富管理"],
        ["terminal", "交易终端"],
        ["organization", "经营组织"],
        ["industry", "行业观察"],
    ];
    const LINE_LABELS = Object.fromEntries(BUSINESS_LINES);
    const LEGACY_LINES = {
        margin: "margin", wealth: "wealth", fintech: "terminal",
        other: "organization", industry: "industry", insight: "industry",
    };
    const SUBTOPIC_LABELS = {
        quota_rate: "额度与利率", rules_targets: "规则与标的", product_feature: "产品与功能",
        peer_data: "同业数据", education_marketing: "投教营销",
        product_shelf: "产品与货架", advisory_allocation: "投顾与配置",
        segment_acquisition: "客群与获客", operating_data: "经营数据", education: "投教内容",
        other: "其他",
    };

    const {readSet, markRead, fetchList, dated, sections, bj} = BrokerReading;

    function relTime(value) {
        if (!value) return "";
        const t = new Date(value);
        if (isNaN(t)) return "";
        const diff = (Date.now() - t.getTime()) / 1000;
        if (diff < 3600) return Math.max(1, Math.round(diff / 60)) + " 分钟前";
        if (diff < 86400) return Math.round(diff / 3600) + " 小时前";
        if (diff < 86400 * 30) return Math.round(diff / 86400) + " 天前";
        return Math.round(diff / 86400 / 30) + " 个月前";
    }

    function scoreChip(score) {
        if (score == null) return "";
        const cls = score >= 85 ? "hot" : score >= 70 ? "mid" : "low";
        return `<span class="bl-score ${cls}" title="原始资讯评分">${Number(score).toFixed(0)}</span>`;
    }

    // The directory only narrows the loaded batch. The URL and server total
    // still describe the original search, and folded rows stay recoverable.
    function pageIndex(host, render) {
        const desktop = matchMedia("(min-width: 1100px)");
        const choices = host.querySelector(".bl-choices");
        const input = host.querySelector("input");
        const label = host.querySelector("summary span");
        const modes = host.querySelectorAll("[data-index]");
        const refine = host.querySelector(".bl-refine");
        let mode = "date", selected = null, pinned = null;
        host.open = desktop.matches;

        function reset() {
            selected = null;
            pinned = null;
            input.value = "";
            choices.scrollTop = 0;
        }
        function search() {
            const query = input.value.trim().toLowerCase();
            let matches = 0;
            for (const option of choices.querySelectorAll("[data-entry]")) {
                option.hidden = !option.firstElementChild.textContent.toLowerCase().includes(query);
                if (!option.hidden) matches++;
            }
            choices.querySelector(".bl-none").hidden = matches > 0;
        }
        input.oninput = search;
        function select(value) {
            const top = host.parentElement.getBoundingClientRect().top;
            selected = value;
            render();
            if (!desktop.matches) {
                host.open = false;
                host.querySelector("summary").focus({preventScroll:true});
            } else {
                choices.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
            }
            const inset = parseFloat(getComputedStyle(host.parentElement).scrollMarginTop) || 0;
            if (top < inset) host.parentElement.scrollIntoView({block: "start"});
        }
        function groupBy(next, within = null) {
            reset();
            mode = next;
            pinned = within;
            render();
        }
        modes.forEach(button => button.onclick = () => {
            if (mode !== button.dataset.index) groupBy(button.dataset.index);
        });
        refine.onclick = () => {
            if (pinned === null) groupBy(mode === "date" ? "source" : "date", selected);
            else {
                pinned = null;
                render();
            }
            host.querySelector('[data-index][aria-pressed="true"]').focus({preventScroll:true});
        };
        function filter(rows) {
            host.hidden = !rows.length;
            if (!rows.length) {
                reset();
                return rows;
            }
            const byDate = mode === "date";
            // Only an explicit refinement pins the other dimension. Keep source
            // order and count the scoped, deduplicated rows before reading filters.
            const scoped = pinned === null ? rows
                : rows.filter(row => (byDate ? row.source : row.day.date) === pinned);
            const key = row => byDate ? row.day.date : row.source;
            const counts = new Map();
            for (const row of scoped) counts.set(key(row), (counts.get(key(row)) || 0) + 1);
            if (!counts.has(selected)) selected = null;
            const entries = Array.from(counts.keys());
            if (byDate) entries.sort((a,b) => Number(!/^\d/.test(a)) - Number(!/^\d/.test(b)) || b.localeCompare(a));
            else entries.sort((a,b) => counts.get(b) - counts.get(a));
            modes.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.index === mode)));
            refine.hidden = selected === null && pinned === null;
            if (pinned !== null) refine.textContent = byDate ? "取消来源限定" : "取消日期限定";
            else refine.textContent = !byDate ? "在该来源按日期查看"
                : selected === "日期待核" ? "在待核日期内按来源查看" : "在当天按来源查看";
            input.hidden = byDate || entries.length <= 6;
            if (input.hidden) input.value = "";
            const option = (name, i, n) => `<button type="button" ${i < 0 ? "" : `data-entry="${i}"`}
                aria-pressed="${i < 0 ? selected === null : selected === name}"><span>${App.esc(name)}</span><b>${n}</b></button>`;
            const offset = choices.scrollTop;
            const all = pinned === null ? "全部" : byDate ? "该来源全部"
                : pinned === "日期待核" ? "待核日期全部" : "当日全部";
            choices.innerHTML = option(all, -1, scoped.length)
                + entries.map((name, i) => option(name, i, counts.get(name))).join("")
                + '<p hidden class="bl-none">当前范围没有匹配项</p>';
            choices.onclick = ev => {
                const button = ev.target.closest("button");
                if (button) select(entries[button.dataset.entry] ?? null);
            };
            search();
            choices.scrollTop = offset;
            const current = selected !== null ? selected + " · " + counts.get(selected) + " 条"
                : byDate ? "按日期 · " + counts.size + " 组" : counts.size + " 个来源";
            label.textContent = pinned === null ? current : pinned + " · " + current;
            return selected === null ? scoped : scoped.filter(row => key(row) === selected);
        }
        return {filter, reset};
    }

    function mount(root, options) {
        if (!root) return;
        const fixedLine = options.businessLine || "";
        const entry = new URLSearchParams(location.search);
        // The archive has its own columns and search state. Don't turn a saved clause
        // comparison into a topic lookup or carry its IDs into the news feed.
        const qs0 = fixedLine === "margin" && entry.get("view") === "contracts"
            ? new URLSearchParams({view: "contracts"}) : entry;
        const queryLine = qs0.get("businessLine") || LEGACY_LINES[qs0.get("category")] || "";
        const initialLine = fixedLine || (LINE_LABELS[queryLine] ? queryLine : "");
        const subTopics = options.subTopics || [];
        const querySubTopic = qs0.get("subTopic") || "";
        const state = {
            view: fixedLine === "margin" && ["series","contracts"].includes(qs0.get("view")) ? qs0.get("view") :
                options.allowSelected && (qs0.get("view") === "selected" || qs0.get("mode") === "selected") ? "selected" : "all",
            businessLine: initialLine,
            subTopic: subTopics.some(x => x[0] === querySubTopic) ? querySubTopic : "",
            sort: qs0.get("sort") === "priority" && initialLine === "margin" ? "priority" : "time",
            tab: qs0.get("tab") === "relevance" || qs0.get("sort") === "relevance" ? "relevance" : "time",
            q: qs0.get("q") || "",
            tag: qs0.get("tag") || "",
            topic: qs0.get("topic") || "",
            topicName: qs0.get("name") || "",
            scope: ["recent","margin","cases","review"].includes(qs0.get("scope")) ? qs0.get("scope") : "all",
            page: Math.max(1, Number(qs0.get("page")) || 1),
            cursor: null,
            records: [],
        };
        let controller, pool = [], focusMode = true;
        const attr = value => App.esc(value).replaceAll('"', "&quot;");
        let searchTimer = null;

        const viewTabs = options.allowSelected ? `<div class="bl-pills" aria-label="内容范围">
            <button type="button" data-view="all">全部动态</button>
            <button type="button" data-view="selected">精选</button>
            ${fixedLine === "margin" ? '<button type="button" data-view="series">业务知识库</button><button type="button" data-view="contracts">两融合同</button>' : ""}
        </div>` : "";
        const lineTabs = options.showBusinessLines ? `<div class="bl-pills bl-lines" aria-label="业务归属">
            <button type="button" data-line="">全部</button>
            ${BUSINESS_LINES.map(([key, label]) => `<button type="button" data-line="${key}">${label}</button>`).join("")}
        </div>` : "";
        const subTopicTabs = subTopics.length ? `<div class="bl-top bl-topic-filter bl-subtopics">
            <div class="bl-pills" aria-label="业务子类">
                <button type="button" data-subtopic="">全部子类</button>
                ${subTopics.map(([key, label]) => `<button type="button" data-subtopic="${key}">${label}</button>`).join("")}
            </div>
        </div>` : "";

        root.classList.add("bl");
        root.innerHTML = `
            <div class="bl-error error-box" hidden></div>
            <section class="bl-topic-head" hidden></section>
            <section class="bl-controls bl-topic-filter">
            <div class="bl-top bl-topic-filter">
                ${viewTabs}${lineTabs}
                <form class="bl-search" role="search">
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
                    <input class="bl-q" type="search" aria-label="搜索动态" placeholder="搜索标题、摘要    /" autocomplete="off" value="${attr(state.q)}">
                </form>
            </div>
            ${subTopicTabs}
            <div class="bl-sort bl-topic-filter">
                <div class="bl-pills bl-xs bl-priority-sort" aria-label="排列方式">
                    <button type="button" data-order="time">按时间</button>
                    <button type="button" data-order="priority">按优先级</button>
                </div>
                <div class="bl-pills bl-xs bl-relevance-sort" aria-label="搜索排序">
                    <button type="button" data-tab="time">最新发布</button>
                    <button type="button" data-tab="relevance">全文相关度</button>
                </div>
                <label class="bl-focus" title="仅收起疑似行情播报、泛营销内容，随时可展开"><input type="checkbox" checked>聚焦业务</label>
                <span class="bl-spacer"></span><button class="bl-reset" type="button">重置筛选</button>
                <div class="bl-active-chips"></div>
            </div>
            </section>
            <div class="bl-status"><span class="bl-result" role="status"></span>
            <select class="bl-reading" aria-label="按阅读状态筛选当前目录中的动态" hidden>
                <option value="">全部阅读状态</option>
                <option value="unread">未读</option>
                <option value="read">已读</option>
            </select>
            <select class="bl-review" aria-label="按我的反馈筛选当前已加载的动态" hidden>
                <option value="">本页全部</option>
                <option value="useful">我标为有用</option>
                <option value="irrelevant">我标为不相关</option>
                <option value="corrected">我已纠正分类</option>
                <option value="noise">规则复查</option>
                <option value="pending">尚未反馈</option>
            </select>
            <button type="button" class="bl-density" aria-pressed="false">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M1 3h14M1 8h14M1 13h14"/></svg>紧凑模式
            </button>
            <details class="bl-guide"><summary>筛选与反馈规则</summary>
            <p>阅读状态只筛选已加载的当前目录，含收起的动态。打开标题会标为已读，也可以手动切换。标记只在本浏览器按账号保留最近 2,000 条，不影响反馈和其他用户。</p>
            <p>反馈筛选仅作用于已加载的内容，不改变搜索总数。规则复查可查看例行名单调整、一般投教、防骗声明及其他疑似低相关内容。标为有用可在全部动态中保留，不会自动进入精选或同业工作台。每人每条保留一次反馈，可改选或撤销。</p>
            <p>不相关的内容会移至本页底部。至少 3 人且有用或不相关票中占比达 75% 才影响他人展示。分类建议单独统计，不修改原始分类和评分。</p></details></div>
            <div class="bl-workspace">
                <details class="bl-index" hidden>
                    <summary><strong>本页目录</strong><span></span></summary>
                    <div class="bl-index-inner">
                        <div class="bl-switch" role="group" aria-label="目录分组">
                            <button type="button" data-index="date" aria-pressed="true">按日期</button>
                            <button type="button" data-index="source" aria-pressed="false">按来源</button>
                        </div>
                        <button type="button" class="bl-refine" hidden></button>
                        <input type="search" placeholder="查找来源" aria-label="在本页目录查找来源" hidden>
                        <div class="bl-choices" role="group" aria-label="查看已加载的动态"></div>
                        <p>限已加载内容，含收起的动态</p>
                    </div>
                </details>
                <div class="bl-list" aria-live="polite"></div>
            </div>
            <div class="bl-pager"></div>
            <div class="bl-more">
                <button type="button" class="bl-more-btn" hidden>加载更多</button>
                <span class="bl-end" hidden>已经到底了</span>
            </div>`;

        const els = {
            error: root.querySelector(".bl-error"),
            topicHead: root.querySelector(".bl-topic-head"),
            search: root.querySelector(".bl-search"),
            q: root.querySelector(".bl-q"),
            prioritySort: root.querySelector(".bl-priority-sort"),
            relevanceSort: root.querySelector(".bl-relevance-sort"),
            result: root.querySelector(".bl-result"),
            chips: root.querySelector(".bl-active-chips"),
            index: root.querySelector(".bl-index"),
            list: root.querySelector(".bl-list"),
            pager: root.querySelector(".bl-pager"),
            more: root.querySelector(".bl-more-btn"),
            end: root.querySelector(".bl-end"),
        };

        const density = root.querySelector(".bl-density");
        function compact(on) {
            root.classList.toggle("is-compact", on);
            density.setAttribute("aria-pressed", String(on));
        }
        try { compact(localStorage.getItem("news-density") === "compact"); } catch {}
        density.onclick = () => {
            const on = !root.classList.contains("is-compact");
            compact(on);
            try { localStorage.setItem("news-density", on ? "compact" : "comfortable"); } catch {}
        };

        function syncUrl() {
            if (state.topic) {
                const query = new URLSearchParams({topic: state.topic, scope: state.scope, page: state.page});
                history.replaceState(null, "", "?" + query);
                return;
            }
            const p = new URLSearchParams();
            if (state.view === "contracts") {
                if (new URLSearchParams(location.search).get("view") !== "contracts")
                    history.replaceState(null, "", "?view=contracts");
                return;
            }
            if (state.view === "series") {
                history.replaceState(null, "", "?view=series");
                return;
            }
            if (state.view === "selected") p.set("view", "selected");
            if (state.businessLine) p.set("businessLine", state.businessLine);
            if (state.subTopic) p.set("subTopic", state.subTopic);
            if (state.sort !== "time") p.set("sort", state.sort);
            if (state.tab !== "time") p.set("tab", state.tab);
            if (state.q) p.set("q", state.q);
            if (state.tag) p.set("tag", state.tag);
            if (state.view === "all" && state.page > 1) p.set("page", state.page);
            history.replaceState(null, "", p.toString() ? "?" + p : location.pathname);
        }

        function updateControls() {
            if (fixedLine === "margin") {
                for (const node of root.querySelectorAll(".bl-subtopics,.bl-sort,.bl-status"))
                    node.hidden = state.view === "series" || state.view === "contracts";
            }
            root.querySelectorAll("[data-view]").forEach(b => {
                b.classList.toggle("active", b.dataset.view === state.view);
                b.setAttribute("aria-pressed", String(b.dataset.view === state.view));
            });
            root.querySelectorAll("[data-line]").forEach(b => {
                b.classList.toggle("active", b.dataset.line === state.businessLine);
                b.setAttribute("aria-pressed", String(b.dataset.line === state.businessLine));
            });
            root.querySelectorAll("[data-subtopic]").forEach(b => {
                b.classList.toggle("active", b.dataset.subtopic === state.subTopic);
                b.setAttribute("aria-pressed", String(b.dataset.subtopic === state.subTopic));
            });
            root.querySelectorAll("[data-order]").forEach(b => {
                b.classList.toggle("active", b.dataset.order === state.sort);
                b.setAttribute("aria-pressed", String(b.dataset.order === state.sort));
            });
            root.querySelectorAll("[data-tab]").forEach(b => {
                b.classList.toggle("active", b.dataset.tab === state.tab);
                b.setAttribute("aria-pressed", String(b.dataset.tab === state.tab));
            });
            root.querySelector(".bl-focus").hidden = state.view !== "all";

            els.search.hidden = state.view !== "all" || !!state.topic;
            els.prioritySort.hidden = state.businessLine !== "margin" || !!state.topic;
            els.relevanceSort.hidden = state.view !== "all" || !state.q || !!state.topic;
            els.chips.innerHTML = state.tag ? `<button type="button" class="bl-chip" data-clear-tag>#${App.esc(state.tag)} ✕</button>` : "";
        }

        function recordTime(record) {
            const it = record.item || record;
            if (it.wechat && it.publishedAt) return it.publishedAt;
            return record.anchorAt || it.timelineAt || it.publishedAt;
        }

        function rating(it) {
            const f = it.feedback;
            if (!f) return "";
            const pill = (key, label) => `<button type="button" data-vote="${key}" aria-pressed="${f.mine === key}">${label}</button>`;
            const options = BUSINESS_LINES.filter(([k]) => k !== it.businessLine).map(([k,label]) =>
                `<option value="${k}" ${f.mine === k ? "selected" : ""}>${label}</option>`).join("");
            return `<div class="bl-feedback">
                ${pill("useful", "有用")}${pill("irrelevant", "不相关")}
                <select data-correct aria-label="建议更正分类"><option value="">纠正分类</option>${options}</select>
                ${f.mine ? '<button type="button" data-vote="clear">撤销</button>' : ""}
                ${f.suggested ? `<span>同事建议归入 · ${LINE_LABELS[f.suggested]}</span>` : ""}
                ${f.consensus === "useful" ? "<span>同事推荐</span>" : ""}
            </div>`;
        }

        const review = root.querySelector(".bl-review");
        const reading = root.querySelector(".bl-reading");
        reading.onchange = () => renderPool();
        const labels = [...review.options].map(option => option.text);
        review.onchange = () => { directory.reset(); renderPool(); };

        function feedbackGroup(record) {
            const feedback = (record.item || record).feedback;
            if (!feedback) return null;
            if (!feedback.mine) return "pending";
            return ["useful", "irrelevant"].includes(feedback.mine) ? feedback.mine : "corrected";
        }

        const directory = pageIndex(els.index, renderPool);
        function applyBatch(records) {
            pool = dated(records, recordTime);
            for (const row of pool) {
                row.item = row.record.item || row.record;
                const source = row.item.source;
                const name = typeof source === "string" ? source : source?.name;
                row.source = (typeof name === "string" && name.trim()) || "未知信源";
            }
            renderPool();
        }

        function showCounts(total, read) {
            reading.hidden = !pool.length;
            reading.options[0].text = "全部阅读状态 · " + total;
            reading.options[1].text = "未读 · " + (total - read);
            reading.options[2].text = "已读 · " + read;
        }

        function filterReading(rows, ids) {
            const read = row => ids.has(String(row.item.id));
            showCounts(rows.length, rows.filter(read).length);
            return reading.value ? rows.filter(row => read(row) === (reading.value === "read")) : rows;
        }

        function updateReading(card, toggle) {
            const ids = markRead(card.dataset.id, !toggle || !card.classList.contains("read"));
            if (reading.value) {
                // Let a native link open before removing its card from the filtered list.
                const refresh = () => {
                    if (!els.list.contains(card)) return;
                    renderPool(ids);
                    if (toggle) reading.focus({preventScroll:true});
                };
                if (toggle) refresh();
                else setTimeout(refresh, 0);
                return;
            }
            // Preserve expanded story content, focus, and scroll position. Marking
            // a new article may also have evicted the oldest ID from this browser.
            const displayed = els.list.querySelectorAll(".bl-row");
            let count = 0;
            for (const row of displayed) {
                const marked = ids.has(row.dataset.id);
                if (marked) count++;
                if (marked === row.classList.contains("read")) continue;
                const marker = row.querySelector("[data-read]");
                if (!marker) continue;
                row.classList.toggle("read", marked);
                marker.setAttribute("aria-pressed", String(marked));
                marker.textContent = marked ? "已读" : "未读";
                marker.title = marked ? "标为未读" : "标为已读";
            }
            showCounts(displayed.length, count);
        }

        function renderPool(readIds = readSet()) {
            const counts = new Map();
            for (const row of pool) {
                row.feedback = feedbackGroup(row.record);
                if (row.feedback) counts.set(row.feedback, (counts.get(row.feedback) || 0) + 1);
                if (row.item.noise) counts.set("noise", (counts.get("noise") || 0) + 1);
            }
            review.hidden = !counts.size;
            if (review.hidden) review.value = "";
            [...review.options].forEach((option, i) => {
                option.text = labels[i] + " · " + (option.value ? counts.get(option.value) || 0 : pool.length);
            });
            const mode = review.value;
            const expanded = new Set([...els.list.querySelectorAll(".bl-row.is-open")].map(row => row.dataset.id));
            const rows = !mode ? pool : pool.filter(row => mode === "noise" ? row.item.noise : row.feedback === mode);
            const visible = [], folded = [];
            const group = directory.filter(rows);
            for (const row of filterReading(group, readIds)) {
                const it = row.item;
                const f = it.feedback || {};
                const low = f.mine === "irrelevant" || (!f.mine && f.consensus === "irrelevant");
                const muted = state.view === "all" && focusMode && it.noise && !f.mine && f.consensus !== "useful";
                const reviewing = state.topic && state.scope === "review";
                if (!mode && !reviewing && (low || muted)) folded.push(row);
                else visible.push(row);
            }
            const readingEmpty = group.length && reading.value
                ? "当前目录暂无" + (reading.value === "read" ? "已读" : "未读") + "动态，可切回全部阅读状态" : "";
            els.list.innerHTML = renderDayList(visible, readIds) +
                (folded.length ? `<details class="bl-fold"><summary>本页已收起 ${folded.length} 条 · 查看或撤销</summary>${renderDayList(folded, readIds)}</details>` : "")
                || emptyHtml(readingEmpty || (mode ? "已加载的动态中没有此类反馈，选择「本页全部」返回" : "没有匹配的动态，试试其他关键词或清空筛选"));
            for (const row of els.list.querySelectorAll(".bl-row")) {
                if (!expanded.has(row.dataset.id)) continue;
                const button = row.querySelector(".bl-expand");
                if (!button) continue;
                row.classList.add("is-open");
                button.setAttribute("aria-expanded", "true");
                button.textContent = "收起";
            }
        }

        const saving = new Set();
        async function vote(control, choice) {
            const card = control.closest(".bl-row");
            const it = pool.find(row => String(row.item.id) === card.dataset.id)?.item;
            if (!it || !choice || saving.has(it)) return;
            saving.add(it);
            const busy = card.querySelector(".bl-feedback");
            busy.querySelectorAll("button,select").forEach(el => el.disabled = true);
            try {
                const url = "/api/broker/feedback/" + encodeURIComponent(it.id) + "?key=" + encodeURIComponent(it.key);
                it.feedback = await App.fetchJson(url, {method:"POST", headers:{"Content-Type":"application/json"},
                    body:JSON.stringify({choice})});
                if (!pool.some(row => row.item === it) || els.list.querySelector(".bl-skeleton")) return;
                renderPool();
                App.toast(choice === "clear" ? "已撤销" : choice === "irrelevant" && !review.value && !(state.topic && state.scope === "review") ? "已收至本页底部，可展开撤销" : "已保存反馈");
            } catch (e) {
                busy.outerHTML = rating(it);
                App.toast("反馈未保存，请刷新后重试");
            } finally {
                saving.delete(it);
            }
        }

        function itemHtml({record, day, item: it, source}, readIds) {
            const line = it.businessLine || LEGACY_LINES[it.category] || "";
            const cat = LINE_LABELS[line]
                ? `<a href="/broker-feed.html?businessLine=${encodeURIComponent(line)}">${LINE_LABELS[line]}</a>` : "";
            const sub = it.subTopic && SUBTOPIC_LABELS[it.subTopic]
                ? `<span>${SUBTOPIC_LABELS[it.subTopic]}</span>` : "";
            const priority = it.priority ? `<span class="bl-priority">${App.esc(it.priority)}</span>` : "";
            const tags = (it.tags || []).slice(0, 3).map(t =>
                `<a href="/broker-feed.html?tag=${encodeURIComponent(t)}">#${App.esc(t)}</a>`).join("");
            const title = App.esc(it.title || "");
            const linkedTitle = /^(https?:\/\/|\/api\/broker\/original\/)/i.test(it.url || "")
                ? `<a href="${attr(it.url)}" target="_blank" rel="noopener">${title}</a>` : `<span>${title}</span>`;
            const selected = it.selected || state.view === "selected" ? '<span class="bl-selected">精选</span>' : "";
            const same = it.sameEvent
                ? `<div class="bl-same">同一件事，精选收录的是《${App.esc(it.sameEvent.title)}》</div>` : "";
            const reason = it.reason
                ? `<div class="bl-reason"><span>同业借鉴</span>${App.esc(it.reason)}</div>` : "";
            const group = record.group || {};
            let groupHtml = "";
            if (group.storyPublicId) {
                groupHtml = `<button type="button" class="bl-group-btn" data-story="${attr(group.storyPublicId)}" aria-expanded="false">事件脉络 · ${group.reportCount || 1} 条进展</button><div class="bl-group-list" hidden></div>`;
            } else if (group.additionalSourceCount > 0) {
                groupHtml = `<button type="button" class="bl-group-btn" aria-expanded="false">另外 ${group.additionalSourceCount} 家也报道了</button><div class="bl-group-list" hidden></div>`;
            }
            const expand = it.summary || tags || it.feedback || groupHtml
                ? '<button type="button" class="bl-expand" aria-expanded="false">展开</button>' : "";
            const read = readIds.has(String(it.id));
            const marker = it.id ? `<button type="button" class="bl-mark" data-read aria-label="已读 · ${attr(it.title || "动态")}"
                title="${read ? "标为未读" : "标为已读"}" aria-pressed="${read}">${read ? "已读" : "未读"}</button>` : "";
            return `<article class="bl-row${read ? " read" : ""}" data-id="${attr(it.id || "")}">
                <div class="bl-row-head"><span class="bl-source">${App.esc(source)}</span>${selected}${priority}
                    <time>${day.time}</time><span class="bl-spacer"></span>${marker}${scoreChip(it.score)}</div>
                <div class="bl-row-title">${linkedTitle}</div>${expand}
                <div class="bl-body">
                ${it.summary ? `<div class="bl-summary">${App.esc(it.summary)}</div>` : ""}
                ${(cat || sub || tags) ? `<div class="bl-tags">${cat}${sub}${tags}</div>` : ""}
                ${same}${groupHtml}${reason}
                ${(it.reviewReason || it.noise) ? '<div class="bl-flag">复查线索 · '+App.esc(it.reviewReason || it.noise)+'</div>' : ""}
                ${it.feedback?.mine === "irrelevant" ? '<div class="bl-flag">你已标为不相关</div>' :
                    !it.feedback?.mine && it.feedback?.consensus === "irrelevant" ? '<div class="bl-flag">同事反馈集中为不相关</div>' : ""}
                ${rating(it)}</div>
            </article>`;
        }

        function renderDayList(rows, readIds) {
            const today = bj(new Date().toISOString()).dayKey;
            return sections(rows).map(({day, rows: entries}) => {
                const label = (day.week ? day.week + " · " : "") + entries.length + " 条";
                return `<div class="bl-day"><span class="bl-day-date">${day.date}</span><span>${label}</span><span class="bl-spacer"></span>${day.dayKey === today ? '<span class="bl-today">今天</span>' : ""}</div>`
                    + entries.map(row => itemHtml(row, readIds)).join("");
            }).join("");
        }

        function emptyHtml(message) {
            return `<div class="bl-empty">${App.esc(message)}</div>`;
        }

        function renderPager(pageCount) {
            els.pager.innerHTML = "";
            if (state.view !== "all" || pageCount <= 1) return;
            const add = (label, page, current, disabled) => {
                const b = document.createElement("button");
                b.type = "button";
                b.textContent = label;
                b.dataset.page = page;
                b.disabled = !!disabled;
                if (current) b.className = "cur";
                els.pager.appendChild(b);
            };
            add("‹", Math.max(1, state.page - 1), false, state.page === 1);
            let start = Math.max(1, state.page - 3);
            const end = Math.min(pageCount, start + 6);
            start = Math.max(1, end - 6);
            for (let p = start; p <= end; p += 1) add(String(p), p, p === state.page, false);
            add("›", Math.min(pageCount, state.page + 1), false, state.page === pageCount);
        }

        function beforeLoad(reset) {
            els.error.hidden = true;
            els.more.hidden = true;
            els.end.hidden = true;
            if (reset) {
                review.hidden = true;
                reading.hidden = true;
                pool = [];
                directory.reset();
                els.index.hidden = true;
                els.pager.innerHTML = "";
                els.result.textContent = "正在加载…";
                els.list.innerHTML = '<div class="bl-skeleton" aria-hidden="true"></div>'.repeat(3);
            }
        }

        function showError(error, reset) {
            els.error.textContent = "动态加载失败：" + (error.message || "未知错误");
            els.error.hidden = false;
            els.result.textContent = "";
            if (reset) els.list.innerHTML = "";
        }

        function showProfile(topic, profile) {
            const name = topic.name || state.topic;
            const labels = {all:"全部收录", recent:"近 30 天", margin:"两融线索", cases:"创新候选", review:"待复查"};
            const range = profile.from + " 至 " + profile.to;
            const counts = Object.entries(labels).map(([key, label]) => label + " " + profile.counts[key]);
            const line = (prefix, values) => prefix + " · " +
                (Object.entries(values).map(([k,v]) => k + " " + v).join(" / ") || "暂无");
            const steps = line("候选涉及环节", profile.steps);
            const reasons = line("复查原因", profile.reasons);
            const note = "除全部收录外均为近 30 天。分类可重叠，机构提及和候选均需核实。";
            const metrics = document.createElement("div");
            metrics.className = "bl-profile";
            for (const [key, label] of Object.entries(labels)) {
                const button = document.createElement("button");
                button.type = "button";
                button.dataset.scope = key;
                button.setAttribute("aria-pressed", String(key === state.scope));
                button.textContent = label;
                const number = document.createElement("strong");
                number.textContent = profile.counts[key];
                button.append(number);
                button.onclick = () => {
                    state.scope = key;
                    resetAndLoad();
                };
                metrics.append(button);
            }
            els.topicHead.append(metrics);
            for (const text of [steps, reasons, range + " · " + note]) {
                const p = document.createElement("p");
                p.className = "bl-topic-meta";
                p.textContent = text;
                els.topicHead.append(p);
            }
            const save = document.createElement("button");
            save.type = "button";
            save.className = "bl-profile-export";
            save.textContent = "下载近 30 天研究提纲";
            save.onclick = () => {
                const lines = [name + " · 机构研究提纲", range, note, counts.join(" / "), steps, reasons,
                    "", "近期创新候选（最新 " + profile.highlights.length + " 条，最多 20 条）"];
                if (document.querySelector("[data-preview]")) lines.unshift("模拟数据 · 仅供开发预览");
                for (const row of profile.highlights) {
                    lines.push("", row.day + " · " + row.title,
                        [row.source, row.stage, ...row.domains, ...row.steps].filter(Boolean).join(" / "),
                        "资讯编号 " + row.id, "核实问题 · " + row.question, "适用条件与下一步：");
                }
                const a = document.createElement("a");
                a.download = name + "-研究提纲-" + profile.to + ".txt";
                a.href = URL.createObjectURL(new Blob([lines.join("\n")], {type:"text/plain;charset=utf-8"}));
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            };
            els.topicHead.append(save);
        }

        async function loadTopic(signal) {
            beforeLoad(true);
            try {
                const query = new URLSearchParams({ page: state.page, scope: state.scope });
                const d = await fetchList("/api/broker/topic-hub/" + encodeURIComponent(state.topic) + "?" + query, {signal});
                if (signal.aborted) return;
                state.page = d.page || 1;
                syncUrl();
                const topic = d.topic || {};
                const counts = [];
                if (!d.profile && topic.total) counts.push(`共收录 <b>${topic.total}</b> 条`);
                if (!d.profile && topic.recent) counts.push(`近 30 天 <b>${topic.recent}</b> 条`);
                const when = topic.latest && topic.latest.at ? relTime(topic.latest.at) : "";
                if (when) counts.push("更新于 " + when);
                els.topicHead.innerHTML = `
                    <a class="bl-back" href="/broker-orgs.html">‹ 返回机构追踪</a>
                    <p class="bl-eyebrow">${App.esc(topic.groupName || "")}</p>
                    <h2>${App.esc(topic.name || state.topicName || state.topic)} <small>最新动态</small></h2>
                    ${topic.definition ? `<p class="bl-definition">${App.esc(topic.definition)}</p>` : ""}
                    ${counts.length ? `<p class="bl-topic-meta">${counts.join(" · ")}</p>` : ""}`;
                if (d.profile) showProfile(topic, d.profile);
                els.topicHead.hidden = false;
                const records = d.items || [];
                applyBatch(records);
                const pages = Math.max(1, Number(d.pageCount) || 1);
                els.result.textContent = `第 ${state.page}/${pages} 页`;
                renderPager(pages);
            } catch (e) {
                if (!signal.aborted) showError(e, true);
            }
        }

        function contractAssets() {
            const items = document.getElementById("contract-assets").content.children;
            const modules = new Map(), pending = [];
            for (const item of items) {
                const {module, after} = item.dataset;
                const load = () => App.loadAsset(item.getAttribute("src") || item.getAttribute("href"), module);
                // Intervals captures the objections helper at script evaluation.
                // Other optional views can still load if either download fails.
                const task = after ? modules.get(after).then(load) : load();
                if (module) modules.set(module, task);
                pending.push(item.hasAttribute("data-required") ? task : task.catch(() => null));
            }
            return Promise.all(pending);
        }

        async function loadContracts(signal) {
            beforeLoad(true);
            try {
                const me = await App.ready;
                if (signal.aborted || !me) return;
                const [contracts] = await Promise.all([
                    App.fetchJson("/api/broker/margin-contracts", {signal}), contractAssets(),
                ]);
                if (signal.aborted) return;
                els.result.textContent = "";
                window.MarginContracts.mount(els.list, contracts, signal);
            } catch (error) {
                if (signal.aborted) return;
                els.list.replaceChildren();
                els.result.textContent = "";
                els.error.textContent = "两融合同暂时无法读取，请稍后重试";
                els.error.hidden = false;
                const retry = document.createElement("button");
                retry.type = "button";
                retry.textContent = "重新加载";
                retry.className = "mc-retry";
                retry.onclick = () => load(true);
                els.list.append(retry);
            }
        }

        async function loadSeries(signal) {
            beforeLoad(true);
            try {
                const {series} = await App.fetchJson("/api/broker/margin-series", {signal});
                if (signal.aborted) return;
                if (!series.length) {
                    els.list.innerHTML = emptyHtml("暂无带期号的公开系列文章");
                    return;
                }
                const categories = ["融资融券", "APP 功能"];
                const groupsFor = name => series.filter(group => (group.category || categories[0]) === name);
                let current = groupsFor(categories[0]).length ? categories[0] : categories[1];
                const options = choices => choices.map(name => `<option>${App.esc(name)}</option>`).join("");
                els.list.innerHTML = `<div class="bl-series-types" role="group" aria-label="系列类别">
                    ${categories.map(name => `<button type="button" data-category="${name}">${name} <span>${groupsFor(name).length} 栏</span></button>`).join("")}
                    </div><div class="bl-series-tools">
                    <input type="search" aria-label="搜索知识库" placeholder="搜索券商、栏目、标题或摘要">
                    <select aria-label="券商"></select>
                    <select aria-label="业务主题"></select>
                    <button type="button" data-compare hidden aria-pressed="false">同题对读</button>
                    <button type="button" data-clear hidden>清空筛选</button>
                    <span role="status"></span></div>
                    <div class="bl-series-tools bl-pair" hidden>
                        <label>对读券商 <select aria-label="对读券商一"></select></label>
                        <label>与 <select aria-label="对读券商二"></select></label>
                    </div><div class="bl-series-results"></div>`;
                const search = els.list.querySelector("input");
                const [company, topic, left, right] = els.list.querySelectorAll("select");
                const pair = els.list.querySelector(".bl-pair");
                const clear = els.list.querySelector("[data-clear]");
                const compare = els.list.querySelector("[data-compare]");
                const results = els.list.querySelector(".bl-series-results");
                const count = els.list.querySelector("[role=status]");
                let paired = false;
                function article(row, group) {
                    return `<article>
                        <b>第 ${row.issue} 期</b>
                        <div><h3>${App.esc(row.title)}</h3>
                        ${row.summary && row.summary !== row.title ? `<p>${App.esc(row.summary)}</p>` : ""}
                        <footer>${group ? `<span>${App.esc(group.source)} · ${App.esc(group.column)}</span>` : ""}
                        ${row.day ? `<time>${App.esc(row.day)}</time>` : ""}
                        ${row.url?.startsWith("/api/broker/original/") ? `<a href="${attr(row.url)}" target="_blank" rel="noopener noreferrer">核对原文 ↗</a>` : ""}</footer>
                        </div></article>`;
                }
                // Compute ranges before filtering. A search must not create apparent gaps.
                function coverage(group) {
                    const ids = [...new Set(group.items.map(row => row.issue))].sort((a,b) => a-b);
                    if (ids.length < 2) return "";
                    const gaps = [];
                    for (let i = 1; i < ids.length; i++) {
                        const a = ids[i-1]+1, b = ids[i]-1;
                        if (a <= b) gaps.push(a === b ? String(a) : a + "–" + b);
                    }
                    const range = `本栏公开资料 · 第 ${ids[0]}–${ids[ids.length-1]} 期，共 ${ids.length} 期`;
                    return `<div class="bl-coverage">${App.esc(range)}${gaps.length ?
                        `<br>区间内未见第 ${App.esc(gaps.join("、"))} 期，需核对原目录` : ""}</div>`;
                }
                const ranges = new Map(series.map(group => [group, coverage(group)]));
                function filterSeries() {
                    const terms = search.value.trim().toLowerCase().split(/\s+/);
                    const visible = [];
                    const brokers = new Map();
                    for (const group of groupsFor(current)) {
                        const items = group.items.filter(row => {
                            if (topic.value && !row.topics?.includes(topic.value)) return false;
                            const haystack = [group.source, group.column, row.title, row.summary].join(" ").toLowerCase();
                            return terms.every(t => haystack.includes(t));
                        });
                        if (!items.length) continue;
                        if (!company.value || group.broker === company.value) visible.push({group, items});
                        if (!group.broker) continue;
                        if (!brokers.has(group.broker)) brokers.set(group.broker, []);
                        for (const row of items) brokers.get(group.broker).push({group, row});
                    }
                    clear.hidden = !search.value && !topic.value && !company.value;
                    compare.hidden = !topic.value || brokers.size < 2 || (!!company.value && !brokers.has(company.value));
                    if (compare.hidden) paired = false;
                    compare.setAttribute("aria-pressed", String(paired));
                    compare.textContent = paired ? "按栏目阅读" : "同题对读";
                    pair.hidden = !paired;
                    company.hidden = paired;
                    results.classList.toggle("bl-side-by-side", paired);
                    if (paired) {
                        const choices = [...brokers.keys()];
                        const a = brokers.has(left.value) ? left.value : company.value || choices[0];
                        const all = choices.length > 2 && right.value === "*";
                        const b = brokers.has(right.value) && right.value !== a ? right.value : choices.find(name => name !== a);
                        left.innerHTML = options(choices);
                        left.value = a;
                        const others = choices.filter(name => name !== a);
                        right.innerHTML = options(others) + (others.length > 1 ? '<option value="*">其余全部券商</option>' : "");
                        right.value = all ? "*" : b;
                        count.textContent = choices.length + " 家有同题资料";
                        results.innerHTML = (all ? [a, ...others] : [a, b]).map(broker => {
                            const entries = brokers.get(broker);
                            entries.sort((a,b) => (b.row.day || "").localeCompare(a.row.day || ""));
                            return `<section class="bl-series"><h2>${App.esc(broker)}</h2>
                                ${entries.map(({group, row}) => article(row, group)).join("")}</section>`;
                        }).join("");
                        return;
                    }
                    count.textContent = visible.length + " 个栏目 · " + visible.reduce((n,v) => n + v.items.length, 0) + " 篇";
                    results.innerHTML = visible.map(({group, items}, index) => `<details class="bl-series" ${index === 0 ? "open" : ""}>
                        <summary>${App.esc(group.source)}<strong>${App.esc(group.column || "两融业务百问百答")}</strong><span>${new Set(items.map(r => r.issue)).size} 期</span></summary>
                        ${ranges.get(group)}
                        ${items.map(row => article(row)).join("")}
                    </details>`).join("") || emptyHtml("没有匹配的资料");
                }
                search.oninput = topic.onchange = company.onchange = left.onchange = right.onchange = filterSeries;
                clear.onclick = () => {
                    search.value = topic.value = company.value = "";
                    paired = false;
                    filterSeries();
                };
                compare.onclick = () => {
                    paired = !paired;
                    if (paired) { left.replaceChildren(); right.replaceChildren(); }
                    filterSeries();
                };
                const types = els.list.querySelectorAll("[data-category]");
                function selectType(name) {
                    current = name;
                    const groups = groupsFor(name);
                    const names = [...new Set(groups.map(g => g.broker).filter(Boolean))];
                    const topics = [...new Set(groups.flatMap(g => g.items.flatMap(r => r.topics || [])))];
                    company.innerHTML = '<option value="">全部券商</option>' + options(names);
                    topic.innerHTML = '<option value="">全部业务主题</option>' + options(topics);
                    for (const button of types) button.setAttribute("aria-pressed", String(button.dataset.category === name));
                    search.value = "";
                    paired = false;
                    filterSeries();
                }
                for (const button of types) button.onclick = () => {
                    if (current !== button.dataset.category) selectType(button.dataset.category);
                };
                selectType(current);
            } catch (e) {
                if (signal.aborted) return;
                els.list.innerHTML = '<div class="bl-empty">专题暂时无法读取 <button type="button" class="bl-reset">重试</button></div>';
                els.list.querySelector("button").onclick = () => load(true);
            }
        }

        async function loadPool(signal) {
            beforeLoad(true);
            const query = new URLSearchParams({
                channel: "all", sort: state.sort, tab: state.tab, page: state.page,
            });
            if (state.businessLine) query.set("businessLine", state.businessLine);
            if (state.subTopic) query.set("subTopic", state.subTopic);
            if (state.tag) query.set("tag", state.tag);
            if (state.q) query.set("q", state.q);
            try {
                const d = await fetchList("/api/broker/pool?" + query, {signal});
                if (signal.aborted) return;
                const records = d.items || [];
                applyBatch(records);
                const pages = Math.max(1, Number(d.pageCount) || 1);
                const total = d.total == null ? records.length : d.total;
                els.result.textContent = `找到 ${total} 条 · 第 ${state.page}/${pages} 页`;
                renderPager(pages);
            } catch (e) {
                if (!signal.aborted) showError(e, true);
            }
        }

        async function loadSelected(reset, signal) {
            beforeLoad(reset);
            const query = new URLSearchParams({ channel: "all", limit: 40, sort: state.sort });
            if (state.businessLine) query.set("businessLine", state.businessLine);
            if (state.subTopic) query.set("subTopic", state.subTopic);
            if (state.tag) query.set("tag", state.tag);
            if (!reset && state.cursor) query.set("cursor", state.cursor);
            try {
                const d = await fetchList("/api/broker/timeline?" + query, {signal});
                if (signal.aborted) return;
                const cards = d.cards || [];
                // Refreshes can move a representative across the paging cursor.
                const ids = new Set(), groups = new Set();
                state.records = (reset ? cards : state.records.concat(cards)).filter(card => {
                    const id = card.item?.id;
                    if ((id && ids.has(id)) || (card.key && groups.has(card.key))) return false;
                    if (id) ids.add(id);
                    if (card.key) groups.add(card.key);
                    return true;
                });
                state.cursor = d.nextCursor || null;
                applyBatch(state.records);
                els.result.textContent = `已加载 ${state.records.length} 条精选`;
                els.more.hidden = !state.cursor;
                els.end.hidden = !!state.cursor || !state.records.length;
            } catch (e) {
                if (!signal.aborted) showError(e, reset);
            }
        }

        function load(reset) {
            controller?.abort();
            controller = new AbortController();
            const {signal} = controller;
            if (state.topic) return loadTopic(signal);
            if (state.view === "contracts") return loadContracts(signal);
            if (state.view === "series") return loadSeries(signal);
            if (state.view === "selected") return loadSelected(reset, signal);
            return loadPool(signal);
        }

        root.querySelector(".bl-focus input").onchange = ev => {
            focusMode = ev.target.checked;
            if (!els.list.querySelector(".bl-skeleton")) renderPool();
        };
        root.querySelector(".bl-reset").onclick = () => {
            clearTimeout(searchTimer);
            els.q.value = "";
            Object.assign(state, {tag:"", q:"", businessLine:fixedLine, subTopic:"", view:"all", sort:"time", tab:"time"});
            root.querySelector(".bl-focus input").checked = focusMode = true;
            resetAndLoad();
        };
        root.addEventListener("change", ev => {
            if (ev.target.matches("[data-correct]") && ev.target.value) vote(ev.target, ev.target.value);
        });

        function resetAndLoad() {
            review.value = "";
            reading.value = "";
            if (!state.q) state.tab = "time";
            state.page = 1;
            state.cursor = null;
            state.records = [];
            syncUrl();
            updateControls();
            load(true);
        }

        root.addEventListener("click", async ev => {
            const expand = ev.target.closest(".bl-expand");
            if (expand) {
                const open = expand.closest("article").classList.toggle("is-open");
                expand.setAttribute("aria-expanded", String(open));
                expand.textContent = open ? "收起" : "展开";
                return;
            }
            const btn = ev.target.closest("[data-vote]");
            if (btn) return vote(btn, btn.dataset.vote);
            if (ev.target.closest(".bl-feedback")) return;
            const view = ev.target.closest("[data-view]");
            if (view) {
                clearTimeout(searchTimer);
                if (state.view === "contracts" || view.dataset.view === "contracts") els.q.value = "";
                state.q = els.q.value.trim();
                state.view = view.dataset.view;
                resetAndLoad();
                return;
            }
            const line = ev.target.closest("[data-line]");
            if (line) {
                state.businessLine = line.dataset.line;
                state.subTopic = "";
                if (state.businessLine !== "margin") state.sort = "time";
                resetAndLoad();
                return;
            }
            const subTopic = ev.target.closest("[data-subtopic]");
            if (subTopic) {
                state.subTopic = subTopic.dataset.subtopic;
                resetAndLoad();
                return;
            }
            const order = ev.target.closest("[data-order]");
            if (order) {
                state.sort = order.dataset.order;
                resetAndLoad();
                return;
            }
            const tab = ev.target.closest("[data-tab]");
            if (tab) {
                state.tab = tab.dataset.tab;
                resetAndLoad();
                return;
            }
            const page = ev.target.closest("[data-page]");
            if (page && !page.disabled) {
                state.page = Number(page.dataset.page) || 1;
                syncUrl();
                load(true);
                window.scrollTo({ top: 0, behavior: "smooth" });
                return;
            }
            if (ev.target.closest("[data-clear-tag]")) {
                state.tag = "";
                resetAndLoad();
                return;
            }
            const groupButton = ev.target.closest(".bl-group-btn");
            if (groupButton) {
                const list = groupButton.nextElementSibling;
                if (!list) return;
                if (!list.dataset.loaded) {
                    list.dataset.loaded = "1";
                    if (!groupButton.dataset.story) {
                        list.innerHTML = '<div class="bl-group-row">已包含在该事件卡片中</div>';
                    } else {
                        list.innerHTML = '<div class="bl-group-row">加载中…</div>';
                        try {
                            const d = await App.fetchJson("/api/broker/stories/" + encodeURIComponent(groupButton.dataset.story));
                            const rows = (d.timeline || []).map(r => {
                                const when = bj(r.publishedAt);
                                const title = /^https?:\/\//i.test(r.url || "")
                                    ? `<a href="${attr(r.url)}" target="_blank" rel="noopener">${App.esc(r.title || "")}</a>`
                                    : App.esc(r.title || "");
                                return `<div class="bl-group-row"><span>${when ? `${when.date} ${when.time}` : "—"} · ${App.esc((r.source || {}).name || "")}</span><span>${title}</span></div>`;
                            }).join("");
                            list.innerHTML = `${d.digest ? `<div class="bl-digest">${App.esc(d.digest)}</div>` : ""}${rows || '<div class="bl-group-row">暂无进展</div>'}`;
                        } catch (e) {
                            list.innerHTML = '<div class="bl-group-row">事件脉络加载失败</div>';
                        }
                    }
                }
                list.hidden = !list.hidden;
                groupButton.setAttribute("aria-expanded", String(!list.hidden));
                return;
            }
            const card = ev.target.closest(".bl-row[data-id]");
            const toggle = ev.target.closest("[data-read]");
            if (card?.dataset.id && (toggle || ev.target.closest(".bl-row-title a"))) {
                updateReading(card, toggle);
            }
        });

        els.search.addEventListener("submit", ev => {
            ev.preventDefault();
            clearTimeout(searchTimer);
            state.q = els.q.value.trim();
            resetAndLoad();
        });
        els.q.addEventListener("input", () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
                state.q = els.q.value.trim();
                resetAndLoad();
            }, 450);
        });
        els.more.addEventListener("click", () => load(false));
        document.addEventListener("keydown", ev => {
            if (ev.key === "/" && !els.search.hidden && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) {
                ev.preventDefault();
                els.q.focus();
            }
        });

        if (state.topic) {
            state.view = "all";
            root.closest("main").querySelector("h1").textContent = "机构研究档案";
            root.closest("main").querySelector(".page-sub").textContent = "跟踪业务变化，筛选值得核实的同业做法";
            focusMode = false;
            root.querySelectorAll(".bl-topic-filter").forEach(el => { el.hidden = true; });
        }
        updateControls();
        syncUrl();
        load(true);
    }

    window.BrokerList = { mount, relTime };
})();
