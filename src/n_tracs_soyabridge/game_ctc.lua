-- ゲーム内CTC卓との通信。仕様は Claude Doc「ゲーム内CTC 通信仕様」。
-- 卓は表示と要求入力だけを受け持ち、要求のラッチ、版の照合、操作権の管理はここで行う。
-- チャンネルの割り当てと窓は res/ctc_layout.lua(res/ctc_layout.json から生成)。

local NtracsObject = require("src.n_tracs_core.n_tracs_object")
local SetRoute = require("src.n_tracs_core.switch.set_route")

local DESK_BUTTON = "Activate CTC"
local RELEASE_BUTTON = "Release CTC"

-- 1チャンネル30bitと float32 の変換。Teinishi氏「Stormworks 数値信号に30ビット詰め込む話」のとおり
local function encode(n)
    local x = ('f'):unpack(('I3B'):pack(n & 16777215, 66 + 128 * (n >> 29 & 1) + (n >> 24 & 31)))
    return x
end

local function decode(x)
    local b, a = ('I3B'):unpack(('f'):pack(x))
    local v = 66 <= a and a <= 126 or 194 <= a and a <= 254
    return v, v and (a - 66 >> 2 & 32 | a - 66 & 31) << 24 | b or 0
end

local function bit(b)
    return b and 1 or 0
end

local SWITCH_K = { [SetRoute.Normal] = 1, [SetRoute.Reverse] = 2 }

---@class CtcDesk
---@field auto boolean 版の一致を最初に確認したときに、操作権を自動で取る(発見時にほかの卓がなかった)
---@field readable boolean 部品の値を一度でも読めたか
---@field pressed table<string, boolean>|nil ARCとトークンの要求で、前回1だったもの(押した瞬間だけ反映する)

---@class GameCtc:NtracsObject
---@field desks table<number, CtcDesk> key: vehicle_id
---@field owner number|nil 操作権を持つ卓の vehicle_id
local GameCtc = {}

GameCtc.encode = encode
GameCtc.decode = decode

---@param sw SoyaBridge
---@param layout table res/ctc_layout.lua
---@return GameCtc
function GameCtc.new(sw, layout)
    local self = NtracsObject.create_instance({}, GameCtc)
    self.name = "GameCtc"
    self.sw = sw
    self.version = layout[1]
    self.tx = layout[2]
    self.rx = layout[3]
    self.desks = {}
    self.owner = nil
    self.beat = 0
    self.window = 0
    self.windows = {}
    self.window_fields = {}
    self.words, self.control = {}, {}
    self.encoded, self.encoded_owner = {}, {}
    for i = 1, #self.tx do self.encoded[i], self.encoded_owner[i] = {}, {} end
    for i, levers in ipairs(layout[4]) do
        local set = {}
        for _, lever in ipairs(levers) do set[lever] = true end
        self.windows[i] = set
    end
    return self
end

-- 卓の発見と操作権 -----------------------------------------------------------

---ビークルを読み込んだとき(と再走査したとき)に呼ぶ
---@param vehicle_id number
---@param is_desk boolean 起動ボタンを持つか
function GameCtc:load_vehicle(vehicle_id, is_desk)
    if not is_desk then
        self:despawn_vehicle(vehicle_id)
    elseif not self.desks[vehicle_id] then
        -- 1台目だけは、自動で操作できるようにする
        local alone = next(self.desks) == nil
        self.desks[vehicle_id] = { auto = alone, readable = false }
    end
end

---@param vehicle_id number
function GameCtc:despawn_vehicle(vehicle_id)
    self.desks[vehicle_id] = nil
    if self.owner == vehicle_id then self.owner = nil end
end

---卓のチャンネルを読む
---@return boolean read 部品の値を取得できたか
---@return boolean valid decode できたか
---@return integer value
local function read_channel(vehicle_id, name)
    local dial, ok = server.getVehicleDial(vehicle_id, name)
    if not (ok and dial) then return false, false, 0 end
    local valid, value = decode(dial.value)
    return true, valid, value
