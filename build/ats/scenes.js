// signal.toml の信号機をつないで、列車の通り道(進路の並び)と、停止させる信号機を決めた場面を作る。
const { buildTopology, chainOf } = require("../diagram/topology");

const front = (dir) => (dir === "right" ? "right" : "left");

function buildPaths(signals) {
    const topology = buildTopology(signals);
    const chains = new Map(Object.entries(signals).map(([name, def]) => [name, chainOf(def)]).filter(([, c]) => c.length));
    const follows = (a, b) => {
        const [da, db] = [signals[a], signals[b]];
        if (a === b || da.direction !== db.direction) return false;
        const last = chains.get(a).at(-1);
        const first = chains.get(b)[0];
        if (db.auto) return topology.nodes.get(last)[front(da.direction)].has(first);
        return first === last;
    };
    const next = new Map([...chains.keys()].map((a) => [a, [...chains.keys()].filter((b) => follows(a, b))]));
    const hasPrev = new Set([...next.values()].flat());
    const paths = [];
    const walk = (seq, used) => {
        const tail = seq.at(-1);
        const more = next.get(tail).filter((b) => !chains.get(b).slice(signals[b].auto ? 0 : 1).some((t) => used.has(t)));
        if (!more.length) paths.push(seq);
        else for (const b of more) walk([...seq, b], new Set([...used, ...chains.get(b)]));
    };
    for (const name of chains.keys()) if (!hasPrev.has(name)) walk([name], new Set(chains.get(name)));
    return { paths, chains, topology };
}

/**
 * 場面は、通り道 × 停止させる信号機。停止させる信号機の手前まで、てこを引く。
 * 停止させる信号機がてこ付きなら引かず、自動の閉そく信号機なら、その先の軌道回路に列車を置く。
 * @returns {{ id, direction, levers, tracks, ahead, signals }[]}
 *   tracks は列車の通る軌道回路(停止させる信号機の手前まで)。stop は、停止させる信号機(null は通り道の終わり)
 */
function buildScenes(signals) {
    const { paths, chains, topology } = buildPaths(signals);
    const scenes = [];
    const seen = new Set();
    for (const path of paths) {
        for (let k = 1; k <= path.length; k++) {
            const used = path.slice(0, k);
            const stop = path[k] ?? null;
            const tracks = [];
            for (const s of used) for (const t of chains.get(s)) if (tracks.at(-1) !== t) tracks.push(t);
            const ahead = stop && signals[stop].auto ? chains.get(stop).slice(0, 1) : [];
            // 誘導信号機は、行き先に列車がいるときだけ開く
            for (const s of used) if (signals[s].kind === "shunt_call_on") ahead.push(signals[s].destination);
            const scene = {
                direction: signals[path[0]].direction,
                levers: used.filter((s) => !signals[s].auto),
                tracks, ahead, stop, signals: used,
            };
            const key = JSON.stringify([scene.direction, scene.levers, tracks, ahead]);
            if (!seen.has(key)) {
                seen.add(key);
                scenes.push({ id: scenes.length, ...scene });
            }
        }
    }
    return { scenes, topology };
}

module.exports = { buildPaths, buildScenes };
