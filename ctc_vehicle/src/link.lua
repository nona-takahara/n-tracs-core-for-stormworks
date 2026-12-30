-- 受信の監視。19チャンネルの読み取り、割り当ての版、beat を確かめ、結果を画面と要求の送信に配る。
-- 入力: 数値 ch1〜 = CTC_S01〜(Keypad の値のまま)
-- 出力: 数値 ch1〜 = 入力と同じ値、ch32 = CTC_R01 に載せる値
--       オンオフ ch1 = 通信正常、ch2 = 版の不一致、ch3 = この卓が操作権を持つ、ch4 = ほかの卓が操作権を持つ
dofile("channel")
dofile("link_data") -- CHANNELS, VERSION

local BEAT_LIMIT = 60 -- beat がこの tick 数反転しなければ、通信断

-- どちらも beat が次に反転したとき(正常なら6 tick 以内)に決まり直す。beat が止まれば、60 tick 以内に age が上限でそろう
local age = BEAT_LIMIT
local last_beat = 0

--@storm export
function onTick()
    local readable, first = true, 0
    for channel = 1, CHANNELS do
        local x = input.getNumber(channel)
        output.setNumber(channel, x)
        local valid, value = decode(x)
        readable = readable and valid
        if channel == 1 then first = value end
    end
    -- CTC_S01 は、bit1〜16 = version、bit17 = beat、bit18 = control、bit19 = control.held
    local beat = first >> 16 & 1
    age = beat == last_beat and math.min(age + 1, BEAT_LIMIT) or 0
    last_beat = beat
    local alive = readable and age < BEAT_LIMIT
    local matched = first & 65535 == VERSION
    local control, held = first >> 17 & 1 == 1, first >> 18 & 1 == 1
    output.setBool(1, alive and matched)
    output.setBool(2, alive and not matched)
    output.setBool(3, alive and matched and control)
    output.setBool(4, alive and matched and held and not control)
    output.setNumber(32, encode(VERSION))
end
