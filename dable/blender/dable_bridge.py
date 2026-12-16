"""
Dable bridge for Blender 5.x

Turns a Dable shot packet (JSON) into a Blender previz scene:
greybox set, posed mannequins, one camera per shot bound to timeline
markers (so the scene plays back as an animatic), a light rig, and the
control passes video models want (beauty, depth, lines, masks, normals).

Three ways to use it
  1. Add-on:   Edit > Preferences > Add-ons > Install from disk, then
               File > Import > Dable shot packet (.json)
  2. Script:   the web app embeds a packet at the bottom of this file;
               open it in Blender's Text Editor and press Run.
  3. Headless: blender -b -P dable_bridge.py -- packet.json --out renders/
               (or `python dable_bridge.py packet.json` with the bpy wheel)

Back to Dable: move cameras, props or people in Blender, then
File > Export > Dable shot packet (or `blender -b scene.blend -P
dable_bridge.py -- --export-packet edited.json`). Moved cameras come back
as camera_override, moved set pieces and people as new marks, all locked.

The geometry (camera solver, mannequin, set pieces) is plain Python with
no Blender imports, and mirrors dable/web/solver.js line for line so the
browser viewfinder and the Blender camera agree. tests/test_parity.py
checks that they do.

Conventions: metres, Z up, angles in degrees in the packet.
Facing is measured counter-clockwise from +X. A camera azimuth of +40
puts the camera 40 degrees toward the subject's left.
"""

bl_info = {
    "name": "Dable shot packet",
    "author": "Dable",
    "version": (1, 1, 0),
    "blender": (4, 2, 0),
    "location": "File > Import / Export > Dable shot packet",
    "description": "Build a previz scene and control passes from a Dable shot packet",
    "category": "Import-Export",
}

import json
import math
import os
import sys

try:
    import bpy
    from mathutils import Matrix, Quaternion, Vector
    HAVE_BPY = True
except ImportError:  # geometry still importable for tests
    HAVE_BPY = False

DABLE_VERSION = "1.0"
REF_H = 1.75          # reference human height the vocabulary is written for
EYE_FRAC = 0.936      # eye height / body height
SENSOR_W = 36.0       # mm, full-frame, horizontal sensor fit

# ---------------------------------------------------------------------------
# Vocabulary
# ---------------------------------------------------------------------------

# "cut" sizes put the bottom frame edge at a body landmark (fraction of
# standing height). "wide" sizes frame a multiple of body height.
SIZES = {
    "EWS":    {"mode": "wide", "mult": 11.0, "sy": 0.62},
    "WS":     {"mode": "wide", "mult": 3.2,  "sy": 0.56},
    "FS":     {"mode": "wide", "mult": 1.3,  "sy": 0.50},
    "MWS":    {"mode": "cut",  "cut": 0.50 / REF_H, "sy": 0.30},
    "COWBOY": {"mode": "cut",  "cut": 0.75 / REF_H, "sy": 0.31},
    "MS":     {"mode": "cut",  "cut": 1.05 / REF_H, "sy": 0.33},
    "MCU":    {"mode": "cut",  "cut": 1.30 / REF_H, "sy": 0.36},
    "CU":     {"mode": "cut",  "cut": 1.45 / REF_H, "sy": 0.40},
    "ECU":    {"mode": "fixed", "frac": 0.10 / REF_H, "sy": 0.45},
    "INSERT": {"mode": "object", "sy": 0.50},
}

ELEVATIONS = {
    "overhead": 80.0, "high": 30.0, "slight_high": 12.0, "eye": 0.0,
    "slight_low": -10.0, "low": -25.0, "worm": -55.0,
}

# Camera "level" (CineScale2 keeps height separate from angle).
LEVELS = {"shoulder": 1.45 / REF_H, "hip": 0.95 / REF_H,
          "knee": 0.50 / REF_H, "ground": None}

LENSES = [14, 18, 24, 35, 50, 85, 135]

ASPECTS = {"16:9": 16 / 9, "2.39:1": 2.39, "1.85:1": 1.85, "4:3": 4 / 3,
           "1:1": 1.0, "9:16": 9 / 16}

MOVES = ["static", "push_in", "pull_out", "truck_left", "truck_right",
         "pan_left", "pan_right", "tilt_up", "tilt_down", "crane_up",
         "crane_down", "orbit_left", "orbit_right", "dolly_zoom", "handheld",
         "follow", "pan_with"]
TRACKS = ("follow", "pan_with")  # moves that keep a walking subject on its screen point

# ---------------------------------------------------------------------------
# Small vector helpers (kept dependency free so they port 1:1 to JS)
# ---------------------------------------------------------------------------

def v_add(a, b): return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
def v_sub(a, b): return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
def v_mul(a, s): return [a[0] * s, a[1] * s, a[2] * s]
def v_dot(a, b): return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
def v_len(a): return math.sqrt(v_dot(a, a))
def v_norm(a):
    n = v_len(a) or 1.0
    return [a[0] / n, a[1] / n, a[2] / n]
def v_cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0]]
def rad(d): return d * math.pi / 180.0
def deg(r): return r * 180.0 / math.pi
def clamp(x, lo, hi): return max(lo, min(hi, x))


def rot_z(p, ang_deg, origin=(0.0, 0.0)):
    """Rotate point p (x, y, z) about a vertical axis through origin."""
    a = rad(ang_deg)
    c, s = math.cos(a), math.sin(a)
    x, y = p[0] - origin[0], p[1] - origin[1]
    return [origin[0] + x * c - y * s, origin[1] + x * s + y * c, p[2]]


# ---------------------------------------------------------------------------
# Optics
# ---------------------------------------------------------------------------

def fov_tangents(lens_mm, aspect):
    """tan(hfov/2), tan(vfov/2) for a horizontally fitted 36 mm sensor."""
    th = (SENSOR_W / 2.0) / lens_mm
    return th, th / aspect


def lens_for_vtan(tv, aspect):
    return (SENSOR_W / 2.0) / (tv * aspect)


def camera_basis(yaw, pitch, roll):
    """Forward/right/up unit vectors for yaw/pitch/roll in degrees."""
    y, p, r = rad(yaw), rad(pitch), rad(roll)
    fwd = [math.cos(p) * math.cos(y), math.cos(p) * math.sin(y), math.sin(p)]
    right0 = [math.sin(y), -math.cos(y), 0.0]
    up0 = v_cross(right0, fwd)
    cr, sr = math.cos(r), math.sin(r)
    right = v_add(v_mul(right0, cr), v_mul(up0, sr))
    up = v_sub(v_mul(up0, cr), v_mul(right0, sr))
    return fwd, right, up


def project(point, cam, aspect):
    """Screen position (sx from left, sy from top, depth) of a world point."""
    fwd, right, up = camera_basis(cam["yaw"], cam["pitch"], cam["roll"])
    d = v_sub(point, cam["position"])
    z = v_dot(d, fwd)
    if z <= 1e-6:
        return None
    th, tv = fov_tangents(cam["lens"], aspect)
    sx = 0.5 + (v_dot(d, right) / z) / (2.0 * th)
    sy = 0.5 - (v_dot(d, up) / z) / (2.0 * tv)
    return [sx, sy, z]


def look_angles(frm, to):
    d = v_sub(to, frm)
    yaw = deg(math.atan2(d[1], d[0]))
    pitch = deg(math.atan2(d[2], math.hypot(d[0], d[1])))
    return yaw, pitch


def aim(cam, target, screen, aspect, iters=24):
    """Rotate cam (yaw/pitch, roll kept) so target lands on screen=(sx, sy)."""
    cam["yaw"], cam["pitch"] = look_angles(cam["position"], target)
    th, tv = fov_tangents(cam["lens"], aspect)
    rr = rad(cam["roll"])
    for _ in range(iters):
        pr = project(target, cam, aspect)
        if pr is None:
            break
        ex, ey = screen[0] - pr[0], screen[1] - pr[1]
        if abs(ex) < 1e-6 and abs(ey) < 1e-6:
            break
        # express the screen error in the un-rolled camera frame
        ux = ex * math.cos(rr) - ey * math.sin(rr) * (tv / th)
        uy = ey * math.cos(rr) + ex * math.sin(rr) * (th / tv)
        cam["yaw"] += deg(math.atan(ux * 2.0 * th))
        cam["pitch"] = clamp(cam["pitch"] + deg(math.atan(uy * 2.0 * tv)),
                             -89.0, 89.0)
    return cam


def camera_quaternion(yaw, pitch, roll):
    """(w, x, y, z) for a Blender camera (looks down -Z, +Y up)."""
    fwd, right, up = camera_basis(yaw, pitch, roll)
    back = v_mul(fwd, -1.0)
    m = [[right[0], up[0], back[0]],
         [right[1], up[1], back[1]],
         [right[2], up[2], back[2]]]
    tr = m[0][0] + m[1][1] + m[2][2]
    if tr > 0:
        s = math.sqrt(tr + 1.0) * 2
        w = 0.25 * s
        x = (m[2][1] - m[1][2]) / s
        y = (m[0][2] - m[2][0]) / s
        z = (m[1][0] - m[0][1]) / s
    elif m[0][0] > m[1][1] and m[0][0] > m[2][2]:
        s = math.sqrt(1.0 + m[0][0] - m[1][1] - m[2][2]) * 2
        w = (m[2][1] - m[1][2]) / s
        x = 0.25 * s
        y = (m[0][1] + m[1][0]) / s
        z = (m[0][2] + m[2][0]) / s
    elif m[1][1] > m[2][2]:
        s = math.sqrt(1.0 + m[1][1] - m[0][0] - m[2][2]) * 2
        w = (m[0][2] - m[2][0]) / s
        x = (m[0][1] + m[1][0]) / s
        y = 0.25 * s
        z = (m[1][2] + m[2][1]) / s
    else:
        s = math.sqrt(1.0 + m[2][2] - m[0][0] - m[1][1]) * 2
        w = (m[1][0] - m[0][1]) / s
        x = (m[0][2] + m[2][0]) / s
        y = (m[1][2] + m[2][1]) / s
        z = 0.25 * s
    return [w, x, y, z]


