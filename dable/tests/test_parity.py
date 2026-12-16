"""Browser and Blender must frame the same shot.

Runs the JS solver (web/solver.js, under Node) and the Python solver
(blender/dable_bridge.py, no bpy needed) on the same packets and compares
every solved camera. Also checks the solver's own contract: the target lands
on the declared screen point.

    python3 tests/test_parity.py
"""
import copy, json, os, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "blender"))
import dable_bridge as d  # noqa: E402

NODE = r"""
const D = require(process.argv[1]);
const pk = JSON.parse(require('fs').readFileSync(0, 'utf8'));
D.solvePacket(pk);
const out = {};
for (const s of pk.shots) out[s.id] = s.camera;
out.__rig = D.lightRig(pk);
out.__at = {};
for (const s of pk.shots) out.__at[s.id] = [0.25, 0.5, 0.75, 1].map(t => D.cameraAt(s.camera, t, s, pk));
out.__frames = D.shotFrames(pk).map(([s, a, b]) => [s.id, a, b]);
const parts = [];
for (const c of pk.world.characters || []) parts.push(D.characterParts(c).length);
for (const o of pk.world.objects || []) parts.push(D.objectParts(o).length);
out.__parts = parts;
process.stdout.write(JSON.stringify(out));
"""


def variants(base):
    """The example packet plus edge cases: every size, elevation, level, move, aspect."""
    yield "rooftop", base
    for aspect in ("16:9", "9:16", "1:1"):
        p = copy.deepcopy(base); p["project"]["aspect"] = aspect; yield "aspect " + aspect, p
    p = copy.deepcopy(base)
    p["shots"] = [dict(id="Z%02d" % i, framing="single", subject="maya", size=s, elevation=e, azimuth=a, lens=l)
                  for i, (s, e, a, l) in enumerate([(s, e, a, l) for s in ("EWS", "WS", "FS", "MWS", "COWBOY", "MS", "MCU", "CU", "ECU")
                                                     for e, a, l in (("eye", 0, 35), ("low", 40, 24), ("high", -60, 85), ("worm", 15, 18), ("overhead", 90, 50))])]
    yield "sizes x angles", p
    p = copy.deepcopy(base)
    p["shots"] = [dict(id="L%d" % i, framing="single", subject="ravi", size="MS", level=lv, azimuth=20, lens=35) for i, lv in enumerate(d.LEVELS)]
    p["shots"] += [dict(id="M%d" % i, framing="single", subject="maya", size="MCU", lens=50, move={"type": m, "amount": 0.3})
                   for i, m in enumerate(["push_in", "pull_out", "dolly_zoom", "truck_left", "truck_right", "pan_left", "pan_right",
                                          "tilt_up", "tilt_down", "crane_up", "crane_down", "orbit_left", "orbit_right", "handheld"])]
    p["shots"] += [dict(id="P1", framing="pov", subject="maya", subject2="ravi", size="MS", lens=35),
                   dict(id="O1", framing="ots", subject="ravi", subject2="maya", size="CU", side=-1, lens=85, lens_locked=True),
                   dict(id="T1", framing="two_shot", subject="maya", subject2="ravi", size="FS", side=-1, lens=24, dutch=-8)]
    p["world"]["characters"][1]["pose"] = "sit"
    p["world"]["characters"].append({"id": "kid", "height": 1.1, "position": [2, 0, 0], "facing": 180, "pose": "point"})
    p["shots"].append(dict(id="K1", framing="single", subject="kid", size="CU", elevation="high", lens=50, screen=[0.3, 0.3]))
    p["project"]["frames_4n1"] = True
    yield "levels, moves, pov, ots, poses", p
    # prototype 2: people walk inside a shot, cameras track them, Blender overrides
    p = copy.deepcopy(base)
    walk = [{"char": "maya", "to": [1.6, 3.4, 0], "facing": 20}]
    p["shots"] = [
        dict(id="W1", framing="single", subject="maya", size="MS", lens=35, azimuth=30, blocking=walk, move={"type": "follow"}),
        dict(id="W2", framing="single", subject="maya", size="FS", lens=24, azimuth=-40, blocking=walk, move={"type": "pan_with"}),
        dict(id="W3", framing="single", subject="maya", size="WS", lens=18, blocking=walk),
        dict(id="W4", framing="single", subject="maya", size="MCU", lens=50, blocking=walk, move={"type": "push_in", "amount": 0.4}),
        dict(id="W5", framing="two_shot", subject="maya", subject2="ravi", size="MWS", lens=28, move={"type": "pan_with"},
             blocking=walk + [{"char": "ravi", "from": [0.5, 3.0, 0], "to": [2.4, 3.6], "from_facing": 270, "facing": 200}]),
        dict(id="W6", framing="ots", subject="ravi", subject2="maya", size="MCU", lens=50, blocking=walk, move={"type": "follow"}),
        dict(id="V1", framing="single", subject="maya", size="MS", lens=40, screen=[0.35, 0.3],
             camera_override={"position": [3.2, 1.1, 1.9], "quaternion": [0.62, 0.33, 0.35, 0.62], "lens": 42}),
        dict(id="V2", framing="single", subject="maya", size="CU", lens=85, move={"type": "orbit_left", "amount": 0.25},
             camera_override={"position": [-1.0, 3.5, 1.5], "quaternion": [0.1, -0.05, 0.6, 0.79], "lens": 70}),
    ]
    yield "blocking, tracking, overrides", p


