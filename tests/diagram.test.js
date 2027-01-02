// 図面(pnpm diagram)のテスト。架空の小さな配線と、本番の signal.toml で確かめる。
// 実行: pnpm test:diagram
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const toml = require("toml");
const { buildTopology, readHeadings } = require("../build/diagram/topology");
const { assignColumns, assignLanes } = require("../build/diagram/layout");
const { measureTracks, comparator } = require("../build/diagram/geometry");
const render = require("../build/diagram/render");
const { readLuaFacts, readSwitches } = require("../build/diagram/lua_facts");
const { kindOf } = require("../build/diagram/signals");
const { formatKilometer } = require("../build/diagram/mileage");
const { railEndFinder } = require("../build/diagram/rail_ends");
const { buildTrackAdjacency } = require("../build/check_route_continuity");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
/** 図に書かれた文字。軌道回路の名前のかっこは外す */
const names = (svg) => new Set([...svg.matchAll(/<text [^>]*>([^<]+)</g)].map((m) => m[1].replace(/^\((.*)\)$/, "$1")));
/** 図が何枚あっても、まとめて1つの文字列として調べる */
const generateDiagram = (source, signals, { above, adjust, ...rest } = {}) => {
    const result = render.generateDiagram(source, signals, { config: { above, adjust }, ...rest });
    return { ...result, svg: result.figures.map((f) => f.svg).join("\n"), check: result.figures.flatMap((f) => f.check || []) };
};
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
        return Object.fromEntries([...svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)"[^>]*>([^<]+)</g)].map((m) => [m[3].replace(/^\((.*)\)$/, "$1"), [Number(m[1]), Number(m[2])]]));
    };
    const moved = (adjust) => {
        const [before, after] = [place([]), place(adjust)];
        return Object.fromEntries(Object.keys(before).map((k) => [k, after[k].map((v, i) => v - before[k][i])]).filter(([, d]) => d.some((v) => v !== 0)));
    };
    // 同じ柱の信号機は、一緒に動く
    assert.deepEqual(moved([{ signal: "R1", dx: -10, dy: 5 }]), { R1: [-10, 5], R2: [-10, 5] });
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
    const { html, figures } = generateDiagram("", signals, { tracks });
    assert.ok(!html.includes("公開の場に出さない"));
    // 信号機は A と P の境界(1k050)に立つ
    assert.ok(names(figures[0].svg).has("1k050"));
    assert.ok(!names(generateDiagram("", signals, { tracks, kilometers: false }).svg).has("1k050"));
    // 柱の実際の位置は、進行方向を正とした境界からの距離で書く
    const shifted = render.generateDiagram("", signals, { tracks, config: { mast: [{ signal: "R1", distance: -12 }] } }).figures[0].svg;
        assert.ok(names(shifted).has("1k038"));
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
    assert.deepEqual(warnings.filter((w) => !w.includes("高さの順")), []);
    const at = Object.fromEntries(check.map((e) => [e.name, e]));
    const names = ["P の S1", "P と X の境目", "X の交差", "X と D の境目", "P と B の境目", "X と E の境目"];
    for (let i = 1; i < names.length; i++) assert.ok(at[names[i - 1]].x < at[names[i]].x, `${names[i - 1]} が ${names[i]} より左にありません`);
    assert.equal(at["C と X の境目"].x, at["P の S1"].x, "同じ位置の点がそろっていません");
    assert.ok(Math.abs(at["X の交差"].s - 150) < 0.1);
    // 交差の左右にも、車両接触限界標識を1つずつ置く
    const marks = ["左", "右"].map((side) => at[`X の交差の${side}側の標識`]);
    assert.ok(marks.every(Boolean));
    assert.ok(marks[0].x < at["X の交差"].x && at["X の交差"].x < marks[1].x);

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
    const has = (band, name) => names(band).has(name);
    assert.ok(bands.some((b) => ["R1", "R2", "R3", "S1", "P", "C"].every((n) => has(b, n))), "駅が1つの段に収まっていません");
    for (const name of [...Object.keys(signals), "P", "B", "C"]) assert.ok(bands.some((b) => has(b, name)), `${name} がどの段にもありません`);
    for (const b of bands) {
        const shown = Object.keys(signals).filter((name) => has(b, name)).length;
        assert.equal(shown, (b.match(/<circle [^>]*r="8"/g) || []).length, "記号と名前の片方だけが描かれています");
    }
});

test("見出しと、信号機の種別を読む", () => {
    assert.deepEqual([...readHeadings("### 甲駅 ###\n[S1]\n[S2]\n### 乙駅\n[S3]")], [["S1", "甲駅"], ["S2", "甲駅"], ["S3", "乙駅"]]);
    assert.equal(kindOf("S1", {}), "main");
    assert.equal(kindOf("S1", { kind: "shunt" }), "shunt");
    assert.throws(() => kindOf("S1", { kind: "shant" }), /S1.*shant.*使えません/);
});

