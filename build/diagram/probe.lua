-- 図面(pnpm diagram)のために、switch.lua の登録と、update_callback が出しうる現示を調べる。
-- 引数: switch.lua の場所("" なら読まない)、停止のほかの現示コード(コンマ区切り)
-- 標準入力: 信号機ごとの「名前 \0 update_callback \0」の並び
local switch_path, codes = arg[1], { 0 }
for code in arg[2]:gmatch("%d+") do codes[#codes + 1] = math.tointeger(tonumber(code)) end

local function encode(v)
    if type(v) == "table" then
        local out = {}
        if v[1] ~= nil or next(v) == nil then
            for i, x in ipairs(v) do out[i] = encode(x) end
            return "[" .. table.concat(out, ",") .. "]"
        end
        for k, x in pairs(v) do out[#out + 1] = encode(tostring(k)) .. ":" .. encode(x) end
        return "{" .. table.concat(out, ",") .. "}"
    elseif type(v) == "string" then
        return '"' .. v:gsub('[%c"\\]', function(c) return ("\\u%04x"):format(c:byte()) end) .. '"'
    end
    return tostring(v)
end

local result = { points = {}, directions = {}, levers = {}, signals = {} }

if switch_path ~= "" then
    local SetRoute = require("src.n_tracs_core.switch.set_route")
    local recorder = {
        create_switch = function(_, name, ends, tracks, site)
            table.insert(result.points, { name = name, ends = ends, tracks = tracks or {}, site = site == true })
        end,
        create_traffic_direction_switch = function(_, name, tracks)
            table.insert(result.directions, { name = name, tracks = tracks })
        end,
        create_traffic_direction_lever = function(_, name, direction, own, opposite)
            local position = direction == SetRoute.Reverse and "reverse" or "normal"
            table.insert(result.levers, { name = name, position = position, own = own, opposite = opposite })
        end,
    }
    assert(loadfile(switch_path))()(setmetatable(recorder, { __index = function() return function() end end }))
end

-- コールバックが読む値を1つずつ変え、すべての組み合わせで動かす
local LIMIT = 20000
local function explore(callback)
    local stack, seen, fallback, runs = {}, {}, {}, 0
    repeat
        local depth, memo = 0, {}
        local function pick(key, domain)
            if memo[key] == nil then
                depth = depth + 1
                stack[depth] = stack[depth] or { i = 1, n = #domain }
                memo[key] = domain[stack[depth].i]
            end
            return memo[key]
        end
        local BOTH = { true, false }
        local function signal(name)
            return setmetatable({}, { __index = function(_, k)
                if k == "aspect" then return pick(name .. ".aspect", codes) end
                if k == "HR" then return pick(name .. ".HR", BOTH) end
                -- HR が扛上していれば、HyR も必ず扛上している
                if k == "HyR" then return pick(name .. ".HR", BOTH) or pick(name .. ".HyR", BOTH) end
                error("信号機の " .. tostring(k) .. " は、図面では扱えません")
            end })
        end
        local nt = setmetatable({
            get_signal = function(_, name) return signal(name) end,
            get_signal_may_nil = function(_, name) return signal(name) end,
            get_track = function(_, name)
                return setmetatable({ is_short = function() return pick("track " .. name, BOTH) end }, {
                    __index = function(_, k) error("軌道回路の " .. tostring(k) .. " は、図面では扱えません") end,
                })
            end,
        }, { __index = function(_, k) error("nt." .. tostring(k) .. " は、図面では扱えません") end })
        local aspect = callback(signal(""), nt, 1)
        if math.type(aspect) ~= "integer" then error("現示が整数ではありません: " .. tostring(aspect)) end
        seen[aspect] = true
        if memo[".HR"] == false and memo[".HyR"] then fallback[aspect] = true end
        runs = runs + 1
        if runs > LIMIT then error("条件の組み合わせが多すぎます") end
        while #stack > 0 and stack[#stack].i == stack[#stack].n do stack[#stack] = nil end
        if #stack > 0 then stack[#stack].i = stack[#stack].i + 1 end
    until #stack == 0
    local function sorted(set)
        local list = {}
        for a in pairs(set) do if a ~= 0 then list[#list + 1] = a end end
        table.sort(list)
        return list
    end
    return sorted(seen), sorted(fallback)
end

local input = io.read("a")
if input ~= "" then
    u = require("res.utils")
    for name, code in input:gmatch("([^\0]*)\0([^\0]*)\0") do
        local entry = { name = name }
        local ok, err = pcall(function()
            entry.aspects, entry.fallback = explore(assert(load("return " .. code, "=update_callback"))())
        end)
        if not ok then entry.error = tostring(err) end
        table.insert(result.signals, entry)
    end
end
io.write(encode(result))
