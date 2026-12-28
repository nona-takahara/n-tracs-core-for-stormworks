// CoreRequirements.tla の要求を、Lua の実コードにかける(検査3、pnpm test:requirements)。
// 使い方: node tests/spec/run_requirements.js [オプション]
//   配線      (なし) 本番の配線   --layouts  layouts.lua の小さな配線を全部   --layout=<配線名>  その1つだけ
//   場面      --quick  乱数の場面を減らす   --only=<Lua パターン>  場面を作る進路を名前で絞る   --scene=<場面名の一部>  その場面だけ
//             --shard=<i>/<n>  場面を n 組に分け、i 組目だけを動かす(CI で、並べて動かすときに使う)
//             --reuse  前回の記録を使い、もう一度検査だけをする
//   比較      --base=<以前の work>  以前の結果と比べ、消えた、残った、新しく出たに分ける
//             --new-only  --base と一緒に使い、新しく出た食い違いか、延びた Slack があるときだけ失敗にする
//   経過      --show=<番号か場面名の一部>  前回の記録から、場面の経過を表示する(検査はしない)
//             --show   検査のあとに、食い違いのあった場面の経過を3つまで表示する
//   写し方    --virtual=start|end、--lock=asr|booked  決まっていない写し方(RequirementsLuaCheck.tla を参照)
//   Slack     --slack=<tick>  T-01〜T-03 をこの値で判定する。省くと、下の SLACK_LIMIT で判定する
//             --slack=measure  判定せず、満たせる最小値を測る
//   場所      --work=<記録と出力の置き場>   --src=<Lua を探す場所>
// 食い違いがあれば終了コード1。記録と出力は temp/ に残る。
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
for (const a of process.argv.slice(2)) {
    if (!/^--(layouts|quick|reuse|show|new-only)$|^--(layout|only|scene|shard|base|show|virtual|lock|slack|work|src)=/.test(a)) {
        console.log(`知らないオプション: ${a}`);
        process.exit(2);
    }
}
const virtual = opt("virtual", "start");
const lock = opt("lock", "asr");
const small = flag("layouts") || opt("layout", "") !== "";
// Slack の上限 (tick)。測った最小値 + 10。2026-12-28 の最小値は、本番の配線が 12 (T-02)、小さな配線が 18 (T-01)。
// 測り直したら、ここを直す
const SLACK_LIMIT = small ? 28 : 22;
const measure = opt("slack", "") === "measure";
const slack = measure ? "" : opt("slack", String(SLACK_LIMIT));
if (!measure && !/^\d+$/.test(slack)) { console.log(`--slack は tick の数か measure: ${slack}`); process.exit(2); }
const work = path.resolve(opt("work", path.join(root, "temp", small ? "requirements-layouts" : "requirements")));
const src = path.resolve(opt("src", root)); // 検査の能力を確かめるとき、壊した写しを渡す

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

const chunksOf = (dir) => fs.readdirSync(dir).filter((d) => /^(\w+-)?\d{3,}$/.test(d)).sort();
const namesOf = (dir, chunk) => fs.readFileSync(path.join(dir, chunk, "names.txt"), "utf8").trim().split("\n");
const eventsFile = (dir) => path.join(dir, `events_${virtual}_${lock}.json`);

const slackFile = (dir) => path.join(dir, `slack_${virtual}_${lock}.json`);

// TLC を1回動かす。edit は cfg の書き換え
async function tlc(chunk, name, edit, extra = "") {
    const dir = path.join(work, chunk, name);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir);
    fs.copyFileSync(path.join(root, "docs", "requirements", "CoreRequirements.tla"), path.join(dir, "CoreRequirements.tla"));
    fs.copyFileSync(path.join(work, chunk, "LuaRun.tla"), path.join(dir, "LuaRun.tla"));
    const check = fs.readFileSync(path.join(__dirname, "RequirementsLuaCheck.tla"), "utf8");
    fs.writeFileSync(path.join(dir, "RequirementsLuaCheck.tla"), check.replace(/\n=+\s*$/, () => `\n${extra}\n====\n`));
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

