// テンプレートのビークル(@sw-file-lib/xml で読んだもの)の、部品の名前を差し替える。
// 結線は部品の位置で持たれているので、名前を変えても切れない。

const components = (vehicle) => (vehicle.bodies || []).flatMap((b) => b.components || []);
const namesOf = (vehicle) => components(vehicle).map((c) => c.o?.custom_name).filter(Boolean);

/** {signal}({signal1} と同じ)、{signal2}… を置き換える。vehicle は変えない */
function fillTemplate(vehicle, signals) {
    const result = structuredClone(vehicle);
    const used = new Set();
    for (const c of components(result)) {
        if (!c.o?.custom_name) continue;
        c.o.custom_name = c.o.custom_name.replace(/\{signal(\d*)\}/g, (text, n) => {
            const index = n === "" ? 0 : Number(n) - 1;
            if (signals[index] === undefined) throw new Error(`テンプレートの ${text} に入る信号機がありません`);
            used.add(index);
            return signals[index];
        });
    }
    const unused = signals.filter((_, i) => !used.has(i));
    if (unused.length) throw new Error(`テンプレートに ${unused.join("・")} を入れる場所がありません`);
    return result;
}

/** 置いてあるビークルが持つ信号機の名前 */
const signalNamesIn = (vehicle, signals) => [...new Set(namesOf(vehicle))].filter((n) => Object.hasOwn(signals, n));

module.exports = { components, namesOf, fillTemplate, signalNamesIn };
