// WebSocket のサーバー側だけの最小の実装(RFC 6455)。依存パッケージなしで動かすために持つ。
// 画面からのメッセージは小さいので、長さの上限を超えたら切る
const crypto = require("crypto");

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 4096;
const MAX_BUFFERED = 1 << 20; // 受け取りが追いつかない相手は切る

function frame(opcode, payload) {
    const n = payload.length;
    const head = n < 126 ? Buffer.from([0x80 | opcode, n])
        : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255])
            : Buffer.from([0x80 | opcode, 127, 0, 0, 0, 0, n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
    return Buffer.concat([head, payload]);
}

/**
 * upgrade の要求を受けて接続を作る。
 * @returns {{send(text: string): void, close(code?: number): void, onmessage: (text: string) => void, onclose: () => void}|null}
 */
function accept(req, socket, head) {
    const key = req.headers["sec-websocket-key"];
    if (!key || String(req.headers.upgrade).toLowerCase() !== "websocket") {
        socket.destroy();
        return null;
    }
    const digest = crypto.createHash("sha1").update(key + GUID).digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        + `Sec-WebSocket-Accept: ${digest}\r\n\r\n`);
    socket.setNoDelay(true);

    let buffer = Buffer.alloc(0);
    let parts = [];
    let closed = false;
    const end = (code) => {
        if (closed) return;
        closed = true;
        const body = Buffer.alloc(2);
        body.writeUInt16BE(code);
        socket.end(frame(8, body));
        setTimeout(() => socket.destroy(), 1000).unref();
        conn.onclose();
    };
    const conn = {
        onmessage() {},
        onclose() {},
        send(text) {
            if (closed) return;
            if (socket.writableLength > MAX_BUFFERED) return end(1008);
            socket.write(frame(1, Buffer.from(text)));
        },
        close(code = 1000) { end(code); },
    };

    function read(chunk) {
        buffer = Buffer.concat([buffer, chunk]);
        while (!closed && buffer.length >= 2) {
            const fin = buffer[0] & 0x80;
            const opcode = buffer[0] & 0x0f;
            let length = buffer[1] & 0x7f;
            let offset = 2;
            if (!(buffer[1] & 0x80)) return end(1002); // 画面からのフレームは必ずマスクされる
            if (length === 126) {
                if (buffer.length < 4) return;
                length = buffer.readUInt16BE(2);
                offset = 4;
            }
            if (length === 127 || length > MAX_MESSAGE) return end(1009);
            if (buffer.length < offset + 4 + length) return;
            const mask = buffer.subarray(offset, offset + 4);
            const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
            for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
            buffer = buffer.subarray(offset + 4 + length);

            if (opcode === 8) return end(1000);
            if (opcode === 9) socket.write(frame(10, payload));
            else if (opcode === 1 || opcode === 0) {
                parts.push(payload);
                // 細切れにして溜めさせないように、分割の数も制限する
                if (parts.length > 16 || parts.reduce((n, p) => n + p.length, 0) > MAX_MESSAGE) return end(1009);
                if (fin) {
                    const text = Buffer.concat(parts).toString("utf8");
                    parts = [];
                    conn.onmessage(text);
                }
            } else if (opcode !== 10) return end(1003);
        }
    }
    socket.on("data", read);
    socket.on("error", () => {});
    socket.on("close", () => {
        if (closed) return;
        closed = true;
        conn.onclose();
    });
    // onmessage を設定してから、先に届いていた分を読む
    if (head && head.length) process.nextTick(read, head);
    return conn;
}

module.exports = { accept };
