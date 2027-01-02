---------------------------- MODULE CoreModel ----------------------------
(***************************************************************************)
(* N-TRACS Core の規則の一覧。今の Lua 実装の動きを、そのまま写したもの。      *)
(*                                                                         *)
(* ここにあるのは「今そう動いている」ことで、「そうあるべき」ことではない。       *)
(* あるべきことの正本は docs/requirements/CoreRequirements.tla である。        *)
(*                                                                         *)
(* 規則には番号と印を付ける。残す・削る・変えるの判断は、番号で指定する。          *)
(*   [現状]   今の動き。まだ判断していない。                                   *)
(*   [疑義]   今の動きだが、誤りか不要の可能性がある。理由を添える。             *)
(*   [採用]   設計者が残すと決めた。設計者だけが付ける。                        *)
(*                                                                         *)
(* 番号: TR=軌道回路 SW=転てつ器 BK=進路の予約 SG=信号てこ                      *)
(*       DR=運転方向てこ OP=開通てこ AU=自動信号 CY=演算周期                    *)
(*                                                                         *)
(* 範囲外: 現示番号とコールバック、共通タイマー。                               *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
    Tracks, Signals, Switches,  \* 名前の集合。Signals には、すべての種類のてこを含む
    Sg,      \* [Signals -> てこの設定]。kind は "signal" "direction" "opening" "auto"
    Sw,      \* [Switches -> [virtual, site, related]]
    Delta    \* 1演算周期の時間幅 (tick)

None == ""

(* 状態 st は、次の三つの組である。                                             *)
(*   st.t[軌道回路] = [short, main, mOwner, mDir, mPrev, dests, over, was]     *)
(*       main はメイン予約、Owner は所有てこ、Dir は方向、                        *)
(*       Prev は前要素 (自分の予約解除を抑えうる、一つ手前の要素)                  *)
(*       dests は着点の予約の集合。一つは [s, active, prev, timer, overran] で、 *)
(*       s は所有てこ、active は過走防護中か、overran は列車等が過走したか          *)
(*       over は過走余裕の予約を持つてこの集合、was は前の周期の在線             *)
(*   st.g[てこ] = [input, ASR, MSlR, tick, TSSlR, HR, HyR]                    *)
(*   st.w[転てつ器] = [K, W]    1=定位 -1=反位 0=不明・指令なし               *)

-----------------------------------------------------------------------------
(* 軌道回路の予約を書き換える部品 *)

ClearMain(r) == [r EXCEPT !.main = "NoBook", !.mOwner = None, !.mDir = 0, !.mPrev = None]

Dir(s) == Sg[s].dir

-----------------------------------------------------------------------------
(* TR: 軌道回路。前要素と予約解除 *)

\* TR-01 [現状] 次の区間の予約解除を抑えるのは、同じ進路の予約だけである。ほかの進路の予約は見ない。
\* TR-02 [現状] メイン予約が、同じ進路の「進路鎖錠」の区間は、次の区間の予約解除を抑える。
\* TR-03 [現状] 着点の予約が、同じ進路の「過走防護中」の区間は、次の区間の予約解除を抑える。
\*              「過走防護解除」になれば抑えない。
TrackReleased(r, s) ==
    ~ \/ r.main = "RouteLock" /\ r.mOwner = s
      \/ \E d \in r.dests : d.s = s /\ d.active

\* TR-04 [現状] 前要素が信号てこなら、その ASR が扛上したら、予約解除を抑えない。
\* TR-05 [現状] 前要素が開通てこなら、いつまでも予約解除を抑える。
\* TR-06 [現状] 前要素が見つからなければ、いつまでも予約解除を抑える。
\* s は、予約を解こうとしている進路のてこ
PrevReleased(item, s, st) ==
    CASE item \in Tracks -> TrackReleased(st.t[item], s)
      [] item \in Signals /\ Sg[item].kind = "signal" -> st.g[item].ASR
      [] OTHER -> FALSE

(* TR: 軌道回路。周期ごとの予約解除 *)

\* TR-10 [現状] 進路鎖錠は、自身に在線がなく、前要素が予約解除を抑えていなければ消える。
\* TR-11 [現状] 発点予約は、前要素である自てこが予約解除を抑えていなければ消える。発点の在線は問わない。
\* TR-12 [現状] 仮予約は、予約したてこの入力が定位なら消える。
ProcessMain(r, st) ==
    IF \/ r.main = "RouteLock" /\ ~r.short /\ PrevReleased(r.mPrev, r.mOwner, st)
       \/ r.main = "Start" /\ PrevReleased(r.mPrev, r.mOwner, st)
       \/ r.main = "Temporary" /\ ~st.g[r.mOwner].input
    THEN ClearMain(r) ELSE r

\* TR-13 [現状] 過走防護タイマーは、着点の軌道回路に在線している周期だけ減る。
\* TR-14 [現状] タイマーが0を下回ると、着点予約は「過走防護中」から「過走防護解除」になる。0ちょうどでは変わらない。
\* TR-15 [現状] 着点予約は、自身に在線がなく、前要素が予約解除を抑えていなければ消える。タイマーの満了は待たない。
\* TR-17 [現状] ただし、着点に来た列車等が過走したら、着点に在線がなくても、タイマーを進め、切れるまで着点予約を残す。
\*              要求の D-13 と同じである。過走し始めたとみなすのは、前の周期に着点に在線があり、自分が過走余裕として
\*              予約している区間に在線が現れ、それが通過(PassedFrom)ではないときである。
PassedFrom(x, t, s, st) ==
    LET r == st.t[x]
        Passed(b) == /\ Sg[b].start = t /\ Dir(b) = Dir(s)
                     /\ (IF Sg[b].route = <<>> THEN Sg[b].dest ELSE Sg[b].route[1]) # x \/ st.g[b].HyR
    IN  (r.main = "RouteLock" /\ Passed(r.mOwner)) \/ (\E d \in r.dests : Passed(d.s))
OverrunStarts(t, s, st) ==
    /\ st.t[t].was
    /\ \E i \in DOMAIN Sg[s].overrun : LET x == Sg[s].overrun[i] IN
        s \in st.t[x].over /\ st.t[x].short /\ ~st.t[x].was /\ ~PassedFrom(x, t, s, st)
\* 重なった着点の予約は、それぞれに処理する。
ProcessDests(t, st) ==
    LET r == st.t[t]
        Tick(d) ==
            LET over == d.active /\ (d.overran \/ OverrunStarts(t, d.s, st))
                left == d.timer - Delta
            IN  IF ~(d.active /\ (r.short \/ over)) THEN d
                ELSE IF left < 0 THEN [d EXCEPT !.active = FALSE, !.timer = -1, !.overran = FALSE]
                ELSE [d EXCEPT !.timer = left, !.overran = over]
    IN  [r EXCEPT !.dests = {d \in {Tick(x) : x \in @} : r.short \/ d.overran \/ ~PrevReleased(d.prev, d.s, st)}]

IsOpening(s) == Sg[s].kind = "opening"
\* TR-18 [現状] 過走余裕の予約は、持ち主ごとに、自身に在線がなく、持ち主の進路の着点が予約解除を抑えていなければ消える。
\*              先の進路が同じ区間を予約しても消えない。開通てこの予約は、在線がなくなっても消えない。
ProcessOver(r, st) ==
    [r EXCEPT !.over = {s \in @ : IsOpening(s) \/ r.short \/ ~PrevReleased(Sg[s].dest, s, st)}]

\* TR-16 [現状] 一つの区間では、メイン予約、着点予約、過走余裕の予約の順に処理する。
ProcessTrack(t, st) ==
    LET a == [st EXCEPT !.t[t] = ProcessMain(@, st)]
        b == [a EXCEPT !.t[t] = ProcessDests(t, a)]
    IN  [b EXCEPT !.t[t] = ProcessOver(@, b)]

-----------------------------------------------------------------------------
(* SW: 転てつ器 *)

\* SW-01 [現状] てっ査鎖錠。関連区間に在線があれば、WLR は落下し、転換できない。
\* SW-02 [現状] 関連区間にメイン予約があれば、WLR は落下し、転換できない。ただし、その区間を発点とする進路の予約は数えない。
\*              要求の D-15 と同じである。
\* SW-03 [現状] 仮予約を転換不可に数えるのは、現場扱いの転てつ器と仮想方向分岐器だけである。
\* SW-04 [現状] 着点予約がある区間は、メイン予約がなくても、転換できない。停車したとみなせたあとも含む。要求の S-06 に合わせた。
\*              過走余裕の予約だけの区間も、転換できない。開通てこの予約も同じである。
\* SW-09 [現状] 進路外の転てつ器(進路が使うが、てっ査鎖錠の区間がその進路のどの区間にもかからないもの)は、
\*              ASR が落下している間と、そのあと、進路鎖錠の予約か「過走防護中」の着点の予約が残る間、転換できない。
\*              要求の Q-10 の仮の答えに合わせた。
Outside(s, w) ==
    LET c == Sg[s]
        used == {c.route[i] : i \in DOMAIN c.route} \cup {c.overrun[i] : i \in DOMAIN c.overrun} \cup {c.dest}
    IN  (\E i \in DOMAIN c.switches : c.switches[i].sw = w) /\ used \cap Sw[w].related = {}
OutsideHeld(s, st) ==
    \/ ~st.g[s].ASR
    \/ \E i \in DOMAIN Sg[s].route : ~TrackReleased(st.t[Sg[s].route[i]], s)
    \/ ~TrackReleased(st.t[Sg[s].dest], s)
Movable(w, st) ==
    /\ \A s \in Signals : Sg[s].kind = "signal" /\ Outside(s, w) => ~OutsideHeld(s, st)
    /\ \A t \in Sw[w].related :
        /\ ~st.t[t].short
        /\ st.t[t].dests = {} /\ st.t[t].over = {}
        /\ \/ st.t[t].main \in (IF Sw[w].site THEN {"NoBook", "Start"} ELSE {"NoBook", "Start", "Temporary"})
           \/ st.t[t].main = "Temporary" /\ Sg[st.t[t].mOwner].start = t

\* SW-05 [現状] 転換指令 W は、WLR が扛上しているときだけ書き換える。落下しているときは何もしない。
Move(w, target, st) ==
    IF Movable(w, st) THEN [st EXCEPT !.w[w].W = target] ELSE st

\* SW-06 [現状] 開通方向は、実位置 K で見る。仮想方向分岐器も同じである。
Real(w, st) == st.w[w].K

\* SW-07 [現状] 信号は、使う転てつ器がすべて鎖錠されてから(WLR の落下)、許可を出す。
Unlocked(w, st) == Movable(w, st)

\* SW-10 [現状] この周期に、今と違う向きの指令が出ている転てつ器。その転てつ器を鎖錠する予約は、次の周期まで待つ (BK-22)。
Moving(w, st) == st.w[w].W \notin {0, st.w[w].K}

SwitchesSet(s, st) == \A i \in DOMAIN Sg[s].switches :
    Real(Sg[s].switches[i].sw, st) = Sg[s].switches[i].target

\* SW-08 [現状] フォールバックが有効な信号てこでは、てっ査鎖錠の区間が過走余裕だけにかかる転てつ器(進路鎖錠と着点に
\*              かからない)を、過走余裕のためだけの転てつ器とする。警戒信号では条件にしない。要求の D-11 と同じである。
OverrunOnly(s, w) ==
    /\ Sg[s].fallback
    /\ \E i \in DOMAIN Sg[s].overrun : Sg[s].overrun[i] \in Sw[w].related
    /\ \A i \in DOMAIN Sg[s].route : Sg[s].route[i] \notin Sw[w].related
    /\ Sg[s].dest \notin Sw[w].related
PathSwitchesSet(s, st) == \A i \in DOMAIN Sg[s].switches :
    OverrunOnly(s, Sg[s].switches[i].sw) \/ Real(Sg[s].switches[i].sw, st) = Sg[s].switches[i].target
OverrunSwitchesSet(s, st) == \A i \in DOMAIN Sg[s].switches :
    OverrunOnly(s, Sg[s].switches[i].sw) => Real(Sg[s].switches[i].sw, st) = Sg[s].switches[i].target

-----------------------------------------------------------------------------
(* BK: 進路の予約 *)

\* BK-01 [現状] 発点以外の区間は、メインが「なし」、自分の仮予約、同方向の発点予約のどれかで、
\*              着点予約がなく、過走余裕の予約がすべて同方向なら、予約できる。進路鎖錠区間は、BK-12 も満たす。
OverSameDir(s, r) == \A o \in r.over : Dir(o) = Dir(s)
Ready(s, t, st) ==
    LET r == st.t[t] IN
    /\ \/ r.main = "NoBook"
       \/ r.main = "Temporary" /\ r.mOwner = s
       \/ r.main = "Start" /\ r.mDir = Dir(s)
    /\ r.dests = {}
    /\ OverSameDir(s, r)

\* BK-23 [現状] 誘導信号の進路(着点を信号制御区間から外した進路)は、着点に在線があり、先の進路の ASR がすべて
\*              扛上していれば、先の着点の予約に重ねて予約できる。要求の D-10 と S-04 に合わせた。
CallOn(s) == \A i \in DOMAIN Sg[s].signalTrack : Sg[s].signalTrack[i] # Sg[s].dest
ReadyDest(s, t, st) ==
    LET r == st.t[t] IN
    \/ Ready(s, t, st)
    \/ /\ CallOn(s) /\ r.dests # {} /\ r.short
       /\ \A d \in r.dests : st.g[d.s].ASR
       /\ r.main = "NoBook" \/ (r.main = "Start" /\ r.mDir = Dir(s))
       /\ OverSameDir(s, r)

\* BK-12 [現状] 進路鎖錠区間が、ほかのてこの発点予約になっている間は、仮予約も本予約もしない。
\*              本予約は既存のメイン予約を上書きするので、その発点予約が消えてしまうためである。要求の S-04 に合わせた。
\*              本番の信号設定には、進路の途中に同方向の発点がある組が8つある。
StartOfOther(s, t, st) == st.t[t].main = "Start" /\ st.t[t].mOwner # s

\* BK-02 [現状] 発点は、メインが「なし」、自分の仮予約、自分の発点予約のどれかで、
\*              着点の予約が BK-03 を満たせば、予約できる。
\* BK-03 [現状] 発点に使えるのは、着点の予約が、すべて「過走防護解除」(方向を問わない)か、
\*              同方向の「過走防護中」のときである。過走余裕の予約は、すべて同方向でなければならない。
StartSubOk(s, r) ==
    /\ OverSameDir(s, r)
    /\ \A d \in r.dests : ~d.active \/ Dir(d.s) = Dir(s)
ReadyStart(s, t, st) ==
    LET r == st.t[t] IN
    /\ \/ r.main = "NoBook"
       \/ r.main \in {"Temporary", "Start"} /\ r.mOwner = s
    /\ StartSubOk(s, r)

\* BK-04 [現状] 仮予約は、メインが「なし」の区間にだけ書く。使える既存の予約は、そのまま残す。
Temporary(s, t, st) ==
    IF st.t[t].main # "NoBook" THEN st
    ELSE [st EXCEPT !.t[t].main = "Temporary", !.t[t].mOwner = s, !.t[t].mDir = Dir(s)]

RECURSIVE TemporaryAll(_, _, _)
TemporaryAll(s, ts, st) ==
    IF ts = <<>> THEN st ELSE TemporaryAll(s, Tail(ts), Temporary(s, Head(ts), st))

All(ts, P(_)) == \A i \in DOMAIN ts : P(ts[i])

\* BK-20 [現状] 過走余裕の区間は、次をすべて満たすか、すでに自分の過走余裕の予約があれば、予約できる。
\*              メインが「なし」、自分の仮予約、同方向の発点予約、在線のない同方向の進路鎖錠のどれかである。
\*              着点予約がないか、在線のない同方向の着点予約である。ほかの過走余裕の予約がすべて同方向である。
ReadyOver(s, t, st) ==
    LET r == st.t[t] IN
    \/ s \in r.over
    \/ /\ \/ r.main = "NoBook"
          \/ r.main = "Temporary" /\ r.mOwner = s
          \/ r.main = "Start" /\ r.mDir = Dir(s)
          \/ r.main = "RouteLock" /\ r.mDir = Dir(s) /\ ~r.short
       /\ \A d \in r.dests : Dir(d.s) = Dir(s) /\ ~r.short
       /\ OverSameDir(s, r)
\* BK-21 [現状] 過走余裕のためだけの転てつ器(SW-08)が所定の向きでなければ、過走余裕の区間は予約できない。
\* BK-22 [現状] 予約で鎖錠することになる転てつ器(向きを必要としないものと、進路外のものも含む)に、
\*              この周期、今と違う向きの指令が出ていれば、予約しない。過走余裕だけで鎖錠するものは、過走余裕の予約だけを止める。
UsedSwitches(s) == {Sg[s].switches[i].sw : i \in {j \in DOMAIN Sg[s].switches : ~OverrunOnly(s, Sg[s].switches[j].sw)}}
PathSwitches(s) == UsedSwitches(s) \cup
    {w \in Switches : Sw[w].related \cap ({Sg[s].route[i] : i \in DOMAIN Sg[s].route} \cup {Sg[s].dest}) # {}}
OverSwitches(s) == {w \in Switches : \E i \in DOMAIN Sg[s].overrun : Sg[s].overrun[i] \in Sw[w].related} \ PathSwitches(s)
StillAll(ws, st) == \A w \in ws : ~Moving(w, st)
OverrunReady(s, st) == /\ OverrunSwitchesSet(s, st)
                       /\ StillAll(OverSwitches(s), st)
                       /\ All(Sg[s].overrun, LAMBDA t : ReadyOver(s, t, st))

\* BK-05 [現状] 仮予約は、発点、進路鎖錠区間、着点、過走防護区間がすべて予約できるときだけ、まとめて書く。
\* BK-06 [現状] フォールバックが有効なら、過走防護区間が一つでも予約できないとき、
\*              過走防護区間を除いて仮予約する。
\* BK-24 [現状] ただし、前の過走余裕の予約がこの周期に解けたときは、次の周期まで待つ。要求の P-1a に合わせた。
\*              freed は、この周期に過走余裕の予約が解けた <<区間, てこ>> の集合
\* BK-25 [現状] 閉路鎖錠の区間に在線があれば、予約しない。要求の S-15 に合わせた。
BookTemporary(s, st, freed) ==
    LET c == Sg[s]
        routeOk == /\ ReadyStart(s, c.start, st)
                   /\ All(c.route, LAMBDA t : Ready(s, t, st) /\ ~StartOfOther(s, t, st))
                   /\ ReadyDest(s, c.dest, st)
                   /\ StillAll(PathSwitches(s), st)
                   /\ All(c.closing, LAMBDA t : ~st.t[t].short)
        overOk == OverrunReady(s, st)
        path == <<c.start>> \o c.route \o <<c.dest>>
    IN  IF ~routeOk \/ (~overOk /\ (~c.fallback \/ \E i \in DOMAIN c.overrun : <<c.overrun[i], s>> \in freed)) THEN st
        ELSE TemporaryAll(s, path \o (IF overOk THEN c.overrun ELSE <<>>), st)

\* BK-07 [現状] 本予約に進めるのは、過走余裕を除く各区間が、自分の仮予約か、同方向の発点予約を持つときである。
Booked(s, t, st) ==
    LET r == st.t[t] IN
    \/ r.main = "Temporary" /\ r.mOwner = s
    \/ r.main = "Start" /\ r.mDir = Dir(s)

\* BK-08 [現状] 発点は、自分の仮予約か発点予約があれば、本予約に進める。ほかの進路の着点の予約は、代わりにならない。
BookedStart(s, t, st) ==
    st.t[t].main \in {"Temporary", "Start"} /\ st.t[t].mOwner = s

\* BK-09 [現状] フォールバックが有効なら、過走余裕の区間を予約できなくても(BK-20)、本予約に進む。
ReadyToCommit(s, st) ==
    LET c == Sg[s] IN
    /\ BookedStart(s, c.start, st)
    /\ All(c.route, LAMBDA t : Booked(s, t, st) /\ ~StartOfOther(s, t, st))
    /\ Booked(s, c.dest, st)
    /\ c.fallback \/ OverrunReady(s, st)

\* BK-10 [現状] 発点の本予約は、自分の仮予約があるときだけ書く。前要素は自てこにする。
CommitStart(s, t, st) ==
    LET r == st.t[t] IN
    IF r.main = "Temporary" /\ r.mOwner = s /\ StartSubOk(s, r)
    THEN [st EXCEPT !.t[t].main = "Start", !.t[t].mPrev = s] ELSE st

\* BK-11 [現状] 進路鎖錠の前要素は、最初の区間では自てこ、次からは一つ手前の区間にする。
RECURSIVE CommitRoute(_, _, _, _)
CommitRoute(s, ts, prev, st) ==
    IF ts = <<>> THEN st
    ELSE CommitRoute(s, Tail(ts), Head(ts),
            [st EXCEPT !.t[Head(ts)] = [@ EXCEPT !.main = "RouteLock", !.mOwner = s,
                                               !.mDir = Dir(s), !.mPrev = prev]])

\* BK-13 [現状] 着点予約は、メインとは別に書く。自分の仮予約は消し、同方向の発点予約と、過走余裕の予約は残す。
\* BK-14 [現状] 着点予約を書くたびに、過走防護のタイマーは初期値に戻る。要求の S-09 と同じである。
CommitDest(s, t, prev, st) ==
    LET r == st.t[t]
        m == IF r.main = "Temporary" /\ r.mOwner = s THEN ClearMain(r) ELSE r
    IN  [st EXCEPT !.t[t] = [m EXCEPT !.dests = {d \in @ : d.s # s} \cup
            {[s |-> s, active |-> TRUE, prev |-> prev, timer |-> Sg[s].overrunTime, overran |-> FALSE]}]]

\* BK-15 [現状] 過走余裕の区間は、自分の過走余裕の予約があるときに限り、防護が成立する。要求の S-02 と同じである。
Protected(s, t, st) == s \in st.t[t].over

\* BK-16 [現状] 過走余裕の予約は、すべての区間で BK-20 を満たすときに、まとめて書く。一部だけにはしない。
\* BK-17 [現状] 過走余裕の予約を書くと、自分の仮予約は消える。
RECURSIVE CommitOver(_, _, _)
CommitOver(s, ts, st) ==
    IF ts = <<>> THEN st
    ELSE LET r == st.t[Head(ts)]
             m == IF r.main = "Temporary" /\ r.mOwner = s THEN ClearMain(r) ELSE r
         IN  CommitOver(s, Tail(ts), [st EXCEPT !.t[Head(ts)] = [m EXCEPT !.over = @ \cup {s}]])
CommitOverrun(s, ts, st) == IF OverrunReady(s, st) THEN CommitOver(s, ts, st) ELSE st

\* BK-18 [現状] 本予約は、発点、進路鎖錠区間、着点、過走防護区間の順に書く。
Commit(s, st) ==
    LET c == Sg[s]
        last == IF c.route = <<>> THEN s ELSE c.route[Len(c.route)]
        a == CommitStart(s, c.start, st)
        b == CommitRoute(s, c.route, s, a)
        d == CommitDest(s, c.dest, last, b)
    IN  CommitOverrun(s, c.overrun, d)

\* BK-19 [現状] 進路の鎖錠は、発点、進路鎖錠区間、着点がすべて成立したときに成立する。
RouteLocked(s, st) ==
    LET c == Sg[s]
        r == st.t[c.start]
    IN  /\ r.main = "Start" /\ r.mOwner = s
        /\ All(c.route, LAMBDA t : st.t[t].main = "RouteLock" /\ st.t[t].mOwner = s)
        /\ \E d \in st.t[c.dest].dests : d.s = s

OverrunProtected(s, st) ==
    /\ All(Sg[s].overrun, LAMBDA t : Protected(s, t, st))
    /\ \A i \in DOMAIN Sg[s].switches :
          LET x == Sg[s].switches[i] IN
          OverrunOnly(s, x.sw) => Real(x.sw, st) = x.target /\ ~Unlocked(x.sw, st)

-----------------------------------------------------------------------------
(* SG: 信号てこ *)

\* SG-01 [現状] てこを操作すると、総括制御先のてこにも同じ入力を、多段に伝える。
\*              伝わるのは、信号てこ、運転方向てこ、開通てこである。
RECURSIVE SetInput(_, _, _), SetInputs(_, _, _)
SetInput(s, v, st) ==
    CASE Sg[s].kind = "signal" ->
            SetInputs(SelectSeq(Sg[s].controls, LAMBDA x : x # s), v, [st EXCEPT !.g[s].input = v])
      [] Sg[s].kind \in {"direction", "opening"} -> [st EXCEPT !.g[s].input = v]
      [] OTHER -> st
SetInputs(cs, v, st) ==
    IF cs = <<>> THEN st ELSE SetInputs(Tail(cs), v, SetInput(Head(cs), v, st))

\* SG-02 [現状] 列車の進入は、進路鎖錠区間が2つ以上なら最初の2つがともに在線、1つならその区間の在線、
\*              なければ信号制御区間(signal_track)の最初の区間の在線で判定する。
\* SG-03 [現状] 進路鎖錠区間も信号制御区間もなければ、進入したとみなさない。要求の D-05 と同じである。
Entered(s, st) ==
    LET rt == Sg[s].route
        sg == Sg[s].signalTrack
    IN  CASE Len(rt) >= 2 -> st.t[rt[1]].short /\ st.t[rt[2]].short
          [] Len(rt) = 1 -> st.t[rt[1]].short
          [] Len(sg) >= 1 -> st.t[sg[1]].short
          [] OTHER -> FALSE

\* SG-04 [現状] てこが反位で、使う現場扱いの転てつ器がすべて所定の向きに開通していれば、
\*              使う転てつ器すべてに転換を要求する。
SiteOk(s, st) == \A i \in DOMAIN Sg[s].switches :
    LET x == Sg[s].switches[i] IN Sw[x.sw].site /\ ~OverrunOnly(s, x.sw) => st.w[x.sw].K = x.target
RECURSIVE MoveAll(_, _)
MoveAll(xs, st) == IF xs = <<>> THEN st
                   ELSE MoveAll(Tail(xs), Move(Head(xs).sw, Head(xs).target, st))

ProcessSignal(s, st0, freed) ==
    LET c == Sg[s]
        \* SG-05 [現状] 前の周期に接近解錠軌道保持リレーが扛上していたら、てこを定位に戻す(自動復位)。
        st1 == IF st0.g[s].TSSlR THEN SetInput(s, FALSE, st0) ELSE st0
        old == st1.g[s]
        \* SG-19 [現状] てこリレー R は、てこが反位で、使う現場扱いの転てつ器がすべて所定の向きの間、扛上する。要求の D-14 (仮) と同じである。
        R == old.input /\ SiteOk(s, st1)
        st2 == IF R THEN MoveAll(c.switches, st1) ELSE st1
        \* SG-06 [現状] てこが反位で、使う転てつ器がすべて所定の向きに開通していれば(ZR)、仮予約を試みる。
        ZR == old.input /\ PathSwitchesSet(s, st2)
        st3 == IF ZR THEN BookTemporary(s, st2, freed) ELSE st2
        entered == Entered(s, st3)
        \* SG-07 [現状] 接近解錠軌道保持リレー(TSSlR)は、前の HyR と ASR がともに落下し、列車が進入していれば扛上する。
        TSSlR == ~old.HyR /\ ~old.ASR /\ entered
        timerEnd == old.MSlR /\ old.tick >= c.lockTime
        noApproach == ~c.stick /\ All(c.approach, LAMBDA t : ~st3.t[t].short)
        \* SG-08 [現状] ASR は、扛上していれば、ZR が扛上し、かつ予約がそろったときに落下する。要求の Q-11 の仮の答えに合わせた。
        \*              落下していれば、前の HyR と今の ZR がともに落下し、次のどれかなら扛上する。
        \*              接近なし、進入済み、接近鎖錠の時素が満了。
        \* SG-09 [現状] 接近鎖錠の区間を設定しなければ、いつも「接近なし」になる。保留鎖錠にした進路では、いつも「接近あり」とみなす。
        ASR == IF old.ASR THEN ~(ZR /\ ReadyToCommit(s, st3))
               ELSE ~old.HyR /\ ~ZR /\ (noApproach \/ TSSlR \/ timerEnd)
        \* SG-10 [現状] MSlR(接近鎖錠の時素)は、HyR、てこリレー R、ASR がどれも落下し、未進入の間、扛上する。
        \*              てこが反位のまま転てつ器の開通が失われても、現場扱いでなければ進めない。
        \*              進入すれば SG-07 と SG-08 で ASR が扛上するので、「未進入」の条件は外しても動きが変わらない。
        MSlR == ~old.HyR /\ ~R /\ ~ASR /\ ~entered
        \* SG-12 [現状] MSlR は、扛上した周期から接近鎖錠の時素を進め、落下すると時素を0に戻す。
        tick == IF MSlR THEN old.tick + Delta ELSE 0
        \* SG-13 [現状] ASR が落下していて、予約がそろっていれば、仮予約を本予約に格上げする。てこの向きは問わない。
        \*              前から ASR が落下していて、進路の鎖錠が成立していれば、書き直さない。
        st4 == IF ~ASR /\ ReadyToCommit(s, st3) /\ (old.ASR \/ ~RouteLocked(s, st3)) THEN Commit(s, st3) ELSE st3
        \* SG-14 [現状] HR と HyR に共通の条件は、ZR、転てつ器がすべて鎖錠(WLR の落下)、接近解錠軌道保持リレーの落下、
        \*              ASR の落下、信号制御区間に在線なしである。
        base == /\ ZR
                /\ \A i \in DOMAIN c.switches : OverrunOnly(s, c.switches[i].sw) \/ ~Unlocked(c.switches[i].sw, st4)
                /\ ~TSSlR /\ ~ASR
                /\ All(c.signalTrack, LAMBDA t : ~st4.t[t].short)
        \* SG-15 [現状] HR は、共通の条件に加えて、進路の鎖錠と過走防護がともに成立すれば扛上する。
        \* SG-18 [現状] フォールバックが有効で、共通の条件と進路の鎖錠が成立していれば、過走余裕の区間をすべて予約できるように
        \*              なったときに、予約を足す(警戒信号からの昇格)。要求の S-07 と同じである。
        up == IF base /\ c.fallback /\ RouteLocked(s, st4) THEN CommitOverrun(s, c.overrun, st4) ELSE st4
        HR == base /\ RouteLocked(s, up) /\ OverrunProtected(s, up)
        \* SG-16 [現状] HyR は、HR が扛上するか、フォールバックが有効で、共通の条件と進路の鎖錠が成立すれば扛上する。
        HyR == HR \/ (base /\ c.fallback /\ RouteLocked(s, up))
        \* SG-17 [現状] HyR が扛上している間は、自分の着点予約を「過走防護中」に戻し、タイマーも初期値に戻す。
        \*              現示の前に、別の列車等が着点にいた時間を、停車に数えないためである。要求の S-10 と同じである。
        st5 == IF HyR
               THEN [up EXCEPT !.t[c.dest].dests = {IF d.s = s THEN [d EXCEPT !.active = TRUE, !.timer = c.overrunTime, !.overran = FALSE] ELSE d : d \in @}]
               ELSE up
    IN  [st5 EXCEPT !.g[s] = [@ EXCEPT !.ASR = ASR, !.MSlR = MSlR, !.tick = tick,
                                      !.TSSlR = TSSlR, !.HR = HR, !.HyR = HyR]]

-----------------------------------------------------------------------------
(* DR: 運転方向てこ *)

\* DR-01 [現状] 反位(出し側)では、相手端の仮想方向分岐器が自分の方向を向いていて、この周期に違う向きの指令も
\*              出ていなければ、自端も自分の方向に転換する。両端が同時に出し側になることを防ぐ。
\* DR-02 [現状] 定位(受け側)では、相手端を確かめずに、自端を逆の方向に転換する。
\* DR-03 [現状] どちらの転換にも、転てつ器の転換可否(SW-01〜SW-04)が効く。
ProcessDirection(s, st) ==
    LET c == Sg[s] IN
    IF ~st.g[s].input THEN Move(c.mySw, -c.myDir, st)
    ELSE IF Real(c.otherSw, st) = c.myDir /\ ~Moving(c.otherSw, st) THEN Move(c.mySw, c.myDir, st) ELSE st

-----------------------------------------------------------------------------
(* OP: 開通てこ。要求の D-12、S-12〜S-14、G-05、G-06 (Q-06 の仮の答え) に合わせた *)

\* OP-01 [現状] 反位で、区間を予約していなければ、使う転てつ器に転換を要求する。現場扱いのものが所定の向きでなければ、しない。
\* OP-02 [現状] 使う転てつ器がすべて開通し、予約で鎖錠する転てつ器に違う向きの指令が出ておらず、どの区間も、
\*              ほかの予約がすべて同方向(仮予約はなし)なら、区間をまとめて予約する。在線は確かめない。予約している間、HR は扛上する。
\* OP-03 [現状] 定位に戻り、区間を過走余裕に使う同方向の信号てこもすべて定位なら、予約を解く。
\*              同じ方向の進路は重ねて予約できるので、進路に明け渡すことはない。
SameWay(k, s, t) == \A i \in DOMAIN Sg[k].switches, j \in DOMAIN Sg[s].switches :
    LET a == Sg[k].switches[i]
        b == Sg[s].switches[j]
    IN  a.sw = b.sw /\ t \in Sw[a.sw].related => a.target = b.target
OpenUsers(k) == {s \in Signals : /\ Sg[s].kind = "signal" /\ Dir(s) = Dir(k)
    /\ \E i \in DOMAIN Sg[k].overrun, j \in DOMAIN Sg[s].overrun :
          Sg[k].overrun[i] = Sg[s].overrun[j] /\ SameWay(k, s, Sg[k].overrun[i])}
ProcessOpening(k, st) ==
    LET c == Sg[k]
        zone == {c.overrun[i] : i \in DOMAIN c.overrun}
        ask == \A i \in DOMAIN c.switches : Sw[c.switches[i].sw].site => Real(c.switches[i].sw, st) = c.switches[i].target
        a == IF ask THEN MoveAll(c.switches, st) ELSE st
        ready == /\ SwitchesSet(k, a)
                 /\ StillAll({w \in Switches : Sw[w].related \cap zone # {}} \cup {c.switches[i].sw : i \in DOMAIN c.switches}, a)
                 /\ \A t \in zone : LET r == a.t[t] IN
                        /\ r.main = "NoBook" \/ (r.main # "Temporary" /\ r.mDir = Dir(k))
                        /\ \A d \in r.dests : Dir(d.s) = Dir(k)
                        /\ OverSameDir(k, r)
        Put(x, on) == [x EXCEPT !.g[k].HR = on,
            !.t = [t \in Tracks |-> IF t \notin zone THEN @[t]
                                    ELSE [@[t] EXCEPT !.over = IF on THEN @ \cup {k} ELSE @ \ {k}]]]
    IN  IF st.g[k].HR
        THEN IF st.g[k].input \/ \E s \in OpenUsers(k) : st.g[s].input THEN st ELSE Put(st, FALSE)
        ELSE IF ~st.g[k].input THEN st ELSE IF ready THEN Put(a, TRUE) ELSE a

-----------------------------------------------------------------------------
(* AU: 自動信号 *)

\* AU-01 [現状] 自動信号の HR は、信号制御区間に在線がなく、転てつ器がすべて所定の向きに開通していれば扛上する。予約はしない。
ProcessAuto(s, st) ==
    [st EXCEPT !.g[s].HR = /\ All(Sg[s].signalTrack, LAMBDA t : ~st.t[t].short)
                           /\ SwitchesSet(s, st)]

ProcessLever(s, st, freed) ==
    CASE Sg[s].kind = "signal"    -> ProcessSignal(s, st, freed)
      [] Sg[s].kind = "direction" -> ProcessDirection(s, st)
      [] Sg[s].kind = "opening"   -> ProcessOpening(s, st)
      [] Sg[s].kind = "auto"      -> ProcessAuto(s, st)

-----------------------------------------------------------------------------
(* CY: 演算周期 *)

\* 1周期の入力 in は、次の組である。
\*   in.levers = <<[id, v], ...>>       周期の間に来た、てこの操作
\*   in.short  = [Tracks -> BOOLEAN]    在線
\*   in.K      = [Switches -> -1..1]    転てつ器の実位置。仮想方向分岐器の値は使わない
\*   in.moves  = <<[id, target], ...>>  N-TRACS の外からの転換要求

RECURSIVE ApplyLevers(_, _), ApplyMoves(_, _)
ApplyLevers(xs, st) == IF xs = <<>> THEN st
                       ELSE ApplyLevers(Tail(xs), SetInput(Head(xs).id, Head(xs).v, st))
ApplyMoves(xs, st) == IF xs = <<>> THEN st
                      ELSE ApplyMoves(Tail(xs), Move(Head(xs).id, Head(xs).target, st))

\* CY-01 [現状] 演算の前に、在線と開通方向 K を取り込む。
\* CY-02 [現状] 通常の転てつ器の転換指令 W は、周期ごとに「指令なし」へ戻す。
\* CY-03 [現状] 仮想方向分岐器は、W を周期をまたいで保持する。K は、前の周期の終わりの W にする。
Before(in, st) ==
    [st EXCEPT
        !.t = [t \in Tracks |-> [st.t[t] EXCEPT !.short = in.short[t], !.was = st.t[t].short]],
        !.w = [w \in Switches |->
                 IF Sw[w].virtual THEN [K |-> st.w[w].W, W |-> st.w[w].W]
                                  ELSE [K |-> in.K[w], W |-> 0]]]

\* CY-04 [現状] 同じ種類のものを処理する順は決まっていない。どの順もありうる。
RECURSIVE TracksDone(_, _), LeversDone(_, _, _)
TracksDone(todo, st) == IF todo = {} THEN {st}
    ELSE UNION {TracksDone(todo \ {x}, ProcessTrack(x, st)) : x \in todo}
LeversDone(todo, st, freed) == IF todo = {} THEN {st}
    ELSE UNION {LeversDone(todo \ {x}, ProcessLever(x, st, freed), freed) : x \in todo}

\* CY-05 [現状] 外からの転換要求、軌道回路、てこの順に処理する。前の処理の結果は、すぐ後の処理から見える。
\* Freed は、軌道回路の処理で過走余裕の予約が解けた <<区間, てこ>> の集合 (BK-24)。
Freed(old, new) == UNION {{<<t, s>> : s \in old.t[t].over \ new.t[t].over} : t \in Tracks}
Allowed(st, in) ==
    UNION {LeversDone(Signals, c, Freed(st, c)) :
        c \in UNION {TracksDone(Tracks, ApplyMoves(in.moves, b)) :
            b \in {Before(in, ApplyLevers(in.levers, st))}}}

\* CY-06 [現状] 初めは、信号てこの ASR だけが扛上し、ほかのリレーは落下している。予約と転換指令はなく、開通方向は不明である。
InitTrack == [short |-> FALSE, main |-> "NoBook", mOwner |-> None, mDir |-> 0, mPrev |-> None,
              dests |-> {}, over |-> {}, was |-> FALSE]
InitState ==
    [t |-> [t \in Tracks |-> InitTrack],
     g |-> [s \in Signals |-> [input |-> FALSE, ASR |-> Sg[s].kind = "signal", MSlR |-> FALSE,
                               tick |-> 0, TSSlR |-> FALSE, HR |-> FALSE, HyR |-> FALSE]],
     w |-> [w \in Switches |-> [K |-> 0, W |-> 0]]]
=============================================================================
