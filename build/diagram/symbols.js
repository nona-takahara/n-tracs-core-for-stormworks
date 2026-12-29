// 図記号の描き方。位置の計算は place.js が済ませているので、ここでは受け取った場所に描くだけにする。
// 寸法は「信号図面の仕様 v1」による。単位は SVG の座標で、文字の大きさ 11 を基準にする。
//
// 信号機の類は、進行方向の向き(f)と、進行方向に向かって左(l)で書く。右向きと左向きは、180度回した形になる。
// draw(element) が受け取るもの(x・y は図の座標、side は "left" か "right"):
//   rail       { points, main }                    線路
//   boundary   { x, y, slope }                     軌道回路の境界。slope は線路の傾き
//   circuitEnd { x, y, side }                      軌道回路の終点。side は、軌道回路から見て終点のある側
//   trackStop  { x, y, side, sign }                車止め。sign なら車止標識も立てる
//   point      { x, y, normal, reverse, name, known, dx, dy }  転てつ器。normal・reverse は、それぞれの線路の向き {x, y}
//   trackName  { x, y, name, number }              軌道回路の名前と、番線の数字
//   mast       { x, y, direction, l, arms }        1本の柱。arms は { offset, type: "lamp"|"shunt"|"sign", ... }。trunk なら、主信号機の柱の途中に付く
//   kilometer  { x, y, direction, from, to, text } キロ程の引き出し線。from・to は線路からの距離
//   lever      { x, y, direction, name, opposite } 方向てこ。x は左端
//   opening    { x, y, direction, name }           開通てこ。x は軌道回路の境界
//   platform   { x0, x1, y }                       ホーム。y は中央
//   clearance  { x, y }                            車両接触限界標識
//   roadCrossing { x, top, bottom, name }          踏切。top・bottom は、上下の端の線路
//   toward     { x, y, name }                      隣の駅の方面
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const textWidth = (s, size = 11) => [...String(s)].reduce((w, c) => w + (c.charCodeAt(0) < 256 ? 0.6 : 1), 0) * size;
const round = (v) => Math.round(v * 100) / 100;

/** 配置の計算が、記号のために空ける大きさ */
const METRICS = {
    laneGap: 80,     // 線路どうしの最小の間
    lampOffset: 24,  // 線路から、色灯信号機の柱まで
    shuntOffset: 22, // 線路から、入換信号機の柱まで
    lampRow: 17,     // 腕どうしの間
    callOnRow: 24,   // 誘導信号機の付いた腕との間
    lampRise: 12,    // 1本の柱から枝分かれする主信号機の、1段ぶんの高低差
    nameRow: 12,     // 主信号機の柱の途中に付く入換信号機の、名前の1行
    mastGap: 20,     // 同じ境界に立つ、別の柱との間
    mastShift: 20,   // 柱の実際の位置が書かれているときに、図の上で動かす幅
    leader: 34,      // いちばん外の腕から、キロ程の横線まで
    platform: 26,    // ホームの高さ
    clearance: 15,   // 線路から、車両接触限界標識まで
    leaving: 20,     // 図の範囲の外へ出る線を、境界の先に描く長さ
};

const FONT = 'IPAexGothic,"IPAexゴシック",IPAGothic,"IPAゴシック",sans-serif';
const STYLE = `
text{font-family:${FONT.replace(/"/g, "'")};font-size:11px;fill:#111}
.rail{fill:none;stroke:#111;stroke-width:3;stroke-linejoin:round}.side{stroke-width:1.4}
.line{fill:none;stroke:#111;stroke-width:1.3}.stroke{stroke:#111;stroke-width:1.2}.stop{fill:none;stroke:#111;stroke-width:1.5}
.station{font-size:14px}
.shape{fill:#fff;stroke:#111;stroke-width:1.3}.clear{stroke-width:2.4}.dot{fill:#111}.plate{fill:#fff}.unknown{fill:#c00}.small{font-size:7.5px}
`;

