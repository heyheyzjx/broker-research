import { h, compact, pct, icon, btn, tabs, flex, select, namesOf, money } from "./elements.js";

const palette = {
  equity: "#4e4ccd",
  bench: "#ac7830",
  dd: "#d66d66",
  price: "#197d82",
  metric: "#5746bf",
  grid: "#e6eaf3",
};
const amount = (n) => Number(n.toFixed(2));
const svgText = (x, y, value, anchor = "start", extra = "") =>
  '<text x="' + x + '" y="' + y + '" text-anchor="' + anchor + '" ' + extra + ">" + h(value) + "</text>";
const pth = (d, stroke, width = 1.8, extra = "") =>
  '<path d="' +
  d +
  '" fill="none" stroke="' +
  stroke +
  '" stroke-width="' +
  width +
  '" stroke-linejoin="round" stroke-linecap="round" ' +
  extra +
  "/>";
export function frameBounds(s) {
  const n = s.result.days.length;
  const count = Math.min(s.zoom || n, n);
  let first = s.zoomStart ?? Math.max(0, Math.min(s.index - Math.floor(count * 0.65), n - count));
  first = Math.max(0, Math.min(first, n - count));
  return { first, last: first + count - 1, count };
}
export function chartShell(s) {
  const mode = s.mode || "equity";
  const choice = mode === "metric" ? select("chartMetric", namesOf(s.result), s.chartMetric, "图表指标") : "";
  return (
    '<div class="chart-shell">' +
    flex(
      tabs({ equity: "收益曲线", price: "行情", metric: "指标" }, mode, "chart-mode", "small") +
        choice +
        tabs({ 0: "全期", 250: "250 日", 60: "60 日" }, String(s.zoom || 0), "zoom", "small plain"),
      "chart-controls",
    ) +
    '<div class="chart-values" data-chart-values></div><div class="lab-plot" data-plot role="slider" tabindex="0" aria-label="逐日观察，可用左右键切换交易日" aria-valuemin="1" aria-valuemax="' +
    s.result.days.length +
    '"></div>' +
    '<div class="chart-timeline">' +
    btn("step", "", { arg: -1, title: "上一交易日", icon: "prev" }) +
    '<input type="range" min="0" max="' +
    (s.result.days.length - 1) +
    '" step="1" data-input="cursor" aria-label="移动复盘日" value="' +
    s.index +
    '">' +
    btn("step", "", { arg: 1, title: "下一交易日", icon: "next" }) +
    "<output data-cursor-label></output></div></div>"
  );
}
function limits(series, zero = false) {
  let lo = zero ? 0 : Infinity,
    hi = zero ? 0 : -Infinity;
  for (const v of series)
    if (v != null && Number.isFinite(v)) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  if (lo === Infinity) return [0, 1];
  let pad = (hi - lo) * 0.1;
  if (!pad) pad = Math.max(0.01, Math.abs(hi) * 0.03);
  return [lo - pad, hi + pad];
}
function runs(vs, x, y) {
  let line = "",
    pen = false;
  vs.forEach((v, j) => {
    if (!Number.isFinite(v)) {
      pen = false;
      return;
    }
    line += (pen ? "L" : "M") + amount(x(j)) + " " + amount(y(v));
    pen = true;
  });
  return line;
}
const dot = (x, y, r, c) =>
  '<circle cx="' +
  amount(x) +
  '" cy="' +
  amount(y) +
  '" r="' +
  r +
  '" fill="' +
  c +
  '" stroke="white" stroke-width="1.5"/>';
const legend = (c, name, value) =>
  '<span><i style="--ink:' + c + '"></i>' + h(name) + " <b>" + h(value) + "</b></span>";
