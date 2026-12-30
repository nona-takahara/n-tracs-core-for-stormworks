// 信号機を置く場所と、列車の進む向きを、線路の形から求める。
// ワールドの座標は x が東、z が北、y が高さ。
const { buildTopology } = require("../diagram/topology");
const { locate } = require("../diagram/survey");
const { signalSite, linesFromBoundary, walk } = require("../diagram/mileage");

const LOOK_BACK = 5; // 向きを求めるために、境界から手前へたどる長さ[m]

/** 線路網の上で、p にいちばん近い点の高さ */
function heightAt(db, p) {
    const nodes = new Map(db.raw_nodes.map((n) => [n.id, n.point]));
    let best = null;
    for (const e of db.raw_edges) {
        const [a, b] = [nodes.get(e.start_node_id), nodes.get(e.end_node_id)];
        if (!a || !b) continue;
        const [dx, dz] = [b.x - a.x, b.z - a.z];
        const len2 = dx * dx + dz * dz;
        const t = len2 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2)) : 0;
        const d = Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t);
        if (!best || d < best.d) best = { d, y: (a.y || 0) + ((b.y || 0) - (a.y || 0)) * t };
    }
    return best ? best.y : 0;
}

/**
 * @param {object} options lateral … 線路の中心からの距離[m]。進行方向の左が正。opposite … 反対の側に立つ信号機
 * @returns {{ poses: Map<string, { x, y, z, heading: [number, number] }>, warnings: string[] }}
 */
function signalPoses(signals, tracks, db, { lateral = 0, opposite = [] } = {}) {
    const topology = buildTopology(signals);
    const place = locate(topology, tracks, signals);
    const poses = new Map();
    const warnings = [];
    for (const [name, def] of Object.entries(signals)) {
        const site = signalSite(topology, place, def);
        if (!site) continue;
        const back = site.behind && linesFromBoundary(place, site.behind, site.ahead, true, site.right)
            .map((line) => walk(line, LOOK_BACK)).find(Boolean);
        if (!back) {
            warnings.push(`${name} の場所を線路から求められません`);
            continue;
        }
        const p = site.point;
        const length = Math.hypot(p.x - back.x, p.z - back.z);
        const heading = [(p.x - back.x) / length, (p.z - back.z) / length];
        const side = opposite.includes(name) ? -lateral : lateral;
        poses.set(name, { x: p.x - heading[1] * side, y: heightAt(db, p), z: p.z + heading[0] * side, heading });
    }
    return { poses, warnings };
}

module.exports = { signalPoses, heightAt };
