--------------------------- MODULE ReleaseModel ---------------------------
(* モデルの見本。進路鎖錠が、手前の区間から順に解ける規則を書く。 *)
EXTENDS ReleaseRequirements

\* 手前が解けているか。M1 の手前は信号てこ、M2 の手前は M1 である。
PrevReleased(t, b, a) == IF t = "M1" THEN a ELSE b["M1"] = "NoBook"

\* 区間 t を1回処理したあとの予約。
Process(t, b, sh, a) ==
    IF b[t] = "RouteLock" /\ ~sh[t] /\ PrevReleased(t, b, a)
    THEN [b EXCEPT ![t] = "NoBook"]
    ELSE b

\* 1演算周期の結果として許す予約の集合。区間の処理順は決まっていないので、両方を許す。
Allowed(b, sh, a) ==
    { Process("M2", Process("M1", b, sh, a), sh, a),
      Process("M1", Process("M2", b, sh, a), sh, a) }

Init ==
    /\ short \in [Tracks -> BOOLEAN]
    /\ asr = FALSE
    /\ book = [t \in Tracks |-> "RouteLock"]
    /\ tick = FALSE

\* 1ステップ = 1演算周期。入力は毎周期、自由に変わる。
Next ==
    /\ short' \in [Tracks -> BOOLEAN]
    /\ asr' \in BOOLEAN
    /\ book' \in Allowed(book, short', asr')
    /\ tick' = ~tick

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)
=============================================================================
