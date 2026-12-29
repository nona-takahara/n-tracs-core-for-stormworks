// 図に描く範囲を決める。1枚の図は、ある連動駅から別の連動駅までとする。
//
// 駅は、見出し(### 北港駅 ###)の下の信号機の名前に多く使われている略号で見分ける
// (名前の付け方は docs/usage/signal-toml.md)。てこのある駅を、連動駅とみなす。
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
 * 図ごとに、描く軌道回路を決める。from と to がなければ、隣り合う連動駅どうしの図をすべて作る。
 * @returns {{ id: string|null, title: string|null, tracks: Set<string> }[]} id が null なら、全体で1枚
 */
function planSections(topology, stations, { from, to } = {}) {
    const { nodes } = topology;
    const stationOf = (id) => {
        const code = id.match(CODE)?.[1];
        return stations.get(code)?.interlocked ? code : null;
    };
    const near = (id) => [...nodes.get(id).left, ...nodes.get(id).right];

    // 連動駅の外の軌道回路を、つながったひとまとまりごとに分け、どの連動駅に接するかを調べる
    const areas = [];
    const seen = new Set();
    nodes.forEach((_, start) => {
        if (seen.has(start) || stationOf(start)) return;
        const area = { tracks: [start], touches: new Set() };
        seen.add(start);
        for (const id of area.tracks) for (const nb of near(id)) {
            const station = stationOf(nb);
            if (station) area.touches.add(station);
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
        const [a, b] = [stationOf(e.left), stationOf(e.right)];
        if (a && b) connect(a, b);
    }

    const section = (codes) => {
        const chosen = new Set(codes);
        const tracks = new Set([...nodes.keys()].filter((id) => chosen.has(stationOf(id))));
        for (const area of areas) {
            const touched = [...area.touches].filter((c) => chosen.has(c));
            if (touched.length === 0) continue;
            // 図の外の駅へ続く側は、駅に接する軌道回路だけを描く
            const whole = [...area.touches].every((c) => chosen.has(c));
            area.tracks.filter((id) => whole || near(id).some((nb) => chosen.has(stationOf(nb)))).forEach((id) => tracks.add(id));
        }
        const [a, b] = [codes[0], codes[codes.length - 1]];
        return { id: `${a}-${b}`, title: `${stations.get(a).name}〜${stations.get(b).name}`, tracks };
    };

    if (from === undefined && to === undefined) {
        const order = leftToRight(nodes, stationOf);
        const pairs = order.flatMap((a, i) => order.slice(i + 1).filter((b) => next.get(a)?.has(b)).map((b) => [a, b]));
        return pairs.length ? pairs.map(section) : [{ id: null, title: null, tracks: new Set(nodes.keys()) }];
    }
    if (from === undefined || to === undefined) throw new Error("--from と --to は、両方を指定してください");
    const find = (given) => {
        const hit = [...stations].find(([code, s]) => code === given || s.name === given || `${s.name}駅` === given);
        const usable = [...stations].filter(([, s]) => s.interlocked).map(([code, s]) => `${code}(${s.name})`).join("・");
        if (!hit || !hit[1].interlocked) throw new Error(`"${given}" は連動駅ではありません。指定できるのは ${usable || "(なし)"} です`);
        return hit[0];
    };
    const [a, b] = [find(from), find(to)];
    if (a === b) throw new Error("--from と --to には、別の駅を指定してください");
    const back = new Map([[a, null]]);
    for (const c of back.keys()) for (const n of next.get(c) || []) if (!back.has(n)) back.set(n, c);
    if (!back.has(b)) throw new Error(`${from} と ${to} は、線路でつながっていません`);
    const path = [];
    for (let c = b; c !== null; c = back.get(c)) path.unshift(c);
    const order = leftToRight(nodes, stationOf);
    if (order.indexOf(a) > order.indexOf(b)) path.reverse();
    return [section(path)];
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
function restrict(topology, tracks) {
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
            left: new Set(keep(n.left)),
            right: new Set(keep(n.right)),
            groups: used.map((i) => groups[i]),
            turnouts: { left: used.map((i) => prune(n.turnouts.left[i])), right: used.map((i) => prune(n.turnouts.right[i])) },
            continues: { left: n.left.size > 0 && keep(n.left).length === 0, right: n.right.size > 0 && keep(n.right).length === 0 },
        });
    });
    return { ...topology, nodes, edges: topology.edges.filter((e) => tracks.has(e.left) && tracks.has(e.right)) };
}

module.exports = { readStations, planSections, restrict };
