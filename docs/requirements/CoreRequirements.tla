------------------------ MODULE CoreRequirements ------------------------
(***************************************************************************)
(* N-TRACS Core の要求。N-TRACS が何を守るべきかの、唯一の正本である。             *)
(*                                                                         *)
(* 書く順序:                                                               *)
(*   1. 条文 (P)。設計者の原文を置き、その式を添える。番号は原文の番号と同じ。      *)
(*   2. 実現 (S)。条文を、予約と、その効き目である鎖錠でどう守るかを書く。           *)
(*      S が成り立てば P も成り立つ。                                          *)
(*   3. 進むべきこと (G, T)。止めておくだけで済ませないために書く。               *)
(*   リレー、予約の枠、処理の順序は、さらに下の作り方なので書かない。               *)
(*   今の Lua の動きは docs/implementation/CoreModel.tla にある。要求の根拠にはしない。 *)
(*                                                                         *)
(* 書式: 「番号 [状態] 日本語の文」と式の対。                                   *)
(*   状態は 案 / 承認 / 要決定 のどれか。承認は設計者だけが付ける。             *)
(* 番号: P=条文 (あるべき状態) S=実現 (予約による守り方) D=用語 E=前提           *)
(*       G=進むべきこと T=時間の上限 Q=未決事項                               *)
(*                                                                         *)
(* 1ステップは1演算周期。変数は周期の終わりの値を表す。入力も、その周期で使った値。  *)
(* プライムの付かない変数は前の周期、付く変数は今の周期を表す。                    *)
(* 条件どうしが矛盾しないことは、CoreLogic.tla の抽象モデルで確かめる。            *)
(***************************************************************************)
EXTENDS Integers, Sequences

-----------------------------------------------------------------------------
CONSTANTS
    Tracks, Switches,  \* 軌道回路、転てつ器 (仮想方向分岐器を含む)
    Routes,            \* 進路。信号てこと1対1
    AutoSignals,       \* 自動信号
    Start,             \* [Routes -> Tracks]          発点。列車等が出発する、信号の外側の区間
    Path,              \* [Routes -> Seq(Tracks)]     信号の内側から着点まで、列車等が通る順。最後が着点
    Overrun,           \* [Routes -> SUBSET Tracks]   過走余裕区間
    Control,           \* [Routes \cup AutoSignals -> SUBSET Tracks]  信号制御区間
    Approach,          \* [Routes -> SUBSET Tracks]   接近鎖錠の区間
    Entry,             \* [Routes -> SUBSET Tracks]   すべて在線なら、列車等が進入したとみなす区間
    Dir,               \* [Routes -> {1, 2}]          進路の方向
    Needs,             \* [Routes \cup AutoSignals -> [Switches -> {"N", "R", "any"}]]  必要な開通方向
    Related,           \* [Switches -> SUBSET Tracks] 転てつ器の関連区間
    Separate,          \* [Routes -> [Routes -> SUBSET Tracks]]  軌道回路は同じでも、
                       \* 詳細な進路が重ならない区間。設定する人が約束するもので、TLA+ では確かめない
    StickLocking,      \* [Routes -> BOOLEAN]         保留鎖錠にするか
    Fallback,          \* [Routes -> BOOLEAN]         過走防護なしの警戒現示を許すか
    Closing,           \* [Routes -> SUBSET Tracks]   [仮] 閉路鎖錠の区間。なければ空にする (S-15)
    LockTime,          \* [Routes -> Nat]             接近鎖錠の時素 (tick)
    OverrunTime,       \* [Routes -> Nat]             過走防護の時素 (tick)
    Delta,             \* 1演算周期の時間幅 (tick)
    SiteSwitches,      \* 現場扱いの転てつ器。信号てこの指令では転換しないもの。仮想方向分岐器を含む
    Openings,          \* [仮] 開通てこ (D-12)。次の三つは、その設定
    OpenZone,          \* [Openings -> SUBSET Tracks] 予約する区間
    OpenDir,           \* [Openings -> {1, 2}]        方向
    OpenNeeds,         \* [Openings -> [Switches -> {"N", "R", "any"}]]  開通させる向き
    Slack              \* 条件が成り立ってから、N-TRACS が動くまでに許す遅れ (tick)。
                       \* 値はここでは決めない。実装の検査では、検査の道具が決めた上限を使う

VARIABLES
    \* 入力
    occ,       \* [Tracks -> BOOLEAN]             在線
    pos,       \* [Switches -> {"N", "R", "none"}] 開通方向。none は不明か転換中
    lever,     \* [Routes -> BOOLEAN]             てこ (TRUE = 反位)。自動復位したあとの状態
    openLever, \* [Openings -> BOOLEAN]           [仮] 開通てこ (TRUE = 反位)
    \* N-TRACS の状態と出力。仮予約は、ここでは予約に数えない
    hold,      \* [Routes -> SUBSET Tracks]       進路が予約している区間
    approach,  \* [Routes -> BOOLEAN]             接近鎖錠が効いているか
    go,        \* [Routes -> {"stop", "caution", "clear"}]  停止信号、警戒信号、警戒信号を除く進行を指示する信号
    autoGo,    \* [AutoSignals -> BOOLEAN]        自動信号が進行か
    cmd,       \* [Switches -> {"N", "R", "none"}] 転換指令。none は指令なし
    openHold,  \* [Openings -> BOOLEAN]           [仮] 開通てこが OpenZone を予約しているか
    \* 監視用。条件を書くためのもので、N-TRACS がこの形で持つ必要はない
    dwell,     \* [Routes -> Nat]  停車を判定する時間 (D-04)
    overran,   \* [Routes -> BOOLEAN]  着点に来た列車等が過走したか (D-13)
    stopFor,   \* [Routes -> Nat]  てこリレー (D-14) が落下し、停止信号を現示し続けている時間
    waited,    \* [Routes -> Nat]  てこが定位なのに、接近鎖錠が続いている時間
    passed     \* [Routes -> Nat]  そのうち、列車等が進入したのに、接近鎖錠が続いている時間

inputs   == <<occ, pos, lever, openLever>>
outputs  == <<hold, approach, go, autoGo, cmd, openHold>>
monitors == <<dwell, overran, stopFor, waited, passed>>
vars     == <<inputs, outputs, monitors>>

-----------------------------------------------------------------------------
(* 用語 *)

\* D-01 「信号が防護する区間」とは、信号の内方から着点までの区間をいう。式では PathSet である。
PathSet(r) == {Path[r][i] : i \in DOMAIN Path[r]}
Dest(r)    == Path[r][Len(Path[r])]

