// 略図(SVG)と、表を付けた HTML を書き出す。
const { chainOf, nextSignals, maxAspect, readHeadings, buildTopology } = require("./topology");
const { assignColumns, assignLanes, routeTo } = require("./layout");
const { comparator } = require("./geometry");
const { readAdjustments } = require("./adjust");

const PLAIN = 100;      // 分岐のない軌道回路の最小の幅
const POINT = 55;       // 軌道回路の端から転てつ器まで
const POINT_STEP = 50;  // 続く転てつ器どうしの間
const OVERLAP = 160;    // 段を折り返すとき、前後の段に重ねて描く幅
const EDGE = 24;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const textWidth = (s, size = 11) => [...String(s)].reduce((w, c) => w + (c.charCodeAt(0) < 256 ? 0.62 : 1), 0) * size;

const depthOf = (tree) => (!tree || tree.leaf ? 0 : tree.unknown ? 1 : 1 + Math.max(depthOf(tree.normal), depthOf(tree.reverse)));
const extent = (n, side) => {
    const d = Math.max(0, ...n.turnouts[side].map(depthOf));
    return d ? POINT + POINT_STEP * (d - 1) : 0;
};

function drawItems(signals, topology, options) {
    const { nodes } = topology;
    const { tracks, adjust } = options;
    const crossing = (n) => n.groups.length > 1;
    const label = (id) => (tracks?.has(id) ? `${id} ${Math.round(tracks.get(id).length)}m` : id);
    const widthOf = (id) => {
        const n = nodes.get(id);
        const room = textWidth(label(id)) + 24;
        return Math.max(PLAIN, adjust.widthOf(id), room + extent(n, "left") + extent(n, "right"), crossing(n) ? room * 2 + 20 : 0);
    };
    const span = assignColumns(nodes, widthOf);
    const { laneOf, laneCount, main, lineOf } = assignLanes(topology, span, signals, chainOf, {
        above: adjust.above, compare: tracks ? comparator(tracks, nodes) : null,
    });

    // 信号機は、start の終わり(自動の信号機は、受け持つ最初の軌道回路の手前)に立てる
    const stands = [];
    const stacks = new Map();
    for (const [name, def] of Object.entries(signals)) {
        const first = chainOf(def)[0];
        if (!first) continue;
        const right = def.direction === "right";
        const { from, to } = span.get(first);
        const x = def.auto ? (right ? from : to) : right ? to : from;
        const key = `${laneOf(first)} ${def.direction} ${x}`;
        const order = stacks.get(key) || 0;
        stacks.set(key, order + 1);
        stands.push({ name, def, x, right, order, track: first, lane: laneOf(first) });
    }
    const rows = (lane, right) => Math.max(0, ...stands.filter((s) => s.lane === lane && s.right === right).map((s) => s.order + 1));
    const laneY = [];
    for (let l = 0; l < laneCount; l++) {
        const above = 30 + rows(l, true) * 15;
        laneY.push(l === 0 ? above : laneY[l - 1] + Math.max(80, 30 + rows(l - 1, false) * 15 + above));
    }
    const y = (id) => laneY[laneOf(id)] + adjust.lineShift(lineOf(id));

    const items = [];
    const put = (x0, x1, svg, layer = 0) => items.push({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), svg, layer });
    const line = (x0, y0, x1, y1, cls, layer) => put(x0, x1, `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" class="${cls}"/>`, layer);
    const text = (x, ty, s, cls, anchor = "middle") => {
        const w = textWidth(s);
        const left = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x;
        put(left, left + w, `<text x="${x}" y="${ty}" class="${cls}" text-anchor="${anchor}">${esc(s)}</text>`, 3);
    };

    const pointX = (id, side, depth) => {
        const at = extent(nodes.get(id), side) - depth * POINT_STEP;
        return side === "left" ? span.get(id).from + at : span.get(id).to - at;
    };
    /** 軌道回路 id が side 側で、段の上を通ってつながる相手 */
    const inLine = (id, side) => nodes.get(id).groups[main.get(id)][side].find((nb) => laneOf(nb) === laneOf(id));
    /** nb へ向かう線が、id の段から離れる位置と、そこまでに通る転てつ器 */
    const leave = (id, side, nb) => {
        const path = routeTo(nodes.get(id), side, nb);
        if (path.length === 0) return { x: side === "left" ? span.get(id).from : span.get(id).to, reverse: false };
        const own = inLine(id, side);
        const ownPath = own ? routeTo(nodes.get(id), side, own) : [];
        const split = own ? path.findIndex((p, i) => ownPath[i]?.t !== p.t || p.sw === null) : path.length - 1;
        const p = path[Math.max(0, split)];
        return { x: pointX(id, side, p.depth), reverse: path.some((q) => q.t === "reverse") };
    };

    const boundary = (x, ty) => line(x, ty - 6, x, ty + 6, "cut", 1);
    const slant = (a, b, reverse) => line(a.x, a.y, b.x, b.y, `rail${reverse ? " reverse" : ""}`, 0);
    const yOn = (a, b, x) => a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x || 1);

    nodes.forEach((n, id) => {
        const { from, to } = span.get(id);
        const ty = y(id);
        const ends = {};
        for (const side of ["left", "right"]) {
            const edge = side === "left" ? from : to;
            const own = inLine(id, side);
            const group = n.groups[main.get(id)][side];
            ends[side] = edge;
            if (group.length === 0) {
                put(edge - 5, edge + 5, `<circle cx="${edge}" cy="${ty}" r="4" class="end"/>`, 2);
            } else if (own === undefined) {
                const xs = group.map((nb) => leave(id, side, nb).x);
                ends[side] = side === "left" ? Math.min(...xs) : Math.max(...xs);
            } else {
                if (side === "right") boundary(edge, ty);
                const at = leave(id, side, own);
                if (at.reverse) {
                    ends[side] = at.x;
                    line(edge, ty, at.x, ty, "rail reverse", 0);
                }
            }
            for (const tree of n.turnouts[side]) labelPoints(id, side, tree, 0);
        }
        line(ends.left, ty, ends.right, ty, "rail", 0);

        // 転換できない交差は、相手側の線を1本に通して描く
        n.groups.forEach((g, i) => {
            if (i === main.get(id)) return;
            for (const l of g.left) for (const r of g.right) {
                const [p, q] = [leave(l, "right", id), leave(r, "left", id)];
                const [a, b] = [{ x: p.x, y: y(l) }, { x: q.x, y: y(r) }];
                slant(a, b, p.reverse || q.reverse);
                for (const x of [from, to]) if (x > a.x && x <= b.x) boundary(x, yOn(a, b, x));
            }
        });

        const move = adjust.shift("track_label", id);
        const center = move.dx + (crossing(n)
            ? to - textWidth(label(id)) / 2 - 12
            : (from + extent(n, "left") + to - extent(n, "right")) / 2);
        const labelY = ty + move.dy;
        const w = textWidth(label(id)) + 6;
        put(center - w / 2, center + w / 2, `<rect x="${center - w / 2}" y="${labelY - 8}" width="${w}" height="16" class="plate"/>`, 2);
        text(center, labelY + 4, label(id), "track");
    });

    function labelPoints(id, side, tree, depth) {
        if (!tree || tree.leaf) return;
        const x = pointX(id, side, depth);
        const leaves = (t) => (!t ? [] : t.leaf ? [t.leaf] : t.unknown || [...leaves(t.normal), ...leaves(t.reverse)]);
        // 分かれる線と反対の側に名前を書く
        const up = leaves(tree).some((nb) => laneOf(nb) < laneOf(id));
        put(x - 3, x + 3, `<circle cx="${x}" cy="${y(id)}" r="3" class="${tree.unknown ? "unknown" : "point"}"/>`, 2);
        const move = tree.unknown ? { dx: 0, dy: 0 } : adjust.shift("switch_label", tree.sw, id);
        text(x + move.dx, y(id) + move.dy + (up ? 17 : -10), tree.unknown ? "転てつ器不明" : tree.sw, tree.unknown ? "missing" : "switch");
        if (tree.unknown) return;
        labelPoints(id, side, tree.normal, depth + 1);
        labelPoints(id, side, tree.reverse, depth + 1);
    }

    const isMain = (l, r) => {
        const group = (id, side, nb) => nodes.get(id).groups[main.get(id)][side].includes(nb);
        return group(l, "right", r) && group(r, "left", l);
    };
    for (const e of topology.edges) {
        if (laneOf(e.left) === laneOf(e.right) || !isMain(e.left, e.right)) continue;
        const [p, q] = [leave(e.left, "right", e.right), leave(e.right, "left", e.left)];
        const [a, b] = [{ x: p.x, y: y(e.left) }, { x: q.x, y: y(e.right) }];
        slant(a, b, p.reverse || q.reverse);
        const x = Math.min(Math.max(span.get(e.left).to, a.x), b.x);
        boundary(x, yOn(a, b, x));
    }

    for (const s of stands) {
        const sign = s.right ? -1 : 1;
        const move = adjust.shift("signal", s.name);
        const cy = y(s.track) + sign * (27 + s.order * 15) + move.dy;
        const back = s.right ? -1 : 1; // 信号機は、境界の手前(列車が来る側)に描く
        const x = s.x + move.dx;
        const hx = x + back * 7;
        const mast = x + back * 15;
        const small = options.shuntMaxAspect !== null && maxAspect(s.def) !== null && maxAspect(s.def) <= options.shuntMaxAspect;
        const head = small
            ? `<path d="M ${mast} ${cy + 5} L ${mast} ${cy - 5} A 10 10 0 0 ${s.right ? 1 : 0} ${mast - back * 10} ${cy + 5} Z" class="head"/>`
            : `<circle cx="${hx}" cy="${cy}" r="4.5" class="head${s.def.auto ? " auto" : ""}"/>`;
        put(mast, x, `<line x1="${mast}" y1="${cy - 5}" x2="${mast}" y2="${cy + 5}" class="mast"/>${small ? "" : `<line x1="${mast}" y1="${cy}" x2="${hx + back * 4.5}" y2="${cy}" class="mast"/>`}${head}`, 2);
        text(mast + back * 4, cy + 4, s.name, "signal", s.right ? "end" : "start");
    }
    /** 左右の範囲に入る線の、上端と下端 */
    const verticalRange = (x0, x1) => {
        const lanes = [...span].filter(([, s]) => s.to >= x0 && s.from <= x1).map(([id]) => laneOf(id));
        const [first, last] = [Math.min(...lanes), Math.max(...lanes)];
        return { top: laneY[first] - 30 - rows(first, true) * 15 - adjust.reach.up, bottom: laneY[last] + 30 + rows(last, false) * 15 + adjust.reach.down };
    };
    return { items, stands, verticalRange, width: Math.max(...[...span.values()].map((s) => s.to)) };
}

