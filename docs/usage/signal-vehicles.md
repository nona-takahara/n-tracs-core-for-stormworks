# 信号ビークルの生成

[文書一覧](../README.md)

テンプレートのビークルの部品の名前を差し替えて、信号ビークルを作ります。アドオンエディタで置いたビークルは、置いた場所を保ったまま中身を作り直せるようにします。**ゲーム内では未確認です。**

```bash
pnpm signal-vehicles --config=<設定.toml> [--previous=<置いてあるアドオンのフォルダー>] [--segments=<セグメントDB>]
```

結果は `dist/signal_vehicles` に書きます。アドオンのフォルダーは書き換えません。

- `vehicles/`: 作ったビークル。`--previous` にあったものは同じファイル名、ないものは `<信号機名>.xml`
- `report.json`: 差し替え(`updated`)、追加(`added`)、書き出さなかったもの(`untouched`)

## テンプレートの約束事

- 信号機の名前を入れる所は、部品の名前に `{signal}` と書く。同じ柱の2本目からは `{signal2}`、`{signal3}`。順は `res/diagram.toml` の `shared_mast`。
- `N-TRACS RESET` ボタンを1個だけ置く。中心のずれを求める基準にも使う。ボタンがないと、アドオンは信号機を登録しない。
- 基準のボタンは、置いたときの向きと場所の目印になる。テンプレートを直すときは、このボタンと灯の位置関係を保つ。

## 設定

```toml
anchor = "N-TRACS RESET"   # 省略できる
exclude = []               # ビークルを作らない信号機

[templates]                # パスは、この設定ファイルから
default = "main.xml"
[templates.kind]           # main, auto, shunt, shunt_call_on
shunt = "shunt.xml"
[templates.mast]           # 同じ柱の本数
2 = "two.xml"
[templates.signal]         # 信号機ごとの指定(いちばん優先)
NHB4R = "special.xml"

[pose]
lateral = 2                # 線路の中心からの距離[m]。進行方向の左が正
```

`res/signal.toml` のてこだけのもの(`opening_lever`)は作りません。`res/diagram.toml` の `opposite_side` の信号機は、反対の側に置きます。

## 中心がずれたときの補正

テンプレートを直すと、ビークルの中心が動くことがあります。`report.json` の `updated[].correction.changed` が `true` のビークルは、アドオンの行列(回転 R、位置 t)を次のように直します。

```
R' = R × rotation
t' = t + R × translation
```

アドオンの `playlist.xml` はまだ読み書きしません。実物で形を確かめてから作ります。

## 場所の計算

`--segments` を付けると、追加する信号機の `pose`(ワールドの `x`、`y`、`z` と、列車の進む向き `heading`)を出します。場所は図面と同じ、軌道回路の境界です。ビークルを自動で置く処理は、まだありません。

## 実物で確かめること

今の実装は、次を仮定しています。

- 部品の名前は、XML の `o.custom_name` に入る。
- ビークルの中心は、部品の原点を囲む直方体の中央。1マスは 0.25 m。
- ビークルの軸は、回転なしで置くとワールドの軸と同じ。
- 書き出した XML をゲームが読め、名前を変えても結線が保たれる。
- セグメントDBの `y` がレールの高さを表す。
