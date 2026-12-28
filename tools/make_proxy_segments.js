// セグメントDBの代理(res/proxy/soya-express.segments.json)と、それから書き出す area_track.json の代理を作る。
// 使い方: node tools/make_proxy_segments.js [--verbose] [<storm-n-tracs-editor-line の export_ntracs>]
// export_ntracs を渡さないときは、セグメントDBだけを作る。
//
// 本物のセグメントDBは、ゲームデータの写しなので、リポジトリに入れない。このスクリプトも読まない。
// 材料は、公開しているものだけである。
//   res/soya-express.project.toml : セグメントの ID(両端の点の名前を含む)と、軌道回路の端のキロ程
//   tests/heavy/track_lengths.lua : 軌道回路の長さ(キロ程で書かれていないセグメントの長さを決めるため)
// 点の配置は、線路図のように起点から右へ並べた架空のもので、実際の地形とは関係がない。
// セグメントの長さは、両端のキロ程の差に合わせる。直線で足りない分は、細かい折れ線で延ばす。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const toml = require("toml");
const { projectHash, PROXY, PROJECT } = require("../build/area_track_source");

process.chdir(path.join(__dirname, ".."));
const project = toml.parse(fs.readFileSync(PROJECT, "utf8"));

// 点の架空の配置。[点, 基準の点, 基準から見た向き, z] を上から順に置く。x は、間のセグメントが直線になるように長さから決まる。
// 基準がない最初の行は、置き始めの点である。ここで直線にならない3つのセグメントは、折れ線で長さを合わせる
const LAYOUT = [
    // 北港。z=0 が下り線、z=20〜50 が上り線
    ["108:train_12", null, 0, 30], ["108:train_6", "108:train_12", -1, 0], ["98:train_18", "108:train_6", -1, 0],
    ["98:train_43", "98:train_18", -1, 15], ["97:train_56b", "98:train_18", -1, -15],
    ["98:train_20", "108:train_12", -1, 30], ["97:train_56", "98:train_20", -1, 30], ["98:train_38", "98:train_20", -1, 50],
    ["108:duplicate_22730", "108:train_6", 1, 0], ["108:duplicate_20810", "108:train_12", 1, 30],
    ["127:duplicate_2969", "108:duplicate_20810", 1, 20], ["127:train_242", "127:duplicate_2969", 1, 20],
    // 127:train_243 から 127:train_50 への線は、上り線と平面交差する(TKM21BT が両方の線にまたがる)
    ["127:train_100", "127:train_242", 1, 66], ["127:train_50", "127:train_100", -1, 46],
    ["127:train_243", "127:train_50", -1, 0], ["127:train_241", "127:train_243", -1, 0],
    ["127:train_52", "127:train_50", 1, 46], ["127:train_101", "127:train_100", 1, 66],
    ["135:train_237", "127:train_243", 1, 0], ["135:duplicate_6571", "127:train_242", 1, 20],
    ["134:train_12", "135:duplicate_6571", 1, 25], ["144:train_3", "134:train_12", 0, 25],
    ["153:train_83", "144:train_3", 1, 25], ["153:train_88", "153:train_83", 1, 25], ["153:train_95", "153:train_88", 1, 25],
    ["153:train_98", "153:train_95", 1, 0], ["134:train_17", "153:train_98", 1, 0], ["134:train_73", "134:train_17", 1, 25],
    ["124:train_355", "134:train_73", 1, 25], ["124:train_358", "124:train_355", 1, 10], ["124:train_357", "124:train_355", 1, 40],
    // 車庫。起点の側へ広がる
    ["153:train_133", "153:train_83", -1, 50], ["153:train_187", "153:train_133", -1, 85], ["153:train_142", "153:train_187", -1, 85],
    ["153:train_196", "153:train_187", -1, 115], ["153:train_204", "153:train_196", -1, 115], ["153:train_205", "153:train_196", -1, 145],
    ["153:train_213", "153:train_205", -1, 145], ["153:train_207", "153:train_205", -1, 175], ["153:train_222", "153:train_207", -1, 175],
    ["153:train_214", "153:train_207", -1, 205], ["153:train_237", "153:train_214", -1, 205], ["153:train_230", "153:train_214", -1, 240],
];
// 134:train_12 と 144:train_3 は、線路がつながっていない継ぎ目。1つの Area になるように、わずかに重ねる
const OVERLAP = 0.5;
// 点の名前が同じでも、キロ程が合わない(-1898 と -101)ので、別の点として置くもの: [元の名前, 新しい名前]
const SEPARATE = { "98:train_18--97:train_56": ["97:train_56", "97:train_56b"] };
// キロ程が書かれていないか、片側しか書かれていないセグメント: [L(up 側)の点, 長さ]。
// 車庫の中は、AREA_129 の長さ(838.5 m)に合わせて決めた架空の長さである
const LENGTHS = {
    "134:train_17--153:train_98": ["153:train_98", 2743.6],
    "134:train_73--153:train_95": ["153:train_95", 2891],
    "124:train_355--134:train_73": ["134:train_73", 133.8],
    "124:train_355--124:train_358": ["124:train_355", 230],
    "124:train_355--124:train_357": ["124:train_355", 230],
    "153:train_133--153:train_187": ["153:train_187", 200],
    "153:train_142--153:train_187": ["153:train_142", 145],
    "153:train_187--153:train_196": ["153:train_196", 150],
    "153:train_196--153:train_204": ["153:train_204", 140],
    "153:train_196--153:train_205": ["153:train_205", 120],
    "153:train_205--153:train_213": ["153:train_213", 145],
    "153:train_205--153:train_207": ["153:train_207", 100],
    "153:train_207--153:train_222": ["153:train_222", 160],
    "153:train_207--153:train_214": ["153:train_214", 100],
    "153:train_214--153:train_237": ["153:train_237", 295.5],
    "153:train_214--153:train_230": ["153:train_230", 160],
};
// 送信の記述が名前で参照するセグメント。ほかの名前は ID から付ける
const NAMES = { "108:train_6--98:train_18": "北港21_22A" };

