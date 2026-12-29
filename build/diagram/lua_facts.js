// Lua で書かれた設定から、図面に要ることを読む。ビルドと同じ Lua 5.3 で動かす。
//   switch.lua       … 転てつ器、運転方向のスイッチ、方向てこの登録
//   update_callback  … 信号機が出しうる現示
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { findLua } = require("../find_lua");

const ROOT = path.join(__dirname, "..", "..");

/**
 * @param {{ signals?: object, switchPath?: string, codes?: number[], root?: string }} input
 *   codes は、停止のほかの現示コード。root は、res/utils.lua と src がある場所
 */
function readLuaFacts({ signals = {}, switchPath = "", codes = [], root = ROOT } = {}) {
    const lua = findLua();
    if (!lua) throw new Error("Lua 5.3 が見つかりません。switch.lua と update_callback を読むために必要です");
    const input = Object.entries(signals).filter(([, d]) => d.update_callback).map(([name, d]) => `${name}\0${d.update_callback}\0`).join("");
    const env = { ...process.env, LUA_PATH: [root, ROOT].map((r) => `${r.replace(/\\/g, "/")}/?.lua`).join(";") };
    delete env.LUA_PATH_5_3;
    const proc = spawnSync(lua, [path.join(__dirname, "probe.lua"), switchPath, codes.join(",")], { input, encoding: "utf8", env, maxBuffer: 1 << 26 });
    if (proc.error || proc.status !== 0) throw new Error(`switch.lua を読めません: ${proc.error?.message || proc.stderr.trim()}`);
    const { points, directions, levers, signals: read } = JSON.parse(proc.stdout);
    const failed = read.find((s) => s.error);
    if (failed) throw new Error(`[${failed.name}] update_callback から、出しうる現示を求められません: ${failed.error}`);
    return {
        aspects: new Map(read.map((s) => [s.name, { all: s.aspects, fallback: s.fallback }])),
        switches: {
            /** 転てつ器。ends は転換する箇所、tracks はてっ査鎖錠の軌道回路、site は現場扱いか */
            points: new Map(points.map((p) => [p.name, p])),
            /** 運転方向のスイッチ。対象の区間の軌道回路 */
            directions: new Map(directions.map((d) => [d.name, d.tracks])),
            /** 方向てこ。position は、反位(出し側)にしたときに own が向く側 */
            levers,
        },
    };
}

/** switch.lua の中身を渡して読む */
function readSwitches(source) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diagram-"));
    try {
        const file = path.join(dir, "switch.lua");
        fs.writeFileSync(file, source);
        return readLuaFacts({ switchPath: file }).switches;
    } finally {
        fs.rmSync(dir, { recursive: true });
    }
}

module.exports = { readLuaFacts, readSwitches };
