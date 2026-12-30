-- onTick 1回にかかる時間を測る。合否は出さない道具で、フルテストには含めない。
--
-- 実行(リポジトリルートから。先に pnpm build で res/*.lua を作る):
--   lua tests/heavy/measure_tick.lua [対象=source|<minify後の.lua>] [列車の本数=8] [測る周期数=2000] [--profile] [--trace=<出力先>]
--     source    : script.lua をそのまま読む(--profile が使える)
--     --profile : 関数ごとの時間の割合を出す(命令数の間隔で標本を取る。時間そのものは遅くなる)
--     --trace   : server への呼び出しを書き出す。2つの版で同じ結果になるかを比べるため(pairs の順をキー順に固定する)
--
-- 場面: 4両編成(1両あたり車軸2)の列車が、エリアの隣接関係に沿って約 80 km/h で走る。
-- 全部の信号機・軌道回路・転てつ器のペインタブルを持つ駅側のビークル6台、ゲーム内CTC卓1台、Web CTC(応答は次の tick)。
-- ARC は起動。転てつ器の実位置(K)は、書き込まれた要求(W)に従う。
-- server の呼び出しは何もしないスタブなので、測るのは Lua の計算だけ(ゲーム本体の API の処理時間は含まない)。
package.path = "./?.lua;" .. package.path

local target, trains, cycles = "source", 8, 2000
local profile, trace_path = false, nil
do
    local pos = 0
    for _, a in ipairs(arg) do
        if a == "--profile" then
            profile = true
        elseif a:match("^%-%-trace=") then
            trace_path = a:sub(9)
        else
            pos = pos + 1
            if pos == 1 then target = a elseif pos == 2 then trains = tonumber(a) else cycles = tonumber(a) end
        end
    end
end
local CARS, AXLES_PER_CAR, WARMUP = 4, 2, 300
local CAR_LENGTH, BOGIE_DISTANCE, SPEED = 18, 12, 22 -- m, m, m/s

local rnd_state = 12345
local function rnd(n)
    rnd_state = (rnd_state * 1103515245 + 12345) & 0x7fffffff
    return (rnd_state >> 8) % n + 1
end

---------------------------------------------------------------- 路線の形を読む
local areas, signal_names, track_names, point_names, point_switch = {}, {}, {}, {}, {}
local ctc_layout, ctc_encode
do
    server, property = {}, {}
    local sw = require("src.n_tracs_soyabridge.soya_bridge").new()
    require("res.area_track")(sw)
    require("res.signal")(sw)
    require("res.switch")(sw)
    for id, a in pairs(sw.areas) do
        local x, z = 0, 0
        for _, v in ipairs(a.vertexs) do x, z = x + v.x, z + v.z end
        areas[id] = { x = x / #a.vertexs, z = z / #a.vertexs, left = a.leftAreaIds, right = a.rightAreaIds }
    end
    -- 方向てこと開通てこは現示を持たないので、ペインタブルを置かない
    for name, s in pairs(sw.nt.signal) do
        if s.aspect then signal_names[#signal_names + 1] = name end
    end
    for name in pairs(sw.nt.track) do track_names[#track_names + 1] = name end
    for name, p in pairs(sw.points) do
        point_names[#point_names + 1] = name
        point_switch[name] = p.switchName
    end
    table.sort(signal_names)
    table.sort(track_names)
    table.sort(point_names)
    ctc_layout = require("res.ctc_layout")
    ctc_encode = require("src.n_tracs_soyabridge.game_ctc").encode
    for name in pairs(package.loaded) do
        if name:match("^src%.") or name:match("^res%.") then package.loaded[name] = nil end
    end
end

---------------------------------------------------------------- 列車の経路
local area_ids = {}
for id in pairs(areas) do area_ids[#area_ids + 1] = id end
table.sort(area_ids)

-- エリアの重心をつないだ折れ線を、行き止まりで折り返しながら伸ばす
local function new_path()
    local start = area_ids[rnd(#area_ids)]
    return { nodes = { start }, dist = { 0 }, side = rnd(2) == 1 and "right" or "left", visited = start }
end
local function extend(path, length)
    while path.dist[#path.dist] < length do
        local last = path.nodes[#path.nodes]
        local next_ids = areas[last][path.side]
        if #next_ids == 0 then
            path.side = path.side == "right" and "left" or "right"
            next_ids = areas[last][path.side]
        end
        local id = next_ids[rnd(#next_ids)]
        local d = math.sqrt((areas[id].x - areas[last].x) ^ 2 + (areas[id].z - areas[last].z) ^ 2)
        path.nodes[#path.nodes + 1] = id
        path.dist[#path.dist + 1] = path.dist[#path.dist] + math.max(d, 0.01)
    end
end
local function position(path, s)
    local lo, hi = 1, #path.dist
    while hi - lo > 1 do
        local mid = (lo + hi) // 2
        if path.dist[mid] <= s then lo = mid else hi = mid end
    end
    local a, b = areas[path.nodes[lo]], areas[path.nodes[hi]]
    local t = (s - path.dist[lo]) / (path.dist[hi] - path.dist[lo])
    return a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t
end

---------------------------------------------------------------- ビークル
local vehicles, moving = {}, {}
local next_vehicle = 0
local function add_vehicle(signs, buttons, extra)
    next_vehicle = next_vehicle + 1
    local v = extra or {}
    v.components = { components = { signs = signs, buttons = buttons } }
    v.dials = v.dials or {}
    v.pos = v.pos or {}
    vehicles[next_vehicle] = v
    return v
end

for t = 1, trains do
    local train = { path = new_path(), s = CARS * CAR_LENGTH + 1, cars = {} }
    -- ARC指令値: 運行番号2桁、上下線1桁、種別2桁、行先の駅と番線2桁
    local arc = t * 100000 + (t % 2 + 1) * 10000 + 1000 + (2 + rnd(5) - 1) * 10
    for c = 1, CARS do
        local signs = {}
        for a = 1, AXLES_PER_CAR do
            signs[a] = { name = "TRAIN" .. a, pos = { x = a, y = 0, z = 0 } }
        end
        local v = add_vehicle(signs, {}, { train = train })
        for a = 1, AXLES_PER_CAR do
            v.pos[a] = { 0, 0 }
            v.dials["TRAIN" .. a .. "_ARC"] = { value = (c == 1 and a == 1) and arc or 0 }
        end
        train.cars[c] = v
    end
    moving[#moving + 1] = train
end

local function place(train)
    extend(train.path, train.s + 1)
    for c, v in ipairs(train.cars) do
        for a = 1, AXLES_PER_CAR do
            local s = train.s - (c - 1) * CAR_LENGTH - (a - 1) * BOGIE_DISTANCE
            v.pos[a][1], v.pos[a][2] = position(train.path, math.max(s, 0))
        end
    end
end
for _, train in ipairs(moving) do place(train) end

local STATIONS = 6
local station_signs, station_buttons = {}, {}
for i = 1, STATIONS do
    station_signs[i], station_buttons[i] = {}, { { name = "N-TRACS RESET" } }
end
local function deal(names, button_suffix)
    for i, name in ipairs(names) do
        local k = (i - 1) % STATIONS + 1
        table.insert(station_signs[k], { name = name, pos = { x = 0, y = 0, z = 0 } })
        for _, suffix in ipairs(button_suffix or {}) do
            table.insert(station_buttons[k], { name = name .. suffix })
        end
    end
end
deal(signal_names, { "_ARC" })
deal(track_names, { "_ARC_L" })
deal(point_names)
for i = 1, STATIONS do
    add_vehicle(station_signs[i], station_buttons[i], { station = true })
end

-- ゲーム内CTC卓: 版だけ一致させ、要求は何も押さない
local desk = add_vehicle({}, { { name = "Activate CTC" } })
for i, channel in ipairs(ctc_layout[3]) do
    local word = 0
    if i == 1 then
        for _, f in ipairs(channel[2]) do
            if f[1] == "version" then word = word | ctc_layout[1] << (f[3] - 1) end
        end
    end
    desk.dials[channel[1]] = { value = ctc_encode(word) }
end

---------------------------------------------------------------- Stormworks のスタブ
local switch_k = {}
local ZERO = { value = 0 }
local K_DIALS = { [1] = { value = 1 }, [-1] = { value = -1 }, [0] = ZERO }
local trace_buffer = {}
local pending_http

local function record(...)
    if trace_path then trace_buffer[#trace_buffer + 1] = table.concat({ ... }, " ") end
end

local stub = {
    getVehicleComponents = function(id) return vehicles[id].components, true end,
    getVehiclePos = function(id, x)
        local p = vehicles[id].pos[x or 1]
        return p or ZERO, true
    end,
    getVehicleDial = function(id, name)
        local v = vehicles[id]
        local d = v.dials[name]
        if d then return d, true end
        if v.station and name:sub(-1) == "K" then
            local switch = point_switch[name:sub(1, -2)]
            if switch then return K_DIALS[switch_k[switch] or 1], true end
        end
        return ZERO, false
    end,
    setVehicleKeypad = function(id, name, value)
        if name:sub(-1) == "W" then switch_k[name:sub(1, -2)] = value end
        if trace_path then record(id, name, value and string.format("%.14g", value) or "nil") end
    end,
    setVehicleBattery = function() end,
    getPlayers = function() return {} end,
    getTimeMillisec = function() return 0 end,
    getMapID = function() return 1 end,
    httpGet = function(port, request)
        pending_http = { port, request }
        record("http", request)
    end,
}
server = setmetatable(stub, { __index = function() return function() end end })
property = { checkbox = function(_, default) return default end }
matrix = { position = function(m) return m[1] or 0, 0, m[2] or 0 end }
debug.log = function() end

if trace_path then
    -- pairs の順は実行のたびに変わり、Core や ARC の結果もそれで変わることがある。比べるために、キーの順に固定する
    local raw_next, raw_pairs = next, pairs
    pairs = function(t)
        local keys = {}
        for k in raw_pairs(t) do keys[#keys + 1] = k end
        table.sort(keys, function(a, b)
            if type(a) == type(b) and (type(a) == "number" or type(a) == "string") then return a < b end
            return type(a) < type(b)
        end)
        local i = 0
        return function()
            local k
            repeat
                i = i + 1
                k = keys[i]
            until k == nil or t[k] ~= nil
            if k ~= nil then return k, t[k] end
        end
    end
    next = raw_next
end

if target == "source" then
    local original = dofile
    dofile = function(name)
        if name:match("%.lua$") then return original(name) end
        return original((name:gsub("%.", "/")) .. ".lua")
    end
    original("script.lua")
else
    assert(loadfile(target))()
end

onCreate(false)
g_savedata.webCtc = true
for id = 1, next_vehicle do onVehicleLoad(id) end

---------------------------------------------------------------- 実行
local samples = {}
local function hook()
    local info = debug.getinfo(2, "nS")
    if info then
        local key = info.short_src .. ":" .. info.linedefined .. " " .. (info.name or "?")
        samples[key] = (samples[key] or 0) + 1
    end
end

local times = { {}, {}, {}, {}, {}, {} }
local trace_file = trace_path and assert(io.open(trace_path, "w"))
local clock = os.clock
local allocated, phase_kb = 0, { 0, 0, 0, 0, 0, 0 }

for tick = 1, (WARMUP + cycles) * 6 do
    local phase = (tick - 1) % 6 + 1
    if phase == 1 then
        for _, train in ipairs(moving) do
            train.s = train.s + SPEED * 0.1
            place(train)
        end
    end
    local measuring = tick > WARMUP * 6
    if measuring and profile then debug.sethook(hook, "", 200) end
    local before_kb = collectgarbage("count")
    local t0 = clock()
    onTick(1)
    if pending_http then
        local p = pending_http
        pending_http = nil
        httpReply(p[1], p[2], "N-TRACS for Stormworks/1")
    end
    local t1 = clock()
    if profile then debug.sethook() end
    if measuring then
        times[phase][#times[phase] + 1] = (t1 - t0) * 1000
        local kb = math.max(collectgarbage("count") - before_kb, 0)
        allocated = allocated + kb
        phase_kb[phase] = phase_kb[phase] + kb
    end
    if trace_file then
        -- tick の中の呼び出し順は問わないので、並べ替えて比べる
        table.sort(trace_buffer)
        trace_file:write(tick, "\n", table.concat(trace_buffer, "\n"), "\n")
        trace_buffer = {}
    end
end
if trace_file then trace_file:close() end

-- script.lua の onTick の段に合わせる
local PHASES = { "1 読取、卓の要求", "2 在線検知の前半", "3 在線検知の後半と入力", "4 Core、コールバック、ARC", "5 車両と卓へ配信", "6 Web CTC へ送信" }
local function stats(list)
    table.sort(list)
    local sum = 0
    for _, v in ipairs(list) do sum = sum + v end
    return sum / #list, list[math.ceil(#list * 0.99)], list[math.ceil(#list * 0.999)], list[#list]
end

print(string.format("対象 %s / 列車 %d本(車軸 %d) / ビークル %d台 / %d周期",
    target, trains, trains * CARS * AXLES_PER_CAR, next_vehicle, cycles))
print("tick の種類            平均ms   99%ms  99.9%ms   最大ms  確保KB")
local all = {}
for i = 1, 6 do
    for _, v in ipairs(times[i]) do all[#all + 1] = v end
    local mean, p99, p999, max = stats(times[i])
    print(string.format("%-24s %7.3f %7.3f %7.3f %7.3f %7.1f", PHASES[i], mean, p99, p999, max, phase_kb[i] / cycles))
end
print(string.format("%-24s %7.3f %7.3f %7.3f %7.3f", "全 tick", stats(all)))
print(string.format("1周期(6 tick)あたりの確保 %.1f KB", allocated / cycles))

if profile then
    local list, total = {}, 0
    for k, v in pairs(samples) do
        list[#list + 1] = { k, v }
        total = total + v
    end
    table.sort(list, function(a, b) return a[2] > b[2] end)
    print("関数ごとの割合(関数の中だけ。呼び出し先は含まない)")
    for i = 1, math.min(#list, 30) do
        print(string.format("%5.1f%%  %s", list[i][2] / total * 100, list[i][1]))
    end
end
