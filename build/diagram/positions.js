// 略図の左右の位置を決める。
// needs は、軌道回路ごとに要る幅:
//   nameWidth(id) 名前  minWidth(id) 手動補正  trackEnd(id) 行き止まりに書かれた車止め
//   ahead(id, side) side 側の境界に立ち、この軌道回路の中へ向かって描かれる信号機の長さ
//   schematicPositions … signal.toml の並びだけから決める
//   surveyedPositions  … セグメントDBの線形で分かった並び順に合わせる。縮尺は表さず、順番だけを合わせる
// どちらも同じ形の結果を返すので、図を組み立てる側は区別しない。
const { assignColumns, buildChains, routeTo } = require("./layout");
const { locate, ruler, reference, edgeKey } = require("./survey");
const { METRICS } = require("./symbols");

const PLAIN = 100;      // 分岐のない軌道回路の最小の幅
const POINT = 55;       // 軌道回路の端から転てつ器まで
const POINT_STEP = 50;  // 続く転てつ器どうしの間
const SLANT = 40;       // 信号機の先で、斜めに渡る線の最小の幅
const STOP_GAP = 30;    // 軌道回路の終点から、その先の車止めまで
const SIGN_ROOM = 17;   // 車止めの先に、車止標識を置く幅

const depthOf = (tree) => (!tree || tree.leaf ? 0 : tree.unknown ? 1 : 1 + Math.max(depthOf(tree.normal), depthOf(tree.reverse)));
/** 境界から転てつ器までの幅。信号機と、その先で斜めに渡る線が入るだけ空ける */
const pointGap = (room, least, cross = false) => Math.max(least, room ? room + SLANT * (cross ? 2 : 1) : 0);
/** 隣の軌道回路の側にも転てつ器があり、2つの転てつ器の間を渡る線があるか */
const crossesOver = (nodes, id, side) => [...nodes.get(id)[side]].some((nb) => routeTo(nodes.get(id), side, nb).some((p) => p.t === "reverse")
    && routeTo(nodes.get(nb), side === "left" ? "right" : "left", id).some((p) => p.t === "reverse"));

/** 車止めの位置。終点の先にあるときは、STOP_GAP だけ離す */
const stopX = (x, side, { stop }) => (stop === "at" ? x : x + (side === "left" ? -STOP_GAP : STOP_GAP));
/** 線路が占める範囲。終点の先の車止めと、その標識まで含める */
const withStops = (topology, span, trackEnd) => new Map([...span].map(([id, { from, to }]) => {
    const n = topology.nodes.get(id);
    const end = trackEnd(id);
    const tail = end ? (end.stop === "beyond" ? STOP_GAP : 0) + (end.sign ? SIGN_ROOM : 0) : 0;
    const at = (side) => (n[side].size > 0 || n.stub ? 0 : n.continues?.[side] ? METRICS.leaving : tail);
    return [id, { from: from - at("left"), to: to + at("right") }];
}));

