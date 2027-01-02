// 適合検査(spec.yml)で、変えたファイルに応じて走らせる検査を選ぶ。上から順に見て、最初に当たった行を使う。
// どの行にも当たらない新しいファイルがあれば、全部を走らせる。
// 使い方: node tests/spec/select.js [--all] [ファイル名...]
//   ファイル名を省くと、HEAD^1(PR のマージ先)から HEAD までに変わったファイルを調べる。--all は全部を走らせる。
const { execFileSync } = require("child_process");
const fs = require("fs");

// Core を開発している間は、宗弥急行の配線と現示だけの変更でも、本番の配線で要求を調べる。
// Core の完成後に false にする(時期は Nona が決める)。Core や検査を変えたときの検査は、false にしても残る
const CORE_IN_DEVELOPMENT = true;

// S: test:spec、M: 要求の照合(小さな配線)、R: 要求の照合(本番の配線)、W: 配線と現示。開発の間だけ R になる
const RULES = [
    [/\.md$/, ""],
    [/^(LICENSE|\.gitignore|\.gitattributes|template\.env)$/, ""],

    // 鎖錠の仕組みと、本番の配線の検査が動かすつなぎ部分
    [/^src\/n_tracs_core\//, "SMR"],
    [/^src\/n_tracs_soyabridge\/(soya_bridge|switch_bridge|track_bridge)\.lua$/, "MR"],
    // ARC、車軸の検知、車両表示、CTC、utils。要求の照合の結果には表れない
    [/^src\/n_tracs_arc\//, ""],
    [/^src\/n_tracs_soyabridge\/(area|axle|vehicle_info|send_rule|game_ctc|web_ctc|command)\.lua$/, ""],
    [/^src\/utils\//, ""],

    // 宗弥急行の配線と現示
    [/^res\/(signal\.toml|switch\.lua|signal_alias\.lua|utils\.lua)$/, "W"],
    [/^res\/(arc\.lua|arc_value\.lua|crossing\.lua|maplabel\.lua|ctc_layout\.json|diagram\.toml|soya-express\.project\.toml)$/, ""],
    [/^res\/proxy\//, ""],
    // CI で動かさないもの
    [/^docs\/implementation\/verification-sample\//, ""],
    [/^\.vscode\//, ""],

    // 要求、写し、照合の道具
    [/^docs\/requirements\/CoreRequirements\.tla$/, "MR"],
    [/^docs\/implementation\/CoreModel\.tla$/, "S"],
    [/^docs\/requirements\/CoreLogic/, ""],
    [/^tests\/spec\/(run\.js|record_core\.lua|CoreLuaCheck\.(tla|cfg))$/, "S"],
    [/^tests\/spec\/layouts\.lua$/, "SM"],
    [/^tests\/spec\/(run_requirements\.js|record_requirements\.lua|RequirementsLuaCheck\.(tla|cfg))$/, "MR"],
    [/^tests\/spec\//, "SMR"], // このファイルと、照合の道具の新しいファイル

    // 本番の配線の検査が、signal.toml の変換に使う
    [/^build\/generate_signal\.js$/, "R"],

    // 軽い検査(test.yml)だけが見るもの
    [/^(build|tools|sw)\//, ""],
    [/^tests\//, ""],
    [/^(index|diagram|minify_flags)\.js$/, ""],
    [/^(script\.lua|package\.json|package-lock\.json)$/, ""],
    [/^\.github\/workflows\/test\.yml$/, ""],

    // 依存パッケージの版と、この検査の設定
    [/^(pnpm-lock\.yaml|\.github\/workflows\/spec\.yml)$/, "SMR"],
];

const SMALL = [{ name: "小さな配線", args: "--layouts" }];
const REAL = [1, 2, 3, 4].map((i) => ({ name: `本番の配線 ${i}/4`, args: `--quick --shard=${i}/4` }));

function select(files, coreInDevelopment = CORE_IN_DEVELOPMENT) {
    const checks = new Set();
    for (const file of files) {
        const rule = RULES.find(([pattern]) => pattern.test(file));
        for (const c of rule ? rule[1] : "SMR") {
            if (c !== "W") checks.add(c);
            else if (coreInDevelopment) checks.add("R");
        }
    }
    return {
        spec: checks.has("S"),
        requirements: [...(checks.has("M") ? SMALL : []), ...(checks.has("R") ? REAL : [])],
    };
}

function changedFiles() {
    // 名前を変えたファイルは、前の名前も調べる
    return execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", "HEAD^1", "HEAD"], { encoding: "utf8" })
        .split("\0").filter(Boolean);
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const all = args.includes("--all");
    const files = all ? [] : args.length > 0 ? args : changedFiles();
    // --all は、当たる行がない名前を1つ渡すのと同じ
    const result = select(all ? ["*"] : files);
    const lines = `spec=${result.spec}\nrequirements=${JSON.stringify(result.requirements)}\n`;
    console.log(files.join("\n"));
    console.log(lines);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, lines);
}

module.exports = { select };
