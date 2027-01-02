-- N-TRACS Core [Track]
local NtracsObject   = require("src.n_tracs_core.n_tracs_object")
local BookType       = require("src.n_tracs_core.track.book_type")
local RouteDirection = require("src.n_tracs_core.signal.route_direction")
local Signal         = require("src.n_tracs_core.signal.signal")
local Switch         = require("src.n_tracs_core.switch.switch")

---軌道回路に関するものです
---@class Track:NtracsObject
---@field relatedLever string
---@field book BookType
---@field direction RouteDirection
---@field private beforeRouteLockItem string
---@field private short boolean
---@field private dests table<string, DestinationBook> 着点の予約。てこの名前をキーにする。重ねて持てるのは誘導のときだけ
---@field bookDest BookType 着点の予約のうち、いちばん新しいものの状態。設定や ARC から見るための写し
---@field destRelatedLever string 同じ予約の持ち主
---@field private overRuns table<string, {direction: RouteDirection, opening: boolean}> 過走余裕の予約。てこの名前をキーにし、重ねて持てる
---@field private overRunsFreed table<string, boolean> この周期に解いた過走余裕の予約の持ち主
---@field private wasShort boolean 前の周期の在線
---@field private timers table<string, number> キー別の共通タイマー(tick)
---@field private timerOps table<string, {reset: boolean?, delta: number?}> 次のprocessで反映するタイマー操作
local Track          = {}

---@class DestinationBook
---@field state BookType 過走防護中(DestinationActive)か、過走防護解除(DestinationExpired)
---@field direction RouteDirection
---@field before string 前要素
---@field timer number 過走防護タイマーの残り(tick)
---@field overran boolean 着点に来た列車等が過走した。タイマーが切れるまで、着点予約を残す

---抽象軌道回路データを作成します
---@param itemName string 抽象軌道回路名称です
---@return Track
function Track.new(itemName)
    local obj = NtracsObject.create_instance(NtracsObject.new(), Track)
    obj.name = "Track"
    obj.itemName = itemName
    obj.relatedLever = nil
    obj.book = BookType.NoBook
    obj.direction = RouteDirection.None
    obj.beforeRouteLockItem = nil
    obj.dests = {}
    obj.bookDest = BookType.NoBook
    obj.destRelatedLever = ""
    obj.overRuns = {}
    obj.overRunsFreed = {}
    obj.wasShort = false
    obj.timers = {}
    obj.timerOps = {}
    return obj
end

---軌道回路共通のタイマー(キー別)を、次のprocessで進める予約をします。
---Area callbackなど複数の箇所から同じティックに何度呼んでも、進むのは1回分だけです。
---反映は次のprocessなので、同じティックの間はget_timer()の値が変わりません。
---@param key string
---@param deltaTick number
function Track:advance_timer(key, deltaTick)
    local op = self.timerOps[key] or {}
    self.timerOps[key] = op
    op.delta = op.delta or deltaTick
end

---軌道回路共通のタイマー(キー別)を、次のprocessで0に戻す予約をします。
---同じティックにadvance_timer()もあれば、0に戻してから1回分進みます(呼び出し順は問いません)。
---@param key string
function Track:reset_timer(key)
    local op = self.timerOps[key] or {}
    self.timerOps[key] = op
    op.reset = true
end

---軌道回路共通のタイマー(キー別)の値(tick)を返します。一度も進めていなければ0です。
---@param key string
---@return number
function Track:get_timer(key)
    return self.timers[key] or 0
end

---@param lever string
---@param nt Ntracs
function Track:book_temporary(lever, nt)
    if self.book == BookType.NoBook then
        self.relatedLever = lever
        self.book = BookType.Temporary
        self.direction = nt:get_signal(lever).direction
    end
end

---@param lever string
---@param nt Ntracs
function Track:book_start_temporary(lever, nt)
    if self.book == BookType.NoBook then
        self.book = BookType.Temporary
        self.relatedLever = lever
        self.direction = nt:get_signal(lever).direction
    end
end

---@param lever string
---@param routeLockBefore string
---@param nt Ntracs
function Track:book_route_lock(lever, routeLockBefore, nt)
    self.relatedLever = lever
    self.beforeRouteLockItem = routeLockBefore
    self.book = BookType.RouteLock
    self.direction = nt:get_signal(lever).direction
end

---@param lever string
---@param nt Ntracs
function Track:book_start(lever, nt)
    if self.book == BookType.Temporary and self.relatedLever == lever and self:is_dest_ready_for_start(lever, nt) then
        self.book = BookType.Start
        self.beforeRouteLockItem = lever
    end
