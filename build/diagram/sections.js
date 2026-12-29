// 図に描く範囲を決める。図は、駅構内の図と、連動駅から連動駅までの図の2種類とする。
//   駅構内 … 駅の外側は、線ごとに、いちばん近い閉そく信号機3つか、隣駅の出発または場内信号機1つの、近いほうまで
//   連動駅間 … 両駅の、この区間へ出る出発相当の信号機まで。複線では、この区間から入る場内信号機も含める
//
// 駅は、見出し(### 北港駅 ###)の下の信号機の名前に多く使われている略号で見分ける
// (名前の付け方は docs/usage/signal-toml.md)。てこのある駅を、連動駅とみなす。
const { chainOf } = require("./topology");

const BLOCK_SIGNALS = 3; // 駅構内の図に入れる閉そく信号機の数
const CODE = /^([A-Za-z]+)\d/;

/** @returns {Map<string, { name: string, interlocked: boolean }>} 駅の略号ごとの、駅名と、連動駅かどうか */
function readStations(signals, headings) {
    const votes = new Map();
    for (const name of Object.keys(signals)) {
        const [code, heading] = [name.match(CODE)?.[1], headings.get(name)];
        if (!code || !heading) continue;
        if (!votes.has(heading)) votes.set(heading, new Map());
        votes.get(heading).set(code, (votes.get(heading).get(code) || 0) + 1);
    }
    const stations = new Map();
    votes.forEach((codes, heading) => {
        const [code] = [...codes].reduce((a, b) => (b[1] > a[1] ? b : a));
        if (stations.has(code)) return;
        const interlocked = Object.entries(signals).some(([name, d]) => !d.auto && !d.opening_lever && name.match(CODE)?.[1] === code);
        stations.set(code, { name: heading.replace(/駅$/, ""), interlocked });
    });
    return stations;
}

/**
 * 図ごとに、描く軌道回路を決める。指定がなければ、すべての連動駅の構内と、隣り合う連動駅の間の図を作る。
 * @param {(def: object) => boolean} isShunt 入換信号機など、範囲を決めるときに数えない信号機か
 * @returns {{ ends: string[], station?: string, stubs: Set<string>, id: string|null, title: string|null, tracks: Set<string>, signals: Set<string>, cuts: object[] }[]}
 *   ends は図の両端の連動駅、station は構内の図の駅、stubs は範囲の外へ出る線として短く描く軌道回路。
 *   signals は、範囲を決めるのに使った信号機。cuts は、どこで切ったかの説明。id が null なら、全体で1枚
 */
