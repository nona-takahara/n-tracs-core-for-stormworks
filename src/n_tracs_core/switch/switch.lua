-- N-TRACS Core [Switch]
local NtracsObject = require("src.n_tracs_core.n_tracs_object")
local SetRoute     = require("src.n_tracs_core.switch.set_route")

---転てつ器に関する情報です
---@class Switch:NtracsObject
---@field W SetRoute
---@field K SetRoute
---@field isSite boolean
---@field private relatedTracks string[]
---@field private outsideLevers Signal[]|nil この転てつ器を、進路外の転てつ器として使うてこ。初めて使うときに作る
local Switch       = {}

---転てつ器情報を作成します
---@param itemName string 転てつ器名称
---@param isSite boolean 現場扱いの転てつ器ならばtrue
---@param relatedTracks string[] てっ査鎖錠を行う抽象軌道回路
---@return Switch
function Switch.new(itemName, isSite, relatedTracks)
    local obj = NtracsObject.create_instance({}, Switch)
    obj.name = "Switch"
    obj.itemName = itemName
    obj.W = SetRoute.Indefinite
    obj.K = SetRoute.Indefinite
    obj.isSite = isSite
    obj.relatedTracks = relatedTracks
    return obj
end

---現在の開通方向を取得します
---@return SetRoute
function Switch:getRealRoute()
    return self.K
end

---てっ査鎖錠の区間が、指定の区間のどれかを含むかを取得します
---@param tracks string[]
---@return boolean
function Switch:isRelatedToAny(tracks)
    for _, related in ipairs(self.relatedTracks) do
        for _, track in ipairs(tracks) do
            if related == track then return true end
        end
    end
    return false
end

---@param target SetRoute
---@param nt Ntracs
function Switch:move(target, nt)
    if self:getWLR(nt) then
        self.W = target
    end
end

---この周期に、今と違う向きの転換指令が出ているかを取得します
---@return boolean
function Switch:isMoving()
    return self.W ~= SetRoute.Indefinite and self.W ~= self.K
end

---転換可能であればtrueを返却します
---@param nt Ntracs
---@return boolean
function Switch:getWLR(nt)
    if not self.outsideLevers then
        self.outsideLevers = {}
        for _, lever in pairs(nt.signal) do
            if lever.name == "Lever" and lever:isOutside(self) then table.insert(self.outsideLevers, lever) end
        end
    end
    for _, lever in ipairs(self.outsideLevers) do
        if lever:isHoldingOutside(nt) then return false end
    end
    for _, value in ipairs(self.relatedTracks) do
        if nt:get_track(value):is_short() or nt:get_track(value):is_switch_locked(not self.isSite, nt) then
            return false
        end
    end
    return true
end

---processの実行前に呼び出してください。現在の状態を設定します
---@param currentState SetRoute 現在の開通方向
function Switch:before_process(currentState)
    self.K = currentState
    self.W = SetRoute.Indefinite
end

---毎ループごとに呼び出してください
---@param deltaTick number
---@param nt Ntracs
function Switch:process(deltaTick, nt)
end

return Switch
