-- N-TRACS Core [Opening Lever] 開通てこ
-- 過走余裕区間の開通方向を、警戒信号を現示させずに、手で決めておくためのてこです(CoreRequirements.tla の D-12、S-12〜S-14。仮)。
-- 反位にすると、転てつ器を転換し、すべて開通したら区間を予約します。同じ方向の進路は、重ねて予約できます。

local NtracsObject = require("src.n_tracs_core.n_tracs_object")
local SignalBase = require("src.n_tracs_core.signal.signal_base")

---@class OpeningLever:SignalBase
---@field HR boolean 区間を予約しているか
---@field direction RouteDirection
---@field private input boolean
---@field private overrunLock string[]
---@field private switches SwitchRoute[]
---@field private users Signal[]|nil この区間を過走余裕区間に持ち、予約を重ねられる進路。初めて使うときに作る
---@field private lockSwitches Switch[]|nil この予約で鎖錠される転てつ器。初めて使うときに作る
local OpeningLever = {}

---@param itemName string てこ名称
---@param direction RouteDirection 開通させる方向
---@param overrunLock string[] 予約する区間
---@param switches SwitchRoute[]|nil 開通させる転てつ器と向き
---@return OpeningLever
function OpeningLever.new(itemName, direction, overrunLock, switches)
    local obj = NtracsObject.create_instance(SignalBase.new(), OpeningLever)
    obj.name = "OpeningLever"
    obj.itemName = itemName
    obj.direction = direction
    obj.overrunLock = overrunLock
    obj.switches = switches or {}
    obj.input = false
    obj.HR = false
    return obj
end

---@private
---@param nt Ntracs
function OpeningLever:prepare(nt)
    if self.users then return end
    self.users, self.lockSwitches = {}, {}
    local targets = {}
    for _, value in ipairs(self.switches) do targets[value.switch] = value.target end
    for name, switch in pairs(nt.switch) do
        if targets[name] or switch:isRelatedToAny(self.overrunLock) then table.insert(self.lockSwitches, switch) end
    end
    ---区間 track に関連する転てつ器に、進路と違う向きを求めないか
    local function same_way(signal, track)
        for _, value in ipairs(signal.switches) do
            if targets[value.switch] and targets[value.switch] ~= value.target
                and nt:get_switch(value.switch):isRelatedToAny({ track }) then
                return false
            end
        end
        return true
    end
    for _, signal in pairs(nt.signal) do
        if signal.name == "Lever" and signal.direction == self.direction then
            local uses = false
            for _, track in ipairs(self.overrunLock) do
                for _, over in ipairs(signal.overrunLock) do
                    uses = uses or (over == track and same_way(signal, track))
                end
            end
            if uses then table.insert(self.users, signal) end
        end
    end
end

---毎ループごとに呼び出してください
---@param deltaTick number
---@param nt Ntracs
function OpeningLever:process(deltaTick, nt)
    self:prepare(nt)
    if self.HR then
        -- 定位に戻しても、この区間を使う信号てこが反位の間は残す
        if self.input then return end
        for _, signal in ipairs(self.users) do
            if signal:getInput() then return end
        end
        for _, track in ipairs(self.overrunLock) do nt:get_track(track):release_opening(self.itemName) end
        self.HR = false
    elseif self.input then
        self.HR = self:open(nt)
    end
end

---転てつ器を転換し、開通していれば、区間をまとめて予約します。予約できたらtrueを返します
---@private
---@param nt Ntracs
---@return boolean
function OpeningLever:open(nt)
    for _, value in ipairs(self.switches) do
        if nt:get_switch(value.switch).isSite and value:check(nt) then return false end
    end
    for _, value in ipairs(self.switches) do nt:get_switch(value.switch):move(value.target, nt) end
    for _, value in ipairs(self.switches) do
        if value:check(nt) then return false end
    end
    for _, switch in ipairs(self.lockSwitches) do
        if switch:isMoving() then return false end
    end
    for _, track in ipairs(self.overrunLock) do
        if not nt:get_track(track):is_claimable_for_opening(self.itemName, nt) then return false end
    end
    for _, track in ipairs(self.overrunLock) do nt:get_track(track):book_opening(self.itemName, nt) end
    return true
end

---@param input boolean
function OpeningLever:setInput(input)
    self.input = input
end

---@return boolean
function OpeningLever:getInput()
    return self.input
end

function OpeningLever:before_process()
end

return OpeningLever
