// ARC 指令値(7桁: pp b tt dd)から、運行番号・種別・行き先を引く。分け方は res/arc_value.lua と同じ。
// 値の意味: https://nonasaba.net/sw-train-docs/support/Soya-Express-ARC.html
// 掘戸町の駅コード 2 は docs/usage/arc-usage.md の決定(上のページでは予約のまま)
const TRAIN_TYPES = { 1: "各停", 2: "通準", 3: "準急", 4: "区急", 5: "急行", 7: "特急" }; // 種別の十の位
const TRAIN_CATEGORIES = { 1: "試運転", 2: "臨時", 3: "回送", 4: "その他" }; // 種別の一の位
const DESTINATIONS = { 2: "掘戸町", 3: "北港", 4: "高見が丘", 5: "潮凪浜", 6: "南江町" }; // 行き先の十の位

/** 指令値を読む。100 未満の値は運行番号だけとして扱う。値がなければ pp は 0 */
function decodeTrain(value) {
    const v = Math.floor(value || 0);
    if (v < 100) return { pp: Math.max(v, 0), type: "", destination: "" };
    const tt = Math.floor(v / 100) % 100;
    return {
        pp: Math.floor(v / 100000),
        type: [TRAIN_TYPES[Math.floor(tt / 10)], TRAIN_CATEGORIES[tt % 10]].filter(Boolean).join("・"),
        destination: DESTINATIONS[Math.floor((v % 100) / 10)] || "",
    };
}

if (typeof module !== "undefined") module.exports = { decodeTrain };
