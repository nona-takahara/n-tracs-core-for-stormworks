---------------------------- MODULE CoreModel ----------------------------
(***************************************************************************)
(* N-TRACS Core の規則の一覧。今の Lua 実装の動きを、そのまま写したもの。      *)
(*                                                                         *)
(* ここにあるのは「今そう動いている」ことで、「そうあるべき」ことではない。       *)
(* あるべきことの正本は CoreRequirements.tla である。                         *)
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
(*                     sub, sOwner, sDir, sPrev, timer]                      *)
(*       main はメイン予約、sub はサブ予約、Owner は所有てこ、Dir は方向、         *)
(*       Prev は前要素 (この要素が解けたら自分も解ける相手)                       *)
(*   st.g[てこ] = [input, ASR, MSlR, tick, TSSlR, HR, HyR]                    *)
(*   st.w[転てつ器] = [K, W]    1=定位 -1=反位 0=未確定・要求なし               *)

-----------------------------------------------------------------------------
(* 軌道回路の予約を書き換える部品 *)

ClearMain(r) == [r EXCEPT !.main = "NoBook", !.mOwner = None, !.mDir = 0, !.mPrev = None]
ClearSub(r)  == [r EXCEPT !.sub = "NoBook", !.sOwner = None, !.sDir = 0, !.sPrev = None, !.timer = -1]

Dir(s) == Sg[s].dir

-----------------------------------------------------------------------------
(* TR: 軌道回路。前要素と解錠 *)

\* TR-01 [現状] サブ予約が「着点(過走防護解除)」の区間は、解けたものとして次へ伝える。
\* TR-02 [現状] サブ予約が「着点(過走防護中)」か「過走防護」の区間は、解けていないものとして伝える。
\* TR-03 [現状] サブ予約がない区間は、メイン予約が「なし」か「仮予約」なら、解けたものとして伝える。
TrackReleased(r) ==
    CASE r.sub = "DestinationExpired" -> TRUE
      [] r.sub \in {"DestinationActive", "RouteOver"} -> FALSE
      [] OTHER -> r.main \in {"NoBook", "Temporary"}

\* TR-04 [現状] 前要素が信号てこなら、ASR の扛上を「解けた」とみなす。
\* TR-05 [現状] 前要素が開通てこなら、いつまでも解けない。
\* TR-06 [現状] 前要素が見つからなければ、いつまでも解けない。
PrevReleased(item, st) ==
    CASE item \in Tracks -> TrackReleased(st.t[item])
      [] item \in Signals /\ Sg[item].kind = "signal" -> st.g[item].ASR
      [] OTHER -> FALSE

(* TR: 軌道回路。周期ごとの解放 *)

\* TR-10 [現状] 進路鎖錠は、非在線で、前要素が解けていれば消える。
\* TR-11 [現状] 発点予約は、前要素(自てこの ASR)が解けていれば消える。在線は問わない。
\* TR-12 [現状] 仮予約は、所有てこの入力が定位なら消える。
ProcessMain(r, st) ==
    IF \/ r.main = "RouteLock" /\ ~r.short /\ PrevReleased(r.mPrev, st)
       \/ r.main = "Start" /\ PrevReleased(r.mPrev, st)
       \/ r.main = "Temporary" /\ ~st.g[r.mOwner].input
    THEN ClearMain(r) ELSE r

\* TR-13 [現状] 過走防護のタイマーは、着点に在線している周期だけ減る。
\* TR-14 [現状] タイマーが0を下回ると、着点予約は「過走防護中」から「過走防護解除」になる。0ちょうどでは変わらない。
\* TR-15 [現状] 着点予約と過走防護予約は、非在線で、前要素が解けていれば消える。タイマーの満了は待たない。
ProcessSub(r, st) ==
    LET left == r.timer - Delta IN
    CASE r.sub = "DestinationActive" /\ r.short ->
            IF left < 0 THEN [r EXCEPT !.sub = "DestinationExpired", !.timer = -1]
                        ELSE [r EXCEPT !.timer = left]
      [] r.sub # "NoBook" /\ ~r.short /\ PrevReleased(r.sPrev, st) -> ClearSub(r)
      [] OTHER -> r

