// signal.toml だけから、軌道回路のつながりと、転てつ器のある場所を求める。
// 路線に固有の名前や値は、ここに書かない。
//
// 根拠にするもの:
//   - 進路の並び(start → route_lock → destination)と direction … 左右の並び
//   - update_callback が参照する次の信号機 … 進路の外とのつながり
//   - switches … 分岐のどちらが定位・反位か

/** `### 見出し ###` を、続く信号機のまとまりの名前として読む */
function readHeadings(source) {
    const headings = new Map();
    let current = null;
    for (const line of source.split(/\r?\n/)) {
        const h = line.match(/^###\s*(.*?)\s*#*\s*$/);
        if (h) current = h[1] || null;
        const t = line.match(/^\[([^[\]]+)\]/);
        if (t && current) headings.set(t[1].trim().replace(/^"(.*)"$/, "$1"), current);
    }
    return headings;
}

/** 信号機が受け持つ軌道回路を、列車の進む順に返す */
function chainOf(def) {
    if (def.opening_lever) return [];
    if (def.auto) return def.signal_track || [];
    return [def.start, ...(def.route_lock || []), def.destination].filter(Boolean);
}

/** update_callback が参照する、ほかの信号機の名前 */
function nextSignals(name, def, signals) {
    const code = def.update_callback || "";
    const ids = [...code.matchAll(/["']([^"'\n]+)["']/g)].map((m) => m[1]);
    return [...new Set(ids)].filter((id) => id !== name && Object.hasOwn(signals, id));
}

/** 現示の上限。コールバックの式から読み取れないときは null */
function maxAspect(def) {
    const code = (def.update_callback || "").trim();
    const fixed = code.match(/^[\w.]+\(\s*(\d+)\s*\)$/);
    if (fixed) return Number(fixed[1]);
    if (!/^function\b/.test(code)) return null;
    const returns = [...code.matchAll(/\breturn\s+([^\s;]+)/g)].map((m) => m[1]);
    if (returns.length === 0 || returns.some((r) => !/^\d+$/.test(r))) return null;
    return Math.max(...returns.map(Number));
}

function buildTopology(signals) {
    const nodes = new Map();
    const edges = new Map();
    const warnings = [];
    const node = (id) => {
        if (!nodes.has(id)) nodes.set(id, { id, left: new Set(), right: new Set(), paths: [] });
        return nodes.get(id);
    };
    const connect = (left, right, name) => {
        if (left === right) return;
        node(left).right.add(right);
        node(right).left.add(left);
        const key = JSON.stringify([left, right]);
        if (!edges.has(key)) edges.set(key, { left, right, by: new Set() });
        edges.get(key).by.add(name);
    };

    for (const [name, def] of Object.entries(signals)) {
        const chain = chainOf(def);
        if (chain.length === 0) continue;
        if (def.direction !== "left" && def.direction !== "right") {
            throw new Error(`[${name}] direction は "left" か "right" にしてください`);
        }
        const toRight = def.direction === "right";
        const positions = new Map((def.switches || []).map((s) => [s.sw, s.t]));
        chain.forEach((id, i) => {
            const [prev, next] = [chain[i - 1] ?? null, chain[i + 1] ?? null];
            node(id).paths.push({ left: toRight ? prev : next, right: toRight ? next : prev, positions });
            if (next) connect(...(toRight ? [id, next] : [next, id]), name);
        });
        const last = chain[chain.length - 1];
        for (const nextName of nextSignals(name, def, signals)) {
            const next = signals[nextName];
            const first = chainOf(next)[0];
            if (!first || next.direction !== def.direction) continue;
            connect(...(toRight ? [last, first] : [first, last]), name);
        }
    }

    const located = new Set();
    for (const n of nodes.values()) {
        n.groups = splitCrossing(n);
        n.turnouts = { left: [], right: [] };
        for (const side of ["left", "right"]) {
            for (const group of n.groups) {
                const tree = buildPoints(n, side, group[side]);
                n.turnouts[side].push(tree);
                collectSwitches(tree, located, () =>
                    warnings.push(`${n.id} の${side === "left" ? "左" : "右"}側で ${group[side].join("・")} に分かれますが、どの転てつ器で分かれるかを signal.toml から決められません`));
            }
        }
    }

    const used = new Set(Object.values(signals).flatMap((d) => (d.switches || []).map((s) => s.sw)));
    const unlocated = [...used].filter((s) => !located.has(s));
    for (const [name, def] of Object.entries(signals)) {
        const approach = def.approach_track || [];
        if (approach.length > 0 && def.start && !approach.includes(def.start)) {
            warnings.push(`[${name}] approach_track(${approach.join("・")})に start の ${def.start} が入っていません`);
        }
        for (const m of (def.update_callback || "").matchAll(/get_signal\(\s*["']([^"']+)["']/g)) {
            if (!Object.hasOwn(signals, m[1])) warnings.push(`[${name}] update_callback が参照する ${m[1]} は signal.toml にありません`);
        }
    }
    return { nodes, edges: [...edges.values()], unlocated, warnings };
}

/** 通り抜ける進路を共有しない組に分ける。2組以上なら、転換できない交差(ダイヤモンドクロッシング)である */
function splitCrossing(n) {
    const whole = [{ left: [...n.left], right: [...n.right] }];
    const groups = [];
    for (const p of n.paths) {
        if (!p.left || !p.right) continue;
        const hit = groups.filter((g) => g.left.has(p.left) || g.right.has(p.right));
        const merged = { left: new Set([p.left]), right: new Set([p.right]) };
        for (const g of hit) {
            g.left.forEach((x) => merged.left.add(x));
            g.right.forEach((x) => merged.right.add(x));
            groups.splice(groups.indexOf(g), 1);
        }
        groups.push(merged);
    }
    const covered = (side) => [...n[side]].every((x) => groups.some((g) => g[side].has(x)));
    if (groups.length < 2 || !covered("left") || !covered("right")) return whole;
    return groups.map((g) => ({ left: [...g.left], right: [...g.right] }));
}

/** 片側のつながり先を、転てつ器の定位・反位で分けた木にする。葉はつながり先の名前 */
function buildPoints(n, side, neighbors) {
    if (neighbors.length === 0) return null;
    if (neighbors.length === 1) return { leaf: neighbors[0] };
    const position = (neighbor, sw) => {
        const seen = new Set(n.paths.filter((p) => p[side] === neighbor).map((p) => p.positions.get(sw)));
        return seen.size === 1 ? [...seen][0] : undefined;
    };
    const names = new Set(n.paths.flatMap((p) => [...p.positions.keys()]));
    for (const sw of names) {
        const pos = neighbors.map((x) => position(x, sw));
        if (pos.some((p) => p !== "normal" && p !== "reverse") || new Set(pos).size < 2) continue;
        return {
            sw,
            normal: buildPoints(n, side, neighbors.filter((_, i) => pos[i] === "normal")),
            reverse: buildPoints(n, side, neighbors.filter((_, i) => pos[i] === "reverse")),
        };
    }
    return { unknown: neighbors };
}

function collectSwitches(tree, out, onUnknown) {
    if (!tree || tree.leaf) return;
    if (tree.unknown) return onUnknown();
    out.add(tree.sw);
    collectSwitches(tree.normal, out, onUnknown);
    collectSwitches(tree.reverse, out, onUnknown);
}

/** 木の中で neighbor へ至る道。[{ sw, t, depth, tree }] で、共通側に近い転てつ器が先 */
function pointPath(tree, neighbor, depth = 0) {
    if (!tree) return null;
    if (tree.leaf) return tree.leaf === neighbor ? [] : null;
    if (tree.unknown) return tree.unknown.includes(neighbor) ? [{ sw: null, t: null, depth, tree }] : null;
    for (const t of ["normal", "reverse"]) {
        const rest = pointPath(tree[t], neighbor, depth + 1);
        if (rest) return [{ sw: tree.sw, t, depth, tree }, ...rest];
    }
    return null;
}

module.exports = { readHeadings, chainOf, nextSignals, maxAspect, buildTopology, pointPath };
