// 駅別の連動表を作る。欄は新様式、記号(反位の丸囲みやかっこ)は旧様式とする。
const { kindOf, KINDS } = require("./signals");
const { esc } = require("./symbols");

const reverse = (s) => `<span class="reverse">${esc(s)}</span>`;
const control = (s) => `<span class="control">${esc(s)}</span>`;

/**
 * 1駅分の表。
 * @param {string} code 駅の略号
 * @param {object} view names.js の view(code)
 * @returns {object[]} 行。値は HTML
 */
function interlockingRows(code, signals, names, view, switches, aspectsOf) {
    const own = (id) => names.stationOf(id) === code;
    const tracksOf = (list) => (list || []).map((id) => esc(view.short(id))).join(" ");
    const controllers = (name) => [...new Set([
        ...(signals[name]?.controlled_by || []),
        ...Object.entries(signals).filter(([, d]) => (d.extra_controls || []).includes(name)).map(([n]) => n),
    ])].map((n) => control(view.short(n))).join(" ");
    const timed = (list, time) => tracksOf(list) + (list?.length && time ? ` ((${esc(time)}秒))` : "");

    const switchCells = (def) => {
        const cells = { route: [], overrun: [], other: [] };
        const inRoute = new Set([def.start, ...(def.route_lock || []), def.destination]);
        const overrun = new Set(def.overrun_lock || []);
        for (const { sw, t } of def.switches || []) {
            if (switches.directions.has(sw)) {
                const lever = switches.levers.find((l) => l.own === sw);
                const name = view.short(lever ? lever.name : sw);
                cells.other.push((lever ? t === lever.position : t === "reverse") ? reverse(name) : esc(name));
                continue;
            }
            const point = switches.points.get(sw);
            const only = point && point.tracks.some((x) => overrun.has(x)) && !point.tracks.some((x) => inRoute.has(x));
            const name = point?.site ? `{${view.short(sw)}}` : view.short(sw);
            cells[only ? "overrun" : "route"].push(t === "reverse" ? reverse(name) : esc(name));
        }
        return Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, v.join(" ")]));
    };

    const rows = [];
    const row = (kind, values) => ({ kind, place: "", number: "", indicator: "", route: "", overrun: "", other: "", signal: "", control: "", lock: "", overrunLock: "", approach: "", ...values });
    for (const lever of switches.levers.filter((l) => own(l.name))) {
        const opposite = switches.levers.find((l) => l.own === lever.opposite);
        const section = switches.directions.get(lever.own) || [];
        const to = opposite && names.stationOf(opposite.name);
        rows.push(row("方向てこ", {
            place: to ? `${esc(names.nameOf(code))}－${esc(names.nameOf(to))}` : "",
            number: esc(view.short(lever.name)),
            other: [opposite ? esc(view.short(opposite.name)) : "", tracksOf(section)].filter(Boolean).join(" "),
            control: controllers(lever.name),
        }));
    }
    const main = [];
    for (const [name, def] of Object.entries(signals)) {
        if (def.auto || def.opening_lever || !own(name)) continue;
        const kind = kindOf(name, def);
        const title = kind !== "main" ? KINDS[kind] : own(def.start) ? "出発信号機" : "場内信号機";
        const values = {
            place: `${esc(view.short(def.start))}－${esc(view.short(def.destination))}`,
            number: esc(view.short(name)),
            ...switchCells(def),
            signal: tracksOf(def.signal_track), control: controllers(name),
            lock: def.route_lock?.length ? `(${tracksOf(def.route_lock)})` : "",
            overrunLock: def.overrun_lock?.length ? `(${tracksOf(def.overrun_lock)}${def.overrun_lock_time ? ` 但${esc(def.overrun_lock_time)}秒` : ""})` : "",
            approach: timed(def.approach_track, def.approach_lock_time),
        };
        main.push(row(title, values));
        // 過走余裕が取れないときの現示
        if (def.overrun_lock_fallback) {
            const shown = aspectsOf(name).fallback;
            main.push(row(title, { ...values, place: `同上${shown.length ? `（${shown.map((a) => `${a}信号`).join("・")}現示）` : ""}`, overrun: "", overrunLock: "" }));
        }
    }
    const opening = Object.entries(signals).filter(([name, d]) => d.opening_lever && own(name)).map(([name, def]) => row("開通てこ", {
        place: view.openingTrack?.(name) ? `${esc(view.short(view.openingTrack(name)))}用` : "",
        number: esc(view.short(name)), overrunLock: `(${tracksOf(def.overrun_lock)})`,
    }));
    // 開通てこは、出発信号機のあと、入換信号機の前に置く
    const last = main.map((r) => r.kind).lastIndexOf("出発信号機");
    const first = main.findIndex((r) => r.kind === "入換信号機");
    main.splice(last >= 0 ? last + 1 : first >= 0 ? first : main.length, 0, ...opening);
    rows.push(...main);
    switches.points.forEach((p, id) => {
        if (!own(id)) return;
        const name = view.short(id);
        rows.push(row("転てつ器", { place: p.ends.length > 1 ? `（${p.ends.length}動）` : "", number: esc(p.site ? `「${name}」` : name), signal: tracksOf(p.tracks) }));
    });
    return rows.map((r, i) => ({ ...r, kind: i > 0 && rows[i - 1].kind === r.kind ? "同　上" : r.kind }));
}

const COLUMNS = ["kind", "place", "number", "indicator", "route", "overrun", "other", "signal", "control", "lock", "overrunLock", "approach"];

const TABLE_STYLE = `
.interlocking{border-collapse:collapse;font-size:12px;width:100%}
.interlocking th,.interlocking td{border:1px solid #111;padding:2px 6px;font-weight:normal;vertical-align:middle;text-align:left;line-height:1.3}
.interlocking th,.interlocking td:nth-child(-n+3),.interlocking td:nth-child(9){text-align:center}
.interlocking thead{display:table-header-group}.interlocking tr{break-inside:avoid}
.reverse,.control{display:inline-block;border:1px solid #111;border-radius:1em;padding:0 5px;line-height:1.1}
.control{border:3px double #111}
.table-title{text-align:center;letter-spacing:.3em;font-weight:normal;font-size:18px;margin:16px 0 8px;break-after:avoid}.remarks{font-size:12px;margin:8px 0}
`;

function renderTable(rows) {
    const head = '<tr><th colspan="2">名　称</th><th colspan="2">番　号</th><th colspan="3">鎖　錠</th><th colspan="2">信号制御又は<br>てっ査鎖錠</th><th colspan="2">進路区分鎖錠</th><th rowspan="2">接近鎖錠又は<br>保留鎖錠</th></tr>' +
        `<tr>${["種別", "（発点）－（着点）", "番号", "表示器", "転てつ器", "過走", "その他", "信号制御", "総括", "進路", "過走"].map((h) => `<th>${h}</th>`).join("")}</tr>`;
    return `<table class="interlocking"><thead>${head}</thead><tbody>${rows.map((r) => `<tr>${COLUMNS.map((c) => `<td>${r[c]}</td>`).join("")}</tr>`).join("\n")}</tbody></table>`;
}

module.exports = { interlockingRows, renderTable, TABLE_STYLE };
