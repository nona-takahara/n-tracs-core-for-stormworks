-- 本番の設定では使っていない鎖錠の機能(開通てこ、閉路鎖錠、進路外の転てつ器、現場扱い)の試験。
-- 小さな配線を signal.toml の形で書き、ビルドと同じ生成器(build/generate_signal.js)を通して読み込む。
-- 要求(CoreRequirements.tla)との照合は pnpm test:requirements --layouts が受け持つので、
-- ここでは、設定の書き方からの通し(生成器と Soya Bridge)と、小さな配線にない組合せを見る。
local h = require("tests.harness")
local SoyaBridge = require("src.n_tracs_soyabridge.soya_bridge")

local CALLBACK = [['function(l) return l.HR and 2 or l.HyR and 1 or 0 end']]

local function lever(name, start, dest, o)
    o = o or {}
    local function list(xs)
        local out = {}
        for i, x in ipairs(xs or {}) do out[i] = '"' .. x .. '"' end
        return "[" .. table.concat(out, ",") .. "]"
    end
    local sws = {}
    for i, w in ipairs(o.switches or {}) do sws[i] = '{sw="' .. w[1] .. '",t="' .. w[2] .. '"}' end
    local st = {}
    for _, t in ipairs(o.route or {}) do st[#st + 1] = t end
    st[#st + 1] = dest
    return table.concat({
        "[" .. name .. "]",
        'start="' .. start .. '"', 'destination="' .. dest .. '"',
        'direction="' .. (o.dir or "right") .. '"',
        "route_lock=" .. list(o.route), "overrun_lock=" .. list(o.overrun),
        "signal_track=" .. list(st), "approach_track=" .. list({ start }),
        "closing_track=" .. list(o.closing), "switches=[" .. table.concat(sws, ",") .. "]",
        "overrun_lock_fallback=" .. tostring(o.fallback or false),
        "approach_lock_time=2", "overrun_lock_time=2", "update_callback=" .. CALLBACK,
    }, "\n")
end

local function opening(name, dir, sw)
    return table.concat({
        "[" .. name .. "]", "opening_lever=true", 'direction="' .. dir .. '"', 'overrun_lock=["O"]',
        sw and ('switches=[{sw="' .. sw[1] .. '",t="' .. sw[2] .. '"}]') or "switches=[]",
    }, "\n")
end

local TOML = table.concat({
    -- 開通てこ。区間 O を、過走余裕に使う Rt と、反位で通る Sd、逆向きの Lt がある
    lever("Rt", "A", "B", { overrun = { "O" }, switches = { { "P", "normal" } }, fallback = true }),
    lever("Sd", "D", "O", { switches = { { "P", "reverse" } } }),
    lever("Lt", "E", "O", { dir = "left", switches = { { "P", "normal" } } }),
    opening("Op", "right", { "P", "normal" }),
    opening("OpRev", "right", { "P", "reverse" }),
    opening("OpLeft", "left"),
    opening("OpSite", "right", { "H", "normal" }),
    -- 閉路鎖錠
    lever("Cl", "A2", "B2", { closing = { "X1", "X2" } }),
    -- 進路外の転てつ器 Q(関連区間 Z は、Out の進路にない)
    lever("Out", "A3", "B3", { route = { "M3" }, switches = { { "Q", "normal" } } }),
    lever("Over", "E3", "Z", { switches = { { "Q", "reverse" } } }),
    -- 現場扱いの転てつ器 S
    lever("Site", "A4", "B4", { route = { "M4" }, switches = { { "S", "normal" } } }),
}, "\n")

-- ビルドと同じ生成器で、Lua にする
local function generate(toml)
    local tmp = os.tmpname()
    local f = assert(io.open(tmp, "w"))
    f:write(toml)
    f:close()
    local p = assert(io.popen('node -e "const fs=require(\'fs\');process.stdout.write(require(\'./build/generate_signal\')'
        .. '.generateSignal(require(\'toml\').parse(fs.readFileSync(process.argv[1],\'utf8\'))))" "' .. tmp .. '"'))
    local code = p:read("a")
    assert(p:close(), "generate_signal に失敗しました")
    os.remove(tmp)
    return code
end
local define = assert(load(generate(TOML), "signal"))()

local c = h.new_checker()
local sw, short

local function setup(title)
    print("--- " .. title)
    sw, short = SoyaBridge.new(), {}
    for _, t in ipairs({ "A", "B", "O", "D", "E", "A2", "B2", "X1", "X2", "A3", "M3", "B3", "E3", "Z", "A4", "M4", "B4", "H1" }) do
        sw:create_track(t, {})
    end
    sw:create_switch("P", { "P" }, { "O" })
    sw:create_switch("H", { "H" }, { "H1" }, true)
    sw:create_switch("Q", { "Q" }, { "Z" })
    sw:create_switch("S", { "S" }, { "M4" }, true)
    define(sw)
end
local function run(n) for _ = 1, n or 6 do h.tick(sw, short) end end
local function lv(name, v) sw.nt:get_signal(name):setInput(v, sw.nt); run() end
local function hr(name) return sw.nt:get_signal(name).HR end
local function k(name) return sw.nt:get_switch(name).K end
local function hand(name, v) sw.nt:get_switch(name).K = v; run() end -- 現場の操作
local function request(name, v) sw:request_switch(name, v); run() end -- ?nt switch

setup("開通てこ: 転換して予約し、区間の転てつ器を鎖錠する")
request("P", -1)
c:check("最初は反位", k("P"), -1)
lv("Op", true)
c:check("反位にすると、定位に転換する", k("P"), 1)
c:check("開通したら予約する", hr("Op"), true)
request("P", -1)
c:check("予約中は、転換できない", k("P"), 1)
lv("Sd", true)
c:check("反位で通る進路は、現示しない", hr("Sd"), false)
c:check("反位で通る進路は、転換もさせない", k("P"), 1)
lv("Sd", false)
lv("Lt", true)
c:check("逆向きの進路は、現示しない", hr("Lt"), false)
lv("Lt", false)

setup("開通てこ: 同じ向きの進路は重ねて通れ、定位に戻しても、その進路があるうちは残る")
lv("Op", true)
short.A = true
lv("Rt", true)
c:check("過走余裕に使う進路は、警戒でない現示をする", hr("Rt"), true)
lv("Op", false)
c:check("Rt が反位の間は、予約が残る", hr("Op"), true)
lv("Rt", false)
run(30)
c:check("Rt も定位にすれば、解ける", hr("Op"), false)
request("P", -1)
run(30)
c:check("接近鎖錠も解けたあとは、転換できる", k("P"), -1)

setup("開通てこ: 列車等が区間を通り抜けても解けない")
lv("Op", true)
short.O = true
run(30)
short.O = nil
run(30)
c:check("在線がなくなっても、予約は残る", hr("Op"), true)

setup("開通てこ: 区間に在線があるうちは、転換も予約もしない")
request("P", -1)
short.O = true
lv("Op", true)
c:check("転換しない", k("P"), -1)
c:check("予約しない", hr("Op"), false)
short.O = nil
run()
c:check("空いたら、転換して予約する", hr("Op") and k("P") == 1, true)

setup("開通てこ: 向きの違う2つは、同時に予約しない")
lv("Op", true)
lv("OpRev", true)
c:check("反位側は、予約しない", hr("OpRev"), false)
c:check("定位側は、予約を保つ", hr("Op") and k("P") == 1, true)
lv("Op", false)
run()
c:check("定位側を戻すと、反位側が予約する", hr("OpRev") and k("P") == -1, true)
lv("OpLeft", true)
c:check("逆向きの開通てこは、予約しない", hr("OpLeft"), false)

setup("開通てこ: 現場扱いの転てつ器は転換せず、現場で開通させたら予約する")
hand("H", -1)
lv("OpSite", true)
c:check("指令では転換しない", k("H"), -1)
c:check("予約しない", hr("OpSite"), false)
hand("H", 1)
c:check("現場で開通させると、予約する", hr("OpSite"), true)

setup("開通てこ: ?nt reset の復位で解ける")
lv("Op", true)
sw:cancel_levers({ "Op" })
run()
c:check("予約が解ける", hr("Op"), false)

setup("閉路鎖錠: 区間に在線があるうちは、進路を構成しない")
short.X2 = true
lv("Cl", true)
c:check("現示しない", hr("Cl"), false)
c:check("接近鎖錠も始めない", sw.nt:get_signal("Cl").ASR, true)
short.X2 = nil
run()
c:check("空いたら現示する", hr("Cl"), true)
short.X1 = true
run()
c:check("現示のあとの在線では、停止にしない", hr("Cl"), true)

setup("閉路鎖錠: 先に構成した進路の予約は、区間に在線しても残る")
lv("Cl", true)
short.A2 = true
short.X1 = true
run()
lv("Cl", false)
c:check("接近鎖錠中は、予約が残る", sw.nt:get_track("B2").dests.Cl ~= nil, true)

setup("進路外の転てつ器: 進路の構成で転換し、鎖錠する")
request("Q", -1)
short.A3 = true
lv("Out", true)
c:check("進路外の転てつ器を定位にする", k("Q"), 1)
c:check("現示する", hr("Out"), true)
request("Q", -1)
c:check("現示中は、転換できない", k("Q"), 1)
lv("Over", true)
c:check("反位で通る進路は、現示しない", hr("Over"), false)
short.A3, short.M3 = nil, true
run()
short.M3, short.B3 = nil, true
run(3)
c:check("着点の手前を抜けても、停車とみなすまでは鎖錠", k("Q"), 1)
run(30)
c:check("停車とみなしたら、解ける", k("Q"), -1)
c:check("待っていた進路が現示する", hr("Over"), true)

setup("進路外の転てつ器: 列車が来ずに取り消したら、接近鎖錠の時素で解ける")
short.A3 = true
lv("Out", true)
lv("Out", false)
request("Q", -1)
c:check("時素が切れるまでは鎖錠", k("Q"), 1)
run(30)
request("Q", -1)
c:check("時素が切れたら転換できる", k("Q"), -1)

setup("進路外の転てつ器: その関連区間に在線があれば、転換も現示もしない")
request("Q", -1)
short.Z = true
lv("Out", true)
c:check("転換しない", k("Q"), -1)
c:check("現示しない", hr("Out"), false)

setup("現場扱い: 指令では転換せず、現場で開通させたら現示する")
hand("S", -1)
lv("Site", true)
c:check("指令では転換しない", k("S"), -1)
c:check("現示しない", hr("Site"), false)
c:check("てこは反位のまま", sw.nt:get_signal("Site"):getInput(), true)
hand("S", 1)
c:check("現場で開通させると、現示する", hr("Site"), true)
request("S", -1)
c:check("鎖錠中は、?nt switch でも転換できない", k("S"), 1)

setup("現場扱い: 開通が失われたら停止し、接近鎖錠は時素で解ける")
hand("S", 1)
short.A4 = true
lv("Site", true)
c:check("現示する", hr("Site"), true)
hand("S", 0)
c:check("停止する", hr("Site"), false)
c:check("接近鎖錠は残る", sw.nt:get_signal("Site").ASR, false)
run(30)
c:check("時素で接近鎖錠が解ける", sw.nt:get_signal("Site").ASR, true)

setup("現場扱い: 鎖錠がなければ、?nt switch で転換できる")
request("S", 1)
c:check("定位にできる", k("S"), 1)
request("S", -1)
c:check("反位にできる", k("S"), -1)
short.M4 = true
request("S", 1)
c:check("関連区間に在線があれば、転換できない", k("S"), -1)

c:report()
