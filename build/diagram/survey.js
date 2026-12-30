// セグメントDBの線形から、略図の「点」(軌道回路の境目・転てつ器・平面交差・線路の端)の実際の場所を求め、
// 1本の基準の線に沿った並び順を付ける。求めた座標は、並べる順だけに使う。
const SNAP = 1.5; // 端どうしがこの距離[m]以内なら、つながっているとみなす
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });

/** 点から線分へ下ろした垂線の足 */
function foot(p, a, b) {
    const len2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2;
    const t = len2 ? Math.min(1, Math.max(0, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / len2)) : 0;
    const q = lerp(a, b, t);
    return { t, q, d: dist(p, q) };
}

/** 軌道回路の区間をつないだ網。区間の端どうしが SNAP 以内なら、同じ頂点にする */
class Net {
    constructor(sections) {
        this.points = [];
        this.links = [];
        const corners = [];
        const corner = (p) => {
            let i = corners.find((c) => dist(this.points[c], p) <= SNAP);
            if (i === undefined) corners.push((i = this.add(p)));
            return i;
        };
        for (const s of sections) {
            const ids = s.points.map((p, i) => (i === 0 || i === s.points.length - 1 ? corner(p) : this.add(p)));
            for (let i = 1; i < ids.length; i++) if (ids[i] !== ids[i - 1]) this.link(ids[i - 1], ids[i]);
        }
    }
    add(p) {
        this.links.push(new Set());
        return this.points.push({ x: p.x, z: p.z }) - 1;
    }
    link(a, b) {
        this.links[a].add(b);
        this.links[b].add(a);
    }
    tips() {
        return this.points.map((_, i) => i).filter((i) => this.links[i].size === 1);
    }
    nearest(p) {
        let best = null;
        this.links.forEach((set, a) => set.forEach((b) => {
            if (a > b) return;
            const f = foot(p, this.points[a], this.points[b]);
            if (!best || f.d < best.d) best = { ...f, a, b };
        }));
        return best;
    }
    /** 網の上の、p にいちばん近い場所を頂点にして返す */
    pin(p) {
        const near = this.nearest(p);
        for (const i of [near.a, near.b]) if (dist(this.points[i], near.q) < 0.01) return i;
        const i = this.add(near.q);
        this.links[near.a].delete(near.b);
        this.links[near.b].delete(near.a);
        this.link(near.a, i);
        this.link(i, near.b);
        return i;
    }
    path(from, to) {
        const cost = new Map([[from, 0]]);
        const back = new Map();
        const open = new Set([from]);
        while (open.size) {
            const v = [...open].reduce((x, y) => (cost.get(y) < cost.get(x) ? y : x));
            if (v === to) break;
            open.delete(v);
            for (const n of this.links[v]) {
                const c = cost.get(v) + dist(this.points[v], this.points[n]);
                if (cost.has(n) && cost.get(n) <= c) continue;
                cost.set(n, c);
                back.set(n, v);
                open.add(n);
            }
        }
        if (!cost.has(to)) return null;
        const path = [to];
        while (path[0] !== from) path.unshift(back.get(path[0]));
        return path;
    }
}

const edgeKey = (l, r) => JSON.stringify([l, r]);

