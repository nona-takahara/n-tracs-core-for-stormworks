-- 1駅ぶんの要求の送信。全駅で同じスクリプトを使う。
-- 入力: オンオフ ch1〜30 = その駅の操作用チャンネルの bit1〜30(押している間だけオン)、ch32 = 通信正常
-- 出力: 数値 ch1 = Dial に載せる値
dofile("channel")

local PULSE = 12 -- 短い押下を延ばす tick 数。アドオンの読み取り周期(6 tick)の2倍

-- 受信した値で上書きされないタイマー。操作方式が決まったら、なくすか state_sync に載せるかを決める
local left = {}

--@storm export
function onTick()
    local value, ready = 0, input.getBool(32)
    for bit = 1, 30 do
        -- 通信が正常でない間の押下は捨てる。復旧した後に、古い要求を送らないため
        left[bit] = ready and (input.getBool(bit) and PULSE or math.max((left[bit] or 0) - 1, 0)) or 0
        if left[bit] > 0 then value = value | 1 << bit - 1 end
    end
    output.setNumber(1, encode(value))
end
