-- 着点の予約と過走防護タイマーの扱い(もとの要求: CoreRequirements.tla の S-08、S-10、G-02)を、小さな配線で確かめる。
-- 配線: A - J - B と A - J - C。R1 は A から B へ、R2 は A から C へ進む同じ向きの進路。
local Ntracs = require("src.n_tracs_core.ntracs")
local BookType = require("src.n_tracs_core.track.book_type")
local c = require("tests.harness").new_checker()

local DELTA, OVER = 6, 30

local function new_sim()
    local nt = Ntracs.new()
    for _, t in ipairs({ "A", "J", "B", "C" }) do nt:create_track(t) end
    for id, dest in pairs({ R1 = "B", R2 = "C" }) do
        nt:create_signal(id, "A", dest, {}, { "J" }, {}, { "J", dest }, 2, { "A" }, 60, OVER, false, {},
            function() return 0 end)
    end
    local occ = {}
    local function run(n)
        for _ = 1, n do
            for id, t in pairs(nt.track) do t:before_process(occ[id] or false) end
            for _, s in pairs(nt.signal) do s:before_process() end
            nt:process(DELTA)
        end
    end
    return nt, occ, run
end

-- S-10: 現示の前に着点にいた別の列車等の時間を、これから来る列車等の停車に数えない
do
    local nt, occ, run = new_sim()
    occ.A, occ.B = true, true
    nt:get_signal("R1"):setInput(true, nt)
    run(OVER // DELTA + 3)
    c:check("着点に別の列車等がいる間は現示しない", nt:get_signal("R1").HR, false)
    c:check("別の列車等は停車とみなされている", nt:get_track("B").bookDest, BookType.DestinationExpired)
    occ.B = nil
    run(1)
    c:check("着点が空くと現示する", nt:get_signal("R1").HR, true)
    c:check("現示したら過走防護中に戻る", nt:get_track("B").bookDest, BookType.DestinationActive)
    occ.J = true; run(1)
    occ.B, occ.A = true, nil; run(1)
    c:check("着いた直後は停車とみなさない", nt:get_track("B").bookDest, BookType.DestinationActive)
    c:check("着いた列車等の時間だけを数える", nt:get_track("B").destTimer, OVER - DELTA)
    run(OVER // DELTA)
    c:check("時素が切れたら停車とみなす", nt:get_track("B").bookDest, BookType.DestinationExpired)
end

-- S-08、G-02: 先に解けた手前の区間を別の進路が予約しても、着点の予約は解ける
do
    local nt, occ, run = new_sim()
    occ.A = true
    nt:get_signal("R1"):setInput(true, nt)
    run(2)
    occ.J = true; run(2)
    occ.A = nil; run(1)
    occ.B = true; run(1)
    c:check("手前の区間に在線がある間は、手前の予約が残る", nt:get_track("J"):is_route_lock("R1"), true)
    occ.J = nil; run(2)
    occ.A = true
    nt:get_signal("R2"):setInput(true, nt)
    run(2)
    c:check("手前の区間を別の進路が予約している", nt:get_track("J"):is_route_lock("R2"), true)
    c:check("着点に在線がある間は、着点の予約が残る", nt:get_track("B"):is_destination_locked("R1"), true)
    occ.B = nil; run(2)
    c:check("着点が空いたら、着点の予約が解ける", nt:get_track("B").bookDest, BookType.NoBook)
    c:check("別の進路の予約は残る", nt:get_track("J"):is_route_lock("R2"), true)
end

c:report()