end

---この区間のすべての過走余裕の予約が、指定の方向かを取得します
---@param direction RouteDirection
---@return boolean
function Track:is_over_run_direction(direction)
    for _, over in pairs(self.overRuns) do
        if over.direction ~= direction then return false end
    end
    return true
end

---着点と過走余裕の予約が、この区間を発点とする進路の妨げにならないかを取得します
---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_dest_ready_for_start(lever, nt)
    local dir = nt:get_signal(lever).direction
    for _, dest in pairs(self.dests) do
        if dest.state == BookType.DestinationActive and dest.direction ~= dir then return false end
    end
    return self:is_over_run_direction(dir)
end

---いちばん新しい着点の予約を、bookDest と destRelatedLever に写します
---@private
function Track:mirror_destination()
    if not self.dests[self.destRelatedLever] then
        self.destRelatedLever = ""
        for name in pairs(self.dests) do
            if self.destRelatedLever == "" or name < self.destRelatedLever then self.destRelatedLever = name end
        end
    end
    local dest = self.dests[self.destRelatedLever]
    self.bookDest = dest and dest.state or BookType.NoBook
end

---@param lever string
---@param routeLockBefore string
---@param nt Ntracs
function Track:book_destination(lever, routeLockBefore, nt)
    if self.book == BookType.Temporary and self.relatedLever == lever then
        self.book = BookType.NoBook
        self.relatedLever = nil
    end
    self.dests[lever] = {
        state = BookType.DestinationActive,
        direction = nt:get_signal(lever).direction,
        before = routeLockBefore,
        timer = nt:get_signal(lever).overrunTime,
        overran = false,
    }
    self.destRelatedLever = lever
    self:mirror_destination()
end

---過走防護タイマーを初期値に戻し、着点予約を「過走防護中」に戻します。自分の着点予約でなければ何もしません。
---進行を指示する信号を現示している間に呼び、それまでに別の列車等が着点にいた時間を、
---これから来る列車等の停車と取り違えないようにします。
---@param lever string
---@param nt Ntracs
function Track:restart_destination_timer(lever, nt)
    local dest = self.dests[lever]
    if dest then
        dest.state = BookType.DestinationActive
        dest.timer = nt:get_signal(lever).overrunTime
        dest.overran = false
        self:mirror_destination()
    end
end

---@param lever string
---@param nt Ntracs
function Track:book_over_run(lever, nt)
    if self.book == BookType.Temporary and self.relatedLever == lever then
        self.book = BookType.NoBook
        self.relatedLever = nil
    end
    self.overRuns[lever] = { direction = nt:get_signal(lever).direction, opening = false }
end

---過走余裕の予約ができるか、すでに自分の予約があるかを取得します。
---同じ方向の進路が予約した区間にも、在線がなければ重ねて予約できます。
---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_ready_for_over_run(lever, nt)
    if self:is_over_run_lock(lever) then return true end
    local dir = nt:get_signal(lever).direction
    local mainOk = (self.book == BookType.NoBook)
        or (self.book == BookType.Temporary and self.relatedLever == lever)
        or (self.book == BookType.Start and self.direction == dir)
        or (self.book == BookType.RouteLock and self.direction == dir and not self.short)
    for _, dest in pairs(self.dests) do
        if dest.direction ~= dir or self.short then return false end
    end
    return mainOk and self:is_over_run_direction(dir)
end

---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_ready_for_book_temporary(lever, nt)
    local dir = nt:get_signal(lever).direction
    local mainOk = (self.book == BookType.NoBook)
        or (self.book == BookType.Temporary and self.relatedLever == lever)
        or (self.book == BookType.Start and self.direction == dir)
    return mainOk and self.bookDest == BookType.NoBook and self:is_over_run_direction(dir)
end

---着点として仮予約できるかを取得します。
---誘導信号の進路は、着点に列車等がいて、先の進路の接近鎖錠がすべて解けていれば、先の着点の予約に重ねられます(CoreRequirements.tla の D-10)
---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_ready_for_destination(lever, nt)
    local signal = nt:get_signal(lever)
    if self.bookDest == BookType.NoBook or not signal:is_call_on() then
        return self:is_ready_for_book_temporary(lever, nt)
    end
    for name in pairs(self.dests) do
        if not nt:get_signal(name):under_route_lock_b() then return false end
    end
    return self.short and self:is_over_run_direction(signal.direction)
        and (self.book == BookType.NoBook
            or (self.book == BookType.Start and self.direction == signal.direction))
