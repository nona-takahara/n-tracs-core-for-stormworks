// 信号機の場所のキロ程を、セグメントDBのマスター距離程から求める。途中では丸めない。
const { locate, edgeKey } = require("./survey");
const { chainOf } = require("./topology");

const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** 軌道回路 track の線の上で、p にいちばん近い点のキロ程 */
function kilometerAt(track, p) {
    let best = null;
    for (const s of track.sections) {
        if (s.from === null || s.to === null) continue;
        let along = 0;
        for (let i = 1; i < s.points.length; i++) {
            const [a, b] = [s.points[i - 1], s.points[i]];
            const len = dist(a, b);
            const t = len ? Math.min(1, Math.max(0, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / len ** 2)) : 0;
            const d = dist(p, { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
            if (!best || d < best.d) best = { d, km: s.from + ((s.to - s.from) * (along + len * t)) / s.length };
            along += len;
        }
    }
    return best && best.km;
}

/** 折れ線の始まりから length だけ進んだ点。足りなければ null */
function walk(line, length) {
    for (let i = 1; i < line.length; i++) {
        const len = dist(line[i - 1], line[i]);
        if (length <= len) {
            const t = len ? length / len : 0;
            return { x: line[i - 1].x + (line[i].x - line[i - 1].x) * t, z: line[i - 1].z + (line[i].z - line[i - 1].z) * t };
        }
        length -= len;
    }
    return null;
}

/**
 * 信号機の立つ境界。behind は列車が来る側の軌道回路、ahead はその先。
 * 境界が求まらないときは behind が null で、自動の信号機の線路の端だけ end に入る
 */
function signalSite(topology, place, def) {
    const chain = chainOf(def);
    if (chain.length === 0) return null;
    const right = def.direction === "right";
    const [front, back] = right ? ["right", "left"] : ["left", "right"];
    // 自動の信号機は受け持つ軌道回路の手前、てこのある信号機は発点の終わりに立つ
    const candidates = def.auto ? [...topology.nodes.get(chain[0])[back]].map((b) => [b, chain[0]]) : [...new Set([chain[1], ...topology.nodes.get(chain[0])[front]])].filter(Boolean).map((a) => [chain[0], a]);
    const pointOf = ([b, a]) => place.edges.get(right ? edgeKey(b, a) : edgeKey(a, b));
    const [behind, ahead] = candidates.find((c) => pointOf(c)) ?? [null, null];
    if (behind) return { behind, ahead, right, point: pointOf([behind, ahead]) };
    const end = def.auto && place.ends.get(JSON.stringify([chain[0], back]));
    return { behind: null, ahead: null, right, point: null, end: end || null, track: chain[0] };
}

/** 軌道回路 track の中を、境界からとなりの other の反対の向きへ進む線 */
function linesFromBoundary(place, track, other, towardBehind, right) {
    return [...place.routes].filter(([key]) => {
        const [l, id, r] = JSON.parse(key);
        return id === track && (towardBehind === right ? r : l) === other;
    }).map(([, line]) => (towardBehind === right ? [...line].reverse() : line));
}

/**
 * @param {Map<string, number>} masts 境界から柱までの距離[m]。進行方向が正
 * @returns {{ of: (name: string) => { boundary: number|null, mast: number|null }, warnings: string[] }}
 */
function signalMileage(topology, tracks, signals, masts) {
    const place = locate(topology, tracks, signals);
    const warnings = [];
    const result = new Map();
    for (const [name, def] of Object.entries(signals)) {
        const site = signalSite(topology, place, def);
        if (!site) continue;
        const { behind, ahead, right, point } = site;
        if (!behind) {
            result.set(name, { boundary: site.end ? kilometerAt(tracks.get(site.track), site.end) : null, mast: null });
            continue;
        }
        const boundary = kilometerAt(tracks.get(behind), point); // 列車が来る側の値を使う
        const distance = masts.get(name);
        let mast = null;
        if (distance !== undefined) {
            const [track, other] = distance < 0 ? [behind, ahead] : [ahead, behind];
            // 境界から柱のほうへ向かう線
            const lines = linesFromBoundary(place, track, other, distance < 0, right);
            const at = lines.map((line) => walk(line, Math.abs(distance))).find(Boolean);
            if (at) mast = kilometerAt(tracks.get(track), at);
            else warnings.push(`${name} の柱の位置が、となりの境界を越えているので、キロ程を求められません`);
        }
        result.set(name, { boundary, mast });
    }
    return { of: (name) => result.get(name) ?? { boundary: null, mast: null }, warnings };
}

/** 10k180 の形。1m単位に丸める */
function formatKilometer(value) {
    const m = Math.round(Math.abs(value));
    return `${value < 0 && m > 0 ? "-" : ""}${Math.floor(m / 1000)}k${String(m % 1000).padStart(3, "0")}`;
}

module.exports = { signalMileage, formatKilometer, kilometerAt, signalSite, linesFromBoundary, walk };