function schematicPositions(topology, { nameWidth, minWidth, trackEnd, ahead }) {
    const { nodes } = topology;
    const crossing = (n) => n.groups.length > 1;
    const extent = (id, side) => {
        const d = Math.max(0, ...nodes.get(id).turnouts[side].map(depthOf));
        return d ? pointGap(ahead(id, side), POINT, crossesOver(nodes, id, side)) + POINT_STEP * (d - 1) : 0;
    };
    const span = assignColumns(nodes, (id) => {
        const n = nodes.get(id);
        const [l, r] = [extent(id, "left"), extent(id, "right")];
        if (n.stub && l + r === 0) return METRICS.leaving;
        const room = nameWidth(id) + 24;
        const [a, b] = [ahead(id, "left"), ahead(id, "right")];
        return Math.max(PLAIN, minWidth(id), l + room + r, a + 20 + r, l + b + 20, crossing(n) ? room * 2 + 20 + a + b : 0);
    });
    return {
        span,
        endX: (id, side) => (side === "left" ? span.get(id).from : span.get(id).to),
        edgeX: (left) => span.get(left).to,
        pointX: (id, side, tree, depth) => {
            const at = extent(id, side) - depth * POINT_STEP;
            return side === "left" ? span.get(id).from + at : span.get(id).to - at;
        },
        /** まっすぐ引いた線が、この軌道回路の外や名前の上で交わるときだけ、交わる場所を寄せる */
        crossX: (id, straight) => {
            const { from, to } = span.get(id);
            return Math.min(Math.max(straight, from + 10 + ahead(id, "left")), Math.max(from + 10, to - nameWidth(id) - 30 - ahead(id, "right")));
        },
        nameX: (id) => {
            const n = nodes.get(id);
            const { from, to } = span.get(id);
            return crossing(n) ? to - nameWidth(id) / 2 - 12 : (from + extent(id, "left") + to - extent(id, "right")) / 2;
        },
        extent: withStops(topology, span, trackEnd),
        marks: [],
        railEnd: () => ({ state: "unknown" }),
        warnings: [],
    };
}

const SAME = 2.5;       // 並び順の差がこれ以下[m]の点は、同じ位置にそろえる
const FAR = 100;        // 基準の線からこれより離れた点[m]は、自分の線に沿って測る
const GAP = { edgePoint: 45, pointPoint: 45, crossing: 40, order: 12, mark: 15, markPoint: 24, markStart: 45 };
const TOUCH = 0.05;     // 標識と境界の差がこれ以下[m]なら、同じ位置とみなす

