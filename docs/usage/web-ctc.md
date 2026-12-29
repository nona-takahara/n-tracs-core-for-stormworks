# Web CTC の表示画面(試作)

[文書一覧](../README.md) · [図面の生成](diagram.md)

連動装置の状態を、全線の配線図の上に表示する画面の試作です。サーバーはまだないので、画面の操作で仮の状態を入れて確かめます。

```sh
pnpm web-ctc --segments=<セグメントDB>   # dist/web_ctc.html を作る
```

セグメントDBがあると、軌道回路の境界や転てつ器の左右の順番が、実際の線形に合います。`res/soya-express.project.toml` が指す場所にあれば、指定はいりません。なくても作れますが、順番が実際と違うことがあります。セグメントDBは Git の管理に入れません。

できた HTML は、1つのファイルだけでブラウザーで開けます。図面と同じく、Lua 5.3 が要ります。

線路と信号機の位置は、図面(`pnpm diagram`)の全線の配置を引き伸ばして使います。`signal.toml` や `diagram.toml` を直したら、作り直します。

見た目(黒地、線の色、信号機の形)は、Teinishi さんの表示盤の試作に合わせています。

## 状態の渡し方

`ctc.apply()` に、アドオン(`src/n_tracs_soyabridge/web_ctc.lua`)が送るキーと値を、そのまま渡します。渡したキーだけが変わります。

```js
ctc.apply({ "track.NHB5LT.short": 1, "switch.NHB21.k": 2, "signal.NHB5R.aspect": 4 });
```

サーバーと画面の間の通信は、まだ決まっていません。

信号機と転てつ器の名前は、駅の記号を省いた番号だけで表示します(CTC ビークル版と同じです)。
