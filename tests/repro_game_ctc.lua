-- ゲーム内CTC（src/n_tracs_soyabridge/game_ctc.lua）を、卓の部品の読み書きを差し替えて確かめる。
-- 実行方法（リポジトリルートから）: node tests/gen_res.js && lua tests/repro_game_ctc.lua

local h = require("tests.harness")
local SetRoute = require("src.n_tracs_core.switch.set_route")
local GameCtc = require("src.n_tracs_soyabridge.game_ctc")
local layout = require("res.ctc_layout")
local windows = layout[4]
local c = h.new_checker()

local VERSION = 26180
c:check("割り当ての版は仕様書の値", layout[1], VERSION)

-- float32 の変換。Stormworks の数値信号は float32 なので、いったん float32 に丸めて確かめる
local function f32(x) return (("f"):unpack(("f"):pack(x))) end
local broken = 0
for _, n in ipairs({ 0, 1, VERSION, 0xFFFFFF, 1 << 24, 1 << 29, (1 << 30) - 1, 0x2AAAAAAA, 0x15555555 }) do
    local ok, v = GameCtc.decode(f32(GameCtc.encode(n)))
    if not ok or v ~= n then broken = broken + 1 end
end
c:check("30bitが float32 を往復する", broken, 0)
c:check("未書き込みの 0 は無効", (GameCtc.decode(0)), false)

-- Stormworks のグローバルを差し替える。desks[id] は { dial = 名前->値, keypad = 名前->値 }
local desks = {}
server = {
    getVehicleDial = function(id, name)
        local d = desks[id]
        if not d or d.gone then return nil, false end
        return { value = d.dial[name] or 0 }, true
    end,
    setVehicleKeypad = function(id, name, value) desks[id].keypad[name] = f32(value) end,
}

local sw = h.new_production_sw()
require("res.arc")(sw)
local ctc = GameCtc.new(sw, layout)
sw.ctc = ctc

