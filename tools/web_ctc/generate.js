// Web CTC の表示画面(試作)を、1つの HTML ファイルに書き出す。
// 使い方: node tools/web_ctc/generate.js [出力ファイル](既定は dist/web_ctc.html)
//
// 線路と信号機の位置は、図面(pnpm diagram)の全線の配置をそのまま使う。画面の描き方だけを、ここで持つ。
// 状態は panel.js の ctc.apply() に、src/n_tracs_soyabridge/web_ctc.lua が送るキーのまま渡す。
const fs = require("fs");
const path = require("path");
const toml = require("toml");
const { generateDiagram } = require("../../build/diagram/render");
const { readLuaFacts } = require("../../build/diagram/lua_facts");
const { readHeadings } = require("../../build/diagram/topology");
const { readStations } = require("../../build/diagram/sections");
const { draw, esc, textWidth, frame } = require("../../build/diagram/symbols");

const root = path.join(__dirname, "../..");
const at = (f) => path.join(root, f);
const read = (f) => fs.readFileSync(at(f), "utf8");

const source = read("res/signal.toml");
const signals = toml.parse(source);
const config = toml.parse(read("res/diagram.toml"));
const facts = readLuaFacts({ signals, codes: Object.keys(config.aspect).map(Number), switchPath: at("res/switch.lua") });
const stations = readStations(signals, readHeadings(source));
const interlocked = [...stations].filter(([, s]) => s.interlocked);
// 両端の連動駅を指定すると、全線が1枚になる
const [figure] = generateDiagram(source, signals, { facts, config, from: "HLT", to: "NMC" }).figures;
// 画面は記号と文字が図面より大きいので、図面の配置を引き伸ばして使う
const XS = 1.2;
const YS = 1.5;
const stretch = (e) => {
    const out = { ...e };
    for (const k of ["x", "x0", "x1"]) if (k in out) out[k] *= XS;
    for (const k of ["y", "top", "bottom"]) if (k in out) out[k] *= YS;
    for (const k of ["normal", "reverse"]) if (out[k]) out[k] = { x: out[k].x * XS, y: out[k].y * YS };
    if (out.points) out.points = out.points.map((p) => ({ x: p.x * XS, y: p.y * YS }));
    if (out.cuts) out.cuts = out.cuts.map((x) => x * XS);
    if ("slope" in out) out.slope *= YS / XS;
    return out;
};
const elements = figure.elements.map(stretch);

/** 'NHB11〜14L' のようにまとめた名前を、1つずつに戻す */
function expand(name) {
    const m = name.match(/^(.*?)(\d+)〜(\d+)(\D*)$/);
    return m ? Array.from({ length: m[3] - m[2] + 1 }, (_, i) => `${m[1]}${Number(m[2]) + i}${m[4]}`) : [name];
}

