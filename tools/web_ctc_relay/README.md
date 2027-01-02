# Web CTC の中継

ポートを開放できないホストのための中継です。誰でも自分の Cloudflare アカウントに置けます。
中継を立てた人は、通る状態と鍵を読めて、操作を書き換えられます。

## 置き方

1. Cloudflare に登録する
2. このフォルダーで `npx wrangler deploy` を実行する
3. 表示された URL を、ホストの `RELAY_URL` に伝える

- 使える人を絞るときは `npx wrangler secret put RELAY_PASSPHRASE` で合言葉を決め、ホストの `RELAY_PASSPHRASE` に伝える。
- 画面のファイルは `screen/` に置く(今は仮のページ)。
