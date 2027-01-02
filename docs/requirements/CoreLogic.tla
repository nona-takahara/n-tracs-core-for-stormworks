----------------------------- MODULE CoreLogic -----------------------------
(***************************************************************************)
(* CoreRequirements.tla の条件どうしが矛盾しないことを確かめる、抽象モデル。     *)
(*                                                                         *)
(* 条件を満たす作り方の一例で、要求ではない。Lua の写しでもない。                *)
(* 在線は、列車等の動きに限らず自由に変わる。そのため、条件だけで                   *)
(* 列車等の動きの全体を守れることまでは、示していない。                          *)
(*                                                                         *)
(* 実行 (このディレクトリで。tla2tools.jar の場所は読み替える):                 *)
(*   java -cp tla2tools.jar tlc2.TLC -deadlock -config CoreLogicSafety.cfg CoreLogicCheck  *)
(*   (同じ形で CoreLogicFallback.cfg、CoreLogicCallOn.cfg、                 *)
(*    CoreLogicCallOnBack.cfg、CoreLogicCallOnBoth.cfg、                *)
(*    CoreLogicCaution.cfg、CoreLogicOpening.cfg、                       *)
(*    CoreLogicOpeningFollow.cfg、CoreLogicOpeningRival.cfg、               *)
(*    CoreLogicOpeningPair.cfg、CoreLogicOutside.cfg、                    *)
(*    CoreLogicSite.cfg (現場扱いの転てつ器) も実行する)                      *)
(*   java -cp tla2tools.jar tlc2.TLC -deadlock -lncheck final -config CoreLogicLive.cfg CoreLogicCheck  *)
(*   (同じ形で CoreLogicCautionLive.cfg、CoreLogicOpeningLive.cfg、          *)
(*    CoreLogicCallOnLive.cfg、CoreLogicCautionAlone.cfg、               *)
(*    CoreLogicOutsideLive.cfg も実行する)                                 *)
(***************************************************************************)
EXTENDS CoreRequirements

