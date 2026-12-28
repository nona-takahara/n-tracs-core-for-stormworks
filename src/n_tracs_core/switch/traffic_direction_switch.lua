-- N-TRACS Core [Switch]
local NtracsObject           = require("src.n_tracs_core.n_tracs_object")
local Switch                 = require("src.n_tracs_core.switch.switch")

---仮想方向分岐器です。単線区間の運転方向を持つ、ソフトウェア上の転てつ器です。
---鎖錠と転換の条件は、ふつうの転てつ器と同じです。違うのは、指令位置 W を周期をまたいで保持し、
---次の周期に実位置 K がそれに従うことだけです(物理的な応答はありません)。
---@class TrafficDirectionSwitch:Switch
local TrafficDirectionSwitch = {}

---転てつ器情報を作成します
---@param itemName string 転てつ器名称
---@param relatedTracks string[] てっ査鎖錠を行う抽象軌道回路
---@return Switch
function TrafficDirectionSwitch.new(itemName, relatedTracks)
    local obj = NtracsObject.create_instance(Switch.new(itemName, true, relatedTracks), TrafficDirectionSwitch)
    obj.name = "TrafficDirectionSwitch"
    return obj
end

---processの実行前に呼び出してください。前の周期の指令位置に転換し終えたものとします
function TrafficDirectionSwitch:before_process()
    self.K = self.W
end

return TrafficDirectionSwitch
