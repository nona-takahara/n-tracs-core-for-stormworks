// 場面ごとに、本番の連動ロジックから ATS の値を読み、下がる所と照査点で、止まる・落とすのに要る距離を調べる。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { findLua } = require("../find_lua");
const { readPlan } = require("./plan");
const { buildScenes } = require("./scenes");
const { createGeometry, layout, steps, ahead, STOP_MAX } = require("./profile");
const { requiredDecel, gradedDistance } = require("./braking");
const { formatKilometer } = require("../diagram/mileage");

const fine = (v) => Math.round(v * 100) / 100; // 距離[m]は 0.01 m まで持つ
const APPROACH = 3000; // 停止限界の手前、この距離[m]から走らせる

const ROOT = path.join(__dirname, "..", "..");

/** sim.lua を動かして、場面の通り道の各軌道回路で、sub track が受ける行の名前を読む */
function simulate(plan, scenes) {
    const lua = findLua();
    if (!lua) throw new Error("Lua 5.3 が見つかりません");
    const run = (cmd, args, opt) => {
        const p = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28, ...opt });
        if (p.error || p.status !== 0) throw new Error(`${args.join(" ")} に失敗しました: ${p.error?.message || p.stderr.trim()}`);
        return p.stdout;
    };
    run(process.execPath, ["tests/gen_res.js"]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ats-"));
    try {
        const planFile = path.join(dir, "plan.lua");
        const sceneFile = path.join(dir, "scenes.txt");
        fs.writeFileSync(planFile, plan.lua);
        fs.writeFileSync(sceneFile, scenes.map((s) => [s.id, s.direction === "right" ? "R" : "L", s.levers.join(" "), s.tracks.join(" "), s.ahead.join(" ")].join("|")).join("\n") + "\n");
        const out = run(lua, ["build/ats/sim.lua", planFile, sceneFile]);
        const values = new Map();
        const closed = [];
        for (const line of out.split("\n")) {
            const f = line.split(" ");
            if (f[0] === "closed") closed.push({ scene: Number(f[1]), signal: f[2] });
            else if (f[0] === "v") values.set(`${f[1]} ${f[2]} ${f[3]}`, { normal: f[4], tripped: f[5] });
        }
        return { values, closed };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function analyze({ project, signals, db, free, decel, grades = null }) {
    const plan = readPlan(project);
    const { scenes, topology } = buildScenes(signals);
    const geometry = createGeometry(db, project, topology, signals, grades);
    const { values, closed } = simulate(plan, scenes);
    const rows = new Map();
    const notes = new Set();
    const unguarded = new Map();
    const silent = new Map();
    for (const name of new Set(closed.map((c) => c.signal))) notes.add(`${name} は、列車が発点にいても開かない場面があります(その場面の値は、停止の場合のものです)`);

    const approaches = new Map();
    // 通り道の勾配を、位置 at を 0 にして並べる
    const gradesFrom = (route, at, lo, hi) => {
        const out = [];
        for (const t of route) for (const [a, b, g] of t.grades) {
            const [from, to, v] = [fine(t.start + a - at), fine(t.start + b - at), Math.round(g)];
            if (to <= lo || from >= hi || !v) continue;
            const last = out.at(-1);
            if (last && last[2] === v && last[1] === from) last[1] = to;
            else out.push([from, to, v]);
        }
        return out;
    };

    const add = (scene, row, at, list, route) => {
        const grades = gradesFrom(route, at, 0, 3000);
        // 停止する行は、半重複区間の終わりまで使える
        const extra = row.v1 === 0 ? Math.round(geometry.overlap(route.at(-1).id, ahead(scene, signals), scene.direction).length) : 0;
        if (extra) row = { ...row, available: row.available + extra, toLimit: row.toLimit + extra };
        // 通り道の先にある壁。停止限界とまとめずに、何であるかを書く
        const wall = geometry.overlap(route.at(-1).id, ahead(scene, signals), scene.direction).length >= 1 ? `半重複区間の端(${route.at(-1).id} の終わり)` : scene.stop ? `信号機 ${scene.stop}` : `${route.at(-1).id} の終端`;
        const need = gradedDistance(row.v0, row.v1, free, decel, grades);
        const full = { ...row, wall, need, margin: row.available - need, required: requiredDecel(row.v0, row.v1, free, row.available), grades, stop: scene.stop, route: scene.signals.join(" → ") };
        // 同じ境界と速度の組は、使える距離がいちばん短い場面を残す
        const key = [full.direction, full.kind, full.track, full.sub, full.v0, full.v1].join("|");
        const old = rows.get(key);
        const count = (old?.scenes ?? 0) + 1;
        const worst = !old || full.available < old.available - 0.05;
        // 図に使う、この場面の値の段と軌道回路。位置は境界からの距離[m]
        if (worst) full.chart = {
            steps: list.map((s) => [Math.round(s.from - at), Math.round(s.to - at), s.h0]),
            tracks: route.map((t) => [Math.round(t.start - at), Math.round(t.start + t.length - at), t.id]),
        };
        rows.set(key, { ...(worst ? full : old), scenes: count });
    };

    for (const scene of scenes) {
        const route = layout(scene, signals, geometry);
        const direction = scene.direction === "right" ? "下り(R)" : "上り(L)";
        const valueAt = (tripped) => (track, index, sub) => {
            const raw = values.get(`${scene.id} ${index + 1} ${sub}`);
            const name = raw && (tripped ? raw.tripped : raw.normal);
            if (!name || name === "-") return null;
            const row = plan.sends.get(track).rows.get(name);
            const v = plan.values(plan.sends.get(track).kind, row.cells.get(sub));
            return v && { name: row.cells.get(sub), h0: v[0] };
        };
        const profile = steps(route, valueAt(false));
        for (const m of profile.missing) {
            const key = `${m.track} ${m.sub}`;
            silent.set(key, Math.max(silent.get(key) ?? 0, m.length));
        }
        const list = profile.steps;
        const last = list.at(-1);
        // 停止へ向かう通り道。停止させる信号機があるか、終端で停止の値が出るもの
        if (last && (scene.stop || last.h0 === 0)) {
            const stop = scene.stop ?? "(通り道の終わり)";
            const rel = (v) => fine(v - profile.end);
            const steps = list.filter((s) => rel(s.to) > -APPROACH).map((s) => [Math.max(-APPROACH, rel(s.from)), rel(s.to), s.h0, s.name]);
            const beyondSignal = geometry.overlap(route.at(-1).id, ahead(scene, signals), scene.direction);
            const overlap = fine(beyondSignal.length);
            const grades = [...gradesFrom(route, profile.end, -APPROACH, 0), ...beyondSignal.grades.map(([a, b, g]) => [fine(a), fine(b), Math.round(g)]).filter((x) => x[2])];
            const track = route.at(-1).id;
            // 通り道の照査点のうち、越えると停止の値になるもの。進む順
            const checks = [];
            for (const t of route) for (const check of plan.sends.get(t.id)?.checks || []) {
                if (check.toward !== (scene.direction === "right" ? "R" : "L")) continue;
                const local = t.locateCheck(check.at);
                const piece = local !== null && t.pieces.find((p) => p.from <= local && local <= p.to);
                if (!piece) continue;
                const normal = valueAt(false)(t.id, t.index, piece.sub);
                const after = valueAt(true)(t.id, t.index, piece.sub);
                if (!after || after.h0 > STOP_MAX || (normal && normal.h0 <= STOP_MAX)) continue;
                checks.push({ name: check.name, track: t.id, x: fine(t.start + local - profile.end), over: parseFloat(check.over) });
            }
            checks.sort((a, b) => a.x - b.x);
            const key = JSON.stringify([direction, stop, track, steps, grades, overlap, checks]);
            if (!approaches.has(key)) approaches.set(key, {
                direction, stop, track, km: route.at(-1).kilometer(route.at(-1).length), steps, grades, overlap, checks, route: scene.signals.join(" → "),
                tracks: route.map((t) => [rel(t.start), rel(t.start + t.length), t.id]).filter((t) => t[1] > -APPROACH),
            });
        }
        list.forEach((s, i) => {
            const before = list[i - 1];
            if (!before || s.h0 >= before.h0) return;
            const lower = list.slice(i + 1).find((n) => n.h0 < s.h0);
            add(scene, {
                direction, kind: s.h0 === 0 ? "停止" : "減速", track: s.track, sub: s.sub, km: s.km,
                v0: before.h0, fromName: before.name, v1: s.h0, toName: s.name,
                available: (lower ? lower.from : profile.end) - s.from, toLimit: profile.end - s.from,
            }, s.from, list, route);
        });
        if (last && last.h0 > 0 && scene.stop) unguarded.set(`${scene.stop}|${last.track}|${last.h0}`, { stop: scene.stop, track: last.track, sub: last.sub, h0: last.h0, route: scene.signals.join(" → ") });

        // 照査点。越えた速度がしきい値以上なら、停止の値になる
        for (const t of route) {
            const send = plan.sends.get(t.id);
            for (const check of send?.checks || []) {
                if (check.toward !== (scene.direction === "right" ? "R" : "L")) continue;
                const local = t.locateCheck(check.at);
                if (local === null || !(local >= 0 && local <= t.length)) continue;
                const at = t.start + local;
                const now = list.filter((s) => s.from <= at).at(-1);
                const piece = t.pieces.find((p) => p.from <= local && local <= p.to);
                if (!now || !piece) continue;
                const normal = valueAt(false)(t.id, t.index, piece.sub);
                const after = valueAt(true)(t.id, t.index, piece.sub);
                const over = parseFloat(check.over);
                if (!after || after.h0 > STOP_MAX || (normal && normal.h0 <= STOP_MAX) || now.h0 < over) continue;
                add(scene, {
                    direction, kind: `照査 ${check.name}(${check.over})`, track: t.id, sub: piece.sub, km: t.kilometer(local),
                    v0: now.h0, fromName: now.name, v1: 0, toName: after.name,
                    available: profile.end - at, toLimit: profile.end - at,
                }, at, list, route);
            }
        }
    }
    if (silent.size) notes.add(`ATS の値を受けない場面がある区間(手前の値が続くとみなしました): ${[...silent].map(([k, v]) => `${k}(${v.toFixed(0)} m)`).join("、")}`);
    const order = (r) => [r.direction, r.track, r.km ?? 0];
    return {
        rows: [...rows.values()].sort((a, b) => a.margin - b.margin || String(order(a)).localeCompare(String(order(b)))),
        notes: [...notes],
        unguarded: [...unguarded.values()],
        approaches: [...approaches.values()],
        graded: geometry.graded,
        speeds: plan.speeds,
        scenes: scenes.length,
        free, decel,
    };
}

function toCsv({ rows, free, decel }) {
    const head = ["向き", "種類", "軌道回路", "sub track", "キロ程", "手前の速度[km/h]", "手前の値", "先の速度[km/h]", "先の値", "使える距離[m]", "停止限界まで[m]", "必要距離[m]", "余裕[m]", "必要な減速度[m/s^2]", "空走時間[s]", "減速度[m/s^2]", "停止させる信号機", "進路の例", "場面の数"];
    const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const body = rows.map((r) => [
        r.direction, r.kind, r.track, r.sub, r.km === null ? "" : formatKilometer(r.km), r.v0, r.fromName, r.v1, r.toName,
        r.available.toFixed(1), r.toLimit.toFixed(1), r.need.toFixed(1), r.margin.toFixed(1),
        r.required === null ? "空走だけで超える" : r.required.toFixed(2), free, decel, r.stop ?? "(通り道の終わり)", r.route, r.scenes,
    ]);
    return "\ufeff" + [head, ...body].map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
}

module.exports = { analyze, toCsv };
