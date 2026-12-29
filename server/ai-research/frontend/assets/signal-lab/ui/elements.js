const glyphs = {
  pulse: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
  bars: '<path d="M4 3v18h17M8 16V9m5 7V5m5 11v-4"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5M12 7v5l4 2"/>',
  notes: '<path d="M5 4a2 2 0 0 1 2-2h12v20H7a2 2 0 0 1-2-2V4zm0 15a2 2 0 0 1 2-2h12M9 7h6m-6 4h4"/>',
  data: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  down: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/>',
  upload: '<path d="M12 16V3M7 8l5-5 5 5M4 15v5h16v-5"/>',
  play: '<path d="M6 4v16l13-8z" fill="currentColor"/>',
  cog: '<path d="M4 7h6m4 0h6M4 17h10m4 0h2"/><circle cx="12" cy="7" r="2.3"/><circle cx="16" cy="17" r="2.3"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  back: '<path d="M20 12H4l6-6m-6 6 6 6"/>',
  next: '<path d="m9 5 7 7-7 7"/>',
  prev: '<path d="m15 5-7 7 7 7"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  close: '<path d="M5 5l14 14M19 5 5 19"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  minus: '<path d="M5 12h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.2"/>',
  edit: '<path d="m15 6 3 3M4 20l5-1L21 7l-4-4L5 15z"/>',
  save: '<path d="M5 3h12l3 3v15H4V3h1Zm3 0v6h8V3m0 18v-8H8v8"/>',
  eye: '<path d="M2 12q10-16 20 0-10 16-20 0Z"/><circle cx="12" cy="12" r="3"/>',
  freeze:
    '<path d="M12 2v20M3.4 7l17.2 10M3.4 17l17.2-10M9 4l3 3 3-3M9 20l3-3 3 3M4 11l4-1-1-4m10 12-1-4 4-1M4 13l4 1-1 4m10-12-1 4 4 1"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 5 2l-2 2v1m0 3v.1"/>',
};
export const h = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
export const icon = (k, size = 16) =>
  glyphs[k]
    ? '<svg aria-hidden="true" width="' +
      size +
      '" height="' +
      size +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75">' +
      glyphs[k] +
      "</svg>"
    : "";
const nf = new Map();
export const num = (v, n = 2) => {
  if (v == null || !Number.isFinite(v)) return "—";
  if (!nf.has(n)) nf.set(n, new Intl.NumberFormat("zh-CN", { maximumFractionDigits: n, minimumFractionDigits: n }));
  return nf.get(n).format(v);
};
export const compact = (v, n = 3) =>
  v == null || !Number.isFinite(v)
    ? "—"
    : Math.abs(v) > 1e8
      ? v.toExponential(2)
      : Number(v.toFixed(n)).toLocaleString("zh-CN", { maximumFractionDigits: n });
export const plus = (v) => (v > 0 ? "+" : "");
export const pct = (v, n = 2, sign = true) =>
  v == null || !Number.isFinite(v) ? "—" : (sign ? plus(v) : "") + num(v, n) + "%";
export const color = (v) => (v == null || Math.abs(v) < 1e-7 ? "" : v > 0 ? "rise" : "fall");
export const money = (v) => (v == null ? "—" : "¥" + num(v));
export const paint = (v, display = pct(v)) => '<span class="numeric ' + color(v) + '">' + h(display) + "</span>";
export const ci = (interval) => (interval ? num(interval[0], 1) + "–" + num(interval[1], 1) + "%" : "样本不足");
export const btn = (
  act,
  label,
  { cls = "", arg = "", icon: k = "", title = "", disabled = false, selected = null, after = "", attrs = "" } = {},
) =>
  '<button type="button" data-act="' +
  h(act) +
  '" data-arg="' +
  h(arg) +
  '" class="lab-button ' +
  cls +
  '"' +
  (title ? ' title="' + h(title) + '" aria-label="' + h(title) + '"' : "") +
  (disabled ? " disabled" : "") +
  (selected == null ? "" : ' aria-pressed="' + selected + '"') +
  " " +
  attrs +
  ">" +
  icon(k) +
  h(label) +
  icon(after) +
  "</button>";
export const jump = (date, content = date) => (date ? btn("jump", content, { arg: date, cls: "text" }) : "—");
export const opt = (items, current) =>
  Object.entries(items)
    .map(
      ([value, name]) =>
        '<option value="' +
        h(value) +
        '"' +
        (String(value) === String(current) ? " selected" : "") +
        ">" +
        h(name) +
        "</option>",
    )
    .join("");