function planSections(topology, stations, signals, isShunt, { station, from, to } = {}) {
    const { nodes } = topology;
    const codeOf = (id) => {
        const code = id.match(CODE)?.[1];
        return stations.get(code)?.interlocked ? code : null;
    };
    const near = (id) => [...nodes.get(id).left, ...nodes.get(id).right];
    const ahead = (id, side) => [...nodes.get(id)[side]];
    const mains = Object.entries(signals).filter(([, d]) => !d.opening_lever && !isShunt(d) && nodes.has(chainOf(d)[0]))
        .map(([name, d]) => ({ name, auto: Boolean(d.auto), side: d.direction, chain: chainOf(d), code: codeOf(name) }));
    const standing = new Map(); // 軌道回路 → そこを発点とする(自動なら、そこから受け持つ)信号機
    for (const s of mains) standing.set(s.chain[0], [...(standing.get(s.chain[0]) || []), s]);
    const levers = (id) => (standing.get(id) || []).filter((s) => !s.auto);
    const tracksOf = (code) => [...nodes.keys()].filter((id) => codeOf(id) === code);

    // 連動駅の外の軌道回路を、つながったひとまとまりごとに分け、どの連動駅に接するかを調べる
    const areas = [];
    const seen = new Set();
    nodes.forEach((_, start) => {
        if (seen.has(start) || codeOf(start)) return;
        const area = { tracks: [start], touches: new Set() };
        seen.add(start);
        for (const id of area.tracks) for (const nb of near(id)) {
            const code = codeOf(nb);
            if (code) area.touches.add(code);
            else if (!seen.has(nb)) seen.add(nb), area.tracks.push(nb);
        }
        areas.push(area);
    });
    const next = new Map();
    const connect = (a, b) => {
        if (a === b) return;
        for (const [x, y] of [[a, b], [b, a]]) next.set(x, (next.get(x) || new Set()).add(y));
    };
    for (const { touches } of areas) for (const a of touches) for (const b of touches) connect(a, b);
    for (const e of topology.edges) {
        const [a, b] = [codeOf(e.left), codeOf(e.right)];
        if (a && b) connect(a, b);
    }

    const stationFigure = (code) => {
        const tracks = new Set(tracksOf(code));
        const used = new Set();
        const cuts = [];
        for (const side of ["left", "right"]) {
            const queue = [...tracks].filter((id) => codeOf(id) === code)
                .flatMap((id) => ahead(id, side).filter((nb) => codeOf(nb) !== code).map((nb) => ({ id: nb, blocks: { left: [], right: [] } })));
            for (const { id, blocks } of queue) {
                if (tracks.has(id)) continue;
                tracks.add(id);
                const count = { ...blocks };
                let cut = null;
                // 軌道回路の手前の端、先の端の順に、立っている信号機を見る
                for (const near of [true, false]) {
                    const here = (standing.get(id) || []).filter((x) => (x.auto === (x.side === side)) === near);
                    const neighbor = here.filter((x) => !x.auto && x.code !== code).map((x) => x.name);
                    for (const x of here.filter((y) => y.auto)) count[x.side] = [...count[x.side], x.name];
                    const full = Object.values(count).find((list) => list.length >= BLOCK_SIGNALS);
                    if (neighbor.length || full) {
                        cut = { side, track: id, by: neighbor.length ? "neighbor" : "block", signals: neighbor.length ? neighbor : full };
                        break;
                    }
                }
                if (cut) {
                    cut.signals.forEach((n) => used.add(n));
                    cuts.push(cut);
                    continue;
                }
                const further = ahead(id, side);
                if (further.length === 0) cuts.push({ side, track: id, by: "end", signals: [] });
                further.forEach((nb) => queue.push({ id: nb, blocks: count }));
            }
        }
        return { ends: [code], stubs: new Set(), station: code, id: code, title: `${stations.get(code).name}駅構内`, tracks, signals: used, cuts };
    };

    const sectionFigure = (codes) => {
        const chosen = new Set(codes);
        const ends = [codes[0], codes[codes.length - 1]];
        const between = new Set(areas.filter((x) => [...x.touches].filter((c) => chosen.has(c)).length > 1).flatMap((x) => x.tracks));
        for (const c of codes.slice(1, -1)) tracksOf(c).forEach((id) => between.add(id));
        const tracks = new Set(between);
        const used = new Set();
        const cuts = [];
        ends.forEach((code, i) => {
            const target = (id) => between.has(id) || codeOf(id) === ends[1 - i];
            /** 着点から先へ、次の信号機に出会わずに区間へ出られるなら、最初に出る軌道回路を返す */
            const exits = (s) => {
                const found = [];
                const visited = new Set();
                const queue = [s.chain[s.chain.length - 1]];
                for (const id of queue) {
                    if (visited.has(id)) continue;
                    visited.add(id);
                    if (target(id)) found.push(id);
                    else if (codeOf(id) === code && !levers(id).some((x) => x.side === s.side)) queue.push(...ahead(id, s.side));
                }
                return found;
            };
            const own = mains.filter((s) => !s.auto && s.code === code);
            const starting = own.filter((s) => !target(s.chain[0])).map((s) => ({ ...s, exits: exits(s) })).filter((s) => s.exits.length);
            const single = new Set(starting.flatMap((s) => s.exits));
            // 出発と同じ線から入るなら単線なので、場内は範囲を決めるのに使わない
            const home = own.filter((s) => target(s.chain[0]) && !single.has(s.chain[0]));
            for (const s of [...starting, ...home]) {
                s.chain.forEach((id) => tracks.add(id));
                used.add(s.name);
            }
            starting.forEach((s) => s.exits.forEach((id) => tracks.add(id)));
            // 着点から区間までの間も描く
            for (const s of starting) {
                const queue = [s.chain[s.chain.length - 1]];
                for (const id of queue) if (!target(id)) tracks.add(id), queue.push(...ahead(id, s.side).filter((nb) => !tracks.has(nb)));
            }
            cuts.push({ station: stations.get(code).name, starting: starting.map((s) => s.name), home: home.map((s) => s.name) });
        });
        // 範囲の外へ分かれる線は、転てつ器の形が分かるように、分かれた先を短く描く
        const branches = [...tracks].flatMap((id) => ["left", "right"].flatMap((side) => {
            const list = ahead(id, side);
            return list.some((nb) => tracks.has(nb)) ? list.filter((nb) => !tracks.has(nb)) : [];
        }));
        branches.forEach((id) => tracks.add(id));
        return { ends, stubs: new Set(branches), id: `${ends[0]}-${ends[1]}`, title: `${stations.get(ends[0]).name}〜${stations.get(ends[1]).name}`, tracks, signals: used, cuts };
    };

    const find = (given) => {
        const hit = [...stations].find(([code, s]) => code === given || s.name === given || `${s.name}駅` === given);
        const usable = [...stations].filter(([, s]) => s.interlocked).map(([code, s]) => `${code}(${s.name})`).join("・");
        if (!hit || !hit[1].interlocked) throw new Error(`"${given}" は連動駅ではありません。指定できるのは ${usable || "(なし)"} です`);
        return hit[0];
    };
    if ((from === undefined) !== (to === undefined)) throw new Error("--from と --to は、両方を指定してください");
    if (station !== undefined && from !== undefined) throw new Error("--station は、--from・--to と一緒に使えません");
    if (station !== undefined) return [stationFigure(find(station))];

    const order = leftToRight(nodes, codeOf);
    if (from === undefined) {
        const all = [
            ...order.map(stationFigure),
            ...order.flatMap((a, i) => order.slice(i + 1).filter((b) => next.get(a)?.has(b)).map((b) => sectionFigure([a, b]))),
        ];
        return all.length ? all : [{ ends: [], stubs: new Set(), id: null, title: null, tracks: new Set(nodes.keys()), signals: new Set(), cuts: [] }];
    }
    const [a, b] = [find(from), find(to)];
    if (a === b) throw new Error("--from と --to には、別の駅を指定してください");
    const back = new Map([[a, null]]);
    for (const c of back.keys()) for (const n of next.get(c) || []) if (!back.has(n)) back.set(n, c);
    if (!back.has(b)) throw new Error(`${from} と ${to} は、線路でつながっていません`);
    const path = [];
    for (let c = b; c !== null; c = back.get(c)) path.unshift(c);
    if (order.indexOf(a) > order.indexOf(b)) path.reverse();
    return [sectionFigure(path)];
}

