const { execSync, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const toml = require("toml");
const { generateCtcLayout, checkCtcLayout } = require("./build/generate_ctc_layout");
const generateAreaTrack = require("./build/generate_area_track");
const { readAreaTrack } = require("./build/area_track_source");
const { generateSignal, buildControlsMap, detectControlsCycle } = require("./build/generate_signal");
const { checkRouteTrackContinuity } = require("./build/check_route_continuity");
const { findLua } = require("./build/find_lua");
const { MINIFY_FLAGS } = require("./minify_flags");
const { checkInlineTableDuplicateKeys, checkSwitchReferences } = require("./build/check_switch_config");
require('dotenv').config();

process.chdir(__dirname);

// 検証用ビルドでは dist への出力だけ行い、ゲームへの自動配置を省く。
const noDeploy = process.argv.slice(2).includes("--no-deploy");

// res の誤りは、見つけてもビルドを止めない。成果物の出力と配置まで進めてから全部を並べ直し、終了コードだけを 1 にする
const problems = [];

function report(label, errors) {
    if (errors.length === 0) {
        console.log(`${label}: OK`);
        return;
    }
    console.error(`${label} failed:\n${errors.join("\n")}`);
    problems.push({ label, errors });
}

function printProblems() {
    if (problems.length === 0) return;
    const count = problems.reduce((n, p) => n + p.errors.length, 0);
    console.error(`\nres の誤り: ${count} 件`);
    for (const { label, errors } of problems) {
        console.error(`[${label}]\n${errors.join("\n")}`);
    }
    process.exitCode = 1;
}

function checkLuaSyntax(filePath, lua) {
    try {
        execSync(`${lua} -e "assert(loadfile('${filePath}'))"`, { stdio: "pipe" });
    } catch (e) {
        throw new Error(`Lua syntax error in ${filePath}:\n${e.stderr.toString()}`);
    }
}

// ARC設定の誤りはビルド時にここで検出する(Stormworksの実行時には検査しない)
function checkArcConfig() {
    const lua = findLua();
    if (!lua) {
        console.warn("Lua 5.3 not found — ARC config check skipped");
        return;
    }
    const proc = spawnSync(lua, ["build/check_arc.lua"], { encoding: "utf8" });
    const errors = proc.status === 0 ? [] : (proc.stderr || String(proc.error)).trimEnd().split("\n");
    report("ARC config check", errors);
}

// script.lua の ADDON_VERSION と storm-lua-minify のバージョンを、保存されるコメントとして
// res/build_info.lua に書く。script.lua の先頭の dofile で展開され、minify 後の先頭に残る
// (行番号対応を崩さないよう、minify 後のコードには直接書き込まない)。
function generateBuildInfo() {
    const scriptSrc = fs.readFileSync("script.lua", "utf8");
    const match = scriptSrc.match(/^ADDON_VERSION\s*=\s*"([^"]+)"/m);
    if (!match) {
        throw new Error("script.lua から ADDON_VERSION を読み取れません");
    }
    const minifyVersion = require("storm-lua-minify/package.json").version;
    // 先頭の --# が、minify に削除されないコメントの印
    const text = `--# N-TRACS ${match[1]} / storm-lua-minify ${minifyVersion}\n`;
    if (!fs.existsSync("res/build_info.lua") || fs.readFileSync("res/build_info.lua", "utf8") !== text) {
        fs.writeFileSync("res/build_info.lua", text);
    }
}

// Stormworks のスクリプト上限(文字数)。超えても止めず、警告だけ出す
const SCRIPT_CHAR_LIMIT = 131071;

function warnIfScriptTooLong(filePath) {
    const length = [...fs.readFileSync(filePath, "utf8")].length;
    if (length > SCRIPT_CHAR_LIMIT) {
        console.warn(`WARNING: ${filePath} は ${length} 字で、上限 ${SCRIPT_CHAR_LIMIT} 字を ${length - SCRIPT_CHAR_LIMIT} 字超えています`);
    } else {
        console.log(`Script length: ${length} / ${SCRIPT_CHAR_LIMIT} 字`);
    }
}

function checkCrossReferences(signalObj, areaTrackObj) {
    const registeredTracks = new Set(areaTrackObj.tracks.map(t => t.name));
    const errors = [];

    Object.entries(signalObj).forEach(([signalName, data]) => {
        const refs = [];

        if (data.auto !== true) {
            refs.push({ id: data.start,       field: "start" });
            refs.push({ id: data.destination, field: "destination" });
            (data.approach_track || []).forEach(id => refs.push({ id, field: "approach_track" }));
            (data.route_lock     || []).forEach(id => refs.push({ id, field: "route_lock" }));
            (data.overrun_lock   || []).forEach(id => refs.push({ id, field: "overrun_lock" }));
        }
        (data.signal_track || []).forEach(id => refs.push({ id, field: "signal_track" }));

        refs.forEach(({ id, field }) => {
            if (id && !registeredTracks.has(id)) {
                errors.push(`[${signalName}] ${field}: track '${id}' not in area_track.json`);
            }
        });
    });

    return errors;
}

