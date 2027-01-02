// Web CTC のサーバー(tools/web_ctc_server)を、アドオン役の模擬の通信で確かめる。
//   pnpm test:web-ctc                  直結
//   WEB_CTC_RELAY=1 pnpm test:web-ctc  直結と、中継(手元の wrangler dev)経由
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const net = require("net");
const { spawn } = require("child_process");
const { start, readConfig } = require("../tools/web_ctc_server/server");
const { roomOf } = require("../tools/web_ctc_server/relay_client");

const WRANGLER = "wrangler@4.177.0";
const VERSION = "SoyaWS-3";
const MARKER = "N-TRACS for Stormworks/1";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** アドオン役。GET を送って、応答のコマンドの行を返す */
function fakeAddon(port, boot = "111") {
    let seq = 0;
    return {
        cycle: 0,
        async get(facts = {}, headers = {}) {
            const query = Object.entries(facts).map(([k, v]) => `&${k}=${v}`).join("");
            const url = `/ntracs/v1/state?v=${VERSION}&b=${boot}&s=${++seq}&c=${this.cycle}${query}&end=1`;
            return new Promise((resolve, reject) => {
                http.get({ host: "127.0.0.1", port, path: url, headers, agent: false }, (res) => {
                    let body = "";
                    res.on("data", (d) => (body += d));
                    res.on("end", () => resolve({ status: res.statusCode, lines: body.split("\n").filter(Boolean) }));
                }).on("error", reject);
            });
        },
        /** 一巡を2回終えて、画面へ配り始めるところまで */
        async warmUp() {
            await this.get();
            this.cycle = 1;
            await this.get({ "track.NHB5LT.short": 1, "signal.NHB5R.aspect": 0 });
            this.cycle = 2;
            await this.get({ "arc.NHB.running": 1 });
        },
    };
}

/** 画面役。リンクから接続して hello を送る */
async function screen(link, { layout = VERSION } = {}) {
    const url = new URL(link);
    const hash = new URLSearchParams(url.hash.slice(1));
    const room = hash.get("room");
    const ws = new WebSocket(`ws://${url.host}/ntracs/v1/screen${room ? `?room=${room}` : ""}`);
    const inbox = [];
    const waiting = [];
    let closed;
    ws.onmessage = (e) => {
        inbox.push(JSON.parse(e.data));
        waiting.splice(0).forEach((f) => f());
    };
    const closing = new Promise((resolve) => (ws.onclose = (e) => {
        closed = e.code;
        waiting.splice(0).forEach((f) => f());
        resolve(e.code);
    }));
    await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = reject;
    });
    ws.send(JSON.stringify({ type: "hello", key: hash.get("k"), protocol: 1, layout }));
    const self = {
        closing,
        send: (m) => ws.send(JSON.stringify(m)),
        close: () => ws.close(),
        /** 条件に合う次のメッセージを取り出す */
        async next(match) {
            const deadline = Date.now() + 5000;
            for (;;) {
                const i = inbox.findIndex(match);
                if (i >= 0) return inbox.splice(i, 1)[0];
                if (closed !== undefined) throw new Error(`切断された: ${closed}`);
                if (Date.now() > deadline) throw new Error(`届かない。受信: ${JSON.stringify(inbox)}`);
                await new Promise((r) => {
                    waiting.push(r);
                    setTimeout(r, 200);
                });
            }
        },
        type: (type) => self.next((m) => m.type === type),
        async request(id, keys) {
            self.send({ type: "request", id, keys });
            return self.next((m) => m.type === "result" && m.id === id);
        },
    };
    return self;
}

function config(extra) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "webctc-"));
    return readConfig({ ADDON_PORT: "0", PUBLIC_PORT: "0", KEY_FILE: path.join(dir, "keys.json"), ...extra });
}

const freePort = () => new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
        const { port } = s.address();
        s.close(() => resolve(port));
    });
});

