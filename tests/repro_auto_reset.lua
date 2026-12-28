-- てこの自動復位(auto_reset)を、本番の配線の掘戸線で確かめる。
-- 列車が進入したら、てこと、総括制御の先のてこが定位に戻ること。
-- 自動復位は CoreRequirements.tla の要求にないので、適合検査(test:requirements)では直接確かめられない。
local h = require("tests.harness")
local sw = h.new_production_sw()
local c = h.new_checker()
local function input(id) return sw.nt:get_signal(id).input end
local function run(short, n) for _ = 1, n do h.tick(sw, short) end end

-- NHB2L は、運転方向てこ NHB1L を総括制御する
run({ NHB5LT = true }, 1)
sw.nt:get_signal("NHB2L"):setInput(true, sw.nt)
run({ NHB5LT = true }, 4)
c:check("NHB2L: 現示している", sw.nt:get_signal("NHB2L").HR, true)
c:check("NHB2L: 進入するまで反位のまま", input("NHB2L"), true)
c:check("NHB1L: 総括制御で反位", input("NHB1L"), true)
run({ NHB5LT = true, HLT_NHB1T = true }, 3)
c:check("NHB2L: 進入したら定位に戻る", input("NHB2L"), false)
c:check("NHB1L: 総括制御の先も定位に戻る", input("NHB1L"), false)

-- 続けて進む列車。着点に着いた列車が、次の進路へ進入する
run({ HLT_NHB1T = true }, 1)
sw.nt:get_signal("HLT1L"):setInput(true, sw.nt)
run({ HLT_NHB1T = true }, 2)
c:check("HLT1L: 現示している", sw.nt:get_signal("HLT1L").HR, true)
c:check("HLT1L: 進入するまで反位のまま", input("HLT1L"), true)
run({ HLT_NHB1T = true, HLT1LT = true }, 3)
c:check("HLT1L: 進入したら定位に戻る", input("HLT1L"), false)

c:report()
