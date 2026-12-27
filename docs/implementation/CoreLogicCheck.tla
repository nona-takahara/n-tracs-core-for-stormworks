--------------------------- MODULE CoreLogicCheck ---------------------------
(* CoreLogic.tla を動かす小さな配線。本番の配線ではない。                        *)
(*                                                                         *)
(*   A --- P --- D --- X       P に転てつ器 w がある                         *)
(*   r1: A から D へ。過走防護区間は X。w は定位                                *)
(*   r2: D から X へ。r1 と同じ方向の、後続の進路                               *)
(*   r3: D から A へ。着いた列車が折り返す、逆方向の進路。w は反位                 *)
(* UseFallback が真の配線では、X の先に Y を足し、r2 を Y から X へ向かう逆方向の    *)
(* 進路に変える。r1 の過走防護区間が塞がり、警戒を示す場合を調べるためである。        *)
(* r3 が反位を求めるのは、転換の競合を起こすためで、線路の形としては正しくない。      *)
EXTENDS CoreLogic, FiniteSets

CONSTANT UseFallback, UseStick

cTracks == {"A", "P", "D", "X"} \cup (IF UseFallback THEN {"Y"} ELSE {})
r2Start == IF UseFallback THEN "Y" ELSE "D"
cStart == [r \in Routes |-> CASE r = "r1" -> "A" [] r = "r2" -> r2Start [] OTHER -> "D"]
cPath == [r \in Routes |-> CASE r = "r1" -> <<"P", "D">> [] r = "r2" -> <<"X">> [] OTHER -> <<"P", "A">>]
cOverrun == [r \in Routes |-> IF r = "r1" THEN {"X"} ELSE {}]
cControl == [r \in Routes \cup AutoSignals |->
    CASE r = "r1" -> {"P", "D"} [] r = "r2" -> {"X"} [] r = "r3" -> {"P", "A"} [] OTHER -> {"P"}]
cApproach == [r \in Routes |-> {cStart[r]}]
cEntry == [r \in Routes |-> IF r = "r2" THEN {"X"} ELSE {"P"}]
cDir == [r \in Routes |-> IF r = "r3" \/ (r = "r2" /\ UseFallback) THEN 2 ELSE 1]
cNeeds == [r \in Routes \cup AutoSignals |-> [w \in Switches |->
    CASE r = "r2" -> "any" [] r = "r3" -> "R" [] OTHER -> "N"]]
cRelated == [w \in Switches |-> {"P"}]
cStick == [r \in Routes |-> UseStick]
cFallback == [r \in Routes |-> UseFallback]
cLockTime == [r \in Routes |-> 2]  \* 1 だと、停止の次の周期にいつも満了してしまう
cOverrunTime == [r \in Routes |-> 1]

ASSUME E05

Steps == [][StepConditions]_vars

(* 進行性の検査。式の「続けば」は、入力がある時点から変わらない場合で調べる。        *)
(* calm になったあとは在線とてこを固定し、転てつ器は指令どおりに動く。              *)
VARIABLE calm
LiveInit == Init /\ calm = FALSE
LiveInputs ==
    /\ calm' \in {calm, TRUE}
    /\ IF calm
       THEN /\ UNCHANGED <<occ, lever>>
            /\ pos' = [w \in Switches |-> IF cmd[w] = "none" THEN pos[w] ELSE cmd[w]]
       ELSE Inputs
SafeSpec == LiveInit /\ [][Next /\ UNCHANGED calm]_<<vars, calm>>
LiveNext == LiveInputs /\ Core
LiveSpec == LiveInit /\ [][LiveNext]_<<vars, calm>> /\ WF_<<vars, calm>>(LiveNext)
LiveG01 == <>[]calm => G01
LiveG02 == <>[]calm => G02
LiveG03 == <>[]calm => G03

(* 条件が、何も起こらないことで成り立っていないかを調べる式。破れることが正しい。      *)
\* 自動信号に原文 2 と 3 を当てはめた式。今の条件では破れる (Q-24)。
Auto2 == \A a \in AutoSignals, r \in Routes : autoGo[a] /\ Shown(r) => Control[a] \cap PathSet(r) = {}
Auto3 == \A a \in AutoSignals, w \in Switches :
    autoGo[a] /\ Needs[a][w] # "any" => cmd[w] \in {"none", pos[w]}

NeverClear    == \A r \in Routes : go[r] # "clear"
NeverCaution  == \A r \in Routes : go[r] # "caution"
NeverFollow   == ~(go["r1"] = "clear" /\ go["r2"] = "clear")
NeverTurnback == ~("D" \in hold["r1"] /\ "D" \in hold["r3"])
=============================================================================
