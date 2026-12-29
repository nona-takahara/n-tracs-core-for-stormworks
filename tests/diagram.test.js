// 図面(pnpm diagram)のテスト。架空の小さな配線と、本番の signal.toml で確かめる。
// 実行: pnpm test:diagram
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const toml = require("toml");
const { buildTopology, readHeadings, maxAspect } = require("../build/diagram/topology");
const { assignColumns, assignLanes } = require("../build/diagram/layout");
const { measureTracks, comparator } = require("../build/diagram/geometry");
const { generateDiagram } = require("../build/diagram/render");
const { buildTrackAdjacency } = require("../build/check_route_continuity");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const route = (direction, start, route_lock, destination, switches = [], callback = "f(2)") => ({
    direction, start, route_lock, destination, update_callback: callback,
    switches: Object.entries(switches).map(([sw, t]) => ({ sw, t })),
});
const lanes = (signals, options) => {
    const topology = buildTopology(signals);
    const span = assignColumns(topology.nodes, () => 100);
    return assignLanes(topology, span, signals, (d) => (d.auto ? d.signal_track : [d.start, ...d.route_lock, d.destination]), options).laneOf;
};

test("分岐の定位と反位を、進路の転てつ器から決める", () => {
    const { nodes, warnings } = buildTopology({
        R1: route("right", "A", ["P"], "B", { S1: "normal" }),
        R2: route("right", "A", ["P"], "C", { S1: "reverse" }),
    });
    assert.deepEqual(nodes.get("P").turnouts.right, [{ sw: "S1", normal: { leaf: "B" }, reverse: { leaf: "C" } }]);
    assert.deepEqual(warnings, []);
});

test("分かれ方を決める転てつ器がなければ、推測せずに知らせる", () => {
    const signals = { R1: route("right", "A", ["P"], "B"), R2: route("right", "A", ["P"], "C") };
    assert.match(buildTopology(signals).warnings.join(), /P の右側で B・C に分かれます/);
    assert.match(generateDiagram("", signals).svg, /転てつ器不明/);
});

test("通り抜ける進路を共有しない線は、分岐ではなく交差とみなす", () => {
    const { nodes, warnings } = buildTopology({
        R1: route("right", "A", ["X"], "B"),
        R2: route("right", "C", ["X"], "D"),
    });
    assert.equal(nodes.get("X").groups.length, 2);
    assert.deepEqual(warnings, []);
});

test("次の信号機への参照で、進路の外ともつなぐ", () => {
    const { edges } = buildTopology({
        L1: route("left", "C", [], "B", {}, 'u.next("AUTO")'),
        AUTO: { auto: true, direction: "left", signal_track: ["A"], update_callback: "f(2)" },
    });
    assert.deepEqual(edges.map((e) => [e.left, e.right]), [["B", "C"], ["A", "B"]]);
});

test("輪になった並びは、名前を示して止める", () => {
    const { nodes } = buildTopology({ R1: route("right", "A", ["B"], "C"), R2: route("right", "C", [], "A") });
    assert.throws(() => assignColumns(nodes, () => 100), /輪になって/);
});

test("上下は設定で選べ、食い違う指定は止める", () => {
    const signals = {
        R1: route("right", "A", ["P"], "B", { S1: "normal" }),
        R2: route("right", "A", ["P"], "C", { S1: "reverse" }),
    };
    const up = lanes(signals, { above: [["C", "B"]] });
    assert.ok(up("C") < up("B"));
    const down = lanes(signals, { above: [["B", "C"]] });
    assert.ok(down("B") < down("C"));
    assert.throws(() => lanes(signals, { above: [["B", "C"], ["C", "B"]] }), /食い違って/);
});