\* TR-16 [現状] 一つの区間では、メイン予約、サブ予約の順に処理する。
ProcessTrack(t, st) ==
    LET a == [st EXCEPT !.t[t] = ProcessMain(@, st)]
    IN  [a EXCEPT !.t[t] = ProcessSub(@, a)]

-----------------------------------------------------------------------------
(* SW: 転てつ器 *)

\* SW-01 [現状] 関連区間に在線があれば、転換できない。
\* SW-02 [現状] 関連区間にメイン予約があれば、転換できない。
\* SW-03 [現状] 仮予約を転換不可に数えるのは、現場扱いの転てつ器と仮想方向分岐器だけである。
\* SW-04 [疑義 Q-01] サブ予約だけの区間は、転換を妨げない。
Movable(w, st) ==
    \A t \in Sw[w].related :
        /\ ~st.t[t].short
        /\ st.t[t].main \in (IF Sw[w].site THEN {"NoBook"} ELSE {"NoBook", "Temporary"})

\* SW-05 [現状] 転換できるときだけ、要求位置 W を書き換える。できないときは何もしない。
Move(w, target, st) ==
    IF Movable(w, st) THEN [st EXCEPT !.w[w].W = target] ELSE st

\* SW-06 [現状] 開通方向は、通常の転てつ器では実位置 K、仮想方向分岐器では要求位置 W で見る。
Real(w, st) == IF Sw[w].virtual THEN st.w[w].W ELSE st.w[w].K

\* SW-07 [現状] 信号は、使う転てつ器がすべて転換不可になってから許可を出す。仮想方向分岐器は、いつも転換不可とみなす。
Unlocked(w, st) == ~Sw[w].virtual /\ Movable(w, st)

SwitchesSet(s, st) == \A i \in DOMAIN Sg[s].switches :
    Real(Sg[s].switches[i].sw, st) = Sg[s].switches[i].target

-----------------------------------------------------------------------------
(* BK: 進路の予約 *)

\* BK-01 [現状] 発点以外の区間は、メインが「なし」、自分の仮予約、同方向の発点予約のどれかで、
\*              サブが「なし」か同方向の過走防護予約なら、予約できる。
Ready(s, t, st) ==
    LET r == st.t[t] IN
    /\ \/ r.main = "NoBook"
       \/ r.main = "Temporary" /\ r.mOwner = s
       \/ r.main = "Start" /\ r.mDir = Dir(s)
    /\ \/ r.sub = "NoBook"
       \/ r.sub = "RouteOver" /\ r.sDir = Dir(s)

\* BK-02 [現状] 発点は、メインが「なし」、自分の仮予約、自分の発点予約のどれかで、
\*              サブが BK-03 を満たせば、予約できる。
\* BK-03 [現状] 発点に使えるサブ予約は、「なし」、「過走防護解除」(方向を問わない)、
\*              同方向の「過走防護中」である。
StartSubOk(s, r) ==
    \/ r.sub \in {"NoBook", "DestinationExpired"}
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

\* BK-05 [現状] 仮予約は、発点、進路鎖錠区間、着点、過走防護区間がすべて予約できるときだけ、まとめて書く。
\* BK-06 [現状] フォールバックが有効なら、過走防護区間が一つでも予約できないとき、
\*              過走防護区間を除いて仮予約する。
BookTemporary(s, st) ==
    LET c == Sg[s]
        routeOk == /\ ReadyStart(s, c.start, st)
                   /\ All(c.route, LAMBDA t : Ready(s, t, st))
                   /\ Ready(s, c.dest, st)
        overOk == All(c.overrun, LAMBDA t : Ready(s, t, st))
        path == <<c.start>> \o c.route \o <<c.dest>>
    IN  IF ~routeOk \/ (~overOk /\ ~c.fallback) THEN st
        ELSE TemporaryAll(s, path \o (IF overOk THEN c.overrun ELSE <<>>), st)

