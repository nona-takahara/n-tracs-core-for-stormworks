// 試作: signal.toml の配線略図(全線1枚)を、画面原稿の描画用データにする。
// 使い方: node tools/ctc_panel/export.js > panel.json && python3 tools/ctc_panel/render.py panel.json out/
const fs = require("fs");
const path = require("path");
const toml = require("toml");
const { generateDiagram } = require("../../build/diagram/render");
const { readLuaFacts } = require("../../build/diagram/lua_facts");
const { readHeadings } = require("../../build/diagram/topology");
const { readStations } = require("../../build/diagram/sections");

const at = (f) => path.join(__dirname, "../..", f);
const source = fs.readFileSync(at("res/signal.toml"), "utf8");
const signals = toml.parse(source);
const config = toml.parse(fs.readFileSync(at("res/diagram.toml"), "utf8"));
const layout = JSON.parse(fs.readFileSync(at("res/ctc_layout.json"), "utf8"));
const facts = readLuaFacts({ signals, codes: Object.keys(config.aspect).map(Number), switchPath: at("res/switch.lua") });
const stations = readStations(signals, readHeadings(source));
const interlocked = [...stations].filter(([, s]) => s.interlocked).map(([code]) => code);
// 両端の連動駅を指定すると、全線が1枚になる
const [figure] = generateDiagram(source, signals, { facts, config, from: "HLT", to: "NMC" }).figures;

process.stdout.write(JSON.stringify({
    elements: figure.elements,
    stations: interlocked.map((code) => ({ code, name: stations.get(code).name })),
    windows: layout.arc_windows,
    items: layout.addon_to_desk.flatMap((c) => c.items).filter((i) => i.id).map((i) => [i.type, i.id]),
}));