end

---卓の版が一致するかを読む
---@return boolean read
---@return boolean matched
function GameCtc:check_version(vehicle_id)
    local rx = self.rx[1]
    local read, valid, value = read_channel(vehicle_id, rx[1])
    if not (read and valid) then return read, false end
    for _, f in ipairs(rx[2]) do
        if f[1] == "version" then
            return true, (value >> (f[3] - 1)) & ((1 << f[4]) - 1) == self.version
        end
    end
    return true, false
end

---@param vehicle_id number
---@param button_name string
function GameCtc:on_button(vehicle_id, button_name)
    local desk = self.desks[vehicle_id]
    if not desk then return end
    if button_name == DESK_BUTTON and self.owner == nil then
        local _, matched = self:check_version(vehicle_id)
        if matched then
            self.owner = vehicle_id
            desk.auto = false
        end
    elseif button_name == RELEASE_BUTTON and self.owner == vehicle_id then
        self.owner = nil
    end
end

-- 要求の処理 ----------------------------------------------------------------

---操作権を持つ卓の、区域のチャンネル1個分の要求を反映する
---@param fields table[]
---@param value integer
---@param pressed table<string, boolean> 前回1だったARCとトークンの要求
function GameCtc:apply_channel(fields, value, pressed)
    local nt = self.sw.nt
    local reset = false
    for _, f in ipairs(fields) do
        if f[1] == "reset" and (value >> (f[3] - 1)) & 1 == 1 then reset = true end
    end
    -- 毎周期通るので、作業表は要求があるときだけ作る
    local switches, cancels, arc
    for _, f in ipairs(fields) do
        local kind, id = f[1], f[2]
        local on = (value >> (f[3] - 1)) & 1 == 1
        if kind == "signal.request" then
            -- reset はその区域の全信号の要求を取り消し、同じサンプルの request より優先する
            if reset then
                cancels = cancels or {}
                table.insert(cancels, id)
            elseif on then
                nt:get_signal(id):setInput(true, nt)
            end
        elseif on and (kind == "switch.request_normal" or kind == "switch.request_reverse") then
            -- 両方が1なら、両方を無視する。false は「両方」の印
            local target = kind == "switch.request_normal" and SetRoute.Normal or SetRoute.Reverse
            switches = switches or {}
            if switches[id] == nil then switches[id] = target else switches[id] = false end
        elseif kind == "arc.request_start" or kind == "arc.request_stop" or kind == "token.clear" then
            -- 押している間は1が続くので、0から1になったときだけ反映する
            local key = f.key
            if not key then
                key = kind .. "." .. id
                f.key = key
            end
            if on and not pressed[key] then
                if kind == "token.clear" then
                    -- 走行中の持ち主からは外さない(force はチャットコマンドだけ)
                    if self.sw.arc then self.sw.arc:release(id) end
                else
                    -- 起動と停止が同時なら、両方を無視する
                    local run = kind == "arc.request_start"
                    arc = arc or {}
                    if arc[id] == nil then arc[id] = run else arc[id] = -1 end
                end
            end
            pressed[key] = on
        end
    end
    if cancels then self.sw:cancel_levers(cancels) end
    if arc and self.sw.arc then
        for id, run in pairs(arc) do
            if run ~= -1 then self.sw:set_arc_running(id, run) end
        end
    end
    -- 転てつ機の要求はラッチしない。在線中・鎖錠中の要求は、反映するときに Core が破棄する
    if switches then
        for id, target in pairs(switches) do
            if target then self.sw:request_switch(id, target) end
        end
    end
end

