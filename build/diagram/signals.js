// 信号機の種別と現示を決め、図に描く「1基」にまとめる。
const ASPECTS = ["警戒", "注意", "減速", "進行"]; // 線の向きは symbols.js

/** 種別。signal.toml に kind がないものは主信号機とする。自動の信号機も主信号機である */
const KINDS = { main: "主信号機", shunt: "入換信号機", call_on: "誘導信号機", shunt_call_on: "誘導信号機" };
/** 誘導信号機の種別 → それを付ける信号機の種別 */
const CALL_ON_HOSTS = { call_on: "main", shunt_call_on: "shunt" };

function kindOf(name, def) {
    const kind = def.kind ?? "main";
    if (!Object.hasOwn(KINDS, kind)) throw new Error(`[${name}] kind の "${kind}" は使えません。書けるのは ${Object.keys(KINDS).filter((k) => k !== "main").join("・")} です(主信号機には書きません)`);
    if (def.auto && kind !== "main") throw new Error(`[${name}] 自動の信号機に kind = "${kind}" は書けません`);
    return kind;
}

/** diagram.toml の [aspect]。現示コード → 現示の名前 */
function readAspectNames(table = {}) {
    return new Map(Object.entries(table).map(([code, name]) => {
        if (!/^[1-9]\d*$/.test(code)) throw new Error(`[aspect] の "${code}" は、1 以上の整数にしてください(0 は停止です)`);
        if (!ASPECTS.includes(name)) throw new Error(`[aspect] の "${name}" は使えません。書けるのは ${ASPECTS.join("・")} です`);
        return [Number(code), name];
    }));
}

/** 信号機ごとの現示の名前。設定にないコードは、推測せずに止める */
function aspectNamer(facts, names) {
    if (!facts) return () => ({ all: [], fallback: [] });
    const translate = (signal, codes) => codes.map((c) => {
        if (!names.has(c)) throw new Error(`[${signal}] 現示コード ${c} が、diagram.toml の [aspect] にありません`);
        return names.get(c);
    });
    return (signal) => {
        const { all, fallback } = facts.get(signal) ?? { all: [], fallback: [] };
        return { all: translate(signal, all), fallback: translate(signal, fallback) };
    };
}

/**
 * 図に描く1基ごとにまとめる。進路表示機は複数の進路を1基にし、誘導信号機は、同じ進路の主信号機か入換信号機に付ける。
 * @param {boolean} mergeShunts 同じ位置に同じ向きで立つ入換信号機を、進路表示機の付いた1基にまとめるか
 * @returns {{ heads: object[], warnings: string[] }}
 */
function buildHeads(signals, aspectsOf, signs, mergeShunts = false) {
    const warnings = [];
    const heads = new Map();
    const indicators = new Map(signs.filter((s) => s.kind === "route_indicator").map((s) => [s.on, s]));
    const forecasts = new Set(signs.filter((s) => s.kind === "route_forecast").map((s) => s.on));
    const absorbed = new Set();
    for (const { on, with: rest } of indicators.values()) {
        if (!signals[on]) continue; // 中継信号機に付くもの
        for (const name of rest) {
            const [a, b] = [signals[on], signals[name]];
            if (a.start !== b.start || a.direction !== b.direction || Boolean(a.auto || b.auto) || kindOf(on, a) !== kindOf(name, b)) {
                throw new Error(`進路表示機の ${on} と ${name} は、start・direction・種別が同じではないので、1基にまとめられません`);
            }
            if (absorbed.has(name)) throw new Error(`${name} が、2つの進路表示機に書かれています`);
            absorbed.add(name);
        }
        if (absorbed.has(on)) throw new Error(`${on} が、2つの進路表示機に書かれています`);
    }
    if (mergeShunts) {
        const written = new Set([...indicators].flatMap(([on, s]) => [on, ...(s.with || [])]));
        const spots = new Map();
        for (const [name, def] of Object.entries(signals)) {
            if (def.opening_lever || def.auto || written.has(name) || kindOf(name, def) !== "shunt") continue;
            const key = JSON.stringify([def.start, def.direction]);
            spots.set(key, [...(spots.get(key) || []), name]);
        }
        for (const [on, ...rest] of spots.values()) {
            if (rest.length === 0) continue;
            indicators.set(on, { on, with: rest });
            rest.forEach((name) => absorbed.add(name));
        }
    }
    const callOns = [];
    for (const [name, def] of Object.entries(signals)) {
        if (def.opening_lever) continue;
        const kind = kindOf(name, def);
        if (Object.hasOwn(CALL_ON_HOSTS, kind)) {
            if ((def.signal_track || []).includes(def.destination)) warnings.push(`[${name}] 誘導信号機の signal_track に、着点の ${def.destination} が入っています`);
            callOns.push([name, def, CALL_ON_HOSTS[kind]]);
            continue;
        }
        if (absorbed.has(name)) continue;
        const members = [name, ...(indicators.get(name)?.with || [])];
        const found = new Set(members.flatMap((m) => aspectsOf(m).all));
        heads.set(name, {
            name, def, kind, members, callOn: [],
            aspects: ASPECTS.filter((a) => found.has(a)),
            clear: def.normal_clear === true,
            indicator: indicators.has(name) ? members.length : null,
            forecast: forecasts.has(name),
        });
    }
    for (const [name, def, hostKind] of callOns) {
        const same = (m) => signals[m].start === def.start && signals[m].destination === def.destination && signals[m].direction === def.direction;
        const host = [...heads.values()].find((h) => h.kind === hostKind && !h.def.auto && h.members.some(same));
        if (host) host.callOn.push(name);
        else warnings.push(`[${name}] 発点・着点・向きが同じ${KINDS[hostKind]}がないので、誘導信号機を図に描けません`);
    }
    return { heads: [...heads.values()], warnings };
}

module.exports = { ASPECTS, KINDS, kindOf, readAspectNames, aspectNamer, buildHeads };
