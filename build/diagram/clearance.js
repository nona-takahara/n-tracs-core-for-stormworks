// 車両接触限界標識の位置を、セグメントDBの線形から求める。
// 合流箇所(転てつ器と、転換できない交差)から外へたどり、線路の中心の間隔が distance になる点とする。それより狭い間隔で平行に進むなら、平行が終わる点とする。
const { locate } = require("./survey");
const { routeTo } = require("./layout");

const STEP = 0.25;     // 間隔を測る刻み[m]
const REACH = 500;     // 合流箇所からたどる長さの上限[m]
const LOOK = 10;       // この長さ[m]を進んでも、
const LEVEL = 0.01;    // 間隔の広がりがこれ以下[m]なら、平行とみなす
const outside = { left: "right", right: "left" };
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** 折れ線に沿った長さと、場所を行き来する */
function measure(points) {
    const line = points.filter((p, i) => i === 0 || dist(p, points[i - 1]) > 1e-6);
    const at = [0];
    for (let i = 1; i < line.length; i++) at.push(at[i - 1] + dist(line[i - 1], line[i]));
    const pointAt = (s) => {
        const i = Math.max(1, at.findIndex((v) => v >= s));
        const t = (s - at[i - 1]) / (at[i] - at[i - 1]);
        return { x: line[i - 1].x + (line[i].x - line[i - 1].x) * t, z: line[i - 1].z + (line[i].z - line[i - 1].z) * t };
    };
    /** 線の上で、p にいちばん近い場所 */
    const near = (p) => {
        let best = { d: Infinity, s: 0 };
        for (let i = 1; i < line.length; i++) {
            const [a, b, len] = [line[i - 1], line[i], at[i] - at[i - 1]];
            const t = Math.min(1, Math.max(0, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / len ** 2));
            const d = dist(p, { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
            if (d < best.d) best = { d, s: at[i - 1] + len * t };
        }
        return best;
    };
    /** s から先の点 */
    const from = (s) => [pointAt(s), ...line.filter((_, i) => at[i] > s)];
    return { length: at[at.length - 1], pointAt, near, from };
}

/**
 * 分かれた2本の線の間隔を測り、標識の位置を求める。
 * @returns {{ point: object, s: number[], parallel: boolean } | null} s は、合流箇所から測った、それぞれの線での位置
 */
function clearancePoint(a, b, distance) {
    // どちらの線から測っても同じ場所になるように、2本の線の真ん中から、両方の線へ垂線を下ろす
    const across = (s) => {
        const p = a.pointAt(s);
        const q = b.pointAt(b.near(p).s);
        const middle = { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 };
        const feet = [a.near(middle).s, b.near(middle).s];
        const [f, g] = [a.pointAt(feet[0]), b.pointAt(feet[1])];
        return { gap: dist(f, g), s: feet, point: { x: (f.x + g.x) / 2, z: (f.z + g.z) / 2 } };
    };
    const limit = Math.min(a.length, REACH);
    const count = Math.floor(limit / STEP);
    const gaps = [];
    const gapAt = (i) => (gaps[i] ??= across(i * STEP).gap);
    for (let i = 1; i <= count; i++) {
        if (b.near(a.pointAt(i * STEP)).s >= b.length) return null; // 相手の線が先に終わる
        if (gapAt(i) >= distance) {
            let [low, high] = [(i - 1) * STEP, i * STEP];
            for (let k = 0; k < 30; k++) {
                const mid = (low + high) / 2;
                if (across(mid).gap >= distance) high = mid;
                else low = mid;
            }
            return { ...across(high), parallel: false };
        }
        const ahead = i + LOOK / STEP;
        if (ahead <= count && Math.max(...Array.from({ length: LOOK / STEP }, (_, k) => gapAt(i + k + 1))) - gapAt(i) <= LEVEL) return { ...across(i * STEP), parallel: true };
    }
    return null;
}

/**
 * すべての転てつ器と、転換できない交差の左右について、標識の位置を求める。
 * @returns {{ marks: object[], warnings: string[] }} marks の sw は転てつ器(交差なら null)、label は場所の呼び名、legs は、分かれた線ごとの { ids: たどる軌道回路, s: 標識の位置, near: 場所から位置を求める関数 }
 */
function clearanceMarks(topology, tracks, signals, distance) {
    const place = locate(topology, tracks, signals);
    const lines = [...place.routes].map(([key, points]) => {
        const [left, id, right] = JSON.parse(key);
        return { left, id, right, points };
    });
    const reversed = (id, side, nb) => routeTo(topology.nodes.get(id), side, nb).filter((p) => p.t !== "normal").length;
    const legOf = (id, side, first, start) => {
        const ids = [];
        const points = [];
        let [current, from, next, length] = [id, undefined, first, 0];
        while (current !== undefined && length < REACH && !ids.includes(current)) {
            const line = lines.find((l) => l.id === current && l[side] === (next ?? null) && (from === undefined || l[outside[side]] === from));
            if (!line) break;
            let part = side === "right" ? line.points : [...line.points].reverse();
            if (from === undefined) {
                const whole = measure(part);
                part = whole.from(whole.near(start).s);
            }
            ids.push(current);
            points.push(...part);
            length += part.slice(1).reduce((sum, p, i) => sum + dist(p, part[i]), 0);
            [from, current] = [current, next];
            if (current === undefined) break;
            // その先で分かれるときは、定位の側へたどる
            const group = topology.nodes.get(current).groups.find((g) => g[outside[side]].includes(from));
            next = [...(group?.[side] || [])].sort((p, q) => reversed(current, side, p) - reversed(current, side, q))[0];
        }
        return points.length > 1 ? { ids, ...measure(points) } : null;
    };

    const marks = [];
    const warnings = [];
    const add = (id, side, sw, label, start, firsts) => {
        const legs = start ? firsts.map((nb) => legOf(id, side, nb, start)) : [];
        const found = legs.length === 2 && legs.every(Boolean) && clearancePoint(legs[0], legs[1], distance);
        if (!found) return warnings.push(`${label}の車両接触限界標識の位置を、線形から求められません`);
        marks.push({
            id, side, sw, label, point: found.point, parallel: found.parallel,
            legs: legs.map((leg, i) => ({ ids: leg.ids, s: found.s[i], near: leg.near, borders: bordersOf(leg, side, place) })),
        });
    };
    topology.nodes.forEach((n, id) => {
        for (const side of ["left", "right"]) {
            const leaf = (tree) => (tree.leaf ? tree.leaf : tree.unknown ? tree.unknown[0] : leaf(tree.normal));
            const visit = (tree) => {
                if (!tree || tree.leaf || tree.unknown) return;
                visit(tree.normal);
                visit(tree.reverse);
                add(id, side, tree.sw, `${tree.sw}(${id} の側)`, place.points.get(tree), [tree.normal, tree.reverse].map(leaf));
            };
            n.turnouts[side].forEach(visit);
            if (n.groups.length === 2) {
                const firsts = n.groups.map((g, i) => (n.turnouts[side][i] ? leaf(n.turnouts[side][i]) : undefined));
                add(id, side, null, `${id} の交差の${side === "left" ? "左" : "右"}側`, place.crossings.get(id), firsts);
            }
        }
    });
    return { marks, warnings };
}

/** 分かれた線の上にある、軌道回路の境界の位置 */
function bordersOf(leg, side, place) {
    return leg.ids.slice(1).map((id, i) => {
        const pair = side === "right" ? [leg.ids[i], id] : [id, leg.ids[i]];
        return { pair, s: leg.near(place.edges.get(JSON.stringify(pair))).s };
    });
}

module.exports = { clearanceMarks, clearancePoint, measure };
