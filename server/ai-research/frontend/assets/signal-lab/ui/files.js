import { check, text } from "../engine/common.js?v=028d5d23d73b";
import { columns, fileNames } from "../engine/csv.js?v=41569def0cba";
import { actions, readRecipe, reviewNote } from "../engine/archive.js?v=0ed18f07e4a2";
import {
  h,
  btn,
  flex,
  heading,
  panel,
  stats,
  num,
  pct,
  paint,
  note,
  tabs,
  table,
  jump,
  details,
  icon,
  label,
  toggle,
  empty,
  tag,
} from "./elements.js?v=825085204486";

export function download(name, data, mime = "application/json") {
  const url = URL.createObjectURL(
    new Blob([typeof data === "string" || data instanceof Uint8Array ? data : JSON.stringify(data)], { type: mime }),
  );
  const a = document.createElement("a");
  a.download = name;
  a.href = url;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 45000);
}
// Small standards-based ZIP (stored, UTF-8). No network dependencies or filesystem permission needed.
const crcTable = Array.from({ length: 256 }, (_, k) => {
  let v = k;
  for (let i = 0; i < 8; i++) v = (v >>> 1) ^ (v & 1 ? 0xedb88320 : 0);
  return v >>> 0;
});
function bytes(n) {
  const view = new DataView(new ArrayBuffer(n));
  return {
    b: new Uint8Array(view.buffer),
    s: (i, v) => view.setUint16(i, v, true),
    i: (i, v) => view.setUint32(i, v, true),
  };
}
export function zip(files) {
  const data = [],
    headers = [],
    enc = new TextEncoder();
  let sofar = 0,
    index = 0;
  for (const [title, text] of Object.entries(files)) {
    const k = enc.encode(title),
      v = enc.encode(text);
    let crc = 0xffffffff;
    for (const b of v) crc = (crc >>> 8) ^ crcTable[(crc ^ b) & 255];
    crc = (crc ^ 0xffffffff) >>> 0;
    const entry = bytes(30);
    entry.i(0, 0x04034b50);
    entry.s(4, 20);
    entry.s(6, 2048);
    entry.s(12, 33);
    entry.i(14, crc);
    entry.i(18, v.length);
    entry.i(22, v.length);
    entry.s(26, k.length);
    data.push(entry.b, k, v);
    const head = bytes(46);
    head.i(0, 0x02014b50);
    head.s(4, 20);
    head.b.set(entry.b.slice(4), 6);
    head.i(42, sofar);
    headers.push(head.b, k);
    sofar += 30 + k.length + v.length;
    index += 46 + k.length;
  }
  const end = bytes(22);
  end.i(0, 0x06054b50);
  end.s(8, headers.length / 2);
  end.s(10, headers.length / 2);
  end.i(12, index);
  end.i(16, sofar);
  const body = new Uint8Array(sofar + index + 22);
  let offset = 0;
  for (const part of [...data, ...headers, end.b]) {
    body.set(part, offset);
    offset += part.length;
  }
  return body;
}
export async function readFile(file, limit = 40) {
  check(file && file.size > 0, "请先选择文件");
  check(file.size <= limit * 1024 * 1024, "单个文件请控制在 " + limit + " MB 以内");
  const raw = await file.text();
  check(!raw.includes("�"), "无法识别文件编码，请用 UTF-8 另存后再试");
  return raw.replace(/^\uFEFF/, "");
}
export async function readJSON(file, limit = 120) {
  const raw = await readFile(file, limit);
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("请检查 JSON 格式或改用 CSV 导入。");
  }
}
export function localBook(key) {
  const id = "lab1." + key;
  const load = (k) => {
    try {
      const data = JSON.parse(localStorage.getItem(id + "." + k) || "[]");
      check(Array.isArray(data), "请检查本机记录");
      return data;
    } catch {
      return [];
    }
  };
  function save(k, data) {
    try {
      localStorage.setItem(id + "." + k, JSON.stringify(data));
    } catch {
      throw new Error("当前浏览器无法保存或空间不足。请下载本次研究包后再离开。");
    }
  }
  function notes(run) {
    return load("notes." + run).flatMap((n) => {
      try {
        return [reviewNote(n)];
      } catch {
        return [];
      }
    });
  }
  return {
    library: () =>
      load("plans").filter((rec) => {
        try {
          readRecipe(rec.recipe);
          text(rec.title, 80, "名称");
          return (
            [rec.id, rec.stamp.ruleId].every((k) => typeof k === "string" && /^[0-9a-z_-]{4,120}$/i.test(k)) &&
            rec.stamp.runId === rec.id &&
            typeof rec.saved === "string" &&
            typeof rec.stats?.n === "number"
          );
        } catch {
          return false;
        }
      }),
    put: (records) => {
      check(records.length <= 120, "本机最多保存 120 份方案，请先导出旧方案");
      save("plans", records);
    },
    notes,
    write(run, data, removed = null) {
      const next = data.map(reviewNote);
      const byDate = new Map(next.map((n) => [n.date, n]));
      check(byDate.size === next.length, "同日有多条笔记，请核对后再保存");
      // Another tab or an older imported report may not know the local blind judgment.
      for (const old of notes(run)) {
        if (old.mode !== "blind") continue;
        const current = byDate.get(old.date) ?? removed;
        check(
          ["date", "mode", "action", "confidence", "thesis", "saved"].every((k) => old[k] === current?.[k]),
          old.date + " 的本机盲复盘判断与当前记录不同，未覆盖。请另存研究包。",
        );
      }
      save("notes." + run, next);
    },
  };
}
function importFiles(kinds, required) {
  return (
    '<div class="lab-file-grid">' +
    kinds
      .map((k) => {
        const need = required.includes(k);
        return label(
          fileNames[k] + (need ? " *" : ""),
          `<input type="file" name="${k}" accept=".csv,text/csv" ${need ? "required" : ""} aria-label="${h(fileNames[k])}">`,
        );
      })
      .join("") +
    "</div>"
  );
}

