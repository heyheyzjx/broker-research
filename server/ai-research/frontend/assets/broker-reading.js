/* Shared by the business lists and historical featured timeline. */
(function () {
    "use strict";

    const dateFormat = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false,
    });
    const undated = Object.freeze({dayKey: "", date: "日期待核", week: "", time: ""});

    function bj(value) {
        if (typeof value !== "string" || !value.trim()) return null;
        const instant = new Date(value);
        if (!Number.isFinite(instant.getTime())) return null;
        const p = {};
        for (const part of dateFormat.formatToParts(instant)) p[part.type] = part.value;
        const dayKey = `${p.year}-${p.month}-${p.day}`;
        return { dayKey, date: dayKey, week: p.weekday, time: `${p.hour}:${p.minute}` };
    }

    function dated(records, time) {
        return records.map(record => ({record, day: bj(time(record)) || undated}));
    }

    // Priority and relevance sorts can return to an earlier date. A heading
    // describes only the uninterrupted run beneath it, preserving API order.
    function sections(rows) {
        const result = [];
        for (const row of rows) {
            const day = row.day;
            let last = result.at(-1);
            if (!last || last.day.dayKey !== day.dayKey) {
                last = {day, rows: []};
                result.push(last);
            }
            last.rows.push(row);
        }
        return result;
    }

    function readSet() {
        try {
            const ids = JSON.parse(localStorage.getItem("broker_read") || "[]");
            if (Array.isArray(ids)) return new Set(ids);
        } catch { /* The browser may deny storage. */ }
        return new Set();
    }

    function markRead(id) {
        const ids = readSet();
        ids.add(id);
        try { localStorage.setItem("broker_read", JSON.stringify([...ids].slice(-2000))); }
        catch { /* The current tab still displays the read marker. */ }
    }

    window.BrokerReading = Object.freeze({bj, dated, sections, readSet, markRead});
})();
