// 分岐器のある軌道回路は、開通している側だけを点ける(CTC ビークル版と同じ)。
// そのために線路を分かれ目で区切り、どの区切りどうしが、どの転てつ器の向きでつながるかを調べる

const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.5;
const unit = ([x, y]) => [x / Math.hypot(x, y), y / Math.hypot(x, y)];

/** 分かれ目 at を通る区切りを、at で2つに分ける */
function splitAt(pieces, at) {
    return pieces.flatMap((piece) => {
        const p = piece.points;
        for (let i = 1; i < p.length; i++) {
            const [a, b] = [p[i - 1], p[i]];
            const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
            const t = ((at[0] - a[0]) * (b[0] - a[0]) + (at[1] - a[1]) * (b[1] - a[1])) / length ** 2;
            if (t < -0.01 || t > 1.01 || Math.hypot(a[0] + (b[0] - a[0]) * t - at[0], a[1] + (b[1] - a[1]) * t - at[1]) > 0.5) continue;
            const head = near(a, at) ? p.slice(0, i) : [...p.slice(0, i), at];
            const tail = near(b, at) ? p.slice(i) : [at, ...p.slice(i)];
            return [head, tail].filter((q) => q.length > 1).map((points) => ({ ...piece, points }));
        }
        return [piece];
    });
}

/**
 * pieces は { track, points, main }、joints は { id, at, legs: { stem, normal, reverse } }(向きは単位ベクトル)。
 * 返す graph は、分岐器のある軌道回路ごとの、点灯のたどり方(区切りは pieces の番号)
 */
function branches(parts, joints) {
    const pieces = joints.reduce((all, joint) => splitAt(all, joint.at), parts);
    const ends = pieces.flatMap((piece, index) => [[piece.points[0], piece.points[1]], [piece.points.at(-1), piece.points.at(-2)]]
        .map(([at, next]) => ({ index, track: piece.track, at, way: unit([next[0] - at[0], next[1] - at[1]]) })));
    const graph = {};
    const of = (track) => (graph[track] ??= { seeds: [], links: [] });
    for (const joint of joints) {
        const here = ends.filter((e) => near(e.at, joint.at));
        for (const track of new Set(here.map((e) => e.track))) {
            // 区切りの向きに、いちばん近い側を割り当てる
            const side = {};
            for (const end of here.filter((e) => e.track === track)) {
                const [name] = Object.entries(joint.legs).map(([k, v]) => [k, v[0] * end.way[0] + v[1] * end.way[1]])
                    .sort((a, b) => b[1] - a[1])[0];
                side[name] = end.index;
            }
            if (side.stem === undefined) continue;
            of(track).seeds.push(side.stem);
            for (const leg of ["normal", "reverse"]) if (side[leg] !== undefined) of(track).links.push([side.stem, side[leg], joint.id, leg]);
        }
    }
    // 分かれ目でない所でつながる区切りは、いつもたどる
    for (const [i, a] of ends.entries()) {
        for (const b of ends.slice(i + 1)) {
            if (a.index !== b.index && a.track === b.track && graph[a.track] && near(a.at, b.at) && !joints.some((j) => near(j.at, a.at))) {
                graph[a.track].links.push([a.index, b.index]);
            }
        }
    }
    return { pieces, graph };
}

module.exports = { branches };