async function record() {
    // 別の用途のフォルダーを消さないように、前の記録だと分かるものだけを消す
    if (fs.existsSync(work) && fs.readdirSync(work).length > 0 && !fs.existsSync(path.join(work, "summary.txt"))) {
        throw new Error(`${work} は、この検査の記録ではないので、消さずに止めた`);
    }
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, "summary.txt"), "");
    if (!small) {
        const toml = require("toml");
        const { generateSignal } = require("../../build/generate_signal");
        fs.writeFileSync(path.join(src, "res", "signal.lua"), generateSignal(toml.parse(fs.readFileSync(path.join(src, "res", "signal.toml"), "utf8"))));
    }
    let layouts = [""];
    if (small) {
        layouts = [opt("layout", "")];
        if (flag("layouts")) {
            const list = await run("lua", ["-e", 'for k in pairs(require("layouts")) do print(k) end'], __dirname);
            if (list.code !== 0) throw new Error(list.err);
            layouts = list.out.trim().split(/\s+/).sort();
        }
    }
    const runs = await Promise.all(layouts.map((l) => run("lua", [path.join(__dirname, "record_requirements.lua"), `out=${work}`,
        `quick=${flag("quick") ? 1 : 0}`, `only=${opt("only", "")}`, `scene=${opt("scene", "")}`, `shard=${opt("shard", "")}`, ...(l ? [`layout=${l}`] : [])], src)));
    for (const r of runs) if (r.code !== 0) throw new Error(r.err);
    fs.writeFileSync(path.join(work, "summary.txt"), runs.map((r) => r.out).join(""));
}

// TLA+ の値の文字列を、JavaScript の値にする。組と集合は配列、関数はオブジェクト
const value = (text) => JSON.parse(text.replace(/\[/g, "\u0001").replace(/\]/g, "\u0002").replace(/<<|\{/g, "[").replace(/>>|\}/g, "]")
    .replace(/\u0001/g, "{").replace(/\u0002/g, "}").replace(/(\w+)\|->/g, '"$1":'));

// 場面の経過を、変わった値だけ、周期ごとに表示する
function show(chunk, tr) {
    const text = fs.readFileSync(path.join(work, chunk, "LuaRun.tla"), "utf8");
    const states = text.split("\nStates == <<\n")[1].split("\n>>\nTraces == <<\n")[0].split(",\n");
    const rows = text.split("\n>>\nTraces == <<\n")[1].split("\n>>\n====")[0].split(",\n")[tr - 1].match(/\d+/g).map(Number);
    const events = fs.existsSync(eventsFile(work)) ? JSON.parse(fs.readFileSync(eventsFile(work), "utf8")).filter((e) => e.chunk === chunk && e.tr === tr) : [];
    const list = (x) => (x.length === 0 ? "なし" : x.join(" "));
    const table = (x, f) => list(Object.keys(x).filter((k) => x[k] !== "none").map((k) => `${k}=${f(x[k])}`));
    const view = (s) => ({
        在線: list(s[0]), 開通: table(s[1], (v) => v), "仮想方向分岐器の周期の終わりの開通方向": table(s[2], (v) => v), てこ反位: list(s[3]),
        予約: table(s[4], (v) => v.join("+")), "接近鎖錠(ASR 落下)": list(s[5]), "現示(警戒信号を除く)": list(s[6]), "現示(警戒信号)": list(s[7]), "自動信号の現示": list(s[8]),
        転換指令: table(s[9], (v) => v), 開通てこの予約: list(s[11]),
    });
    console.log(`\n経過 [${chunk}/${tr}] ${namesOf(work, chunk)[tr - 1]}(変わった値だけ。「現示」は、進行を指示する信号の現示。周期は、初めの状態を1と数える)`);
    let before = {};
    rows.forEach((id, i) => {
        const now = view(value(states[id - 1]));
        const changed = Object.keys(now).filter((k) => (i === 0 ? now[k] !== "なし" : now[k] !== before[k])).map((k) => `${k}: ${now[k]}`);
        const ng = events.filter((e) => e.n === i + 1 || (e.n === 0 && i === rows.length - 1)).map((e) => `${e.id}${e.n === 0 ? "(このまま続く)" : ""}`);
        if (changed.length > 0 || ng.length > 0) console.log(`  ${String(i + 1).padStart(4)}  ${changed.join(" / ")}${ng.length > 0 ? `   ★ ${ng.join("、")}` : ""}`);
        before = now;
    });
}

