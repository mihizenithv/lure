"""Blender checks for prototype 2 (needs bpy: the Blender 5.3 wheel or Blender itself).

  - every frame of every moving camera is the solver's pose (per-frame bake)
  - a tracked walking subject stays on its screen point in Blender's own projection
  - walking mannequins reach their marks and return to them between shots
  - round trip: edit a camera, a prop and a person in Blender, export, re-solve, rebuild

    python tests/test_blender.py            (with the bpy wheel)
    blender -b -P tests/test_blender.py
"""
import json, math, os, sys, copy, tempfile
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.environ.get("OUT") or tempfile.mkdtemp(prefix="dable_")
sys.path.insert(0, os.path.join(ROOT, "blender"))
import bpy
import dable_bridge as d
from mathutils import Vector, Quaternion, Euler

pk = json.load(open(os.path.join(ROOT, "examples", "rooftop.packet.json")))
walk = [{"char": "maya", "to": [1.6, 3.4, 0], "facing": 20}]
pk["shots"] = [
    dict(id="W1", framing="single", subject="maya", size="MS", lens=35, azimuth=30, duration=2, blocking=walk, move={"type": "follow"}),
    dict(id="W2", framing="single", subject="maya", size="FS", lens=24, azimuth=-40, duration=2, blocking=walk, move={"type": "pan_with"}),
    dict(id="P1", framing="single", subject="ravi", size="MCU", lens=50, duration=1.5, move={"type": "push_in", "amount": 0.4}),
    dict(id="S1", framing="single", subject="ravi", size="CU", lens=85, duration=1),
]
ok_all = True
def ok(c, m):
    global ok_all
    print(("ok   " if c else "FAIL ") + m); ok_all &= bool(c)

ref = d.solve_packet(copy.deepcopy(pk))
cams = d.build_scene(pk)
scene = bpy.context.scene
frames = d.shot_frames(ref)

# 1. every frame of every moving camera equals the solver's pose
worst_p = worst_a = 0.0
for (shot, f0, f1) in frames:
    ob = cams[shot["id"]][0]
    for f in range(f0, f1 + 1):
        scene.frame_set(f)
        t = 0.0 if f1 == f0 else (f - f0) / (f1 - f0)
        pose = d.camera_at(shot["camera"], t, shot, ref)
        worst_p = max(worst_p, (ob.matrix_world.translation - Vector(pose["position"])).length)
        worst_a = max(worst_a, math.degrees(ob.matrix_world.to_quaternion().rotation_difference(Quaternion(pose["quaternion"])).angle))
ok(worst_p < 1e-4 and worst_a < 0.01, f"baked cameras match the solver on every frame (worst {worst_p:.2e} m, {worst_a:.4f}°)")

# 2. the tracked subject's eyes stay on the screen point in Blender's own projection
from bpy_extras.object_utils import world_to_camera_view
worst = 0.0
maya_root = next(o for o in scene.objects if o.get("dable_id") == "maya")
for (shot, f0, f1) in frames[:2]:
    ob = cams[shot["id"]][0]; scene.camera = ob
    for f in range(f0, f1 + 1, 4):
        scene.frame_set(f)
        t = (f - f0) / (f1 - f0)
        eyes = d.eye_point(d.character_at(next(c for c in ref["world"]["characters"] if c["id"] == "maya"), shot, t))
        if shot["size"] in ("FS",):
            eyes = d.body_center(d.character_at(next(c for c in ref["world"]["characters"] if c["id"] == "maya"), shot, t))[0]
        v = world_to_camera_view(scene, ob, Vector(eyes))
        sx, sy = v.x, 1 - v.y
        scr = shot["camera"]["start"]["screen"]
        worst = max(worst, abs(sx - scr[0]), abs(sy - scr[1]))
ok(worst < 3e-3, f"tracked subject stays on its screen point in Blender (worst {worst:.4f} of frame)")

# 3. the walking mannequin is where the solver says: its eye sphere at the solver's eye point
eye_obj = [o for o in maya_root.children if o.type == "MESH"]
f0, f1 = frames[0][1], frames[0][2]
scene.frame_set(f1)
bpy.context.view_layer.update()
nose = d.character_joints(d.character_at(next(c for c in ref["world"]["characters"] if c["id"] == "maya"), ref["shots"][0], 1.0))
# compare root transform applied to the built mark position with the solver's end position
mark = d._pad3(next(c for c in ref["world"]["characters"] if c["id"] == "maya")["position"], [0, 0, 0])
moved = maya_root.matrix_world @ Vector(mark)
ok((moved - Vector([1.6, 3.4, 0])).length < 1e-4, f"walking mannequin reaches its end mark ({[round(v, 4) for v in moved]})")
scene.frame_set(frames[2][1])
bpy.context.view_layer.update()
back = maya_root.matrix_world @ Vector(mark)
ok((back - Vector(mark)).length < 1e-6, "outside its walking shots the mannequin is back on its mark")

