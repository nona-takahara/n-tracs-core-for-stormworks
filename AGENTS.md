# CLAUDE.md

このファイルは、このリポジトリで作業する Claude Code（claude.ai/code）への案内です。

## プロジェクトの概要

**Stormworks** 向けに移植した N-TRACS（鉄道連動システム）です。Sawyer Island の模型鉄道「宗弥急行（Soya Express）」の地上信号、軌道回路、転てつ器を制御します。中核のロジックは Lua で、ビルドの仕組みは Node.js で書かれています。

## ビルド

```bash
pnpm build
```

`node index.js` が実行され、次のことを行います。

1. `res/area_track.json` から `res/area_track.lua` を再生成する（古い場合のみ）
2. `res/signal.toml` から `res/signal.lua` を再生成する（古い場合のみ）。`controlled_by` のグラフを DFS で調べ、循環があれば誤りにする
3. 手作業のデータを検査する。相互参照、経路の連続性、転てつ器の設定、ARC の設定（`build/check_arc.lua`）を調べ、誤りがあってもビルドは止めない。出力と配置まで進めてから全部を列挙し、終了コードを 1 にする(下の 2 の循環と、`res/ctc_layout.json` の値のずれも同じ扱い)
4. `storm-lua-minify` で `script.lua` を `dist/script.min.lua` に minify し、131,071 字の上限を超えていれば警告する
5. `.env` に `NTRACS_SW_DIR` があれば、出力を Stormworks のミッションディレクトリへコピーする

Windows 側の `pnpm` を使います。npm は使いません。

## テスト

- ビルド内チェック（`pnpm build`）は、手作業で作って渡すデータの誤りを検出します。
- `pnpm test` は、適合検査では見つけられない誤りを見る軽いテスト（`tests/repro_*.lua`）を実行します。適合検査で足りるテストは `tests/covered/` に分けてあり、普段は実行しません（`pnpm test:covered` で動きます）。
- `pnpm test:minify-diff` は、名前を変える最適化が動作を変えていないかを、2つの minify 結果を同じ場面で動かして比べます。方針として、目的別に `test:何々` を作り、`pnpm test:full` はそれらを呼ぶ階層にします（今はこのテストと `test:spec` がその形です）。
- `pnpm test:spec` は、`CoreModel.tla` の規則が Lua の実コードと一致するかを、TLA+ の検査器で調べます（Java と `tla2tools.jar` が要ります）。PR では CI（`.github/workflows/spec.yml`）が自動で実行します。マージの必須条件にはしません。
- `pnpm test:requirements` は、本番の配線で動かした Lua の実コードに、`CoreRequirements.tla` の要求をかけます。4コアで20〜30分かかり、食い違いが1件でもあれば失敗します。`--layouts` を付けると、小さな配線で動かします（1分ほど）。`res/area_track.json` は要りません。PR では CI が、乱数の場面を減らして自動で実行します。マージの必須条件にはしません。`test:full` からも呼びます。
- `pnpm test:full` は、軽いテストに加えて、`tests/heavy/` の重いテストと外部ツールの検証を実行します。外部ツールの検証を自動で実行するのは、このときと、CI だけです。重いテストは、本当に必要な箇所以外では実行しません。

`test:spec` と `test:requirements` は、Lua を選んだ場面で動かす適合検査で、証明ではありません。検証は形式検証と適合検査を中心に回し、回帰テストは、適合検査で見つけられないエッジにだけ足します。分担と、N-TRACS の Lua を直す手順は、`docs/implementation/verification-policy.md` の「形式検証とテストの関係」に従ってください。

詳しくは `tests/README.md` を参照してください。

## アーキテクチャ

3 つの層と、ARC（`src/n_tracs_arc/`。設定は `res/arc.lua`、詳細は `docs/arc.md`）からなります。

### 第 1 層: N-TRACS コア（`src/n_tracs_core/`）

フレームワークに依存しない鉄道のロジックです。`ntracs.lua` が全信号機、軌道回路、転てつ器のデータベースを持ち、`process()` のループを動かします。主な概念は次のとおりです。

- **Track**（`track/track.lua`）: 論理的な軌道回路。予約の状態は `book_type.lua` にある
- **Signal**（`signal/signal.lua`）: てこで操作する信号機。進路鎖錠、ASR（接近鎖錠リレー）、過走防護を持つ。`controls[]` で親てこの操作を波及させる（多段可。循環はビルド時に検査する）
- **Switch**（`switch/switch.lua`）: 転てつ機。W（要求）と K（実際）の位置を持つ
- **TrafficDirectionSwitch**（`switch/traffic_direction_switch.lua`）: 単線の双方向制御に使う、ソフトウェア上の仮想レジスタ。W は周期をまたいで保持し、K は次の周期に W に従う（物理的な応答はない）。鎖錠の条件は Switch と同じ
- **TrafficDirectionLever**（`signal/traffic_direction_lever.lua`）: 単線の運転方向を決めるてこ。反位が出し側、定位が受け側
- **OpeningLever**（`signal/opening_lever.lua`）: 開通てこ。反位で転てつ器を転換し、過走余裕区間を予約する。`setInput()` で扱う

