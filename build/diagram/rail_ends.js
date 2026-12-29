// 軌道回路の終点から先へ、セグメントDBの線路をたどり、線路が行き止まりになる所を探す。
// 車止めの場所を diagram.toml に書くときの、参考にする。図の線には使わない。
const { nearestOn } = require("./geometry");

const SAME = 1.5;       // 終点と線路の端の差がこれ以下[m]なら、同じ位置とみなす
const ON_TRACK = 0.05;  // 軌道回路の線からこれ以内[m]なら、その上にあるとみなす
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/**
 * @returns {(sections: object[], end: {x, z}) => { state: "same" | "apart" | "through", at?: {x, z}, distance?: number }}
 *   same … 終点が線路の端である / apart … 終点の先に線路の端がある
 *   through … 先に分岐などがあり、線路の端を1つに決められない
 */
function railEndFinder(db) {
    const points = new Map(db.raw_nodes.map((n) => [n.id, n.point]));
    const links = new Map(db.raw_nodes.map((n) => [n.id, []]));
    for (const e of db.raw_edges) {
        links.get(e.start_node_id).push({ to: e.end_node_id, edge: e });
        links.get(e.end_node_id).push({ to: e.start_node_id, edge: e });
    }
    return (sections, end) => {
        let start = null;
        for (const e of db.raw_edges) {
            const near = nearestOn([{ points: [points.get(e.start_node_id), points.get(e.end_node_id)] }], end);
            if (near && (!start || near.d < start.d)) start = { ...near, edge: e };
        }
        if (!start || start.d > SAME) return { state: "through" };
        const covered = (a, b) => nearestOn(sections, { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }).d <= ON_TRACK;

        // 終点から出る線のうち、軌道回路の外へ向かうもの
        const ways = [start.edge.start_node_id, start.edge.end_node_id].flatMap((to) => {
            const first = dist(start.p, points.get(to));
            if (first > 0.01) return [{ to, edge: start.edge, from: start.p, length: first }];
            return links.get(to).filter((l) => l.edge !== start.edge)
                .map((l) => ({ ...l, from: start.p, length: dist(points.get(to), points.get(l.to)) }));
        }).filter((w) => !covered(w.from, points.get(w.to)));
        if (ways.length === 0) return { state: "same", at: end, distance: 0 };
        if (ways.length > 1) return { state: "through" };

        let { to, edge, length } = ways[0];
        const seen = new Set([edge]);
        for (;;) {
            const next = links.get(to).filter((l) => l.edge !== edge);
            if (next.length === 0) return { state: length <= SAME ? "same" : "apart", at: points.get(to), distance: length };
            if (next.length > 1 || seen.has(next[0].edge)) return { state: "through" };
            length += dist(points.get(to), points.get(next[0].to));
            ({ to, edge } = next[0]);
            seen.add(edge);
        }
    };
}

module.exports = { railEndFinder };