/** 中継を手元で動かす */
async function startRelay() {
    const port = await freePort();
    const child = spawn("npx", ["--yes", WRANGLER, "dev", "--ip", "127.0.0.1", "--port", String(port),
        "--persist-to", fs.mkdtempSync(path.join(os.tmpdir(), "wrangler-")), "--var", "RELAY_PASSPHRASE:あいことば"], {
        cwd: path.join(__dirname, "..", "tools", "web_ctc_relay"),
        env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    const stop = () => {
        try {
            process.kill(-child.pid);
        } catch {
            // 終わっている
        }
    };
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 180; i++) {
        if (await fetch(url).then(() => true, () => false)) return { url, stop };
        if (child.exitCode !== null) break;
        await sleep(1000);
    }
    stop();
    throw new Error(`中継が起動しない:\n${output}`);
}

async function scenario(t, server, connected = async () => {}) {
    const addon = fakeAddon(server.addonPort);
    await connected();
    const view = await screen(server.links.view);
    const operate = await screen(server.links.operate);

    await t.test("アドオンがいない間は lost で、操作を断る", async () => {
        assert.deepStrictEqual((await view.type("hello")).can, { view: true, operate: false });
        assert.deepStrictEqual((await operate.type("hello")).can, { view: true, operate: true });
        assert.strictEqual((await operate.type("link")).status, "lost");
        assert.strictEqual((await operate.request(1, { "signal.NHB5R.request": 1 })).reason, "not-connected");
    });

    await t.test("状態が観測用と操作用の両方に届く", async () => {
        await addon.warmUp();
        for (const s of [view, operate]) {
            const snapshot = await s.type("snapshot");
            assert.strictEqual(snapshot.values["track.NHB5LT.short"], 1);
            assert.strictEqual(snapshot.values["arc.NHB.running"], 1);
            await s.next((m) => m.type === "link" && m.status === "ok" && m.addon === VERSION);
        }
        await addon.get({ "signal.NHB5R.aspect": 4 });
        for (const s of [view, operate]) assert.deepStrictEqual((await s.type("delta")).values, { "signal.NHB5R.aspect": 4 });
    });

    await t.test("観測用のリンクからは操作できない", async () => {
        assert.strictEqual((await view.request(2, { "signal.NHB5R.request": 1 })).reason, "view-only");
        assert.deepStrictEqual((await addon.get()).lines, [MARKER]);
    });

    await t.test("通らない要求を断る", async () => {
        for (const keys of [{ "signal.NOPE.request": 1 }, { "signal.NHB5R.request\nweb off": 1 },
            { reset: "NOPE" }, { "token.HLT_NHB.clear": 0 }, {}]) {
            assert.strictEqual((await operate.request(3, keys)).reason, "invalid", JSON.stringify(keys));
        }
        assert.deepStrictEqual((await addon.get()).lines, [MARKER]);
    });

    await t.test("操作が届いた順にアドオンへ渡る", async () => {
        const second = await screen(server.links.operate);
        await second.type("snapshot");
        const requests = [
            [operate, { "signal.NHB5R.request": 1 }, "set NHB5R"],
            [second, { "switch.TKM21.request_reverse": 1 }, "switch TKM21 reverse"],
            [operate, { "arc.NHB.request_stop": 1 }, "arc stop NHB"],
            [second, { "token.HLT_NHB.clear": 1 }, "arc clear HLT_NHB"],
        ];
        for (const [i, [s, keys]] of requests.entries()) assert.strictEqual((await s.request(10 + i, keys)).status, "queued");
        assert.deepStrictEqual((await addon.get()).lines, [MARKER, ...requests.map((r) => r[2])]);
        assert.deepStrictEqual((await addon.get()).lines, [MARKER], "一度だけ渡す");
        assert.strictEqual((await operate.request(20, { reset: "NHB" })).status, "queued");
        const reset = (await addon.get()).lines.slice(1);
        assert.ok(reset.length > 1 && reset.every((l) => /^reset NHB\w+$/.test(l)), reset.join());
        second.close();
    });

    await t.test("版の違う画面の操作を断る", async () => {
        const old = await screen(server.links.operate, { layout: "SoyaWS-2" });
        assert.strictEqual((await old.request(4, { "signal.NHB5R.request": 1 })).reason, "version");
        old.close();
    });

    await t.test("鍵が違う画面は切る", async () => {
        const bad = await screen(server.links.view.replace(/k=.*/, "k=wrong"));
        assert.strictEqual(await bad.closing, 1008);
    });

    await t.test("アドオンの読み込み直しで、一巡を待ち直す", async () => {
        const reloaded = fakeAddon(server.addonPort, "222");
        await reloaded.get();
        await operate.next((m) => m.type === "link" && m.status === "loading");
        await reloaded.warmUp();
        assert.ok(!("signal.NHB5R.request" in (await operate.type("snapshot")).values));
    });

    view.close();
    operate.close();
}

test("直結", async (t) => {
    const server = await start(config({}), { log: () => {} });
    t.after(() => server.close());
    await scenario(t, server);

    await t.test("ブラウザからのアドオンの窓口への要求は断る", async () => {
        assert.strictEqual((await fakeAddon(server.addonPort).get({}, { Origin: "http://example.com" })).status, 403);
    });

    await t.test("画面のポートでは、アドオンの窓口を受けない。画面のファイルを配る", async () => {
        const base = `http://127.0.0.1:${server.publicPort}`;
        assert.strictEqual((await fetch(`${base}/ntracs/v1/state?v=x&end=1`)).status, 404);
        assert.strictEqual((await fetch(`${base}/..%2fserver.js`)).status, 404);
        assert.match(await (await fetch(`${base}/`)).text(), /Web CTC/);
    });
});

test("アドオンが来なくなったら lost、届かない操作は expired", async (t) => {
    const server = await start(config({}), { log: () => {}, lostMs: 800, expireMs: 200 });
    t.after(() => server.close());
    const addon = fakeAddon(server.addonPort);
    const operate = await screen(server.links.operate);
    await operate.next((m) => m.type === "link" && m.status === "lost");
    await addon.warmUp();
    await operate.next((m) => m.type === "link" && m.status === "ok");
    await operate.request(1, { "signal.NHB5R.request": 1 });
    await operate.next((m) => m.type === "result" && m.status === "expired");
    await operate.next((m) => m.type === "link" && m.status === "lost");
    assert.deepStrictEqual((await addon.get()).lines, [MARKER], "捨てた操作は渡さない");
});

test("観測のみのモードでは、操作用のリンクを作らない", async (t) => {
    const server = await start(config({ VIEW_ONLY: "1" }), { log: () => {} });
    t.after(() => server.close());
    assert.strictEqual(server.links.operate, undefined);
});

test("中継経由", { skip: !process.env.WEB_CTC_RELAY && "WEB_CTC_RELAY=1 で動かす" }, async (t) => {
    const relay = await startRelay();
    t.after(() => relay.stop());
    const settings = config({ MODE: "relay", RELAY_URL: relay.url, RELAY_PASSPHRASE: "あいことば" });
    let linked;
    const ready = new Promise((resolve) => (linked = resolve));
    const server = await start(settings, { log: (m) => m.startsWith("中継につながりました") && linked() });
    t.after(() => server.close());
    await scenario(t, server, () => ready);

    await t.test("合言葉が違うと、ホストになれない", async () => {
        const ws = new WebSocket(`${relay.url.replace("http", "ws")}/ntracs/v1/host`, ["ntracs-host", "x".repeat(43)]);
        await new Promise((resolve, reject) => {
            ws.onopen = () => reject(new Error("つながってしまった"));
            ws.onerror = resolve;
        });
    });

    await t.test("サーバーのいない部屋では、画面を切る", async () => {
        const gone = await screen(`${relay.url}/#room=${roomOf("nobody")}&k=x`);
        assert.strictEqual(await gone.closing, 4001);
    });

    await t.test("サーバーが止まると、画面を切る", async () => {
        const view = await screen(server.links.view);
        await view.type("hello");
        server.close();
        assert.strictEqual(await view.closing, 4001);
    });
});
