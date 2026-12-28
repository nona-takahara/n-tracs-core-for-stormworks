---------------------- MODULE RequirementsLuaCheck ----------------------
(* Lua の記録(LuaRun.tla)を CoreRequirements.tla の変数に当て、要求の式をそのままかける(検査3)。 *)
(* ここには写し方だけを書く。要求の式は書かない。記録1本を、一本道の動きとしてたどる。            *)
EXTENDS CoreRequirements, LuaRun, TLC

CONSTANTS
    \* 決まっていない写し方。どちらで見ても破れるかを比べるために、選べるようにしてある
    VirtualPos,   \* 仮想方向分岐器の開通方向: "start"=周期の初めの W、"end"=周期の終わりの W
    LockMeaning   \* 接近鎖錠が効いている: "asr"=ASR が落下、"booked"=ASR が落下し、
                  \* その落下の間に、防護区間をすべて予約した周期がある

VARIABLES tr, n,
    peak  \* <<T-01, T-02, T-03>>。それぞれ <<必要な Slack, その進路>>
allVars == <<vars, tr, n, peak>>

cStickLocking == [r \in Routes |-> FALSE]
\* 閉路鎖錠は、本番の設定にも Lua にもまだない
cClosing      == [r \in Routes |-> {}]
cSeparate     == [a \in Routes |-> [b \in Routes |-> {}]]
cNoFinals     == <<>>
cNoPeak       == [i \in 1..3 |-> <<0, "">>]
cMeasure      == 1000000  \* Slack を測るときの値。dwell、waited、passed が上限に当たらないようにする

-----------------------------------------------------------------------------
(* 写し方。S(i) は記録の i 番目の状態 *)
S(i)       == States[i]
Get(f, k, other) == IF k \in DOMAIN f THEN f[k] ELSE other
OccOf(i)   == [t \in Tracks |-> t \in S(i)[1]]
PosOf(i)   == [w \in Switches |-> IF w \in cVirtual /\ VirtualPos = "end" THEN S(i)[3][w] ELSE S(i)[2][w]]
LeverOf(i) == [r \in Routes |-> r \in S(i)[4]]
HoldOf(i)  == [r \in Routes |-> Get(S(i)[5], r, {})]
ApproachOf(i) == [r \in Routes |-> r \in S(i)[IF LockMeaning = "asr" THEN 6 ELSE 11]]
GoOf(i)    == [r \in Routes |-> IF r \in S(i)[7] THEN "clear" ELSE IF r \in S(i)[8] THEN "caution" ELSE "stop"]
AutoOf(i)  == [a \in AutoSignals |-> a \in S(i)[9]]
\* 今の開通てこは、てこの入力を持たないので、いつも反位とみなす。初めの状態 (S-11) だけは定位とする
OpenLeverOf(k) == [o \in Openings |-> k > 1]
OpenHoldOf(i)  == [o \in Openings |-> o \in S(i)[12]]
CmdOf(i)   == [w \in Switches |-> Get(S(i)[10], w, "none")]

Settles(k) == Traces[k][1]
Rows(k)    == Traces[k][2]