function surveyedPositions(topology, { nameWidth, minWidth, trackEnd, ahead, marks = [], markGap = () => ({}), keep = [], overlaps = [] }, tracks, signals, findRailEnd) {
    const { nodes, edges } = topology;
    const place = locate(topology, tracks, signals, findRailEnd);
    const { chains, chainOfNode, main } = buildChains(nodes);

    // 図の点に番号を付ける
    const events = [];
    const add = (name, at) => events.push({ name, at }) - 1;
    const edgeEvent = new Map(edges.map((e) => [edgeKey(e.left, e.right), add(`${e.left} と ${e.right} の境目`, place.edges.get(edgeKey(e.left, e.right)))]));
    const endEvent = new Map();
    const pointEvent = new Map();
    const crossEvent = new Map();
    nodes.forEach((n, id) => {
        for (const side of ["left", "right"]) {
            const key = JSON.stringify([id, side]);
            if (n[side].size === 0) endEvent.set(key, add(`${id} の端`, n.stub ? undefined : place.ends.get(key)));
            const visit = (tree) => {
                if (!tree || tree.leaf) return;
                pointEvent.set(tree, add(`${id} の ${tree.sw || "分岐"}`, place.points.get(tree)));
                if (tree.unknown) return;
                visit(tree.normal);
                visit(tree.reverse);
            };
            n.turnouts[side].forEach(visit);
        }
        if (n.groups.length > 1) crossEvent.set(id, add(`${id} の交差`, place.crossings.get(id)));
    });
    const borderOf = (id, side, nb) => (nb === null ? endEvent.get(JSON.stringify([id, side])) : edgeEvent.get(side === "left" ? edgeKey(nb, id) : edgeKey(id, nb)));

    // 1本の道の上にある点を、左から順に並べる
    const treePath = (tree, nb) => {
        if (!tree || tree.leaf) return tree && tree.leaf === nb ? [] : nb === null ? [] : null;
        if (tree.unknown) return tree.unknown.includes(nb) ? [tree] : null;
        for (const t of [tree.normal, tree.reverse]) {
            const rest = treePath(t, nb);
            if (rest) return [tree, ...rest];
        }
        return null;
    };
    const pathsOf = (id, gi) => {
        const n = nodes.get(id);
        const g = n.groups[gi];
        const list = (side) => (g[side].length ? g[side] : [null]);
        return list("left").flatMap((l) => list("right").map((r) => [
            borderOf(id, "left", l),
            ...(treePath(n.turnouts.left[gi], l) || []).map((t) => pointEvent.get(t)).reverse(),
            ...(crossEvent.has(id) ? [crossEvent.get(id)] : []),
            ...(treePath(n.turnouts.right[gi], r) || []).map((t) => pointEvent.get(t)),
            borderOf(id, "right", r),
        ]));
    };

    /** 名前を書ける範囲。まっすぐな線の上にある点だけを、左から順に並べる */
    const straight = (id) => {
        const chain = chains[chainOfNode.get(id)];
        const i = chain.indexOf(id);
        const g = nodes.get(id).groups[main.get(id)];
        const [l, r] = [chain[i - 1] ?? g.left[0] ?? null, chain[i + 1] ?? g.right[0] ?? null];
        const lefts = g.left.length ? g.left : [null];
        const rights = g.right.length ? g.right : [null];
        const path = [...pathsOf(id, main.get(id))[lefts.indexOf(l) * rights.length + rights.indexOf(r)]];
        // 段の外から入る側は、転てつ器から先だけがまっすぐな線になる
        if (path.length > 2 && chain[i - 1] === undefined && l !== null && kind.get(path[1]) === "point") path.shift();
        if (path.length > 2 && chain[i + 1] === undefined && r !== null && kind.get(path[path.length - 2]) === "point") path.pop();
        return path;
    };
    const kind = new Map();
    pointEvent.forEach((v) => kind.set(v, "point"));
    crossEvent.forEach((v) => kind.set(v, "cross"));

    // 車両接触限界標識。分かれた線のそれぞれで、境界や転てつ器との前後を線形のとおりに守る
    const positionOf = new Map();
    edgeEvent.forEach((e, key) => positionOf.set(e, place.edges.get(key)));
    endEvent.forEach((e, key) => positionOf.set(e, nodes.get(JSON.parse(key)[0]).stub ? undefined : place.ends.get(key)));
    pointEvent.forEach((e, tree) => positionOf.set(e, place.points.get(tree)));
    crossEvent.forEach((e, id) => positionOf.set(e, place.crossings.get(id)));
    /** 転てつ器から、分かれた線に沿って出会う点を、順に並べる。図に描かない所で終わる */
    const eventsAlong = (mark, tree, leg) => {
        const list = [];
        const toRight = mark.side === "right";
        for (let j = 0; j < leg.ids.length && nodes.has(leg.ids[j]); j++) {
            const id = leg.ids[j];
            const from = leg.ids[j - 1];
            const gi = Math.max(0, nodes.get(id).groups.findIndex((g) => from === undefined ? true : g[toRight ? "left" : "right"].includes(from)));
            const group = j > 0 ? gi : tree ? nodes.get(id).turnouts[mark.side].findIndex((t) => t && holds(t, tree)) : nodes.get(id).groups.findIndex((g) => g[mark.side].includes(leg.ids[1]));
            if (group < 0) break;
            const g = nodes.get(id).groups[group];
            const [lefts, rights] = [g.left.length ? g.left : [null], g.right.length ? g.right : [null]];
            const next = (toRight ? rights : lefts).includes(leg.ids[j + 1]) ? leg.ids[j + 1] : (toRight ? rights : lefts)[0];
            const back = from ?? (toRight ? lefts : rights)[0];
            const path = [...pathsOf(id, group)[lefts.indexOf(toRight ? back : next) * rights.length + rights.indexOf(toRight ? next : back)]];
            if (!toRight) path.reverse();
            list.push(...(j === 0 ? path.slice(path.indexOf(tree ? pointEvent.get(tree) : crossEvent.get(id))) : path.slice(1)));
            if (next !== leg.ids[j + 1]) break;
        }
        return list;
    };
    const placed = [];
    const markRules = [];
    for (const mark of marks) {
        const tree = mark.sw === null ? null : nodes.get(mark.id)?.turnouts[mark.side].map((t) => findTree(t, mark.sw)).find(Boolean);
        if (mark.sw === null ? !crossEvent.has(mark.id) : !tree) continue;
        const around = mark.legs.map((leg) => {
            const owner = new Map(); // 点 → その点を、合流箇所と反対の端に持つ軌道回路
            const list = eventsAlong(mark, tree, leg);
            leg.ids.forEach((id, j) => {
                const e = leg.ids[j + 1] && edgeEvent.get(mark.side === "right" ? edgeKey(id, leg.ids[j + 1]) : edgeKey(leg.ids[j + 1], id));
                if (e !== undefined) owner.set(e, id);
            });
            const at = list.map((e, i) => (i === 0 ? 0 : positionOf.get(e) ? leg.near(positionOf.get(e)).s : Infinity));
            const after = at.findIndex((s) => s > leg.s + TOUCH);
            const before = at.findLastIndex((s) => s < leg.s - TOUCH);
            return after < 0 ? null : { before: list[before], after: list[after], start: before === 0, track: owner.get(list[after]) };
        });
        if (around.some((a) => a === null)) continue; // 標識の所まで、図に線がない
        const event = add(`${mark.label}の標識`, mark.point);
        const link = (near, far, gap) => markRules.push(mark.side === "right" ? [near, far, gap] : [far, near, gap]);
        const { width = 0, clear = false } = markGap(mark);
        for (const { before, after, start, track } of around) {
            // clear なら、外側の境界に立ってこちらへ向く信号機を避ける
            const room = clear && track !== undefined ? ahead(track, mark.side) : 0;
            link(before, event, start ? Math.max(GAP.markStart, width) : kind.has(before) ? GAP.markPoint : GAP.mark);
            link(event, after, kind.has(after) ? GAP.markPoint : GAP.mark + room);
        }
        placed.push({ mark, tree, event });
    }

    // 行き止まりを回り込むホームが、自分の軌道回路からはみ出さないだけの幅を、終点の手前に空ける
    for (const { track, end, side, gap } of keep) {
        const [own, dead] = [borderOf(track, side, nodes.get(track).groups[main.get(track)][side][0] ?? null), endEvent.get(JSON.stringify([end, side]))];
        if (own !== undefined && dead !== undefined) markRules.push(side === "left" ? [own, dead, gap] : [dead, own, gap]);
    }

    // 2本の軌道回路が重なる範囲を、少なくとも gap だけ空ける。それぞれの左の端から、もう一方の右の端までを離す
    for (const { tracks: pair, gap } of overlaps) {
        const border = (id, side) => borderOf(id, side, nodes.get(id).groups[main.get(id)][side][0] ?? null);
        for (const [a, b] of [pair, [...pair].reverse()]) {
            const [from, to] = [border(a, "left"), border(b, "right")];
            if (from !== undefined && to !== undefined) markRules.push([from, to, gap]);
        }
    }

    const order = orderEvents(events, topology, place, chains, pathsOf, markRules);

    // 点の間に空ける幅
    const rules = [...markRules];
    const gapOf = (id, path, i) => {
        const kinds = [kind.get(path[i - 1]), kind.get(path[i])];
        const signals = Math.max(i === 1 ? ahead(id, "left") : 0, i === path.length - 1 ? ahead(id, "right") : 0);
        if (kinds.includes("cross")) return pointGap(signals, GAP.crossing);
        if (kinds[0] && kinds[1]) return GAP.pointPoint;
        if (kinds[0] || kinds[1]) return pointGap(signals, GAP.edgePoint);
        return nodes.get(id).stub ? METRICS.leaving : Math.max(PLAIN, signals + 20);
    };
    nodes.forEach((n, id) => {
        n.groups.forEach((_, gi) => pathsOf(id, gi).forEach((path) => {
            for (let i = 1; i < path.length; i++) rules.push([path[i - 1], path[i], gapOf(id, path, i)]);
            if (gi === main.get(id)) rules.push([path[0], path[path.length - 1], Math.max(0, minWidth(id))]);
        }));
        if (n.stub) return;
        // 名前は、実際にいちばん長く空いている所に書く。斜めの線が来る転てつ器や交差からは、少し離す
        const path = straight(id);
        const lengths = path.slice(1).map((e, i) => (order.s[e] === null || order.s[path[i]] === null ? 0 : order.s[e] - order.s[path[i]]));
        const slot = lengths.indexOf(Math.max(...lengths));
        const [from, to] = [path[slot], path[slot + 1]];
        rules.push([from, to, nameWidth(id) + 20 + 24 * [from, to].filter((e) => kind.has(e)).length]);
    });

    const x = solve(events.length, rules, order.groups);
    const span = new Map();
    nodes.forEach((n, id) => {
        const all = n.groups.flatMap((_, gi) => pathsOf(id, gi).flat()).map((e) => x[e]);
        span.set(id, { from: Math.min(...all), to: Math.max(...all) });
    });
    return {
        span,
        extent: withStops(topology, span, trackEnd),
        /** 実際の線路の端との位置関係。車止めを書くときの参考にする */
        railEnd: (id, side) => place.railEnds.get(JSON.stringify([id, side])) ?? { state: "unknown" },
        endX: (id, side, nb) => x[borderOf(id, side, nb ?? nodes.get(id).groups[main.get(id)][side][0] ?? null)],
        edgeX: (left, right) => x[edgeEvent.get(edgeKey(left, right))],
        pointX: (id, side, tree) => x[pointEvent.get(tree)],
        crossX: (id) => x[crossEvent.get(id)],
        nameX: (id) => {
            const path = straight(id);
            const wide = path.slice(1).map((e, i) => [x[path[i]], x[e]]).reduce((p, q) => (q[1] - q[0] > p[1] - p[0] + 0.5 ? q : p));
            return (wide[0] + wide[1]) / 2; // 図の上でいちばん広い所の真ん中
        },
        marks: placed.map(({ mark, tree, event }) => ({ mark, tree, x: x[event] })),
        warnings: order.warnings,
        /** 並び順の照合に使う、実際の順番と図の上の位置 */
        check: events.map((e, i) => ({ name: e.name, s: order.s[i], x: x[i] })),
    };
}

