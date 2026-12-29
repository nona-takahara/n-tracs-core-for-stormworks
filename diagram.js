// signal.toml から、配置の略図と進路表を作る。
// 使い方: pnpm diagram [--segments=<セグメントDB>] [--project=<プロジェクト>] [--signal=<signal.toml>] [--config=<diagram.toml>] [--out=<フォルダー>] [--width=<折り返す幅>]
// 詳しくは docs/usage/diagram.md
const fs = require("fs");
const path = require("path");
const { parseArgs } = require("util");
const toml = require("toml");
const { generateDiagram } = require("./build/diagram/render");
const { measureTracks } = require("./build/diagram/geometry");

const text = { type: "string" };

function main() {
    const { values } = parseArgs({
        args: process.argv.slice(2).filter((a) => a !== "--"),
        options: { signal: text, config: text, project: text, segments: text, out: text, width: text },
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

    const tracks = readTracks(values, at, parse);
    const out = at(values.out, "dist");
    const result = generateDiagram(signal.body, signal.data, {
        tracks, maxWidth, title: config.title, above: config.above, adjust: config.adjust, shuntMaxAspect: config.shunt_max_aspect ?? null,
    });
    fs.mkdirSync(out, { recursive: true });
    const files = { "diagram.html": result.html, "diagram.svg": result.svg, "diagram.tracks.csv": result.csv };
    for (const [name, body] of Object.entries(files)) {
        const file = path.join(out, name);
        if (body !== null) {
            fs.writeFileSync(file, body);
            console.log(`書き出しました: ${file}`);
        } else {
            fs.rmSync(file, { force: true }); // 前にセグメントDBを使って作った、古い表を残さない
        }
    }
    if (tracks) console.log("注意: セグメントDBから求めた長さとキロ程が入っています。公開の場に出さないでください");
    result.warnings.forEach((w) => console.warn(`確認: ${w}`));
}

/** セグメントDBがあれば、軌道回路の長さを求める。指定がなければ、プロジェクトの segment_db が指す場所を見る */
function readTracks(values, at, parse) {
    let projectPath = values.project && path.resolve(values.project);
    if (!projectPath) {
        const dir = path.join(__dirname, "res");
        const found = fs.readdirSync(dir).filter((f) => /\.project\.(toml|json)$/.test(f));
        if (found.length === 1) projectPath = path.join(dir, found[0]);
        else if (values.segments) throw new Error("--project で、軌道回路のプロジェクトを指定してください");
        else return null;
    }
    const project = parse(projectPath).data;
    const segmentsPath = values.segments ? path.resolve(values.segments) : path.resolve(path.dirname(projectPath), project.segment_db || "");
    if (!values.segments && !(project.segment_db && fs.existsSync(segmentsPath))) {
        console.log("セグメントDBがないので、長さは入れません(--segments=<ファイル> で渡せます)");
        return null;
    }
    return measureTracks(parse(segmentsPath).data, project);
}

try {
    main();
} catch (e) {
    console.error(`図面を作れません: ${e.message}`);
    process.exit(1);
}
