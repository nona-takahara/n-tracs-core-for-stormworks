// ARC 要求の窓。CTC ビークル版の原稿と同じ場所の近くに、進行方向を指す形で置く
const { SX } = require("./warp");

const W = 60; // 窓の幅(三角を含む)と高さ
const H = 30;
const TIP = 14;
const LABEL_W = 150; // 下に書く種別と行き先の場所
const LABEL_H = 22;

/** 窓の SVG。obstacles は [x0, y0, x1, y1] の並びで、置いた窓も足していく */
function windows(layout, laneY, obstacles) {
    const hit = (a) => obstacles.some((b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]);
    return layout.windows.map((w) => {
        // 原稿の窓の位置を、近い線の高さと、そこからの上下で読み直す
        const row = layout.laneY.reduce((best, v, i) => (Math.abs(v - w.y) < Math.abs(layout.laneY[best] - w.y) ? i : best), 0);
        const cx = w.x * SX;
        const cy = laneY(row) + (w.y - layout.laneY[row]) * 7;
        let spot;
        let cost = Infinity;
        for (let dy = -120; dy <= 120; dy += 4) for (let dx = -360; dx <= 360; dx += 4) {
            const c = Math.abs(dx) + 2 * Math.abs(dy);
            const x = cx + dx - W / 2;
            const y = cy + dy - H / 2;
            if (c >= cost || hit([x - 3, y - 3, x + W + 3, y + H + 3])) continue;
            if (!hit([x + W / 2 - LABEL_W / 2, y + H, x + W / 2 + LABEL_W / 2, y + H + LABEL_H])) [spot, cost] = [[x, y], c];
        }
        if (!spot) throw new Error(`窓を置く場所がありません: ${w.station} ${w.label}`);
        const [x, y] = spot;
        obstacles.push([x, y, x + W, y + H], [x + W / 2 - LABEL_W / 2, y + H, x + W / 2 + LABEL_W / 2, y + H + LABEL_H]);
        const body = W - TIP;
        const points = w.right
            ? [[x, y], [x + body, y], [x + W, y + H / 2], [x + body, y + H], [x, y + H]]
            : [[x + TIP, y], [x + W, y], [x + W, y + H], [x + TIP, y + H], [x, y + H / 2]];
        const tx = x + (w.right ? body / 2 : TIP + body / 2);
        return `<g class="arcwin" data-window="${w.index}"><title>${w.station} ${w.label}</title>`
            + `<polygon points="${points.map((p) => p.join(",")).join(" ")}"/>`
            + `<text class="train" x="${tx}" y="${y + H / 2 + 8}" text-anchor="middle"></text>`
            + `<text class="label" x="${x + W / 2}" y="${y + H + 18}" text-anchor="middle"></text></g>`;
    });
}

module.exports = { windows };