\* D-02 軌道回路の予約種別は、進路ごとに決まっている。発点、進路鎖錠、着点、過走余裕の四つである。
Use(r, t) == CASE t = Start[r]      -> "from"
               [] t = Dest(r)       -> "to"
               [] t \in PathSet(r)  -> "through"
               [] t \in Overrun[r]  -> "over"
               [] OTHER             -> "none"

\* 発点から着点まで。過走余裕区間は含まない。
Body(r) == {Start[r]} \cup PathSet(r)

\* D-03 予約とは、進路が、ある区間を、決まった使い方 (D-02) のために押さえている状態をいう。
\*      鎖錠とは、予約の効き目として、転てつ器の転換や、ほかの進路の予約が禁じられることをいう。
\*      仮予約は、予約に含めない。式では hold である。

\* D-04 停車とみなす状態は、予約された着点に在線した通算時間が、過走防護の時素を超えていることをいう。
\*      時間だけで決め、着点に収まっているかは見ない [仮] (Q-12)。過走したあと (D-13) は、着点に在線がなくても時間を進める。
Stopped(r) == dwell[r] > OverrunTime[r]

\* D-05 「進入」とは、進路の Entry の区間がすべて在線であることをいう。
\*      Entry の区間がない進路では、進入したとみなさない。接近鎖錠は、時素などで解く。
Entered(r) == Entry[r] # {} /\ \A t \in Entry[r] : occ[t]

\* D-06 「進路のすべての転てつ器が開通する」とは、その進路に関連するすべての転てつ器の実際の開通方向が、すべて所定の向きであることをいう。
SwitchesSet(r) == \A w \in Switches : Needs[r][w] # "any" => pos[w] = Needs[r][w]

\* D-07 ある区間に関連する二つの進路に関して「開通方向が同じ」とは、その区間に関連する転てつ器に、二つの進路が違う向きを求めないことをいう。
SameWay(a, b, t) == \A w \in Switches : t \in Related[w] =>
    "any" \in {Needs[a][w], Needs[b][w]} \/ Needs[a][w] = Needs[b][w]

\* D-08 「接近鎖錠の開始」とは、接近鎖錠が効いていない進路で、接近鎖錠が効き始めることをいう。
Locking(r) == ~approach[r] /\ approach'[r]

\* D-09 「進行を指示する信号の現示」とは、停止信号以外の信号の現示をいう。
Shown(r) == go[r] # "stop"

\* D-10 [案] 誘導信号とは、着点を信号制御区間から外した信号をいう。着点に列車等がいても現示できる。
\*      誘導信号に過走余裕はない。
\*      誘導信号の進路がする着点の予約は、誘導専用に昇格する。昇格した予約は、一つの着点に一つだけである。
\*      進路への進入をもって、ふつうの着点予約に戻る。進入しないまま現示を取り消した場合も戻る。
\*      式では、接近鎖錠が効いている間を、昇格している間とする。
\*      昇格しても、先の進路の着点の予約は、解けたことにならない。
CallOnRoute(r) == Dest(r) \notin Control[r]

\* D-11 警戒信号を現示する場合は、過走余裕区間が発生しない。
\*      式の Zone は、進行を指示する信号が、現示中に守る区間である。
Zone(r) == PathSet(r) \cup (IF go[r] = "clear" THEN Overrun[r] ELSE {})
\*      そのため、過走余裕区間のためだけに必要な転てつ器は、警戒信号では見ない。進路外の転てつ器は見る。
\*      過走余裕区間も含めてすべて開通し、過走余裕区間を予約できたら、警戒信号を除く進行を指示する信号に昇格する (S-07)。
OverrunOnly(r, w) == Related[w] \cap Overrun[r] # {} /\ Related[w] \cap PathSet(r) = {}
SwitchesSetCaution(r) == \A w \in Switches :
    Needs[r][w] # "any" /\ ~OverrunOnly(r, w) => pos[w] = Needs[r][w]
SwitchesSetShown(r) == IF go[r] = "clear" THEN SwitchesSet(r) ELSE SwitchesSetCaution(r)

\* D-12 [仮] 開通てことは、「警戒信号を現示したくないが、過走余裕区間の開通方向を手で決めたいとき・
\*      あらかじめ開通させたいとき」に使うてこです。反位にすると、転てつ器を転換し、区間を予約する。
\*      OpenShare は、その予約に、進路 r の予約が重なってよいかを表す。方向と開通方向が同じならよい。
\*      OpenUsers は、その区間を過走余裕区間に持ち、重なってよい進路である。
OpenSame(x, y) == "any" \in {x, y} \/ x = y
OpenShare(k, r, t) ==
    /\ Dir[r] = OpenDir[k]
    /\ \A w \in Switches : t \in Related[w] => OpenSame(OpenNeeds[k][w], Needs[r][w])
OpenUsers(k) == {r \in Routes : \E t \in Overrun[r] \cap OpenZone[k] : OpenShare(k, r, t)}
OpenSet(k) == \A w \in Switches : OpenNeeds[k][w] # "any" => pos[w] = OpenNeeds[k][w]

\* D-13 [案] 着点に来た列車等は、次の四つに分けて扱う。
\*   在線: 着点に在線があり、時素が残っている。過走余裕区間の防護を続ける。
\*   停車: 時素が切れた (D-04)。通過中や過走中でも、時素が切れたら停車とみなす。
\*         在線のない過走余裕区間の予約を解いてよく、折り返しの進路も予約できる。
\*   通過: 着点より先の信号機の現示に従って、その先へ進入した。防護は先の信号機に引き継がれているので、
\*         着点の在線がなくなれば、時素が残っていても、着点の予約を解いてよい。
\*         先の進路が、進路鎖錠または着点として予約している区間への進入は、通過であり、過走ではない。
\*   過走: 時素が残っているのに、通過によらず、過走余裕区間に進入した。先の進路が予約していても、
\*         その信号の現示がないまま、最初の区間へ進入したときは、過走である。
\*         着点へ後退することがあるので、着点に在線がなくても、時素が切れるまで着点の予約を残す (S-08)。
\*   先の信号機とは、着点を発点とする、同じ方向の進路の信号機をいう。
PassesTo(r, t) == \E b \in Routes :
    /\ Start[b] = Dest(r) /\ Dir[b] = Dir[r] /\ t \in hold[b] \cap PathSet(b)
    /\ t = Path[b][1] => Shown(b)
