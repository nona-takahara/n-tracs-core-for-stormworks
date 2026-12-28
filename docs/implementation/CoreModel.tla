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
    Delta,   \* 1演算周期の時間幅 (tick)
    SyncVirtual  \* 仮想方向分岐器の before_process() を呼び出し側が呼ぶか (CY-03)

None == ""

(* 状態 st は、次の三つの組である。                                             *)
(*   st.t[軌道回路] = [short, main, mOwner, mDir, mPrev,                       *)
(*                     sub, sOwner, sDir, sPrev, timer, over, was, overran]  *)
(*       over は過走余裕の予約を持つてこの集合、was は前の周期の在線、           *)
(*       overran は着点に来た列車等が過走したこと                              *)
(*       main はメイン予約、sub はサブ予約(着点)、Owner は所有てこ、Dir は方向、         *)
(*       Prev は前要素 (自分の予約解除を抑えうる、一つ手前の要素)                  *)
(*   st.g[てこ] = [input, ASR, MSlR, tick, TSSlR, HR, HyR]                    *)
(*   st.w[転てつ器] = [K, W]    1=定位 -1=反位 0=不明・指令なし               *)

-----------------------------------------------------------------------------
(* 軌道回路の予約を書き換える部品 *)

ClearMain(r) == [r EXCEPT !.main = "NoBook", !.mOwner = None, !.mDir = 0, !.mPrev = None]
ClearSub(r)  == [r EXCEPT !.sub = "NoBook", !.sOwner = None, !.sDir = 0, !.sPrev = None, !.timer = -1, !.overran = FALSE]

Dir(s) == Sg[s].dir

-----------------------------------------------------------------------------
(* TR: 軌道回路。前要素と予約解除 *)

