"""試作: export.js の出力から、前バージョンの原稿と同じ画風のドット絵を作る。"""
import json, re, sys, os
from PIL import Image, ImageDraw, ImageFont

WHITE, GRAY, GREEN, ORANGE = (255, 255, 255), (89, 89, 89), (0, 255, 0), (255, 127, 0)
# 字体は美咲ゴシック(8px)。pnpm install で入る
FONT = os.environ.get("CTC_FONT", os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                               "../../node_modules/@fontpkg/misaki-gothic/misaki_gothic.ttf"))
FONT_SIZE = 8
HEIGHT = 96                 # 原稿の高さ。前の原稿と同じ
LANE_Y = [22, 36, 53, 66, 71, 78]   # 上から順の、線の高さ
WIDTH = 960                 # 原稿の幅。160 の倍数
MIN_GAP, MARGIN = 13, 8

# 図記号。前の原稿(640x96)から1ドットずつ写したもの。右向きの形で、柱が左端の列。左向きは180度回して使う。
# (行の並び, 柱の中心の行, 線から柱の中心までの高さ)
SYMBOLS = {
    "main": (["...........###..", "..........#...#.", "#........#.....#", "##########.....#",
              "#........#.....#", "..........#...#.", "...........###.."], 3, 5),
    "auto": (["......###.", "#....#...#", "######...#", "#..#.#...#", "......###."], 2, 4),
    "shunt": (["...#####", "#..#...#", "####...#", "#..#..#.", "...###.."], 2, 5),
    "indicator": (["...#########", "#..#...#...#", "####...#...#", "#..#...#..#.", "...#######.."], 2, 5),
    "combo": (["...........###..", "...#####..#...#.", "#..#...#.#.....#", "####...###.....#",
               "#..#..#..#.....#", "...###....#...#.", "...........###.."], 3, 5),
    "branch2": (["...............###..", "..............#...#.", ".............#.....#", "#............#.....#",
                 "##############.....#", "#....#....#...#...#.", ".....#...#.....###..", ".....#####.....#....",
                 ".........#.....#....", "..........#...#.....", "...........###......"], 4, 8),
    "branch3": (["...........###......", "..........#...#.....", ".........#.....#....", ".....#####.....#....",
                 ".....#...#.....###..", ".....#....#...#...#.", "#....#.....###.....#", "###########..#.....#",
                 "#....#.....###.....#", ".....#....#...#...#.", ".....#...#.....###..", ".....#####.....#....",
                 ".........#.....#....", "..........#...#.....", "...........###......"], 7, 9),
    # 潮凪浜の誘導信号機。入換2基の間に誘導信号機を挟んだ形
    "shunt_call2": (["..####.###..#####.", "#.#...##..#.#...#.", "###...#.#.###...#.",
                     "#.#...#..##.#..#..", "..####.###..###..."], 2, 5),
    # 原稿の shunt_call2 から、進路表示機の箱(柱の隣)を抜いた形。柱・誘導・入換の順で、連動図表の記号と同じ並び
    "shunt_call": (["....###..#####", "#..##..#.#...#", "####.#.###...#", "#..#..##.#..#.", "....###..###.."], 2, 5),
    "main_call": (["...........###..", "....###...#...#.", "#..##..#.#.....#", "####.#.###.....#",
                   "#..#..##.#.....#", "....###...#...#.", "...........###.."], 3, 5),
}


# 数字は SW-JNPS の 2x4 フォント(Asme Nanaha さん)。2 は Nona の指定で右上の1ドットを削ってある。R・L・Z は Nona の指定
GLYPHS = {
    "0": ["##", "#.", "#.", "##"], "1": [".#", ".#", ".#", ".#"], "2": ["#.", ".#", "#.", "##"],
    "3": ["##", ".#", ".#", "##"], "4": [".#", "#.", "##", ".#"], "5": ["##", "#.", ".#", "##"],
    "6": ["##", "#.", "##", "##"], "7": ["##", ".#", ".#", ".#"], "8": ["##", "##", "##", "##"],
    "9": ["##", "##", ".#", "##"],
    "R": ["##.", "#.#", "##.", "#.#"], "L": ["#..", "#..", "#..", "###"], "Z": ["###", "..#", "#..", "###"],
}


