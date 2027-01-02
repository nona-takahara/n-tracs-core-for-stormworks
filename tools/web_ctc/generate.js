// Web CTC の表示画面(試作)を、1つの HTML ファイルに書き出す。
// 使い方: node tools/web_ctc/generate.js [--segments=<セグメントDB>] [--project=<プロジェクト>] [--layout=<原稿の配置>] [--out=<ファイル>](既定は dist/web_ctc.html)
//
// 線路と信号機の位置は、図面(pnpm diagram)の全線の配置をそのまま使う。画面の描き方だけを、ここで持つ。
// 状態は panel.js の ctc.apply() に、src/n_tracs_soyabridge/web_ctc.lua が送るキーのまま渡す。
const fs = require("fs");
const path = require("path");
const { parseArgs } = require("util");
const toml = require("toml");
const { generateDiagram } = require("../../build/diagram/render");
const { readLuaFacts } = require("../../build/diagram/lua_facts");
const { readHeadings } = require("../../build/diagram/topology");
const { readStations } = require("../../build/diagram/sections");
const { readTracks } = require("../../build/diagram/read_tracks");
const { draw, esc, textWidth, frame } = require("../../build/diagram/symbols");

const { warp } = require("./warp");
const { windows } = require("./windows");
const { branches, adoptCuts } = require("./branches");

const root = path.join(__dirname, "../..");
const at = (f) => path.join(root, f);
const read = (f) => fs.readFileSync(at(f), "utf8");

const source = read("res/signal.toml");
const signals = toml.parse(source);
const config = toml.parse(read("res/diagram.toml"));
const facts = readLuaFacts({ signals, codes: Object.keys(config.aspect).map(Number), switchPath: at("res/switch.lua") });
const stations = readStations(signals, readHeadings(source));
const interlocked = [...stations].filter(([, s]) => s.interlocked);
const text_ = { type: "string" };
const { values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== "--"), options: { segments: text_, project: text_, layout: text_, out: text_ } });
// CTC ビークル版の原稿の配置。指定がなければ、図面の配置を引き伸ばして使う
const layout = values.layout ? JSON.parse(fs.readFileSync(values.layout, "utf8")) : null;
const parse = (file) => {
    const body = fs.readFileSync(file, "utf8");
    return { data: body.trimStart().startsWith("{") ? JSON.parse(body) : toml.parse(body) };
};
// セグメントDBがあると、境界や転てつ器の左右の順番が、実際の線形に合う
const { tracks, findRailEnd } = readTracks(values, root, parse) ?? {};
if (!tracks) console.warn("確認: セグメントDBがないので、軌道回路の境界の順番が実際の線形と違うことがあります");
// 両端の連動駅を指定すると、全線が1枚になる
const [figure] = generateDiagram(source, signals, { facts, config, tracks, findRailEnd, kilometers: false, from: "HLT", to: "NMC" }).figures;
// 画面は記号と文字が図面より大きいので、図面の配置を引き伸ばして使う
const XS = 1.2;
const YS = 1.5;
const stretch = (e) => {
    const out = { ...e };
    for (const k of ["x", "x0", "x1"]) if (k in out) out[k] *= XS;
    for (const k of ["y", "top", "bottom"]) if (k in out) out[k] *= YS;
    for (const k of ["normal", "reverse"]) if (out[k]) out[k] = { x: out[k].x * XS, y: out[k].y * YS };
    // ホームの形(platformShape)の点は、[x, y] の組
    if (out.points) out.points = out.points.map((p) => (Array.isArray(p) ? [p[0] * XS, p[1] * YS] : { x: p.x * XS, y: p.y * YS }));
    if (out.cuts) out.cuts = out.cuts.map((x) => x * XS);
    if ("slope" in out) out.slope *= YS / XS;
    return out;
};
// 車両接触限界標識は、表示盤には描かない
const shown = adoptCuts(figure.elements.filter((e) => e.type !== "clearance"));
const warped = layout && warp(shown, layout);
const elements = warped ? warped.elements : shown.map(stretch);

/** 'NHB11〜14L' のようにまとめた名前を、1つずつに戻す */
function expand(name) {
    const m = name.match(/^(.*?)(\d+)〜(\d+)(\D*)$/);
    return m ? Array.from({ length: m[3] - m[2] + 1 }, (_, i) => `${m[1]}${Number(m[2]) + i}${m[4]}`) : [name];
}

