// 画面の状態を、アドオン(src/n_tracs_soyabridge/web_ctc.lua)が送るキーと値のまま持って、図に反映する。
//   track.<id>.short / .locked (0,1)  track.<id>.arc (運行番号。0 はなし)
//   switch.<id>.k (0 不明、1 定位、2 反位)
//   signal.<id>.aspect (0〜4)  signal.<id>.input (0,1)
// 次の2つは、アドオンがまだ送らないので仮のキー
//   arc.<窓の番号>.state (0 要求なし、1 待ち、2 要求済み、3 鎖錠済み)  arc.<窓の番号>.train (運行番号)
//   arc.<駅>.state (0 ARC 制御なし、1 制御中、2 デッドロック、3 要求進路の支障)
// サーバーができたら、受け取った値を ctc.apply() に渡せばよい。今は画面の操作で仮の値を入れる。
const state = {};
const $ = (s, from = document) => [...from.querySelectorAll(s)];
const map = document.getElementById("map");
const value = (key, fallback = 0) => state[key] ?? fallback;

/** 分岐器のある軌道回路ごとに、点ける区切り。幹の側から、開通している向きへたどる。不明(0)なら両側をたどる */
function lit() {
    return Object.fromEntries(Object.entries(DATA.graph).map(([track, { seeds, links }]) => {
        const found = new Set(seeds);
        for (let grew = true; grew;) {
            grew = false;
            for (const [a, b, id, leg] of links) {
                const k = id ? value(`switch.${id}.k`) : 0;
                if (k !== 0 && k !== (leg === "normal" ? 1 : 2)) continue;
                for (const [from, to] of [[a, b], [b, a]]) if (found.has(from) && !found.has(to)) { found.add(to); grew = true; }
            }
        }
        return [track, found];
    }));
}

function render() {
    const open = lit();
    for (const el of $("[data-track]", map)) {
        const id = el.dataset.track;
        // 開通していない側の区切りは点けない
        const on = el.dataset.piece === undefined || !open[id] || open[id].has(Number(el.dataset.piece));
        el.classList.toggle("locked", on && !!value(`track.${id}.locked`));
        el.classList.toggle("short", on && !!value(`track.${id}.short`));
    }
    for (const el of $("[data-arc]", map)) {
        const id = el.dataset.arc;
        const train = value(`track.${id}.arc`);
        el.textContent = train ? String(train).padStart(2, "0") : "";
        map.querySelector(`[data-plate="${id}"]`).style.display = train ? "inline" : "none";
    }
    for (const el of $("[data-route]", map)) {
        const open = el.dataset.route.split(" ").find((id) => value(`signal.${id}.aspect`));
        el.textContent = open ? open.replace(/^.*?(?=\d+\D*$)|\D+$/g, "") : "";
    }
    for (const el of $("[data-switch]", map)) {
        const k = value(`switch.${el.dataset.switch}.k`);
        // 開通方向が分からないときは、どちらも切る。名前の色を変えるなど、異常の表示にはしない
        if (el.dataset.leg) el.classList.toggle("closed", k === 0 || k === (el.dataset.leg === "normal" ? 2 : 1));
    }
    for (const el of $("[data-lever]", map)) {
        const levers = el.dataset.lever.split(" ");
        const aspect = Math.max(...levers.map((id) => value(`signal.${id}.aspect`)));
        el.classList.toggle("on", aspect > 0);
        el.classList.toggle("input", levers.some((id) => value(`signal.${id}.input`)));
        if (el.classList.contains("lamp")) for (let a = 1; a <= 4; a++) el.classList.toggle(`a${a}`, aspect === a);
    }
    for (const el of $("[data-window]", map)) {
        const s = value(`arc.${el.dataset.window}.state`);
        for (let i = 1; i <= 3; i++) el.classList.toggle(`s${i}`, s === i);
        const train = value(`arc.${el.dataset.window}.train`);
        el.querySelector("text").textContent = s ? String(train).padStart(2, "0") : "";
    }
    for (const el of $("[data-arcst]", map)) {
        const s = value(`arc.${el.dataset.arcst}.state`);
        for (let i = 1; i <= 3; i++) el.classList.toggle(`s${i}`, s === i);
    }
    for (const b of $("#directions button")) {
        const k = value(`switch.${b.dataset.id}.k`);
        b.textContent = `${b.dataset.id}: ${["不明", "定位", "反位"][k]}`;
    }
}

const ctc = {
    state,
    apply(facts) {
        Object.assign(state, facts);
        render();
    },
    reset() {
        for (const key in state) delete state[key];
        for (const el of $("[data-switch]", map)) state[`switch.${el.dataset.switch}.k`] = 1;
        for (const id of DATA.directions) state[`switch.${id}.k`] = 1;
        for (const el of $("[data-arcst]", map)) state[`arc.${el.dataset.arcst}.state`] = 1;
        render();
    },
};
window.ctc = ctc;

