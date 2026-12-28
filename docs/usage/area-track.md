# area_track リファレンス

[文書一覧](../README.md) · [Core の要求](../requirements/CoreRequirements.tla)

Area の形状と軌道回路との対応は、宗弥急行の路線データです。Soya Bridge がこのデータと軸の位置から在線を判定し、Core には論理軌道回路の在線情報を渡します。Core 自体は Area の形状を扱いません。 [構成と分離方針](../implementation/architecture.md) も参照してください。

## ファイル構成

| ファイル | 管理方法 |
|---|---|
| `res/area_track.json` | **Storm N-TRACS Editor (旧版)** で編集または **Storm N-TRACS Editor Line** で生成する。手書きは非推奨 |
| `res/proxy/area_track.json` | 座標が架空の代理。`res/area_track.json` がないときに使う。下の「代理のデータ」を参照 |
| `res/proxy/soya-express.segments.json` | 代理のセグメントDB。`tools/make_proxy_segments.js` が作る |
| `res/area_track.lua` | ビルド時に `area_track.json` から自動生成。直接編集不可 |

エリアポリゴンの頂点座標やトラックとエリアの対応付けはすべて Storm N-TRACS Editor 上で行い、エクスポートした JSON を `res/area_track.json` に置いてください。ゲームデータの写しなので、このファイルと本物のセグメントDBは Git の管理外です。

## ビルドの動作

`pnpm build` 実行時、`area_track.json` の更新日時が `area_track.lua` より新しい場合のみ再生成されます。JSON を更新したら必ずビルドを実行してください。

## 代理のデータ

`res/area_track.json` がない環境でも、`pnpm build` と `pnpm test` は動きます。代わりに `res/proxy/area_track.json` を読み、「代理を使います」と表示します。置き場所を変えたり、写したりする必要はありません。

代理で確かめられるのは、軌道回路のつながり、送信の条件、参照の誤りなど、座標によらないことです。ゲームでは使えません。

- **合わせてあるもの**: Area と軌道回路の対応、Area どうしの隣接、送信の条件、キロ程で書かれた区間の長さ
- **架空のもの**: 座標、曲線の形、線路の間隔、車庫内のセグメントの長さ
- **目安にならないもの**: minify 後の字数。本物のほうが頂点が多いので、代理では少なく出る

取り違えを防ぐため、代理で作った結果は `dist/script.proxy.min.lua` に出ます。代理のまま `NTRACS_SW_DIR` へ配置しようとすると、エラーで止まります。

### 代理を作り直す

`res/soya-express.project.toml` を変えると、代理が古いことを知らせる警告が出ます。`storm-n-tracs-editor-line` の `export_ntracs` をビルドし、次を実行してください。

```sh
node tools/make_proxy_segments.js <export_ntracs のパス>
```

このスクリプトが読むのは、公開しているプロジェクトと軌道回路の長さだけです。本物のセグメントDBは読みません。セグメントを増やしたときは、スクリプトの `LAYOUT` に、新しい点の置き方を足してください。
