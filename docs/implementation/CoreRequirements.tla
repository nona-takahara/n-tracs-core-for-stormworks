------------------------ MODULE CoreRequirements ------------------------
(***************************************************************************)
(* N-TRACS Core の要求。Core が何を守るべきかの、唯一の正本である。             *)
(* 指針と読み方は verification-policy.md にある。                            *)
(*                                                                         *)
(* 書式: 要求1件を「番号 [状態] 日本語一文」と式の対で書く。                    *)
(*   状態は 案 / 承認 / 要決定 のどれか。承認は設計者だけが付ける。             *)
(* 番号: D=用語 E=前提 R=リレーの関係 G=進行性 T=時間制約 S=安全性 Q=未決事項   *)
(*       TR=軌道回路 SW=転てつ器 BK=進路の予約 SG=信号てこ AU=自動信号           *)
(*       CY=演算周期。この6種は CoreModel.tla と同じ番号で、あるべき動きを書く。    *)
(*                                                                         *)
(* 式には二つの形がある。                                                    *)
(*   検査する式: 番号と同じ名前 (SG15 など)。周期の終わり、または前後2周期で見る。  *)
(*   判定の式:   意味を表す名前 (Suppresses など)。演算の途中で使う条件を定める。    *)
(*                                                                         *)
(* 1ステップは1演算周期。変数は process() 終了時の値を表す。                    *)
(* 現示番号 (aspect, nextAspect) と現示コールバックは、モデルの外に置く。        *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS
    Tracks, Signals, Switches,   \* 軌道回路、信号てこ、転てつ器
    RouteTracks,     \* [Signals -> SUBSET Tracks]  進路鎖錠区間と着点
    OverrunTracks,   \* [Signals -> SUBSET Tracks]  過走防護区間
    SignalTracks,    \* [Levers -> SUBSET Tracks]   信号制御区間。在線があれば停止現示にする
    ApproachTracks,  \* [Signals -> SUBSET Tracks]  接近鎖錠の区間
    StickLocking,    \* [Signals -> BOOLEAN]        保留鎖錠にするか
    StartTrack,      \* [Signals -> Tracks]         発点
    Destination,     \* [Signals -> Tracks]         着点
    Dir,             \* [Signals -> 1..2]           進路の方向
    AutoSignals,     \* 自動信号の集合。Signals (信号てこ) とは重ならない
    Site,            \* 現場扱いの転てつ器の集合。Switches の一部。仮想方向分岐器も含める
    Virtual,         \* 仮想方向分岐器の集合。Site の一部
    Needs,           \* [Levers -> [Switches -> {"N", "R", "any"}]] 必要な開通方向
    Related,         \* [Switches -> SUBSET Tracks] 転てつ器の関連軌道回路
    Fallback,        \* [Signals -> BOOLEAN]        過走防護フォールバックの有無
    LockTime,        \* [Signals -> Nat]            接近鎖錠の時素 (tick)
    OverrunTime,     \* [Signals -> Nat]            過走防護の時素 (tick)
    Delta,           \* 1演算周期の時間幅 (tick)
    Slack            \* 時間制約で許す遅れ (tick)。値は未定 (Q-05)

VARIABLES
    short,           \* [Tracks -> BOOLEAN]   在線 (入力)
    K,               \* [Switches -> {"N", "R", "none"}] 転てつ器の開通方向 (入力)。none は不明
    W,               \* [Switches -> {"N", "R", "none"}] 転換指令。none は指令なし
    lever,           \* [Signals -> BOOLEAN]  てこ入力 (TRUE = 反位)
    \* 軌道回路の予約は、メインとサブの二枠ある (BK-13)。
    \*   main: NoBook=なし Temporary=仮予約 Start=発点予約 RouteLock=進路鎖錠
    \*   sub:  NoBook=なし DestinationActive=着点(過走防護中)
    \*         DestinationExpired=着点(過走防護解除) RouteOver=過走防護
    main, mainOwner, mainDir, mainPrev,  \* メイン予約の種別、所有するてこ、方向、前要素
    sub, subOwner, subDir, subPrev,      \* サブ予約の種別、所有するてこ、方向、前要素
    overrunTimer,    \* [Tracks -> Int]       過走防護タイマーの残り (tick)
    ASR, HyR,        \* [Signals -> BOOLEAN]  接近鎖錠リレー、過走防護を問わない信号制御リレー。TRUE = 扛上
    HR,              \* [Levers -> BOOLEAN]   信号制御リレー
    TSSlR,           \* [Signals -> BOOLEAN]  接近解錠軌道保持リレー
    MSlR,            \* [Signals -> BOOLEAN]  接近鎖錠の時素を動かすリレー。名称は未確定 (Q-11)
    lockTimer,       \* [Signals -> Nat]      接近鎖錠の時素の経過 (tick)
    waited,          \* 監視用: てこ復位後、ASR が落下したまま続いた時間 (tick)
    occupied         \* 監視用: 最後に着点予約を書いてから、防護中の着点に在線した通算時間 (tick)

-----------------------------------------------------------------------------
(* 用語 *)

\* D-01 [案] 進入許可とは、HyR が扛上していることをいう。HR は、そのうち過走防護も成立したもの。
Permitted(s) == HyR[s]

\* D-02 [案] てこ s の予約とは、メインかサブのどちらかを s が所有していることをいう。
Holds(s, t) ==
    \/ main[t] # "NoBook" /\ mainOwner[t] = s
    \/ sub[t]  # "NoBook" /\ subOwner[t]  = s

\* D-03 [案] 空いた区間とは、メインにもサブにも予約がない区間をいう。
Unbooked(t) == main[t] = "NoBook" /\ sub[t] = "NoBook"

\* D-04 [案] 前要素とは、進路の中でその予約の一つ手前にあり、予約解除を抑えうるものをいう。
\*          一つ手前の軌道回路か、進路の起点となるてこである。

\* D-05 [案] 開通方向とは、転てつ器の K をいう (SW-06)。所定の向きとは、その進路に必要な開通方向をいう。
Levers == Signals \cup AutoSignals
SwitchesSet(s) == \A w \in Switches : Needs[s][w] # "any" => K[w] = Needs[s][w]

\* D-06 [案] 仮予約とみなされる予約とは、てこ s にとって、発点以外の区間にある次のどれかをいう。
\*          メイン予約では、自分の仮予約か、同方向の発点予約。サブ予約では、同方向の「過走防護」。
MainCountsAsTemporary(s, t) ==
    \/ main[t] = "Temporary" /\ mainOwner[t] = s
    \/ main[t] = "Start" /\ mainDir[t] = Dir[s]
CountsAsTemporary(s, t) ==
    \/ MainCountsAsTemporary(s, t)
    \/ sub[t] = "RouteOver" /\ subDir[t] = Dir[s]

\* D-07 [案] 発点で仮予約とみなされる予約とは、てこ s にとって、発点にある次のどれかをいう。
\*          メイン予約では、自分の仮予約か、自分の発点予約。
\*          サブ予約では、同方向の「着点(過走防護中)」か、方向を問わない「着点(過走防護解除)」。
CountsAsTemporaryAtStart(s, t) ==
    \/ main[t] \in {"Temporary", "Start"} /\ mainOwner[t] = s
    \/ sub[t] = "DestinationExpired"
    \/ sub[t] = "DestinationActive" /\ subDir[t] = Dir[s]

\* D-08 [案] 過走防護の成立とは、てこ s の過走防護区間のすべてに、自分の過走防護予約か、
\*          同方向の進路鎖錠(どのてこのものでもよい)があることをいう。
\*          同方向の開通てこの予約でも成立とするかは、開通てこの要求と一緒に決める (Q-08)。
TrackProtected(s, t) ==
    \/ sub[t] = "RouteOver" /\ subOwner[t] = s
    \/ main[t] = "RouteLock" /\ mainDir[t] = Dir[s]
OverrunProtected(s) == \A t \in OverrunTracks[s] : TrackProtected(s, t)

-----------------------------------------------------------------------------
(* 前提。Core の外に求めること。在線検知の途切れは安全性の検討で決める (Q-02)。   *)
(* E-01 [案] 1演算周期の時間幅は正で、一定である。                               *)
(* E-02 [案] てこ入力は、process() の実行中には外から変わらない。                 *)
(* E-03 [案] 現示コールバックは、Core の状態を書き換えない。Area のコールバックが    *)
(*      動かす Core の値は、共通タイマーだけである。                              *)
(* E-04 [案] 進行性を調べるときだけ、転てつ器はいつか要求された位置に動くとする。    *)
(* E-05 [案] 進路が使う転てつ器は、その進路の鎖錠が成立すると転換できなくなる。    *)
(*      設定が満たすべき条件で、ビルド時の検査の候補である。                     *)
(* E-06 [案] 演算周期は止まらずに繰り返す。進行性の前提になる。                    *)
(* E-07 [案] 状態を取得できなかった転てつ器の K は、保持するか、不明にする。       *)
(*      どちらにするかは、転てつ器またはプロジェクトごとに決めてよい。             *)
(*      不明以外の値に変えてよいのは、実際に観測できたときだけである。             *)
E01 == Delta \in Nat /\ Delta > 0

-----------------------------------------------------------------------------
(* TR: 軌道回路の予約解除 *)

\* TR-01 [案] サブ予約が「着点(過走防護解除)」の区間は、次の区間の予約解除を抑えない。
\* TR-02 [案] サブ予約が「着点(過走防護中)」か「過走防護」の区間は、次の区間の予約解除を抑える。
\* TR-03 [案] サブ予約がなく、メイン予約が「なし」か「仮予約」の区間は、次の区間の予約解除を抑えない。
\*           サブ予約がなく、メイン予約が「発点」か「進路鎖錠」の区間は、抑える。
Suppresses(t) ==
    \/ sub[t] \in {"DestinationActive", "RouteOver"}
    \/ sub[t] = "NoBook" /\ main[t] \in {"Start", "RouteLock"}

\* TR-04 [案] 前要素が信号てこなら、その ASR が落下している間は予約解除を抑え、扛上したら抑えない。
\* TR-05 [要決定 Q-08] 前要素が開通てこの場合。
Suppressed(prev) ==
    \/ prev \in Tracks  /\ Suppresses(prev)
    \/ prev \in Signals /\ ~ASR[prev]

\* TR-06 [案] 前要素が見つからない予約は、あってはならない。信号てこの予約は、いつも前要素を持つ。
Prevs == Tracks \cup Signals
TR06 == \A t \in Tracks :
    /\ main[t] \in {"Start", "RouteLock"} => mainPrev[t] \in Prevs
    /\ sub[t] # "NoBook" /\ subOwner[t] \in Signals => subPrev[t] \in Prevs

\* TR-10 [案] 進路鎖錠は、自身に在線がなく、前要素が予約解除を抑えていなければ消える。
RouteLockClears(t) == main[t] = "RouteLock" /\ ~short[t] /\ ~Suppressed(mainPrev[t])

\* TR-11 [案] 発点予約は、前要素である自てこが予約解除を抑えていなければ消える。発点の軌道回路の在線は問わない。
StartClears(t) == main[t] = "Start" /\ ~Suppressed(mainPrev[t])

\* TR-12 [案] 仮予約は、予約したてこの入力が定位なら、消えていなければならない。
\*           予約解除はてこの処理より前なので、演算の途中で定位に戻ったときは、次の周期で消えればよい。
\*           自動復位の直前だけ反位だった周期 (接近解錠軌道保持リレーが扛上中) は、周期の終わりの値で見分けられないので除く。
HasTemporary(s, t) == main[t] = "Temporary" /\ mainOwner[t] = s
TR12 == \A s \in Signals, t \in Tracks :
    HasTemporary(s, t) /\ ~lever[s] /\ ~TSSlR[s] /\ ~lever'[s] => ~HasTemporary(s, t)'

\* TR-13 [案] 過走防護タイマーは、着点の軌道回路に在線している時間だけ減る。
TimerRuns(t) == sub[t] = "DestinationActive" /\ short[t]

\* TR-14 [案] 過走防護タイマーが0を下回ると、着点予約は「過走防護中」から「過走防護解除」になる。0ちょうどでは変わらない。
OverrunExpires(t) == TimerRuns(t) /\ overrunTimer[t] - Delta < 0

\* TR-15 [案] 着点予約と過走防護予約は、自身に在線がなく、前要素が予約解除を抑えていなければ消える。
\*           このとき、過走防護タイマーの満了は待たない。
SubClears(t) == sub[t] # "NoBook" /\ ~short[t] /\ ~Suppressed(subPrev[t])

-----------------------------------------------------------------------------
(* SW: 転てつ器 *)

\* SW-01 [案] てっ査鎖錠。関連区間に在線があれば、WLR は落下し、転換指令を出さない。
\* SW-02 [案] 関連区間に、仮予約を除くメイン予約があれば、WLR は落下し、転換できない。
\* SW-03 [案] 仮予約では、どの転てつ器でも WLR は落下しない。
\*           ただし、現場扱いの転てつ器は例外で、仮予約でも落下する。
\* SW-04 [要決定 Q-01] サブ予約だけがある場合。式は、落下しないとする今の実装による仮のもの。
WLR(w) == \A t \in Related[w] :
    /\ ~short[t]
    /\ main[t] \in (IF w \in Site THEN {"NoBook"} ELSE {"NoBook", "Temporary"})

\* SW-05 [案] 転換指令は、WLR が扛上しているときだけ出力する。落下しているときは何もしない。
CommandAllowed(w) == WLR(w)

\* SW-06 [案] 開通方向は K である。W ではない。仮想方向分岐器でも同じである。式は D-05 の SwitchesSet。

\* SW-07 [案] 信号の条件では、転てつ器は、WLR が落下していれば鎖錠されているとみなす。
\*           ただし、仮想方向分岐器は例外で、WLR によらず、いつも鎖錠されているとみなす (Q-13)。
TreatedAsLocked(w) == ~WLR(w) \/ w \in Virtual

-----------------------------------------------------------------------------
(* BK: 進路の予約 *)

\* BK-13 [案] 着点予約はサブに書く。自分の仮予約は消し、同方向の発点予約はメインに残す。
\*           一つの区間が、手前の進路の着点と、次の進路の発点を兼ねるためである。

\* BK-01 [案] 発点以外の軌道回路は、次の A と B が同時に成り立てば予約できる。
\*   A: メイン予約が、「なし」、自分の進路による仮予約、同方向の発点予約のどれかである。
\*   B: サブ予約が、「なし」か、同方向の「過走防護」である。
CanBook(s, t) ==
    /\ \/ main[t] = "NoBook"
       \/ main[t] = "Temporary" /\ mainOwner[t] = s
       \/ main[t] = "Start" /\ mainDir[t] = Dir[s]
    /\ \/ sub[t] = "NoBook"
       \/ sub[t] = "RouteOver" /\ subDir[t] = Dir[s]

\* BK-02 [案] 発点の軌道回路は、次の A と B が同時に成り立てば予約できる。
\*   A: メイン予約が、「なし」、自分の進路による仮予約、自分の発点予約のどれかである。
\*   B: サブ予約が、BK-03 を満たす。
\* BK-03 [案] 発点に使えるサブ予約は、「なし」、同方向の「着点(過走防護中)」、
\*           方向を問わない「着点(過走防護解除)」のどれかである。
StartSubOk(s, t) ==
    \/ sub[t] \in {"NoBook", "DestinationExpired"}
    \/ sub[t] = "DestinationActive" /\ subDir[t] = Dir[s]
CanBookStart(s, t) ==
    /\ \/ main[t] = "NoBook"
       \/ main[t] \in {"Temporary", "Start"} /\ mainOwner[t] = s
    /\ StartSubOk(s, t)

\* BK-04 [案] 仮予約は、メイン予約に「仮予約とみなされる予約」(D-06) がない区間にだけ書く。

\* BK-12 [案] 進路鎖錠は、別のてこの発点予約を上書きして消してよい。
\*           ただし、その発点予約が消えてよい条件 (TR-11) を満たすときに限る。
\*           満たさないうちは、進路全体を予約しない。
CanOverwrite(s, t) == main[t] = "Start" /\ mainOwner[t] # s => StartClears(t)
RouteOverwritable(s) == \A t \in RouteTracks[s] \ {Destination[s]} : CanOverwrite(s, t)

\* BK-05 [案] 仮予約は、発点、進路鎖錠区間、着点、過走防護区間がすべて予約できるときだけ、まとめて書く。
\* BK-06 [案] フォールバック(警戒信号を現示する区間などで使う)が有効なら、過走防護区間が一つでも
\*           予約できないときは、すべての過走防護区間を除いて仮予約する。
TemporaryTargets(s) ==
    LET routeOk   == CanBookStart(s, StartTrack[s]) /\ \A t \in RouteTracks[s] : CanBook(s, t)
                     /\ RouteOverwritable(s)
        overrunOk == \A t \in OverrunTracks[s] : CanBook(s, t)
        path      == {StartTrack[s]} \cup RouteTracks[s]
        targets   == IF ~routeOk THEN {}
                     ELSE IF overrunOk THEN path \cup OverrunTracks[s]
                     ELSE IF Fallback[s] THEN path ELSE {}
    IN  {t \in targets : ~MainCountsAsTemporary(s, t)}

\* BK-07 [案] 本予約に進むには、進路鎖錠区間と着点と過走防護区間のすべてに、仮予約とみなされる予約 (D-06) が要る。
\* BK-08 [案] 本予約に進むには、発点に、発点で仮予約とみなされる予約 (D-07) が要る。
\* BK-09 [案] フォールバックが有効なら、過走防護区間が仮予約できていなくても、本予約に進む。
\* BK-10 [案] 発点の本予約は、自分の仮予約があるときだけ書く。前要素は自てこにする。
\* BK-11 [案] 進路鎖錠の前要素は、最初の区間では自てこ、次からは一つ手前の区間にする。
ReadyToPromote(s) ==
    /\ CountsAsTemporaryAtStart(s, StartTrack[s])
    /\ \A t \in RouteTracks[s] : CountsAsTemporary(s, t)
    /\ Fallback[s] \/ \A t \in OverrunTracks[s] : CountsAsTemporary(s, t)
    /\ RouteOverwritable(s)

\* BK-14 [承認] 着点予約を書くたびに、過走防護タイマーは初期値に戻る。
TimerWhenBooked(s) == OverrunTime[s]

\* BK-15 [案] 過走防護の成立は、D-08 で判定する。
\* BK-16 [案] 過走防護予約は、仮予約とみなされる予約があり、まだ防護が成立していない区間にだけ書く。前要素は着点にする。
OverrunTargets(s) ==
    {t \in OverrunTracks[s] : CountsAsTemporary(s, t) /\ ~TrackProtected(s, t)}

\* BK-17 [要決定 Q-16] 過走防護予約を書いたあと、メインに残った自分の仮予約をどうするか。

\* BK-19 [要決定 Q-17] 進路の鎖錠が成立する条件。式は、今の実装による仮のもの。
RouteLocked(s) ==
    /\ \/ main[StartTrack[s]] = "Start" /\ mainOwner[StartTrack[s]] = s
       \/ sub[StartTrack[s]] = "DestinationExpired"
       \/ sub[StartTrack[s]] = "DestinationActive" /\ subDir[StartTrack[s]] = Dir[s]
    /\ \A t \in RouteTracks[s] \ {Destination[s]} : main[t] = "RouteLock" /\ mainOwner[t] = s
    /\ sub[Destination[s]] \in {"DestinationActive", "DestinationExpired"}
    /\ subOwner[Destination[s]] = s

\* BK-18 は、書く順序に意味がないので削除した。

-----------------------------------------------------------------------------
(* SG: 信号てこ *)

\* SG-04 [案] てこリレー回路は、てこが反位で、進路が使う現場扱いの転てつ器がすべて所定の向きに開通していれば動作する。
\*           動作している間は、進路が使うすべての転てつ器に転換を要求する。
LeverCircuit(s) == lever[s] /\ \A w \in Site : Needs[s][w] # "any" => K[w] = Needs[s][w]
Requested(s) == {w \in Switches : LeverCircuit(s) /\ Needs[s][w] # "any"}

\* SG-06 [案] てこリレー回路が動作し、進路が使う転てつ器がすべて所定の向きに開通していれば、
\*           ZR が扛上し、仮予約を行う。
ZR(s) == LeverCircuit(s) /\ SwitchesSet(s)

\* SG-05 [案] 接近解錠軌道保持リレーが扛上した次の周期に、てこを定位に戻す(自動復位)。
SG05 == \A s \in Signals : TSSlR[s] => ~lever'[s]

\* SG-07 [案] 接近解錠軌道保持リレーは、前の周期の HR と ASR がともに落下し、列車が進入していれば扛上する。
\*           進入の判定は SG-02 と SG-03 で決める (Q-15, Q-18)。式は前半だけを表す。
SG07 == \A s \in Signals : TSSlR'[s] => ~HR[s] /\ ~ASR[s]

\* SG-09 [案] 保留鎖錠を設定できる。保留鎖錠のてこでは、「接近なし」を理由に ASR を扛上させない。
NoApproach(s) == ~StickLocking[s] /\ \A t \in ApproachTracks[s] : ~short[t]

\* SG-10 [案] MSlR は、前の周期の HR と、今の ZR、ASR がどれも落下している間、扛上する。
SG10 == \A s \in Signals : MSlR'[s] <=> ~HR[s] /\ ~ASR'[s] /\ ~ZR(s)'

\* SG-12 [案] MSlR は、扛上している間、接近鎖錠の時素を進める。落下すると、時素を0に戻す。
SG12 == \A s \in Signals : lockTimer'[s] = IF MSlR'[s] THEN lockTimer[s] + Delta ELSE 0

\* SG-13 [案] ASR が落下したら、仮予約を本予約に格上げする。
\*           ASR が落下した周期のうちに行う。てこの向きは問わない。過走防護区間は Q-16 で決める。
SG13 == \A s \in Signals : ~ASR[s] =>
    \A t \in {StartTrack[s]} \cup RouteTracks[s] : ~(main[t] = "Temporary" /\ mainOwner[t] = s)

\* SG-14 [案] HyR は、次のすべてが成り立つときだけ扛上できる。ZR が扛上している。進路が使う転てつ器が
\*           すべて鎖錠されている (SW-07)。接近解錠軌道保持リレーと ASR が落下している。信号制御区間に在線がない。
\*           進路の鎖錠が、自てこから着点まで成立している。
HyRReady(s) ==
    /\ ZR(s)
    /\ \A w \in Switches : Needs[s][w] # "any" => TreatedAsLocked(w)
    /\ ~TSSlR[s] /\ ~ASR[s]
    /\ \A t \in SignalTracks[s] : ~short[t]
    /\ RouteLocked(s)
SG14 == \A s \in Signals : HyR[s] => HyRReady(s)

\* SG-15 [案] HR は、HyR が扛上し、進路の鎖錠が自てこから着点と過走防護区間まで成立しているときだけ扛上できる。
\*           過走防護区間の成立は D-08 で判定する。着点までの鎖錠は SG-14 に含まれるので、式で足すのは過走防護だけである。
SG15 == \A s \in Signals : HR[s] => HyR[s] /\ OverrunProtected(s)

\* SG-16 [案] フォールバックが有効で、SG-14 の条件が成り立てば、HyR は扛上する。
\*           フォールバックが無効なら、HyR は扛上しなくてもよい。
SG16 == \A s \in Signals : Fallback[s] /\ HyRReady(s) => HyR[s]

\* SG-01, SG-02, SG-08 は文章を (Q-15)、SG-03 は論理を (Q-18) 見直してから載せる。SG-11 は、いつも真で働かない条件なので載せない。

-----------------------------------------------------------------------------
(* DR, OP: 運転方向てこと開通てこは、書き直すまで載せない。 *)

(* AU: 自動信号 *)

\* AU-01 [案] 自動信号の HR は、信号制御区間に在線がなく、転てつ器がすべて所定の向きに開通していれば扛上する。
\*           軌道回路の予約はしない。
AU01 == \A s \in AutoSignals :
    HR[s] <=> SwitchesSet(s) /\ \A t \in SignalTracks[s] : ~short[t]

-----------------------------------------------------------------------------
(* CY: 演算周期。CY-01、CY-02、CY-05 は処理の順序の規則で、周期の終わりの値では表せない。式はモデルに書く。 *)

\* CY-01 [案] 演算の前に、在線と開通方向を取り込む。
\* CY-02 [案] 転換指令 W は、周期ごとに「指令なし」へ戻す。
\* CY-04 [案] 同じ種類のものを処理する順は決めない。どの順でも要求を満たさなければならない。
\* CY-05 [案] 転換指令のリセット、開通方向の更新、軌道回路の短絡状態の更新は、てこの処理の前に行う。
\*           前の処理の結果は、すぐ後の処理から見える。
\* CY-03 は、仮想方向分岐器もほかの転てつ器と同じ扱いにするので削除した。例外は SW-07 だけである。

\* CY-06 [案] 初めは、信号てこの ASR だけが扛上し、ほかのリレーは落下している。予約と転換指令はなく、
\*           開通方向は不明、てこは定位、在線はなしとする。
CY06 ==
    /\ \A s \in Signals : /\ ASR[s] /\ ~HyR[s] /\ ~TSSlR[s] /\ ~MSlR[s]
                          /\ lockTimer[s] = 0 /\ ~lever[s]
    /\ \A s \in Levers : ~HR[s]
    /\ \A t \in Tracks : Unbooked(t) /\ ~short[t]
    /\ \A w \in Switches : K[w] = "none" /\ W[w] = "none"

-----------------------------------------------------------------------------
(* リレーの関係。式は不変条件として検査する。 *)

\* R-01 [案] HR が扛上していれば、HyR も扛上している。
R01 == \A s \in Signals : HR[s] => HyR[s]

\* R-02 [案] フォールバックが無効な信号では、HyR と HR は等しい。
R02 == \A s \in Signals : ~Fallback[s] => (HyR[s] <=> HR[s])

-----------------------------------------------------------------------------
(* 進行性 *)

\* てこ s が進路を構成できる条件。
Clear(s) ==
    /\ lever[s]
    /\ SwitchesSet(s)
    /\ \A w \in Switches : Needs[s][w] # "any" =>
           \A t \in Related[w] : ~short[t]
    /\ \A t \in SignalTracks[s] : ~short[t]
    /\ \A t \in RouteTracks[s] \cup OverrunTracks[s] :
           /\ ~short[t]
           /\ Unbooked(t) \/ Holds(s, t)
    /\ \/ Unbooked(StartTrack[s])
       \/ Holds(s, StartTrack[s])

\* G-01 [要決定 Q-04] 進路を構成できる条件が続けば、HR はいつか扛上する。
G01 == \A s \in Signals : []([]Clear(s) => <>HR[s])

\* G-02 [案] てこが定位のままで、進路と過走防護区間が空き続ければ、てこ s の予約はいつかすべて消える。
Released(s) == \A t \in Tracks : ~Holds(s, t)
G02 == \A s \in Signals :
    []([](~lever[s] /\ \A t \in RouteTracks[s] \cup OverrunTracks[s] : ~short[t])
        => <>Released(s))

-----------------------------------------------------------------------------
(* 時間制約。ここには「遅くともいつまでに」だけを書く。                          *)
(* 「少なくともいつまでは鎖錠を保つ」は、安全性の検討で決める。                    *)

\* T-01 [案] 最後に着点予約を書いてから、着点に在線した通算時間が時素を超えたら、過走防護中の状態は終わる。
T01 == \A s \in Signals :
    LET d == Destination[s] IN
        sub[d] = "DestinationActive" /\ subOwner[d] = s
            => occupied[s] <= OverrunTime[s] + Slack

\* T-02 [案] てこを定位に戻したら、遅くとも接近鎖錠の時素で ASR は扛上する。
T02 == \A s \in Signals : waited[s] <= LockTime[s] + Slack

-----------------------------------------------------------------------------
(* 安全性。設計者が別途検討する。結論が出るまで、式を書かない。                    *)

-----------------------------------------------------------------------------
(* 未決事項                                                                 *)
(* 番号は増えた順で、種類ごとに並べる。決定したものは、番号だけを残す。            *)

(* 論理の見直し: 動きそのものが正しいかを考える。                               *)
(* Q-01 [安全性] サブ予約だけが残る区間で、転てつ器の転換を許すか。              *)
(*      レビュー意見: 一律に決めず、予約の種類ごとに防護の目的から決める。         *)
(* Q-02 [安全性] 在線検知の途切れを前提で除くか。                               *)
(*      レビュー意見: 初期は正常な検知を前提にしてよい。故障による誤検知と、        *)
(*      正常な列車移動による在線の変化は区別する。                              *)
(* Q-04 [進行性] 進路に自分の予約が一部だけ残るとき、てこを扱い直さずに            *)
(*      回復すべきか。実コードの小配線では、次の手順のあと、全区間が空いても        *)
(*      300周期 HR が扛上しなかった。                                         *)
(*      接近在線でてこを復位 -> 最初の区間だけに列車が進入 -> 時素で ASR 扛上      *)
(*      -> てこを再び反位 -> 列車が後退。本番の配線では未再現。                   *)
(* Q-13 [論理] 仮想方向分岐器を、いつも鎖錠とみなしてよいか (SW-07)。             *)
(*      WLR で判定すると、本番の NHB2L と HLT1R の HR が扛上しない。              *)
(*      関連区間が着点だけで、着点予約はサブなので、WLR が落下しない (SW-04)。      *)
(*      いつも鎖錠とみなすと、HR が扛上している間に方向てこを定位に戻したとき、     *)
(*      仮想方向分岐器が転換する場合がある。このとき HR は、次の周期に落下する。    *)
(*      転換するかどうかは、方向てこと信号てこの処理順で変わる。順は起動ごとに変わる。*)
(*      本番の HLT1R で両方の結果を、NHB2L で転換する結果を確認した。             *)
(* Q-16 [論理] 過走防護予約を書いたあとも、自分の仮予約を残すか (BK-17)。          *)
(*      今の実装は残す。すると、BK-01 で認めた後続の同方向進路の予約ができず、      *)
(*      手前のてこを定位に戻すまで、後続の HR は扛上しない。仮予約を消すように      *)
(*      変えて試すと、両方の HR が扛上した。                                    *)
(*      これとは別に、過走防護区間が後続の同方向進路の着点でもあると、着点予約が     *)
(*      過走防護予約を上書きし、手前の HR が落下したまま戻らない。                 *)
(*      仮予約を消しても、これは直らない。どちらも小配線の実コードで確認した。       *)
(*      本番の信号に、過走防護を使うものはない。                                 *)
(* Q-17 [論理] 進路の鎖錠の成立に、発点の予約を求めるか (BK-19)。                 *)
(*      求めないと、前の通過で残った着点予約だけで成立し、予約し直さないまま        *)
(*      HR が扛上する場合がある。Q-04 の手順で HR が扛上しないのも、               *)
(*      この条件が働くためである。Q-04 と一緒に決める。                          *)
(*      また、発点の条件は、別のてこの着点予約でも満たせる。その予約が消えると、     *)
(*      てこが反位のまま HR が落下する場合がある。                               *)
(* Q-18 [論理] 進路鎖錠区間も信号制御区間もないてこを認めるか (SG-03)。            *)
(*      今の実装は、いつも進入したとみなす。本番に、該当する信号てこはない。        *)

(* 文章の見直し: 今の実装の動きは分かっている。書き方だけを決める。               *)
(* Q-11 [保留] MSlR の正式な名称は何か。文献で確かめてから決める。                *)
(* Q-15 [文章] SG-01、SG-02、SG-08 をどう書くか。                               *)

(* 値、設定、範囲の決定                                                       *)
(* Q-05 [時間制約] Slack を何周期分にするか。                                  *)
(* Q-06 [設定] 方向てこの両端で myFrDirection は同じ値か、逆の値か。              *)
(*      コンストラクタの注釈は同じ値、本番の res/switch.lua は逆の値である。      *)
(* Q-07 [範囲] 保留鎖錠は要求に含める (SG-09)。閉路鎖錠を含めるか。              *)
(* Q-08 [範囲] 開通てこの要求は何か。TR-05 も、これで決まる。                     *)
(*      決まるまで検証の対象外とする。                                          *)

(* 決定済み: Q-03 (BK-14)、Q-09 (SG-14)、Q-10 (BK-01 から BK-03)、Q-12 (TR-06)。   *)
(* Q-14 は、BK の各規則への反映と、Q-16、Q-17 に分けた。                         *)
=============================================================================