test("本番の signal.toml から求めたつながりが、area_track のつながりと合う", () => {
    const source = read("res/signal.toml");
    const signals = toml.parse(source);
    const { edges, warnings } = buildTopology(signals);
    const adjacency = buildTrackAdjacency(JSON.parse(read("res/proxy/area_track.json")));
    const apart = edges.filter((e) => !adjacency.get(e.left)?.has(e.right)).map((e) => `${e.left} - ${e.right}`);
    assert.deepEqual(apart, []);
    assert.ok(!warnings.some((w) => w.includes("決められません")), warnings.join("\n"));
});

// 甲駅 K と乙駅 O と丙駅 H の間に、てこのない駅 M と駅間の軌道回路がある
const line3 = () => {
    const auto = (track, next) => ({ auto: true, direction: "right", signal_track: [track], update_callback: `u.next("${next}")` });
    const signals = {
        K1R: route("right", "K1T", ["K21AT"], "K_O2T", { K21: "normal" }, 'u.next("K_O1")'),
        K2R: route("right", "K2T", ["K21BT", "K21AT"], "K_O2T", { K21: "reverse" }, 'u.next("K_O1")'),
        K11R: { ...route("right", "K2T", ["K21BT"], "K3T", { K21: "normal" }, "f(1)"), kind: "shunt" },
        K_O1: auto("K_O1T", "M1R"),
        M1R: auto("M1T", "O1R"),
        O1R: route("right", "M1T", [], "O1T", {}, 'u.next("O2R")'),
        O2R: route("right", "O1T", [], "O_H2T", {}, 'u.next("O_H1")'),
        O_H1: auto("O_H1T", "H1R"),
        H1R: route("right", "O_H1T", [], "H1T"),
    };
    const source = "### 甲駅 ###\n[K1R]\n[K2R]\n[K11R]\n### 甲乙間 ###\n[K_O1]\n### 丁駅 ###\n[M1R]\n### 乙駅 ###\n[O1R]\n[O2R]\n### 乙丙間 ###\n[O_H1]\n### 丙駅 ###\n[H1R]";
    return { source, signals };
};

test("連動駅の構内と、隣り合う連動駅の間の図を作る", () => {
    const { source, signals } = line3();
    const { figures, warnings } = generateDiagram(source, signals);
    assert.deepEqual(figures.map((f) => [f.id, f.title]), [["K", "甲駅構内"], ["O", "乙駅構内"], ["H", "丙駅構内"], ["K-O", "甲〜乙"], ["O-H", "乙〜丙"]]);
    const [first, second] = figures.slice(3).map((f) => names(f.svg));
    // 甲からは出発だけ、乙へは場内だけ。範囲を決めた信号機の進路より先は描かない
    for (const id of ["K1T", "K_O1T", "M1T", "M1R", "O1R", "O1T"]) assert.ok(first.has(id), `甲〜乙に ${id} がありません`);
    for (const id of ["O_H1T", "H1T", "O_H1", "O_H2T", "O2R"]) assert.ok(!first.has(id), `甲〜乙に ${id} があります`);
    assert.ok(second.has("O2R") && second.has("H1T") && !second.has("M1T"));
    assert.deepEqual(warnings, []);
});

test("両端の連動駅を、略号か駅名で指定できる", () => {
    const { source, signals } = line3();
    const { figures } = generateDiagram(source, signals, { from: "丙", to: "K" });
    assert.deepEqual(figures.map((f) => f.id), ["K-H"]);
    for (const id of ["K1T", "M1T", "O1T", "H1T"]) assert.ok(names(figures[0].svg).has(id), id);
    assert.deepEqual(generateDiagram(source, signals, { station: "乙駅" }).figures.map((f) => f.id), ["O"]);
    assert.throws(() => generateDiagram(source, signals, { station: "O", from: "K", to: "H" }), /一緒に使えません/);
    assert.throws(() => generateDiagram(source, signals, { from: "K", to: "丁" }), /連動駅ではありません.*K\(甲\)・O\(乙\)・H\(丙\)/);
    assert.throws(() => generateDiagram(source, signals, { from: "K" }), /両方を指定/);
});

