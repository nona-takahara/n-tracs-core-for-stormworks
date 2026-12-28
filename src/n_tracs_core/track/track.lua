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
---@field private bookDest BookType
---@field private destRelatedLever string
---@field private destDirection RouteDirection
---@field private destBeforeRouteLockItem string
---@field private destTimer number
---@field private destTimerStarted boolean
---@field private timers table<string, number> キー別の共通タイマー(tick)
---@field private timerOps table<string, {reset: boolean?, delta: number?}> 次のprocessで反映するタイマー操作
local Track          = {}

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
    obj.bookDest = BookType.NoBook
    obj.destRelatedLever = nil
    obj.destDirection = RouteDirection.None
    obj.destBeforeRouteLockItem = nil
    obj.destTimer = 0
    obj.destTimerStarted = false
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
    local dir = nt:get_signal(lever).direction
    local subOk = (self.bookDest == BookType.NoBook)
        or (self.bookDest == BookType.DestinationExpired)
        or (self.bookDest == BookType.DestinationActive and self.destDirection == dir)
    if self.book == BookType.Temporary and self.relatedLever == lever and subOk then
        self.book = BookType.Start
        self.beforeRouteLockItem = lever
    end
end

---@param lever string
---@param routeLockBefore string
---@param nt Ntracs
function Track:book_destination(lever, routeLockBefore, nt)
    if self.book == BookType.Temporary and self.relatedLever == lever then
        self.book = BookType.NoBook
        self.relatedLever = nil
    end
    self.bookDest = BookType.DestinationActive
    self.destRelatedLever = lever
    self.destBeforeRouteLockItem = routeLockBefore
    self.destDirection = nt:get_signal(lever).direction
    self.destTimer = nt:get_signal(lever).overrunTime
    self.destTimerStarted = false
end

---過走防護タイマーを初期値に戻し、着点予約を「過走防護中」に戻します。自分の着点予約でなければ何もしません。
---進行を指示する信号を現示している間に呼び、それまでに別の列車等が着点にいた時間を、
---これから来る列車等の停車と取り違えないようにします。
---@param lever string
---@param nt Ntracs
function Track:restart_destination_timer(lever, nt)
    if self:is_destination_locked(lever) then
        self.bookDest = BookType.DestinationActive
        self.destTimer = nt:get_signal(lever).overrunTime
        self.destTimerStarted = false
    end
end

---@param lever string
---@param nt Ntracs
function Track:book_over_run(lever, nt)
    self.bookDest = BookType.RouteOver
    self.destRelatedLever = lever
    self.destBeforeRouteLockItem = nt:get_signal(lever).destination
    self.destDirection = nt:get_signal(lever).direction
end

---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_ready_for_book_temporary(lever, nt)
    local dir = nt:get_signal(lever).direction
    local mainOk = (self.book == BookType.NoBook)
        or (self.book == BookType.Temporary and self.relatedLever == lever)
        or (self.book == BookType.Start and self.direction == dir)
    if not mainOk then return false end
    return (self.bookDest == BookType.NoBook)
        or (self.bookDest == BookType.RouteOver and self.destDirection == dir)
end

---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_ready_for_book_start(lever, nt)
    local dir = nt:get_signal(lever).direction
    local mainOk = (self.book == BookType.NoBook)
        or (self.book == BookType.Temporary and self.relatedLever == lever)
        or (self.book == BookType.Start and self.relatedLever == lever)
    if not mainOk then return false end
    return (self.bookDest == BookType.NoBook)
        or (self.bookDest == BookType.DestinationExpired)
        or (self.bookDest == BookType.DestinationActive and self.destDirection == dir)
end

---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_booked_temporary(lever, nt)
    local dir = nt:get_signal(lever).direction
    return (self.book == BookType.Temporary and self.relatedLever == lever)
        or (self.book == BookType.Start and self.direction == dir)
        or (self.bookDest == BookType.RouteOver and self.destDirection == dir)
end

---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_booked_start(lever, nt)
    local dir = nt:get_signal(lever).direction
    return (self.book == BookType.Temporary and self.relatedLever == lever)
        or (self.book == BookType.Start and self.relatedLever == lever)
        or (self.bookDest == BookType.DestinationExpired)
        or (self.bookDest == BookType.DestinationActive and self.destDirection == dir)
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

---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_over_run_lock(lever, nt)
    local dir = nt:get_signal(lever).direction
    if self.bookDest == BookType.RouteOver and self.destRelatedLever == lever then
        return true
    end
    if self.book == BookType.RouteLock and self.direction == dir then
        return true
    end
    if self.bookDest == BookType.RouteOver and self.destDirection == dir then
        local owner = nt:get_signal_may_nil(self.destRelatedLever)
        if owner and type(owner.is_opening_lever) == "function" and owner:is_opening_lever() then
            return true
        end
    end
    return false
