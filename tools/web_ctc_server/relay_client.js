// 中継(tools/web_ctc_relay)へ外向きに接続し、中継の向こうの画面を hub につなぐ。Node.js 22 以降の WebSocket を使う
const crypto = require("crypto");

const PING_MS = 30000;

/** 部屋の番号は、サーバーの秘密から決まる。秘密を知らないと、その部屋のホストになれない */
const roomOf = (secret) => crypto.createHash("sha256").update(secret).digest().subarray(0, 16).toString("base64url");

/** @param {string} url https://... か wss://... */
function connectRelay({ url, secret, passphrase, hub, log = () => {} }) {
    const base = url.replace(/^http/, "ws").replace(/\/+$/, "");
    const protocols = ["ntracs-host", secret];
    if (passphrase) protocols.push(Buffer.from(passphrase).toString("base64url"));
    let socket, retry, ping, delay = 1000, stopped = false;

    function open() {
        const screens = new Map(); // 中継が付けた番号 -> hub の接続
        let heard = Date.now();
        socket = new WebSocket(`${base}/ntracs/v1/host`, protocols);
        const emit = (m) => socket.readyState === 1 && socket.send(JSON.stringify(m));
        const group = { sendMany: (conns, data) => emit({ type: "send", to: conns.map((c) => c.id), data }) };
        const drop = (id) => {
            screens.get(id)?.close();
            screens.delete(id);
        };
        socket.onopen = () => {
            delay = 1000;
            log("中継につながりました");
            ping = setInterval(() => {
                if (Date.now() - heard > PING_MS * 2.5) return socket.close();
                socket.send("ping");
            }, PING_MS);
        };
        socket.onmessage = (event) => {
            heard = Date.now();
            if (event.data === "pong") return;
            let m;
            try {
                m = JSON.parse(event.data);
            } catch {
                return;
            }
            if (m.type === "join") {
                const conn = {
                    id: m.id,
                    group,
                    send: (data) => emit({ type: "send", to: [m.id], data }),
                    close: () => {
                        emit({ type: "kick", id: m.id });
                        drop(m.id);
                    },
                };
                screens.set(m.id, hub.connect(conn));
            } else if (m.type === "msg") screens.get(m.id)?.message(m.data);
            else if (m.type === "leave") drop(m.id);
        };
        socket.onerror = () => {};
        socket.onclose = () => {
            clearInterval(ping);
            [...screens.keys()].forEach(drop);
            if (stopped) return;
            log(`中継との接続が切れました。${delay / 1000} 秒後につなぎ直します`);
            retry = setTimeout(open, delay);
            delay = Math.min(delay * 2, 30000);
        };
    }
    open();
    return {
        close() {
            stopped = true;
            clearTimeout(retry);
            clearInterval(ping);
            socket.close();
        },
    };
}

module.exports = { connectRelay, roomOf };
