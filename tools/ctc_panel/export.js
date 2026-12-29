// 試作: signal.toml の配線略図(全線1枚)を、画面原稿の描画用データにする。
// 使い方: node tools/ctc_panel/export.js [--segments=<セグメントDB>] > panel.json && python3 tools/ctc_panel/render.py panel.json out/
// --segments を付けると、境界や転てつ器の左右の順番が、実際の線形に合う(付けないと signal.toml の並びだけで決まる)
const fs = require("fs");
const path = require("path");
const toml = require("toml");
const { generateDiagram } = require("../../build/diagram/render");
const { readLuaFacts } = require("../../build/diagram/lua_facts");
const { readHeadings } = require("../../build/diagram/topology");
const { readStations } = require("../../build/diagram/sections");
const { measureTracks } = require("../../build/diagram/geometry");
const { railEndFinder } = require("../../build/diagram/rail_ends");

const at = (f) => path.join(__dirname, "../..", f);
const source = fs.readFileSync(at("res/signal.toml"), "utf8");
const signals = toml.parse(source);
const config = toml.parse(fs.readFileSync(at("res/diagram.toml"), "utf8"));
const layout = JSON.parse(fs.readFileSync(at("res/ctc_layout.json"), "utf8"));
const facts = readLuaFacts({ signals, codes: Object.keys(config.aspect).map(Number), switchPath: at("res/switch.lua") });
const stations = readStations(signals, readHeadings(source));
const interlocked = [...stations].filter(([, s]) => s.interlocked).map(([code]) => code);
const segments = process.argv.slice(2).find((a) => a.startsWith("--segments="))?.slice("--segments=".length);
let survey = {};
if (segments) {
    const db = JSON.parse(fs.readFileSync(path.resolve(segments), "utf8"));
    const project = toml.parse(fs.readFileSync(at("res/soya-express.project.toml"), "utf8"));
    survey = { tracks: measureTracks(db, project), findRailEnd: railEndFinder(db) };
}
// 両端の連動駅を指定すると、全線が1枚になる
const [figure] = generateDiagram(source, signals, { ...survey, facts, config, from: "HLT", to: "NMC" }).figures;

process.stdout.write(JSON.stringify({
    elements: figure.elements,
    stations: interlocked.map((code) => ({ code, name: stations.get(code).name })),
    windows: layout.arc_windows,
    items: layout.addon_to_desk.flatMap((c) => c.items).filter((i) => i.id).map((i) => [i.type, i.id]),
}));