---操作用チャンネルを読む。6tick周期で呼ぶ
function GameCtc:receive()
    for vehicle_id, desk in pairs(self.desks) do
        local read, matched = self:check_version(vehicle_id)
        if read then
            desk.readable = true
        elseif desk.readable then
            -- 読み取れなくなった卓は、操作権を失う。読めるようになったら、新しく発見した卓として扱う
            desk.readable = false
            desk.auto = false
            if self.owner == vehicle_id then self.owner = nil end
            local alone = true
            for other_id, other in pairs(self.desks) do
                if other_id ~= vehicle_id and other.readable then alone = false end
            end
            desk.auto = alone
        end
        if matched and desk.auto then
            desk.auto = false
            if self.owner == nil then self.owner = vehicle_id end
        end
        if matched and self.owner == vehicle_id then
            for i = 2, #self.rx do
                local channel = self.rx[i]
                local r, valid, value = read_channel(vehicle_id, channel[1])
                if r and valid then
                    desk.pressed = desk.pressed or {}
                    self:apply_channel(channel[2], value, desk.pressed)
                end
            end
        end
    end
end

-- 状態の送信 ----------------------------------------------------------------

---表示用フィールドの値。control は卓ごとに違うので、ここでは 0 を返す
---@param kind string
---@param id string
---@param width integer
---@param window {index: integer, train: integer, state: integer}
---@return integer
function GameCtc:value(kind, id, width, window)
    local sw, nt = self.sw, self.sw.nt
    if kind == "track.short" then
        return bit(nt:get_track(id):is_short())
    elseif kind == "track.locked" then
        return bit(nt:get_track(id):is_locked(true))
    elseif kind == "switch.k" then
        return SWITCH_K[nt:get_switch(id):getRealRoute()] or 0
    elseif kind == "signal.input" then
        return bit(nt:get_signal(id):getInput())
    elseif kind == "signal.aspect" then
        -- 幅3は 0〜4、幅2は 0〜3
        return math.min(math.floor(nt:get_signal(id).aspect or 0), width == 3 and 4 or 3)
    elseif kind == "signal.proceed" then
        return bit((nt:get_signal(id).aspect or 0) > 0)
    elseif kind == "arc.running" or kind == "arc.deadlock" or kind == "arc.stalled" then
        local station = sw.arc and sw.arc:get_station(id)
        if not station then return 0 end
        if kind == "arc.running" then return bit(station.running) end
        return bit(#(kind == "arc.deadlock" and station.alerts or station.stalled) > 0)
    elseif kind == "arc.window.index" then
        return window.index
    elseif kind == "arc.window.train" then
        return window.train
    elseif kind == "arc.window.state" then
        return window.state
    elseif kind == "control.held" then
        return bit(self.owner ~= nil)
    elseif kind == "beat" then
        return self.beat
    elseif kind == "version" then
        return self.version
    end
    return 0
end

---全部の卓へ、全部の表示用チャンネルを書き込む。6tick周期で呼ぶ
function GameCtc:send()
    if next(self.desks) == nil then return end
    self.beat = 1 - self.beat
    self.window = self.window % #self.windows + 1
    local window = self.window_fields
    window.index, window.train, window.state = self.window, 0, 0
    if self.sw.arc then
        window.train, window.state = self.sw.arc:window_request(self.windows[self.window])
    end

    local words, control = self.words, self.control
    for i, channel in ipairs(self.tx) do
        local word = 0
        for _, f in ipairs(channel[2]) do
            local kind, shift = f[1], f[3] - 1
            if kind == "control" then
                control[i] = 1 << shift
            else
                word = word | (self:value(kind, f[2], f[4], window) & ((1 << f[4]) - 1)) << shift
            end
        end
        words[i] = word
    end

    for vehicle_id in pairs(self.desks) do
        for i, channel in ipairs(self.tx) do
            local word = words[i]
            local cache = self.encoded[i]
            if control[i] and self.owner == vehicle_id then
                word = word | control[i]
                cache = self.encoded_owner[i]
            end
            -- 値は変わらないことが多いので、前回の変換結果を使い回す
            if cache.word ~= word then
                cache.word, cache.value = word, encode(word)
            end
            server.setVehicleKeypad(vehicle_id, channel[1], cache.value)
        end
    end
end

return GameCtc
