// 全線の信号機の建植位置図。駅を丸、主信号機をキロ程に比例して並べ、次の信号機までの距離を書く。
// 見た目は国鉄の信号機配置を示す略図(駅・信号機・駅間距離を1本の線に並べたもの)にならう。
const { chainOf } = require("./topology");
const { esc, textWidth, FONT } = require("./symbols");

const SCALE = 0.25;        // 1 m あたりの画素
const ROW_METERS = 5000;   // 1段に描く長さ
const MARGIN = 60;
const ROW_HEIGHT = 190;
const RADIUS = 7;

/** 軌道回路の両端のキロ程の範囲 */
const rangeOf = (track) => {
    const values = (track?.sections ?? []).flatMap((s) => [s.from, s.to]).filter((v) => v !== null);
    return values.length ? [Math.min(...values), Math.max(...values)] : null;
};

/**
 * @param {object} options signals は signal.toml、tracks は measureTracks の結果、mileageOf は信号機のキロ程、
 *   stations は [{ name, track }]、isShunt は入換信号機かどうか、between は軌道回路名から駅間かどうかを返す関数、
 *   down は下りの列車が進む向き
 * @returns {string|null} SVG。キロ程が分からなければ null
 */
function lineChart({ signals, tracks, mileageOf, stations, isShunt, names, down = "right" }) {
    const marks = new Map(); // 同じ向きで同じ位置の信号機は、1基にまとめる
    for (const [name, def] of Object.entries(signals)) {
        if (def.opening_lever || chainOf(def).length === 0 || isShunt(def)) continue;
        const { boundary, mast } = mileageOf(name);
        const km = mast ?? boundary;
        if (km === null) continue;
        const start = chainOf(def)[0];
        const number = name.match(/(\d+)$/)?.[1];
        const downward = def.direction === down;
        const label = def.auto ? (number ? `${downward ? "下" : "上"}${number}` : name) : names.between(start) ? "場内" : "出発";
        const key = `${def.direction} ${Math.round(km / 5)}`;
        if (!marks.has(key)) marks.set(key, { km, direction: def.direction, label });
    }
    const places = stations.flatMap(({ name, track }) => {
        const range = rangeOf(tracks.get(track));
        return range ? [{ name, km: (range[0] + range[1]) / 2 }] : [];
    });
    if (marks.size === 0 || places.length === 0) return null;

    // 上り線と下り線の両方がある区間は、二重線にする
    const pairs = new Map();
    for (const id of tracks.keys()) {
        const b = names.between(id);
        const range = b && rangeOf(tracks.get(id));
        if (!range) continue;
        const key = [b.from, b.to].sort().join(" ");
        if (!pairs.has(key)) pairs.set(key, { directions: new Set(), ranges: [] });
        pairs.get(key).directions.add(b.from);
        pairs.get(key).ranges.push(...range);
    }
    const doubled = [...pairs.values()].filter((p) => p.directions.size > 1).flatMap((p) => p.ranges);
    const [doubleFrom, doubleTo] = doubled.length ? [Math.min(...doubled), Math.max(...doubled)] : [0, 0];

    const all = [...marks.values()].map((m) => m.km).concat(places.map((p) => p.km));
    const [first, last] = [Math.min(...all) - 100, Math.max(...all) + 100];
    const rows = Math.ceil((last - first) / ROW_METERS);
    const width = ROW_METERS * SCALE + 2 * MARGIN;
    const out = [];
    const line = (x0, y0, x1, y1, cls = "l") => out.push(`<line x1="${x0.toFixed(1)}" y1="${y0}" x2="${x1.toFixed(1)}" y2="${y1}" class="${cls}"/>`);
    const text = (x, y, s, cls = "") => out.push(`<text x="${x.toFixed(1)}" y="${y}" text-anchor="middle"${cls ? ` class="${cls}"` : ""}>${esc(s)}</text>`);
    const circle = (x, y, r) => out.push(`<circle cx="${x.toFixed(1)}" cy="${y}" r="${r}" class="c"/>`);

    for (let row = 0; row < rows; row++) {
        const [from, to] = [first + row * ROW_METERS, first + (row + 1) * ROW_METERS];
        const y = row * ROW_HEIGHT + 105;
        const x = (km) => MARGIN + (km - from) * SCALE;
        const clip = (km) => Math.min(to, Math.max(from, km));
        const end = Math.min(to, last);
        line(x(from), y, x(end), y);
        const [a, b] = [clip(doubleFrom), clip(doubleTo)];
        if (b > a) line(x(a), y + 4, x(b), y + 4);
        for (const p of places.filter((q) => q.km >= from && q.km < to)) {
            circle(x(p.km), y + 2, 10);
            text(x(p.km), y - 82, p.name, "station");
        }
        for (const direction of ["right", "left"]) {
            // 右へ進む信号機は線の上、左へ進む信号機は下に描く
            const up = direction === "right" ? -1 : 1;
            const list = [...marks.values()].filter((m) => m.direction === direction).sort((p, q) => p.km - q.km);
            const lampY = y + up * 24 + (up > 0 ? 8 : 0);
            const dimY = y + up * 56 + (up > 0 ? 8 : 0);
            for (const m of list.filter((q) => q.km >= from && q.km < to)) {
                const [mx, d] = [x(m.km), direction === "right" ? 1 : -1];
                line(mx, lampY - 6, mx, lampY + 6);
                line(mx, lampY, mx + d * 9, lampY);
                circle(mx + d * (9 + RADIUS), lampY, RADIUS);
                text(mx + d * 12, lampY - 11, m.label, "small");
            }
            for (let i = 1; i < list.length; i++) {
                const [p, q] = [list[i - 1], list[i]];
                // 駅の場内から出発までの間は、駅の中なので距離を書かない
                const [behind, ahead] = direction === "right" ? [p, q] : [q, p];
                if (behind.label === "場内" && ahead.label === "出発") continue;
                if (q.km <= from || p.km >= to) continue;
                const [l, r] = [x(clip(p.km)), x(clip(q.km))];
                line(l, dimY, r, dimY, "d");
                if (p.km >= from) line(l, dimY - 5, l, dimY + 5, "d");
                if (q.km < to) line(r, dimY - 5, r, dimY + 5, "d");
                const s = ((q.km - p.km) / 1000).toFixed(1);
                if (r - l >= textWidth(s, 10)) text((l + r) / 2, dimY - 3, s, "small");
            }
        }
    }
    const height = rows * ROW_HEIGHT;
    const style = `text{font-family:${FONT.replace(/"/g, "'")};font-size:11px;fill:#111}.small{font-size:10px}.station{font-size:14px}.l{stroke:#111;stroke-width:1.6}.d{stroke:#111;stroke-width:.8}.c{fill:#fff;stroke:#111;stroke-width:1.3}`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><style>${style}</style><rect width="100%" height="100%" fill="#fff"/>${out.join("")}</svg>`;
}

module.exports = { lineChart };