# ---------------------------------------------------------------------------
# Mannequin
# ---------------------------------------------------------------------------

# Joint positions for a 1.75 m figure facing +Y, origin between the feet.
# Character's left is -X.
_STAND = {
    "pelvis": [0, 0, 0.95], "chest": [0, 0, 1.30], "neck": [0, 0, 1.48],
    "head": [0, 0, 1.62], "eyes": [0, 0.09, 1.638],
    "hip_l": [-0.10, 0, 0.92], "hip_r": [0.10, 0, 0.92],
    "knee_l": [-0.10, 0.01, 0.50], "knee_r": [0.10, 0.01, 0.50],
    "ankle_l": [-0.10, 0, 0.08], "ankle_r": [0.10, 0, 0.08],
    "toe_l": [-0.11, 0.15, 0.03], "toe_r": [0.11, 0.15, 0.03],
    "sh_l": [-0.20, 0, 1.42], "sh_r": [0.20, 0, 1.42],
    "elb_l": [-0.25, -0.01, 1.13], "elb_r": [0.25, -0.01, 1.13],
    "wr_l": [-0.27, 0.03, 0.87], "wr_r": [0.27, 0.03, 0.87],
}

_POSE_EDITS = {
    "stand": {},
    "walk": {
        "knee_l": [-0.10, 0.16, 0.52], "ankle_l": [-0.10, 0.28, 0.10],
        "toe_l": [-0.11, 0.42, 0.04], "knee_r": [0.10, -0.06, 0.50],
        "ankle_r": [0.10, -0.24, 0.14], "toe_r": [0.11, -0.12, 0.05],
        "elb_l": [-0.25, -0.12, 1.14], "wr_l": [-0.26, -0.16, 0.89],
        "elb_r": [0.25, 0.10, 1.14], "wr_r": [0.26, 0.22, 0.92],
    },
    "sit": {
        "pelvis": [0, -0.05, 0.50], "chest": [0, -0.07, 0.86],
        "neck": [0, -0.06, 1.03], "head": [0, -0.04, 1.17],
        "eyes": [0, 0.05, 1.19],
        "hip_l": [-0.11, 0, 0.48], "hip_r": [0.11, 0, 0.48],
        "knee_l": [-0.12, 0.44, 0.50], "knee_r": [0.12, 0.44, 0.50],
        "ankle_l": [-0.12, 0.47, 0.08], "ankle_r": [0.12, 0.47, 0.08],
        "toe_l": [-0.13, 0.62, 0.03], "toe_r": [0.13, 0.62, 0.03],
        "sh_l": [-0.20, -0.06, 0.97], "sh_r": [0.20, -0.06, 0.97],
        "elb_l": [-0.24, 0.10, 0.74], "elb_r": [0.24, 0.10, 0.74],
        "wr_l": [-0.18, 0.34, 0.62], "wr_r": [0.18, 0.34, 0.62],
    },
    "kneel": {
        "pelvis": [0, 0, 0.62], "chest": [0, 0.02, 0.97],
        "neck": [0, 0.02, 1.15], "head": [0, 0.03, 1.29],
        "eyes": [0, 0.12, 1.31],
        "hip_l": [-0.10, 0, 0.60], "hip_r": [0.10, 0, 0.60],
        "knee_l": [-0.10, 0.42, 0.50], "ankle_l": [-0.10, 0.45, 0.08],
        "toe_l": [-0.11, 0.60, 0.03],
        "knee_r": [0.10, 0.02, 0.07], "ankle_r": [0.10, -0.40, 0.08],
        "toe_r": [0.11, -0.52, 0.03],
        "sh_l": [-0.20, 0.02, 1.09], "sh_r": [0.20, 0.02, 1.09],
        "elb_l": [-0.24, 0.10, 0.82], "elb_r": [0.24, 0.10, 0.82],
        "wr_l": [-0.16, 0.36, 0.70], "wr_r": [0.16, 0.36, 0.70],
    },
    "point": {
        "elb_r": [0.23, 0.27, 1.38], "wr_r": [0.22, 0.55, 1.42],
    },
    "reach": {
        "elb_l": [-0.22, 0.25, 1.30], "wr_l": [-0.18, 0.50, 1.25],
        "elb_r": [0.22, 0.25, 1.30], "wr_r": [0.18, 0.50, 1.25],
    },
    "arms_crossed": {
        "elb_l": [-0.22, 0.10, 1.15], "wr_l": [0.14, 0.20, 1.22],
        "elb_r": [0.22, 0.10, 1.15], "wr_r": [-0.14, 0.18, 1.18],
    },
}

POSES = list(_POSE_EDITS.keys()) + ["lie"]

_BONES = [  # (joint a, joint b, radius at 1.75 m); "upper" and "throat" are derived
    ("pelvis", "chest", 0.13), ("chest", "upper", 0.135),
    ("hip_l", "hip_r", 0.10), ("sh_l", "sh_r", 0.06),
    ("throat", "head", 0.045),
    ("hip_l", "knee_l", 0.075), ("knee_l", "ankle_l", 0.058),
    ("ankle_l", "toe_l", 0.042),
    ("hip_r", "knee_r", 0.075), ("knee_r", "ankle_r", 0.058),
    ("ankle_r", "toe_r", 0.042),
    ("sh_l", "elb_l", 0.052), ("elb_l", "wr_l", 0.042),
    ("sh_r", "elb_r", 0.052), ("elb_r", "wr_r", 0.042),
]


def _local_joints(pose):
    j = {k: list(v) for k, v in _STAND.items()}
    if pose == "lie":  # lie on the back, head toward +Y
        out = {}
        for k, (x, y, z) in j.items():
            out[k] = [x, z - 0.95, 0.13 + y * 0.6]
        return out
    for k, v in _POSE_EDITS.get(pose, {}).items():
        j[k] = list(v)
    return j


def character_joints(ch):
    """World-space joints for a character dict."""
    h = float(ch.get("height", REF_H))
    s = h / REF_H
    pos = ch.get("position", [0, 0, 0])
    face = float(ch.get("facing", 90.0))
    out = {}
    for k, (x, y, z) in _local_joints(ch.get("pose", "stand")).items():
        p = rot_z([x * s, y * s, z * s], face - 90.0)
        out[k] = [p[0] + pos[0], p[1] + pos[1], p[2] + (pos[2] if len(pos) > 2 else 0.0)]
    c, n = out["chest"], out["neck"]
    out["upper"] = v_add(c, v_mul(v_sub(n, c), 0.42))
    out["throat"] = v_add(c, v_mul(v_sub(n, c), 0.75))
    return out


def character_parts(ch):
    h = float(ch.get("height", REF_H))
    s = h / REF_H
    j = character_joints(ch)
    parts = [{"type": "capsule", "a": j[a], "b": j[b], "r": r * s}
             for a, b, r in _BONES]
    parts.append({"type": "sphere", "c": j["head"], "r": 0.108 * s})
    # face markers (two eyes + nose) so facing reads from any angle
    fwd = v_norm(v_sub(j["eyes"], j["head"]))
    lat = v_norm(v_sub(j["sh_r"], j["sh_l"]))
    upv = v_norm(v_cross(lat, fwd))
    for side in (-1.0, 1.0):
        dirn = v_norm(v_add(v_add(fwd, v_mul(lat, 0.36 * side)), v_mul(upv, 0.12)))
        parts.append({"type": "sphere", "c": v_add(j["head"], v_mul(dirn, 0.1 * s)),
                      "r": 0.017 * s, "accent": "eye"})
    nose_dir = v_norm(v_sub(fwd, v_mul(upv, 0.22)))
    parts.append({"type": "sphere", "c": v_add(j["head"], v_mul(nose_dir, 0.106 * s)),
                  "r": 0.024 * s, "accent": "nose"})
    return parts


def eye_point(ch):
    return character_joints(ch)["eyes"]


def body_center(ch):
    j = character_joints(ch)
    top = j["head"][2] + 0.11 * float(ch.get("height", REF_H)) / REF_H
    base = min(j["ankle_l"][2], j["ankle_r"][2]) - 0.08
    return [j["pelvis"][0], j["pelvis"][1], (top + base) / 2.0], top - base


# ---------------------------------------------------------------------------
# Set pieces (compound greybox kinds)
# ---------------------------------------------------------------------------