def symbol_of(arms):
    """1本の柱に付く信号機の組から、使う図記号を選ぶ"""
    lamps = sum(a["type"] == "lamp" for a in arms)
    shunts = sum(a["type"] == "shunt" for a in arms)
    call = any(a["callOn"] for a in arms)
    merged = any(a["indicator"] for a in arms)
    if all(a["auto"] for a in arms):
        return "auto"
    if lamps >= 2 and not shunts and not call and lamps <= 3:
        return f"branch{lamps}"
    if lamps == 1 and shunts == 1 and not call:
        return "combo"
    if lamps == 1 and not shunts:
        return "main_call" if call else "main"
    if not lamps and shunts == 1:
        if call:
            return "shunt_call2" if merged else "shunt_call"
        return "indicator" if merged else "shunt"
    sys.exit(f"図記号がありません: {[n for a in arms for n in a['names']]}")


data = json.load(open(sys.argv[1], encoding="utf-8"))
out = sys.argv[2]
el = data["elements"]
kinds = lambda t: [e for e in el if e["type"] == t]


def expand(name):
    """'NHB11〜14L' のようにまとめた名前を、1つずつに戻す"""
    m = re.match(r"^(.*?)(\d+)〜(\d+)(\D*)$", name)
    return [f"{m[1]}{n}{m[4]}" for n in range(int(m[2]), int(m[3]) + 1)] if m else [name]


short = lambda name: re.sub(r"^.*?(?=\d+\D*$)", "", name)
widths = lambda label: [2 if c.isdigit() else 3 for c in label]
label_width = lambda label: sum(widths(label)) + len(label) - 1

# 潮凪浜の側線(左が行き止まりの、いちばん右の側線)は、高見が丘の側線と同じ段に並ぶと本線に近いので、少し下の段に分ける
segments = [(a, b) for r in kinds("rail") for a, b in zip(r["points"], r["points"][1:])]
third = sorted({round(p["y"]) for seg in segments for p in seg})[3]
start = max(e["x"] for e in kinds("circuitEnd") if round(e["y"]) == third and e["side"] == "left")
join = min(q["x"] for seg in segments for q, o in (seg, seg[::-1])
           if round(q["y"]) == third and round(o["y"]) != third and q["x"] > start)
for e in [p for seg in segments for p in seg] + [e for e in el if "x" in e and "y" in e]:
    if round(e["y"]) == third and start - 1 <= e["x"] <= join + 1:
        e["y"] = third + 2

# ---- 信号機1基の中身: 記号と、名前の行 ----
masts = []
for m in kinds("mast"):
    rows = []
    for arm in sorted(m["arms"], key=lambda a: a["type"] == "shunt"):
        rows += [short(n) for x in arm["names"] for n in expand(x)]
    kind = symbol_of(m["arms"])
    columns = [rows[c:c + 2] for c in range(0, len(rows), 2)]
    text_w = sum(max(label_width(r) for r in c) + 3 for c in columns) - 3
    width = len(SYMBOLS[kind][0][0])
    if kind not in ("auto", "main"):        # この2つは、名前を記号の上下に書く
        width += 1 + text_w
    masts.append(dict(m, kind=kind, rows=rows, auto=kind == "auto", width=width))

# ---- 縦方向: 線の高さは決め打ち ----
rails = kinds("rail")
lanes = sorted({round(p["y"]) for r in rails for p in r["points"]})
if len(lanes) > len(LANE_Y):
    sys.exit(f"線が {len(lanes)} 段あり、高さ {HEIGHT} に入りません")


def lane(y):
    return min(range(len(lanes)), key=lambda i: abs(lanes[i] - y))


py = lambda y: LANE_Y[lane(y)]

# 図で同じ x にあるものも、線が違えば別に並べる(側線の境界に、本線の位置を引きずられないようにする)
for e in [p for r in rails for p in r["points"]] + kinds("boundary") + kinds("point") + kinds("circuitEnd") + masts:
    e["x_km"] = e["x"]
    e["x"] = round(e["x"], 1) + 0.01 * lane(e["y"])