StartsOverrun(r) ==
    /\ Dest(r) \in hold[r] /\ occ[Dest(r)] /\ ~Stopped(r)
    /\ \E t \in Overrun[r] \cap hold[r] : ~occ[t] /\ occ'[t] /\ ~PassesTo(r, t)
\* 過走したあと、時素が残っているか。
Overran(r) == overran[r] \/ StartsOverrun(r)
OverrunPending(r) == Overran(r) /\ dwell[r] + Delta <= OverrunTime[r]

\* D-14 [仮] 「てこリレー」とは、てこが反位で、進路が必要とする現場扱いの転てつ器がすべて所定の向きのときに、
\*      扛上しているとみなすものをいう。現場扱いの転てつ器は、てこの出力を遮断する。
\*      警戒信号を許す進路では、過走余裕区間のためだけに必要な転てつ器を見ない (D-11)。(Q-13)
LeverRelay(r) == lever[r] /\ \A w \in SiteSwitches :
    Needs[r][w] # "any" /\ ~(Fallback[r] /\ OverrunOnly(r, w)) => pos[w] = Needs[r][w]

\* D-15 [案] 転てつ器の「鎖錠」とは、次の Locked が成り立つことをいう。何のための条件かは S-06 に書く。
\*      進路外の転てつ器 (Outside) とは、進路が向きを必要とするが、関連区間が進路にも過走余裕区間にもかからないものをいう。
\*      発点の予約では鎖錠しない。発点に転てつ器がある綾瀬駅 (当時は帝都高速度交通営団) の例も、そうなっている
\*      (設計者が 2027-01-01 に確認した)。
Outside(r, w) == Needs[r][w] # "any" /\ Related[w] \cap (PathSet(r) \cup Overrun[r]) = {}
OutsideHeld(r) ==
    \/ approach[r]
    \/ hold[r] \cap (PathSet(r) \ {Dest(r)}) # {}
    \/ Dest(r) \in hold[r] /\ ~Stopped(r)
Locked(w) ==
    \/ \E r \in Routes : (hold[r] \ {Start[r]}) \cap Related[w] # {}
    \/ \E r \in Routes : Outside(r, w) /\ OutsideHeld(r)
    \/ \E k \in Openings : openHold[k] /\ OpenZone[k] \cap Related[w] # {}

-----------------------------------------------------------------------------
(* 前提。守られないと、S の条件だけでは P を守れない。                           *)

\* E-01 [案] 1演算周期の時間幅は正で、一定である。
\* E-02 [案] 入力は、演算の途中では変わらない。演算周期は止まらずに繰り返す。
\* E-03 [案] 在線検知は途切れない。途切れた場合のことは、TLA+ では保証しない。

\* E-04 [案] 転てつ器は、指令方向にだけ転換する。指令がなくなれば、あとから動き出さない。
\*           位置を見失ったら不明になる。不明から戻るのは、実際に観測できたときだけである。
\*           進行性を調べるときは、指令を続ければいつか所定の向きになるとする。
\*           現場扱いの転てつ器は、指令によらず、現場の操作でどちらの向きにも転換する。ただし、N-TRACS が
\*           鎖錠しておらず、関連区間に在線がない間だけである [仮]。不明を経ずに切り替わってもよい。
\*           鎖錠が現場に遅れて伝わり、鎖錠したあとに転換することは、この前提の外である。そのときは、
\*           てこリレーが落下し (D-14)、停止信号になり、てこを定位に戻したときと同じように時素を待って解ける。
E04 == \A w \in Switches :
    \/ pos'[w] \in {pos[w], cmd[w], "none"}
    \/ pos[w] = "none"
    \/ w \in SiteSwitches /\ ~Locked(w) /\ \A t \in Related[w] : ~occ[t]

\* E-05 [案] res 以下の設定が満たすこと。TLA+ は、成り立つものとして使うだけで、
\*           本番の設定が正しいことまでは守らない。確かめるなら、ビルド時の検査で行う。
\*   (1) 一つの進路の中で、区間の使いみちは重ならない。
\*   (2) 誘導信号の進路に、過走余裕区間はない (D-10)。着点を閉路鎖錠の区間にも入れない (S-15)。
\*   次の四つは、式にしない。
\*   (3) 防護区間と過走余裕区間にある転てつ器のうち、進路が向きを必要とするものは、Needs に書いてある。
\*       向きを必要としないものは "any" でよい。その場合も、区間の予約がある間は転換しない (S-06)。
\*   (4) 過走余裕区間の在線でも停止にしたい信号では、その区間も信号制御区間に入っている。
\*   (5) Separate に書いた区間では、詳細な進路が本当に重ならない。
\*   (6) 単線区間は、全体が、両端から出発する進路のそれぞれの防護区間に入っている (S-04)。
\*   次のことは、前提にしない。
\*     進路に必要な転てつ器が、防護区間か過走余裕区間にあること。進路外の転てつ器を使うことがある (S-06)。
\*     進入を判定する区間があること。ない場合は D-05 が受け持つ。
\*     防護区間がすべて信号制御区間に入っていること。誘導信号では、着点が入らない。
E05 ==
    /\ Delta \in Nat /\ Delta > 0
    /\ \A r \in Routes :
        /\ Len(Path[r]) > 0
        /\ \A i, j \in DOMAIN Path[r] : i # j => Path[r][i] # Path[r][j]
        /\ Start[r] \notin PathSet(r) /\ Overrun[r] \cap Body(r) = {}
        /\ CallOnRoute(r) => Overrun[r] = {} /\ Dest(r) \notin Closing[r]

-----------------------------------------------------------------------------
(* 条文: あるべき状態                                                        *)
(* 番号だけの日本語は設計者の原文、「式:」からは式の説明。式はどれも案である。      *)
(* 原文のまま採用するか、原文と式に明確なずれがある場合は原文を一緒に修正します      *)

\* a にとって過走余裕である区間 t に、b が重なってよいか。P-2、P-4、S-04 で使う。
OverrunShare(a, b, t) ==
    /\ Use(a, t) = "over"
    /\ \/ Dir[a] = Dir[b] /\ SameWay(a, b, t)
       \/ t \in Separate[a][b] \cup Separate[b][a]

\* 進路 a が着点として予約している区間へ、誘導信号の進路 b の列車等を入れてよいか。P-4 と S-04 で使う。
\*   a の接近鎖錠が解けていればよい。locking には、それが効いているかを渡す。方向は問わない。
\*   a の停車は条件にしない。先の列車等が、着点の軌道回路に収まっているとは限らないためである。
CallOn(a, b, t, locking) ==
    ~locking /\ Use(a, t) = "to" /\ Use(b, t) = "to" /\ CallOnRoute(b)