test("駅構内の図は、近いほうの、閉そく信号機3つか隣駅の信号機で切る", () => {
    // 複線。甲と乙の間に、右向き・左向きとも閉そく信号機が count 基ある
    const figure = (count) => {
        const signals = {
            K1R: route("right", "K1T", [], "KO0T", {}, 'u.next("KO1")'),
            O1R: route("right", `KO${count}T`, [], "O1T"),
            O2L: route("left", "O2T", [], "OK0T", {}, 'u.next("OK1")'),
            K2L: route("left", `OK${count}T`, [], "K2T"),
        };
        for (let i = 1; i <= count; i++) {
            signals[`KO${i}`] = { auto: true, direction: "right", signal_track: [`KO${i}T`], update_callback: `u.next("${i < count ? `KO${i + 1}` : "O1R"}")` };
            signals[`OK${i}`] = { auto: true, direction: "left", signal_track: [`OK${i}T`], update_callback: `u.next("${i < count ? `OK${i + 1}` : "K2L"}")` };
        }
        return generateDiagram("### 甲駅 ###\n[K1R]\n[K2L]\n### 乙駅 ###\n[O1R]\n[O2L]", signals, { station: "K" }).figures[0];
    };
    const cut = (count) => names(figure(count).svg);
    const two = cut(2);
    assert.ok(two.has("〘O1R〙") && two.has("〘O2L〙"), "隣駅の信号機まで入っていません");
    assert.ok(!two.has("〘O1T〙"));
    // 3つ目の閉そく信号機と隣駅の場内が同じ軌道回路にあるときは、手前に立つ閉そく信号機で切る
    const three = cut(3);
    assert.ok(three.has("KO3") && !three.has("〘O1R〙"));
    assert.ok(three.has("OK1") && !three.has("〘O2L〙"));
    const five = cut(5);
    assert.ok(five.has("KO3") && !five.has("KO4") && five.has("OK3") && !five.has("OK2"));
    assert.match(figure(5).range.join(), /閉そく信号機 KO1・KO2・KO3 まで/);
});

test("車止めは diagram.toml に書いたものだけを置く", () => {
    const signals = { R1: route("right", "A", ["P"], "B"), R2: route("right", "B", [], "C") };
    const make = (track_end) => render.generateDiagram("", signals, { config: { track_end } });
    const count = (r, type) => r.figures[0].elements.filter((e) => e.type === type).length;
    const plain = make(undefined);
    assert.match(plain.html, /車止め<\/b>: 書かれていないので、軌道回路の終点までを描きました: A・C/);
    assert.deepEqual([count(plain, "circuitEnd"), count(plain, "trackStop")], [2, 0]);
    // 終点と同じ位置なら車止めだけ、先にあるなら終点の記号も描く
    const same = make([{ track: "C", stop: "at" }]);
    assert.deepEqual([count(same, "circuitEnd"), count(same, "trackStop")], [1, 1]);
    const beyond = make([{ track: "C", stop: "beyond", sign: true }]);
    assert.deepEqual([count(beyond, "circuitEnd"), count(beyond, "trackStop")], [2, 1]);
    assert.match(beyond.html, /終点までを描きました: A。/);
    assert.match(make([{ track: "P", stop: "at" }]).warnings.join(), /P は行き止まりではない/);
    assert.match(make([{ track: "OLD", stop: "at" }]).warnings.join(), /OLD.*使いません/);
    assert.throws(() => make([{ track: "C", stop: "none" }]), /"at".*"beyond"/);
    assert.throws(() => make([{ track: "C", stop: "at", sign: "はい" }]), /sign は true か false/);
});

test("転てつ器の A・B は switch.lua の順で付け、設定を優先する", () => {
    const { source, signals } = line3();
    const switches = readSwitches('return function(sw) sw:create_switch("K21", { "K21a", "K21b" }, { "K21AT", "K21BT" }) end -- create_switch("X", {}, {})');
    assert.deepEqual([...switches.points.keys()], ["K21"]);
    const shown = (config) => [...names(render.generateDiagram(source, signals, { facts: { aspects: null, switches }, config, from: "K", to: "O" }).figures[0].svg)].filter((n) => n.startsWith("K21") && !n.endsWith("T"));
    assert.deepEqual(shown({}).sort(), ["K21A", "K21B"]);
    assert.deepEqual(shown({ switch: [{ name: "K21", on: "K21BT", letter: "D" }] }).sort(), ["K21A", "K21D"]);
    assert.throws(() => shown({ switch: [{ name: "K21", letter: "D" }] }), /on を文字列で/);
});

