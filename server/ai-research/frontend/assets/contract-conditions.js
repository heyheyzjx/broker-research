/* The reading key binds one transcription to one edition. Keep the approved sentence,
 * not a derived threshold: two issuers can use the same percentage for different tests. */
(function (site) {
    "use strict";
    const topics = {renewal:"合约展期", withdrawal:"提取担保物", cure:"追保期限", interest:"融资计息", repayment:"融资还款", closeout:"强平执行", credit:"授信调额", shareReturn:"融券还券"};
    const roles = {term:"每次展期", before:"提取条件", after:"提取后", trigger:"触发情形", response:"补足或恢复期限",
        principal:"融资金额依据", rate:"利率与折算", scenario:"还款场景", execution:"强平执行依据", creditChange:"调额约定", settlement:"融券偿还约定"};
    const units = {months:"月", calendar:"自然日", days:"天（类型未注明）", rule:"引述规定",
        percent:"百分比", line:"约定比例或提取线", basis:"原文条件",
        specified:"按约定或通知", session:"交易日内", close:"收盘前", clock:"具体时刻",
        operand:"原文金额项", per360:"摘录中除以 360", per365:"摘录中除以 365", daily:"按日表述",
        sale:"卖券还款", cash:"现金直接还款", loans:"多笔或逐笔偿还", sold:"卖出未了结合约的证券",
        debts:"融资与融券负债的先后", funds:"融资平仓的还款步骤", assets:"证券卖出顺序原则",
        discretion:"顺序决定权", choice:"品种和数量选择",
        adjust:"券商调整", reduce:"调减或取消相关约定", request:"客户申请", increase:"自行调增限制",
        notice:"结果通知", record:"系统记录", lookup:"自行查询", prior:"调整前的交易或合约",
        buyBack:"买券还券", deliver:"直接还券", nextSession:"次一交易日起", cashTerms:"现金偿还条件",
        multiple:"多笔默认偿还顺序", blocked:"无法交易时另约"};
    const labels = topic => topic === "shareReturn" ? ["settlement"] : topic === "credit" ? ["creditChange"] : topic === "closeout" ? ["execution"] : topic === "repayment" ? ["scenario"] : topic === "interest" ? ["principal","rate"] : topic === "cure" ? ["trigger","response"] : topic === "renewal" ? ["term"] : ["before","after"];
    const scales = topic => topic === "shareReturn" ? ["buyBack","deliver","nextSession","cashTerms","multiple","blocked"] :
        topic === "credit" ? ["adjust","reduce","request","increase","notice","record","lookup","prior"] :
        topic === "closeout" ? ["debts","funds","assets","discretion","choice"] :
        topic === "repayment" ? ["sale","cash","loans","sold"] : topic === "interest" ? ["per360","per365","daily"] : topic === "cure" ? ["session","close","clock","specified"] :
        topic === "renewal" ? ["months","calendar","days","rule"] : ["percent","line"];
    const title = doc => [doc.broker,doc.version || doc.published || doc.effective || doc.title].join(" · ");
    const firms = rows => new Set(rows.map(r => r.doc.legal)).size;
    const stamp = r => r.firstPage ? "PDF 第 " + r.firstPage +
        (r.lastPage === r.firstPage ? "" : "–" + r.lastPage) + " 页" : "DOCX 无固定页码";
    const interestWarning = "仅核对计息片段。原件的求和符号、上下标或图形可能未转为文字，请打开原件核算。";
    const returnNote = "每版核对一处客户偿还融券债务的约定。还券方式的排列不表示优先顺序。请连同现金偿还所需条件、停牌等例外阅读。摘录未写起算日，不能推断当日可还。空白仅表示本段未标出。";
    const creditNote = "每版选一处原句或完整分项，可对应多个口径。对读只列已选摘录涉及的口径，导出空白表示未标出。申请需看审批约定，通知与自行查询分开看。存量交易还要核对提前到期、展期及例外。未标记的内容可在整条或其他条款中查找。";
    const closeoutNote = "每版展示一处强平执行约定。同段有两种口径时可分别筛到，份数不宜相加。负债先后、卖出次序和选择权应分开看，请打开整条与原件核对触发条件、调整权及例外。";
    const repaymentNote = "只标出一处还款场景。请同时核对指定合约、剩余款项、公告和例外，勿将融券还券或卖出担保品的约定套用于卖券还款。";
    const transcription = ({doc,item}) => !doc.outline ? "" : doc.outline.marks.some(m=>m.ordinal === item.ordinal) ?
        "按 PDF 字形转写，本条含原件疑字，请核原件" : "按 PDF 字形转写，请核原件";
    const special = row => [transcription(row),row.item.topic==="interest" && interestWarning,
        row.item.topic==="repayment" && repaymentNote,row.item.topic==="closeout" && closeoutNote,
        row.item.topic==="credit" && creditNote,row.item.topic==="shareReturn" && returnNote].filter(Boolean).join("。");
    const fold = s => s.normalize("NFKC").replace(/\s+/g,"").toLowerCase();
    const cn = new Intl.Collator("zh-CN",{numeric:true});
    const size = 8;
    const limit = 4;

    function check(test) {
        if (!test) throw Error("条件与原件不符");
    }

    // Validate highlights against the displayed passage. The server also
    // verifies the article and physical pages before supplying this passage.
    function execution({marks,quote}) {
        const patterns = {
            debts:/^(?:原则上按)?先(偿还|归还)融资(负债|债务)、?后\1融券\2$/,
            funds:/^(?:首先使用(?:客户|甲方|投资者)信用(?:资金)?账户内的现金直接还款|原则上为先直接还款，(?:然后|再)卖券还款|原则上首先使用(?:客户|甲方|投资者)信用(?:资金)?账户内的现金直接还款，不足(?:归还负债部分|部分)，再使用卖券还款)$/,
            assets:/^(?:平仓卖出顺序原则上按照[^，；。]{1,64}的顺序进行|剔除停牌证券，原则上按[^，；。]{1,96}的先后顺序执行平仓|强制平仓顺序原则上按市值(?:由大到小|自大至小)依次卖出)$/,
            discretion:/^(?:享有对平仓顺序的全权决定权|乙方有权自主选择平仓的品种和顺序|乙方有权自主(?:判断)?选择强制平仓的(?:(?:证券)?品种、)?(?:数量、价格、)?(?:时机、)?顺序|乙方有权自行选择采取强制平仓措施的(?:时机、)?顺序|乙方在强制平仓时有权(?:自由|自主)选择处置的品种、数量及强制平仓顺序|乙方认为最有利于实现债权的(?:证券)?品种、价格、数量、(?:时机、)?顺序)$/,
            choice:/^(?:乙方有权自主选择券种、数量|有权自主决定平仓的时[间点]、平仓担保物的品种、价格和数量)$/
        };
        check(!/[\s<>\p{C}]/u.test(quote) && quote.includes("平仓") && /^[^。]+[。；]$/u.test(quote) &&
            !/不同意|不适用|并非|无效|失效|作废|撤销|主动平仓|自行平仓|不得采取|乙方无权/.test(quote));
        const pair = marks.map(m=>m.unit).join("/");
        check(marks.length<=2 && ["discretion","debts","funds","choice","assets/discretion","funds/assets",
            "debts/assets","debts/funds"].includes(pair));
        check((pair === "assets/discretion") === quote.includes("平仓卖出顺序原则上按照"));
        check(quote.includes("强制平仓顺序原则上按市值") === (pair === "debts/assets"));
        // The same suffix can refer to debts. Identify the disposal action, not the word “order”.
        check(quote.includes("剔除停牌证券，原则上按") === (pair === "funds/assets"));
        check(quote.includes("再使用卖券还款") === (pair === "debts/funds"));
        for (const {role,unit,text} of marks) {
            check(role==="execution" && Object.hasOwn(patterns,unit) && typeof text==="string" &&
                patterns[unit].test(text) && quote.split(text).length===2);
        }
    }

    function credit({quote,marks}) {
        const types = {
            adjust:/^(?:乙方主动调整|调整甲方的授信额度|对甲方授信额度进行调整|综合确定或调整对甲方的授信额度)$/,
            reduce:/^(?:(?:根据评级结果|乙方)?调减或取消甲方的(?:融资)?授信额度|乙方调整、取消甲方的授信额度|调整或取消对甲方的授信额度|乙方有权随时调减授信额度|根据评估情况适时调减或取消甲方已获得的授信额度|若乙方确认需要调整并降低甲方授信额度的，将在[1-9][0-9]?个交易日内对甲方授信额度进行重新评估)$/,
            request:/^(?:如客户要求调整其授信额度，应向乙方[^，。；]{1,36}申请[^，。；]{0,16}，报乙方审批|如甲方要求调整其授信额度，应向乙方提交授信额度的调整申请|甲方申请调整授信额度|甲方也可要求提高其授信额度并向乙方申请，乙方同意后双方按新的授信额度执行|甲方申请变更授信额度应向乙方提交申请，乙方经审批同意后予以调整)$/,
            increase:/^除非甲方申请，乙方不得自行调增甲方授信额度$/,
            notice:/^(?:乙方应根据合同约定的通知送达方式|应及时按合同约定的通知送达方式|乙方将根据本合同约定及时|应按照本合同约定的方式及时|乙方将按照本合同第[一二三四五六七八九十]+节约定的方式|但应及时|并及时)通知甲方(?:授信额度调整结果|授信调整结果)?$/,
            record:/^调整后的(?:授信|信用)额度以乙方(?:融资融券交易管理|交易)?系统(?:记录的|的记录)为准$/,
            lookup:/^甲方应当随时通过交易系统自行查询授信额度变化情况$/,
            prior:/^(?:(?:调减或取消|调整或取消|调整、取消)授信额度前已经发生的融资融券交易仍然有效|调减或取消融资授信额度前已经发生的融资交易仍然有效|调减或取消授信额度前已经发生的融资融券合约仍有效|调整授信额度前已发生的融资融券合约仍然有效)$/
        };
        check(!/[\s<>\p{C}]/u.test(quote) && quote.includes("授信额度") && /^[^。]+[。；]$/u.test(quote));
        check(!/不适用|不同意|未同意|无效|失效|作废|撤销|乙方无权|不得调整|不得申请|不予|旧版|删除/.test(quote));
        const keys = marks.map(m=>m.unit);
        check(["request","request/record","adjust","adjust/notice","adjust/request","reduce/prior","reduce/record",
            "reduce/record/prior","reduce/notice","reduce/notice/record/prior","reduce/notice/prior",
            "reduce/notice/increase","reduce/lookup","notice/record/prior","prior"].includes(keys.join("/")));
        for (const [cue,unit] of [[/仍然?有效/,"prior"],[/通知甲方/,"notice"],[/为准/,"record"],
            [/调增/,"increase"],[/自行查询/,"lookup"]]) check(cue.test(quote) === keys.includes(unit));
        let other = quote;
        for (const {role,unit,text} of marks) {
            check(role==="creditChange" && Object.hasOwn(types,unit) && typeof text==="string" &&
                types[unit].test(text) && quote.split(text).length === 2);
            other = other.replace(text," ");
        }
        const links = /授信额度(?:生效|下发)后，|甲方的授信额度调整后，|调整无需甲方同意；|甲方具体授信调整的原因|按调整后的标准执行|认可调整后的授信额度|授信额度使用情况|对甲方授信额度进行重新评估|未及时了解其授信额度变化/gu;
        check(!/调整|取消|调减|调增|调低|调高|上调|下调|降低|提高|增加|减少|变更|通知|查询|申请|重新评估|授信额度|信用额度/.test(other.replace(links,"")));
    }

    // Only client choices inside a complete repayment passage. The order
    // of the two methods must not be mistaken for a priority rule.
    function shareReturn({quote,marks}) {
        const start = /^(?:[二三四]、|（[二五]）)?(?:甲方(?:从事|进行)融券交易的，(?:融券卖出后，)?|甲方从事融券交易(?:卖出证券后)?，|(?:融券负债偿还方式：)?(?:甲方|客户)融券卖出(?:证券)?后，|甲方偿还融券负债时，|融券交易债务偿还1[.．]甲方|甲方(?=自次一交易日起))/;
        const choice = /^(?:可自次一交易日起通过|(?:自次一交易日起，?)?(?:可以选择|可(?:以)?通过))/;
        const method = /^(?:直接还券或买券还券|“买券还券”或“直接还券”|买券还券或(?:者)?直接还券(?:及合同约定的可以现金偿还等)?|买券还券、直接还券或现金偿还（经(?:甲乙双方协商一致|乙方同意)）)/;
        const end = /^的?方式，?(?:向乙方偿还融入的?证券|偿还向乙方融入的证券|偿还融券负债|偿还对乙方所负融券债务|偿还对乙方所负债务)/;
        const multiple = "对于存在多笔融券交易时，按系统默认顺序还款，优先偿还先到期的债务";
        const blocked = "融券卖出的证券暂停交易或其他无法交易的状态的，另行约定偿还方式";
        let rest=quote;
        for (const pattern of [start,choice,method,end]) {
            const part=rest.match(pattern);
            check(part);
            rest=rest.slice(part[0].length);
        }
        check(!quote.includes("偿还对乙方所负债务") || quote.includes("融券交易卖出证券后"));
        check(["。","；","，"+multiple+"。","，"+blocked+"。"].includes(rest));
        check(rest!=="；" || /^(?:（二）融券交易债务偿还1|（五）)/.test(quote));
        const expected = {
            nextSession:/自次一交易日起/, buyBack:/买券还券/, deliver:/直接还券/,
            cashTerms:/合同约定的可以现金偿还|现金偿还（经(?:甲乙双方协商一致|乙方同意)）/,
            multiple,blocked
        };
        let count=0;
        for (const [unit,type] of Object.entries(expected)) {
            const text=typeof type==="string" ? quote.includes(type) && type : quote.match(type)?.[0];
            if (text) {
                count++;
                check(marks.some(m=>m.role==="settlement" && m.unit===unit && m.text===text));
            }
        }
        check(marks.length===count);
    }

    function spans(item) {
        check(typeof item.quote === "string" && item.quote.length <= 640 &&
            (item.topic==="interest" || item.topic==="closeout" || item.topic==="credit" || item.topic==="shareReturn" || item.quote.endsWith("。")));
        check(Array.isArray(item.marks) && item.marks.length && item.marks.length <= 6);
        if (item.topic === "closeout") execution(item);
        if (item.topic === "credit") credit(item);
        if (item.topic === "shareReturn") shareReturn(item);
        if (item.topic === "repayment") {
            const a = item.marks[0], patterns = {
                cash:/^选择“现金直接还款”方式$/,
                sale:/^(?:选择|使用|以)“?卖券还款”?方式$/,
                loans:/^(?:对于多笔融资(?:交易|合约)|偿还融资负债时)$/,
                sold:/^卖出信用(?:证券)?账户[内中](?:融资买入尚未了结合约的证券所得的?价款|有尚未了结融资合约的标的证券时)$/
            };
            const numbered = /顺序偿还债务：1[.．] [1-9]\d{0,2}个自然日（含）内到期[^。；]+；2[.．][^。；]+；3[.．][^。；]+。$/;
            check(!/[<>\p{C}]/u.test(item.quote) && (!/\s/u.test(item.quote) ||
                item.quote.match(/\s/gu).length===1 && numbered.test(item.quote)));
            check(item.marks.length===1 && a.role==="scenario" && Object.hasOwn(patterns,a.unit) &&
                patterns[a.unit].test(a.text) && item.quote.split(a.text).length===2 &&
                item.quote.split("。").length===2 && !/[:：]1[.．]\d/.test(item.quote));
        }
        if (item.topic === "interest") {
            const rate=item.marks.at(-1);
            const base=item.marks.length===2 && item.marks[0];
            check((item.marks.length===1 || base && base.role==="principal" && base.unit==="operand") &&
                rate.role==="rate" && typeof rate.text==="string" && rate.text.includes("融资") &&
                !/融券|罚息|其他负债/.test(item.quote) && item.quote.length>=12 && item.quote.length<=160);
            const definition=/^(?:具体)?计算标准如下：其中：融资日利率[=＝]/.exec(item.quote);
            if (definition) check(!base && item.quote===definition[0]+rate.text);
            else {
                check(base && typeof base.text==="string" && /(?:金额|余额|应收融资款)(?:（天）)?$/.test(base.text));
                const [before,after,...rest]=item.quote.split(base.text);
                check(!rest.length && after && /^[）)]?×/.test(after) &&
                    (/^(?:每日|当日)?融资利息[=＝][Σ∑]?[（(［【]?$/.test(before) ||
                    !before && /^(?:甲方)?第i日融资负债金额$/.test(base.text)));
            }
            const definesDaily=/融资日利率[=＝]/.test(item.quote);
            check(item.quote.split("天数").length <= (definesDaily ? 1 : 2));
            const divisor=rate.text.match(/[/／÷](360|365)$/);
            check(item.quote.split(/[/／÷]/).length===(divisor ? 2 : 1) && (divisor || !definesDaily));
            check(rate.unit===(divisor ? "per"+divisor[1] : "daily"));
            if (divisor) check(rate.text.includes("利率") && item.quote.split(rate.text).length===2 &&
                !/^[.．0-9]/.test(item.quote.split(rate.text)[1]));
            else check(!/[0-9]/.test(item.quote) && /^(融资日利率|融资利率（天）)$/.test(rate.text));
        }
        if (item.topic === "cure") {
            const [a,b] = item.marks;
            check(item.marks.length === 2 && a.role === "trigger" && a.unit === "basis" &&
                b.role === "response" && scales("cure").includes(b.unit) &&
                a.text === item.trigger && b.text === item.response);
        }
        const parts = [];
        let index = 0;
        for (const mark of item.marks) {
            check(labels(item.topic).includes(mark.role) && (mark.role === "trigger" || mark.role === "principal" || scales(item.topic).includes(mark.unit)) &&
                typeof mark.text === "string" && mark.text);
            const pos = item.quote.indexOf(mark.text,index);
            check(pos >= index);
            if (pos > index) parts.push({text:item.quote.slice(index,pos)});
            parts.push(mark);
            index = pos + mark.text.length;
        }
        if (index < item.quote.length) parts.push({text:item.quote.slice(index)});
        return parts;
    }

    function reviewed(all,revision,report) {
        check(/^[a-f0-9]{64}$/.test(revision) && revision === report.searchKey && Array.isArray(report.documents));
        const records = new Map(all.map(d=>[d.id,d]));
        const seen = new Set(), rows = [];
        check(all.length === records.size && report.documents.length === all.filter(d=>d.conditionCount != null).length);
        for (const packet of report.documents) {
            const d = records.get(packet.id);
            check(d && /^[a-f0-9]{32}$/.test(d.id) && !seen.has(d.id) && d.verified === true && d.retained === false &&
                d.kind === "contract" && d.state === "indexed" && Number.isSafeInteger(d.count) &&
                /^[a-f0-9]{64}$/.test(d.readingKey) && packet.readingKey === d.readingKey &&
                Array.isArray(packet.items) && Number.isSafeInteger(d.conditionCount) && d.conditionCount > 0 &&
                d.conditionCount <= Object.keys(topics).length && packet.items.length === d.conditionCount);
            seen.add(d.id);
            const kinds = new Set();
            for (const item of packet.items) {
                const {topic,ordinal,label,firstPage:a,lastPage:b} = item;
                check(Object.hasOwn(topics,topic) && !kinds.has(topic) && Number.isSafeInteger(ordinal) &&
                    ordinal > 0 && ordinal <= Math.min(999,d.count) && typeof label === "string" && /^第.{1,8}条$/.test(label));
                check(d.fileType === "docx" ? a === 0 && b === 0 : d.fileType === "pdf" &&
                    Number.isSafeInteger(a) && Number.isSafeInteger(b) && Number.isSafeInteger(d.pages) &&
                    1 <= a && a <= b && b <= d.pages);
                kinds.add(topic);
                rows.push({doc:d,item,parts:spans(item)});
            }
        }
        // Follow the same edition order as the timeline, independent of packet order.
        const rank = new Map(all.map((d,i)=>[d.id,i]));
        return rows.sort((a,b)=>rank.get(a.doc.id)-rank.get(b.doc.id));
    }

    function select(rows,issuer,scale,query) {
        const q = fold(query);
        return rows.filter(({doc:d,item:r})=>(!issuer || d.broker === issuer) &&
            (!scale || r.marks.some(m=>m.unit === scale)) &&
            (!q || [d.legal,d.broker,d.title,d.version,r.label,r.quote].some(s=>s && fold(s).includes(q))));
    }

    function restore(scope,tag) {
        if (!tag) return [];
        const ids = tag.split(".");
        const index = new Map(scope.map(r=>[r.doc.id,r]));
        if (ids.length > limit || new Set(ids).size !== ids.length || ids.some(k=>!index.has(k))) return null;
        return ids.map(id=>index.get(id));
    }

    // Keep like-for-like phrases on the same line regardless of their order in the contract.
    const wording = (item,key) => item.marks.find(mark=>mark.unit === key)?.text || "";
    const keysIn = (rows,topic) => scales(topic).filter(key=>rows.some(({item})=>item.topic===topic && wording(item,key)));

    function csv(rows,encode) {
        const extra = rows.some(r=>r.item.topic === "cure");
        const interest = rows.some(r=>r.item.topic === "interest");
        const repayment = rows.some(r=>r.item.topic === "repayment");
        const creditFields = keysIn(rows,"credit");
        const fields = [...creditFields,...keysIn(rows,"shareReturn")];
        const closeout = rows.some(r=>r.item.topic === "closeout");
        const keys = ["term","before","after",...(extra ? ["trigger","response"] : []),...(interest ? ["principal","rate"] : []),
            ...(repayment ? ["scenario"] : []),...(closeout ? ["execution"] : []),...(creditFields.length ? ["creditChange"] : [])];
        const column = (item,k) => item.marks.filter(m=>m.role === k).map(m=>m.text).join("　/　");
        return encode(["主题","券商","公示全称","原件","版本","发布日","生效或适用日","所在条","页码",
            "每次展期原话","提取条件原话","提取后原话",...(extra ? ["追保触发原话","补足或恢复期限原话"] : []),
            ...(interest ? ["融资金额依据原文","利率与折算原文"] : []),
            ...(repayment ? ["还款场景原话"] : []),...(closeout ? ["强平执行原话"] : []),
            ...(creditFields.length ? ["调额约定原话"] : []),...fields.map(k=>units[k]+"原话"),"表述口径（依文序）","条文摘录（已合并空白）",
            "转写提示","入库日","存档编号","文字版本","官网原文","附件序号"],
        rows.map(r=>{
            const {doc:d,item:t} = r;
            return [topics[t.topic],d.broker,d.legal,d.title,d.version,d.published,d.effective,t.label,stamp(t),
                ...keys.map(k=>column(t,k)),...fields.map(k=>wording(t,k)),t.marks.map(m=>roles[m.role]+" · "+units[m.unit]).join("、"),
                t.quote,special(r),d.archived,"d-"+d.id,"t-"+d.readingKey,d.url,d.attachmentNumber];
        }));
    }

    function open({box,node,button,field,files,source,encodeTable,offer,message,back,compare,save,preferred,questionState},all,rows,params,revision) {
        const valid = !params.get("name") || params.get("name") === revision;
        const available = {...topics};
        if (!rows.some(r=>r.item.topic==="repayment")) delete available.repayment;
        if (!rows.some(r=>r.item.topic==="credit")) delete available.credit;
        if (!rows.some(r=>r.item.topic==="shareReturn")) delete available.shareReturn;
        if (!rows.some(r=>r.item.topic==="closeout")) delete available.closeout;
        const first = Object.keys(available).find(k=>rows.some(r=>r.item.topic === k));
        const requested = params.get("topic");
        let topic = Object.hasOwn(available,requested) ? requested : first;
        const lists = new Map();
        const head = node(box,"div","cl-heading");
        node(head,"h3","","关键条件对读");
        button(head,"返回条款对比","cl-link",back);
        if (!valid) message(box,"存档批次已变，未沿用链接中的筛选和已选版本，请重新核对。");
        if (!rows.length) {
            message(box,"本批存档尚无核验过的条件摘录，可在条款对比中查阅原文。");
            return;
        }
        node(box,"p","cl-note","只标出核过的原句，未摘录的版本也可能有相关约定。不同版本的资格、限制及例外请结合原件核实。");
        const tabs = node(box,"div","cl-actions cc-topics");
        const body = node(box,"div","cc-view");
        for (const [key,label] of Object.entries(available)) {
            const group = rows.filter(r=>r.item.topic === key);
            const trigger = button(tabs,label+" · "+group.length+" 份","cl-action",()=>{topic = key; render();});
            lists.set(key,{group,trigger,params:new URLSearchParams()});
        }
        if (site.ContractGrid) {
            const trigger = button(tabs,"版本条件一览","cl-action",()=>{topic="versions"; render();});
            lists.set("versions",{trigger,params:new URLSearchParams()});
            if (requested==="versions") topic = requested;
        }
        if (site.ContractGrid?.build && site.ContractQuestions) {
            const trigger = button(head,"按问题查合同","cl-action",()=>{
                topic = "questions";
                render();
            });
            lists.set("questions",{trigger,params:questionState || new URLSearchParams()});
            if (requested === "questions") topic = requested;
        } else if (requested === "questions") {
            message(box,"按问题查合同暂时不可用，请刷新后重试。");
            return;
        }
        if (valid) lists.get(topic).params = params;
        const total = all.filter(d=>!d.retained && d.kind === "contract" && d.verified === true).length;

        function highlight(parent,{parts}) {
            const text = node(parent,"p","cc-quote");
            for (const part of parts) {
                if (!part.role) text.append(document.createTextNode(part.text));
                else {
                    const mark = node(text,"mark","cc-"+part.role,part.text);
                    mark.title = roles[part.role]+" · "+units[part.unit];
                }
            }
        }
        function origin(parent,r) {
            const {doc:d,item:t} = r;
            node(parent,"div","cl-date",t.label+" · "+stamp(t));
            if (special(r)) node(parent,"div","cl-date",special(r));
            const links = node(parent,"div","cl-actions");
            button(links,"打开整条","cl-link",()=>compare([r]));
            files(links,d);
            source(parent,d);
        }
        function editorial(parent,doc) {
            node(parent,"div","cl-date",[doc.published ? doc.published+" 发布" : "发布日未注明",
                doc.effective && doc.effective+" 生效或适用"].filter(Boolean).join(" · "));
        }

        function table(tray,picked) {
            const scroll = node(tray,"div","co-scroll");
            scroll.tabIndex = 0;
            scroll.setAttribute("role","region");
            scroll.setAttribute("aria-label",topics[topic]+"横向对读");
            const result = node(scroll,"table","co-table co-cols-"+picked.length);
            node(result,"caption","",topics[topic]+" · 按选择顺序排列");
            const jumps = node(tray,"div","co-jumps");
            scroll.before(jumps);
            jumps.setAttribute("role","group");
            jumps.setAttribute("aria-label","横向定位合同列");
            node(jumps,"span","cl-date","横向定位");
            const header = node(node(result,"thead"),"tr");
            node(header,"th","","核对项").scope = "col";
            picked.forEach(({doc},i)=>{
                const col = node(header,"th");
                col.scope = "col";
                node(col,"strong","",doc.broker);
                node(col,"div","cl-date",doc.version || "版本未注明");
                const jump = button(jumps,String(i+1),"",()=>{
                    jumps.scrollIntoView({block:"start"});
                    scroll.scrollLeft = col.getBoundingClientRect().left - header.cells[0].getBoundingClientRect().right +
                        scroll.scrollLeft;
                });
                jump.setAttribute("aria-label","定位第 "+(i+1)+" 列 "+title(doc));
            });
            const t = node(result,"tbody");
            function line(label,draw) {
                const row = node(t,"tr");
                node(row,"th","",label).scope = "row";
                for (const r of picked) draw(node(row,"td"),r);
            }
            line("原件",(cell,{doc})=>{
                node(cell,"div","",doc.title);
                editorial(cell,doc);
            });
            if (topic === "credit" || topic === "shareReturn") {
                for (const key of keysIn(picked,topic)) line(units[key],(cell,{item})=>{
                    const phrase = wording(item,key);
                    if (phrase) node(cell,"strong","",phrase);
                    else node(cell,"span","cl-date","摘录中未标出");
                });
            } else for (const role of labels(topic)) line(roles[role],(cell,{item})=>{
                const hits = item.marks.filter(m=>m.role === role);
                if (!hits.length) node(cell,"span","cl-date","摘录中未标出");
                for (const m of hits) {
                    node(cell,"div","cl-date",units[m.unit]);
                    node(cell,"strong","",m.text);
                }
            });
            line("原文摘录",highlight);
            line("定位",origin);
        }

        function render() {
            body.replaceChildren();
            const {group,trigger,params:p} = lists.get(topic);
            for (const t of lists.values()) t.trigger.setAttribute("aria-pressed",String(trigger === t.trigger));
            if (topic === "questions") {
                site.ContractQuestions.open({
                    node,body,button,field,files,source,compare,topics,highlight,origin,stamp,special,offer,encodeTable,preferred,
                    showTopic(key) {
                        topic = key;
                        render();
                        lists.get(key).trigger.focus();
                    },
                    save(q) {
                        lists.get("questions").params = q;
                        save(q);
                    }
                },site.ContractGrid.build(all,rows),p,revision);
                return;
            }
            if (topic==="versions") {
                site.ContractGrid.open({
                    node,body,button,field,files,source,compare,topics:available,highlight,stamp,special,offer,encodeTable,
                    save(q) {
                        lists.get("versions").params = q;
                        save(q);
                    }
                },all,rows,p,revision);
                return;
            }
            node(body,"p","cl-note",total+" 份主合同中，本项已核 "+group.length+" 份，涉及 "+firms(group)+" 家券商。"+
                (topic === "shareReturn" ? returnNote : topic === "credit" ? creditNote : topic === "closeout" ? closeoutNote :
                    topic === "repayment" ? "按标出的还款场景筛选，可搜索“先到期”“指定合约”等原话。"+repaymentNote :
                    topic === "interest" ? "按融资利息原文对读，不推断客户实际利率。“按日表述”仅指所摘片段未列出折算除数。"+interestWarning :
                    topic === "cure" ? "按客户补足或恢复的期限措辞筛选。留意起算日、到账条件、转账截止时间及紧急情形。通知日、平仓日另看原文。" :
                    topic === "renewal" ? "保留月、自然日和原文未注明类型的天数，不作换算。" :
                    "分列提取条件与提取后的要求。百分比和约定比例可能并存。"));
            const saved = restore(group,p.get("tag"));
            let picked = saved || [], page = Number(p.get("page")), expanded = p.get("sort") === "compare";
            if (!saved) message(body,"链接中有版本无法核对，已取消本组选择，请重新选择。");
            const issuers = [...new Set(group.map(r=>r.doc.broker))].sort(cn.compare);
            const form = node(body,"form","co-filters");
            const selectBox = (key,text,any,options) => field(form,text,[["",any],...options.map(v=>[v,units[v]||v])],
                options.includes(p.get(key)) ? p.get(key) : "");
            const issuer = selectBox("mode","条件对读券商","全部券商",issuers);
            const unit = selectBox("scope","条文口径","全部口径",scales(topic));
            const input = node(form,"input","mc-search");
            input.type = "search";
            input.maxLength = 48;
            input.setAttribute("aria-label","筛选条件原文");
            input.placeholder = "检索券商、版本或原句";
            let query = input.value = (p.get("q")||"").slice(0,48);
            const submit = node(form,"button","cl-action","检索");
            submit.type = "submit";
            const reset = () => {issuer.value = unit.value = input.value = ""; filter();};
            button(form,"清空筛选","cl-link",reset);
            const tray = node(body,"div","co-tray cc-picked");
            const status = node(body,"div","cl-file-count cl-actions");
            status.setAttribute("role","status");
            const cards = node(body,"div","cl-file-groups");
            const pager = node(body,"nav","mc-pages");
            pager.setAttribute("aria-label","关键条件翻页");
            let hits;
            const toggles = new Map();
            function persist() {
                const q = new URLSearchParams({view:"contracts",category:"conditions",topic,name:revision});
                for (const [k,v] of [["mode",issuer.value],["scope",unit.value],["q",query],
                    ["page",page>1 && page],["tag",picked.map(r=>r.doc.id).join(".")],["sort",expanded && "compare"]])
                    if (v) q.set(k,v);
                lists.get(topic).params = q;
                save(q);
            }
            function selection() {
                tray.replaceChildren();
                if (picked.length < 2) expanded = false;
                const tools = node(tray,"div","cl-actions");
                node(tools,"strong","","已选 "+picked.length+" / "+limit);
                button(tools,expanded ? "收起对读" : "并排对读","cl-action",()=>{
                    expanded = !expanded;
                    selection();
                    tray.scrollIntoView({block:"start"});
                }).disabled = picked.length < 2;
                button(tools,"对比整条","cl-link",()=>compare(picked)).disabled = picked.length < 2;
                button(tools,"导出已选","cl-link",()=>download(picked)).disabled = !picked.length;
                if (!picked.length) node(tools,"span","cl-note","选 2–4 份，支持同一券商不同版本。");
                if (picked.length) {
                    const chips = node(tray,"div","cl-actions");
                    for (const r of picked) button(chips,title(r.doc)+" ×","co-remove",()=>toggle(r))
                        .setAttribute("aria-label","移除 "+title(r.doc));
                    button(chips,"清空已选","cl-link",()=>{picked = []; selection();});
                }
                for (const [r,b] of toggles) {
                    const on = picked.includes(r);
                    b.textContent = on ? "移出对读" : "加入对读";
                    b.setAttribute("aria-pressed",String(on));
                    b.disabled = picked.length === limit && !on;
                }
                if (expanded) table(tray,picked);
                persist();
            }
            function toggle(r) {
                if (picked.includes(r)) picked = picked.filter(x=>x!==r);
                else if (picked.length < limit) picked.push(r);
                selection();
            }
            function download(list) {
                if (list.length) offer(csv(list,encodeTable),"两融合同条件-"+topics[topic]);
            }
            function draw() {
                cards.replaceChildren();
                pager.replaceChildren();
                toggles.clear();
                const count = Math.max(1,Math.ceil(hits.length/size));
                if (!Number.isInteger(page) || page < 1 || page > count) page = 1;
                for (const r of hits.slice(size*(page-1),size*page)) {
                    const d = r.doc;
                    const entry = node(cards,"article","cl-file-group co-item");
                    const top = node(entry,"div","cl-file-head");
                    const meta = node(top,"div","cl-file-stamp");
                    node(meta,"strong","",title(d));
                    editorial(meta,d);
                    toggles.set(r,button(top,"加入对读","cl-action",()=>toggle(r)));
                    const detail = node(entry,"div","cl-file-detail");
                    if (d.title !== d.version) node(detail,"div","cl-note",d.title);
                    const tags = node(detail,"div","cl-actions");
                    for (const k of new Set(r.item.marks.map(m=>m.role)))
                        node(tags,"span","cc-tag cc-"+k,roles[k]+" · "+[...new Set(r.item.marks.filter(m=>m.role===k)
                            .map(m=>units[m.unit]))].join("、"));
                    highlight(detail,r);
                    origin(detail,r);
                }
                if (hits.length && count>1) {
                    const turn = step => {page += step; draw(); status.scrollIntoView({block:"start"});};
                    button(pager,"上一页","",()=>turn(-1)).disabled = page === 1;
                    node(pager,"span","",page+" / "+count);
                    button(pager,"下一页","",()=>turn(1)).disabled = page === count;
                }
                if (hits.length) button(pager,"回到已选","cl-link",()=>tray.scrollIntoView({block:"start"}));
                selection();
            }
            function filter(keepPage=false) {
                if (!keepPage) page = 1;
                query = input.value.trim();
                hits = select(group,issuer.value,unit.value,query);
                status.replaceChildren();
                node(status,"strong","",hits.length ? "筛选结果 · "+hits.length+" 份 / "+firms(hits)+" 家" : "无匹配摘录");
                button(status,"导出筛选结果","cl-link",()=>download(hits)).disabled = !hits.length;
                draw();
            }
            form.onsubmit = e => {e.preventDefault();filter();};
            issuer.onchange = unit.onchange = () => filter();
            input.addEventListener("search",()=>{if (!input.value) filter();});
            filter(true);
        }
        render();
    }

    if (typeof module !== "undefined" && module.exports) module.exports = {reviewed,select,restore,csv};
    else site.ContractConditions = {reviewed,open};
})(globalThis);
