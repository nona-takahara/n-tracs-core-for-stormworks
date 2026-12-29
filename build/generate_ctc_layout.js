// res/ctc_channel_layout.csv(ゲーム内CTC 通信仕様の割り当て表)から、res/ctc_layout.lua の中身を作る。
// 版 = 「channel,first_bit,width,key」を1行1件(LF)で並べた文字列のSHA-256の先頭16bit(仕様の付録1)
const crypto = require("crypto");

// key の書式。id は、軌道回路・転てつ器・てこ・駅の名前
const KINDS = [
    [/^(version|beat|control|control\.held)$/, (m) => [m[1]]],
    [/^arc\.window\.(index|train|state)$/, (m) => ["arc.window." + m[1]]],
    [/^arc\.([^.]+)\.(running|deadlock|stalled)$/, (m) => ["arc." + m[2], m[1]]],
    [/^(track)\.([^.]+)\.(short|locked)$/, (m) => [m[1] + "." + m[3], m[2]]],
    [/^switch\.([^.]+)\.(k|request_normal|request_reverse)$/, (m) => ["switch." + m[2], m[1]]],
    [/^signal\.([^.]+)\.(input|aspect|proceed|request)$/, (m) => ["signal." + m[2], m[1]]],
    [/^reset$/, () => ["reset"]],
];

function parseKey(key) {
    for (const [pattern, make] of KINDS) {
        const m = key.match(pattern);
        if (m) return make(m);
    }
    throw new Error(`ctc_channel_layout.csv: 知らない key '${key}'`);
}

/** @returns {{ version: number, tx: object[], rx: object[] }} tx はアドオンから卓へ、rx は卓からアドオンへ */
function readCtcLayout(csv) {
    const rows = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l !== "").slice(1).map((l) => {
        const [channel, direction, , firstBit, width, key] = l.split(",");
        return { channel, direction, firstBit, width, key };
    });
    const canon = rows.map((r) => `${r.channel},${r.firstBit},${r.width},${r.key}\n`).join("");
    const version = parseInt(crypto.createHash("sha256").update(canon).digest("hex").slice(0, 4), 16);
    const channels = (direction) => {
        const list = [];
        for (const r of rows.filter((r) => r.direction === direction)) {
            if (list.length === 0 || list[list.length - 1].name !== r.channel) list.push({ name: r.channel, fields: [] });
            const [kind, id = ""] = parseKey(r.key);
            list[list.length - 1].fields.push({ kind, id, bit: Number(r.firstBit), width: Number(r.width) });
        }
        return list;
    };
    return { version, tx: channels("addon->desk"), rx: channels("desk->addon") };
}

function generateCtcLayout(csv) {
    const { version, tx, rx } = readCtcLayout(csv);
    const lua = (channels) => channels.map((c) =>
        `{"${c.name}",{\n` + c.fields.map((f) => `{"${f.kind}","${f.id}",${f.bit},${f.width}},`).join("\n") + "\n}},"
    ).join("\n");
    return "-- res/ctc_channel_layout.csv から生成。編集しない\n" +
        "-- {版, 表示用のチャンネル, 操作用のチャンネル}。チャンネルは {名前, {種類, ID, 開始ビット(1始まり), 幅}の列}\n" +
        `return {${version},{\n${lua(tx)}\n},{\n${lua(rx)}\n}}\n`;
}

module.exports = { readCtcLayout, generateCtcLayout };