-----------------------------------------------------------------------------
(* 破れたときに、どの進路で破れたかを調べる。要求の式を、進路を絞ってもう一度かけるだけである *)
One(r)    == INSTANCE CoreRequirements WITH Routes <- {r}, AutoSignals <- {}
Two(a, b) == INSTANCE CoreRequirements WITH Routes <- {a, b}, AutoSignals <- {}
\* 現場扱いの転てつ器 (仮想方向分岐器を除く) は、転換指令では転換しないので、E-04 (指令方向にだけ転換する) をかけない。
\* 代わりに、鎖錠されている間は転換できないものとして、記録係が動かす
Moved     == INSTANCE CoreRequirements WITH Switches <- Switches \ cSiteReal
OneAuto(a) == INSTANCE CoreRequirements WITH Routes <- {}, AutoSignals <- {a}
None      == INSTANCE CoreRequirements WITH Routes <- {}
Live      == {r \in Routes : hold[r] # {} \/ approach[r] \/ Shown(r) \/ lever[r]}

Say(id, k, who) == PrintT(<<"NG", id, tr, k, who>>)
Pairs == {p \in Live \X Live : p[1] # p[2]}

StateReport ==
    /\ P1       \/ Say("P-1", n, <<{r \in Routes : ~One(r)!P1}, None!P1>>)
    /\ P1aState \/ Say("P-1a/state", n, {r \in Routes : ~One(r)!P1aState})
    /\ P2       \/ Say("P-2", n, {p \in Pairs : ~Two(p[1], p[2])!P2})
    /\ P3       \/ Say("P-3", n, <<{r \in Routes : ~One(r)!P3}, None!P3, cmd>>)
    /\ P4State  \/ Say("P-4/state", n, <<{r \in Routes : ~One(r)!P4State}, {p \in Pairs : ~Two(p[1], p[2])!P4State}>>)
    /\ S01      \/ Say("S-01", n, {r \in Routes : ~One(r)!S01})
    /\ S02      \/ Say("S-02", n, {r \in Routes : ~One(r)!S02})
    /\ S04      \/ Say("S-04", n, {p \in Pairs : ~Two(p[1], p[2])!S04})
    /\ S05      \/ Say("S-05", n, cmd)
    /\ S12      \/ Say("S-12", n, {})
    /\ T01      \/ Say("T-01", n, {r \in Routes : ~One(r)!T01})
    /\ T02      \/ Say("T-02", n, {r \in Routes : ~One(r)!T02})
    /\ T03      \/ Say("T-03", n, {r \in Routes : ~One(r)!T03})

StepReport ==
    /\ P1aStep \/ Say("P-1a/step", n', {r \in Routes : ~One(r)!P1aStep})
    /\ P1b     \/ Say("P-1b", n', {r \in Routes : ~One(r)!P1b})
    /\ P4Step  \/ Say("P-4/step", n', {r \in Routes : ~One(r)!P4Step})
    /\ S03     \/ Say("S-03", n', {a \in AutoSignals : ~OneAuto(a)!S03})
    /\ S06     \/ Say("S-06", n', <<{r \in Routes : ~One(r)!S06}, cmd'>>)
    \* 2つ目は、接近鎖錠を開始したのに、発点から着点までをすべては予約していない進路
    /\ S07     \/ Say("S-07", n', <<{r \in Routes : ~One(r)!S07}, {r \in Routes : Locking(r) /\ ~(Body(r) \subseteq hold'[r])}>>)
    /\ S08     \/ Say("S-08", n', {r \in Routes : ~One(r)!S08})
    /\ S13     \/ Say("S-13", n', {})
    /\ S14     \/ Say("S-14", n', {})
    /\ S15     \/ Say("S-15", n', {r \in Routes : ~One(r)!S15})
    /\ Moved!E04 \/ Say("E-04", n', <<pos, pos', cmd>>)

-----------------------------------------------------------------------------
Load(k) ==
    /\ occ = OccOf(k) /\ pos = PosOf(k) /\ lever = LeverOf(k) /\ hold = HoldOf(k)
    /\ openLever = OpenLeverOf(n) /\ openHold = OpenHoldOf(k)
    /\ approach = ApproachOf(k) /\ go = GoOf(k) /\ autoGo = AutoOf(k) /\ cmd = CmdOf(k)
LoadNext(k) ==
    /\ occ' = OccOf(k) /\ pos' = PosOf(k) /\ lever' = LeverOf(k) /\ hold' = HoldOf(k)
    /\ openLever' = OpenLeverOf(n') /\ openHold' = OpenHoldOf(k)
    /\ approach' = ApproachOf(k) /\ go' = GoOf(k) /\ autoGo' = AutoOf(k) /\ cmd' = CmdOf(k)
MonitorsZero ==
    /\ dwell = [r \in Routes |-> 0] /\ overran = [r \in Routes |-> FALSE] /\ stopFor = [r \in Routes |-> 0]
    /\ waited = [r \in Routes |-> 0] /\ passed = [r \in Routes |-> 0]
\* これまでの最大 old と、進路ごとの値 f のうち、大きいほう
Higher(old, f) == LET over == {r \in Routes : f[r] > old[1]}
                  IN  IF over = {} THEN old
                      ELSE LET top == CHOOSE r \in over : \A o \in over : f[o] <= f[r] IN <<f[top], top>>

LuaInit ==
    /\ tr \in DOMAIN Traces /\ n = 1 /\ Load(Rows(tr)[1]) /\ MonitorsZero
    /\ peak = cNoPeak
LuaNext ==
    /\ n < Len(Rows(tr)) /\ n' = n + 1 /\ tr' = tr
    /\ LoadNext(Rows(tr)[n + 1])
    /\ Monitors
    \* --slack=measure のときだけ Slack を測る。判定は T の式で行う。T-01 は、過走余裕の予約が残ったまま、停車を判定する時間が過走防護の時素を過ぎた分、
    \* T-02 は、てこが定位なのに接近鎖錠が続いた時間が、接近鎖錠の時素を過ぎた分、T-03 は、進入したのに接近鎖錠が続いた時間
    /\ peak' = IF Slack # cMeasure THEN peak ELSE
               << Higher(peak[1], [r \in Routes |->
                      IF ~approach'[r] /\ \E t \in hold'[r] \cap Overrun[r] : ~occ'[t] THEN dwell'[r] - OverrunTime[r] ELSE 0]),
                  Higher(peak[2], [r \in Routes |-> waited'[r] - LockTime[r]]),
                  Higher(peak[3], passed') >>
    /\ StepReport
    /\ n' < Len(Rows(tr)) \/ PrintT(<<"END", tr, peak', Settles(tr), dwell'>>)

LuaSpec == LuaInit /\ [][LuaNext]_allVars
Checked == StateReport /\ (n > 1 \/ Init \/ Say("S-11", n, {}))

-----------------------------------------------------------------------------
(* 設定だけの検査。E-05 の式と、E-05 が式にしていない前提のうち、設定から拾えるもの。               *)
(* 後者は要求の式ではない。人が確かめる候補を並べるだけである。                                 *)
Ask(id, who) == PrintT(<<"CONFIG", id, who>>)
ConfigInit ==
    /\ LET bad == {r \in Routes : ~One(r)!E05} IN Ask("E-05", <<E05, bad>>)
    \* (4) 過走余裕区間のうち、信号制御区間に入っていないもの
    /\ Ask("E-05(4)", {r \in Routes : ~(Overrun[r] \subseteq Control[r])})
    \* (6) 仮想方向分岐器を使う進路と、その関連区間を防護区間に全部は含まないもの
    /\ Ask("E-05(6)", {<<r, w>> \in Routes \X cVirtual : Needs[r][w] # "any" /\ ~(Related[w] \subseteq PathSet(r))})
    \* 進路外の転てつ器 (S-06)
    /\ Ask("outside", {<<r, w>> \in Routes \X Switches : Outside(r, w)})
    /\ Ask("overrun", {r \in Routes : Overrun[r] # {}})
    /\ Ask("fallback", {r \in Routes : Fallback[r]})
    /\ Ask("callon", {r \in Routes : CallOnRoute(r)})
    /\ tr = 1 /\ n = 1 /\ peak = cNoPeak /\ Load(Rows(1)[1]) /\ MonitorsZero
Stay       == UNCHANGED allVars
ConfigSpec == ConfigInit /\ [][Stay]_allVars

-----------------------------------------------------------------------------
(* 進行性。値が変わらなくなった記録の、最後の状態がずっと続くとして G-01 から G-04 をかける。         *)
(* 最後の状態が続くだけの動きなので、WhereG は違反した進路を探す手掛かりで、判定は G の式で行う。      *)
CONSTANT Finals  \* << <<記録の番号, そのときの dwell>>, ... >>
FinalInit == \E i \in DOMAIN Finals :
    /\ tr = Finals[i][1] /\ n = Len(Rows(tr)) /\ peak = cNoPeak /\ Load(Rows(tr)[n])
    /\ dwell = Finals[i][2] /\ stopFor = LockTime /\ waited = [r \in Routes |-> 0]
    \* G の式は、次の二つを使わない
    /\ overran = [r \in Routes |-> FALSE] /\ passed = [r \in Routes |-> 0]
FinalSpec == FinalInit /\ [][Stay]_allVars
WhereG ==
    PrintT(<<"STUCK", tr, {r \in Routes : Clear(r) /\ go[r] = "stop"},
        {r \in Routes : hold[r] # {} /\ (~lever[r] \/ ~approach[r]) /\ \A t \in PathSet(r) \cup Overrun[r] : ~occ[t]},
        {p \in Routes \X Switches : Alone(p[1], p[2]) /\ Needs[p[1]][p[2]] # pos[p[2]]},
        {r \in Routes : ClearFull(r) /\ go[r] # "clear"}>>)
=============================================================================
