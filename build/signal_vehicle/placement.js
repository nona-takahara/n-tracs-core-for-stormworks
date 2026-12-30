// ビークルを差し替えて中心がずれたとき、アドオン側の行列を直す量を求める。
//
// ゲームで未確認の前提(実物で確かめるまで、結果を信用しない):
//   - ビークルの中心は、部品の原点(vp)を囲む直方体の中央(center)
//   - 1マスは 0.25 m
//   - アドオンの配置は、「中心を置く位置 t」と「回転 R」で、部品の位置は t + R * (vp - 中心) * 0.25
const { components } = require("./template");

const VOXEL = 0.25;
const IDENTITY = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

const apply = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
const multiply = (a, b) => a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));
const transpose = (m) => [0, 1, 2].map((i) => m.map((row) => row[i]));
const determinant = ([a, b, c]) => a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
const vpOf = (c) => [c.o?.vp?.x ?? 0, c.o?.vp?.y ?? 0, c.o?.vp?.z ?? 0];

/** o.r は、9個の数を列ごとに並べた行列(車両リポジトリの結線の読み方と同じ) */
function orientationOf(component) {
    if (!component.o?.r) return IDENTITY;
    const m = component.o.r.split(",").map(Number);
    if (m.length !== 9 || m.some((v) => !Number.isFinite(v))) throw new Error(`部品の向き r を読めません: ${component.o.r}`);
    return [[m[0], m[3], m[6]], [m[1], m[4], m[7]], [m[2], m[5], m[8]]];
}

function centerOf(vehicle) {
    const points = components(vehicle).map(vpOf);
    if (points.length === 0) throw new Error("部品のないビークルです");
    return [0, 1, 2].map((i) => (Math.min(...points.map((p) => p[i])) + Math.max(...points.map((p) => p[i]))) / 2);
}

/** 差し替えの前後で、ワールドに固定する目印の部品 */
function anchorOf(vehicle, name) {
    const found = components(vehicle).filter((c) => c.o?.custom_name === name);
    if (found.length !== 1) throw new Error(`基準の部品「${name}」が ${found.length} 個あります。1個にしてください`);
    return { position: vpOf(found[0]), orientation: orientationOf(found[0]) };
}

/**
 * 目印の部品がワールドで動かないようにする補正。古い配置の (R, t) を、次の式で直す。
 *   R' = R * rotation
 *   t' = t + R * translation
 */
function correction(before, after, anchorName) {
    const [a, b] = [anchorOf(before, anchorName), anchorOf(after, anchorName)];
    const rotation = multiply(a.orientation, transpose(b.orientation)).map((row) => row.map((v) => Math.round(v) + 0));
    if (determinant(rotation) !== 1) throw new Error(`基準の部品「${anchorName}」が反転しているか、向きが90度単位ではありません`);
    const offset = (vehicle, anchor) => anchor.position.map((v, i) => (v - centerOf(vehicle)[i]) * VOXEL);
    const turned = apply(rotation, offset(after, b));
    const translation = offset(before, a).map((v, i) => v - turned[i] + 0);
    const changed = translation.some((v) => Math.abs(v) > 1e-9) || rotation.some((row, i) => row.some((v, j) => v !== IDENTITY[i][j]));
    return { changed, rotation, translation };
}

/** 配置 { rotation, position } に補正をかける */
function correctPlacement(placement, { rotation, translation }) {
    const moved = apply(placement.rotation, translation);
    return { rotation: multiply(placement.rotation, rotation), position: placement.position.map((v, i) => v + moved[i]) };
}

module.exports = { VOXEL, apply, orientationOf, centerOf, anchorOf, correction, correctPlacement };