const holds = (tree, target) => tree === target || (!tree.leaf && !tree.unknown && [tree.normal, tree.reverse].some((t) => t && holds(t, target)));
const findTree = (tree, sw) => (!tree || tree.leaf || tree.unknown ? null : tree.sw === sw ? tree : findTree(tree.normal, sw) || findTree(tree.reverse, sw));

/** 点を、基準の線に沿った順に並べ、同じ位置の点をまとめる */
function orderEvents(events, topology, place, chains, pathsOf, extra) {
    const warnings = [];
    const lines = chains.map((c) => reference(c, topology, place));
    const lengthOf = (l) => l.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - l[i].x, p.z - l[i].z), 0);
    const longest = lines.reduce((p, l) => (lengthOf(l) > lengthOf(p) ? l : p), []);
    const s = events.map(() => null);
    const off = events.map(() => 0);
    if (longest.length > 1) {
        const measure = ruler(longest);
        events.forEach((e, i) => {
            if (!e.at) return;
            const m = measure(e.at);
            off[i] = m.d;
            if (m.d <= FAR) s[i] = m.s;
        });
        // 基準の線から離れた点は、近くを通るほかの線の上で、分かっている点からの距離で測る
        const others = chains.map((_, i) => i).filter((i) => lines[i].length > 1).sort((a, b) => lengthOf(lines[b]) - lengthOf(lines[a]));
        for (const ci of others) {
            const own = ruler(lines[ci]);
            const near = events.map((e, i) => ({ i, m: e.at && own(e.at) })).filter((p) => p.m && p.m.d <= FAR);
            const known = near.filter((p) => s[p.i] !== null && p.m.d <= SAME).map((p) => ({ m: p.m.s, s: s[p.i] }));
            if (known.length === 0) continue;
            for (const p of near.filter((q) => s[q.i] === null)) {
                const base = known.reduce((a, b) => (Math.abs(b.m - p.m.s) < Math.abs(a.m - p.m.s) ? b : a));
                s[p.i] = base.s + (p.m.s - base.m);
            }
        }
    }

    const next = events.map(() => new Set());
    topology.nodes.forEach((n, id) => n.groups.forEach((_, gi) => pathsOf(id, gi).forEach((path) => path.forEach((e, i) => i > 0 && next[path[i - 1]].add(e)))));
    extra.forEach(([a, b]) => next[a].add(b));
    const reach = events.map((_, i) => {
        const seen = new Set();
        const stack = [i];
        while (stack.length) for (const v of next[stack.pop()]) if (!seen.has(v)) seen.add(v), stack.push(v);
        return seen;
    });
    // つながりの順と合わない点は、つながりのほうを優先し、位置の分からない点として扱う
    for (;;) {
        const wrong = events.map(() => 0);
        reach.forEach((set, a) => set.forEach((b) => {
            if (s[a] !== null && s[b] !== null && s[b] < s[a]) wrong[a]++, wrong[b]++;
        }));
        const most = Math.max(...wrong);
        if (most === 0) break;
        const drop = wrong.map((w, i) => i).filter((i) => wrong[i] === most).sort((a, b) => off[b] - off[a])[0];
        warnings.push(`${events[drop].name} は、線形での並びが signal.toml のつながりと合いません。つながりのほうに合わせて描きました`);
        s[drop] = null;
    }

    const sorted = events.map((_, i) => i).filter((i) => s[i] !== null).sort((a, b) => s[a] - s[b] || (reach[a].has(b) ? -1 : reach[b].has(a) ? 1 : a - b));
    const groups = [];
    for (const i of sorted) {
        const g = groups[groups.length - 1];
        if (g && s[i] - s[g[0]] <= SAME && g.every((j) => !reach[j].has(i) && !reach[i].has(j))) g.push(i);
        else groups.push([i]);
    }
    return { s, groups, warnings };
}

