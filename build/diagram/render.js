// 略図(SVG)と、表を付けた HTML を書き出す。
const { nextSignals, readHeadings, maxAspect, buildTopology } = require("./topology");
const { readAdjustments, readOverrides } = require("./adjust");
const { readStations, planSections, describeCuts, restrict } = require("./sections");
const { placeElements } = require("./place");
const { draw, textWidth, esc, STYLE, LEGEND, shuntLegend } = require("./symbols");

const OVERLAP = 160;    // 段を折り返すとき、前後の段に重ねて描く幅
const EDGE = 24;
const FRAME_STYLE = `
.area{font-size:14px;font-weight:bold}.span{stroke:#999;stroke-width:1}.repeat{fill:#000;fill-opacity:.06}
`;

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

/**
 * 横に長い略図を、maxWidth ごとに折り返す。前後の段には、同じ場所を OVERLAP だけ重ねて描く。
 * 転てつ器や駅の途中、文字や記号の途中を避けて、折り返す場所を選ぶ
 */
function splitBands(width, elements, parts, stations, maxWidth) {
    const inside = elements.flatMap((e) => {
        if (e.type === "point") return [{ x0: e.x - 3, x1: e.x + 3 }];
        return e.type === "rail" && e.reverse ? [{ x0: Math.min(...e.points.map((p) => p.x)), x1: Math.max(...e.points.map((p) => p.x)) }] : [];
    });
    const small = parts.filter((p) => p.layer >= 2);
    const cost = (to, limit) => {
        const from = to - OVERLAP;
        const touching = (list) => list.filter((b) => b.x1 > from && b.x0 < to).length;
        const cut = small.filter((p) => (p.from < from && p.to > from) || (p.from < to && p.to > to)).length;
        return touching(inside) * 1000 + touching(stations) * 100 + cut * 10 + ((limit - to) / maxWidth) * 10;
    };
    const bands = [];
    for (let from = 0; ; ) {
        if (width - from <= maxWidth) return [...bands, { from, to: width }];
        const limit = from + maxWidth;
        let best = { to: limit, cost: cost(limit, limit) };
        for (let to = limit - 2; to > from + maxWidth * 0.55; to -= 2) {
            const c = cost(to, limit);
            if (c < best.cost) best = { to, cost: c };
        }
        bands.push({ from, to: best.to });
        from = best.to - OVERLAP;
    }
}