function drawHeadings(stands, headings) {
    const groups = new Map();
    for (const s of stands) {
        const h = headings.get(s.name);
        if (!h) continue;
        const g = groups.get(h) || { x0: Infinity, x1: -Infinity };
        groups.set(h, { x0: Math.min(g.x0, s.x), x1: Math.max(g.x1, s.x) });
    }
    const ends = [];
    const list = [...groups].map(([name, g]) => {
        const half = Math.max(textWidth(name, 14) / 2 + 6, (g.x1 - g.x0) / 2);
        const mid = (g.x0 + g.x1) / 2;
        return { name, x0: mid - half, x1: mid + half };
    }).sort((a, b) => a.x0 - b.x0);
    for (const g of list) {
        let row = ends.findIndex((e) => e + 10 <= g.x0);
        if (row < 0) row = ends.length;
        ends[row] = g.x1;
        g.row = row;
    }
    return { list, height: ends.length * 24 };
}

/** 横に長い略図を、maxWidth ごとに折り返す。前後の段には、同じ場所を OVERLAP だけ重ねて描く */
function splitBands(width, items, maxWidth) {
    const blocked = items.filter((i) => i.svg.includes("reverse") || i.svg.includes('class="point"'));
    const bands = [];
    for (let from = 0; ; ) {
        if (width - from <= maxWidth) return [...bands, { from, to: width }];
        let to = from + maxWidth;
        const clear = (x) => !blocked.some((b) => b.x1 > x - OVERLAP && b.x0 < x);
        for (let x = to; x > from + maxWidth * 0.55; x -= 10) if (clear(x)) { to = x; break; }
        bands.push({ from, to });
        from = to - OVERLAP;
    }
}

