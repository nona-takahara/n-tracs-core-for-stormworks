// 空走時間と減速度から、速度 v0 の列車が v1 まで落とすのに要る距離を求める。速度は km/h、距離は m。
function brakingDistance(v0, v1, freeSeconds, decel) {
    const a = v0 / 3.6, b = v1 / 3.6;
    return a * freeSeconds + (a * a - b * b) / (2 * decel);
}

/** distance で v1 まで落とすのに要る減速度[m/s^2]。空走だけで超えるときは null */
function requiredDecel(v0, v1, freeSeconds, distance) {
    const a = v0 / 3.6, b = v1 / 3.6;
    const room = distance - a * freeSeconds;
    return room > 0 ? (a * a - b * b) / (2 * room) : null;
}

/** grades([from, to, ‰]。上りが正)の、位置 x の勾配 */
function gradeAt(grades, x) {
    for (const [from, to, g] of grades) if (x >= from && x < to) return g;
    return 0;
}

const G = 9.81;
const DX = 1;

/**
 * 位置 x0 から、速度の段 steps([from, to, km/h])に沿って列車を進める。
 * 速度が段の値より低ければ、その値まで出す。超えていれば、空走の後に減速する(減速中に値が下がっても、空走し直さない)。
 * 減速度には勾配(上りが正)を足す。段の終わりより先は、beyond の値とみなす。
 * @param done (x, v) が真を返したら終える。v は m/s
 */
function run({ steps, grades, free, decel, beyond }, x0, v0, done) {
    let v = v0, x = x0, waiting = null, i = 0;
    while (!done(x, v) && x < x0 + 20000) {
        while (i < steps.length && steps[i][1] <= x) i++;
        const target = (i < steps.length ? steps[i][2] : beyond) / 3.6;
        // 値や勾配が変わる所、空走の終わり、目標の速度に達する所で、刻みを区切る
        let dx = DX;
        if (i < steps.length) dx = Math.min(dx, steps[i][1] - x);
        for (const [from, to] of grades) for (const edge of [from, to]) if (edge - x > 1e-9) dx = Math.min(dx, edge - x);
        if (v <= target + 1e-9) {
            v = target;
            waiting = null;
            if (v === 0) break;
        } else {
            waiting ??= v * free;
            if (waiting > 1e-9) {
                dx = Math.min(dx, waiting);
                waiting -= dx;
            } else {
                const a = Math.max(0.01, decel + (G * gradeAt(grades, x)) / 1000);
                const rest = (v * v - target * target) / (2 * a);
                if (rest <= dx) {
                    dx = rest;
                    v = target;
                } else v = Math.sqrt(v * v - 2 * a * dx);
            }
        }
        x += dx;
    }
    return { x, v };
}

/** 勾配も入れて、x0 で速度 v0 の列車が v1 まで落とすのに要る距離[m] */
function gradedDistance(v0, v1, free, decel, grades, x0 = 0) {
    if (!grades?.length) return brakingDistance(v0, v1, free, decel);
    const out = run({ steps: [], grades, free, decel, beyond: v1 }, x0, v0 / 3.6, (x, v) => v <= v1 / 3.6 + 1e-9);
    return out.x - x0;
}

/**
 * 停止限界へ向けて値が下がっていく区間ごとに、その値の速度で区間の終わりに達した列車を走らせる。
 * 前の区間の速度は持ち越さない。位置は停止信号機が 0。停止限界は、信号機から半重複区間の長さ overlap だけ先。
 * 停止信号機を越えたら、停止の値が出ない所でも、同じ空走時間と減速度で止まるまで制動を続ける。
 * noValue は、半重複区間がなく停止の値も出ない(地上側に止める仕組みがない)ことを示す。
 * @returns {{ name: string, v0: number, from: number, stop: number, over: number, limitSpeed: number, curve: number[][] }[]}
 *   速い順。stop は止まる位置、over は停止限界を越える距離[m](負は手前で止まる)、limitSpeed は停止限界を通る速度
 */
function entryRuns({ steps, grades, overlap = 0 }, free, decel) {
    const stops = overlap > 0 || (steps.length > 0 && steps.at(-1)[2] === 0);
    let first = steps.length - 1;
    while (first > 0 && steps[first - 1][2] > steps[first][2]) first--;
    const out = [];
    for (let i = first; i < steps.length; i++) {
        const [, x0, v0, name] = steps[i];
        if (v0 === 0) continue;
        const curve = [[x0, v0]];
        const end = run({ steps, grades, free, decel, beyond: 0 }, x0, v0 / 3.6, (x, v) => {
            curve.push([x, v * 3.6]);
            return false;
        });
        curve.push([end.x, end.v * 3.6]);
        const passed = curve.find(([m]) => m >= overlap);
        out.push({
            name, v0, from: x0, stop: end.x, over: end.x - overlap, noValue: !stops,
            limitSpeed: passed && end.x > overlap ? passed[1] : 0, curve,
        });
    }
    return out;
}

/**
 * 照査点ごとに、直前の照査速度で照査点に着いた列車を走らせる(最初の照査点は、そこの ATS の値の速度)。
 * 照査速度を超えるので、照査点から空走の後、止まるまで制動する。位置と停止限界は entryRuns と同じ。
 */
function checkRuns({ steps, grades, overlap = 0, checks = [] }, free, decel) {
    const out = [];
    checks.forEach((check, i) => {
        const v0 = i > 0 ? checks[i - 1].over : (steps.find(([from, to]) => check.x > from && check.x <= to)?.[2] ?? 0);
        if (v0 < check.over) return;
        const curve = [[check.x, v0]];
        const end = run({ steps: [], grades, free, decel, beyond: 0 }, check.x, v0 / 3.6, (x, v) => {
            curve.push([x, v * 3.6]);
            return false;
        });
        curve.push([end.x, end.v * 3.6]);
        const passed = curve.find(([m]) => m >= overlap);
        out.push({ check, v0, from: check.x, stop: end.x, over: end.x - overlap, limitSpeed: passed && end.x > overlap ? passed[1] : 0, curve });
    });
    return out;
}

/** 名前が h で終わる値を、h のない値の速度にする表 { 元の速度: 下げた速度 }。speeds は { 名前: 速度 } */
function withoutH(speeds) {
    return new Map(Object.entries(speeds).filter(([name]) => name.endsWith("h") && speeds[name.slice(0, -1)] !== undefined).map(([name, v]) => [v, speeds[name.slice(0, -1)]]));
}

/** 値の段 [from, to, 速度, 名前] を下げ、同じ速度が続く段はまとめる */
function lowerSteps(steps, speeds) {
    const table = withoutH(speeds);
    const out = [];
    for (const [from, to, v, name] of steps) {
        const next = table.has(v) ? [from, to, table.get(v), name?.replace(/h$/, "")] : [from, to, v, name];
        const last = out.at(-1);
        if (last && last[2] === next[2]) last[1] = to;
        else out.push(next);
    }
    return out;
}

module.exports = { withoutH, lowerSteps,  checkRuns,  brakingDistance, requiredDecel, gradedDistance, entryRuns };