// ---- 画面の操作(仮の値を入れる) ----
const next = (list, v) => list[(list.indexOf(v) + 1) % list.length];
map.addEventListener("click", (e) => {
    const d = e.target.dataset;
    const win = e.target.closest("[data-window]")?.dataset.window;
    if (win) {
        const key = `arc.${win}.state`;
        ctc.apply({ [key]: (value(key) + 1) % 4, [`arc.${win}.train`]: value(`arc.${win}.train`, 12) });
    } else if (d.arcst) {
        const key = `arc.${d.arcst}.state`;
        ctc.apply({ [key]: (value(key) % 3) + 1 });
    } else if (d.lever) {
        // まとめた名前は、1つずつ順に開通させる
        const levers = d.lever.split(" ");
        if (e.shiftKey) return ctc.apply({ [`signal.${levers[0]}.input`]: 1 - value(`signal.${levers[0]}.input`) });
        const steps = levers.flatMap((id) => DATA.aspects[id].slice(1).map((a) => [id, a]));
        const now = steps.findIndex(([id, a]) => value(`signal.${id}.aspect`) === a);
        const change = Object.fromEntries(levers.map((id) => [`signal.${id}.aspect`, 0]));
        if (steps[now + 1]) change[`signal.${steps[now + 1][0]}.aspect`] = steps[now + 1][1];
        ctc.apply(change);
    } else if (d.switch) {
        const key = `switch.${d.switch}.k`;
        ctc.apply({ [key]: next([1, 2, 0], value(key)) });
    } else if (d.track) {
        const [l, s] = [`track.${d.track}.locked`, `track.${d.track}.short`];
        const now = value(s) ? 2 : value(l) ? 1 : 0;
        const to = (now + 1) % 3;
        ctc.apply({ [l]: to === 1 ? 1 : 0, [s]: to === 2 ? 1 : 0 });
    }
});

/** 見た目を確かめるための例。実際の連動の結果ではない */
function sample() {
    ctc.reset();
    const facts = {};
    const track = (ids, key) => ids.forEach((id) => (facts[`track.${id}.${key}`] = 1));
    track(["NHB5LT", "NHB_TKM2T", "TKM_NHB3T", "SNH1RT"], "short");
    track(["NHB21T", "NHB22AT", "NHB_TKM1T"], "locked");
    Object.assign(facts, {
        "signal.NHB5R.aspect": 4, "signal.NHB5R.input": 1,
        "signal.NHB_TKM1.aspect": 2, "signal.NHB_TKM3.aspect": 2, "signal.NHB_TKM4.aspect": 4,
        "signal.NHB_TKM5.aspect": 4, "signal.TKM_NHB1.aspect": 4, "signal.TKM_NHB4.aspect": 2,
        "signal.NHB12L.aspect": 1,
        "switch.TKM23.k": 2,
        "track.NHB5LT.arc": 12, "track.NHB_TKM2T.arc": 23, "track.TKM_NHB3T.arc": 24,
        "arc.1.state": 1, "arc.1.train": 12, "arc.3.state": 2, "arc.3.train": 23, "arc.4.state": 3, "arc.4.train": 24,
    });
    ctc.apply(facts);
}

function zoom(z) {
    const [, , w, h] = DATA.view;
    const scale = z === "fit" ? Math.min(1, document.getElementById("scroll").clientWidth / w) : Number(z);
    map.setAttribute("width", w * scale);
    map.setAttribute("height", h * scale);
    // 線は画面上の太さを保つ。全線表示は図が小さいので、太くしすぎない
    map.style.setProperty("--k", Math.min(2, 1 / scale));
}
for (const b of $("#zoom button")) b.onclick = () => zoom(b.dataset.zoom);
for (const j of DATA.jumps) {
    const b = document.createElement("button");
    b.textContent = j.code;
    b.onclick = () => {
        const box = document.getElementById("scroll");
        const scale = map.getAttribute("width") / DATA.view[2];
        box.scrollTo({ left: (j.x - DATA.view[0]) * scale - box.clientWidth / 2, behavior: "smooth" });
    };
    document.getElementById("jumps").append(b);
}
for (const id of DATA.directions) {
    const b = document.createElement("button");
    b.dataset.id = id;
    b.onclick = () => ctc.apply({ [`switch.${id}.k`]: next([1, 2, 0], value(`switch.${id}.k`)) });
    document.getElementById("directions").append(b);
}
document.getElementById("sample").onclick = sample;
document.getElementById("clear").onclick = ctc.reset;
zoom(0.5);
sample();
