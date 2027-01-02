local NtracsObject   = require("src.n_tracs_core.n_tracs_object")
local Ntracs         = require("src.n_tracs_core.ntracs")
local Area           = require("src.n_tracs_soyabridge.area")
local TrackBridge    = require("src.n_tracs_soyabridge.track_bridge")
local Track          = require("src.n_tracs_core.track.track")
local Signal         = require("src.n_tracs_core.signal.signal")
local SwitchBridge   = require("src.n_tracs_soyabridge.switch_bridge")
local RouteDirection = require("src.n_tracs_core.signal.route_direction")
local Switch         = require("src.n_tracs_core.switch.switch")
local SetRoute       = require("src.n_tracs_core.switch.set_route")
local VehicleInfo    = require("src.n_tracs_soyabridge.vehicle_info")
local AutoSignal     = require("src.n_tracs_core.signal.auto_signal")
local Arc            = require("src.n_tracs_arc.arc")
---@class SoyaBridge:NtracsObject
---@field nt Ntracs
---@field areas table<number, Area>
---@field lever_alias table<string, string> key: Alias to val: Real name
---@field track_bridge table<string, TrackBridge>
---@field switch_bridge table<string, SwitchBridge>
---@field points table<string, PointSetter>
---@field vehicle_table table<number, VehicleInfo>
---@field default_area number
---@field arc Arc|nil
---@field arc_values table<string, number>|nil 採用されている「動き」の信号機ごとのARC指令値(Phase 4で更新)
---@field web WebCtc|nil
---@field ctc GameCtc|nil ゲーム内CTC
---@field switch_requests table<string, SetRoute> 次の process の直前に反映する転てつ機の要求
---@field search_list number[] この周期に在線を検知する車両
---@field search_from number|nil search_list の次に検知する位置。nil なら未準備
---@field search_axle_count number search_list の車軸の合計
local SoyaBridge     = {}

---@return SoyaBridge
function SoyaBridge.new()
    local obj = NtracsObject.create_instance({}, SoyaBridge)
    obj.nt = Ntracs.new()
    -- 過走余裕の防護を調べる表。res/signal.lua が入れる(build/generate_signal.js)
    obj.nt.overrun_checks = {}
    obj.areas = {}
    obj.track_bridge = {}
    obj.switch_bridge = {}
    obj.points = {}
    obj.vehicle_table = {}
    obj.lever_alias = {}
    obj.switch_requests = {}
    obj.search_list = {}

    return obj
end

