// 図に置くもの(線路・転てつ器・信号機・標識・名前)と、その場所を決める。見た目は symbols.js が決める。
const { chainOf } = require("./topology");
const { assignLanes, routeTo } = require("./layout");
const { comparator } = require("./geometry");
const { schematicPositions, surveyedPositions, stopX, STOP_GAP } = require("./positions");
const { draw, textWidth, reachOf, baseFor, METRICS } = require("./symbols");
const { formatKilometer } = require("./mileage");

const CLEAR = 6; // 信号機の名前の先に空ける幅
const SLANT_LIMIT = 190; // 斜めの線を信号機から離すために広げる、段の間の上限
const CLEARANCE_GAP = 22; // 車両接触限界標識を置く所の、線の間の最小の高さ
const WRAP_WIDTH = 24; // ホームが行き止まりを回り込む部分の幅
const STOP_CLEAR = 22; // 車止標識を避けて空ける幅
const CROSSING_GAP = 10; // ホームの端から踏切まで
const SIGNAL_HEIGHT = 20; // これより高いものは、信号機や転てつ器として避ける
const PLATFORM_WIDTH = 130; // 両側の線に置くホームの箱の幅
const PLATFORM_MIN = 50;
const outside = { left: "right", right: "left" };

/**
 * @param {object} allSignals signal.toml のすべての信号機
 * @param {object} topology 図に描く範囲のつながり
 * @param {object} options
 *   heads は signals.js の buildHeads の結果、view は names.js の view、equipment は equipment.js の結果。
 *   mileageOf は、信号機の名前からキロ程を返す関数(なければ書かない)
 */
