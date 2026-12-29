"""試作: export.js の出力から、前バージョンの原稿と同じ画風のドット絵を作る。"""
import json, re, sys, os
from PIL import Image, ImageDraw, ImageFont

WHITE, GRAY, GREEN, ORANGE = (255, 255, 255), (89, 89, 89), (0, 255, 0), (255, 127, 0)
# 駅名の字体は仮。指定されたら CTC_FONT と CTC_FONT_SIZE で差し替える
FONT = os.environ.get("CTC_FONT", "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc")
FONT_SIZE = int(os.environ.get("CTC_FONT_SIZE", "10"))
HEIGHT = 96                 # 原稿の高さ。前の原稿と同じ
LANE_Y = [23, 38, 52, 66, 78]   # 上から順の、線の高さ
MIN_GAP, MARGIN = 9, 16     # 境界どうしの最小間隔と、左右の余白

HEADS = {
    "lamp": ["..###..", ".#...#.", "#.....#", "#.....#", "#.....#", ".#...#.", "..###.."],
    "shunt": ["......", "#####.", "#...#.", "#...#.", "#..#..", "###...", "......"],
}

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

# ---- 信号機1基の中身: 記号(柱に近い順)と、名前の行 ----
masts = []
for m in kinds("mast"):
    heads, rows = [], []
    for arm in sorted(m["arms"], key=lambda a: a["type"] != "shunt"):
        heads.append(arm["type"])
    for arm in sorted(m["arms"], key=lambda a: a["type"] == "shunt"):
        names = [n for x in arm["names"] for n in expand(x)]
        rows += [short(n) for n in names]
    auto = all(a["auto"] for a in m["arms"])
    head_w = 3 + sum(len(HEADS[h][0]) + 1 for h in heads)
    columns = [rows[c:c + 2] for c in range(0, len(rows), 2)]
    text_w = sum(max(label_width(r) for r in c) + 3 for c in columns) - 3
    width = head_w if auto else head_w + 1 + text_w
    masts.append(dict(m, heads=heads, rows=rows, auto=auto, width=width))

# ---- 縦方向: 線の高さは決め打ち ----
rails = kinds("rail")
lanes = sorted({round(p["y"]) for r in rails for p in r["points"]})
if len(lanes) > len(LANE_Y):
    sys.exit(f"線が {len(lanes)} 段あり、高さ {HEIGHT} に入りません")


def lane(y):
    return min(range(len(lanes)), key=lambda i: abs(lanes[i] - y))


py = lambda y: LANE_Y[lane(y)]

# ---- 信号機1基が占める場所(柱の x を0とした左右と、上下) ----
for m in masts:
    cy = py(m["y"]) + (-6 if m["direction"] == "right" else 6)
    m["cy"] = cy
    w = m["width"]
    m["span"] = (0, w) if m["direction"] == "right" else (-w, 0)
    top, bottom = cy - 3, cy + 3
    if m["auto"]:
        top, bottom = (cy - 8, bottom) if m["direction"] == "right" else (top, cy + 8)
    elif len(m["rows"]) > 1:
        top, bottom = cy - 4, cy + 4
    m["v"] = (top, bottom)

# ---- 横方向: 図の x を、記号がぶつからない画素の x に直す ----
anchors = sorted({round(v, 1) for v in [p["x"] for r in rails for p in r["points"]]
                  + [e["x"] for e in kinds("boundary") + kinds("point") + masts]})
index = {v: i for i, v in enumerate(anchors)}
need = [(i - 1, i, max(MIN_GAP, round((anchors[i] - anchors[i - 1]) * 0.1))) for i in range(1, len(anchors))]
for a in masts:
    for b in masts:
        i, j = index[round(a["x"], 1)], index[round(b["x"], 1)]
        if i < j and a["v"][0] <= b["v"][1] and b["v"][0] <= a["v"][1]:
            need.append((i, j, a["span"][1] - b["span"][0] + 3))
