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

module.exports = { brakingDistance, requiredDecel };
