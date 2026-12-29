// 場面の通り道を線形の上に置き、ATS の値がどこからどこまで出るかの並び(速度の段)にする。
const { locate, edgeKey } = require("../diagram/survey");
const { kilometerAt } = require("../diagram/mileage");
const { measureTracks, readSegments, pointAt } = require("../diagram/geometry");
const { chainOf } = require("../diagram/topology");

const STOP_MAX = 1;   // H0 がこれ以下なら停止の指示(R の 1、E と Ea の 0)
const NEAR = 1.0;     // sub track の点が、通り道の線からこの距離[m]以内なら、通り道の上
const SAMPLE = 1.0;   // sub track を調べる間隔[m]
const MIN_PIECE = 1.0;

const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function measure(line) {
    const at = [0];
    for (let i = 1; i < line.length; i++) at.push(at[i - 1] + dist(line[i - 1], line[i]));
    return {
        length: at.at(-1),
        project(p) {
            let best = null;
            for (let i = 1; i < line.length; i++) {
                const [a, b] = [line[i - 1], line[i]];
                const len = at[i] - at[i - 1];
                if (!len) continue;
                const t = Math.min(1, Math.max(0, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / len ** 2));
                const d = dist(p, { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
                if (!best || d < best.d) best = { d, s: at[i - 1] + len * t };
            }
            return best;
        },
        point(s) {
            const i = Math.max(1, at.findIndex((v) => v >= s) < 0 ? line.length - 1 : at.findIndex((v) => v >= s));
            const len = at[i] - at[i - 1];
            const t = len ? Math.min(1, Math.max(0, (s - at[i - 1]) / len)) : 0;
            const [a, b] = [line[i - 1], line[i]];
            return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        },
    };
}

function sampled(points) {
    const out = [points[0]];
    for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const n = Math.max(1, Math.ceil(dist(a, b) / SAMPLE));
        for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
    }
    return out;
}

const CELL = 50;       // 高さを引くための升目[m]
const GRADE_STEP = 20; // 勾配を求める間隔[m]

/** 平面の位置から、いちばん近い線路の高さ y を返す。高さがどこも同じなら null */
function createHeights(db) {
    const points = new Map(db.raw_nodes.map((n) => [n.id, n.point]));
    if (new Set(db.raw_nodes.map((n) => n.point.y)).size < 2) return null;
    const cells = new Map();
    for (const e of db.raw_edges) {
        const [a, b] = [points.get(e.start_node_id), points.get(e.end_node_id)];
        for (let i = Math.floor((Math.min(a.x, b.x) - NEAR) / CELL); i <= Math.floor((Math.max(a.x, b.x) + NEAR) / CELL); i++) {
            for (let k = Math.floor((Math.min(a.z, b.z) - NEAR) / CELL); k <= Math.floor((Math.max(a.z, b.z) + NEAR) / CELL); k++) {
                const key = `${i} ${k}`;
                if (!cells.has(key)) cells.set(key, []);
                cells.get(key).push([a, b]);
            }
        }
    }
    return (p) => {
        let best = null;
        for (const [a, b] of cells.get(`${Math.floor(p.x / CELL)} ${Math.floor(p.z / CELL)}`) || []) {
            const len = dist(a, b);
            const t = len ? Math.min(1, Math.max(0, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / len ** 2)) : 0;
            const d = dist(p, { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
            if (!best || d < best.d) best = { d, y: a.y + (b.y - a.y) * t };
        }
        return best && best.d <= NEAR ? best.y : null;
    };
}

/**
 * @param table 高さのないセグメントDBで使う、勾配の表。キーは gradeKey、値は軌道回路の端からの [from, to, ‰]
 */
function createGeometry(db, project, topology, signals, table = null) {
    const heights = createHeights(db);
    const { segments, position } = readSegments(db);
    const tracks = measureTracks(db, project);
    const subs = measureTracks(db, {
        tracks: project.tracks.flatMap((t) => t.sub_tracks.map((s) => ({ id: `${t.id}\n${s.id}`, sub_tracks: [s] }))),
    });
    const place = locate(topology, tracks, signals);
    const subsOf = new Map(project.tracks.map((t) => [t.id, t.sub_tracks.map((s) => ({ id: s.id, sections: subs.get(`${t.id}\n${s.id}`).sections }))]));

    /** 通り道の中の1つの軌道回路。prev と next は、進む向きで前後の軌道回路(なければ null) */
    function trackOnPath(id, prev, next, direction) {
        const right = direction === "right";
        const [left, rightSide] = right ? [prev, next] : [next, prev];
        let line = place.routes.get(JSON.stringify([left, id, rightSide]));
        if (!line) {
            // 通り道の端は、となりがないので、反対側が合う線を使う
            for (const [key, value] of place.routes) {
                const [l, t, r] = JSON.parse(key);
                if (t === id && (left === null || l === left) && (rightSide === null || r === rightSide)) { line = value; break; }
            }
        }
        if (!line) throw new Error(`${id} の線形上の通り道(${prev} → ${id} → ${next})が分かりません`);
        if (!right) line = [...line].reverse();
        const m = measure(line);
        const m2 = (p) => m.project(p);
        const boundary = (a, b) => {
            const p = place.edges.get(right ? edgeKey(a, b) : edgeKey(b, a));
            return p ? m.project(p).s : null;
        };
        const from = (prev && boundary(prev, id)) ?? 0;
        const to = (next && boundary(id, next)) ?? m.length;
        const pieces = [];
        for (const sub of subsOf.get(id) || []) {
            let lo = Infinity, hi = -Infinity;
            for (const sec of sub.sections) for (const p of sampled(sec.points)) {
                const q = m.project(p);
                if (q.d <= NEAR) { lo = Math.min(lo, q.s); hi = Math.max(hi, q.s); }
            }
            lo = Math.max(lo, from);
            hi = Math.min(hi, to);
            if (hi - lo >= MIN_PIECE) pieces.push({ sub: sub.id, from: lo - from, to: hi - from });
        }
        pieces.sort((a, b) => a.from - b.from);
        // Track の端(照査点の位置の起点)。区間の点のうち、進む向きのいちばん手前と奥
        const all = (tracks.get(id)?.sections || []).flatMap((s) => [s.points[0], s.points.at(-1)]).map((p) => m.project(p)).filter((q) => q.d <= NEAR).map((q) => q.s);
        /** 照査点の書き方を、この通り道の上の位置にする。通り道の上になければ null */
        const locateCheck = (text) => {
            let m = String(text).trim().match(/^([0-9.]+)#([LR])$/);
            if (m) {
                const ahead = m[2] === (right ? "R" : "L");
                return ahead ? Math.max(...all) - from - Number(m[1]) : Math.min(...all) - from + Number(m[1]);
            }
            m = String(text).trim().match(/^([^@]+)@(.+)$/);
            const segment = m && [...segments.values()].find((s) => s.name === m[2]);
            if (!segment) throw new Error(`${id} の照査点の位置 '${text}' は扱えません`);
            const q = m2(pointAt(segment.line, position(segment, m[1])));
            return q.d <= NEAR ? q.s - from : null;
        };
        // 勾配[‰]。進む向きで上りが正
        const grades = [];
        for (let s = from; heights && s < to - 0.5; s += GRADE_STEP) {
            const end = Math.min(to, s + GRADE_STEP);
            const [a, b] = [heights(m.point(s)), heights(m.point(end))];
            if (a !== null && b !== null) grades.push([s - from, end - from, ((b - a) / (end - s)) * 1000]);
        }
        const key = JSON.stringify([prev, id, next, direction]);
        /** この軌道回路の線の上を、id の軌道回路の区間が始点からどこまで覆うか[m] */
        const reach = (other) => {
            let far = 0;
            for (const sec of tracks.get(other)?.sections || []) for (const p of sampled(sec.points)) {
                const q = m.project(p);
                if (q.d <= NEAR && q.s - from <= to - from) far = Math.max(far, q.s - from);
            }
            return far;
        };
        return {
            reach,
            key,
            grades: heights || !table ? grades : (table[key] ?? []),
            locateCheck,
            length: to - from,
            pieces,
            kilometer: (s) => tracks.get(id) && kilometerAt(tracks.get(id), m.point(from + s)),
        };
    }
    /**
     * 停止させる信号機を越えて、手前の軌道回路が先へ重なる長さ(半重複区間)。重なる間は、手前の軌道回路の在線扱いが続く
     * @param rear 信号機の手前の軌道回路 @param ahead 信号機の先の軌道回路を、進む順に
     */
    function overlap(rear, ahead, direction) {
        let length = 0;
        const grades = [];
        for (let i = 0; i < ahead.length; i++) {
            const t = trackOnPath(ahead[i], ahead[i - 1] ?? rear, ahead[i + 1] ?? null, direction);
            const far = t.reach(rear);
            for (const [a, b, g] of t.grades) if (a < far) grades.push([length + a, length + Math.min(b, far), g]);
            length += far;
            if (far < t.length - 2) break;
        }
        return { length, grades, keys: ahead.map((id, i) => JSON.stringify([ahead[i - 1] ?? rear, id, ahead[i + 1] ?? null, direction])) };
    }
    return { trackOnPath, overlap, graded: !!(heights || table) };
}

/** 場面の通り道の先で、停止させる信号機が受け持つ最初の軌道回路 */
function beyond(scene, signals) {
    return ahead(scene, signals)[0] ?? null;
}

/** 停止させる信号機の先の軌道回路を、進む順に返す */
function ahead(scene, signals) {
    if (!scene.stop) return [];
    const chain = chainOf(signals[scene.stop]);
    return signals[scene.stop].auto ? chain : chain.slice(1);
}

/** 0 はじまりの通り道の長さの上に、軌道回路と sub track を並べる */
function layout(scene, signals, geometry) {
    let offset = 0;
    return scene.tracks.map((id, i) => {
        const prev = scene.tracks[i - 1] ?? null;
        const next = scene.tracks[i + 1] ?? beyond(scene, signals);
        const t = geometry.trackOnPath(id, prev, next, scene.direction);
        const entry = { id, index: i, start: offset, ...t };
        offset += t.length;
        return entry;
    });
}

/**
 * ATS の値が同じ区間をまとめた段にする。値を受けない区間は、手前の値が続くとみなし、missing に数える。
 * @param {(track: string, index: number, sub: string) => {name: string, h0: number}|null} valueAt
 */
function steps(path, valueAt) {
    const out = [];
    const missing = [];
    for (const t of path) {
        for (const p of t.pieces) {
            const v = valueAt(t.id, t.index, p.sub);
            if (!v) { missing.push({ track: t.id, sub: p.sub, length: p.to - p.from }); continue; }
            const h0 = v.h0 <= STOP_MAX ? 0 : v.h0;
            const from = t.start + p.from;
            const last = out.at(-1);
            if (last && last.h0 === h0) continue;
            out.push({ h0, from, name: v.name, track: t.id, sub: p.sub, km: t.kilometer(p.from) });
        }
    }
    const end = path.reduce((s, t) => s + t.length, 0);
    out.forEach((s, i) => { s.to = out[i + 1]?.from ?? end; });
    return { steps: out, end, missing };
}

module.exports = { createGeometry, layout, steps, ahead, STOP_MAX };
