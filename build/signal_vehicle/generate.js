// 一覧・テンプレート・置いてあるビークルから、書き出すビークルと報告を作る。ファイルは扱わない。
const { listInstances, chooseTemplate } = require("./instances");
const { fillTemplate, signalNamesIn, components } = require("./template");
const { correction, anchorOf } = require("./placement");

const DEFAULT_ANCHOR = "N-TRACS RESET";

/**
 * @param {Map<string, string>} templates テンプレート名 → XML
 * @param {Map<string, object>} previous 置いてあるビークルのファイル名 → 読んだビークル
 * @param {(xml: string) => object} parse XML を読む。読めなければ例外
 * @returns outputs は、ファイル名 → XML
 */
function generate({ signals, diagramConfig, config, templates, parse, previous = new Map() }) {
    const anchor = config.anchor || DEFAULT_ANCHOR;
    const instances = listInstances(signals, diagramConfig, config.exclude);
    const outputs = new Map();
    const report = { updated: [], added: [], untouched: [] };
    const placed = new Set();
    const vehicles = new Map(instances.map((instance) => {
        const file = chooseTemplate(instance, signals, config.templates);
        const template = templates.get(file);
        if (!template) throw new Error(`テンプレート ${file} がありません`);
        const xml = fillTemplate(template, instance.signals);
        const vehicle = parse(xml);
        anchorOf(vehicle, anchor);
        return [instance, { xml, vehicle }];
    }));

    for (const [file, before] of previous) {
        const names = signalNamesIn(before, signals);
        const hasAnchor = components(before).some((c) => c.o?.custom_name === anchor);
        const instance = hasAnchor && instances.find((i) => i.signals.length === names.length && i.signals.every((n) => names.includes(n)));
        if (!instance) {
            if (names.length || hasAnchor) report.untouched.push({ file, signals: names });
            continue;
        }
        const after = vehicles.get(instance);
        outputs.set(file, after.xml);
        placed.add(instance);
        report.updated.push({ file, instance: instance.id, correction: correction(before, after.vehicle, anchor) });
    }
    for (const [instance, { xml }] of vehicles) {
        if (placed.has(instance)) continue;
        const file = `${instance.id}.xml`;
        if (previous.has(file) || outputs.has(file)) throw new Error(`${file} は別のビークルが使っています`);
        outputs.set(file, xml);
        report.added.push({ file, instance: instance.id, signals: instance.signals });
    }
    return { outputs, report };
}

module.exports = { generate, DEFAULT_ANCHOR };
