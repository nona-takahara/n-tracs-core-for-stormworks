-- 手でてこを扱ったときの ARC の動き(通ったら済み、取り消したら手扱い)と、停止・起動、トークンを外す操作。
-- 列車は「指令値を載せる先頭軸の軌道回路(head)」と「在線する軌道回路(body)」で表す。
-- 実機と同じく、指令値は先頭軸の軌道回路にだけ載り、車体の在線は指令値を持たない。
local h = require("tests.harness")
local c = h.new_checker()

local function new_sim()
    local sw = h.new_production_sw()
    require("res.arc")(sw)
    local sim = { sw = sw, trains = {}, others = {} }
    h.set_arc_probe(sw, function(id)
        for _, t in pairs(sim.trains) do
            if t.head == id then return t.raw end
        end
        return 0
    end)
    ---@param body string[]|nil 先頭軸以外に在線する軌道回路
    function sim.set(key, raw, head, body)
        sim.trains[key] = { raw = raw, head = head, body = body or {} }
    end
    function sim.remove(key) sim.trains[key] = nil end
    function sim.block(tracks) -- 指令値を持たない在線(他の列車・車両)
        sim.others = {}
        for _, id in ipairs(tracks) do sim.others[id] = true end
    end
    ---@param dt number|nil ARC に渡す経過 tick(既定 6)
    function sim.step(n, dt)
        for _ = 1, n or 1 do
            local occ = {}
            for id in pairs(sim.others) do occ[id] = true end
            for _, t in pairs(sim.trains) do
                occ[t.head] = true
                for _, id in ipairs(t.body) do occ[id] = true end
            end
            h.tick(sw, occ)
            sw:arc_process(dt or 6)
        end
    end
    function sim.locked(lever) return sw.nt:get_signal(lever):isRouteLocked(sw.nt) end
    function sim.req(station, key) return sw.arc.stations[station].requests[key] end
    function sim.owner(name) return sw.arc.reservations[name].owner end
    function sim.cancel(lever) sw.nt:get_signal(lever):setInput(false, sw.nt) end
    ---n 周期のうち、一度でも鎖錠されたか
    function sim.ever_locked(lever, n, dt)
        local got = false
        for _ = 1, n do
            sim.step(1, dt)
            if sim.locked(lever) then got = true end
        end
        return got
    end
    return sim
end

---指令値: 運行番号 pp、上下 b、行先の駅コード st、番線 pl
local function raw(pp, b, st, pl) return pp * 100000 + b * 10000 + 1000 + st * 10 + (pl or 0) end
local THROUGH = raw(10, 2, 5) -- 北港の下り通し(場内 NHB2R、出発 NHB5R)

local function new_through()
    local s = new_sim()
    s.sw.arc.reservations.HLT_NHB.owner = 10
    function s.lever(name) return s.sw.nt:get_signal(name) end
    function s.hand(name) s.lever(name):setInput(true, s.sw.nt) end
    function s.take_back(...) s.sw:cancel_levers({ ... }) end
    function s.move(head, body) s.set(10, THROUGH, head, body); s.step(5) end
    ---3番を出て、掘戸線の先まで走る
    function s.depart()
        s.move("NHB21T", { "NHB5LT" })
        s.move("NHB22AT", { "NHB21T" })
        s.move("NHB5RT", { "NHB22AT" })
    end
    return s
end

-- 手で出した進路でも、通れば済んだとみなす
do
    local s = new_through()
    s.sw.arc:set_running("NHB", false)
    s.set(10, THROUGH, "HLT_NHB1T"); s.step(3)
    s.hand("NHB2R"); s.step(5)
    s.sw.arc:set_running("NHB", true); s.step(5)
    s.move("NHB5LT", { "HLT_NHB1T" }); s.move("NHB5LT"); s.step(400)
    local r = s.req("NHB", 10)
    c:check("手の場内を通ったら、次の動きに進む", r and r.idx, 2)
    c:check("出発は ARC が出す", s.locked("NHB5R"), true)
end

