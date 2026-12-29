import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {timeline, earlier, ranges, excerpt, pick, difference} = require("../assets/contract-library.js");

test("时间线以已知日期为准，同日按版号排列，未知日期留后", () => {
    const doc = {legal:"示例机构", version:"10版", kind:"contract", state:"indexed",
        id:"x", count:5, title:"合同", published:"2025-03-08", effective:"", archived:"2025-04-12"};
    const same = {...doc, version:"2版", id:"d"};
    const empty = {...doc, id:"e", published:""};
    const effective = {...empty, id:"f", effective:"2025-01-02"};
    const mixed = [effective, empty, same, doc];
    assert.deepEqual(timeline(mixed), [doc, same, effective, empty]);
    assert.deepEqual(timeline(mixed, true), [effective, same, doc, empty]);
    assert.deepEqual(mixed, [effective, empty, same, doc]);
    assert.equal(earlier([same, {...effective, kind:"notice"}, {...effective, legal:"另一个机构"},
        {...effective, state:"scan"}, empty, effective], doc), effective);
    assert.equal(earlier(mixed, empty), undefined);
    assert.equal(earlier([same, empty], doc), undefined);
});

test("跨页取整章，跨章同名节不合并，无匹配时不给无依据的条款", () => {
    const part = i => ({ordinal:i, chapter:i < 3 ? "甲章" : "乙章", section:"同名节", label:"第" + i + "条",
        body:"第" + i + "条 " + ["释义：展期","期限约定。申请展期，展期前。","其他约定"][i-1],
        firstPage:i, lastPage:i+1});
    const x = ranges([part(1), part(2), part(3)]);
    assert.deepEqual(x.sections.map(s => s.key), ["s1","s3"]);
    const selected = pick(x,"","展期");
    assert.equal(selected.hits.length, 2);
    assert.equal(selected.part.key, "a2");
    assert.equal(pick(x,"","无此词").part, undefined);
    assert.equal(pick(x,"a33","展期").part, undefined);
    assert.equal(pick(x,"a1","其他").manual, true);
    const selectedChapter = excerpt(pick(x,"c1","").part);
    assert.equal(selectedChapter.pages, "PDF 第 1–3 页");
    assert.ok(!selectedChapter.body.includes("第三条"));
    assert.doesNotMatch(selectedChapter.body,/其他约定/);
});

test("文字标记能还原每一侧，保留数值、标点和完整的多行内容", () => {
    function verify(a,b) {
        const diff = difference(a,b);
        for (const [source, excluded] of [[a,"new"],[b,"old"]])
            assert.equal(diff.chunks.filter(c => c.which !== excluded).map(c => c.text).join(""), source);
        return diff;
    }
    const data = verify("甲方。\n维持比例为125.5%，期限2日。", "甲方。\n维持比例为125.6%，期限3日。");
    assert.equal(data.chunks.filter(c => c.which === "new").map(c => c.text).join(""),"63");
    assert.equal(verify("", "").chunks.length, 0);
    for (const a of ["", "。；。", "\n", "甲方。乙方。", "甲方。甲方。乙方！", "𠮷的比例130%", "<script>"]) {
        for (const b of ["", "\n\n", "甲方。", "甲方。乙方。\n新条文", "甲方。乙方。甲方。", "百分之十五"])
            verify(a,b);
    }
    const large = verify("甲".repeat(50000), "乙".repeat(50000));
    assert.equal(large.coarse, true);
    assert.equal(large.chunks.length, 2);
});