/** 図の範囲をどこで決めたかの説明 */
function describeCuts(section) {
    const names = { left: "左", right: "右" };
    return section.cuts.map((c) => {
        if (c.station) return `${c.station}: 出発 ${c.starting.join("・") || "なし"}${c.home.length ? `、場内 ${c.home.join("・")}` : ""} まで`;
        if (c.by === "end") return `${names[c.side]}(${c.track}): 線路の終点まで`;
        return `${names[c.side]}(${c.track}): ${c.by === "block" ? `閉そく信号機 ${c.signals.join("・")}` : `隣駅の信号機 ${c.signals.join("・")}`} まで`;
    });
}

/** 連動駅を、図の左から順に並べる */
function leftToRight(nodes, stationOf) {
    const depth = new Map();
    const open = new Set();
    const visit = (id) => {
        if (depth.has(id)) return depth.get(id);
        if (open.has(id)) return 0; // 輪になった並びは、列を決めるところで止める
        open.add(id);
        const d = Math.max(0, ...[...nodes.get(id).left].map((l) => visit(l) + 1));
        depth.set(id, d);
        return d;
    };
    // 左端に並ぶ行き止まりの線に左右されないように、駅の中でいちばん右の軌道回路で比べる
    const deepest = new Map();
    nodes.forEach((_, id) => {
        const s = stationOf(id);
        if (s) deepest.set(s, Math.max(deepest.get(s) ?? 0, visit(id)));
    });
    return [...deepest.keys()].sort((a, b) => deepest.get(a) - deepest.get(b));
}

/** つながりのうち、tracks に入るものだけを残す。外へ続く側は、continues に入れる */
function restrict(topology, tracks, stubs = new Set()) {
    const prune = (tree) => {
        if (!tree) return null;
        if (tree.leaf) return tracks.has(tree.leaf) ? tree : null;
        if (tree.unknown) {
            const rest = tree.unknown.filter((id) => tracks.has(id));
            return rest.length === 0 ? null : rest.length === 1 ? { leaf: rest[0] } : { unknown: rest };
        }
        const [normal, reverse] = [prune(tree.normal), prune(tree.reverse)];
        return normal && reverse ? { sw: tree.sw, normal, reverse } : normal || reverse;
    };
    const keep = (ids) => [...ids].filter((id) => tracks.has(id));
    const nodes = new Map();
    topology.nodes.forEach((n, id) => {
        if (!tracks.has(id)) return;
        const groups = n.groups.map((g) => ({ left: keep(g.left), right: keep(g.right) }));
        const used = groups.map((g, i) => i).filter((i) => groups.length === 1 || groups[i].left.length || groups[i].right.length);
        nodes.set(id, {
            ...n,
            stub: stubs.has(id),
            left: new Set(keep(n.left)),
            right: new Set(keep(n.right)),
            groups: used.map((i) => groups[i]),
            turnouts: { left: used.map((i) => prune(n.turnouts.left[i])), right: used.map((i) => prune(n.turnouts.right[i])) },
            continues: { left: n.left.size > 0 && keep(n.left).length === 0, right: n.right.size > 0 && keep(n.right).length === 0 },
        });
    });
    return { ...topology, nodes, edges: topology.edges.filter((e) => tracks.has(e.left) && tracks.has(e.right)) };
}

module.exports = { readStations, planSections, describeCuts, restrict, leftToRight };
