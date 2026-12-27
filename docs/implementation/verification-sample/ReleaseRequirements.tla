------------------------ MODULE ReleaseRequirements ------------------------
(* 要求の見本。CoreRequirements.tla の G-02 を、2区間だけに縮めたもの。 *)
(* モデルも Lua の実コードも、この同じ式で検査する。                   *)

Tracks == {"M1", "M2"}     \* 列車は M1 から M2 へ進む

VARIABLES
    short,   \* 在線 (入力)
    asr,     \* 信号てこの ASR。この見本では入力として扱う
    book,    \* 予約の種別
    tick     \* 演算周期ごとに反転する。時間が進むことを表す

vars == <<short, asr, book, tick>>

\* ASR が扛上し、全区間が空き続ければ、進路鎖錠はいつかすべて解ける。
Released ==
    []([](asr /\ \A t \in Tracks : ~short[t])
        => <>(\A t \in Tracks : book[t] = "NoBook"))
=============================================================================