for r in rails:     # 斜めの線は、いちばん急な傾き(横1に縦2)より急にしない
    for a, b in zip(r["points"], r["points"][1:]):
        dy = abs(py(b["y"]) - py(a["y"]))
        if dy:
            i, j = sorted((index[round(a["x"], 1)], index[round(b["x"], 1)]))
            need.append((i, j, (dy + 1) // 2 + 2))
for r in rails:     # 信号機の記号と名前が、斜めの線にかからないようにする
    for a, b in zip(r["points"], r["points"][1:]):
        lo, hi = sorted((py(a["y"]), py(b["y"])))
        x0, x1 = sorted((round(a["x"], 1), round(b["x"], 1)))
        for m in masts:
            if lo == hi or m["v"][1] <= lo or m["v"][0] >= hi:
                continue
            x = round(m["x"], 1)
            if x <= x0:
                need.append((index[x], index[x0], m["span"][1] + 2))
            elif x >= x1:
                need.append((index[x1], index[x], 2 - m["span"][0]))
X = [MARGIN] * len(anchors)
for i, j, gap in sorted(need, key=lambda n: n[1]):
    X[j] = max(X[j], X[i] + gap)


def px(x):
    if x <= anchors[0]:
        return X[0]
    for i in range(1, len(anchors)):
        if x <= anchors[i] + 0.05:
            return round(X[i - 1] + (X[i] - X[i - 1]) * (x - anchors[i - 1]) / (anchors[i] - anchors[i - 1]))
    return X[-1]


width = max(X) + MARGIN + 24
window_top = HEIGHT - 9
image = Image.new("RGB", (width, HEIGHT), (0, 0, 0))
d = ImageDraw.Draw(image)
d.fontmode = "1"
font = ImageFont.truetype(FONT, FONT_SIZE)


def label(x, y, text):
    """名前の場所。前の原稿にならい、字の代わりに1字=1本の縦棒で描く"""
    for w in widths(text):
        d.rectangle([x, y, x + w - 1, y + 3], fill=WHITE)
        x += w + 1


switches = [(px(p["x"]), py(p["y"])) for p in kinds("point")]
slants = []     # (図の x0, x1, 画素の始点, 画素の終点)


boxes = [(px(m["x"]) + m["span"][0], m["v"][0], px(m["x"]) + m["span"][1], m["v"][1]) for m in masts]
boxed = lambda x, y: any(a - 1 <= x <= c + 1 and b <= y <= e for a, b, c, e in boxes)


def diagonal(x0, y0, x1, y1):
    """(x0,y0) から (x1,y1) へ。斜めは 1:1・2:1・1:2 だけで描き、余りは水平にする"""
    dx, dy, sy = x1 - x0, abs(y1 - y0), 1 if y1 > y0 else -1
    run = 2 * dy if dx >= 2 * dy else dy if dx >= dy else (dy + 1) // 2
    at0 = any(abs(x0 - x) <= 1 and y0 == y for x, y in switches)
    at1 = any(abs(x1 - x) <= 1 and y1 == y for x, y in switches)
    start = x0 if at0 and not at1 else x1 - run if at1 and not at0 else x0 + (dx - run) // 2
    # 信号機の記号と名前にかかるなら、分かれる場所を水平方向にずらす
    cost = lambda s0: (sum(boxed(s0 + (2 * k if run == 2 * dy else k if run == dy else k // 2), y0 + sy * k)
                           for k in range(dy + 1)), abs(s0 - start))
    start = min(range(x0, x1 - run + 1), key=cost)
    d.line([(x0, y0), (start, y0)], fill=WHITE)
    d.line([(start + run, y1), (x1, y1)], fill=WHITE)
    for k in range(dy + 1):
        if run == 2 * dy:
            d.line([(start + 2 * k, y0 + sy * k), (start + min(2 * k + 1, run), y0 + sy * k)], fill=WHITE)
        elif run == dy:
            d.point((start + k, y0 + sy * k), fill=WHITE)
        else:
            d.point((start + k // 2, y0 + sy * k), fill=WHITE)
    return (start, y0), (start + run, y1)


for r in rails:
    pts = [(px(p["x"]), py(p["y"]), p["x"]) for p in r["points"]]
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
        slants.append((a[2], b[2], *diagonal(a[0], a[1], b[0], b[1])))

for b in kinds("boundary"):
    x, y = px(b["x"]), py(b["y"])
    if abs(b["y"] - lanes[lane(b["y"])]) > 1:      # 斜めの線の上の境界
        for x0, x1, (sx, sy), (ex, ey) in slants:
            if x0 < b["x"] < x1:
                t = (b["x"] - x0) / (x1 - x0)
                x, y = round(sx + (ex - sx) * t), round(sy + (ey - sy) * t)
    d.line([(x, y - 1), (x, y + 1)], fill=WHITE)
for e in kinds("circuitEnd"):
    x, y, s = px(e["x"]), py(e["y"]), 1 if e["side"] == "left" else -1
    d.line([(x, y - 2), (x, y + 2)], fill=WHITE)
    d.point([(x + s, y - 2), (x + s, y + 2)], fill=WHITE)

for m in masts:
    right = m["direction"] == "right"
    s = 1 if right else -1
    x, y = px(m["x"]), py(m["y"])
    cy = m["cy"]
    d.line([(x, cy - 2), (x, cy + 2)], fill=WHITE)
    d.line([(x, cy), (x + 2 * s, cy)], fill=WHITE)
    cur = 3
    for h in m["heads"]:
        rows = HEADS[h]
        w = len(rows[0])
        for j, row in enumerate(rows):
            for i, c in enumerate(row):
                if c == "#":
                    d.point((x + s * (cur + i), cy - 3 + j), fill=WHITE)
        cur += w
        d.point((x + s * cur, cy), fill=WHITE)
        cur += 1
    if m["auto"]:
        text = m["rows"][0]
        label(x + s * 6 - label_width(text) // 2, cy - 8 if right else cy + 5, text)
        continue
    # 名前は2段まで。3つ以上は、前の原稿と同じように横に並べる
    offset = cur + 1
    for c in range(0, len(m["rows"]), 2):
        column = m["rows"][c:c + 2]
        cw = max(label_width(t) for t in column)
        for n, text in enumerate(column):
            lx = x + s * offset - (0 if right else label_width(text) - 1)
            label(lx, cy - 2 if len(m["rows"]) == 1 else cy - 4 + 5 * n, text)
        offset += cw + 3

for p in kinds("point"):
    x, y = px(p["x"]), py(p["y"])
    up = p["reverse"]["y"] < 0          # 分かれる線が上にあれば、番号は下から先に試す
    near = [q for _, _, a, b in slants for q in (a, b) if q[1] == y]
    if near:
        x = min(near, key=lambda q: abs(q[0] - x))[0]
    number = re.sub(r"\D", "", short(p["name"]))
    w = label_width(number)
    dys = (3, -6) if up else (-6, 3)
    spots = [(x + dx, y + dy) for dy in dys + (8, -11) for dx in (-w // 2, -w - 2, 3, -w - 9, 10, -w - 16, 17)]
    free = [q for q in spots if image.crop((q[0] - 1, q[1] - 1, q[0] + w + 1, q[1] + 5)).getbbox() is None]
    label(*(free or spots)[0], number)

# ---- 駅名 ----
for st in data["stations"]:
    xs = [px(m["x"]) for m in masts if any(n.startswith(st["code"]) and not n.startswith(st["code"] + "_")
                                           for a in m["arms"] for n in a["names"])]
    text = f"{st['name'].removesuffix('駅')}{'' if st['name'].endswith('町') else '駅'} {st['code']}"
    w = round(d.textlength(text, font=font))
    cx = max(w // 2 + 2, min((min(xs) + max(xs)) // 2, width - w // 2 - 2))
    d.text((cx - w // 2, 0), text, font=font, fill=WHITE, anchor="la")
    d.line([(cx - w // 2 - 2, 11), (cx + w // 2 + 2, 11)], fill=WHITE)

# ---- ARC要求の窓: 運行番号2桁と、緑・橙の灯 ----
lever_x = {n: px(m["x"]) for m in masts for a in m["arms"] for x in a["names"] for n in expand(x)}
for st in data["stations"]:
    own = [w for w in data["windows"] if w["station"] == st["code"]]
    own.sort(key=lambda w: sum(lever_x[l] for l in w["levers"]) / len(w["levers"]))
    center = sum(lever_x[l] for w in own for l in w["levers"]) // sum(len(w["levers"]) for w in own)
    total = 12 * len(own)
    x = max(2, min(center - total // 2, width - total - 2))
    for shift in sorted(range(-200, 201), key=abs):
        q = x + shift
        if 2 <= q <= width - total - 2 and image.crop((q - 2, window_top - 1, q + total, HEIGHT)).getbbox() is None:
            x = q
            break
    else:
        print(f"{st['code']} の窓を、重ならずに置く場所がありません")
    for k, w in enumerate(own):
        label(x + 12 * k + 1, window_top, "00")
        for dx, color in ((0, GREEN), (5, ORANGE)):
            lx = x + 12 * k + dx
            d.rectangle([lx, window_top + 5, lx + 2, window_top + 7], fill=GRAY)
            d.point((lx + 1, window_top + 6), fill=color)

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
print(f"割り当て: 軌道回路 {count('track')}、信号機 {sum(count(k) for k in ('main', 'shunt', 'call_on', 'auto'))}、転てつ器 {count('switch')}、窓 {len(data['windows'])}")
print("原稿にない項目:", "、".join(missing) or "なし")
