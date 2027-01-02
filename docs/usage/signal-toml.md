# signal.toml リファレンス

[文書一覧](../README.md) · [Core の要求](../requirements/CoreRequirements.tla)

このファイル形式は、Soya Bridge が宗弥急行の信号・てこを組み立てるための設定です。Core は TOML を直接読みません。現示番号や現示コールバックはプロジェクト側の規約であり、Core の固定仕様とは区別します。 [構成と分離方針](../implementation/architecture.md) も参照してください。

`res/signal.toml` は信号てこと自動信号を定義するファイルです。ビルド時に `res/signal.lua` として生成されます（直接編集不可）。

信号IDは `[セクション名]` で決まります。命名規則は `<駅略称><番線><方向>` を推奨します（例: `NHB4R`、`SNH_SGN1`）。

## 半自動の信号機

```toml
[SIGNAL_ID]
start       = "軌道回路ID"       # 必須
destination = "軌道回路ID"       # 必須
direction   = "right"            # 必須: "left" | "right"
switches    = [{ sw = "転てつ器ID", t = "normal" }]  # 必須（なければ []）

route_lock       = ["軌道回路ID", ...]  # 必須（なければ []）
overrun_lock     = ["軌道回路ID", ...]  # 必須（なければ []）
overrun_lock_time = 0                  # 必須: 過走防護タイマー（秒）

signal_track     = ["軌道回路ID", ...]  # 必須
approach_track   = ["軌道回路ID", ...]  # 必須（なければ []。時素があれば保留鎖錠になる）
approach_lock_time = 20                # 必須: 接近タイマー（秒）

update_callback  = 'u.StandardAspectCallback_2nd(2)'  # 必須

# 以下はオプション
overrun_lock_fallback = false     # 無指定ならばfalse
controlled_by  = ["信号ID", ...]  # 総括制御元（循環不可、ビルド時チェックあり）
extra_controls = ["信号ID", ...]  # 総括制御先（TOML外のてこ用。循環チェック対象外）
closing_track  = ["軌道回路ID", ...]  # 閉路鎖錠の区間。無指定ならば閉路鎖錠なし
```

### 各フィールドの意味

`overrun_lock`・`overrun_lock_time` は、N-TRACSで過走防護区間の予約と時間条件を設定する項目です。本書では、この設定手法を「過走防護鎖錠」と呼びます。タイマーは着点の在線中だけ減り、0を下回ると過走防護を解きます。着点が非在線で、手前の区間が解錠済みなら、満了前でも予約を解放します。

