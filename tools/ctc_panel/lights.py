"""試作: CTC画面の絵を、状態で変わる部分と変わらない部分に分け、画素のデータ(res/ctc_panel.json)にする。

使い方: python3 tools/ctc_panel/lights.py panel.json res/ctc_panel.json
panel.json は export.js の出力。絵は render.py が描いたものをそのまま使う。書式は docs/usage/ctc-vehicle.md
"""
import contextlib
import io
import itertools
import json
import os
import re
import runpy
import sys
import tempfile

panel, target = sys.argv[1:3]
argv, sys.argv = sys.argv, ["render.py", panel, tempfile.mkdtemp()]
with contextlib.redirect_stdout(io.StringIO()):
    g = runpy.run_path(os.path.join(os.path.dirname(os.path.abspath(__file__)), "render.py"))
sys.argv = argv
image, px, py, lane, LANE_Y = g["image"], g["px"], g["py"], g["lane"], g["LANE_Y"]
kinds, expand, masts, RAISE = g["kinds"], g["expand"], g["masts"], g["RAISE"]
BLACK, WHITE, GRAY = (0, 0, 0), g["WHITE"], g["GRAY"]
CUT = 3                 # 開通していない側の、合流点から消すドット数(Nonaの指定)
SWITCH = lambda name: re.sub(r"(?<=\d)[A-D]$", "", name)
rest = {(x, y): image.getpixel((x, y)) for x in range(image.width) for y in range(image.height)
        if image.getpixel((x, y)) != BLACK}         # 変わらない部分。変わる部分を順に抜いていく


def runs(dots):
    """画素の集まりを、横に続く [x, y, 幅] の並びにする"""
    out = []
    for x, y in sorted(dots, key=lambda p: (p[1], p[0])):
        if out and out[-1][1] == y and out[-1][0] + out[-1][2] == x:
            out[-1][2] += 1
        else:
            out.append([x, y, 1])
    return out


def take(dots):
    for p in dots:
        rest.pop(p, None)
    return runs(dots)


# ---- 線路の画素のつながり(本線を持ち上げる前の座標) ----
links = {}


def link(a, b):
    links.setdefault(a, set()).add(b)
    links.setdefault(b, set()).add(a)


for x0, x1, y in g["flats"]:
    for x in range(min(x0, x1), max(x0, x1) + 1):
        links.setdefault(("l", x, y), set())
for node in list(links):
    if ("l", node[1] + 1, node[2]) in links:
        link(node, ("l", node[1] + 1, node[2]))
for i, pixels in enumerate(g["strokes"]):
    # 水平の線と重なる画素は共有する。途中で重なるのは交差で、両方が同じ軌道回路
    nodes = [("l", x, y) if ("l", x, y) in links else (i, x, y) for x, y in pixels]
    for a, b in zip(nodes, nodes[1:]):
        link(a, b)
    last = nodes[-1]                    # 斜めの線の端が、水平の線の端と横に1画素ずれる場合
    if last[0] != "l" and ("l", last[1] + 1, last[2]) in links:
        link(last, ("l", last[1] + 1, last[2]))
ticks = {("l", px(b["x"]), py(b["y"])) for b in kinds("boundary") if not b["slope"]}
blocked = ticks | {n for n in links if n[0] != "l" and any(n[2] == y and abs(n[1] - x) <= 1 for x, y in g["joints"])}
free = set(links) - blocked


def flood(seeds, within):
    found, todo = set(seeds), list(seeds)
    while todo:
        for n in links[todo.pop()]:
            if n in within and n not in found:
                found.add(n)
                todo.append(n)
    return found


def seed_of(name):
    row = lane(name["y"])
    ends = [e["x"] for e in kinds("boundary") + kinds("circuitEnd") if lane(e["y"]) == row]
    left = max((x for x in ends if x <= name["x"]), default=name["x"])
    right = min((x for x in ends if x > name["x"]), default=name["x"])
    x = (px(left) + px(right)) // 2
    return min((n for n in free if n[0] == "l" and n[2] == LANE_Y[row]), key=lambda n: abs(n[1] - x))


circuits = {t["name"].strip("()"): flood([seed_of(t)], free) for t in kinds("trackName")}
covered = [n for nodes in circuits.values() for n in nodes]
if len(covered) != len(set(covered)) or set(covered) != free:
    sys.exit("線の画素を、軌道回路に重複なくもれなく分けられません")