test("本線は自動で太くし、設定を優先する", () => {
    const { source, signals } = line3();
    const rails = (line) => {
        const { figures, warnings } = render.generateDiagram(source, signals, { config: { line }, station: "K" });
        const list = figures[0].elements.filter((e) => e.type === "rail");
        const slant = (e) => e.points[0].y !== e.points[e.points.length - 1].y;
        const thin = (test) => list.filter((e) => test(e) && !e.main).length;
        return { straight: thin((e) => !slant(e)), slant: thin(slant), warnings };
    };
    // 入換だけが使う K3T と、反位で渡る線が細い
    assert.deepEqual(rails([]), { straight: 1, slant: 1, warnings: [] });
    assert.equal(rails([{ track: "K3T", main: true }]).straight, 0);
    assert.equal(rails([{ track: "K1T", main: false }]).straight, 2);
    assert.deepEqual(rails([{ switch: "K21", main: true }]), { straight: 1, slant: 0, warnings: [] });
    assert.match(rails([{ track: "OLD", main: true }]).warnings.join(), /OLD.*使いません/);
    assert.throws(() => rails([{ track: "K1T", main: "太く" }]), /true か false/);
});

const production = () => {
    const source = read("res/signal.toml");
    const signals = toml.parse(source);
    const config = toml.parse(read("res/diagram.toml"));
    const facts = readLuaFacts({ signals, switchPath: path.join(root, "res/switch.lua"), codes: Object.keys(config.aspect).map(Number) });
    return { source, signals, config, facts };
};
/** 文字が占める範囲 */
const labels = (svg) => [...svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)" text-anchor="(\w+)">([^<]+)/g)].map((m) => {
    const w = [...m[4]].reduce((n, c) => n + (c.charCodeAt(0) < 256 ? 5.5 : 11), 0);
    const x0 = Number(m[1]) - (m[3] === "end" ? w : m[3] === "middle" ? w / 2 : 0);
    return { name: m[4], x0, x1: x0 + w, y0: m[2] - 9, y1: Number(m[2]) + 1 };
});

test("本番の図は、5駅の構内と4つの駅間で、すべての軌道回路と信号機が、重ならず、はみ出さずに入る", () => {
    const { source, signals, config, facts } = production();
    const { figures, warnings } = render.generateDiagram(source, signals, { config, facts });
    assert.deepEqual(figures.map((f) => f.id), ["HLT", "NHB", "TKM", "SNH", "NMC", "HLT-NHB", "NHB-TKM", "TKM-SNH", "SNH-NMC"]);
    assert.ok(!warnings.some((w) => /どの図にも|決められません|使いません/.test(w)), warnings.join("\n"));
    const all = new Set(figures.slice(5).flatMap((f) => [...names(f.svg)]));
    for (const [id, d] of Object.entries(signals)) if (d.auto) assert.ok(all.has(id), `${id} がありません`);
    // 駅の図には、進路ごとの行と、信号機がすべてある
    const own = (code) => Object.keys(signals).filter((id) => new RegExp(`^${code}\\d`).test(id)).map((id) => id.slice(3));
    const merged = { NHB: [["11〜14L", ["11L", "12L", "13L", "14L"]]], TKM: [["13〜14R", ["13R", "14R"]], ["14〜15L", ["14L", "15L"]]], SNH: [["11〜12L", ["11L", "12L"]]] };
    for (const f of figures.slice(0, 5)) {
        const shown = names(f.svg);
        for (const id of own(f.id)) {
            assert.ok(f.rows.some((r) => r.number === id), `${f.id} の表に ${id} がありません`);
            assert.ok(shown.has(id) || merged[f.id]?.some(([group, ids]) => ids.includes(id) && shown.has(group)), `${f.id} の図に ${id} がありません`);
        }
    }
    for (const { id, svg } of figures) {
        assert.ok(!/NaN|undefined|null/.test(svg));
        const [left, top, width, height] = svg.match(/<svg x="0"[^>]*viewBox="([-\d. ]+)"/)[1].split(" ").map(Number);
        const list = labels(svg);
        list.forEach((a, i) => {
            assert.ok(a.x0 >= left && a.x1 <= left + width && a.y0 >= top && a.y1 <= top + height, `${id} の ${a.name} が図からはみ出します`);
            for (const b of list.slice(i + 1)) assert.ok(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0, `${id} の ${a.name} と ${b.name} が重なります`);
        });
    }
});

test("図の範囲の切れ目は、軌道回路の終点の記号にしない", () => {
    const { source, signals, config, facts } = production();
    const { figures } = render.generateDiagram(source, signals, { config, facts });
    const ends = (id) => figures.find((f) => f.id === id).elements.filter((e) => e.type === "circuitEnd").length;
    // 終点の記号は、行き止まりの線だけに付く
    // 南江町の終端は車止めと同じ位置なので、終点の記号を描かない
    assert.deepEqual(["NHB", "TKM", "NMC", "NHB-TKM"].map(ends), [3, 2, 0, 1]);
});

