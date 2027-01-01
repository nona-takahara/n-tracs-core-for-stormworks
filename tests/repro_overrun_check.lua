-- 過走余裕の防護がないかの判定(res/utils.lua の unprotected)と、標識のビークルへ送る値。
-- この判定は CoreModel.tla の外(Soya Bridge 側)にあるので、適合検査では調べられない。
package.path = "./?.lua;" .. package.path
local H = require("tests.harness")
local Utils = require("res.utils")
local VehicleInfo = require("src.n_tracs_soyabridge.vehicle_info")

local c = H.new_checker()

local function stage(dest)
    local sw = H.new_production_sw()
    local occ = {}
    local function tick(n) for _ = 1, n do H.tick(sw, occ) end end
    local function lever(name, input) sw.nt:get_signal(name):setInput(input, sw.nt) end
    local lever_name = dest == "SNH1RT" and "SNH1R" or "TKM1R"
    local function expect(label, value) c:check(label, Utils.unprotected(sw.nt, lever_name), value) end
    return sw, occ, tick, lever, expect
end

-- 進路を引いて着点まで進め、てこを戻す
local function arrive(occ, tick, lever, expect, home, approach, dest)
    tick(3); lever(home, true); tick(10)
    expect(home .. ": 進入前は、在線がないので照査しない", false)
    occ[approach] = true; tick(5); occ[dest] = true; tick(6)
    occ[approach] = nil; lever(home, false); tick(10)
end

for _, case in ipairs {
    { home = "SNH1R", approach = "SGN_SNH1T", dest = "SNH1RT", over = "SNH21AT", next = "SNH3R", ahead = "SNH3RT" },
    { home = "TKM1R", approach = "NHB_TKM1T", dest = "TKM1RT", over = "TKM21AT", next = "TKM3R", ahead = "TKM3RT" },
} do
    for _, blocked in ipairs { false, true } do
        local _, occ, tick, lever, expect = stage(case.dest)
        local label = case.home .. (blocked and "(防護が取れない): " or "(防護あり): ")
        if blocked then occ[case.over] = true end
        arrive(occ, tick, lever, expect, case.home, case.approach, case.dest)
        occ[case.over] = nil; tick(3)
        expect(label .. "着線内", blocked)
        tick(320) -- 過走防護の時間(30秒 = 300周期)を過ぎる
        expect(label .. "防護が解けたあと", true)
        lever(case.next, true); tick(15)
        expect(label .. "出発の現示", false)
        lever(case.next, false); tick(3)
        expect(label .. "出発のてこを戻す", true)
        lever(case.next, true); tick(400)
        expect(label .. "出発の現示(引き直し)", false)
        occ[case.over] = true; tick(3)
        expect(label .. "進出中", false)
        occ[case.ahead] = true; occ[case.dest] = nil; tick(5)
        expect(label .. "出たあと", false)
    end

    -- 在線が一瞬途切れると予約は戻らないが、判定は在線を起点にするので照査が残る
    local _, occ, tick, lever, expect = stage(case.dest)
    arrive(occ, tick, lever, expect, case.home, case.approach, case.dest)
    occ[case.dest] = nil; tick(1)
    expect(case.home .. ": 途切れた周期", false)
    occ[case.dest] = true; tick(3)
    expect(case.home .. ": 途切れから戻ったあと", true)
end

-- 判定は向きを仮定しない。左行きの入換で着点に入っても、防護がなければ「防護なし」
do
    local sw, occ, _, _, expect = stage("SNH1RT")
    sw.nt:get_track("SNH1RT").bookDest = require("src.n_tracs_core.track.book_type").DestinationActive
    sw.nt:get_track("SNH1RT").destRelatedLever = "SNH11L"
    sw.nt:get_track("SNH1RT").destDirection = sw.nt:get_signal("SNH11L").direction
    sw.nt:get_track("SNH1RT").destTimer = 1800
    occ.SNH1RT = true; H.before_process(sw, occ)
    expect("SNH11L で入った列車", true)

    -- 標識のビークルへは、ATSの条件と同じ値が届く
    occ.SNH1RT = nil; H.before_process(sw, occ)
    local sent = {}
    server = { setVehicleKeypad = function(_, key, value) sent[key] = value end }
    local v = setmetatable({
        vehicle_id = 1, signals = { "SNH1R" }, signal_keys = { "SNH1R_ASPECT" }, check_keys = { "SNH1R_CHK" }, arc_levers = {}, alias = {}, points = {}, axles = {},
        tracks = {}, track_keys = {},
    }, { __index = VehicleInfo })
    v:send(-1, sw)
    c:check("標識: 在線がないときは 0", sent.SNH1R_CHK, 0)
    occ.SNH1RT = true; H.before_process(sw, occ)
    v:send(-1, sw)
    c:check("標識: 防護なしは、符号を付けた 1", sent.SNH1R_CHK, -1)

    -- 部品を読んだとき、過走余裕を持つてこの Paintable を持つビークルだけに送る先ができる
    server.getVehicleComponents = function()
        return { components = {
            buttons = { { name = "N-TRACS RESET" } },
            signs = { { name = "SNH1R", pos = {} }, { name = "SNH3R", pos = {} } },
        } }, true
    end
    local loaded = VehicleInfo.new(2, sw)
    c:check("過走余裕を持つてこ", loaded.check_keys[1], "SNH1R_CHK")
    c:check("ほかのてこ", loaded.check_keys[2], nil)
end

c:report()
