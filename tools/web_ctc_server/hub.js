// アドオンの状態を持ち、画面へ配り、画面の操作を次の応答に載せる。
// 接続の方式(直結、中継)には依らない。画面は {send(text), close(code)} として受け取る
const crypto = require("crypto");

const MARKER = "N-TRACS for Stormworks/1";
const PROTOCOL = 1;
const WRAP = 1000000;
const HEADER_KEYS = new Set(["v", "b", "s", "c", "end"]);
const QUEUE_LIMIT = 200;      // 未送信のコマンドの行の上限
const REPLY_LINES = 100;      // 1回の応答に載せる行の上限
const REQUESTS_PER_SECOND = 20;

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
const sameKey = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

/**
 * @param {object} o
 * @param {(keys: object) => string[]|null} o.commands 要求のキーをコマンドの行にする
 * @param {string} o.viewKey
 * @param {string|null} o.operateKey 観測のみのときは null
 */
function createHub({ commands, viewKey, operateKey, lostMs = 10000, expireMs = 5000, helloMs = 5000, log = () => {} }) {
    const screens = new Set();
    const state = new Map();
    let status = "lost"; // lost: アドオンがいない、loading: 一巡待ち、ok
    let addon = null;    // { version, boot }
    let baseCycle = 0;
    let queue = [];      // { lines, screen, id, timer }
    let lostTimer;

    const send = (screen, message) => screen.conn.send(JSON.stringify(message));
    const broadcast = (message) => {
        const targets = [...screens].filter((s) => s.role);
        if (!targets.length) return;
        const text = JSON.stringify(message);
        // 中継では、宛先をまとめて1通で送る
        const groups = new Map();
        for (const s of targets) {
            if (!s.conn.group) s.conn.send(text);
            else groups.set(s.conn.group, [...(groups.get(s.conn.group) || []), s.conn]);
        }
        for (const [group, conns] of groups) group.sendMany(conns, text);
    };
    const link = () => ({ type: "link", status, addon: addon?.version ?? null });
    const snapshot = () => ({ type: "snapshot", values: Object.fromEntries(state) });
    function setStatus(next) {
        status = next;
        log(`アドオン: ${status}${addon ? ` (${addon.version})` : ""}`);
        broadcast(link());
    }

    function take(entry) {
        clearTimeout(entry.timer);
        queue = queue.filter((e) => e !== entry);
    }
    function expire(entry) {
        take(entry);
        send(entry.screen, { type: "result", id: entry.id, status: "expired" });
    }

    function lose() {
        queue.slice().forEach(expire);
        setStatus("lost");
    }

    /** アドオンの GET。応答の本文を返す */
    function onState(params) {
        const head = {};
        const facts = [];
        for (const [k, v] of params) {
            if (HEADER_KEYS.has(k)) head[k] = v;
            else facts.push([k, v]);
        }
        if (head.end !== "1") facts.pop(); // 途中で切れた URL。最後の組は信じない
        const cycle = Number(head.c) || 0;
        clearTimeout(lostTimer);
        lostTimer = setTimeout(lose, lostMs);
        lostTimer.unref?.();

        if (status === "lost" || addon.boot !== head.b || addon.version !== head.v) {
            addon = { version: head.v, boot: head.b };
            state.clear();
            baseCycle = cycle;
            setStatus("loading");
        }
        const changed = {};
        for (const [k, v] of facts) {
            const value = Number(v);
            if (!Number.isFinite(value) || state.get(k) === value) continue;
            state.set(k, value);
            changed[k] = value;
        }
        // 一巡の途中から受け始めることがあるので、巡回の回数が2増えるまで配らない
        if (status === "loading") {
            if ((cycle - baseCycle + WRAP) % WRAP >= 2) {
                broadcast(snapshot());
                setStatus("ok");
            }
        } else if (Object.keys(changed).length) {
            broadcast({ type: "delta", values: changed });
        }

        const lines = [MARKER];
        while (queue.length && (lines.length === 1 || lines.length - 1 + queue[0].lines.length <= REPLY_LINES)) {
            const entry = queue[0];
            take(entry);
            lines.push(...entry.lines);
        }
        return lines.join("\n") + "\n";
    }

    function hello(screen, m) {
        const key = typeof m.key === "string" ? m.key : "";
        const role = operateKey && sameKey(key, operateKey) ? "operate" : sameKey(key, viewKey) ? "view" : null;
        if (m.type !== "hello" || m.protocol !== PROTOCOL || !role) return screen.conn.close(1008);
        clearTimeout(screen.timer);
        screen.role = role;
        screen.layout = m.layout;
        send(screen, { type: "hello", protocol: PROTOCOL, addon: addon?.version ?? null,
            can: { view: true, operate: role === "operate" } });
        if (status === "ok") send(screen, snapshot());
        send(screen, link());
    }

    function request(screen, m) {
        const reply = (result, reason) => send(screen, { type: "result", id: m.id, status: result, reason });
        const now = Date.now();
        if (now - screen.window >= 1000) [screen.window, screen.count] = [now, 0];
        if (++screen.count > REQUESTS_PER_SECOND) return reply("rejected", "busy");
        if (screen.role !== "operate") return reply("rejected", "view-only");
        if (status !== "ok") return reply("rejected", "not-connected");
        if (screen.layout !== addon.version) return reply("rejected", "version");
        const lines = commands(m.keys);
        if (!lines) return reply("rejected", "invalid");
        if (queue.reduce((n, e) => n + e.lines.length, 0) + lines.length > QUEUE_LIMIT) return reply("rejected", "busy");
        const entry = { lines, screen, id: m.id };
        entry.timer = setTimeout(expire, expireMs, entry);
        entry.timer.unref?.();
        queue.push(entry);
        reply("queued");
    }

    /** 画面がつながった。返り値に、届いた文字列と切断を渡す */
    function connect(conn) {
        const screen = { conn, role: null, layout: null, window: 0, count: 0 };
        screen.timer = setTimeout(() => conn.close(1008), helloMs);
        screen.timer.unref?.();
        screens.add(screen);
        return {
            message(text) {
                if (!screens.has(screen)) return;
                let m;
                try {
                    m = JSON.parse(text);
                } catch {
                    m = null;
                }
                if (!m || typeof m !== "object") return conn.close(1003);
                if (!screen.role) return hello(screen, m);
                if (m.type === "request") return request(screen, m);
                conn.close(1003);
            },
            close() {
                clearTimeout(screen.timer);
                screens.delete(screen);
                queue.filter((e) => e.screen === screen).forEach(take);
            },
        };
    }

    return { onState, connect };
}

module.exports = { createHub, MARKER, PROTOCOL };