test("1本の柱に付く信号機を、書いた順の高さで描く", () => {
    const signals = {
        R1: route("right", "A", ["P"], "B", { S1: "normal" }), R2: route("right", "A", ["P"], "C", { S1: "reverse" }),
        R11: { ...route("right", "A", ["P"], "B", { S1: "normal" }), kind: "shunt" }, R12: { ...route("right", "A", ["P"], "C", { S1: "reverse" }), kind: "shunt" },
        L1: route("left", "B", ["P"], "A", { S1: "normal" }),
    };
    const make = (config) => render.generateDiagram("", signals, { config });
    const masts = (config) => make(config).figures[0].elements.filter((e) => e.type === "mast" && e.direction === "right");
    const arm = (list, name) => list.flatMap((m) => m.arms).find((a) => a.names[0] === name);

    assert.match(make({}).warnings.join(), /R1・R2 .*高さの順が書かれていない|R2・R1 .*高さの順が書かれていない/);
    assert.equal(masts({}).length, 2);
    // 高低差を付けても、左右の並びは変わらない
    const high = masts({ shared_mast: [{ signals: ["R2", "R1"] }] });
    assert.ok(arm(high, "R2").rise > (arm(high, "R1").rise || 0));
    assert.deepEqual(high[0].arms.map((a) => a.names[0]), masts({})[0].arms.map((a) => a.names[0]));
    assert.doesNotMatch(make({ shared_mast: [{ signals: ["R2", "R1"] }] }).warnings.join(), /高さの順/);

    // 3基なら、上・中・下か、1基だけ高い形を選べる
    const three = { ...signals, R3: route("right", "A", ["P"], "D", { S1: "reverse", S2: "reverse" }) };
    const rises = (extra) => {
        const { figures } = render.generateDiagram("", three, { config: { shared_mast: [{ signals: ["R2", "R1", "R3"], ...extra }] } });
        const arms = figures[0].elements.filter((e) => e.type === "mast").flatMap((m) => m.arms);
        return ["R2", "R1", "R3"].map((name) => arms.find((a) => a.names[0] === name).rise);
    };
    const [top, middle, low] = rises({});
    assert.ok(top > middle && middle > low && low === 0);
    assert.deepEqual(rises({ only_top_high: true }), [middle, 0, 0]);
    assert.throws(() => rises({ only_top_high: 1 }), /true か false/);

    // 入換信号機は、まとめてから、主信号機の柱の途中に付ける
    assert.deepEqual(masts({ merge_shunts: true })[1].arms.map((a) => [a.names, a.indicator]), [[["R11〜12"], 2]]);
    const [one, ...rest] = masts({ merge_shunts: true, shared_mast: [{ signals: ["R2", "R1", "R11"] }] });
    assert.equal(rest.length, 0);
    assert.ok(arm([one], "R11〜12").trunk && arm([one], "R1").base > 0 && arm([one], "R1").base === arm([one], "R2").base);

    assert.throws(() => make({ shared_mast: [{ signals: ["R1", "L1"] }] }), /1本の柱にできません/);
    assert.throws(() => make({ shared_mast: [{ signals: ["R1", "R11"] }, { signals: ["R2", "R11"] }] }), /2回書かれています/);
    assert.throws(() => make({ shared_mast: [{ signals: ["R1", "R11", "R12"] }] }), /入換信号機は1基/);
    assert.throws(() => make({ shared_mast: [{ signals: ["R11", "R1"] }] }), /主信号機より後/);
    assert.throws(() => make({ merge_shunts: "yes" }), /true か false/);
});

test("本線の太い線を、転てつ器で分かれた先だけ変えられる", () => {
    const signals = {
        R1: route("right", "A", ["P"], "B", { S1: "normal" }), R2: route("right", "A", ["P"], "C", { S1: "reverse" }),
    };
    const make = (line) => render.generateDiagram("", signals, { config: { line } }).figures[0].elements;
    const flat = (elements) => {
        const x = elements.find((e) => e.type === "point").x;
        const y = elements.find((e) => e.type === "trackName" && e.name === "(P)").y;
        return elements.filter((e) => e.type === "rail" && e.points.every((p) => p.y === y) && (e.points[0].x === x || e.points[1].x === x)).map((e) => [e.points[0].x === x ? "先" : "手前", e.main]);
    };
    assert.deepEqual(flat(make([])), []);
    assert.deepEqual(flat(make([{ track: "P", beyond: "S1", main: false }])), [["手前", true], ["先", false]]);
    assert.throws(() => make([{ track: "A", beyond: "S1", main: false }]), /A にありません/);
    assert.throws(() => make([{ switch: "S1", beyond: "S1", main: false }]), /track と一緒に/);
});