\* BK-07 [現状] 本予約に進めるのは、各区間が、自分の仮予約、同方向の発点予約、同方向の過走防護予約の
\*              どれかを持つときである。
Booked(s, t, st) ==
    LET r == st.t[t] IN
    \/ r.main = "Temporary" /\ r.mOwner = s
    \/ r.main = "Start" /\ r.mDir = Dir(s)
    \/ r.sub = "RouteOver" /\ r.sDir = Dir(s)

\* BK-08 [現状] 発点は、自分の仮予約か発点予約、または BK-03 の「なし」以外のサブ予約があれば、本予約に進める。
BookedStart(s, t, st) ==
    LET r == st.t[t] IN
    \/ r.main \in {"Temporary", "Start"} /\ r.mOwner = s
    \/ r.sub # "NoBook" /\ StartSubOk(s, r)

\* BK-09 [現状] フォールバックが有効なら、過走防護区間が仮予約できていなくても、本予約に進む。
ReadyToCommit(s, st) ==
    LET c == Sg[s] IN
    /\ BookedStart(s, c.start, st)
    /\ All(c.route, LAMBDA t : Booked(s, t, st))
    /\ Booked(s, c.dest, st)
    /\ c.fallback \/ All(c.overrun, LAMBDA t : Booked(s, t, st))

\* BK-10 [現状] 発点の本予約は、自分の仮予約があるときだけ書く。前要素は自てこにする。
CommitStart(s, t, st) ==
    LET r == st.t[t] IN
    IF r.main = "Temporary" /\ r.mOwner = s /\ StartSubOk(s, r)
    THEN [st EXCEPT !.t[t].main = "Start", !.t[t].mPrev = s] ELSE st

\* BK-11 [現状] 進路鎖錠の前要素は、最初の区間では自てこ、次からは一つ手前の区間にする。
\* BK-12 [疑義] 進路鎖錠は、既存のメイン予約を上書きする。同方向の別のてこの発点予約も消える。
\*              本番の信号設定には、進路の途中に同方向の発点がある組が8つある。
RECURSIVE CommitRoute(_, _, _, _)
CommitRoute(s, ts, prev, st) ==
    IF ts = <<>> THEN st
    ELSE CommitRoute(s, Tail(ts), Head(ts),
            [st EXCEPT !.t[Head(ts)] = [@ EXCEPT !.main = "RouteLock", !.mOwner = s,
                                               !.mDir = Dir(s), !.mPrev = prev]])

\* BK-13 [現状] 着点予約はサブに書く。自分の仮予約は消し、同方向の発点予約は残す。
\* BK-14 [疑義 Q-03] 着点予約を書くたびに、過走防護のタイマーは初期値に戻る。
CommitDest(s, t, prev, st) ==
    LET r == st.t[t]
        m == IF r.main = "Temporary" /\ r.mOwner = s THEN ClearMain(r) ELSE r
    IN  [st EXCEPT !.t[t] = [m EXCEPT !.sub = "DestinationActive", !.sOwner = s, !.sDir = Dir(s),
                                      !.sPrev = prev, !.timer = Sg[s].overrunTime]]

\* BK-15 [現状] 過走防護区間は、次のどれかで防護が成立する。自分の過走防護予約、
\*              同方向の進路鎖錠(所有てこを問わない)、同方向の開通てこの予約。
Protected(s, t, st) ==
    LET r == st.t[t] IN
    \/ r.sub = "RouteOver" /\ r.sOwner = s
    \/ r.main = "RouteLock" /\ r.mDir = Dir(s)
    \/ /\ r.sub = "RouteOver" /\ r.sDir = Dir(s)
       /\ r.sOwner \in Signals /\ Sg[r.sOwner].kind = "opening"

\* BK-16 [現状] 過走防護予約は、BK-07 を満たし、まだ防護が成立していない区間にだけ書く。前要素は着点にする。
\* BK-17 [疑義] 過走防護予約を書いても、自分の仮予約はメインに残る。消えるのは、てこを定位に戻したあとである。
RECURSIVE CommitOverrun(_, _, _)
CommitOverrun(s, ts, st) ==
    IF ts = <<>> THEN st
    ELSE LET t == Head(ts) IN
         CommitOverrun(s, Tail(ts),
            IF Booked(s, t, st) /\ ~Protected(s, t, st)
            THEN [st EXCEPT !.t[t] = [@ EXCEPT !.sub = "RouteOver", !.sOwner = s, !.sDir = Dir(s),
                                               !.sPrev = Sg[s].dest, !.timer = -1]]
            ELSE st)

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