const n = (v) => Math.round(v * 100) / 100;
const pts = (list) => list.map((p) => `${n(p[0])},${n(p[1])}`).join(" ");
const boundsOf = [];
const obstacles = []; // 文字と記号が占める場所 [x0, y0, x1, y1]
const see = (x, y) => boundsOf.push([x, y]);
const layers = [[], [], [], []]; // 0 線路、1 開通していない側の切れ目、2 記号、3 文字
const written = []; // 信号機の名前が占める場所
const boxOf = (x, y, s, anchor) => {
    const w = textWidth(s, FONT);
    const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
    return [left, y - 20, left + w, y + 4];
};
const hits = (a) => written.some((b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]);
const text = (x, y, s, cls, anchor = "middle", attr = "", size = FONT) => {
    const w = textWidth(s, size);
    see(anchor === "start" ? x : x - w, y - size);
    see(anchor === "end" ? x : x + w, y + 4);
    const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
    if (!cls.startsWith("train")) obstacles.push([left, y - size * 0.8, left + w, y + 4]);
    layers[3].push(`<text x="${n(x)}" y="${n(y)}" class="${cls}" text-anchor="${anchor}"${attr}>${esc(s)}</text>`);
};

/** 線路を境界で分けて、軌道回路ごとの折れ線にする */
function splitRail({ points, tracks, cuts }) {
    const out = [];
    let current = [[points[0].x, points[0].y]];
    let k = 0;
    for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        for (; k < cuts.length && cuts[k] <= b.x; k++) {
            const x = Math.max(cuts[k], a.x);
            const y = a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x || 1);
            current.push([x, y]);
            out.push({ track: tracks[k], points: current });
            current = [[x, y]];
        }
        current.push([b.x, b.y]);
    }
    out.push({ track: tracks[k], points: current });
    return out;
}

// 信号機の形と色は、Teinishi さんの表示盤の試作に合わせている(コードは書き起こし)
const RADIUS = { home: 13, block: 10 };
const ZOOM = 1.35; // 信号機の図記号は、柱の根元を中心に拡大する。線の太さは panel.html で戻す
const FONT = 26;
const LINE = 27; // 名前の1行
// 名前は、駅の記号を省いて番号だけにする(CTC ビークル版と同じ)。'NHB_TKM3' は '3'、'NHB11〜14L' は '11〜14L'
const short = (name) => name.replace(/^[A-Za-z_]+(?=\d)/, "");