SwitchesStay(t) == \A w \in Switches : t \in Related[w] => cmd[w] \in {"none", pos[w]}

\* P-1 「進行を指示する信号の現示」を現示することとは、その信号を現示する信号機の防護区間内・
\*     過走余裕区間内の、転てつ器が正しい方向に転換していて、信号制御の区間内に列車等がいない状態である。
\* 式: 転てつ器は、進路が必要とするものをすべて見る (D-06)。進路外のものも含む。
\*     警戒信号では、過走余裕区間のためだけに必要な転てつ器を見ない (D-11)。
ControlClear(r) == \A t \in Control[r] : ~occ[t]
P1 ==
    /\ \A r \in Routes : Shown(r) => SwitchesSetShown(r) /\ ControlClear(r)
    /\ \A a \in AutoSignals : autoGo[a] => SwitchesSet(a) /\ ControlClear(a)

\* P-1a 直前で現示を取り消した場合、列車等が誤って進入することを考慮しておかねばならない。
\* 式: 現示している間は、接近鎖錠が効いている。接近鎖錠が効いている間は、どの予約も解かない。
\*     接近鎖錠を解けるのは、停止を示した次の周期から、次のどれかになったとき (Settled) だけである。
\*       接近区間に列車等がいない (保留鎖錠の進路では、この理由では解かない)。
\*       列車等がすでに進入した。てこリレー (D-14) を落として停止信号を現示し続けた時間が、
\*       接近鎖錠の時素に達した。てこリレーは、てこを定位に戻すか、現場扱いの転てつ器の開通が失われると落ちる [仮]。
\*       てこリレーが扛上したまま停止信号になっている間は、時間を進めない。途中で扛上したら、初めから数え直す。
\*     時素が 0 の進路は、停止を示したら、接近区間に関係なく、すぐに解ければよい。何周期で、どの順に解けるかなど、
\*     それより細かい動きは決めない (設計者が 2026-12-28 に定めた)。式では、T-02 の Slack までの遅れを許す。
NoApproach(r) == ~StickLocking[r] /\ \A t \in Approach[r] : ~occ[t]
Settled(r) ==
    /\ go[r] = "stop"
    /\ NoApproach(r)' \/ Entered(r)' \/ stopFor[r] + Delta >= LockTime[r]
P1aState == \A r \in Routes : Shown(r) => approach[r]
P1aStep  == \A r \in Routes :
    /\ approach'[r] => hold[r] \subseteq hold'[r]
    /\ approach[r] /\ ~approach'[r] => go'[r] = "stop" /\ Settled(r)

