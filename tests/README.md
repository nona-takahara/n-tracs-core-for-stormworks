# テストケースの書き方

実地テスト（Stormworks上での実運用）で見つかったバグを、ゲームを介さずに
Lua単体で再現・固定化するためのしくみです。ロジック層(`src/n_tracs_core`)は
`server` などのStormworks APIに依存していないため、`lua` コマンドだけで
本番と同じ信号・軌道回路の組み合わせを動かせます。

## 準備

```sh
pnpm install      # toml パッケージなどdevDependenciesの取得(初回のみ)
node tests/gen_res.js
```

`tests/gen_res.js` は `res/area_track.json` / `res/signal.toml`（実際の運用データ）
から `res/area_track.lua` / `res/signal.lua` を生成します。中身は `pnpm build`
と同じジェネレータを使っているため本番ビルドと同一です。圧縮や `dist/` への配置は
行わないぶん高速です。生成物なので `.gitignore` 済み・コミット不要ですが、
`res/area_track.json` や `res/signal.toml` を編集した後は再実行してください。

`res/area_track.json` は Git の管理外です。ないときは、座標が架空の代理(`res/proxy/area_track.json`)を
自動で使います。テストに座標を直接書くと代理で動かないので、座標は読み込んだデータから取ってください。

## 実行

1ファイルだけ実行する場合:

```sh
lua tests/repro_arc.lua
```

失敗すると `os.exit(1)` するので、そのままCIの合否判定にも使えます。

`tests/repro_*.lua` を全部まとめて実行してサマリを見たい場合:

```sh
pnpm test
```

`pretest` で `tests/gen_res.js` が自動実行されてから、`tests/run_all.js` が
`tests/repro_*.lua` を1本ずつ別プロセスとして実行し、最後に

```
[PASS] tests/repro_arc.lua
[FAIL] tests/repro_xxxx.lua
    [NG] cycle3: ... (expected=true, actual=false)
    1 / 5 件のアサーションが失敗しました
============================================================
4 / 5 件のテストファイルが成功しました
```

のような一覧を表示します。失敗したファイルの `[NG]` 行だけを抜き出して表示
するので、まとめて実行してもどこが壊れているかすぐわかります。1件でも失敗
すれば非0終了するので、CIにもそのまま組み込めます。

## 書き方のコツ

- **本番データをそのまま読み込む。** `tests/harness.lua` の `new_production_sw()` は
  `res/area_track.lua` / `res/signal.lua` / `res/switch.lua` / `res/signal_alias.lua`
  を script.lua と同じ順序でロードします。信号機・軌道回路の名前は本番と同じもの
  （`NHB5R`、`NHB5RT` など）がそのまま使えるので、実地テストの状況をID単位で
  忠実に再現できます。ただし本当に必要な範囲だけをシナリオに登場させ、
  無関係な信号機・進路には触れないようにする（＝関与する分だけ最小化する）と、
  assertが読みやすくなり、Claudeに渡したときの原因特定も速くなります。
- **在線は手動で切り替える。** 実車の代わりに `short` という
  `table<track_id, boolean>` を自分で書き換え、`h.tick(sw, short)` に渡します。
  `SoyaBridge:before_process()` は実車のaxle位置から在線を計算するため、車両を
  スポーンさせないテストではそのまま使えません。
- **1回の `tick()` が1論理サイクル。** `script.lua` の `onTick` は6tickごとに
  `before_process` → `process(6)` を1回実行する構成になっています
  （`Phase = (Phase + 1) % 6` を参照）。`h.tick()` はこれ1回分に相当するので、
  「6サイクルごとに在線を切り替える」＝「`h.tick()` を呼ぶたびに `short` を
  更新する」と考えて問題ありません。
- **assertはソフトアサートで積み上げる。** `h.new_checker()` が返す `Checker` の
  `check(label, actual, expected)` は失敗しても止まらず記録だけして継続します。
  1件失敗した時点で打ち切られると、後続のサイクルで状態がどう壊れていくのか
  わからなくなるため、時系列で複数の時点を確認するテストとは相性が悪いです。
  最後に `report()` を呼ぶと集計し、1件でも失敗していれば非0終了します。
