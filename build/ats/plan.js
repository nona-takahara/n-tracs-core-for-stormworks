// プロジェクトの send(Track ごとの送信の記述)を読み、机上計算に使う形にする。
// ブロックの読み方は build/compile_send.js と同じものを使う。set と check は、sub track ごとの値が要るのでここで読む。
const { parseSend, parseDefinitions } = require("../compile_send");

const COMPARE = /^([^\s(]+)\(([^)]*)\)(?:\s*(==|!=|>=|<=|>|<)\s*(\S+))?$/;
const stripComment = (line) => line.replace(/(^|\s)--.*$/, "").trimEnd();
const quote = (s) => JSON.stringify(s);

/** `set a (b c)` の列。括弧でまとめた sub track は1つの列 */
function columns(text) {
    return [...text.matchAll(/\(([^)]*)\)|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1].trim().split(/\s+/) : [m[2]]));
}

function splitSend(text) {
    if (/^--!/m.test(text)) throw new Error("Lua の区画(--!)は、机上計算では扱えません");
    const rows = new Map();   // 行の名前 → { dest, cells: Map(sub → 値の名前) }
    const checks = [];
    const rest = [];
    let cols = null;
    for (const line of text.split("\n").map(stripComment)) {
        if (!line.trim()) continue;
        let m;
        if ((m = line.match(/^set\s+(.*)$/))) {
            cols = columns(m[1]);
        } else if (cols && (m = line.match(/^\s+(\S+)\s*~\s*(L|R|ALL):\s*(.*)$/))) {
            const cells = m[3].trim().split(/\s+/);
            if (cells.length !== cols.length) throw new Error(`行 ${m[1]} の値の個数が、列の数と違います`);
            const row = rows.get(m[1]) || { dest: m[2], cells: new Map() };
            cols.forEach((subs, i) => subs.forEach((sub) => row.cells.set(sub, cells[i])));
            rows.set(m[1], row);
        } else if ((m = line.match(/^check\s+(\S+):\s*(.*)$/))) {
            cols = null;
            const items = Object.fromEntries(m[2].trim().split(/\s+/).map((kv) => kv.split("=")));
            checks.push({ name: m[1], at: items.at, toward: items.toward, over: items.over });
        } else {
            cols = null;
            if (/^\s*(count|stay)\s/.test(line)) throw new Error("count / stay のタイマーは、机上計算では扱えません");
            rest.push(line);
        }
    }
    return { rows, checks, blocks: parseSend(rest.join("\n")).blocks };
}

/** 条件の語を、Lua の式にする */
function conditionLua(text, track, defs) {
    const m = text.match(COMPARE);
    if (!m) throw new Error(`条件 '${text}' を読めません`);
    const names = m[2].trim() ? m[2].trim().split(/\s+/) : [];
    if (m[1] === "tripped" && !defs.conditions.has("tripped")) {
        return names.map((n) => `TRIP[${quote(n)}]`).join(" or ");
    }
    const def = defs.conditions.get(m[1]);
    if (!def) throw new Error(`条件の語 '${m[1]}' の定義がありません`);
    const value = m[3] ? defs.aspects.get(m[4]) : undefined;
    if (m[3] && value === undefined) throw new Error(`現示の名前 '${m[4]}' がありません`);
    const expand = (name) => {
        const expr = def.expr.replace(/\bTRACK\b/g, quote(track)).replace(/\bNAME\b/g, quote(name));
        return m[3] ? `((${expr}) ${m[3] === "!=" ? "~=" : m[3]} ${value})` : `(${expr})`;
    };
    return def.named ? names.map(expand).join(" or ") : expand("");
}

const luaString = (s) => (s === null || s === undefined ? "nil" : quote(s));

/** Track の記述を、Lua の表にする */
function trackLua(id, send, defs) {
    const block = (b) => `{cond=function() return ${conditionLua(b.condition, id, defs)} end,row=${luaString(b.row)},through=${b.through},${b.children.map(block).join(",")}}`;
    const row = ([name, r]) => `[${quote(name)}]={dest=${quote(r.dest)},cells={${[...r.cells].map(([sub, c]) => `[${quote(sub)}]=${quote(c)}`).join(",")}}}`;
    return `[${quote(id)}]={rows={${[...send.rows].map(row).join(",")}},blocks={${send.blocks.map(block).join(",")}}}`;
}

/**
 * @returns {{ sends: Map, lua: string, values: (kind: string, cell: string) => number[]|null }}
 *   values は、値の名前を { H0, H2 } にする
 */
function readPlan(project) {
    const defs = parseDefinitions(project.send_definitions || "");
    const sends = new Map();
    const tables = [];
    for (const t of project.tracks) {
        if (!t.send) continue;
        let send;
        try {
            send = splitSend(t.send);
            tables.push(trackLua(t.id, send, defs));
        } catch (e) {
            throw new Error(`${t.id}: ${e.message}`);
        }
        sends.set(t.id, { ...send, kind: t.kind_id });
    }
    const values = (kind, cell) => {
        if (cell === "-" || cell === undefined) return null;
        const v = defs.axles.get(kind)?.get(cell);
        if (!v) throw new Error(`axle ${kind} に値 '${cell}' がありません`);
        return v.map(Number);
    };
    // 値の名前ごとの速度(H0)
    const speeds = Object.fromEntries([...defs.axles.values()].flatMap((m) => [...m].map(([name, v]) => [name, Number(v[0])])));
    return { sends, lua: `return {${tables.join(",\n")}}`, values, speeds };
}

module.exports = { readPlan, splitSend };
