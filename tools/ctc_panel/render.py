"""試作: export.js の出力から、前バージョンの原稿と同じ画風のドット絵を作る。"""
import json, re, sys, os
from PIL import Image, ImageDraw, ImageFont

WHITE, GRAY, GREEN, ORANGE = (255, 255, 255), (89, 89, 89), (0, 255, 0), (255, 127, 0)
# 字体は美咲ゴシック(8px)。pnpm install で入る
FONT = os.environ.get("CTC_FONT", os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                               "../../node_modules/@fontpkg/misaki-gothic/misaki_gothic.ttf"))
# 駅名の3レターコードだけは、k6x8 の全角アルファベット(6x8px)で描く(Nonaの指定)
CODE_FONT = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                         "../../node_modules/@fontpkg/jf-dot-k6x8/JF-Dot-k6x8.ttf")
FONT_SIZE = 8           # どちらの字体も、この大きさで1ドットが1画素になる
HEIGHT = 96                 # 原稿の高さ。前の原稿と同じ
LANE_Y = [22, 41, 51, 66, 71, 78]   # 上から順の、線の高さ。並走する本線の間は、前の原稿と同じ10画素
WIDTH = 1120                 # 原稿の幅。160 の倍数
MIN_GAP, MARGIN = 5, 8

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
    # 誘導の丸は中を空の2x2にする(Nonaの指定。卓では誘導進行を注意・警戒と同じ色で描く)
    # 潮凪浜の誘導信号機。入換2基の間に誘導信号機を挟んだ形
    "shunt_call2": (["..####.....#####.", "#.#....##..#...#.", "###...#..###...#.", "#.#...#..#.#..#..", "..####.##..###..."], 2, 5),
    # 原稿の shunt_call2 から、進路表示機の箱(柱の隣)を抜いた形。柱・誘導・入換の順で、連動図表の記号と同じ並び
    "shunt_call": (["........#####", "#...##..#...#", "####..###...#", "#..#..#.#..#.", "....##..###.."], 2, 5),
    "main_call": (["..........###..", ".........#...#.", "#...##..#.....#", "####..###.....#", "#..#..#.#.....#", "....##...#...#.", "..........###.."], 3, 5),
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
# 軌道回路が線路の終わりまである所(diagram.toml の stop = "at")は、終点の記号を描かず、車止めだけにする。
# 線の端としての扱いはほかの行き止まりと同じなので、bare の印を付けて加える
for t in kinds("trackStop"):
    if not any(e["side"] == t["side"] and e["y"] == t["y"] and abs(e["x"] - t["x"]) < 60 for e in kinds("circuitEnd")):
        el.append({"type": "circuitEnd", "x": t["x"], "y": t["y"], "side": t["side"], "bare": True})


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
    # 灯と名前は、画面の上から順に並べる。柱から遠い(図面で高い)灯は、右向きなら上、左向きなら下になる
    # (図面の高低は res/diagram.toml の shared_mast で決まる)。入換は主信号の後
    up = 1 if m["direction"] == "right" else -1
    m["arms"].sort(key=lambda a: (a["type"] == "shunt", -up * a["offset"] if a["type"] == "lamp" else 0))
    for arm in m["arms"]:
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
    usual = -1 if m["direction"] == "right" else 1
    if m.get("flip"):                       # diagram.toml の opposite_side
        usual = -usual
    side = usual
    for r in rails:
        for a, b in zip(r["points"], r["points"][1:]):
            other = [q["y"] for q in (a, b) if abs(q["y"] - m["y"]) > 1]
            if (a["y"] != b["y"] and min(a["x"], b["x"]) < m["x"] < max(a["x"], b["x"]) and other
                    and min(a["y"], b["y"]) - 1 <= m["y"] <= max(a["y"], b["y"]) + 1
                    and (other[0] - m["y"]) * side > 0):
                side = -usual
    # 反対側の同じ場所に別の信号機があれば、動かさない
    if side != usual and any(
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
                and a["v"][1] + 2 >= b["v"][0] and not any(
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
            edge = any(abs(q["x"] - e["x"]) < 0.001 for q in (a, b) for e in kinds("boundary"))   # 境界から分かれる
            need.append((i, j, (dy + 1) // 2 + (6 if edge else 2)))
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


# ホームが信号機の間に入るように、その軌道回路の両端の境界を離す
PLATFORM = 16       # 前の原稿のホームの幅。高さは5、線との間は2
CROSS = 5           # 踏切の線がホームの端から要る幅
for p in kinds("platform"):
    near = lambda x: any(abs(c["x"] - x) < 1 for c in kinds("roadCrossing"))
    p["cross"] = "left" if near(p["x0"] - 10) else "right" if near(p["x1"] + 10) else None
for p in kinds("platform"):
    for q in kinds("platform"):
        if (q["x0"], q["x1"]) == (p["x0"], p["x1"]):
            p["cross"] = p["cross"] or q["cross"]
for p in kinds("platform"):
    row = lane(p["y"])
    width_needed = PLATFORM + (CROSS if p["cross"] else 0)
    top = LANE_Y[row] - 7 if p["y"] < lanes[row] else LANE_Y[row] + 3
    middle = (p["x0"] + p["x1"]) / 2
    cuts = [(b["x_km"], index[round(b["x"], 2)]) for b in kinds("boundary") + kinds("circuitEnd") if lane(b["y"]) == row
            and round(b["x"], 2) in index]
    left = max((c for c in cuts if c[0] <= middle), default=None)
    right = min((c for c in cuts if c[0] > middle), default=None)
    if not left or not right:
        continue
    reach = lambda i, k: max([0] + [abs(m["span"][k]) for m in masts if index[round(m["x"], 2)] == i
                                    and m["v"][0] <= top + 4 and top <= m["v"][1]])
    need.append((left[1], right[1], reach(left[1], 1) + reach(right[1], 0) + width_needed + 3))
    p["cuts"] = (left[1], right[1], reach(left[1], 1), reach(right[1], 0))
for p in kinds("platform"):
    for q in kinds("platform"):
        if q is not p and (q["x0"], q["x1"]) == (p["x0"], p["x1"]) and "cuts" in p and "cuts" in q:
            need.append((p["cuts"][0], q["cuts"][1], p["cuts"][2] + q["cuts"][3] + PLATFORM + (CROSS if p["cross"] else 0) + 3))

WRAP_STUB = 28      # 回り込むホームがある行き止まりの長さ
for w in kinds("platformShape"):
    xs, ys = [q[0] for q in w["points"]], [q[1] for q in w["points"]]
    for e in kinds("circuitEnd"):
        if e["side"] != "left" or not (min(ys) < e["y"] < max(ys) and min(xs) - 120 <= e["x"] <= min(xs) + 120):
            continue
        row = lane(e["y"])
        cut = min((b for b in kinds("boundary") if lane(b["y"]) == row and b["x"] > e["x"]), key=lambda b: b["x"])
        for m in masts:         # 箱と重なる高さにある、下の線の左側の信号機
            if lane(m["y"]) == row + 1 and m["x"] < cut["x"] - 1 and m["v"][0] <= LANE_Y[row + 1] - 3:
                need.append((index[round(m["x"], 2)], index[round(cut["x"], 2)], m["span"][1] + WRAP_STUB + 18))

# 斜めの線が途中の線を横切る所は、両側の境界の間を空ける(境界の印が目立つように)
def crossings_of(points):
    """斜めの線が途中の線を横切る所の (線の段, 図の x)。曲がらずに通り抜ける節も含む"""
    for a, b in zip(points, points[1:]):
        for row in range(min(lane(a["y"]), lane(b["y"])) + 1, max(lane(a["y"]), lane(b["y"]))):
            yield row, a["x"] + (b["x"] - a["x"]) * (lanes[row] - a["y"]) / (b["y"] - a["y"])
    for a, b, c in zip(points, points[1:], points[2:]):
        if (lane(b["y"]) - lane(a["y"])) * (lane(c["y"]) - lane(b["y"])) > 0:
            yield lane(b["y"]), b["x"]


for r in rails:
    for row, x in crossings_of(r["points"]):
        cuts = sorted((e["x"], index[round(e["x"], 2)]) for e in kinds("boundary")
                      if lane(e["y"]) == row and round(e["x"], 2) in index)
        left = max((c for c in cuts if c[0] < x), default=None)
        right = min((c for c in cuts if c[0] > x), default=None)
        if left and right:
            need.append((left[1], right[1], 12))
        # 分かれた線の境界と、横切る線の手前の境界が縦に並ぶと、斜めの線がどちらかに寄る。左右にずらす
        start = min(r["points"], key=lambda q: q["x"])
        after = min((e["x"] for e in kinds("boundary")
                     if lane(e["y"]) == lane(start["y"]) and e["x"] > start["x"]), default=None)
        if left and after is not None and round(after, 2) in index and after >= left[0]:
            need.append((left[1], index[round(after, 2)], 10))

# 本線2本の間の前後関係。境界・転てつ器・端の全部について、図の左右の順番(線形の順番)を入れ替えない
along = sorted({(round(e["x_km"], 1), index[round(e["x"], 2)], lane(e["y"]))
                for e in [p for r in rails for p in r["points"]] + kinds("boundary") + kinds("point") + masts
                if lane(e["y"]) in main_lanes})
places = sorted({x for x, _, _ in along})
for left, right in zip(places, places[1:]):
    need += [(i, j, 1) for x, i, a in along if x == left for y, j, b in along if y == right and a != b]


# ---- 画面の区切り: 160画素ごとに別の画面になるので、記号は区切りをまたがない ----
SCREEN, EDGE = 160, 2       # EDGE は、区切りの両側に空ける画素数
whole = lambda a, b: (a - EDGE) // SCREEN == (b + EDGE - 1) // SCREEN      # [a, b] が1画面の中か
together = []               # 同じ画面に置くものの組。(anchor の番号, 左の出っ張り, 右の出っ張り) の並び
for m in masts:
    together.append([(index[round(m["x"], 2)], m["span"][0], m["span"][1])])
for e in kinds("boundary") + kinds("point"):
    if round(e["x"], 2) in index:
        together.append([(index[round(e["x"], 2)], -1, 1)])
for r in rails:             # 斜めの線は、曲がらずに続くひと続きを1画面に収める
    run = []
    for a, b in zip(r["points"], r["points"][1:]):
        way = (py(b["y"]) > py(a["y"])) - (py(b["y"]) < py(a["y"]))
        if not way or (run and run[0] != way):
            run = []
        if way:
            if not run:
                run = [way, (index[round(a["x"], 2)], -1, 1)]
                together.append(run)
            run.append((index[round(b["x"], 2)], -1, 1))
together = [[q for q in g if isinstance(q, tuple)] for g in together]
for p in kinds("platform"):     # ホームと、両端の境界の信号機の間も、同じ画面に置く
    if "cuts" in p:
        left, right, a, b = p["cuts"]
        together.append([(left, a, a), (right, -b, -b)])


STOP = 6            # 行き止まりの端から車止めまで
POST = 4            # 車止めから、先を回り込むホームの縦の部分の外側まで
# 右端で線の先を回り込むホームが、画面に入るように、両側に箱がある線の始まりの境界を、ここより右に置かない
limits = []
for w in kinds("platformShape"):
    xs = [q[0] for q in w["points"]]
    beside = [y for x, y in w["points"] if x == min(xs)]
    for e in kinds("circuitEnd"):
        if e["side"] == "right" and min(xs) - 120 <= e["x"] <= max(xs) + 120 and min(beside) < e["y"] < max(beside):
            near = max(b["x"] for b in kinds("boundary") if lane(b["y"]) == lane(e["y"]) and b["x"] < e["x"])
            limits.append((index[round(near, 2)], WIDTH - 1 - EDGE - POST - STOP - WRAP_STUB))


def relax(X, edges):
    """X を下限として、条件を満たすまで右へ詰め直す。矛盾すれば None"""
    order = sorted(edges, key=lambda n: n[1])
    for _ in range(4 * len(anchors)):
        before = list(X)
        for i, j, gap in order:
            X[j] = max(X[j], X[i] + gap)
        for group in together:
            lo, hi = min(X[i] + l for i, l, _ in group), max(X[i] + r for i, _, r in group)
            if not whole(lo, hi) and hi - lo <= SCREEN - 2 * EDGE:
                start = (hi + EDGE - 1) // SCREEN * SCREEN + EDGE
                for i, l, _ in group:
                    if X[i] + l < start:
                        X[i] = start - l
        if X == before:
            return X
        if max(X) > WIDTH:
            return None
    return None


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
    X = relax([MARGIN] * len(anchors), edges)
    return (X, edges) if X and max(X) + 2 * MARGIN <= WIDTH and all(X[i] <= x for i, x in limits) else None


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
solved = list(X)
for i in sorted(dead, reverse=True):
    after = [X[j] - gap for a, j, gap in need if a == i]
    if after:
        X[i] = max(X[i], min(after))


adjusted = relax(X, need)
if not adjusted:
    print("画面の区切りと両立しないので、側線を右へ寄せる調整は省きました")
X = adjusted or solved


def px(x):
    if round(x, 2) in index:
        return X[index[round(x, 2)]]
    if x <= anchors[0]:
        return X[0]
    for i in range(1, len(anchors)):
        if x <= anchors[i]:
            return round(X[i - 1] + (X[i] - X[i - 1]) * (x - anchors[i - 1]) / (anchors[i] - anchors[i - 1]))
    return X[-1]


width = WIDTH
window_top = HEIGHT - 9
image = Image.new("RGB", (width, HEIGHT), (0, 0, 0))
d = ImageDraw.Draw(image)
d.fontmode = "1"
font = ImageFont.truetype(FONT, FONT_SIZE)
code_font = ImageFont.truetype(CODE_FONT, FONT_SIZE)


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
PLATFORM = 16
ends = {}       # (図の x, 画素の y) → 画素の x
for e in kinds("circuitEnd"):
    s = 1 if e["side"] == "left" else -1      # 内側の向き
    inner = [(o["x"] - e["x"]) * s for o in kinds("boundary") + kinds("point")
             if py(o["y"]) == py(e["y"]) and (o["x"] - e["x"]) * s > 0]
    if inner:
        near = e["x"] + s * min(inner)
        wrap = any(min(q[1] for q in w["points"]) < e["y"] < max(q[1] for q in w["points"])
                   and abs(min((q[0] for q in w["points"]), key=lambda x: abs(x - e["x"])) - e["x"]) < 120
                   for w in kinds("platformShape"))
        flat = any(lane(p["y"]) == lane(e["y"]) and min(e["x"], near) - 1 <= (p["x0"] + p["x1"]) / 2 <= max(e["x"], near) + 1
                   for p in kinds("platform"))
        stub = WRAP_STUB if wrap else STUB
        if flat:        # ホームと、手前の境界の信号機が入る長さ
            stub = PLATFORM + 4 + max([0] + [abs(m["span"][0 if s > 0 else 1]) for m in masts
                                             if m["y"] == e["y"] and abs(m["x"] - near) < 1])
        # 右端の車止めまで、画面の内側に収める。終点の記号がなければ、線の端が車止めになる
        stop = 0 if e.get("bare") else STOP
        ends[round(e["x"], 2), py(e["y"])] = min(WIDTH - 1 - EDGE - stop, px(near) - s * (stub + STOP - stop))
for w in kinds("platformShape"):        # 1つのホームが先を回り込む線は、図面と同じく端をそろえる
    xs, ys = [q[0] for q in w["points"]], [q[1] for q in w["points"]]
    keys = [(round(e["x"], 2), py(e["y"])) for e in kinds("circuitEnd")
            if e["side"] == "right" and min(xs) - 120 <= e["x_km"] <= max(xs) + 120 and min(ys) < e["y"] < max(ys)]
    for k in keys:
        ends[k] = min(ends[q] for q in keys)
end_x = lambda x, y: ends.get((round(x, 2), py(y)), px(x))


for t in kinds("trackStop"):
    out_dir = -1 if t["side"] == "left" else 1
    e = min((e for e in kinds("circuitEnd") if lane(e["y"]) == lane(t["y"]) and e["side"] == t["side"]),
            key=lambda e: abs(e["x_km"] - t["x"]))
    t["at"] = end_x(e["x"], e["y"]) + (0 if e.get("bare") else out_dir * STOP)
    for q in [p for r in rails for p in r["points"]]:
        if lane(q["y"]) == lane(t["y"]) and abs(q["x_km"] - t["x"]) < 1:
            ends[round(q["x"], 2), py(q["y"])] = t["at"]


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
            dots = [(s0 + offset(k, dy, run), y0 + sy * k) for k in range(dy + 1)]
            spots.append((disorder(path, y0, sy, dy, run, s0), len(close_ticks(dots)), run, hit, abs(s0 - start), s0, run))
    bad, _, _, _, _, start, run = min(spots)
    slant_dots.append([(start + offset(k, dy, run), y0 + sy * k) for k in range(dy + 1)])
    if bad:
        problems.append((x0, y0, x1, y1, bad))
    flats.extend([(x0, start, y0), (start + run, x1, y1)])
    pixels = []
    for k in range(dy + 1):
        left = start + offset(k, dy, run)
        pixels += [(x, y0 + sy * k) for x in range(left, min(left + (1 if run == 2 * dy else 0), start + run) + 1)]
    strokes.append(pixels)
    d.line([(x0, y0), (start, y0)], fill=WHITE)
    d.line([(start + run, y1), (x1, y1)], fill=WHITE)
    for k in range(dy + 1):
        left = start + offset(k, dy, run)
        d.line([(left, y0 + sy * k), (min(left + (1 if run == 2 * dy else 0), start + run), y0 + sy * k)], fill=WHITE)
    return (start, y0), (start + run, y1), run


flats, strokes, joints = [], [], []      # 線路の画素(持ち上げる前の座標): 水平の区間、斜めの線、斜めの線の上の境界
problems = []
NEAR = 4        # 境界の印と斜めの線が、横にこの画素数以内だと、印が目立たない
ticks = [(px(b["x"]), py(b["y"])) for b in kinds("boundary") if abs(b["y"] - lanes[lane(b["y"])]) <= 1]
slant_dots = []


def close_ticks(dots):
    """斜めの線の画素が、近くを通る境界の印"""
    return [t for t in ticks if any(abs(y - t[1]) <= 3 and abs(x - t[0]) <= NEAR for x, y in dots if y != t[1] or x != t[0])]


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
            flats.append((a[0], b[0], a[1]))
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
            joints.append((x, y))
            if run > dy:
                tick = [(x, y - 1), (x, y - 2), (x, y + 1), (x, y + 2)]
            else:
                tick = [(x - 1, y), (x, y), (x + 1, y), (x + 2, y)]
            d.point(tick, fill=WHITE)
for e in kinds("circuitEnd"):
    if e.get("bare"):
        continue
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
        lx = x + s * 7 - w // 2 if m["kind"] == "auto" else x + 2 if right else x - w - 1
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

# ---- ホーム・踏切道・車止め。位置は図面(res/diagram.toml)のもの。形は前の原稿の画素を写した ----
def along_lane(x, row):
    """その線の上の図の x を、画素の x にする(線ごとに詰めているので、線を指定して直す)"""
    own = sorted({(e["x_km"], end_x(e["x"], e["y"])) for e in [p for r in rails for p in r["points"]]
                  + kinds("boundary") + kinds("point") + kinds("circuitEnd") + masts if lane(e["y"]) == row})
    if x <= own[0][0]:
        return own[0][1]
    for (x0, a), (x1, b) in zip(own, own[1:]):
        if x <= x1:
            return round(a + (b - a) * (x - x0) / (x1 - x0)) if x1 > x0 else b
    return own[-1][1]


crowded = []


def fit(a, b, bands, label_name):
    """[a, b] を中心に、信号機にかからない横の範囲を選ぶ"""
    if b - a < PLATFORM:
        a = (a + b - PLATFORM) // 2
        b = a + PLATFORM
    used = [(x0 - 1, x1 + 1) for x0, v0, x1, v1 in boxes if any(v0 <= bottom and top <= v1 for top, bottom in bands)]
    used += [(k - EDGE, k + EDGE - 1) for k in range(0, WIDTH + 1, SCREEN)]       # 画面の区切り
    free = [x for x in range(a - 30, b + 31) if not any(x0 <= x <= x1 for x0, x1 in used)]
    runs = []
    for x in free:
        if runs and x == runs[-1][1] + 1:
            runs[-1][1] = x
        else:
            runs.append([x, x])
    if not runs:
        crowded.append(label_name)
        return a, b
    lo, hi = max(runs, key=lambda r: (min(r[1], b) - max(r[0], a) if min(r[1], b) > max(r[0], a) else
                                      -abs(r[0] + r[1] - a - b), r[1] - r[0]))
    left, right = max(lo, a), min(hi, b)
    if right - left + 1 < PLATFORM:
        left = max(lo, min((a + b - PLATFORM) // 2, hi - PLATFORM + 1))
        right = min(hi, left + PLATFORM - 1)
        if right - left + 1 < PLATFORM:
            crowded.append(label_name)
    return left, right


grey = lambda x0, y0, x1, y1: d.rectangle([x0, y0, x1, y1], fill=GRAY)
placed = []         # (図の x0, x1, 画素の左右)。踏切をホームの端に寄せるのに使う
pairs = {}
for p in kinds("platform"):
    pairs.setdefault((p["x0"], p["x1"]), []).append(p)
for (x0, x1), group in pairs.items():
    rows = [(lane(p["y"]), LANE_Y[lane(p["y"])] + (-7 if p["y"] < lanes[lane(p["y"])] else 3)) for p in group]
    a = sum(along_lane(x0, row) for row, _ in rows) // len(rows)
    b = sum(along_lane(x1, row) for row, _ in rows) // len(rows)
    name = f"ホーム(図の x {x0:.0f})"
    cross = group[0]["cross"]
    if b - a < PLATFORM:
        a = (a + b - PLATFORM) // 2
        b = a + PLATFORM
    left, right = fit(a - (CROSS if cross == "left" else 0), b + (CROSS if cross == "right" else 0),
                      [(top - 1, top + 5) for _, top in rows], name)
    left, right = left + (CROSS if cross == "left" else 0), right - (CROSS if cross == "right" else 0)
    for _, top in rows:
        grey(left, top, right, top + 4)
    placed.append((x0, x1, left, right))

for shape in kinds("platformShape"):       # 行き止まりの線を回り込むホーム
    points = shape["points"]
    xs, ys = [q[0] for q in points], [q[1] for q in points]
    inside = [e for e in kinds("circuitEnd") if min(xs) - 120 <= e["x_km"] <= max(xs) + 120 and min(ys) < e["y"] < max(ys)]
    if inside[0]["side"] == "right":    # 両側に箱がある線。ほかの線は、縦の部分だけが先を回り込む
        boxes_y = [y for x, y in points if x == min(xs)]
        others = [e for e in inside if not min(boxes_y) < e["y"] < max(boxes_y)]
        inside = [e for e in inside if e not in others]
    e = min(inside, key=lambda e: min(abs(e["x_km"] - min(xs)), abs(e["x_km"] - max(xs))))
    row, end = lane(e["y"]), end_x(e["x"], e["y"])
    line = LANE_Y[row]
    outward = -1 if e["side"] == "left" else 1      # 線の端の、外側の向き
    stop = end if e.get("bare") else end + outward * STOP
    post = sorted((stop + outward * (3 if outward < 0 else 2), stop + outward * (7 if outward < 0 else POST)))      # 車止めより外側を通る縦の部分
    if e["side"] == "left":     # 北港: 端の外を回って、下の線との間に箱を置く
        under = lane(max(ys) + 33)
        top, bottom = line + 3, LANE_Y[under] - 3
        cut = min(px(b["x"]) for b in kinds("boundary") if lane(b["y"]) == row and px(b["x"]) > end)
        left, right = end, cut - 3
        grey(post[0], top, right, bottom)
        grey(post[0], line - 4, post[1], bottom)
    else:                       # 南江町: 線の上下に箱を置き、端の外でつなぐ
        inner = along_lane(min(xs), row)
        sides = [fit(inner, end - 2, [(t, t + 4)], "線の両側のホーム") for t in (line - 7, line + 3)]
        left = max(a for a, _ in sides)
        for t in (line - 7, line + 3):
            grey(left, t, post[1], t + 4)
        tips = [LANE_Y[lane(q["y"])] for q in others]
        grey(post[0], min([line - 7] + [y - 4 for y in tips]), post[1], max([line + 7] + [y + 4 for y in tips]))

crossed = []        # 描いた踏切の列
for c in kinds("roadCrossing"):
    top, bottom = LANE_Y[lane(c["top"])], LANE_Y[lane(c["bottom"])]
    x = along_lane(c["x"], lane(c["top"]))
    for x0, x1, left, right in placed:
        if abs(c["x"] - (x0 - 10)) < 1:
            x = left - 4
        elif abs(c["x"] - (x1 + 10)) < 1:
            x = right + 3
    def free(x):
        return whole(x - 2, x + 2) and all(image.getpixel((q, y)) in ((0, 0, 0), GRAY) or y in (top, bottom)
                   for q in range(x - 3, x + 4) for y in range(top - 5, bottom + 6)) and not any(abs(x - q) < 8 for q in crossed)
    spot = min((q for q in range(x - 60, x + 61) if free(q)), key=lambda q: abs(q - x), default=None)
    if spot is None:
        crowded.append(f"踏切(図の x {c['x']:.0f})")
    x = x if spot is None else spot
    crossed.append(x)
    for y in range(top - 2, bottom + 3):
        if y not in (top, bottom):
            d.point((x, y), fill=GRAY)
    for sign, y in ((-1, top), (1, bottom)):
        d.point([(x - 1, y + sign * 4), (x + 1, y + sign * 4), (x - 2, y + sign * 5), (x + 2, y + sign * 5)], fill=GRAY)

for t in kinds("trackStop"):
    y = LANE_Y[lane(t["y"])]
    d.line([(t["at"], y - 2), (t["at"], y + 2)], fill=WHITE)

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
    spots = [q for q in spots if whole(q[0], q[0] + w - 1)]
    free = [q for q in spots if image.crop((q[0] - 1, q[1] - 1, q[0] + w + 1, q[1] + 5)).getbbox() is None]
    label(*(free or spots)[0], number)

# ---- 高見が丘は下側が詰まるので、構内をまとめて上へ寄せる。本線は前後で曲げてつなぐ ----
RAISE = 6
home = [px(m["x"]) for m in masts for a in m["arms"] if any(re.match(r"TKM\d", n) for n in a["names"])]
home += [px(p["x"]) for r in rails for p in r["points"] if py(p["y"]) == LANE_Y[5]]
# 上下の本線は、別々の列で曲げてよい(境界の印から離せる列を、それぞれ選ぶ)。
# 折れ目は左の1か所だけにして、そこから右端までを持ち上げる(右で下ろすと、南江町で線がジグザグになる)
SPLIT = (LANE_Y[1] + LANE_Y[2]) // 2
halves = [(11, SPLIT, LANE_Y[1]), (SPLIT, HEIGHT, LANE_Y[2])]


def bends(candidates, top, bottom, y):
    """本線のほかに何もない列と、境界の印から離れている画素数(NEAR まで)"""
    lit = lambda x: {j for j in range(top, bottom) if image.getpixel((x, j)) != (0, 0, 0)}
    clear = lambda x, m: all(lit(x + k) == {y} for k in range(-m, RAISE // 2 + m))
    return [(x, m) for x in candidates if whole(x - 1, x + RAISE // 2 + 1)
            for m in [next((m for m in range(NEAR, -1, -1) if clear(x, m)), None)] if m is not None]


def bend(candidates):
    """上下の本線の折れ目の組。境界から2画素離れたもの、次に駅に近いもの、次に上下の列が近いものを選ぶ"""
    up, down = (bends(candidates, *h) for h in halves)
    empty = lambda a, b: a == b or not image.crop((min(a, b), SPLIT - 2, max(a, b) + RAISE // 2, SPLIT + 2)).getbbox()
    pairs = [(-min(m, n, 2), abs(a - candidates[0]) + abs(b - candidates[0]), abs(a - b), (a, m), (b, n))
             for a, m in up for b, n in down if empty(a, b)]
    if not pairs:
        sys.exit("本線を曲げる場所がありません")
    return min(pairs)[3:]


cuts = bend(range(min(home) - 30, 8, -1))
print("本線の折れ目と境界の間(画素):", [m for _, m in cuts])
for (top, bottom, y), (first, _) in zip(halves, cuts):
    block = image.crop((first + RAISE // 2, top, width, bottom))
    d.rectangle([first, top, width - 1, bottom - 1], fill=(0, 0, 0))
    # 黒は写さない。上下で折れ目の列が違うと、下の段を持ち上げたときに上の線を消すため
    image.paste(block, (first + RAISE // 2, top - RAISE), block.convert("L").point(lambda v: 255 if v else 0))
    for k in range(RAISE + 1):      # 横1・縦2
        d.point((first + min(k // 2, RAISE // 2), y - k), fill=WHITE)

# ---- 駅名 ----
# 駅名は図面のもので、「駅」は付けない。連動駅は信号機の中ほど、ほかの駅はホームの中ほどの上に書く
# ARCの記号(Nonaの指定)。ARC制御中の駅だけ点け、色で状態を表す(赤はデッドロック、点滅は要求進路の支障)
ARC_MARK = [".#..##...##", "#.#.#.#.#..", "###.##..#..", "#.#.#.#..##"]
titles = []
for n in kinds("stationName"):
    name, code = re.match(r"(.*?)駅?（(\w+)）", n["name"]).groups()
    xs = [px(m["x"]) for m in masts if any(a.startswith(code) and not a.startswith(code + "_")
                                           for arm in m["arms"] for a in arm["names"])]
    if xs:
        cx = (min(xs) + max(xs)) // 2
    else:
        x0, x1, left, right = min(placed, key=lambda q: abs((q[0] + q[1]) / 2 - n["x"]))
        cx = (left + right) // 2
    wide = "".join(chr(ord(c) + 0xFEE0) for c in code)       # 全角にする
    name_w = round(d.textlength(name + " ", font=font))
    w = name_w + round(d.textlength(wide, font=code_font))
    arc = any(q["station"] == code for q in data["windows"])       # ARCがある駅
    titles.append((cx, name, code, wide, name_w, w + (len(ARC_MARK[0]) + 3 if arc else 0), arc))
titles.sort()
starts = []
arc_marks = []      # (駅, 記号の左端の x)。lights.py が使う
for cx, *_, w, _ in titles:          # 左から順に、重ならず、画面の区切りをまたがない位置にする
    after = starts[-1] + titles[len(starts) - 1][5] + 7 if starts else 3
    spots = [x for x in range(after, width - w - 2) if whole(x - 2, x + w + 1)]
    starts.append(min(spots, key=lambda x: (x + w // 2) // SCREEN != cx // SCREEN and 1000 + abs(x + w // 2 - cx)
                                            or abs(x + w // 2 - cx)))
for x, (_, name, code, wide, name_w, w, arc) in zip(starts, titles):
    d.text((x, 1), name, font=font, fill=WHITE, anchor="la")
    d.text((x + name_w, 1), wide, font=code_font, fill=WHITE, anchor="la")
    if arc:
        arc_marks.append((code, x + w - len(ARC_MARK[0])))
        for j, row in enumerate(ARC_MARK):
            for i, c in enumerate(row):
                if c == "#":
                    d.point((x + w - len(row) + i, 4 + j), fill=GREEN)
    d.line([(x - 2, 10), (x + w + 1, 10)], fill=WHITE)

lever_x = {n: px(m["x"]) for m in masts for a in m["arms"] for x in a["names"] for n in expand(x)}

# ---- 転てつ器の開通方向表示: 番号と、緑・橙の灯(下段。並びは図の左右の順) ----
def point_x(switch):
    xs = [px(p["x"]) for p in kinds("point") if re.sub(r"(?<=\d)[A-D]$", "", p["name"]) == switch]
    return sum(xs) // len(xs)


indicators = sorted((point_x(i), i) for t, i in data["items"] if t == "switch" and not i.endswith("_FR"))
starts = []
for x, _ in indicators:     # 左から順に、重ならず、画面の区切りをまたがない位置にする
    after = max(2, starts[-1] + 13 if starts else 0)
    starts.append(min((q for q in range(after, width - 11) if whole(q, q + 8)), key=lambda q: abs(q - (x - 5))))
for x, (_, switch) in zip(starts, indicators):
    label(x + 2, window_top, re.sub(r"\D", "", switch))
    for dx, color in ((0, GREEN), (5, ORANGE)):
        lx, ly = x + dx, window_top + 5
        d.rectangle([lx + 1, ly, lx + 2, ly + 3], fill=GRAY)
        d.rectangle([lx, ly + 1, lx + 3, ly + 2], fill=GRAY)
        d.rectangle([lx + 1, ly + 1, lx + 2, ly + 2], fill=color)

# ---- 方向てこの矢印: 掘戸町・北港間。消灯の色で描く。形はNonaの指定(右向きは左右反転) ----
# 駅間の軌道回路 HLT_NHB1T の下に、左向き(上り)と右向き(下り)を並べる
ARROW = ["..#.....", ".#......", "########"]
ends = [lever_x[n] for n in ("HLT1R", "NHB2R")]
middle = sum(ends) // 2
spots = [(middle - 10 + dx, LANE_Y[1] + dy) for dy in (13, 15, 17) for dx in sorted(range(-10, 11), key=abs)]
ax, ay = next(q for q in spots if whole(q[0], q[0] + 19) and image.crop((q[0] - 1, q[1] - 2, q[0] + 21, q[1] + 5)).getbbox() is None)
arrow = (ax, ay)     # lights.py が使う
for k, art in enumerate((ARROW, [row[::-1] for row in ARROW])):
    for j, row in enumerate(art):
        for i, c in enumerate(row):
            if c == "#":
                d.point((ax + 12 * k + i, ay + j), fill=GRAY)

# ---- ARC要求の窓: 進行方向を指す三角+四角の中に、運行番号2桁。状態は地の色で表す(消灯は灰) ----
# 窓の運行番号の字体。7セグメント風の 3x5(Nonaの指定)。a〜g は7セグの線の名前
SEGMENTS = {"0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc",
            "5": "afgcd", "6": "afgedc", "7": "abc", "8": "abcdefg", "9": "abcdfg"}
SEGMENT_DOTS = {"a": [(0, 0), (1, 0), (2, 0)], "b": [(2, 0), (2, 1), (2, 2)], "c": [(2, 2), (2, 3), (2, 4)],
                "d": [(0, 4), (1, 4), (2, 4)], "e": [(0, 2), (0, 3), (0, 4)], "f": [(0, 0), (0, 1), (0, 2)],
                "g": [(0, 2), (1, 2), (2, 2)]}


def arc_window(draw, x, y, right, color, number=None):
    """左上が (x, y) の 12x7 の窓。四角は 9x7、三角は 3x7。number がなければ(要求なし)、枠だけにする。
    塗りつぶすと、同じ灰色のホームと紛らわしいため"""
    box = x if right else x + 3
    shape = {(box + i, y + j) for i in range(9) for j in range(7)}
    shape |= {(box + 9 + k if right else box - 1 - k, y + j) for k in range(3) for j in range(k, 7 - k)}
    if number is None:
        shape = {(i, j) for i, j in shape if not {(i - 1, j), (i + 1, j), (i, j - 1), (i, j + 1)} <= shape}
    for dot in shape:
        draw.point(dot, fill=color)
    cx = box + 1
    for c in number or "":
        for segment in SEGMENTS[c]:
            for i, j in SEGMENT_DOTS[segment]:
                draw.point((cx + i, y + 1 + j), fill=(0, 0, 0))
        cx += 4


raise_at = min(c[0] for c in cuts)
unplaced, far = [], []
window_spots = []   # (窓番号, x, y, 右向きか)。lights.py が使う
for w in data["windows"]:
    own = [m for m in masts for a in m["arms"] for n in a["names"] if set(expand(n)) & set(w["levers"])]
    right = own[0]["direction"] == "right"
    ax = sum(px(m["x"]) + sum(m["span"]) // 2 for m in own) // len(own)
    ay = sum(m["cy"] - (RAISE if px(m["x"]) > raise_at else 0) for m in own) // len(own)
    spots = sorted(((abs(x + 6 - ax) + 2 * abs(y + 3 - ay), x, y) for x in range(1, width - 13) for y in range(11, window_top - 8)
                    if abs(x + 6 - ax) < 90 and whole(x, x + 11)))
    free = next((q for q in spots if image.crop((q[1] - 1, q[2] - 1, q[1] + 13, q[2] + 8)).getbbox() is None), None)
    if free is None:
        unplaced.append(w["label"])
        continue
    if free[0] > 40:
        far.append(f"{w['station']} {w['label']}")
    arc_window(d, free[1], free[2], right, GRAY)
    window_spots.append((w["index"], free[1], free[2], right))
print("置けなかった窓:", unplaced or "なし", "/ 信号機から遠い窓:", far or "なし")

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
print(f"割り当て: 軌道回路 {count('track')}、信号機 {sum(count(k) for k in ('main', 'shunt', 'call_on', 'auto'))}、転てつ器 {count('switch')}")
print("原稿にない項目:", "、".join(missing) or "なし")

# ---- 検査: 本線2本の間で、前後が入れ替わっていないか ----
spots = [(e["x_km"], px(e["x"]), lane(e["y"]), e) for e in kinds("boundary") + kinds("point") + masts
         if lane(e["y"]) in main_lanes]
swapped = sum(a[2] != b[2] and a[0] < b[0] - 0.5 and a[1] >= b[1] for a in spots for b in spots)
by_km = [(km[m["x_km"], m["y"]], px(m["x"])) for m in masts if (m["x_km"], m["y"]) in km and lane(m["y"]) in main_lanes]
print(f"本線の前後の入れ替わり: 図の順番と {swapped} 件、キロ程と",
      sum(a[0] < b[0] - 10 and a[1] >= b[1] for a in by_km for b in by_km), "件")
print("信号機にかからず置けなかったホーム:", "、".join(crowded) or "なし")
crowd = sorted({t for dots in slant_dots for t in close_ticks(dots)})
print("斜めの線が近い境界:", crowd or "なし")
# 区切りの両側の列に、線(横に続くもの)のほかの画素がないか
cut_by = []
for k in range(SCREEN, WIDTH, SCREEN):
    for y in range(HEIGHT):
        near = [image.getpixel((x, y)) != (0, 0, 0) for x in range(k - 3, k + 3)]
        if (near[2] or near[3]) and not all(near):
            cut_by.append((k, y))
print("画面の区切りにかかる記号:", cut_by or "なし")