# ---- 信号機1基が占める場所(柱の x を0とした左右と、上下) ----
for m in masts:
    # ふつうは右行きを線の上、左行きを線の下に描く。そちら側を斜めの線が通る場所では、反対側に描く
    side = -1 if m["direction"] == "right" else 1
    for r in rails:
        for a, b in zip(r["points"], r["points"][1:]):
            other = [q["y"] for q in (a, b) if abs(q["y"] - m["y"]) > 1]
            if (a["y"] != b["y"] and min(a["x"], b["x"]) < m["x"] < max(a["x"], b["x"]) and other
                    and min(a["y"], b["y"]) - 1 <= m["y"] <= max(a["y"], b["y"]) + 1
                    and (other[0] - m["y"]) * side > 0):
                side = -1 if m["direction"] != "right" else 1
    # 反対側の同じ場所に別の信号機があれば、動かさない
    if side != (-1 if m["direction"] == "right" else 1) and any(
            o is not m and round(o["x"]) == round(m["x"]) and o["y"] == m["y"] and (-1 if o["direction"] == "right" else 1) == side
            for o in masts):
        side = -side
    m["side"] = side
    art, center, height = SYMBOLS[m["kind"]]
    if m["direction"] != "right":           # 左向きは180度回す(左右は描くときに反転する)
        art, center = art[::-1], len(art) - 1 - center
    cy = py(m["y"]) + height * side
    m["cy"], m["art"], m["center"] = cy, art, center
    w = m["width"]
    m["span"] = (0, w) if m["direction"] == "right" else (-w, 0)
    top, bottom = cy - center, cy - center + len(art) - 1
    mid = (top + bottom) // 2
    if m["kind"] == "auto":
        m["texts"] = [(None, cy - 7 if side < 0 else cy + 4)]
    elif m["kind"] == "main":
        m["texts"] = [(None, cy - 6 if side < 0 else cy + 3)]
    elif len(m["rows"]) == 1:
        m["texts"] = [(None, mid - 2)]
    else:
        m["texts"] = [(None, mid - 4), (None, mid + 1)]
    m["v"] = (min([top] + [y for _, y in m["texts"]]), max([bottom] + [y + 3 for _, y in m["texts"]]))

# 同じ柱の位置で、となりの線の信号機と向かい合って重なるときは、下の線の方を線の下へ逃がす
for a in masts:
    for b in masts:
        if (round(a["x"]) == round(b["x"]) and py(a["y"]) < py(b["y"]) and a["side"] > 0 > b["side"]
                and a["v"][1] >= b["v"][0] and not any(
                    o is not b and round(o["x"]) == round(b["x"]) and o["y"] == b["y"] and o["side"] > 0 for o in masts)):
            d_y = 12
            b["side"], b["cy"], b["v"] = 1, b["cy"] + d_y, (b["v"][0] + d_y, b["v"][1] + d_y)
            b["texts"] = [(None, y + d_y) for _, y in b["texts"]]

# ---- 横方向: 図の x を、記号がぶつからない画素の x に直す ----
anchors = sorted({round(v, 2) for v in [p["x"] for r in rails for p in r["points"]]
                  + [e["x"] for e in kinds("boundary") + kinds("point") + masts]})
index = {v: i for i, v in enumerate(anchors)}
# 間隔を空けるのは、同じ線の隣どうしだけ。線どうしは、渡り線と、信号機の重なりでだけつながる
on_lane = [set() for _ in lanes]
for e in [p for r in rails for p in r["points"]] + kinds("boundary") + kinds("point") + masts:
    on_lane[lane(e["y"])].add(index[round(e["x"], 2)])
need = []
for own in on_lane:
    own = sorted(own)
    need += [(i, j, MIN_GAP) for i, j in zip(own, own[1:])]
for a in masts:
    for b in masts:
        i, j = index[round(a["x"], 2)], index[round(b["x"], 2)]
        if i < j and round(a["x"], 1) != round(b["x"], 1) and a["v"][0] <= b["v"][1] and b["v"][0] <= a["v"][1]:
            need.append((i, j, a["span"][1] - b["span"][0] + 3))
