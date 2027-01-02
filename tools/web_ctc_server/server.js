// Web CTC のサーバー。ホストの PC(Stormworks を動かしている PC)で実行する。使い方は README.md。
//   node tools/web_ctc_server/server.js [--new-keys]
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { accept } = require("./ws");
const { createCommands } = require("./commands");
const { createHub } = require("./hub");
const { connectRelay, roomOf } = require("./relay_client");

const STATE_PATH = "/ntracs/v1/state";
const SCREEN_PATH = "/ntracs/v1/screen";
const MAX_CONNECTIONS = 100;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };

function readConfig(env) {
    const port = (name, fallback) => {
        const n = Number(env[name] || fallback);
        if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`${name} はポート番号にする: ${env[name]}`);
        return n;
    };
    const mode = env.MODE || "direct";
    if (mode !== "direct" && mode !== "relay") throw new Error(`MODE は direct か relay にする: ${mode}`);
    if (mode === "relay" && !env.RELAY_URL) throw new Error("MODE=relay では RELAY_URL が要ります");
    return {
        mode,
        viewOnly: /^(1|true|yes|on)$/i.test(env.VIEW_ONLY || ""),
        addonPort: port("ADDON_PORT", 8131),
        publicPort: port("PUBLIC_PORT", 8132),
        publicAddress: env.PUBLIC_ADDRESS || "localhost",
        relayUrl: env.RELAY_URL,
        relayPassphrase: env.RELAY_PASSPHRASE,
        screenDir: path.resolve(__dirname, env.SCREEN_DIR || "screen"),
        layoutFile: path.resolve(__dirname, env.LAYOUT_FILE || "../../res/ctc_layout.json"),
        keyFile: path.resolve(__dirname, env.KEY_FILE || "keys.local.json"),
    };
}

/** 鍵はファイルに残し、再起動してもリンクが変わらないようにする */
function loadKeys(file, renew) {
    if (!renew && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
    const random = (n) => crypto.randomBytes(n).toString("base64url");
    const keys = { view: random(16), operate: random(16), host: random(32) };
    fs.writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
    return keys;
}

function serveFile(dir, req, res) {
    let name;
    try {
        name = decodeURIComponent(req.url.split(/[?#]/)[0]);
    } catch {
        name = null;
    }
    const file = name && path.join(dir, path.normalize(name.endsWith("/") ? `${name}index.html` : name));
    if (req.method !== "GET" || !file || !file.startsWith(dir + path.sep)) return res.writeHead(404).end();
    fs.readFile(file, (error, body) => {
        if (error) return res.writeHead(404).end();
        res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
            "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
        res.end(body);
    });
}

const listen = (server, port, host) => new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server.address().port));
});

async function start(config, { renewKeys = false, log = console.log, ...hubOptions } = {}) {
    const keys = loadKeys(config.keyFile, renewKeys);
    const commands = createCommands(JSON.parse(fs.readFileSync(config.layoutFile, "utf8")));
    const hub = createHub({ commands, viewKey: keys.view, operateKey: config.viewOnly ? null : keys.operate, log, ...hubOptions });
    const servers = [];
    const sockets = new Set();
    const track = (server) => {
        servers.push(server);
        server.on("connection", (s) => {
            sockets.add(s);
            s.on("close", () => sockets.delete(s));
        });
        return server;
    };

    // アドオンの窓口。この PC の中からだけ受ける
    const onAddon = (req, res) => {
        // ブラウザで開いたページからの要求は受けない(偽の状態を送り、コマンドを取られないように)
        if (req.headers.origin || req.headers["sec-fetch-site"]) return res.writeHead(403).end();
        const [at, query] = req.url.split("?");
        if (req.method !== "GET" || at !== STATE_PATH) return res.writeHead(404).end();
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(hub.onState(new URLSearchParams(query)));
    };
    const addonPort = await listen(track(http.createServer(onAddon)), config.addonPort, "127.0.0.1");
    // localhost が ::1 に解決されても届くようにする。IPv6 のない PC では、なくてよい
    await listen(track(http.createServer(onAddon)), addonPort, "::1").catch(() => {});

    let relay, publicPort, base, room = "";
    if (config.mode === "relay") {
        relay = connectRelay({ url: config.relayUrl, secret: keys.host, passphrase: config.relayPassphrase, hub, log });
        base = config.relayUrl.replace(/^ws/, "http").replace(/\/+$/, "");
        room = `room=${roomOf(keys.host)}&`;
    } else {
        const server = track(http.createServer((req, res) => serveFile(config.screenDir, req, res)));
        server.maxConnections = MAX_CONNECTIONS;
        server.on("upgrade", (req, socket, head) => {
            if (req.url.split("?")[0] !== SCREEN_PATH) return socket.destroy();
            const conn = accept(req, socket, head);
            if (!conn) return;
            const screen = hub.connect(conn);
            conn.onmessage = screen.message;
            conn.onclose = screen.close;
        });
        publicPort = await listen(server, config.publicPort);
        base = `http://${config.publicAddress}:${publicPort}`;
    }

    const links = { view: `${base}/#${room}k=${keys.view}` };
    if (!config.viewOnly) links.operate = `${base}/#${room}k=${keys.operate}`;
    return {
        links,
        addonPort,
        publicPort,
        close() {
            relay?.close();
            sockets.forEach((s) => s.destroy());
            servers.forEach((s) => s.close());
        },
    };
}

module.exports = { start, readConfig };

if (require.main === module) {
    const envFile = path.join(__dirname, ".env");
    if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
    const config = readConfig(process.env);
    if (config.mode === "relay" && typeof WebSocket !== "function") {
        console.error("中継を使うには Node.js 22 以降が要ります");
        process.exit(1);
    }
    start(config, { renewKeys: process.argv.includes("--new-keys") }).then(({ links, addonPort, publicPort }) => {
        console.log(`アドオンを待っています(ポート ${addonPort})。ゲーム内で ?nt web on を打ってください`);
        if (publicPort) console.log(`ポート ${publicPort} を開放してください`);
        console.log(`見る用のリンク:   ${links.view}`);
        console.log(links.operate ? `操作用のリンク:   ${links.operate}` : "観測のみのモードです。操作用のリンクはありません");
    }).catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
}
