-- 1駅ぶんの要求の送信。全駅で同じスクリプトを使う。
-- 入力: オンオフ ch1〜30 = その駅の操作用チャンネルの bit1〜30(押している間だけオン)、ch32 = 通信正常
-- 出力: 数値 ch1 = Dial に載せる値
dofile("channel")

-- 押下を延ばさない。アドオンが読むのは6 tick に1回なので、12 tick 以上の維持は、プレイヤーが押し続けて実現する

--@storm export
function onTick()
    local value = 0
    -- 通信が正常でない間の押下は捨てる
    if input.getBool(32) then
        for bit = 1, 30 do
            if input.getBool(bit) then value = value | 1 << bit - 1 end
        end
    end
    output.setNumber(1, encode(value))
end