for r in rails:     # 斜めの線は、いちばん急な傾き(横1に縦2)より急にしない
    for a, b in zip(r["points"], r["points"][1:]):
        dy = abs(py(b["y"]) - py(a["y"]))
        if dy:
            i, j = sorted((index[round(a["x"], 2)], index[round(b["x"], 2)]))
            need.append((i, j, (dy + 1) // 2 + 2))
for r in rails:     # 信号機の記号と名前が、斜めの線にかからないようにする
    for a, b in zip(r["points"], r["points"][1:]):
        lo, hi = sorted((py(a["y"]), py(b["y"])))
        x0, x1 = sorted((round(a["x"], 2), round(b["x"], 2)))
        for m in masts:
            if lo == hi or m["v"][1] <= lo or m["v"][0] >= hi:
                continue
            x = round(m["x"], 2)
            if x <= x0:
                need.append((index[x], index[x0], m["span"][1] + 2))
            elif x >= x1:
                need.append((index[x1], index[x], 2 - m["span"][0]))
# 行き止まりから始まる側線の信号機は、図で同じ位置にある本線の信号機と縦にそろえる
ends_left = [e for e in kinds("circuitEnd") if e["side"] == "left"]
on_stub = lambda m: any(lane(e["y"]) == lane(m["y"]) and 0 < m["x"] - e["x"] < 500 for e in ends_left)
for a in masts:
    for b in masts:
        if a is not b and on_stub(a) and round(a["x"], 1) == round(b["x"], 1) and a["direction"] == b["direction"] == "right":
            i, j = index[round(a["x"], 2)], index[round(b["x"], 2)]
            need += [(i, j, 0), (j, i, 0)]
# 複線で並走する区間は、境界(信号機の柱)の左右の位置をキロ程に合わせる。
# 本線2本の柱をキロ程の順に並べ、閉そく信号機を含む隣どうしの間を、キロ程の差に比例して空ける
def meters(text):
    m = re.match(r"(-?)(\d+)k(\d+)", text)
    return (-1 if m[1] else 1) * (int(m[2]) * 1000 + int(m[3]))


km = {(k["x"], k["y"]): meters(k["text"]) for k in kinds("kilometer")}
main_lanes = sorted(range(len(lanes)), key=lambda i: -len(on_lane[i]))[:2]
measured = sorted(((km[m["x_km"], m["y"]], index[round(m["x"], 2)], any(a["auto"] for a in m["arms"]))
                   for m in masts if (m["x_km"], m["y"]) in km and lane(m["y"]) in main_lanes))


# 本線2本の間の前後関係。境界・転てつ器・端の全部について、図の左右の順番(線形の順番)を入れ替えない
along = sorted({(round(e["x_km"], 1), index[round(e["x"], 2)], lane(e["y"]))
                for e in [p for r in rails for p in r["points"]] + kinds("boundary") + kinds("point") + masts
                if lane(e["y"]) in main_lanes})
places = sorted({x for x, _, _ in along})
for left, right in zip(places, places[1:]):
    need += [(i, j, 1) for x, i, a in along if x == left for y, j, b in along if y == right and a != b]


def solve(scale, tol):
    """1km を scale 画素にして詰める。矛盾するか、幅に入らなければ None"""
    edges = list(need)
    for a, b in zip(measured, measured[1:]):
        if not (a[2] or b[2]) or a[1] == b[1]:
            continue
        gap = round((b[0] - a[0]) * scale / 1000)
        if a[2] and b[2]:       # 閉そく信号機どうしは、ずれを tol 画素までにする(上限も付ける)
            edges += [(a[1], b[1], gap - tol), (b[1], a[1], -(gap + tol))]
        else:
            edges.append((a[1], b[1], gap))
    order = sorted(edges, key=lambda n: n[1])
    X = [MARGIN] * len(anchors)
    for _ in range(len(anchors) + 1):   # 変わらなくなるまで、左から詰める
        before = list(X)
        for i, j, gap in order:
            X[j] = max(X[j], X[i] + gap)
        if X == before:
            return (X, edges) if max(X) + 2 * MARGIN <= WIDTH else None
    return None


# ずれの許す幅が小さい順に、幅に入るいちばん大きい縮尺を探す
for tol in range(2, 40):
    found = next(((scale, r) for scale in range(100, 9, -1) if (r := solve(scale, tol))), None)
    if found:
        break
else:
    sys.exit(f"幅 {WIDTH} に入らないか、条件が矛盾しています。MIN_GAP を小さくしてください")
scale, (X, need) = found
print(f"並走区間の縮尺 {scale} 画素/km、ずれ ±{tol} 画素" if km else "キロ程がないので、境界の位置は順番だけで決めています")

# 左が行き止まりの側線は、左に詰めると本線から離れるので、分かれる先の手前まで右へ寄せる
dead = set()
busiest = sorted(range(len(lanes)), key=lambda i: -len(on_lane[i]))[:2]
for e in ends_left:
    row = lane(e["y"])
    joins = [p["x"] for p in kinds("point") if lane(p["y"]) == row and p["x"] > e["x"]]
    joins += [a["x"] for r in rails for a, b in (q for s in zip(r["points"], r["points"][1:]) for q in (s, s[::-1]))
              if lane(a["y"]) == row != lane(b["y"]) and a["x"] > e["x"]]
    if joins and row not in busiest:
        dead |= {i for i in on_lane[row] if round(e["x"], 2) <= anchors[i] <= round(min(joins), 2)}
for i in sorted(dead, reverse=True):
    after = [X[j] - gap for a, j, gap in need if a == i]
    if after:
        X[i] = max(X[i], min(after))


def px(x):
    if round(x, 2) in index:
        return X[index[round(x, 2)]]
    if x <= anchors[0]:
        return X[0]
    for i in range(1, len(anchors)):
        if x <= anchors[i]:
            return round(X[i - 1] + (X[i] - X[i - 1]) * (x - anchors[i - 1]) / (anchors[i] - anchors[i - 1]))
    return X[-1]


X = [x + (WIDTH - max(X) - MARGIN) // 2 for x in X]
width = WIDTH
window_top = HEIGHT - 9
image = Image.new("RGB", (width, HEIGHT), (0, 0, 0))
d = ImageDraw.Draw(image)
d.fontmode = "1"
font = ImageFont.truetype(FONT, FONT_SIZE)


def label(x, y, text):
    """名前を、2x4の数字と3x4の英字で書く"""
    for c, w in zip(text, widths(text)):
        for j, row in enumerate(GLYPHS[c]):
            for i, dot in enumerate(row):
                if dot == "#":
                    d.point((x + i, y + j), fill=WHITE)
        x += w + 1


# 行き止まりの端は、実際の長さや他の線との位置合わせに引きずられず、手前の境界や転てつ器から決まった長さにする
STUB = 24
ends = {}       # (図の x, 画素の y) → 画素の x
for e in kinds("circuitEnd"):
    s = 1 if e["side"] == "left" else -1      # 内側の向き
    inner = [(o["x"] - e["x"]) * s for o in kinds("boundary") + kinds("point")
             if py(o["y"]) == py(e["y"]) and (o["x"] - e["x"]) * s > 0]
    if inner:
        near = e["x"] + s * min(inner)
        ends[round(e["x"], 2), py(e["y"])] = px(near) - s * STUB
end_x = lambda x, y: ends.get((round(x, 2), py(y)), px(x))


switches = [(px(p["x"]), py(p["y"])) for p in kinds("point")]
slants = []     # (図の x0, x1, 画素の始点, 画素の終点)


boxes = [(px(m["x"]) + m["span"][0], m["v"][0], px(m["x"]) + m["span"][1], m["v"][1]) for m in masts]
boxed = lambda x, y: any(a - 1 <= x <= c + 1 and b <= y <= e for a, b, c, e in boxes)


def offset(k, dy, run):
    """斜めの線の、k 段目の画素が始まる横位置"""
    return 2 * k if run == 2 * dy else k if run == dy else k // 2


def separators(y):
    """その高さの線の上にある、順番が入れ替わってはいけないもの(図の x, 画素の x)"""
    own = [e["x"] for e in kinds("boundary") + kinds("point") if py(e["y"]) == y and abs(e["y"] - lanes[lane(e["y"])]) <= 1]
    return [(x, px(x)) for x in own]


def covered(x, y):
    return any(a["y"] == b["y"] and py(a["y"]) == y and min(a["x"], b["x"]) < x < max(a["x"], b["x"])
               for r in rails for a, b in zip(r["points"], r["points"][1:]))


def disorder(path, y0, sy, dy, run, s0):
    """分かれる点や交差する点が、境界や転てつ器を越えてずれる数。path は図の上の折れ線"""
    bad = 0
    for k in range(dy + 1):
        y = y0 + sy * k
        if y not in LANE_Y:
            continue
        for a, b in zip(path, path[1:]):
            lo, hi = sorted((py(a["y"]), py(b["y"])))
            if lo <= y <= hi:
                ya, yb = lanes[lane(a["y"])], lanes[lane(b["y"])]
                x = a["x"] + (b["x"] - a["x"]) * (lanes[LANE_Y.index(y)] - ya) / (yb - ya)
                break
        if 0 < k < dy and not covered(x, y):
            continue
        at = s0 + offset(k, dy, run)
        gap = 2 if 0 < k < dy else 0      # 交差する点は、境界の印から離す
        bad += sum((sx < x - 1 and not sp < at - gap) or (sx > x + 1 and not sp > at + gap) for sx, sp in separators(y))
    return bad


def diagonal(x0, y0, x1, y1, path):
    """(x0,y0) から (x1,y1) へ。斜めは 1:1・2:1・1:2 だけで描き、余りは水平にする"""
    dx, dy, sy = x1 - x0, abs(y1 - y0), 1 if y1 > y0 else -1
    at0 = any(abs(x0 - x) <= 1 and y0 == y for x, y in switches)
    at1 = any(abs(x1 - x) <= 1 and y1 == y for x, y in switches)
    spots = []
    for run in (2 * dy, dy, (dy + 1) // 2):
        if run > dx:
            continue
        start = x0 if at0 and not at1 else x1 - run if at1 and not at0 else x0 + (dx - run) // 2
        for s0 in range(x0, x1 - run + 1):
            hit = sum(boxed(s0 + offset(k, dy, run), y0 + sy * k) for k in range(dy + 1))
            spots.append((disorder(path, y0, sy, dy, run, s0), run, hit, abs(s0 - start), s0, run))
    bad, _, _, _, start, run = min(spots)
    if bad:
        problems.append((x0, y0, x1, y1, bad))
    d.line([(x0, y0), (start, y0)], fill=WHITE)
    d.line([(start + run, y1), (x1, y1)], fill=WHITE)
    for k in range(dy + 1):
        left = start + offset(k, dy, run)
        d.line([(left, y0 + sy * k), (min(left + (1 if run == 2 * dy else 0), start + run), y0 + sy * k)], fill=WHITE)
    return (start, y0), (start + run, y1), run


problems = []
for r in rails:
    pts = [(end_x(p["x"], p["y"]), py(p["y"]), p["x"], k) for k, p in enumerate(r["points"])]
    # 同じ向きに続く斜めは、1本にまとめる
    k = 1
    while k < len(pts) - 1:
        a, b, c = pts[k - 1], pts[k], pts[k + 1]
        if (b[1] - a[1]) * (c[1] - b[1]) > 0:
            del pts[k]
        else:
            k += 1
    for a, b in zip(pts, pts[1:]):
        if a[1] == b[1]:
            d.line([a[:2], b[:2]], fill=WHITE)
            continue
        a, b = sorted((a, b))
        lo, hi = sorted((a[3], b[3]))
        path = r["points"][lo:hi + 1]
        start, end, run = diagonal(a[0], a[1], b[0], b[1], path)
        ys = sorted((lanes[lane(path[0]["y"])], lanes[lane(path[-1]["y"])]))
        slants.append((a[2], b[2], start, end, ys, run))

for b in kinds("boundary"):
    x, y = px(b["x"]), py(b["y"])
    if abs(b["y"] - lanes[lane(b["y"])]) <= 1:
        d.line([(x, y - 1), (x, y + 1)], fill=WHITE)
        continue
    for x0, x1, (sx, sy0), (ex, ey), (top, bottom), run in slants:     # 斜めの線の上の境界は、線と交わる向きに描く
        if x0 < b["x"] < x1 and top < b["y"] < bottom:
            first = lanes[LANE_Y.index(sy0)]
            last = lanes[LANE_Y.index(ey)]
            y = round(sy0 + (ey - sy0) * (b["y"] - first) / (last - first))
            dy, sy = abs(ey - sy0), 1 if ey > sy0 else -1
            x = sx + offset(abs(y - sy0), dy, run)
            if run > dy:
                tick = [(x, y - 1), (x, y - 2), (x, y + 1), (x, y + 2)]
            else:
                tick = [(x - 1, y), (x, y), (x + 1, y), (x + 2, y)]
            d.point(tick, fill=WHITE)
for e in kinds("circuitEnd"):
    x, y, s = end_x(e["x"], e["y"]), py(e["y"]), 1 if e["side"] == "left" else -1
    d.line([(x, y - 2), (x, y + 2)], fill=WHITE)
    d.point([(x + s, y - 2), (x + s, y + 2)], fill=WHITE)

for m in masts:
    right = m["direction"] == "right"
    s = 1 if right else -1
    x, cy = px(m["x"]), m["cy"]
    for j, row in enumerate(m["art"]):
        for i, c in enumerate(row):
            if c == "#":
                d.point((x + s * i, cy - m["center"] + j), fill=WHITE)
    ys = [ty for _, ty in m["texts"]]
    if m["kind"] in ("auto", "main"):
        text = m["rows"][0]
        w = label_width(text)
        # 閉そく信号機は丸の中央に、場内・出発は柱に寄せて書く
        lx = x + s * 7 - w // 2 if m["kind"] == "auto" else x if right else x - w + 1
        label(lx, ys[0], text)
        continue
    # 名前は2段まで。3つ以上は、前の原稿と同じように横に並べる
    offset = len(m["art"][0]) + 1
    for c in range(0, len(m["rows"]), 2):
        column = m["rows"][c:c + 2]
        cw = max(label_width(t) for t in column)
        for n, text in enumerate(column):
            label(x + s * offset - (0 if right else label_width(text) - 1), ys[n], text)
        offset += cw + 3

for p in kinds("point"):
    x, y = px(p["x"]), py(p["y"])
    up = p["reverse"]["y"] < 0          # 分かれる線が上にあれば、番号は下から先に試す
    near = [q for _, _, a, b, *_ in slants for q in (a, b) if q[1] == y]
    if near:
        x = min(near, key=lambda q: abs(q[0] - x))[0]
    number = re.sub(r"\D", "", short(p["name"]))
    w = label_width(number)
    dys = (3, -6) if up else (-6, 3)
    spots = [(x + dx, y + dy) for dy in dys + (8, -11) for dx in (-w // 2, -w - 2, 3, -w - 9, 10, -w - 16, 17)]
    free = [q for q in spots if image.crop((q[0] - 1, q[1] - 1, q[0] + w + 1, q[1] + 5)).getbbox() is None]
    label(*(free or spots)[0], number)

# ---- 高見が丘は下側が詰まるので、構内をまとめて上へ寄せる。本線は前後で曲げてつなぐ ----
RAISE = 6
home = [px(m["x"]) for m in masts for a in m["arms"] if any(re.match(r"TKM\d", n) for n in a["names"])]
home += [px(p["x"]) for r in rails for p in r["points"] if py(p["y"]) == LANE_Y[5]]
mains = {LANE_Y[1], LANE_Y[2]}
lit = lambda x: {y for y in range(11, HEIGHT) if image.getpixel((x, y)) != (0, 0, 0)}
clean = lambda x: all(lit(x + k) == mains for k in range(RAISE // 2))     # 本線のほかに何もない列
first = next(x for x in range(min(home) - 30, 0, -1) if clean(x))
last = next(x for x in range(max(home) + 4, width - 4) if clean(x))
block = image.crop((first + RAISE // 2, 11, last, HEIGHT))
d.rectangle([first, 11, last + RAISE // 2 - 1, HEIGHT - 1], fill=(0, 0, 0))
image.paste(block, (first + RAISE // 2, 11 - RAISE))
for y in mains:
    for k in range(RAISE + 1):      # 横1・縦2
        d.point((first + min(k // 2, RAISE // 2), y - k), fill=WHITE)
        d.point((last + min(k // 2, RAISE // 2), y - RAISE + k), fill=WHITE)

# ---- 駅名 ----
for st in data["stations"]:
    xs = [px(m["x"]) for m in masts if any(n.startswith(st["code"]) and not n.startswith(st["code"] + "_")
                                           for a in m["arms"] for n in a["names"])]
    text = f"{st['name'].removesuffix('駅')}{'' if st['name'].endswith('町') else '駅'} {st['code']}"
    w = round(d.textlength(text, font=font))
    cx = max(w // 2 + 2, min((min(xs) + max(xs)) // 2, width - w // 2 - 2))
    d.text((cx - w // 2, 1), text, font=font, fill=WHITE, anchor="la")
    d.line([(cx - w // 2 - 2, 10), (cx + w // 2 + 1, 10)], fill=WHITE)

# ---- ARC要求の窓: 運行番号2桁と、緑・橙の灯 ----
lever_x = {n: px(m["x"]) for m in masts for a in m["arms"] for x in a["names"] for n in expand(x)}
for st in data["stations"]:
    own = [w for w in data["windows"] if w["station"] == st["code"]]
    own.sort(key=lambda w: sum(lever_x[l] for l in w["levers"]) / len(w["levers"]))
    center = sum(lever_x[l] for w in own for l in w["levers"]) // sum(len(w["levers"]) for w in own)
    total = 13 * len(own)
    x = max(2, min(center - total // 2, width - total - 2))
    for shift in sorted(range(-200, 201), key=abs):
        q = x + shift
        if 2 <= q <= width - total - 2 and image.crop((q - 2, window_top - 1, q + total, HEIGHT)).getbbox() is None:
            x = q
            break
    else:
        print(f"{st['code']} の窓を、重ならずに置く場所がありません")
    for k, w in enumerate(own):
        label(x + 13 * k + 2, window_top, "00")
        for dx, color in ((0, GREEN), (5, ORANGE)):
            lx, ly = x + 13 * k + dx, window_top + 5
            d.rectangle([lx + 1, ly, lx + 2, ly + 3], fill=GRAY)
            d.rectangle([lx, ly + 1, lx + 3, ly + 2], fill=GRAY)
            d.rectangle([lx + 1, ly + 1, lx + 2, ly + 2], fill=color)

os.makedirs(out, exist_ok=True)
image.save(os.path.join(out, "ctc-panel.png"))
image.resize((image.width * 4, image.height * 4), Image.NEAREST).save(os.path.join(out, "ctc-panel-x4.png"))

# ---- 通信の割り当てにある項目が、原稿のどこにあるか ----
drawn = {n for m in masts for a in m["arms"] for x in a["names"] for n in expand(x)}
drawn |= {re.sub(r"(?<=\d)[A-D]$", "", p["name"]) for p in kinds("point")}
tracks = {t["name"].strip("()") for t in kinds("trackName")}
missing = [i for t, i in data["items"] if (t.startswith("track") and i not in tracks)
           or (not t.startswith(("track", "arc")) and i not in drawn)]
count = lambda pre: sum(1 for t, _ in data["items"] if t.startswith(pre))
print(f"大きさ {image.width}x{image.height}")
print("境界や転てつ器との順番が崩れた斜めの線:", problems or "なし")
print(f"割り当て: 軌道回路 {count('track')}、信号機 {sum(count(k) for k in ('main', 'shunt', 'call_on', 'auto'))}、転てつ器 {count('switch')}、窓 {len(data['windows'])}")
print("原稿にない項目:", "、".join(missing) or "なし")

# ---- 検査: 本線2本の間で、前後が入れ替わっていないか ----
spots = [(e["x_km"], px(e["x"]), lane(e["y"]), e) for e in kinds("boundary") + kinds("point") + masts
         if lane(e["y"]) in main_lanes]
swapped = sum(a[2] != b[2] and a[0] < b[0] - 0.5 and a[1] >= b[1] for a in spots for b in spots)
by_km = [(km[m["x_km"], m["y"]], px(m["x"])) for m in masts if (m["x_km"], m["y"]) in km and lane(m["y"]) in main_lanes]
print(f"本線の前後の入れ替わり: 図の順番と {swapped} 件、キロ程と",
      sum(a[0] < b[0] - 10 and a[1] >= b[1] for a in by_km for b in by_km), "件")
