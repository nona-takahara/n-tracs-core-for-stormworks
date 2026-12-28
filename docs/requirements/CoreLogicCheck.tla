--------------------------- MODULE CoreLogicCheck ---------------------------
(* CoreLogic.tla を動かす小さな配線。本番の配線ではない。                        *)
(*                                                                         *)
(*   A --- P --- D --- X       P に転てつ器 w がある                         *)
(*   r1: A から D へ。過走余裕区間は X。w は定位                                *)
(*   r2: D から X へ。r1 と同じ方向の、後続の進路                               *)
(*   r3: D から A へ。着いた列車等が折り返す、逆方向の進路。w は反位                 *)
(* UseFallback が真の配線では、X の先に Y を足し、r2 を Y から X へ向かう逆方向の    *)
(* 進路に変える。r1 の過走余裕区間が塞がり、警戒を示す場合を調べるためである。        *)
(* r4 は、r1 と同じ所を通る誘導の進路で、信号制御区間から D を抜いてある。           *)
(* r4 を使う配線では、w を D に移す。列車等の先に転てつ器がある形も調べるためである。    *)
(* r5 は、Y から X を通って D へ、反対側から入る誘導の進路である。r5 を使う配線では、  *)
(* r1 に過走余裕区間を持たせない。X が塞がると、r5 の条件を調べられないためである。    *)
(* 転てつ器 v は X にある。r1 には定位、r2 には反位が要る。r1 の過走余裕区間だけに       *)
(* 転てつ器があるとき、警戒信号がそれを見ないことを調べるためである。               *)
(* 転てつ器 u は、どの進路の区間にもない。r1 には定位、r3 には反位が要る。進路外の転てつ器の *)
(* 鎖錠を調べるためである。u を使う配線では、X を r1 の閉路鎖錠の区間にする。          *)
(* 開通てこ k は、X を r1 と同じ向きに予約し、v を定位にする。                    *)
(* 開通てこ j は、X を逆向きに予約し、v を反位にする。k と競合する。                *)
(* 開通てこ m は、X と Y を k と同じ向きに予約し、v を定位にする。k と両立する。     *)
(* r3 が反位を求めるのは、転換の競合を起こすためで、線路の形としては正しくない。      *)
EXTENDS CoreLogic, FiniteSets

CONSTANT UseFallback, UseStick

cTracks == {"A", "P", "D", "X"} \cup (IF UseFallback \/ "r5" \in Routes THEN {"Y"} ELSE {})
r2Start == IF UseFallback THEN "Y" ELSE "D"
cStart == [r \in Routes |-> CASE r \in {"r1", "r4"} -> "A" [] r = "r2" -> r2Start [] r = "r5" -> "Y" [] OTHER -> "D"]
cPath == [r \in Routes |-> CASE r \in {"r1", "r4"} -> <<"P", "D">> [] r = "r2" -> <<"X">> [] r = "r5" -> <<"X", "D">> [] OTHER -> <<"P", "A">>]
cOverrun == [r \in Routes |-> IF r = "r1" /\ "r5" \notin Routes THEN {"X"} ELSE {}]
cControl == [r \in Routes \cup AutoSignals |->
    CASE r = "r1" -> {"P", "D"} [] r \in {"r2", "r5"} -> {"X"} [] r = "r3" -> {"P", "A"} [] r = "r4" -> {"P"} [] OTHER -> {"P"}]
cApproach == [r \in Routes |-> {cStart[r]}]
cEntry == [r \in Routes |-> IF r \in {"r2", "r5"} THEN {"X"} ELSE {"P"}]
cDir == [r \in Routes |-> IF r \in {"r3", "r5"} \/ (r = "r2" /\ UseFallback) THEN 2 ELSE 1]
cNeeds == [r \in Routes \cup AutoSignals |-> [w \in Switches |->
    CASE w = "u" -> (IF r = "r1" THEN "N" ELSE IF r = "r3" THEN "R" ELSE "any")
      [] w = "v" -> (IF r = "r1" THEN "N" ELSE IF r = "r2" THEN "R" ELSE "any")
      [] r \in {"r2", "r5"} -> "any" [] r = "r3" -> "R" [] OTHER -> "N"]]