export const select = (key, items, current, name, extra = "") =>
  '<select data-input="' + h(key) + '" aria-label="' + h(name) + '" ' + extra + ">" + opt(items, current) + "</select>";
export const input = (key, value, name, type = "text", extra = "") =>
  '<input type="' +
  type +
  '" data-input="' +
  h(key) +
  '" aria-label="' +
  h(name) +
  '" value="' +
  h(value) +
  '" ' +
  extra +
  ">";
export const label = (name, control, cls = "") =>
  '<label class="lab-field ' + cls + '"><span>' + h(name) + "</span>" + control + "</label>";
export const toggle = (key, checked, title) =>
  '<label class="lab-check"><input type="checkbox" data-input="' +
  h(key) +
  '"' +
  (checked ? " checked" : "") +
  ">" +
  h(title) +
  "</label>";
export const tabs = (items, active, act = "tab", cls = "") =>
  '<div class="lab-tabs ' +
  cls +
  '">' +
  Object.entries(items)
    .map(([key, value]) => btn(act, value, { arg: key, selected: key === active }))
    .join("") +
  "</div>";
export const flex = (body, cls = "") => '<div class="lab-flex ' + cls + '">' + body + "</div>";
export const heading = (title, extra = "", sub = "") =>
  '<div class="lab-heading"><div><h3>' +
  h(title) +
  "</h3>" +
  (sub ? '<p class="lab-sub">' + h(sub) + "</p>" : "") +
  "</div>" +
  extra +
  "</div>";
export const panel = (inside, cls = "") => '<section class="lab-panel ' + cls + '">' + inside + "</section>";
export const note = (msg, kind = "") =>
  '<p class="lab-help ' + kind + '">' + icon("info", 15) + "<span>" + h(msg) + "</span></p>";
export const empty = (title, body = "", extra = "") =>
  '<div class="lab-empty"><strong>' +
  h(title) +
  "</strong>" +
  (body ? "<p>" + h(body) + "</p>" : "") +
  extra +
  "</div>";
export const tag = (text, cls = "") => '<span class="lab-tag ' + cls + '">' + h(text) + "</span>";
export const stat = (name, value, sub = "", cls = "") =>
  '<div class="lab-stat"><span>' +
  h(name) +
  '</span><strong class="numeric ' +
  cls +
  '">' +
  h(value) +
  "</strong>" +
  (sub ? "<small>" + h(sub) + "</small>" : "") +
  "</div>";
export const stats = (items, cls = "") =>
  '<div class="lab-stats ' +
  cls +
  '" style="--count:' +
  items.length +
  '">' +
  items.map((r) => stat(...r)).join("") +
  "</div>";
// Cells are already escaped markup by design. Use h() for every string that can come from a file.
export function table(headers, rows, name, cls = "", marked = -1) {
  return (
    '<div class="lab-table-wrap ' +
    cls +
    '" role="region" aria-label="' +
    h(name) +
    '" tabindex="0"><table class="lab-table"><thead><tr>' +
    headers.map((x) => '<th scope="col">' + h(x) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (r, i) =>
          "<tr" +
          (i === marked ? ' class="is-marked"' : "") +
          ">" +
          r.map((cell, j) => (j ? "<td>" + cell + "</td>" : '<th scope="row">' + cell + "</th>")).join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table></div>"
  );
}
export function pager(state, total, per = 12) {
  const count = Math.ceil(total / per);
  if (count < 2) return "";
  const p = Math.min(count - 1, state.page || 0);
  return flex(
    btn("page", "", { arg: p - 1, icon: "prev", title: "上一页", disabled: p < 1 }) +
      "<span>" +
      num(total, 0) +
      " 条 · " +
      (p + 1) +
      " / " +
      count +
      "</span>" +
      btn("page", "", { arg: p + 1, icon: "next", title: "下一页", disabled: p >= count - 1 }),
    "pager",
  );
}
export const slice = (rows, s, per = 12) => rows.slice((s.page || 0) * per, ((s.page || 0) + 1) * per);
export function details(title, html, open = false, cls = "") {
  return (
    '<details class="lab-detail ' +
    cls +
    '"' +
    (open ? " open" : "") +
    "><summary>" +
    h(title) +
    "</summary><div>" +
    html +
    "</div></details>"
  );
}
export const namesOf = (r) => Object.fromEntries(Object.keys(r.days[0].values).map((k) => [k, r.labels[k] || k]));
