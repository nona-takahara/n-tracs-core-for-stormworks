# CTCビークルのマイコン(試作)

[文書一覧](../README.md) · [割り当てファイル](ctc-layout.md) · [アドオン側の実装](../implementation/game-ctc.md)

盤面を7枚の画面に描き、アドオンと通信するマイコンです。ゲーム内では未検証です。操作部(押しボタンやタッチ)は、まだ作っていません。

```bash
pnpm ctc-vehicle        # dist/ctc_vehicle/NTRACS_CTC_Desk.xml を作る
pnpm test:ctc-vehicle   # 生成した Lua を動かして確かめる(Lua 5.3 が要る)
```

できた XML を、ゲームの `data/microprocessors` に置きます。

## 構成

```mermaid
flowchart LR
  K["Keypad CTC_S01〜S19"] --> L["link(受信の監視)"]
  L --> S["screen × 7"] --> M["160x96 の画面 × 7"]
  L -->|版| D1["Dial CTC_R01"]
  L -->|通信正常| Q["request × 5(1駅に1つ)"]
  O["操作部(未作成)"] --> Q --> D2["Dial CTC_R02〜R06"]
```

| Lua(`ctc_vehicle/src/`) | 役割 |
|---|---|
| `link.lua` | 全チャンネルの読み取り、版、`beat` を確かめ、結果を配る |
| `screen.lua` | 画面1枚を描く。7枚とも同じ Lua で、絵のデータだけが違う |
| `request.lua` | 押された要求を、12 tick 以上の長さにして送る |

結線(`main.sw-net`)と画面ごとのデータは、`ctc_vehicle/build.js` が作ります。チャンネルや画面が増えても、手で書き直す所はありません。

## ポート

| ポート | 種類 | 内容 |
|---|---|---|
| `CTC_S01`〜`CTC_S19` | 数値の入力 | 同じ名前の Keypad |
| `CTC_R01`〜`CTC_R06` | 数値の出力 | 同じ名前の Dial |
| `CTC_R02 Request`〜`CTC_R06 Request` | 複合の入力 | オンオフのチャンネル n が、その操作用チャンネルの bit n。押している間だけオンにする |
| `Screen 1`〜`Screen 7` | 映像の出力 | 160x96 の画面。盤面の左から順 |
| `CTC Status` | 複合の出力 | 状態ランプ。オンオフの ch1 = 通信正常、ch2 = 版の不一致、ch3 = この卓が操作権を持つ、ch4 = ほかの卓が操作権を持つ |

`Activate CTC`、`Release CTC`、`N-TRACS RESET` のボタンは、アドオンが直接読むので、マイコンにはつなぎません。

## 通信が正常でないとき

読めないチャンネルがある、版が違う、`beat` が60 tick 反転しない、のどれかなら、灯をすべて消して盤面を灰色にします。白い線を「在線なし」と読み違えないためです。その間の押下は捨て、復旧しても送りません。通信仕様は `beat` の停止で要求を止めることまでは求めていませんが、古い表示を見て操作できないように、同じ扱いにしています。

## Lua が tick をまたいで持つ値

Lua の内部の値は、マルチプレイで同期されません。そのため、受信した値で一定時間内に上書きされる値だけを持ちます。上書きされない値が要るときは、車両マイコンのリポジトリの `lib/state_sync.lua` を使います。

| Lua | 値 | そろうまでの時間 |
|---|---|---|
| `link.lua` | `age`、`last_beat`(`beat` の監視) | 正常なら6 tick 以内、`beat` が止まっていれば60 tick 以内 |
| `screen.lua` | `values`、`online` | 毎 tick |
| `screen.lua` | `trains`(ARC 要求の窓) | 窓の番号が一巡する144 tick |
| `request.lua` | `left`(要求を12 tick に延ばす残り時間) | 上書きされない。操作方式が決まったら、なくすか `state_sync` に載せる |

ARC の記号の点滅は、受信した窓の番号から拍子を取るので、値を持ちません。

## 盤面の絵(res/ctc_panel.json)

絵を、状態で変わる部分と変わらない部分に分けたデータです。`tools/ctc_panel/` が作ります。画素は、横に続く `[x, y, 幅]` の並びで表します。

| 項目 | 内容 |
|---|---|
| `white`、`gray` | 変わらない部分 |
| `tracks` | 軌道回路の線。`switches` の `k` を、先頭を下の桁として3進数に並べた数を「状態の番号」とし、`shown` と `lit` の、その番号のビットが、線を描くか、在線・鎖錠の色にするかを表す |
| `signals` | 信号機の灯。`ids` のどれかが進行を指示する現示なら点く |
| `switches`、`directions`、`arc`、`windows` | 転てつ器の灯、方向てこの矢印、ARC の記号、ARC 要求の窓 |

作り直すには、公開していないセグメントDBが要ります。そのため、作ったデータをリポジトリに置いています。

```bash
node tools/ctc_panel/export.js --segments=<セグメントDB> > panel.json
python3 tools/ctc_panel/lights.py panel.json res/ctc_panel.json
```

## ゲーム内で確かめること

- 画面の色の見え方と、1画面あたり最大550回ほどの矩形の描画が重くないこと。
- Keypad の値が、複合信号と Lua を通っても変わらないこと。