const STYLE = `
text{font-family:"Yu Gothic UI","Hiragino Sans","Noto Sans JP",sans-serif;font-size:11px;fill:#222}
.rail{stroke:#111;stroke-width:3;stroke-linecap:round}.reverse{stroke:#8a8a8a;stroke-dasharray:5 5}
.cut{stroke:#111;stroke-width:1.5}.plate{fill:#fff}.track{fill:#555}
.switch{fill:#0b57a4;font-weight:bold}.point{fill:#0b57a4}.missing{fill:#c00;font-weight:bold}.unknown{fill:#c00}
.end{fill:#fff;stroke:#c00;stroke-width:1.5}
.head{fill:#fff;stroke:#111;stroke-width:1.5}.auto{fill:#b9d7b9}.mast{stroke:#111;stroke-width:1.5}
.area{font-size:14px;font-weight:bold}.span{stroke:#999;stroke-width:1}.repeat{fill:#000;fill-opacity:.06}
`;

function renderSvg(drawing, headings, maxWidth) {
    const top = drawHeadings(drawing.stands, headings);
    const bands = splitBands(drawing.width, drawing.items, maxWidth);
    let y = 0;
    const width = Math.max(...bands.map((b) => b.to - b.from)) + EDGE * 2;
    const layers = [...drawing.items].sort((a, b) => a.layer - b.layer);
    const body = bands.map((b, i) => {
        const [left, right] = [i === 0 ? b.from - EDGE : b.from, i === bands.length - 1 ? b.to + EDGE : b.to];
        const range = drawing.verticalRange(b.from, b.to);
        const bandHeight = top.height + range.bottom - range.top;
        const bandY = y;
        y += bandHeight + 30;
        const shade = (x) => `<rect x="${x}" y="0" width="${OVERLAP}" height="${bandHeight}" class="repeat"/>`;
        const heads = top.list.filter((h) => h.x1 > left && h.x0 < right).map((h) => {
            const [x0, x1] = [Math.max(h.x0, left + 4), Math.min(h.x1, right - 4)];
            if (x1 - x0 < textWidth(h.name, 14)) return "";
            const ty = h.row * 24 + 16;
            return `<text x="${(x0 + x1) / 2}" y="${ty}" class="area" text-anchor="middle">${esc(h.name)}</text><line x1="${x0}" y1="${ty + 5}" x2="${x1}" y2="${ty + 5}" class="span"/>`;
        });
        const inside = layers.filter((it) => it.x1 >= left && it.x0 <= right).map((it) => it.svg);
        return `<svg x="${left - b.from + EDGE}" y="${bandY}" width="${right - left}" height="${bandHeight}" viewBox="${left} 0 ${right - left} ${bandHeight}">` +
            `${heads.join("")}<g transform="translate(0 ${top.height - range.top})">${inside.join("\n")}</g>` +
            (i > 0 ? shade(b.from) : "") + (i < bands.length - 1 ? shade(b.to - OVERLAP) : "") + "</svg>";
    });
    const height = y;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><style>${STYLE}</style><rect width="100%" height="100%" fill="#fff"/>${body.join("\n")}</svg>`;
}

function routeTable(signals, headings) {
    const list = (a) => (a && a.length ? a.map(esc).join(" ") : "—");
    const timed = (a, sec) => (a && a.length ? `${list(a)}(${esc(sec)}秒)` : "—");
    const position = { normal: "定位", reverse: "反位" };
    let current = null;
    const rows = Object.entries(signals).map(([name, d]) => {
        const h = headings.get(name) || "";
        const head = h !== current ? `<tr><th colspan="10" class="group">${esc((current = h) || "見出しなし")}</th></tr>` : "";
        const cells = [
            `<b>${esc(name)}</b>`,
            d.opening_lever ? "開通てこ" : d.auto ? "自動" : "半自動",
            d.direction === "right" ? "→" : "←",
            d.start ? `${esc(d.start)} → ${esc(d.destination)}` : "—",
            (d.switches || []).map((s) => `${esc(s.sw)} ${position[s.t] || esc(s.t)}`).join("<br>") || "—",
            list(d.route_lock),
            timed(d.overrun_lock, d.overrun_lock_time) + (d.overrun_lock_fallback ? "<br>取れなければ警戒" : ""),
            list(d.signal_track),
            timed(d.approach_track, d.approach_lock_time),
            [list(nextSignals(name, d, signals)), ...(d.controlled_by || []).map((x) => `${esc(x)} から総括`), ...(d.extra_controls || []).map((x) => `${esc(x)} を総括`)].join("<br>"),
        ];
        return `${head}<tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
    });
    return `<table><thead><tr>${["信号機・てこ", "種別", "向き", "発点 → 着点", "転てつ器", "進路鎖錠", "過走余裕", "信号制御", "接近鎖錠", "次の信号機・総括"].map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("\n")}</tbody></table>`;
}