- **`aspect` は1サイクル遅れる。** `Signal:process()` は次の現示を `nextAspect` に
  貯めるだけで、実際に `aspect` へ反映されるのは次の `before_process()` 時です。
  「このサイクルでHRが扛上したのに、まだ`aspect`が0のまま」は多くの場合バグでは
  なく仕様なので、assertを書く前に一度 `print` で実際の値の推移を確認することを
  おすすめします。
- **失敗する状態のまま提出してよい。** 目的はバグの固定化なので、現状のコードで
  `check()` が `[NG]` になるテストをそのまま用意し、「このテストが通るように直して
  ほしい」という形でClaudeに渡すのが最も伝わりやすいです。

## ファイル構成

- `tests/gen_res.js` — 本番データから `res/area_track.lua` / `res/signal.lua` を生成
- `tests/harness.lua` — `new_production_sw()` / `tick()` / `new_checker()` を提供
- `tests/template.lua` — 上記を使った最小のひな形。`tests/repro_*.lua` としてコピーして使う（ひな形自体は `pnpm test` で実行しない）
- `tests/run_all.js` — `tests/repro_*.lua` を一括実行してサマリを表示する（`pnpm test`）
- `tests/covered/` — 適合検査で足りるテスト。`pnpm test` では実行しない
- `tests/heavy/` — 時間のかかるテストと、外部ツールの検証

## テストの層