OverrunProtected(s, st) == All(Sg[s].overrun, LAMBDA t : Protected(s, t, st))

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
\*              なければ signal_track の最初の区間の在線で判定する。
\* SG-03 [疑義] 進路鎖錠区間も signal_track もなければ、いつも進入したとみなす。
Entered(s, st) ==
    LET rt == Sg[s].route
        sg == Sg[s].signalTrack
    IN  CASE Len(rt) >= 2 -> st.t[rt[1]].short /\ st.t[rt[2]].short
          [] Len(rt) = 1 -> st.t[rt[1]].short
          [] Len(sg) >= 1 -> st.t[sg[1]].short
          [] OTHER -> TRUE

\* SG-04 [現状] てこが反位で、使う現場扱いの転てつ器がすべて目的の向きなら、
\*              使う転てつ器すべてに転換を要求する。
SiteOk(s, st) == \A i \in DOMAIN Sg[s].switches :
    LET x == Sg[s].switches[i] IN Sw[x.sw].site => st.w[x.sw].K = x.target
RECURSIVE MoveAll(_, _)
MoveAll(xs, st) == IF xs = <<>> THEN st
                   ELSE MoveAll(Tail(xs), Move(Head(xs).sw, Head(xs).target, st))

ProcessSignal(s, st0) ==
    LET c == Sg[s]
        \* SG-05 [現状] 前の周期に列車の進入を記憶していたら、てこを定位に戻す(自動復位)。
        st1 == IF st0.g[s].TSSlR THEN SetInput(s, FALSE, st0) ELSE st0
        old == st1.g[s]
        st2 == IF old.input /\ SiteOk(s, st1) THEN MoveAll(c.switches, st1) ELSE st1
        \* SG-06 [現状] てこが反位で、使う転てつ器がすべて目的の向きなら(ZR)、仮予約を試みる。
        ZR == old.input /\ SwitchesSet(s, st2)
        st3 == IF ZR THEN BookTemporary(s, st2) ELSE st2
        entered == Entered(s, st3)
        \* SG-07 [現状] TSSlR(進入の記憶)は、前の HR と ASR がともに落下し、列車が進入していれば扛上する。
        TSSlR == ~old.HR /\ ~old.ASR /\ entered
        timerEnd == old.MSlR /\ old.tick >= c.lockTime
        noApproach == All(c.approach, LAMBDA t : ~st3.t[t].short)
        \* SG-08 [現状] ASR は、前の HR と今の ZR がともに落下し、次のどれかなら扛上する。
        \*              接近なし、進入済み、すでに扛上、接近鎖錠の時素が満了。
        \* SG-09 [疑義 Q-07] 接近鎖錠の区間を設定しなければ、いつも「接近なし」になる。保留鎖錠にはならない。
        ASR == ~old.HR /\ ~ZR /\ (noApproach \/ TSSlR \/ old.ASR \/ timerEnd)
        \* SG-10 [現状] MSlR(接近鎖錠の時素)は、HR、ZR、ASR がどれも落下し、未進入の間、扛上する。
        \*              進入すれば SG-07 と SG-08 で ASR が扛上するので、「未進入」の条件は外しても動きが変わらない。
        \* SG-11 [疑義] 実装には「時素が動作中でない、またはすでに扛上」という条件もあるが、いつも真で働かない。
        MSlR == ~old.HR /\ ~ZR /\ ~ASR /\ ~entered
        \* SG-12 [現状] 時素は、MSlR が扛上した周期から数え、落下すると0に戻る。
        tick == IF MSlR THEN old.tick + Delta ELSE 0
        \* SG-13 [現状] ASR が落下していて、予約がそろっていれば、本予約を書く。てこの向きは問わない。
        st4 == IF ~ASR /\ ReadyToCommit(s, st3) THEN Commit(s, st3) ELSE st3
        \* SG-14 [現状] HR と HyR に共通の条件は、ZR、転てつ器がすべて転換不可、進入の記憶なし、
        \*              ASR の落下、signal_track に在線なしである。
        base == /\ ZR
                /\ \A i \in DOMAIN c.switches : ~Unlocked(c.switches[i].sw, st4)
                /\ ~TSSlR /\ ~ASR
                /\ All(c.signalTrack, LAMBDA t : ~st4.t[t].short)
        \* SG-15 [現状] HR は、共通の条件に加えて、進路の鎖錠と過走防護がともに成立すれば扛上する。
        HR == base /\ RouteLocked(s, st4) /\ OverrunProtected(s, st4)
        \* SG-16 [現状] HyR は、HR が扛上するか、フォールバックが有効で、共通の条件と進路の鎖錠が成立すれば扛上する。
        HyR == HR \/ (base /\ c.fallback /\ RouteLocked(s, st4))
    IN  [st4 EXCEPT !.g[s] = [@ EXCEPT !.ASR = ASR, !.MSlR = MSlR, !.tick = tick,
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
(* OP: 開通てこ。今の実装は誤りとされている (Q-08) *)

\* OP-01 [疑義 Q-08] 対象区間のサブ予約が「なし」か、自分の過走防護予約なら、過走防護予約を書く。
\*                   メイン予約と在線は確かめない。前要素を自分にするので、自然には解けない。
RECURSIVE ProcessOpening(_, _, _)
ProcessOpening(s, ts, st) ==
    IF ts = <<>> THEN st
    ELSE LET t == Head(ts)
             r == st.t[t]
         IN ProcessOpening(s, Tail(ts),
              IF r.sub = "NoBook" \/ (r.sub = "RouteOver" /\ r.sOwner = s)
              THEN [st EXCEPT !.t[t] = [@ EXCEPT !.sub = "RouteOver", !.sOwner = s, !.sDir = Dir(s),
                                                 !.sPrev = s, !.timer = -1]]
              ELSE st)

-----------------------------------------------------------------------------
(* AU: 自動信号 *)

\* AU-01 [現状] 自動信号の HR は、signal_track に在線がなく、転てつ器がすべて目的の向きなら扛上する。予約はしない。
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
\*   in.moves  = <<[id, target], ...>>  Core の外からの転換要求

RECURSIVE ApplyLevers(_, _), ApplyMoves(_, _)
ApplyLevers(xs, st) == IF xs = <<>> THEN st
                       ELSE ApplyLevers(Tail(xs), SetInput(Head(xs).id, Head(xs).v, st))
ApplyMoves(xs, st) == IF xs = <<>> THEN st
                      ELSE ApplyMoves(Tail(xs), Move(Head(xs).id, Head(xs).target, st))

\* CY-01 [現状] 演算の前に、在線と実位置を取り込む。
\* CY-02 [現状] 通常の転てつ器の要求位置 W は、周期ごとに「要求なし」へ戻す。
\* CY-03 [疑義] 仮想方向分岐器は W を保持する。K を W と同じにするのは、呼び出し側が before_process() を
\*              呼んだときだけである。テスト用ハーネスは呼ぶが、本番のアドオンは呼ばないので、K は未確定のまま残る。
\*              K は SG-04 だけが見る。
Before(in, st) ==
    [st EXCEPT
        !.t = [t \in Tracks |-> [st.t[t] EXCEPT !.short = in.short[t]]],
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

\* CY-06 [現状] 初めは、予約がなく、信号てこの ASR だけが扛上している。
InitTrack == [short |-> FALSE, main |-> "NoBook", mOwner |-> None, mDir |-> 0, mPrev |-> None,
              sub |-> "NoBook", sOwner |-> None, sDir |-> 0, sPrev |-> None, timer |-> -1]
InitState ==
    [t |-> [t \in Tracks |-> InitTrack],
     g |-> [s \in Signals |-> [input |-> FALSE, ASR |-> Sg[s].kind = "signal", MSlR |-> FALSE,
                               tick |-> 0, TSSlR |-> FALSE, HR |-> FALSE, HyR |-> FALSE]],
     w |-> [w \in Switches |-> [K |-> 0, W |-> 0]]]
=============================================================================
