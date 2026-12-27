----------------------------- MODULE LuaCheck -----------------------------
(* Lua の実コードから採った遷移 (LuaTransitions.tla) を調べる。 *)
EXTENDS ReleaseModel, LuaTransitions

\* 照合: Lua のどの遷移も、モデルが許す範囲に収まる。
ASSUME Conformance ==
    \A r \in LuaTransitions : r.to \in Allowed(r.from, r.short, r.asr)

\* Lua の遷移だけで動く仕様。これに、モデルと同じ要求をかける。
LuaNext ==
    /\ \E r \in LuaTransitions :
        /\ book = r.from
        /\ short' = r.short
        /\ asr' = r.asr
        /\ book' = r.to
    /\ tick' = ~tick

LuaSpec == Init /\ [][LuaNext]_vars /\ WF_vars(LuaNext)
=============================================================================
