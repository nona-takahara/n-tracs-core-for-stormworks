// Web CTC の中継。Cloudflare Workers と Durable Objects で動かす。使い方は README.md。
// 部屋は状態を持たず、タイマーも外への接続も使わない(待つ間は休止して、課金の対象にならない)。
// サーバー(ホスト)の秘密から部屋の番号が決まるので、秘密を知らないと、その部屋のホストになれない

const MAX_SCREENS = 50;
const MAX_MESSAGE = 4096;
const NO_HOST = 4001; // サーバーがいない。画面は時間をおいてつなぎ直す
const FULL = 4002;

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const role = { "/ntracs/v1/host": "host", "/ntracs/v1/screen": "screen" }[url.pathname];
        if (!role) return new Response("not found", { status: 404 });
        if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("upgrade required", { status: 426 });
        let room = url.searchParams.get("room");
        if (role === "host") {
            const [name, secret, passphrase] = (request.headers.get("Sec-WebSocket-Protocol") || "").split(",").map((s) => s.trim());
            if (name !== "ntracs-host" || !secret || secret.length < 40) return new Response("forbidden", { status: 403 });
            const expected = env.RELAY_PASSPHRASE && base64url(new TextEncoder().encode(env.RELAY_PASSPHRASE));
            if (expected && passphrase !== expected) return new Response("forbidden", { status: 403 });
            const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
            room = base64url(new Uint8Array(digest).subarray(0, 16));
        }
        if (!/^[\w-]{22}$/.test(room || "")) return new Response("bad room", { status: 400 });
        const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
        return stub.fetch(new Request(`https://room/${role}`, request));
    },
};

export class Room {
    constructor(ctx) {
        this.ctx = ctx;
        // サーバーの生存確認には、休止したまま答える
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }

    host() {
        return this.ctx.getWebSockets("host").find((ws) => ws.deserializeAttachment()?.current);
    }

    screens() {
        return this.ctx.getWebSockets("screen");
    }

    async fetch(request) {
        const role = new URL(request.url).pathname.slice(1);
        const [client, server] = Object.values(new WebSocketPair());
        const headers = role === "host" ? { "Sec-WebSocket-Protocol": "ntracs-host" } : {};
        if (role === "host") {
            // 前のホストは置き換える。画面はつなぎ直させて、新しいホストに名乗らせる
            for (const ws of this.ctx.getWebSockets("host")) {
                ws.serializeAttachment({});
                ws.close(1000, "replaced");
            }
            this.screens().forEach((ws) => ws.close(NO_HOST, "host changed"));
            this.ctx.acceptWebSocket(server, ["host"]);
            server.serializeAttachment({ current: true });
        } else {
            const host = this.host();
            const full = this.screens().length >= MAX_SCREENS;
            const id = crypto.randomUUID();
            this.ctx.acceptWebSocket(server, ["screen", id]);
            server.serializeAttachment({ id });
            if (!host) server.close(NO_HOST, "no host");
            else if (full) server.close(FULL, "full");
            else host.send(JSON.stringify({ type: "join", id }));
        }
        return new Response(null, { status: 101, webSocket: client, headers });
    }

    webSocketMessage(ws, data) {
        if (typeof data !== "string") return ws.close(1003, "text only");
        const me = ws.deserializeAttachment();
        if (me.id) {
            if (data.length > MAX_MESSAGE) return ws.close(1009, "too long");
            return this.host()?.send(JSON.stringify({ type: "msg", id: me.id, data }));
        }
        if (!me.current) return;
        const m = JSON.parse(data);
        for (const id of m.type === "send" ? m.to : m.type === "kick" ? [m.id] : []) {
            for (const screen of this.ctx.getWebSockets(id)) {
                if (m.type === "send") screen.send(m.data);
                else screen.close(1008, "rejected");
            }
        }
    }

    webSocketClose(ws, code) {
        this.left(ws);
        // 相手の切断に応じて閉じる
        try {
            ws.close(code === 1005 || code === 1006 ? 1000 : code);
        } catch {
            // すでに閉じている
        }
    }

    webSocketError(ws) {
        this.left(ws);
    }

    left(ws) {
        const me = ws.deserializeAttachment();
        if (me?.id) this.host()?.send(JSON.stringify({ type: "leave", id: me.id }));
        else if (me?.current) {
            ws.serializeAttachment({});
            this.screens().forEach((screen) => screen.close(NO_HOST, "host gone"));
        }
    }
}