end

---開通てこが当該区間を(再)宣言できる状態か確認します。空き、または既に自分自身が保持している場合のみtrueです。
---@param lever string
---@return boolean
function Track:is_claimable_for_opening(lever)
    return self.bookDest == BookType.NoBook
        or (self.bookDest == BookType.RouteOver and self.destRelatedLever == lever)
end

---開通てこによる過走防護方向の予約(bookDestのみ変更)。
---destBeforeRouteLockItemに開通てこ自身(lever)を設定することで、under_route_lock_b()が常にfalseを返す
---開通てこの性質を利用し、在線解除だけでは自動的に解放されないようにします(実信号機の本予約で明示的に
---book_over_run()が呼ばれるまで保持し続けます)。既存のbook_over_run()をそのまま流用すると
---destBeforeRouteLockItemがnt:get_signal(lever).destinationを参照しようとしてnilになり
---(開通てこにはdestinationフィールドが存在しないため)、非在線時に毎ティック自動解放されてしまうため、
---専用の関数として新設しています。
---@param lever string
---@param nt Ntracs
function Track:book_opening(lever, nt)
    self.bookDest = BookType.RouteOver
    self.destRelatedLever = lever
    self.destBeforeRouteLockItem = lever
    self.destDirection = nt:get_signal(lever).direction
end

---@param lever string
---@return boolean
function Track:is_destination_locked(lever)
    return self.destRelatedLever == lever
        and (self.bookDest == BookType.DestinationActive
            or self.bookDest == BookType.DestinationExpired)
end

---@param lever string
---@param nt Ntracs
---@return boolean
function Track:is_start_locked(lever, nt)
    local dir = nt:get_signal(lever).direction
    return (self.book == BookType.Start and self.relatedLever == lever)
        or (self.bookDest == BookType.DestinationExpired)
        or (self.bookDest == BookType.DestinationActive and self.destDirection == dir)
end

---@param temporaryIsNotLocked boolean
---@return boolean
function Track:is_locked(temporaryIsNotLocked)
    if self.bookDest == BookType.DestinationActive or self.bookDest == BookType.DestinationExpired then
        return true
    end
    if temporaryIsNotLocked then
        return (self.book ~= BookType.NoBook) and (self.book ~= BookType.Temporary)
    else
        return self.book ~= BookType.NoBook
    end
end

---この区間が、leverの進路の次の区間の予約解除を抑えていなければtrueを返します。
---抑えるのは、leverの進路自身が、進路鎖錠か着点(過走防護中)として予約している間だけです。
---他の進路の予約は見ません。見ると、先に解けた手前の区間を他の進路が予約したときに、着点の予約が残り続けます。
---@param lever string
---@return boolean
function Track:under_route_lock_b(lever)
    return not ((self.book == BookType.RouteLock and self.relatedLever == lever)
        or (self.bookDest == BookType.DestinationActive and self.destRelatedLever == lever))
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
    self.short = isShort
end

---毎ループごとに呼び出してください
---@param deltaTick number
---@param nt Ntracs
function Track:process(deltaTick, nt)
    for key, op in pairs(self.timerOps) do
        self.timers[key] = (op.reset and 0 or (self.timers[key] or 0)) + (op.delta or 0)
    end
    self.timerOps = {}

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

    if self.bookDest == BookType.DestinationActive then
        if self.short then
            if not self.destTimerStarted then self.destTimerStarted = true end
            self.destTimer = math.max(self.destTimer - deltaTick, -1)
            if self.destTimer < 0 then
                self.bookDest = BookType.DestinationExpired
            end
        end

        if (not self.short) and CheckUnlockRouteLock(self.destBeforeRouteLockItem, self.destRelatedLever, nt) then
            self.bookDest = BookType.NoBook
        end
    elseif self.bookDest == BookType.DestinationExpired then
        if (not self.short) and CheckUnlockRouteLock(self.destBeforeRouteLockItem, self.destRelatedLever, nt) then
            self.bookDest = BookType.NoBook
        end
    elseif self.bookDest == BookType.RouteOver then
        if (not self.short) and CheckUnlockRouteLock(self.destBeforeRouteLockItem, self.destRelatedLever, nt) then
            self.bookDest = BookType.NoBook
        end
    end

    if self.book == BookType.NoBook then
        self.relatedLever = ""
        self.beforeRouteLockItem = ""
        self.direction = RouteDirection.None
    end
    if self.bookDest == BookType.NoBook then
        self.destRelatedLever = ""
        self.destBeforeRouteLockItem = ""
        self.destDirection = RouteDirection.None
        self.destTimer = -1
    end
end

return Track