/** 描いた部品。x0〜x1 と y0〜y1 は占める範囲、layer は重ねる順(0 線路、1 境界、2 記号、3 文字) */
function part(layer, points, svg) {
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    return { layer, svg, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}
const line = (layer, points, cls = "line") => part(layer, points, `<polyline points="${points.map((p) => p.map(round).join(",")).join(" ")}" class="${cls}"/>`);
const box = (x, y, w, h) => [[x, y], [x + w, y + h]];
const rect = (layer, x, y, w, h, cls = "shape") => part(layer, box(x, y, w, h), `<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}" class="${cls}"/>`);
const circle = (x, y, r, cls = "shape") => part(2, box(x - r, y - r, 2 * r, 2 * r), `<circle cx="${round(x)}" cy="${round(y)}" r="${r}" class="${cls}"/>`);
function text(x, y, s, anchor = "middle", cls = "") {
    const w = textWidth(s);
    const left = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x;
    return part(3, box(left, y - 10, w, 12), `<text x="${round(x)}" y="${round(y)}"${cls ? ` class="${cls}"` : ""} text-anchor="${anchor}">${esc(s)}</text>`);
}

const FORECAST_RADIUS = 3; // 進路予告機の丸
const S = Math.SQRT1_2;
/** 円の中の線。立てた形では、水平が警戒、反時計回りに45度ずつ、注意・減速・進行。図では90度倒す */
const ASPECT_LINES = { 警戒: [0, 1], 注意: [S, S], 減速: [1, 0], 進行: [S, -S] };

/**
 * 腕の長さ。柱の根元から灯の中心まで。
 * arm.base は、同じ柱の途中に付く入換信号機をよけて柱を伸ばす長さ、arm.rise は、枝分かれした主信号機の高低差
 */
const lampAt = (arm) => 26 + (arm.base || 0) + (arm.rise || 0) + (arm.indicator ? 7 : 0) + (arm.callOn?.length ? 8 : 0) + (arm.forecast && (arm.auto || arm.callOn?.length) ? 8 : 0);
/** 主信号機の柱の途中に付く入換信号機を、単独のときより高くする長さ。進路予告機の丸1つぶん。主信号機は上げず、間を詰める */
const liftOf = (arm) => (arm.trunk ? 2 * FORECAST_RADIUS : 0);
const quadrantAt = (arm) => liftOf(arm) + (arm.callOn?.length ? 18 : 8) + (arm.indicator ? 7 : 0);
/** 名前を書き始める位置。柱からの距離 */
function nameAt(arm) {
    if (arm.trunk) return 8 + liftOf(arm);
    if (arm.type === "lamp") return lampAt(arm) + 11;
    if (arm.type === "shunt") return quadrantAt(arm) + 18;
    return arm.kind === "repeater" ? lampAt(arm) + 11 : 28;
}
/** 2つ目からの腕を分ける位置 */
const forkAt = (arm) => (arm.type === "shunt" ? 4 : 9 + (arm.base || 0));
/** 入換信号機を途中に付ける柱を、伸ばす長さ。枝分かれするなら、分ける位置を入換信号機の名前より先にする */
const baseFor = (shunt, forked) => Math.max(quadrantAt(shunt) - liftOf(shunt) + 6, forked ? reachOf(shunt) - 5 : 0);
/** 柱から先に占める長さ */
const reachOf = (arm) => nameAt(arm) + Math.max(0, ...arm.names.map((n) => textWidth(n)));

/** f(前)と l(左)で書いた場所を、図の座標にする */
const frame = (x, y, direction) => (direction === "right" ? (f, l) => [x + f, y - l] : (f, l) => [x - f, y + l]);

// out は線路から外へ向かう l の符号。反対側に描くときは -1。記号そのものは裏返さず、位置だけを移す
function drawArm(arm, l, x, y, direction, outward) {
    const right = direction === "right";
    const at = frame(x, y, direction);
    const out = [];
    const indicator = (f) => {
        const [cx, cy] = at(f + 3.5, l);
        out.push(rect(2, cx - 3.5, cy - 7, 7, 14), part(3, box(cx - 3, cy - 3, 6, 6),
            `<text transform="translate(${round(cx)} ${round(cy)}) rotate(${right ? 90 : -90})" y="2.7" class="small" text-anchor="middle">${esc(arm.indicator)}</text>`));
    };
    const ring = (f, r, cls) => out.push(circle(...at(f, l), r, cls));
    const start = arm.offset > 0 ? forkAt(arm) : 0; // 2つ目からの腕は、柱の腕から分ける
    const reach = (f) => out.push(line(2, [at(start, l), at(f, l)]));

    if (arm.type === "shunt") {
        const f = quadrantAt(arm);
        const lift = liftOf(arm);
        reach(arm.indicator || arm.callOn?.length ? 8 + lift : f);
        if (arm.callOn?.length) {
            out.push(line(2, [at(8 + lift, l), at(18 + lift, l)]));
            ring(12 + lift, 5);
            ring(12 + lift, 2.2, "dot");
        }
        if (arm.indicator) indicator(f - 7);
        const [a, b, c, d] = [at(f, l + 7), at(f + 14, l + 7), at(f, l - 7), at(f + 9.9, l - 2.9)].map((p) => p.map(round));
        out.push(part(2, [a, b, c], `<path d="M ${a} L ${b} A 14 14 0 0 1 ${c} Z" class="shape"/>`), line(2, [a, d]));
    } else {
        const f = arm.type === "lamp" || arm.kind === "repeater" ? lampAt(arm) : 18;
        reach(f - (arm.indicator ? 15 : arm.type === "sign" && arm.kind !== "repeater" ? 6 : 8));
        if (arm.auto) out.push(circle(...at(10 + (arm.base || 0), l - 3.5), 3));
        if (arm.forecast) for (const d of [3.65, -3.65]) out.push(circle(...at(f - (arm.indicator ? 20 : 13), l + d), FORECAST_RADIUS));
        if (arm.indicator) indicator(f - 15);
        const [cx, cy] = at(f, l);
        const slash = (x0, y0, r, [ux, uy]) => out.push(line(2, [[x0 - ux * r, y0 - uy * r], [x0 + ux * r, y0 + uy * r]]));
        const inner = (r, u) => slash(cx, cy, r, u);
        if (arm.type === "lamp" && arm.callOn?.length) {
            // 主信号機に付く誘導信号機。灯と柱の間の、斜線の入った小さな円
            const c = f - 18 - (arm.indicator ? 7 : 0) - (arm.forecast ? 8 : 0);
            ring(c, 5);
            slash(...at(c, l), 5, ASPECT_LINES.注意);
        }
        if (arm.type === "lamp") {
            ring(f, 8, arm.clear ? "shape clear" : "shape");
            for (const a of arm.aspects) inner(8, ASPECT_LINES[a]);
        } else if (arm.kind === "repeater") {
            ring(f, 8);
            ring(f, 5.5);
            inner(5.5, [0, 1]);
        } else {
            if (arm.kind === "train_stop") ring(f, 6);
            else out.push(rect(2, cx - 6, cy - 6, 12, 12));
            inner(6, [0, 1]);
            inner(6, [1, 0]);
        }
    }
    if (arm.trunk) {
        // 柱の先に主信号機があるので、名前は記号の外側(線路と反対の側)に書く
        const [nx, ny] = at(nameAt(arm), l + 10 * outward);
        const above = right === (outward > 0);
        arm.names.forEach((n, i) => out.push(text(nx, above ? ny - (arm.names.length - 1 - i) * METRICS.nameRow : ny + 8 + i * METRICS.nameRow, n, right ? "start" : "end")));
        return out;
    }
    const [nx, ny] = at(nameAt(arm), l);
    const first = ny + 4 - (arm.names.length - 1) * 6;
    arm.names.forEach((n, i) => out.push(text(nx, first + i * 12, n, right ? "start" : "end")));
    return out;
}

const SYMBOLS = {
    rail: ({ points, main }) => [line(0, points.map((p) => [p.x, p.y]), main ? "rail" : "rail side")],
    boundary: ({ x, y, slope = 0 }) => {
        const n = Math.hypot(1, slope);
        return [line(1, [[x + (slope * 6) / n, y - 6 / n], [x - (slope * 6) / n, y + 6 / n]])];
    },
    circuitEnd: ({ x, y, side }) => {
        const back = side === "right" ? -6 : 6;
        return [line(1, [[x + back, y - 7], [x, y - 7], [x, y + 7], [x + back, y + 7]], "stop")];
    },
    trackStop: ({ x, y, side, sign }) => {
        const out = [line(1, [[x, y - 7], [x, y + 7]], "stop")];
        if (sign) {
            const x0 = side === "right" ? x + 5 : x - 17;
            out.push(rect(2, x0, y - 6, 12, 12), line(2, [[x0, y - 6], [x0 + 12, y + 6]]), line(2, [[x0, y + 6], [x0 + 12, y - 6]]));
        }
        return out;
    },
    point: ({ x, y, normal, reverse, name, known, dx = 0, dy = 0 }) => {
        if (!known) return [circle(x, y, 3, "unknown"), text(x + dx, y - 14 + dy, name)];
        // 斜線と名前は、反位側と逆の側に置く
        const n = Math.hypot(normal.x, normal.y);
        const u = [normal.x / n, normal.y / n];
        const side = u[0] * reverse.y - u[1] * reverse.x > 0 ? 1 : -1;
        const v = [u[1] * side, -u[0] * side];
        const strokes = [6, 10, 14].map((d) => {
            const from = [x + u[0] * d, y + u[1] * d];
            return line(1, [from, [from[0] + u[0] * 3.5 + v[0] * 6.1, from[1] + u[1] * 3.5 + v[1] * 6.1]], "stroke");
        });
        return [...strokes, text(x - Math.sign(normal.x) * 3 + dx, y + (v[1] < 0 ? -14 : 20) + dy, name)];
    },
    trackName: ({ x, y, name, number }) => {
        const [w, nw] = [textWidth(name) + 4, number ? textWidth(number) + 8 : 0];
        const left = x - (w + (number ? nw + 10 : 0)) / 2;
        const label = (x0, width, s) => [rect(2, x0, y - 8, width, 16, "plate"), text(x0 + width / 2, y + 4, s)];
        return [...label(left, w, name), ...(number ? label(left + w + 10, nw, number) : [])];
    },
    mast: ({ x, y, direction, l, arms, flip }) => {
        const at = frame(x, y, direction);
        const s = flip ? -1 : 1;
        const out = [line(2, [at(0, s * l - 6), at(0, s * l + 6)])];
        const last = Math.max(...arms.map((a) => a.offset));
        if (last > 0) out.push(line(2, [at(forkAt(arms[0]), s * l), at(forkAt(arms[0]), s * (l + last))]));
        for (const arm of arms) out.push(...drawArm(arm, s * (l + arm.offset), x, y, direction, s));
        return out;
    },
    kilometer: ({ x, y, direction, from, to, flip, text: s }) => {
        const base = frame(x, y, direction);
        const at = (f, l) => base(f, flip ? -l : l);
        const w = textWidth(s) + 8;
        const [tx, ty] = at(w / 2, to);
        return [line(2, [at(0, from), at(0, to), at(w, to)]), text(tx, ty - 3, s)];
    },
    lever: ({ x, y, direction, name, opposite }) => {
        const [tip, tail, d] = direction === "right" ? [x + LEVER.width, x, 1] : [x, x + LEVER.width, -1];
        return [
            line(2, [[tail, y], [tip, y], [tip - 11 * d, y - 6]]),
            ...[0, 5, 10].map((s) => line(2, [[tail + s * d, y], [tail + (s - 6) * d, y - 9]])),
            text(x + LEVER.width / 2, y - 5, name), ...(opposite ? [text(x + LEVER.width / 2, y + 14, opposite)] : []),
        ];
    },
    opening: ({ x, y, direction, name }) => {
        const at = frame(x, y, direction);
        const [nx, ny] = at(-26, 13);
        return [line(2, [at(-38, 0), at(-38, 13), at(-14, 13)]), line(2, [at(-20, 17), at(-14, 13), at(-20, 9)]), text(nx, direction === "right" ? ny - 6 : ny + 15, name)];
    },
    platform: ({ x0, x1, y }) => [rect(2, x0, y - METRICS.platform / 2, x1 - x0, METRICS.platform)],
    platformShape: ({ points }) => [part(2, points, `<polygon points="${points.map((p) => p.map(round).join(",")).join(" ")}" class="shape"/>`)],
    clearance: ({ x, y }) => [line(2, [[x - 3, y - 3], [x + 3, y + 3]]), line(2, [[x - 3, y + 3], [x + 3, y - 3]])],
    roadCrossing: ({ x, top, bottom, name }) => [
        line(2, [[x, top - 22], [x, bottom + 22]]),
        line(2, [[x - 6, top - 29], [x, top - 22], [x + 6, top - 29]]), line(2, [[x - 6, bottom + 29], [x, bottom + 22], [x + 6, bottom + 29]]),
        ...(name ? [text(x, bottom + 42, name)] : []),
    ],
    stationName: ({ x, y, name, km, list }) => {
        if (km === undefined) return [text(x, y, name, "middle", "station")];
        // 線路一覧略図の見出し。駅名に下線を引いてキロ程を書き、その上に信号機の一覧を置く
        const half = Math.max(textWidth(name, 14), 48) / 2;
        const out = [text(x, y - 18, name, "middle", "station"), line(2, [[x - half, y - 13], [x + half, y - 13]]), text(x, y, km)];
        const columns = list.length > 8 ? 2 : 1;
        const rows = Math.ceil(list.length / columns);
        const width = Math.max(0, ...list.map(([n]) => textWidth(n))) + 8 + Math.max(0, ...list.map(([, d]) => textWidth(d)));
        const left = x - (width * columns + 20 * (columns - 1)) / 2;
        list.forEach(([n, d], i) => {
            const x0 = left + Math.floor(i / rows) * (width + 20);
            const y0 = y - 42 - (rows - 1 - (i % rows)) * 13;
            out.push(text(x0, y0, n, "start"), text(x0 + width, y0, d, "end"));
        });
        return out;
    },
    toward: ({ x, y, name }) => {
        const w = textWidth(name);
        return [part(3, box(x - 8, y - w / 2, 12, w), `<text transform="translate(${round(x)} ${round(y)}) rotate(-90)" text-anchor="middle">${esc(name)}</text>`)];
    },
};
const LEVER = { width: 84, above: 18, below: 18 };

const draw = (element) => SYMBOLS[element.type](element);

module.exports = { draw, textWidth, esc, reachOf, baseFor, METRICS, LEVER, STYLE, FONT };