def object_parts(o):
    """Primitive list for one world object. Positions are the object's
    footprint centre on the floor; size is [x, y, z] in metres."""
    k = o.get("kind", "box")
    sx, sy, sz = (list(o.get("size", [1, 1, 1])) + [1, 1, 1])[:3]
    px, py = o.get("position", [0, 0, 0])[:2]
    pz = o.get("position", [0, 0, 0])[2] if len(o.get("position", [])) > 2 else 0.0
    rz = float(o.get("rotation", 0.0))
    parts = []

    def box(cx, cy, cz, w, d, hh):
        parts.append({"type": "box", "c": [cx, cy, cz], "s": [w, d, hh]})

    def cyl(cx, cy, cz, r, hh):
        parts.append({"type": "cylinder", "c": [cx, cy, cz], "r": r, "h": hh})

    def sph(cx, cy, cz, r):
        parts.append({"type": "sphere", "c": [cx, cy, cz], "r": r})

    if k == "box" or k == "building" or k == "crate":
        box(0, 0, sz / 2, sx, sy, sz)
    elif k == "wall":
        box(0, 0, sz / 2, sx, max(sy, 0.12), sz)
    elif k == "cylinder" or k == "pillar" or k == "tank":
        cyl(0, 0, sz / 2, min(sx, sy) / 2, sz)
    elif k == "sphere" or k == "boulder":
        sph(0, 0, min(sx, sy, sz) / 2, min(sx, sy, sz) / 2)
    elif k == "table":
        t = 0.05
        box(0, 0, sz - t / 2, sx, sy, t)
        for ix in (-1, 1):
            for iy in (-1, 1):
                box(ix * (sx / 2 - 0.05), iy * (sy / 2 - 0.05), (sz - t) / 2,
                    0.05, 0.05, sz - t)
    elif k == "chair":
        seat = 0.46
        box(0, 0, seat, sx, sy, 0.05)
        box(0, -sy / 2 + 0.03, seat + (sz - seat) / 2, sx, 0.05, sz - seat)
        for ix in (-1, 1):
            for iy in (-1, 1):
                box(ix * (sx / 2 - 0.03), iy * (sy / 2 - 0.03), seat / 2,
                    0.04, 0.04, seat)
    elif k == "sofa":
        box(0, 0.05, 0.22, sx, sy - 0.1, 0.44)
        box(0, -sy / 2 + 0.1, sz / 2, sx, 0.2, sz)
        for ix in (-1, 1):
            box(ix * (sx / 2 - 0.1), 0.05, 0.32, 0.2, sy - 0.1, 0.64)
    elif k == "bed":
        box(0, 0, 0.25, sx, sy, 0.5)
        box(0, -sy / 2 + 0.05, sz / 2, sx, 0.1, sz)
        box(0, -sy / 2 + 0.35, 0.56, sx * 0.8, 0.4, 0.12)
    elif k == "door":
        box(-sx / 2 + 0.04, 0, sz / 2, 0.08, max(sy, 0.12), sz)
        box(sx / 2 - 0.04, 0, sz / 2, 0.08, max(sy, 0.12), sz)
        box(0, 0, sz - 0.04, sx, max(sy, 0.12), 0.08)
    elif k == "window":
        sill = float(o.get("sill", 0.9))
        box(0, 0, sill + sz / 2, sx, 0.06, sz)
        box(0, 0, sill + sz / 2, 0.04, 0.08, sz)
    elif k == "tree":
        cyl(0, 0, sz * 0.3, 0.12 * max(sx, sy) / 2, sz * 0.6)
        sph(0, 0, sz * 0.68, max(sx, sy) / 2)
    elif k == "lamp":
        cyl(0, 0, sz / 2, 0.03, sz)
        sph(0, 0, sz, 0.15)
    elif k == "car":
        box(0, 0, 0.55, sx, sy, 0.6)
        box(0, -sy * 0.05, 1.05, sx * 0.9, sy * 0.5, 0.45)
        for ix in (-1, 1):
            for iy in (-1, 1):
                parts.append({"type": "cylinder", "c": [ix * sx / 2, iy * sy * 0.32, 0.33],
                              "r": 0.33, "h": 0.22, "axis": "x"})
    elif k == "stairs":
        n = max(3, int(sz / 0.18))
        for i in range(n):
            hh = (i + 1) * sz / n
            box(0, -sy / 2 + (i + 0.5) * sy / n, hh / 2, sx, sy / n, hh)
    elif k == "plane" or k == "rug":
        box(0, 0, 0.01, sx, sy, 0.02)
    else:
        box(0, 0, sz / 2, sx, sy, sz)

    out = []
    for p in parts:
        c = rot_z(p["c"], rz)
        q = dict(p)
        q["c"] = [c[0] + px, c[1] + py, c[2] + pz]
        q["rz"] = rz
        out.append(q)
    return out


def object_center(o):
    sx, sy, sz = (list(o.get("size", [1, 1, 1])) + [1, 1, 1])[:3]
    p = o.get("position", [0, 0, 0])
    pz = p[2] if len(p) > 2 else 0.0
    return [p[0], p[1], pz + sz / 2.0], max(sx, sy, sz)


# ---------------------------------------------------------------------------
# Camera solver
# ---------------------------------------------------------------------------

def _find(items, ident):
    for it in items or []:
        if it.get("id") == ident or it.get("name") == ident:
            return it
    return None


def _aspect(packet):
    a = packet.get("project", {}).get("aspect", "16:9")
    return ASPECTS.get(a, 16 / 9) if isinstance(a, str) else float(a)


def frame_height(size, ch):
    """Visible frame height at the subject for a shot size, and the default
    eye-line position (sy) that goes with it."""
    spec = SIZES.get(size, SIZES["MS"])
    h = float(ch.get("height", REF_H)) if ch else REF_H
    sy = spec["sy"]
    if spec["mode"] == "cut":
        return (EYE_FRAC - spec["cut"]) * h / (1.0 - sy), sy
    if spec["mode"] == "fixed":
        return spec["frac"] * h, sy
    if spec["mode"] == "wide":
        return spec["mult"] * h, sy
    return 1.0, sy


def ease(t):
    """The one in-between curve for every move, camera and cast alike."""
    t = clamp(float(t), 0.0, 1.0)
    return 2 * t * t if t < 0.5 else 1 - ((-2 * t + 2) ** 2) / 2


def _pad3(v, d):
    v = [float(x) for x in (v if isinstance(v, (list, tuple)) else d)][:3]
    while len(v) < 3:
        v.append(0.0)
    return v


def blocking_for(shot, cid):
    for b in (shot or {}).get("blocking") or []:
        if isinstance(b, dict) and b.get("char") == cid:
            return b
    return None


def character_at(ch, shot, t):
    """A character as it stands at time t (0..1) of a shot: walks from its mark
    (or "from") to "to", turning to "facing", on the same ease as the camera."""
    b = blocking_for(shot, ch.get("id"))
    if not b:
        return ch
    p0 = _pad3(b.get("from") or ch.get("position"), [0, 0, 0])
    p1 = _pad3(b.get("to") or p0, p0)
    f0 = float(b.get("from_facing", ch.get("facing", 90.0)))
    f1 = float(b.get("facing", f0))
    d = f1 - f0
    while d > 180:
        d -= 360
    while d < -180:
        d += 360
    e = ease(t)
    out = dict(ch)
    out["position"] = [p0[i] + (p1[i] - p0[i]) * e for i in range(3)]
    out["facing"] = f0 + d * e
    return out


def packet_at(packet, shot, t):
    """The packet with every character moved to where it is at time t of the shot."""
    if not (shot and shot.get("blocking")):
        return packet
    w = dict(packet.get("world", {}))
    w["characters"] = [character_at(c, shot, t) for c in w.get("characters", [])]
    p = dict(packet)
    p["world"] = w
    return p


def angles_from_quaternion(q):
    """yaw, pitch, roll of a camera quaternion [w, x, y, z] (inverse of camera_quaternion)."""
    w, x, y, z = (float(c) for c in q)
    n = math.sqrt(w * w + x * x + y * y + z * z) or 1.0
    w, x, y, z = w / n, x / n, y / n, z / n
    right = [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)]
    back = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)]
    fwd = v_mul(back, -1.0)
    yaw = deg(math.atan2(fwd[1], fwd[0]))
    pitch = deg(math.asin(clamp(fwd[2], -1.0, 1.0)))
    r0 = [math.sin(rad(yaw)), -math.cos(rad(yaw)), 0.0]
    u0 = v_cross(r0, fwd)
    roll = deg(math.atan2(v_dot(right, u0), v_dot(right, r0)))
    return yaw, pitch, roll


def _override(shot):
    o = shot.get("camera_override")
    if not isinstance(o, dict):
        return None
    try:
        pos = [float(c) for c in o["position"]][:3]
        q = [float(c) for c in o["quaternion"]][:4]
        lens = float(o.get("lens", shot.get("lens", 35)))
    except (KeyError, TypeError, ValueError):
        return None
    if len(pos) != 3 or len(q) != 4:
        return None
    yaw, pitch, roll = angles_from_quaternion(q)
    return {"position": pos, "yaw": yaw, "pitch": pitch, "roll": roll, "lens": lens}


def _target_frame(shot, packet):
    """What the shot looks at: (target point, frame height, default eye height on screen, facing reference)."""
    world = packet.get("world", {})
    chars = world.get("characters", [])
    objs = world.get("objects", [])
    aspect = _aspect(packet)
    kind = shot.get("framing", "single")
    size = shot.get("size", "MS")
    subj = _find(chars, shot.get("subject")) or (chars[0] if chars else None)
    other = _find(chars, shot.get("subject2"))
    spec = SIZES.get(size, SIZES["MS"])
    # --- target point, frame height, facing reference -------------------
    if kind == "insert" or spec["mode"] == "object":
        obj = _find(objs, shot.get("subject")) or _find(objs, shot.get("object"))
        if obj:
            target, dim = object_center(obj)
            facing = float(obj.get("rotation", 0.0)) + 90.0
        elif subj:
            target, dim = eye_point(subj), 0.25
            facing = float(subj.get("facing", 90))
        else:
            target, dim, facing = [0, 0, 0.5], 0.5, 90.0
        H = dim * 1.6
        sy_default = 0.5
    elif subj is None:
        target, H, sy_default, facing = [0, 0, 1.0], 3.0, 0.5, 90.0
    else:
        H, sy_default = frame_height(size, subj)
        facing = float(subj.get("facing", 90.0))
        if spec["mode"] == "wide":
            target, _ = body_center(subj)
        else:
            target = eye_point(subj)

    if kind == "two_shot" and subj and other:
        ea, eb = eye_point(subj), eye_point(other)
        target = v_mul(v_add(ea, eb), 0.5)
        if spec["mode"] == "wide":
            ca, _ = body_center(subj)
            cb, _ = body_center(other)
            target = v_mul(v_add(ca, cb), 0.5)
        sep = math.hypot(ea[0] - eb[0], ea[1] - eb[1])
        H = max(H, (sep + 1.6) / aspect)
        line = math.degrees(math.atan2(eb[1] - ea[1], eb[0] - ea[0]))
        side = 1.0 if float(shot.get("side", 1)) >= 0 else -1.0
        facing = line + 90.0 * side

    return target, H, sy_default, facing


