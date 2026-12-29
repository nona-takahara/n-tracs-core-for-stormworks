// 使い方: pnpm ats --free=<空走時間[s]> --decel=<減速度[m/s^2]> [--segments=<セグメントDB>] [--project=<プロジェクト>] [--signal=<signal.toml>] [--out=<CSV>]
// 説明は docs/usage/ats-brake.md
const fs = require("fs");
const path = require("path");
const { parseArgs } = require("util");
const toml = require("toml");
const { formatKilometer } = require("./build/diagram/mileage");
const { analyze, toCsv } = require("./build/ats/analyze");

function main() {
    const text = { type: "string" };
    const { values } = parseArgs({ options: { free: text, decel: text, segments: text, project: text, signal: text, out: text } });
    const free = Number(values.free), decel = Number(values.decel);
    if (values.free === undefined || values.decel === undefined || !(free >= 0) || !(decel > 0)) {
        throw new Error("--free=<空走時間[s]> と --decel=<減速度[m/s^2]> を指定してください(仮の値は持ちません)");
    }
    const parse = (p) => (p.endsWith(".toml") ? toml.parse(fs.readFileSync(p, "utf8")) : JSON.parse(fs.readFileSync(p, "utf8")));
    const projectPath = path.resolve(values.project || path.join(__dirname, "res", "soya-express.project.toml"));
    const project = parse(projectPath);
    let segmentsPath = values.segments ? path.resolve(values.segments) : path.resolve(path.dirname(projectPath), project.segment_db || "");
    if (!fs.existsSync(segmentsPath)) {
        // ビルドやテストと同じく、座標が架空の代理を使う。区間の長さは、本物とほぼ同じになる
        const proxy = path.join(path.dirname(projectPath), "proxy", project.segment_db || "");
        if (values.segments || !project.segment_db || !fs.existsSync(proxy)) throw new Error(`セグメントDB ${segmentsPath} がありません`);
        console.warn("注意: セグメントDBがないので、座標が架空の代理を使います。長さは本物と少し違うことがあります");
        segmentsPath = proxy;
    }
    const signals = parse(path.resolve(values.signal || path.join(__dirname, "res", "signal.toml")));

    const result = analyze({ project, signals, db: parse(segmentsPath), free, decel });
    const out = path.resolve(values.out || path.join(__dirname, "dist", "ats-brake.csv"));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, toCsv(result));

    const short = result.rows.filter((r) => r.margin < 0);
    console.log(`空走時間 ${free} s、減速度 ${decel} m/s^2`);
    console.log(`調べた場面 ${result.scenes}、ATS の値が下がる所 ${result.rows.length}、距離が足りない所 ${short.length}`);
    for (const r of short) {
        console.log(`  ${r.direction} ${r.track} ${r.sub}${r.km === null ? "" : ` (${formatKilometer(r.km)})`}: ${r.v0} → ${r.v1} km/h(${r.kind}) 使える ${r.available.toFixed(0)} m、必要 ${r.need.toFixed(0)} m`);
    }
    console.log(`停止させる信号機の手前で、停止の値が出ない所 ${result.unguarded.length}`);
    for (const u of result.unguarded) console.log(`  ${u.stop} が停止でも、${u.track} ${u.sub} は ${u.h0} km/h のままです`);
    for (const n of result.notes) console.warn(`確認: ${n}`);
    console.log(`書き出しました: ${out}`);
}

try {
    main();
} catch (e) {
    console.error(`計算できません: ${e.message}`);
    process.exit(1);
}
