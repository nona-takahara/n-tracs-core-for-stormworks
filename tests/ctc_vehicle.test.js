// CTCビークルのマイコン(pnpm ctc-vehicle)の確認。生成した Lua を動かし、画面の絵と要求の送信を調べる。
// 期待する絵は、res/ctc_panel.json と通信仕様から、ここで別に描く。実行方法: pnpm test:ctc-vehicle(Lua 5.3 が要る)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const { build, OUT } = require("../ctc_vehicle/build");
const { findLua } = require("../build/find_lua");

const { layout, panel, screens } = build();
const BLACK = "000000", WHITE = "ffffff", GRAY = "595959", GREEN = "00ff00", ORANGE = "ff7f00", RED = "ff0046", YELLOW = "ffd000", SIGNAL_GREEN = "00dc6e";

const toLua = (v) => Array.isArray(v) ? `{${v.map(toLua).join(",")}}`
    : v && typeof v === "object" ? `{${Object.entries(v).map(([k, x]) => `[${/^\d+$/.test(k) ? k : JSON.stringify(k)}]=${toLua(x)}`).join(",")}}` : JSON.stringify(v);

function simulate(scenes) {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ctc-")), "scenes.lua");
    fs.writeFileSync(file, `return ${toLua(scenes)}`);
    const text = execFileSync(findLua(), ["tests/ctc_vehicle_sim.lua", file, path.join(OUT, "scripts"), String(screens.length)],
        { cwd: path.join(__dirname, ".."), encoding: "utf8", maxBuffer: 1 << 30 });
    const result = scenes.map(() => ({ frames: [], dials: [] }));
    for (const line of text.trim().split("\n")) {
        const [kind, scene, ...rest] = line.split("\t");
        const r = result[scene - 1];
        if (kind === "status") r.status = [...rest.slice(0, 4).map((s) => s === "true"), Number(rest[4])];
        if (kind === "frame") r.frames.push({ calls: Number(rest[1]), pixels: rest[2].match(/.{6}/g) });
        if (kind === "lit") r.lit = rest[0].split(" ").map(Number);
        if (kind === "dial") r.dials.push(rest[1].split(" ").map(Number));
    }
    return result;
}

/** 状態(フィールドの名前 → 値)から、表示用チャンネルの30bitの値を作る */
function channels(state) {
    const used = new Set();
    const out = layout.addon_to_desk.map((channel) => {
        let value = 0;
        for (const item of channel.items) {
            const { prefix, fields } = layout.types[item.type];
            let bit = item.bit;
            for (const [field, width] of fields) {
                const key = [prefix, item.id, field].filter(Boolean).join(".");
                const v = key === "version" ? state.version ?? layout.version : state[key] || 0;
                assert.ok(v < 2 ** width, key);
                value += v * 2 ** (bit - 1);
                used.add(key);
                bit += width;
            }
        }
        return value;
    });
    for (const key of Object.keys(state)) assert.ok(used.has(key), `割り当てにない: ${key}`);
    return out;
}

const SEGMENTS = ["abcdef", "bc", "abged", "abgcd", "fgbc", "afgcd", "afgedc", "abc", "abcdefg", "abcdfg"];
const SEGMENT_DOTS = { a: [0, 1, 2], b: [2, 5, 8], c: [8, 11, 14], d: [12, 13, 14], e: [6, 9, 12], f: [0, 3, 6], g: [6, 7, 8] };