def solve_shot(shot, packet):
    """Return the solved camera for a shot: start and end poses (and a track for walking subjects)."""
    full = packet
    packet = packet_at(packet, shot, 0.0)
    world = packet.get("world", {})
    chars = world.get("characters", [])
    aspect = _aspect(packet)
    kind = shot.get("framing", "single")
    lens = float(shot.get("lens", 35))
    roll = float(shot.get("dutch", 0.0))
    az = float(shot.get("azimuth", 0.0))
    subj = _find(chars, shot.get("subject")) or (chars[0] if chars else None)
    other = _find(chars, shot.get("subject2"))
    target, H, sy_default, facing = _target_frame(shot, packet)

    screen = list(shot.get("screen") or [])
    if len(screen) != 2:
        sx = 0.5
        if kind in ("ots",):
            sx = 0.62 if float(shot.get("side", 1)) >= 0 else 0.38
        screen = [sx, sy_default]

    elev = shot.get("elevation", "eye")
    elev_deg = float(shot["elevation_deg"]) if "elevation_deg" in shot else ELEVATIONS.get(elev, 0.0)
    level = shot.get("level")

    cam = {"lens": lens, "roll": roll, "yaw": 0.0, "pitch": 0.0}

    if kind == "ots" and subj and other:
        # camera behind the foreground character's shoulder looking at subject
        fg_eye = eye_point(other)
        to_subj = v_norm(v_sub([target[0], target[1], fg_eye[2]], fg_eye))
        side = 1.0 if float(shot.get("side", 1)) >= 0 else -1.0
        lateral = v_cross(to_subj, [0, 0, 1])  # points to the right of the gaze
        h_fg = float(other.get("height", REF_H)) / REF_H
        pos = v_add(fg_eye, v_mul(to_subj, -0.65 * h_fg))
        pos = v_add(pos, v_mul(lateral, 0.32 * side * h_fg))
        pos[2] += 0.04
        cam["position"] = pos
        dist = v_len(v_sub(target, pos))
        if not shot.get("lens_locked"):
            cam["lens"] = clamp(lens_for_vtan(H / (2.0 * dist), aspect), 12.0, 300.0)
    elif kind == "pov" and other:
        cam["position"] = eye_point(other)
        dist = v_len(v_sub(target, cam["position"]))
        screen = list(shot.get("screen") or [0.5, 0.45])
    else:
        th, tv = fov_tangents(lens, aspect)
        dist = (H / 2.0) / tv
        hdir = rot_z([math.cos(rad(facing)), math.sin(rad(facing)), 0.0], az)
        if level in LEVELS:
            frac = LEVELS[level]
            cz = 0.12 if frac is None else frac * float((subj or {}).get("height", REF_H))
            dz = cz - target[2]
            horiz = math.sqrt(max(dist * dist - dz * dz, 0.25 * dist * dist))
            pos = [target[0] + hdir[0] * horiz, target[1] + hdir[1] * horiz, cz]
        else:
            e = rad(elev_deg)
            pos = [target[0] + hdir[0] * dist * math.cos(e),
                   target[1] + hdir[1] * dist * math.cos(e),
                   target[2] + dist * math.sin(e)]
        pos[2] = max(pos[2], 0.06)
        cam["position"] = pos

    ov = _override(shot)
    if ov:  # set by hand in Blender: keep the camera, measure where the subject landed
        cam = ov
        pr = project(target, cam, aspect)
        screen = [round(pr[0], 5), round(pr[1], 5)] if pr else [0.5, 0.5]
        dist = v_len(v_sub(target, cam["position"]))
    else:
        aim(cam, target, screen, aspect)
    start = _finish(cam, aspect)
    start.update({"target": target, "screen": screen, "frame_height": H,
                  "distance": dist})
    mv = shot.get("move") or {}
    mtype = mv.get("type", "static") if isinstance(mv, dict) else str(mv)
    out = {"start": start, "end": None, "aspect": aspect}
    if mtype in TRACKS:
        out["track"] = {"type": mtype, "target0": target,
                        "target1": _target_frame(shot, packet_at(full, shot, 1.0))[0]}
        out["end"] = camera_at(out, 1.0, shot, full)
    else:
        out["end"] = _solve_move(shot, cam, target, screen, aspect, dist, H)
    return out


def camera_at(solved, t, shot=None, packet=None):
    """Camera pose at time t (0..1) of a shot. Tracking moves re-aim at the
    walking subject every frame; other moves blend start to end on ease(t)."""
    a, b = solved["start"], solved.get("end")
    tr = solved.get("track")
    if tr and shot is not None and packet is not None and t > 0:
        target = _target_frame(shot, packet_at(packet, shot, t))[0]
        cam = {"position": list(a["position"]), "yaw": a["yaw"], "pitch": a["pitch"],
               "roll": a["roll"], "lens": a["lens"]}
        if tr["type"] == "follow":
            cam["position"] = v_add(cam["position"], v_sub(target, tr["target0"]))
        aim(cam, target, a["screen"], solved["aspect"])
        return _finish(cam, solved["aspect"])
    if b is None or t <= 0:
        return a
    e = ease(t)
    dy = b["yaw"] - a["yaw"]
    while dy > 180:
        dy -= 360
    while dy < -180:
        dy += 360
    pos = [x + (y - x) * e for x, y in zip(a["position"], b["position"])]
    yaw = a["yaw"] + dy * e
    pitch = a["pitch"] + (b["pitch"] - a["pitch"]) * e
    roll = a["roll"] + (b["roll"] - a["roll"]) * e
    lens = a["lens"] + (b["lens"] - a["lens"]) * e
    return _finish({"position": pos, "yaw": yaw, "pitch": pitch, "roll": roll, "lens": lens},
                   solved["aspect"])


def _finish(cam, aspect):
    q = camera_quaternion(cam["yaw"], cam["pitch"], cam["roll"])
    th, tv = fov_tangents(cam["lens"], aspect)
    return {"position": [round(c, 5) for c in cam["position"]],
            "yaw": round(cam["yaw"], 4), "pitch": round(cam["pitch"], 4),
            "roll": round(cam["roll"], 4), "lens": round(cam["lens"], 3),
            "quaternion": [round(c, 6) for c in q],
            "hfov": round(deg(2 * math.atan(th)), 3),
            "vfov": round(deg(2 * math.atan(tv)), 3)}


def _solve_move(shot, cam0, target, screen, aspect, dist, H):
    mv = shot.get("move") or {}
    t = mv.get("type", "static") if isinstance(mv, dict) else str(mv)
    amt = float(mv.get("amount", 0.3)) if isinstance(mv, dict) else 0.3
    if t in ("static", "handheld", ""):
        return None
    cam = dict(cam0)
    cam["position"] = list(cam0["position"])
    fwd, right, up = camera_basis(cam["yaw"], cam["pitch"], cam["roll"])
    to_cam = v_sub(cam["position"], target)
    if t in ("push_in", "pull_out", "dolly_zoom"):
        k = (1.0 - amt) if t == "push_in" else (1.0 + amt)
        if t == "dolly_zoom":
            k = 1.0 + amt
            cam["lens"] = cam0["lens"] * k
        cam["position"] = v_add(target, v_mul(to_cam, k))
        aim(cam, target, screen, aspect)
    elif t in ("truck_left", "truck_right"):
        sgn = -1.0 if t == "truck_left" else 1.0
        cam["position"] = v_add(cam["position"], v_mul(right, sgn * amt * dist))
        aim(cam, target, screen, aspect)
    elif t in ("pan_left", "pan_right"):
        cam["yaw"] += (60.0 * amt) * (1 if t == "pan_left" else -1)
    elif t in ("tilt_up", "tilt_down"):
        cam["pitch"] = clamp(cam["pitch"] + (30.0 * amt) * (1 if t == "tilt_up" else -1), -89, 89)
    elif t in ("crane_up", "crane_down"):
        cam["position"][2] = max(0.06, cam["position"][2] + (2.0 * amt) * (1 if t == "crane_up" else -1))
        aim(cam, target, screen, aspect)
    elif t in ("orbit_left", "orbit_right"):
        cam["position"] = rot_z(cam["position"], (90.0 * amt) * (1 if t == "orbit_left" else -1),
                                origin=(target[0], target[1]))
        aim(cam, target, screen, aspect)
    else:
        return None
    return _finish(cam, aspect)


def solve_packet(packet):
    """Solve every shot; writes shot['camera'] in place and returns packet."""
    for s in packet.get("shots", []):
        s["camera"] = solve_shot(s, packet)
    return packet


def shot_frames(packet):
    """[(shot, first_frame, last_frame)] laid end to end from frame 1."""
    fps = int(packet.get("project", {}).get("fps", 24))
    out, f = [], 1
    for s in packet.get("shots", []):
        n = max(1, int(round(float(s.get("duration", 4)) * fps)))
        if packet.get("project", {}).get("frames_4n1"):
            n = 4 * max(1, round((n - 1) / 4)) + 1
        out.append((s, f, f + n - 1))
        f += n
    return out


# ---------------------------------------------------------------------------
# Light
# ---------------------------------------------------------------------------

MOODS = {  # key:fill ratio, key softness (area size m), rim strength
    "high_key":   {"ratio": 1.6, "size": 3.0, "rim": 0.3},
    "natural":    {"ratio": 3.0, "size": 1.5, "rim": 0.4},
    "low_key":    {"ratio": 8.0, "size": 0.8, "rim": 0.8},
    "noir":       {"ratio": 16.0, "size": 0.3, "rim": 1.0},
    "silhouette": {"ratio": 30.0, "size": 2.0, "rim": 3.0},
}

TIME_OF_DAY = {  # sky colour, sky strength, sun temp K, sun elevation deg, sun strength
    "dawn":      ("#7f8fb3", 0.35, 3800, 6, 1.5),
    "morning":   ("#9fc0e8", 0.9, 5200, 25, 3.5),
    "noon":      ("#a8c8f0", 1.0, 5800, 70, 4.5),
    "afternoon": ("#9cbde6", 0.9, 5400, 40, 4.0),
    "golden":    ("#e8b27a", 0.6, 3300, 8, 3.0),
    "dusk":      ("#4a4f7a", 0.25, 3000, 2, 0.8),
    "night":     ("#0d1424", 0.05, 4100, 35, 0.15),
    "interior":  ("#2a2826", 0.15, 3200, 45, 0.0),
    "overcast":  ("#b9bec4", 1.2, 6800, 50, 0.6),
}