Core が守るべきことの正本は `docs/requirements/CoreRequirements.tla` だけです。未決事項も同じファイルにあります。今の実装の規則は `docs/implementation/CoreModel.tla` に写してあります（正しさの根拠ではありません）。検証の進め方は `docs/implementation/verification-policy.md` にあります。`SPEC_CORE.md` は参照を停止した過去の資料なので、仕様の根拠にしません。

`CoreRequirements.tla` の `Slack`（T-01〜T-03 で許す遅れ）の値は、TLA+ では事前に決めません。普段の照合と CI では測らず、以前に測った最小値 + 10 tick を上限として判定します（値は `tests/spec/run_requirements.js` の `SLACK_LIMIT`）。重いテストも回す段階では、`--slack=measure` で測り直してもかまいません。測り直したら、上限の値も直します。

### 第 2 層: Soya Bridge（`src/n_tracs_soyabridge/`）

N-TRACS コアのオブジェクトを Stormworks のゲーム内オブジェクトに対応づける統合層です。

- `soya_bridge.lua`: `Ntracs` のインスタンスを作り、エリア、車両、ブリッジを管理する
- `track_bridge.lua`: 論理的な軌道回路を、マップ上のエリアに対応づける
- `switch_bridge.lua`: 論理的な転てつ器を、車両の操作に対応づける
- `vehicle_info.lua`: `TRAIN*` という名前の看板から車軸の位置を読み、信号の現示を車両のダイヤルで送り返す
- `area.lua`: 複素数の計算（`src/utils/complex.lua`）で点と多角形の内外を判定し、列車の在線を調べる

### 第 3 層: エントリポイントと設定

- **`script.lua`**: Stormworks アドオンのエントリポイント。ライフサイクルのフック（`onCreate`、`onTick` など）を実装する
- **`res/area_track.lua`** と **`res/signal.lua`**: JSON と TOML からの自動生成。直接編集しない
- **`res/switch.lua`**、**`res/signal_alias.lua`**、**`res/crossing.lua`**、**`res/arc.lua`**、**`res/utils.lua`**: 手書きの設定

### `onTick` の 6 段階

1周期は 6 tick です。車両の読取と配信の tick には、ほかの処理を入れません(詳細は `docs/implementation/soya-bridge.md`)。

1. 車両の部品データとCTC卓の要求を読む
2. 車軸の探索の前半(列車の検知)
3. 車軸の探索の後半と、Core への入力
4. `Ntracs.process()` と踏切の処理、エリアのコールバックと ARC(`before_broadcast` のあとの `sw:arc_process()`)
5. 信号の現示を車両とCTC卓へ送り、遅延コマンドを実行する
6. Web CTC へ送る

## 設定ファイル

| ファイル | 作り方 | 用途 |
|------|--------|---------|
| `res/area_track.json` | 半自動（`storm-n-tracs-editor-line`） | エリアの多角形の頂点と、軌道回路との対応。Git の管理外。`docs/usage/area-track.md` を参照 |
| `res/signal.toml` | 手書き | 信号機とてこの定義（進路、コールバックを含む）。`docs/signal-toml.md` を参照 |
| `res/switch.lua` | 手書き | 転てつ器の定義。`docs/switch-lua.md` を参照 |
| `res/signal_alias.lua` | 手書き | CTC の別名とてこ ID の対応。`docs/aliases-lua.md` を参照 |
| `res/proxy/` | 生成（`tools/make_proxy_segments.js`） | 座標が架空の代理。`res/area_track.json` がないときに、ビルドとテストが自動で使う。編集しない。ゲームへは配置できない |
| `res/area_track.lua` | 生成 | 編集しない |
| `res/signal.lua` | 生成 | 編集しない |

## 環境

`template.env` を `.env` にコピーし、`NTRACS_SW_DIR` に Stormworks のミッションディレクトリを設定すると、ビルド時に自動で配置されます。

## Lua の実行環境

Lua の実行環境は Stormworks 内の **Lua 5.3** です。`server`、`property`、`matrix` などのグローバルと、Stormworks のライフサイクル関数を使えます。

## GitHub 操作と作業の帰属（Claude Code）

- コミットや PR の作成などの書き込み操作は、クラウドならば GitHub 接続ツールを使う。ローカルならば規定の署名を忘れない。
- この方針は、Claude Code が実施した作業をユーザー本人の作業と区別するためのユーザーの希望である。
- PR・Issue・報告では、Claude Code が実施した検証とユーザーが申告した検証を分ける。ユーザーの了承や賛辞を、ユーザー自身が検証したという申告として扱わない。

## GitHub 操作と作業の帰属（Codex）

- コミットや PR の作成などの書き込み操作は、GitHub 接続ツールを優先する（ローカルの `git commit` や `gh` による書き込み操作をなるべく避ける。）。
- この方針は、Codex が実施した作業をユーザー本人の作業と区別するためのユーザーの希望である。
- 読み込み操作は使いやすいものを使用してよい。
- PR・Issue・報告では、Codex が実施した検証とユーザーが申告した検証を分ける。ユーザーの了承や賛辞を、ユーザー自身が検証したという申告として扱わない。