function addMast(e) {
    const zoom = (x, y) => [e.x + (x - e.x) * ZOOM, e.y + (y - e.y) * ZOOM];
    const from = boundsOf.length;
    const symbols_ = [];
    const at_ = frame(e.x, e.y, e.direction);
    const right = e.direction === "right";
    const lever = (list) => ` data-lever="${list.join(" ")}"`;
    const line = (list) => symbols_.push(`<polyline class="pole" points="${pts(list)}"/>`);
    const circle = (f, l, r, cls, attr = "") => {
        const [cx, cy] = at_(f, l);
        see(...zoom(cx - r, cy - r));
        see(...zoom(cx + r, cy + r));
        symbols_.push(`<circle class="${cls}" cx="${n(cx)}" cy="${n(cy)}" r="${r}"${attr}/>`);
    };
    // flip は、信号機を線路の反対側に描く指定(diagram.toml の opposite_side)。柱と灯の位置だけを移す
    const side = e.flip ? -1 : 1;
    const above = right !== Boolean(e.flip);
    const arms = e.arms.map((arm) => {
        const names = arm.names.flatMap(expand);
        const callOn = (arm.callOn || []).flatMap(expand);
        return { ...arm, all: names, callOn, main: names.filter((x) => !callOn.includes(x)), l: side * (e.l + arm.offset * 2) };
    });
    const trunk = arms.find((a) => a.trunk);
    const branched = arms.filter((a) => !a.trunk).length > 1;
    const base = side * e.l;
    const last = side * Math.max(...arms.map((a) => side * a.l));
    line([at_(0, base - 8), at_(0, base + 8)]);
    if (last !== base) line([at_(10, base), at_(10, last)]);
    for (const arm of arms) {
        const shunt = arm.type === "shunt";
        const size = arm.auto ? "block" : "home";
        // 入換信号機の柱と記号の間には、連動図表の図記号と同じ順で、誘導信号機、進路表示機が並ぶ
        const callOnAt = shunt && arm.callOn.length ? 11 : 0;
        const indicatorAt = shunt && arm.indicator ? (callOnAt ? 29 : 17) : 0;
        const head = shunt ? (indicatorAt ? indicatorAt + 20 : callOnAt ? 26 : arm.trunk ? 18 : 22) : (trunk ? 50 : 28);
        arm.head = head;
        const start = arm.l !== base ? 10 : 0;
        if (!arm.trunk) line([at_(start, arm.l), at_(head, arm.l)]);
        if (shunt) {
            // 入換信号機: 先の外側を丸めた四角
            const p = (f, dl) => at_(head + f, arm.l + dl).map(n);
            const d = `M ${p(-9, 9)} L ${p(-3, 9)} Q ${p(9, 9)} ${p(9, -3)} L ${p(9, -9)} L ${p(-9, -9)} Z`;
            see(...zoom(...p(9, 9)));
            see(...zoom(...p(-9, -9)));
            symbols_.push(`<path class="head shunt" d="${d}"${lever(arm.main)}/>`);
        } else {
            circle(head, arm.l, RADIUS[size], "head lamp", lever(arm.main));
            if (arm.auto) circle(head - RADIUS.block - 7, arm.l - side * 3, 2.5, "dot");
        }
        if (arm.callOn.length) {
            const f = shunt ? callOnAt : head - 21;
            circle(f, arm.l, 6.5, "head callon", lever(arm.callOn));
        }
        if (indicatorAt) {
            // まとめた入換信号機の進路表示器。開通している進路の番号を出す
            const [cx, cy] = at_(indicatorAt, arm.l);
            see(...zoom(cx - 11, cy - 11));
            see(...zoom(cx + 11, cy + 11));
            symbols_.push(`<rect class="indicator" x="${n(cx - 11)}" y="${n(cy - 11)}" width="22" height="22"/>`);
            const [zx, zy] = zoom(cx, cy);
            text(zx, zy + 7, "", "route", "middle", ` data-route="${arm.main.join(" ")}"`);
        }
    }
    layers[2].push(`<g class="mast" transform="translate(${n(e.x)} ${n(e.y)}) scale(${ZOOM}) translate(${n(-e.x)} ${n(-e.y)})">${symbols_.join("")}</g>`);
    const own = boundsOf.slice(from);
    if (own.length) obstacles.push([Math.min(e.x, ...own.map((p) => p[0])), Math.min(...own.map((p) => p[1])), Math.max(e.x, ...own.map((p) => p[0])), Math.max(...own.map((p) => p[1]))]);
    // 名前。1本の柱なら線路の反対側に、枝分かれする柱は灯の先に書く
    if (branched) {
        for (const arm of arms) {
            const [nx, ny] = zoom(...at_((trunk ? 50 : 28) + 18, arm.l));
            arm.names.forEach((label, i) => text(nx, ny + 7 + i * LINE, short(label), "name", right ? "start" : "end", lever(expand(label))));
        }
        return;
    }
    const labels = [...arms].sort((a, b) => Number(!!a.trunk) - Number(!!b.trunk)).reverse().flatMap((a) => a.names);
    const radius = arms.some((a) => a.type !== "shunt") ? RADIUS.home : 11;
    const [nx, ny] = zoom(...at_(8, base));
    const anchor = right ? "start" : "end";
    const spots = labels.map((_, i) => [nx, above ? ny - radius * ZOOM - 7 - i * LINE : ny + radius * ZOOM + 24 + i * LINE]);
    // となりの線の信号機の名前と重なる1行の名前は、記号の先へ寄せる(CTC ビークル版と同じ)
    if (labels.length === 1 && hits(boxOf(...spots[0], short(labels[0]), anchor))) {
        const [x, y] = zoom(...at_(Math.max(...arms.map((a) => (a.type === "shunt" ? a.head : 45))) + 13, base));
        spots[0] = [x, y + 9];
    }
    labels.forEach((label, i) => {
        written.push(boxOf(...spots[i], short(label), anchor));
        text(...spots[i], short(label), "name", anchor, lever(expand(label)));
    });
}