test("主信号機に付く誘導信号機を、主信号機の柱に描く", () => {
    const { source, signals, config, facts } = production();
    const { update_callback: _, ...home } = signals.SNH4L;
    const callOn = { ...home, kind: "call_on", signal_track: ["SNH21BT"] };
    const make = (extra) => render.generateDiagram(source, { ...signals, ...extra }, { config, facts });
    const { figures, warnings } = make({ SNH4LZ: callOn });
    assert.ok(!warnings.some((w) => w.includes("SNH4LZ")), warnings.join("\n"));
    const station = figures.find((f) => f.id === "SNH");
    const arm = station.elements.filter((e) => e.type === "mast").flatMap((m) => m.arms).find((a) => a.names[0] === "4L");
    assert.deepEqual([arm.type, arm.names], ["lamp", ["4L", "4LZ"]]);
    assert.ok(station.rows.some((r) => r.number === "4LZ" && /誘導信号機|同　上/.test(r.kind)));
    // 図の範囲は、誘導信号機を足しても変わらない
    assert.deepEqual(figures.map((f) => f.range), make({}).figures.map((f) => f.range));
    // 着点の在線を見ていたり、付ける相手がなかったりすれば知らせる
    assert.match(make({ SNH4LZ: { ...callOn, signal_track: ["SNH21BT", "SNH4LT"] } }).warnings.join(), /SNH4LZ.*着点の SNH4LT/);
    assert.match(make({ SNH4LZ: { ...callOn, kind: "shunt_call_on" } }).warnings.join(), /SNH4LZ.*同じ入換信号機がない/);
});

test("本番の連動表に、方向てこ・総括・過走・2動を書く", () => {
    const { source, signals, config, facts } = production();
    const { figures } = render.generateDiagram(source, signals, { config, facts });
    const plain = (v) => v.replace(/<span class="reverse">([^<]*)<\/span>/g, "○$1").replace(/<span class="control">([^<]*)<\/span>/g, "◎$1");
    const rowsOf = (id, number) => figures.find((f) => f.id === id).rows.filter((r) => r.number === number).map((r) => Object.values(r).map(plain).filter(Boolean).join("|"));
    assert.deepEqual(rowsOf("HLT", "2R"), ["方向てこ|掘戸町－北港|2R|〘NHB1L〙 下1T|◎1R"]);
    assert.deepEqual(rowsOf("NHB", "2L"), ["同　上|5LT－下1T|2L|○1L|下1T|5LT"]);
    assert.deepEqual(rowsOf("NHB", "11R"), ["入換信号機|4LT－13RT|11R|○21 ○22|21T 22AT 23T 13RT|21T 22AT 23T"]);
    assert.deepEqual(rowsOf("NHB", "22"), ["同　上|（2動）|22|22AT 23T"]);
    assert.deepEqual(rowsOf("TKM", "1R"), ["場内信号機|下1T－1RT|1R|21|1RT|21AT 但30秒|下1T ((15秒))", "同　上|同上（警戒信号現示）|1R|1RT|下1T ((15秒))"]);
    assert.equal(figures[1].remarks, "〔　〕は掘戸町駅の所属であることを示す。");
    assert.equal(figures[2].remarks, "");
    assert.match(figures[1].html, /<h3 class="table-title">北港駅（NHB）連動表</);
});

test("保留鎖錠(approach_track が空で時素あり)は、連動表に時素だけを書く", () => {
    const { source, signals, config, facts } = production();
    Object.assign(signals.NHB11R, { approach_track: [], approach_lock_time: 20 });
    const { figures } = render.generateDiagram(source, signals, { config, facts });
    const approach = (number) => figures.find((f) => f.id === "NHB").rows.find((r) => r.number === number).approach;
    assert.equal(approach("11R"), "((20秒))");
    assert.equal(approach("12R"), "");
});

test("現示は update_callback から求め、設定にないコードは止める", () => {
    const { source, signals, config, facts } = production();
    assert.deepEqual(facts.aspects.get("TKM1R"), { all: [1, 2, 4], fallback: [1] });
    assert.deepEqual(facts.aspects.get("HLT1L").all, [1]);
    const { 4: _, ...rest } = config.aspect;
    assert.throws(() => render.generateDiagram(source, signals, { facts, config: { ...config, aspect: rest } }), /現示コード 4 が/);
    assert.throws(() => render.generateDiagram(source, signals, { facts, config: { ...config, aspect: { 1: "青" } } }), /"青" は使えません/);
});