function appendForm(s) {
  const data = s.info;
  if (s.dirty) return note("请先运行回测或撤回未运行的修改。", "warn");
  if (s.result.to !== data.to)
    return note("请先将区间参照标的回测到当前数据末日 " + data.to + "，再追加新交易日。", "warn");
  const kinds = ["calendar", "bars", "dividends", "factors"];
  return (
    '<form data-form="append">' +
    heading(
      "追加交易日",
      btn("export", "备份原研究包", { arg: "report", icon: "down" }),
      data.source +
        " · 当前截至 " +
        data.to +
        " · " +
        (data.simulated ? "仅追加相同演练样本" : "沿用当前来源和标的清单"),
    ) +
    note(
      "只选新增行。日历与日线必填，停牌也要有记录。分红和外部指标只填新增资料。换标的或修订历史时，请另行导入完整快照。",
    ) +
    importFiles(kinds, ["calendar", "bars"]) +
    details(
      "CSV 表头与存续日期",
      kinds.map((k) => `<p><b>${fileNames[k]}</b><br><code>${columns[k].join(",")}</code></p>`).join("") +
        "<p>未指定截止日的标的在快照中也会显示数据末日。截止日等于原末日的标的将一起延长，其他有效期保留。多只标的请填写代码。</p>" +
        "<p>交易日历请独立核验，程序无法发现日历和日线同时漏掉的交易日。若未选分红或指标文件，原记录保留，不补造新增记录。</p>",
    ) +
    '<label class="lab-check"><input type="checkbox" name="confirmed" required>已核对同源未复权行情、交易日历和分红，原末日到期的标的均继续存续</label>' +
    flex('<button type="submit" class="lab-button primary">核对新增数据</button>', "end") +
    "</form>"
  );
}