export function draw(plot, s) {
  const { first, last, count } = frameBounds(s);
  const total = s.result.days,
    days = total.slice(first, last + 1),
    mode = s.mode || "equity";
  if (!days.length) return;
  const w = Math.max(235, Math.round(plot.clientWidth)),
    narrow = w < 500,
    ht = Math.round(plot.clientHeight) || 288;
  const samples = days.map((d) =>
    mode === "equity" ? d.equityPct : mode === "price" ? d.close : d.values[s.chartMetric],
  );
  const bench = mode === "equity" ? days.map((d) => d.benchmarkPct) : [];
  const moneyChart = mode === "equity";
  const [lo, hi] = limits(samples.concat(bench), moneyChart);
  const fmt = (v) =>
    moneyChart ? compact(v, 1) + "%" : Math.abs(v) >= 10000 ? compact(v / 10000, 1) + "万" : compact(v, 3);
  const top = 14,
    left = Math.min(Math.round(w * 0.25), Math.max(40, Math.max(...[lo, hi].map((n) => fmt(n).length)) * 6.6 + 8)),
    right = w - 7;
  const floor = ht - (moneyChart ? 84 : 32);
  const x = (j) => (count < 2 ? (left + right) / 2 : left + (j / (count - 1)) * (right - left));
  const y = (v) => floor - ((floor - top) * (v - lo)) / (hi - lo);
  const ddtop = floor + 16;
  const maxDD = Math.max(...days.map((r) => -r.drawdown), 1);
  const ydy = (v) => ddtop + (ht - 27 - ddtop) * (-v / maxDD);
  const price = mode === "price" ? palette.price : palette.equity;
  const id = "lab-plot-fill";
  let body =
    '<svg viewBox="0 0 ' +
    w +
    " " +
    ht +
    '" width="100%" height="100%" aria-hidden="true"><defs><linearGradient id="' +
    id +
    '" x1="0" y1="0" x2="0" y2="1"><stop stop-color="' +
    price +
    '" stop-opacity=".14"/><stop offset="1" stop-color="' +
    price +
    '" stop-opacity=".012"/></linearGradient></defs>';
  for (let j = 0; j <= 4; j++) {
    const v = hi - (hi - lo) * (j / 4);
    body +=
      pth("M" + left + " " + y(v) + "H" + right, palette.grid, 1, 'stroke-dasharray="3 3"') +
      svgText(left - 8, y(v) + 3.8, fmt(v), "end");
  }
  if (hi > 0 && lo < 0) body += pth("M" + left + " " + y(0) + "H" + right, "#c8cede", 1);
  const line = runs(samples, x, y);
  if (moneyChart && count > 1) {
    body += '<path d="' + line + "L" + right + " " + floor + "H" + left + 'Z" fill="url(#' + id + ')"/>';
    body += pth(runs(bench, x, y), palette.bench, 1.6, 'opacity=".85"');
    body += pth("M" + left + " " + ddtop + "H" + right, palette.grid, 1);
    body += svgText(left - 8, ddtop + 3, "回撤", "end") + svgText(left - 8, ht - 27, pct(-maxDD, 1, false), "end");
    body +=
      '<path d="' +
      runs(
        days.map((r) => r.drawdown),
        x,
        ydy,
      ) +
      "L" +
      right +
      " " +
      ddtop +
      "H" +
      left +
      'Z" fill="#fae6e4"/>';
    body += pth(
      runs(
        days.map((r) => r.drawdown),
        x,
        ydy,
      ),
      palette.dd,
      1.15,
    );
  }
  if (mode === "price" && count <= 100) {
    const candleWidth = Math.min(13, ((right - left) / count) * 0.68);
    days.forEach((d, j) => {
      const { high, low, open, close } = d.values;
      if (!Number.isFinite(close)) return;
      const col = close >= open ? "#c74749" : "#188576";
      body += pth("M" + x(j) + " " + y(Math.min(hi, high)) + "V" + y(Math.max(lo, low)), col, 1);
      const a = y(Math.min(hi, Math.max(open, close))),
        b = y(Math.max(lo, Math.min(open, close)));
      body +=
        '<rect x="' +
        (x(j) - candleWidth / 2) +
        '" y="' +
        a +
        '" width="' +
        candleWidth +
        '" height="' +
        Math.max(0.9, b - a) +
        '" fill="' +
        col +
        '"/>';
    });
  } else body += pth(line, price, narrow ? 1.5 : 1.85);
  if (!line) body += svgText((left + right) / 2, ht / 2, "所选时段尚无指标值", "middle");
  if (count <= 2200)
    days.forEach((d, j) => {
      const o = d.execution && s.result.orders[d.execution - 1];
      if (o?.status === "filled" && Number.isFinite(samples[j])) {
        const buy = o.side === "buy",
          dir = buy ? 1 : -1,
          xx = x(j),
          yy = y(samples[j]) + dir * 4;
        body +=
          '<path d="M' +
          xx +
          " " +
          yy +
          "l-4 " +
          dir * 6 +
          "h8Z" +
          '" fill="' +
          (buy ? "#cf4849" : "#168477") +
          '" stroke="white" stroke-width=".7"/>';
      }
    });
  const tickCount = Math.max(1, Math.min(Math.floor((w - left) / 94) + 1, 6, count));
  for (let t = 0; t < tickCount; t++) {
    const j = tickCount === 1 ? 0 : Math.round(((count - 1) * t) / (tickCount - 1));
    body += svgText(
      x(j),
      ht - 5,
      count > 170 ? days[j].date.slice(0, 7) : days[j].date.slice(5),
      tickCount === 1 ? "middle" : !t ? "start" : t === tickCount - 1 ? "end" : "middle",
    );
  }
  body += "<g data-hair></g></svg>";
  plot.innerHTML = body;
  plot._axes = { x, y, samples, bench, first, last, price, left, right, ht, mode };
  cursor(plot, s);
}
export function cursor(plot, s) {
  const graph = plot._axes;
  if (!graph || s.index < graph.first || s.index > graph.last) {
    s.zoomStart = null;
    return draw(plot, s);
  }
  const { x, y, samples, bench, first, price, left, right, ht, mode } = graph;
  const j = s.index - first,
    d = s.result.days[s.index],
    pos = x(j);
  const shape =
    pth("M" + pos + " 6V" + (ht - 22), "#7883a1", 1, 'stroke-dasharray="4 3"') +
    (Number.isFinite(bench[j]) ? dot(pos, y(bench[j]), 3.6, palette.bench) : "") +
    (Number.isFinite(samples[j]) ? dot(pos, y(samples[j]), 4.3, price) : "");
  plot.querySelector("[data-hair]").innerHTML = shape;
  plot.setAttribute("aria-valuenow", s.index + 1);
  plot.setAttribute("aria-valuetext", d.date + "，" + money(d.equity));
  const box = plot.closest(".chart-shell");
  box.querySelector("[data-cursor-label]").textContent = d.date;
  box.querySelector("input").value = s.index;
  box.querySelector("[data-chart-values]").innerHTML =
    mode === "equity"
      ? legend(price, "策略", pct(d.equityPct)) +
        legend(palette.bench, "持有", pct(d.benchmarkPct)) +
        legend(palette.dd, "回撤", pct(d.drawdown))
      : mode === "price"
        ? ["open", "high", "low", "close"]
            .map((k, i) => "<span>" + "开高低收"[i] + " <b>" + compact(d.values[k], 4) + "</b></span>")
            .join("")
        : legend(price, s.result.labels[s.chartMetric] || s.chartMetric, compact(samples[j], 6));
}
export function point(plot, event) {
  const { first, last, left, right } = plot._axes;
  const local = event.clientX - plot.getBoundingClientRect().left;
  return Math.max(first, Math.min(last, Math.round(first + ((local - left) / (right - left)) * (last - first))));
}