test("ホーム・番線・標識・踏切は、diagram.toml に書いたものだけを描く", () => {
    const signals = {
        R1: route("right", "A", ["P"], "B", { S1: "normal" }), R2: route("right", "A", ["P"], "C", { S1: "reverse" }),
        L1: route("left", "B", ["P"], "A", { S1: "normal" }),
    };
    const make = (config) => render.generateDiagram("", signals, { config });
    const elements = (config) => make(config).figures[0].elements;
    const some = (config, type) => elements(config).filter((e) => e.type === type);
    for (const type of ["platform", "clearance", "roadCrossing"]) assert.equal(some({}, type).length, 0);

    const [home] = some({ platform: [{ track: "B", from: 0.1, to: 0.9, side: "below" }] }, "platform");
    assert.ok(home.x0 < home.x1);
    assert.equal(some({ track_number: [{ track: "B", number: "2" }] }, "trackName").find((e) => e.name === "(B)").number, "2");
    assert.equal(some({ sign: [{ kind: "clearance", track: "C", at: 0.2, side: "above" }] }, "clearance").length, 1);
    assert.equal(some({ crossing: [{ name: "一番", track: "B", at: 0.5, to: "C" }] }, "roadCrossing")[0].name, "一番");

    // 境界に立つ標識は、同じ境界の信号機の外側に、柱を分けて立てる
    const masts = some({ sign: [{ kind: "train_stop", between: ["A", "P"], direction: "right" }] }, "mast").filter((m) => m.direction === "right");
    assert.equal(masts.length, 2);
    assert.ok(masts[0].x === masts[1].x && masts[1].l >= masts[0].l + 20);

    // 進路表示機は、進路を1基にまとめる
    const [merged] = some({ sign: [{ kind: "route_indicator", on: "R1", with: ["R2"] }] }, "mast").filter((m) => m.direction === "right");
    assert.deepEqual(merged.arms.map((a) => [a.names, a.indicator]), [[["R1〜2"], 2]]);
    assert.throws(() => make({ sign: [{ kind: "route_indicator", on: "R1", with: ["L1"] }] }), /1基にまとめられません/);
    assert.throws(() => make({ sign: [{ kind: "lamp" }] }), /kind の "lamp" は使えません/);
    assert.throws(() => make({ sign: [{ kind: "train_stop", between: ["A", "B"], direction: "right" }] }), /隣り合っていません/);
    assert.match(make({ platform: [{ track: "OLD", from: 0, to: 1, side: "above" }] }).warnings.join(), /OLD.*使いません/);
});

test("車両接触限界標識は、線路の中心の間隔が決めた長さになる点か、平行が終わる点とする", () => {
    const { clearancePoint, measure } = require("../build/diagram/clearance");
    const straight = measure([{ x: 0, z: 0 }, { x: 200, z: 0 }]);
    const apart = clearancePoint(straight, measure([{ x: 0, z: 0 }, { x: 200, z: 20 }]), 4);
    assert.ok(!apart.parallel && Math.abs(apart.s[0] - 40) < 0.3 && Math.abs(apart.s[0] - apart.s[1]) < 0.05);
    // 3m の間隔で平行に進む線は、4m にならない。合流へ向かって寄り始める点(30m)にする
    const beside = clearancePoint(straight, measure([{ x: 0, z: 0 }, { x: 30, z: 3 }, { x: 200, z: 3 }]), 4);
    assert.ok(beside.parallel && Math.abs(beside.s[0] - 30) < 0.5);
    // 平行のあとでさらに離れても、先にある平行の終わりを選ぶ
    const later = clearancePoint(straight, measure([{ x: 0, z: 0 }, { x: 30, z: 3 }, { x: 100, z: 3 }, { x: 200, z: 20 }]), 4);
    assert.ok(later.parallel && Math.abs(later.s[0] - 30) < 0.5);
    assert.equal(clearancePoint(straight, measure([{ x: 0, z: 0 }, { x: 20, z: 1 }]), 4), null);
});

