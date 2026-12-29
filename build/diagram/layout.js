// 軌道回路のつながりから、略図の列(左右)と段(上下)を決める。
// 列は signal.toml の並びの順だけを表し、距離は表さない。
// 段は signal.toml にない。線形のデータがなければ、右向きの線を上に置き、線の交わりが少なくなるように選ぶ。
const { pointPath } = require("./topology");

const MARGIN = 50; // 同じ段に並べる線の間と、斜めの線のまわりに空ける幅

/** 左右の位置を決める。どの軌道回路も widthOf(id) 以上の幅を持ち、余った長さは並んだ軌道回路で分け合う */
function assignColumns(nodes, widthOf) {
    const order = [];
    const state = new Map();
    const visit = (id, trail) => {
        if (state.get(id) === "done") return;
        if (state.get(id) === "open") {
            throw new Error(`軌道回路の並びが輪になっていて、左右に並べられません: ${[...trail.slice(trail.indexOf(id)), id].join(" → ")}`);
        }
        state.set(id, "open");
        nodes.get(id).left.forEach((p) => visit(p, [...trail, id]));
        state.set(id, "done");
        order.push(id);
    };
    nodes.forEach((_, id) => visit(id, []));

    const x = new Map();
    const low = (id) => Math.max(...[...nodes.get(id).left].map((p) => x.get(p) + widthOf(p)));
    const high = (id) => Math.min(...[...nodes.get(id).right].map((r) => x.get(r))) - widthOf(id);
    for (const id of order) x.set(id, nodes.get(id).left.size ? low(id) : 0);
    for (let i = 0; i < 1000; i++) {
        for (const id of order) {
            const { left, right } = nodes.get(id);
            if (left.size && right.size) x.set(id, (low(id) + high(id)) / 2);
            else if (right.size) x.set(id, high(id));
            else if (left.size) x.set(id, low(id));
        }
    }
    const min = Math.min(...x.values());
    const span = new Map();
    for (const id of order) {
        // 手前の軌道回路が先に終わるときは、そこまで左へ延ばして、すき間を作らない
        const from = nodes.get(id).left.size ? Math.max(...[...nodes.get(id).left].map((p) => span.get(p).to)) : x.get(id) - min;
        const to = nodes.get(id).right.size ? Math.min(...[...nodes.get(id).right].map((r) => x.get(r))) - min : x.get(id) - min + widthOf(id);
        span.set(id, { from: Math.round(from), to: Math.round(to) });
    }
    return span;
}

/** その側のつながり先へ行くときに通る転てつ器 */
function routeTo(n, side, neighbor) {
    for (const tree of n.turnouts[side]) {
        const path = pointPath(tree, neighbor);
        if (path) return path;
    }
    return [];
}

function buildChains(nodes) {
    const reversed = (id, side, nb) => routeTo(nodes.get(id), side, nb).filter((p) => p.t !== "normal").length;
    const cost = (a, b) => reversed(a, "right", b) + reversed(b, "left", a);
    const groupCost = (n, g) =>
        g.left.reduce((s, l) => s + cost(l, n.id), 0) + g.right.reduce((s, r) => s + cost(n.id, r), 0);
    const main = new Map();
    nodes.forEach((n, id) => {
        const costs = n.groups.map((g) => groupCost(n, g));
        main.set(id, costs.indexOf(Math.min(...costs)));
    });
    const prefer = (id, side) => {
        const n = nodes.get(id);
        const list = n.groups[main.get(id)][side];
        const key = (nb) => (side === "right" ? cost(id, nb) : cost(nb, id));
        return [...list].sort((a, b) => key(a) - key(b))[0];
    };
    const chains = [];
    const chainOfNode = new Map();
    nodes.forEach((_, id) => {
        const p = prefer(id, "left");
        if (p !== undefined && prefer(p, "right") === id) return;
        const chain = [];
        for (let cur = id; cur !== undefined; ) {
            chain.push(cur);
            chainOfNode.set(cur, chains.length);
            const next = prefer(cur, "right");
            cur = next !== undefined && prefer(next, "left") === cur ? next : undefined;
        }
        chains.push(chain);
    });
    return { chains, chainOfNode, main };
}

