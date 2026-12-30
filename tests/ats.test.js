// ATS の机上計算(pnpm ats)のテスト。代理の配線データを使う。
// 実行: pnpm test:ats
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const toml = require("toml");
const { brakingDistance, requiredDecel, entryRuns, checkRuns, lowerSteps } = require("../build/ats/braking");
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

test("半重複区間のある信号機は、停止の値がなくても、越えたら止まるまで制動する", () => {
    // 36 km/h で信号機に着く。空走 20 m + 62.5 m
    const steps = [[-100, 0, 36, "Yh"]];
    const [run] = entryRuns({ steps, grades: [], overlap: 100 }, 2, 0.8);
    assert.ok(Math.abs(run.stop - 82.5) < 3 && run.over < 0, String(run.stop));
    // 半重複区間も停止の値もなくても、制動は続ける
    const [open] = entryRuns({ steps: [[-200, -100, 72, "G"], [-100, 0, 36, "Yh"]], grades: [] }, 2, 0.8);
    assert.ok(open.noValue && open.over > 0, String(open.over));
    // 下り勾配では延びる
    assert.ok(entryRuns({ steps, grades: [[0, 500, -10]], overlap: 100 }, 2, 0.8)[0].stop > run.stop);
});

test("値が下がる区間ごとに、その速度で入った列車を別々に走らせる", () => {
    const steps = [[-500, -250, 72, "G"], [-250, -100, 36, "YY"], [-100, -10, 18, "T"], [-10, 0, 0, "R"]];
    const runs = entryRuns({ steps, grades: [] }, 2, 0.8);
    assert.deepStrictEqual(runs.map((r) => r.name), ["G", "YY", "T"]);
    // 36 km/h で -100 m から: 途中の 18 km/h まで落とし、停止の値でまた空走するので、停止限界を越える
    assert.ok(Math.abs(runs[1].over - 15.6) < 3, String(runs[1].over));
    // 18 km/h で -10 m から: 空走 10 m + 15.6 m が要るので、同じだけ越える
    assert.ok(Math.abs(runs[2].over - 15.6) < 3, String(runs[2].over));
});

test("半重複区間があれば、その終わりまでに止まれればよい", () => {
    const steps = [[-100, -10, 18, "T"], [-10, 0, 0, "R"]];
    const [run] = entryRuns({ steps, grades: [], overlap: 100 }, 2, 0.8);
    assert.ok(run.stop > 0 && run.over < 0, JSON.stringify([run.stop, run.over]));
});

test("照査点には、直前の照査速度で着いた列車を走らせる", () => {
    const data = { steps: [[-100, 0, 30, "YY"]], grades: [], checks: [{ name: "a", x: -60, over: 25 }, { name: "b", x: -10, over: 10 }] };
    const runs = checkRuns(data, 2, 0.8);
    assert.deepStrictEqual(runs.map((r) => r.v0), [30, 25]);
    // 25 km/h は、空走 13.9 m + 30.1 m
    assert.ok(Math.abs(runs[1].stop - 34) < 3, String(runs[1].stop));
});

test("距離は刻みに丸めない", () => {
    // 36 km/h: 空走 20 m + 62.5 m
    const [run] = entryRuns({ steps: [[-100.3, 0, 36, "Yh"]], grades: [], overlap: 100 }, 2, 0.8);
    assert.ok(Math.abs(run.stop - 82.5) < 1e-6, String(run.stop));
});

test("h の付く値は、h のない値に下げてまとめる", () => {
    const speeds = { Gh: 112, G: 100, Yh: 60, Y: 50 };
    const steps = [[-300, -200, 112, "Gh"], [-200, -100, 60, "Yh"], [-100, 0, 50, "Y"]];
    assert.deepStrictEqual(lowerSteps(steps, speeds), [[-300, -200, 100, "G"], [-200, 0, 50, "Y"]]);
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
