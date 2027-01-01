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

    // The old unscoped list has no owner. Never assign it to whoever signs in next.
    const limit = 2000;
    let key = null, memory = null;
    const ready = App.ready.then(me => {
        const id = me?.user?.id;
        if (Number.isSafeInteger(id) && id > 0) key = "broker_read:v2:" + id;
    });

    // Start the list request and identity check together. Never render another
    // user's markers while identity is pending or issue a second identity lookup.
    async function fetchList(url, options) {
        const [data] = await Promise.all([App.fetchJson(url, options), ready]);
        return data;
    }

    function readSet() {
        if (!key || memory) return new Set(memory);
        let raw;
        try { raw = localStorage.getItem(key); }
        catch { memory = []; }
        if (!raw) return new Set();
        try {
            const ids = JSON.parse(raw);
            if (Array.isArray(ids)) return new Set(ids.slice(-limit).filter(x => typeof x === "string" && x));
        } catch { /* Corrupt data is not a reason to consult a different account. */ }
        return new Set();
    }

    function markRead(id, read = true) {
        const ids = readSet();
        if (!id) return ids;
        ids.delete(String(id));
        if (read) ids.add(String(id));
        if (ids.size > limit) ids.delete(ids.values().next().value);
        const next = [...ids];
        if (key && !memory) {
            try {
                localStorage.setItem(key, JSON.stringify(next));
                return ids;
            } catch { /* Retain the same result on subsequent local renders. */ }
        }
        memory = next;
        App.toast("阅读标记仅在本次页面有效");
        return ids;
    }

    window.BrokerReading = Object.freeze({bj, dated, sections, readSet, markRead, fetchList});
})();