def close(a, b, tol, path, errs):
    if isinstance(a, dict):
        if set(a) != set(b):
            errs.append("%s keys %s != %s" % (path, sorted(a), sorted(b))); return
        for k in a: close(a[k], b[k], tol, path + "." + k, errs)
    elif isinstance(a, (list, tuple)):
        if len(a) != len(b):
            errs.append("%s len %d != %d" % (path, len(a), len(b))); return
        for i, (x, y) in enumerate(zip(a, b)): close(x, y, tol, "%s[%d]" % (path, i), errs)
    elif isinstance(a, (int, float)) and not isinstance(a, bool):
        if b is None or abs(a - b) > tol: errs.append("%s %r != %r" % (path, a, b))
    elif a != b:
        errs.append("%s %r != %r" % (path, a, b))


def main():
    base = json.load(open(os.path.join(ROOT, "examples", "rooftop.packet.json")))
    solver = os.path.join(ROOT, "web", "solver.js")
    total, fails = 0, 0
    for name, pk in variants(base):
        js = json.loads(subprocess.run(["node", "-e", NODE, solver], input=json.dumps(pk), capture_output=True, text=True, check=True).stdout)
        py_pk = d.solve_packet(copy.deepcopy(pk))
        errs = []
        for s in py_pk["shots"]:
            total += 1
            cam = s["camera"]
            close(cam, js[s["id"]], 2e-3, s["id"], errs)
            # contract: the target lands on the declared screen point
            st = cam["start"]
            c = dict(position=st["position"], yaw=st["yaw"], pitch=st["pitch"], roll=st["roll"], lens=st["lens"])
            pr = d.project(st["target"], c, cam["aspect"])
            if pr is None or abs(pr[0] - st["screen"][0]) > 2e-3 or abs(pr[1] - st["screen"][1]) > 2e-3:
                errs.append("%s target lands at %s, wanted %s" % (s["id"], pr and [round(v, 4) for v in pr[:2]], st["screen"]))
            # in-between frames, not just the ends
            at = [d.camera_at(cam, t, s, py_pk) for t in (0.25, 0.5, 0.75, 1.0)]
            close(at, js["__at"][s["id"]], 2e-3, s["id"] + ".at", errs)
            if cam.get("track"):  # a tracked subject stays on its screen point all the way
                for t, pose in zip((0.25, 0.5, 0.75, 1.0), at):
                    tgt = d._target_frame(s, d.packet_at(py_pk, s, t))[0]
                    pr = d.project(tgt, pose, cam["aspect"])
                    if pr is None or abs(pr[0] - st["screen"][0]) > 2e-3 or abs(pr[1] - st["screen"][1]) > 2e-3:
                        errs.append("%s t=%.2f tracked subject at %s, wanted %s" % (s["id"], t, pr and [round(v, 4) for v in pr[:2]], st["screen"]))
            ov = s.get("camera_override")
            if ov:  # an override is kept exactly: same place, same rotation, same lens
                q = st["quaternion"]; n = sum(c * c for c in ov["quaternion"]) ** 0.5
                dq = abs(sum(a * b / n for a, b in zip(q, ov["quaternion"])))
                if max(abs(a - b) for a, b in zip(st["position"], ov["position"])) > 1e-4 or dq < 1 - 1e-5 or abs(st["lens"] - ov["lens"]) > 1e-3:
                    errs.append("%s override not kept: %s %s %s" % (s["id"], st["position"], q, st["lens"]))
        rig = d.light_rig(py_pk)
        close([{k: r[k] for k in ("name", "position", "power", "color")} for r in rig],
              [{k: r[k] for k in ("name", "position", "power", "color")} for r in js["__rig"]], 1e-3, "rig", errs)
        frames = [[s["id"], a, b] for s, a, b in d.shot_frames(py_pk)]
        if frames != js["__frames"]: errs.append("frames %s != %s" % (frames, js["__frames"]))
        parts = [len(d.character_parts(c)) for c in pk["world"]["characters"]] + [len(d.object_parts(o)) for o in pk["world"]["objects"]]
        if parts != js["__parts"]: errs.append("part counts %s != %s" % (parts, js["__parts"]))
        print("%-32s %3d shots  %s" % (name, len(py_pk["shots"]), "ok" if not errs else "%d mismatches" % len(errs)))
        for e in errs[:12]: print("    " + e)
        fails += len(errs)
    print("%d shots compared, %d mismatches" % (total, fails))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
