// 画面の要求のキーを、アドオンへ返す ?nt のコマンドの行にする。
// 通すのは res/ctc_layout.json の desk_to_addon にあるものだけ。画面の文字列は、行にそのまま入れない

/** @param {object} layout res/ctc_layout.json の中身 */
function createCommands(layout) {
    const levers = new Set();
    const switches = new Set();
    const tokens = new Set();
    const stations = new Map(); // 駅 -> てこ
    for (const channel of layout.desk_to_addon) {
        const ids = (type) => channel.items.filter((i) => i.type === type).map((i) => i.id);
        ids("request").forEach((id) => levers.add(id));
        ids("switch_request").forEach((id) => switches.add(id));
        ids("token_clear").forEach((id) => tokens.add(id));
        for (const station of ids("arc_request")) stations.set(station, ids("request"));
    }

    function lines(key, value) {
        if (key === "reset") return stations.get(value)?.map((id) => `reset ${id}`);
        if (value !== 1) return undefined;
        const [kind, id, field, ...rest] = key.split(".");
        if (rest.length) return undefined;
        if (kind === "signal" && field === "request" && levers.has(id)) return [`set ${id}`];
        if (kind === "switch" && switches.has(id)) {
            if (field === "request_normal") return [`switch ${id} normal`];
            if (field === "request_reverse") return [`switch ${id} reverse`];
        }
        if (kind === "arc" && stations.has(id)) {
            if (field === "request_start") return [`arc start ${id}`];
            if (field === "request_stop") return [`arc stop ${id}`];
        }
        if (kind === "token" && field === "clear" && tokens.has(id)) return [`arc clear ${id}`];
        return undefined;
    }

    /** 要求のキーの組を行にする。1つでも通せないものがあれば null */
    return function (keys) {
        if (!keys || typeof keys !== "object" || Array.isArray(keys)) return null;
        const entries = Object.entries(keys);
        if (entries.length < 1 || entries.length > 8) return null;
        const out = [];
        for (const [key, value] of entries) {
            const add = lines(key, value);
            if (!add) return null;
            out.push(...add);
        }
        return out;
    };
}

module.exports = { createCommands };
