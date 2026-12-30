// テンプレートのビークルから、信号ビークルを作る。
// 使い方: pnpm signal-vehicles --config=<TOML> [--previous=<置いてあるアドオンのフォルダー>] [--segments=<セグメントDB>] [--project=<プロジェクト>] [--signal=<signal.toml>] [--diagram=<diagram.toml>] [--out=<フォルダー>]
// 詳しくは docs/usage/signal-vehicles.md
const fs = require("fs");
const path = require("path");
const { parseArgs } = require("util");
const toml = require("toml");
const { generate } = require("./build/signal_vehicle/generate");
const { signalPoses } = require("./build/signal_vehicle/pose");
const { measureTracks } = require("./build/diagram/geometry");

const text = { type: "string" };

async function main() {
    const { parseVehicleXml } = await import("@sw-file-lib/xml");
    const { values } = parseArgs({
        args: process.argv.slice(2).filter((a) => a !== "--"),
        options: { config: text, previous: text, segments: text, project: text, signal: text, diagram: text, out: text },
    });
    if (!values.config) throw new Error("--config で、テンプレートの設定ファイルを指定してください");
    const at = (given, fallback) => (given ? path.resolve(given) : path.join(__dirname, fallback));
    const parse = (file) => {
        const body = fs.readFileSync(file, "utf8");
        return file.endsWith(".json") ? JSON.parse(body) : toml.parse(body);
    };
    const parseVehicle = (xml) => parseVehicleXml(new TextEncoder().encode(xml));
    const readText = (file) => {
        const xml = fs.readFileSync(file, "utf8");
        try { parseVehicle(xml); }
        catch (e) { throw new Error(`${file} をビークルとして読めません: ${e.message}`); }
        return xml;
    };

    const configPath = path.resolve(values.config);
    const config = parse(configPath);
    const signals = parse(at(values.signal, "res/signal.toml"));
    const diagramConfig = parse(at(values.diagram, "res/diagram.toml"));
    const out = at(values.out, "dist/signal_vehicles");
    const previousDir = values.previous && path.resolve(values.previous);
    if (previousDir === out) throw new Error("--out には、--previous と違うフォルダーを指定してください");

    const { signal, mast, kind, default: fallback } = config.templates || {};
    const files = [fallback, ...[signal, mast, kind].flatMap((t) => Object.values(t || {}))].filter(Boolean);
    const templates = new Map(files.map((f) => [f, readText(path.resolve(path.dirname(configPath), f))]));
    const previous = new Map(previousDir
        ? fs.readdirSync(previousDir).filter((f) => /\.xml$/i.test(f) && f !== "playlist.xml").sort().map((f) => [f, parseVehicle(readText(path.join(previousDir, f)))])
        : []);

    const { outputs, report } = generate({ signals, diagramConfig, config, templates, previous, parse: parseVehicle });

    if (values.segments) {
        const projectPath = at(values.project, "res/soya-express.project.toml");
        const db = parse(path.resolve(values.segments));
        const tracks = measureTracks(db, parse(projectPath));
        const { poses, warnings } = signalPoses(signals, tracks, db, { lateral: config.pose?.lateral, opposite: diagramConfig.opposite_side });
        for (const added of report.added) added.pose = poses.get(added.signals[0]) ?? null;
        report.warnings = warnings;
    }

    const vehicleDir = path.join(out, "vehicles");
    // 前の出力を残すと、今の一覧にないビークルが混ざる
    fs.rmSync(vehicleDir, { recursive: true, force: true });
    fs.mkdirSync(vehicleDir, { recursive: true });
    for (const [name, xml] of outputs) fs.writeFileSync(path.join(vehicleDir, name), xml);
    fs.writeFileSync(path.join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

    console.log(`書き出しました: ${vehicleDir}(差し替え ${report.updated.length}、追加 ${report.added.length})`);
    const moved = report.updated.filter((u) => u.correction.changed);
    if (moved.length) console.warn(`確認: 中心か向きがずれたビークルが ${moved.length} 両あります。report.json の correction の分だけ、アドオンの行列を直してください`);
    for (const u of report.untouched) console.warn(`確認: ${u.file} は一覧の信号機と合わないので、書き出していません(${u.signals.join("・") || "信号機の名前なし"})`);
    for (const w of report.warnings || []) console.warn(`確認: ${w}`);
}

main().catch((e) => {
    console.error(`信号ビークルを作れません: ${e.message}`);
    process.exit(1);
});