\* 進路を求めているか
Wants(r) == LeverRelay(r)' /\ (SwitchesSet(r)' \/ (Fallback[r] /\ SwitchesSetCaution(r)'))

\* 1. 接近鎖錠を解く。解けるようになったら、すぐに解く。
KeepApproach(r) == approach[r] /\ (Wants(r) \/ ~Settled(r))

\* 2. 予約を解く。列車等のいる区間と、それより先の区間は残す。
DwellNow(r) == IF occ'[Dest(r)] \/ Overran(r) THEN dwell[r] + Delta ELSE dwell[r]
AheadOfTrain(r) == {Path[r][i] : i \in {k \in DOMAIN Path[r] :
    \E j \in 1..k : Path[r][j] \in hold[r] /\ occ'[Path[r][j]]}}
KeepHold(r) ==
    IF KeepApproach(r) THEN hold[r]
    ELSE LET path == AheadOfTrain(r) \cup (IF OverrunPending(r) THEN {Dest(r)} ELSE {})
         IN  hold[r] \cap (path \cup {t \in Overrun[r] :
                 occ'[t] \/ (Dest(r) \in path /\ DwellNow(r) <= OverrunTime[r])})

\* 3. 予約する。h は途中の予約、can は予約を始めてよい進路の集合。どの順に処理してもよい。
\* 解ける予約が残っていれば、先に解き、次の周期に始める。
CanStart(r) == ~approach[r] /\ Wants(r) /\ hold[r] \subseteq KeepHold(r) \cup Body(r)
               /\ \A t \in Closing[r] : ~occ'[t]

\* 開通てこの予約を、この周期も残すか。
KeepOpen(k) == openHold[k] /\ (openLever'[k] \/ \E r \in OpenUsers(k) : lever'[r])

CanLock(r, ts, h) ==
  /\ \A k \in Openings : KeepOpen(k) => \A t \in ts \cap OpenZone[k] : OpenShare(k, r, t)
  /\ \A t \in ts : \A o \in Routes \ {r} :
    t \in h[o] =>
        /\ ShareWhen(r, o, t, FALSE, DwellNow(o) > OverrunTime[o], TRUE, KeepApproach(o) \/ h[o] \ KeepHold(o) # {})
        /\ Use(o, t) = "to" /\ t = Dest(r) => occ'[t]

\* 警戒信号から、警戒信号を除く進行を指示する信号へ昇格できるか。過走余裕区間を予約に足す。
CanUpgrade(r) == /\ KeepApproach(r) /\ lever'[r] /\ SwitchesSet(r)' /\ ControlClear(r)'
                 /\ ~(Overrun[r] \subseteq hold[r])

\* 今の周期に予約する区間。空なら、予約しない。
ToLock(r, h) ==
    IF ~CanStart(r) THEN  \* 警戒信号からの昇格
        IF CanLock(r, Overrun[r], h) THEN h[r] \cup Overrun[r] ELSE h[r]
    ELSE
    IF SwitchesSet(r)' /\ CanLock(r, Body(r) \cup Overrun[r], h) THEN Body(r) \cup Overrun[r]
    ELSE IF Fallback[r] /\ CanLock(r, Body(r), h) THEN Body(r) \cup h[r]
    ELSE h[r]

RECURSIVE LockAll(_, _)
LockAll(can, h) ==
    IF can = {} THEN {h}
    ELSE UNION {LockAll(can \ {r}, [h EXCEPT ![r] = ToLock(r, h)]) : r \in can}

\* 開通てこの予約は、進路の予約のあとに決める。別の進路が区間を予約したら、いったん解く。
CanOpen(k, held) ==
    /\ ~openHold[k] /\ openLever'[k] /\ OpenSet(k)'
    /\ \A r \in Routes : \A t \in hold'[r] \cap OpenZone[k] : OpenShare(k, r, t)
    /\ \A j \in held \ {k} : OpenZone[j] \cap OpenZone[k] # {} =>
        /\ OpenDir[j] = OpenDir[k]
        /\ \A w \in Switches : OpenSame(OpenNeeds[j][w], OpenNeeds[k][w])
RECURSIVE OpenAll(_, _)
OpenAll(can, held) ==
    IF can = {} THEN {held}
    ELSE UNION {OpenAll(can \ {k}, IF CanOpen(k, held) THEN held \cup {k} ELSE held) : k \in can}

\* 4. 信号と転換指令を決める。
GoNext(r) ==
    IF /\ Wants(r) /\ approach'[r] /\ PathSet(r) \subseteq hold'[r]
       /\ ControlClear(r)'
       \* 停車を判定する時間は 0 に戻るので、停車を当てにして着点を発点に使っている進路があれば待つ。
       /\ \A o \in Routes \ {r} : Dest(r) \in hold'[o] /\ Use(o, Dest(r)) = "from" => AlwaysShare(r, o, Dest(r))
    THEN IF Overrun[r] \subseteq hold'[r] /\ SwitchesSet(r)' THEN "clear"
         ELSE IF Fallback[r] THEN "caution" ELSE "stop"
    ELSE "stop"

Targets(w) ==
    IF \/ \E t \in Related[w] : occ'[t]
       \/ Locked(w)'
    THEN {"none"}
    ELSE LET asked == ({Needs[r][w] : r \in {x \in Routes : lever'[x]}} \cup
                          {OpenNeeds[k][w] : k \in {x \in Openings : openLever'[x]}}) \ {"any"}
         IN  IF asked = {} THEN {"none"} ELSE asked

Cycle ==
    /\ \E can \in {{r \in Routes : CanStart(r) \/ CanUpgrade(r)}} :
        /\ hold' \in LockAll(can, [r \in Routes |-> KeepHold(r)])
        /\ approach' = [r \in Routes |-> KeepApproach(r) \/ (r \in can /\ hold'[r] \ hold[r] # {})]
    /\ \E held \in OpenAll(Openings, {k \in Openings : KeepOpen(k) /\ ~OpenTaken(k)}) :
        openHold' = [k \in Openings |-> k \in held]
    /\ go' = [r \in Routes |-> GoNext(r)]
    /\ autoGo' = [a \in AutoSignals |-> SwitchesSet(a)' /\ \A t \in Control[a] : ~occ'[t]]
    /\ Monitors
    /\ cmd' \in {f \in [Switches -> {"N", "R", "none"}] : \A w \in Switches : f[w] \in Targets(w)}

\* 入力。E-04 のほかは、毎周期、自由に変わる。
\* OneByOne が真なら、在線とてこは、1周期に合わせて一つだけ変わる。配線が大きいときに使う。
CONSTANT OneByOne
Inputs ==
    /\ IF OneByOne
       THEN \/ UNCHANGED <<occ, lever, openLever>>
            \/ \E t \in Tracks : occ' = [occ EXCEPT ![t] = ~@] /\ UNCHANGED <<lever, openLever>>
            \/ \E r \in Routes : lever' = [lever EXCEPT ![r] = ~@] /\ UNCHANGED <<occ, openLever>>
            \/ \E k \in Openings : openLever' = [openLever EXCEPT ![k] = ~@] /\ UNCHANGED <<occ, lever>>
       ELSE /\ occ' \in [Tracks -> BOOLEAN] /\ lever' \in [Routes -> BOOLEAN]
            /\ openLever' \in [Openings -> BOOLEAN]
    /\ pos' \in [Switches -> {"N", "R", "none"}]
    /\ E04

Next == Inputs /\ Cycle
Spec == Init /\ [][Next]_vars
=============================================================================
