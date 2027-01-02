-- 本番の配線か、layouts.lua の小さな配線で Lua の実コードを動かし、周期ごとの状態を CoreRequirements.tla の変数の形で書き出す(検査3)。
-- 使い方: lua tests/spec/record_requirements.lua out=<出力先> [quick=1] [only=<進路名の Lua パターン>] [scene=<場面名の一部>] [shard=<i>/<n>] [layout=<配線名>]
-- (普段は tests/spec/run_requirements.js が呼ぶ)
--
-- 合否は判定しない。要求の式は CoreRequirements.tla にだけあり、RequirementsLuaCheck.tla が TLC でかける。
-- 在線は場面の表から与えるので、軌道回路は名前だけあればよい。名前は信号機と転てつ器の設定から拾う。
-- エリアの座標(res/area_track.json)は使わないので、CI でも動く。
package.path = (arg[0]:match("^(.*)/[^/]*$") or ".") .. "/?.lua;" .. package.path
local SoyaBridge = require("src.n_tracs_soyabridge.soya_bridge")
local BookType = require("src.n_tracs_core.track.book_type")
local SwitchRoute = require("src.n_tracs_core.signal.switch_route")
local opts = {}
for _, a in ipairs(arg) do
    local k, v = a:match("^(%w+)=(.*)$")
    opts[assert(k, "読めない引数: " .. a)] = v
end
local OUT, QUICK = assert(opts.out, "出力先がない"), opts.quick == "1"
local ONLY = opts.only or "" -- 場面を作る進路を絞る。要求は、いつも全部の進路にかける
local SCENE = opts.scene ~= "" and opts.scene or nil -- 名前にこの文字を含む場面だけを動かす
local LAYOUT = opts.layout and assert(require("layouts")[opts.layout], "配線がない: " .. opts.layout)
local DELTA, CHUNK = 6, tonumber(opts.chunk or "1200") -- 1周期の tick 数、1モジュールに入れる状態の数の目安
-- 検査の時間は周期の数で決まる。状態の数だけで区切ると、同じ状態をくり返す場面が1つのモジュールに集まり、並べて動かしても終わらない
local CYCLES = 5000
local SHARD, SHARDS = (opts.shard or ""):match("^(%d+)/(%d+)$") -- 場面を順に配り、i 番目の組だけを動かす。合わせると全部になる
SHARD, SHARDS = tonumber(SHARD or 1), tonumber(SHARDS or 1)
assert(((opts.shard or "") == "" or opts.shard:match("^%d+/%d+$")) and SHARD >= 1 and SHARD <= SHARDS, "shard は 1/n から n/n まで")
local P = { [1] = "N", [-1] = "R", [0] = "none" }