def final(node):
    """持ち上げる前の座標を、できあがりの画素にする(本線の折れ目は2段で1列)"""
    _, x, y = node
    half = 0 if y < g["SPLIT"] else 1
    first = g["cuts"][half][0]
    if x < first:
        return [(x, y)]
    if x >= first + RAISE // 2:
        return [(x, y - RAISE)]
    c = x - first
    return [(x, y - 2 * c), (x, y - 2 * c - 1)] if y == g["halves"][half][2] else []


# ---- 分岐器: 消す画素と、幹の側 ----
points = []
for p in kinds("point"):
    y = py(p["y"])
    sx, sy = (1 if p["reverse"][k] > 0 else -1 for k in ("x", "y"))
    tips = [(a, i) for i, s in enumerate(g["strokes"]) for a, b in ((s[0], s[-1]), (s[-1], s[0]))
            if a[1] == y and (b[0] - a[0]) * sx >= 0 and (b[1] - a[1]) * sy > 0]
    (jx, jy), stroke = min(tips, key=lambda t: abs(t[0][0] - px(p["x"])))
    straight = []
    for n in range(1, CUT + 1):         # 境界の印の先は消さない
        node = ("l", jx + sx * n, jy)
        if node in ticks or node not in links:
            break
        straight.append(node)
    branch = [n for n in links if n[0] == stroke and 1 <= (n[2] - jy) * sy <= CUT]
    points.append({"switch": SWITCH(p["name"]), "at": ("l", jx, jy), "trunk": ("l", jx - sx, jy),
                   "straight": set(straight), "branch": set(branch)})


def look(members, marks, near, state):
    """状態(転てつ器 → 0 不明・1 定位・2 反位)での、線を描く画素と、在線・鎖錠の灯が点く画素"""
    gone = set()
    for p in near:
        if state[p["switch"]] != 1:
            gone |= p["straight"]
        if state[p["switch"]] != 2:
            gone |= p["branch"]
    shown = members - gone
    own = [p for p in near if p["at"] in members]
    if any(state[p["switch"]] == 0 for p in own):       # 不明なら、区間の全部を点ける
        return shown | marks - gone, shown
    seeds = [p["trunk"] for p in own if p["trunk"] in shown]
    return shown | marks - gone, flood(seeds, shown) if seeds else shown


tracks = []
for name, members in circuits.items():
    near = [p for p in points if p["at"] in members or (p["straight"] | p["branch"]) & members]
    switches = sorted({p["switch"] for p in near})
    # 斜めの線の上の境界の印は、軌道回路に入らず灯も点かないが、消す画素に当たることがある
    marks = {n for p in near if p["at"] in members for n in p["straight"] | p["branch"]} - free
    masks = {n: [0, 0] for n in members | marks}
    # 状態の番号は、switches の順に k を3進数の下の桁から並べたもの。その番号のビットが、描く・点くを表す
    for ks in itertools.product(range(3), repeat=len(switches)):
        for which, nodes in enumerate(look(members, marks, near, dict(zip(switches, ks)))):
            index = sum(k * 3 ** i for i, k in enumerate(ks))
            for n in nodes:
                masks[n][which] |= 1 << index
    parts = {}
    for n, (shown, lit) in masks.items():
        # 絵の外に出た画素(右端の1列)は除く
        parts.setdefault((shown, lit), set()).update(q for q in final(n) if rest.get(q) == WHITE)
    tracks.append({"id": name, "switches": switches,
                   "parts": [{"shown": s, "lit": l, "runs": take(dots)} for (s, l), dots in sorted(parts.items())]})

# ---- 信号機の灯: 記号の中の閉じた黒い部分。大きさで、主信号・閉そく・入換・誘導を見分ける ----
HEAD = {"lamp": 21, "auto": 9, "shunt": 8, "call_on": 4}
raised = lambda x, y: y - RAISE if x >= g["cuts"][0 if y < g["SPLIT"] else 1][0] + RAISE // 2 else y


def holes(m):
    """記号の中の閉じた部分。柱から遠い順"""
    x = px(m["x"])
    (x0, x1), cy = (x + s for s in m["span"]), raised(x, m["cy"])
    y0, y1 = cy - m["center"], cy - m["center"] + len(m["art"]) - 1
    seen, found = set(), []
    for start in itertools.product(range(x0, x1 + 1), range(y0, y1 + 1)):
        if start in seen or image.getpixel(start) != BLACK:
            continue
        region, todo, closed = [], [start], True
        seen.add(start)
        while todo:
            i, j = todo.pop()
            region.append((i, j))
            for q in ((i - 1, j), (i + 1, j), (i, j - 1), (i, j + 1)):
                if not (x0 <= q[0] <= x1 and y0 <= q[1] <= y1):
                    closed = False
                elif q not in seen and image.getpixel(q) == BLACK:
                    seen.add(q)
                    todo.append(q)
        if closed:
            found.append(region)
    return found


