-- Lua の実コード(src/n_tracs_core)を小さな配線で動かし、遷移を TLA+ のモジュールにして標準出力へ書く。
-- 使い方: lua tests/spec/record_core.lua <配線名> [遷移数の上限]
-- 1件は「前の状態、入力、すべての処理順で得た次の状態の集合」。合否は CoreLuaCheck.tla が TLC で判定する。
local Ntracs = require("src.n_tracs_core.ntracs")
local BookType = require("src.n_tracs_core.track.book_type")
local SwitchRoute = require("src.n_tracs_core.signal.switch_route")

local DELTA = 6
local name, limit = arg[1], tonumber(arg[2] or "1500")
local layout = assert(require("tests.spec.layouts")[name], "配線がない: " .. tostring(name))
local bookName = {}
for k, v in pairs(BookType) do bookName[v] = k end

local function routes(xs)
    local out = {}
    for i, x in ipairs(xs) do out[i] = SwitchRoute.new(x[1], x[2]) end
    return out
end

local function build()
    local nt = Ntracs.new()
    for _, t in ipairs(layout.tracks) do nt:create_track(t) end
    for _, w in ipairs(layout.switches) do
        if w.virtual then nt:create_traffic_direction_switch(w.id, w.related)
        else nt:create_switch(w.id, w.site or false, w.related) end
    end
    local cb = function() return 0 end
    for _, g in ipairs(layout.levers) do
        if g.kind == "signal" then
            nt:create_signal(g.id, g.start, g.dest, routes(g.switches), g.route, g.overrun, g.signalTrack, g.dir,
                g.approach, g.lock, g.over, g.fallback, g.controls, cb, g.stick, g.closing)
        elseif g.kind == "direction" then nt:create_traffic_direction_lever(g.id, g.myDir, g.mySw, g.otherSw)
        elseif g.kind == "opening" then nt:create_opening_lever(g.id, g.dir, g.overrun, routes(g.switches))
        else nt:create_auto_signal(g.id, g.signalTrack, g.dir, routes(g.switches), cb) end
    end
    return nt
end