const km = (v) => (v === null ? "" : v.toFixed(1));

function trackTable(topology, tracks) {
    const rows = [...tracks].map(([id, t]) => `<tr><td><b>${esc(id)}</b>${topology.nodes.has(id) ? "" : "(図になし)"}</td><td class="num">${t.length.toFixed(1)}${t.branched ? " ※" : ""}</td><td>${t.sections.map((s) => `${esc(s.segment)} ${km(s.from)} 〜 ${km(s.to)}`).join("<br>")}</td></tr>`);
    return `<table><thead><tr><th>軌道回路</th><th>長さ[m]</th><th>セグメントとキロ程[m]</th></tr></thead><tbody>${rows.join("\n")}</tbody></table><p>※ 分岐を含むので、最も長い枝を通る長さです。</p>`;
}

function trackCsv(tracks) {
    const cell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const rows = [["軌道回路", "軌道回路の長さ_m", "分岐あり", "セグメント", "区間の始まり_m", "区間の終わり_m", "区間の長さ_m"]];
    tracks.forEach((t, id) => t.sections.forEach((s) =>
        rows.push([id, t.length.toFixed(3), t.branched ? "1" : "0", s.segment, s.from?.toFixed(3) ?? "", s.to?.toFixed(3) ?? "", s.length.toFixed(3)])));
    return "\ufeff" + rows.map((r) => r.map((v) => cell(String(v))).join(",")).join("\r\n") + "\r\n";
}

