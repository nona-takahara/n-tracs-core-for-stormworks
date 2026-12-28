// CoreRequirements.tla の要求を、本番の配線で動かした Lua の実コードにかける(検査3、pnpm test:requirements)。
// 使い方: node tests/spec/run_requirements.js [--quick] [--virtual=start|end] [--lock=asr|booked] [--slack=<tick>] [--reuse]
//   --quick    乱数の場面を減らす        --reuse  前回の記録を使い、もう一度検査だけをする
//   --only=<Lua パターン>  場面を作る進路を名前で絞る(要求は全部の進路にかける)
//   --virtual, --lock  決まっていない写し方(RequirementsLuaCheck.tla を参照)
//   --slack    T-01〜T-03 をこの Slack で判定する。省くと、T-02 と T-03 を満たす最小値を測る
// 食い違いがあれば終了コード1。記録と出力は temp/requirements/ に残る。本番の設定から作ったデータなので、公開しない。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const root = path.join(__dirname, "..", "..");
const jar = path.resolve(process.env.TLA2TOOLS_JAR || path.join(root, "temp", "tla2tools.jar"));
const opt = (name, other) => {
    const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : other;
};
const flag = (name) => process.argv.includes(`--${name}`);
const virtual = opt("virtual", "start");
const lock = opt("lock", "asr");
const slack = opt("slack", "");
const work = path.resolve(opt("work", path.join(root, "temp", "requirements")));
const src = opt("src", root); // Lua を探す場所。検査器の能力を確かめるとき、壊した写しを渡す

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

// TLC を1回動かす。edit は cfg の書き換え
async function tlc(chunk, name, edit, extra = "") {
    const dir = path.join(work, chunk, name);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir);
    fs.copyFileSync(path.join(root, "docs", "requirements", "CoreRequirements.tla"), path.join(dir, "CoreRequirements.tla"));
    fs.copyFileSync(path.join(work, chunk, "LuaRun.tla"), path.join(dir, "LuaRun.tla"));
    const check = fs.readFileSync(path.join(__dirname, "RequirementsLuaCheck.tla"), "utf8");
    fs.writeFileSync(path.join(dir, "RequirementsLuaCheck.tla"), check.replace(/\n=+\s*$/, `\n${extra}\n====\n`));
    let cfg = fs.readFileSync(path.join(__dirname, "RequirementsLuaCheck.cfg"), "utf8")
        .replace('VirtualPos = "start"', `VirtualPos = "${virtual}"`).replace('LockMeaning = "asr"', `LockMeaning = "${lock}"`);
    if (slack) cfg = cfg.replace("Slack <- cMeasure", `Slack = ${slack}`);
    fs.writeFileSync(path.join(dir, "RequirementsLuaCheck.cfg"), edit(cfg));
    const r = await run("java", [`-Djava.io.tmpdir=${dir}`, "-Xss64m", "-Xmx3g", "-XX:+UseSerialGC", "-cp", jar, "tlc2.TLC", "RequirementsLuaCheck"], dir);
    fs.writeFileSync(path.join(dir, "out.txt"), r.out + r.err);
    r.done = r.out.includes("Model checking completed. No error has been found");
    // PrintT は長い値を何行にも折る。1件ずつに戻す
    r.items = r.out.split(/\n(?=<<|[A-Z@])/).filter((x) => /^<<\s*"/.test(x)).map((x) => x.replace(/\s+/g, " ").replace(/<< /g, "<<").replace(/ >>/g, ">>").replace(/\{ /g, "{").replace(/ \}/g, "}"));
    return r;
}

async function pool(jobs) {
    const queue = jobs.slice();
    const worker = async () => { while (queue.length > 0) await queue.shift()(); };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(4, os.cpus().length)) }, worker));
}

