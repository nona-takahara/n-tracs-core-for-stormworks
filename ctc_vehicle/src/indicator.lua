-- 1駅ぶんのインジケータの点灯。全駅で同じスクリプトを使い、データだけが違う。
-- 入力: link の出力(数値 ch1〜 = CTC_S01〜、オンオフ ch1 = 通信正常)
-- 出力: オンオフ ch n = その駅の操作用チャンネルの bit n のボタンと組になるインジケータ。通信が正常でなければ、すべて消す
dofile("channel")
dofile("indicator_data") -- INDICATORS[bit] = { 点灯する値, 場所の番号, ... }。どれかのフィールドがその値なら点ける

--@storm export
function onTick()
    for bit = 1, 30 do
        local on = false
        if input.getBool(1) then
            for i, ref in ipairs(INDICATORS[bit] or {}) do
                if i > 1 then
                    local _, value = decode(input.getNumber(ref >> 8))
                    on = on or value >> (ref >> 3 & 31) & (1 << (ref & 7)) - 1 == INDICATORS[bit][1]
                end
            end
        end
        output.setBool(bit, on)
    end
end
