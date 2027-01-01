// CoreModel.tla の規則が Lua の実コードと一致するかを、小さな配線ごとに TLC で調べる(pnpm test:spec)。
// Java と tla2tools.jar(v1.7.4)が要る。場所は環境変数 TLA2TOOLS_JAR、なければ temp/tla2tools.jar。
// jar がなければ SKIP と表示して成功で終わる。CI では、何も調べずに合格にしないよう、失敗にする。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const root = path.join(__dirname, "..", "..");
const jar = path.resolve(process.env.TLA2TOOLS_JAR || path.join(root, "temp", "tla2tools.jar"));
// 調べる遷移の数。overrun_chain は、1500 では TR-03 の誤りを見つけられなかったので増やしてある
const LIMIT = "1500";
const CASES = [
    ["opposing_switch"], ["opposing_plain"], ["following"], ["following_plain"], ["overrun_chain", "8000"], ["start_inside"], ["start_switch"],
    ["fallback"], ["direction"], ["opening_auto"], ["overrun_switch"], ["opening_switch"], ["call_on"], ["closing_stick"], ["outside"],
];

function run(cmd, args, cwd) {
    return new Promise((resolve) => {
        const proc = spawn(cmd, args, { cwd });
        let out = "", err = "";
        proc.stdout.on("data", (d) => { out += d; });
        proc.stderr.on("data", (d) => { err += d; });
        proc.on("error", (e) => resolve({ code: 1, out, err: String(e) }));
        proc.on("close", (code) => resolve({ code, out, err }));
    });
}

async function check([layout, limit = LIMIT], work) {
    const dir = path.join(work, layout);
    fs.mkdirSync(dir);
    fs.copyFileSync(path.join(root, "docs", "implementation", "CoreModel.tla"), path.join(dir, "CoreModel.tla"));
    for (const f of ["CoreLuaCheck.tla", "CoreLuaCheck.cfg"]) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
    const rec = await run("lua", ["tests/spec/record_core.lua", layout, limit], root);
    if (rec.code !== 0) return { ok: false, text: rec.err };
    fs.writeFileSync(path.join(dir, "CoreLuaData.tla"), rec.out);
    // 標準モジュールの展開先が並行する TLC と重ならないように、一時フォルダーを分ける
    const tlc = await run("java", [`-Djava.io.tmpdir=${dir}`, "-Xss16m", "-XX:+UseSerialGC", "-cp", jar, "tlc2.TLC", "CoreLuaCheck"], dir);
    const ok = tlc.code === 0 && tlc.out.includes("No error has been found");
    return { ok, text: ok ? rec.err.trim() : `${rec.err}${tlc.out}${tlc.err}` };
}

async function main() {
    if (!fs.existsSync(jar)) {
        if (process.env.CI === "true") {
            console.log(`FAIL: ${jar} がない。CI では省略しない`);
            process.exitCode = 1;
            return;
        }
        console.log(`SKIP: ${jar} がないので、TLA+ との照合をしていない`);
        return;
    }
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "ntracs-spec-"));
    // 時間のかかるものから始める
    const queue = CASES.slice().sort((a, b) => (b[1] || 0) - (a[1] || 0));
    let failed = 0;
    const worker = async () => {
        while (queue.length > 0) {
            const c = queue.shift();
            const r = await check(c, work);
            if (!r.ok) failed++;
            console.log(`[${r.ok ? "PASS" : "FAIL"}] ${r.text || c[0]}`);
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(4, os.cpus().length)) }, worker));
    if (failed > 0) {
        console.log(`記録と出力: ${work}`);
        process.exitCode = 1;
    } else {
        fs.rmSync(work, { recursive: true });
    }
}

main();