/** 図の点の、実際の場所を求める。分からない点は入れない */
function locate(topology, tracks, signals, findRailEnd) {
    const nets = new Map();
    for (const id of topology.nodes.keys()) if (tracks.has(id)) nets.set(id, new Net(tracks.get(id).sections));
    const place = { edges: new Map(), points: new Map(), crossings: new Map(), ends: new Map(), railEnds: new Map(), routes: new Map() };

    // 境目は、列車が次に入る軌道回路の始まり。手前の軌道回路が、その先まで重なっていることがある
    for (const e of topology.edges) {
        const [l, r] = [nets.get(e.left), nets.get(e.right)];
        if (!l || !r) continue;
        const right = [...e.by].some((name) => signals[name].direction === "right");
        const [ahead, behind] = right ? [r, l] : [l, r];
        const touching = (net, other) => net.tips().map((i) => net.points[i]).map((p) => ({ p, d: other.nearest(p).d })).filter((c) => c.d <= SNAP);
        const near = [touching(ahead, behind), touching(behind, ahead)].find((c) => c.length > 0);
        if (!near) continue;
        const goal = (net, p) => Math.min(...net.tips().map((i) => dist(net.points[i], p)));
        const other = near.length > 1 ? near.sort((a, b) => goal(behind, a.p) - goal(behind, b.p)) : near;
        place.edges.set(edgeKey(e.left, e.right), other[0].p);
    }

    topology.nodes.forEach((n, id) => {
        const net = nets.get(id);
        if (!net) return;
        const at = (side, nb) => {
            const p = place.edges.get(side === "left" ? edgeKey(nb, id) : edgeKey(id, nb));
            return p && net.pin(p);
        };
        const known = (side) => new Map([...n[side]].map((nb) => [nb, at(side, nb)]).filter(([, v]) => v !== undefined));
        const pins = { left: known("left"), right: known("right") };
        // つながる相手のない側は、残った端のうち、いちばん遠いもの
        for (const side of ["left", "right"]) {
            const other = pins[side === "left" ? "right" : "left"];
            if (n[side].size > 0 || other.size === 0) continue;
            const from = [...other.values()][0];
            const far = net.tips().filter((i) => !other.has(i)).map((i) => ({ i, d: dist(net.points[i], net.points[from]) })).sort((a, b) => b.d - a.d)[0];
            if (!far) continue;
            pins[side].set(null, far.i);
            const key = JSON.stringify([id, side]);
            place.ends.set(key, net.points[far.i]);
            if (findRailEnd && !n.continues?.[side]) place.railEnds.set(key, findRailEnd(tracks.get(id).sections, net.points[far.i]));
        }
        const routeOf = (l, r) => {
            const path = net.path(l, r);
            return path && path.map((i) => net.points[i]);
        };

        const lines = [];
        n.groups.forEach((g, gi) => {
            const sides = { left: g.left.length ? g.left : [null], right: g.right.length ? g.right : [null] };
            const routes = sides.left.flatMap((l) => sides.right.map((r) => [pins.left.get(l), pins.right.get(r), l, r]))
                .filter(([l, r]) => l !== undefined && r !== undefined);
            for (const [l, r, a, b] of routes) {
                const line = routeOf(l, r);
                if (line) place.routes.set(JSON.stringify([a, id, b]), line);
            }
            if (routes[0]) lines[gi] = routeOf(routes[0][0], routes[0][1]);
            for (const side of ["left", "right"]) {
                const root = [...sides[side === "left" ? "right" : "left"]].map((nb) => pins[side === "left" ? "right" : "left"].get(nb)).find((v) => v !== undefined);
                const visit = (tree) => {
                    if (!tree || tree.leaf || tree.unknown || root === undefined) return;
                    const leaf = (t) => (t.leaf ? t.leaf : t.unknown ? t.unknown[0] : leaf(t.normal));
                    const [p, q] = [tree.normal, tree.reverse].map((t) => {
                        const pin = pins[side].get(leaf(t));
                        return pin === undefined ? null : net.path(root, pin);
                    });
                    if (p && q) {
                        // 2本の道が分かれる最後の共通の点が、転てつ器の場所
                        let i = 0;
                        while (i + 1 < Math.min(p.length, q.length) && p[i + 1] === q[i + 1]) i++;
                        place.points.set(tree, net.points[p[i]]);
                    }
                    visit(tree.normal);
                    visit(tree.reverse);
                };
                visit(n.turnouts[side][gi]);
            }
        });
        if (lines.length === 2 && lines[0] && lines[1]) {
            const hit = intersection(lines[0], lines[1]);
            if (hit) place.crossings.set(id, hit);
        }
    });
    return place;
}

function intersection(a, b) {
    for (let i = 1; i < a.length; i++) for (let j = 1; j < b.length; j++) {
        const [p, q, r, s] = [a[i - 1], a[i], b[j - 1], b[j]];
        const d = (q.x - p.x) * (s.z - r.z) - (q.z - p.z) * (s.x - r.x);
        if (d === 0) continue;
        const t = ((r.x - p.x) * (s.z - r.z) - (r.z - p.z) * (s.x - r.x)) / d;
        const u = ((r.x - p.x) * (q.z - p.z) - (r.z - p.z) * (q.x - p.x)) / d;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return lerp(p, q, t);
    }
    return null;
}

/** 折れ線に沿って測る物差し。両端の外は、端の向きのまま伸ばして測る */
function ruler(line) {
    const at = [0];
    for (let i = 1; i < line.length; i++) at.push(at[i - 1] + dist(line[i - 1], line[i]));
    return (p) => {
        let best = null;
        for (let i = 1; i < line.length; i++) {
            const [a, b] = [line[i - 1], line[i]];
            const len = at[i] - at[i - 1];
            if (len === 0) continue;
            const f = foot(p, a, b);
            if (best && f.d >= best.d) continue;
            const along = ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / len;
            const open = (i === 1 && along < 0) || (i === line.length - 1 && along > len);
            best = { d: f.d, s: at[i - 1] + (open ? along : f.t * len) };
        }
        return best;
    };
}

/** 基準の線にする、軌道回路のひと続き(chain)の線形 */
function reference(chain, topology, place) {
    const line = [];
    chain.forEach((id, i) => {
        const n = topology.nodes.get(id);
        const l = i > 0 ? chain[i - 1] : ([...n.left][0] ?? null);
        const r = i + 1 < chain.length ? chain[i + 1] : ([...n.right][0] ?? null);
        line.push(...(place.routes.get(JSON.stringify([l, id, r])) || []));
    });
    return line.filter((p, i) => i === 0 || dist(p, line[i - 1]) > 0.001);
}

module.exports = { locate, ruler, reference, edgeKey };