function assignLanes(topology, span, signals, chainOfSignal, { above = [], compare = null } = {}) {
    const { nodes, edges } = topology;
    const { chains, chainOfNode, main } = buildChains(nodes);
    const range = chains.map((c) => ({ from: span.get(c[0]).from, to: span.get(c[c.length - 1]).to }));
    const vote = chains.map(() => 0);
    for (const def of Object.values(signals)) {
        const tracks = new Set(chainOfSignal(def).map((t) => chainOfNode.get(t)));
        if (tracks.size === 1) vote[[...tracks][0]] += def.direction === "right" ? 1 : -1;
    }
    for (const pair of above) {
        for (const id of pair) if (!nodes.has(id)) throw new Error(`above の '${id}' は signal.toml の軌道回路にありません`);
        if (chainOfNode.get(pair[0]) === chainOfNode.get(pair[1])) throw new Error(`above の '${pair[0]}' と '${pair[1]}' は一続きの線なので、上下に分けられません`);
    }
    // 実際の線形が分かるときは、並んで走る線どうしの左右をそのまま上下にする
    const side = chains.map(() => chains.map(() => 0));
    if (compare) {
        chains.forEach((a, i) => chains.forEach((b, j) => {
            if (i === j) return;
            for (const x of a) for (const y of b) {
                const [p, q] = [span.get(x), span.get(y)];
                if (p.from <= q.to && q.from <= p.to) side[i][j] += compare(x, y);
            }
        }));
    }
    const slants = edges.filter((e) => chainOfNode.get(e.left) !== chainOfNode.get(e.right));
    const overlap = (a, b) => a.from < b.to && b.from < a.to;

    const costOf = (lane) => {
        let cost = 0;
        for (let i = 0; i < chains.length; i++) {
            for (let j = i + 1; j < chains.length; j++) {
                const near = { from: range[i].from - MARGIN, to: range[i].to + MARGIN };
                if (lane[i] === lane[j] && overlap(near, range[j])) cost += 100000;
                const seen = side[i][j] - side[j][i];
                if (seen !== 0 && seen * (lane[j] - lane[i]) < 0) cost += 500;
                if (seen === 0 && overlap(range[i], range[j]) && (vote[i] - vote[j]) * (lane[i] - lane[j]) > 0 && vote[i] * vote[j] < 0) cost += 50;
            }
        }
        for (const [a, b] of above) if (lane[chainOfNode.get(a)] >= lane[chainOfNode.get(b)]) cost += 10000;
        for (const e of slants) {
            const [a, b] = [lane[chainOfNode.get(e.left)], lane[chainOfNode.get(e.right)]];
            cost += Math.abs(a - b) * 2;
            const zone = { from: span.get(e.left).to - MARGIN, to: span.get(e.right).from + MARGIN };
            chains.forEach((_, i) => {
                if (lane[i] > Math.min(a, b) && lane[i] < Math.max(a, b) && overlap(zone, range[i])) cost += 20;
            });
        }
        nodes.forEach((n, id) => {
            const own = lane[chainOfNode.get(id)];
            n.groups.forEach((g, i) => {
                if (i === main.get(id)) return;
                for (const l of g.left) for (const r of g.right) {
                    if ((lane[chainOfNode.get(l)] - own) * (lane[chainOfNode.get(r)] - own) >= 0) cost += 30;
                }
            });
        });
        return cost;
    };

    // 1本ずつ、または2本の組で動かして、これ以上よくならないところまで進める
    const lane = chains.map((_, i) => i);
    const size = chains.length;
    let best = costOf(lane);
    const attempt = (moves) => {
        const old = moves.map(([i]) => lane[i]);
        moves.forEach(([i, v]) => (lane[i] = v));
        const cost = costOf(lane);
        if (cost < best) return (best = cost), true;
        moves.forEach(([i], k) => (lane[i] = old[k]));
        return false;
    };
    for (let improved = true; improved; ) {
        improved = false;
        for (let i = 0; i < size; i++) for (let v = -size; v <= size; v++) improved = attempt([[i, v]]) || improved;
        if (improved) continue;
        for (let i = 0; i < size; i++) for (let j = i + 1; j < size; j++) {
            const [a, b] = [lane[i], lane[j]];
            for (let d = -3; d <= 3; d++) for (let e = -3; e <= 3; e++) improved = attempt([[i, a + d], [j, b + e]]) || improved;
        }
    }
    for (const [a, b] of above) {
        if (lane[chainOfNode.get(a)] >= lane[chainOfNode.get(b)]) throw new Error(`above の指定どうしが食い違っています: '${a}' を '${b}' の上に置けません`);
    }
    const levels = [...new Set(lane)].sort((x, y) => x - y);
    return { laneOf: (id) => levels.indexOf(lane[chainOfNode.get(id)]), laneCount: levels.length, main };
}

module.exports = { assignColumns, assignLanes, routeTo };