def kelvin_rgb(k):
    """Approximate blackbody colour (Tanner Helland), 0..1."""
    t = clamp(k, 1000, 40000) / 100.0
    if t <= 66:
        r = 255.0
        g = 99.4708025861 * math.log(t) - 161.1195681661
        b = 0.0 if t <= 19 else 138.5177312231 * math.log(t - 10) - 305.0447927307
    else:
        r = 329.698727446 * ((t - 60) ** -0.1332047592)
        g = 288.1221695283 * ((t - 60) ** -0.0755148492)
        b = 255.0
    return [clamp(r, 0, 255) / 255.0, clamp(g, 0, 255) / 255.0, clamp(b, 0, 255) / 255.0]


def hex_rgb(h):
    h = (h or "#808080").lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    try:
        return [int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4)]
    except ValueError:
        return [0.5, 0.5, 0.5]


def srgb_to_linear(c):
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]


def light_rig(packet, subject_pos=None):
    """Key/fill/rim in world space. Key azimuth is measured from the
    subject's facing, like a gaffer would call it (45 = Rembrandt side)."""
    world = packet.get("world", {})
    L = packet.get("light", {}) or {}
    mood = MOODS.get(L.get("mood", "natural"), MOODS["natural"])
    chars = world.get("characters", [])
    hero = _find(chars, L.get("subject")) or (chars[0] if chars else None)
    center = subject_pos or (eye_point(hero) if hero else [0, 0, 1.5])
    facing = float(hero.get("facing", 90.0)) if hero else 90.0
    key_az = float(L.get("key_azimuth", 45.0))
    key_el = float(L.get("key_elevation", 35.0))
    temp = float(L.get("key_temp", 4300))
    energy = float(L.get("key_power", 300.0))
    dist = 4.0

    def place(az, el, d):
        hd = rot_z([math.cos(rad(facing)), math.sin(rad(facing)), 0], az)
        return [center[0] + hd[0] * d * math.cos(rad(el)),
                center[1] + hd[1] * d * math.cos(rad(el)),
                center[2] + d * math.sin(rad(el))]

    rig = [{"name": "Key", "position": place(key_az, key_el, dist), "target": center,
            "power": energy, "size": mood["size"], "color": kelvin_rgb(temp)}]
    if mood["ratio"] < 25:
        rig.append({"name": "Fill", "position": place(-key_az * 0.8 - 10, 15, dist * 1.2),
                    "target": center, "power": energy / mood["ratio"], "size": 3.0,
                    "color": kelvin_rgb(float(L.get("fill_temp", 5600)))})
    if L.get("rim", True):
        rig.append({"name": "Rim", "position": place(165, 40, dist), "target": center,
                    "power": energy * mood["rim"], "size": 0.6,
                    "color": kelvin_rgb(float(L.get("rim_temp", 6500)))})
    return rig


# ---------------------------------------------------------------------------
# Prompt compiler (same wording as the web app's)
# ---------------------------------------------------------------------------

SIZE_WORDS = {"EWS": "extreme wide shot", "WS": "wide shot", "FS": "full shot",
              "MWS": "medium wide shot", "COWBOY": "cowboy shot", "MS": "medium shot",
              "MCU": "medium close-up", "CU": "close-up", "ECU": "extreme close-up",
              "INSERT": "insert shot"}


# ---------------------------------------------------------------------------
# Blender side
# ---------------------------------------------------------------------------