---@param id number
---@param packed_vertexs number[] @{x1, z1, x2-x1, z2-z1, ...} 原点からの差分を、座標の10倍の整数で並べる
---@param left_vertex_id number
---@param left_area_ids number[]
---@param right_area_ids number[]
---@param update_callback fun(self: Area, deltaTick?: number): any
function SoyaBridge:create_area(id, packed_vertexs, left_vertex_id, left_area_ids, right_area_ids, update_callback)
    local vertexs, x, z = {}, 0, 0
    for i = 1, #packed_vertexs, 2 do
        x = x + packed_vertexs[i]
        z = z + packed_vertexs[i + 1]
        vertexs[#vertexs + 1] = { x = x / 10, z = z / 10 }
    end
    self.areas[id] = Area.new(id, vertexs, left_vertex_id, left_area_ids, right_area_ids, update_callback)
end

---@param track_id string
---@param area_ids number[]
function SoyaBridge:create_track(track_id, area_ids)
    self.track_bridge[track_id] = TrackBridge.new(track_id, area_ids)
    for _, v in pairs(area_ids) do
        if self.areas[v] then table.insert(self.areas[v].relatedTracks, track_id) end
    end
    self.nt:create_track(track_id)
end

---@param name string てこ名称
---@param startTrack string 進路てこ区間の始点
---@param destination string 進路てこ区間の終点
---@param switches SwitchRoute[] 関連する転てつ器と開通方向の組み合わせ情報
---@param routeLock string[] 進路鎖錠を行う抽象軌道回路
---@param overrunLock string[] 過走防護を行う抽象軌道回路
---@param signalTrack string[] 信号現示に関連する抽象軌道回路
---@param direction RouteDirection 進路てこの方向
---@param approachTrack string[] 接近鎖錠を行う抽象軌道回路
---@param lockTime number 接近・保留鎖錠の時間(sec)
---@param overrunTime number 過走防護鎖錠の時間(sec)
---@param overrunLockFallback boolean 過走防護区間が仮予約できなくても本予約を進めるか
---@param controls string[]|nil このてこが総括制御するてこ名一覧
---@param updateCallback fun(lever: Signal, nt: Ntracs, deltaTick: number):number 信号現示コールバック。新しい信号現示(>=0, 0は停止)を返す関数です
---@param stickLock boolean|nil 保留鎖錠にするか
---@param closingTrack string[]|nil 閉路鎖錠の区間
function SoyaBridge:create_signal(name, startTrack, destination, switches, routeLock, overrunLock, signalTrack, direction,
                                  approachTrack, lockTime, overrunTime, overrunLockFallback, controls, updateCallback,
                                  stickLock, closingTrack)
    self.nt:create_signal(name, startTrack, destination, switches, routeLock, overrunLock, signalTrack,
        direction, approachTrack, lockTime * 60, overrunTime * 60, overrunLockFallback, controls, updateCallback,
        stickLock, closingTrack)
end

---@param name string てこ名称
---@param direction RouteDirection 進路てこの方向
---@param switches SwitchRoute[] 開通方向を確認する転てつ器リスト
---@param updateCallback fun(lever: Signal, nt: Ntracs, deltaTick: number):number 信号現示コールバック。新しい信号現示(>=0, 0は停止)を返す関数です
function SoyaBridge:create_auto_signal(name, track, direction, switches, updateCallback)
    self.nt:create_auto_signal(name, track, direction, switches, updateCallback)
end

---@param name string
---@param myDirection SetRoute 反位方向（出し側として書き込む値）。両端で同じ値を使うこと
---@param mySwitchName string 自端の仮想方向スイッチ名
---@param anotherSwitchName string 相手端の仮想方向スイッチ名
function SoyaBridge:create_traffic_direction_lever(name, myDirection, mySwitchName, anotherSwitchName)
    self.nt:create_traffic_direction_lever(name, myDirection, mySwitchName, anotherSwitchName)
end

---@param name string
---@param direction RouteDirection 開通させる方向
---@param overrunLock string[] 予約する区間
---@param switches SwitchRoute[]|nil 開通させる転てつ器と向き
function SoyaBridge:create_opening_lever(name, direction, overrunLock, switches)
    self.nt:create_opening_lever(name, direction, overrunLock, switches)
end

---@param name string
---@param points string[]
---@param related_tracks string[]
---@param is_site boolean | nil
function SoyaBridge:create_switch(name, points, related_tracks, is_site)
    self.switch_bridge[name] = SwitchBridge.new(name, points)
    self.nt:create_switch(name, is_site or false, related_tracks)
    for _, v in pairs(points) do
        self.points[v] = (self.switch_bridge[name]):get_point_setter(v)
    end
end

---@param name string
---@param related_tracks string[]
function SoyaBridge:create_traffic_direction_switch(name, related_tracks)
    self.nt:create_traffic_direction_switch(name, related_tracks)
end

---@param alias string
---@param target string
function SoyaBridge:set_lever_alias(alias, target)
    self.lever_alias[alias] = target
end

function SoyaBridge:get_vehicle_data(dt)
    for _, area in pairs(self.areas) do
        area:initialize_for_process()
    end

    -- 在線の検知は複数の tick に分けるので、対象の車両を並べておく
    local list, count, axles = self.search_list, 0, 0
    for id, data in pairs(self.vehicle_table) do
        data:get_vehicle_data(dt)
        if #data.axles > 0 then
            count = count + 1
            list[count] = id
            axles = axles + #data.axles
        end
    end
    for i = #list, count + 1, -1 do list[i] = nil end
    self.search_from, self.search_axle_count = 1, axles
end

---並べた車両の search_from 番目から、車軸が limit 本以上になるまで在線を検知します
---@private
---@param limit number
function SoyaBridge:search_list_until(limit)
    local list, i, done = self.search_list, self.search_from, 0
    while i <= #list and done < limit do
        -- 読み直した車両は新しい情報を使い、消えた車両は飛ばす
        local v = self.vehicle_table[list[i]]
        if v then
            for _, a in ipairs(v.axles) do
                a:search(self)
            end
            done = done + #v.axles
        end
        i = i + 1
    end
    self.search_from = i
end

---在線の検知の前半です。残りは before_process が検知します。get_vehicle_data のあとに呼びます
function SoyaBridge:search_axles()
    self:search_list_until(self.search_axle_count / 2)
end

function SoyaBridge:before_process()
    if self.search_from then
        self:search_list_until(math.huge)
        self.search_from = nil
    else
        -- get_vehicle_data を呼ばずに使う場合(テスト)は、ここで全部を検知する
        for _, v in pairs(self.vehicle_table) do
            for _, a in ipairs(v.axles) do
                a:search(self)
            end
        end
    end

    for k, v in pairs(self.track_bridge) do
        self.nt:get_track(k):before_process(v:is_in_axle(self))
    end

    -- 仮想方向分岐器には、ゲーム内の転てつ器がないので、実位置を渡さない
    for k, v in pairs(self.nt.switch) do
        local bridge = self.switch_bridge[k]
        v:before_process(bridge and bridge:get_state() or SetRoute.Indefinite)
    end

    for _, v in pairs(self.nt.signal) do
        v:before_process()
    end
end

---転てつ機の要求を預かります。要求位置 W は毎周期の before_process で戻るので、次の process の直前に反映します
---@param switch_id string
---@param target SetRoute
function SoyaBridge:request_switch(switch_id, target)
    self.switch_requests[switch_id] = target
end

---@param deltaTicks number
function SoyaBridge:process(deltaTicks)
    for id, target in pairs(self.switch_requests) do
        self.nt:get_switch(id):move(target, self.nt)
        self.switch_requests[id] = nil
    end
    self.nt:process(deltaTicks)
end

---指令値を持つ車軸がいる軌道回路と、その指令値を返します。ARC指令値の受信はAxleが行っており、ここは引くだけです。
---全軌道回路を走査せず、車軸の側から引きます
---@param area_track table<number, string[]> エリアから軌道回路への逆引き。境目のエリアは複数の軌道回路に属する
---@return {[1]: string, [2]: number}[]
function SoyaBridge:arc_readings(area_track)
    local out = {}
    for _, v in pairs(self.vehicle_table) do
        for _, axle in ipairs(v.axles) do
            if axle.arc ~= 0 and axle.area then
                for _, track_id in ipairs(area_track[axle.area] or {}) do
                    table.insert(out, { track_id, axle.arc })
                end
            end
        end
    end
    return out
end

---エリアから軌道回路への逆引きを作ります。境目のエリアは複数の軌道回路に属します。軌道回路の定義後に呼んでください
---@return table<number, string[]>
function SoyaBridge:area_to_tracks()
    local area_track = {}
    for track_id, bridge in pairs(self.track_bridge) do
        for _, area_id in ipairs(bridge.area_ids) do
            area_track[area_id] = area_track[area_id] or {}
            table.insert(area_track[area_id], track_id)
        end
    end
    return area_track
end

---ARCを設定します。信号・軌道回路の定義後に呼んでください
---@param config table res/arc.lua の設定
function SoyaBridge:create_arc(config)
    local area_track = self:area_to_tracks()
    -- 設定の秒は、信号の時素と同じく 60 tick/秒で換算する
    self.arc = Arc.new(config, self.nt, function() return self:arc_readings(area_track) end, 60)
end

---人の操作で、てこを戻します。点いている進路は、戻す前にARCへ伝えます(ARCはその列車を手扱いにする)
---@param names string[]
function SoyaBridge:cancel_levers(names)
    if self.arc then
        local lit = {}
        for _, name in ipairs(names) do
            if self.nt:get_signal(name):getInput() then table.insert(lit, name) end
        end
        self.arc:human_cancel(lit)
    end
    for _, name in ipairs(names) do
        self.nt:get_signal(name):setInput(false, self.nt)
    end
end

---駅のARCを起動・停止します。停止はセーブデータに残し、アドオンを読み直しても停止のままにします
---@param name string 駅
---@param running boolean
function SoyaBridge:set_arc_running(name, running)
    self.arc:set_running(name, running)
    local g = _ENV["g_savedata"]
    if g then
        g.arcStopped = g.arcStopped or {}
        g.arcStopped[name] = (not running) or nil
    end
end

---セーブデータの停止状態を戻します。g_savedata が読める onCreate で呼びます
function SoyaBridge:restore_arc_running()
    local g = _ENV["g_savedata"]
    if not (self.arc and g and g.arcStopped) then return end
    for name in pairs(g.arcStopped) do
        if self.arc:get_station(name) then self.arc:set_running(name, false) end
    end
end

---N-TRACSの演算結果が確定したあと、次の演算の前に呼びます
---@param deltaTicks number 前回の呼び出しからの経過時間(tick)
function SoyaBridge:arc_process(deltaTicks)
    if self.arc then
        self.arc:process(deltaTicks)
        self.arc_values = self.arc:adopted_values()
    end
end

---@param deltaTicks number
function SoyaBridge:before_broadcast(deltaTicks)
    -- Areaのコールバック
    for _, area in pairs(self.areas) do
        area.cbdata = area.updateCallback and area.updateCallback(area, self.nt, deltaTicks)
    end
end

---@param sign number
function SoyaBridge:broadcast(sign)
    for _, data in pairs(self.vehicle_table) do
        data:send(sign, self)
    end
end

---@param vehicle_id number
function SoyaBridge:load_vehicle(vehicle_id)
    local info = VehicleInfo.new(vehicle_id, self)
    self.vehicle_table[vehicle_id] = info
    -- 部品を取得できなかったとき(info が nil)は、卓の扱いを変えない
    if self.ctc and info then self.ctc:load_vehicle(vehicle_id, info.is_desk) end
end

---@param vehicle_id number
function SoyaBridge:despawn_vehicle(vehicle_id)
    self.vehicle_table[vehicle_id] = nil
    if self.ctc then self.ctc:despawn_vehicle(vehicle_id) end
end

---@param isCheatBattery boolean
function SoyaBridge:charge_battery(isCheatBattery)
    for _, vehicle in pairs(self.vehicle_table) do
        vehicle:charge_battery(isCheatBattery)
    end
end

return SoyaBridge