/** 状態から、期待する絵(x + y*幅 → 色)を描く。trains は 窓番号 → [運行番号, 状態]。online でなければ、すべて灰色 */
function expected(state, trains, online = true) {
    const pixels = Array(panel.width * panel.height).fill(BLACK);
    const get = (key) => online && state[key] || 0;
    const paint = (runs, color) => {
        for (const [x, y, w] of runs) for (let i = 0; i < w; i++) pixels[y * panel.width + x + i] = online ? color : GRAY;
    };
    paint(panel.white, WHITE);
    paint(panel.gray, GRAY);
    for (const t of panel.tracks) {
        const number = t.switches.reduce((n, s, i) => n + get(`switch.${s}.k`) * 3 ** i, 0);
        const color = get(`track.${t.id}.short`) ? RED : get(`track.${t.id}.locked`) ? YELLOW : WHITE;
        for (const p of t.parts) if (p.shown >> number & 1) paint(p.runs, p.lit >> number & 1 ? color : WHITE);
    }
    for (const s of panel.signals) {
        const aspect = Math.max(...s.ids.map((id) => get(`signal.${id}.aspect`) || get(`signal.${id}.proceed`)));
        if (aspect) paint(s.runs, aspect === 4 ? SIGNAL_GREEN : YELLOW);
    }
    for (const s of panel.switches) {
        if (get(`switch.${s.id}.k`) === 1) paint(s.normal, GREEN);
        if (get(`switch.${s.id}.k`) === 2) paint(s.reverse, ORANGE);
    }
    for (const d of panel.directions) paint(d.runs, d.ids.every((id) => get(`switch.${id}.k`) === d.k) ? GREEN : GRAY);
    // 点滅の消灯の間は、呼ぶ側で除く
    for (const a of panel.arc) paint(a.runs, !get(`arc.${a.id}.running`) ? GRAY : get(`arc.${a.id}.deadlock`) ? RED : GREEN);
    for (const w of panel.windows) {
        const [train, now] = online && trains[w.index] || [0, 0];
        const inside = (x, y) => { // 右向きにした窓の中での位置
            if (x < 0 || x > 11 || y < 0 || y > 6) return false;
            return x < 9 || (y >= x - 9 && y < 7 - (x - 9));
        };
        const lit = train > 0 && now > 0;
        const digits = lit ? String(train).padStart(2, "0") : "";
        for (let x = 0; x < 12; x++) for (let y = 0; y < 7; y++) {
            const u = w.right ? x : 11 - x;
            if (!inside(u, y)) continue;
            const edge = !(inside(u - 1, y) && inside(u + 1, y) && inside(u, y - 1) && inside(u, y + 1));
            const col = x - (w.right ? 0 : 3) - 1;
            const inked = col >= 0 && col % 4 < 3 && y >= 1 && y <= 5 && digits[Math.floor(col / 4)] !== undefined
                && [...SEGMENTS[digits[Math.floor(col / 4)]]].some((s) => SEGMENT_DOTS[s].includes(col % 4 + 3 * (y - 1)));
            const color = lit ? inked ? BLACK : [WHITE, "00ffff", "ffff00"][now - 1] : edge ? GRAY : BLACK;
            pixels[(w.y + y) * panel.width + w.x + x] = color;
        }
    }
    return pixels;
}

function compare(result, pixels, label) {
    result.frames.forEach((frame, i) => {
        const wrong = [];
        frame.pixels.forEach((color, n) => {
            const [x, y] = [n % 160 + i * 160, Math.floor(n / 160)];
            if (color !== pixels[y * panel.width + x]) wrong.push(`(${x},${y}) ${color} ≠ ${pixels[y * panel.width + x]}`);
        });
        assert.deepStrictEqual(wrong.slice(0, 5), [], `${label} 画面${i + 1}`);
    });
}

let seed = 1;
const random = (n) => (seed = seed * 48271 % 2147483647) % n;
/** すべてのフィールドを乱数で決めた状態。窓は1つずつ送るので、別に決める */
function randomState() {
    const state = {};
    for (const item of layout.addon_to_desk.flatMap((c) => c.items)) {
        const { prefix, fields } = layout.types[item.type];
        if (["version", "beat", "arc_window"].includes(item.type)) continue;
        for (const [field, width] of fields) {
            const limit = field === "k" ? 3 : field === "aspect" ? (width === 3 ? 5 : 4) : 2;
            state[[prefix, item.id, field].filter(Boolean).join(".")] = random(limit);
        }
    }
    for (const a of panel.arc) state[`arc.${a.id}.stalled`] = 0; // 点滅は別のテストで見る
    return state;
}

test("乱数の状態を、通信仕様のとおりに描く", () => {
    const scenes = [], wants = [];
    for (let n = 0; n < 30; n++) {
        const state = randomState();
        const trains = {};
        for (const w of panel.windows) {
            const now = random(4);
            trains[w.index] = [now ? 1 + random(99) : 0, now];
            scenes.push({ ticks: 6, send: channels({ ...state, "arc.window.index": w.index, "arc.window.train": trains[w.index][0], "arc.window.state": now }) });
        }
        // 窓番号が0と25以上なら、どの窓も変えない
        scenes.push({ ticks: 6, draw: true, send: channels({ ...state, "arc.window.index": n % 2 ? 0 : 25 + random(7), "arc.window.train": 99, "arc.window.state": 3 }) });
        wants.push([scenes.length - 1, state, trains]);
    }
    const results = simulate(scenes);
    for (const [i, state, trains] of wants) compare(results[i], expected(state, trains), `場面${i}`);
    console.log("矩形の描画回数(最大):", screens.map((s) => Math.max(...wants.map(([i]) => results[i].frames[s].calls))).join(" "));
});

