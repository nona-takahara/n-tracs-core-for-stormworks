// CTCビークルのマイコンを組み立てる。使い方: pnpm ctc-vehicle
// res/ctc_layout.json(通信の割り当て)と res/ctc_panel.json(画面の絵)から、画面ごとのデータと結線を作り、
// storm-mcl で Stormworks のマイコンの XML にする。出力は dist/ctc_vehicle/。設計は docs/usage/ctc-vehicle.md
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "dist/ctc_vehicle");
const LUA_LIMIT = 8192; // Lua ノード1個の文字数の上限(storm-mcl spec LUA)
const NAME = "NTRACS_CTC_Desk";
const LINK_BOOL = 32; // request.lua が通信正常を受け取るオンオフのチャンネル
// 取消のキースイッチは1 tickで切れる。アドオンの読取は6 tickに1回なので、Capacitor で約12 tickに延ばす(端数で1 tick短くなっても足りる)
const RESET_HOLD = 0.2; // 秒

/** フィールドの名前 → 場所の番号(screen.lua の field が読む形) */
function fieldRefs(layout) {
    const refs = new Map();
    layout.addon_to_desk.forEach((channel, i) => {
        for (const item of channel.items) {
            const { prefix, fields } = layout.types[item.type];
            let bit = item.bit;
            for (const [field, width] of fields) {
                const key = [prefix, item.id, field].filter(Boolean).join(".");
                if (width <= 7) refs.set(key, (i + 1) * 256 + (bit - 1) * 8 + width);
                bit += width;
            }
        }
    });
    return refs;
}

/** 横に続く画素の並び [x, y, 幅] を、重なってよい矩形の並び [x, y, 幅, 高さ] にまとめる。大きいものから取る */
function toRects(runs) {
    const dots = new Set();
    for (const [x, y, w] of runs) for (let i = 0; i < w; i++) dots.add((x + i) * 1000 + y);
    const left = new Set(dots);
    const has = (x, y) => dots.has(x * 1000 + y);
    const best = [];
    for (const dot of dots) {
        const [x, y] = [Math.floor(dot / 1000), dot % 1000];
        let limit = Infinity;
        for (let h = 1; has(x, y + h - 1); h++) {
            let w = 0;
            while (w < limit && has(x + w, y + h - 1)) w++;
            limit = w;
            best.push([x, y, w, h]);
        }
    }
    const news = ([x, y, w, h]) => {
        let n = 0;
        for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) n += left.has((x + i) * 1000 + y + j);
        return n;
    };
    const out = [];
    let pool = best.map((r) => ({ r, n: r[2] * r[3] })).sort((a, b) => b.n - a.n);
    while (left.size) {
        // 前に数えた値は上限なので、数え直した値が次の上限以上なら、それが最大
        const top = pool.shift();
        top.n = news(top.r);
        if (!top.n) continue;
        if (pool.length && top.n < pool[0].n) {
            let at = pool.findIndex((p) => p.n <= top.n);
            if (at < 0) at = pool.length;
            pool.splice(at, 0, top);
            continue;
        }
        const [x, y, w, h] = top.r;
        for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) left.delete((x + i) * 1000 + y + j);
        out.push(top.r);
    }
    return out;
}

const digit = (v) => String.fromCharCode(v + 35 >= 92 ? v + 36 : v + 35);
/** 矩形の並びを、screen.lua の rects が読む文字列にする */
const encodeRects = (runs, x0) => JSON.stringify(toRects(runs).flatMap(([x, y, w, h]) => {
    const parts = [];
    for (let i = 0; i < w; i += 80) parts.push([x - x0 + i, y, Math.min(80, w - i), h]);
    return parts;
}).map(([x, y, w, h]) => [Math.floor(x / 80) + 2 * Math.floor(y / 80), x % 80, y % 80, w, h].map(digit).join("")).join(""));