/** 決まりを守る最小の位置を求めてから、余った幅を隣どうしで分け合う */
function solve(count, rules, groups) {
    const cell = Array.from({ length: count }, (_, i) => i);
    groups.forEach((g) => g.forEach((i) => (cell[i] = g[0])));
    const all = [...rules, ...groups.slice(1).map((g, i) => [groups[i][0], g[0], GAP.order])].map(([a, b, w]) => [cell[a], cell[b], w]);
    const cells = [...new Set(cell)];
    const [before, after] = [new Map(cells.map((c) => [c, []])), new Map(cells.map((c) => [c, []]))];
    for (const [a, b, w] of all) if (a !== b) after.get(a).push([b, w]), before.get(b).push([a, w]);

    const waiting = new Map(cells.map((c) => [c, before.get(c).length]));
    const order = cells.filter((c) => waiting.get(c) === 0);
    for (const c of order) for (const [b] of after.get(c)) {
        waiting.set(b, waiting.get(b) - 1);
        if (waiting.get(b) === 0) order.push(b);
    }
    if (order.length < cells.length) throw new Error("軌道回路の並びが輪になっていて、左右に並べられません");
    const x = new Map();
    const low = (c) => Math.max(...before.get(c).map(([a, w]) => x.get(a) + w));
    const high = (c) => Math.min(...after.get(c).map(([b, w]) => x.get(b) - w));
    for (const c of order) x.set(c, before.get(c).length ? low(c) : 0);
    for (let i = 0; i < 1000; i++) for (const c of order) {
        const [l, r] = [before.get(c).length > 0, after.get(c).length > 0];
        if (l && r) x.set(c, (low(c) + high(c)) / 2);
        else if (r) x.set(c, high(c));
        else if (l) x.set(c, low(c));
    }
    const min = Math.min(...x.values());
    return cell.map((c) => Math.round(x.get(c) - min));
}

module.exports = { schematicPositions, surveyedPositions, stopX, STOP_GAP };