end

---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_ready_for_book_start(lever, nt)
    local mainOk = (self.book == BookType.NoBook)
        or (self.book == BookType.Temporary and self.relatedLever == lever)
        or (self.book == BookType.Start and self.relatedLever == lever)
    return mainOk and self:is_dest_ready_for_start(lever, nt)
end

---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_booked_temporary(lever, nt)
    local dir = nt:get_signal(lever).direction
    return (self.book == BookType.Temporary and self.relatedLever == lever)
        or (self.book == BookType.Start and self.direction == dir)
end

---発点を、自分で予約しているかを取得します。ほかの進路の着点の予約は、自分の予約に数えません
---@param lever string
---@return boolean
function Track:is_booked_start(lever)
    return (self.book == BookType.Temporary or self.book == BookType.Start) and self.relatedLever == lever
end

---ほかのてこが、発点として本予約しているかを取得します
---進路の途中の区間がこの状態なら、進路を予約してはいけません。発点の予約を上書きしてしまうためです。
---@param lever string
---@return boolean
function Track:is_start_of_other(lever)
    return self.book == BookType.Start and self.relatedLever ~= lever
end

---@param lever string
---@return boolean
function Track:is_route_lock(lever)
    return self.book == BookType.RouteLock and self.relatedLever == lever
end

---過走余裕の区間として、指定のてこが自分で予約しているかを取得します
---@param lever string
---@return boolean
function Track:is_over_run_lock(lever)
    return self.overRuns[lever] ~= nil
end

---開通てこが、この区間を予約できるかを取得します。ほかの予約が、すべて同じ方向のときだけtrueです。
---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_claimable_for_opening(lever, nt)
    local dir = nt:get_signal(lever).direction
    for _, dest in pairs(self.dests) do
        if dest.direction ~= dir then return false end
    end
    return (self.book == BookType.NoBook or (self.book ~= BookType.Temporary and self.direction == dir))
        and self:is_over_run_direction(dir)
end

---開通てこによる過走余裕の予約。在線がなくなっても自動では解けません。同じ方向の進路は、重ねて予約できます。
---@param lever string
---@param nt Ntracs
function Track:book_opening(lever, nt)
    self.overRuns[lever] = { direction = nt:get_signal(lever).direction, opening = true }
end

---開通てこの予約を解きます
---@param lever string
function Track:release_opening(lever)
    self.overRuns[lever] = nil
end

---この周期に、指定のてこの過走余裕の予約が解けたかを取得します
---@param lever string
---@return boolean
function Track:is_over_run_freed(lever)
    return self.overRunsFreed[lever] or false
end

---@param lever string
---@return boolean
function Track:is_destination_locked(lever)
    return self.dests[lever] ~= nil
end

---@param lever string
---@return boolean
function Track:is_start_locked(lever)
    return self.book == BookType.Start and self.relatedLever == lever
end

---@param temporaryIsNotLocked boolean
---@return boolean
function Track:is_locked(temporaryIsNotLocked)
    if next(self.dests) or next(self.overRuns) then
        return true
    end
    if temporaryIsNotLocked then
        return (self.book ~= BookType.NoBook) and (self.book ~= BookType.Temporary)
    else
        return self.book ~= BookType.NoBook
    end
end

---この区間の予約が、関連する転てつ器を鎖錠するかを取得します。
---発点の予約は鎖錠しません。進路が防護するのは、発点より先だからです(CoreRequirements.tla の D-15)。
---@param temporaryIsNotLocked boolean
---@param nt Ntracs
---@return boolean
function Track:is_switch_locked(temporaryIsNotLocked, nt)
    if self.book == BookType.Start
        or (self.book == BookType.Temporary and nt:get_signal(self.relatedLever).startTrack == self.itemName) then
        return next(self.dests) ~= nil or next(self.overRuns) ~= nil
    end
    return self:is_locked(temporaryIsNotLocked)
end

---この区間が、leverの進路の次の区間の予約解除を抑えていなければtrueを返します。
---抑えるのは、leverの進路自身が、進路鎖錠か着点(過走防護中)として予約している間だけです。
---他の進路の予約は見ません。見ると、先に解けた手前の区間を他の進路が予約したときに、着点の予約が残り続けます。
---@param lever string
---@return boolean
function Track:under_route_lock_b(lever)
    local dest = self.dests[lever]
    return not ((self.book == BookType.RouteLock and self.relatedLever == lever)
        or (dest ~= nil and dest.state == BookType.DestinationActive))
end

