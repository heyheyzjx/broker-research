/* Find literal amendment cells in the same legal issuer's indexed contracts.
 * A text occurrence establishes neither edition precedence nor applicability. */
(function (site) {
    "use strict";
    const directions = ["before", "after"];
    const sideName = {before:"修订前", after:"修订后"};
    const skipped = {empty:"原格留空", short:"文字过短", partial:"摘录不完整"};
    const token = /[\p{Number}零〇一二三四五六七八九十百千万亿两A-Za-zＡ-Ｚａ-ｚ.,．，%％+＋\-－−:/]/u;

    // Keep offsets in raw UTF-16 text, including original line breaks inside the hit.
    function normalize(raw, offsets) {
        let text = "";
        for (const m of raw.matchAll(/\s+|\S+/gu)) {
            const run = m[0], start = m.index;
            if (/\s/u.test(run[0])) {
                if (start && start + run.length < raw.length &&
                    token.test(raw[start-1]) && token.test(raw[start+run.length])) {
                    text += " ";
                    offsets?.push(start);
                }
            } else {
                text += run;
                if (offsets) for (let i=0; i<run.length; i++) offsets.push(start+i);
            }
        }
        return text;
    }

    function prepare(raw) {
        if (!raw.trim()) return {skip:"empty"};
        if (/[…�□\u200b]|\.{3}|。{3}/u.test(raw)) return {skip:"partial"};
        if ((raw.match(/[\p{Script=Han}\p{L}\p{Number}]/gu) || []).length < 12) return {skip:"short"};
        return {needle:normalize(raw)};
    }

    function locate(part, text, offsets, needle) {
        const numeric = /[\p{Number}A-Za-zＡ-Ｚａ-ｚ]/u;
        for (let start=text.indexOf(needle); start !== -1; start=text.indexOf(needle,start+1)) {
            const end = start+needle.length;
            const left = text[start-1], right = text[end];
            if (left && numeric.test(left) && numeric.test(needle[0]) ||
                right && numeric.test(right) && numeric.test(needle.at(-1))) continue;
            // A quotation may begin after an exception, or end just before a qualification.
            const bounded = (!left || /[。；：！？]/u.test(left) ||
                left === "条" && text.slice(0,start) === normalize(part.items[0].label)) &&
                (!right || /[。；：！？]/u.test(needle.at(-1)));
            return {part, start:offsets[start], end:offsets[end-1]+1, bounded};
        }
    }

    async function check(items, library, read, current) {
        const legal = items[0].doc.legal;
        if (!legal?.trim() || items.some(x=>x.doc !== items[0].doc)) throw Error();
        // The common reader caches by id across the entire catalogue, not per legal issuer.
        if (new Set(library.map(d=>d.id)).size !== library.length || !library.includes(items[0].doc)) throw Error();
        const docs = library.filter(d=>d.legal===legal && d.kind==="contract" && !d.retained && d.state==="indexed");
        const records = items.map(item=>({item, sides:directions.map(side=>
            ({side, ...prepare(item.r[side]), hits:[]}))}));
        const targets = records.flatMap(r=>r.sides).filter(s=>s.needle);
        if (targets.length) {
            for (const doc of docs) {
                if (!current()) return;
                if (!/^[a-f0-9]{64}$/.test(doc.readingKey) || !Number.isSafeInteger(doc.count) || doc.count<1) throw Error();
                if (!Number.isSafeInteger(doc.pages) || doc.pages < 0) throw Error();
                const {parts} = await read(doc);
                if (!current()) return;
                if (parts.length !== doc.count) throw Error();
                for (const [index,part] of parts.entries()) {
                    const clause = part.items[0];
                    if (part.items.length!==1 || clause.ordinal!==index+1 || !clause.body.trim()) throw Error();
                    const {firstPage, lastPage, label} = clause;
                    if (!label.trim() || !Number.isSafeInteger(firstPage) || !Number.isSafeInteger(lastPage) ||
                        firstPage<0 || lastPage<firstPage || lastPage>doc.pages ||
                        (doc.fileType==="pdf" ? !firstPage : lastPage!==0)) throw Error();
                    const offsets = [], text = normalize(clause.body,offsets);
                    for (const target of targets) {
                        const hit = locate(part,text,offsets,target.needle);
                        if (hit) target.hits.push({doc,...hit});
                    }
                }
            }
        }
        return {records, inspected:targets.length ? docs.length : 0};
    }

    const status = (s,n) => skipped[s.skip] || (!n ? "无同法人主合同索引" : "未在单条中定位");
    const strength = hit => hit.bounded ? "整格定位" : "整格定位 · 需核上下文";
    const hasHit = record => record.sides.some(s=>s.hits.length);

    function csv({records, inspected}, {encodeTable, excerpt, position}) {
        const fields = ["公示全称","修订原件","修订定位","方向","列号","原列名","修订摘录","核对主合同份数",
            "文字定位（不判断适用）","合同标题","版本","发布日期","生效或适用日","合同条文","条文页码",
            "合同内首处原文","合同存档编号","读本版本","合同原件","修订存档编号","修订表版本","修订原件网址","合同条文序次","本份筛选行数"];
        const lines = [];
        for (const {item:{doc,r,t},sides} of records) {
            for (const s of sides) {
                for (const hit of s.hits.length ? s.hits : [null]) {
                    const book = hit?.doc, article = hit && excerpt(hit.part);
                    lines.push([doc.legal,doc.title,position(r),sideName[s.side],t[s.side+"Column"],t[s.side+"Heading"],
                        r[s.side],String(inspected),hit ? strength(hit) : status(s,inspected),book?.title,book?.version,
                        book?.published,book?.effective,article?.location,article?.pages,
                        article?.body.slice(hit.start,hit.end),book?.id,book?.readingKey,book?.url,doc.id,doc.amendmentKey,doc.url,
                        hit?.part.items[0].ordinal, String(records.length)]);
                }
            }
        }
        return encodeTable(fields,lines);
    }

    function create(parent, tools, library, matches, jump, valid) {
        const {node,button,files,dates,position,read,excerpt,offer} = tools;
        const panel = node(parent,"section","ca-locator");
        panel.setAttribute("aria-label","修订摘录在主合同中的位置");
        const head = node(panel,"div","cl-heading");
        const control = button(head,"核对主合同","cl-link",toggle);
        const note = node(head,"span","cl-count");
        const area = node(panel,"div","ca-locations");
        area.setAttribute("aria-live","polite");
        let selected, session;

        function article(hit, side) {
            const {part,doc,start,end} = hit;
            const {location,number,body,pages} = excerpt(part);
            const item = node(area,"details","ca-found");
            const title = node(item,"summary");
            node(title,"strong","", sideName[side]+" · "+(doc.version || doc.published || "未标版本")+" · "+number);
            node(title,"span","cl-sm",[pages && "整条在 "+pages, strength(hit)].filter(Boolean).join(" · "));
            node(item,"h4","",doc.title);
            node(item,"p","cl-note",dates(doc));
            node(item,"p","",location);
            const text = node(item,"div","cl-prose",body.slice(0,start));
            text.tabIndex = 0;
            text.setAttribute("aria-label",sideName[side]+"定位条文");
            const mark = node(text,"mark","cl-hit",body.slice(start,end));
            text.append(document.createTextNode(body.slice(end)));
            item.ontoggle = () => {
                if (item.open) text.scrollTop += mark.getBoundingClientRect().top - text.getBoundingClientRect().top - 60;
            };
            if (doc.outline) node(item,"p","cl-note","原件含目录或条文定位提示，请按页核对存档。");
            files(node(item,"div","cl-actions"),doc);
        }

        function display(result) {
            const {records,inspected} = result;
            const row = records.find(r=>r.item === selected);
            const found = records.filter(hasHit);
            const at = found.indexOf(row);
            area.replaceChildren();
            note.textContent = "本份材料 · 筛选后 "+records.length+" 行 · 已核对 "+inspected+" 份主合同";
            const bar = node(area,"div","cl-heading");
            node(bar,"strong","","可定位 "+found.length+" 行 · "+selected.doc.legal);
            const links = node(bar,"div","cl-actions");
            if (found.length && (at < 0 || found.length > 1)) {
                button(links,at < 0 ? "查看首个定位行" : "下一定位行","cl-link",()=>{
                    jump(matches.indexOf(found[(at+1)%found.length].item));
                    area.querySelector("summary")?.focus();
                });
            }
            button(links,"导出本份核对表","cl-action",()=>{
                if (valid() && bar.isConnected) offer(csv(result,tools),"修订原文定位");
            });
            if (found.length && records.length > 1) {
                const both = found.filter(r=>r.sides.every(s=>s.hits.length)).length;
                const count = i => found.filter(r=>r.sides[i].hits.length).length;
                node(area,"p","cl-note","本份定位 · 修订前 "+count(0)+" 行 · 修订后 "+count(1)+" 行 · 两侧均有 "+both+" 行");
            }
            node(area,"p","cl-note",position(selected.r)+" · "+row.sides.map(s=>
                sideName[s.side]+" "+(s.hits.length ? s.hits.length+" 条" : status(s,inspected))).join("　"));
            for (const s of row.sides) for (const hit of s.hits) article(hit,s.side);
            node(area,"p","cl-note","只查整格连续文字，忽略部分空白。跳过不足 12 字的短句和有省略标记的片段。每条标出首处，版本关系和适用范围须核对原件。");
        }

        function update(item) {
            if (selected?.doc !== item.doc) session = null;
            selected = item;
            control.setAttribute("aria-expanded",String(!!session));
            control.textContent = session ? "收起核对" : "核对主合同";
            if (!session) {
                area.replaceChildren();
                note.textContent = "在同一法人的主合同中查找修订原文";
            } else if (session.result) display(session.result);
        }

        async function toggle() {
            if (session) {
                session = null;
                update(selected);
                return;
            }
            const request = {};
            session = request;
            const current = () => session === request && valid() && panel.isConnected;
            update(selected);
            note.textContent = "正在核对主合同索引…";
            try {
                const items = matches.filter(x=>x.doc === selected.doc);
                request.result = await check(items,library,read,current);
                if (current()) display(request.result);
            } catch {
                if (!current()) return;
                session = null;
                update(selected);
                note.textContent = "本份核对未完成。请重试或刷新页面核对存档。";
            }
        }
        return update;
    }
    if (typeof module !== "undefined" && module.exports) module.exports = {check, csv, normalize};
    else site.ContractLocator = {create};
})(globalThis);