\* TR-01 [現状] 次の区間の予約解除を抑えるのは、同じ進路の予約だけである。ほかの進路の予約は見ない。
\* TR-02 [現状] メイン予約が、同じ進路の「進路鎖錠」の区間は、次の区間の予約解除を抑える。
\* TR-03 [現状] サブ予約が、同じ進路の「着点(過走防護中)」の区間は、次の区間の予約解除を抑える。
\*              「着点(過走防護解除)」になれば抑えない。
TrackReleased(r, s) ==
    ~ \/ r.main = "RouteLock" /\ r.mOwner = s
      \/ r.sub = "DestinationActive" /\ r.sOwner = s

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
    IN  (r.main = "RouteLock" /\ Passed(r.mOwner)) \/ (r.sub # "NoBook" /\ Passed(r.sOwner))
OverrunStarts(t, st) ==
    LET s == st.t[t].sOwner IN
    /\ st.t[t].was
    /\ \E i \in DOMAIN Sg[s].overrun : LET x == Sg[s].overrun[i] IN
        s \in st.t[x].over /\ st.t[x].short /\ ~st.t[x].was /\ ~PassedFrom(x, t, s, st)
ProcessSub(t, st) ==
    LET r0 == st.t[t]
        active == r0.sub = "DestinationActive"
        r1 == IF active /\ OverrunStarts(t, st) THEN [r0 EXCEPT !.overran = TRUE] ELSE r0
        left == r1.timer - Delta
        r == IF ~(active /\ (r1.short \/ r1.overran)) THEN r1
             ELSE IF left < 0 THEN [r1 EXCEPT !.sub = "DestinationExpired", !.timer = -1, !.overran = FALSE]
             ELSE [r1 EXCEPT !.timer = left]
    IN  IF r.sub # "NoBook" /\ ~r.short /\ ~r.overran /\ PrevReleased(r.sPrev, r.sOwner, st) THEN ClearSub(r) ELSE r

IsOpening(s) == Sg[s].kind = "opening"
\* TR-18 [現状] 過走余裕の予約は、持ち主ごとに、自身に在線がなく、持ち主の進路の着点が予約解除を抑えていなければ消える。
\*              先の進路が同じ区間を予約しても消えない。開通てこの予約は、在線がなくなっても消えない。
ProcessOver(r, st) ==
    [r EXCEPT !.over = {s \in @ : IsOpening(s) \/ r.short \/ ~PrevReleased(Sg[s].dest, s, st)}]

\* TR-16 [現状] 一つの区間では、メイン予約、着点予約、過走余裕の予約の順に処理する。
ProcessTrack(t, st) ==
    LET a == [st EXCEPT !.t[t] = ProcessMain(@, st)]
        b == [a EXCEPT !.t[t] = ProcessSub(t, a)]
    IN  [b EXCEPT !.t[t] = ProcessOver(@, b)]

-----------------------------------------------------------------------------
(* SW: 転てつ器 *)

\* SW-01 [現状] てっ査鎖錠。関連区間に在線があれば、WLR は落下し、転換できない。
\* SW-02 [現状] 関連区間にメイン予約があれば、WLR は落下し、転換できない。
\* SW-03 [現状] 仮予約を転換不可に数えるのは、現場扱いの転てつ器と仮想方向分岐器だけである。
\* SW-04 [現状] 着点予約がある区間は、メイン予約がなくても、転換できない。停車したとみなせたあとも含む。要求の S-06 に合わせた。
\*              進路の過走余裕の予約だけの区間も、転換できない。開通てこの予約は、転換を妨げない [疑義 Q-06]。
Movable(w, st) ==
    \A t \in Sw[w].related :
        /\ ~st.t[t].short
        /\ st.t[t].sub \notin {"DestinationActive", "DestinationExpired"}
        /\ \A s \in st.t[t].over : IsOpening(s)
        /\ st.t[t].main \in (IF Sw[w].site THEN {"NoBook"} ELSE {"NoBook", "Temporary"})

\* SW-05 [現状] 転換指令 W は、WLR が扛上しているときだけ書き換える。落下しているときは何もしない。
Move(w, target, st) ==
    IF Movable(w, st) THEN [st EXCEPT !.w[w].W = target] ELSE st

\* SW-06 [現状] 開通方向は、通常の転てつ器では K、仮想方向分岐器では転換指令 W で見る。
Real(w, st) == IF Sw[w].virtual THEN st.w[w].W ELSE st.w[w].K

\* SW-07 [現状] 信号は、使う転てつ器がすべて鎖錠されてから(WLR の落下)、許可を出す。仮想方向分岐器の WLR は、いつも落下とみなす。
Unlocked(w, st) == ~Sw[w].virtual /\ Movable(w, st)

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
    /\ r.sub = "NoBook"
    /\ OverSameDir(s, r)

\* BK-12 [現状] 進路鎖錠区間が、ほかのてこの発点予約になっている間は、仮予約も本予約もしない。
\*              本予約は既存のメイン予約を上書きするので、その発点予約が消えてしまうためである。要求の S-04 に合わせた。
\*              本番の信号設定には、進路の途中に同方向の発点がある組が8つある。
StartOfOther(s, t, st) == st.t[t].main = "Start" /\ st.t[t].mOwner # s

\* BK-02 [現状] 発点は、メインが「なし」、自分の仮予約、自分の発点予約のどれかで、
\*              サブが BK-03 を満たせば、予約できる。
\* BK-03 [現状] 発点に使えるサブ予約は、「なし」、「過走防護解除」(方向を問わない)、
\*              同方向の「過走防護中」である。過走余裕の予約は、すべて同方向でなければならない。
StartSubOk(s, r) ==
    /\ OverSameDir(s, r)
    /\ \/ r.sub \in {"NoBook", "DestinationExpired"}
       \/ r.sub = "DestinationActive" /\ r.sDir = Dir(s)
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
       /\ r.sub = "NoBook" \/ (r.sDir = Dir(s) /\ ~r.short)
       /\ OverSameDir(s, r)
\* BK-21 [現状] 過走余裕のためだけの転てつ器(SW-08)が所定の向きでなければ、過走余裕の区間は予約できない。
OverrunReady(s, st) == /\ OverrunSwitchesSet(s, st)
                       /\ All(Sg[s].overrun, LAMBDA t : ReadyOver(s, t, st))

\* BK-05 [現状] 仮予約は、発点、進路鎖錠区間、着点、過走防護区間がすべて予約できるときだけ、まとめて書く。
\* BK-06 [現状] フォールバックが有効なら、過走防護区間が一つでも予約できないとき、
\*              過走防護区間を除いて仮予約する。
BookTemporary(s, st) ==
    LET c == Sg[s]
        routeOk == /\ ReadyStart(s, c.start, st)
                   /\ All(c.route, LAMBDA t : Ready(s, t, st) /\ ~StartOfOther(s, t, st))
                   /\ Ready(s, c.dest, st)
        overOk == OverrunReady(s, st)
        path == <<c.start>> \o c.route \o <<c.dest>>
    IN  IF ~routeOk \/ (~overOk /\ ~c.fallback) THEN st
        ELSE TemporaryAll(s, path \o (IF overOk THEN c.overrun ELSE <<>>), st)

\* BK-07 [現状] 本予約に進めるのは、過走余裕を除く各区間が、自分の仮予約か、同方向の発点予約を持つときである。
Booked(s, t, st) ==
    LET r == st.t[t] IN
    \/ r.main = "Temporary" /\ r.mOwner = s
    \/ r.main = "Start" /\ r.mDir = Dir(s)

\* BK-08 [現状] 発点は、自分の仮予約か発点予約、または BK-03 の「なし」以外のサブ予約があれば、本予約に進める。
BookedStart(s, t, st) ==
    LET r == st.t[t] IN
    \/ r.main \in {"Temporary", "Start"} /\ r.mOwner = s
    \/ r.sub # "NoBook" /\ StartSubOk(s, r)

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

\* BK-13 [現状] 着点予約はサブに書く。自分の仮予約は消し、同方向の発点予約は残す。開通てこの予約は消し、進路の過走余裕の予約は残す。
\* BK-14 [現状] 着点予約を書くたびに、過走防護のタイマーは初期値に戻る。要求の S-09 と同じである。
CommitDest(s, t, prev, st) ==
    LET r == st.t[t]
        m == IF r.main = "Temporary" /\ r.mOwner = s THEN ClearMain(r) ELSE r
    IN  [st EXCEPT !.t[t] = [m EXCEPT !.sub = "DestinationActive", !.sOwner = s, !.sDir = Dir(s),
                                      !.sPrev = prev, !.timer = Sg[s].overrunTime, !.overran = FALSE,
                                      !.over = {o \in @ : ~IsOpening(o)}]]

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
\*              発点だけは、BK-03 の「なし」以外のサブ予約でもよく、その所有てこを問わない。
RouteLocked(s, st) ==
    LET c == Sg[s]
        r == st.t[c.start]
        d == st.t[c.dest]
    IN  /\ \/ r.main = "Start" /\ r.mOwner = s
           \/ r.sub # "NoBook" /\ StartSubOk(s, r)
        /\ All(c.route, LAMBDA t : st.t[t].main = "RouteLock" /\ st.t[t].mOwner = s)
        /\ d.sub \in {"DestinationActive", "DestinationExpired"} /\ d.sOwner = s

OverrunProtected(s, st) ==
    /\ All(Sg[s].overrun, LAMBDA t : Protected(s, t, st))
    /\ \A i \in DOMAIN Sg[s].switches :
          LET x == Sg[s].switches[i] IN
          OverrunOnly(s, x.sw) => Real(x.sw, st) = x.target /\ ~Unlocked(x.sw, st)

-----------------------------------------------------------------------------
(* SG: 信号てこ *)

\* SG-01 [現状] てこを操作すると、総括制御先のてこにも同じ入力を、多段に伝える。
\*              伝わるのは、信号てこと運転方向てこである。
RECURSIVE SetInput(_, _, _), SetInputs(_, _, _)
SetInput(s, v, st) ==
    CASE Sg[s].kind = "signal" ->
            SetInputs(SelectSeq(Sg[s].controls, LAMBDA x : x # s), v, [st EXCEPT !.g[s].input = v])
      [] Sg[s].kind = "direction" -> [st EXCEPT !.g[s].input = v]
      [] OTHER -> st
SetInputs(cs, v, st) ==
    IF cs = <<>> THEN st ELSE SetInputs(Tail(cs), v, SetInput(Head(cs), v, st))

\* SG-02 [現状] 列車の進入は、進路鎖錠区間が2つ以上なら最初の2つがともに在線、1つならその区間の在線、
\*              なければ信号制御区間(signal_track)の最初の区間の在線で判定する。
\* SG-03 [疑義] 進路鎖錠区間も信号制御区間もなければ、いつも進入したとみなす。
Entered(s, st) ==
    LET rt == Sg[s].route
        sg == Sg[s].signalTrack
    IN  CASE Len(rt) >= 2 -> st.t[rt[1]].short /\ st.t[rt[2]].short
          [] Len(rt) = 1 -> st.t[rt[1]].short
          [] Len(sg) >= 1 -> st.t[sg[1]].short
          [] OTHER -> TRUE

\* SG-04 [現状] てこが反位で、使う現場扱いの転てつ器がすべて所定の向きに開通していれば、
\*              使う転てつ器すべてに転換を要求する。
SiteOk(s, st) == \A i \in DOMAIN Sg[s].switches :
    LET x == Sg[s].switches[i] IN Sw[x.sw].site /\ ~OverrunOnly(s, x.sw) => st.w[x.sw].K = x.target
RECURSIVE MoveAll(_, _)
MoveAll(xs, st) == IF xs = <<>> THEN st
                   ELSE MoveAll(Tail(xs), Move(Head(xs).sw, Head(xs).target, st))

ProcessSignal(s, st0) ==
    LET c == Sg[s]
        \* SG-05 [現状] 前の周期に接近解錠軌道保持リレーが扛上していたら、てこを定位に戻す(自動復位)。
        st1 == IF st0.g[s].TSSlR THEN SetInput(s, FALSE, st0) ELSE st0
        old == st1.g[s]
        st2 == IF old.input /\ SiteOk(s, st1) THEN MoveAll(c.switches, st1) ELSE st1
        \* SG-06 [現状] てこが反位で、使う転てつ器がすべて所定の向きに開通していれば(ZR)、仮予約を試みる。
        ZR == old.input /\ PathSwitchesSet(s, st2)
        st3 == IF ZR THEN BookTemporary(s, st2) ELSE st2
        entered == Entered(s, st3)
        \* SG-07 [現状] 接近解錠軌道保持リレー(TSSlR)は、前の HyR と ASR がともに落下し、列車が進入していれば扛上する。
        TSSlR == ~old.HyR /\ ~old.ASR /\ entered
        timerEnd == old.MSlR /\ old.tick >= c.lockTime
        noApproach == All(c.approach, LAMBDA t : ~st3.t[t].short)
        \* SG-08 [現状] ASR は、扛上していれば、ZR が扛上し、かつ予約がそろったときに落下する。要求の Q-11 の仮の答えに合わせた。
        \*              落下していれば、前の HyR と今の ZR がともに落下し、次のどれかなら扛上する。
        \*              接近なし、進入済み、接近鎖錠の時素が満了。
        \* SG-09 [疑義] 接近鎖錠の区間を設定しなければ、いつも「接近なし」になる。保留鎖錠にはならない。
        ASR == IF old.ASR THEN ~(ZR /\ ReadyToCommit(s, st3))
               ELSE ~old.HyR /\ ~ZR /\ (noApproach \/ TSSlR \/ timerEnd)
        \* SG-10 [現状] MSlR(接近鎖錠の時素)は、HyR、ZR、ASR がどれも落下し、未進入の間、扛上する。
        \*              進入すれば SG-07 と SG-08 で ASR が扛上するので、「未進入」の条件は外しても動きが変わらない。
        \* SG-11 [疑義] 実装には「時素が動作中でない、またはすでに扛上」という条件もあるが、いつも真で働かない。
        MSlR == ~old.HyR /\ ~ZR /\ ~ASR /\ ~entered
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
        st5 == IF HyR /\ up.t[c.dest].sOwner = s /\ up.t[c.dest].sub \in {"DestinationActive", "DestinationExpired"}
               THEN [up EXCEPT !.t[c.dest] = [@ EXCEPT !.sub = "DestinationActive", !.timer = c.overrunTime, !.overran = FALSE]]
               ELSE up
    IN  [st5 EXCEPT !.g[s] = [@ EXCEPT !.ASR = ASR, !.MSlR = MSlR, !.tick = tick,
                                      !.TSSlR = TSSlR, !.HR = HR, !.HyR = HyR]]

-----------------------------------------------------------------------------
(* DR: 運転方向てこ *)

\* DR-01 [現状] 反位(出し側)では、相手端の仮想方向分岐器が自分の方向を向いていれば、自端も自分の方向に転換する。
\* DR-02 [現状] 定位(受け側)では、相手端を確かめずに、自端を逆の方向に転換する。
\* DR-03 [現状] どちらの転換にも、転てつ器の転換可否(SW-01〜SW-04)が効く。
ProcessDirection(s, st) ==
    LET c == Sg[s] IN
    IF ~st.g[s].input THEN Move(c.mySw, -c.myDir, st)
    ELSE IF Real(c.otherSw, st) = c.myDir THEN Move(c.mySw, c.myDir, st) ELSE st

-----------------------------------------------------------------------------
(* OP: 開通てこ。今の実装は誤りとされている (Q-06) *)

\* OP-01 [疑義 Q-06] 対象区間に着点予約がなく、過走余裕の予約がすべて同方向なら、過走余裕の予約を書く。
\*                   メイン予約と在線は確かめない。自然には解けない (TR-18)。
RECURSIVE ProcessOpening(_, _, _)
ProcessOpening(s, ts, st) ==
    IF ts = <<>> THEN st
    ELSE LET r == st.t[Head(ts)]
         IN ProcessOpening(s, Tail(ts),
              IF r.sub = "NoBook" /\ OverSameDir(s, r)
              THEN [st EXCEPT !.t[Head(ts)].over = @ \cup {s}]
              ELSE st)

-----------------------------------------------------------------------------
(* AU: 自動信号 *)

\* AU-01 [現状] 自動信号の HR は、信号制御区間に在線がなく、転てつ器がすべて所定の向きに開通していれば扛上する。予約はしない。
ProcessAuto(s, st) ==
    [st EXCEPT !.g[s].HR = /\ All(Sg[s].signalTrack, LAMBDA t : ~st.t[t].short)
                           /\ SwitchesSet(s, st)]

ProcessLever(s, st) ==
    CASE Sg[s].kind = "signal"    -> ProcessSignal(s, st)
      [] Sg[s].kind = "direction" -> ProcessDirection(s, st)
      [] Sg[s].kind = "opening"   -> ProcessOpening(s, Sg[s].overrun, st)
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
\* CY-03 [疑義] 仮想方向分岐器は W を保持する。K を W と同じにするのは、呼び出し側が before_process() を
\*              呼んだときだけである。テスト用ハーネスは呼ぶが、本番のアドオンは呼ばないので、K は未確定のまま残る。
\*              K は SG-04 だけが見る。
Before(in, st) ==
    [st EXCEPT
        !.t = [t \in Tracks |-> [st.t[t] EXCEPT !.short = in.short[t], !.was = st.t[t].short]],
        !.w = [w \in Switches |->
                 IF Sw[w].virtual THEN [K |-> IF SyncVirtual THEN st.w[w].W ELSE st.w[w].K, W |-> st.w[w].W]
                                  ELSE [K |-> in.K[w], W |-> 0]]]

\* CY-04 [現状] 同じ種類のものを処理する順は決まっていない。どの順もありうる。
RECURSIVE TracksDone(_, _), LeversDone(_, _)
TracksDone(todo, st) == IF todo = {} THEN {st}
    ELSE UNION {TracksDone(todo \ {x}, ProcessTrack(x, st)) : x \in todo}
LeversDone(todo, st) == IF todo = {} THEN {st}
    ELSE UNION {LeversDone(todo \ {x}, ProcessLever(x, st)) : x \in todo}

\* CY-05 [現状] 外からの転換要求、軌道回路、てこの順に処理する。前の処理の結果は、すぐ後の処理から見える。
Allowed(st, in) ==
    UNION {LeversDone(Signals, c) :
        c \in UNION {TracksDone(Tracks, ApplyMoves(in.moves, b)) :
            b \in {Before(in, ApplyLevers(in.levers, st))}}}

\* CY-06 [現状] 初めは、信号てこの ASR だけが扛上し、ほかのリレーは落下している。予約と転換指令はなく、開通方向は不明である。
InitTrack == [short |-> FALSE, main |-> "NoBook", mOwner |-> None, mDir |-> 0, mPrev |-> None,
              sub |-> "NoBook", sOwner |-> None, sDir |-> 0, sPrev |-> None, timer |-> -1,
              over |-> {}, was |-> FALSE, overran |-> FALSE]
InitState ==
    [t |-> [t \in Tracks |-> InitTrack],
     g |-> [s \in Signals |-> [input |-> FALSE, ASR |-> Sg[s].kind = "signal", MSlR |-> FALSE,
                               tick |-> 0, TSSlR |-> FALSE, HR |-> FALSE, HyR |-> FALSE]],
     w |-> [w \in Switches |-> [K |-> 0, W |-> 0]]]
=============================================================================
