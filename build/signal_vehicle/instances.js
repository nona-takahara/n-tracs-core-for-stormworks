// signal.toml と diagram.toml から、作る信号ビークルの一覧を出し、使うテンプレートを選ぶ。

/** 1本の柱にまとめる信号機(diagram.toml の shared_mast)は1両にする。並びは書かれた順 */
function listInstances(signals, diagramConfig = {}, exclude = []) {
    const skip = new Set(exclude);
    const wanted = (name) => Object.hasOwn(signals, name) && !signals[name].opening_lever && !skip.has(name);
    const grouped = new Set();
    const instances = [];
    for (const mast of diagramConfig.shared_mast || []) {
        const names = (mast.signals || []).filter(wanted);
        const unknown = (mast.signals || []).filter((n) => !Object.hasOwn(signals, n));
        if (unknown.length) throw new Error(`shared_mast の ${unknown.join("・")} は signal.toml にありません`);
        const twice = names.filter((n) => grouped.has(n));
        if (twice.length) throw new Error(`${twice.join("・")} が2つの shared_mast にあります`);
        if (names.length === 0) continue;
        names.forEach((n) => grouped.add(n));
        instances.push({ signals: names });
    }
    for (const name of Object.keys(signals)) if (wanted(name) && !grouped.has(name)) instances.push({ signals: [name] });
    return instances.map((i) => ({ id: i.signals.join("_"), ...i }));
}

const kindOf = (def) => (def.auto ? "auto" : def.kind || "main");

/** 優先順は、信号機の名前、同じ柱の本数、種別、既定 */
function chooseTemplate(instance, signals, templates = {}) {
    const named = instance.signals.map((n) => templates.signal?.[n]).find(Boolean);
    const count = instance.signals.length;
    const chosen = named
        || (count > 1 ? templates.mast?.[String(count)] : templates.kind?.[kindOf(signals[instance.signals[0]])] || templates.default);
    if (!chosen) {
        throw new Error(`${instance.id} のテンプレートがありません(${count > 1 ? `templates.mast の ${count}` : `templates.kind の ${kindOf(signals[instance.signals[0]])} か templates.default`})`);
    }
    return chosen;
}

module.exports = { listInstances, chooseTemplate, kindOf };
