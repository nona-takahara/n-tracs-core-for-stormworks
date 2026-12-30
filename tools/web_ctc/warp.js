// CTC ビークル版の原稿が決めた左右の配置を、図面の要素にあてはめる。
// layout は、原稿の1画素ごとの位置(線ごとの「図の x → 画素の x」、斜めの線の折れ目、信号機の側)を持つ JSON
const SX = 8; // 原稿の1画素を、画面の何単位にするか
const YS = 1.5;

function warp(elements, layout) {
    // 原稿と図面は、線の間隔が違うことがあるので、上から何本目かで対応させる
    const rows = [...new Set(elements.filter((e) => e.type === "rail").flatMap((e) => e.points.map((p) => Math.round(p.y))))]
        .sort((a, b) => a - b)
        .filter((y, i, all) => all.findIndex((v) => Math.abs(v - y) < 5) === i);
    const groups = groupsOf(layout);
    if (groups.length !== rows.length) throw new Error(`線の本数が原稿(${groups.length})と図面(${rows.length})で違います`);
    const nearest = (y) => rows.reduce((best, v, i) => (Math.abs(v - y) < Math.abs(rows[best] - y) ? i : best), 0);
    const own = (y) => groups[nearest(y)].flatMap((i) => layout.own[i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const along = (x, y) => {
        const list = own(y);
        if (x <= list[0][0]) return list[0][1] * SX;
        for (let i = 1; i < list.length; i++) {
            const [[x0, a], [x1, b]] = [list[i - 1], list[i]];
            if (x <= x1) return (x1 > x0 ? a + ((b - a) * (x - x0)) / (x1 - x0) : b) * SX;
        }
        return list.at(-1)[1] * SX;
    };

    const corners = []; // 斜めの線の端: 図の (x, y) と、画面の x
    const slopes = []; // 画面の斜めの線
    const interpolate = (list, key, v, out) => {
        for (let i = 1; i < list.length; i++) {
            const [a, b] = [list[i - 1], list[i]];
            if ((v - a[key]) * (v - b[key]) <= 0 && a[key] !== b[key]) return a[out] + ((b[out] - a[out]) * (v - a[key])) / (b[key] - a[key]);
        }
        return list.at(-1)[out];
    };

    const rails = elements.filter((e) => e.type === "rail").map((e) => {
        // 同じ向きに続く斜めは、原稿と同じく1本にまとめる
        const nodes = [...e.points];
        for (let k = 1; k < nodes.length - 1;) {
            if ((nodes[k].y - nodes[k - 1].y) * (nodes[k + 1].y - nodes[k].y) > 0) nodes.splice(k, 1);
            else k++;
        }
        const points = [];
        const add = (p) => {
            const last = points.at(-1);
            if (!last || Math.abs(last.x - p.x) > 0.01 || last.y !== p.y) points.push(p);
        };
        add({ x: along(nodes[0].x, nodes[0].y), y: nodes[0].y * YS });
        for (let i = 1; i < nodes.length; i++) {
            const [a, b] = [nodes[i - 1], nodes[i]];
            const seg = [{ x: along(a.x, a.y), y: a.y * YS }];
            const slant = a.y !== b.y && layout.slants.find((s) => Math.abs(s.x0 - a.x) < 0.5 && Math.abs(s.x1 - b.x) < 0.5);
            if (slant) {
                seg.push({ x: slant.start[0] * SX, y: a.y * YS }, { x: slant.end[0] * SX, y: b.y * YS });
                corners.push({ x: a.x, y: a.y, to: seg[1].x }, { x: b.x, y: b.y, to: seg[2].x });
                slopes.push(Object.assign([seg[1], seg[2]], { x0: a.x, x1: b.x }));
            }
            seg.push({ x: along(b.x, b.y), y: b.y * YS });
            seg.slice(1).forEach(add);
        }
        return { ...e, points, source: e };
    });

    const slantAt = (x, y) => slopes.find((s) => x > s.x0 - 1 && x < s.x1 + 1 && (y * YS - s[0].y) * (y * YS - s[1].y) < 0);
    const place = (x, y) => {
        const corner = corners.find((c) => Math.abs(c.x - x) < 0.5 && Math.abs(c.y - y) < 0.5);
        if (corner) return corner.to;
        const row = rows[nearest(y)];
        if (Math.abs(row - y) > 3) { // 斜めの線の上
            const slant = slantAt(x, y);
            if (slant) return interpolate(slant, "y", y * YS, "x");
        }
        return along(x, y);
    };

    // 境界の場所は、境界の印と同じ計算で決める(色が変わる所を、印と一致させる)
    for (const rail of rails) {
        rail.cuts = rail.source.cuts.map((x) => place(x, interpolate(rail.source.points, "x", Math.max(x, rail.source.points[0].x), "y")));
        delete rail.source;
    }
    // 窓の置き場所を探すときの、原稿の線と画面の線の対応
    const laneY = (i) => rows[groups.findIndex((g) => g.includes(i))] * YS;
    let k = 0;
    const warped = elements.map((e) => {
        if (e.type === "rail") return rails[k++];
        const out = { ...e };
        if (e.type === "platform") Object.assign(out, { x0: along(e.x0, e.y), x1: along(e.x1, e.y), y: e.y * YS });
        else if (e.type === "platformShape") {
            // 回り込むホームは線の間にまたがるので、回り込まれる行き止まりの線の詰め方で、全部の点を直す
            const [xs, ys] = [0, 1].map((i) => e.points.map((p) => p[i]));
            // 終端の記号を省いた行き止まりは、車止め(trackStop)で見つける。2本を回り込むなら、下の線に合わせる
            const ends = elements.filter((c) => (c.type === "circuitEnd" || c.type === "trackStop")
                && c.y > Math.min(...ys) && c.y < Math.max(...ys) && c.x > Math.min(...xs) - 120 && c.x < Math.max(...xs) + 120)
                .sort((a, b) => b.y - a.y);
            const [end] = ends;
            const lane = end ? end.y : ys[0];
            const list = own(lane);
            // 行き止まりの先(線の詰め方の外)へ回り込む分は、図面の長さのまま足す
            const reach = (x) => {
                const [first, last] = [list[0][0], list.at(-1)[0]];
                return along(x, lane) + (x > last ? (x - last) * 1.2 : x < first ? (x - first) * 1.2 : 0);
            };
            let points = e.points.map(([x, y]) => [reach(x), y * YS]);
            if (end && end.side === "right") {
                // 信号機の柱にかからないよう手前の端を下げ、回り込む縦の部分は、どの車止めの標識よりも先に置く
                const [inner, ...outer] = [...new Set(points.map((p) => p[0]))].sort((a, b) => a - b);
                const posts = layout.masts.filter((m) => m.y > Math.min(...ys) - 40 && m.y < Math.max(...ys) + 40)
                    .map((m) => along(m.x, m.y)).filter((x) => x > inner - 100 && x < along(end.x, lane));
                const stop = Math.max(...elements.filter((c) => c.type === "trackStop" && c.side === "right" && ends.includes(c)).map((c) => along(c.x, c.y)));
                const near = Math.max(outer[0], stop + 30);
                const moved = new Map([[inner, Math.max(inner, ...posts.map((x) => x + 20))], [outer[0], near], [outer[1], near + 30]]);
                points = points.map(([x, y]) => [moved.get(x) ?? x, y]);
            }
            out.points = points;
        }
        else if (e.type === "roadCrossing") Object.assign(out, { x: along(e.x, e.top), top: e.top * YS, bottom: e.bottom * YS });
        else if (e.type === "stationName") {
            const code = e.name.match(/[（(](\w+)[）)]/)?.[1];
            const station = layout.stations.find((s) => s.code === code);
            Object.assign(out, { code, arc: station?.arc, x: (station?.x ?? 0) * SX, y: e.y * YS });
        } else {
            if ("x" in e) out.x = place(e.x, e.y);
            if ("y" in e) out.y = e.y * YS;
            for (const key of ["normal", "reverse"]) if (e[key]) out[key] = { x: e[key].x * 2, y: e[key].y * YS };
            if (e.type === "boundary") {
                const slant = Math.abs(rows[nearest(e.y)] - e.y) > 3 && slantAt(e.x, e.y);
                out.slope = slant ? (slant[1].y - slant[0].y) / (slant[1].x - slant[0].x) : 0;
            }
            if (e.type === "mast") {
                const mast = layout.masts.find((m) => Math.abs(m.x - e.x) < 0.5 && m.direction === e.direction
                    && groups[nearest(e.y)].some((i) => Math.abs(layout.lanes[i] - m.y) < 3));
                if (mast) out.flip = (mast.side < 0) !== (e.direction === "right");
                out.layoutX = out.x;
            }
        }
        return out;
    });
    return { elements: warped, laneY };
}

/** 原稿の線を、ほぼ同じ高さのもの(段を分けた側線)でまとめる */
function groupsOf({ lanes }) {
    const groups = [];
    lanes.forEach((y, i) => {
        if (i && y - lanes[i - 1] < 5) groups.at(-1).push(i);
        else groups.push([i]);
    });
    return groups;
}

module.exports = { warp, SX, YS };
