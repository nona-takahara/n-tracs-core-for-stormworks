// res/ctc_layout.json(ゲーム内CTCの割り当ての正本。卓を作る人にもこのファイルを渡す)から、
// res/ctc_layout.lua の中身を作る。書式は docs/usage/ctc-layout.md。
// bit と version は、並び順と types から決まる値。編集したら node build/generate_ctc_layout.js --fix で書き直す
const crypto = require("crypto");
const fs = require("fs");

const SOURCE = "res/ctc_layout.json";
const DIRECTIONS = ["addon_to_desk", "desk_to_addon"];

/** 1チャンネルの items を、ビット位置の順のフィールドに展開する */
function expand(types, channel) {
    let bit = 1;
    const items = [];
    const fields = [];
    for (const item of channel.items) {
        const type = types[item.type];
        if (!type) throw new Error(`${SOURCE}: ${channel.name} に知らない type '${item.type}'`);
        items.push(bit);
        for (const [field, width] of type.fields) {
            const key = [type.prefix, item.id, field].filter(Boolean).join(".");
            fields.push({ type: type.prefix, field, id: item.id || "", key, bit, width });
            bit += width;
        }
    }
    if (bit > 31) throw new Error(`${SOURCE}: ${channel.name} が30bitを超えています(${bit - 1}bit)`);
    return { items, fields };
}

/** 版 = 「channel,first_bit,width,key」を1行1件(LF)で並べた文字列のSHA-256の先頭16bit(通信仕様の付録1) */
function versionOf(layout) {
    const canon = DIRECTIONS.flatMap((d) => layout[d])
        .flatMap((c) => expand(layout.types, c).fields.map((f) => `${c.name},${f.bit},${f.width},${f.key}\n`))
        .join("");
    return parseInt(crypto.createHash("sha256").update(canon).digest("hex").slice(0, 4), 16);
}

/** 書かれている bit と version が、並び順から決まる値と違う箇所を返す */
function staleValues(layout) {
    const errors = [];
    for (const channel of DIRECTIONS.flatMap((d) => layout[d])) {
        const { items } = expand(layout.types, channel);
        channel.items.forEach((item, i) => {
            if (item.bit !== items[i]) errors.push(`${channel.name} ${item.type} ${item.id || ""}: bit は ${items[i]}`);
        });
    }
    if (layout.version !== versionOf(layout)) errors.push(`version は ${versionOf(layout)}`);
    return errors;
}

// アドオン内で使う種類の名前。signal の aspect などは、種類の prefix とフィールド名で決まる
function kindOf(f) {
    if (!f.type) return f.field;
    if (f.type === "arc") return "arc." + f.field;
    return f.type + "." + f.field;
}

/** bit と version の書き間違いを、説明の行と合わせて返す。なければ空 */
function checkCtcLayout(json) {
    const errors = staleValues(JSON.parse(json));
    if (errors.length === 0) return errors;
    return [`${SOURCE} の値が並び順と合いません(${errors.join("、")})。node build/generate_ctc_layout.js --fix で直せます`];
}

// ignoreStale は、値が合わなくても生成する指定。ビルドは誤りを checkCtcLayout で別に数える
function generateCtcLayout(json, { ignoreStale = false } = {}) {
    const layout = JSON.parse(json);
    const errors = ignoreStale ? [] : checkCtcLayout(json);
    if (errors.length > 0) {
        throw new Error(errors.join("\n"));
    }
    // 字数を抑えるため、チャンネルは「種類の番号:ID」の並びで書き出し、読み込むときに展開する
    const typeNames = Object.keys(layout.types);
    const types = typeNames.map((name) => {
        const t = layout.types[name];
        return `{${t.fields.map(([field, width]) => `"${kindOf({ type: t.prefix, field })}",${width}`).join(",")}},`;
    }).join("\n");
    const lua = (direction) => layout[direction].map((c) => {
        const items = c.items.map((item) => {
            const id = item.id || "";
            if (/[\s:"\\]/.test(id)) throw new Error(`${SOURCE}: id に空白、コロン、引用符は使えません: '${id}'`);
            return `${typeNames.indexOf(item.type) + 1}:${id}`;
        });
        return `c("${c.name}","${items.join(" ")}"),`;
    }).join("\n");
    const windows = layout.arc_windows.map((w, i) => {
        if (w.index !== i + 1) throw new Error(`${SOURCE}: arc_windows の index は 1 からの連番にする`);
        return `{${w.levers.map((l) => `"${l}"`).join(",")}},`;
    }).join("\n");
    return `-- ${SOURCE} から生成。編集しない
-- {版, 表示用のチャンネル, 操作用のチャンネル, ARC要求の窓の対象てこ}。チャンネルは {名前, {種類, ID, 開始ビット(1始まり), 幅}の列}
-- T は種類ごとの {フィールドの種類, 幅, ...}
local T={
${types}
}
local function c(name,items)
local fields,bit={},1
for t,id in items:gmatch("(%d+):(%S*)") do
local type=T[t+0]
for i=1,#type,2 do
fields[#fields+1]={type[i],id,bit,type[i+1]}
bit=bit+type[i+1]
end
end
return {name,fields}
end
return {${layout.version},{
${lua("addon_to_desk")}
},{
${lua("desk_to_addon")}
},{
${windows}
}}
`;
}

/** bit と version を書き直す。ファイルの書式は変えない */
function fix() {
    let text = fs.readFileSync(SOURCE, "utf8");
    const layout = JSON.parse(text);
    const bits = DIRECTIONS.flatMap((d) => layout[d]).flatMap((c) => expand(layout.types, c).items);
    let i = 0;
    text = text.replace(/"bit": \d+/g, () => `"bit": ${bits[i++]}`);
    text = text.replace(/"version": \d+/, `"version": ${versionOf(layout)}`);
    fs.writeFileSync(SOURCE, text);
}

if (require.main === module) {
    if (process.argv[2] === "--fix") fix();
    console.log("version", versionOf(JSON.parse(fs.readFileSync(SOURCE, "utf8"))));
}

module.exports = { generateCtcLayout, checkCtcLayout };
