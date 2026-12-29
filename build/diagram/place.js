// 図に置くもの(線路・転てつ器・信号機・名前)と、その場所を決める。見た目は symbols.js が決める。
const { chainOf } = require("./topology");
const { assignLanes, routeTo } = require("./layout");
const { comparator } = require("./geometry");
const { schematicPositions, surveyedPositions, stopX } = require("./positions");
const { textWidth, METRICS } = require("./symbols");

/**
 * @param {object} allSignals signal.toml のすべての信号機。図には、受け持つ軌道回路が topology に入るものだけを立てる
 * @param {object} topology 図に描く範囲のつながり
 */
function placeElements(allSignals, topology, { tracks, findRailEnd, adjust, overrides, switchName, isShunt, required = new Set() }) {
    const { nodes } = topology;
    const nameWidth = (id) => textWidth(id);
    const signals = Object.fromEntries(Object.entries(allSignals).filter(([, d]) => nodes.has(chainOf(d)[0])));
    // 本線は、入換でない信号機の進路に入る軌道回路とする
    const mainTracks = new Set(Object.values(allSignals).filter((d) => !isShunt(d)).flatMap(chainOf));
    const isMainTrack = (id) => overrides.mainTrack(id) ?? mainTracks.has(id);
    const at = tracks
        ? surveyedPositions(topology, tracks, allSignals, nameWidth, adjust.widthOf, overrides.trackEnd, findRailEnd)
        : schematicPositions(topology, nameWidth, adjust.widthOf, overrides.trackEnd);
    const { laneOf, laneCount, main, lineOf } = assignLanes(topology, at.extent, signals, chainOf, {
        above: adjust.above.filter((pair) => pair.every((id) => nodes.has(id))), compare: tracks ? comparator(tracks, nodes) : null,
    });

    /** 軌道回路 id が side 側で、段の上を通ってつながる相手 */
    const inLine = (id, side) => nodes.get(id).groups[main.get(id)][side].find((nb) => laneOf(nb) === laneOf(id));
    const endX = (id, side) => at.endX(id, side, inLine(id, side));

    // 信号機は、start の終わり(自動の信号機は、受け持つ最初の軌道回路の手前)に立てる
    const stands = [];
    const stacks = new Map();
    for (const [name, def] of Object.entries(signals)) {
        const first = chainOf(def)[0];
        if (!first) continue;
        const right = def.direction === "right";
        // 図の端に立ち、外へ向かう信号機は、範囲を決めたもの(required)だけを立てる
        const side = Boolean(def.auto) === right ? "left" : "right";
        if (!def.auto && nodes.get(first).continues?.[side] && !required.has(name)) continue;
        const x = endX(first, side);
        const key = `${laneOf(first)} ${def.direction} ${x}`;
        const order = stacks.get(key) || 0;
        stacks.set(key, order + 1);
        stands.push({ name, def, x, right, order, track: first, lane: laneOf(first) });
    }
    const rows = (lane, right) => Math.max(0, ...stands.filter((s) => s.lane === lane && s.right === right).map((s) => s.order + 1));
    const room = (lane, right) => METRICS.margin + rows(lane, right) * METRICS.signalRow;
    const laneY = [];
    for (let l = 0; l < laneCount; l++) {
        laneY.push(l === 0 ? room(l, true) : laneY[l - 1] + Math.max(METRICS.laneGap, room(l - 1, false) + room(l, true)));
    }
    const y = (id) => laneY[laneOf(id)] + adjust.lineShift(lineOf(id));

    const elements = [];
    const railEnds = [];
    const put = (type, values) => elements.push({ type, ...values });
    const rail = (points, reverse, thick) => put("rail", { points, reverse, main: thick });
    /** 段の間を渡る線を、本線として太くするか */
    const thickSlant = (ids, ...paths) => {
        const path = paths.flatMap((p) => p.path);
        const reversed = path.filter((q) => q.t === "reverse");
        const given = (reversed.length ? reversed : path).map((q) => overrides.mainSwitch(q.sw)).find((v) => v !== undefined);
        return given ?? (reversed.length === 0 && ids.every(isMainTrack));
    };

    /** nb へ向かう線が、id の段から離れる位置と、反位で通るか */
    const leave = (id, side, nb) => {
        const path = routeTo(nodes.get(id), side, nb);
        if (path.length === 0) return { x: side === "left" ? at.edgeX(nb, id) : at.edgeX(id, nb), reverse: false, path };
        const own = inLine(id, side);
        const ownPath = own ? routeTo(nodes.get(id), side, own) : [];
        const split = own ? path.findIndex((p, i) => ownPath[i]?.t !== p.t || p.sw === null) : path.length - 1;
        const p = path[Math.max(0, split)];
        return { x: at.pointX(id, side, p.tree, p.depth), reverse: path.some((q) => q.t === "reverse"), path };
    };
    /** 折れ線の、x での高さ */
    const heightAt = (points, x) => {
        const i = Math.max(1, points.findIndex((p) => p.x >= x));
        const [a, b] = [points[i - 1], points[i]];
        return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x || 1);
    };
    const boundaryOn = (points, x) => {
        const inside = Math.min(Math.max(x, points[0].x), points[points.length - 1].x);
        put("boundary", { x: inside, y: heightAt(points, inside) });
    };

    nodes.forEach((n, id) => {
        const ty = y(id);
        const ends = {};
        for (const side of ["left", "right"]) {
            const edge = endX(id, side);
            const own = inLine(id, side);
            const group = n.groups[main.get(id)][side];
            ends[side] = edge;
            if (group.length === 0) {
                put(n.continues?.[side] ? "boundary" : "end", { x: edge, y: ty });
                if (!n.continues?.[side]) {
                    const stop = overrides.trackEnd(id);
                    if (stop) {
                        const x = stopX(edge, side, stop);
                        if (x !== edge) rail([{ x: Math.min(x, edge), y: ty }, { x: Math.max(x, edge), y: ty }], false, isMainTrack(id));
                        put("trackStop", { x, y: ty, side, apart: x !== edge, sign: stop.sign });
                    }
                    const { state, distance } = at.railEnd(id, side);
                    railEnds.push({ track: id, state, distance, stop: stop?.stop ?? null });
                }
            } else if (own === undefined) {
                const xs = group.map((nb) => leave(id, side, nb).x);
                ends[side] = side === "left" ? Math.min(...xs) : Math.max(...xs);
            } else {
                if (side === "right") {
                    put("boundary", { x: edge, y: ty });
                    // 隣の軌道回路が、列をそろえるために離れて置かれたときは、間をつなぐ
                    const next = endX(own, "left");
                    if (next > edge) rail([{ x: edge, y: ty }, { x: next, y: ty }], false, isMainTrack(id) && isMainTrack(own));
                }
                const from = leave(id, side, own);
                if (from.reverse) {
                    ends[side] = from.x;
                    rail([{ x: edge, y: ty }, { x: from.x, y: ty }], true, isMainTrack(id));
                }
            }
            for (const tree of n.turnouts[side]) putPoints(id, side, tree, 0);
        }
        rail([{ x: ends.left, y: ty }, { x: ends.right, y: ty }], false, isMainTrack(id));

        // 転換できない交差は、相手側の線を、交差する場所を通る1本の線にして描く
        n.groups.forEach((g, i) => {
            if (i === main.get(id)) return;
            for (const l of g.left) for (const r of g.right) {
                const [p, q] = [leave(l, "right", id), leave(r, "left", id)];
                const [a, b] = [{ x: p.x, y: y(l) }, { x: q.x, y: y(r) }];
                const straight = a.y === b.y ? (a.x + b.x) / 2 : a.x + ((b.x - a.x) * (ty - a.y)) / (b.y - a.y);
                const cross = at.crossX(id, straight);
                put("crossing", { x: cross, y: ty, name: id });
                const line = [a, { x: cross, y: ty }, b];
                rail(line, p.reverse || q.reverse, thickSlant([l, id, r], p, q));
                boundaryOn(line, at.edgeX(l, id));
                boundaryOn(line, at.edgeX(id, r));
            }
        });

        const move = adjust.shift("track_label", id);
        put("trackName", { x: at.nameX(id) + move.dx, y: ty + move.dy, name: id });
    });

    function putPoints(id, side, tree, depth) {
        if (!tree || tree.leaf) return;
        const x = at.pointX(id, side, tree, depth);
        const leaves = (t) => (!t ? [] : t.leaf ? [t.leaf] : t.unknown || [...leaves(t.normal), ...leaves(t.reverse)]);
        // 分かれる線と反対の側に名前を書く
        const up = leaves(tree).some((nb) => laneOf(nb) < laneOf(id));
        const known = !tree.unknown;
        const name = known ? switchName(tree.sw, id) : "転てつ器不明";
        const move = known ? adjust.shift("switch_label", tree.sw, id) : { dx: 0, dy: 0 };
        put("point", { x, y: y(id), name, known });
        put("switchName", { x: x + move.dx, y: y(id) + move.dy + (up ? METRICS.switchNameDown : METRICS.switchNameUp), name, known });
        if (!known) return;
        putPoints(id, side, tree.normal, depth + 1);
        putPoints(id, side, tree.reverse, depth + 1);
    }

    const isMain = (l, r) => {
        const group = (id, side, nb) => nodes.get(id).groups[main.get(id)][side].includes(nb);
        return group(l, "right", r) && group(r, "left", l);
    };
    for (const e of topology.edges) {
        if (laneOf(e.left) === laneOf(e.right) || !isMain(e.left, e.right)) continue;
        const [p, q] = [leave(e.left, "right", e.right), leave(e.right, "left", e.left)];
        const line = [{ x: p.x, y: y(e.left) }, { x: q.x, y: y(e.right) }];
        rail(line, p.reverse || q.reverse, thickSlant([e.left, e.right], p, q));
        boundaryOn(line, at.edgeX(e.left, e.right));
    }

    for (const s of stands) {
        const move = adjust.shift("signal", s.name);
        put("signal", {
            x: s.x + move.dx,
            y: y(s.track) + (s.right ? -1 : 1) * (METRICS.signalOffset + s.order * METRICS.signalRow) + move.dy,
            name: s.name,
            direction: s.def.direction,
            auto: Boolean(s.def.auto),
            shunt: isShunt(s.def),
        });
    }

    /** 左右の範囲に入る線の、上端と下端 */
    const verticalRange = (x0, x1) => {
        const lanes = [...at.extent].filter(([, s]) => s.to >= x0 && s.from <= x1).map(([id]) => laneOf(id));
        const [first, last] = [Math.min(...lanes), Math.max(...lanes)];
        return { top: laneY[first] - room(first, true) - adjust.reach.up, bottom: laneY[last] + room(last, false) + adjust.reach.down };
    };
    return { elements, stands, railEnds, verticalRange, width: Math.max(...[...at.span.values()].map((s) => s.to)), warnings: at.warnings, check: at.check };
}

module.exports = { placeElements };