async function main() {
    const missing = [jar, path.join(root, "res", "area_track.json")].filter((f) => !fs.existsSync(f));
    if (missing.length > 0) {
        console.log(`SKIP: ${missing.join("、")} がないので、本番の配線での照合をしていない`);
        return;
    }
    if (!flag("reuse")) {
        fs.rmSync(work, { recursive: true, force: true });
        fs.mkdirSync(work, { recursive: true });
        const gen = await run("node", [path.join(root, "tests", "gen_res.js")], root);
        if (gen.code !== 0) throw new Error(gen.out + gen.err);
        const rec = await run("lua", [path.join(__dirname, "record_production.lua"), work, flag("quick") ? "quick" : "full", opt("only", "")], src);
        if (rec.code !== 0) throw new Error(rec.err);
        fs.writeFileSync(path.join(work, "summary.txt"), rec.out);
    }
    console.log(fs.readFileSync(path.join(work, "summary.txt"), "utf8").trim());
    console.log(`写し方: 仮想方向分岐器=${virtual}、接近鎖錠=${lock}、Slack=${slack || "測る"}`);
    const chunks = fs.readdirSync(work).filter((d) => /^\d+$/.test(d)).sort();

    // 1. 設定の前提
    const conf = await tlc(chunks[0], "config", (c) => c.replace("LuaSpec", "ConfigSpec").replace("INVARIANT Checked\n", ""));
    if (!conf.done) throw new Error(conf.out + conf.err);
    console.log("\n設定の前提\n" + conf.items.map((x) => `  ${x}`).join("\n"));

    // 2. 場面ごとの条件
    const found = [], peaks = [], broken = [];
    let live = "";
    await pool(chunks.map((c) => async () => {
        const names = fs.readFileSync(path.join(work, c, "names.txt"), "utf8").trim().split("\n");
        const r = await tlc(c, `check_${virtual}_${lock}`, (x) => x);
        const ends = r.items.map((x) => x.match(/^<<"END", (\d+), <<(-?\d+), "(\w*)">>, <<(-?\d+), "(\w*)">>, (TRUE|FALSE), (.*)>>$/)).filter(Boolean);
        if (!r.done || ends.length !== names.length) { broken.push(`${c}: 検査が途中で終わった`); return; }
        for (const e of ends) for (const [id, at] of [["T-02", 2], ["T-03", 4]]) peaks.push({ id, over: Number(e[at]), route: e[at + 1], scene: `${c}/${e[1]} ${names[e[1] - 1]}` });
        for (const x of r.items) {
            const m = x.match(/^<<"NG", "([^"]+)", (\d+), (\d+), (.*)>>$/);
            if (m) found.push({ id: m[1], chunk: c, tr: Number(m[2]), n: Number(m[3]), who: m[4], scene: names[m[2] - 1] });
            else if (x.startsWith('<<"NG"')) broken.push(`${c}: 読めない行 ${x.slice(0, 200)}`);
        }
        // 3. 進行性。値が変わらなくなった記録だけ
        const seen = new Set();
        const finals = ends.filter((e) => e[6] === "TRUE").map((e) => `<<${e[1]}, ${e[7]}>>`);
        if (finals.length === 0) return;
        const extra = `cFinals == <<${finals.join(",\n")}>>`;
        const base = (x) => x.replace("LuaSpec", "FinalSpec").replace("Finals <- cNoFinals", "Finals <- cFinals").replace("Slack <- cMeasure", "Slack = 0");
        const g = await tlc(c, `stuck_${virtual}_${lock}`, (x) => base(x).replace("INVARIANT Checked", "INVARIANT WhereG"), extra);
        if (!g.done) { broken.push(`${c}: 進行性の検査が途中で終わった`); return; }
        const hits = [[], [], [], []];
        for (const x of g.items) {
            const m = x.match(/^<<"STUCK", (\d+), (\{.*?\}), (\{.*?\}), (\{.*?\}), (\{.*?\})>>$/);
            if (!m) continue;
            for (let k = 0; k < 4; k++) if (m[k + 2] !== "{}") {
                hits[k].push(Number(m[1]));
                found.push({ id: `G-0${k + 1}`, chunk: c, tr: Number(m[1]), n: 0, who: m[k + 2], scene: names[m[1] - 1] });
            }
        }
        // 手掛かりで見つけた記録を除けば G の式が成り立ち、見つけた記録では破れることを確かめる
        for (let k = 0; k < 4; k++) {
            const prop = (x) => base(x).replace("INVARIANT Checked", `PROPERTY G0${k + 1}`);
            const ok = finals.filter((f) => !hits[k].includes(Number(f.match(/\d+/)[0])));
            const one = finals.filter((f) => Number(f.match(/\d+/)[0]) === hits[k][0]);
            if (ok.length > 0 && !(await tlc(c, `g${k + 1}`, prop, `cFinals == <<${ok.join(",\n")}>>`)).done) broken.push(`${c}: G-0${k + 1} の手掛かりと式が合わない(見落とし)`);
            if (one.length > 0 && !(await tlc(c, `g${k + 1}ng`, prop, `cFinals == <<${one[0]}>>`)).out.includes("Temporal properties were violated")) broken.push(`${c}: G-0${k + 1} の手掛かりと式が合わない(空振り)`);
        }
    }));

    // 集計。同じ記録で続けて出たものは1件にまとめる
    found.sort((a, b) => a.id.localeCompare(b.id) || a.chunk.localeCompare(b.chunk) || a.tr - b.tr || a.n - b.n);
    const events = [];
    for (const f of found) {
        const last = events[events.length - 1];
        if (last && last.id === f.id && last.chunk === f.chunk && last.tr === f.tr && last.who === f.who && last.to + 1 === f.n) last.to = f.n;
        else events.push({ ...f, to: f.n });
    }
    fs.writeFileSync(path.join(work, `events_${virtual}_${lock}.json`), JSON.stringify(events, null, 1));
    console.log("\n食い違い(周期 n は、初期状態を1と数える)");
    for (const id of [...new Set(events.map((e) => e.id))]) {
        const es = events.filter((e) => e.id === id);
        console.log(`  ${id}: ${es.length} 件、${new Set(es.map((e) => `${e.chunk}/${e.tr}`)).size} 場面`);
        for (const e of es.slice(0, 3)) console.log(`    [${e.chunk}/${e.tr} n=${e.n}..${e.to}] ${e.scene}  ${e.who.slice(0, 160)}`);
    }
    if (events.length === 0) console.log("  なし");
    peaks.sort((a, b) => b.over - a.over);
    for (const id of slack ? [] : ["T-02", "T-03"]) {
        const top = peaks.find((p) => p.id === id);
        if (top) console.log(`${id} を満たす最小の Slack: ${top.over} tick (${top.route}、${top.scene})`);
    }
    for (const b of broken) console.log(`検査の失敗: ${b}`);
    if (events.length > 0 || broken.length > 0) process.exitCode = 1;
}

main();
