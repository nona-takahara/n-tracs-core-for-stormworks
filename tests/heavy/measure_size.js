// minify 後のスクリプトの字数を、元のファイルごとに数える。合否は出さない道具。
// 実行(リポジトリルートから、pnpm build のあとで):
//   node tests/heavy/measure_size.js [<minify後の.lua> (.map は同じ場所の <名前>.lua.map)]
const fs = require("fs");
const path = require("path");
// source-map は storm-lua-minify の依存を借りる
const { SourceMapConsumer } = require(require.resolve("source-map", {
    paths: [fs.realpathSync(path.join(__dirname, "../../node_modules/storm-lua-minify"))],
}));

const script = process.argv[2]
    || (fs.existsSync("dist/script.min.lua") ? "dist/script.min.lua" : "dist/script.proxy.min.lua");
const mapPath = [script.replace(/(\.min)?\.lua$/, ".lua.map")].find((p) => fs.existsSync(p));

(async () => {
    const lines = fs.readFileSync(script, "utf8").split("\n");
    const consumer = await new SourceMapConsumer(JSON.parse(fs.readFileSync(mapPath, "utf8")));
    const mappings = new Map(); // 生成した行 -> [{column, source}]
    consumer.eachMapping((m) => {
        if (!mappings.has(m.generatedLine)) mappings.set(m.generatedLine, []);
        mappings.get(m.generatedLine).push({ column: m.generatedColumn, source: m.source });
    });
    const size = new Map();
    const add = (source, n) => size.set(source, (size.get(source) || 0) + n);
    let current = "(require の仕組み)";
    lines.forEach((line, i) => {
        const list = (mappings.get(i + 1) || []).sort((a, b) => a.column - b.column);
        let from = 0;
        for (const m of list) {
            add(current, m.column - from);
            from = m.column;
            current = m.source || current;
        }
        add(current, [...line].length - from + (i < lines.length - 1 ? 1 : 0));
    });
    const total = [...size.values()].reduce((a, b) => a + b, 0);
    for (const [source, n] of [...size].sort((a, b) => b[1] - a[1])) {
        console.log(`${String(n).padStart(6)}  ${(n / total * 100).toFixed(1).padStart(5)}%  ${source}`);
    }
    console.log(`${String(total).padStart(6)}  合計`);
})();
