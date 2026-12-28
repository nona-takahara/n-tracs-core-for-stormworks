--------------------------- MODULE CoreLuaCheck ---------------------------
(* CoreModel の規則が、Lua の実コードの写しになっているかを調べる。            *)
(* CoreLuaData は record_core.lua が作る。                                  *)
EXTENDS CoreModel, CoreLuaData

At(seq, x) == CHOOSE i \in DOMAIN seq : seq[i] = x

DecT(v) == [short |-> v[1], main |-> v[2], mOwner |-> v[3], mDir |-> v[4], mPrev |-> v[5],
            dests |-> {[s |-> v[6][i][1], active |-> v[6][i][2], prev |-> v[6][i][3], timer |-> v[6][i][4], overran |-> v[6][i][5]] :
                       i \in DOMAIN v[6]},
            over |-> {v[7][i] : i \in DOMAIN v[7]}, was |-> v[8]]
DecG(v) == [input |-> v[1], ASR |-> v[2], MSlR |-> v[3], tick |-> v[4], TSSlR |-> v[5],
            HR |-> v[6], HyR |-> v[7]]
Dec(v) == [t |-> [t \in Tracks |-> DecT(v[1][At(cTrackSeq, t)])],
           g |-> [s \in Signals |-> DecG(v[2][At(cLeverSeq, s)])],
           w |-> [w \in Switches |-> LET x == v[3][At(cSwitchSeq, w)] IN [K |-> x[1], W |-> x[2]]]]
DecIn(v) == [levers |-> [i \in DOMAIN v[1] |-> [id |-> v[1][i][1], v |-> v[1][i][2]]],
             short  |-> [t \in Tracks |-> v[2][At(cTrackSeq, t)]],
             K      |-> [w \in Switches |-> v[3][At(cSwitchSeq, w)]],
             moves  |-> [i \in DOMAIN v[4] |-> [id |-> v[4][i][1], target |-> v[4][i][2]]]]

ASSUME InitialMatches == Dec(cInitial) = InitState

\* 今は写しなので、範囲に収まるだけでなく、次の状態の集合が等しいことを求める。
ASSUME RulesMatch == \A i \in DOMAIN LuaRows :
    LET row   == LuaRows[i]
        lua   == {Dec(LuaStates[row[3][j]]) : j \in DOMAIN row[3]}
        model == Allowed(Dec(LuaStates[row[1]]), DecIn(row[2]))
    IN  IF lua = model THEN TRUE
        ELSE PrintT(<<"MISMATCH", i, "from", Dec(LuaStates[row[1]]), "in", DecIn(row[2]),
                      "only lua", lua \ model, "only model", model \ lua>>) /\ FALSE
=============================================================================