| フィールド | 型 | 説明 |
|---|---|---|
| `start` | string | てこの直前の軌道回路ID。接近鎖錠の検査にも使われる |
| `destination` | string | 進路の着点となる軌道回路名。過走防護区間は `overrun_lock` で別に指定する |
| `direction` | string | 列車の進行方向。`"right"` または `"left"` |
| `switches` | array | 開通に必要な転てつ器条件。`t` は `"normal"`（定位）または `"reverse"`（反位） |
| `route_lock` | array | 進路鎖錠する軌道回路リスト。start〜destinationの間の軌道回路を列挙する。本システムでは自動的に1軌道回路ごとに解錠する進路区分鎖錠となる。 |
| `overrun_lock` | array | 着点より先の過走防護区間として予約・鎖錠する軌道回路リスト |
| `overrun_lock_time` | number | 着点の在線中に減算する過走防護タイマーの初期値（秒）。0でも解錠全体が即時完了するという意味ではない。条件は表の前の説明を参照 |
| `signal_track` | array | 信号制御欄。在線で停止現示を強制する軌道回路リスト。通常は route_lock + destination を含める |
| `approach_track` | array | 接近鎖錠の区間とする軌道回路リスト。空で `approach_lock_time` が0より大きければ、保留鎖錠にする（列車等の接近に関係なく、列車等が進入するか時素が切れるまで解錠しない）。空で0なら、時素なしで解錠する |
| `approach_lock_time` | number | 接近・保留鎖錠の時素（秒）。時素を設けない場合は0を指定する（項目省略とは異なる）。0なら、接近区間の在線に関係なく、即時に解錠する。それより細かい動き（何周期で解けるかなど）は決めていない。`approach_track` が空で、この値が0より大きければ、保留鎖錠になる |
| `closing_track` | array | 省略時は空。閉路鎖錠の区間とする軌道回路リスト。在線がある間は、この進路を新しく構成しない。現示したあとに在線しても、停止にはしない（停止にしたい区間は `signal_track` にも入れる） |
| `overrun_lock_fallback` | boolean | 省略時false。**trueなら過走防護区間を予約できない場合も、進路自体の鎖錠などが成立すればHyRのみが扛上する**。falseならばHyRはHRと同じ値となる。HyRを利用するには、現状では `update_callback` での定義が必須 |
| `update_callback` | string | 信号現示を返すLua式。[コールバック一覧](#コールバック関数)を参照 |
| `controlled_by` | array | このてこを総括制御する上位信号IDリスト（省略可）。[→総括制御](#総括制御) |
| `extra_controls` | array | このてこが総括制御する下位信号IDリスト（省略可）。TOML外のてこ用。[→総括制御](#総括制御) |

`approach_lock_time` と `overrun_lock_time` の設定単位は秒です。

### 総括制御

あるてこを操作したとき、連動して別のてこも同時に操作する機能です。`Signal:setInput()` が `controls[]` に登録されたてこへ再帰的に伝播します（A→B→C の多段制御も動作します）。

#### `controlled_by`（被制御側に書く・推奨）

```toml
[NHB1L]               # 被制御てこ
controlled_by = ["NHB2L"]   # NHB2L が NHB1L を制御する
...

[NHB2L]               # 制御てこ（controlled_by の記述は不要）
...
```

**被制御側に書く**のが基本です。ビルド時に `controlled_by` グラフの循環（A→B→A など）を DFS で検出し、循環があればビルドの誤りになります（出力と配置は行い、終了コードが 1 になります）。

#### `extra_controls`（制御側に書く・TOML外てこ用）

`controlled_by` は被制御てこが TOML に存在しないと書けません。`switch.lua` で定義する `TrafficDirectionLever`（方向てこ）など TOML 外のオブジェクトを総括制御したい場合は、**制御側に** `extra_controls` を使います。

```toml
[NHB2L]               # 制御てこ
extra_controls = ["NHB1L"]   # NHB1L（switch.luaで定義されたTrafficDirectionLever）を制御する
...
```

> **注意**: `extra_controls` に列挙した名前は DFS 循環チェックの対象外です。`TrafficDirectionLever` はリーフノード（自身に controls を持たない）なので循環は起きませんが、別の `Signal` 名を誤って書いた場合は循環が検出されません。

#### どちらを使うか

| 状況 | 使うフィールド |
|---|---|
| 被制御てこが TOML に存在する | `controlled_by`（被制御側に記述）|
| 被制御てこが `switch.lua` など TOML 外に存在する | `extra_controls`（制御側に記述）|

両方を同時に使うことも可能です。同一てこ名が両方から導出されても重複は自動的に除去されます。

## 図面のための項目

次の項目は、[図面の生成](diagram.md)だけが読みます。書いても信号の動作は変わりません。

| フィールド | 型 | 説明 |
|---|---|---|
| `kind` | string | 主信号機ではない信号機の種別。入換信号機は `"shunt"`、主信号機に付く誘導信号機は `"call_on"`、入換用の誘導信号機は `"shunt_call_on"`。主信号機と自動の信号機には書かない。ほかの値は、図面の生成が止まる |
| `normal_clear` | boolean | 進行定位の信号機なら `true`。図では灯の円を太く描く |

誘導信号機は、`start`・`destination`・`direction` が同じ信号機に付けて描きます。付ける相手は、`"call_on"` なら主信号機、`"shunt_call_on"` なら入換信号機です。相手がなければ図には描かず、「確かめてほしいところ」に出します。

## 自動の信号機

```toml
[SIGNAL_ID]
auto      = true
direction = "right"                    # 必須: "left" | "right"
signal_track = ["軌道回路ID", ...]     # 必須
update_callback = 'u.StandardAspectCallback_3rd_G_Y_R("次信号ID")'  # 必須

# 以下はオプション
switches  = [{ sw = "転てつ器ID", t = "normal" }]  # 転てつ器開通方向が不一致なら停止現示
```

`auto = true` のエントリは進路鎖錠を持たず、`signal_track` の在線と `switches` の位置のみで HR（信号制御リレー）の扛上・落下を決定します。`switches` は運転方向リレー（仮想転てつ器として実装されている）の参照に使用できます。

## 開通てこ

過走余裕区間の開通方向を、手で決めておくためのてこです。信号は現示しません。仕様は仮のもので、[Core の要求](../requirements/CoreRequirements.tla)の D-12 と Q-06 にあります。

```toml
[LEVER_ID]
opening_lever = true
direction     = "right"                # 必須: "left" | "right"
overrun_lock  = ["軌道回路ID", ...]     # 必須: 予約する区間
switches      = [{ sw = "転てつ器ID", t = "normal" }]  # 開通させる転てつ器
```

- てこを反位にすると、転てつ器を転換し、すべて開通したら区間を予約します。予約している間、`HR` が扛上し、区間にかかる転てつ器は鎖錠されます。
- 同じ方向の進路は、予約を重ねて通れます。逆の方向の進路は予約できません。
- てこを定位に戻しても、その区間を過走余裕に使う同じ方向の信号てこが反位の間は、予約が残ります。

## コールバック関数

`update_callback` に指定できる組み込み関数は `res/utils.lua` に定義されています。

### `u.StandardAspectCallback_2nd(aspect)`

HR（信号制御リレー）が扛上（true）しているとき常に `aspect` を返す固定現示コールバックです。本システムでは、リレー状態のtrueは扛上、falseは落下に対応します。

```toml
update_callback = 'u.StandardAspectCallback_2nd(2)'  # HR時は常に注意現示(2)
```

| 引数 | 説明 |
|---|---|
| `aspect` | HR扛上時に返す現示コード |

### `u.StandardAspectCallback_3rd_G_Y_R(nextSignal)`

一般的な主信号機用の、次信号を参照する3現示コールバックです。自信号と次信号の両方が `aspect >= 2` のとき進行(4)、それ以外は注意(2)を返します。

```toml
update_callback = 'u.StandardAspectCallback_3rd_G_Y_R("NEXT_SIGNAL_ID")'
```

| 引数 | 説明 |
|---|---|
| `nextSignal` | 参照する次信号のID |

### `u.StandardAspectCallback_3rd_multi(nextSignals)`

`StandardAspectCallback_3rd_G_Y_R` の複数信号版です。`nextSignals` のいずれかが `aspect >= 2` なら進行(4)を返します。

```toml
update_callback = 'u.StandardAspectCallback_3rd_multi({"NEXT1", "NEXT2"})'
```

### インライン関数

`update_callback` には任意のLuaクロージャをそのまま書けます。複数行は `"""..."""` を使います。

```toml
update_callback = """
function(self, nt)
    if self.HR then
        if nt:get_signal("NEXT").HR and self.aspect >= 2 then
            return 3
        else
            return 2
        end
    else
        return 0
    end
end
"""
```

注意信号用の信号制御リレーである HR のほかに、警戒信号用の信号制御リレー相当の HyR を定義しています。

なお、現示はコールバック関数で定義することにしているため、進行信号用の DR や、減速信号用の DyR はありません。また、標準コールバックは HR のみを参照するため、HyR だけが扛上していても停止を返します。HyR の設計目的は [検証指針](../implementation/verification-policy.md#hyr-はモデルの中に置く) を参照してください。

コールバックの引数は `(self: Signal|AutoSignal, nt: Ntracs, deltaTick: number)` です。`self.HR`、`self.aspect`、`nt:get_signal(id)`、`nt:get_track(id)` などを参照できます。

### 現示コードの定義（宗弥急行WS）

以下は宗弥急行WS固有の対応であり、Core 共通の番号定義ではありません。信号機の種類ごとに現示を読み分けます。

| 値 | 宗弥急行WSでの信号現示 |
|---|---|
| 0 | 停止信号 |
| 1 | 警戒信号、二位式の入換信号機の進行信号、三位式の入換信号機の注意信号、誘導信号機の誘導信号 |
| 2 | 注意信号、三位式の入換信号機の進行信号 |
| 3 | 減速信号 |
| 4 | 進行信号 |
