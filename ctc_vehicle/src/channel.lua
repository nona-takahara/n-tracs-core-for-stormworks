-- 1チャンネル30bitと数値信号の変換。Teinishi氏「Stormworks 数値信号に30ビット詰め込む話」のとおりで、
-- アドオン側の src/n_tracs_soyabridge/game_ctc.lua と同じ式

function encode(n)
    local x = ('f'):unpack(('I3B'):pack(n & 16777215, 66 + 128 * (n >> 29 & 1) + (n >> 24 & 31)))
    return x
end

---@return boolean valid
---@return integer value 読めなければ 0
function decode(x)
    local b, a = ('I3B'):unpack(('f'):pack(x))
    local v = 66 <= a and a <= 126 or 194 <= a and a <= 254
    return v, v and (a - 66 >> 2 & 32 | a - 66 & 31) << 24 | b or 0
end
