/* 券商研究 · 全站共享布局（2026-11 改建 v3）。
 * 职责：登录守卫（无 token 跳 login）、按菜单权限过滤侧栏、注入导航、公共工具函数。
 * 用法：<script src="/assets/layout.js" defer></script>，body 里不再写 <aside class="sidebar">。
 * 新增/调整页面只需改 NAV 配置。
 */
(function () {
    "use strict";

    const loginPage = location.pathname === "/login.html";
    const ICON = {
        workbench: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2.5 8 8 2.8 13.5 8"/><path d="M4 7.2V13h8V7.2"/></svg>',
        market: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2.5 11.5a5.5 5.5 0 0 1 11 0"/><path d="M8 11.5 11 7"/><circle cx="8" cy="11.5" r="1" fill="currentColor" stroke="none"/></svg>',
        industry: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></svg>',
        mainline: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M10.5 5.5 9 9l-3.5 1.5L7 7z"/></svg>',
        broker: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2 13.5h12"/><path d="M3.5 13.5V6.5L8 2.5l4.5 4v7"/><path d="M6.5 13.5v-3h3v3"/></svg>',
        feed: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2.5 4h11M2.5 8h11M2.5 12h6.5"/></svg>',
        topics: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="4" cy="4" r="1.8"/><circle cx="12" cy="4" r="1.8"/><circle cx="4" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/></svg>',
        admin: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.8M8 12.4v1.8M1.8 8h1.8M12.4 8h1.8M3.6 3.6l1.3 1.3M11.1 11.1l1.3 1.3M12.4 3.6l-1.3 1.3M4.9 11.1l-1.3 1.3"/></svg>',
        app: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><rect x="4" y="1.5" width="8" height="13" rx="2"/><path d="M7 12.5h2"/></svg>',
        about: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="8" cy="8" r="6.5"/><path d="M8 7.5v4M8 4.8v.2"/></svg>',
        versions: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2.5h6l2 2v9H4z"/><path d="M10 2.5v2h2M6.5 7h3M6.5 9.5h3M6.5 12h2"/></svg>',
    };

    /* 导航单一数据源：{group: null=置顶项} */
    const NAV = [
        {
            group: "投资信号", items: [
                { href: "/briefdesk.html", label: "工作台", icon: ICON.workbench },
                { href: "/signals.html", label: "指标信号", icon: ICON.market },
                { href: "/strategies.html", label: "策略技巧", icon: ICON.mainline },
                { href: "/industry.html", label: "行业轮动", icon: ICON.industry },
            ],
        },
        {
            group: "券商动态", items: [
                { href: "/broker-about.html", label: "功能简介", icon: ICON.about },
                { href: "/broker-research.html", label: "同业工作台", icon: ICON.workbench },
                { href: "/broker-feed.html", label: "全部动态", icon: ICON.feed },
                { href: "/broker-margin.html", label: "融资融券", icon: ICON.broker },
                { href: "/broker-wealth.html", label: "财富管理", icon: ICON.market },
                { href: "/broker-orgs.html", label: "机构追踪", icon: ICON.topics },
                { href: "/broker-terminal.html", label: "交易终端", icon: ICON.app },
            ],
        },
        {
            /* 管理后台：独立菜单组，仅 admin 角色可见（由 /auth/me 菜单权限控制） */
            group: "管理后台", items: [
                { href: "/admin.html", label: "系统管理", icon: ICON.admin },
                { href: "/admin-versions.html", label: "版本记录", icon: ICON.versions },
            ],
        },
    ];
    // Shortcuts can refine an existing grant. Only fixed page suffixes are
    // permitted here, never a destination derived from the search string.
    const SHORTCUTS = [
        ["/signals.html", "#etf", "低频 ETF 信号", "ETF筛选 低频交易 观察池", true],
        ["/signals.html", "#research", "投研实验室", "信号研究 策略回测 逐日复盘 研究记录", true],
        ["/broker-research.html", "?workspace=practices", "两融做法对读", "同业对读 业务环节"],
        ["/broker-margin.html", "?view=contracts", "两融合同", "合同库 券商合同 条款对比 合同变更"],
        ["/broker-margin.html", "?view=series", "业务知识库", "系列专题 公众号"],
        ["/broker-margin.html", "?view=selected", "两融精选", "精选动态"],
        ["/broker-terminal.html", "?tab=archive", "两融档案"],
        ["/broker-terminal.html", "?tab=versions", "版本演进", "版本更新"],
        ["/broker-terminal.html", "?tab=evolution", "功能演进"],
        ["/broker-terminal.html", "?tab=matrix", "功能矩阵"],
        ["/broker-terminal.html", "?tab=compare", "功能对比"],
    ];

    function currentPath() {
        let p = location.pathname;
        if (p === "" || p === "/" || p === "/index.html") p = "/briefdesk.html";
        return p;
    }

    // 只带回页面实际使用的筛选条件。登录页将其放在片段中，避免把搜索词再写进登录请求。
    const listFilters = "businessLine category subTopic view mode sort tab q tag topic name scope page";
    const returnFilters = new Map([
        ["/broker-terminal.html", "tab appKey appKeys featureKey days scope margin store version"],
        ["/broker-research.html", "workspace scene brokers scope days source q view domain technology step org selected cases page"],
        ["/broker-feed.html", listFilters], ["/broker-margin.html", listFilters],
        ["/broker-wealth.html", listFilters], ["/broker-orgs.html", listFilters],
        ["/broker.html", "category"],
    ]);

    function pageState(path, suffix) {
        if (!/^[?#]/.test(suffix) || suffix.length > 8192) return "";
        const [search, anchor] = suffix.split("#", 2);
        const allowed = (returnFilters.get(path) || "").split(" ");
        const query = new URLSearchParams();
        for (const [key, value] of new URLSearchParams(search)) {
            if (key && allowed.includes(key) && !query.has(key)) query.set(key, value);
        }
        const hash = /^[A-Za-z][\w.-]{0,99}$/.test(anchor || "") ? "#" + anchor : "";
        const filters = query.toString();
        return (filters ? "?" + filters : "") + hash;
    }

    let redirecting = false;
    function requireLogin() {
        if (loginPage || redirecting) return;
        redirecting = true;
        const path = currentPath();
        const state = pageState(path, location.search + location.hash);
        location.replace("/login.html?from=" + encodeURIComponent(path) +
            (state ? "#return=" + encodeURIComponent(state) : ""));
    }

    function allowedPaths(me) {
        const paths = new Set(me.menus.map(m => m.path).filter(p =>
            /^\/[a-z0-9-]+\.html$/.test(p) && p !== "/login.html"));
        // 保留已登录用户的旧书签，忽略仍留在历史角色中的版本菜单。
        paths.delete("/broker-versions.html");
        paths.delete("/admin-versions.html");
        if (me.user.is_admin === true) paths.add("/admin-versions.html");
        if (paths.has("/broker-feed.html")) paths.add("/broker-research.html");
        return paths;
    }

    function loginDestination(me) {
        const paths = [...allowedPaths(me)];
        const from = new URLSearchParams(location.search).get("from") || "";
        const path = from.split(/[?#]/, 1)[0];
        // 先按当前用户菜单精确匹配路径，不把外部地址或未经核准的路径交给浏览器。
        if (paths.includes(path)) {
            const suffix = from.slice(path.length) || new URLSearchParams(location.hash.slice(1)).get("return") || "";
            return path + pageState(path, suffix);
        }
        if (!me.user.is_admin && paths.includes("/broker-feed.html")) return "/broker-feed.html";
        return paths[0] || "/briefdesk.html";
    }

    function linkHtml(it, cur) {
        const active = it.href === cur ? "active" : "";
        return `<a href="${it.href}" class="${active}"${active ? ' aria-current="page"' : ""}>${it.icon}${it.label}</a>`;
    }

    // Only build results from the current session's permitted links.
    function quickJump(aside, groups, cur, admin) {
        const trigger = aside.querySelector(".jump-trigger");
        const dialog = document.createElement("dialog");
        dialog.className = "jump-dialog";
        dialog.setAttribute("aria-label","快速跳转");
        dialog.innerHTML = `<div class="jump-head">${searchIcon}<input type="search" placeholder="搜索页面或业务名称" aria-label="搜索页面" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="jump-results" autofocus><button type="button" aria-label="关闭">Esc</button></div>
            <div role="listbox" aria-label="页面" id="jump-results"></div>
            <div class="jump-hint"><span>↑ ↓ 选择　↵ 打开　Esc 关闭　</span><button type="button" class="jump-health">访问诊断</button></div>`;
        document.body.append(dialog);
        dialog.querySelector(".jump-health").onclick = () => {
            dialog.close();
            showAccessLog();
        };
        const input = dialog.querySelector("input");
        const results = dialog.querySelector("#jump-results");
        const entries = groups.flatMap(g => g.items.map(item => ({...item, group:g.group})));
        const shortcuts = [];
        for (const [path, suffix, label, terms = "", restricted] of SHORTCUTS) {
            const parent = entries.find(e => e.href === path);
            if (parent && (!restricted || admin)) shortcuts.push({
                group: parent.label, href: path + suffix, label, icon: parent.icon,
                search: (label + " " + terms).toLowerCase().replaceAll(" ", ""),
            });
        }
        const aliases = {融资融券:"两融 信用",交易终端:"APP 版本 苹果 逐版回看 档案",同业工作台:"周报 讨论",指标信号:"回测",系统管理:"账号 权限"};
        let filtered, index;
        function highlight(i) {
            if (!filtered.length) return;
            index = (i + filtered.length) % filtered.length;
            [...results.children].forEach((item,j) => item.setAttribute("aria-selected",String(j === index)));
            const active = results.children[index];
            input.setAttribute("aria-activedescendant",active.id);
            active.scrollIntoView({block:"nearest"});
        }
        function render() {
            const q = input.value.trim().toLowerCase();
            filtered = entries.filter(e => [e.label,e.group,aliases[e.label]].join(" ").toLowerCase().includes(q));
            // Preserve the primary result for existing short menu aliases.
            if (q && !filtered.some(e => (aliases[e.label] || "").toLowerCase().split(" ").includes(q))) {
                const word = q.replace(/\s/g, "");
                filtered.push(...shortcuts.filter(e => e.search.includes(word)));
            }
            input.removeAttribute("aria-activedescendant");
            results.innerHTML = filtered.map((e,i) => `<a id="jump-${i}" role="option" tabindex="-1" href="${e.href}">${e.icon}${e.label}<small>${e.href === cur ? "当前页面" : e.group}</small></a>`).join("") || '<p>没有匹配的页面</p>';
            highlight(q ? 0 : Math.max(0,filtered.findIndex(e => e.href === cur)));
        }
        function toggle() {
            if (dialog.open) return dialog.close();
            if (document.querySelector("dialog[open]")) return;
            input.value = "";
            dialog.showModal();
            render();
            input.focus();
        }
        trigger.onclick = toggle;
        dialog.querySelector("button").onclick = () => dialog.close();
        dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
        input.oninput = render;
        input.onkeydown = e => {
            if (e.isComposing) return;
            if (e.key === "Escape") {
                e.preventDefault();
                dialog.close();
                return;
            }
            if (["ArrowDown","ArrowUp"].includes(e.key)) {
                e.preventDefault();
                highlight(index + (e.key === "ArrowDown" ? 1 : -1));
            }
            if (e.key === "Enter" && filtered.length) {
                e.preventDefault();
                results.children[index].click();
            }
        };
        document.addEventListener("keydown", e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !e.isComposing) {
                e.preventDefault();
                if (!e.repeat) toggle();
            }
        });
    }

    const searchIcon = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.8"/><path d="m13 13 4.5 4.5"/></svg>';

    /* 登录守卫 + 菜单权限过滤 + 侧栏注入 */
    // 本标签仅保留固定类别、状态和耗时。不存 URL、参数、正文、错误原文或身份。
    const accessKey = "briefdesk-access-v1";
    function readAccess() {
        try {
            const rows = JSON.parse(sessionStorage.getItem(accessKey));
            return Array.isArray(rows) ? rows.filter(x => typeof x === "string").slice(-20) : [];
        } catch { return []; }
    }
    function recordAccess(url, status, start, attempt, timing) {
        const elapsed = Math.round(performance.now() - start);
        if (!attempt && status === 200 && elapsed < 2000) return;
        const routes = [
            ["/api/auth/me", "登录状态"], ["/api/auth/login","登录提交"],
            ["/api/invest/brief","工作台"], ["/api/broker/apps","交易终端"],
            ["/api/broker/pool","动态列表"], ["/api/broker/topic-hub","机构追踪"],
            ["/api/broker/research","同业工作台"], ["/api/broker/","券商动态"],
            ["/api/admin/","管理后台"]
        ];
        const label = routes.find(([prefix]) => String(url).startsWith(prefix))?.[1] || "其他请求";
        const server = ["auth","handler","pool","window"].map((key,i) => {
            const ms = timing?.match(new RegExp(key+";dur=([0-9.]+)"))?.[1];
            return ms ? [" 鉴权"," 处理"," 其中资讯读取"," 日期筛选与反馈"][i] + ms + "ms" : "";
        }).join("");
        const line = new Date().toLocaleString("zh-CN", {timeZone:"Asia/Shanghai",hour12:false}) +
            " · " + label + (attempt ? " 重试" : "") + " · " + status + " · " + elapsed + "ms" + server;
        try { sessionStorage.setItem(accessKey, JSON.stringify([...readAccess(),line].slice(-20))); } catch {}
    }
    function showAccessLog() {
        const dialog = document.createElement("dialog");
        dialog.className = "jump-dialog";
        dialog.setAttribute("aria-label","访问诊断");
        dialog.innerHTML = '<div class="jump-head"><strong>访问诊断</strong><button type="button">关闭</button></div>' +
            '<p class="jump-hint">本标签页最近 20 条异常、重试或超过 2 秒的请求。北京时间，仅保存在浏览器中。</p>' +
            '<div class="jump-hint"></div>' +
            '<div class="jump-head"><button type="button">清空记录</button></div>';
        const rows = dialog.querySelector("div.jump-hint");
        rows.textContent = readAccess().reverse().join("\n") || "暂无记录";
        const [close, clear] = dialog.querySelectorAll("button");
        close.onclick = () => dialog.close();
        clear.onclick = () => {
            try { sessionStorage.removeItem(accessKey); } catch {}
            rows.textContent = "暂无记录";
        };
        dialog.onclose = () => dialog.remove();
        document.body.append(dialog);
        dialog.showModal();
    }
    document.getElementById("login-diagnostics")?.addEventListener("click", showAccessLog);

    // 只共享当前文档内并发的身份请求，不跨页面或登录会话缓存。
    let identityRequest;
    function identity() {
        return identityRequest ||= fetchJson("/api/auth/me").finally(() => { identityRequest = null; });
    }
    async function mount() {
        let me = null;
        try {
            me = await identity();
            if (!me?.user || !Array.isArray(me.menus)) throw new Error();
        } catch (e) {
            if (e.status === 401) return;
            const panel = document.createElement("main");
            panel.className = "content";
            panel.setAttribute("role", "alert");
            const title = document.createElement("h1");
            title.textContent = e.status === 403 ? "当前账号无权访问" : "暂时无法连接登录服务";
            const hint = document.createElement("p");
            hint.textContent = e.status === 403 ? "请联系管理员核对菜单权限。" :
                "登录状态尚未确认，请稍后重试。" + (e.status ? " HTTP " + e.status : "");
            const retry = document.createElement("button");
            retry.type = "button";
            retry.className = "btn-primary";
            retry.textContent = "重新加载";
            retry.onclick = () => location.reload();
            const info = document.createElement("button");
            info.textContent = "访问诊断";
            info.className = "bt-ghost";
            info.onclick = showAccessLog;
            panel.append(title, hint, retry, info);
            document.body.replaceChildren(panel);
            return;
        }

        const allowed = allowedPaths(me);
        const visibleNav = NAV.map(g => ({
            group: g.group,
            items: g.items.filter(it => allowed.has(it.href)),
        })).filter(g => g.items.length);
        const cur = currentPath();
        if (!me.user.is_admin && !allowed.has(cur)) {
            const first = visibleNav[0]?.items[0]?.href;
            if (first) {
                location.replace(allowed.has("/broker-feed.html") ? "/broker-feed.html" : first);
            } else {
                document.body.innerHTML = '<main>暂无可访问的页面，请联系管理员。<button>退出登录</button></main>';
                document.querySelector("main button").onclick = async () => {
                    await fetch("/api/auth/logout", { method: "POST" });
                    location.replace("/login.html");
                };
            }
            return;
        }
        const aside = document.createElement("aside");
        aside.className = "sidebar";
        const nav = visibleNav.map(g =>
            (g.group ? `<div class="nav-group-label">${g.group}</div>` : "") +
            g.items.map(it => linkHtml(it, cur)).join("")
        ).join("");
        const user = me && me.user;
        aside.innerHTML = `
            <div class="side-logo">
                <img src="/assets/research.svg" width="34" height="34" alt="">
                <span class="sl-names">
                    <span class="sl-name">券商研究</span>
                    <span class="sl-en">BROKER RESEARCH</span>
                </span>
            </div>
            <button type="button" class="jump-trigger" aria-label="快速跳转" aria-haspopup="dialog">${searchIcon}<span>快速跳转</span><kbd>${navigator.platform.includes("Mac") ? "⌘ K" : "Ctrl K"}</kbd></button>
            <nav class="side-nav" aria-label="主导航">${nav}</nav>
            <div class="side-bottom">
                ${user ? `<a href="#" id="logout-link" title="退出登录"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M6 2.5H3v11h3M6.5 8h7M11 5.5 13.5 8 11 10.5"/></svg>${esc(user.display_name || user.username)} · 退出</a>` : ""}
            </div>`;
        document.body.prepend(aside);
        quickJump(aside,visibleNav,cur,user.is_admin === true);
        const current = aside.querySelector(".side-nav .active");
        if (current) {
            const menu = current.parentElement;
            if (menu.scrollWidth > menu.clientWidth) menu.scrollLeft = current.offsetLeft - menu.offsetLeft - 12;
            if (current.offsetTop + current.offsetHeight > menu.clientHeight) menu.scrollTop = current.offsetTop - menu.offsetTop - 32;
        }
        const lo = document.getElementById("logout-link");
        if (lo) lo.addEventListener("click", async ev => {
            ev.preventDefault();
            try { sessionStorage.removeItem(accessKey); } catch {}
            try { await fetch("/api/auth/logout", { method: "POST" }); } catch (e) { /* ignore */ }
            location.replace("/login.html");
        });
        return me;
    }

    const ready = loginPage ? Promise.resolve() : new Promise(resolve => {
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", resolve, {once:true});
        else resolve();
    }).then(mount);

    /* ── 公共工具（window.App） ── */
    function esc(s) { const d = document.createElement("div"); d.textContent = s == null ? "" : String(s); return d.innerHTML; }

    // 只重试可安全重复的读取。取消、权限拒绝及所有写操作直接返回。
    async function fetchJson(url, opts = {}) {
        const auth = url === "/api/auth/me";
        const path = String(url).split("?")[0];
        const retryable = (opts.method || "GET").toUpperCase() === "GET" &&
            (auth || path === "/api/invest/brief" ||
                /^\/api\/broker\/(?:pool|margin-series|timeline|about|about-flow|(?:research|topic-hub|stories)(?:\/[^/]+)?|apps(?:\/(?:archive|catalog|follows|features\/(?:matrix|timeline)))?)$/.test(path));
        for (let attempt = 0; ; attempt++) {
            const started = performance.now();
            let timing;
            const controller = auth ? new AbortController() : null;
            const timer = auth ? setTimeout(() => controller.abort(), 5000) : null;
            let delay = 350 + Math.random() * 200;
            try {
                const r = await fetch(url, auth ? {...opts, cache:"no-store", signal:controller.signal} : opts);
                timing = r.headers.get("Server-Timing");
                if (r.ok) {
                    const data = await r.json();
                    recordAccess(url, 200, started, attempt, timing);
                    return data;
                }
                if (r.status === 401) requireLogin();
                let msg = "HTTP " + r.status;
                if ([502,503,504].includes(r.status)) {
                    msg = "服务暂时不可用，请稍后重试（HTTP " + r.status + "）";
                    if (r.headers.get("Retry-After") === "1") delay = 1000;
                } else {
                    try { msg = (await r.json()).detail || msg; } catch (_) {}
                }
                throw Object.assign(new Error(msg), {status:r.status});
            } catch (error) {
                if (!opts.signal?.aborted && !(auth && loginPage && error.status === 401)) {
                    const code = controller?.signal.aborted ? "超时" : error.status ||
                        (error instanceof SyntaxError ? "响应格式错误" : "连接失败");
                    recordAccess(url, code, started, attempt, timing);
                }
                const transient = [502,503,504].includes(error.status) ||
                    error instanceof TypeError || controller?.signal.aborted;
                if (!retryable || attempt || !transient || opts.signal?.aborted) throw error;
            } finally {
                if (timer !== null) clearTimeout(timer);
            }
            await new Promise(resolve => setTimeout(resolve, delay));
            opts.signal?.throwIfAborted?.();
        }
    }

    /* 时钟：App.startClock("clock-time", "clock-date")，元素缺哪个传 null */
    function startClock(timeId, dateId) {
        const t = timeId && document.getElementById(timeId);
        const d = dateId && document.getElementById(dateId);
        function tick() {
            const n = new Date();
            if (t) t.textContent = n.toTimeString().slice(0, 8);
            if (d) d.textContent = n.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit", weekday: "short" });
        }
        setInterval(tick, 1000); tick();
    }

    /* 轻提示 */
    let toastEl = null, toastTimer = null;
    function toast(msg) {
        if (!toastEl) {
            toastEl = document.createElement("div");
            toastEl.style.cssText = "position:fixed;bottom:24px;left:50%;transform:translate(-50%,20px);background:#16181d;color:#fff;padding:7px 16px;border-radius:6px;font-size:12px;opacity:0;transition:all .25s;z-index:400;pointer-events:none";
            document.body.appendChild(toastEl);
        }
        toastEl.textContent = msg;
        requestAnimationFrame(() => { toastEl.style.opacity = "1"; toastEl.style.transform = "translate(-50%,0)"; });
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { toastEl.style.opacity = "0"; toastEl.style.transform = "translate(-50%,20px)"; }, 2200);
    }

    // Fixed local asset URLs from our page templates only. Parallel callers
    // await the same load. A failed file can be fetched again without a reload.
    const assets = new Map();
    function loadAsset(url, name) {
        if (typeof url !== "string" || !/^\/(?:assets\/[a-z0-9-]+\.(?:css|js)|assets\/signal-lab\/lab\.css|echarts\.min\.js)\?v=[a-f0-9]{12}$/.test(url))
            return Promise.reject(new Error("资源路径无效"));
        if (!assets.has(url)) {
            const css = url.includes(".css?");
            const node = document.createElement(css ? "link" : "script");
            if (css) {
                node.rel = "stylesheet";
                node.href = url;
            } else {
                node.async = false;
                node.src = url;
            }
            const task = new Promise((resolve,reject) => {
                node.onload = () => !name || window[name] ? resolve() : reject(new Error("脚本未就绪"));
                node.onerror = () => reject(new Error("资源加载失败"));
                document.head.append(node);
            }).catch(error => {
                node.remove();
                assets.delete(url);
                throw error;
            });
            assets.set(url,task);
        }
        return assets.get(url).then(() => name ? window[name] : undefined);
    }
    window.App = { ready, identity, loginDestination, esc, fetchJson, startClock, toast, loadAsset };
})();
