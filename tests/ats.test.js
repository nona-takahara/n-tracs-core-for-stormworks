// ATS の机上計算(pnpm ats)のテスト。代理の配線データを使う。
// 実行: pnpm test:ats
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const toml = require("toml");
const { brakingDistance, requiredDecel } = require("../build/ats/braking");
const { splitSend } = require("../build/ats/plan");
const { analyze } = require("../build/ats/analyze");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

test("空走と一定の減速度から距離を求め、その距離からは同じ減速度が戻る", () => {
    // 72 km/h = 20 m/s。空走 2 s で 40 m、停止まで 20^2 / (2 * 0.8) = 250 m
    assert.strictEqual(brakingDistance(72, 0, 2, 0.8), 290);
    assert.strictEqual(requiredDecel(72, 0, 2, 290), 0.8);
    assert.strictEqual(requiredDecel(72, 0, 2, 40), null);
});

test("set の括弧でまとめた列は、どの sub track にも同じ値を送る", () => {
    const send = splitSend("set sub-1 (sub-2 sub-3)\n  RY ~ R: - Yh\ncheck SC: at=5#R toward=R over=25km/h hold=3s\nalways(): RY\n");
    assert.deepStrictEqual([...send.rows.get("RY").cells], [["sub-1", "-"], ["sub-2", "Yh"], ["sub-3", "Yh"]]);
    assert.strictEqual(send.checks[0].at, "5#R");
    assert.strictEqual(send.blocks.length, 1);
});

test("本番の設定を、代理の配線データで通して調べる", () => {
    const result = analyze({
        project: toml.parse(read("res/soya-express.project.toml")),
        signals: toml.parse(read("res/signal.toml")),
        db: JSON.parse(read("res/proxy/soya-express.segments.json")),
        free: 2, decel: 0.7,
    });
    assert.ok(result.rows.length > 0);
    for (const r of result.rows) {
        assert.ok(r.v1 < r.v0, `${r.track} ${r.sub}`);
        assert.ok(r.available > 0 && r.need > 0, `${r.track} ${r.sub}`);
    }
    // 閉そくの境界では、次の軌道回路の信号が停止のとき、手前より低い値になる
    assert.ok(result.rows.some((r) => r.track === "TKM_NHB2T" && r.v0 > r.v1));
    // 北港4番の終端は、止まる値と照査点の両方が出る
    assert.ok(result.rows.some((r) => r.track === "NHB4LT" && r.kind === "停止"));
    assert.ok(result.rows.some((r) => r.track === "NHB4LT" && r.kind.startsWith("照査")));
});