function renderSvg(drawing, headings, maxWidth) {
    const top = drawHeadings(drawing.stands, headings);
    // from〜to は、記号と名前を合わせた範囲。片方だけが描かれないように、まとめて扱う
    const layers = drawing.elements.flatMap((e) => {
        const parts = draw(e);
        if (parts.length === 0) return [];
        const [from, to] = [Math.min(...parts.map((p) => p.x0)), Math.max(...parts.map((p) => p.x1))];
        return parts.map((p) => ({ ...p, from, to }));
    }).sort((a, b) => a.layer - b.layer);
    // てこのある見出しを、駅とみなす
    const stations = top.list.filter((h) => drawing.stands.some((s) => !s.def.auto && headings.get(s.name) === h.name));
    const bands = splitBands(drawing.width, drawing.elements, layers, stations, maxWidth);
    let y = 0;
    // 図の両端では、線路の外へはみ出す信号機の名前まで入れる
    const [first, last] = [Math.min(-EDGE, ...layers.map((it) => it.x0 - 8)), Math.max(drawing.width + EDGE, ...layers.map((it) => it.x1 + 8))];
    const frames = bands.map((b, i) => ({ ...b, left: i === 0 ? first : b.from, right: i === bands.length - 1 ? last : b.to }));
    const width = Math.ceil(Math.max(...frames.map((f) => f.right - f.left)));
    const body = frames.map((b, i) => {
        const { left, right } = b;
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
        // 端で切れる文字と記号は描かない。重ねて描く幅があるので、となりの段には全体が入る
        const whole = (it) => (i === 0 || it.from >= left) && (i === bands.length - 1 || it.to <= right);
        const inside = layers.filter((it) => it.x1 >= left && it.x0 <= right && (it.layer < 2 || whole(it))).map((it) => it.svg);
        return `<svg x="0" y="${bandY}" width="${right - left}" height="${bandHeight}" viewBox="${left} 0 ${right - left} ${bandHeight}">` +
            `${heads.join("")}<g transform="translate(0 ${top.height - range.top})">${inside.join("\n")}</g>` +
            (i > 0 ? shade(b.from) : "") + (i < bands.length - 1 ? shade(b.to - OVERLAP) : "") + "</svg>";
    });
    const height = y;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><style>${STYLE}${FRAME_STYLE}</style><rect width="100%" height="100%" fill="#fff"/>${body.join("\n")}</svg>`;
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

function railEndTable(railEnds) {
    const names = { same: "同じ位置", apart: "離れている", through: "決められない", unknown: "分からない" };
    const stops = { at: "終点と同じ位置", beyond: "終点の先" };
    const rows = railEnds.map((e) => `<tr><td><b>${esc(e.track)}</b></td><td>${names[e.state]}</td><td class="num">${e.state === "apart" ? e.distance.toFixed(1) : ""}</td><td>${stops[e.stop] || "なし"}</td></tr>`);
    return `<table><thead><tr><th>軌道回路の終点</th><th>線路の端との関係</th><th>離れている長さ[m]</th><th>車止めの指定</th></tr></thead><tbody>${rows.join("\n")}</tbody></table><p>車止めを diagram.toml に書くときの参考です。線路の端に車止めがあるとは限りません。</p>`;
}

function trackCsv(tracks) {
    const cell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const rows = [["軌道回路", "軌道回路の長さ_m", "分岐あり", "セグメント", "区間の始まり_m", "区間の終わり_m", "区間の長さ_m"]];
    tracks.forEach((t, id) => t.sections.forEach((s) =>
        rows.push([id, t.length.toFixed(3), t.branched ? "1" : "0", s.segment, s.from?.toFixed(3) ?? "", s.to?.toFixed(3) ?? "", s.length.toFixed(3)])));
    return "\ufeff" + rows.map((r) => r.map((v) => cell(String(v))).join(",")).join("\r\n") + "\r\n";
}

/** 転てつ器の名前。2か所以上を転換するものには、switch.lua に書いた順に A・B… を付ける */
function switchNames(switches, overrides, warnings) {
    return (sw, track) => {
        const given = overrides.letter(sw, track);
        if (given !== undefined) return sw + given;
        const { ends = [], tracks = [] } = switches.get(sw) || {};
        if (ends.length < 2) return sw;
        const i = ends.length === tracks.length ? tracks.indexOf(track) : -1;
        if (i < 0) warnings.push(`転てつ器 ${sw} の ${track} にある側が、A・B… のどれかを switch.lua から決められません。[[switch]] で指定できます`);
        return i < 0 ? sw : sw + String.fromCharCode(65 + i);
    };
}

/**
 * @param {string} source signal.toml の中身
 * @param {object} signals それを読んだもの
 * @param {{ tracks?: Map, switches?: Map, config?: object, station?: string, from?: string, to?: string, maxWidth?: number }} options
 *   findRailEnd は、rail_ends.js の railEndFinder で作る関数。tracks と一緒に渡す
 *   config は diagram.toml を読んだもの。station は構内の図を作る駅、from と to は図の両端の連動駅
 */
function generateDiagram(source, signals, options = {}) {
    const { tracks = null, findRailEnd = null, switches = new Map(), config = {}, station, from, to, maxWidth = Infinity } = options;
    const { title = "信号図面", above = [], adjust = [], shunt_max_aspect: shuntMaxAspect = null } = config;
    const topology = buildTopology(signals);
    if (topology.nodes.size === 0) throw new Error("signal.toml に、図にできる信号機がありません");
    const adjustments = readAdjustments(adjust, above, topology, signals);
    const overrides = readOverrides(config, topology, signals);
    const warnings = [...topology.warnings, ...adjustments.warnings, ...overrides.warnings];
    if (tracks) for (const id of topology.nodes.keys()) {
        if (!tracks.has(id)) warnings.push(`${id} はプロジェクトにないので、長さが分かりません`);
    }
    const headings = readHeadings(source);
    const switchName = switchNames(switches, overrides, warnings);
    const drawn = new Set();
    const railEnds = new Map();
    const isShunt = (def) => {
        const max = maxAspect(def);
        return shuntMaxAspect !== null && max !== null && max <= shuntMaxAspect;
    };
    const figures = planSections(topology, readStations(signals, headings), signals, isShunt, { station, from, to }).map((section) => {
        const drawing = placeElements(signals, restrict(topology, section.tracks), { tracks, findRailEnd, adjust: adjustments, overrides, switchName, isShunt, required: section.signals });
        warnings.push(...drawing.warnings);
        drawing.railEnds.forEach((e) => railEnds.set(e.track, e));
        section.tracks.forEach((id) => drawn.add(id));
        return { id: section.id, title: section.title, range: describeCuts(section), svg: renderSvg(drawing, headings, maxWidth), check: drawing.check };
    });
    const left = [...topology.nodes.keys()].filter((id) => !drawn.has(id));
    if (left.length && from === undefined && station === undefined) warnings.push(`どの図にも入らない軌道回路があります: ${left.join("・")}`);
    const found = [...new Set(warnings)];
    const noStop = [...railEnds.values()].filter((e) => !e.stop).map((e) => e.track);
    const missing = [
        ...(noStop.length ? [["車止め", `書かれていないので、軌道回路の終点までを描きました: ${noStop.join("・")}。車止めは diagram.toml の [[track_end]] で指定できます`]] : []),
        ["ホームと番線", "書かれていないので、描いていません。"],
        tracks ? ["長さ・上下の並び・転てつ器や交差の並び", "セグメントDBの線形に合わせました。合わせたのは順番で、図の横幅は長さに比例しません。"]
            : ["長さと上下の並び", "書かれていません。横幅は長さを表さず、上下は、右向きの線を上にして線の交わりが少なくなるように選んだものです。"],
        ["信号機の位置", "発点の軌道回路の終わりに置きました。実際に立っている位置は書かれていません。"],
        ...(topology.unlocated.length ? [["図に置けない転てつ器", `${topology.unlocated.join("・")}(分岐のない場所で使われています。運転方向の切り替えなど)`]] : []),
    ];
    const legend = [...LEGEND, ...(shuntMaxAspect === null ? [] : [shuntLegend(shuntMaxAspect)]), ...(Number.isFinite(maxWidth) ? ["灰色の背景: 前後の段と重なる部分"] : []),
        ...(adjustments.count + overrides.count ? [`手で指定した所が ${adjustments.count + overrides.count} か所あります(diagram.toml)`] : [])];
    const html = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
body{font-family:"Yu Gothic UI","Hiragino Sans","Noto Sans JP",sans-serif;margin:24px;color:#222;background:#fff}
h2{margin-top:32px}.scroll{overflow-x:auto}table{border-collapse:collapse;font-size:12px}
th,td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}thead th{background:#eee;position:sticky;top:0}
.range{font-size:12px;color:#555}.group{background:#f6f6f6}.num{text-align:right}.private{border:2px solid #c00;padding:8px 12px;color:#900}
@media print{@page{size:A3 landscape}h2{break-before:page}.scroll svg{width:100%;height:auto}}
</style></head><body><h1>${esc(title)}</h1>
${tracks ? '<p class="private">公開していないセグメントDBから求めた長さとキロ程が入っています。公開の場に出さないでください。</p>' : ""}
${figures.map((f) => `${f.title ? `<h2>${esc(f.title)}</h2>` : ""}<div class="scroll">${f.svg}</div>${f.range.length ? `<p class="range">図の範囲 — ${f.range.map(esc).join(" ／ ")}</p>` : ""}`).join("\n")}
<ul>${legend.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
<h2>確かめてほしいところ</h2>${found.length ? `<ul>${found.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : "<p>見つかりませんでした。</p>"}
<h3>signal.toml に書かれていないこと</h3><ul>${missing.map(([k, v]) => `<li><b>${esc(k)}</b>: ${esc(v)}</li>`).join("")}</ul>
<h2>進路表</h2><div>${routeTable(signals, headings)}</div>
${tracks ? `<h2>軌道回路の長さとキロ程</h2><div>${trackTable(topology, tracks)}</div><h2>軌道回路の終点と線路の端</h2><div>${railEndTable([...railEnds.values()])}</div>` : ""}
</body></html>
`;
    return { figures, railEnds: [...railEnds.values()], html, csv: tracks ? trackCsv(tracks) : null, warnings: found };
}

module.exports = { generateDiagram };
