-- CTCビークルのマイコンの Lua を、main.sw-net と同じ順につないで動かす。tests/ctc_vehicle.test.js が使う。
-- 使い方: lua tests/ctc_vehicle_sim.lua <場面のファイル> <scripts のフォルダー> <画面の数>
-- 場面のファイルは、{ {ticks = 数, send = {30bitの値...} または raw = {数値...}, press = {[駅] = {ビット...}}, draw = 真偽}... } を返す Lua
-- 信号の遅れは再現しない(1 tick の中で、受信から送信まで順に評価する)
local GameCtc = require("src.n_tracs_soyabridge.game_ctc") -- 符号化は、アドオン側の本物を使う

local scenes, dir, count = dofile(arg[1]), arg[2], tonumber(arg[3])

local function node(name)
    local self = { numbers = {}, bools = {}, inputs = { numbers = {}, bools = {} } }
    local color
    local env = {
        math = math, string = string, table = table, pairs = pairs, ipairs = ipairs, type = type,
        input = {
            getNumber = function(c) return self.inputs.numbers[c] or 0 end,
            getBool = function(c) return self.inputs.bools[c] or false end,
        },
        output = {
            -- 複合信号の数値は float32
            setNumber = function(c, v) self.numbers[c] = ("f"):unpack(("f"):pack(v)) end,
            setBool = function(c, v) assert(type(v) == "boolean") self.bools[c] = v end,
        },
        screen = {
            setColor = function(r, g, b) color = ("%02x%02x%02x"):format(r, g, b) end,
            drawClear = function() self.frame, self.calls = {}, 0 for i = 0, 160 * 96 - 1 do self.frame[i] = color end end,
            drawRectF = function(x, y, w, h)
                self.calls = self.calls + 1
                assert(x >= 0 and y >= 0 and w > 0 and h > 0 and x + w <= 160 and y + h <= 96, name .. ": 画面の外")
                for j = y, y + h - 1 do for i = x, x + w - 1 do self.frame[j * 160 + i] = color end end
            end,
        },
    }
    assert(loadfile(dir .. "/" .. name .. ".lua", "t", env))()
    self.env = env
    return self
end

local link, screens, requests, indicators = node("link"), {}, {}, {}
for i = 1, count do screens[i] = node("screen_" .. i) end
for i = 1, 5 do requests[i], indicators[i] = node("request"), node("indicator_ctc_r0" .. i + 1) end

local clock = 0
for index, scene in ipairs(scenes) do
    for tick = 1, scene.ticks do
        clock = clock + 1
        for c, v in ipairs(scene.send or {}) do
            -- beat(CTC_S01 の bit17)は、6 tick ごとに反転させる
            if c == 1 and not scene.stop then v = v ~ (clock // 6 % 2) << 16 end
            link.inputs.numbers[c] = GameCtc.encode(v)
        end
        for c, v in pairs(scene.raw or {}) do link.inputs.numbers[c] = v end
        link.env.onTick()
        for _, s in ipairs(screens) do
            s.inputs = { numbers = link.numbers, bools = link.bools }
            s.env.onTick()
        end
        for i, r in ipairs(requests) do
            r.inputs.bools = { [32] = link.bools[1] }
            for _, bit in ipairs(scene.press and scene.press[i] or {}) do r.inputs.bools[bit] = true end
            r.env.onTick()
        end
        for _, r in ipairs(indicators) do
            r.inputs = { numbers = link.numbers, bools = link.bools }
            r.env.onTick()
        end
        if scene.trace then
            local out = {}
            for i, r in ipairs(requests) do out[i] = select(2, GameCtc.decode(r.numbers[1])) end
            print("dial", index, tick, table.concat(out, " "))
        end
    end
    local b = link.bools
    print("status", index, tostring(b[1]), tostring(b[2]), tostring(b[3]), tostring(b[4]), select(2, GameCtc.decode(link.numbers[32])))
    local lit = {}
    for i, r in ipairs(indicators) do
        local w = 0
        for bit = 1, 30 do if r.bools[bit] then w = w | 1 << bit - 1 end end
        lit[i] = w
    end
    print("lit", index, table.concat(lit, " "))
    if scene.draw then
        for i, s in ipairs(screens) do
            s.env.onDraw()
            print("frame", index, i, s.calls, table.concat(s.frame, "", 0))
        end
    end
end
