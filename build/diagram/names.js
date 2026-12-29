// 図と表に書く名前を決める。
//   駅の図と連動表 … 自駅のものは駅の略号を除き、駅間のものは「下」「上」を付け、ほかの駅のものは略号ごとかっこで囲む
//   連動駅間の図   … 略号を付けたまま書く
// 名前の付け方は docs/usage/signal-toml.md に従うものとする。当てはまらない名前は、そのまま書く。
const SPLIT = /^([A-Za-z]+)(\d.*)$/;
const BETWEEN = /^([A-Za-z]+)_([A-Za-z]+)(\d.*)$/;

/**
 * @param {Map} stations readStations の結果
 * @param {string[]} order 駅の略号を、図の左から並べたもの
 * @param {"left"|"right"} down 下りの列車が進む向き
 */
function makeNames(stations, order, down = "right") {
    if (down !== "right" && down !== "left") throw new Error('down は "right" か "left" にしてください');
    const stationOf = (id) => {
        const code = id.match(SPLIT)?.[1];
        return stations.has(code) ? code : null;
    };
    const between = (id) => {
        const m = id.match(BETWEEN);
        return m && stations.has(m[1]) && stations.has(m[2]) ? { from: m[1], to: m[2], rest: m[3] } : null;
    };
    const isLeft = (a, b) => order.indexOf(a) < order.indexOf(b);

    /** 駅 own の図で使う名前。own が null なら、すべて略号付きで書く */
    const view = (own) => {
        const others = new Map(); // かっこで囲んだ駅 → 図の左にあるか
        const short = (id) => {
            if (own === null) return id;
            const code = stationOf(id);
            if (code === own) return id.match(SPLIT)[2];
            if (code) {
                others.set(code, isLeft(code, own));
                return isLeft(code, own) ? `〔${id}〕` : `〘${id}〙`;
            }
            const b = between(id);
            return b ? ((isLeft(b.from, b.to) === (down === "right")) ? "下" : "上") + b.rest : id;
        };
        /** 1基にまとめた進路の名前。番号が続いていれば 11〜14L のように書く */
        const group = (ids) => {
            const parts = ids.map((id) => short(id).match(/^(.*?)(\d+)(\D*)$/));
            const same = parts.every((p) => p && p[1] === parts[0][1] && p[3] === parts[0][3]);
            const numbers = same ? parts.map((p) => Number(p[2])).sort((a, b) => a - b) : [];
            if (ids.length > 1 && same && numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1)) {
                return `${parts[0][1]}${numbers[0]}〜${numbers[numbers.length - 1]}${parts[0][3]}`;
            }
            return ids.map(short).join(" ");
        };
        /** 備考。他駅を示すかっこの説明だけを書く */
        const remarks = () => {
            const list = (left) => [...others].filter(([, l]) => l === left).map(([c]) => `${stations.get(c).name}駅`).join("・");
            const parts = [[list(true), "〔　〕"], [list(false), "〘　〙"]].filter(([s]) => s).map(([s, mark]) => `${mark}は${s}の`);
            return parts.length ? `${parts.join("、")}所属であることを示す。` : "";
        };
        return { own, short, group, remarks };
    };
    return { stationOf, between, isLeft, view, nameOf: (code) => stations.get(code)?.name ?? code };
}

/** 図の左右の端から先にある駅の名前 */
function towards(topology, names, ends, side) {
    const found = new Set();
    for (const start of ends) {
        const own = names.stationOf(start);
        const queue = [start];
        const seen = new Set(queue);
        for (const id of queue) {
            const [code, b] = [names.stationOf(id), names.between(id)];
            if (b) {
                found.add((side === "left") === names.isLeft(b.from, b.to) ? b.from : b.to);
                break;
            }
            if (code && code !== own) {
                found.add(code);
                break;
            }
            for (const nb of topology.nodes.get(id)[side]) if (!seen.has(nb)) seen.add(nb), queue.push(nb);
        }
    }
    return [...found].map(names.nameOf);
}

module.exports = { makeNames, towards };
