// switch.lua から、転てつ器の登録を取り出す。
// Lua を動かさずに読むので、引数は文字列を直接書いた形に限る。
const list = (s) => [...s.matchAll(/"([^"]*)"/g)].map((m) => m[1]);

/** @returns {Map<string, { ends: string[], tracks: string[] }>} 転てつ器ごとの、転換する箇所と、てっ査鎖錠の軌道回路 */
function readSwitches(source = "") {
    const src = source.replace(/--.*$/gm, "");
    return new Map([...src.matchAll(/\bcreate_switch\(\s*"([^"]+)"\s*,\s*\{([^}]*)\}\s*,\s*\{([^}]*)\}/g)]
        .map((m) => [m[1], { ends: list(m[2]), tracks: list(m[3]) }]));
}

module.exports = { readSwitches };
