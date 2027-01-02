# Web CTC のサーバー

ホストの PC(Stormworks を動かしている PC)で実行します。Node.js 22 以降が要ります。追加のインストールはありません。
画面はまだありません(`screen/` は仮のページです)。

## 使い方

1. `.env.example` を `.env` に写して書き換える
2. `node tools/web_ctc_server/server.js` を実行する(リポジトリを取得したフォルダーで)
3. ゲーム内で `?nt web on` を打つ
4. 表示されたリンクを渡す

| 方式 | すること |
|---|---|
| direct | `PUBLIC_PORT` のポートを開放する。`PUBLIC_ADDRESS` を書く |
| relay | 中継の URL を `RELAY_URL` に書く。中継の立て方は `../web_ctc_relay/README.md` |

- 操作用のリンクを持つ人は、全員が操作できます。操作は届いた順にアドオンへ渡します。
- 鍵は `keys.local.json` に残ります。リンクを作り直すときは `--new-keys` を付けて起動します。急ぐときはゲーム内で `?nt web off` を打ちます。
- direct は http なので、途中で鍵を盗み見られることがあります。操作が要らないときは `VIEW_ONLY=1` にします。
- relay では、中継を立てた人が状態と鍵を読めて、操作を書き換えられます。信頼できる中継を使ってください。

## 画面との通信

`/ntracs/v1/screen` への WebSocket で、JSON を1通ずつ送ります。鍵はリンクの `#` より後の `k` です。relay では `?room=<room>` を付けます。

| 向き | 例 |
|---|---|
| 画面から | `{"type":"hello","key":"…","protocol":1,"layout":"SoyaWS-3"}` |
| 画面へ | `{"type":"hello","protocol":1,"addon":"SoyaWS-3","can":{"view":true,"operate":true}}` |
| 画面へ | `{"type":"link","status":"ok","addon":"SoyaWS-3"}`(`lost`、`loading`、`ok`) |
| 画面へ | `{"type":"snapshot","values":{"track.NHB5LT.short":0}}`、`{"type":"delta","values":{…}}` |
| 画面から | `{"type":"request","id":7,"keys":{"signal.NHB5R.request":1}}` |
| 画面へ | `{"type":"result","id":7,"status":"queued"}`(`rejected` は `reason` 付き、`expired`) |

`rejected` の理由は `view-only`、`version`(画面と路線データの版が違う)、`not-connected`、`invalid`、`busy` です。

## 試験

`pnpm test:web-ctc`。中継も通すときは `WEB_CTC_RELAY=1 pnpm test:web-ctc`(Wrangler を `npx` で取得して手元で動かします)。
