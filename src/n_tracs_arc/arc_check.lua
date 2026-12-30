-- ARC設定(res/arc.lua)の検査。ビルド時(pnpm build)に、デスクトップのLuaで build/check_arc.lua から呼ぶ。
-- アドオンには同梱せず、Stormworksの実行時には動かない(script.luaからrequireしない)。
-- 誤りは、呼び出し側(build/check_arc.lua)がコンソールに出すための文字列の一覧で返す。

local M = {}

---設定が参照するもの(軌道回路・てこ・資源・予約)が存在し、形が正しいことを確認する
---@param config table res/arc.lua の設定
---@param nt Ntracs
---@return string[] errors 空なら誤りなし
function M.check(config, nt)
    local errors = {}
    local function add(msg) table.insert(errors, msg) end

    if type(config.parse) ~= "function" then add("config.parse must be a function") end
    if type(config.train_id) ~= "function" then add("config.train_id must be a function") end

    local reservations = config.reservations or {}

    for name, r in pairs(reservations) do
        for _, t in ipairs(r.section or {}) do
            if not nt:get_track_may_nil(t) then add("reservation " .. name .. " section: track " .. tostring(t) .. " is not found") end
        end
    end

    for name, st in pairs(config.stations or {}) do
        local function fail(msg) add("[ARC:" .. name .. "] " .. msg) end
        local resources = st.resources or {}
        local function check_track(t, what)
            if not nt:get_track_may_nil(t) then fail(what .. ": track " .. tostring(t) .. " is not found") end
        end
        local function check_res(r, what)
            if not resources[r] then fail(what .. ": resource " .. tostring(r) .. " is not defined") end
        end

        for res, tracks in pairs(resources) do
            for _, t in ipairs(tracks) do check_track(t, "resource " .. res) end
        end
        for _, seq in ipairs(st.sequences or {}) do
            local at = "sequence " .. tostring(seq.id)
            if type(seq.moves) ~= "table" or #seq.moves == 0 then
                fail(at .. " has no moves")
            elseif type(seq.match) ~= "table" or type(seq.match.at) ~= "table" or type(seq.match.accept) ~= "function" then
                fail(at .. ": match.at (table) and match.accept (function) are required")
            else
                for _, t in ipairs(seq.match.at) do check_track(t, at .. " match.at") end
                for i, move in ipairs(seq.moves) do
                    local mv = at .. " move " .. i
                    if type(move.class) ~= "number" then fail(mv .. ": class is required") end
                    if type(move.enter) ~= "table" then
                        fail(mv .. ": enter is required")
                    else
                        for _, t in ipairs(move.enter) do check_track(t, mv .. " enter") end
                    end
                    if move.start_point then check_track(move.start_point, mv .. " start_point") end
                    if move.early then
                        check_track(move.early.start_point, mv .. " early.start_point")
                        if type(move.early.accept) ~= "function" then fail(mv .. ": early.accept (function) is required") end
                    end
                    if move.start_delay ~= nil then
                        if type(move.start_delay) ~= "number" or move.start_delay <= 0 then
                            fail(mv .. ": start_delay must be a positive number (seconds)")
                        elseif not move.start_point then
                            fail(mv .. ": start_delay requires start_point")
                        end
                    end
                    if move.from then check_res(move.from, mv .. " from") end
                    if move.wait ~= nil and (type(move.wait) ~= "number" or move.wait <= 0) then
                        fail(mv .. ": wait must be a positive number (seconds)")
                    end
                    if type(move.options) ~= "table" or #move.options == 0 then
                        fail(mv .. " has no options")
                    else
                        for _, opt in ipairs(move.options) do
                            local sig = nt:get_signal_may_nil(opt.signal)
                            if not sig then
                                fail(mv .. ": signal " .. tostring(opt.signal) .. " is not found")
                            elseif type(sig.isRouteLocked) ~= "function" then
                                fail(mv .. ": signal " .. opt.signal .. " is not a route lever")
                            end
                            for _, r in ipairs(opt.uses or {}) do check_res(r, mv .. " uses") end
                            if opt.dest then check_res(opt.dest, mv .. " dest") end
                            if opt.settle and not opt.dest then fail(mv .. ": settle requires dest") end
                            if opt.settle and i < #seq.moves then fail(mv .. ": settle is only for the last move") end
                            if opt.reserve then
                                if not reservations[opt.reserve.name] then
                                    fail(mv .. ": reservation " .. tostring(opt.reserve.name) .. " is not defined")
                                end
                                local mode = opt.reserve.mode
                                if mode ~= "hold" and mode ~= "take" and mode ~= "free" then
                                    fail(mv .. ": reserve.mode must be hold, take or free")
                                end
                            end
                        end
                    end
                end
            end
        end
    end
    return errors
end

return M
