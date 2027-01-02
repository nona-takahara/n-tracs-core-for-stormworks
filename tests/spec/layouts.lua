-- 照合に使う小さな配線。モデル(CoreModel.tla)と Lua の実コードは、どちらもこの定義から組み立てる。
-- 信号てこ: { id, start, dest, dir, route, overrun, signalTrack, approach, switches, fallback, controls, stick, closing }
-- stick は保留鎖錠にするか、closing は閉路鎖錠の区間。開通てこの switches は、開通させる転てつ器と向き
-- 時素は接近鎖錠 lock、過走防護 over (tick)
local L, R = 1, 2
local function sig(id, dir, start, route, dest, o)
    o = o or {}
    local st = {}
    for _, t in ipairs(route) do st[#st + 1] = t end
    st[#st + 1] = dest
    return { id = id, kind = "signal", dir = dir, start = start, route = route, dest = dest,
        overrun = o.overrun or {}, signalTrack = o.signalTrack or st, approach = o.approach or { start },
        switches = o.switches or {}, fallback = o.fallback or false, controls = o.controls or {},
        lock = o.lock or 12, over = o.over or 12, stick = o.stick or false, closing = o.closing or {} }
end

return {
    -- 転てつ器を挟む対向2進路
    opposing_switch = {
        tracks = { "A", "M", "B" },
        switches = { { id = "P", related = { "M" } } },
        levers = {
            sig("Rt", R, "A", { "M" }, "B", { switches = { { "P", 1 } } }),
            sig("Lt", L, "B", { "M" }, "A", { switches = { { "P", -1 } } }),
        },
        moves = true,
    },
    -- 転てつ器がなく、予約だけで排除する対向2進路
    opposing_plain = {
        tracks = { "A", "M1", "M2", "B" },
        switches = {},
        levers = {
            sig("Rt", R, "A", { "M1", "M2" }, "B"),
            sig("Lt", L, "B", { "M2", "M1" }, "A"),
        },
    },
    -- 同方向に続く2進路(route_lock は空)と過走防護
    following = {
        tracks = { "A", "B", "C" },
        switches = {},
        levers = {
            sig("R1", R, "A", {}, "B", { overrun = { "C" } }),
            sig("R2", R, "B", {}, "C"),
        },
    },
    -- 同方向に続く2進路。着点が次の進路の発点になる
    following_plain = {
        tracks = { "A", "B", "C" },
        switches = {},
        levers = {
            sig("R1", R, "A", {}, "B"),
            sig("R2", R, "B", {}, "C"),
        },
    },
    -- 過走防護区間が、次の進路の進路鎖錠区間になる。転てつ器もその区間にある
    overrun_chain = {
        tracks = { "A", "B", "C", "D" },
        switches = { { id = "P", related = { "C" } } },
        levers = {
            sig("R1", R, "A", {}, "B", { overrun = { "C" }, fallback = true }),
            sig("R2", R, "B", { "C" }, "D", { switches = { { "P", 1 } } }),
        },
        moves = true,
    },
    -- 進路の途中に、同方向で別の着点へ向かう発点がある。Long は signal_track に進路鎖錠区間を含めない
    start_inside = {
        tracks = { "A", "M", "B", "C" },
        switches = {},
        levers = {
            sig("Long", R, "A", { "M" }, "B", { signalTrack = { "B" } }),
            sig("Short", R, "M", {}, "C", { approach = {} }),
        },
    },
    -- フォールバックありの過走防護と、それに競合する対向進路。現場扱いの転てつ器を含む
    fallback = {
        tracks = { "A", "B", "O", "D" },
        switches = { { id = "P", site = true, related = { "O" } } },
        levers = {
            sig("Rt", R, "A", {}, "B", { overrun = { "O" }, fallback = true }),
            sig("Lt", L, "D", {}, "O", { switches = { { "P", 1 } } }),
        },
    },
    -- 過走余裕の区間にだけ転てつ器がある進路(フォールバックあり)と、その転てつ器を反位で使う進路
    overrun_switch = {
        tracks = { "A", "B", "O", "D" },
        switches = { { id = "P", related = { "O" } } },
        levers = {
            sig("Rt", R, "A", {}, "B", { switches = { { "P", 1 } }, overrun = { "O" }, fallback = true }),
            sig("Sd", R, "D", {}, "O", { switches = { { "P", -1 } } }),
        },
        moves = true,
    },
    -- 単線の両端。仮想方向分岐器、運転方向てこ、総括制御
    direction = {
        tracks = { "A", "S", "B" },
        switches = {
            { id = "FA", virtual = true, site = true, related = { "S" } },
            { id = "FB", virtual = true, site = true, related = { "S" } },
        },
        levers = {
            sig("Rt", R, "A", {}, "S", { switches = { { "FA", 1 } }, controls = { "DA" } }),
            { id = "DA", kind = "direction", myDir = 1, mySw = "FA", otherSw = "FB" },
            { id = "DB", kind = "direction", myDir = -1, mySw = "FB", otherSw = "FA" },
        },
    },
    -- 発点に転てつ器 P がある進路 In2。Side は P を反対の向きで通る。Q は同じ区間の、現場扱いの転てつ器。
    -- 場内を二つに分けたときの配線で、発点の予約で P を鎖錠してしまうと、Side が進めなくなる
    start_switch = {
        tracks = { "A", "M", "B", "C" },
        switches = { { id = "P", related = { "M" } }, { id = "Q", site = true, related = { "M" } } },
        levers = {
            sig("In1", L, "A", {}, "M", { switches = { { "P", 1 } } }),
            sig("In2", L, "M", {}, "B", { approach = {}, lock = 0 }),
            sig("Side", L, "A", { "M" }, "C", { switches = { { "P", -1 } } }),
        },
        moves = true,
    },
    -- 開通てこと自動信号
    opening_auto = {
        tracks = { "A", "B", "O" },
        switches = {},
        levers = {
            sig("Rt", R, "A", {}, "B", { overrun = { "O" } }),
            { id = "Op", kind = "opening", dir = R, overrun = { "O" }, switches = {} },
            { id = "Au", kind = "auto", dir = R, signalTrack = { "O" }, switches = {} },
        },
    },
    -- 転てつ器を開通させる開通てこ。同じ区間を、過走余裕に使う進路と、反位で通る進路がある
    opening_switch = {
        tracks = { "A", "B", "O", "D" },
        switches = { { id = "P", related = { "O" } } },
        levers = {
            sig("Rt", R, "A", {}, "B", { switches = { { "P", 1 } }, overrun = { "O" }, fallback = true }),
            sig("Sd", R, "D", {}, "O", { switches = { { "P", -1 } } }),
            { id = "Op", kind = "opening", dir = R, overrun = { "O" }, switches = { { "P", 1 } } },
        },
    },
    -- 誘導信号。同じ着点へ、ふつうの進路と、両側からの誘導の進路がある
    call_on = {
        tracks = { "A", "M", "D", "E" },
        switches = {},
        levers = {
            sig("Rt", R, "A", { "M" }, "D"),
            sig("Rz", R, "A", { "M" }, "D", { signalTrack = { "M" } }),
            sig("Lz", L, "E", {}, "D", { signalTrack = {} }),
        },
    },
    -- 閉路鎖錠と保留鎖錠
    closing_stick = {
        tracks = { "A", "B", "X" },
        switches = {},
        levers = {
            sig("Cl", R, "A", {}, "B", { closing = { "X" } }),
            sig("St", L, "X", {}, "B", { stick = true }),
        },
    },
    -- 進路外の転てつ器 P を使う対向の2進路と、P の上を通る進路
    outside = {
        tracks = { "A", "M", "B", "X" },
        switches = { { id = "P", related = { "X" } } },
        levers = {
            sig("Rt", R, "A", { "M" }, "B", { switches = { { "P", 1 } } }),
            sig("Sd", R, "B", {}, "X", { switches = { { "P", -1 } } }),
        },
        moves = true,
    },
}
