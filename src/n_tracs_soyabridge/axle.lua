local Area = require("src.n_tracs_soyabridge.area")
local NtracsObject = require("src.n_tracs_core.n_tracs_object")
---@class Axle:NtracsObject
local Axle = {}

---@class Vector3d
---@field x number
---@field y number
---@field z number

---@class Vector2d
---@field x number
---@field z number

---@class Axle
---@field name string
---@field itemName string
---@field vehicle_id number @車軸のあるビークルID
---@field voxel_pos Vector3d | nil @車軸のボクセル
---@field real_pos Vector3d @実際の位置
---@field delta_pos Vector3d @前回との位置差
---@field velocity number @速さの絶対値
---@field area number | nil @現在のエリア
---@field sending number[]
---@field arc number
---@field disable_short boolean

---輪軸を初期化します
---@param vehicle_id number
---@param name string
---@param voxelPos Vector3d | nil
---@return Axle
function Axle.new(vehicle_id, name, voxelPos)
    local obj = NtracsObject.create_instance({}, Axle)
    obj.vehicle_id = vehicle_id
    obj.name = "Axle"
    obj.itemName = name
    obj.voxel_pos = voxelPos
    obj.real_pos = { x = 0, y = 0, z = 0 }
    obj.area = nil
    obj.arc = 0
    obj.disable_short = false
    obj.velocity = 0
    obj.sending = {}
    -- 部品の名前は毎周期使うので、ここで一度だけ組み立てる
    obj.key_arc = name .. "_ARC"
    obj.key_h0 = name .. "_H0"
    obj.key_h1 = name .. "_H1"
    obj.key_h2 = name .. "_H2"
    obj.key_area = name .. "_A"
    return obj
end

---輪軸のStormworks座標を取得します
---@param self Axle
---@param dt number
function Axle:get_position(dt)
    ---@type SWMatrix
    local mtx
    ---@type boolean
    local ss
    if self.voxel_pos == nil then
        ---@diagnostic disable-next-line: missing-parameter
        mtx, ss = server.getVehiclePos(self.vehicle_id)
    else
        mtx, ss = server.getVehiclePos(self.vehicle_id, self.voxel_pos.x, self.voxel_pos.y, self.voxel_pos.z)
    end

    if ss then
        local x, y, z = matrix.position(mtx)
        local d, p = self.delta_pos, self.real_pos
        if not d then
            d = {}
            self.delta_pos = d
        end
        d.x = (x - p.x) / (dt / 60)
        d.y = (y - p.y) / (dt / 60)
        d.z = (z - p.z) / (dt / 60)
        self.velocity = math.sqrt(d.x ^ 2 + d.y ^ 2 + d.z ^ 2)
        p.x, p.y, p.z = x, y, z
    end

    ---@type SWVehicleDialData
    local dialArc
    dialArc, ss = server.getVehicleDial(self.vehicle_id, self.key_arc)
    if ss then
        self.arc = dialArc.value
    end

    ---@type SWVehicleDialData
    local dial_disable_short
    dial_disable_short, ss = server.getVehicleDial(self.vehicle_id, "TRAIN_SHORT")
    if ss then
        self.disable_short = dial_disable_short.value == 1
    end
end

function Axle:clear_velocity()
    self.delta_pos = { x = 0, y = 0, z = 0 }
    self.velocity = 0
end

-- 探索の作業表。毎回作り直さず、訪問済みは探索ごとの番号で区別する
local queue, visited, stamp = {}, {}, 0

---輪軸の現在地を更新します
---@param sw SoyaBridge
function Axle:search(sw)
    if self.disable_short then
        self.area = nil
        return
    end

    -- 前回の Area 内なら、AABB 判定と BFS の作業表を省く。
    local previous = self.area and sw.areas[self.area]
    if previous and previous:pnpoly(self.real_pos) then
        previous:insert_axle(self)
        return
    end
    self.area = self.area or sw.default_area

    stamp = stamp + 1
    local front, last = 1, 1

    ---@type Area
    local targetArea
    local found = false

    queue[1] = self.area
    visited[self.area] = stamp
    -- BFS
    while front <= last do
        targetArea = sw.areas[queue[front]]

        -- previous は上ですでに判定した。隣接候補の追加は従来の順番で行う。
        if targetArea ~= previous and targetArea:is_in_area(self.real_pos) then
            found = true
            break
        end

        for _, adjacentArea in ipairs(targetArea.leftAreaIds) do
            if visited[adjacentArea] ~= stamp then
                visited[adjacentArea] = stamp
                last = last + 1
                queue[last] = adjacentArea
            end
        end

        for _, adjacentArea in ipairs(targetArea.rightAreaIds) do
            if visited[adjacentArea] ~= stamp then
                visited[adjacentArea] = stamp
                last = last + 1
                queue[last] = adjacentArea
            end
        end

        front = front + 1
    end

    if found then
        self.area = targetArea.itemName
        targetArea:insert_axle(self)
    else
        self.area = nil
    end
end

---@param sign number
function Axle:send(sign)
    local sending = self.sending
    server.setVehicleKeypad(self.vehicle_id, self.key_h0, sending[1])
    server.setVehicleKeypad(self.vehicle_id, self.key_h1, 1 * sign)
    server.setVehicleKeypad(self.vehicle_id, self.key_h2, sending[2])
    server.setVehicleKeypad(self.vehicle_id, self.key_area, self.area or -1)
    sending[1], sending[2] = 0, 0
end

return Axle
