// 図記号の描き方。位置の計算は place.js が済ませているので、ここでは受け取った場所に描くだけにする。
// 記号を変えるときは、このファイルだけを直せばよい。
//
// draw(element) が受け取るもの(x・y は図の座標、name は表示する文字):
//   rail       { points: [{x, y}, ...], reverse, main }  線路。reverse は反位で通る線、main は本線
//   boundary   { x, y }                            軌道回路の境目。線路が図の外へ続く所にも置く
//   end        { x, y }                            軌道回路の終点
//   trackStop  { x, y, side, apart, sign }         車止め。diagram.toml に書いたものだけが来る。今は記号を描かない。
//                                                  apart なら軌道回路の終点より先にある。sign なら車止標識も立てる
//   point      { x, y, name, known }               転てつ器の場所。known が false なら、どの転てつ器か分からない
//   crossing   { x, y, name }                      転換できない交差
//   trackName  { x, y, name }                      軌道回路の名前
//   switchName { x, y, name, known }               転てつ器の名前
//   signal     { x, y, name, direction, auto, shunt }  信号機。x は軌道回路の境目、direction は "left" か "right"
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const textWidth = (s, size = 11) => [...String(s)].reduce((w, c) => w + (c.charCodeAt(0) < 256 ? 0.62 : 1), 0) * size;

/** 配置の計算が、記号のために空ける大きさ */
const METRICS = {
    signalOffset: 27, // 線路から最初の信号機まで
    signalRow: 15,    // 同じ場所に並ぶ信号機の間
    margin: 30,       // 線路の上下の余白
    laneGap: 80,      // 線路どうしの最小の間
    switchNameUp: -10,
    switchNameDown: 17,
};

const STYLE = `
text{font-family:"Yu Gothic UI","Hiragino Sans","Noto Sans JP",sans-serif;font-size:11px;fill:#222;paint-order:stroke;stroke:#fff;stroke-width:3px;stroke-linejoin:round}
.rail{fill:none;stroke:#111;stroke-width:3;stroke-linecap:round}.side{stroke-width:1.4}.reverse{stroke:#8a8a8a;stroke-dasharray:5 5}
.cut{stroke:#111;stroke-width:1.5}.plate{fill:#fff}.track{fill:#555}
.switch{fill:#0b57a4;font-weight:bold}.point{fill:#0b57a4}.missing{fill:#c00;font-weight:bold}.unknown{fill:#c00}
.end{fill:#fff;stroke:#c00;stroke-width:1.5}
.head{fill:#fff;stroke:#111;stroke-width:1.5}.auto{fill:#b9d7b9}.mast{stroke:#111;stroke-width:1.5}
`;

const LEGEND = [
    "太い線: 本線、細い線: 側線と、反位で隣の線へ渡る線",
    "黒い線: 定位で通る線、灰色の破線: 反位で通る線、青: 転てつ器、赤い丸: 軌道回路の終点(先に線があれば、線路が続いている)",
    "緑の丸: 自動の信号機、白い丸: 半自動の信号機",
];
const shuntLegend = (max) => `扇形: 現示が ${max} までの信号機(入換信号機など)`;

/** 描いた部品。x0〜x1 は横の範囲、layer は重ねる順 */
const part = (x0, x1, layer, svg) => ({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), layer, svg });
function text(x, y, s, cls, anchor = "middle") {
    const w = textWidth(s);
    const left = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x;
    return part(left, left + w, 3, `<text x="${x}" y="${y}" class="${cls}" text-anchor="${anchor}">${esc(s)}</text>`);
}

const SYMBOLS = {
    rail: ({ points, reverse, main }) => {
        const xs = points.map((p) => p.x);
        return [part(Math.min(...xs), Math.max(...xs), 0, `<polyline points="${points.map((p) => `${p.x},${p.y}`).join(" ")}" class="rail${main ? "" : " side"}${reverse ? " reverse" : ""}"/>`)];
    },
    boundary: ({ x, y }) => [part(x, x, 1, `<line x1="${x}" y1="${y - 6}" x2="${x}" y2="${y + 6}" class="cut"/>`)],
    end: ({ x, y }) => [part(x - 5, x + 5, 2, `<circle cx="${x}" cy="${y}" r="4" class="end"/>`)],
    trackStop: () => [],
    point: ({ x, y, known }) => [part(x - 3, x + 3, 2, `<circle cx="${x}" cy="${y}" r="3" class="${known ? "point" : "unknown"}"/>`)],
    crossing: () => [],
    trackName: ({ x, y, name }) => {
        const w = textWidth(name) + 6;
        return [part(x - w / 2, x + w / 2, 2, `<rect x="${x - w / 2}" y="${y - 8}" width="${w}" height="16" class="plate"/>`), text(x, y + 4, name, "track")];
    },
    switchName: ({ x, y, name, known }) => [text(x, y, name, known ? "switch" : "missing")],
    signal: ({ x, y, name, direction, auto, shunt }) => {
        const right = direction === "right";
        const back = right ? -1 : 1; // 境界の手前(列車が来る側)に描く
        const hx = x + back * 7;
        const mast = x + back * 15;
        const head = shunt
            ? `<path d="M ${mast} ${y + 5} L ${mast} ${y - 5} A 10 10 0 0 ${right ? 1 : 0} ${mast - back * 10} ${y + 5} Z" class="head"/>`
            : `<line x1="${mast}" y1="${y}" x2="${hx + back * 4.5}" y2="${y}" class="mast"/><circle cx="${hx}" cy="${y}" r="4.5" class="head${auto ? " auto" : ""}"/>`;
        return [
            part(mast, x, 2, `<line x1="${mast}" y1="${y - 5}" x2="${mast}" y2="${y + 5}" class="mast"/>${head}`),
            text(mast + back * 4, y + 4, name, "signal", right ? "end" : "start"),
        ];
    },
};

const draw = (element) => SYMBOLS[element.type](element);

module.exports = { draw, textWidth, esc, METRICS, STYLE, LEGEND, shuntLegend };
