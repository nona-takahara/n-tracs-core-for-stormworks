// res/diagram.toml の手動補正([[adjust]]・above・[[switch]]・[[line]])を読む。補正は、自動で決めた配置からのずれで書く。
const KINDS = {
    line: ["dy"],
    track: ["width"],
    signal: ["dx", "dy"],
    track_label: ["dx", "dy"],
    switch_label: ["dx", "dy", "on"],
};

/**
 * 書き方の誤りは止める。名前が signal.toml にない補正は、知らせて使わない
 * (signal.toml を直したあとも、図面を作れるようにするため)。
 */
function readAdjustments(list, above, topology, signals) {
    const warnings = [];
    const isTrack = (id) => topology.nodes.has(id);
    const switches = new Set(Object.values(signals).flatMap((d) => (d.switches || []).map((s) => s.sw)));
    const known = { line: isTrack, track: isTrack, track_label: isTrack, signal: (id) => Object.hasOwn(signals, id), switch_label: (id) => switches.has(id) };
    const used = [];
    if (!Array.isArray(list)) throw new Error("adjust は [[adjust]] の形で書いてください");
    list.forEach((entry, i) => {
        const where = `${i + 1} 番目の [[adjust]]`;
        const kinds = Object.keys(KINDS).filter((k) => k in entry);
        if (kinds.length !== 1) throw new Error(`${where} には、${Object.keys(KINDS).join("・")} のどれか1つを書いてください`);
        const kind = kinds[0];
        const values = Object.keys(entry).filter((k) => k !== kind);
        const wrong = values.filter((k) => !KINDS[kind].includes(k));
        if (wrong.length) throw new Error(`${where}(${kind})に ${wrong.join("・")} は書けません。書けるのは ${KINDS[kind].join("・")} です`);
        const numbers = values.filter((k) => k !== "on");
        if (numbers.length === 0) throw new Error(`${where} に ${KINDS[kind].filter((k) => k !== "on").join("・")} がありません`);
        for (const k of numbers) if (!Number.isFinite(entry[k])) throw new Error(`${where} の ${k} は数で書いてください`);
        if (entry.width !== undefined && entry.width <= 0) throw new Error(`${where} の width は 0 より大きい数にしてください`);
        const missing = [known[kind](entry[kind]) ? null : entry[kind], entry.on === undefined || isTrack(entry.on) ? null : entry.on].filter((x) => x !== null);
        if (missing.length) warnings.push(`補正の ${missing.join("・")} が signal.toml にないので、${where} は使いません`);
        else used.push({ kind, id: entry[kind], on: entry.on, dx: entry.dx || 0, dy: entry.dy || 0, width: entry.width });
    });

    if (!Array.isArray(above) || above.some((p) => !Array.isArray(p) || p.length !== 2)) {
        throw new Error('above は [["上に置く軌道回路", "下に置く軌道回路"]] の形で書いてください');
    }
    const pairs = above.filter((pair) => {
        const missing = pair.filter((id) => !isTrack(id));
        if (missing.length) warnings.push(`above の ${missing.join("・")} が signal.toml にないので、この組は使いません`);
        return missing.length === 0;
    });

    const shift = (kind, id, on) => used
        .filter((a) => a.kind === kind && a.id === id && (a.on === undefined || a.on === on))
        .reduce((s, a) => ({ dx: s.dx + a.dx, dy: s.dy + a.dy }), { dx: 0, dy: 0 });
    return {
        warnings,
        above: pairs,
        shift,
        widthOf: (id) => Math.max(0, ...used.filter((a) => a.kind === "track" && a.id === id).map((a) => a.width)),
        lineShift: (ids) => used.filter((a) => a.kind === "line" && ids.includes(a.id)).reduce((s, a) => s + a.dy, 0),
        reach: { up: Math.max(0, ...used.map((a) => -a.dy)), down: Math.max(0, ...used.map((a) => a.dy)) },
        count: used.length + pairs.length,
    };
}

/**
 * 転てつ器の A・B([[switch]])と、本線の太い線([[line]])、車止め([[track_end]])の指定を読む。
 * 書き方の誤りは止め、名前が signal.toml にない指定は、知らせて使わない。
 */
