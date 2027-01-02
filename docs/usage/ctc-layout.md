# ゲーム内CTCの割り当てファイル(res/ctc_layout.json)

[文書一覧](../README.md) · [アドオン側の実装](../implementation/game-ctc.md)

チャンネルのビット割り当てと、ARC要求の窓の正本です。アドオンはこのファイルから生成した表を使い、卓を作る人にも同じファイルを渡します。信号の意味と通信の手順は「ゲーム内CTC 通信仕様」にあります。

## 項目

| 項目 | 内容 |
|---|---|
| `format` | このファイルの書式の名前。読み方が変わるときに番号を上げます |
| `version` | 割り当ての版(16bit)。`version` フィールドで送り合う値です |
| `types` | 種類ごとのフィールドの並び `[名前, 幅]` と、key の接頭辞 `prefix` |
| `addon_to_desk` | 表示用のチャンネル(Keypad)。`name` が部品の名前です |
| `desk_to_addon` | 操作用のチャンネル(Dial) |
| `arc_windows` | ARC要求の窓。`index` が `arc.window.index` の値です |

`label` は窓の名前で、画面の表示に使えます。

## ビットの位置

ビット番号はLSBを1とします。`items` の各要素は、`bit` の位置から始まり、`types` の順にフィールドを下位から詰めたものです。`id` は軌道回路・転てつ器・てこ・駅の名前です。

フィールドの名前(key)は、`prefix`・`id`・フィールド名のうち、あるものを `.` でつないだものです。たとえば `{"bit": 1, "type": "shunt", "id": "SNH11R"}` は、bit 1 の `signal.SNH11R.input` と、bit 2〜3 の `signal.SNH11R.aspect` です。

## 版

すべてのチャンネル(`addon_to_desk`、`desk_to_addon` の順)の全フィールドを `チャンネル名,開始ビット,幅,key` の行にし、LFで終端して順に並べた文字列の、SHA-256の先頭16bitです。`types` の名前、`label`、`arc_windows` は版に含みません。

## 編集する

項目を足したり並べ替えたりしたら、`bit` は仮の値のままで次を実行します。`bit` と `version` を書き直します。

```bash
node build/generate_ctc_layout.js --fix
```

値が並び順と合わないと、`pnpm build` は出力まで進んでから終了コード 1 で終わり、`pnpm test` は失敗します。版を上げる時期は、卓の側の準備に合わせて決めます。