types = {i: t for t, i in g["data"]["items"]}
signals = []
for m in masts:
    regions = holes(m)
    pick = lambda kind: [r for r in regions if len(r) == HEAD[kind]]
    lamps = [a for a in m["arms"] if a["type"] == "lamp"]
    # 灯が2つ以上のときは、上の灯から、名前の並びの順に対応させる
    heads = sorted(pick("auto" if m["auto"] else "lamp"), key=lambda r: min(y for _, y in r))
    if len(heads) != len(lamps):
        sys.exit(f"灯の数が合いません: {lamps}")
    pairs = [([n for x in a["names"] for n in expand(x)], h) for a, h in zip(lamps, heads)]
    for a in m["arms"]:
        if a["type"] == "shunt":
            ids = [n for x in a["names"] for n in expand(x)]
            calls = [n for n in ids if types[n] == "call_on"]
            far = max(pick("shunt"), key=lambda r: min(abs(x - px(m["x"])) for x, _ in r))
            pairs.append(([n for n in ids if n not in calls], far))
            if calls:
                pairs.append((calls, pick("call_on")[0]))
    signals += [{"ids": ids, "runs": runs(dots)} for ids, dots in pairs]
drawn = sorted(n for s in signals for n in s["ids"])
if drawn != sorted(i for i, t in types.items() if t in ("main", "shunt", "call_on", "auto")):
    sys.exit("割り当てにある信号機と、灯のある信号機が合いません")

# ---- 下段の転てつ器の灯、方向てこの矢印、ARCの記号、ARC要求の窓 ----
switches = []
for start, (_, switch) in zip(g["starts"], g["indicators"]):
    square = lambda dx: [(start + dx + i, g["window_top"] + 5 + j) for i in (1, 2) for j in (1, 2)]
    switches.append({"id": switch, "normal": take(square(0)), "reverse": take(square(5))})

shape = lambda art, x, y: [(x + i, y + j) for j, row in enumerate(art) for i, c in enumerate(row) if c == "#"]
arrow_x, arrow_y = g["arrow"]
directions = [{"ids": ["HLT_NHB_FR", "NHB_HLT_FR"], "k": k, "runs": take(shape(art, x, arrow_y))}
              for k, art, x in ((2, g["ARROW"], arrow_x), (1, [r[::-1] for r in g["ARROW"]], arrow_x + 12))]
arc = [{"id": code, "runs": take(shape(g["ARC_MARK"], x, 4))} for code, x in g["arc_marks"]]
windows = []
for index, x, y, right in g["window_spots"]:
    windows.append({"index": index, "x": x, "y": y, "right": right})
    take([(x + i, y + j) for i in range(12) for j in range(7)])

if set(rest.values()) - {WHITE, GRAY}:
    sys.exit("白と灰のほかの色が、変わらない部分に残っています")
result = {
    "format": "ntracs-ctc-panel/1", "width": image.width, "height": image.height, "screen": g["SCREEN"],
    "white": runs([p for p, c in rest.items() if c == WHITE]), "gray": runs([p for p, c in rest.items() if c == GRAY]),
    "tracks": tracks, "signals": signals, "switches": switches, "directions": directions, "arc": arc, "windows": windows,
}


def dump(value, depth=0):
    """差分を読めるように、部品ごとに改行する"""
    pad = "  " * (depth + 1)
    flat = json.dumps(value, ensure_ascii=False)
    if depth >= 2 or not isinstance(value, (dict, list)) or len(flat) < 100:
        return flat
    if isinstance(value, dict):
        body = [f"{pad}{json.dumps(k)}: {dump(v, depth + 1)}" for k, v in value.items()]
        return "{\n" + ",\n".join(body) + "\n" + pad[2:] + "}"
    if value and isinstance(value[0], list):        # 画素の並びは、1行に12個ずつ
        rows = [value[i:i + 12] for i in range(0, len(value), 12)]
        return "[\n" + ",\n".join(pad + ", ".join(map(json.dumps, row)) for row in rows) + "\n" + pad[2:] + "]"
    return "[\n" + ",\n".join(pad + dump(v, depth + 1) for v in value) + "\n" + pad[2:] + "]"


with open(target, "w", encoding="utf-8") as f:
    f.write(dump(result) + "\n")
print(f"軌道回路 {len(tracks)}、信号機の灯 {len(signals)}、転てつ器 {len(switches)}、窓 {len(windows)}")
