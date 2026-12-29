// res/diagram.toml の手動補正([[adjust]] と above)を読む。補正は、自動で決めた配置からのずれで書く。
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

module.exports = { readAdjustments };
