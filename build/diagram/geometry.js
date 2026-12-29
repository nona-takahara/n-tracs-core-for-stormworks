// セグメントDB(線路の折れ線)とプロジェクト(軌道回路の区間)から、軌道回路の長さ・キロ程・線路どうしの左右を求める。
// セグメントDBはゲームデータの写しなので、リポジトリに入れない。なくても図面は作れる。
// キロ程の決め方は tests/heavy/gen_track_lengths.js と同じである。

const SNAP = 1.5; // 端どうしがこの距離[m]以内なら、つながっているとみなす
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const opposite = (end) => (end === "start" ? "end" : "start");

function parseValue(text) {
    const m = /^(-?)(\d+)k(\d+(?:\.\d+)?)$/.exec(text);
    if (m) return (m[1] ? -1 : 1) * (Number(m[2]) * 1000 + Number(m[3]));
    const plain = text.replace(/,/g, "");
    return /^-?\d+(?:\.\d+)?$/.test(plain) ? Number(plain) : null;
}

function readSegments(db) {
    const points = new Map(db.raw_nodes.map((n) => [n.id, n.point]));
    const edges = new Map(db.raw_edges.map((e) => [e.id, e]));
    const segments = new Map();
    for (const s of db.segments) {
        const line = [];
        for (const { edge_id, direction } of s.edges) {
            const e = edges.get(edge_id);
            const pair = [points.get(e.start_node_id), points.get(e.end_node_id)];
            if (direction === "reverse") pair.reverse();
            if (line.length === 0) line.push({ ...pair[0], at: 0 });
            line.push({ ...pair[1], at: line[line.length - 1].at + dist(...pair) });
        }
        segments.set(s.id, { ...s, line, length: line[line.length - 1].at, km: {} });
    }
    const byName = new Map([...segments.values()].map((s) => [s.name, s]));
    const endPoint = (s, end) => (end === "start" ? s.line[0] : s.line[s.line.length - 1]);
    const sideEnd = (s, side) => (side === "L" ? s.up_end : opposite(s.up_end));

    const open = new Set();
    const kilometer = (s, end) => {
        if (s.km[end] !== undefined) return s.km[end];
        const key = `${s.id} ${end}`;
        if (open.has(key)) throw new Error(`セグメント '${s.name}' のキロ程が、たどっても値に行き着きません`);
        if (!s.mileage) throw new Error(`セグメント '${s.name}' にキロ程がありません`);
        open.add(key);
        const text = String(s.mileage[end]).trim();
        const find = (name) => {
            if (!byName.has(name)) throw new Error(`セグメント '${s.name}' のキロ程が指す '${name}' がありません`);
            return byName.get(name);
        };
        let value = parseValue(text);
        const from = /^([+-]?)(\d*(?:\.\d+)?)#([LR])@(.+)$/.exec(text);
        if (text === "+" || text === "-") {
            value = kilometer(s, opposite(end)) + (text === "+" ? s.length : -s.length);
        } else if (value === null && from) {
            const other = find(from[4]);
            const otherEnd = sideEnd(other, from[3]);
            const gap = dist(endPoint(other, otherEnd), endPoint(s, end));
            value = kilometer(other, otherEnd) + (from[1] === "+" ? gap : from[1] === "-" ? -gap : 0);
        } else if (value === null) {
            const other = find(text);
            const gap = (e) => dist(endPoint(other, e), endPoint(s, end));
            value = kilometer(other, gap("start") <= gap("end") ? "start" : "end");
        }
        open.delete(key);
        return (s.km[end] = value);
    };

    /** 区間の端の書き方を、セグメントの始端からの距離に直す */
    const position = (s, text) => {
        const m = /^(\d+(?:\.\d+)?)#([LR])$/.exec(String(text).trim());
        if (m) return sideEnd(s, m[2]) === "start" ? Number(m[1]) : s.length - Number(m[1]);
        const value = parseValue(String(text).trim());
        if (value === null) throw new Error(`セグメント '${s.name}' の位置 '${text}' を読めません`);
        const [a, b] = [kilometer(s, "start"), kilometer(s, "end")];
        return ((value - a) / (b - a)) * s.length;
    };
    const toKilometer = (s, at) => {
        if (!s.mileage) return null;
        const [a, b] = [kilometer(s, "start"), kilometer(s, "end")];
        return a + ((b - a) * at) / s.length;
    };
    return { segments, position, toKilometer };
}

