// 配線図(SVG)と、連動表を付けた HTML を書き出す。
const { readHeadings, buildTopology, chainOf } = require("./topology");
const { readAdjustments, readOverrides } = require("./adjust");
const { readStations, planSections, describeCuts, restrict, leftToRight } = require("./sections");
const { readEquipment } = require("./equipment");
const { kindOf, readAspectNames, aspectNamer, buildHeads } = require("./signals");
const { makeNames, towards } = require("./names");
const { signalMileage } = require("./mileage");
const { clearanceMarks } = require("./clearance");
const { placeElements } = require("./place");
const { interlockingRows, renderTable, TABLE_STYLE } = require("./interlocking");
const { draw, esc, textWidth, LEVER, STYLE, FONT } = require("./symbols");

const OVERLAP = 160;    // 段を折り返すとき、前後の段に重ねて描く幅
const EDGE = 16;
const STRIP_WIDTH = 2700; // 線路一覧略図を折り返す幅

/** 同じ見出し(駅)の信号機が立つ、左右の範囲 */
function stationSpans(stands, headings) {
    const spans = new Map();
    for (const s of stands.filter((x) => !x.def.auto && headings.has(x.name))) {
        const g = spans.get(headings.get(s.name)) || { x0: Infinity, x1: -Infinity };
        spans.set(headings.get(s.name), { x0: Math.min(g.x0, s.x), x1: Math.max(g.x1, s.x) });
    }
    return [...spans.values()];
}

/**
 * 横に長い略図を、maxWidth ごとに折り返す。前後の段には、同じ場所を OVERLAP だけ重ねて描く。
 * 転てつ器や駅の途中、文字や記号の途中を避けて、折り返す場所を選ぶ
 */
