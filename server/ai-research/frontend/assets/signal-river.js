/* SignalRiver（移植自 AIHOT apps/web/app/features/about/SignalRiver.tsx，改为原生 JS）。
 * 每根细丝是一个真实信源；汇集成束 → 精选闸门 → 少数进入右侧“报纸”。
 * 悬停显示信源/束名称；脉冲携带内容前进，抵达报纸触发 onArrive。
 */
(function () {
    "use strict";

    const STEP = 3;
    const STAGES = [0, 0.25, 0.5, 0.75, 1];
    const FLASH_MS = 900;
    const INTRO_MS = 1800;

    const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
    const smooth = u => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
    const easeInOut = u => (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, u)))) / 2;
    const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
    function seededRandom(seed) {
        return () => {
            seed = (seed + 0x6d2b79f5) | 0;
            let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function readPalette() {
        const probe = document.createElement("canvas");
        probe.width = probe.height = 1;
        const ctx = probe.getContext("2d", { willReadFrequently: true });
        const root = getComputedStyle(document.documentElement);
        const body = getComputedStyle(document.body);
        const token = n => root.getPropertyValue(n).trim();
        const paint = (...layers) => {
            ctx.clearRect(0, 0, 1, 1);
            for (const css of layers) {
                if (!css) continue;
                ctx.fillStyle = css;
                ctx.fillRect(0, 0, 1, 1);
            }
            const d = ctx.getImageData(0, 0, 1, 1).data;
            return [d[0], d[1], d[2]];
        };
        const bg = paint("#faf9f6", body.backgroundColor);
        return {
            ink: paint("#202a30", token("--ink")),
            accent: paint("#176b75", token("--accent")),
            line: paint("#fff", token("--surface"), token("--line-strong") || "#e2e2e2"),
            surface: paint("#fff", token("--surface") || "#ffffff"),
            bg,
            dark: document.documentElement.dataset.theme === "dark" || bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11 < 110,
        };
    }

    function layout(w, h, sources) {
        const rand = seededRandom(20260928 + sources.length);
        const n = Math.max(40, Math.min(160, Math.round(w / 7.5)));
        const B = w >= 900 ? 9 : w >= 560 ? 7 : 5;
        const K = B >= 9 ? 3 : 2;
        const kept = new Set(Array.from({ length: K }, (_, k) => Math.round(((k + 0.5) * B) / K - 0.5)));
        const pad = Math.max(14, h * 0.07);
        const x1 = w * STAGES[1];
        const x2 = w * STAGES[2];
        const gate = w * 0.625;
        const xo = w * 0.8;
        const out = h * 0.42;
        const pw = Math.max(26, Math.min(46, w * 0.042));
        const ph = pw * 1.32;
        const paper = { x: w * 0.875 - pw / 2, y: out - ph / 2, w: pw, h: ph };

        const weights = Array.from({ length: B }, () => 0.45 + rand() ** 1.6 * 1.9);
        const total = weights.reduce((a, b) => a + b, 0);
        const sizes = weights.map(x => Math.max(2, Math.round((x / total) * n)));
        let diff = n - sizes.reduce((a, b) => a + b, 0);
        for (let i = 0; diff !== 0; i = (i + 1) % B) {
            if (diff > 0) { sizes[i]++; diff--; }
            else if (sizes[i] > 2) { sizes[i]--; diff++; }
        }
        const spacing = Math.max(0.8, Math.min(1.6, (h * 0.075) / Math.max(...sizes)));
        const bundles = sizes.map((size, j) => ({ y: h * 0.14 + ((j + 0.5) / B) * h * 0.72, n: size, kept: kept.has(j), half: (size * spacing) / 2 }));

        const cols = Math.ceil(w / STEP) + 1;
        const strands = [];
        let i = 0;
        sizes.forEach((size, j) => {
            const b = bundles[j];
            const mean = pad + ((i + size / 2) / n) * (h - 2 * pad);
            for (let r = 0; r < size; r++, i++) {
                const y0 = pad + ((i + 0.5) / n) * (h - 2 * pad) + (rand() - 0.5) * ((h - 2 * pad) / n) * 0.8;
                const amp = 2 + rand() * 5;
                const freq = (Math.PI * 2) / (70 + rand() * 140);
                const phase = rand() * Math.PI * 2;
                const off = (r - (size - 1) / 2) * spacing;
                const yA = y0 + (mean - y0) * 0.25 + amp * 0.4 * Math.sin(freq * x1 + phase);
                const ys = new Float32Array(cols);
                for (let c = 0; c < cols; c++) {
                    const x = c * STEP;
                    if (x <= x1) {
                        const u = x / x1;
                        ys[c] = y0 + (mean - y0) * 0.25 * smooth(u) + amp * (1 - 0.6 * u) * Math.sin(freq * x + phase);
                    } else if (x <= x2) ys[c] = yA + (b.y + off - yA) * smooth((x - x1) / (x2 - x1));
                    else if (!b.kept || x <= gate) ys[c] = b.y + off;
                    else if (x <= xo) ys[c] = b.y + off + (out + off * 0.5 - b.y - off) * smooth((x - gate) / (xo - gate));
                    else ys[c] = out + off * 0.5;
                }
                const source = sources.length > 0 ? sources[i % sources.length] : null;
                strands.push({ ys, end: b.kept ? paper.x : gate + w * 0.045, bundle: j, pass: b.kept && !source?.heatOnly, source });
            }
        });
        return { w, h, strands, bundles, x1, x2, gate, xo, out, paper };
    }

    function trace(ctx, s, from, to) {
        const a = Math.max(0, Math.floor(from / STEP));
        const b = Math.min(s.ys.length - 1, Math.ceil(to / STEP));
        ctx.beginPath();
        ctx.moveTo(Math.max(from, 0), s.ys[a]);
        for (let c = a + 1; c <= b; c++) ctx.lineTo(Math.min(c * STEP, to), s.ys[c]);
    }

    function paintPaper(ctx, L, col, glow) {
        const p = L.paper;
        ctx.save();
        if (glow > 0) {
            ctx.shadowColor = rgba(col.accent, 0.55 * glow);
            ctx.shadowBlur = 18 * glow;
        }
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(p.x, p.y, p.w, p.h, 5);
        else ctx.rect(p.x, p.y, p.w, p.h);
        ctx.fillStyle = rgba(col.surface, 1);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.lineWidth = 1;
        ctx.strokeStyle = glow > 0 ? rgba(col.accent, 0.35 + 0.65 * glow) : rgba(col.line, 1);
        ctx.stroke();
        ctx.restore();
        const ix = p.x + p.w * 0.17;
        const iw = p.w * 0.66;
        ctx.fillStyle = rgba(col.accent, 1);
        ctx.fillRect(ix, p.y + p.h * 0.13, iw * 0.42, Math.max(2, p.w * 0.06));
        ctx.fillStyle = glow > 0 ? rgba(col.accent, 0.5 + 0.5 * glow) : rgba(col.ink, 0.82);
        ctx.fillRect(ix, p.y + p.h * 0.29, iw * 0.9, Math.max(2, p.w * 0.075));
        ctx.fillStyle = rgba(col.ink, col.dark ? 0.4 : 0.26);
        for (let r = 0; r < 4; r++) {
            const yy = p.y + p.h * (0.47 + r * 0.12);
            ctx.fillRect(ix, yy, iw * 0.45, 1);
            ctx.fillRect(ix + iw * 0.55, yy, iw * 0.45, 1);
        }
    }

    function paintStatic(ctx, L, col) {
        const base = col.dark ? 0.2 : 0.13;
        ctx.clearRect(0, 0, L.w, L.h);
        ctx.lineWidth = 1;
        ctx.lineJoin = "round";
        for (const s of L.strands) {
            const kept = L.bundles[s.bundle].kept;
            trace(ctx, s, 0, Math.min(s.end, L.gate));
            ctx.strokeStyle = rgba(col.ink, base);
            ctx.stroke();
            trace(ctx, s, L.gate, s.end);
            if (kept) ctx.strokeStyle = rgba(col.accent, col.dark ? 0.6 : 0.45);
            else {
                const g = ctx.createLinearGradient(L.gate, 0, s.end, 0);
                g.addColorStop(0, rgba(col.ink, base));
                g.addColorStop(1, rgba(col.ink, 0));
                ctx.strokeStyle = g;
            }
            ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(L.xo, L.out);
        ctx.lineTo(L.paper.x, L.out);
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = rgba(col.accent, 0.95);
        ctx.stroke();

        const top = L.h * 0.05;
        const bottom = L.h * 0.95;
        const gaps = L.bundles.filter(b => b.kept).map(b => [b.y - b.half - 7, b.y + b.half + 7]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = rgba(col.line, 1);
        ctx.beginPath();
        let y = top;
        for (const [a, b] of gaps) {
            ctx.moveTo(L.gate, y);
            ctx.lineTo(L.gate, a);
            y = b;
        }
        ctx.moveTo(L.gate, y);
        ctx.lineTo(L.gate, bottom);
        ctx.stroke();
        for (const [a, b] of gaps) {
            for (const yy of [a, b]) {
                ctx.beginPath();
                ctx.moveTo(L.gate - 4, yy);
                ctx.lineTo(L.gate + 4, yy);
                ctx.stroke();
            }
        }
        paintPaper(ctx, L, col, 0);

        ctx.save();
        ctx.globalCompositeOperation = "destination-out";
        const fade = ctx.createLinearGradient(0, 0, Math.min(64, L.w * 0.06), 0);
        fade.addColorStop(0, "rgba(0,0,0,1)");
        fade.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = fade;
        ctx.fillRect(0, 0, Math.min(64, L.w * 0.06), L.h);
        ctx.restore();
    }

    function kindName(kind) {
        switch (kind) {
            case "x_search": return "X 账号";
            case "rss": return "RSS";
            case "web_list": return "网页";
            case "mp_account": return "公众号";
            case "json_list": return "接口";
            default: return "信源";
        }
    }

    function init(wrap, opts) {
        const sources = opts.sources || [];
        const onArrive = opts.onArrive || (() => {});
        const canvas = document.createElement("canvas");
        canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
        wrap.appendChild(canvas);
        const label = document.createElement("div");
        label.hidden = true;
        label.style.cssText = "pointer-events:none;position:absolute;left:0;top:0;z-index:10;max-width:240px;background:#fff;border:1px solid #ddd;border-radius:8px;padding:6px 10px;box-shadow:0 4px 14px rgba(0,0,0,.08)";
        label.innerHTML = '<div class="rv-head" style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div><div class="rv-sub" style="font-size:11px;color:#888;margin-top:2px"></div>';
        wrap.appendChild(label);

        const ctx = canvas.getContext("2d");
        const layer = document.createElement("canvas");
        const lctx = layer.getContext("2d");
        const still = reducedMotion();

        let L = null, col = readPalette(), dpr = 1;
        let pulses = [], passing = [], spawnDebt = 0, flashAt = -Infinity, hover = null;
        let frame = 0, last = 0, introAt = still ? -Infinity : 0;
        let disposed = false;
        const box = wrap.getBoundingClientRect();
        let visible = box.bottom > 0 && box.top < window.innerHeight;

        const build = () => {
            const w = wrap.clientWidth, h = wrap.clientHeight;
            if (w < 10 || h < 10) return;
            dpr = Math.min(2, window.devicePixelRatio || 1);
            for (const c of [canvas, layer]) {
                c.width = Math.round(w * dpr);
                c.height = Math.round(h * dpr);
            }
            L = layout(w, h, sources);
            passing = L.strands.flatMap((s, i) => (s.pass ? [i] : []));
            pulses = [];
            lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            paintStatic(lctx, L, col);
        };

        const draw = now => {
            if (!L) return;
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            const reveal = introAt === 0 ? 0 : easeInOut((now - introAt) / INTRO_MS);
            if (reveal < 1) {
                const edge = (L.w + 80) * reveal;
                ctx.save();
                ctx.beginPath();
                ctx.rect(0, 0, Math.max(0, edge) * dpr, canvas.height);
                ctx.clip();
                ctx.drawImage(layer, 0, 0);
                ctx.restore();
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                const soft = ctx.createLinearGradient(edge - 80, 0, edge, 0);
                soft.addColorStop(0, rgba(col.bg, 0));
                soft.addColorStop(1, rgba(col.bg, 1));
                ctx.fillStyle = soft;
                ctx.fillRect(edge - 80, 0, 80, L.h);
                return;
            }
            ctx.drawImage(layer, 0, 0);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.lineJoin = "round";
            ctx.lineCap = "round";

            if (hover && (hover.s !== null || hover.bundle !== null)) {
                const lit = hover.bundle !== null ? L.strands.filter(s => s.bundle === hover.bundle) : [L.strands[hover.s]];
                ctx.lineWidth = lit.length > 1 ? 1 : 1.5;
                for (const s of lit) {
                    const kept = L.bundles[s.bundle].kept;
                    trace(ctx, s, 0, Math.min(s.end, L.gate));
                    ctx.strokeStyle = rgba(col.ink, lit.length > 1 ? 0.45 : 0.9);
                    ctx.stroke();
                    trace(ctx, s, L.gate, s.end);
                    ctx.strokeStyle = kept ? rgba(col.accent, 0.95) : rgba(col.ink, lit.length > 1 ? 0.3 : 0.6);
                    ctx.stroke();
                }
            }

            const trail = Math.max(24, Math.min(56, L.w * 0.04));
            ctx.lineWidth = 1.8;
            for (const p of pulses) {
                const s = L.strands[p.s];
                const head = Math.min(p.x, s.end);
                if (head <= 0) continue;
                const tail = Math.max(0, head - trail);
                let c = col.ink, a = col.dark ? 0.85 : 0.7;
                if (head >= L.gate) {
                    if (s.pass) { c = col.accent; a = 1; }
                    else a *= Math.max(0, 1 - (head - L.gate) / (s.end - L.gate));
                }
                if (a <= 0.01) continue;
                const g = ctx.createLinearGradient(tail, 0, head, 0);
                g.addColorStop(0, rgba(c, 0));
                g.addColorStop(1, rgba(c, a));
                trace(ctx, s, tail, head);
                ctx.strokeStyle = g;
                ctx.stroke();
            }

            const f = (now - flashAt) / FLASH_MS;
            if (f >= 0 && f < 1) paintPaper(ctx, L, col, 1 - f);
        };

        const tick = now => {
            frame = 0;
            if (disposed || !L) return;
            const dt = Math.min(0.05, last ? (now - last) / 1000 : 0);
            last = now;
            if (!introAt) introAt = now;
            if (now - introAt < INTRO_MS * 0.8) { draw(now); schedule(); return; }
            spawnDebt += dt * (L.w >= 900 ? 7 : 4.5);
            while (spawnDebt >= 1 && pulses.length < 80) {
                spawnDebt -= 1;
                const s = passing.length > 0 && Math.random() < 0.11 ? passing[Math.floor(Math.random() * passing.length)] : Math.floor(Math.random() * L.strands.length);
                pulses.push({ s, x: -Math.random() * 30, v: L.w * (0.12 + Math.random() * 0.06) });
            }
            const kept = [];
            for (const p of pulses) {
                p.x += p.v * dt;
                const s = L.strands[p.s];
                if (p.x < s.end) kept.push(p);
                else if (s.pass) { flashAt = now; onArrive(); }
            }
            pulses = kept;
            draw(now);
            schedule();
        };
        const schedule = () => {
            if (!frame && !still && visible && !document.hidden && !disposed) frame = requestAnimationFrame(tick);
        };
        const redraw = () => { if (still || !frame) draw(performance.now()); };

        const place = (x, y, title, note) => {
            label.children[0].textContent = title;
            label.children[1].textContent = note || "";
            label.hidden = false;
            const w = label.offsetWidth;
            const left = Math.min(Math.max(8, x + 14), wrap.clientWidth - w - 8);
            const top = Math.max(8, y + 16);
            label.style.transform = `translate(${left}px, ${top}px)`;
        };

        const onPoint = pt => {
            if (!pt || !L) { hover = null; label.hidden = true; redraw(); return; }
            const { x, y } = pt;
            const p = L.paper;
            if (x >= p.x - 8 && x <= p.x + p.w + 8 && y >= p.y - 8 && y <= p.y + p.h + 8) {
                hover = { s: null, bundle: null, paper: true };
                place(x, y, "最新精选", "通过闸门的内容");
                redraw();
                return;
            }
            const c = Math.round(x / STEP);
            let best = -1, dist = 7;
            L.strands.forEach((s, i) => {
                if (x > s.end + 2) return;
                const d = Math.abs(s.ys[Math.min(c, s.ys.length - 1)] - y);
                if (d < dist) { dist = d; best = i; }
            });
            if (best < 0) { hover = null; label.hidden = true; redraw(); return; }
            const s = L.strands[best];
            const b = L.bundles[s.bundle];
            if (x < L.x2) {
                hover = { s: best, bundle: null, paper: false };
                place(x, y, s.source ? s.source.name : "一个信源", kindName(s.source?.kind));
            } else {
                hover = { s: null, bundle: s.bundle, paper: false };
                if (x < L.gate) place(x, y, "同一件事", `${b.n} 个来源的报道合成一条`);
                else if (b.kept) place(x, y, "进了精选", "有信息量，分数也够");
                else place(x, y, "没进精选", "信息不够、重复或只是营销");
            }
            redraw();
        };

        const resize = new ResizeObserver(() => { build(); redraw(); });
        const seen = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; last = 0; schedule(); });
        const onVisibility = () => { last = 0; schedule(); };
        wrap.addEventListener("pointermove", e => {
            const r = wrap.getBoundingClientRect();
            onPoint({ x: e.clientX - r.left, y: e.clientY - r.top });
        });
        wrap.addEventListener("pointerleave", () => onPoint(null));
        document.addEventListener("visibilitychange", onVisibility);
        build();
        draw(performance.now());
        schedule();
        resize.observe(wrap);
        seen.observe(wrap);
        return {
            stop() {
                disposed = true;
                if (frame) cancelAnimationFrame(frame);
                resize.disconnect();
                seen.disconnect();
                document.removeEventListener("visibilitychange", onVisibility);
            },
        };
    }

    window.SignalRiver = { init };
})();
