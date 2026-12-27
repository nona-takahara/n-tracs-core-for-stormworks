-- Lua の実コード(Track)を、初期状態から届く全状態・全入力・両方の処理順で動かし、
-- 遷移を LuaTransitions.tla の形で標準出力に書く。
-- リポジトリの最上位で: lua docs/implementation/verification-sample/record_transitions.lua
local Ntracs = require("src.n_tracs_core.ntracs")
local BookType = require("src.n_tracs_core.track.book_type")

local IDS = { "M1", "M2" }
local NAME = { [BookType.NoBook] = "NoBook", [BookType.RouteLock] = "RouteLock" }

local function run(from, short, asr, order)
    local nt = Ntracs.new()
    for _, id in ipairs(IDS) do nt:create_track(id) end
    nt:create_signal("S", "M1", "M2", {}, IDS, {}, {}, 2, {}, 0, 0, false, {}, function() return 0 end)
    nt:get_signal("S").ASR = asr
    local before = "S"
    for i, id in ipairs(IDS) do
        if from[i] == "RouteLock" then nt:get_track(id):book_route_lock("S", before, nt) end
        nt:get_track(id):before_process(short[i])
        before = id
    end
    for _, i in ipairs(order) do nt:get_track(IDS[i]):process(6, nt) end
    -- 写像: Lua の状態から、モデルにある値だけを取り出す
    local to = {}
    for i, id in ipairs(IDS) do to[i] = assert(NAME[nt:get_track(id).book], "モデルにない予約") end
    return to
end

local function fn(v, q)
    local f = q and '"%s"' or "%s"
    return string.format("[M1 |-> " .. f .. ", M2 |-> " .. f .. "]",
        q and v[1] or tostring(v[1]):upper(), q and v[2] or tostring(v[2]):upper())
end

local queue, seen, rows, dup = { { "RouteLock", "RouteLock" } }, { ["RouteLock,RouteLock"] = true }, {}, {}
local head = 1
while queue[head] do
    local from = queue[head]
    head = head + 1
    for bits = 0, 7 do
        local short, asr = { bits & 1 ~= 0, bits & 2 ~= 0 }, bits & 4 ~= 0
        for _, order in ipairs({ { 1, 2 }, { 2, 1 } }) do
            local to = run(from, short, asr, order)
            local row = string.format("[from |-> %s, short |-> %s, asr |-> %s, to |-> %s]",
                fn(from, true), fn(short), tostring(asr):upper(), fn(to, true))
            if not dup[row] then dup[row] = true; rows[#rows + 1] = row end
            local key = table.concat(to, ",")
            if not seen[key] then seen[key] = true; queue[#queue + 1] = to end
        end
    end
end

print("---- MODULE LuaTransitions ----")
print("LuaTransitions == {\n  " .. table.concat(rows, ",\n  ") .. "}")
print("====")