---ポリモーフィズム的に取り扱う。ひとつ前のNtracsObjectを調べる。
---@param item string
---@param lever string 予約を解こうとしている進路のてこ
---@param nt Ntracs
---@return boolean
function CheckUnlockRouteLock(item, lever, nt)
    if item == nil then return true end
    local item_obj = nt:get_track_may_nil(item) or nt:get_signal_may_nil(item)
    return (item_obj and item_obj:under_route_lock_b(lever)) or false
end

---抽象軌道回路内に在線があればtrueを返却します
---@return boolean
function Track:is_short()
    return self.short
end

---processを呼び出す前に実行してください。状態を設定します
---@param isShort boolean
function Track:before_process(isShort)
    self.wasShort = self.short or false
    self.short = isShort
end

---この区間を着点とする列車等が、この周期に過走し始めたかを取得します(CoreRequirements.tla の D-13)。
---着点より先の信号機の現示に従って進んだときは、通過であり、過走ではありません。
---@param owner string 着点の予約の持ち主
---@param nt Ntracs
---@return boolean
function Track:is_overrun_starting(owner, nt)
    if not self.wasShort then return false end
    local lever = nt:get_signal(owner)
    for _, name in ipairs(lever.overrunLock) do
        local track = nt:get_track(name)
        if track:is_over_run_lock(owner) and track.short and not track.wasShort
            and not track:is_passed_from(self.itemName, lever.direction, nt) then
            return true
        end
    end
    return false
end

---指定の着点を発点とする同じ方向の進路が、この区間を予約していて、この区間への進入を通過とみなせるかを取得します。
---進路の最初の区間なら、その進路の信号機が進行を指示する信号を現示していたことも要ります。
---@param startTrack string
---@param direction RouteDirection
---@param nt Ntracs
---@return boolean
function Track:is_passed_from(startTrack, direction, nt)
    local function passed(lever)
        local signal = nt:get_signal(lever)
        return signal.startTrack == startTrack and signal.direction == direction
            and ((signal.routeLock[1] or signal.destination) ~= self.itemName or signal.HyR)
    end
    for name in pairs(self.dests) do
        if passed(name) then return true end
    end
    return self.book == BookType.RouteLock and passed(self.relatedLever)
end

---毎ループごとに呼び出してください
---@param deltaTick number
---@param nt Ntracs
function Track:process(deltaTick, nt)
    if next(self.timerOps) then
        for key, op in pairs(self.timerOps) do
            self.timers[key] = (op.reset and 0 or (self.timers[key] or 0)) + (op.delta or 0)
        end
        self.timerOps = {}
    end

    if self.book == BookType.RouteLock then
        if (not self.short) and CheckUnlockRouteLock(self.beforeRouteLockItem, self.relatedLever, nt) then
            self.book = BookType.NoBook
        end
    elseif self.book == BookType.Start then
        if CheckUnlockRouteLock(self.beforeRouteLockItem, self.relatedLever, nt) then
            self.book = BookType.NoBook
        end
    elseif self.book == BookType.Temporary then
        if not nt:get_signal(self.relatedLever):getInput() then
            self.book = BookType.NoBook
        end
    elseif self.book == BookType.NoBook then
        -- do nothing
    else
        if self.itemName then
            error("Book mode is wrong (main): " .. tostring(self.itemName))
        end
    end

    for name, dest in pairs(self.dests) do
        if dest.state == BookType.DestinationActive then
            if self:is_overrun_starting(name, nt) then dest.overran = true end
            if self.short or dest.overran then
                dest.timer = dest.timer - deltaTick
                if dest.timer < 0 then
                    dest.state = BookType.DestinationExpired
                    dest.overran = false
                end
            end
        end
        -- 過走した列車等は着点へ後退することがあるので、タイマーが切れるまで着点予約を残す
        if (not self.short) and (not dest.overran) and CheckUnlockRouteLock(dest.before, name, nt) then
            self.dests[name] = nil
        end
    end
    self:mirror_destination()

    -- 過走余裕の予約は、持ち主ごとに解く。先の進路が同じ区間を予約しても消さない
    self.overRunsFreed = {}
    for name, over in pairs(self.overRuns) do
        if (not over.opening) and (not self.short)
            and CheckUnlockRouteLock(nt:get_signal(name).destination, name, nt) then
            self.overRuns[name] = nil
            self.overRunsFreed[name] = true
        end
    end

    if self.book == BookType.NoBook then
        self.relatedLever = ""
        self.beforeRouteLockItem = ""
        self.direction = RouteDirection.None
    end
end

return Track
