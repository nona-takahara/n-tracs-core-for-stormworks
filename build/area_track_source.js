// area_track.json の選び方。本物(res/area_track.json)があればそれを使い、なければ代理を使う。
// 代理は、軌道回路のつながりと長さは合わせてあるが、座標が架空なので、ゲームでは使えない。
// 作り方は docs/usage/area-track.md にある。
const crypto = require("crypto");
const fs = require("fs");

const REAL = "res/area_track.json";
const PROXY = "res/proxy/area_track.json";
const PROJECT = "res/soya-express.project.toml";

/** 代理が、今のプロジェクトから作ったものかを確かめるための値。改行の違いは無視する */
function projectHash() {
    const text = fs.readFileSync(PROJECT, "utf8").replace(/\r\n/g, "\n");
    return crypto.createHash("sha256").update(text).digest("hex");
}

/** @returns {{ path: string, isProxy: boolean, data: object }} */
function readAreaTrack() {
    const isProxy = !fs.existsSync(REAL);
    const path = isProxy ? PROXY : REAL;
    const data = JSON.parse(fs.readFileSync(path, "utf8"));
    if (isProxy) {
        console.warn(`注意: ${REAL} がないので、座標が架空の代理(${PROXY})を使います。結果はゲームでは使えません`);
        if (data.proxy_of !== projectHash()) {
            console.warn(`警告: 代理は、今の ${PROJECT} から作ったものではありません。軌道回路や送信の変更が反映されていないおそれがあります`);
        }
    }
    return { path, isProxy, data };
}

module.exports = { readAreaTrack, projectHash, PROXY, PROJECT };
