// 信号ビークルの生成(pnpm signal-vehicles)のテスト。ビークルは作り物で、ゲームでの確認の代わりにはならない。
// 実行: pnpm test:signal-vehicles
const test = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { listInstances, chooseTemplate } = require("../build/signal_vehicle/instances");
const { fillTemplate, namesOf } = require("../build/signal_vehicle/template");
const { apply, correction, correctPlacement, orientationOf, centerOf } = require("../build/signal_vehicle/placement");
const { generate } = require("../build/signal_vehicle/generate");
const { signalPoses } = require("../build/signal_vehicle/pose");
const { measureTracks } = require("../build/diagram/geometry");

const part = (name, [x, y, z], r) => ({ d: "button", o: { custom_name: name, vp: { x, y, z }, ...(r ? { r } : {}) } });
const vehicle = (...components) => ({ bodies: [{ unique_id: 1, components }] });
const template = (extra = []) => vehicle(part("N-TRACS RESET", [0, 0, 0]), part("{signal}", [0, 4, 0]), part("{signal}_ASPECT", [0, 1, 0]), ...extra);
const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} != ${b}`));
/** ワールドでの部品の位置 */
const world = (placement, v, p) => {
    const c = centerOf(v);
    return apply(placement.rotation, p.map((n, i) => (n - c[i]) * 0.25)).map((n, i) => n + placement.position[i]);
};

test("同じ柱の信号機は1両にまとめ、てこだけのものは作らない", () => {
    const signals = { A: {}, B: { kind: "shunt" }, C: { auto: true }, D: { opening_lever: true } };
    const list = listInstances(signals, { shared_mast: [{ signals: ["B", "A"] }] });
    assert.deepEqual(list.map((i) => i.id), ["B_A", "C"]);
    const templates = { default: "main.xml", kind: { auto: "auto.xml" }, mast: { 2: "two.xml" } };
    assert.deepEqual(list.map((i) => chooseTemplate(i, signals, templates)), ["two.xml", "auto.xml"]);
    assert.throws(() => chooseTemplate(list[0], signals, { default: "main.xml" }), /templates\.mast/);
});

test("部品の名前だけを差し替え、ほかの文字は変えない", () => {
    const source = '<o custom_name="N-TRACS RESET"/><o custom_name="{signal}_ASPECT" script="a&#10;\n"/><o custom_name="{signal2}"/> ';
    assert.equal(fillTemplate(source, ["NHB4R", "NHB11R"]), source.replace("{signal}", "NHB4R").replace("{signal2}", "NHB11R"));
    assert.throws(() => fillTemplate(source, ["X"]), /\{signal2\}/);
    assert.throws(() => fillTemplate('<o custom_name="{signal}"/>', ["X", "Y"]), /Y を入れる場所/);
});

test("中心がずれても、基準の部品がワールドで動かない", () => {
    const before = template();
    const after = template([part("lamp", [6, 0, 2])]);
    const fix = correction(before, after, "N-TRACS RESET");
    assert.ok(fix.changed);
    near(fix.translation, [0.75, 0, 0.25]);
    // y軸まわりに90度回して置いたビークル
    const placement = { rotation: [[0, 0, 1], [0, 1, 0], [-1, 0, 0]], position: [100, 5, 200] };
    near(world(correctPlacement(placement, fix), after, [0, 0, 0]), world(placement, before, [0, 0, 0]));
    near(world(correctPlacement(placement, fix), after, [0, 4, 0]), world(placement, before, [0, 4, 0]));
});

test("テンプレートの向きが変わったときは、回転も戻す", () => {
    const before = template();
    // 全体を y軸まわりに90度回して作り直したテンプレート: (x, y, z) → (z, y, -x)
    const turn = "0,0,-1,0,1,0,1,0,0";
    const after = vehicle(part("N-TRACS RESET", [0, 0, 0], turn), part("side", [4, 4, -2]));
    const old = vehicle(part("N-TRACS RESET", [0, 0, 0]), part("side", [2, 4, 4]));
    const fix = correction(old, after, "N-TRACS RESET");
    const placement = { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], position: [10, 0, 20] };
    near(world(correctPlacement(placement, fix), after, [4, 4, -2]), world(placement, old, [2, 4, 4]));
    assert.equal(correction(before, before, "N-TRACS RESET").changed, false);
    assert.deepEqual(orientationOf(after.bodies[0].components[0]), [[0, 0, 1], [0, 1, 0], [-1, 0, 0]]);
    assert.throws(() => correction(before, vehicle(part("N-TRACS RESET", [0, 0, 0], "-1,0,0,0,1,0,0,0,1")), "N-TRACS RESET"), /反転/);
});

test("置いてあるビークルは同じファイル名で差し替え、ない分は追加する", async () => {
    const { serializeVehicleXml, parseVehicleXml } = await import("@sw-file-lib/xml");
    const parse = (xml) => parseVehicleXml(new TextEncoder().encode(xml));
    const xml = serializeVehicleXml(template());
    const signals = { A: {}, B: {} };
    const config = { templates: { default: "t" } };
    const templates = new Map([["t", xml]]);
    const previous = new Map([
        ["vehicle_1.xml", parse(fillTemplate(xml, ["B"]))],
        ["vehicle_2.xml", vehicle(part("N-TRACS RESET", [0, 0, 0]), part("GONE", [0, 1, 0]))],
        ["vehicle_3.xml", vehicle(part("seat", [0, 0, 0]))],
    ]);
    const { outputs, report } = generate({ signals, config, templates, previous, parse });
    assert.deepEqual([...outputs.keys()], ["vehicle_1.xml", "A.xml"]);
    assert.equal(report.updated[0].instance, "B");
    assert.deepEqual(report.untouched.map((u) => u.file), ["vehicle_2.xml"]);
});

test("信号機の場所と向きを、線路から求める", () => {
    const db = {
        raw_nodes: [{ id: "a", point: { x: 0, y: 2, z: 0 } }, { id: "b", point: { x: 200, y: 4, z: 0 } }],
        raw_edges: [{ id: "e", start_node_id: "a", end_node_id: "b" }],
        segments: [{ id: "s", name: "s", edges: [{ edge_id: "e", reverse: false }], mileage: { start: "0", end: "+" } }],
    };
    const track = (id, start, end) => ({ id, sub_tracks: [{ sections: [{ segment_id: "s", start, end }] }] });
    const tracks = measureTracks(db, { tracks: [track("T1", "0", "100"), track("T2", "100", "200")] });
    const signals = { R: { direction: "right", start: "T1", destination: "T2" } };
    const { poses, warnings } = signalPoses(signals, tracks, db, { lateral: 2 });
    assert.deepEqual(warnings, []);
    const { x, y, z, heading } = poses.get("R");
    near([x, y, z, ...heading], [100, 3, 2, 1, 0]);
});

test("コマンドは、書いたXMLを読み直せる", async () => {
    const { serializeVehicleXml, parseVehicleXml } = await import("@sw-file-lib/xml");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "signal-vehicles-"));
    try {
        const root = path.join(__dirname, "..");
        fs.writeFileSync(path.join(dir, "one.xml"), serializeVehicleXml(template()));
        const two = template([part("{signal2}", [1, 4, 0])]);
        fs.writeFileSync(path.join(dir, "two.xml"), serializeVehicleXml(two));
        fs.writeFileSync(path.join(dir, "config.toml"), '[templates]\ndefault = "one.xml"\n[templates.mast]\n2 = "two.xml"\n[templates.kind]\nshunt = "one.xml"\nshunt_call_on = "one.xml"\n[pose]\nlateral = 2\n');
        const out = path.join(dir, "out");
        execFileSync(process.execPath, ["signal_vehicles.js", `--config=${path.join(dir, "config.toml")}`, `--out=${out}`,
            "--segments=res/proxy/soya-express.segments.json"], { cwd: root, stdio: "pipe" });
        const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
        assert.ok(report.added.length > 0);
        assert.ok(report.added.some((a) => a.pose), "場所が1つも求まらない");
        const first = report.added[0];
        const read = parseVehicleXml(new Uint8Array(fs.readFileSync(path.join(out, "vehicles", first.file))));
        assert.ok(namesOf(read).includes(first.signals[0]));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