cRelated == [w \in Switches |-> IF w = "u" THEN {} ELSE IF w = "v" THEN {"X"} ELSE IF "r4" \in Routes THEN {"D"} ELSE {"P"}]
cSeparate == [a \in Routes |-> [b \in Routes |-> {}]]
cStick == [r \in Routes |-> UseStick]
cFallback == [r \in Routes |-> UseFallback]
cClosing == [r \in Routes |-> IF r = "r1" /\ "u" \in Switches THEN {"X"} ELSE {}]
cLockTime == [r \in Routes |-> 2]  \* 1 だと、停止の次の周期にいつも満了してしまう
cOverrunTime == [r \in Routes |-> 1]
cOpenZone == [k \in Openings |-> IF k = "m" THEN {"X", "Y"} ELSE {"X"}]
cOpenDir == [k \in Openings |-> IF k = "j" THEN 2 ELSE 1]
cOpenNeeds == [k \in Openings |-> [w \in Switches |-> IF w # "v" THEN "any" ELSE IF k = "j" THEN "R" ELSE "N"]]

ASSUME E05

Steps == [][StepConditions]_vars

(* 進行性の検査。式の「続けば」は、入力がある時点から変わらない場合で調べる。        *)
(* calm になったあとは在線とてこを固定し、転てつ器は指令どおりに動く。              *)
VARIABLE calm
LiveInit == Init /\ calm = FALSE
LiveInputs ==
    /\ calm' \in {calm, TRUE}
    /\ IF calm
       THEN /\ UNCHANGED <<occ, lever, openLever>>
            /\ pos' = [w \in Switches |-> IF cmd[w] = "none" THEN pos[w] ELSE cmd[w]]
       ELSE Inputs
SafeSpec == LiveInit /\ [][Next /\ UNCHANGED calm]_<<vars, calm>>
LiveNext == LiveInputs /\ Cycle
LiveSpec == LiveInit /\ [][LiveNext]_<<vars, calm>> /\ WF_<<vars, calm>>(LiveNext)
LiveG01 == <>[]calm => G01
LiveG02 == <>[]calm => G02
LiveG03 == <>[]calm => G03
LiveG04 == <>[]calm => G04
LiveG05 == <>[]calm => G05
LiveG06 == <>[]calm => G06

(* 条件が、何も起こらないことで成り立っていないかを調べる式。破れることが正しい。      *)
(* NeverCallOnTwice だけは、いつも成り立つことが正しい。                              *)
NeverClear    == \A r \in Routes : go[r] # "clear"
NeverCaution  == \A r \in Routes : go[r] # "caution"
NeverCautionOpen == ~(go["r1"] = "caution" /\ pos["v"] # "N")
\* 先行の列車等が過走余裕区間にいて、その予約が残るまま、警戒信号を現示することがあるか。
NeverCautionBehind == ~(go["r1"] = "caution" /\ "X" \in hold["r1"] /\ occ["X"])
NeverUpgrade  == [][~(go["r1"] = "caution" /\ go'["r1"] = "clear")]_vars
NeverOpenClear == ~(openHold["k"] /\ go["r1"] = "clear")
NeverOpenKept  == ~(openHold["k"] /\ ~openLever["k"] /\ lever["r1"])
NeverOpenUpgrade == [][~(openHold["k"] /\ go["r1"] = "caution" /\ go'["r1"] = "clear")]_vars
\* k と m なら破れ、k と j ならいつも成り立つことが正しい。
NeverOpenBoth  == ~\A k \in Openings : openHold[k]
NeverOpenTaken == [][~(openHold["k"] /\ openLever'["k"] /\ ~openHold'["k"])]_vars
NeverFollow   == ~(go["r1"] = "clear" /\ go["r2"] = "clear")
NeverCallOn   == ~(go["r4"] # "stop" /\ occ["D"] /\ "D" \in hold["r1"] /\ ~Stopped("r1"))
NeverCallOnBack == ~(go["r5"] # "stop" /\ occ["D"] /\ "D" \in hold["r1"] /\ ~Stopped("r1"))
NeverCallOnTwice == ~(Shown("r4") /\ Shown("r5"))
\* 先の誘導の列車等が進入したあとに、反対側から次の誘導をすることがあるか。
NeverCallOnAgain == ~(go["r5"] # "stop" /\ "D" \in hold["r4"] /\ "P" \notin hold["r4"])
\* 同じ誘導信号を続けて使い、着点の列車等のところへ次の列車等を入れることがあるか。
NeverCallOnSame == [][~(hold["r4"] = {"D"} /\ occ'["D"] /\ go'["r4"] # "stop")]_vars
\* 閉路鎖錠の区間に在線があるまま、現示を続けることがあるか。
NeverClosedShown == ~(go["r1"] # "stop" /\ "u" \in Switches /\ occ["X"])
\* 接近鎖錠が解けたあとも、進路外の転てつ器の鎖錠が続くことがあるか。
NeverOutsideHeld == ~(~approach["r1"] /\ OutsideHeld("r1") /\ occ["D"])
\* 過走した列車等が着点を抜けたあと、着点へ戻っても、過走余裕の予約が残っていることがあるか。
NeverOverranBack == [][~(overran["r1"] /\ ~occ["D"] /\ occ'["D"] /\ ~occ'["X"] /\ {"D", "X"} \subseteq hold'["r1"])]_vars
\* 先の信号機の現示に従って通過し終えたら、時素が残っていても着点の予約が解けることがあるか。
NeverPassedFree == [][~("D" \in hold["r1"] /\ "D" \notin hold'["r1"] /\ dwell["r1"] = 1 /\ occ["D"] /\ occ'["X"])]_vars
NeverTurnback == ~("D" \in hold["r1"] /\ "D" \in hold["r3"])
=============================================================================