function pointAt(line, at) {
    const found = line.findIndex((p) => p.at >= at);
    const i = found < 0 ? line.length - 1 : Math.max(1, found);
    const [a, b] = [line[i - 1], line[i]];
    const t = b.at === a.at ? 0 : (at - a.at) / (b.at - a.at);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}

/** 区間をつないだ木の、最も長い道の長さ。分かれていれば、最も長いもの */
function longestPath(sections) {
    const vertices = [];
    const vertexOf = (p) => {
        let i = vertices.findIndex((v) => dist(v.p, p) <= SNAP);
        if (i < 0) i = vertices.push({ p, next: [] }) - 1;
        return i;
    };
    for (const s of sections) {
        const [a, b] = [vertexOf(s.points[0]), vertexOf(s.points[s.points.length - 1])];
        vertices[a].next.push([b, s.length]);
        vertices[b].next.push([a, s.length]);
    }
    const farthest = (from) => {
        const seen = new Map([[from, 0]]);
        const queue = [from];
        for (const v of queue) for (const [n, w] of vertices[v].next) {
            if (!seen.has(n)) seen.set(n, seen.get(v) + w), queue.push(n);
        }
        return [...seen].reduce((x, y) => (y[1] > x[1] ? y : x));
    };
    const length = Math.max(...vertices.map((_, i) => farthest(farthest(i)[0])[1]));
    return { length, branched: vertices.some((v) => v.next.length > 2) };
}

/** @returns {Map<string, { length, branched, sections }>} 軌道回路ごとの長さと区間 */
function measureTracks(db, project) {
    const { segments, position, toKilometer } = readSegments(db);
    const tracks = new Map();
    for (const t of project.tracks) {
        const sections = t.sub_tracks.flatMap((sub) => sub.sections).map((sec) => {
            const s = segments.get(sec.segment_id);
            if (!s) throw new Error(`${t.id} が使うセグメント ${sec.segment_id} が、セグメントDBにありません`);
            const [a, b] = [position(s, sec.start), position(s, sec.end)].sort((x, y) => x - y);
            const inner = s.line.filter((p) => p.at > a && p.at < b);
            return {
                segment: s.name || s.id,
                length: b - a,
                from: toKilometer(s, a),
                to: toKilometer(s, b),
                points: [pointAt(s.line, a), ...inner, pointAt(s.line, b)],
            };
        });
        tracks.set(t.id, { ...longestPath(sections), sections });
    }
    return tracks;
}

/**
 * 並んで走る線路の組について、右へ進む向きに見て左(図の上)にある度合いを返す。
 * 正なら a が b の上、負なら下、0 なら分からない。
 */
function comparator(tracks, nodes) {
    const RANGE = 60;
    const points = (id) => (tracks.get(id)?.sections || []).flatMap((s) => s.points);
    const middle = (ids) => {
        const all = [...ids].flatMap(points);
        return all.length ? { x: all.reduce((s, p) => s + p.x, 0) / all.length, z: all.reduce((s, p) => s + p.z, 0) / all.length } : null;
    };
    return (a, b) => {
        const n = nodes.get(a);
        const other = points(b);
        const from = middle(n.left) || middle([a]);
        const to = middle(n.right) || middle([a]);
        if (!from || !to || other.length < 2 || dist(from, to) === 0) return 0;
        let score = 0;
        for (const s of tracks.get(a).sections) {
            // 区間を、右へ進む向きにそろえる
            const line = dist(s.points[0], from) - dist(s.points[0], to) <= dist(s.points.at(-1), from) - dist(s.points.at(-1), to)
                ? s.points : [...s.points].reverse();
            for (let i = 1; i < line.length; i++) {
                const [p, q] = [line[i - 1], line[i]];
                const mid = { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 };
                const near = nearestOn(tracks.get(b).sections, mid);
                if (!near || near.d > RANGE || near.d < 0.5) continue;
                const cross = (q.x - p.x) * (near.p.z - mid.z) - (q.z - p.z) * (near.p.x - mid.x);
                score -= Math.sign(cross) * dist(p, q);
            }
        }
        return score;
    };
}

function nearestOn(sections, m) {
    let best = null;
    for (const s of sections) for (let i = 1; i < s.points.length; i++) {
        const [a, b] = [s.points[i - 1], s.points[i]];
        const len2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2;
        const t = len2 ? Math.min(1, Math.max(0, ((m.x - a.x) * (b.x - a.x) + (m.z - a.z) * (b.z - a.z)) / len2)) : 0;
        const p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        const d = dist(p, m);
        if (!best || d < best.d) best = { p, d };
    }
    return best;
}

module.exports = { measureTracks, comparator, nearestOn, readSegments, pointAt };