test("車両接触限界標識と軌道回路の境界の前後を、図の上でも守る", () => {
    // P の x=100 で二手に分かれ、x=140 で中心の間隔が 4m になる。境界 P/B と P/C を、標識の前後へ動かす
    const point = (id, x, z) => ({ id, point: { x, z } });
    const segment = (id, s, e) => ({ id, name: id, up_end: "start", mileage: { start: "0", end: "+" }, edges: [{ edge_id: s + e, direction: "forward" }] });
    const db = {
        raw_nodes: [point("a", 0, 0), point("p", 100, 0), point("b", 300, 0), point("c", 300, -20)],
        raw_edges: ["ap", "pb", "pc"].map((id) => ({ id, start_node_id: id[0], end_node_id: id[1] })),
        segments: [segment("元", "a", "p"), segment("上", "p", "b"), segment("下", "p", "c")],
    };
    const track = (id, ...sections) => ({ id, sub_tracks: [{ sections: sections.map(([segment_id, start, end]) => ({ segment_id, start, end })) }] });
    const signals = { R1: route("right", "A", ["P"], "B", { S1: "normal" }), R2: route("right", "A", ["P"], "C", { S1: "reverse" }) };
    const draw = (b, c, config = {}) => {
        const tracks = measureTracks(db, { tracks: [
            track("A", ["元", "0#L", "50"]), track("P", ["元", "50", "0#R"], ["上", "0#L", b], ["下", "0#L", c]),
            track("B", ["上", b, "0#R"]), track("C", ["下", c, "0#R"]),
        ] });
        const [figure] = render.generateDiagram("", signals, { tracks, config }).figures;
        const x = Object.fromEntries(figure.check.map((e) => [e.name, e.x]));
        const marks = figure.elements.filter((e) => e.type === "clearance");
        assert.equal(marks.length, 1);
        return { mark: marks[0].x, b: x["P と B の境目"], c: x["P と C の境目"], point: x["P の S1"] };
    };
    // 標識は、転てつ器からおよそ 40m の所にある。境界との差が 0.5m でも、前後を正しく描く
    for (const [b, c] of [["39.5", "39.5"], ["40.5", "40.5"], ["39.5", "40.5"], ["40.5", "39.5"], ["10", "120"]]) {
        const at = draw(b, c);
        assert.ok(at.point < at.mark);
        assert.equal(at.b < at.mark, Number(b) < 40, `境界 P/B が ${b} m のとき`);
        assert.equal(at.c < at.mark, Number(c) < 40, `境界 P/C が ${c} m のとき`);
    }
    // 間隔は設定で変えられる
    const wide = draw("60", "60", { clearance_distance: 8 });
    assert.ok(wide.b < wide.mark);
    assert.throws(() => draw("60", "60", { clearance_distance: 0 }), /clearance_distance/);
    // 線形がなければ描かず、知らせる
    const plain = render.generateDiagram("", signals);
    assert.ok(!plain.figures[0].elements.some((e) => e.type === "clearance"));
    assert.match(plain.html, /車両接触限界標識<\/b>: .*セグメントDBがない/);
});

test("キロ程は、1m単位に丸めて書く", () => {
    assert.deepEqual([10179.6, 999.6, -180.2, -0.3].map(formatKilometer), ["10k180", "1k000", "-0k180", "0k000"]);
});

test("軌道回路の終点の先の、線路の端を探す", () => {
    // 右へ進む線 a-b-c-d。上の線は d で行き止まり、下の線は g で二手に分かれる
    const point = (id, x, z) => ({ id, point: { x, z } });
    const segment = (id, ...nodes) => ({ id, name: id, up_end: "start", mileage: { start: "0", end: "+" }, edges: nodes.slice(1).map((n, i) => ({ edge_id: nodes[i] + n, direction: "forward" })) });
    const db = {
        raw_nodes: [point("a", 0, 0), point("b", 100, 0), point("c", 150, 0), point("d", 200, 0), point("s", 50, -5), point("e", 100, -10), point("g", 160, -10), point("h", 200, -10), point("i", 200, -20)],
        raw_edges: ["ab", "bc", "cd", "se", "eg", "gh", "gi"].map((id) => ({ id, start_node_id: id[0], end_node_id: id[1] })),
        segments: [segment("上", "a", "b", "c", "d"), segment("下", "s", "e", "g", "h"), segment("枝", "g", "i")],
    };
    const find = railEndFinder(db);
    const ends = (to) => {
        const tracks = measureTracks(db, { tracks: [
            { id: "A", sub_tracks: [{ sections: [{ segment_id: "上", start: "0#L", end: "60" }] }] },
            { id: "B", sub_tracks: [{ sections: [{ segment_id: "上", start: "60", end: to }] }] },
        ] });
        return render.generateDiagram("", { R1: route("right", "A", [], "B"), L1: route("left", "B", [], "A") }, { tracks, findRailEnd: find });
    };
    const of = (result, id) => result.railEnds.find((e) => e.track === id);
    // 図の線の途中で終わるときも、節の上で終わるときも、端までの長さを測る
    for (const [to, distance] of [["120", 80], ["150", 50]]) {
        const result = ends(to);
        assert.equal(of(result, "B").state, "apart");
        assert.ok(Math.abs(of(result, "B").distance - distance) < 1e-6);
    }
    const whole = ends("0#R");
    assert.deepEqual(whole.railEnds.map((e) => [e.track, e.state]), [["A", "same"], ["B", "same"]]);

    const lower = [{ points: [{ x: 50, z: -5 }, { x: 100, z: -10 }, { x: 130, z: -10 }] }];
    assert.equal(find(lower, { x: 130, z: -10 }).state, "through");
    assert.equal(find(lower, { x: 130, z: 40 }).state, "through");

    // 線形がなければ、推測せずに知らせる
    const plain = render.generateDiagram("", { R1: route("right", "A", [], "B") });
    assert.deepEqual(plain.railEnds.map((e) => e.state), ["unknown", "unknown"]);
});