-- 開通前に取り消すと、手扱いになる(要求済みのまま固まらない)
do
    local s = new_through()
    s.set(10, THROUGH, "HLT_NHB1T")
    for _ = 1, 50 do
        s.step(1)
        local r = s.req("NHB", 10)
        if r and r.adopted then break end
    end
    c:check("前提: 要求済み", s.req("NHB", 10).adopted, "requested")
    s.take_back("NHB2R"); s.step(200)
    c:check("手扱いになる", s.req("NHB", 10).excluded, true)
    c:check("出し直さない", s.lever("NHB2R"):getInput(), false)
    c:check("警告に残らない", #s.sw.arc.stations.NHB.stalled, 0)
    s.sw.arc:set_running("NHB", true); s.step(10)
    c:check("起動すると、手扱いの列車も戻る", s.locked("NHB2R"), true)
end

-- 先に開けた出発だけを取り消すと、出し直さない
do
    local s = new_through()
    s.set(10, THROUGH, "HLT_NHB1T"); s.step(400)
    c:check("前提: 場内と出発", s.locked("NHB2R") and s.locked("NHB5R"), true)
    s.take_back("NHB5R"); s.step(400)
    c:check("出発を出し直さない", s.lever("NHB5R"):getInput(), false)
    c:check("場内はそのまま", s.locked("NHB2R"), true)
end

-- 場内を取り消すと、ARCが先に開けた出発も戻す
do
    local s = new_through()
    s.set(10, THROUGH, "HLT_NHB1T"); s.step(400)
    s.take_back("NHB2R"); s.step(400)
    c:check("場内を出し直さない", s.lever("NHB2R"):getInput(), false)
    c:check("出発も戻る", s.lever("NHB5R"):getInput(), false)
end

-- 駅の取消(両方を同時に戻す)でも、出し直さない
do
    local s = new_through()
    s.set(10, THROUGH, "HLT_NHB1T"); s.step(400)
    s.take_back("NHB2R", "NHB5R"); s.step(400)
    c:check("駅の取消: 場内", s.lever("NHB2R"):getInput(), false)
    c:check("駅の取消: 出発", s.lever("NHB5R"):getInput(), false)
    -- その後に列車が通れば、ARC は続きを扱う
    s.move("NHB5LT", { "HLT_NHB1T" }); s.move("NHB5LT"); s.depart(); s.step(10)
    c:check("通り抜けたら記録は消える", s.req("NHB", 10) == nil, true)
end

-- 出発 → 場内の順に手で引いても、ぶつからない
do
    local s = new_through()
    s.hand("NHB5R"); s.step(5); s.hand("NHB2R"); s.step(5)
    s.set(10, THROUGH, "HLT_NHB1T"); s.step(400)
    s.move("NHB5LT", { "HLT_NHB1T" }); s.move("NHB5LT"); s.depart(); s.step(400)
    c:check("手で引いた通過: 記録が残らない", s.req("NHB", 10) == nil, true)
    c:check("手で引いた通過: 場内を出し直さない", s.lever("NHB2R"):getInput(), false)
    c:check("手で引いた通過: 出発を出し直さない", s.lever("NHB5R"):getInput(), false)
end

-- 手扱いの列車を待っている列車は、警告に出す。トークンは、走行中の持ち主からは force でだけ外せる
do
    local s = new_through()
    s.set(10, THROUGH, "HLT_NHB1T"); s.step(10)
    c:check("走行中の持ち主からは外さない", s.sw.arc:release("HLT_NHB"), false)
    c:check("持ち主は変わらない", s.owner("HLT_NHB"), 10)
    c:check("force なら外す", s.sw.arc:release("HLT_NHB", true), true)
    c:check("外れる", s.owner("HLT_NHB"), nil)
end

-- 停止はセーブデータに残り、読み直した後に戻る
do
    _ENV.g_savedata = {}
    local s = new_sim()
    s.sw:set_arc_running("NHB", false)
    local again = new_sim()
    again.sw:restore_arc_running()
    c:check("停止が戻る", again.sw.arc.stations.NHB.running, false)
    c:check("ほかの駅は運転中", again.sw.arc.stations.TKM.running, true)
    again.sw:set_arc_running("NHB", true)
    c:check("起動すると記録を消す", _ENV.g_savedata.arcStopped.NHB, nil)
    _ENV.g_savedata = nil
end

c:report()