function placeElements(allSignals, topology, options, markGaps = new Map()) {
    const { tracks, findRailEnd, adjust, overrides, switchName, isShunt, required = new Set(), heads, view, equipment, mileageOf = null, marks = [], stationLabels = [] } = options;
    const { nodes } = topology;
    const drawn = (id) => nodes.has(id) && !nodes.get(id).stub;
    const numbers = new Map(equipment.numbers.map((n) => [n.track, n.number]));
    const nameWidth = (id) => textWidth(`(${view.short(id)})`) + (numbers.has(id) ? 20 + textWidth(numbers.get(id)) : 0);
    // 本線は、入換でない信号機の進路に入る軌道回路とする
    const mainTracks = new Set(Object.values(allSignals).filter((d) => !isShunt(d)).flatMap(chainOf));
    const isMainTrack = (id) => overrides.mainTrack(id) ?? mainTracks.has(id);

    // 信号機は、start の終わり(自動の信号機は、受け持つ最初の軌道回路の手前)に立て、進行方向の先へ描く
    const standing = heads.flatMap((head) => {
        const first = chainOf(head.def)[0];
        if (!drawn(first)) return [];
        const right = head.def.direction === "right";
        const side = Boolean(head.def.auto) === right ? "left" : "right";
        const n = nodes.get(first);
        // 図の端に立ち、外へ向かう信号機は、範囲を決めたもの(required)だけを立てる
        const leaves = n.continues?.[side] || (n[side].size > 0 && [...n[side]].every((id) => nodes.get(id).stub));
        if (!head.def.auto && leaves && !head.members.some((m) => required.has(m))) return [];
        const type = head.kind === "main" ? "lamp" : "shunt";
        const arm = {
            type, auto: Boolean(head.def.auto), clear: head.clear, aspects: head.aspects, indicator: head.indicator, forecast: head.forecast, callOn: head.callOn,
            names: [view.group(head.members), ...head.callOn.map(view.short)],
        };
        const distance = equipment.masts.get(head.name);
        const flip = head.members.some((m) => equipment.opposite.has(m));
        return [{ flip, name: head.name, members: head.members, def: head.def, direction: head.def.direction, track: first, side, arm, distance, shift: distance ? Math.sign(distance) * METRICS.mastShift : 0 }];
    });
    // 1本の柱に付くもの。主信号機の枝分かれには高低差を付け、入換信号機は主信号機の柱の途中に付ける
    for (const { signals, only_top_high: onlyTop } of equipment.sharedMasts) {
        const [post, list] = [heads, standing].map((all) => [...new Set(signals.map((name) => all.find((s) => s.members.includes(name))))]);
        const shunts = post.filter((h) => h.kind === "shunt");
        if (shunts.length === post.length || shunts.length > 1) throw new Error(`[[shared_mast]] の ${signals.join("・")} は、1本の柱に描けません。主信号機が要り、付けられる入換信号機は1基だけです(merge_shunts か進路表示機でまとめられます)`);
        if (shunts.length && post[post.length - 1] !== shunts[0]) throw new Error(`[[shared_mast]] の ${signals.join("・")} は、入換信号機を主信号機より後に書いてください(高い順です)`);
        const lamps = list.filter((s) => s?.arm.type === "lamp");
        const shunt = list.find((s) => s?.arm.type === "shunt");
        lamps.forEach((s, i) => Object.assign(s.arm, { rise: (onlyTop ? Number(i === 0 && lamps.length > 1) : lamps.length - 1 - i) * METRICS.lampRise, ordered: true }));
        if (!shunt || lamps.length === 0) continue; // 図の範囲によっては、片方しか描かない
        shunt.arm.trunk = true;
        shunt.host = lamps[0];
        // 同じ柱のものは、1つでも指定があれば、そろって反対側に描く
        const post_ = [shunt, ...lamps];
        if (post_.some((s) => s.flip)) for (const s of post_) s.flip = true;
    }
    // 同じ柱から枝分かれするほかの主信号機も、柱は一緒に伸びる
    for (const s of standing.filter((q) => q.host)) {
        const beside = standing.filter((q) => q.arm.type === "lamp" && q.track === s.host.track && q.side === s.host.side && q.direction === s.host.direction);
        const callOn = beside.some((q) => q.arm.callOn.length) ? 6 : 0; // 誘導信号機の円が入換信号機に触れないだけ離す
        for (const q of beside) q.arm.base = baseFor(s.arm, beside.length > 1) + callOn;
    }
    const attached = (kind, name) => equipment.signs.find((s) => s.kind === kind && s.on === name);
    const signs = equipment.signs.filter((s) => ["train_stop", "vehicle_stop", "repeater"].includes(s.kind)).flatMap((s) => {
        // 軌道回路の間に立つものは、列車が来る側の軌道回路に付ける
        const ends = s.between && (nodes.get(s.between[0])?.right.has(s.between[1]) ? s.between : [...s.between].reverse());
        const [track, next] = ends ? (s.direction === "right" ? ends : [ends[1], ends[0]]) : [s.track, null];
        if (!drawn(track) || (next && !drawn(next))) return [];
        const arm = {
            type: "sign", kind: s.kind, names: s.for ? [`(${s.for.map(view.short).join(" ")})`] : [],
            indicator: attached("route_indicator", s.name) && s.for ? s.for.length : null, forecast: Boolean(attached("route_forecast", s.name)),
        };
        return [{ track, next, at: s.at, direction: s.direction, arm, shift: 0 }];
    });

    const deadSide = (id) => (nodes.get(id).left.size === 0 ? "left" : "right");

    const reach = (s) => Math.max(0, s.shift) + reachOf(s.arm) + CLEAR;
    /** 線路の上側に描くか。右へ進むものは上が基本で、opposite_side の指定は逆にする */
    const isAbove = (s) => (s.direction === "right") !== Boolean(s.flip);
    /** 発点 id から side へ出る信号機の、描く長さ。above を渡せば、その側に描くものだけを数える */
    const roomFrom = (id, side, above) => Math.max(0,
        ...standing.filter((s) => !s.def.auto && s.track === id && s.side === side && (above === undefined || isAbove(s) === above)).map(reach),
        ...signs.filter((s) => s.next && s.track === id && s.direction === side && (above === undefined || isAbove(s) === above)).map(reach));
    /** 軌道回路 id の side 側の手前に立つ、自動の信号機の長さ */
    const autoRoom = (id, side, above) => Math.max(0, ...standing.filter((s) => s.def.auto && s.track === id && s.side === side && (above === undefined || isAbove(s) === above)).map(reach));
    const ahead = (id, side) => Math.max(autoRoom(id, side), ...[...nodes.get(id)[side]].map((nb) => roomFrom(nb, outside[side])));

    const keep = equipment.platforms.filter((p) => p.wrap !== undefined && p.wrap !== p.track && drawn(p.wrap) && drawn(p.track)).map((p) => {
        const side = deadSide(p.wrap);
        const stop = overrides.trackEnd(p.wrap);
        return { track: p.track, end: p.wrap, side, gap: (stop?.stop === "beyond" ? STOP_GAP : 0) + (stop?.sign ? STOP_CLEAR : 8) + WRAP_WIDTH + 4 };
    });
    // 両側に箱を置くホームは、2本の軌道回路が重なる所に、箱が入るだけの幅を空ける
    const overlaps = equipment.platforms.filter((p) => p.opposite !== undefined && drawn(p.opposite) && drawn(p.track)).map((p) => ({ tracks: [p.track, p.opposite], gap: PLATFORM_WIDTH + 40 }));
    const needs = { nameWidth, minWidth: adjust.widthOf, trackEnd: overrides.trackEnd, ahead, marks, markGap: (m) => markGaps.get(m) ?? {}, keep, overlaps };
    const at = tracks ? surveyedPositions(topology, needs, tracks, allSignals, findRailEnd) : schematicPositions(topology, needs);
    const inRange = Object.fromEntries(Object.entries(allSignals).filter(([, d]) => nodes.has(chainOf(d)[0])));
    const { laneOf, laneCount, main, lineOf } = assignLanes(topology, at.extent, inRange, chainOf, {
        above: adjust.above.filter((pair) => pair.every((id) => nodes.has(id))), compare: tracks ? comparator(tracks, nodes) : null,
    });

    /** 軌道回路 id が side 側で、段の上を通ってつながる相手 */
    const inLine = (id, side) => nodes.get(id).groups[main.get(id)][side].find((nb) => laneOf(nb) === laneOf(id));
    const endX = (id, side) => at.endX(id, side, inLine(id, side));
    const along = (id, ratio) => endX(id, "left") + (endX(id, "right") - endX(id, "left")) * ratio;

    // 同じ場所に立つものを、柱ごとにまとめる。線路に近いほうから、主信号機、入換信号機、標識とする
    const places = new Map();
    for (const s of [...standing, ...signs]) {
        const x = s.at !== undefined ? along(s.track, s.at) : s.next ? endX(s.track, s.direction) : endX(s.track, s.side);
        const key = JSON.stringify([laneOf(s.track), s.direction, x]);
        if (!places.has(key)) places.set(key, { x, track: s.track, lane: laneOf(s.track), direction: s.direction, members: [] });
        places.get(key).members.push(s);
    }
    const unordered = [];
    const posts = [...places.values()].map((p) => {
        const outward = p.direction === "right" ? -1 : 1;
        // 腕の並びを、着点の段の上下とそろえる
        const lane = (s) => {
            const goal = [...chainOf(s.def)].reverse().find((id) => nodes.has(id));
            return goal === undefined ? 0 : laneOf(goal) * outward;
        };
        const masts = [];
        const far = new Map(); // 柱との距離は、線路の上下(反対側かどうか)ごとに数える
        for (const [type, flip] of ["lamp", "shunt", "sign"].flatMap((t) => [[t, false], [t, true]])) {
            const list = p.members.filter((s) => s.arm.type === type && !s.host && Boolean(s.flip) === flip);
            let l = far.get(flip) ?? null;
            if (type !== "sign") list.sort((a, b) => (flip ? lane(b) - lane(a) : lane(a) - lane(b)));
            for (const group of type === "sign" ? list.map((s) => [s]) : list.length ? [list] : []) {
                l = l === null ? (type === "shunt" ? METRICS.shuntOffset : METRICS.lampOffset) : l + METRICS.mastGap;
                const trunk = p.members.find((s) => s.host && group.includes(s.host));
                const rows = trunk ? trunk.arm.names.length * METRICS.nameRow : 0;
                let offset = 0;
                const arms = group.map((s, i) => {
                    if (i > 0) offset += s.arm.callOn?.length || group[i - 1].arm.callOn?.length ? METRICS.callOnRow : METRICS.lampRow + (i === 1 ? rows : 0);
                    return { ...s.arm, offset };
                });
                const lamps = group.filter((s) => s.arm.type === "lamp");
                if (lamps.length > 1 && lamps.some((s) => !s.arm.ordered)) unordered.push(lamps.map((s) => s.name));
                if (trunk) group.push(trunk), arms.push({ ...trunk.arm, offset: 0 });
                const move = group.map((s) => (s.name ? adjust.shift("signal", s.name) : { dx: 0, dy: 0 })).find((m) => m.dx || m.dy) || { dx: 0, dy: 0 };
                const shift = group.find((s) => s.shift)?.shift || 0;
                masts.push({ l, flip, arms, dx: (p.direction === "right" ? shift : -shift) + move.dx, dy: move.dy, signals: group, moved: move.dx !== 0 || move.dy !== 0 });
                l += Math.max(offset, rows - METRICS.nameRow);
                far.set(flip, l);
            }
        }
        // キロ程は、いちばん外の腕の先へ引き出す
        const leaders = [];
        if (mileageOf) {
            // 柱の実際の位置が書かれていれば、柱から引き出す。同じ柱の信号機は、1基に書けば足りる
            const signal = (m) => m.signals.find((s) => s.distance !== undefined) ?? m.signals.find((s) => s.name);
            const actual = masts.filter((m) => signal(m)?.distance !== undefined).map((m) => ({ m, km: mileageOf(signal(m).name).mast })).filter((x) => x.km !== null);
            for (const { m, km } of actual) leaders.push({ flip: m.flip, dx: m.dx, dy: m.dy, from: m.l + Math.max(...m.arms.map((a) => a.offset)) + 9, text: formatKilometer(km) });
            const plain = masts.filter((m) => signal(m) && !actual.some((a) => a.m === m));
            const km = plain.length ? mileageOf(signal(plain[0]).name).boundary : null;
            // 引き出し線は、反対側だけに信号機があるときに限り、反対側へ出す
            const flip = plain.every((m) => m.flip);
            if (km !== null) leaders.push({ flip, dx: 0, dy: 0, from: plain.some((m) => m.dx === 0 && m.dy === 0) ? far.get(flip) + 9 : 9, text: formatKilometer(km) });
        }
        return { ...p, masts, leaders: leaders.map((k) => ({ ...k, to: far.get(Boolean(k.flip)) + METRICS.leader })) };
    });
    for (const names of unordered) at.warnings.push(`${names.join("・")} は、1本の柱から枝分かれしますが、高さの順が書かれていないので、同じ高さに描きました。diagram.toml の [[shared_mast]] で指定できます`);
    const postElements = (p, y) => [
        ...p.masts.map((m) => ({ type: "mast", x: p.x + m.dx, y: y + m.dy, direction: p.direction, l: m.l, arms: m.arms, flip: m.flip })),
        ...p.leaders.map((k) => ({ type: "kilometer", x: p.x + k.dx, y: y + k.dy, direction: p.direction, from: k.from, to: k.to, text: k.text, flip: k.flip })),
    ];

    // 開通てこ。過走余裕の区間の手前にある着発線に描く
    const openings = Object.entries(allSignals).filter(([, d]) => d.opening_lever).flatMap(([name, def]) => {
        const track = view.openingTrack(name);
        if (!track || !drawn(track)) return [];
        return [{ track, x: endX(track, def.direction), lane: laneOf(track), direction: def.direction, name: view.short(name) }];
    });

    // 線の上下に、記号が入る高さを空ける。左右が重ならない記号どうしは、同じ高さに入れる
    const boxes = Array.from({ length: laneCount }, () => ({ up: [], down: [] }));
    const reserve = (lane, up, x0, x1, h) => boxes[lane][up ? "up" : "down"].push({ x0: x0 - 8, x1: x1 + 8, h });
    const reserveDrawn = (lane, up, elements) => elements.flatMap(draw).forEach((q) => reserve(lane, up, q.x0, q.x1, up ? -q.y0 : q.y1));
    nodes.forEach((n, id) => {
        const { from, to } = at.extent.get(id);
        for (const up of [true, false]) reserve(laneOf(id), up, from, to, 12);
        for (const side of ["left", "right"]) {
            const visit = (tree, depth) => {
                if (!tree || tree.leaf) return;
                const x = at.pointX(id, side, tree, depth);
                for (const up of [true, false]) reserve(laneOf(id), up, x - 14, x + 14, 26);
                if (tree.unknown) return;
                visit(tree.normal, depth + 1);
                visit(tree.reverse, depth + 1);
            };
            n.turnouts[side].forEach((t) => visit(t, 0));
        }
    });
    const obstacles = []; // 斜めの線が避けるもの
    for (const p of posts) {
        for (const flip of [false, true]) {
            const up = (p.direction === "right") !== flip;
            const elements = postElements(p, 0).filter((e) => Boolean(e.flip) === flip);
            if (elements.length === 0) continue;
            reserveDrawn(p.lane, up, elements);
            const parts = elements.filter((e) => e.type === "mast").flatMap(draw);
            if (parts.length === 0) continue;
            obstacles.push({ lane: p.lane, up, x0: Math.min(...parts.map((q) => q.x0)), x1: Math.max(...parts.map((q) => q.x1)), h: 4 + Math.max(...parts.map((q) => (up ? -q.y0 : q.y1))) });
        }
    }
    for (const o of openings) reserveDrawn(o.lane, o.direction === "right", [{ type: "opening", ...o, y: 0 }]);
    const tallest = (list, x0, x1) => Math.max(0, ...list.filter((b) => b.x0 < x1 && b.x1 > x0).map((b) => b.h));
    // 車両接触限界標識は、線路のすぐそばに置く。転てつ器のある線の側が信号機でふさがっていれば、相手の線の側に空ける
    for (const { mark, x } of at.marks) {
        const own = laneOf(mark.id);
        const other = mark.legs.flatMap((leg) => leg.ids.slice(0, 1 + leg.borders.filter((b) => b.s < leg.s).length)).filter((id) => nodes.has(id)).map(laneOf).filter((l) => l !== own).pop()
            ?? mark.legs.flatMap((leg) => leg.ids).filter((id) => nodes.has(id)).map(laneOf).find((l) => l !== own);
        if (other === undefined) continue;
        const up = other < own;
        const blocked = tallest(boxes[own][up ? "up" : "down"], x - 5, x + 5) > 26;
        reserve(blocked ? other : own, blocked ? !up : up, x, x, METRICS.clearance + 9);
    }
    /** ホームの箱の左右の位置。軌道回路(両側なら、2本が並ぶ範囲)のうち、信号機がなく、いちばん広く空く所にする */
    function clearSpan(p, x0, x1) {
        const up = p.side === "above";
        const sides = [[p.track, up], ...(p.opposite === undefined ? [] : [[p.opposite, !up]])];
        const lo = Math.max(x0, ...sides.map(([id]) => endX(id, "left")));
        const hi = Math.min(x1, ...sides.map(([id]) => endX(p.to_track ?? id, "right")));
        const taken = sides.flatMap(([id, above]) => boxes[laneOf(id)][above ? "up" : "down"])
            .filter((b) => b.h > SIGNAL_HEIGHT && b.x0 < hi && b.x1 > lo).sort((a, b) => a.x0 - b.x0);
        let best = [lo, lo];
        let from = lo;
        for (const b of [...taken, { x0: hi, x1: hi }]) {
            if (b.x0 - from > best[1] - best[0]) best = [from, b.x0];
            from = Math.max(from, b.x1);
        }
        const [left, right] = [best[0] + (p.crossing === "left" ? CROSSING_GAP + 6 : 0), best[1] - (p.crossing === "right" ? CROSSING_GAP + 6 : 0)];
        const width = Math.min(right - left, PLATFORM_WIDTH);
        if (width < PLATFORM_MIN && tracks) {
            at.warnings.push(`${sides.map(([id]) => id).join(" と ")} のホームは、信号機の間に入りません。diagram.toml の [[adjust]] で軌道回路の width を広げてください`);
        }
        const middle = (left + right) / 2;
        const half = Math.max(width, PLATFORM_MIN) / 2;
        return [Math.max(lo, middle - half), Math.min(hi, middle + half)];
    }
    const platforms = equipment.platforms.filter((p) => [p.track, p.to_track, p.opposite, p.wrap, p.reach].every((id) => id === undefined || drawn(id))).map((p) => {
        let [x0, x1] = [along(p.track, p.from), along(p.to_track ?? p.track, p.to)].sort((a, b) => a - b);
        // 行き止まりの軌道回路を回り込むホームは、車止めの先まで延ばす
        let wrap = null;
        if (p.wrap === undefined) [x0, x1] = clearSpan(p, x0, x1);
        else {
            const side = deadSide(p.wrap);
            const d = side === "left" ? -1 : 1;
            const stop = overrides.trackEnd(p.wrap);
            // reach の線の行き止まりも回り込むので、車止めが遠いほうに合わせる
            const edges = [p.wrap, ...(p.reach === undefined ? [] : [p.reach])].map((id) => {
                const own = overrides.trackEnd(id);
                return own ? stopX(endX(id, side), side, own) : endX(id, side);
            });
            const edge = side === "left" ? Math.min(...edges) : Math.max(...edges);
            const near = edge + d * (stop?.sign ? STOP_CLEAR : 8);
            // 回り込む部分も、自分の軌道回路の外には出さない
            const limit = p.wrap === p.track ? (side === "left" ? -Infinity : Infinity) : endX(p.track, side);
            const far = side === "left" ? Math.max(near + d * WRAP_WIDTH, limit) : Math.min(near + d * WRAP_WIDTH, limit);
            if ((far - near) * d < 8) at.warnings.push(`${p.track} のホームは、その軌道回路の中では ${p.wrap} を回り込めません`);
            wrap = { side, near, far, track: p.wrap, reach: p.reach };
            [x0, x1] = side === "left" ? [far, x1] : [x0, far];
        }
        const up = p.side === "above";
        const lane = laneOf(p.track);
        const near = tallest(boxes[lane][up ? "up" : "down"], x0, x1);
        const boxList = [{ lane, up, near }];
        // 反対側の線の外側(または回り込んだ線の向こう側)の、同じ左右の位置に置く箱
        const pair = p.opposite ?? (p.both_sides ? p.wrap : undefined);
        if (pair !== undefined) {
            const other = { lane: laneOf(pair), up: !up };
            other.near = tallest(boxes[other.lane][other.up ? "up" : "down"], x0, x1);
            boxList.push(other);
        }
        return { x0, x1, boxList, wrap, crossing: p.crossing, track: p.track, opposite: p.opposite };
    });
    for (const p of platforms) {
        for (const b of p.boxList) reserve(b.lane, b.up, p.x0, p.x1, b.near + METRICS.platform + 8);
        if (p.wrap) for (const id of [p.wrap.track, p.wrap.reach]) if (id !== undefined) for (const up of [true, false]) reserve(laneOf(id), up, Math.min(p.wrap.near, p.wrap.far), Math.max(p.wrap.near, p.wrap.far), METRICS.platform / 2 + 6);
    }

    const elements = [];
    const railEnds = [];
    const put = (type, values) => elements.push({ type, ...values });
    /** tracks は線が通る軌道回路。2つ以上なら、cuts の x(左から順)が、その間の境界 */
    const rail = (points, thick, tracks, cuts = []) => put("rail", { points, main: thick, tracks, cuts });
    /** 段の間を渡る線を、本線として太くするか */
    const thickSlant = (ids, ...paths) => {
        const path = paths.flatMap((p) => p.path);
        const reversed = path.filter((q) => q.t === "reverse");
        const given = (reversed.length ? reversed : path).map((q) => overrides.mainSwitch(q.sw)).find((v) => v !== undefined);
        return given ?? (reversed.length === 0 && ids.every(isMainTrack));
    };

    /** 斜めに渡る線が、境界を越えてから傾き始めるまでの長さ。その場所に描く信号機を避ける */
    const run = (id, side, nb) => {
        if (nodes.get(id).stub) return 0;
        const goesUp = laneOf(nb) < laneOf(id);
        const beside = inLine(nb, outside[side]);
        // 斜めの線が通る側にある信号機を避ける。自分の段は行き先の側、相手の段はその逆の側
        return Math.max(roomFrom(id, side, goesUp), beside === undefined ? 0 : roomFrom(beside, side, !goesUp), autoRoom(nb, outside[side], !goesUp));
    };
    /** nb へ向かう線が、id の段から離れる位置と、通る転てつ器 */
    const leave = (id, side, nb) => {
        const path = routeTo(nodes.get(id), side, nb);
        if (path.length === 0) {
            const edge = side === "left" ? at.edgeX(nb, id) : at.edgeX(id, nb);
            return { x: laneOf(nb) === laneOf(id) ? edge : edge + (side === "left" ? -1 : 1) * run(id, side, nb), path };
        }
        const own = inLine(id, side);
        const ownPath = own ? routeTo(nodes.get(id), side, own) : [];
        const split = own ? path.findIndex((p, i) => ownPath[i]?.t !== p.t || p.sw === null) : path.length - 1;
        const p = path[Math.max(0, split)];
        return { x: at.pointX(id, side, p.tree, p.depth), path };
    };
    const laneY = stackLanes();
    const y = (id) => laneY[laneOf(id)] + adjust.lineShift(lineOf(id));

    /** 段の高さ。記号どうしが重ならず、斜めの線が信号機に触れないだけ離す */
    function stackLanes() {
        const slants = topology.edges.filter((e) => laneOf(e.left) !== laneOf(e.right)).map((e) => {
            const ends = [{ lane: laneOf(e.left), x: leave(e.left, "right", e.right).x }, { lane: laneOf(e.right), x: leave(e.right, "left", e.left).x }];
            return ends.sort((p, q) => p.lane - q.lane);
        });
        const list = [];
        for (let l = 0; l < laneCount; l++) {
            let height = l === 0 ? 0 : list[l - 1] + METRICS.laneGap;
            for (let k = 0; k < l; k++) for (const b of boxes[l].up) height = Math.max(height, list[k] + b.h + tallest(boxes[k].down, b.x0, b.x1));
            for (const [upper, lower] of slants.filter((e) => e[1].lane === l)) {
                const pass = (own, other, h, b) => {
                    const [x0, x1] = [Math.max(b.x0, Math.min(own.x, other.x)), Math.min(b.x1, Math.max(own.x, other.x))];
                    if (x0 >= x1) return;
                    const gap = h / (Math.min(Math.abs(x0 - own.x), Math.abs(x1 - own.x)) / Math.abs(other.x - own.x));
                    if (gap <= SLANT_LIMIT) height = Math.max(height, list[upper.lane] + gap);
                };
                for (const b of obstacles.filter((m) => m.up && m.lane === l)) pass(lower, upper, b.h, b);
                for (const b of obstacles.filter((m) => !m.up && m.lane === upper.lane)) pass(upper, lower, b.h, b);
            }
            list.push(height);
        }
        return list;
    }

    /** 折れ線の、x での高さと傾き。線の外では、端の高さのまま延ばす */
    const onLine = (points, x) => {
        const [first, last] = [points[0], points[points.length - 1]];
        if (x <= first.x) return { y: first.y, slope: 0 };
        if (x >= last.x) return { y: last.y, slope: 0 };
        const i = points.findIndex((p) => p.x >= x);
        const [a, b] = [points[i - 1], points[i]];
        const slope = (b.y - a.y) / (b.x - a.x || 1);
        return { y: a.y + slope * (x - a.x), slope };
    };
    /** 軌道回路の境界。相手が図の範囲の外でも、軌道回路の終点ではないので、同じ記号で描く */
    const border = (x, height, slope = 0) => put("boundary", { x, y: height, slope });

    nodes.forEach((n, id) => {
        const ty = y(id);
        const ends = {};
        for (const side of ["left", "right"]) {
            const edge = endX(id, side);
            const own = inLine(id, side);
            const group = n.groups[main.get(id)][side];
            const out = (d) => edge + (side === "left" ? -d : d);
            ends[side] = edge;
            if (group.length === 0 && n.stub) continue;
            if (group.length === 0 && n.continues?.[side]) {
                border(edge, ty);
                ends[side] = out(METRICS.leaving);
            } else if (group.length === 0) {
                const stop = overrides.trackEnd(id);
                if (stop) {
                    const x = stopX(edge, side, stop);
                    ends[side] = x;
                    put("trackStop", { x, y: ty, side, sign: stop.sign });
                }
                if (stop?.stop !== "at") put("circuitEnd", { x: edge, y: ty, side });
                const { state, distance } = at.railEnd(id, side);
                railEnds.push({ track: id, state, distance, stop: stop?.stop ?? null });
            } else if (own === undefined) {
                const xs = group.map((nb) => leave(id, side, nb).x);
                ends[side] = side === "left" ? Math.min(...xs) : Math.max(...xs);
            } else if (side === "right") {
                border(edge, ty);
                // 隣の軌道回路が、列をそろえるために離れて置かれたときは、間をつなぐ
                const next = endX(own, "left");
                if (next > edge) rail([{ x: edge, y: ty }, { x: next, y: ty }], isMainTrack(id) && isMainTrack(own), [own]);
            }
            for (const tree of n.turnouts[side]) putPoints(id, side, tree, 0);
        }
        // 転てつ器で分かれた先だけ太さの指定が違えば、そこで線を分ける
        const cuts = [];
        for (const side of ["left", "right"]) {
            const visit = (tree, depth) => {
                if (!tree || tree.leaf || tree.unknown) return;
                const thick = overrides.mainBeyond(id, tree.sw);
                if (thick !== undefined) cuts.push({ side, x: at.pointX(id, side, tree, depth), thick });
                visit(tree.normal, depth + 1);
                visit(tree.reverse, depth + 1);
            };
            n.turnouts[side].forEach((t) => visit(t, 0));
        }
        const xs = [ends.left, ...cuts.map((c) => c.x).filter((x) => x > ends.left && x < ends.right).sort((a, b) => a - b), ends.right];
        const spans = xs.slice(1).map((to, i) => {
            const middle = (xs[i] + to) / 2;
            // いくつも越えていれば、いちばん近い転てつ器の指定を使う
            const passed = cuts.filter((c) => (c.side === "left" ? middle < c.x : middle > c.x)).sort((a, b) => Math.abs(a.x - middle) - Math.abs(b.x - middle));
            return { from: xs[i], to, thick: passed[0]?.thick ?? isMainTrack(id) };
        });
        for (const s of spans) rail([{ x: s.from, y: ty }, { x: s.to, y: ty }], s.thick, [id]);

        // 転換できない交差は、相手側の線を、交差する場所を通る1本の線にして描く
        n.groups.forEach((g, i) => {
            if (i === main.get(id)) return;
            for (const l of g.left) for (const r of g.right) {
                const [p, q] = [leave(l, "right", id), leave(r, "left", id)];
                const [a, b] = [{ x: p.x, y: y(l) }, { x: q.x, y: y(r) }];
                const straight = a.y === b.y ? (a.x + b.x) / 2 : a.x + ((b.x - a.x) * (ty - a.y)) / (b.y - a.y);
                const points = [a, { x: at.crossX(id, straight), y: ty }, b];
                rail(points, thickSlant([l, id, r], p, q), [l, id, r], [at.edgeX(l, id), at.edgeX(id, r)]);
                for (const [left, right] of [[l, id], [id, r]]) {
                    const h = onLine(points, at.edgeX(left, right));
                    border(at.edgeX(left, right), h.y, h.slope);
                }
            }
        });

        if (n.stub) return;
        const move = adjust.shift("track_label", id);
        put("trackName", { x: at.nameX(id) + move.dx, y: ty + move.dy, name: `(${view.short(id)})`, number: numbers.get(id) });
    });

    function putPoints(id, side, tree, depth) {
        if (!tree || tree.leaf) return;
        const x = at.pointX(id, side, tree, depth);
        const d = side === "left" ? -1 : 1;
        if (tree.unknown) {
            put("point", { x, y: y(id), name: "転てつ器不明", known: false });
            return;
        }
        const leaves = (t) => (!t ? [] : t.leaf ? [t.leaf] : t.unknown || [...leaves(t.normal), ...leaves(t.reverse)]);
        /** この転てつ器から先の、線路の向き。ここで段を離れるなら斜め、そうでなければまっすぐ */
        const heading = (t) => {
            const list = leaves(t);
            const nb = list[0];
            if (list.length > 1 || laneOf(nb) === laneOf(id) || leave(id, side, nb).x !== x) return { x: d, y: 0 };
            return { x: leave(nb, outside[side], id).x - x || d, y: y(nb) - y(id) };
        };
        const move = adjust.shift("switch_label", tree.sw, id);
        put("point", { x, y: y(id), normal: heading(tree.normal), reverse: heading(tree.reverse), name: switchName(tree.sw, id), known: true, ...move });
        putPoints(id, side, tree.normal, depth + 1);
        putPoints(id, side, tree.reverse, depth + 1);
    }

    /** 標識を付ける転てつ器か交差の、左右の位置 */
    function markStart(mark, tree) {
        return tree ? at.pointX(mark.id, mark.side, tree, 0) : at.crossX(mark.id);
    }
    /** 標識のある転てつ器や交差から、分かれた線に沿った折れ線。左から順に並べる */
    function legLine(mark, tree, leg) {
        const { side } = mark;
        const back = outside[side];
        const points = [{ x: markStart(mark, tree), y: y(mark.id) }];
        for (let j = 1; j < leg.ids.length && nodes.has(leg.ids[j]); j++) {
            const [a, b] = [leg.ids[j - 1], leg.ids[j]];
            if (!nodes.get(a)[side].has(b)) break;
            const through = (id, from) => nodes.get(id).groups.length > 1 && !nodes.get(id).groups[main.get(id)][from === a ? back : side].includes(from);
            // 転換できない交差を渡る線は、交差する場所だけを通る
            if (!through(a, b)) points.push({ x: leave(a, side, b).x, y: y(a) });
            points.push(through(b, a) ? { x: at.crossX(b), y: y(b) } : { x: leave(b, back, a).x, y: y(b) });
        }
        return points.sort((p, q) => p.x - q.x);
    }

    const isMain = (l, r) => {
        const group = (id, side, nb) => nodes.get(id).groups[main.get(id)][side].includes(nb);
        return group(l, "right", r) && group(r, "left", l);
    };
    for (const e of topology.edges) {
        if (laneOf(e.left) === laneOf(e.right) || !isMain(e.left, e.right)) continue;
        const [p, q] = [leave(e.left, "right", e.right), leave(e.right, "left", e.left)];
        const points = [{ x: p.x, y: y(e.left) }, { x: q.x, y: y(e.right) }];
        const x = at.edgeX(e.left, e.right);
        rail(points, thickSlant([e.left, e.right], p, q), [e.left, e.right], [x]);
        const h = onLine(points, x);
        border(x, h.y, h.slope);
    }

    for (const p of posts) elements.push(...postElements(p, y(p.track)));
    for (const o of openings) put("opening", { x: o.x, y: y(o.track), direction: o.direction, name: o.name });
    for (const p of platforms) {
        // 線路の間にあれば、空いている高さの中央に置く
        const centers = p.boxList.map((b) => {
            const next = b.up ? b.lane - 1 : b.lane + 1;
            const other = tallest(boxes[next]?.[b.up ? "down" : "up"] ?? [], p.x0, p.x1);
            const [own, d] = [laneY[b.lane], b.up ? -1 : 1];
            const near = own + d * b.near;
            const least = near + d * (METRICS.platform / 2 + 4);
            return other ? (near + laneY[next] - d * other) / 2 : least;
        });
        const half = METRICS.platform / 2;
        if (!p.wrap) for (const c of centers) put("platform", { x0: p.x0, x1: p.x1, y: c });
        else {
            const line = y(p.wrap.track);
            const [c, c2] = centers;
            const { near, far } = p.wrap;
            const inner = p.wrap.side === "left" ? p.x1 : p.x0;
            let points;
            if (c2 === undefined) {
                // L字。箱から、行き止まりの線の高さまで延ばす
                const end = c < line ? line + half : line - half;
                const [edge, turn] = c < line ? [c - half, c + half] : [c + half, c - half];
                points = [[far, edge], [inner, edge], [inner, turn], [near, turn], [near, end], [far, end]];
            } else {
                // コの字。線の両側の箱を、行き止まりの先でつなぐ
                const [a, b] = [c, c2].sort((m, n) => m - n);
                // reach の線があれば、つないだ所をその線の高さまで延ばす
                const other = p.wrap.reach === undefined ? undefined : y(p.wrap.reach);
                const top = other < a ? [[near, a - half], [near, other - half], [far, other - half]] : [[far, a - half]];
                const bottom = other > b ? [[far, other + half], [near, other + half], [near, b + half]] : [[far, b + half]];
                points = [[inner, a - half], ...top, ...bottom, [inner, b + half], [inner, b - half], [near, b - half], [near, a + half], [inner, a + half]];
            }
            put("platformShape", { points });
        }
        if (p.crossing) {
            const x = p.crossing === "left" ? p.x0 - CROSSING_GAP : p.x1 + CROSSING_GAP;
            const [top, bottom] = [y(p.track), y(p.opposite ?? p.track)].sort((a, b) => a - b);
            put("roadCrossing", { x, top, bottom });
        }
    }
    for (const s of equipment.signs) {
        if (s.kind === "clearance" && drawn(s.track)) put("clearance", { x: along(s.track, s.at), y: y(s.track) + (s.side === "above" ? -METRICS.clearance : METRICS.clearance) });
    }
    for (const c of equipment.crossings) {
        if (!drawn(c.track) || !drawn(c.to ?? c.track)) continue;
        const [top, bottom] = [y(c.track), y(c.to ?? c.track)].sort((a, b) => a - b);
        put("roadCrossing", { x: along(c.track, c.at), top, bottom, name: c.name });
    }

    const stationNames = stationLabels.flatMap(({ name, tracks: ids, platform }) => {
        const shown = ids.filter(drawn);
        if (shown.length === 0) return [];
        // ホームがあれば、その真ん中に書く
        const box = platform && platforms.find((p) => p.track === platform);
        const x = box ? (box.x0 + box.x1) / 2 : (Math.min(...shown.map((id) => endX(id, "left"))) + Math.max(...shown.map((id) => endX(id, "right")))) / 2;
        return [{ x, name }];
    });

    // 車両接触限界標識。左右の位置は線形に合わせて決まっているので、2本の線の間で高さを選ぶ
    const fits = (x) => {
        const taken = elements.filter((e) => e.type !== "rail").flatMap(draw).filter((q) => q.x0 < x + 5 && q.x1 > x - 5);
        return (h) => taken.every((q) => q.y1 < h - 5 || q.y0 > h + 5);
    };
    const again = new Map();
    for (const { mark, tree, x } of at.marks) {
        const heights = mark.legs.map((leg) => onLine(legLine(mark, tree, leg), x).y);
        const own = Math.abs(heights[0] - y(mark.id)) <= Math.abs(heights[1] - y(mark.id)) ? 0 : 1;
        const [a, b] = [heights[own], heights[1 - own]];
        const [gap, d] = [Math.abs(a - b), Math.sign(b - a)];
        const near = Math.min(METRICS.clearance, gap / 2);
        const h = [near, gap - near, gap / 2, gap * 0.35, gap * 0.65].map((v) => a + d * v).find(fits(x));
        const before = markGaps.get(mark) ?? {};
        // 線の間が狭ければ、合流箇所からの幅を広げる。信号機でふさがっていれば、その先まで離す
        if (gap < CLEARANCE_GAP) again.set(mark, { ...before, width: Math.min(400, Math.abs(x - markStart(mark, tree)) * (CLEARANCE_GAP / Math.max(gap, 2)) * 1.05) });
        else if (h === undefined && !before.clear) again.set(mark, { ...before, clear: true });
        else if (h === undefined) at.warnings.push(`${mark.label}の車両接触限界標識が、ほかの記号に重なっています`);
        put("clearance", { x, y: h ?? a + d * near, mark });
    }
    if (again.size && options.retry !== 0) {
        return placeElements(allSignals, topology, { ...options, retry: (options.retry ?? 8) - 1 }, new Map([...markGaps, ...again]));
    }

    // 転てつ器の名前が斜めの線に重なるときは、左右へずらす。手で動かした名前は、そのままにする
    const slants = elements.filter((e) => e.type === "rail").flatMap((e) => e.points.slice(1).map((b, i) => [e.points[i], b])).filter(([a, b]) => a.y !== b.y);
    const crossed = (t) => slants.some(([a, b]) => {
        const xs = [t.y0 - 1, t.y1 + 1].map((h) => a.x + ((b.x - a.x) * (Math.min(Math.max(h, Math.min(a.y, b.y)), Math.max(a.y, b.y)) - a.y)) / (b.y - a.y));
        return Math.max(t.y0, Math.min(a.y, b.y)) <= Math.min(t.y1, Math.max(a.y, b.y)) && Math.max(...xs) > t.x0 - 2 && Math.min(...xs) < t.x1 + 2;
    });
    for (const e of elements.filter((q) => q.type === "point" && q.known && !q.dx && !q.dy)) {
        const label = (dx) => draw({ ...e, dx }).find((q) => q.layer === 3);
        const dx = [0, -8, 8, -16, 16, -24, 24, -32, 32].find((d) => !crossed(label(d)));
        if (dx) e.dx = dx;
    }

    /** 図の左右の端で、外へ続く線の高さ */
    const heights = (side) => [...nodes].filter(([, n]) => !n.stub && n.continues?.[side]).map(([id]) => y(id));
    const extents = [...at.extent.values()];
    if (stationNames.length) {
        const top = Math.min(...elements.flatMap(draw).map((q) => q.y0));
        for (const s of stationNames) put("stationName", { ...s, y: top - 14 });
    }
    return {
        elements, railEnds, heights, spanOf: (id) => at.extent.get(id),
        from: Math.min(...extents.map((s) => s.from)), to: Math.max(...extents.map((s) => s.to)),
        stands: standing.map((s) => ({ name: s.name, x: endX(s.track, s.side), def: s.def })),
        warnings: at.warnings, check: at.check,
    };
}

module.exports = { placeElements };