function changePreview(c) {
  return (
    heading(
      "新增 " + c.days + " 个交易日",
      btn("export", "备份原研究包", { arg: "report", icon: "down" }),
      c.first +
        " 至 " +
        c.last +
        " · " +
        c.instruments +
        " 只标的 · " +
        c.bars +
        " 条日线及修订 · " +
        c.dividends +
        " 次分红 · " +
        c.factors +
        " 条指标",
    ) +
    note(
      c.code + " 自 " + c.start + " 至 " + c.oldEnd + " 的历史和回测结果核对一致。确认后沿用原起点、规则和交易假设。",
    ) +
    note("原笔记留在原方案下，文件带入的笔记请先备份。只更新当前页面，离开前请另存新快照。", "warn")
  );
}

export function dataPane(s) {
  const d = s.preview?.info || s.info;
  const count = d.summaries.length;
  const meta = stats(
    [
      ["标的", num(count, 0) + " 个"],
      ["日线及修订", num(d.bars, 0) + " 条"],
      ["分红", num(d.dividends, 0) + " 次"],
      ["外部数据", num(d.observations, 0) + " 条"],
    ],
    "compact",
  );
  const items = d.summaries.map((a) => [
    h(a.name),
    h(a.code),
    h(a.first) + " – " + h(a.last),
    a.sessions,
    a.revisions,
    a.suspended,
    a.late,
    a.dividends,
  ]);
  const status = tag(d.simulated ? "合成样本" : "导入数据", d.simulated ? "warn" : "ok");
  const summary =
    heading(s.preview ? "核对导入预览" : "当前数据", status, d.source + " · " + d.from + " 至 " + d.to) +
    meta +
    table(["标的", "代码", "区间", "交易日", "修订", "停牌", "18 点后可用", "分红"], items, "账户研究样本") +
    (d.factors.length
      ? '<p class="lab-note">外部指标 · ' + d.factors.map(h).join("、") + " · " + d.factorRevisions + " 条修订</p>"
      : "") +
    d.warnings.map((x) => note(x, "warn")).join("") +
    '<p class="lab-sub">数据标识 <code>' +
    h(d.dataId) +
    "</code> · 仅在此浏览器计算</p>";
  if (s.preview) {
    const p = s.preview;
    return (
      (p.change ? changePreview(p.change) : "") +
      summary +
      heading(p.change ? "新增日线前四条" : "日线前四条") +
      table(
        ["代码", "日期", "开", "高", "低", "收", "可用时间"],
        p.sample.map((r) => [
          h(r.code),
          r.date,
          r.open,
          r.high,
          r.low,
          r.close,
          h(r.available_at.slice(0, 16).replace("T", " ")),
        ]),
        "日线预览",
      ) +
      (p.change
        ? ""
        : p.verified
          ? note(
              "已按文件数据复算，曲线、委托和流水与原结果一致。文件带有 " + p.notes + " 条笔记，确认后仅载入当前页面。",
            )
          : toggle("keep", true, "沿用当前已运行的规则和交易假设")) +
      flex(
        btn("discard", "返回修改") +
          btn("accept", p.change ? "确认追加并回测" : p.verified ? "载入复算结果" : "确认数据并回测", {
            cls: "primary",
            icon: "play",
          }),
        "end sticky",
      )
    );
  }
  const tab = s.dataTab || "source";
  const contents = {
    source: () =>
      (s.hasFunds ? flex(btn("fund-open", "自动行情库 · 日线与分红", {cls:"primary"})) : "") +
      summary +
      flex(
        btn("export", "下载快照", { icon: "down", arg: "snapshot" }) +
          btn("export", "数据清单", { arg: "manifest" }) +
          btn("export", "全部 CSV", { arg: "sources" }) +
          btn("data-tab", "导入新数据", { cls: "primary", arg: "csv", after: "arrow" }),
        "wrap",
      ),
    append: () => appendForm(s),
    csv: () =>
      '<form data-form="csv">' +
      heading(
        "未复权日线",
        btn("export", "下载五表示例", { icon: "down", arg: "example" }),
        "UTF-8 CSV · 日线必选，其他文件可分开补充。",
      ) +
      importFiles(Object.keys(fileNames), ["bars"]) +
      '<div class="lab-axis">' +
      label("来源说明", '<input name="source" placeholder="数据来源及版本" maxlength="100">') +
      label("单标的代码", '<input name="code" maxlength="28" placeholder="日线无代码时填写">') +
      label("名称", '<input name="name" maxlength="64" placeholder="选填">') +
      label("每手份额", '<input name="lot" type="number" value="100" min="1">') +
      label("最小变动价位", '<input name="tick" type="number" step="0.0001" value="0.001">') +
      "</div>" +
      details(
        "CSV 表头及日期规则",
        "<p>日线可直接使用 日期、开盘、最高、最低、收盘、成交量。日历只填交易日，日期格式 YYYY-MM-DD。发布时间和可用时间用北京时间 YYYY-MM-DD HH:mm，也接受带时区的 ISO 时间。多标的使用清单并在日线和分红中填写代码。</p>" +
          Object.keys(columns)
            .map((k) => "<p><b>" + fileNames[k] + "</b><br><code>" + columns[k].join(",") + "</code></p>")
            .join("") +
          "<p>交易状态支持 normal、suspended、up_locked 和 down_locked。分红金额按每份，登记日的下一交易日除息。外部指标 name 为指标名，code 留空表示通用。多版本首条 revision 填 1，后续修订须依可用时间递增。</p>",
      ) +
      '<label class="lab-check"><input name="simulated" type="checkbox">这是合成或演练数据</label>' +
      '<label class="lab-check"><input name="unadjusted" type="checkbox" required>已确认使用未复权原始价格，现金分红另列</label>' +
      flex('<button type="submit" class="lab-button primary">核对并预览</button>', "end") +
      "</form>",
    factors: () =>
      '<form data-form="factors">' +
      heading("为当前数据增加外部指标", "", "只需上传新的观察和修订记录，保留当前日线、日历和分红。") +
      label(
        "外部指标 CSV",
        '<input type="file" name="factors" accept=".csv,text/csv" required aria-label="新增外部指标">',
      ) +
      "<p><code>" +
      columns.factors.join(",") +
      "</code></p>" +
      note(
        "date 为数据所属日，published_at 为首发或本次修订时间，available_at 为实际取得时间。留空代码代表通用序列。同日修订需保留原记录并递增 revision。",
      ) +
      '<label class="lab-check"><input type="checkbox" name="simulated">这些指标是模拟数据</label>' +
      flex('<button type="submit" class="lab-button primary">核对并预览</button>', "end") +
      "</form>",
    json: () =>
      heading("快照或完整研究包", "", "可载入本工具导出的数据快照，或重算包含行情的完整报告。") +
      flex(
        btn("pick-report", "选择 JSON 文件", { cls: "primary", icon: "upload" }) +
          btn("pick-recipe", "只导入研究规则", { icon: "notes" }),
        "wrap",
      ) +
      note("完整研究包包含行情和私人笔记，请保管在可信位置。程序只读取数据，不执行文件里的代码。"),
    demo: () =>
      heading("模拟研究样本", "", "三个不同走势的虚构标的，含分红、跳空、封板、停牌、行情修订和延迟发布的外部数据。") +
      flex(
        btn("example", "预览合成数据", { cls: "primary", icon: "pulse" }) +
          btn("export", "下载示例表格", { arg: "example", icon: "down" }),
        "wrap",
      ),
  };
  return (
    tabs(
      {
        source: "当前数据",
        append: "追加交易日",
        csv: "导入 CSV",
        factors: "追加指标",
        json: "载入文件",
        demo: "示例数据",
      },
      tab,
      "data-tab",
      "inset",
    ) + contents[tab]()
  );
}
export function exportPane(s) {
  const list = [
    ["report", "完整研究包", "含数据快照、参数、每日判断、成交、基准和笔记。可重新导入并复算。"],
    ["tables", "复盘表格", "逐日账户、信号、委托、交易、分红、基准与个人笔记。"],
    ["recipe", "规则与参数", "只保存规则与回测设置，可换标的重跑。"],
    ["snapshot", "数据快照", "导入的全部序列及修订记录。"],
    ["sources", "五表 CSV 与清单", "供批量编辑与跨工具核对。"],
    ["manifest", "数据清单", "来源、标的、区间、版本和限制。"],
  ];
  return (
    '<div class="file-list">' +
    list
      .map(
        ([key, name, desc]) =>
          '<button data-act="export" data-arg="' +
          key +
          '">' +
          icon("down", 19) +
          "<span><strong>" +
          name +
          "</strong><small>" +
          desc +
          "</small></span>" +
          tag(["tables", "sources"].includes(key) ? "ZIP" : "JSON") +
          "</button>",
      )
      .join("") +
    "</div>" +
    note("导出最近一次成功运行的内容。含数据和笔记的文件请自行保管。")
  );
}
export function library(s) {
  const rs = s.library;
  const records = rs.map((item, i) => {
    const req = item.recipe.request,
      stats = item.stats;
    return [
      h(item.title),
      h(req.code),
      h(req.start) + " – " + h(req.end),
      paint(stats.returnPct),
      h(pct(stats.drawdown, 2, false)),
      h(stats.n),
      h(item.saved.slice(0, 10)),
      flex(
        btn("load-plan", "载入", { cls: "text", arg: i }) +
          btn("download-plan", "", { title: "下载规则 " + (i + 1), icon: "down", cls: "bare", arg: i }) +
          btn("remove-plan", "", { title: "移除方案 " + (i + 1), icon: "close", cls: "bare", arg: i }),
        "tight",
      ),
    ];
  });
  return (
    panel(
      heading(
        "本机方案",
        flex(
          btn("pick-recipe", "载入规则", { icon: "upload" }) +
            btn("save", "保存当前", { icon: "save", cls: "primary" }),
          "wrap",
        ),
        "保留规则参数和结果摘要，重算完整历史须使用相同数据快照。",
      ) +
        (records.length
          ? table(["名称", "标的", "区间", "净收益", "回撤", "平仓", "保存日期", "操作"], records, "保存的研究方案")
          : empty(
              "暂无本机方案",
              "保存当前方案后，可在这里找回，也可以加入多方案对照。",
              btn("save", "保存当前方案", { cls: "subtle", icon: "save" }),
            )),
    ) +
    panel(
      heading(
        "本次研究笔记",
        flex(btn("show-outcomes", "判断复核", { icon: "history" }) + btn("note", "记一笔", { icon: "edit" }), "wrap"),
        "按研究编号和交易日分别保留。",
      ) +
        (s.notes.length
          ? table(
              ["日期", "模式", "判断", "信心", "当时依据", "事后复核"],
              s.notes
                .slice()
                .reverse()
                .map((n) => [
                  jump(n.date),
                  n.mode === "blind" ? "盲复盘" : "复核",
                  actions[n.action],
                  h(n.confidence) + "%",
                  h(n.thesis),
                  h(n.review),
                ]),
              "我的复盘笔记",
              "descriptive",
            )
          : empty("尚未记录判断", "从逐日复盘选择日期，先写下判断，再核对后续。")),
    ) +
    panel(
      heading("复算依据", btn("export", "下载完整研究包", { icon: "down", arg: "report" })) +
        table(
          ["研究编号", "数据版本", "规则版本", "可见历史", "结果标识", "引擎"],
          [
            [
              s.result.stamp.runId,
              s.info.dataId,
              s.result.stamp.ruleId,
              s.result.stamp.history,
              s.result.stamp.resultId,
              s.result.stamp.engine,
            ],
          ],
          "复算标识",
        ) +
        note("本机保存受浏览器和当前设备限制。共用设备请使用独立浏览器资料。移动文件或清理站点前先导出。"),
    )
  );
}