-- 割り当て表のIDが、本番の定義にすべてあること(なければ実行時に止まる)
local unknown = {}
for _, group in ipairs({ layout[2], layout[3] }) do
    for _, channel in ipairs(group) do
        for _, f in ipairs(channel[2]) do
            local kind, id = f[1], f[2]
            local found = true
            if kind:match("^track%.") then
                found = sw.nt:get_track_may_nil(id) ~= nil
            elseif kind:match("^switch%.") then
                found = sw.nt:get_switch_may_nil(id) ~= nil
            elseif kind:match("^signal%.") then
                local s = sw.nt:get_signal_may_nil(id)
                found = s ~= nil and (kind == "signal.aspect" or kind == "signal.proceed" or s.getInput ~= nil)
            elseif kind:match("^arc%.%a+$") then
                found = sw.arc:get_station(id) ~= nil
            end
            if not found then unknown[#unknown + 1] = kind .. ":" .. id end
        end
    end
end
c:check("割り当て表のIDはすべて定義にある", table.concat(unknown, " "), "")

local levers = {}
for _, w in ipairs(windows) do
    for _, lever in ipairs(w) do levers[lever] = true end
end
local uncovered = {}
for _, st in pairs(sw.arc.stations) do
    for _, seq in ipairs(st.sequences) do
        for _, move in ipairs(seq.moves) do
            for _, opt in ipairs(move.options) do
                if not levers[opt.signal] then uncovered[#uncovered + 1] = opt.signal end
            end
        end
    end
end
c:check("ARCが使うてこは、すべてどれかの窓にある", table.concat(uncovered, " "), "")
c:check("窓は24個", #windows, 24)

-- 卓の側の読み書き
local function position(list, kind, id)
    for _, channel in ipairs(list) do
        for _, f in ipairs(channel[2]) do
            if f[1] == kind and f[2] == (id or "") then return channel[1], f[3] - 1, f[4] end
        end
    end
    error("no field " .. kind .. " " .. tostring(id))
end
local function new_desk(id, version)
    desks[id] = { dial = {}, keypad = {} }
    desks[id].dial.CTC_R01 = f32(GameCtc.encode(version or VERSION))
    for i = 2, #layout[3] do desks[id].dial[layout[3][i][1]] = f32(GameCtc.encode(0)) end
    ctc:load_vehicle(id, true)
end
---要求のビットを立てる(指定したもの以外は0)。reset は区域のチャンネルを指定する
local function request(id, ...)
    local words = {}
    for i = 2, #layout[3] do words[layout[3][i][1]] = 0 end
    for _, r in ipairs({ ... }) do
        local name, shift = r[2], 0
        if r[1] ~= "reset" then name, shift = position(layout[3], r[1], r[2]) end
        words[name] = words[name] | 1 << shift
    end
    for name, w in pairs(words) do desks[id].dial[name] = f32(GameCtc.encode(w)) end
end
local function shown(id, kind, key)
    local name, shift, width = position(layout[2], kind, key)
    local ok, v = GameCtc.decode(desks[id].keypad[name] or 0)
    if not ok then return nil end
    return (v >> shift) & ((1 << width) - 1)
end

local short = {}
---script.lua の Phase と同じ順で1周期進める
local function cycle()
    ctc:receive()
    h.before_process(sw, short)
    sw:process(6)
    sw:arc_process(6)
    ctc:send()
end

-- 1台目は自動で操作権を取り、2台目は取らない
new_desk(1)
new_desk(2)
cycle()
c:check("1台目は自動で操作権を取る", ctc.owner, 1)
c:check("持っている卓の control", shown(1, "control"), 1)
c:check("ほかの卓の control", shown(2, "control"), 0)
c:check("ほかの卓の control.held", shown(2, "control.held"), 1)
c:check("版を送る", shown(2, "version"), VERSION)
c:check("表示用の19チャンネルをすべて書く", (function()
    local n = 0
    for _ in pairs(desks[2].keypad) do n = n + 1 end
    return n
end)(), 19)
local beat = shown(1, "beat")
cycle()
c:check("beat は送信ごとに反転", shown(1, "beat"), 1 - beat)

-- 操作権のない卓の要求は、reset を含めて破棄する
request(2, { "signal.request", "NHB12L" })
cycle()
c:check("操作権のない卓の要求は効かない", sw.nt:get_signal("NHB12L"):getInput(), false)

-- 要求はラッチし、ボタンを離しても残る。reset は request より優先
request(2)
request(1, { "signal.request", "NHB12L" })
cycle()
request(1)
cycle()
cycle()
c:check("要求をラッチする", sw.nt:get_signal("NHB12L"):getInput(), true)
c:check("input を表示する", shown(2, "signal.input", "NHB12L"), 1)
c:check("入換の現示を表示する", shown(1, "signal.aspect", "NHB12L"), sw.nt:get_signal("NHB12L").aspect)
c:check("入換の現示が出る", sw.nt:get_signal("NHB12L").aspect > 0, true)
c:check("鎖錠を表示する", shown(1, "track.locked", "NHB23T"), 1)
sw.nt:get_signal("SNH13R"):setInput(true, sw.nt)
request(1, { "signal.request", "NHB13L" }, { "reset", "CTC_R03" })
request(2, { "reset", "CTC_R03" })
cycle()
c:check("reset で要求を取り消す", sw.nt:get_signal("NHB12L"):getInput(), false)
c:check("同じサンプルの request は効かない", sw.nt:get_signal("NHB13L"):getInput(), false)
c:check("reset はほかの区域に効かない", sw.nt:get_signal("SNH13R"):getInput(), true)
sw.nt:get_signal("SNH13R"):setInput(false, sw.nt)
request(1)
request(2)

-- 在線の表示
short = { NHB6LT = true }
cycle()
c:check("在線を表示する", shown(1, "track.short", "NHB6LT"), 1)
short = {}

-- 転てつ機の要求はラッチしない。両方1なら無視する
request(1, { "switch.request_reverse", "TKM21" })
cycle()
c:check("反位の要求", sw.nt:get_switch("TKM21").W, SetRoute.Reverse)
request(1, { "switch.request_reverse", "TKM21" }, { "switch.request_normal", "TKM21" })
cycle()
c:check("両方の要求は無視", sw.nt:get_switch("TKM21").W, SetRoute.Indefinite)
short = { TKM21AT = true }
request(1, { "switch.request_reverse", "TKM21" })
cycle()
cycle()
c:check("在線中の要求は破棄", sw.nt:get_switch("TKM21").W, SetRoute.Indefinite)
short = {}
request(1)
cycle()

-- 操作権: 解放したら、起動ボタンを押すまで空き
ctc:on_button(2, "Activate CTC")
c:check("保持中の起動ボタンは無視", ctc.owner, 1)
ctc:on_button(2, "Release CTC")
c:check("ほかの卓の解放ボタンは無視", ctc.owner, 1)
ctc:on_button(1, "Release CTC")
cycle()
c:check("解放したら自動では移らない", ctc.owner, nil)
c:check("空きの表示", shown(1, "control.held"), 0)
ctc:on_button(2, "Activate CTC")
c:check("起動ボタンで取得", ctc.owner, 2)

-- 読み取れなくなったら空き。デスポーンも同じ
desks[2].gone = true
ctc:receive()
c:check("読めなくなった卓は操作権を失う", ctc.owner, nil)
ctc:receive()
c:check("残った卓へは移らない", ctc.owner, nil)
desks[2].gone = false
ctc:on_button(1, "Activate CTC")
ctc:despawn_vehicle(1)
c:check("デスポーンで操作権は空き", ctc.owner, nil)
ctc:despawn_vehicle(2)

-- 版の違う卓
new_desk(3, VERSION + 1)
request(3, { "signal.request", "NHB12L" })
cycle()
ctc:on_button(3, "Activate CTC")
cycle()
c:check("版が違う卓は操作権を取れない", ctc.owner, nil)
c:check("版が違う卓の要求は破棄", sw.nt:get_signal("NHB12L"):getInput(), false)
c:check("版が違う卓にも状態を送る", shown(3, "version"), VERSION)
request(3)
desks[3].dial.CTC_R01 = f32(GameCtc.encode(VERSION))
cycle()
c:check("1台目は版が一致した時点で取る", ctc.owner, 3)

-- 壊れたチャンネルの要求は破棄する
request(3, { "signal.request", "NHB12L" })
desks[3].dial.CTC_R03 = 1
cycle()
c:check("decode できないチャンネルは破棄", sw.nt:get_signal("NHB12L"):getInput(), false)
request(3)

-- ARCの状態と要求の窓。下り通しの列車が掘戸線に入る
local train = 12 * 100000 + 2 * 10000 + 100 * 11 + 50 -- 運行12、下り、各停、潮凪浜ゆき
sw.arc.read = function()
    local out = {}
    for id, on in pairs(short) do
        if on then out[#out + 1] = { id, train } end
    end
    return out
end
---窓番号 index が送られるまで進め、その train と state を返す
local function window(index)
    for _ = 1, 24 do
        cycle()
        if shown(3, "arc.window.index") == index then
            return shown(3, "arc.window.train"), shown(3, "arc.window.state")
        end
    end
end
c:check("ARCは運転中", shown(3, "arc.running", "NHB"), 1)
sw.arc:set_running("NHB", false)
short = { HLT_NHB1T = true }
local n, state = window(4)
c:check("ARC停止中の要求は待ち(列車)", n, 12)
c:check("ARC停止中の要求は待ち(状態)", state, 1)
c:check("停止を表示する", shown(3, "arc.running", "NHB"), 0)
sw.arc:set_running("NHB", true)
-- 下り通しの NHB2R は、掘戸線予約資源を持つ列車だけが使える
sw.arc.reservations.HLT_NHB.owner = 12
cycle()
cycle()
cycle()
n, state = window(4)
c:check("鎖錠済み(列車)", n, 12)
c:check("鎖錠済み(状態)", state, 3)
n, state = window(3)
c:check("要求のない窓(列車)", n, 0)
c:check("要求のない窓(状態)", state, 0)
short = { NHB5LT = true }
cycle()
n, state = window(4)
c:check("内方に入った要求は出さない", state, 0)

-- ARCの起動・停止と、トークンを外す要求(押した瞬間だけ反映する)
_ENV.g_savedata = {}
new_desk(9)
ctc:on_button(ctc.owner or 9, "Release CTC")
ctc.owner = 9
request(9, { "arc.request_stop", "NHB" })
cycle()
c:check("卓から駅のARCを停止する", sw.arc.stations.NHB.running, false)
c:check("停止はセーブデータに残る", _ENV.g_savedata.arcStopped.NHB, true)
sw:set_arc_running("NHB", true)
cycle()
c:check("押し続けても、もう一度は反映しない", sw.arc.stations.NHB.running, true)
request(9)
cycle()
request(9, { "arc.request_stop", "NHB" }, { "arc.request_start", "NHB" })
cycle()
c:check("起動と停止が同時なら無視する", sw.arc.stations.NHB.running, true)
request(9)
sw.arc.reservations.HLT_NHB.owner = 12
sw.arc.observed = {}
request(9, { "token.clear", "HLT_NHB" })
ctc:receive()
c:check("卓からトークンを外す", sw.arc.reservations.HLT_NHB.owner, nil)
request(9)
ctc:receive()
sw.arc.reservations.HLT_NHB.owner = 12
sw.arc.observed = { [12] = { tracks = { HLT_NHB1T = true } } }
request(9, { "token.clear", "HLT_NHB" })
ctc:receive()
c:check("走行中の持ち主からは、卓では外さない", sw.arc.reservations.HLT_NHB.owner, 12)

c:report()