\* P-1b 過走余裕区間の防護の解除は、過走余裕区間への列車等の誤進入のおそれがなくなってからとする。
\* 式: おそれがなくなるのは、次のどれかのときとする。
\*       着点に着いて、停車したとみなせる (D-04)。
\*       着点の予約が解けた。列車等が着点を通過し終えたときと、来なかったときに当たる。
\*         過走したときは、時素が切れるまで着点の予約が残る (D-13)。
\*       着点より先の信号機が、進行を指示する信号を現示した。防護は、その信号機の接近鎖錠または
\*       保留鎖錠に引き継がれる。先の信号機とは、着点を発点とする、同じ方向の進路の信号機をいう。
\*     過走余裕区間そのものに在線がある間は、解かない。
NoOverrunRisk(r) == Stopped(r) \/ Dest(r) \notin hold[r]
AheadShown(r) == \E b \in Routes : Start[b] = Dest(r) /\ Dir[b] = Dir[r] /\ Shown(b)
MayFreeOverrun(r) == NoOverrunRisk(r)' \/ AheadShown(r) \/ AheadShown(r)'
P1b == \A r \in Routes : \A t \in Overrun[r] \cap (hold[r] \ hold'[r]) :
    ~occ'[t] /\ MayFreeOverrun(r)

\* P-2 「進行を指示する信号の現示」がなされている区間に対して、別の信号が
\*     「進行を指示する信号の現示」を現示してはならない。
\* 式: 区間は、過走余裕区間も含めて読む。過走余裕区間に認めた重なり (OverrunShare) は除く。
P2 == \A a, b \in Routes : a # b /\ Shown(a) /\ Shown(b) =>
    \A t \in Zone(a) \cap Zone(b) : OverrunShare(a, b, t) \/ OverrunShare(b, a, t)

\* P-3 転てつ器は、「進行を指示する信号の現示」をした信号の防護区間内、過走余裕区間内、
\*     および列車等が在線している場合に転換してはならない。
\* 式: N-TRACS が守れるのは、今と違う向きの指令を出さないことである。指令がなければ動かないことは E-04 による。
P3 == \A t \in Tracks :
    occ[t] \/ (\E r \in Routes : Shown(r) /\ t \in Zone(r)) => SwitchesStay(t)

\* P-4 進行を指示する信号の現示のもと、信号の防護区間内に進入した列車等は、引き続き、進路の先に
\*     ある転てつ器が正しい方向に転換しており、区間内に列車等の進入が起こらないことを保証する。
\* P-4a 自動信号は、その時点の状態に応じて変化するだけで、ステートを持たない。
\*      そのため、2 から 4 は部分的にしか守れない。これでよいものとする。
\* P-4b 過走余裕区間に関連する鎖錠は、「停止したとみなせる状態」までは 1b 及び 4 に含む。
\* 式: 予約した区間に在線があれば、そこから着点までの予約は解かない (P4Step)。
\*     その間、ほかの進路は進行を指示する信号を現示せず、転てつ器に今と違う向きの指令も出ない (P4State)。
\*     過走余裕区間も、おそれがなくなるまで (P-1b) 同じである。
\*     例外として、列車等がいる着点には、停車したとみなせなくても、誘導信号を現示してよい (D-10)。
\*     警戒信号で進入した場合など、過走余裕区間を予約していなければ、対象にならない。
KeptFor(r, t) ==
    /\ SwitchesStay(t)
    /\ \A o \in Routes \ {r} : Shown(o) /\ t \in PathSet(o) =>
           OverrunShare(r, o, t) \/ CallOn(r, o, t, approach[r])
P4State == \A r \in Routes : \A i \in DOMAIN Path[r] :
    Path[r][i] \in hold[r] /\ occ[Path[r][i]] =>
        /\ \A j \in i..Len(Path[r]) : Path[r][j] \in hold[r] /\ KeptFor(r, Path[r][j])
        /\ ~NoOverrunRisk(r) => \A t \in Overrun[r] \cap hold[r] : KeptFor(r, t)
P4Step == \A r \in Routes : \A i, j \in DOMAIN Path[r] :
    i <= j /\ {Path[r][i], Path[r][j]} \subseteq hold[r] /\ occ'[Path[r][i]] => Path[r][j] \in hold'[r]

-----------------------------------------------------------------------------
(* 実現: 条文を、予約とその鎖錠で守る                                         *)
(*                                                                         *)
(* P-1: S-01 と S-03 が、同じ条件を含む。                                      *)
(* P-1a: 予約は、接近鎖錠が解けるまで解かない (S-08)。                           *)
(* P-1b: 過走余裕区間の予約を解く条件に、そのまま使う (S-08)。                     *)
(* P-2: 現示する進路は、区間を予約している (S-01, S-02)。予約の重なりは S-04 が決める。 *)
(* P-3: 在線は S-05、現示は、予約を通して S-06 が受け持つ。                       *)
(*      鎖錠がかかる周期だけは、S-06 では守れないので、P-3 の式が直接禁じる。         *)
(* P-4: 全区間をまとめて予約し (S-07)、手前から順にしか解かない (S-08) ので、         *)
(*      列車等の先は予約されたまま残る。その間、進入は S-04、転換は S-06 が禁じる。      *)
(*      予約するときに、進路のすべての転てつ器が開通している (S-07)。                *)

-----------------------------------------------------------------------------
(* 実現 1: 進行を指示する信号を現示してよいとき *)

\* S-01 [案] 進行を指示する信号を現示するのは、次がすべて成り立つ間だけである。(P-1, P-1a, P-2)
\*   てこが反位で、進路のすべての転てつ器が開通し (D-06。警戒信号では D-11)、信号制御区間に在線がない。
\*   防護区間を、自分で予約している。発点の予約は、条件にしない。接近鎖錠が効いている。
S01 == \A r \in Routes : Shown(r) =>
    /\ lever[r]
    /\ SwitchesSetShown(r) /\ ControlClear(r)
    /\ PathSet(r) \subseteq hold[r]
    /\ approach[r]

\* S-02 [案] 警戒信号を除く進行を指示する信号は、過走余裕区間もすべて自分で予約している間だけ現示する。(P-2, P-3)
\*           それができないときに警戒信号を現示できるのは、フォールバックが有効な進路だけである。
S02 == \A r \in Routes :
    /\ go[r] = "clear"   => Overrun[r] \subseteq hold[r]
    /\ go[r] = "caution" => Fallback[r]

\* S-03 [案] 自動信号は、信号制御区間に在線がなく、必要なすべての転てつ器が開通しているときに、
\*           進行を指示する信号を現示する。演算のたびに決めるので、初めの状態 (S-11) は対象にしない。
\*           区間は予約しない。(P-1。P-2 から P-4 は、P-4a のとおり部分的にしか守れない。
\*           守れるのは、信号制御区間に在線があるか、開通していない転てつ器があれば停止にすることと、
\*           在線中の転てつ器を転換しないこと (S-05) である)
S03 == \A a \in AutoSignals :
    autoGo'[a] <=> SwitchesSet(a)' /\ ControlClear(a)'

-----------------------------------------------------------------------------
(* 実現 2: 進路どうしの競合 *)

\* S-04 [案] 二つの進路が同じ区間を予約できるのは、次のどれかのときだけである。(P-2, P-4)
\*   (1) 一方が過走余裕で、同じ方向かつ開通方向も同じ (D-07)。または、一方が過走余裕で、詳細な進路が重ならない。
\*       後者は、軌道回路の単位で書くこのモデルでは判定できないので、設定の Separate に従う。
\*   (2) 同じ方向で、一方が着点、他方が発点である。
\*   (3) 一方が着点、他方が発点で、着点の進路の列車等が停車したとみなせる。方向は問わない。
\*       着いた列車等が、折り返して出発する場合である。
\*   (4) 着点どうしで、一方が誘導信号の進路であり、他方の接近鎖錠が解けている (D-10)。
\*       先の誘導の予約が元に戻れば、次の誘導ができる。
\*   単線区間で両端から同時に出発しないことも、この条件で守る。単線区間は、両端から出発する進路の
\*   どちらにとっても着点なので、同時には予約できない。運転方向てこに、別の条件は設けない。
AlwaysShare(a, b, t) ==
    \/ Dir[a] = Dir[b] /\ {Use(a, t), Use(b, t)} = {"from", "to"}
    \/ OverrunShare(a, b, t) \/ OverrunShare(b, a, t)
\* sa と sb には a と b の停車の判定を、la と lb には接近鎖錠が効いているかを渡す。
ShareWhen(a, b, t, sa, sb, la, lb) ==
    \/ AlwaysShare(a, b, t)
    \/ sa /\ Use(a, t) = "to" /\ Use(b, t) = "from"
    \/ sb /\ Use(b, t) = "to" /\ Use(a, t) = "from"
    \/ CallOn(a, b, t, la) \/ CallOn(b, a, t, lb)
MayShare(a, b, t) == ShareWhen(a, b, t, Stopped(a), Stopped(b), approach[a], approach[b])
S04 == \A a, b \in Routes : a # b =>
    \A t \in hold[a] \cap hold[b] : MayShare(a, b, t)

-----------------------------------------------------------------------------
(* 実現 3: 転てつ器 *)

\* S-05 [案] 関連区間に在線がある転てつ器には、指令を出さない (てっ査鎖錠)。(P-3)
S05 == \A w \in Switches :
    (\E t \in Related[w] : occ[t]) => cmd[w] = "none"

\* S-06 [案] 鎖錠されている転てつ器には、今と違う向きの指令を出さない。(P-3, P-4)
\*   鎖錠がかかる直前に出した指令で転換することはある。そのため、前の周期から鎖錠されている場合だけを禁じる。
\*   ただし、その転換と同時に、進行を指示する信号を現示してはならない (P-3)。
\*   鎖錠の式は D-15 の Locked である。関連区間に、進路鎖錠、着点、過走余裕の予約があれば、鎖錠される。発点の予約だけでは鎖錠されない。
\*   停車したとみなせたあとの着点も含める [仮] (Q-01)。
\*   仮想方向分岐器も同じ扱いで、例外は設けない。単線区間への進路の予約がある間は鎖錠され、
\*   在線がある間は、てっ査鎖錠 (S-05) で転換しない。
\*   進路外の転てつ器 (Outside) は、区間の予約では鎖錠されない。そのため、進路の接近鎖錠が効いている間と、
\*   そのあと、列車等が着点の手前の区間を抜け、停車したとみなせるまで、鎖錠する (OutsideHeld) [仮] (Q-10)。
\*   開通てこの予約がある間も、鎖錠される [仮]。
S06 == \A w \in Switches : Locked(w) /\ Locked(w)' => cmd'[w] \in {"none", pos'[w]}

-----------------------------------------------------------------------------
(* 開通てこ (D-12)。仮の式 (Q-06) *)

\* S-12 [仮] 開通てこが予約している区間を、ほかの進路や開通てこが予約できるのは、
\*           方向と開通方向が同じときだけである。同じ向きの進路は、その区間を通れる。
S12 == \A k \in Openings : openHold[k] =>
    /\ \A r \in Routes : \A t \in hold[r] \cap OpenZone[k] : OpenShare(k, r, t)
    /\ \A j \in Openings \ {k} : openHold[j] /\ OpenZone[j] \cap OpenZone[k] # {} =>
        /\ OpenDir[j] = OpenDir[k]
        /\ \A w \in Switches : OpenSame(OpenNeeds[j][w], OpenNeeds[k][w])

\* S-13 [仮] 開通てこが予約を始めるとき、てこは反位で、必要な転てつ器がすべて開通していなければならない。
S13 == \A k \in Openings : ~openHold[k] /\ openHold'[k] => openLever'[k] /\ OpenSet(k)'

\* S-14 [仮] 開通てこの予約が解けるのは、次のどちらかのときだけである。
\*   開通てこと、OpenUsers の信号てこが、すべて定位である。
\*   重なってよい別の進路 (S-12) が、過走余裕としてではなく、その区間を予約した。
\*   固有の時素は設けない。列車等の接近や停車までの防護は、信号機の接近鎖錠と過走防護が受け持つ。
OpenTaken(k) == \E r \in Routes : \E t \in (hold'[r] \ hold[r]) \cap OpenZone[k] :
    Use(r, t) # "over" /\ OpenShare(k, r, t)
S14 == \A k \in Openings : openHold[k] /\ ~openHold'[k] =>
    \/ ~openLever'[k] /\ \A r \in OpenUsers(k) : ~lever'[r]
    \/ OpenTaken(k)

-----------------------------------------------------------------------------
(* 実現 4: 予約の始まりと終わり *)

\* S-07 [案] 予約する区間が増えるのは、接近鎖錠の開始 (D-08) のときと、警戒信号からの昇格のときだけである。
\*           接近鎖錠を開始するとき、てこは反位で、進路のすべての転てつ器が開通していなければならない。
\*           過走余裕区間を予約しないなら、そのためだけに必要な転てつ器の開通は待たない (D-11)。
\*           発点から着点までをまとめて予約する。
\*           過走余裕区間は、全部か、なしのどちらかで、なしはフォールバックが有効なときに限る。残っている予約は数えない。
\*           一部だけ予約した進路が、互いを塞ぎ合わないようにする。(P-4, G-01)
\*           ほかの進路の着点に重ねて予約するのは、そこに在線があるときだけである (誘導。D-10)。
\*           自分の前の予約が残っていても、信号制御区間に在線があっても、始めてよい。残りの予約は持ち続ける。
\*           前の列車等が着点にいた時間を、次の列車等の停車と取り違えないことは、進行を指示する信号を
\*           現示したときに、停車を判定する時間を 0 に戻すことで守る (S-10)。(P-1b)
\*           昇格では、接近鎖錠が効いたまま、過走余裕区間をすべて予約に足し、警戒信号を除く進行を指示する信号を現示する。
\*           そのため、フォールバックが有効な進路は、先行の列車等が過走余裕区間にいる間も、警戒信号を現示できる。
S07 == \A r \in Routes :
    /\ hold'[r] \ hold[r] # {} =>
        \/ Locking(r)
        \/ /\ approach[r] /\ approach'[r] /\ go'[r] = "clear"
           /\ hold'[r] = hold[r] \cup Overrun[r]
    /\ Locking(r) =>
        /\ lever'[r]
        /\ (\E o \in Routes \ {r} : Dest(o) = Dest(r) /\ Dest(r) \in hold'[o]) => occ'[Dest(r)]
        /\ Body(r) \subseteq hold'[r]
        /\ \/ Overrun[r] \subseteq hold'[r] /\ SwitchesSet(r)'
           \/ Fallback[r] /\ hold'[r] \cap Overrun[r] \subseteq hold[r] /\ SwitchesSetCaution(r)'

\* S-15 [仮] 閉路鎖錠の区間に在線がある間は、接近鎖錠を開始しない (閉路鎖錠)。(Q-05)
\*           その区間が信号制御区間になければ、現示したあとに在線しても、停止にはならない。
S15 == \A r \in Routes : Locking(r) => \A t \in Closing[r] : ~occ'[t]

\* S-08 [案] 予約は、接近鎖錠が解けたあと、列車等が抜けた区間から順に解く。(P-1a, P-1b, P-4)
\*   発点: 接近鎖錠が解けていれば解ける。発点の在線は問わない。
\*   進路鎖錠と着点: その区間に在線がなく、手前の区間の予約がすべて解けていれば解ける。
\*           過走した列車等の時素が残っている間は、着点の予約を解かない (D-13)。
\*   過走余裕: P-1b のとおり。
MayRelease(r, t) ==
    /\ ~approach'[r]
    /\ t # Start[r] => ~occ'[t]
    /\ \A i, j \in DOMAIN Path[r] : Path[r][i] = t /\ j < i => Path[r][j] \notin hold'[r]
    /\ t = Dest(r) => ~OverrunPending(r)
    /\ t \in Overrun[r] => MayFreeOverrun(r)
S08 == \A r \in Routes : \A t \in hold[r] \ hold'[r] : MayRelease(r, t)

-----------------------------------------------------------------------------
(* 監視用の値の決め方 *)

Min(a, b) == IF a < b THEN a ELSE b

\* S-09 [承認] 着点予約を書くたびに、過走防護タイマーは初期値に戻る。
\* S-10 [案] 停車を判定する時間は、着点に在線している間と、過走したあと (D-13) に進む。進行を指示する信号を現示している間は、
\*           これから来る列車等のために 0 にしておく。
OverranNext(r) == Dest(r) \in hold'[r] /\ ~Shown(r)' /\ Overran(r)
DwellNext(r) ==
    IF Locking(r) \/ Shown(r)' \/ Dest(r) \notin hold'[r] THEN 0
    ELSE IF occ'[Dest(r)] \/ overran'[r] THEN Min(dwell[r] + Delta, OverrunTime[r] + Slack + Delta)
    ELSE dwell[r]

StopForNext(r) ==
    IF ~LeverRelay(r) /\ ~LeverRelay(r)' /\ go'[r] = "stop" /\ go[r] = "stop" THEN Min(stopFor[r] + Delta, LockTime[r]) ELSE 0

WaitedNext(r) ==
    IF approach'[r] /\ ~lever'[r] THEN Min(waited[r] + Delta, LockTime[r] + Slack + Delta) ELSE 0

PassedNext(r) ==
    IF approach'[r] /\ ~lever'[r] /\ go[r] = "stop" /\ Entered(r)'
    THEN Min(passed[r] + Delta, Slack + Delta) ELSE 0

\* 上限で止めるのは、検査する状態を有限にするためで、条件の判定は変わらない。
Monitors ==
    /\ overran' = [r \in Routes |-> OverranNext(r)]
    /\ dwell'   = [r \in Routes |-> DwellNext(r)]
    /\ stopFor' = [r \in Routes |-> StopForNext(r)]
    /\ waited'  = [r \in Routes |-> WaitedNext(r)]
    /\ passed'  = [r \in Routes |-> PassedNext(r)]

-----------------------------------------------------------------------------
(* 初めの状態 *)

\* S-11 [案] 初めは、どの進路も予約せず、信号は停止、転換指令はなし、てこは定位とする。
\*           在線はなし、開通方向は不明とする。
Init ==
    /\ occ = [t \in Tracks |-> FALSE]
    /\ pos = [w \in Switches |-> "none"]
    /\ lever = [r \in Routes |-> FALSE]
    /\ openLever = [k \in Openings |-> FALSE]
    /\ hold = [r \in Routes |-> {}]
    /\ approach = [r \in Routes |-> FALSE]
    /\ go = [r \in Routes |-> "stop"]
    /\ autoGo = [a \in AutoSignals |-> FALSE]
    /\ cmd = [w \in Switches |-> "none"]
    /\ openHold = [k \in Openings |-> FALSE]
    /\ dwell = [r \in Routes |-> 0]
    /\ overran = [r \in Routes |-> FALSE]
    /\ stopFor = [r \in Routes |-> 0]
    /\ waited = [r \in Routes |-> 0]
    /\ passed = [r \in Routes |-> 0]

-----------------------------------------------------------------------------
(* 進むべきこと。式は、条件が続くならいつかそうなる、の形で書く。                  *)

\* 進路 r を予約しても、ほかの進路と競合しないこと。自分の予約の残りは問わない。
\* 残っていても、次の予約を始められる (S-07)。
FreeOfOthers(r, ts) == \A t \in ts : \A o \in Routes \ {r} :
    t \in hold[o] =>
        /\ ShareWhen(r, o, t, FALSE, Stopped(o), TRUE, approach[o])
        /\ Use(o, t) = "to" /\ t = Dest(r) => occ[t]

\* 開通てこの予約とも競合しないこと [仮]。
FreeOfOpenings(r, ts) == \A k \in Openings : openHold[k] =>
    \A t \in ts \cap OpenZone[k] : OpenShare(k, r, t)

\* G-01 [案] てこが反位で、進路のすべての転てつ器が開通し、使う区間がすべて空き、ほかの進路と競合しない
\*           状態が続けば、いつか進行を指示する信号を現示する。
\*           フォールバックが有効な進路では、過走余裕区間が使えなくてもよい。
\*           予約がすべて解けたあと、再び予約するかどうかは、自動復位による。自動復位でてこが定位に
\*           なれば、この条件の対象にならない。
Usable(r, ts) == /\ \A t \in Control[r] \cup Closing[r] \cup (ts \cap Overrun[r]) : ~occ[t]
                 /\ FreeOfOthers(r, ts) /\ FreeOfOpenings(r, ts)
ClearFull(r) == lever[r] /\ SwitchesSet(r) /\ Usable(r, Body(r) \cup Overrun[r])
Clear(r) == ClearFull(r) \/ (Fallback[r] /\ lever[r] /\ SwitchesSetCaution(r) /\ Usable(r, Body(r)))
G01 == \A r \in Routes : []([]Clear(r) => <>(go[r] # "stop"))

\* G-02 [案] 進路と過走余裕区間が空き、てこが定位か、接近鎖錠が解けている状態が続けば、
\*           その進路の予約はいつかすべて解ける。一部だけ残り続けることはない。
G02 == \A r \in Routes :
    []([](/\ ~lever[r] \/ ~approach[r]
          /\ \A t \in PathSet(r) \cup Overrun[r] : ~occ[t]) => <>(hold[r] = {}))

\* G-03 [案] てこが反位で、必要な転てつ器の関連区間が空いていて、鎖錠されておらず、違う向きを求める
\*           ほかの進路がない状態が続けば、転てつ器はいつか所定の向きになる。
\*           進路を予約できるかどうかは問わない。着点などがほかの進路に使われていて予約できない間も、転換する
\*           (設計者が 2026-12-28 に定めた)。
\*           現場扱いの転てつ器を使う進路は、対象にしない。
Alone(r, w) ==
    /\ lever[r] /\ Needs[r][w] # "any"
    /\ \A s \in SiteSwitches : Needs[r][s] = "any"
    /\ \A t \in Related[w] : ~occ[t]
    /\ ~Locked(w)
    /\ \A o \in Routes : lever[o] => Needs[o][w] \in {"any", Needs[r][w]}
    /\ \A k \in Openings : openLever[k] => OpenNeeds[k][w] \in {"any", Needs[r][w]}
G03 == \A r \in Routes, w \in Switches :
    []([]Alone(r, w) => <>(Needs[r][w] = pos[w]))

\* G-04 [案] てこが反位で、進路のすべての転てつ器が開通し、過走余裕区間も含めて使える状態が続けば、
\*           いつか警戒信号を除く進行を指示する信号を現示する。警戒信号を現示していた進路は、昇格する。
G04 == \A r \in Routes : []([]ClearFull(r) => <>(go[r] = "clear"))

\* G-05 [仮] 開通てこが反位で、ほかの予約と競合せず、必要な転てつ器が開通しているか、転換できて、
\*           違う向きを求めるてこがほかにない状態が続けば、いつかその区間を予約する。
OpenAlone(k) ==
    /\ openLever[k]
    /\ \A r \in Routes : \A t \in hold[r] \cap OpenZone[k] : OpenShare(k, r, t)
    /\ \A j \in Openings \ {k} : ~openLever[j] /\ ~openHold[j]
    /\ \A w \in Switches : OpenNeeds[k][w] # "any" =>
        /\ \/ pos[w] = OpenNeeds[k][w]
           \/ w \notin SiteSwitches /\ ~Locked(w) /\ \A t \in Related[w] : ~occ[t]
        /\ \A r \in Routes : lever[r] => OpenSame(OpenNeeds[k][w], Needs[r][w])
G05 == \A k \in Openings : []([]OpenAlone(k) => <>openHold[k])

\* G-06 [仮] 開通てこと、OpenUsers の信号てこがすべて定位の状態が続けば、開通てこの予約はいつか解ける。
G06 == \A k \in Openings :
    []([](~openLever[k] /\ \A r \in OpenUsers(k) : ~lever[r]) => <>~openHold[k])

(* 時間の上限。S は「早すぎない」こと、T は「遅すぎない」ことを決める。             *)
(* 許す遅れ Slack の値は、事前に決めない。実装を検査するときは、検査の道具が決めた   *)
(* 上限を使う。                                                              *)

\* T-01 [案] 停車とみなせたら、在線のない過走余裕区間の予約は、Slack のうちに解ける。
T01 == \A r \in Routes : ~approach[r] /\ dwell[r] > OverrunTime[r] + Slack =>
    \A t \in hold[r] \cap Overrun[r] : occ[t]

\* T-02 [案] てこを定位に戻したら、遅くとも接近鎖錠の時素で接近鎖錠は解ける。
T02 == \A r \in Routes : waited[r] <= LockTime[r] + Slack

\* T-03 [仮] 列車等が正当に進入していれば、接近区間に在線があっても、接近鎖錠の時素を待たせない。
\*           停止信号になり、てこが定位なら、接近鎖錠は Slack のうちに解ける。(Q-11)
T03 == \A r \in Routes : passed[r] <= Slack

-----------------------------------------------------------------------------
(* 検査のまとめ *)

StateConditions == P1 /\ P1aState /\ P2 /\ P3 /\ P4State /\ S01 /\ S02 /\ S04 /\ S05 /\ S12 /\ T01 /\ T02 /\ T03
StepConditions  == P1aStep /\ P1b /\ P4Step /\ S03 /\ S06 /\ S07 /\ S08 /\ S13 /\ S14 /\ S15

-----------------------------------------------------------------------------
(* 要求しないこと *)
(*   1回のてこ扱いで1本だけ通すこと。てこの自動復位は、作り方の話である。           *)
(*   信号どうしの鎖錠。進路の競合は、予約の重なり (S-04) で防ぐ。                  *)
(*   先に誘導した列車等が着点に着くまで、次の誘導を待つこと。運用で守る。             *)
(*   過走した列車等が、時素が切れたあとに着点へ後退するときの防護。運用で守る。       *)
(*   転てつ器を転換する順序。                                                  *)
(*   res 以下の設定が正しいこと (E-05)。                                       *)
(*   在線検知が途切れた場合の安全 (E-03)。                                     *)

-----------------------------------------------------------------------------
(* 未決事項。決定は設計者が行う。                                             *)
(* どれも、文献で確かめる前の仮の答えを、式に入れてある。確かめたら見直す。         *)
(* N-TRACS と継電連動装置は、作りが同じではない。文献からは、何を防ぐための鎖錠か      *)
(* だけを取り、リレーの条件や動く順序は、そのまま要求にしない。                     *)
(* Q-01 [仮] 停車したとみなせたあとも、着点の予約が残る間は、転てつ器の転換を禁じる。  *)
(*      着点に在線があれば、てっ査鎖錠 (S-05) がどのみち禁じる。在線がなく、手前の予約も *)
(*      解けていれば、着点の予約はすぐに解ける (S-08)。手前の区間に在線があれば、P-4 が   *)
(*      禁じる。どちらに決めても差はほとんどないので、条件の少ない今の式とする (S-06)。   *)
(* Q-05 [仮] 閉路鎖錠とは、決めた区間に列車等がいる間、進路を新しく構成できないように     *)
(*      することとする。現示したあとの在線では、停止にしない (S-15)。                  *)
(*      N-TRACS では、てこを動かせなくする代わりに、予約を始めないことで守る。           *)
(*      確かめること: 在線している間、すでにある予約も残す必要があるか。                  *)
(* Q-06 [仮] 開通てこは、D-12、S-12〜S-14、G-05、G-06 のとおりとする。                 *)
(*      確かめること: 開通てこが反位であることを、信号の現示の条件にする場合があるか。    *)
(* Q-10 [仮] 進路外の転てつ器は、接近鎖錠が始まってから、列車等が着点の手前の区間を抜け、  *)
(*      停車したとみなせるまで鎖錠する。来なかった場合は、予約が解けるまでとする (S-06)。  *)
(*      確かめること: 列車等が途中まで進んだところで、先に解いてよいか。                 *)
(* Q-11 [仮] 接近鎖錠は、進路を予約できたときに始まる (S-07)。取り消しに備える鎖錠なので、  *)
(*      進行を指示する信号を現示するまでに始まっていればよい。転てつ器が開通しただけで      *)
(*      始めると、現示していない進路まで時素を待つことになる。N-TRACS は、予約してから     *)
(*      現示する (S-01) ので、予約と同時に始めれば間に合う。                           *)
(*      確かめること: 列車等が正当に進入したときの解き方 (T-03)。                       *)
(* Q-12 [仮] 停車したとみなすのに、着点に収まっていることは求めない (D-04)。後部が手前の *)
(*      区間に残っていれば、その区間の予約が残るので、折り返しの進路は予約できない。       *)
(*      確かめること: 過走余裕の予約を解くのに、収まっている必要があるか。                *)
(* Q-13 [仮] 接近鎖錠の時素は、てこではなく、てこリレー (D-14) の落下で進める (P-1a)。     *)
(*      てこリレーを落とすのは、てこの定位と、現場扱いの転てつ器の開通が失われたことだけとする。 *)
(*      仮想方向分岐器は、鎖錠中に転換しないので、実際には落とさない。                   *)
(*      確かめること: ほかに落とすもの (閉路鎖錠、総括制御) があるか。時素の途中で        *)
(*      てこリレーが戻ったら、初めから数え直すか。                                     *)
(* Q-14 [仮] 現場扱いの転てつ器は、鎖錠と在線がない間だけ、現場で転換できる (E-04)。       *)
(*      鎖錠が遅れて伝わることに備えて現示を待つことは、要求しない。                     *)
(*      確かめること: 遅れの分だけ、現示を待つべきか。                                 *)
=============================================================================
