// signal.toml にないもの(ホーム、番線、柱の位置、標識、踏切)を diagram.toml から読む。
// 書き方の誤りは止める。名前が signal.toml にない指定は、知らせて使わない。
const { chainOf } = require("./topology");

const SIGN_KEYS = {
    train_stop: ["between", "track", "at", "direction", "for"],
    vehicle_stop: ["between", "track", "at", "direction", "for"],
    repeater: ["name", "track", "at", "direction", "for"],
    clearance: ["track", "at", "side"],
    route_indicator: ["on", "with"],
    route_forecast: ["on"],
};

function readEquipment(config, topology, signals) {
    const warnings = [];
    const tracks = (id) => topology.nodes.has(id);
    const isSignal = (id) => Object.hasOwn(signals, id) && chainOf(signals[id]).length > 0;
    const read = (title, keys, required, use) => {
        const list = config[title] ?? [];
        if (!Array.isArray(list)) throw new Error(`${title} は [[${title}]] の形で書いてください`);
        return list.flatMap((entry, i) => {
            const where = `${i + 1} 番目の [[${title}]]`;
            const allowed = typeof keys === "function" ? keys(entry, where) : keys;
            const wrong = Object.keys(entry).filter((k) => !allowed.includes(k));
            if (wrong.length) throw new Error(`${where} に ${wrong.join("・")} は書けません。書けるのは ${allowed.join("・")} です`);
            for (const k of required) if (entry[k] === undefined) throw new Error(`${where} に ${k} がありません`);
            const missing = use(entry, where).filter(Boolean);
            if (missing.length === 0) return [{ ...entry }];
            warnings.push(`${missing.join("・")} が signal.toml にないので、${where} は使いません`);
            return [];
        });
    };
    const text = (e, k, where) => {
        if (typeof e[k] !== "string" || e[k] === "") throw new Error(`${where} の ${k} は文字列で書いてください`);
    };
    const ratio = (e, k, where) => {
        if (!(typeof e[k] === "number" && e[k] >= 0 && e[k] <= 1)) throw new Error(`${where} の ${k} は 0 から 1 までの数で書いてください`);
    };
    const oneOf = (e, k, values, where) => {
        if (!values.includes(e[k])) throw new Error(`${where} の ${k} は ${values.map((v) => `"${v}"`).join(" か ")} にしてください`);
    };
    const names = (e, k, where) => {
        if (!Array.isArray(e[k]) || e[k].length === 0 || e[k].some((v) => typeof v !== "string")) throw new Error(`${where} の ${k} は ["名前"] の形で書いてください`);
    };
    const lost = (ids, known) => ids.filter((id) => !known(id));

    const platforms = read("platform", ["track", "from", "to_track", "to", "side", "opposite", "crossing", "wrap", "both_sides", "reach"], ["track", "side"], (e, where) => {
        // 反対側にも箱を置くホームは、位置を自動で決めるので、from と to を省ける
        if (e.opposite !== undefined) e.from ??= 0, e.to ??= 1;
        for (const k of ["from", "to"]) if (e[k] === undefined) throw new Error(`${where} に ${k} がありません`);
        text(e, "track", where), ratio(e, "from", where), ratio(e, "to", where), oneOf(e, "side", ["above", "below"], where);
        if (e.to_track !== undefined) text(e, "to_track", where);
        else if (e.from >= e.to) throw new Error(`${where} の from は to より小さくしてください`);
        for (const k of ["opposite", "wrap", "reach"]) if (e[k] !== undefined) text(e, k, where);
        if (e.crossing !== undefined) oneOf(e, "crossing", ["left", "right"], where);
        if (e.both_sides !== undefined && typeof e.both_sides !== "boolean") throw new Error(`${where} の both_sides は true か false で書いてください`);
        if (e.both_sides && e.wrap === undefined) throw new Error(`${where} の both_sides は、wrap と一緒に書いてください`);
        if (e.wrap !== undefined && tracks(e.wrap)) {
            const n = topology.nodes.get(e.wrap);
            if (n.left.size > 0 && n.right.size > 0) throw new Error(`${where} の wrap の ${e.wrap} は、行き止まりではありません`);
        }
        if (e.reach !== undefined && !e.both_sides) throw new Error(`${where} の reach は、both_sides と一緒に書いてください`);
        if (e.reach !== undefined && tracks(e.reach)) {
            const n = topology.nodes.get(e.reach);
            if (n.left.size > 0 && n.right.size > 0) throw new Error(`${where} の reach の ${e.reach} は、行き止まりではありません`);
        }
        return lost([e.track, e.to_track ?? e.track, e.opposite ?? e.track, e.wrap ?? e.track, e.reach ?? e.track], tracks);
    });
    const numbers = read("track_number", ["track", "number"], ["track", "number"], (e, where) => {
        text(e, "track", where), text(e, "number", where);
        return lost([e.track], tracks);
    });
    const masts = read("mast", ["signal", "distance"], ["signal", "distance"], (e, where) => {
        text(e, "signal", where);
        if (!Number.isFinite(e.distance)) throw new Error(`${where} の distance は数で書いてください`);
        return lost([e.signal], isSignal);
    });
    const stations = read("station", ["name", "code", "track"], ["name", "track"], (e, where) => {
        text(e, "name", where), text(e, "track", where);
        if (e.code !== undefined) text(e, "code", where);
        return lost([e.track], tracks);
    });
    const seen = new Set();
    const sharedMasts = read("shared_mast", ["signals", "only_top_high"], ["signals"], (e, where) => {
        names(e, "signals", where);
        if (e.only_top_high !== undefined && typeof e.only_top_high !== "boolean") throw new Error(`${where} の only_top_high は true か false で書いてください`);
        const missing = lost(e.signals, isSignal);
        if (missing.length) return missing;
        if (e.signals.length < 2) throw new Error(`${where} の signals には、2つ以上の信号機を書いてください`);
        const spot = (id) => JSON.stringify([chainOf(signals[id])[0], signals[id].direction, Boolean(signals[id].auto)]);
        for (const id of e.signals) {
            if (spot(id) !== spot(e.signals[0])) throw new Error(`${where} の ${e.signals[0]} と ${id} は、同じ位置に同じ向きで立っていないので、1本の柱にできません`);
            if (seen.has(id)) throw new Error(`${id} が、[[shared_mast]] に2回書かれています`);
            seen.add(id);
        }
        return [];
    });
    const oppositeList = config.opposite_side ?? [];
    if (!Array.isArray(oppositeList) || oppositeList.some((v) => typeof v !== "string")) throw new Error('opposite_side は ["信号機"] の形で書いてください');
    const unknown = lost(oppositeList, isSignal);
    if (unknown.length) warnings.push(`opposite_side の ${unknown.join("・")} が signal.toml にないので、使いません`);
    const opposite = new Set(oppositeList.filter(isSignal));
    const crossings = read("crossing", ["name", "track", "at", "to"], ["track", "at"], (e, where) => {
        if (e.name !== undefined) text(e, "name", where);
        text(e, "track", where), ratio(e, "at", where);
        if (e.to !== undefined) text(e, "to", where);
        return lost([e.track, e.to ?? e.track], tracks);
    });

    const repeaters = new Set((Array.isArray(config.sign) ? config.sign : []).filter((s) => s.kind === "repeater").map((s) => s.name));
    const signs = read("sign", (e, where) => {
        if (!Object.hasOwn(SIGN_KEYS, e.kind)) throw new Error(`${where} の kind の "${e.kind}" は使えません。書けるのは ${Object.keys(SIGN_KEYS).join("・")} です`);
        return ["kind", ...SIGN_KEYS[e.kind]];
    }, ["kind"], (e, where) => {
        const missing = [];
        if (e.kind === "route_indicator" || e.kind === "route_forecast") {
            text(e, "on", where);
            if (e.kind === "route_indicator" && !repeaters.has(e.on)) names(e, "with", where);
            return lost([e.on], (id) => isSignal(id) || repeaters.has(id)).concat(lost(e.with || [], isSignal));
        }
        if (e.between !== undefined) {
            names(e, "between", where);
            if (e.between.length !== 2 || e.track !== undefined || e.at !== undefined) throw new Error(`${where} の場所は、between に2つの軌道回路を書くか、track と at を書いてください`);
            missing.push(...lost(e.between, tracks));
            const [a, b] = e.between;
            if (missing.length === 0 && !topology.nodes.get(a).left.has(b) && !topology.nodes.get(a).right.has(b)) throw new Error(`${where} の ${a} と ${b} は、隣り合っていません`);
        } else {
            text(e, "track", where), ratio(e, "at", where);
            missing.push(...lost([e.track], tracks));
        }
        if (e.kind === "clearance") oneOf(e, "side", ["above", "below"], where);
        else oneOf(e, "direction", ["left", "right"], where);
        if (e.for !== undefined) names(e, "for", where), missing.push(...lost(e.for, isSignal));
        if (e.kind === "repeater") names(e, "for", where);
        return missing;
    });
    return { warnings, platforms, numbers, masts: new Map(masts.map((m) => [m.signal, m.distance])), sharedMasts, crossings, signs, opposite, stations };
}

module.exports = { readEquipment };