/** 画面1枚ぶんの絵のデータ */
function screenData(panel, layout, refs, number) {
    const [x0, x1] = [number * panel.screen, (number + 1) * panel.screen];
    const clip = (runs) => runs.map(([x, y, w]) => [Math.max(x, x0), y, Math.min(x + w, x1) - Math.max(x, x0)]).filter((r) => r[2] > 0);
    const ref = (key) => {
        if (!refs.has(key)) throw new Error(`通信の割り当てに ${key} がありません`);
        return refs.get(key);
    };
    const list = (items) => `{${items.join(",")}}`;
    const here = (items) => items.map((item) => ({ ...item, runs: clip(item.runs) })).filter((item) => item.runs.length);

    const tracks = panel.tracks.map((t) => ({ ...t, parts: here(t.parts) })).filter((t) => t.parts.length).map((t) => list([
        ref(`track.${t.id}.short`), refs.get(`track.${t.id}.locked`) || 0, // 駅間には鎖錠のフィールドがない
        list(t.switches.map((s) => ref(`switch.${s}.k`))),
        ...t.parts.map((p) => list([p.shown, p.lit, encodeRects(p.runs, x0)])),
    ]));
    const aspect = (id) => refs.get(`signal.${id}.aspect`) || ref(`signal.${id}.proceed`);
    const lamps = [
        ...here(panel.signals).map((s) => list([0, encodeRects(s.runs, x0), ...s.ids.map(aspect)])),
        ...panel.switches.flatMap((s) => here([{ runs: s.normal, kind: 1 }, { runs: s.reverse, kind: 2 }])
            .map((l) => list([l.kind, encodeRects(l.runs, x0), ref(`switch.${s.id}.k`)]))),
    ];
    const directions = here(panel.directions).map((d) => list([d.k, encodeRects(d.runs, x0), ...d.ids.map((id) => ref(`switch.${id}.k`))]));
    const arc = here(panel.arc).map((a) => list([encodeRects(a.runs, x0), ...["running", "deadlock", "stalled"].map((f) => ref(`arc.${a.id}.${f}`))]));
    const windows = panel.windows.filter((w) => w.x >= x0 && w.x < x1).map((w) => list([w.index, w.x - x0, w.y, w.right]));
    return [
        `CHANNELS = ${layout.addon_to_desk.length}`,
        `WINDOW_FIELDS = ${list(["index", "train", "state"].map((f) => ref(`arc.window.${f}`)))}`,
        `BASE = ${list([panel.white, panel.gray].map((runs) => encodeRects(clip(runs), x0)))}`,
        `TRACKS = ${list(tracks)}`, `LAMPS = ${list(lamps)}`, `DIRECTIONS = ${list(directions)}`, `ARC = ${list(arc)}`, `WINDOWS = ${list(windows)}`,
    ].join("\n") + "\n";
}

// 要求のフィールド → 同じチャンネルで点けるインジケータの [点灯する値, 表示用のフィールド...]。ないものは点灯しない
const INDICATOR_FIELDS = {
    "signal.request": [1, "input"],
    "switch.request_normal": [1, "k"],
    "switch.request_reverse": [2, "k"],
    "arc.request_start": [1, "running"],
    "arc.request_stop": [1, "deadlock", "stalled"],
};

/** 1駅ぶんのインジケータ。bit → [点灯する値, 場所の番号...] */
function indicators(layout, channel, refs) {
    const out = {};
    for (const item of channel.items) {
        const { prefix, fields } = layout.types[item.type];
        fields.forEach(([field], i) => {
            const [value, ...names] = INDICATOR_FIELDS[`${prefix}.${field}`] || [];
            if (!names.length) return;
            out[item.bit + i] = [value, ...names.map((name) => {
                const key = `${prefix}.${item.id}.${name}`;
                if (!refs.has(key)) throw new Error(`通信の割り当てに ${key} がありません`);
                return refs.get(key);
            })];
        });
    }
    return out;
}

const indicatorData = (items) => `INDICATORS = {${Object.entries(items).map(([bit, v]) => `[${bit}]={${v.join(",")}}`).join(",")}}\n`;

