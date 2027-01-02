// signal.toml から、配線図と連動表を作る。
// 使い方: pnpm diagram [--segments=<セグメントDB>] [--project=<プロジェクト>] [--station=<駅> | --from=<駅> --to=<駅>] [--signal=<signal.toml>] [--switch=<switch.lua>] [--config=<diagram.toml>] [--out=<フォルダー>] [--width=<折り返す幅>] [--no-km] [--pdf]
// 詳しくは docs/usage/diagram.md
const fs = require("fs");
const path = require("path");
const { parseArgs } = require("util");
const toml = require("toml");
const { generateDiagram } = require("./build/diagram/render");
const { readLuaFacts } = require("./build/diagram/lua_facts");
const { printPdf } = require("./build/diagram/pdf");
const { readTracks } = require("./build/diagram/read_tracks");

const text = { type: "string" };

function main() {
    const { values } = parseArgs({
        args: process.argv.slice(2).filter((a) => a !== "--"),
        options: { signal: text, config: text, project: text, segments: text, out: text, width: text, switch: text, station: text, from: text, to: text, "no-km": { type: "boolean" }, pdf: { type: "boolean" } },
    });
    const at = (given, fallback) => (given ? path.resolve(given) : path.join(__dirname, fallback));
    const parse = (file) => {
        const body = fs.readFileSync(file, "utf8");
        try { return { body, data: file.endsWith(".json") ? JSON.parse(body) : toml.parse(body) }; }
        catch (e) { throw new Error(`${file} を読めません${e.line ? `(${e.line} 行目)` : ""}: ${e.message}`); }
    };

    const signalPath = at(values.signal, "res/signal.toml");
    const signal = parse(signalPath);
    const configPath = at(values.config, "res/diagram.toml");
    const config = values.config || fs.existsSync(configPath) ? parse(configPath).data : {};
    const maxWidth = values.width === undefined ? undefined : Number(values.width);
    if (maxWidth !== undefined && !(maxWidth >= 600)) throw new Error("--width は 600 以上の数にしてください");

    const { tracks, findRailEnd } = readTracks(values, __dirname, parse) ?? {};
    const out = at(values.out, "dist");
    // 転てつ器と方向てこの登録は、signal.toml と同じ場所の switch.lua から読む。なくても図は作れる
    const switchPath = values.switch ? path.resolve(values.switch) : path.join(path.dirname(signalPath), "switch.lua");
    const facts = readLuaFacts({
        signals: signal.data, codes: Object.keys(config.aspect || {}).map(Number),
        switchPath: values.switch || fs.existsSync(switchPath) ? switchPath : "",
    });
    const result = generateDiagram(signal.body, signal.data, { tracks, findRailEnd, facts, config, maxWidth, kilometers: !values["no-km"], station: values.station, from: values.from, to: values.to });
    fs.mkdirSync(out, { recursive: true });
    // 前に作った図を残すと、今の signal.toml と合わないものが混ざる
    for (const f of fs.readdirSync(out)) if (/^diagram(-[A-Za-z]+){0,2}\.(svg|pdf)$|^diagram\.tracks\.csv$/.test(f)) fs.rmSync(path.join(out, f));
    const files = {
        "diagram.html": result.html,
        ...Object.fromEntries(result.figures.map((f) => [f.id ? `diagram-${f.id}.svg` : "diagram.svg", f.svg])),
        ...(result.csv === null ? {} : { "diagram.tracks.csv": result.csv }),
    };
    for (const [name, body] of Object.entries(files)) {
        const file = path.join(out, name);
        fs.writeFileSync(file, body);
        console.log(`書き出しました: ${file}`);
    }
    if (values.pdf) for (const f of result.figures) {
        const file = path.join(out, f.id ? `diagram-${f.id}.pdf` : "diagram.pdf");
        printPdf(f.html, file);
        console.log(`書き出しました: ${file}`);
    }
    result.warnings.forEach((w) => console.warn(`確認: ${w}`));
}

try {
    main();
} catch (e) {
    console.error(`図面を作れません: ${e.message}`);
    process.exit(1);
}
