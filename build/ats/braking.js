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
        if (v <= target + 1e-9) {
            v = target;
            waiting = null;
            if (v === 0) break;
        } else {
            waiting ??= v * free;
            if (waiting > 0) waiting -= DX;
            else v = Math.sqrt(Math.max(target * target, v * v - 2 * Math.max(0.01, decel + (G * gradeAt(grades, x)) / 1000) * DX));
        }
        x += DX;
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
 * 前の区間の速度は持ち越さない。位置は停止信号機が 0。停止信号機を越えたら、停止の値が出ていなくても、
 * 同じ空走時間と減速度で止まるまで制動する。停止限界は、信号機から半重複区間の長さ overlap だけ先。
 * @returns {{ name: string, v0: number, from: number, stop: number, over: number, limitSpeed: number, curve: number[][] }[]}
 *   速い順。stop は止まる位置、over は停止限界を越える距離[m](負は手前で止まる)、limitSpeed は停止限界を通る速度
 */
function entryRuns({ steps, grades, overlap = 0 }, free, decel) {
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
        out.push({ name, v0, from: x0, stop: end.x, over: end.x - overlap, limitSpeed: passed && end.x > overlap ? passed[1] : 0, curve });
    }
    return out;
}

module.exports = { brakingDistance, requiredDecel, gradedDistance, entryRuns };