const n = (v) => Math.round(v * 100) / 100;
const pts = (list) => list.map((p) => `${n(p[0])},${n(p[1])}`).join(" ");
const boundsOf = [];
const see = (x, y) => boundsOf.push([x, y]);
const layers = [[], [], [], []]; // 0 線路、1 開通していない側の切れ目、2 記号、3 文字
const text = (x, y, s, cls, anchor = "middle", attr = "", size = 14) => {
    const w = textWidth(s, size);
    see(anchor === "start" ? x : x - w, y - size);
    see(anchor === "end" ? x : x + w, y + 4);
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
const LINE = 15; // 名前の1行

function addMast(e) {
    const at_ = frame(e.x, e.y, e.direction);
    const right = e.direction === "right";
    const lever = (list) => ` data-lever="${list.join(" ")}"`;
    const line = (list) => layers[2].push(`<polyline class="pole" points="${pts(list)}"/>`);
    const circle = (f, l, r, cls, attr = "") => {
        const [cx, cy] = at_(f, l);
        see(cx - r, cy - r);
        see(cx + r, cy + r);
        layers[2].push(`<circle class="${cls}" cx="${n(cx)}" cy="${n(cy)}" r="${r}"${attr}/>`);
    };
    const arms = e.arms.map((arm) => {
        const names = arm.names.flatMap(expand);
        const callOn = (arm.callOn || []).flatMap(expand);
        return { ...arm, all: names, callOn, main: names.filter((x) => !callOn.includes(x)), l: e.l + arm.offset * 2 };
    });
    const trunk = arms.find((a) => a.trunk);
    const branched = arms.filter((a) => !a.trunk).length > 1;
    const last = Math.max(...arms.map((a) => a.l));
    line([at_(0, e.l - 8), at_(0, e.l + 8)]);
    if (last > e.l) line([at_(10, e.l), at_(10, last)]);
    for (const arm of arms) {
        const shunt = arm.type === "shunt";
        const size = arm.auto ? "block" : "home";
        const head = shunt ? (arm.trunk ? 18 : 22) : (trunk ? 50 : 28);
        const start = arm.l > e.l ? 10 : 0;
        if (!arm.trunk) line([at_(start, arm.l), at_(head, arm.l)]);
        if (shunt) {
            // 入換信号機: 先の外側を丸めた四角
            const p = (f, dl) => at_(head + f, arm.l + dl).map(n);
            const d = `M ${p(-9, 9)} L ${p(-3, 9)} Q ${p(9, 9)} ${p(9, -3)} L ${p(9, -9)} L ${p(-9, -9)} Z`;
            see(...p(9, 9));
            see(...p(-9, -9));
            layers[2].push(`<path class="head shunt" d="${d}"${lever(arm.main)}/>`);
        } else {
            circle(head, arm.l, RADIUS[size], "head lamp", lever(arm.main));
            if (arm.auto) circle(head - RADIUS.block - 7, arm.l - 3, 2.5, "dot");
        }
        if (arm.callOn.length) circle(shunt ? head + 17 : head - 21, arm.l, 5, "head callon", lever(arm.callOn));
        if (shunt && arm.main.length > 1) {
            // まとめた入換信号機の進路表示器。開通している進路の番号を出す
            const [cx, cy] = at_(head + (arm.callOn.length ? 36 : 22), arm.l);
            see(cx - 11, cy - 11);
            see(cx + 11, cy + 11);
            layers[2].push(`<rect class="indicator" x="${n(cx - 11)}" y="${n(cy - 11)}" width="22" height="22"/>`);
            text(cx, cy + 5, "", "route", "middle", ` data-route="${arm.main.join(" ")}"`);
        }
    }
    // 名前。1本の柱なら線路の反対側に、枝分かれする柱は灯の先に書く
    if (branched) {
        for (const arm of arms) {
            const [nx, ny] = at_((trunk ? 50 : 28) + 18, arm.l);
            arm.names.forEach((label, i) => text(nx, ny + 5 + i * LINE, label, "name", right ? "start" : "end", lever(expand(label))));
        }
        return;
    }
    const labels = [...arms].sort((a, b) => Number(!!a.trunk) - Number(!!b.trunk)).reverse().flatMap((a) => a.names);
    const radius = arms.some((a) => a.type !== "shunt") ? RADIUS.home : 9;
    const [nx, ny] = at_(8, e.l);
    labels.forEach((label, i) => {
        const y = right ? ny - radius - 6 - i * LINE : ny + radius + 15 + i * LINE;
        text(nx, y, label, "name", right ? "start" : "end", lever(expand(label)));
    });
}

for (const e of elements) {
    if (e.type === "rail") {
        for (const part of splitRail(e)) {
            part.points.forEach((p) => see(...p));
            layers[0].push(`<polyline class="rail${e.main ? "" : " side"}" data-track="${part.track}" points="${pts(part.points)}"/>`);
        }
    } else if (e.type === "point") {
        const id = e.name.replace(/(?<=\d)[A-Z]$/, "");
        for (const [leg, v] of [["normal", e.normal], ["reverse", e.reverse]]) {
            const len = Math.hypot(v.x, v.y);
            const to = (d) => [e.x + (v.x / len) * d, e.y + (v.y / len) * d];
            layers[1].push(`<polyline class="gap" data-switch="${id}" data-leg="${leg}" points="${pts([to(5), to(22)])}"/>`);
        }
        const up = e.reverse.y > 0 || e.normal.y > 0;
        text(e.x + (e.dx || 0), e.y + (up ? -10 : 21) + (e.dy || 0), e.name, "switch", "middle", ` data-switch="${id}"`);
    } else if (e.type === "trackName") {
        const track = e.name.replace(/^\(|\)$/g, "");
        // 名前は初めは隠し、切り替えで出す。列車がいれば、同じ場所に運行番号の札を出す
        layers[3].push(`<text x="${n(e.x)}" y="${n(e.y + 4)}" class="track" text-anchor="middle" data-track="${track}" data-name="${track}">${esc(track)}</text>`);
        layers[2].push(`<rect class="plate" x="${n(e.x - 15)}" y="${n(e.y - 9)}" width="30" height="18" data-plate="${track}"/>`);
        text(e.x, e.y + 5, "", "train", "middle", ` data-arc="${track}"`);
    } else if (e.type === "boundary") {
        const len = Math.hypot(1, e.slope);
        const [dx, dy] = [(-e.slope / len) * 8, (1 / len) * 8];
        see(e.x, e.y);
        layers[2].push(`<polyline class="separator" points="${pts([[e.x - dx, e.y - dy], [e.x + dx, e.y + dy]])}"/>`);
    } else if (e.type === "mast") {
        addMast(e);
    } else {
        for (const part of draw(e)) {
            see(part.x0, part.y0);
            see(part.x1, part.y1);
            layers[Math.min(part.layer, 2)].push(`<g class="still">${part.svg}</g>`);
        }
    }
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
    text(x, view[1] + 20, `${s.name} ${code}`, "station", "middle", "", 16);
    return { code, x };
}).sort((a, b) => a.x - b.x);

// 表示盤の方眼(4px と 40px)
const GRID = `<defs><pattern id="fine" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M 4 0 H 0 V 4" fill="none" stroke="#7f7f7f" stroke-opacity=".3"/></pattern><pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><rect width="40" height="40" fill="url(#fine)"/><path d="M 40 0 H 0 V 40" fill="none" stroke="#7f7f7f" stroke-opacity=".4"/></pattern></defs>`;
const svg = `<svg id="map" xmlns="http://www.w3.org/2000/svg" viewBox="${view.join(" ")}" width="${view[2]}" height="${view[3]}">${GRID}${layers.map((l) => l.join("\n")).join("\n")}<rect x="${view[0]}" y="${view[1]}" width="${view[2]}" height="${view[3]}" fill="url(#grid)" pointer-events="none"/></svg>`;
const data = {
    view,
    jumps,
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

const out = path.resolve(process.argv[2] || at("dist/web_ctc.html"));
const template = fs.readFileSync(path.join(__dirname, "panel.html"), "utf8");
const script = fs.readFileSync(path.join(__dirname, "panel.js"), "utf8");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, template.replace("<!--SVG-->", () => svg)
    .replace("/*DATA*/null", () => JSON.stringify(data).replace(/</g, "\\u003c"))
    .replace("/*SCRIPT*/", () => script));
console.log(`書き出しました: ${out}`);