-- 写像: モデルにある値だけを取り出す。意味を持たない古い値(消えた予約の所有てこなど)は空にそろえる
local function read(nt)
    local st = { t = {}, g = {}, w = {} }
    for i, id in ipairs(layout.tracks) do
        local t = nt:get_track(id)
        local m = assert(bookName[t.book])
        local none, hasPrev = m == "NoBook", m == "RouteLock" or m == "Start"
        local over, dests = {}, {} -- 過走余裕と着点の予約の持ち主。順序はてこの定義の順にそろえる
        for _, g in ipairs(layout.levers) do
            if t.overRuns[g.id] then over[#over + 1] = g.id end
            local d = t.dests[g.id]
            if d then dests[#dests + 1] = { g.id, d.state == BookType.DestinationActive, d.before, d.state == BookType.DestinationActive and d.timer or -1, d.overran } end
        end
        st.t[i] = { t.short or false, m, none and "" or t.relatedLever, none and 0 or t.direction,
            hasPrev and t.beforeRouteLockItem or "", dests, over, t.wasShort or false }
    end
    for i, g in ipairs(layout.levers) do
        local x = nt:get_signal(g.id)
        st.g[i] = { x.input or false, x.ASR or false, x.MSlR or false, x.timerTick or 0, x.TSSlR or false,
            x.HR or false, x.HyR or false }
    end
    for i, w in ipairs(layout.switches) do
        local x = nt:get_switch(w.id)
        st.w[i] = { x.K or 0, x.W }
    end
    return st
end

local function write(nt, st)
    for i, id in ipairs(layout.tracks) do
        local t, v = nt:get_track(id), st.t[i]
        t.short, t.book, t.relatedLever, t.direction, t.beforeRouteLockItem = v[1], BookType[v[2]], v[3], v[4], v[5]
        t.dests, t.overRuns, t.overRunsFreed, t.wasShort = {}, {}, {}, v[8]
        for _, d in ipairs(v[6]) do
            t.dests[d[1]] = { state = d[2] and BookType.DestinationActive or BookType.DestinationExpired,
                direction = nt:get_signal(d[1]).direction, before = d[3], timer = d[4], overran = d[5] }
        end
        t:mirror_destination()
        for _, id2 in ipairs(v[7]) do
            local g = nt:get_signal(id2)
            t.overRuns[id2] = { direction = g.direction, opening = g.name == "OpeningLever" }
        end
    end
    for i, g in ipairs(layout.levers) do
        local x, v = nt:get_signal(g.id), st.g[i]
        if g.kind == "signal" then
            x.input, x.ASR, x.MSlR, x.timerTick, x.TSSlR, x.HR, x.HyR = v[1], v[2], v[3], v[4], v[5], v[6], v[7]
        elseif g.kind == "direction" then x.input = v[1]
        elseif g.kind == "opening" then x.input, x.HR = v[1], v[6]
        elseif g.kind == "auto" then x.HR = v[6] end
    end
    for i, w in ipairs(layout.switches) do
        local x, v = nt:get_switch(w.id), st.w[i]
        x.K, x.W = v[1], v[2]
    end
end

local function permutations(xs)
    if #xs == 0 then return { {} } end
    local out = {}
    for i = 1, #xs do
        local rest = {}
        for j, x in ipairs(xs) do if j ~= i then rest[#rest + 1] = x end end
        for _, p in ipairs(permutations(rest)) do table.insert(p, 1, xs[i]); out[#out + 1] = p end
    end
    return out
end

local function tla(v)
    if type(v) == "table" then
        local out = {}
        for i, x in ipairs(v) do out[i] = tla(x) end
        return "<<" .. table.concat(out, ",") .. ">>"
    elseif type(v) == "string" then return '"' .. v .. '"'
    elseif type(v) == "boolean" then return v and "TRUE" or "FALSE"
    else return string.format("%d", v) end
end
local function encode(st) return tla({ st.t, st.g, st.w }) end

local ids = {}
for i, g in ipairs(layout.levers) do ids[i] = g.id end
local trackOrders, leverOrders = permutations(layout.tracks), permutations(ids)
local nt = build()

local function step(st, inp)
    local set, list, keys = {}, {}, {}
    for _, to in ipairs(trackOrders) do
        for _, lo in ipairs(leverOrders) do
            write(nt, st)
            for _, x in ipairs(inp.levers) do nt:get_signal(x[1]):setInput(x[2], nt) end
            for i, id in ipairs(layout.tracks) do nt:get_track(id):before_process(inp.short[i]) end
            for i, w in ipairs(layout.switches) do nt:get_switch(w.id):before_process(inp.K[i]) end
            for _, x in ipairs(inp.moves) do nt:get_switch(x[1]):move(x[2], nt) end
            for _, id in ipairs(to) do nt:get_track(id):process(DELTA, nt) end
            for _, id in ipairs(lo) do nt:get_signal(id):process(DELTA, nt) end
            local r = read(nt)
            local k = encode(r)
            if not set[k] then set[k] = true; list[#list + 1] = r; keys[#keys + 1] = k end
        end
    end
    return list, keys
end

-- 入力は乱数で選ぶ(種は固定)。続けて動かす道筋を何本も作り、同じ在線やてこを数周期続けて奥の状態まで届かせる
math.randomseed(20261227)
local function pick(xs) return xs[math.random(#xs)] end
local operable = {}
for _, g in ipairs(layout.levers) do
    if g.kind ~= "auto" then operable[#operable + 1] = g.id end
end

local index, states, rows, dup = {}, {}, {}, {}
local function id_of(k)
    if not index[k] then states[#states + 1] = k; index[k] = #states end
    return index[k]
end
local tries = 0
while #rows < limit and tries < limit * 20 do
    local st = read(build())
    local short = {}
    for i in ipairs(layout.tracks) do short[i] = false end
    for _ = 1, 40 do
        tries = tries + 1
        if math.random() < 0.4 then local i = math.random(#short); short[i] = not short[i] end
        local inp = { levers = {}, short = { table.unpack(short) }, K = {}, moves = {} }
        for i, w in ipairs(layout.switches) do
            local r = math.random()
            inp.K[i] = w.virtual and 0
                or (st.w[i][2] ~= 0 and r < 0.6) and st.w[i][2]
                or (w.site and r < 0.8) and pick({ 1, -1 })
                or r > 0.95 and 0 or st.w[i][1]
        end
        for _ = 1, 2 do
            if math.random() < 0.25 then table.insert(inp.levers, { pick(operable), math.random() < 0.65 }) end
        end
        if layout.moves and math.random() < 0.1 then
            inp.moves[1] = { pick(layout.switches).id, pick({ 1, -1 }) }
        end
        local from = encode(st)
        local list, keys = step(st, inp)
        local rk = from .. tla({ inp.levers, inp.short, inp.K, inp.moves })
        if not dup[rk] and #rows < limit then
            dup[rk] = true
            local to = {}
            for i, k in ipairs(keys) do to[i] = id_of(k) end
            rows[#rows + 1] = string.format("<<%d,%s,%s>>", id_of(from),
                tla({ inp.levers, inp.short, inp.K, inp.moves }), tla(to))
        end
        st = pick(list)
    end
end

-- 配線の定義を、モデルの定数の形で書く
local function set(xs) local o = {}; for i, x in ipairs(xs) do o[i] = tla(x) end; return "{" .. table.concat(o, ",") .. "}" end
local function sws(xs)
    local o = {}
    for i, x in ipairs(xs) do o[i] = string.format("[sw |-> %s, target |-> %d]", tla(x[1]), x[2]) end
    return "<<" .. table.concat(o, ",") .. ">>"
end
local function fn(items, body)
    if #items == 0 then return "[x \\in {} |-> 0]" end
    local o = {}
    for i, x in ipairs(items) do o[i] = string.format("%s :> %s", tla(x.id), body(x)) end
    return table.concat(o, "\n  @@ ")
end
print("---- MODULE CoreLuaData ----\nEXTENDS Integers, Sequences, TLC")
print("cTrackSeq == " .. tla(layout.tracks) .. "\ncLeverSeq == " .. tla(ids))
local swIds = {}
for i, w in ipairs(layout.switches) do swIds[i] = w.id end
print("cSwitchSeq == " .. tla(swIds))
print("cTracks == " .. set(layout.tracks) .. "\ncSignals == " .. set(ids) .. "\ncSwitches == " .. set(swIds))
print("cDelta == " .. DELTA)
print("cSw == " .. fn(layout.switches, function(w)
    return string.format("[virtual |-> %s, site |-> %s, related |-> %s]", tla(w.virtual or false), tla(w.site or false), set(w.related))
end))
print("cSg == " .. fn(layout.levers, function(g)
    if g.kind == "signal" then
        return string.format('[kind |-> "signal", dir |-> %d, start |-> %s, dest |-> %s, route |-> %s, overrun |-> %s, '
            .. "signalTrack |-> %s, approach |-> %s, switches |-> %s, fallback |-> %s, controls |-> %s, lockTime |-> %d, overrunTime |-> %d, stick |-> %s, closing |-> %s]",
            g.dir, tla(g.start), tla(g.dest), tla(g.route), tla(g.overrun), tla(g.signalTrack), tla(g.approach),
            sws(g.switches), tla(g.fallback), tla(g.controls), g.lock, g.over, tla(g.stick), tla(g.closing))
    elseif g.kind == "direction" then
        return string.format('[kind |-> "direction", myDir |-> %d, mySw |-> %s, otherSw |-> %s]', g.myDir, tla(g.mySw), tla(g.otherSw))
    elseif g.kind == "opening" then
        return string.format('[kind |-> "opening", dir |-> %d, overrun |-> %s, switches |-> %s]', g.dir, tla(g.overrun), sws(g.switches))
    end
    return string.format('[kind |-> "auto", dir |-> %d, signalTrack |-> %s, switches |-> %s]', g.dir, tla(g.signalTrack), sws(g.switches))
end))
print("LuaStates == <<\n" .. table.concat(states, ",\n") .. ">>")
print("LuaRows == <<\n" .. table.concat(rows, ",\n") .. ">>")
print("cInitial == " .. encode(read(build())))
print("====")
io.stderr:write(string.format("%s: 状態 %d, 遷移 %d\n", name, #states, #rows))