const GAP = 15; // 切り口と、開通している側の線の中心との間
const rails = elements.filter((e) => e.type === "rail").flatMap(splitRail);
/** その場所を通る線の軌道回路 */
function trackAt(x, y) {
    let best = { distance: Infinity };
    for (const rail of rails) for (let i = 1; i < rail.points.length; i++) {
        const [[ax, ay], [bx, by]] = [rail.points[i - 1], rail.points[i]];
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1)));
        const distance = Math.hypot(x - ax - (bx - ax) * t, y - ay - (by - ay) * t);
        if (distance < best.distance) best = { distance, track: rail.track };
    }
    return best.track;
}
const through = [];
/** 転てつ器から出る斜めの線の向き。図面の normal・reverse は大まかな向きなので、実際の線路から取る */
function slantFrom(point, v) {
    for (const rail of elements) {
        if (rail.type !== "rail") continue;
        const i = rail.points.findIndex((q) => Math.abs(q.x - point.x) < 0.5 && Math.abs(q.y - point.y) < 0.5);
        const next = i < 0 ? undefined : [rail.points[i - 1], rail.points[i + 1]].find((q) => q && (q.y - point.y) * v.y > 0);
        if (next) return { x: next.x - point.x, y: next.y - point.y };
    }
    return v;
}
const names = []; // 転てつ器の名前は、線路にかからない場所を最後に選ぶ
const joints = []; // 分かれ目

for (const e of elements) {
    if (e.type === "rail") {
        // 線路は、分かれ目がそろってから描く
        e.points.forEach((p) => see(p.x, p.y));
    } else if (e.type === "point") {
        const id = e.name.replace(/(?<=\d)[A-Z]$/, "");
        // 開通していない側は、開通している側の線から離れるまで切る。
        // いったん切り口を黒で塗り、その上に開通している側を描き直すので、開通している側は欠けない
        const unit = (v) => ({ x: v.x / Math.hypot(v.x, v.y), y: v.y / Math.hypot(v.x, v.y) });
        const leg_ = (v) => unit(v.y ? slantFrom(e, v) : v);
        const legs = { normal: leg_(e.normal), reverse: leg_(e.reverse) };
        const cos = legs.normal.x * legs.reverse.x + legs.normal.y * legs.reverse.y;
        const length = Math.min(46, Math.max(18, GAP / Math.sqrt(1 - cos * cos)));
        const to = (v, d) => [e.x + v.x * d, e.y + v.y * d];
        const stem = { x: -Math.sign(e.normal.x), y: 0 };
        for (const [leg, v] of Object.entries(legs)) {
            layers[1].push(`<polyline class="gap" data-switch="${id}" data-leg="${leg}" points="${pts([to(v, 0), to(v, length)])}"/>`);
        }
        for (const [leg, v] of Object.entries(legs)) {
            const track = trackAt(...to(v, 6));
            through.push(`<polyline class="rail through" data-track="${track}" data-switch="${id}" data-leg="${leg}" points="${pts([to(stem, 12), to(v, 0), to(v, length + 3)])}"/>`);
        }
        names.push({ point: e, id });
        const way = (v) => [v.x, v.y];
        joints.push({ id, at: [e.x, e.y], legs: { stem: way(stem), normal: way(legs.normal), reverse: way(legs.reverse) } });
    } else if (e.type === "trackName") {
        const track = e.name.replace(/^\(|\)$/g, "");
        // 列車がいれば、軌道回路の位置に運行番号の札を出す
        layers[2].push(`<rect class="plate" x="${n(e.x - 24)}" y="${n(e.y - 14)}" width="48" height="28" data-plate="${track}"/>`);
        text(e.x, e.y + 7, "", "train", "middle", ` data-arc="${track}"`);
    } else if (e.type === "boundary") {
        const len = Math.hypot(1, e.slope);
        const [dx, dy] = [(-e.slope / len) * 8, (1 / len) * 8];
        see(e.x, e.y);
        layers[2].push(`<polyline class="separator" points="${pts([[e.x - dx, e.y - dy], [e.x + dx, e.y + dy]])}"/>`);
    } else if (e.type === "mast") {
        addMast(e);
    } else {
        // 画面の駅名は図面より大きいので、その分の場所を取る
        if (e.type === "stationName") {
            see(e.x - textWidth(e.name, 30) / 2, e.y - 24);
            see(e.x + textWidth(e.name, 30) / 2, e.y);
        }
        // ホームに「ホーム」の文字は入れない
        // 駅名の下線は図面の文字の幅で引かれているので、画面では CSS で引く
        if (e.type === "stationName" && e.arc) {
            // ARC がある駅は、駅名の横に ARC の記号を置く(色は状態で変わる)
            text(e.x + textWidth(e.name, 30) / 2 + 10, e.y, "ARC", "arcmark", "start", ` data-arcst="${e.code}"`, 24);
        }
        for (const part of draw(e).filter((p) => !(e.type === "platform" && p.svg.startsWith("<text")) && !(e.type === "stationName" && p.svg.startsWith("<polyline")))) {
            see(part.x0, part.y0);
            see(part.x1, part.y1);
            layers[Math.min(part.layer, 2)].push(`<g class="still ${e.type}">${part.svg}</g>`);
        }
    }
}

