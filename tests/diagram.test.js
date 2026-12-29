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