local function sorted_keys(t)
    local out = {}
    for k in next, t do out[#out + 1] = k end
    table.sort(out)
    return out
end
local function set(xs) local s = {} for _, x in ipairs(xs) do s[x] = true end return s end

-- 小さな配線も、本番と同じ SoyaBridge に載せる。車軸と転てつ器の看板の代わりだけを置く
local function load_layout(sw)
    local nt = sw.nt
    local function needs(xs)
        local out = {}
        for i, x in ipairs(xs) do out[i] = SwitchRoute.new(x[1], x[2]) end
        return out
    end
    for _, t in ipairs(LAYOUT.tracks) do nt:create_track(t); sw.track_bridge[t] = {} end
    for _, w in ipairs(LAYOUT.switches) do
        if w.virtual then nt:create_traffic_direction_switch(w.id, w.related)
        else nt:create_switch(w.id, w.site or false, w.related); sw.switch_bridge[w.id] = { points = {} } end
    end
    local stop = function() return 0 end
    -- 過走防護の時素は、列車等が着点に着いてから過走し、着点へ後退するまでを、その時素のうちに試せるように延ばす
    for _, g in ipairs(LAYOUT.levers) do
        if g.kind == "signal" then
            nt:create_signal(g.id, g.start, g.dest, needs(g.switches), g.route, g.overrun, g.signalTrack, g.dir,
                g.approach, g.lock, g.over * 3, g.fallback, g.controls, stop, g.stick, g.closing)
        elseif g.kind == "direction" then nt:create_traffic_direction_lever(g.id, g.myDir, g.mySw, g.otherSw)
        elseif g.kind == "opening" then nt:create_opening_lever(g.id, g.dir, g.overrun, needs(g.switches or {}))
        else nt:create_auto_signal(g.id, g.signalTrack, g.dir, needs(g.switches), stop) end
    end
    return sw
end
local function load_config(sw)
    if LAYOUT then return load_layout(sw) end
    for _, name in ipairs({ "signal", "switch", "signal_alias" }) do require("res." .. name)(sw) end
    local function need(ts)
        for _, t in pairs(ts or {}) do
            if not sw.nt.track[t] then sw.nt:create_track(t); sw.track_bridge[t] = {} end
        end
    end
    for _, s in pairs(sw.nt.signal) do
        need({ s.startTrack, s.destination }); need(s.routeLock); need(s.overrunLock); need(s.signalTrack); need(s.approachTrack)
    end
    for _, w in pairs(sw.nt.switch) do need(w.relatedTracks) end
    return sw
end

-- 設定 --------------------------------------------------------------------
local base = load_config(SoyaBridge.new()).nt
local tracks, switches, levers = sorted_keys(base.track), sorted_keys(base.switch), sorted_keys(base.signal)
local routes, autos, directions, openings, R = {}, {}, {}, {}, {}
for _, id in ipairs(levers) do
    local s = base.signal[id]
    if s.name == "Lever" then
        routes[#routes + 1] = id
        local path = { table.unpack(s.routeLock) }
        path[#path + 1] = s.destination
        -- 進入の判定は Signal:isEnterRoute() と同じ区間を見る
        local entry = #s.routeLock > 0 and { s.routeLock[1], s.routeLock[2] } or { s.signalTrack[1] }
        R[id] = { s = s, start = s.startTrack, path = path, entry = entry }
    elseif s.name == "AutoSignal" then autos[#autos + 1] = id
    elseif s.name == "TrafficDirectionLever" then directions[#directions + 1] = id
    elseif s.name == "OpeningLever" then openings[#openings + 1] = id
    else error("要求に写し方のないてこ: " .. id .. " " .. tostring(s.name)) end
end
local virtual, site = {}, {} -- 仮想方向分岐器と、それを除く現場扱いの転てつ器
for _, w in ipairs(switches) do
    virtual[w] = base.switch[w].name == "TrafficDirectionSwitch" or nil
    site[w] = not virtual[w] and base.switch[w].isSite or nil
end

-- TLA+ の値の書き方
local function q(s) return '"' .. s .. '"' end
local function tset(xs)
    local out = {}
    for i, x in ipairs(xs) do out[i] = q(x) end
    return "{" .. table.concat(out, ",") .. "}"
end
local function tseq(xs) return (tset(xs):gsub("^{", "<<"):gsub("}$", ">>")) end
local function rec(keys, f)
    local out = {}
    for _, k in ipairs(keys) do
        local v = f(k)
        if v then out[#out + 1] = k .. "|->" .. v end
    end
    return #out == 0 and "<<>>" or "[" .. table.concat(out, ",") .. "]"
end
local signals = {}
for _, xs in ipairs({ routes, autos }) do for _, x in ipairs(xs) do signals[#signals + 1] = x end end

local config = table.concat({
    "cTracks == " .. tset(tracks), "cSwitches == " .. tset(switches), "cRoutes == " .. tset(routes),
    "cAutoSignals == " .. tset(autos), "cVirtual == " .. tset(sorted_keys(virtual)),
    "cSiteReal == " .. tset(sorted_keys(site)),
    "cStart == " .. rec(routes, function(r) return q(R[r].start) end),
    "cPath == " .. rec(routes, function(r) return tseq(R[r].path) end),
    "cOverrun == " .. rec(routes, function(r) return tset(R[r].s.overrunLock) end),
    "cControl == " .. rec(signals, function(r) return tset(base.signal[r].signalTrack) end),
    "cStickLocking == " .. rec(routes, function(r) return R[r].s.stickLock and "TRUE" or "FALSE" end),
    "cClosing == " .. rec(routes, function(r) return tset(R[r].s.closingTrack or {}) end), -- 以前の Lua にはない
    "cApproach == " .. rec(routes, function(r) return tset(R[r].s.approachTrack) end),
    "cEntry == " .. rec(routes, function(r) return tset(R[r].entry) end),
    "cDir == " .. rec(routes, function(r) return string.format("%d", R[r].s.direction) end),
    "cNeeds == " .. rec(signals, function(r)
        local need = {}
        for _, x in ipairs(base.signal[r].switches) do need[x.switch] = assert(P[x.target]) end
        return rec(switches, function(w) return q(need[w] or "any") end)
    end),
    "cRelated == " .. rec(switches, function(w) return tset(base.switch[w].relatedTracks) end),
    "cFallback == " .. rec(routes, function(r) return R[r].s.overrunLockFallback and "TRUE" or "FALSE" end),
    "cLockTime == " .. rec(routes, function(r) return string.format("%d", R[r].s.lockTime) end),
    "cOverrunTime == " .. rec(routes, function(r) return string.format("%d", R[r].s.overrunTime) end),
    "cSiteSwitches == " .. tset((function()
        local out = {}
        for _, w in ipairs(switches) do if base.switch[w].isSite then out[#out + 1] = w end end
        return out
    end)()),
    "cDelta == " .. DELTA, "cOpenings == " .. tset(openings),
    "cOpenZone == " .. rec(openings, function(k) return tset(base.signal[k].overrunLock) end),
    "cOpenDir == " .. rec(openings, function(k) return string.format("%d", base.signal[k].direction) end),
    "cOpenNeeds == " .. rec(openings, function(k)
        local need = {}
        for _, x in ipairs(base.signal[k].switches or {}) do need[x.switch] = assert(P[x.target]) end
        return rec(switches, function(w) return q(need[w] or "any") end)
    end),
}, "\n")

-- 記録の置き場 --------------------------------------------------------------
local chunk, states, index, traces, names, total, scenes, cycles_in = 0, {}, {}, {}, {}, 0, 0, 0
local function flush()
    if #traces == 0 then return end
    chunk = chunk + 1
    local dir = string.format("%s/%s%03d", OUT, LAYOUT and opts.layout .. "-" or "", chunk)
    assert(os.execute("mkdir -p '" .. dir .. "'"))
    local f = assert(io.open(dir .. "/LuaRun.tla", "w"))
    f:write("---- MODULE LuaRun ----\nEXTENDS Integers, Sequences\n", config, "\nStates == <<\n",
        table.concat(states, ",\n"), "\n>>\nTraces == <<\n", table.concat(traces, ",\n"), "\n>>\n====\n")
    f:close()
    f = assert(io.open(dir .. "/names.txt", "w"))
    f:write(table.concat(names, "\n"), "\n")
    f:close()
    states, index, traces, names, cycles_in = {}, {}, {}, {}, 0
end

-- 動かし方 ------------------------------------------------------------------
local Sim = {}
Sim.__index = Sim

-- order: 同じ種類のものを処理する順。name=名前順、rev=逆順、rand=周期ごとに乱数。本番の pairs の順は決まっていない
-- delay: 転てつ器が転換にかかる周期数。その間の開通方向は不明にする
local function new_sim(order, delay)
    local sim = setmetatable({ order = order or "name", delay = delay or 2, occ = {}, K = {}, moving = {}, seq = {}, n = 0 }, Sim)
    sim.sw = load_config(SoyaBridge.new())
    sim.nt = sim.sw.nt
    -- Ntracs:process() を書き換えずに、pairs の順だけを決める
    for _, tbl in ipairs({ sim.nt.track, sim.nt.signal, sim.nt.switch }) do
        local keys = sorted_keys(tbl)
        setmetatable(tbl, { __pairs = function()
            local ks = { table.unpack(keys) }
            for i = 1, #ks do
                local j = (sim.order == "rev" and #ks + 1 - i) or (sim.order == "rand" and math.random(i, #ks)) or i
                if sim.order ~= "rev" or i < j then ks[i], ks[j] = ks[j], ks[i] end
            end
            local i = 0
            return function() i = i + 1; if ks[i] then return ks[i], rawget(tbl, ks[i]) end end
        end })
    end
    -- 在線は、車軸ではなく場面の表から与える
    for id, b in pairs(sim.sw.track_bridge) do b.is_in_axle = function() return sim.occ[id] or false end end
    if LAYOUT then for w, b in pairs(sim.sw.switch_bridge) do b.get_state = function() return sim.K[w] end end end
    -- 仮想方向分岐器の W は周期をまたいで残る。この周期に転換指令が通ったかどうかは、書き込みを見て調べる
    for w in pairs(virtual) do
        local x = sim.nt.switch[w]
        local move = x.move
        x.move = function(self, target, nt)
            local old = self.W
            self.W = nil
            move(self, target, nt)
            if self.W == nil then self.W = old else sim.wrote[w] = self.W end
        end
    end
    sim.wrote, sim.before, sim.locked = {}, {}, {}
    for w in pairs(virtual) do sim.before[w] = sim.nt.switch[w].W end
    for _, w in ipairs(switches) do if not virtual[w] then sim.K[w] = 0 end end
    sim:record()
    return sim
end

function Sim:record()
    local nt, hold = self.nt, {}
    local function add(owner, t)
        assert(R[owner] or set(openings)[owner], "予約の持ち主が進路ではない: " .. tostring(owner))
        hold[owner] = hold[owner] or {}
        if not set(hold[owner])[t] then table.insert(hold[owner], t) end
    end
    for _, id in ipairs(tracks) do
        local t = nt.track[id]
        if t.book == BookType.Start or t.book == BookType.RouteLock then add(t.relatedLever, id)
        else assert(t.book == BookType.NoBook or t.book == BookType.Temporary, "知らない予約種別") end
        if t.dests then for owner in pairs(t.dests) do add(owner, id) end
        elseif t.bookDest ~= BookType.NoBook then add(t.destRelatedLever, id) end -- 以前の Lua には dests がなく、着点の予約は一つだけ
        for owner in pairs(t.overRuns or {}) do add(owner, id) end -- 以前の Lua には overRuns がなく、RouteOver で持つ
    end
    local function pick(keys, f)
        local out = {}
        for _, k in ipairs(keys) do if f(nt.signal[k]) then out[#out + 1] = k end end
        return tset(out)
    end
    local occ = {}
    for _, t in ipairs(tracks) do if nt.track[t].short then occ[#occ + 1] = t end end
    -- ASR が落ちている間に、防護区間をすべて予約した周期があるか。仮の写し方(LockMeaning = "booked")で使う
    for _, r in ipairs(routes) do
        local mine, all = set(hold[r] or {}), true
        for _, t in ipairs(R[r].path) do all = all and mine[t] end
        if nt.signal[r].ASR then self.locked[r] = nil elseif all then self.locked[r] = true end
    end
    local text = "<<" .. table.concat({
        tset(occ),
        rec(switches, function(w) return q(P[virtual[w] and self.before[w] or self.nt.switch[w].K]) end),
        rec(sorted_keys(virtual), function(w) return q(P[nt.switch[w].W]) end),
        pick(routes, function(s) return s.input end),
        rec(routes, function(r) return hold[r] and tset(hold[r]) end),
        pick(routes, function(s) return not s.ASR end),
        pick(routes, function(s) return s.HR end),
        pick(routes, function(s) return s.HyR and not s.HR end),
        pick(autos, function(s) return s.HR end),
        rec(switches, function(w)
            local c = virtual[w] and (self.wrote[w] or 0) or nt.switch[w].W
            return c ~= 0 and q(P[c])
        end),
        tset(sorted_keys(self.locked)),
        tset((function()
            local out = {}
            for _, k in ipairs(openings) do
                local mine, all = set(hold[k] or {}), true
                for _, t in ipairs(nt.signal[k].overrunLock) do all = all and mine[t] end
                if all then out[#out + 1] = k end
            end
            return out
        end)()),
        pick(openings, function(s) return s.input == nil or s.input end), -- 以前の開通てこは入力を持たず、いつも反位である
    }, ",") .. ">>"
    if not index[text] then states[#states + 1] = text; index[text] = #states end
    self.seq[#self.seq + 1] = index[text]
end

-- n 周期進める
function Sim:run(n)
    for _ = 1, n or 1 do
        for w, k in pairs(self.K) do
            local want = self.nt.switch[w].W
            if self.moving[w] then
                self.moving[w].left = self.moving[w].left - 1
                if self.moving[w].left <= 0 then self.K[w] = self.moving[w].to; self.moving[w] = nil end
            elseif want ~= 0 and want ~= k and not (self.stuck and self.stuck[w]) then
                if self.delay == 0 then self.K[w] = want
                else self.K[w] = 0; self.moving[w] = { to = want, left = self.delay } end
            end
            for p in pairs(self.sw.switch_bridge[w].points) do self.sw.points[p].set(self.K[w]) end
        end
        self.wrote = {}
        for w in pairs(virtual) do self.before[w] = self.nt.switch[w].W end
        self.sw:before_process()
        self.sw:process(DELTA)
        self.n = self.n + 1
        self:record()
    end
end
function Sim:lever(id, v)
    self.nt.signal[id]:setInput(v, self.nt)
    -- 現場扱いの転てつ器(仮想方向分岐器を除く)は、てこを反位にする前に、現場で所定の向きに転換しておくものとする
    for _, x in ipairs(v and R[id] and R[id].s.switches or {}) do
        if site[x.switch] then self:hand(x.switch, x.target) end
    end
end
function Sim:hand(w, to)
    -- 鎖錠されている間は、転換できない(てっ査鎖錠を含む。判定は Lua の getWLR)。不明を経ずに直接切り替わることもある(転換=0)
    if self.K[w] == to or not self.nt.switch[w]:getWLR(self.nt) then return end
    if self.delay == 0 then self.K[w] = to; self.moving[w] = nil
    else self.K[w] = 0; self.moving[w] = { to = to, left = self.delay } end
end
function Sim:hr(r) return self.nt.signal[r].HR end
function Sim:until_hr(r, max)
    for _ = 1, max or 12 do if self:hr(r) then return true end self:run() end
    return self:hr(r)
end
-- 列車等を1区間ずつ進める。len は同時に在線する区間の最大数
function Sim:travel(r, len, each)
    local at = { R[r].start }
    for _, t in ipairs(R[r].path) do
        self.occ[t] = true; at[#at + 1] = t; self:run()
        while #at > (len or 1) do self.occ[table.remove(at, 1)] = nil; self:run() end
        if each then each() end
    end
    while #at > 1 do self.occ[table.remove(at, 1)] = nil; self:run() end
end
-- 内部の値(時素の経過時間を含む)が変わらなくなるまで待つ
function Sim:settle(max)
    local function snap()
        local out = { tostring(self.seq[#self.seq]) }
        for _, r in ipairs(routes) do
            local s = self.nt.signal[r]
            out[#out + 1] = table.concat({ s.timerTick, tostring(s.MSlR), tostring(s.TSSlR) }, "/")
        end
        for _, t in ipairs(tracks) do
            local x = self.nt.track[t]
            local dests = {}
            for _, k in ipairs(sorted_keys(x.dests or {})) do dests[#dests + 1] = k .. ":" .. x.dests[k].state .. ":" .. x.dests[k].timer end
            out[#out + 1] = x.book .. "/" .. tostring(x.relatedLever) .. "/" .. x.bookDest .. "/" .. tostring(x.destTimer) .. "/" .. table.concat(dests, "+")
        end
        return table.concat(out, ",")
    end
    local same, last = 0, snap()
    for _ = 1, max or 450 do
        self:run()
        local now = snap()
        same = now == last and same + 1 or 0
        last = now
        if same >= 4 then self.settled = true; return end
    end
end
function Sim:done(name)
    total, scenes = total + #self.seq - 1, scenes + 1
    traces[#traces + 1] = string.format("<<%s,<<%s>>>>", self.settled and "TRUE" or "FALSE", table.concat(self.seq, ","))
    names[#names + 1] = name
    cycles_in = cycles_in + #self.seq
    if #states >= CHUNK or cycles_in >= CYCLES then flush() end
end

-- 場面 ----------------------------------------------------------------------
-- 場面の名前は「種類 進路 条件」。同じ版の道具と設定なら、同じ記録になる。
-- 用語は CoreRequirements.tla に合わせる。名前の「現示」は、進行を指示する信号の現示(D-09)を指す
local turn = 0
local function my_turn() turn = turn + 1; return (turn - 1) % SHARDS == SHARD - 1 end
local function each_mode(name, modes, f)
    for _, m in ipairs(modes) do
        local full = string.format("%s 順=%s 転換=%d", name, m[1], m[2])
        if (not SCENE or full:find(SCENE, 1, true)) and my_turn() then
            math.randomseed(20261227)
            local sim = new_sim(m[1], m[2])
            f(sim, m)
            sim:done(full)
        end
    end
end
local ALL = { { "name", 2 }, { "rev", 2 }, { "rand", 0 } }
local ONE = { { "rand", 2 } }
local reached, unreached, targets = {}, {}, {}
for _, r in ipairs(routes) do if r:find(ONLY) then targets[#targets + 1] = r end end

for _, r in ipairs(targets) do
    local x = R[r]
    each_mode("単独で発点から着点まで走行 " .. r, ALL, function(s, m)
        s.occ[x.start] = true
        s:lever(r, true)
        if s:until_hr(r) then reached[r] = true end
        s:travel(r, m[1] == "rev" and 2 or 1)
        s:run(5)
        s.occ[x.path[#x.path]] = nil
        s:settle()
    end)
    each_mode("接近区間に在線なしで現示を取消し " .. r, ONE, function(s)
        s:lever(r, true); s:until_hr(r); s:run(3); s:lever(r, false); s:settle()
    end)
    each_mode("接近区間に在線ありで現示を取消し " .. r, ALL, function(s)
        for _, t in ipairs(x.s.approachTrack) do s.occ[t] = true end
        s.occ[x.start] = true
        s:lever(r, true); s:until_hr(r); s:run(3); s:lever(r, false); s:settle(700)
    end)
    each_mode("現示を取消した直後に進入 " .. r, ONE, function(s)
        s.occ[x.start] = true
        s:lever(r, true); s:until_hr(r); s:run(3); s:lever(r, false); s:run(3)
        s:travel(r, 1); s:run(5)
        s.occ[x.path[#x.path]] = nil
        s:settle()
    end)
    each_mode("現示を取消し、接近鎖錠の時素のあと再び反位、後退 " .. r, ONE, function(s)
        for _, t in ipairs(x.s.approachTrack) do s.occ[t] = true end
        s.occ[x.start] = true
        s:lever(r, true); s:until_hr(r); s:lever(r, false); s:run(2)
        s.occ[x.path[1]] = true; s:run(x.s.lockTime // DELTA + 5)
        s:lever(r, true); s:run(3); s.occ[x.path[1]] = nil
        s:run(5); s:settle(20)
    end)
    each_mode("現示を取消してすぐ反位 " .. r, ONE, function(s)
        for _, t in ipairs(x.s.approachTrack) do s.occ[t] = true end
        s:lever(r, true); s:until_hr(r)
        for i = 1, 4 do s:lever(r, false); s:run(i); s:lever(r, true); s:run(4) end
        s:settle()
    end)
    each_mode("現示中に別の列車等が防護区間に在線 " .. r, ONE, function(s)
        s:lever(r, true); s:until_hr(r)
        for _, t in ipairs(x.path) do s.occ[t] = true; s:run(3); s.occ[t] = nil; s:run(3) end
        s:settle()
    end)
    for _, need in ipairs(x.s.switches) do
        if not virtual[need.switch] then
            each_mode("現示中に転てつ器 " .. need.switch .. " が不明 " .. r, ONE, function(s)
                s.occ[x.start] = true
                s:lever(r, true); s:until_hr(r)
                s.stuck = { [need.switch] = true }
                s.K[need.switch] = 0; s:run(4)
                s.stuck = nil; s:run(6)
                s:lever(r, false); s:settle()
            end)
        end
    end
    for _, need in ipairs(x.s.switches) do
        if not virtual[need.switch] then
            each_mode("てこが反位のまま転てつ器 " .. need.switch .. " が接近鎖錠の時素より長く不明 " .. r, ONE, function(s)
                for _, t in ipairs(x.s.approachTrack) do s.occ[t] = true end
                s:lever(r, true); s:until_hr(r)
                s.stuck = { [need.switch] = true }
                s.K[need.switch] = 0; s:run(x.s.lockTime // DELTA + 5)
                s.stuck = nil; s:settle(20)
            end)
            break
        end
    end
    each_mode("後続の列車等が接近区間にいるまま進入 " .. r, ALL, function(s)
        for _, t in ipairs(x.s.approachTrack) do s.occ[t] = true end
        s.occ[x.start] = true
        s:lever(r, true); s:until_hr(r)
        for _, t in ipairs(x.path) do s.occ[t] = true; s:run() end
        s:run(10); s:settle(20)
    end)
    if #x.s.overrunLock > 0 then
        for _, wait in ipairs({ 1, x.s.overrunTime // DELTA + 2 }) do -- 過走防護の時素が残るうちと、切れたあと
            each_mode(string.format("過走して%d周期後に着点へ後退 %s", wait, r), ALL, function(s)
                local dest, over = x.path[#x.path], x.s.overrunLock[1]
                s.occ[x.start] = true
                s:lever(r, true); s:until_hr(r)
                for _, t in ipairs(x.path) do s.occ[t] = true; s:run() end
                s.occ[x.start] = nil
                for i = 1, #x.path - 1 do s.occ[x.path[i]] = nil end
                s:run(); s.occ[over] = true; s:run(); s.occ[dest] = nil; s:run(wait)
                s.occ[dest] = true; s:run(); s.occ[over] = nil; s:run(6)
                s.occ[dest] = nil; s:settle()
            end)
        end
    end
    if not set(x.s.signalTrack)[x.path[#x.path]] then -- 誘導
        local dest = x.path[#x.path]
        for _, first in ipairs(routes) do
            local f = R[first]
            if f.path[#f.path] == dest then
                each_mode("在線する着点へ誘導 " .. first .. " のあと " .. r, ALL, function(s)
                    s.occ[f.start] = true
                    s:lever(first, true); s:until_hr(first); s:travel(first, 1); s:run(5)
                    s.occ[x.start] = true
                    s:lever(r, true); s:until_hr(r, 20); s:run(10)
                    if s:hr(r) then s:travel(r, 1); s:run(5) end
                    s:settle()
                end)
            end
        end
        each_mode("予約がなく列車等がいる着点へ誘導 " .. r, ALL, function(s)
            s.occ[dest] = true; s.occ[x.start] = true
            s:lever(r, true); s:until_hr(r); s:run(3); s:travel(r, 1); s:run(5)
            s.occ[x.start] = true
            s:lever(r, true); s:until_hr(r, 20); s:settle()
        end)
    end
end

-- 関係のある進路の組: 区間か転てつ器を共有するもの
local function related(a, b)
    local s = set(R[a].path)
    s[R[a].start] = true
    if s[R[b].start] then return true end
    for _, t in ipairs(R[b].path) do if s[t] then return true end end
    local ws = {}
    for _, x in ipairs(R[a].s.switches) do ws[x.switch] = true end
    for _, x in ipairs(R[b].s.switches) do if ws[x.switch] then return true end end
    return false
end
local pairs_n = 0
for _, a in ipairs(targets) do
    for _, b in ipairs(routes) do
        if related(a, b) then
            pairs_n = pairs_n + 1
            local x = R[a]
            local dest = x.path[#x.path]
            each_mode("走行中に反位を続ける " .. a .. " に対して " .. b, ONE, function(s)
                s.occ[x.start] = true
                s:lever(a, true); s:until_hr(a)
                s:travel(a, 1, function() s:lever(b, true); s:run(2) end)
                for _ = 1, 3 do s:lever(b, true); s:run(3) end
                if a ~= b then s:lever(b, true) end
                s.occ[dest] = nil; s:run(8); s:settle(30)
            end)
            if a ~= b then
                -- 列車等が来ないまま、先の進路が予約し続ける。必要以上に鎖錠していれば、後の進路の転てつ器や現示が進まない (G-01、G-03)
                each_mode("先の進路を現示したまま " .. a .. " に対して " .. b, ONE, function(s)
                    s:lever(a, true); s:until_hr(a); s:lever(b, true); s:run(8); s:settle(30)
                end)
                each_mode("先のてこを定位に戻して後へ替える " .. a .. " から " .. b, ONE, function(s)
                    s:lever(a, true); s:until_hr(a); s:lever(b, true); s:run(4)
                    s:lever(a, false); s:run(6); s:settle(30)
                end)
                if a < b then
                    each_mode("同時に反位 " .. a .. " と " .. b, ONE, function(s)
                        s:lever(a, true); s:lever(b, true); s:run(12); s:settle(20)
                    end)
                end
                if R[b].start == dest then
                    each_mode("着いた列車等が続けて出発 " .. a .. " から " .. b, ONE, function(s)
                        s.occ[x.start] = true
                        s:lever(a, true); s:until_hr(a); s:travel(a, 1); s:run(3)
                        s:lever(b, true); s:until_hr(b); s:travel(b, 1); s:run(3); s:settle(30)
                    end)
                end
            end
        end
    end
end

-- 運転方向てこ: 仮想方向分岐器を使う進路と、両端の運転方向てこの組合せ
for _, r in ipairs(targets) do
    local uses = false
    for _, x in ipairs(R[r].s.switches) do uses = uses or virtual[x.switch] end
    if uses then
        for _, d in ipairs(directions) do
            for _, v in ipairs({ false, true }) do
                for _, stay in ipairs({ false, true }) do
                    each_mode(string.format("現示中に運転方向てこ %s を%s%s %s", d, v and "反位" or "定位",
                        stay and "(現示の前から発点に在線)" or "", r), ALL, function(s)
                        if stay then s.occ[R[r].start] = true end
                        s:lever(r, true); s:until_hr(r); s:run(2)
                        s:lever(d, v); s:run(6)
                        s:lever(r, false); s:run(6); s:settle()
                    end)
                end
                each_mode(string.format("単線区間を走行中に運転方向てこ %s を%s %s", d, v and "反位" or "定位", r), ALL,
                    function(s)
                        s.occ[R[r].start] = true
                        s:lever(r, true); s:until_hr(r)
                        s:travel(r, 1, function() s:lever(d, v); s:run(4) end)
                        s.occ[R[r].path[#R[r].path]] = nil; s:settle()
                    end)
            end
        end
    end
end

-- 開通てこ: 予約の前後と、区間を過走余裕に使う進路との組合せ
for _, k in ipairs(openings) do
    each_mode("開通てこを反位にして戻す " .. k, ALL, function(s)
        s:lever(k, true); s:run(8); s:lever(k, false); s:run(4)
        s:lever(k, true); s:settle()
    end)
    for _, r in ipairs(targets) do
        local x = R[r]
        for _, first in ipairs({ true, false }) do
            each_mode(string.format("開通てこ %s を%s反位にして走行 %s", k, first and "先に" or "後から", r), ALL, function(s)
                s.occ[x.start] = true
                if first then s:lever(k, true); s:run(8) end
                s:lever(r, true); s:run(8)
                if not first then s:lever(k, true); s:run(4) end
                s:lever(k, false); s:run(4)
                if s:hr(r) then s:travel(r, 1); s:run(5); s.occ[x.path[#x.path]] = nil end
                s:settle()
            end)
        end
    end
end

-- 閉路鎖錠: 区間に列車等がいるまま反位にし、あとから空ける。現示のあとに在線しても、停止にはならない
for _, r in ipairs(targets) do
    for _, t in ipairs(R[r].s.closingTrack or {}) do
        each_mode("閉路鎖錠の区間 " .. t .. " に在線 " .. r, ALL, function(s)
            s.occ[t] = true; s:lever(r, true); s:run(8)
            s.occ[t] = nil; s:run(8); s.occ[t] = true; s:run(3); s.occ[t] = nil; s:settle()
        end)
    end
end

-- 乱数。sane は、列車等が現示に従って1区間ずつ動く。free は、在線が脈絡なく変わる(要求は在線の動き方を限っていない)
local function random_scene(kind, seed, cycles)
    local only = SCENE and SCENE:match("種=(%d+)")
    if SCENE and tostring(seed) ~= only or not my_turn() then return end
    math.randomseed(seed)
    local function any(xs) return xs[math.random(#xs)] end
    local s = new_sim("rand", math.random(0, 3))
    -- 一つの進路の近くに絞ると、競合が起きやすい
    local center, near, area = any(targets), {}, {}
    for _, r in ipairs(routes) do
        if related(center, r) or (kind == "sane" and math.random(4) == 1) then
            near[#near + 1] = r; area[R[r].start] = true
            for _, t in ipairs(R[r].path) do area[t] = true end
        end
    end
    area = sorted_keys(area)
    local trains = {}
    for _ = 1, cycles do
        local dice = math.random(12)
        if dice <= 3 then s:lever(any(near), true)
        elseif dice == 4 then s:lever(any(near), false)
        elseif dice == 5 and #openings > 0 then s:lever(any(openings), math.random(2) == 1)
        elseif dice == 5 and math.random(3) == 1 then if #directions > 0 then s:lever(any(directions), math.random(2) == 1) end
        elseif dice == 6 and math.random(4) == 1 then
            local w = #switches > 0 and any(switches)
            if site[w] and math.random(2) == 1 then s:hand(w, math.random(2) * 2 - 3)
            elseif w and not virtual[w] then s.K[w] = 0; s.moving[w] = nil end
        elseif kind == "free" and dice <= 9 then
            local t = any(area)
            s.occ[t] = (not s.occ[t] and math.random(2) == 1) or nil
        elseif kind == "sane" then
            if dice == 7 and #trains < 3 then
                local t = R[any(near)].start
                if not s.occ[t] then trains[#trains + 1] = { at = { t }, todo = {} }; s.occ[t] = true end
            elseif #trains > 0 then
                local i = math.random(#trains)
                local v = trains[i]
                if #v.at > 1 and math.random(2) == 1 then s.occ[table.remove(v.at, 1)] = nil
                elseif #v.todo > 0 then
                    local t = v.todo[1]
                    if not s.occ[t] then table.remove(v.todo, 1); v.at[#v.at + 1] = t; s.occ[t] = true end
                else
                    local go = {}
                    for _, r in ipairs(near) do if R[r].start == v.at[#v.at] and s:hr(r) then go[#go + 1] = r end end
                    if #go > 0 and #v.at == 1 then v.todo = { table.unpack(R[any(go)].path) }
                    elseif math.random(20) == 1 then
                        for _, t in ipairs(v.at) do s.occ[t] = nil end
                        table.remove(trains, i)
                    end
                end
            end
        end
        s:run()
    end
    local full = string.format("乱数(%s) 種=%d 中心=%s", kind == "sane" and "現示に従う列車等" or "在線も自由", seed, center)
    if not SCENE or full:find(SCENE, 1, true) then s:done(full) end
end
local N = SCENE and 120 or QUICK and 4 or LAYOUT and 30 or 120
for i = 1, N do random_scene("sane", 1000 + i, 300) end
for i = 1, N do random_scene("free", 5000 + i, 300) end
flush()

for _, r in ipairs(targets) do if not reached[r] then unreached[#unreached + 1] = r end end
print(string.format("%s: 進路 %d、自動信号 %d、軌道回路 %d、転てつ器 %d(うち仮想方向分岐器 %d)", LAYOUT and opts.layout or "本番", #routes, #autos, #tracks,
    #switches, #sorted_keys(virtual)))
print(string.format("  場面 %d、周期 %d、関係のある進路の組 %d", scenes, total, pairs_n))
if not SCENE and SHARDS == 1 and #unreached > 0 then print("  単独で、警戒信号を除く進行を指示する信号を現示しなかった進路: " .. table.concat(unreached, ",")) end
