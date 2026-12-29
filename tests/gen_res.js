// テスト実行前に res/area_track.lua と res/signal.lua を、実際の運用データ
// (res/area_track.json, res/signal.toml) から生成します。
// res/area_track.json がないときは、座標が架空の代理(res/proxy/area_track.json)を使います。
//
// pnpm build (index.js) と同じジェネレータ (build/generate_area_track.js,
// build/generate_signal.js) を使うため、生成される内容は本番ビルドと同一です。
// storm-lua-minify によるスクリプト圧縮や dist/ への配置、NTRACS_SW_DIR への
// コピーは行いません。テストの実行だけが目的のためです。
//
// 使い方: node tests/gen_res.js  (このあと Lua 側で require("res.area_track") /
// require("res.signal") が本番構成をロードできるようになります)
const fs = require("fs");
const path = require("path");
const toml = require("toml");
const generateAreaTrack = require("../build/generate_area_track");
const { readAreaTrack } = require("../build/area_track_source");
const { generateCtcLayout } = require("../build/generate_ctc_layout");
const { generateSignal, buildControlsMap, detectControlsCycle } = require("../build/generate_signal");

process.chdir(path.join(__dirname, ".."));

async function main() {
    const areaTrack = readAreaTrack();
    const signalSrc = await fs.promises.readFile("res/signal.toml", "utf8");
    const mark = `-- source: ${areaTrack.path}\n`;

    const signalObj = toml.parse(signalSrc);
    detectControlsCycle(buildControlsMap(signalObj));

    await Promise.all([
        fs.promises.writeFile("res/area_track.lua", mark + generateAreaTrack(areaTrack.data)),
        // tests/repro_send_rule.lua が比較に使う、callback を元の Lua のまま書き出したもの
        fs.promises.writeFile("res/area_track_plain.lua", mark + generateAreaTrack(areaTrack.data, { plain: true })),
        fs.promises.writeFile("res/signal.lua", generateSignal(signalObj)),
        fs.promises.writeFile("res/ctc_layout.lua", generateCtcLayout(fs.readFileSync("res/ctc_channel_layout.csv", "utf8"))),
    ]);

    console.log("Generated res/area_track.lua, res/signal.lua and res/ctc_layout.lua from " + areaTrack.path + ", res/signal.toml and res/ctc_channel_layout.csv.");
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