function splitBands(from0, width, elements, parts, stations, maxWidth) {
    const inside = elements.flatMap((e) => {
        if (e.type === "point") return [{ x0: e.x - 3, x1: e.x + 3 }];
        const slanted = e.type === "rail" && e.points.some((p) => p.y !== e.points[0].y);
        return slanted ? [{ x0: Math.min(...e.points.map((p) => p.x)), x1: Math.max(...e.points.map((p) => p.x)) }] : [];
    });
    const small = parts.filter((p) => p.layer >= 2);
    const cost = (to, limit) => {
        const from = to - OVERLAP;
        const touching = (list) => list.filter((b) => b.x1 > from && b.x0 < to).length;
        const cut = small.filter((p) => (p.from < from && p.to > from) || (p.from < to && p.to > to)).length;
        return touching(inside) * 1000 + touching(stations) * 100 + cut * 10 + ((limit - to) / maxWidth) * 10;
    };
    const bands = [];
    for (let from = from0; ; ) {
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

/** 描く部品にする。from〜to は、記号と名前を合わせた範囲。片方だけが描かれないように、まとめて扱う */
const partsOf = (elements) => elements.flatMap((e) => {
    const parts = draw(e);
    const [from, to] = [Math.min(...parts.map((p) => p.x0)), Math.max(...parts.map((p) => p.x1))];
    return parts.map((p) => ({ ...p, from, to }));
});
const bounds = (parts) => ({
    x0: Math.min(...parts.map((p) => p.x0)), x1: Math.max(...parts.map((p) => p.x1)),
    y0: Math.min(...parts.map((p) => p.y0)), y1: Math.max(...parts.map((p) => p.y1)),
});

/** 方向てこと、隣の駅の方面。図のいちばん外側に置く */
function outerElements(drawing, levers, directions) {
    const frame = bounds(partsOf(drawing.elements));
    const elements = [];
    const rows = { left: 0, right: 0, middle: 0 };
    for (const v of levers) {
        const x = v.side === "left" ? frame.x0 : v.side === "right" ? frame.x1 - LEVER.width : v.center - LEVER.width / 2;
        elements.push({ type: "lever", x, y: frame.y0 - 14 - LEVER.below - rows[v.side]++ * (LEVER.above + LEVER.below + 10), direction: v.direction, name: v.name, opposite: v.opposite });
    }
    for (const side of ["left", "right"]) {
        const ys = drawing.heights(side);
        if (!directions[side].length || !ys.length) continue;
        elements.push({ type: "toward", x: side === "left" ? frame.x0 - 14 : frame.x1 + 22, y: (Math.min(...ys) + Math.max(...ys)) / 2, name: `${directions[side].join("・")}方` });
    }
    return elements;
}

function renderSvg(drawing, outer, headings, maxWidth) {
    const elements = [...drawing.elements, ...outer];
    const layers = partsOf(elements).sort((a, b) => a.layer - b.layer);
    const all = bounds(layers);
    const [first, last] = [Math.floor(all.x0 - EDGE), Math.ceil(all.x1 + EDGE)];
    const bands = splitBands(first, last, elements, layers, stationSpans(drawing.stands, headings), maxWidth);
    const width = Math.ceil(Math.max(...bands.map((b) => b.to - b.from)));
    let y = 0;
    const body = bands.map((b, i) => {
        // 端で切れる文字と記号は描かない。重ねて描く幅があるので、となりの段には全体が入る
        const whole = (it) => (i === 0 || it.from >= b.from) && (i === bands.length - 1 || it.to <= b.to);
        const inside = layers.filter((it) => it.x1 >= b.from && it.x0 <= b.to && (it.layer < 2 || whole(it)));
        const { y0, y1 } = bounds(inside);
        const [top, height, bandY, w] = [Math.floor(y0 - EDGE), Math.ceil(y1 - y0 + 2 * EDGE), y, b.to - b.from];
        y += height + 20;
        const shade = (x) => `<rect x="${x}" y="${top}" width="${OVERLAP}" height="${height}" class="repeat"/>`;
        return `<svg x="0" y="${bandY}" width="${w}" height="${height}" viewBox="${b.from} ${top} ${w} ${height}">${inside.map((it) => it.svg).join("\n")}` +
            (i > 0 ? shade(b.from) : "") + (i < bands.length - 1 ? shade(b.to - OVERLAP) : "") + "</svg>";
    });
    const height = y - 20;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><style>${STYLE}.repeat{fill:#000;fill-opacity:.06}</style><rect width="100%" height="100%" fill="#fff"/>${body.join("\n")}</svg>`;
    return { svg, width, height };
}

const km = (v) => (v === null ? "" : v.toFixed(1));

function trackTable(topology, tracks) {
    const rows = [...tracks].map(([id, t]) => `<tr><td><b>${esc(id)}</b>${topology.nodes.has(id) ? "" : "(図になし)"}</td><td class="num">${t.length.toFixed(1)}${t.branched ? " ※" : ""}</td><td>${t.sections.map((s) => `${esc(s.segment)} ${km(s.from)} 〜 ${km(s.to)}`).join("<br>")}</td></tr>`);
    return `<table class="data"><thead><tr><th>軌道回路</th><th>長さ[m]</th><th>セグメントとキロ程[m]</th></tr></thead><tbody>${rows.join("\n")}</tbody></table><p>※ 分岐を含むので、最も長い枝を通る長さです。</p>`;
}

function railEndTable(railEnds) {
    const names = { same: "同じ位置", apart: "離れている", through: "決められない", unknown: "分からない" };
    const stops = { at: "終点と同じ位置", beyond: "終点の先" };
    const rows = railEnds.map((e) => `<tr><td><b>${esc(e.track)}</b></td><td>${names[e.state]}</td><td class="num">${e.state === "apart" ? e.distance.toFixed(1) : ""}</td><td>${stops[e.stop] || "なし"}</td></tr>`);
    return `<table class="data"><thead><tr><th>軌道回路の終点</th><th>線路の端との関係</th><th>離れている長さ[m]</th><th>車止めの指定</th></tr></thead><tbody>${rows.join("\n")}</tbody></table><p>車止めを diagram.toml に書くときの参考です。線路の端に車止めがあるとは限りません。</p>`;
}

/** 標識から、それぞれの線の前後にある境界までの長さ */
function clearanceTable(marks, distance) {
    const border = (b, s) => (b ? `${esc(b.pair.join(" / "))} まで ${Math.abs(b.s - s).toFixed(2)}` : "なし");
    const rows = marks.flatMap((m) => m.legs.map((leg, i) => {
        const head = i === 0 ? `<td rowspan="2"><b>${esc(m.label)}</b>${m.parallel ? "<br>平行が終わる点" : ""}</td>` : "";
        const [inner, outer] = [leg.borders.filter((b) => b.s < leg.s).pop(), leg.borders.find((b) => b.s >= leg.s)];
        return `<tr>${head}<td>${esc(leg.ids[1] ?? leg.ids[0])} の方</td><td class="num">${leg.s.toFixed(2)}</td><td>${border(inner, leg.s)}</td><td>${border(outer, leg.s)}</td></tr>`;
    }));
    return `<table class="data"><thead><tr><th>合流箇所</th><th>分かれた線</th><th>合流箇所から標識まで[m]</th><th>標識の内側(合流箇所の側)の境界[m]</th><th>標識の外側の境界[m]</th></tr></thead><tbody>${rows.join("\n")}</tbody></table><p>標識は、線路の中心の間隔が ${esc(distance)} m になる点に置きました。それより狭い間隔で平行に進む所では、平行が終わる点に置きます。</p>`;
}

function trackCsv(tracks) {
    const cell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const rows = [["軌道回路", "軌道回路の長さ_m", "分岐あり", "セグメント", "区間の始まり_m", "区間の終わり_m", "区間の長さ_m"]];
    tracks.forEach((t, id) => t.sections.forEach((s) =>
        rows.push([id, t.length.toFixed(3), t.branched ? "1" : "0", s.segment, s.from?.toFixed(3) ?? "", s.to?.toFixed(3) ?? "", s.length.toFixed(3)])));
    return "\ufeff" + rows.map((r) => r.map((v) => cell(String(v))).join(",")).join("\r\n") + "\r\n";
}

/** 転てつ器の名前に付ける文字。2か所以上を転換するものには、switch.lua に書いた順に A・B… を付ける */
function switchLetters(points, overrides, warnings) {
    return (sw, track) => {
        const given = overrides.letter(sw, track);
        if (given !== undefined) return given;
        const { ends = [], tracks = [] } = points.get(sw) || {};
        if (ends.length < 2) return "";
        const i = ends.length === tracks.length ? tracks.indexOf(track) : -1;
        if (i < 0) warnings.push(`転てつ器 ${sw} の ${track} にある側が、A・B… のどれかを switch.lua から決められません。[[switch]] で指定できます`);
        return i < 0 ? "" : String.fromCharCode(65 + i);
    };
}

/** 開通てこを描く着発線。同じ過走余裕を取る進路の着点か、過走余裕の区間の手前の軌道回路とする */
function openingTracks(signals, topology) {
    return (name) => {
        const def = signals[name];
        const first = def.overrun_lock?.[0];
        const same = Object.values(signals).find((d) => !d.opening_lever && d.direction === def.direction && d.overrun_lock?.includes(first));
        if (same) return same.destination;
        const behind = topology.nodes.get(first)?.[def.direction === "right" ? "left" : "right"];
        return behind?.size === 1 ? [...behind][0] : null;
    };
}

/** 連動駅間の図に書く駅名。信号機のある駅と、diagram.toml の [[station]] の駅 */
function stationLabels(topology, names, stations, given) {
    const label = (name, code) => `${name}駅${code ? `（${code}）` : ""}`;
    const codes = [...stations.keys()].filter((code) => !given.some((g) => g.code === code));
    const list = [...stations].filter(([code]) => codes.includes(code))
        .map(([code, { name }]) => ({ name: label(name, code), tracks: [...topology.nodes.keys()].filter((id) => names.stationOf(id) === code) }));
    return [...list.map((e, i) => ({ ...e, code: codes[i] })), ...given.map((g) => ({ name: label(g.name, g.code), tracks: [g.track], platform: g.track, code: g.code ?? null }))];
}

/** 線路一覧略図の駅の見出しに書く、キロ程と信号機の一覧 */
function stationFacts(entry, code, { topology, signals, names, tracks, down }) {
    const values = (entry.platform ? [entry.platform] : entry.tracks)
        .flatMap((id) => (tracks.get(id)?.sections ?? []).flatMap((s) => [s.from, s.to])).filter((v) => v !== null);
    const km = values.length ? ((Math.min(...values) + Math.max(...values)) / 2000).toFixed(3) : "";
    const list = code === null ? [] : Object.entries(signals)
        .filter(([name, def]) => !def.auto && !def.opening_lever && names.stationOf(name) === code && chainOf(def).length)
        .map(([name, def]) => {
            const kind = kindOf("", def);
            const role = { shunt: "入換", call_on: "誘導", shunt_call_on: "入換用誘導" }[kind] ?? (names.between(chainOf(def)[0]) ? "場内" : "出発");
            return [name.startsWith(code) ? name.slice(code.length) : name, `${def.direction === down ? "下り" : "上り"}${role}信号機`];
        })
        .sort((a, b) => parseInt(a[0], 10) - parseInt(b[0], 10) || a[0].localeCompare(b[0]));
    return { km, list };
}

/** 図に描く方向てこ。駅の図では自駅のてこ、連動駅間の図では左の駅のてこを描く */
function leversFor(section, order, switches, names, view, drawing) {
    const placed = (section.station ? [section.station] : order.filter((c) => section.ends.includes(c)).slice(0, 1)).flatMap((code) => {
        const own = switches.levers.filter((l) => names.stationOf(l.name) === code);
        // 同じ番号の L と R を兼ねるてこは、左へ向く側だけを描く
        return own.filter((l) => !(/R$/.test(l.name) && own.some((m) => m.name === l.name.replace(/R$/, "L")))).map((lever) => ({ lever, code }));
    });
    return placed.flatMap(({ lever, code }) => {
        const opposite = switches.levers.find((l) => l.own === lever.opposite);
        const other = opposite && names.stationOf(opposite.name);
        const side = other && names.isLeft(other, code) ? "left" : "right";
        const base = { direction: /L$/.test(lever.name) ? "left" : /R$/.test(lever.name) ? "right" : side, name: view.short(lever.name), opposite: opposite ? view.short(opposite.name) : null };
        if (section.station) return [{ ...base, side }];
        if (!section.ends.includes(other)) return [];
        const spans = (switches.directions.get(lever.own) || []).map(drawing.spanOf).filter(Boolean);
        if (!spans.length) return [];
        return [{ ...base, side: "middle", center: (Math.min(...spans.map((s) => s.from)) + Math.max(...spans.map((s) => s.to))) / 2 }];
    });
}

const NO_FACTS = { aspects: null, switches: { points: new Map(), directions: new Map(), levers: [] } };

const PAGE_STYLE = `
body{font-family:${FONT};margin:24px;color:#111;background:#fff}
h1,h2,h3{font-weight:normal}h2{margin-top:32px}.scroll{overflow-x:auto}.data{border-collapse:collapse;font-size:12px}
.data th,.data td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}.data thead th{background:#eee}
.range{font-size:12px;color:#555}.num{text-align:right}${TABLE_STYLE}
@page{size:A3 landscape;margin:10mm}
@media print{.strip .scroll svg{max-height:262mm}body{margin:0}.sheet{break-after:page}.sheet:last-child{break-after:auto}.scroll{overflow:visible}.scroll svg{display:block;max-width:100%;height:auto;margin:0 auto}h1,.sheet h2{margin:0 0 6px}.range{display:none}}
`;
const page = (title, body) => `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${PAGE_STYLE}</style></head><body>${body}</body></html>
`;

/**
 * @param {string} source signal.toml の中身
 * @param {object} signals それを読んだもの
 * @param {{ tracks?: Map, facts?: object, config?: object, station?: string, from?: string, to?: string, maxWidth?: number, kilometers?: boolean }} options
 *   findRailEnd は、rail_ends.js の railEndFinder で作る関数。tracks と一緒に渡す
 *   facts は lua_facts.js の readLuaFacts の結果。config は diagram.toml を読んだもの。
 *   station は構内の図を作る駅、from と to は図の両端の連動駅。kilometers が false なら、図にキロ程を書かない
 */
function generateDiagram(source, signals, options = {}) {
    const { tracks = null, findRailEnd = null, facts = NO_FACTS, config = {}, station, from, to, maxWidth = Infinity, kilometers = true } = options;
    const { title = "信号図面", above = [], adjust = [], clearance_distance: clearanceDistance = 4, merge_shunts: mergeShunts = false } = config;
    if (typeof mergeShunts !== "boolean") throw new Error("merge_shunts は true か false で書いてください");
    if (!(Number.isFinite(clearanceDistance) && clearanceDistance > 0)) throw new Error("clearance_distance は 0 より大きい数で書いてください");
    const topology = buildTopology(signals);
    if (topology.nodes.size === 0) throw new Error("signal.toml に、図にできる信号機がありません");
    const adjustments = readAdjustments(adjust, above, topology, signals);
    const overrides = readOverrides(config, topology, signals);
    const equipment = readEquipment(config, topology, signals);
    const aspectsOf = aspectNamer(facts.aspects, readAspectNames(config.aspect));
    const { heads, warnings: headWarnings } = buildHeads(signals, aspectsOf, equipment.signs, mergeShunts);
    const mileage = tracks && kilometers ? signalMileage(topology, tracks, signals, equipment.masts) : null;
    const clearance = tracks ? clearanceMarks(topology, tracks, signals, clearanceDistance) : { marks: [], warnings: [] };
    const warnings = [...topology.warnings, ...clearance.warnings, ...adjustments.warnings, ...overrides.warnings, ...equipment.warnings, ...headWarnings, ...(mileage?.warnings || [])];
    if (tracks) for (const id of topology.nodes.keys()) {
        if (!tracks.has(id)) warnings.push(`${id} はプロジェクトにないので、長さが分かりません`);
    }
    const headings = readHeadings(source);
    const stations = readStations(signals, headings);
    const order = leftToRight(topology.nodes, (id) => makeNames(stations, []).stationOf(id));
    const names = makeNames(stations, order, config.down);
    const openingTrack = openingTracks(signals, topology);
    const drawn = new Set();
    const railEnds = new Map();
    const isShunt = (def) => kindOf("", def) !== "main";
    const sections = planSections(topology, stations, signals, isShunt, { station, from, to });
    // 長さとキロ程が分かれば、全線を1本の帯にした線路一覧略図も作る
    if (tracks && station === undefined && from === undefined && sections[0].id !== null) {
        sections.push({ ends: order, stubs: new Set(), id: "line", title: "線路一覧略図", tracks: new Set(topology.nodes.keys()), signals: new Set(), cuts: [], strip: true });
    }
    const figures = sections.map((section) => {
        const view = { ...names.view(section.station ?? null), openingTrack };
        const lettered = switchLetters(facts.switches.points, overrides, warnings);
        const drawing = placeElements(signals, restrict(topology, section.tracks, section.stubs), {
            tracks, findRailEnd, adjust: adjustments, overrides, isShunt, required: section.signals, heads, view, equipment, marks: clearance.marks,
            switchName: (sw, track) => view.short(sw) + lettered(sw, track), mileageOf: mileage?.of,
            stationLabels: section.station ? [] : stationLabels(topology, names, stations, equipment.stations)
                .map((e) => (section.strip ? { ...e, ...stationFacts(e, e.code, { topology, signals, names, tracks, down: config.down ?? "right" }) } : e)),
            ...(section.strip ? { trackLabel: (id) => `(${view.short(id)}${tracks.has(id) ? ` ${Math.round(tracks.get(id).length)}` : ""})` } : {}),
        });
        warnings.push(...drawing.warnings);
        drawing.railEnds.forEach((e) => railEnds.set(e.track, e));
        section.tracks.forEach((id) => section.stubs.has(id) || drawn.add(id));
        const stationTracks = (code) => [...topology.nodes.keys()].filter((id) => names.stationOf(id) === code);
        const [left, right] = [section.ends[0], section.ends[section.ends.length - 1]];
        const directions = { left: towards(topology, names, left ? stationTracks(left) : [], "left"), right: towards(topology, names, right ? stationTracks(right) : [], "right") };
        // 線路一覧略図は全線なので、方向てこと隣の駅の方面は描かない
        const outer = section.strip ? [] : outerElements(drawing, leversFor(section, order, facts.switches, names, view, drawing), directions);
        const picture = renderSvg(drawing, outer, headings, section.strip ? Math.min(maxWidth, STRIP_WIDTH) : maxWidth);
        const rows = section.station ? interlockingRows(section.station, signals, names, view, facts.switches, aspectsOf) : null;
        const remarks = section.station ? view.remarks() : "";
        const range = describeCuts(section);
        const sheet = `<section class="sheet${section.strip ? " strip" : ""}">${section.title ? `<h2>${esc(section.title)}</h2>` : ""}<div class="scroll">${picture.svg}</div>` +
            (range.length ? `<p class="range">図の範囲 — ${range.map(esc).join(" ／ ")}</p>` : "") +
            (rows ? `<h3 class="table-title">${esc(names.nameOf(section.station))}駅（${esc(section.station)}）連動表</h3>${renderTable(rows)}` : "") +
            (remarks ? `<p class="remarks">備考　${esc(remarks)}</p>` : "") + "</section>";
        return { id: section.id, title: section.title, range, ...picture, elements: [...drawing.elements, ...outer], rows, remarks, sheet, check: drawing.check, html: page(section.title || title, sheet) };
    });
    const left = [...topology.nodes.keys()].filter((id) => !drawn.has(id));
    if (left.length && from === undefined && station === undefined) warnings.push(`どの図にも入らない軌道回路があります: ${left.join("・")}`);
    if (from === undefined && station === undefined) {
        const shown = new Set(figures.flatMap((f) => f.elements.map((e) => e.mark)));
        for (const m of clearance.marks) if (!shown.has(m)) warnings.push(`${m.label}の車両接触限界標識が、どの図にも入りません`);
    }
    const undrawn = topology.unlocated.filter((sw) => !facts.switches.directions.has(sw));
    const found = [...new Set(warnings)];
    const noStop = [...railEnds.values()].filter((e) => !e.stop).map((e) => e.track);
    const missing = [
        ...(noStop.length ? [["車止め", `書かれていないので、軌道回路の終点までを描きました: ${noStop.join("・")}。車止めは diagram.toml の [[track_end]] で指定できます`]] : []),
        ...(equipment.platforms.length ? [] : [["ホーム", "書かれていないので、描いていません。diagram.toml の [[platform]] で指定できます"]]),
        ...(equipment.numbers.length ? [] : [["番線", "書かれていないので、描いていません。diagram.toml の [[track_number]] で指定できます"]]),
        ...(tracks ? [] : [["車両接触限界標識", "位置は線形から求めるので、セグメントDBがないと描けません"]]),
        tracks ? ["長さ・上下の並び・転てつ器や交差の並び", "セグメントDBの線形に合わせました。合わせたのは順番で、図の横幅は長さに比例しません。"]
            : ["長さと上下の並び", "書かれていません。横幅は長さを表さず、上下は、右向きの線を上にして線の交わりが少なくなるように選んだものです。"],
        ["信号機の柱の位置", `軌道回路の境界に置きました。${mileage ? "キロ程も境界の値です。" : ""}実際の位置は diagram.toml の [[mast]] で指定できます`],
        ...(undrawn.length ? [["図に置けない転てつ器", `${undrawn.join("・")}(分岐のない場所で使われています)`]] : []),
    ];
    const count = adjustments.count + overrides.count;
    const notes = `<section class="sheet"><h2>確かめてほしいところ</h2>${found.length ? `<ul>${found.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : "<p>見つかりませんでした。</p>"}
<h3>signal.toml に書かれていないこと</h3><ul>${missing.map(([k, v]) => `<li><b>${esc(k)}</b>: ${esc(v)}</li>`).join("")}${count ? `<li>手で指定した所が ${count} か所あります(diagram.toml)</li>` : ""}</ul>
${tracks ? `<h2>軌道回路の長さとキロ程</h2><div>${trackTable(topology, tracks)}</div><h2>車両接触限界標識と軌道回路の境界</h2><div>${clearanceTable(clearance.marks, clearanceDistance)}</div><h2>軌道回路の終点と線路の端</h2><div>${railEndTable([...railEnds.values()])}</div>` : ""}</section>`;
    const html = page(title, `<h1>${esc(title)}</h1>\n${figures.map((f) => f.sheet).join("\n")}\n${notes}`);
    return { figures, railEnds: [...railEnds.values()], html, csv: tracks ? trackCsv(tracks) : null, warnings: found };
}

module.exports = { generateDiagram };