/**
 * @param {string} source signal.toml の中身
 * @param {object} signals それを読んだもの
 * @param {{ tracks?: Map, above?: string[][], adjust?: object[], shuntMaxAspect?: number|null, maxWidth?: number, title?: string }} options
 */
function generateDiagram(source, signals, options = {}) {
    const { tracks = null, above = [], adjust = [], shuntMaxAspect = null, maxWidth = 1500, title = "信号図面" } = options;
    const topology = buildTopology(signals);
    if (topology.nodes.size === 0) throw new Error("signal.toml に、図にできる信号機がありません");
    const adjustments = readAdjustments(adjust, above, topology, signals);
    topology.warnings.push(...adjustments.warnings);
    if (tracks) for (const id of topology.nodes.keys()) {
        if (!tracks.has(id)) topology.warnings.push(`${id} はプロジェクトにないので、長さが分かりません`);
    }
    const headings = readHeadings(source);
    const drawing = drawItems(signals, topology, { tracks, adjust: adjustments, shuntMaxAspect });
    const svg = renderSvg(drawing, headings, maxWidth);
    const missing = [
        ["線路の端(赤い丸)", "車止めか、図の外へ続くのかは書かれていません。"],
        ["ホームと番線", "書かれていないので、描いていません。"],
        tracks ? ["長さと上下の並び", "セグメントDBから求めました。図の横幅は、長さに比例しません。"]
            : ["長さと上下の並び", "書かれていません。横幅は長さを表さず、上下は、右向きの線を上にして線の交わりが少なくなるように選んだものです。"],
        ["信号機の位置", "発点の軌道回路の終わりに置きました。実際に立っている位置は書かれていません。"],
        ...(topology.unlocated.length ? [["図に置けない転てつ器", `${topology.unlocated.join("・")}(分岐のない場所で使われています。運転方向の切り替えなど)`]] : []),
    ];
    const signalType = shuntMaxAspect === null ? "" : `<li>扇形: 現示が ${shuntMaxAspect} までの信号機(入換信号機など)</li>`;
    const html = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
body{font-family:"Yu Gothic UI","Hiragino Sans","Noto Sans JP",sans-serif;margin:24px;color:#222;background:#fff}
h2{margin-top:32px}.scroll{overflow-x:auto}table{border-collapse:collapse;font-size:12px}
th,td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}thead th{background:#eee;position:sticky;top:0}
.group{background:#f6f6f6}.num{text-align:right}.private{border:2px solid #c00;padding:8px 12px;color:#900}
@media print{@page{size:A3 landscape}h2{break-before:page}.scroll svg{width:100%;height:auto}}
</style></head><body><h1>${esc(title)}</h1>
${tracks ? '<p class="private">公開していないセグメントDBから求めた長さとキロ程が入っています。公開の場に出さないでください。</p>' : ""}
<div class="scroll">${svg}</div>
<ul><li>黒い線: 定位で通る線、灰色の破線: 反位で通る線、青: 転てつ器</li><li>緑の丸: 自動の信号機、白い丸: 半自動の信号機</li>${signalType}<li>灰色の背景: 前後の段と重なる部分</li>${adjustments.count ? `<li>手で補正した所が ${adjustments.count} か所あります(diagram.toml)</li>` : ""}</ul>
<h2>確かめてほしいところ</h2>${topology.warnings.length ? `<ul>${topology.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : "<p>見つかりませんでした。</p>"}
<h3>signal.toml に書かれていないこと</h3><ul>${missing.map(([k, v]) => `<li><b>${esc(k)}</b>: ${esc(v)}</li>`).join("")}</ul>
<h2>進路表</h2><div>${routeTable(signals, headings)}</div>
${tracks ? `<h2>軌道回路の長さとキロ程</h2><div>${trackTable(topology, tracks)}</div>` : ""}
</body></html>
`;
    return { svg, html, csv: tracks ? trackCsv(tracks) : null, warnings: topology.warnings };
}

module.exports = { generateDiagram };