// 以前の結果と比べる。両方で動かした場面だけを、条件の番号と場面の名前で突き合わせる
function compare(base, events, needed) {
    const all = (dir) => new Set(chunksOf(dir).flatMap((c) => namesOf(dir, c).map((n) => `${c.replace(/\d+$/, "")}${n}`)));
    const key = (e) => `${e.id}\t${e.chunk.replace(/\d+$/, "")}${e.scene}`;
    const mine = all(work), theirs = all(base);
    const both = (e) => { const s = key(e).split("\t")[1]; return mine.has(s) && theirs.has(s); };
    const now = new Map(events.filter(both).map((e) => [key(e), e]));
    const old = new Map(JSON.parse(fs.readFileSync(eventsFile(base), "utf8")).filter(both).map((e) => [key(e), e]));
    console.log(`\n以前の結果との比較(両方で動かした ${[...mine].filter((s) => theirs.has(s)).length} 場面。数は場面の数)`);
    for (const id of [...new Set([...old.values(), ...now.values()].map((e) => e.id))].sort()) {
        const of = (m) => [...m.keys()].filter((k) => k.startsWith(`${id}\t`));
        const fresh = of(now).filter((k) => !old.has(k));
        console.log(`  ${id}: 消えた ${of(old).filter((k) => !now.has(k)).length}、残った ${of(now).length - fresh.length}、新しく出た ${fresh.length}`);
        for (const k of fresh.slice(0, 3)) { const e = now.get(k); console.log(`    新 [${e.chunk}/${e.tr} n=${e.n}..${e.to}] ${e.scene}  ${e.who.slice(0, 160)}`); }
    }
    if (old.size + now.size === 0) console.log("  どちらにも食い違いはない");
    let fresh = [...now.keys()].filter((k) => !old.has(k)).length;
    // 測った Slack は食い違いに数えていないので、延びたことをここで拾う
    const before = fs.existsSync(slackFile(base)) ? JSON.parse(fs.readFileSync(slackFile(base), "utf8")) : {};
    for (const id of Object.keys(needed)) {
        if (before[id] === undefined || before[id] === needed[id]) continue;
        console.log(`  ${id} の Slack: ${before[id]} tick から ${needed[id]} tick へ${needed[id] > before[id] ? "延びた" : "縮んだ"}`);
        if (needed[id] > before[id]) fresh++;
    }
    return fresh;
}