/** src/<name>.lua と生成したデータをまとめて縮め、dist/ctc_vehicle/scripts/<output>.lua に置く */
function buildScript(name, output, data) {
    const dir = path.join(OUT, "work", output);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ["channel.lua", `${name}.lua`]) fs.copyFileSync(path.join(__dirname, "src", f), path.join(dir, f));
    if (data) fs.writeFileSync(path.join(dir, `${name}_data.lua`), data);
    const cli = path.join(ROOT, "node_modules/storm-lua-minify/dist/cli.js");
    execFileSync(process.execPath, [cli, "--global-renaming", "--constant-optimizations", "--runtime-profile", "stormworks", "--required-whitespace", "space", path.join(dir, `${name}.lua`)], { cwd: dir, stdio: "pipe" });
    const script = fs.readFileSync(path.join(dir, `${name}.min.lua`), "utf8").replace(/\s*--\[\[\s*\/\/# sourceMappingURL=.*\s*\]\]\s*$/, "");
    if (script.length > LUA_LIMIT || /[^\x00-\x7f]/.test(script)) throw new Error(`${output}: ${script.length} 字。${LUA_LIMIT} 字以内の ASCII にしてください`);
    fs.writeFileSync(path.join(OUT, "scripts", `${output}.lua`), script);
    return script.length;
}

/** 入出力ポート。[名前, 種類, 説明, x, y]。位置を変えると車両の再結線が要るので、増やすときは空いている所へ足す */
function portsOf(layout, screens) {
    const place = (items, kind, x, y0, columns, note) => items.map((name, i) => [name, kind, note(name, i), x + (i % columns), y0 - Math.floor(i / columns)]);
    const receive = layout.addon_to_desk.map((c) => c.name);
    const send = layout.desk_to_addon.map((c) => c.name);
    const stations = (suffix) => send.slice(1).map((name) => `${name} ${suffix}`);
    return [
        // 数値とオンオフ: 上の4段が受信、その下が送信
        ...place(receive, "number_in", 0, 5, 6, (n) => `Keypad ${n}`),
        ...place(send, "number_out", 0, 1, 6, (n) => `Dial ${n}`),
        ...place(stations("Reset"), "boolean_in", 0, 0, 6, (n) => `Station reset key for ${n.split(" ")[0]}. A 1-tick pulse is enough`),
        // 映像と複合: 数値とは別の層なので、同じマスに重ねて置ける
        ...place(screens.map((i) => `Screen ${i + 1}`), "video_out", 0, 5, 6, (n, i) => `160x96 monitor, no. ${i + 1} from the left`),
        ...place(stations("Request"), "composite_in", 0, 3, 6, (n) => `On/Off ch n = bit n of ${n.split(" ")[0]}, while pressed`),
        ...place(stations("Indicator"), "composite_out", 0, 2, 6, (n) => `On/Off ch n = indicator paired with the button of bit n of ${n.split(" ")[0]}`),
        ...place(["CTC Status"], "composite_out", 0, 0, 6, () => "On/Off ch1 = link OK, ch2 = version mismatch, ch3 = this desk has control, ch4 = another desk has control"),
    ];
}

const resetBit = (layout, name) => layout.desk_to_addon.find((c) => c.name === name).items.find((item) => item.type === "reset").bit;

function netlist(layout, screens, ports) {
    const type = { boolean_in: "in boolean", number_in: "in number", number_out: "out number", composite_out: "out composite", video_out: "out video", composite_in: "in composite" };
    const receive = layout.addon_to_desk.map((c) => c.name);
    const [common, ...stations] = layout.desk_to_addon.map((c) => c.name);
    const id = (name) => name.toLowerCase();
    return `# ctc_vehicle/build.js が作るファイル。直接編集しない
module main
${ports.map(([name, kind]) => `  port ${type[kind].split(" ")[0]} "${name}" : ${type[kind].split(" ")[1]}`).join("\n")}

  # --- 受信: Keypad の値を1本の複合信号にまとめ、link が読み取り・版・beat を確かめる ---
  inst COMPOSITE_WRITE_NUMBER received (count=${receive.length}, offset=1) : ${receive.map((n, i) => `in${i + 1}="${n}"`).join(", ")} -> out=received_out
  inst LUA link (script_ref="scripts/link.lua") : composite=received_out -> composite=link_out
  inst COMPOSITE_READ_BOOLEAN link_ok (channel=1) : composite=link_out -> out=link_ok_out
  inst COMPOSITE_READ_BOOLEAN version_mismatch (channel=2) : composite=link_out -> out=version_mismatch_out
  inst COMPOSITE_READ_BOOLEAN control (channel=3) : composite=link_out -> out=control_out
  inst COMPOSITE_READ_BOOLEAN control_other (channel=4) : composite=link_out -> out=control_other_out
  inst COMPOSITE_WRITE_BOOLEAN status (count=4, offset=1) : in1=link_ok_out, in2=version_mismatch_out, in3=control_out, in4=control_other_out -> out="CTC Status"

  # --- 画面: 左から順に1枚ずつ。link の出力をそのまま読む ---
${screens.map((i) => `  inst LUA screen_${i + 1} (script_ref="scripts/screen_${i + 1}.lua") : composite=link_out -> video="Screen ${i + 1}"`).join("\n")}

  # --- インジケータ: 1駅に1つ。同じチャンネルのボタンと同じパネルに置けるように、操作用チャンネルの bit に合わせて出す ---
${stations.map((n) => `  inst LUA ${id(n)}_indicator (script_ref="scripts/indicator_${id(n)}.lua") : composite=link_out -> composite="${n} Indicator"`).join("\n")}

  # --- 要求の送信: 1駅に1組。取消のキーを延ばして足し、通信が正常な間だけ、押された要求を Dial へ出す ---
  inst COMPOSITE_READ_NUMBER ${id(common)}_value (channel=32) : composite=link_out -> out="${common}"
${stations.map((n) => `  inst CAPACITOR ${id(n)}_reset_hold (charge_time=0, discharge_time=${RESET_HOLD}) : enable="${n} Reset" -> out=${id(n)}_reset_out
  inst COMPOSITE_WRITE_BOOLEAN ${id(n)}_reset (count=1, offset=${resetBit(layout, n)}) : inc="${n} Request", in1=${id(n)}_reset_out -> out=${id(n)}_buttons_out
  inst COMPOSITE_WRITE_BOOLEAN ${id(n)}_gate (count=1, offset=${LINK_BOOL}) : inc=${id(n)}_buttons_out, in1=link_ok_out -> out=${id(n)}_gate_out
  inst LUA ${id(n)}_request (script_ref="scripts/request.lua") : composite=${id(n)}_gate_out -> composite=${id(n)}_request_out
  inst COMPOSITE_READ_NUMBER ${id(n)}_value (channel=1) : composite=${id(n)}_request_out -> out="${n}"`).join("\n")}
end
`;
}

function project(ports, version) {
    return {
        formatVersion: "stormworks-project-json-v11", sourceName: `${NAME}.xml`, name: "N-TRACS CTC Desk",
        description: `N-TRACS in-game CTC desk. Channel layout version ${version}`, width: 6, length: 6,
        icon: Array(16).fill("................"),
        nodes: ports.map(([label, type, description, x, y]) => ({ id: label, type, label, description, nodePosition: { x, y } })),
        submodule: { name: "main", relativePath: "main.sw-net" }, warnings: [],
    };
}

function storm(...args) {
    const dir = path.join(ROOT, "node_modules/storm-microcontroller-language");
    const bin = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).bin;
    return execFileSync(process.execPath, [path.join(dir, typeof bin === "string" ? bin : bin["storm-mcl"]), ...args], { encoding: "utf8" });
}

function build() {
    const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, "res", f), "utf8"));
    const [layout, panel] = [read("ctc_layout.json"), read("ctc_panel.json")];
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(path.join(OUT, "scripts"), { recursive: true });

    const refs = fieldRefs(layout);
    const screens = [...Array(panel.width / panel.screen).keys()];
    const sizes = { link: buildScript("link", "link", `CHANNELS = ${layout.addon_to_desk.length}\nVERSION = ${layout.version}\n`), request: buildScript("request", "request") };
    for (const channel of layout.desk_to_addon.slice(1)) {
        const output = `indicator_${channel.name.toLowerCase()}`;
        sizes[output] = buildScript("indicator", output, indicatorData(indicators(layout, channel, refs)));
    }
    for (const i of screens) sizes[`screen_${i + 1}`] = buildScript("screen", `screen_${i + 1}`, screenData(panel, layout, refs, i));
    for (const [name, size] of Object.entries(sizes)) console.log(`${name}: ${size} / ${LUA_LIMIT} 字`);

    const ports = portsOf(layout, screens);
    const file = path.join(OUT, "project.json");
    fs.writeFileSync(path.join(OUT, "main.sw-net"), netlist(layout, screens, ports));
    fs.writeFileSync(file, JSON.stringify(project(ports, layout.version), null, 2) + "\n");
    console.log(storm("layout-dsl", file, "--force"));
    console.log(storm("typecheck-dsl", file));
    console.log(storm("dsl2xml", file, "--out", path.join(OUT, `${NAME}.xml`)));
    return { layout, panel, screens };
}

if (require.main === module) build();
module.exports = { build, fieldRefs, OUT };