layers[1].push(...through);

const lines = branches(elements.filter((e) => e.type === "rail").flatMap((e) => splitRail(e).map((part) => ({ ...part, main: e.main }))), joints);
// 色が切り替わる所は、軌道回路の境界だけ
for (const e of elements) {
    if (e.type !== "boundary") continue;
    const tracks = new Set(lines.pieces.filter((p) => [p.points[0], p.points.at(-1)].some(([x, y]) => Math.hypot(x - e.x, y - e.y) < 3)).map((p) => p.track));
    if (tracks.size < 2) console.warn(`確認: 境界の両側が同じ軌道回路です: ${[...tracks].join()} (${Math.round(e.x)}, ${Math.round(e.y)})`);
}
lines.pieces.forEach((a, i) => lines.pieces.slice(i + 1).forEach((b) => {
    for (const p of [a.points[0], a.points.at(-1)]) for (const q of [b.points[0], b.points.at(-1)]) {
        if (a.track !== b.track && Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5
            && !elements.some((e) => e.type === "boundary" && Math.hypot(p[0] - e.x, p[1] - e.y) < 3)) {
            console.warn(`確認: 境界でない所で軌道回路が変わります: ${a.track} ${b.track} (${p.map(Math.round)})`);
        }
    }
}));
lines.pieces.forEach((part, i) => {
    layers[0].push(`<polyline class="rail${part.main ? "" : " side"}" data-track="${part.track}" data-piece="${i}" points="${pts(part.points)}"/>`);
});

// 転てつ器の名前。上下と左右にずらした候補から、線路にも他の名前にもかからないものを選ぶ
const taken = [];
for (const { point: e, id } of names) {
    const w = textWidth(short(e.name), FONT);
    const up = e.reverse.y > 0 || e.normal.y > 0;
    const spots = [0, -24, 24, -48, 48, -72, 72, -96, 96, -120, 120].flatMap((dx) => (up ? [-12, 28] : [28, -12]).map((dy) => ({ x: e.x + (e.dx || 0) + dx, y: e.y + (e.dy || 0) + dy })));
    const clear = ({ x, y }) => {
        const box = [x - w / 2 - 2, y - 21, x + w / 2 + 2, y + 5];
        const inside = (X, Y) => X > box[0] && Y > box[1] && X < box[2] && Y < box[3];
        const onRail = rails.some((r) => r.points.slice(1).some(([bx, by], i) => {
            const [ax, ay] = r.points[i];
            return Array.from({ length: 101 }, (_, k) => k / 100).some((t) => inside(ax + (bx - ax) * t, ay + (by - ay) * t));
        }));
        const onSymbol = obstacles.some((b) => b[3] - b[1] > 13 && b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3]);
        return !onRail && !(layout && onSymbol) && taken.every((t) => t[2] < box[0] || t[0] > box[2] || t[3] < box[1] || t[1] > box[3]) && (taken.push(box), true);
    };
    const spot = spots.find(clear) || spots[0];
    text(spot.x, spot.y, short(e.name), "switch", "middle", ` data-switch="${id}"`);
}

if (layout) {
    for (const rail of rails) for (let i = 1; i < rail.points.length; i++) {
        const [[ax, ay], [bx, by]] = [rail.points[i - 1], rail.points[i]];
        const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / 20) || 1;
        for (let t = 0; t < steps; t++) {
            const [x0, x1] = [t, t + 1].map((v) => ax + ((bx - ax) * v) / steps).sort((a, b) => a - b);
            const [y0, y1] = [t, t + 1].map((v) => ay + ((by - ay) * v) / steps).sort((a, b) => a - b);
            obstacles.push([x0, y0 - 6, x1, y1 + 6]);
        }
    }
    for (const e of elements) if (e.type === "platform") obstacles.push([e.x0, e.y - 12, e.x1, e.y + 12]);
}
addDirectionArrows();
if (layout) layers[2].push(...windows(layout, warped.laneY, obstacles));