const used = new Map(); // セグメントの ID → 書かれているキロ程
for (const track of project.tracks) for (const sub of track.sub_tracks) for (const { segment_id, start, end } of sub.sections) {
    if (!used.has(segment_id)) used.set(segment_id, []);
    for (const text of [start, end]) if (!text.includes("#")) used.get(segment_id).push([Number(text), text]);
}

/** 2点の間を細かく分け、1つおきに横へずらして、全長を length にする */
function stretch(from, to, length) {
    const dx = to[0] - from[0], dz = to[1] - from[1], d = Math.hypot(dx, dz);
    if (d > length + 1e-6) throw new Error(`直線で ${d.toFixed(2)} m あり、長さ ${length} m に収まらない`);
    if (length - d < 1e-6) return { points: [from, to], swing: 0 };
    const parts = 2 * Math.round(d / 30);
    const swing = Math.sqrt(length ** 2 - d ** 2) / parts;
    const points = [];
    for (let i = 0; i <= parts; i++) {
        const t = i / parts, a = i % 2 ? swing / d : 0;
        points.push([from[0] + dx * t - dz * a, from[1] + dz * t + dx * a]);
    }
    return { points, swing };
}

const raw_nodes = [], raw_edges = [], segments = [], ids = new Map();
const addNode = ([x, z], key) => {
    if (key && ids.has(key)) return ids.get(key);
    const id = `proxy:${key || raw_nodes.length + 1}`;
    raw_nodes.push({ id, point: { x, y: 0, z } });
    if (key) ids.set(key, id);
    return id;
};
const lines = [...used].map(([id, written]) => {
    let [, p, q] = /^segment:tile-(.+)--tile-(.+):[0-9a-f]+$/.exec(id);
    const key = `${p}--${q}`;
    if (SEPARATE[key]) {
        const [from, to] = SEPARATE[key];
        if (p === from) p = to; else q = to;
    }
    const values = [...written].sort((a, b) => a[0] - b[0]);
    if (LENGTHS[key]) {
        const [up, length] = LENGTHS[key];
        // up 側の端のキロ程だけが書かれている
        return { id, key, p, q, up, length, mileage: values.length ? [values[0][1], String(values[0][0] + length)] : null };
    }
    // up 側はキロ程が小さいほう。どちらの点がそうかは、配置したあとの x で決まる
    return { id, key, p, q, length: values[values.length - 1][0] - values[0][0], mileage: [values[0][1], values[values.length - 1][1]] };
});

const NODES = {};
for (const [name, base, toward, z] of LAYOUT) {
    if (!base) { NODES[name] = [260, z]; continue; }
    const [x0, z0] = NODES[base];
    if (toward === 0) { NODES[name] = [x0 - OVERLAP, z]; continue; }
    const { length } = lines.find((l) => (l.p === name && l.q === base) || (l.p === base && l.q === name));
    NODES[name] = [x0 + toward * Math.sqrt(length ** 2 - (z - z0) ** 2), z];
}

for (const { id, key, p, q, up = NODES[p][0] < NODES[q][0] ? p : q, length, mileage } of lines) {
    const upAtStart = up === p;
    let points, swing;
    try { ({ points, swing } = stretch(NODES[p], NODES[q], length)); } catch (e) { throw new Error(`${key}: ${e.message}`); }
    if (process.argv.includes("--verbose")) console.log(key.padEnd(48), length.toFixed(2).padStart(9), `横ずれ ${swing.toFixed(2)}`);
    const nodes = points.map((at, i) => addNode(at, i === 0 ? p : i === points.length - 1 ? q : null));
    segments.push({
        id, name: NAMES[key] || `代理 ${key}`,
        edges: nodes.slice(1).map((to, i) => {
            const edge = `proxy-edge:${raw_edges.length + 1}`;
            raw_edges.push({ id: edge, start_node_id: nodes[i], end_node_id: to });
            return { edge_id: edge, direction: "forward" };
        }),
        mileage: mileage && (upAtStart ? { start: mileage[0], end: mileage[1] } : { start: mileage[1], end: mileage[0] }),
        up_end: upAtStart ? "start" : "end",
    });
}
fs.mkdirSync("res/proxy", { recursive: true });
const SEGMENTS = "res/proxy/soya-express.segments.json";
fs.writeFileSync(SEGMENTS, JSON.stringify({ schema: "storm-n-tracs-editor-line/segment-db/v1", raw_nodes, raw_edges, segments }) + "\n");
console.log(`セグメント ${segments.length}、点 ${raw_nodes.length} を書き出した`);

const exporter = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (exporter) {
    // export_ntracs は、プロジェクトの隣にあるセグメントDBを読む。本物と混ざらないように、一時フォルダーで動かす
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ntracs-proxy-"));
    try {
        fs.copyFileSync(PROJECT, path.join(dir, path.basename(PROJECT)));
        fs.copyFileSync(SEGMENTS, path.join(dir, path.basename(SEGMENTS)));
        execFileSync(exporter, [path.join(dir, path.basename(PROJECT)), path.join(dir, "area_track.json")], { stdio: "inherit" });
        const exported = JSON.parse(fs.readFileSync(path.join(dir, "area_track.json"), "utf8"));
        fs.writeFileSync(PROXY, JSON.stringify({ proxy_of: projectHash(), ...exported }, null, 1) + "\n");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
