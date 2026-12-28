/* 全站共享 ECharts 主题与图表 helper（白底紧凑版 · 2026-08 改版）。
 * 用法：<script src="/echarts.min.js"></script> 之后引 <script src="/assets/charts.js" defer></script>。
 * 提供：
 *   Charts.C            颜色常量（替代各页硬编码深色值）
 *   Charts.mk(el)       echarts.init + 统一字体
 *   Charts.axis()       坐标轴/网格浅色配置片段
 *   Charts.gauge(el, value, name)   仪表盘（恐贪配色：绿=恐惧 红=贪婪）
 *   Charts.spark(el, points, color, opts)  迷你趋势线（points=[[date,value],...]）
 *   Charts.fgColor(v)   恐贪分档配色（CSS 变量）
 * 约束：依赖 window.echarts；实例 resize 由调用方或 autoResize 处理。
 */
(function () {
    "use strict";

    const C = {
        accent: "#2f5d6e",
        accentSoft: "rgba(47,93,110,.10)",
        gold: "#c99327",
        bull: "#d6303a",
        bull2: "#e07840",
        bear: "#0f9f8a",
        bear2: "#3d9970",
        dim: "#8a8f9a",
        bench: "#8a8f9a",
        axis: "#9b998f",
        split: "rgba(34,41,46,.06)",
        markLine: "rgba(34,41,46,.20)",
        text: "#22292e",
        /* 兼容旧配色名 */
        teal: "#0f9f8a",
    };

    const FONT = '-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif';
    const MONO = '"JetBrains Mono","SFMono-Regular","Cascadia Code",Consolas,monospace';

    /* 恐贪分档：绿=恐惧 红=贪婪（返回 CSS 变量，供 HTML 内联 style 用） */
    function fgColor(v) {
        if (v == null) return "var(--neutral)";
        if (v < 20) return "var(--bear)";
        if (v < 40) return "var(--bear-2)";
        if (v < 60) return "var(--neutral-hi)";
        if (v < 80) return "var(--bull-2)";
        return "var(--bull)";
    }

    function mk(el) {
        const c = echarts.init(el, null, { renderer: "canvas" });
        return c;
    }

    /* 坐标轴浅色配置（展开进 xAxis/yAxis 用） */
    function axis(extra) {
        return Object.assign({
            axisLabel: { color: C.axis, fontSize: 10 },
            axisLine: { lineStyle: { color: "rgba(15,23,42,.15)" } },
            splitLine: { lineStyle: { color: C.split } },
        }, extra || {});
    }

    function legend(extra) {
        return Object.assign({ textStyle: { color: C.axis, fontSize: 11 }, itemWidth: 14 }, extra || {});
    }

    const GAUGE_STOPS = [[0.2, "#0f9f8a"], [0.4, "#3d9970"], [0.6, "#c99327"], [0.8, "#e07840"], [1, "#d6303a"]];

    /* 仪表盘：value 0-100；白底版（指针/锚点深色，刻度白色间隔） */
    function gauge(el, value, name) {
        const chart = mk(el);
        chart.setOption({
            series: [{
                type: "gauge",
                startAngle: 210, endAngle: -30, min: 0, max: 100,
                radius: "100%", center: ["50%", "62%"],
                axisLine: { lineStyle: { width: 14, color: GAUGE_STOPS } },
                pointer: { length: "58%", width: 3, itemStyle: { color: "#16181d" } },
                anchor: { show: true, size: 8, itemStyle: { color: "#16181d" } },
                axisTick: { distance: -14, length: 4, lineStyle: { color: "#ffffff", width: 1 } },
                splitLine: { distance: -14, length: 14, lineStyle: { color: "#ffffff", width: 2 } },
                axisLabel: { distance: -4, color: C.axis, fontSize: 10, fontFamily: "monospace" },
                title: { show: true, offsetCenter: [0, "32%"], color: C.axis, fontSize: 12 },
                detail: {
                    valueAnimation: true, offsetCenter: [0, "62%"],
                    fontSize: 30, fontFamily: MONO, fontWeight: 600,
                    color: value == null ? C.dim : "#16181d",
                    formatter: v => v == null ? "--" : Math.round(v)
                },
                data: [{ value: value == null ? 0 : value, name: name }]
            }]
        });
        window.addEventListener("resize", () => chart.resize());
        return chart;
    }

    /* 迷你趋势线：points=[[date,value],...]，opts={area:true,labels:false} */
    function spark(el, points, color, opts) {
        if (!el || !window.echarts || !points || points.length < 2) return null;
        const o = opts || {};
        const c = mk(el);
        c.setOption({
            grid: o.labels ? { left: 30, right: 8, top: 8, bottom: 18 } : { left: 0, right: 0, top: 2, bottom: 2 },
            xAxis: {
                type: "category", show: !!o.labels, data: points.map(p => p[0]),
                axisLabel: { color: C.axis, fontSize: 9 }, axisLine: { show: false }, axisTick: { show: false },
            },
            yAxis: {
                type: "value", show: !!o.labels, scale: true,
                splitLine: { lineStyle: { color: C.split } },
                axisLabel: { color: C.axis, fontSize: 9 },
            },
            series: [{
                type: "line", data: points.map(p => p[1]), showSymbol: false,
                lineStyle: { width: 1.3, color: color },
                itemStyle: { color: color },
                areaStyle: o.area === false ? undefined : { color: color, opacity: 0.07 },
            }],
            tooltip: { trigger: "axis", textStyle: { fontSize: 11 } },
        });
        window.addEventListener("resize", () => c.resize());
        return c;
    }

    window.Charts = { C, FONT, MONO, fgColor, mk, axis, legend, gauge, spark, GAUGE_STOPS };
})();