async function main() {
    const wanted = opt("show", "");
    if (wanted) {
        const hits = chunksOf(work).flatMap((c) => namesOf(work, c).map((n, i) => ({ c, tr: i + 1, n })))
            .filter((x) => `${x.c}/${x.tr}` === wanted || x.n.includes(wanted));
        if (hits.length === 0) { console.log(`場面がない: ${wanted}`); process.exitCode = 2; }
        for (const x of hits.slice(0, 3)) show(x.c, x.tr);
        if (hits.length > 3) console.log(`\nほかに ${hits.length - 3} 場面ある`);
        return;
    }
    if (!fs.existsSync(jar)) {
        if (process.env.CI === "true") throw new Error(`${jar} がない。CI では省略しない`);
        console.log(`SKIP: ${jar} がないので、要求の照合をしていない`);
        return;
    }
    const base = opt("base", "") && path.resolve(opt("base", ""));
    if (base && (base === work || !fs.existsSync(eventsFile(base)))) throw new Error(`${base} に、比べられる以前の結果がない(同じ写し方で、別の --work に残したものが要る)`);
    if (flag("new-only") && !base) throw new Error("--new-only には --base が要る");
    if (!flag("reuse")) await record();
    console.log(fs.readFileSync(path.join(work, "summary.txt"), "utf8").trim());
    console.log(`写し方: 仮想方向分岐器=${virtual}、接近鎖錠=${lock}、Slack=${slack || "測る"}`);
    const chunks = chunksOf(work);
    if (chunks.length === 0) throw new Error("動かした場面がない");

    const found = [], peaks = [], broken = [], confs = [];
    const jobs = [];
    // 1. 設定の前提。配線ごとに1回
    for (const c of chunks.filter((x, i) => i === 0 || x.replace(/\d+$/, "") !== chunks[i - 1].replace(/\d+$/, ""))) jobs.push(async () => {
        const conf = await tlc(c, "config", (x) => x.replace("LuaSpec", "ConfigSpec").replace("INVARIANT Checked\n", ""));
        if (!conf.done) { broken.push(`${c}: 設定の検査が途中で終わった`); return; }
        confs.push({ c, items: conf.items });
    });
    // 2. 場面ごとの条件
    const base0 = (x) => x.replace("LuaSpec", "FinalSpec").replace("Finals <- cNoFinals", "Finals <- cFinals").replace("Slack <- cMeasure", "Slack = 0");
    const example = {}; // 進行性の条件ごとに、破れた記録を1つ
    for (const c of chunks) jobs.push(async () => {
        const names = namesOf(work, c);
        const r = await tlc(c, `check_${virtual}_${lock}`, (x) => x);
        const ends = r.items.map((x) => x.match(/^<<"END", (\d+), <<<<(-?\d+), "(\w*)">>, <<(-?\d+), "(\w*)">>, <<(-?\d+), "(\w*)">>>>, (TRUE|FALSE), (.*)>>$/)).filter(Boolean);
        if (!r.done || ends.length !== names.length) { broken.push(`${c}: 検査が途中で終わった`); return; }
        for (const e of ends) for (let i = 1; i <= 3; i++) peaks.push({ id: `T-0${i}`, over: Number(e[2 * i]), route: e[2 * i + 1], scene: `${c}/${e[1]} ${names[e[1] - 1]}` });
        for (const x of r.items) {
            const m = x.match(/^<<"NG", "([^"]+)", (\d+), (\d+), (.*)>>$/);
            if (m) found.push({ id: m[1], chunk: c, tr: Number(m[2]), n: Number(m[3]), who: m[4], scene: names[m[2] - 1] });
            else if (x.startsWith('<<"NG"')) broken.push(`${c}: 読めない行 ${x.slice(0, 200)}`);
        }
        // 3. 進行性。値が変わらなくなった記録だけ
        const finals = ends.filter((e) => e[8] === "TRUE").map((e) => `<<${e[1]}, ${e[9]}>>`);
        if (finals.length === 0) return;
        const extra = `cFinals == <<${finals.join(",\n")}>>`;
        const g = await tlc(c, `stuck_${virtual}_${lock}`, (x) => base0(x).replace("INVARIANT Checked", "INVARIANT WhereG"), extra);
        const hits = [[], [], [], []];
        let lines = 0;
        for (const x of g.items) {
            const m = x.match(/^<<"STUCK", (\d+), (\{.*?\}), (\{.*?\}), (\{.*?\}), (\{.*?\})>>$/);
            if (!m) continue;
            lines++;
            for (let k = 0; k < 4; k++) if (m[k + 2] !== "{}") {
                hits[k].push(Number(m[1]));
                found.push({ id: `G-0${k + 1}`, chunk: c, tr: Number(m[1]), n: 0, who: m[k + 2], scene: names[m[1] - 1] });
                example[k] = example[k] || { c, final: finals.find((f) => Number(f.match(/\d+/)[0]) === Number(m[1])) };
            }
        }
        if (!g.done || lines !== finals.length) { broken.push(`${c}: 進行性の検査が途中で終わった`); return; }
        // 手掛かりで見つけた記録を除けば、G の式が成り立つことを確かめる
        const rest = hits.map((h, k) => `Rest${k + 1} == tr \\in {${h.join(",")}} \\/ G0${k + 1}`).join("\n");
        const ok = await tlc(c, `rest_${virtual}_${lock}`, (x) => base0(x).replace("INVARIANT Checked", "PROPERTIES Rest1 Rest2 Rest3 Rest4"), `${extra}\n${rest}`);
        if (!ok.done) broken.push(`${c}: 進行性の手掛かりと式が合わない(見落とし)`);
    });
    await pool(jobs);
    // 手掛かりで見つけた記録では、G の式が実際に破れることを確かめる
    await pool(Object.entries(example).map(([k, x]) => async () => {
        const g = await tlc(x.c, `g${Number(k) + 1}_${virtual}_${lock}`, (y) => base0(y).replace("INVARIANT Checked", `PROPERTY G0${Number(k) + 1}`), `cFinals == <<${x.final}>>`);
        if (!g.out.includes("Temporal properties were violated")) broken.push(`${x.c}: G-0${Number(k) + 1} の手掛かりと式が合わない(空振り)`);
    }));

    console.log("\n設定の前提");
    for (const x of confs.sort((a, b) => a.c.localeCompare(b.c))) {
        if (small) console.log(`  ${x.c.replace(/-\d+$/, "")}`);
        for (const y of x.items) console.log(`  ${small ? "  " : ""}${y.replace(/^<<"CONFIG", /, "").replace(/>>$/, "")}`);
    }

    // 集計。同じ記録で続けて出たものは1件にまとめる
    found.sort((a, b) => a.id.localeCompare(b.id) || a.chunk.localeCompare(b.chunk) || a.tr - b.tr || a.n - b.n);
    const events = [];
    for (const f of found) {
        const last = events[events.length - 1];
        if (last && last.id === f.id && last.chunk === f.chunk && last.tr === f.tr && last.who === f.who && last.to + 1 === f.n) last.to = f.n;
        else events.push({ ...f, to: f.n });
    }
    // 途中で終わった検査の結果を、あとの比較に使わせない
    if (broken.length === 0) fs.writeFileSync(eventsFile(work), JSON.stringify(events, null, 1));
    else fs.rmSync(eventsFile(work), { force: true });
    console.log("\n食い違い(周期 n は、初めの状態を1と数える。0 は、最後の状態が続く場合)");
    for (const id of [...new Set(events.map((e) => e.id))]) {
        const es = events.filter((e) => e.id === id);
        console.log(`  ${id}: ${es.length} 件、${new Set(es.map((e) => `${e.chunk}/${e.tr}`)).size} 場面`);
        for (const e of es.slice(0, 3)) console.log(`    [${e.chunk}/${e.tr} n=${e.n}..${e.to}] ${e.scene}  ${e.who.slice(0, 160)}`);
    }
    if (events.length === 0) console.log("  なし");
    const needed = {};
    if (!slack && peaks.length > 0) console.log("\n満たせる最小の Slack");
    for (const id of slack ? [] : ["T-01", "T-02", "T-03"]) {
        const top = peaks.filter((p) => p.id === id).reduce((a, b) => (b.over > a.over ? b : a), { over: 0 });
        needed[id] = top.over;
        console.log(`  ${id}: ${top.over} tick${top.route ? ` (${top.route}、${top.scene})` : ""}`);
    }
    fs.writeFileSync(slackFile(work), JSON.stringify(needed));
    const fresh = base && broken.length === 0 ? compare(base, events, needed) : events.length;
    if (flag("show")) for (const x of [...new Set(events.map((e) => `${e.chunk}/${e.tr}`))].slice(0, 3)) show(x.split("/")[0], Number(x.split("/")[1]));
    for (const b of broken) console.log(`検査の失敗: ${b}`);
    if ((flag("new-only") ? fresh : events.length) > 0 || broken.length > 0) process.exitCode = 1;
}

main().catch((e) => { console.log(`検査の失敗: ${e.message}`); process.exitCode = 1; });