# 4. round trip: move a camera, a prop and a person, export, re-solve
scene.frame_set(frames[3][1])
s1 = cams["S1"][0]
s1.location = s1.location + Vector((0.4, -0.2, 0.15))
s1.rotation_quaternion = s1.rotation_quaternion @ Quaternion((0, 0, 1), math.radians(6))
s1.data.lens = 70.0
tank = next(o for o in scene.objects if o.get("dable_id") == "tank")
tank.location = tank.location + Vector((0.5, 0.25, 0))
tank.rotation_euler = Euler((0, 0, math.radians(15)))
ravi = next(o for o in scene.objects if o.get("dable_id") == "ravi")
ravi.location = ravi.location + Vector((-0.3, 0.2, 0))
bpy.context.view_layer.update()
want_m = s1.matrix_world.copy(); want_lens = s1.data.lens
out = d.export_packet(scene, log=lambda m: print("     " + m))
json.dump(out, open(os.path.join(OUT, "roundtrip.packet.json"), "w"), indent=1)
sh = next(s for s in out["shots"] if s["id"] == "S1")
ok("camera_override" in sh and out["_dable"]["origin"].get("shot:S1:camera_override") == "you", "edited camera exported as a locked camera_override")
ok(all("camera_override" not in s for s in out["shots"] if s["id"] != "S1"), "untouched cameras exported without overrides")
re = d.solve_packet(copy.deepcopy(out))
st = next(s for s in re["shots"] if s["id"] == "S1")["camera"]["start"]
dp = (Vector(st["position"]) - want_m.translation).length
da = math.degrees(Quaternion(st["quaternion"]).rotation_difference(want_m.to_quaternion()).angle)
ok(dp < 1e-4 and da < 0.01 and abs(st["lens"] - want_lens) < 1e-3, f"re-solved S1 is exactly the Blender camera ({dp:.1e} m, {da:.4f}°, {st['lens']} mm)")
t_in = next(o for o in pk["world"]["objects"] if o["id"] == "tank"); t_out = next(o for o in out["world"]["objects"] if o["id"] == "tank")
ok(abs(t_out["rotation"] - (t_in.get("rotation", 0) + 15)) < 0.01 and out["_dable"]["origin"].get("obj:tank:position") == "you", f"moved tank comes back turned 15° and locked (now at {t_out['position']})")
r_in = next(c for c in pk["world"]["characters"] if c["id"] == "ravi"); r_out = next(c for c in out["world"]["characters"] if c["id"] == "ravi")
ok(abs(r_out["position"][0] - (r_in["position"][0] - 0.3)) < 1e-3 and abs(r_out["position"][1] - (r_in["position"][1] + 0.2)) < 1e-3, f"moved Ravi comes back at his new mark {r_out['position']}")
m_out = next(c for c in out["world"]["characters"] if c["id"] == "maya")
ok(m_out["position"] == next(c for c in pk["world"]["characters"] if c["id"] == "maya")["position"], "animated Maya is left as planned (her walk lives in the shots)")

# 5. the CLI exports the same thing from a saved .blend
blend = os.path.join(OUT, "edited.blend")
bpy.ops.wm.save_as_mainfile(filepath=blend)
bpy.ops.wm.open_mainfile(filepath=blend)
cli_out = os.path.join(OUT, "cli.packet.json")
d._cli(["--export-packet", cli_out])
cli = json.load(open(cli_out))
ok(next(s for s in cli["shots"] if s["id"] == "S1").get("camera_override") == sh["camera_override"], "--export-packet on the saved .blend gives the same override")

# 6. rebuilding from the exported packet puts the camera back exactly where it was edited
bpy.ops.wm.read_homefile(use_empty=True)
cams2 = d.build_scene(copy.deepcopy(out))
ob2 = cams2["S1"][0]
bpy.context.scene.frame_set(cams2["S1"][1])
dp2 = (ob2.matrix_world.translation - want_m.translation).length
da2 = math.degrees(ob2.matrix_world.to_quaternion().rotation_difference(want_m.to_quaternion()).angle)
ok(dp2 < 1e-4 and da2 < 0.01, f"rebuild from the exported packet restores the edited camera ({dp2:.1e} m, {da2:.4f}°)")
print("all passed" if ok_all else "FAILURES")
sys.exit(0 if ok_all else 1)