test("ARCの記号は、進路の支障で点滅し、途中から見始めても拍子がそろう", () => {
    const at = (index) => ({ ticks: 6, draw: true, send: channels({ "arc.NHB.running": 1, "arc.NHB.stalled": 1, "arc.window.index": index }) });
    const [x, y] = panel.arc.find((a) => a.id === "NHB").runs[0];
    const lit = (first) => simulate(Array.from({ length: 48 - first }, (_, i) => at((first + i) % 24 + 1)))
        .map((r) => r.frames[Math.floor(x / 160)].pixels[y * 160 + x % 160] === GREEN);
    const whole = lit(0);
    // 6 tick ごとに見て、点灯6回と消灯6回をくり返す
    for (let i = 0; i + 6 < whole.length; i++) assert.notStrictEqual(whole[i], whole[i + 6]);
    // 最初の6 tick は、beat の反転を待っていることがある
    assert.deepStrictEqual(lit(7).slice(1), whole.slice(8));
});

test("通信が正常でなければ、灯を消して灰色にし、要求を送らない", () => {
    const state = randomState();
    const good = channels({ ...state, control: 0, "control.held": 0 });
    const press = { 1: [1], 2: [1, 5, 21], 3: [2], 4: [3], 5: [9] };
    const want = [1, 1 + 16 + 2 ** 20, 2, 4, 256];
    const results = simulate([
        { ticks: 12, send: good, press, trace: true },                                      // 0: 正常
        { ticks: 5, send: channels({ ...state, version: 1 }), press, trace: true, draw: true }, // 1: 版の不一致
        { ticks: 5, send: good },                                                           // 2: 復旧。前の押下は送らない
        { ticks: 5, send: good, raw: { 19: 0 }, press, trace: true, draw: true },           // 3: 1チャンネルだけ未書き込み
        { ticks: 55, send: good, stop: true },                                              // 4: beat が止まる
        { ticks: 6, send: good, stop: true, press, trace: true, draw: true },               // 5: 60 tick で通信断
    ]);
    assert.deepStrictEqual(results[0].dials.at(-1), want);
    assert.deepStrictEqual(results.map((r) => r.status.slice(0, 2)), [[true, false], [false, true], [true, false], [false, false], [true, false], [false, false]]);
    assert.ok(results.every((r) => r.status[4] === layout.version), "CTC_R01 には、いつも版を載せる");
    for (const i of [1, 3, 5]) {
        assert.deepStrictEqual(results[i].dials.at(-1), [0, 0, 0, 0, 0]);
        assert.deepStrictEqual(results[i].lit, [0, 0, 0, 0, 0]);
        compare(results[i], expected({}, {}, false), `場面${i}`);
    }
});

test("要求は、押している間だけ送る", () => {
    const send = channels({});
    const results = simulate([{ ticks: 12, send }, { ticks: 12, send, press: { 2: [4] }, trace: true }, { ticks: 6, send, trace: true }]);
    assert.deepStrictEqual(results[1].dials.map((d) => d[1]), Array(12).fill(8));
    assert.deepStrictEqual(results[2].dials.map((d) => d[1]), Array(6).fill(0));
});

test("割り当てにあるすべての要求が、1つずつ、その駅の Dial の決まったビットに出る", () => {
    const send = channels({});
    const wants = new Map(); // フィールドの名前 → [駅の番号, bit]
    layout.desk_to_addon.slice(1).forEach((channel, i) => channel.items.forEach((item) => {
        const { prefix, fields } = layout.types[item.type];
        fields.forEach(([field, width], n) => {
            assert.strictEqual(width, 1);
            wants.set([prefix, item.id, field].filter(Boolean).join(".") + (item.id ? "" : `@${channel.name}`), [i + 1, item.bit + n]);
        });
    }));
    // ARC の起動・停止と、トークンを外す要求(割り当ての版26180から)
    assert.deepStrictEqual(["HLT", "NHB", "TKM", "SNH", "NMC"].map((s) => [wants.get(`arc.${s}.request_start`), wants.get(`arc.${s}.request_stop`)]),
        [[[1, 4], [1, 5]], [[2, 22], [2, 23]], [[3, 22], [3, 23]], [[4, 19], [4, 20]], [[5, 10], [5, 11]]]);
    assert.deepStrictEqual(wants.get("token.HLT_NHB.clear"), [1, 6]);
    const list = [...wants];
    const results = simulate([{ ticks: 12, send }, ...list.map(([, [station, bit]]) => ({ ticks: 1, send, press: { [station]: [bit] }, trace: true }))]);
    list.forEach(([key, [station, bit]], n) => {
        const want = Array(5).fill(0);
        want[station - 1] = 2 ** (bit - 1);
        assert.deepStrictEqual(results[n + 1].dials, [want], key);
    });
});

