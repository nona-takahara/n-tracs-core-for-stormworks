-- 160x96 の画面1枚。全画面で同じスクリプトを使い、絵のデータ(screen_data.lua)だけが違う。
-- 入力: link.lua の出力
-- 通信が正常でない間は、灯をすべて消し、線と文字を灰色にする。白い線を「在線なし」と読み違えないため
dofile("channel")
dofile("screen_data") -- BASE, TRACKS, LAMPS, DIRECTIONS, ARC, WINDOWS

local WHITE, GRAY, BLACK = { 255, 255, 255 }, { 89, 89, 89 }, { 0, 0, 0 }
local LAMP_GREEN, LAMP_ORANGE = { 0, 255, 0 }, { 255, 127, 0 }
local SIGNAL_GREEN, YELLOW, RED = { 0, 220, 110 }, { 255, 208, 0 }, { 255, 0, 70 }
local WINDOW_COLORS = { WHITE, { 0, 255, 255 }, { 255, 255, 0 } } -- 待ち、要求済み(未鎖錠)、鎖錠済み

-- 運行番号の字体(render.py の SEGMENTS)。3x5 の画素を、左上から順に上の桁から並べた15bit
local DIGITS = { [0] = 31599, 4681, 29671, 29647, 23497, 31183, 31215, 29257, 31727, 31695 }

-- tick をまたいで持つ値は、受信した値だけで一定時間内に上書きされるものに限る。Lua の内部の値は、マルチプレイで
-- 同期されないため。values と online は毎 tick、trains は窓の番号が一巡する間(144 tick)に、すべて新しくなる
local values = {} -- チャンネル番号 → 30bit の値
local online = false
local trains = {} -- 窓番号 → {運行番号, 状態}

-- 矩形の並びの文字列を読む。1個が5文字で、上の桁(x + y*2)・x・y・幅・高さ。80を超える分が上の桁
local function rects(text)
    local list = {}
    for a, b, y, w, h in text:gmatch("(.)(.)(.)(.)(.)") do
        local n = function(c) local v = c:byte() - 35 return v > 56 and v - 1 or v end
        a = n(a)
        list[#list + 1] = { a % 2 * 80 + n(b), a // 2 * 80 + n(y), n(w), n(h) }
    end
    return list
end

-- 文字列のうち、絵のデータだけを読み替える
local function parse(t)
    for k, v in pairs(t) do
        if type(v) == "string" then t[k] = rects(v) elseif type(v) == "table" then parse(v) end
    end
end

parse(BASE)
parse(TRACKS)
parse(LAMPS)
parse(DIRECTIONS)
parse(ARC)

-- フィールドの値。ref は チャンネル番号*256 + (開始ビット-1)*8 + 幅。0 は「そのフィールドがない」
local function field(ref)
    return online and (values[ref >> 8] or 0) >> (ref >> 3 & 31) & (1 << (ref & 7)) - 1 or 0
end

local function paint(color, list)
    if not online then color = GRAY end
    screen.setColor(color[1], color[2], color[3])
    for _, r in ipairs(list) do screen.drawRectF(r[1], r[2], r[3], r[4]) end
end

--@storm export
function onTick()
    for channel = 1, CHANNELS do
        local _, value = decode(input.getNumber(channel))
        values[channel] = value
    end
    online = input.getBool(1)
    -- ARC要求の窓は1つずつ時分割で届くので、次に同じ番号が来るまで覚えておく
    if online then
        trains[field(WINDOW_FIELDS[1])] = { field(WINDOW_FIELDS[2]), field(WINDOW_FIELDS[3]) }
    else
        trains = {}
    end
end

--@storm export
function onDraw()
    screen.setColor(0, 0, 0)
    screen.drawClear()
    paint(GRAY, BASE[2])
    paint(WHITE, BASE[1])

    for _, track in ipairs(TRACKS) do
        -- {在線, 鎖錠, {転てつ器}, {描く状態, 点ける状態, 矩形}...}。状態は、転てつ器の k を3進数に並べた番号
        local number, weight = 0, 1
        for _, ref in ipairs(track[3]) do
            number = number + field(ref) % 3 * weight
            weight = weight * 3
        end
        local color = field(track[1]) > 0 and RED or field(track[2]) > 0 and YELLOW or WHITE
        for i = 4, #track do
            local part = track[i]
            if part[1] >> number & 1 == 1 then
                paint(part[2] >> number & 1 == 1 and color or WHITE, part[3])
            end
        end
    end

    for _, lamp in ipairs(LAMPS) do
        -- {種類, 矩形, フィールド...}。種類 0 = 信号機の現示、1 = 定位の灯、2 = 反位の灯
        local kind, value = lamp[1], 0
        for i = 3, #lamp do value = math.max(value, field(lamp[i])) end
        if kind == 0 then
            if value > 0 then paint(value > 3 and SIGNAL_GREEN or YELLOW, lamp[2]) end
        elseif value == kind then
            paint(kind == 1 and LAMP_GREEN or LAMP_ORANGE, lamp[2])
        end
    end

    -- 方向てこ: 両駅のてこが同じ向きのときだけ、その向きを点ける
    for _, d in ipairs(DIRECTIONS) do
        paint(field(d[3]) == d[1] and field(d[4]) == d[1] and LAMP_GREEN or GRAY, d[2])
    end

    -- 点滅の拍子は、6 tick ごとに進む窓の番号から取る。36 tick ずつの点灯と消灯が、どのプレイヤーにもそろって見える
    local blink = field(WINDOW_FIELDS[1]) // 6 % 2 == 0
    for _, a in ipairs(ARC) do
        -- {矩形, 運転中, デッドロック, 進路の支障}
        local lit = field(a[2]) > 0 and (field(a[4]) == 0 or blink)
        paint(lit and (field(a[3]) > 0 and RED or LAMP_GREEN) or GRAY, a[1])
    end

    for _, w in ipairs(WINDOWS) do
        -- {窓番号, x, y, 右向きか}
        local x, y, right = w[2], w[3], w[4]
        local train = trains[w[1]] or { 0, 0 }
        local color = train[1] > 0 and WINDOW_COLORS[train[2]]
        local box = right and x or x + 3
        -- 四角の先に、幅1ずつ細くなる三角を付ける
        local function shape(inset)
            local list = { { box + inset, y + inset, 9 - 2 * inset + (inset > 0 and 1 or 0), 7 - 2 * inset } }
            if inset > 0 and not right then list[1][1] = box end
            for k = 0, 2 - inset do
                list[#list + 1] = { right and box + 9 + k or box - 1 - k, y + k + inset, 1, 7 - 2 * (k + inset) }
            end
            return list
        end
        paint(color or GRAY, shape(0))
        if color then
            screen.setColor(0, 0, 0)
            for place = 0, 1 do
                local digit = DIGITS[place == 0 and train[1] // 10 % 10 or train[1] % 10]
                for i = 0, 14 do
                    if digit >> 14 - i & 1 == 1 then
                        screen.drawRectF(box + 1 + 4 * place + i % 3, y + 1 + i // 3, 1, 1)
                    end
                end
            end
        else
            screen.setColor(0, 0, 0)
            for _, r in ipairs(shape(1)) do screen.drawRectF(r[1], r[2], r[3], r[4]) end
        end
    end
end
