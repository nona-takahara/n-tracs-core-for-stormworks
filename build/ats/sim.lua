-- 本番の連動ロジックを動かして、列車が進路を進むときに ATS の値がどう出るかを調べる。
-- 使い方: lua build/ats/sim.lua <send の表(plan.js が作る)>  <場面の一覧>
-- 事前に node tests/gen_res.js で res/area_track.lua と res/signal.lua を作る。
-- 場面の1行: 場面番号|向き(L/R)|てこ(空白区切り)|列車の通る軌道回路(空白区切り)|前方に置く列車の軌道回路(なければ空)
-- 出力の1行: 場面番号 軌道回路の順番 sub track 行の名前 照査点が作動した場合の行の名前
package.path = "./?.lua;" .. package.path
local h = require("tests.harness")
local utils = require("res.utils")

local plan_file, scene_file = arg[1], arg[2]
local TRIP = {}
local env = setmetatable({ TRIP = TRIP, utils = utils }, { __index = _ENV })
local plan = assert(loadfile(plan_file, "t", env))()

-- 並んだブロックを調べて、この向きの軸が受ける行の名前を、sub track ごとに out へ書く(send_rule.lua と同じ順)
local function level(blocks, inherited, t, dir, out)
    local hit = false
    for _, b in ipairs(blocks) do
        if b.cond() then
            hit = true
            local name = b.row or inherited
            if not level(b, name, t, dir, out) and name then
                local row = t.rows[name]
                if row and (row.dest == dir or row.dest == "ALL") then
                    for sub, cell in pairs(row.cells) do
                        if cell ~= "-" then out[sub] = name end
                    end
                end
            end
            if not b.through then break end
        end
    end
    return hit
end

local function settle(sw, short, n)
    for _ = 1, n do h.tick(sw, short) end
end

local function run(line)
    local id, dir, levers, path, ahead = line:match("^([^|]*)|([^|]*)|([^|]*)|([^|]*)|(.*)$")
    local sw = h.new_production_sw()
    env.nt = sw.nt
    local tracks = {}
    for t in path:gmatch("%S+") do tracks[#tracks + 1] = t end
    local other = {}
    for t in ahead:gmatch("%S+") do other[t] = true end
    local function short(...)
        local s = {}
        for k in pairs(other) do s[k] = true end
        for _, i in ipairs({ ... }) do if tracks[i] then s[tracks[i]] = true end end
        return s
    end
    -- 先に列車を置いて落ち着かせ、それからてこを引く(接近鎖錠は、今の調べ方には関係しない)
    settle(sw, short(1), 3)
    local list = {}
    for name in levers:gmatch("%S+") do list[#list + 1] = name end
    -- 手前のてこから順に引く。まとめて引くと、先の進路が先に軌道回路を予約して、手前の進路が取れないことがある
    for _, name in ipairs(list) do
        sw.nt:get_signal(name):setInput(true, sw.nt)
        settle(sw, short(1), 30)
    end
    for i = 1, #tracks do
        if i > 1 then
            settle(sw, short(i - 1, i), 2)
            settle(sw, short(i), 10)
        end
        -- 列車が発点にいるのに開かない信号機は、知らせる
        -- (前の進路の接近鎖錠の時素などで開くのが遅れるので、待つ)
        for _, name in ipairs(list) do
            local sig = sw.nt:get_signal(name)
            if sig.startTrack == tracks[i] then
                for _ = 1, 900 do
                    if sig.aspect > 0 then break end
                    h.tick(sw, short(i))
                end
                if sig.aspect == 0 then io.write("closed " .. id .. " " .. name .. "\n") end
            end
        end
        local t = plan[tracks[i]]
        if t then
            local normal, tripped = {}, {}
            level(t.blocks, nil, t, dir, normal)
            setmetatable(TRIP, { __index = function() return true end })
            level(t.blocks, nil, t, dir, tripped)
            setmetatable(TRIP, nil)
            local subs = {}
            for _, row in pairs(t.rows) do for sub in pairs(row.cells) do subs[sub] = true end end
            for sub in pairs(subs) do
                io.write(string.format("v %s %d %s %s %s\n", id, i, sub, normal[sub] or "-", tripped[sub] or "-"))
            end
        end
    end
end

for line in io.lines(scene_file) do run(line) end