test("インジケータは、組になるボタンと同じチャンネルで点く", () => {
    const stations = layout.desk_to_addon.slice(1);
    // 表示用の全フィールドを1つずつ立て、点くインジケータを、要求の名前から求めた期待と比べる
    const wants = new Map();
    const want = (key, value, station, bit) => wants.set(`${key}=${value}`, [station, bit]);
    stations.forEach((channel, station) => channel.items.forEach(({ type, id, bit }) => {
        if (type === "request") want(`signal.${id}.input`, 1, station, bit);
        if (type === "switch_request") { want(`switch.${id}.k`, 1, station, bit); want(`switch.${id}.k`, 2, station, bit + 1); }
        if (type === "arc_request") {
            want(`arc.${id}.running`, 1, station, bit);
            want(`arc.${id}.deadlock`, 1, station, bit + 1);
            want(`arc.${id}.stalled`, 1, station, bit + 1);
        }
    }));
    const cases = layout.addon_to_desk.flatMap((c) => c.items).filter((item) => item.type !== "version" && item.type !== "beat").flatMap((item) => {
        const { prefix, fields } = layout.types[item.type];
        return fields.flatMap(([field, width]) => Array.from({ length: field === "k" ? 2 : 2 ** width - 1 }, (_, i) => [[prefix, item.id, field].filter(Boolean).join("."), i + 1]));
    });
    const results = simulate([{ ticks: 12, send: channels({}) }, ...cases.map(([key, value]) => ({ ticks: 2, send: channels({ [key]: value }) }))]);
    assert.deepStrictEqual(results[0].lit, [0, 0, 0, 0, 0]);
    let count = 0;
    cases.forEach(([key, value], n) => {
        const lit = Array(5).fill(0);
        const at = wants.get(`${key}=${value}`);
        if (at) { lit[at[0]] = 2 ** (at[1] - 1); count++; }
        assert.deepStrictEqual(results[n + 1].lit, lit, `${key}=${value}`);
    });
    assert.strictEqual(count, wants.size);
});

test("取消のキーは、Capacitor で延ばして、その駅の reset のビットに足す", () => {
    const text = fs.readFileSync(path.join(OUT, "main.sw-net"), "utf8").replace(/\s+/g, " ");
    for (const { name, items } of layout.desk_to_addon.slice(1)) {
        const id = name.toLowerCase();
        const { bit } = items.find((item) => item.type === "reset");
        const hold = text.match(new RegExp(`inst CAPACITOR ${id}_reset_hold \\(charge_time=0, discharge_time=([\\d.]+)\\) : enable="${name} Reset" -> out=(\\w+)`));
        assert.ok(hold, name);
        assert.ok(hold[1] * 60 - 1 >= 6, "端数で1 tick短くなっても、アドオンの読取の周期(6 tick)に足りる");
        assert.ok(text.includes(`(count=1, offset=${bit}) : inc="${name} Request", in1=${hold[2]} -> out=${id}_buttons_out`), name);
        assert.ok(text.includes(`: inc=${id}_buttons_out, in1=link_ok_out -> out=${id}_gate_out`), name);
    }
});

test("操作権の3つの状態を見分ける", () => {
    const at = (control, held) => ({ ticks: 6, send: channels({ control, "control.held": held }) });
    assert.deepStrictEqual(simulate([at(1, 1), at(0, 1), at(0, 0)]).map((r) => r.status.slice(2, 4)), [[true, false], [false, true], [false, false]]);
});

test("書き出した XML を読み直しても、同じ結線になる", () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "ctc-"));
    const cli = path.join(__dirname, "../node_modules/storm-microcontroller-language/dist/cli/main.js");
    execFileSync(process.execPath, [cli, "xml2dsl", path.join(OUT, "NTRACS_CTC_Desk.xml"), "--out-dir", work]);
    const { stdout } = spawnSync(process.execPath, [cli, "compare-dsl", path.join(OUT, "project.json"), path.join(work, "project.json"), "--json"], { encoding: "utf8" });
    // 読み直すとスクリプトのファイル名だけが変わる。中身を比べ、ほかに違いがないことを見る
    const { matchedPairs, differences } = JSON.parse(stdout);
    const scripts = matchedPairs.map(({ a, b }) => [a.attributes.script_ref, b.attributes.script_ref]).filter(([a]) => a);
    assert.strictEqual(scripts.length, screens.length + 1 + 2 * (layout.desk_to_addon.length - 1));
    for (const [a, b] of scripts) assert.strictEqual(fs.readFileSync(path.join(work, b), "utf8"), fs.readFileSync(path.join(OUT, a), "utf8"));
    assert.strictEqual(differences.length, scripts.length, stdout.slice(-2000));
});