function readOverrides({ switch: switches = [], line: lines = [], track_end: trackEnds = [] }, topology, signals) {
    const warnings = [];
    const isTrack = (id) => topology.nodes.has(id);
    const known = new Set(Object.values(signals).flatMap((d) => (d.switches || []).map((s) => s.sw)));
    const check = (list, title, keys, use) => {
        if (!Array.isArray(list)) throw new Error(`${title} は [[${title}]] の形で書いてください`);
        list.forEach((entry, i) => {
            const where = `${i + 1} 番目の [[${title}]]`;
            const wrong = Object.keys(entry).filter((k) => !keys.includes(k));
            if (wrong.length) throw new Error(`${where} に ${wrong.join("・")} は書けません。書けるのは ${keys.join("・")} です`);
            const missing = use(entry, where);
            if (missing.length) warnings.push(`${missing.join("・")} が signal.toml にないので、${where} は使いません`);
        });
    };
    const letters = new Map();
    check(switches, "switch", ["name", "on", "letter"], (e, where) => {
        for (const k of ["name", "on", "letter"]) if (typeof e[k] !== "string") throw new Error(`${where} に ${k} を文字列で書いてください`);
        const missing = [known.has(e.name) ? null : e.name, isTrack(e.on) ? null : e.on].filter((x) => x !== null);
        if (missing.length === 0) letters.set(JSON.stringify([e.name, e.on]), e.letter);
        return missing;
    });
    const main = { track: new Map(), switch: new Map(), beyond: new Map() };
    check(lines, "line", ["track", "switch", "beyond", "main"], (e, where) => {
        const kinds = ["track", "switch"].filter((k) => k in e);
        if (kinds.length !== 1) throw new Error(`${where} には、track・switch のどちらか1つを書いてください`);
        if (typeof e.main !== "boolean") throw new Error(`${where} の main は true か false にしてください`);
        const [kind, id] = [kinds[0], e[kinds[0]]];
        if (e.beyond !== undefined) {
            if (kind !== "track" || typeof e.beyond !== "string") throw new Error(`${where} の beyond は、track と一緒に、転てつ器の名前で書いてください`);
            const missing = [isTrack(id) ? null : id, known.has(e.beyond) ? null : e.beyond].filter((x) => x !== null);
            if (missing.length) return missing;
            const has = (t) => Boolean(t) && !t.leaf && !t.unknown && (t.sw === e.beyond || has(t.normal) || has(t.reverse));
            const { left, right } = topology.nodes.get(id).turnouts;
            if (![...left, ...right].some(has)) throw new Error(`${where} の ${e.beyond} は、${id} にありません`);
            main.beyond.set(JSON.stringify([id, e.beyond]), e.main);
            return [];
        }
        if (!(kind === "track" ? isTrack(id) : known.has(id))) return [id];
        main[kind].set(id, e.main);
        return [];
    });
    const stops = new Map();
    check(trackEnds, "track_end", ["track", "stop", "sign"], (e, where) => {
        if (typeof e.track !== "string") throw new Error(`${where} に track を文字列で書いてください`);
        if (!["at", "beyond"].includes(e.stop)) throw new Error(`${where} の stop は "at"(終点と同じ位置)か "beyond"(終点の先)にしてください`);
        if (e.sign !== undefined && typeof e.sign !== "boolean") throw new Error(`${where} の sign は true か false にしてください`);
        if (!isTrack(e.track)) return [e.track];
        const n = topology.nodes.get(e.track);
        if (n.left.size > 0 && n.right.size > 0) warnings.push(`${e.track} は行き止まりではないので、${where} は使いません`);
        else stops.set(e.track, { stop: e.stop, sign: e.sign ?? false });
        return [];
    });
    return {
        warnings,
        /** 行き止まりの軌道回路に書かれた車止め。書かれていなければ undefined */
        trackEnd: (id) => stops.get(id),
        letter: (sw, track) => letters.get(JSON.stringify([sw, track])),
        mainTrack: (id) => main.track.get(id),
        /** 軌道回路 id のまっすぐな線のうち、転てつ器 sw で分かれた先の指定 */
        mainBeyond: (id, sw) => main.beyond.get(JSON.stringify([id, sw])),
        mainSwitch: (sw) => main.switch.get(sw),
        count: letters.size + main.track.size + main.switch.size + main.beyond.size + stops.size,
    };
}

module.exports = { readAdjustments, readOverrides };
