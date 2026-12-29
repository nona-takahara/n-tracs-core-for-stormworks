"""試作: export.js の出力から、前バージョンの原稿と同じ画風のドット絵を作る。"""
import json, re, sys, os
from PIL import Image, ImageDraw, ImageFont

WHITE, GRAY, GREEN, ORANGE = (255, 255, 255), (89, 89, 89), (0, 255, 0), (255, 127, 0)
FONT = "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"
TOP, LANE = 52, 36          # いちばん上の線の高さと、線の間隔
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
    text_w = max(label_width(r) for r in rows)
    width = head_w if auto else head_w + 1 + text_w
    masts.append(dict(m, heads=heads, rows=rows, auto=auto, width=width))

# ---- 横方向: 図の x を、記号がぶつからない画素の x に直す ----
rails = kinds("rail")
anchors = sorted({round(v, 1) for v in [p["x"] for r in rails for p in r["points"]]
                  + [e["x"] for e in kinds("boundary") + kinds("point") + masts]})
index = {v: i for i, v in enumerate(anchors)}
lanes = sorted({round(p["y"]) for r in rails for p in r["points"]})
need = [(i - 1, i, max(MIN_GAP, round((anchors[i] - anchors[i - 1]) * 0.1))) for i in range(1, len(anchors))]
for side in ("left", "right"):
    for y in lanes:
        row = sorted((m for m in masts if m["direction"] == side and round(m["y"]) == y), key=lambda m: m["x"])
        for a, b in zip(row, row[1:]):
            i, j = index[round(a["x"], 1)], index[round(b["x"], 1)]
            need.append((i, j, (a["width"] if side == "right" else b["width"]) + 4))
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


def py(y):
    for i in range(1, len(lanes)):
        if y <= lanes[i] + 0.5:
            return round(TOP + LANE * (i - 1 + (y - lanes[i - 1]) / (lanes[i] - lanes[i - 1])))
    return TOP + LANE * (len(lanes) - 1)


width = max(X) + MARGIN + 24
window_top = TOP + LANE * (len(lanes) - 1) + 30
image = Image.new("RGB", (width, window_top + 24), (0, 0, 0))
d = ImageDraw.Draw(image)
d.fontmode = "1"
font = ImageFont.truetype(FONT, 12)


def label(x, y, text):
    """名前の場所。前の原稿にならい、字の代わりに1字=1本の縦棒で描く"""
    for w in widths(text):
        d.rectangle([x, y, x + w - 1, y + 3], fill=WHITE)
        x += w + 1


for r in rails:
    d.line([(px(p["x"]), py(p["y"])) for p in r["points"]], fill=WHITE)
for b in kinds("boundary"):
    d.line([(px(b["x"]), py(b["y"]) - 1), (px(b["x"]), py(b["y"]) + 1)], fill=WHITE)
for e in kinds("circuitEnd"):
    x, y, s = px(e["x"]), py(e["y"]), 1 if e["side"] == "left" else -1
    d.line([(x, y - 2), (x, y + 2)], fill=WHITE)
    d.point([(x + s, y - 2), (x + s, y + 2)], fill=WHITE)

for m in masts:
    right = m["direction"] == "right"
    s = 1 if right else -1
    x, y = px(m["x"]), py(m["y"])
    cy = y - 8 if right else y + 8          # 右行きは線の上、左行きは線の下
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
    for n, text in enumerate(m["rows"]):
        if m["auto"]:
            lx = x + s * 6 - label_width(text) // 2
            ly = cy - 9 if right else cy + 6
        else:
            lx = x + s * (cur + 1) - (0 if right else label_width(text) - 1)
            ly = cy - 1 - 5 * n if right else cy - 2 + 5 * n
        label(lx, ly, text)

for p in kinds("point"):
    x, y = px(p["x"]), py(p["y"])
    number = re.sub(r"\D", "", short(p["name"]))
    w = label_width(number)
    up = p["reverse"]["y"] < 0          # 分かれる線が上にあれば、番号は下から先に試す
    dys = (4, -7) if up else (-7, 4)
    spots = [(x + dx, y + dy) for dy in dys + (10, -13) for dx in (-w // 2, -w - 2, 3, -w - 9, 10)]
    free = [q for q in spots if image.crop((q[0] - 1, q[1] - 1, q[0] + w + 1, q[1] + 5)).getbbox() is None]
    label(*(free or spots)[0], number)

# ---- 駅名 ----
for st in data["stations"]:
    xs = [px(m["x"]) for m in masts if any(n.startswith(st["code"]) and not n.startswith(st["code"] + "_")
                                           for a in m["arms"] for n in a["names"])]
    text = f"{st['name'].removesuffix('駅')}{'' if st['name'].endswith('町') else '駅'} {st['code']}"
    w = round(d.textlength(text, font=font))
    cx = max(w // 2 + 2, min((min(xs) + max(xs)) // 2, width - w // 2 - 2))
    d.text((cx - w // 2, 2), text, font=font, fill=WHITE)
    d.line([(cx - w // 2 - 2, 16), (cx + w // 2 + 2, 16)], fill=WHITE)

# ---- ARC要求の窓: 運行番号2桁と、緑・橙の灯 ----
lever_x = {n: px(m["x"]) for m in masts for a in m["arms"] for x in a["names"] for n in expand(x)}
for st in data["stations"]:
    own = [w for w in data["windows"] if w["station"] == st["code"]]
    own.sort(key=lambda w: sum(lever_x[l] for l in w["levers"]) / len(w["levers"]))
    center = sum(lever_x[l] for w in own for l in w["levers"]) // sum(len(w["levers"]) for w in own)
    x = max(2, min(center - 6 * len(own), width - 12 * len(own) - 2))
    for k, w in enumerate(own):
        label(x + 12 * k + 1, window_top, "00")
        for dx, color in ((0, GREEN), (5, ORANGE)):
            lx = x + 12 * k + dx
            d.rectangle([lx, window_top + 7, lx + 2, window_top + 9], fill=GRAY)
            d.point((lx + 1, window_top + 8), fill=color)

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
