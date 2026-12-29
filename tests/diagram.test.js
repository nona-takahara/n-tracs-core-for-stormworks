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
const render = require("../build/diagram/render");
const { readSwitches } = require("../build/diagram/switches");
const { railEndFinder } = require("../build/diagram/rail_ends");
const { buildTrackAdjacency } = require("../build/check_route_continuity");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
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

// 甲駅 K と乙駅 O と丙駅 H の間に、てこのない駅 M と駅間の軌道回路がある
const line3 = () => {
    const auto = (track, next) => ({ auto: true, direction: "right", signal_track: [track], update_callback: `u.next("${next}")` });
    const signals = {
        K1R: route("right", "K1T", ["K21AT"], "K_O2T", { K21: "normal" }, 'u.next("K_O1")'),
        K2R: route("right", "K2T", ["K21BT", "K21AT"], "K_O2T", { K21: "reverse" }, 'u.next("K_O1")'),
        K11R: route("right", "K2T", ["K21BT"], "K3T", { K21: "normal" }, "f(1)"),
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
const names = (svg) => new Set([...svg.matchAll(/<text [^>]*class="(?:track|signal|switch)"[^>]*>([^<]+)</g)].map((m) => m[1]));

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
    for (const id of ["K1T", "M1T", "O1T", "H1T"]) assert.ok(names(figures[0].svg).has(id));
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
    assert.ok(two.has("O1R") && two.has("O2L"), "隣駅の信号機まで入っていません");
    assert.ok(!two.has("O1T"));
    // 3つ目の閉そく信号機と隣駅の場内が同じ軌道回路にあるときは、手前に立つ閉そく信号機で切る
    const three = cut(3);
    assert.ok(three.has("KO3") && !three.has("O1R"));
    assert.ok(three.has("OK1") && !three.has("O2L"));
    const five = cut(5);
    assert.ok(five.has("KO3") && !five.has("KO4") && five.has("OK3") && !five.has("OK2"));
    assert.match(figure(5).range.join(), /閉そく信号機 KO1・KO2・KO3 まで/);
});

test("車止めは diagram.toml に書いたものだけを置く", () => {
    const signals = { R1: route("right", "A", ["P"], "B"), R2: route("right", "B", [], "C") };
    const make = (track_end) => render.generateDiagram("", signals, { config: { track_end } });
    const rails = (r) => r.figures[0].svg.split('class="rail').length - 1;
    const plain = make(undefined);
    assert.match(plain.html, /車止め<\/b>: 書かれていないので、軌道回路の終点までを描きました: A・C/);
    assert.equal(rails(make([{ track: "C", stop: "at" }])), rails(plain));
    const beyond = make([{ track: "C", stop: "beyond", sign: true }]);
    assert.equal(rails(beyond), rails(plain) + 1);
    assert.match(beyond.html, /終点までを描きました: A。/);
    assert.match(make([{ track: "P", stop: "at" }]).warnings.join(), /P は行き止まりではない/);
    assert.match(make([{ track: "OLD", stop: "at" }]).warnings.join(), /OLD.*使いません/);
    assert.throws(() => make([{ track: "C", stop: "none" }]), /"at".*"beyond"/);
    assert.throws(() => make([{ track: "C", stop: "at", sign: "はい" }]), /sign は true か false/);
});

test("転てつ器の A・B は switch.lua の順で付け、設定を優先する", () => {
    const { source, signals } = line3();
    const switches = readSwitches('sw:create_switch("K21", { "K21a", "K21b" }, { "K21AT", "K21BT" }) -- create_switch("X", {}, {})');
    assert.deepEqual([...switches.keys()], ["K21"]);
    const shown = (config) => [...names(render.generateDiagram(source, signals, { switches, config, from: "K", to: "O" }).figures[0].svg)].filter((n) => n.startsWith("K21") && !n.endsWith("T"));
    assert.deepEqual(shown({}).sort(), ["K21A", "K21B"]);
    assert.deepEqual(shown({ switch: [{ name: "K21", on: "K21BT", letter: "D" }] }).sort(), ["K21A", "K21D"]);
    assert.throws(() => shown({ switch: [{ name: "K21", letter: "D" }] }), /on を文字列で/);
});

test("本線は自動で太くし、設定を優先する", () => {
    const { source, signals } = line3();
    const rails = (line) => {
        const { figures, warnings } = render.generateDiagram(source, signals, { config: { shunt_max_aspect: 1, line }, from: "K", to: "O" });
        const count = (cls) => figures[0].svg.split(`class="${cls}"`).length - 1;
        return { thin: count("rail side"), slant: count("rail side reverse"), thickSlant: count("rail reverse"), warnings };
    };
    // 入換だけが使う K3T と、反位で渡る線が細い
    assert.deepEqual(rails([]), { thin: 1, slant: 1, thickSlant: 0, warnings: [] });
    assert.equal(rails([{ track: "K3T", main: true }]).thin, 0);
    assert.equal(rails([{ track: "K1T", main: false }]).thin, 2);
    assert.deepEqual(rails([{ switch: "K21", main: true }]), { thin: 1, slant: 0, thickSlant: 1, warnings: [] });
    assert.match(rails([{ track: "OLD", main: true }]).warnings.join(), /OLD.*使いません/);
    assert.throws(() => rails([{ track: "K1T", main: "太く" }]), /true か false/);
});

test("本番の図は、5駅の構内と4つの駅間で、すべての軌道回路と信号機が、はみ出さずに入る", () => {
    const source = read("res/signal.toml");
    const signals = toml.parse(source);
    const { figures, warnings } = generateDiagram(source, signals, { switches: readSwitches(read("res/switch.lua")) });
    assert.deepEqual(figures.map((f) => f.id), ["HLT", "NHB", "TKM", "SNH", "NMC", "HLT-NHB", "NHB-TKM", "TKM-SNH", "SNH-NMC"]);
    const all = new Set(figures.flatMap((f) => [...names(f.svg)]));
    for (const id of [...Object.keys(signals), ...buildTopology(signals).nodes.keys(), "NHB22A", "NHB22B", "SNH21A", "TKM23B"]) assert.ok(all.has(id), `${id} がありません`);
    assert.ok(!warnings.some((w) => /どの図にも|決められません/.test(w)), warnings.join("\n"));
    for (const { id, svg } of figures) {
        const [, left, width] = svg.match(/<svg x="0"[^>]*viewBox="([-\d.]+) 0 ([\d.]+)/).map(Number);
        for (const m of svg.matchAll(/<text x="([-\d.]+)" y="[^"]*" class="signal" text-anchor="(\w+)">([^<]+)/g)) {
            const reach = m[3].length * 11 * 0.62;
            const [x0, x1] = m[2] === "end" ? [m[1] - reach, Number(m[1])] : [Number(m[1]), Number(m[1]) + reach];
            assert.ok(x0 >= left && x1 <= left + width, `${id} の ${m[3]} が図からはみ出します`);
        }
    }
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
