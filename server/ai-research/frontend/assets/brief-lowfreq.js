/* 展示已入库的两次市场观察。ETF 自选数据与策略留在独立的浏览器实验室。 */
(() => {
    "use strict";
    const measures = [
        { key: "anchor_dev", name: "五年均线偏离", unit: "%",
          source: "沪深 300 收盘",
          rule: "比较沪深 300 收盘与 1,250 日均线。偏离达到 +15% 时进入暂停加仓区。市场状态条用 ±20% 标注显著偏离，越过外侧边界时列入变动候选。" },
        { key: "fund_3y_ann", name: "偏股基金年化", unit: "%",
          source: "偏股基金指数",
          rule: "用最近 756 个交易日的累计收益换算三年年化。达到 30% 时关注过热风险，降至 −10% 或以下时复核底部条件。" },
        { key: "equity_bond_gap", name: "股债收益差", unit: "个百分点",
          source: "偏股和债券基金同日收盘",
          rule: "偏股基金与债券基金近三年累计收益相减。差值达到 50 个百分点为偏高，达到 100 为顶部共振区，零或以下为股弱债强。" },
        { key: "zz500", name: "中证 500 波段", unit: "%",
          rule: "自极值反向变化达到 8% 才确认转折。当前波段尚未闭合。用同方向已完成波段计算幅度分位，达到 90% 时复核极端程度。" },
    ];
    const signed = n => (n > 0 ? "+" : "") + n.toFixed(2);
    const isDate = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s)
        && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
    const dateLabel = value => isDate(value) ? value : "日期待核";
    const value = (item, reading) => Number.isFinite(reading?.value) ? signed(reading.value) + item.unit : "暂无";
    function complete(item, reading) {
        return Number.isFinite(reading?.value) && typeof reading.label === "string" && reading.label.length > 0
            && (item.key !== "zz500" || (["上涨", "下跌"].includes(reading.dir) && Number.isFinite(reading.pct)));
    }
    function observation(item, stamp, r) {
        const wave = item.key === "zz500" && ["上涨", "下跌"].includes(r?.dir);
        const stats = wave ? [
            r.dir + "段", Number.isInteger(r.days) ? r.days + " 个交易日" : "",
            Number.isFinite(r.pct) ? "幅度分位 " + r.pct.toFixed(1) + "%" : "缺历史分位",
        ].filter(Boolean).join(" · ") : "";
        return `<div><time>${dateLabel(stamp)}</time>
            <strong>${value(item, r)}</strong>
            <div>${complete(item, r) ? App.esc(r.label) : "数据不足"}</div>
            ${stats ? `<small>${stats}</small>` : ""}</div>`;
    }
    function detail(item, prev, now, cache) {
        const { before, current, change } = item;
        const previous = prev ? observation(item, prev.date, before) : "<div>暂无早一期记录</div>";
        const delta = !item.comparable ? "暂不能比较"
            : item.key === "zz500" && current.dir !== before.dir ? "波段换向，幅度分开看"
            : `较上期 ${signed(Math.round((current.value - before.value) * 100) / 100)} 个百分点`;
        let source;
        if (item.source) {
            const end = cache?.[item.key];
            const known = isDate(end) && end <= now.date;
            source = known ? item.source + "可查至 " + end + (end < now.date ? "，早于本期汇总日，可能沿用前值。" : "。")
                : item.source + "缓存日期待核。";
            source += " 缓存日期不能证明本期计算实际使用了哪一天的行情。";
        } else {
            source = "中证 500 原始行情日期未单独保存。此处日期为汇总日，可能沿用前值。";
        }
        return `<div class="lf-title"><h3>${item.name}</h3><span>${change} · ${delta}</span></div>
            <div class="lf-pair">${previous}${observation(item, now.date, current)}</div>
            <p>${item.rule}</p><p class="lf-source">${source}</p>`;
    }

    window.showBriefLow = (root, brief) => {
        const { current, previous, cache_through: cache } = brief.low_frequency || {};
        const today = brief.date;
        const valid = isDate(today) && isDate(current?.date) && current.date <= today
            && brief.source_dates?.["低频"] === current.date;
        const prev = valid && isDate(previous?.date) && previous.date < current.date ? previous : null;
        const items = measures.map(item => {
            const before = prev?.readings?.[item.key];
            const row = current?.readings?.[item.key];
            const comparable = complete(item, before) && complete(item, row);
            const changed = comparable && (before.label !== row.label || before.dir !== row.dir);
            const change = changed ? "分区变化" : comparable ? "分区未变" : "待补数据";
            return { ...item, before, current: row, comparable, changed, change };
        });
        const changes = items.filter(r => r.changed).length;
        const count = items.filter(r => r.comparable).length;
        const stats = count ? `${count} 项可比 · ${changes} 项分区变化` : "缺少可比数据";
        const status = valid ? `汇总 ${current.date} · ${stats}`
            : current ? "汇总日期不一致，暂不判读" : "暂无低频汇总";
        const age = valid ? (Date.parse(today) - Date.parse(current.date)) / 86400000 : 0;
        const ageNote = age ? `<span class="lf-warn">距查看日 ${age} 个自然日</span>` : "";
        root.innerHTML = `<div class="lf-bar">
            <div><h2>低频复核</h2><div class="lf-status">${status} ${ageNote}</div></div>
            <nav aria-label="投研步骤"><a href="/signals.html#etf">低频 ETF 观察池</a>
                <a href="/signals.html#research">投研实验室</a><a href="#review">记录判断</a></nav>
            </div>${valid ? `<div class="lf-content">
                <div class="lf-index" role="group" aria-label="选择复核指标">${items.map((item, i) =>
                    `<button type="button" data-check="${i}" aria-pressed="false" aria-controls="lf-detail">
                        <span>${item.name}</span><b>${value(item, item.current)}</b>
                        <small>${item.change}</small></button>`).join("")}</div>
                <div id="lf-detail" aria-live="polite" aria-atomic="true"></div></div>` : ""}
            <p class="lf-note">市场指标仅供研究。观察池使用本机导入的 ETF 行情，市场分区不自动改变交易条件。</p>`;
        root.hidden = false;
        if (!valid) return;
        const buttons = root.querySelectorAll("[data-check]");
        function select(index) {
            buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === index)));
            root.querySelector("#lf-detail").innerHTML = detail(items[index], prev, current, cache);
        }
        buttons.forEach((button, i) => button.addEventListener("click", () => select(i)));
        select(Math.max(0, items.findIndex(r => r.changed)));
    };
})();
