// テンプレートのビークル(@sw-file-lib/xml で読んだもの)の、部品の名前を差し替える。
// 結線は部品の位置で持たれているので、名前を変えても切れない。
//
// 書き出すときは、XML を組み直さず、テンプレートの文字列の custom_name だけを置き換える。
// @sw-file-lib/xml は属性値の前後の空白を落とすので(Lua の最後の改行が消える)、読むことにだけ使う。

const components = (vehicle) => (vehicle.bodies || []).flatMap((b) => b.components || []);
const namesOf = (vehicle) => components(vehicle).map((c) => c.o?.custom_name).filter(Boolean);

const escapeXml = (text) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** {signal}({signal1} と同じ)、{signal2}… を置き換えた XML を返す。ほかの文字は変えない */
function fillTemplate(xml, signals) {
    const used = new Set();
    const result = xml.replace(/ custom_name="[^"]*"/g, (attribute) => attribute.replace(/\{signal(\d*)\}/g, (text, n) => {
        const index = n === "" ? 0 : Number(n) - 1;
        if (signals[index] === undefined) throw new Error(`テンプレートの ${text} に入る信号機がありません`);
        used.add(index);
        return escapeXml(signals[index]);
    }));
    const unused = signals.filter((_, i) => !used.has(i));
    if (unused.length) throw new Error(`テンプレートに ${unused.join("・")} を入れる場所がありません`);
    return result;
}

/** 置いてあるビークルが持つ信号機の名前 */
const signalNamesIn = (vehicle, signals) => [...new Set(namesOf(vehicle))].filter((n) => Object.hasOwn(signals, n));

module.exports = { components, namesOf, fillTemplate, signalNamesIn };
