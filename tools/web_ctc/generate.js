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
const { draw, esc, textWidth, frame, lampAt, quadrantAt, forkAt, nameAt } = require("../../build/diagram/symbols");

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
const elements = figure.elements;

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
const text = (x, y, s, cls, anchor = "middle", attr = "") => {
    see(x - textWidth(s), y - 12);
    see(x + textWidth(s), y + 3);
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

function addMast(e) {
    const at_ = frame(e.x, e.y, e.direction);
    const right = e.direction === "right";
    const line = (a, b) => layers[2].push(`<polyline class="pole" points="${pts([a, b])}"/>`);
    line(at_(0, e.l - 6), at_(0, e.l + 6));
    const last = Math.max(...e.arms.map((a) => a.offset));
    if (last > 0) line(at_(forkAt(e.arms[0]), e.l), at_(forkAt(e.arms[0]), e.l + last));
    for (const arm of e.arms) {
        const l = e.l + arm.offset;
        const names = arm.names.flatMap(expand);
        const callOn = (arm.callOn || []).flatMap(expand);
        const main = names.filter((x) => !callOn.includes(x));
        const start = arm.offset > 0 ? forkAt(arm) : 0;
        const lever = (list) => ` data-lever="${list.join(" ")}"`;
        const head = arm.type === "shunt" ? quadrantAt(arm) : lampAt(arm);
        line(at_(start, l), at_(head - (arm.type === "shunt" ? 0 : 7), l));
        if (arm.type === "shunt") {
            const [a, b, c] = [at_(head, l + 7), at_(head + 14, l + 7), at_(head, l - 7)].map((p) => p.map(n));
            see(...b);
            layers[2].push(`<path class="head shunt" d="M ${a} L ${b} A 14 14 0 0 1 ${c} Z"${lever(main)}/>`);
        } else {
            const [cx, cy] = at_(head, l);
            see(cx - 8, cy - 8);
            see(cx + 8, cy + 8);
            layers[2].push(`<circle class="head lamp${arm.auto ? " auto" : ""}" cx="${n(cx)}" cy="${n(cy)}" r="7"${lever(main)}/>`);
        }
        if (callOn.length) {
            const [cx, cy] = at_(arm.type === "shunt" ? 12 : head - 14, l);
            layers[2].push(`<circle class="head callon" cx="${n(cx)}" cy="${n(cy)}" r="4.5"${lever(callOn)}/>`);
        }
        // 名前は1行ずつ。進路のある信号機の名前を光らせて、まとめた入換信号機でもどの進路か分かるようにする
        const outer = arm.trunk ? l + 10 : l;
        const [nx, ny] = at_(nameAt(arm), outer);
        arm.names.forEach((label, i) => {
            const y = arm.trunk ? (right ? ny - (arm.names.length - 1 - i) * 12 : ny + 8 + i * 12) : ny + 4 - (arm.names.length - 1) * 6 + i * 12;
            text(nx, y, label, arm.auto ? "name auto" : "name", right ? "start" : "end", lever(expand(label)));
        });
    }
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
            layers[1].push(`<polyline class="gap" data-switch="${id}" data-leg="${leg}" points="${pts([to(6), to(16)])}"/>`);
        }
        const up = e.reverse.y > 0 || e.normal.y > 0;
        text(e.x + (e.dx || 0), e.y + (up ? -9 : 17) + (e.dy || 0), e.name, "switch", "middle", ` data-switch="${id}"`);
    } else if (e.type === "trackName") {
        const track = e.name.replace(/^\(|\)$/g, "");
        // 図面と同じく、名前は線路の上の札に書く。列車がいれば、同じ札を運行番号に替える
        const w = textWidth(track, 9) + 6;
        layers[2].push(`<rect class="plate" x="${n(e.x - w / 2)}" y="${n(e.y - 7)}" width="${n(w)}" height="14" data-track="${track}"/>`);
        text(e.x, e.y + 3, track, "track", "middle", ` data-track="${track}" data-name="${track}"`);
        text(e.x, e.y + 4.5, "", "train", "middle", ` data-arc="${track}"`);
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
const view = [Math.floor(Math.min(...xs)) - 16, Math.floor(Math.min(...ys)) - 36, 0, 0];
view[2] = Math.ceil(Math.max(...xs)) + 16 - view[0];
view[3] = Math.ceil(Math.max(...ys)) + 16 - view[1];

const jumps = interlocked.map(([code, s]) => {
    const own = elements.filter((e) => e.type === "mast" && e.arms.some((a) => a.names.some((x) => x.startsWith(code) && !x.startsWith(`${code}_`))));
    const at_ = own.map((e) => e.x);
    const x = (Math.min(...at_) + Math.max(...at_)) / 2;
    text(x, view[1] + 20, `${s.name} ${code}`, "station");
    return { code, x };
}).sort((a, b) => a.x - b.x);

const svg = `<svg id="map" xmlns="http://www.w3.org/2000/svg" viewBox="${view.join(" ")}" width="${view[2]}" height="${view[3]}">${layers.map((l) => l.join("\n")).join("\n")}</svg>`;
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