どの手段が何を保証し、形式検証とどう違うかは、[検証指針](../docs/implementation/verification-policy.md#形式検証とテストの関係)にまとめてある。

| 層 | 実行 | 確かめること |
|---|---|---|
| ビルド内チェック | `pnpm build` | 手作業で作って渡すデータの誤り |
| 軽いテスト | `pnpm test` | 適合検査では見つけられない、ロジックとツールチェーンの誤り(下の「既存のテストの分け方」) |
| minify 結果の比較 | `pnpm test:minify-diff` | 名前を変える最適化が、動作を変えていないか(下の「minify 結果の比較」) |
| 図面の生成 | `pnpm test:diagram` | `pnpm diagram` が求める線路のつながり・分岐・長さ(架空の小さな配線と、本番の `signal.toml`)。PR では CI が実行する |
| Core の規則の照合 | `pnpm test:spec` | `CoreModel.tla` の規則が、Lua の実コードと一致するか([検証指針](../docs/implementation/verification-policy.md)) |
| 要求の照合 | `pnpm test:requirements` | 動かした Lua が、`CoreRequirements.tla` の要求を守るか(下の「要求の照合」) |
| フルテスト | `pnpm test:full` | 軽いテストに加えて、minify 後のスクリプト、minify 結果の比較、Core の規則の照合、要求の照合、ARC の総当たり |

方針: 目的別に `test:何々` を作り、`test:full` はそれらを呼ぶ階層にする。今は `test:minify-diff`、`test:spec`、`test:requirements` がこの形で、他の工程(軽いテスト、ビルド、スモーク、ARC の総当たり)は、まだ `tests/heavy/run_full.js` に直接書いてある。

PR では、CI(`.github/workflows/spec.yml`)が `test:spec` と `test:requirements` を実行する。結果は参考で、マージの必須条件にはしない。どれを走らせるかは、PR 全体で変えたファイルから `tests/spec/select.js` が選ぶ。表のどの行にも当たらないファイルがあれば、全部を走らせる。手で動かすときも全部を走らせる。Core の開発中は、配線と現示(`res/signal.toml` など)だけの変更でも本番の配線を調べる。Core の完成後は、`select.js` の `CORE_IN_DEVELOPMENT` を `false` にして外す(時期は Nona が決める)。軽いテストとビルドは `.github/workflows/test.yml` が、座標が架空の代理を使って動かす。

時間のかかるテストは、たいてい疑い深すぎるので、`tests/heavy/` に分けて、本当に必要なときだけ実行する。外部ツールの検証を自動で実行するのは、フルテストのときと、CI だけである。`tests/heavy/sim_ats.lua` と `tests/heavy/measure_start_points.lua` は合否を出さない道具で、フルテストにも含めない。

## 字数と処理時間の計測

合否を出さない道具で、フルテストにも含めない。改修の前後を同じ条件で比べるために使う。先に `pnpm build` を実行する。

```sh
node tests/heavy/measure_size.js [<minify後の.lua>]          # minify 後の字数を、元のファイルごとに数える
lua tests/heavy/measure_tick.lua [source|<.lua>] [列車の本数] [周期数] [--profile] [--trace=<出力先>]
```

`measure_tick.lua` は、列車、駅側のビークル、ゲーム内CTC卓、Web CTC を置いた場面で `onTick` を回し、tick の種類ごとの時間を出す。`server` の呼び出しはスタブなので、測るのは Lua の計算だけである。`--trace` の出力を2つのビルドで比べると、`server` へ出した呼び出しが同じかを確かめられる。場面の詳しい条件は、ファイルの先頭にある。

## 既存のテストの分け方

テストは、適合検査(`test:requirements`、`test:spec`)で足りるかどうかで分ける。

| 置き場 | テスト | 理由 |
|---|---|---|
| `tests/`(`pnpm test`) | `repro_arc.lua`、`repro_arc_index.lua`、`repro_arc_spec.lua`、`repro_arc_manual.lua` | ARC の動き。適合検査は ARC を動かさない |
| 〃 | `repro_area_search.lua` | 車軸からの在線の検知。適合検査は、在線を場面の表から与える |
| 〃 | `repro_send_rule.lua`、`repro_send_rule_empty.lua` | エリアのコールバックと、その生成。適合検査は動かさない |
| 〃 | `repro_web_ctc.lua` | Web CTC の通信とコマンド。適合検査は動かさない |
| 〃 | `repro_auto_reset.lua` | てこの自動復位。要求にないので、`test:requirements` では直接確かめられない |
| `tests/covered/`(`pnpm test:covered`) | `repro_hokko_horuto.lua` | 掘戸線の単線区間の進路。N-TRACS のロジックだけを見るので、適合検査で足りる |

`repro_hokko_horuto.lua` は、2026-12-28 に、Lua をわざと壊して確かめた。このテストが失敗する壊し方6通り(進入の判定を逆にする、自動復位をやめる、信号制御区間の在線を見ない、進入を検知しない、転てつ器の鎖錠を認めない、総括制御を伝えない)を、`test:spec` も `test:requirements` もすべて見つけた。ただし、てこの自動復位は要求にないので、`test:requirements` は、そのために起きるほかの食い違い(S-06 など)で見つけている。自動復位は `repro_auto_reset.lua` に切り出し、`pnpm test` で確かめる。

`tests/covered/` のテストは、フルテストにも含めない。新しいテストを足す前に、適合検査で見つかるかを確かめる([検証指針](../docs/implementation/verification-policy.md)の「N-TRACS の Lua を直す手順」)。

## 要求の照合

`pnpm test:requirements` は、Lua の実コードを動かし、その記録に `CoreRequirements.tla` の式をそのままかける([検証指針](../docs/implementation/verification-policy.md)の検査3)。Java、Lua 5.3、`tla2tools.jar` が要る。jar がなければ SKIP になる。

配線は2種類ある。Lua を直したら、両方で確かめる。

| 配線 | 実行 | 向いていること |
|---|---|---|
| 本番の配線 | `pnpm test:requirements` (4コアで20〜30分) | 実際の進路の組合せと、誘導、仮想方向分岐器 |
| 小さな配線 | `pnpm test:requirements --layouts` (1分ほど) | 本番の設定にない、開通てこ、閉路鎖錠、保留鎖錠、進路外の転てつ器、発点の転てつ器、現場扱いの転てつ器(仮想方向分岐器を除く) |

エリアの座標(`res/area_track.json`)は要らない。在線は場面の表から与え、軌道回路の名前は、信号機と転てつ器の設定から拾う。そのため、車軸からの在線検知は調べていない。

### 直したことを確かめる

1. 直す前に、比べる相手を残しておく。

   ```sh
   pnpm test:requirements --work=temp/before
   ```

2. 直しながら、関係のある場面だけを動かす。場面の名前は、食い違いの一覧に出る。`--show` は、場面の経過を周期の順に表示する。

   ```sh
   pnpm test:requirements --scene='誘導 SNH12L のあと SNH13RZ' --show
   ```

3. 全部の場面で比べる。「消えた」「残った」「新しく出た」に分かれる。

   ```sh
   pnpm test:requirements --base=temp/before
   ```

乱数の場面では、Lua を直すと、その先の列車等の動きも変わる。直した食い違いの代わりに、もとからあった別の食い違いが「新しく出た」に入ることがある。`--show` で経過を見て、直したことが原因かどうかを確かめる。

PR では CI が検査をかけ、食い違いが1件でもあれば失敗にする。本番の配線は `--quick` で動かし、時間を短くするために `--shard` で4組に分けて並べる。結果は、実行の画面の Summary に出る。結果は参考で、マージの必須条件にはしない。

### 作り

| ファイル | 役割 |
|---|---|
| `tests/spec/record_requirements.lua` | 記録係。場面を作って `SoyaBridge` の `before_process()` と `process()` を呼び、周期ごとの状態を書き出す。合否は判定しない |
| `tests/spec/RequirementsLuaCheck.tla` | Lua の値を要求の変数に写し、要求の式をかける |
| `tests/spec/run_requirements.js` | 上の2つを動かし、食い違いを条件の番号ごとに集計する。オプションの一覧は、ファイルの先頭にある |

- 写し方が一つに決まらない値は、`--virtual`(仮想方向分岐器の開通方向)と `--lock`(接近鎖錠が効いている期間)で選ぶ。片方の写し方だけで破れる条件は、写し方のせいかもしれない。
- T-01〜T-03 は、`run_requirements.js` の `SLACK_LIMIT`(以前に測った最小値に10を足した値)で判定する。重いテストも回す段階では、`--slack=measure` で最小値を測り直してもよい。測り直したら `SLACK_LIMIT` を直す。
- 現場扱いの転てつ器(仮想方向分岐器を除く)は、鎖錠されている間は転換できないものとして動かす。転換指令では転換しないので、E-04 も、鎖錠されている間に転換しないことだけを見る。仮想方向分岐器には、この例外を認めない。
- 小さな配線の過走防護の時素は、`layouts.lua` の3倍にする。列車等が着点に着いてから過走し、着点へ後退するまでを、その時素のうちに試すためである。
- 調べるのは、作った場面の中だけである。全状態の探索ではない。
- 時間の大半は、要求の式の判定にかかる。2026-12-28 に測ると、CPU の9割ほどが TLC による式の解釈で、記録の読み込みと変数への写しは合わせて2割に満たなかった(測り方が違うので、足して10割にはならない)。47の進路、31の自動信号、12の転てつ器の組合せを、すべての周期で調べ直すためである。重いのは S-06、P-1、S-03、P-3 の順だった。
- 同じ状態の判定を省けば速くなるが、省かない。要求の式が変わったときに、食い違いを見逃すおそれがあるためである。

## minify 結果の比較

名前や定数を変える最適化(storm-lua-minify の `--assume-closed-field-names`、`--global-renaming`、`--constant-optimizations`)が動作を変えていないかを、2つの minify 結果を同じ場面で動かして確かめる。

```sh
pnpm build            # 先に1回(res/build_info.lua を作る)
pnpm test:minify-diff
```

基準(field名・global名の短縮と定数最適化を切る)と候補(`--assume-closed-field-names`。セーブデータのキー `ui_id`、`cheatBattery`、`recommendedSettings` は、`g_savedata` を経由する読み書きなら自動で守られるが、念のため `--never-rename-field` で明示)を、同じ場面で動かして記録を比べる。候補のフラグは、`index.js` と共有する `build/minify_flags.js` の `MINIFY_FLAGS` で、基準は同じファイルの `REFERENCE_FLAGS` である。

- 入っている storm-lua-minify が `--assume-closed-field-names` を持たない版(0.9.1 など)のときは、「SKIP」と表示して成功で終わる。別の版を試すときは、環境変数 `STORM_LUA_MINIFY_CLI` に、その `dist/cli.js` のパスを指定する。
- 作ってある2つの出力を直接比べるときは、`node tests/heavy/diff_minified.js <基準.min.lua> <候補.min.lua>` を使う。
- 場面は `tests/heavy/trace_minified.lua` にある。車両1台(軸2本)を全エリアの重心に沿って走らせ、信号を1つずつ設定・解除し、ARC を動かして、Stormworks API(`server.*`)へ出した呼び出しの記録を取る。記録が同じなら「一致しました」と出る。
- `pairs` の並びは Lua 5.3 が実行ごとに変える。そのまま比べると、競合する進路の勝敗などで基準同士でも記録が変わるので、場面では `pairs` をキー順の走査に差し替えている。tick ごとに呼び出しを並べ替えて比べる。
- `?nt help` と `?nt debug` は場面に入れない。どちらも `pairs` の並びや、オブジェクトのキーそのものを文字列にして出すため、短縮すると出力が変わる。
- この場面が通る経路は一部である。場面が通らない経路の名前は、壊しても検出できない(短縮後の出力で名前を1つずつ壊して試すと、一部は検出できなかった)。

## ARC のシミュレーション

ARC の規則は `docs/implementation/arc.md`、前提と確定した事項は Docs「宗弥急行 ARC 制御仕様」の末尾にある。

| ファイル | 役割 | 実行 |
|---|---|---|
| `tests/repro_arc.lua` | ARC の規則の確認（`pnpm test`） | `lua tests/repro_arc.lua` |
| `tests/repro_arc_spec.lua` | Docs「ARC 仕様書(草案)」の判断(古い状態の消去、予約資源の取り込みと返却、除外の解除、時素、要求済みの待ち、経過時間の受け取り)と、車軸からの観測が全走査と同じ軌道回路を返すことの確認（`pnpm test`）。指令値は先頭軸の軌道回路にだけ載せる | `lua tests/repro_arc_spec.lua` |
| `tests/repro_arc_manual.lua` | 手でてこを扱ったときの ARC の動き(通ったら済み、取り消したら手扱い)、停止のセーブ、トークンを外す操作（`pnpm test`） | `lua tests/repro_arc_manual.lua` |
| `tests/heavy/explore_arc.lua` | 複数列車を動かし、動けなくなる組み合わせ（警報あり・なし）を探す運転シミュレーション。列車は現示に従って一定速度（既定 4 m/周期＝約 144 km/h）で進む。警報なしで固まるか、上限に達すると失敗する | `lua tests/heavy/explore_arc.lua 駅` |
| `tests/heavy/measure_start_points.lua` | 1 本の列車を流し、信号の現示から制御開始点を決める現示シミュレーション。110 km/h、実効視認距離＝制動距離＋10 秒 | `lua tests/heavy/measure_start_points.lua [km/h] [軸距] [Y] [余裕秒] [減速度]` |
| `tests/heavy/gen_track_lengths.js` | エディタのデータから軌道回路の実長を求め、`tests/heavy/track_lengths.lua` を作る（生成物は直接編集しない） | `node tests/heavy/gen_track_lengths.js [--report]` |

- 運転シミュレーションと現示シミュレーションは、別々のモデルで動く。速度の仮定が揃っていない（運転は 144 km/h 相当、現示は 110 km/h）。ARC の確定には現示シミュレーションを使い、運転シミュレーションは「ARC が黙って固まらない」ことの確認に使った。
- 2 つを 1 つの複数列車・加減速ありのモデルにまとめる構想がある。こちらは複数列車の単純な表引きのモデル、`runcurve-planner` は 1 列車の熟練運転士モデル、という分担である。まとめるときに、ブレーキなど手書きの定数（`measure_start_points.lua` の `BRAKE`、現示ごとの速度）を、`runcurve-planner` の車両特性から生成した表に替える。他リポジトリは読むだけにする。

## ATS のシミュレーション

`tests/heavy/sim_ats.lua` は、ATS の地上側(Area の callback が先頭の軸へ送る H0)を、運転士モデルを持つ列車で確かめる。
運転士役は信号現示だけを見て先読み制動し、ATS は H0 だけを独立に見る。単独走行、後追い、折り返し・入換を走らせる。
使い方と前提は、ファイルの冒頭に書いてある。