test("手動補正は、指定した所だけを動かす", () => {
    const signals = {
        R1: route("right", "A", ["P"], "B", { S1: "normal" }),
        R2: route("right", "A", ["P"], "C", { S1: "reverse" }),
    };
    const place = (adjust) => {
        const { svg } = generateDiagram("", signals, { adjust });
        return Object.fromEntries([...svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)"[^>]*>([^<]+)</g)].map((m) => [m[3], [Number(m[1]), Number(m[2])]]));
    };
    const moved = (adjust) => {
        const [before, after] = [place([]), place(adjust)];
        return Object.fromEntries(Object.keys(before).map((k) => [k, after[k].map((v, i) => v - before[k][i])]).filter(([, d]) => d.some((v) => v !== 0)));
    };
    assert.deepEqual(moved([{ signal: "R1", dx: -10, dy: 5 }]), { R1: [-10, 5] });
    assert.deepEqual(moved([{ track_label: "B", dy: -7 }]), { B: [0, -7] });
    assert.deepEqual(moved([{ switch_label: "S1", on: "P", dx: 4 }]), { S1: [4, 0] });
    assert.deepEqual(moved([{ switch_label: "S1", on: "A", dx: 4 }]), {});
    assert.deepEqual(moved([{ line: "C", dy: 12 }]), { C: [0, 12] });
    assert.equal(moved([{ track: "A", width: 300 }]).B[0], 200);
});

test("手動補正の誤りは止め、なくなった名前は知らせて飛ばす", () => {
    const signals = { R1: route("right", "A", [], "B") };
    const run = (options) => generateDiagram("", signals, options);
    assert.match(run({ adjust: [{ signal: "OLD", dx: 1 }], above: [["A", "OLD"]] }).warnings.join(), /OLD.*使いません.*OLD.*使いません/);
    assert.throws(() => run({ adjust: [{ signal: "R1", width: 3 }] }), /width は書けません/);
    assert.throws(() => run({ adjust: [{ signal: "R1", dx: "3" }] }), /数で書いて/);
    assert.throws(() => run({ adjust: [{ dx: 3 }] }), /どれか1つ/);
});

test("セグメントDBから、長さ・キロ程・上下を求める", () => {
    // x が右、z が上の向き。P の x=100 から、B はまっすぐ、C は下へ分かれる
    const point = (id, x, z) => ({ id, point: { x, z } });
    const db = {
        raw_nodes: [point("a", 0, 0), point("p", 100, 0), point("b", 200, 0), point("c", 200, -20)],
        raw_edges: [["a", "p"], ["b", "p"], ["p", "c"]].map(([s, e]) => ({ id: s + e, start_node_id: s, end_node_id: e })),
        segments: [
            { id: "main", name: "本線", up_end: "start", mileage: { start: "1k000", end: "+" }, edges: [{ edge_id: "ap", direction: "forward" }, { edge_id: "bp", direction: "reverse" }] },
            { id: "side", name: "側線", up_end: "start", mileage: { start: "1100", end: "+" }, edges: [{ edge_id: "pc", direction: "forward" }] },
        ],
    };
    const track = (id, ...sections) => ({ id, sub_tracks: [{ sections: sections.map(([segment_id, start, end]) => ({ segment_id, start, end })) }] });
    const tracks = measureTracks(db, { tracks: [
        track("A", ["main", "1000", "1050"]),
        track("P", ["main", "50#L", "1120"], ["side", "0#L", "10#L"]),
        track("B", ["main", "1120", "0#R"]),
        track("C", ["side", "10#L", "0#R"]),
    ] });
    assert.ok(Math.abs(tracks.get("P").length - 70) < 1e-6);
    assert.equal(tracks.get("B").sections[0].to, 1200);
    const signals = {
        R1: route("right", "A", ["P"], "B", { S1: "normal" }),
        R2: route("right", "A", ["P"], "C", { S1: "reverse" }),
    };
    const laneOf = lanes(signals, { compare: comparator(tracks, buildTopology(signals).nodes) });
    assert.ok(laneOf("B") < laneOf("C"));
    assert.match(generateDiagram("", signals, { tracks }).html, /公開の場に出さないで/);
});

test("セグメントDBがあれば、転てつ器・交差・境目を実際の順に並べる", () => {
    // 上の線(z=0)の x=100 から分かれた線が、下の線(z=-5)を x=150 で横切る
    const point = (id, x, z) => ({ id, point: { x, z } });
    const line = (id, s, e) => ({ id, name: id, up_end: "start", mileage: { start: "0", end: "+" }, edges: [{ edge_id: `${s}${e}`, direction: "forward" }] });
    const db = {
        raw_nodes: [point("a", 0, 0), point("s", 100, 0), point("b", 300, 0), point("c", 0, -5), point("e", 300, -5), point("d", 300, -20)],
        raw_edges: ["as", "sb", "ce", "sd"].map((id) => ({ id, start_node_id: id[0], end_node_id: id[1] })),
        segments: [line("左", "a", "s"), line("右", "s", "b"), line("下", "c", "e"), line("渡り", "s", "d")],
    };
    const track = (id, ...sections) => ({ id, sub_tracks: [{ sections: sections.map(([segment_id, start, end]) => ({ segment_id, start, end })) }] });
    const tracks = measureTracks(db, { tracks: [
        track("A", ["左", "0#L", "80"]),
        track("P", ["左", "80", "0#R"], ["右", "0#L", "100"], ["渡り", "0#L", "30"]),
        track("B", ["右", "100", "0#R"]),
        track("X", ["渡り", "30", "90"], ["下", "100", "220"]),
        track("C", ["下", "0#L", "100"]),
        track("E", ["下", "220", "0#R"]),
        track("D", ["渡り", "90", "0#R"]),
    ] });
    const signals = {
        R1: route("right", "A", ["P"], "B", { S1: "normal" }),
        R2: route("right", "A", ["P", "X"], "D", { S1: "reverse" }),
        R3: route("right", "C", ["X"], "E"),
    };
    const { check, warnings, svg } = generateDiagram("", signals, { tracks });
    assert.deepEqual(warnings, []);
    const at = Object.fromEntries(check.map((e) => [e.name, e]));
    const names = ["P の S1", "P と X の境目", "X の交差", "X と D の境目", "P と B の境目", "X と E の境目"];
    for (let i = 1; i < names.length; i++) assert.ok(at[names[i - 1]].x < at[names[i]].x, `${names[i - 1]} が ${names[i]} より左にありません`);
    assert.equal(at["C と X の境目"].x, at["P の S1"].x, "同じ位置の点がそろっていません");
    assert.ok(Math.abs(at["X の交差"].s - 150) < 0.1);

    // 手動補正は、線形に合わせた配置の上でも同じように働く
    const moved = generateDiagram("", signals, { tracks, adjust: [{ signal: "R3", dx: -10 }] }).svg;
    const xOf = (body) => Number(body.match(/<text x="([-\d.]+)"[^>]*>R3</)[1]);
    assert.equal(xOf(moved) - xOf(svg), -10);
});

test("プロジェクトに一部の軌道回路しかなくても、図を作る", () => {
    const signals = { R1: route("right", "A", ["P"], "B", { S1: "normal" }), R2: route("right", "A", ["P"], "C", { S1: "reverse" }) };
    const section = { segment: "s", length: 10, from: 0, to: 10, points: [{ x: 0, z: 0 }, { x: 10, z: 0 }] };
    const { svg, warnings } = generateDiagram("", signals, { tracks: new Map([["A", { length: 10, branched: false, sections: [section] }]]) });
    assert.match(warnings.join(), /P はプロジェクトにない/);
    assert.ok(!/NaN|undefined|null/.test(svg));
});

test("折り返しは駅の途中を避け、端で切れる名前を描かない", () => {
    const auto = (n, next) => ({ auto: true, direction: "right", signal_track: [`T${n}`], update_callback: `u.next("${next}")` });
    const signals = {};
    for (let i = 1; i <= 5; i++) signals[`A${i}`] = auto(i, i < 5 ? `A${i + 1}` : "R1");
    signals.R1 = route("right", "T5", ["P"], "B", { S1: "normal" }, 'u.next("R3")');
    signals.R2 = route("right", "T5", ["P"], "C", { S1: "reverse" });
    signals.R3 = route("right", "B", [], "T6", {}, 'u.next("A7")');
    for (let i = 7; i <= 12; i++) signals[`A${i}`] = auto(i, `A${i + 1}`);
    const source = `### 甲乙間 ###\n${[1, 2, 3, 4, 5].map((i) => `[A${i}]`).join("\n")}\n### 乙駅 ###\n[R1]\n[R2]\n[R3]\n### 乙丙間 ###\n[A7]`;
    const { svg } = generateDiagram(source, signals, { maxWidth: 700 });
    const bands = svg.split("<svg ").slice(2);
    assert.ok(bands.length > 1);
    const has = (band, name) => band.includes(`>${name}</text>`);
    assert.ok(bands.some((b) => ["R1", "R2", "R3", "S1", "P", "C"].every((n) => has(b, n))), "駅が1つの段に収まっていません");
    for (const name of [...Object.keys(signals), "P", "B", "C"]) assert.ok(bands.some((b) => has(b, name)), `${name} がどの段にもありません`);
    for (const b of bands) {
        const count = (re) => (b.match(re) || []).length;
        assert.equal(count(/class="signal"/g), count(/class="head/g), "記号と名前の片方だけが描かれています");
    }
});

test("見出しと、現示の上限を読む", () => {
    assert.deepEqual([...readHeadings("### 甲駅 ###\n[S1]\n[S2]\n### 乙駅\n[S3]")], [["S1", "甲駅"], ["S2", "甲駅"], ["S3", "乙駅"]]);
    assert.equal(maxAspect({ update_callback: "u.fixed(1)" }), 1);
    assert.equal(maxAspect({ update_callback: "function() if x then return 1 else return 0 end end" }), 1);
    assert.equal(maxAspect({ update_callback: "function() return x end" }), null);
});

test("本番の signal.toml から求めたつながりが、area_track のつながりと合う", () => {
    const source = read("res/signal.toml");
    const signals = toml.parse(source);
    const { edges, warnings } = buildTopology(signals);
    const adjacency = buildTrackAdjacency(JSON.parse(read("res/proxy/area_track.json")));
    const apart = edges.filter((e) => !adjacency.get(e.left)?.has(e.right)).map((e) => `${e.left} - ${e.right}`);
    assert.deepEqual(apart, []);
    assert.ok(!warnings.some((w) => w.includes("決められません")), warnings.join("\n"));
    const { svg } = generateDiagram(source, signals);
    for (const name of Object.keys(signals)) assert.ok(svg.includes(`>${name}</text>`), `${name} が図にありません`);
    assert.ok(!svg.includes("NaN"));
});