function detectOpeningLeverConflicts(signalObj) {
    const owner = {};
    const errors = [];
    Object.entries(signalObj).forEach(([name, data]) => {
        if (data.opening_lever !== true) return;
        (data.overrun_lock || []).forEach((track) => {
            if (owner[track]) {
                errors.push(`開通てこの対象区間が重複しています: '${track}' は '${owner[track]}' と '${name}' の両方に指定されています`);
            } else {
                owner[track] = name;
            }
        });
    });
    return errors;
}

async function main() {
    const areaTrack = readAreaTrack();
    const deployDir = noDeploy ? null : process.env.NTRACS_SW_DIR;
    if (areaTrack.isProxy && deployDir) {
        throw new Error("res/area_track.json がないので、ゲームへ配置できません。検査だけなら --no-deploy を付けてください");
    }
    const signalSrc = await fs.promises.readFile("res/signal.toml", "utf8");
    const signalObj = toml.parse(signalSrc);
    const areaTrackObj = areaTrack.data;
    const switchSrc = await fs.promises.readFile("res/switch.lua", "utf8");
    const switchErrors = [
        ...checkInlineTableDuplicateKeys(signalSrc),
        ...checkSwitchReferences(signalObj, switchSrc, areaTrackObj),
    ];
    report("Switch config check", switchErrors);
    report("Cross-reference check", checkCrossReferences(signalObj, areaTrackObj));
    const continuityErrors = checkRouteTrackContinuity(signalObj, areaTrackObj);
    if (continuityErrors.length > 0) {
        problems.push({ label: "Route track continuity check", errors: continuityErrors });
    }
    report("Opening lever check", detectOpeningLeverConflicts(signalObj));

    // 生成を省くときも調べる。誤りがあっても生成物は残るので、次のビルドで黙って通らないようにする
    let cycleErrors = [];
    try {
        detectControlsCycle(buildControlsMap(signalObj));
    } catch (e) {
        cycleErrors = [e.message];
    }
    report("Controls cycle check", cycleErrors);
    report("CTC layout check", checkCtcLayout(await fs.promises.readFile("res/ctc_layout.json", "utf8")));

    await Promise.all([
        writeAreaTrackIfStale(areaTrack),
        generateIfStale("res/signal.lua", "res/signal.toml", "utf8", (val) => generateSignal(toml.parse(val))),
        generateIfStale("res/ctc_layout.lua", "res/ctc_layout.json", "utf8", (val) => generateCtcLayout(val, { ignoreStale: true }))
    ]);

    checkArcConfig();

    const lua = findLua();
    if (lua) {
        checkLuaSyntax("res/area_track.lua", lua);
        checkLuaSyntax("res/signal.lua", lua);
        console.log("Lua syntax check: OK");
    } else {
        console.warn("Lua 5.3 not found — Lua syntax check skipped");
    }

    generateBuildInfo();
    console.log(execSync(`pnpm exec storm-lua-minify ${MINIFY_FLAGS.join(" ")} script.lua`).toString());
    warnIfScriptTooLong("script.min.lua");
    await fs.promises.mkdir("dist", { recursive: true });

    // 代理で作ったものを、ゲーム用と取り違えないように、別の名前で置く
    const outputName = areaTrack.isProxy ? "script.proxy" : "script";
    const copyTasks = [
        fs.promises.copyFile("script.lua.map", `dist/${outputName}.lua.map`),
        fs.promises.copyFile("script.min.lua", `dist/${outputName}.min.lua`)
    ];
    if (noDeploy) {
        console.log("Deployment skipped (--no-deploy)");
    } else if (!deployDir) {
        console.log("Deployment skipped (NTRACS_SW_DIR is unset or empty)");
    } else {
        copyTasks.push(fs.promises.copyFile("script.min.lua", path.join(deployDir, "script.lua")));
    }
    await Promise.all(copyTasks);

    await Promise.all([
        fs.promises.rm("script.lua.map"),
        fs.promises.rm("script.min.lua")
    ]);

    console.log("Copied! " + (new Date().toLocaleTimeString()));
}

function isStale(dstPath, srcPath) {
    return !fs.existsSync(dstPath) || fs.statSync(srcPath).mtime > fs.statSync(dstPath).mtime;
}

// 本物と代理のどちらから作ったかが変わったときは、日時が新しくても作り直す
async function writeAreaTrackIfStale({ path: srcPath, data }) {
    const dstPath = "res/area_track.lua";
    const mark = `-- source: ${srcPath}\n`;
    if (!isStale(dstPath, srcPath) && (await fs.promises.readFile(dstPath, "utf8")).startsWith(mark)) return;
    await fs.promises.writeFile(dstPath, mark + generateAreaTrack(data));
}

async function generateIfStale(dstPath, srcPath, readOption, thenBuild) {
    if (isStale(dstPath, srcPath)) {
        const val = await fs.promises.readFile(srcPath, readOption);
        const out = await thenBuild(val);
        await fs.promises.writeFile(dstPath, out);
    }
}

main().then(printProblems, (err) => {
    // 続けられない失敗でも、それまでに見つけた誤りは並べる
    printProblems();
    console.error(err);
    process.exit(1);
});
