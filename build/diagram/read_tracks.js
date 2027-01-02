const fs = require("fs");
const path = require("path");
const { railEndFinder } = require("./rail_ends");
const { measureTracks } = require("./geometry");

/** セグメントDBがあれば、軌道回路の長さを求める。指定がなければ、プロジェクトの segment_db が指す場所を見る */
function readTracks(values, root, parse) {
    let projectPath = values.project && path.resolve(values.project);
    if (!projectPath) {
        const dir = path.join(root, "res");
        const found = fs.readdirSync(dir).filter((f) => /\.project\.(toml|json)$/.test(f));
        if (found.length === 1) projectPath = path.join(dir, found[0]);
        else if (values.segments) throw new Error("--project で、軌道回路のプロジェクトを指定してください");
        else return null;
    }
    const project = parse(projectPath).data;
    const segmentsPath = values.segments ? path.resolve(values.segments) : path.resolve(path.dirname(projectPath), project.segment_db || "");
    if (!values.segments && !(project.segment_db && fs.existsSync(segmentsPath))) {
        console.log("セグメントDBがないので、長さは入れません(--segments=<ファイル> で渡せます)");
        return null;
    }
    const db = parse(segmentsPath).data;
    return { tracks: measureTracks(db, project), findRailEnd: railEndFinder(db) };
}

module.exports = { readTracks };