if HAVE_BPY:

    COLL = "Dable"

    def _mat(name, rgb, rough=0.6, emit=None):
        m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        bsdf = nt.nodes.get("Principled BSDF")
        if bsdf is None:
            nt.nodes.clear()
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
            out = nt.nodes.new("ShaderNodeOutputMaterial")
            nt.links.new(bsdf.outputs[0], out.inputs[0])
        lin = srgb_to_linear(rgb)
        bsdf.inputs["Base Color"].default_value = (lin[0], lin[1], lin[2], 1)
        bsdf.inputs["Roughness"].default_value = rough
        if emit is not None:
            for key in ("Emission Color", "Emission"):
                if key in bsdf.inputs:
                    bsdf.inputs[key].default_value = (lin[0], lin[1], lin[2], 1)
                    break
            bsdf.inputs["Emission Strength"].default_value = emit
        m.diffuse_color = (lin[0], lin[1], lin[2], 1)
        return m

    def _link(obj, coll):
        coll.objects.link(obj)

    def _mesh_obj(name, mesh, coll, mat, color=None):
        ob = bpy.data.objects.new(name, mesh)
        if not mesh.materials:
            mesh.materials.append(None)
        ob.material_slots[0].link = "OBJECT"
        ob.material_slots[0].material = mat
        if color is not None:
            ob.color = (color[0], color[1], color[2], 1.0)
        _link(ob, coll)
        return ob

    def _prim_mesh(kind, **kw):
        import bmesh
        bm = bmesh.new()
        if kind == "cube":
            bmesh.ops.create_cube(bm, size=1.0)
        elif kind == "cyl":
            bmesh.ops.create_cone(bm, cap_ends=True, segments=kw.get("seg", 24),
                                  radius1=1.0, radius2=1.0, depth=1.0)
        elif kind == "sphere":
            bmesh.ops.create_uvsphere(bm, u_segments=kw.get("seg", 24),
                                      v_segments=kw.get("ring", 14), radius=1.0)
        me = bpy.data.meshes.new(kind)
        bm.to_mesh(me)
        bm.free()
        for p in me.polygons:
            p.use_smooth = kind != "cube"
        return me

    _MESH_CACHE = {}

    def _shared(kind):
        me = _MESH_CACHE.get(kind)
        try:  # a cached mesh dies when another file is opened in the same session
            alive = me is not None and bpy.data.meshes.get(me.name) == me
        except ReferenceError:
            alive = False
        if not alive:
            me = _prim_mesh(kind)
            _MESH_CACHE[kind] = me
        return me

    def _place(ob, center, scale, rot=(0, 0, 0)):
        ob.location = center
        ob.scale = scale
        ob.rotation_euler = rot

    def _capsule(name, a, b, r, coll, mat, color):
        a, b = Vector(a), Vector(b)
        d = b - a
        ln = max(d.length, 1e-4)
        ob = _mesh_obj(name, _shared("cyl"), coll, mat, color)
        ob.location = (a + b) / 2
        ob.scale = (r, r, ln)
        ob.rotation_mode = "QUATERNION"
        ob.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(d.normalized())
        out = [ob]
        for i, p in enumerate((a, b)):
            s = _mesh_obj(f"{name}.j{i}", _shared("sphere"), coll, mat, color)
            _place(s, p, (r, r, r))
            out.append(s)
        return out

    def _build_parts(name, parts, coll, mat, color, accents=None):
        made = []
        accents = accents or {}
        for i, p in enumerate(parts):
            nm = f"{name}.{i:02d}"
            t = p["type"]
            m = accents.get(p.get("accent"), mat)
            if t == "box":
                ob = _mesh_obj(nm, _shared("cube"), coll, m, color)
                _place(ob, p["c"], p["s"], (0, 0, rad(p.get("rz", 0))))
                made.append(ob)
            elif t == "cylinder":
                ob = _mesh_obj(nm, _shared("cyl"), coll, m, color)
                if p.get("axis") == "x":
                    _place(ob, p["c"], (p["r"], p["r"], p["h"]),
                           (0, math.pi / 2, rad(p.get("rz", 0))))
                else:
                    _place(ob, p["c"], (p["r"], p["r"], p["h"]), (0, 0, rad(p.get("rz", 0))))
                made.append(ob)
            elif t == "sphere":
                ob = _mesh_obj(nm, _shared("sphere"), coll, m, color)
                _place(ob, p["c"], (p["r"],) * 3)
                made.append(ob)
            elif t == "capsule":
                made.extend(_capsule(nm, p["a"], p["b"], p["r"], coll, m, color))
        return made

    # ---------------- real assets over the greybox ----------------------
    # An object may name a model: {"asset": {"file": "chair.glb"}} or
    # {"asset": {"polyhaven": "WoodenChair_01", "res": "1k"}}. The model is
    # scaled to the greybox's size (fit "contain" keeps it inside the box,
    # "height" matches height only), set on the floor at the object's position
    # and turned by rotation + asset.yaw. Blocking and cameras stay valid
    # because the model takes the greybox's place, not the other way round.
    # Any failure falls back to the greybox and says why.
    def _import_file(path):
        ext = os.path.splitext(path)[1].lower()
        before = set(bpy.data.objects)
        if ext in (".glb", ".gltf"):
            bpy.ops.import_scene.gltf(filepath=path)
        elif ext == ".fbx":
            bpy.ops.import_scene.fbx(filepath=path)
        elif ext == ".obj":
            bpy.ops.wm.obj_import(filepath=path)
        elif ext == ".ply":
            bpy.ops.wm.ply_import(filepath=path)
        elif ext == ".stl":
            bpy.ops.wm.stl_import(filepath=path)
        elif ext in (".usd", ".usda", ".usdc", ".usdz"):
            bpy.ops.wm.usd_import(filepath=path)
        else:
            raise ValueError(f"unsupported model type {ext}")
        return [ob for ob in bpy.data.objects if ob not in before]

    def _polyhaven_file(asset_id, res="1k"):
        """Download a Poly Haven (CC0) model's glTF and its textures into a cache."""
        import urllib.request
        cache = os.path.join(bpy.app.tempdir or "/tmp", "dable_polyhaven", asset_id, res)
        ua = {"User-Agent": "dable-bridge"}
        def get(url):
            with urllib.request.urlopen(urllib.request.Request(url, headers=ua), timeout=60) as r:
                return r.read()
        files = json.loads(get(f"https://api.polyhaven.com/files/{asset_id}"))
        entry = files["gltf"][res]["gltf"]
        main = os.path.join(cache, os.path.basename(entry["url"]))
        if not os.path.exists(main):
            os.makedirs(cache, exist_ok=True)
            for rel, inc in (entry.get("include") or {}).items():
                dst = os.path.join(cache, rel)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                open(dst, "wb").write(get(inc["url"]))
            open(main, "wb").write(get(entry["url"]))
        return main

    def _place_asset(o, coll, base_dir=""):
        a = o["asset"] if isinstance(o["asset"], dict) else {"file": o["asset"]}
        label = o.get("name", o.get("id"))
        try:
            if a.get("polyhaven"):
                path = _polyhaven_file(a["polyhaven"], a.get("res", "1k"))
            else:
                path = a.get("file", "")
                if path and not os.path.isabs(path):
                    path = os.path.join(base_dir, path)
                if not os.path.exists(path):
                    raise FileNotFoundError(path)
            new = _import_file(path)
        except Exception as e:  # noqa: BLE001 - any failure means greybox
            print(f"[dable] {label}: asset not used ({e}); keeping the greybox")
            return False
        meshes = [ob for ob in new if ob.type == "MESH"]
        if not meshes:
            for ob in new:
                bpy.data.objects.remove(ob, do_unlink=True)
            print(f"[dable] {label}: model had no meshes; keeping the greybox")
            return False
        for ob in new:
            for c in list(ob.users_collection):
                c.objects.unlink(ob)
            coll.objects.link(ob)
        inner = bpy.data.objects.new(f"ASSET_{label}", None)
        coll.objects.link(inner)
        for ob in new:
            if ob.parent is None:
                ob.parent = inner
        bpy.context.view_layer.update()
        from mathutils import Vector
        pts = [ob.matrix_world @ Vector(c) for ob in meshes for c in ob.bound_box]
        lo = [min(p[i] for p in pts) for i in range(3)]
        hi = [max(p[i] for p in pts) for i in range(3)]
        dims = [max(hi[i] - lo[i], 1e-6) for i in range(3)]
        want = (list(o.get("size", [1, 1, 1])) + [1, 1, 1])[:3]
        fit = a.get("fit", "contain")
        if fit == "height":
            k = want[2] / dims[2]
        elif fit == "none":
            k = float(a.get("scale", 1.0))
        else:
            k = min(want[i] / dims[i] for i in range(3))
        inner.scale = (k, k, k)
        inner.location = (-(lo[0] + hi[0]) / 2 * k, -(lo[1] + hi[1]) / 2 * k, -lo[2] * k)
        pos = (list(o.get("position", [0, 0, 0])) + [0, 0, 0])[:3]
        root = bpy.data.objects.new(f"SET_{label}", None)
        root.empty_display_size = 0.3
        coll.objects.link(root)
        root.location = pos
        root.rotation_euler = (0, 0, rad(float(o.get("rotation", 0)) + float(a.get("yaw", 0))))
        inner.parent = root
        root["dable_id"] = o.get("id")
        root["dable_asset"] = os.path.basename(path)
        root["dable_scale"] = k
        for ob in meshes:
            ob.color = (0.45, 0.45, 0.45, 1.0)
        print(f"[dable] {label}: placed {os.path.basename(path)} at scale {k:.4f}")
        return True

    def _parent(objs, name, coll):
        root = bpy.data.objects.new(name, None)
        root.empty_display_size = 0.3
        _link(root, coll)
        for o in objs:
            o.parent = root
        return root

    def _fresh_collection(scene):
        old = bpy.data.collections.get(COLL)
        if old:
            for ob in list(old.all_objects):
                bpy.data.objects.remove(ob, do_unlink=True)
            for ch in list(old.children):
                bpy.data.collections.remove(ch)
            bpy.data.collections.remove(old)
        coll = bpy.data.collections.new(COLL)
        scene.collection.children.link(coll)
        subs = {}
        for n in ("Set", "Cast", "Cameras", "Lights"):
            c = bpy.data.collections.new(f"{COLL} {n}")
            coll.children.link(c)
            subs[n] = c
        return coll, subs

    def _world(scene, packet):
        tod = packet.get("world", {}).get("time_of_day", "afternoon")
        sky, strength, *_ = TIME_OF_DAY.get(tod, TIME_OF_DAY["afternoon"])
        sky = packet.get("world", {}).get("sky_color", sky)
        w = scene.world or bpy.data.worlds.new("Dable World")
        scene.world = w
        w.use_nodes = True
        bg = w.node_tree.nodes.get("Background")
        lin = srgb_to_linear(hex_rgb(sky))
        if bg:
            bg.inputs[0].default_value = (lin[0], lin[1], lin[2], 1)
            bg.inputs[1].default_value = strength
        w.color = lin
        return w

    def _sun(scene, packet, coll):
        tod = packet.get("world", {}).get("time_of_day", "afternoon")
        _, _, temp, elev, power = TIME_OF_DAY.get(tod, TIME_OF_DAY["afternoon"])
        if power <= 0:
            return None
        az = float(packet.get("world", {}).get("sun_azimuth", 210.0))
        ld = bpy.data.lights.new("Sun", "SUN")
        ld.energy = power
        ld.color = kelvin_rgb(temp)
        ld.angle = rad(2.0 if tod not in ("overcast",) else 30.0)
        ob = bpy.data.objects.new("Sun", ld)
        # sun points from (az, elev) toward the origin
        ob.rotation_euler = (rad(90 - elev), 0, rad(az + 90))
        _link(ob, coll)
        return ob

    def _area(spec, coll):
        ld = bpy.data.lights.new(spec["name"], "AREA")
        ld.energy = spec["power"]
        ld.size = spec["size"]
        ld.color = spec["color"]
        ob = bpy.data.objects.new(spec["name"], ld)
        ob.location = spec["position"]
        d = Vector(spec["target"]) - Vector(spec["position"])
        ob.rotation_mode = "QUATERNION"
        ob.rotation_quaternion = d.to_track_quat("-Z", "Y")
        _link(ob, coll)
        return ob

    def _camera_obj(shot, solved, coll, packet):
        cd = bpy.data.cameras.new(f"CAM_{shot['id']}")
        cd.sensor_fit = "HORIZONTAL"
        cd.sensor_width = SENSOR_W
        cd.lens = solved["start"]["lens"]
        cd.clip_start = 0.05
        cd.clip_end = 500
        focus = shot.get("focus") or {}
        if focus.get("dof"):
            cd.dof.use_dof = True
            cd.dof.focus_distance = solved["start"]["distance"]
            cd.dof.aperture_fstop = float(focus.get("fstop", 2.8))
        ob = bpy.data.objects.new(f"CAM_{shot['id']}", cd)
        ob.rotation_mode = "QUATERNION"
        ob.location = solved["start"]["position"]
        ob.rotation_quaternion = Quaternion(solved["start"]["quaternion"])
        _link(ob, coll)
        ob["dable_shot"] = shot["id"]
        return ob

    def _set_pose(ob, pose, prev_q=None):
        q = Quaternion(pose["quaternion"])
        if prev_q is not None and q.dot(prev_q) < 0:  # keep the shortest way round
            q.negate()
        ob.location = pose["position"]
        ob.rotation_quaternion = q
        ob.data.lens = pose["lens"]
        return q

    def _key_camera(ob, solved, f0, f1, shot, packet):
        """Bake moves once per frame from the solver, so every frame Blender
        renders is the frame the browser shows (no Bezier drift)."""
        st, en = solved["start"], solved["end"]
        handheld = (shot.get("move") or {}).get("type") == "handheld"
        if en is None and not handheld:
            return
        frames = list(range(f0, f1 + 1)) if en is not None else [f0]
        q = None
        for f in frames:
            t = 0.0 if f1 == f0 else (f - f0) / float(f1 - f0)
            q = _set_pose(ob, camera_at(solved, t, shot, packet), q)
            ob.keyframe_insert("location", frame=f)
            ob.keyframe_insert("rotation_quaternion", frame=f)
            ob.data.keyframe_insert("lens", frame=f)
        _set_pose(ob, st)
        if handheld:
            act = ob.animation_data.action if ob.animation_data else None
            for fc in _fcurves(act):
                if fc.data_path in ("location", "rotation_quaternion"):
                    mod = fc.modifiers.new("NOISE")
                    mod.scale = 18.0
                    mod.strength = 0.012 if fc.data_path == "location" else 0.006
                    mod.phase = hash((shot["id"], fc.array_index)) % 100

    def _key_cast(roots, packet, frames):
        """Walk people across their blocking: one key per frame inside a shot
        that moves them, their mark everywhere else."""
        chars = {c.get("id"): c for c in packet.get("world", {}).get("characters", [])}
        movers = {b.get("char") for s, _, _ in frames for b in (s.get("blocking") or []) if isinstance(b, dict)}
        for cid in movers:
            root, ch = roots.get(cid), chars.get(cid)
            if root is None or ch is None:
                continue
            mark = _pad3(ch.get("position"), [0, 0, 0])
            f_mark = float(ch.get("facing", 90.0))
            for shot, f0, f1 in frames:
                walk = blocking_for(shot, cid) is not None
                for f in (range(f0, f1 + 1) if walk else (f0, f1)):
                    t = 0.0 if f1 == f0 else (f - f0) / float(f1 - f0)
                    now = character_at(ch, shot, t)
                    dth = rad(float(now["facing"]) - f_mark)
                    c, sn = math.cos(dth), math.sin(dth)
                    p = now["position"]
                    # parts were built at the mark: turn about the mark, then carry to the new spot
                    root.location = (p[0] - (c * mark[0] - sn * mark[1]), p[1] - (sn * mark[0] + c * mark[1]), p[2] - mark[2])
                    root.rotation_euler = (0.0, 0.0, dth)
                    root.keyframe_insert("location", frame=f)
                    root.keyframe_insert("rotation_euler", frame=f)
            root.location = (0.0, 0.0, 0.0)
            root.rotation_euler = (0.0, 0.0, 0.0)
            root["dable_animated"] = True

    def _fcurves(action):
        """F-curves of an action across the 4.x and 5.x (layered) APIs."""
        if action is None:
            return []
        curves = list(getattr(action, "fcurves", []) or [])
        if curves:
            return curves
        for layer in getattr(action, "layers", []):
            for strip in layer.strips:
                for bag in getattr(strip, "channelbags", []):
                    curves.extend(bag.fcurves)
        return curves

    def build_scene(packet, clear=True):
        """Build (or rebuild) the Dable collection in the current scene."""
        scene = bpy.context.scene
        if clear and not bpy.data.collections.get(COLL):
            for ob in list(scene.objects):
                bpy.data.objects.remove(ob, do_unlink=True)
        clean = {k: v for k, v in packet.items() if not k.startswith("_") or k == "_dable"}
        clean["shots"] = [{k: v for k, v in s.items() if k != "camera"} for s in packet.get("shots", [])]
        scene["dable_packet"] = json.dumps(clean)  # the plan travels with the .blend, for export
        solve_packet(packet)
        coll, sub = _fresh_collection(scene)
        scene.unit_settings.system = "METRIC"
        proj = packet.get("project", {})
        fps = int(proj.get("fps", 24))
        scene.render.fps = fps
        res = proj.get("resolution") or [1280, 720]
        scene.render.resolution_x, scene.render.resolution_y = int(res[0]), int(res[1])
        scene.render.resolution_percentage = 100
        _world(scene, packet)
        world = packet.get("world", {})

        g = world.get("ground", {})
        gs = g.get("size", [40, 40])
        gmat = _mat("Dable Ground", hex_rgb(g.get("color", "#6b6a66")), 0.9)
        ground = _mesh_obj("Ground", _shared("cube"), sub["Set"], gmat, [0.35, 0.35, 0.35])
        _place(ground, (0, 0, -0.01), (gs[0], gs[1], 0.02))

        for o in world.get("objects", []):
            if o.get("asset") and _place_asset(o, sub["Set"], packet.get("_base_dir", "")):
                continue
            mat = _mat(f"Dable {o.get('name', o.get('id'))}", hex_rgb(o.get("color", "#9a958c")), 0.7)
            parts = _build_parts(o.get("id", "obj"), object_parts(o), sub["Set"], mat, [0.45, 0.45, 0.45])
            root = _parent(parts, f"SET_{o.get('name', o.get('id'))}", sub["Set"])
            root["dable_id"] = o.get("id")

        palette = [[0.95, 0.25, 0.2], [0.2, 0.55, 0.95], [0.95, 0.8, 0.15],
                   [0.25, 0.85, 0.45], [0.8, 0.35, 0.9], [0.95, 0.55, 0.2]]
        cast = {}
        accents = {"nose": _mat("Dable Nose", [0.93, 0.91, 0.86], 0.4),
                   "eye": _mat("Dable Eye", [0.06, 0.06, 0.07], 0.3)}
        for i, ch in enumerate(world.get("characters", [])):
            mat = _mat(f"Dable {ch.get('name', ch.get('id'))}", hex_rgb(ch.get("color", "#c9c2b8")), 0.55)
            parts = _build_parts(ch.get("id", f"c{i}"), character_parts(ch), sub["Cast"], mat,
                                 palette[i % len(palette)], accents)
            root = _parent(parts, f"CAST_{ch.get('name', ch.get('id'))}", sub["Cast"])
            root["dable_id"] = ch.get("id")
            cast[ch.get("id")] = root

        _sun(scene, packet, sub["Lights"])
        for spec in light_rig(packet):
            _area(spec, sub["Lights"])

        scene.timeline_markers.clear()
        cams = {}
        frames = shot_frames(packet)
        for shot, f0, f1 in frames:
            ob = _camera_obj(shot, shot["camera"], sub["Cameras"], packet)
            _key_camera(ob, shot["camera"], f0, f1, shot, packet)
            mk = scene.timeline_markers.new(shot["id"], frame=f0)
            mk.camera = ob
            cams[shot["id"]] = (ob, f0, f1)
        _key_cast(cast, packet, frames)
        if frames:
            scene.frame_start = frames[0][1]
            scene.frame_end = frames[-1][2]
            scene.camera = cams[frames[0][0]["id"]][0]
            scene.frame_set(frames[0][1])
        bpy.context.view_layer.update()
        for ob in scene.objects:  # remember where every set piece and person started
            if "dable_id" in ob and not ob.get("dable_animated"):
                ob["dable_m0"] = [v for row in ob.matrix_world for v in row]
        return cams

    # ---------------- back to Dable --------------------------------------

    def export_packet(scene=None, pos_tol=1e-3, ang_tol=0.05, lens_tol=0.01, log=print):
        """Read the scene back into the plan it was built from. Cameras moved by
        hand become camera_override; moved set pieces and people get new marks.
        Everything that changed is locked as yours."""
        scene = scene or bpy.context.scene
        if "dable_packet" not in scene:
            raise RuntimeError("this scene was not built by Dable (no stored plan)")
        pk = json.loads(scene["dable_packet"])
        origin = pk.setdefault("_dable", {}).setdefault("origin", {})
        solved = solve_packet(json.loads(scene["dable_packet"]))
        cams = {ob["dable_shot"]: ob for ob in scene.objects if "dable_shot" in ob}
        changed = []
        for (shot, f0, _), ref in zip(shot_frames(pk), solved["shots"]):
            ob = cams.get(shot["id"])
            if ob is None:
                continue
            scene.frame_set(f0)
            mw = ob.matrix_world
            loc, q, lens = list(mw.translation), mw.to_quaternion(), float(ob.data.lens)
            st = ref["camera"]["start"]
            dpos = max(abs(a - b) for a, b in zip(loc, st["position"]))
            dang = math.degrees(q.rotation_difference(Quaternion(st["quaternion"])).angle)
            if dpos > pos_tol or dang > ang_tol or abs(lens - st["lens"]) > lens_tol:
                shot["camera_override"] = {"position": [round(v, 5) for v in loc],
                                           "quaternion": [round(v, 6) for v in q], "lens": round(lens, 3)}
                origin[f"shot:{shot['id']}:camera_override"] = "you"
                changed.append(f"{shot['id']} camera ({dpos:.3f} m, {dang:.2f}°, {lens:.1f} mm)")
        scene.frame_set(scene.frame_start)
        bpy.context.view_layer.update()
        world = pk.get("world", {})
        items = {c.get("id"): ("char", c) for c in world.get("characters", [])}
        items.update({o.get("id"): ("obj", o) for o in world.get("objects", [])})  # ids are unique across both
        for ob in scene.objects:
            if "dable_id" not in ob or "dable_m0" not in ob or ob.get("dable_animated"):
                continue
            if ob["dable_id"] not in items:
                continue
            kind, it = items[ob["dable_id"]]
            m0 = Matrix([list(ob["dable_m0"][i * 4:i * 4 + 4]) for i in range(4)])
            delta = ob.matrix_world @ m0.inverted()
            if max(abs(delta[i][j] - (1.0 if i == j else 0.0)) for i in range(4) for j in range(4)) < pos_tol:
                continue
            p = _pad3(it.get("position"), [0, 0, 0])
            newp = delta @ Vector(p)
            dyaw = math.degrees(math.atan2(delta[1][0], delta[0][0]))
            it["position"] = [round(v, 4) for v in newp]
            origin[f"{kind}:{it.get('id')}:position"] = "you"
            key = "facing" if kind == "char" else "rotation"
            if abs(dyaw) > ang_tol:
                it[key] = round(float(it.get(key, 90.0 if kind == "char" else 0.0)) + dyaw, 3)
                origin[f"{kind}:{it.get('id')}:{key}"] = "you"
            changed.append(f"{it.get('name', it.get('id'))} moved to {it['position']}" + (f", turned {dyaw:+.1f}°" if abs(dyaw) > ang_tol else ""))
        for c in changed:
            log("[dable] " + c)
        if not changed:
            log("[dable] nothing changed since the scene was built")
        return pk

    # ---------------- control passes ------------------------------------

    def _override_material(name, builder):
        m = bpy.data.materials.get(name)
        if m:
            bpy.data.materials.remove(m)
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        em = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(em.outputs[0], out.inputs[0])
        builder(nt, em)
        return m

    def _depth_mat(near, far):
        def b(nt, em):
            cam = nt.nodes.new("ShaderNodeCameraData")
            mr = nt.nodes.new("ShaderNodeMapRange")
            mr.inputs["From Min"].default_value = near
            mr.inputs["From Max"].default_value = far
            mr.inputs["To Min"].default_value = 1.0   # near = white
            mr.inputs["To Max"].default_value = 0.0
            mr.clamp = True
            nt.links.new(cam.outputs["View Z Depth"], mr.inputs["Value"])
            nt.links.new(mr.outputs["Result"], em.inputs["Color"])
        return _override_material("Dable Depth", b)

    def _normal_mat():
        def b(nt, em):
            geo = nt.nodes.new("ShaderNodeNewGeometry")
            vt = nt.nodes.new("ShaderNodeVectorTransform")
            vt.vector_type = "NORMAL"
            vt.convert_from = "WORLD"
            vt.convert_to = "CAMERA"
            mul = nt.nodes.new("ShaderNodeVectorMath")
            mul.operation = "MULTIPLY_ADD"
            mul.inputs[1].default_value = (0.5, 0.5, -0.5)
            mul.inputs[2].default_value = (0.5, 0.5, 0.5)
            nt.links.new(geo.outputs["Normal"], vt.inputs["Vector"])
            nt.links.new(vt.outputs["Vector"], mul.inputs[0])
            nt.links.new(mul.outputs["Vector"], em.inputs["Color"])
        return _override_material("Dable Normal", b)

    def _mask_mat():
        def b(nt, em):
            info = nt.nodes.new("ShaderNodeObjectInfo")
            nt.links.new(info.outputs["Color"], em.inputs["Color"])
        return _override_material("Dable Mask", b)

    def _flat_mat(rgb):
        def b(nt, em):
            em.inputs["Color"].default_value = (rgb[0], rgb[1], rgb[2], 1)
        return _override_material("Dable Flat", b)

    class _PassState:
        """Temporarily switch world, override material and colour management."""

        def __init__(self, scene, mat=None, world_rgb=None, standard=True, freestyle=False):
            self.scene, self.mat, self.world_rgb = scene, mat, world_rgb
            self.standard, self.freestyle = standard, freestyle

        def __enter__(self):
            s = self.scene
            vl = s.view_layers[0]
            self.saved = (vl.material_override, s.view_settings.view_transform,
                          s.view_settings.look, s.render.use_freestyle, s.world,
                          s.render.film_transparent)
            vl.material_override = self.mat
            if self.standard:
                s.view_settings.view_transform = "Standard"
                s.view_settings.look = "None"
            if self.world_rgb is not None:
                w = bpy.data.worlds.get("Dable Pass World") or bpy.data.worlds.new("Dable Pass World")
                w.use_nodes = True
                bg = w.node_tree.nodes.get("Background")
                bg.inputs[0].default_value = (*self.world_rgb, 1)
                bg.inputs[1].default_value = 1.0
                w.color = self.world_rgb
                s.world = w
            s.render.film_transparent = False
            s.render.use_freestyle = self.freestyle
            return self

        def __exit__(self, *a):
            s = self.scene
            vl = s.view_layers[0]
            (vl.material_override, s.view_settings.view_transform, s.view_settings.look,
             s.render.use_freestyle, s.world, s.render.film_transparent) = self.saved

    def _setup_engine(scene, engine, samples):
        engine = (engine or "EEVEE").upper()
        if engine.startswith("EEVEE"):
            scene.render.engine = "BLENDER_EEVEE"
            try:
                scene.eevee.taa_render_samples = max(8, samples)
            except AttributeError:
                pass
        else:
            scene.render.engine = "CYCLES"
            scene.cycles.samples = samples
            scene.cycles.use_denoising = True
            scene.cycles.device = "CPU"
            try:
                scene.cycles.use_adaptive_sampling = True
            except AttributeError:
                pass
        scene.render.image_settings.file_format = "PNG"

    def _setup_freestyle(scene, rgb=(1, 1, 1), px=1.6):
        scene.render.line_thickness_mode = "ABSOLUTE"
        scene.render.line_thickness = px
        vl = scene.view_layers[0]
        vl.use_freestyle = True
        fs = vl.freestyle_settings
        if not fs.linesets:
            fs.linesets.new("Dable lines")
        ls = fs.linesets[0]
        ls.select_by_visibility = True
        ls.select_silhouette = True
        ls.select_border = True
        ls.select_crease = True
        ls.linestyle.color = rgb
        ls.linestyle.thickness = px

    PASSES = ("beauty", "depth", "lines", "mask", "normal")

    def render_passes(packet, out_dir, shots=None, passes=PASSES, engine="EEVEE",
                      samples=32, frames="first", depth_range=None, log=print):
        """Render control passes for each shot. frames: 'first', 'ends'
        (first and last frame) or 'all' (image sequences for control video)."""
        scene = bpy.context.scene
        cams = {ob["dable_shot"]: ob for ob in scene.objects if "dable_shot" in ob}
        _setup_engine(scene, engine, samples)
        os.makedirs(out_dir, exist_ok=True)
        written = []
        for shot, f0, f1 in shot_frames(packet):
            if shots and shot["id"] not in shots:
                continue
            cam = cams.get(shot["id"])
            if cam is None:
                continue
            scene.camera = cam
            solved = shot.get("camera") or solve_shot(shot, packet)
            dist = solved["start"]["distance"]
            near, far = depth_range or (max(0.05, dist * 0.25), max(8.0, dist * 4.0))
            if frames == "all":
                flist = list(range(f0, f1 + 1))
            elif frames == "ends" and f1 > f0:
                flist = [f0, f1]
            else:
                flist = [f0]
            for p in passes:
                if p == "beauty":
                    ctx = _PassState(scene, None, None, standard=False)
                elif p == "depth":
                    ctx = _PassState(scene, _depth_mat(near, far), (0, 0, 0))
                elif p == "normal":
                    ctx = _PassState(scene, _normal_mat(), (0.5, 0.5, 1.0))
                elif p == "mask":
                    ctx = _PassState(scene, _mask_mat(), (0, 0, 0))
                elif p == "lines":
                    _setup_freestyle(scene)
                    ctx = _PassState(scene, _flat_mat((0, 0, 0)), (0, 0, 0), freestyle=True)
                else:
                    continue
                with ctx:
                    for f in flist:
                        scene.frame_set(f)
                        tag = "" if len(flist) == 1 else f"_{f - f0:04d}"
                        path = os.path.join(out_dir, f"{shot['id']}_{p}{tag}.png")
                        scene.render.filepath = path
                        bpy.ops.render.render(write_still=True)
                        written.append(path)
                log(f"[dable] {shot['id']} {p}: {len(flist)} frame(s)")
        return written

    def load_packet(path):
        with open(path, "r", encoding="utf-8") as fh:
            pk = json.load(fh)
        pk["_base_dir"] = os.path.dirname(os.path.abspath(path))
        return pk

    # ---------------- add-on UI -----------------------------------------

    from bpy.props import StringProperty, BoolProperty
    from bpy_extras.io_utils import ImportHelper

    class DABLE_OT_import(bpy.types.Operator, ImportHelper):
        """Build a previz scene from a Dable shot packet"""
        bl_idname = "dable.import_packet"
        bl_label = "Import Dable shot packet"
        bl_options = {"REGISTER", "UNDO"}
        filename_ext = ".json"
        filter_glob: StringProperty(default="*.json", options={"HIDDEN"})
        render: BoolProperty(name="Render control passes", default=False)

        def execute(self, context):
            pk = load_packet(self.filepath)
            build_scene(pk, clear=False)
            if self.render:
                out = os.path.join(os.path.dirname(self.filepath), "dable_passes")
                render_passes(pk, out)
            self.report({"INFO"}, f"Dable: built {len(pk.get('shots', []))} shot(s)")
            return {"FINISHED"}

    from bpy_extras.io_utils import ExportHelper

    class DABLE_OT_export(bpy.types.Operator, ExportHelper):
        """Write this scene back to a Dable shot packet: moved cameras, props and people come back locked"""
        bl_idname = "dable.export_packet"
        bl_label = "Export Dable shot packet"
        filename_ext = ".json"
        filter_glob: StringProperty(default="*.json", options={"HIDDEN"})

        def execute(self, context):
            try:
                pk = export_packet(context.scene)
            except RuntimeError as e:
                self.report({"ERROR"}, str(e))
                return {"CANCELLED"}
            with open(self.filepath, "w", encoding="utf-8") as fh:
                json.dump(pk, fh, indent=1)
            self.report({"INFO"}, "Dable: wrote " + os.path.basename(self.filepath) + "; open it in Dable")
            return {"FINISHED"}

    def _menu(self, context):
        self.layout.operator(DABLE_OT_import.bl_idname, text="Dable shot packet (.json)")

    def _menu_export(self, context):
        self.layout.operator(DABLE_OT_export.bl_idname, text="Dable shot packet (.json)")

    def register():
        bpy.utils.register_class(DABLE_OT_import)
        bpy.utils.register_class(DABLE_OT_export)
        bpy.types.TOPBAR_MT_file_import.append(_menu)
        bpy.types.TOPBAR_MT_file_export.append(_menu_export)

    def unregister():
        bpy.types.TOPBAR_MT_file_import.remove(_menu)
        bpy.types.TOPBAR_MT_file_export.remove(_menu_export)
        bpy.utils.unregister_class(DABLE_OT_export)
        bpy.utils.unregister_class(DABLE_OT_import)