// 方向てこの矢印。CTC ビークル版と同じ形と場所で、駅間の線の下に、左向き(上り、反位)と右向き(下り、定位)を並べる
function addDirectionArrows() {
    const centre = ["HLT1R", "NHB2R"].map((name) => elements.find((e) => e.type === "mast" && e.arms.some((a) => a.names.flatMap(expand).includes(name))).x);
    const middle = (centre[0] + centre[1]) / 2;
    const line = lines.pieces.filter((p) => p.track === "HLT_NHB1T").flatMap((p) => p.points);
    const [w, h] = [120, 12];
    const free = (x, y) => !obstacles.some((b) => x - 6 < b[2] && b[0] < x + w + 6 && y - 6 < b[3] && b[1] < y + h + 6);
    // 2つのてこの中ほどで、空いている所のうち線に近いもの
    const near = [];
    for (let dy = 22; dy <= 118; dy += 6) for (let dx = -120; dx <= 120; dx += 6) near.push([dx, dy]);
    const spots = near.sort((a, b) => Math.abs(a[0]) + Math.abs(a[1]) - Math.abs(b[0]) - Math.abs(b[1]))
        .map(([dx, dy]) => [middle - w / 2 + dx, line[0][1] + dy]);
    const [x, y] = spots.find(([x, y]) => free(x, y)) || spots[0];
    obstacles.push([x, y, x + w, y + h]);
    const arrow = (k, d) => `<path class="dirarrow" data-dir="${k}" d="${d}"/>`;
    layers[2].push(arrow(2, `M${x},${y + h}h48M${x},${y + h}l${h},${-h}`), arrow(1, `M${x + 72},${y + h}h48M${x + w},${y + h}l${-h},${-h}`));
    boundsOf.push([x, y], [x + w, y + h]);
}

const xs = boundsOf.map((p) => p[0]);
const ys = boundsOf.map((p) => p[1]);
const view = [Math.floor(Math.min(...xs)) - 16, Math.floor(Math.min(...ys)) - 40, 0, 0];
view[2] = Math.ceil(Math.max(...xs)) + 16 - view[0];
view[3] = Math.ceil(Math.max(...ys)) + 16 - view[1];

const jumps = interlocked.map(([code, s]) => {
    const own = elements.filter((e) => e.type === "mast" && e.arms.some((a) => a.names.some((x) => x.startsWith(code) && !x.startsWith(`${code}_`))));
    const at_ = own.map((e) => e.x);
    const x = (Math.min(...at_) + Math.max(...at_)) / 2;
    // 図面側が駅名を置いていれば、それをそのまま使う
    if (!elements.some((e) => e.type === "stationName")) text(x, view[1] + 20, `${s.name} ${code}`, "station", "middle", "", 30);
    return { code, x };
}).sort((a, b) => a.x - b.x);

// 操作盤に並べる要求は、CTC ビークルと同じ割り当てファイルの、駅ごとの操作用チャンネルから読む
const desk = JSON.parse(read("res/ctc_layout.json")).desk_to_addon
    .filter((c) => c.items.some((i) => i.type === "arc_request"))
    .map(({ items }) => {
        const ids = (type) => items.filter((i) => i.type === type).map((i) => i.id);
        return { station: ids("arc_request")[0], levers: ids("request"), switches: ids("switch_request"), tokens: ids("token_clear") };
    });

const svg = `<svg id="map" xmlns="http://www.w3.org/2000/svg" viewBox="${view.join(" ")}" width="${view[2]}" height="${view[3]}">${layers.map((l) => l.join("\n")).join("\n")}</svg>`;
const data = {
    view,
    jumps,
    desk,
    graph: lines.graph,
    directions: [...facts.switches.directions.keys()],
    // 手で切り替えるときに使う、てこごとの現示の候補
    aspects: Object.fromEntries(elements.filter((e) => e.type === "mast").flatMap((e) => e.arms.flatMap((arm) =>
        arm.names.flatMap(expand).map((name) => {
            const codes = arm.type === "shunt" || (arm.callOn || []).flatMap(expand).includes(name)
                ? [1]
                : (arm.aspects || []).map((a) => Number(Object.entries(config.aspect).find(([, v]) => v === a)[0]));
            return [name, [0, ...codes.sort((a, b) => a - b)]];
        })))),
};

const out = path.resolve(values.out || at("dist/web_ctc.html"));
const template = fs.readFileSync(path.join(__dirname, "panel.html"), "utf8");
const script = ["train.js", "panel.js"].map((f) => fs.readFileSync(path.join(__dirname, f), "utf8")).join("\n");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, template.replace("<!--SVG-->", () => svg)
    .replace("/*DATA*/null", () => JSON.stringify(data).replace(/</g, "\\u003c"))
    .replace("/*SCRIPT*/", () => script));
console.log(`書き出しました: ${out}`);