def _cli(argv):
    import argparse
    ap = argparse.ArgumentParser(prog="dable_bridge")
    ap.add_argument("packet", nargs="?", help="packet .json (omit when the packet is embedded)")
    ap.add_argument("--out", default="dable_out")
    ap.add_argument("--engine", default="EEVEE", help="EEVEE or CYCLES")
    ap.add_argument("--samples", type=int, default=32)
    ap.add_argument("--passes", default=",".join(("beauty", "depth", "lines", "mask", "normal")))
    ap.add_argument("--frames", default="first", choices=["first", "ends", "all"])
    ap.add_argument("--shots", default="")
    ap.add_argument("--no-render", action="store_true")
    ap.add_argument("--save-blend", action="store_true")
    ap.add_argument("--export-packet", default="", help="write the open scene back to a packet .json (no rebuild)")
    a = ap.parse_args(argv)
    if a.export_packet:
        if not HAVE_BPY:
            ap.error("--export-packet needs Blender")
        pk = export_packet()
        with open(a.export_packet, "w", encoding="utf-8") as fh:
            json.dump(pk, fh, indent=1)
        print("[dable] wrote", a.export_packet)
        return
    if a.packet:
        pk = json.load(open(a.packet, encoding="utf-8"))
        pk["_base_dir"] = os.path.dirname(os.path.abspath(a.packet))
    elif EMBEDDED_PACKET is not None:
        pk = EMBEDDED_PACKET
    else:
        ap.error("give a packet .json")
    if not HAVE_BPY:
        solve_packet(pk)
        print(json.dumps([{s["id"]: s["camera"]["start"]} for s in pk["shots"]], indent=1))
        return
    build_scene(pk)
    if a.save_blend:
        os.makedirs(a.out, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(os.path.join(a.out, "dable_previz.blend")))
    if not a.no_render:
        render_passes(pk, a.out, shots=[s for s in a.shots.split(",") if s] or None,
                      passes=[p for p in a.passes.split(",") if p], engine=a.engine,
                      samples=a.samples, frames=a.frames)


EMBEDDED_PACKET = None  # the web app writes a packet here when it exports a script

if __name__ == "__main__":
    if EMBEDDED_PACKET is not None:
        try:
            EMBEDDED_PACKET.setdefault("_base_dir", os.path.dirname(os.path.abspath(__file__)))
        except NameError:  # run from Blender's text editor: models resolve from the .blend's folder
            EMBEDDED_PACKET.setdefault("_base_dir", os.path.dirname(bpy.data.filepath) if HAVE_BPY else "")
    if "--" in sys.argv:                       # blender -b -P dable_scene.py -- --out renders
        args = sys.argv[sys.argv.index("--") + 1:]
    elif sys.argv and sys.argv[0].endswith(".py"):  # python dable_bridge.py packet.json (bpy module or no bpy)
        args = sys.argv[1:]
    else:                                       # Blender's Run Script / -P without arguments
        args = []
    if args:
        _cli(args)
    elif EMBEDDED_PACKET is not None and HAVE_BPY:
        build_scene(EMBEDDED_PACKET, clear=False)
        print("[dable] scene built from embedded packet")
    elif HAVE_BPY:
        register()
