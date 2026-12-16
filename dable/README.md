# Dable

Plan a 3D film shot by shot, lock what you care about, and get an exact Blender scene plus prompts and checks for AI video.

- **Open the app:** https://claude.ai/artifact/PX7MunsTJxepQuq2LR8bi6 (private; Claude features work inside Claude).
- **Read first:** [`docs/DABLE_REPORT.md`](docs/DABLE_REPORT.md): verdict, what was built, stack, latency, one-day plan, image-to-3D, Sculta, limits, sources.
- **Prototype 2:** [`docs/PROTOTYPE_2.md`](docs/PROTOTYPE_2.md): people walk, the camera follows, Blender edits come back, storyboard and animatic.

## Flow

Story → World → Blocking → Camera → Light → Deliver

1. Paste a rough script. Claude asks questions; visual questions come back as renders of your own scene.
2. Every field you touch is locked (red dot). Claude's proposals (dashed) never overwrite a lock.
3. Blocking: per shot, say who walks and where they end (drag the end mark in the plan). Pick "follow" or "pan with" and the camera keeps them on their screen point every frame.
4. Each camera choice has "Show me": five renders of the current shot, pick by looking.
5. References: Claude web search, Google Images and shot-library searches, drag-in pictures, "match this still".
6. Deliver: Blender kit (`dable_scene.py` with your plan inside, `packet.json`, `prompts.md`, `camera_report.md`, `storyboard.png`), storyboard sheet, animatic (.webm, real time with slate), per-shot prompts, a take checklist, and Conform (reframe an AI take to the plan, with an ffmpeg command).
7. Back from Blender: move cameras, people or props in Blender, export a packet, open it in Dable. Moved cameras come back as "set in Blender" and stay put until you change a camera field.

## Blender

```
blender -P dable_scene.py                                   # build the scene, one camera per shot on the timeline
blender -b -P dable_scene.py -- --out renders --engine CYCLES --samples 16
        [--shots S01,S03] [--frames first|ends|all] [--passes beauty,depth,lines,mask,normal] [--save-blend]
```
Moving cameras are baked one key per frame from the same solver the browser uses, so in-between frames match. Walking characters are keyed per frame inside their shot and sit on their marks elsewhere.

Back to Dable after editing in Blender:
```
blender scene.blend -b -P dable_scene.py -- --export-packet edited.packet.json
```
or File → Export → Dable shot packet. Then Story → open a packet in Dable.

`blender/dable_bridge.py` is also an add-on (File → Import / Export → Dable shot packet). Tested with bpy 5.3.1 (Cycles) only; EEVEE was not tested.

## Develop

```
python3 tools/build_web.py           # after editing blender/dable_bridge.py or examples/rooftop.packet.json
python3 tests/test_parity.py         # browser solver vs Python solver, 103 shots, in-between frames too
python tests/test_blender.py         # needs bpy: per-frame bake, walking cast, export round trip (13 checks)
THREE_DIR=... FONT_DIR=... OUT=... node tests/test_web.mjs   # Playwright, 28 checks
```

| Folder | |
|---|---|
| `web/` | the app: `index.html`, `app.js`, `dable.css`, `solver.js` (port of the Python solver), generated `bridge_src.js`, `example_packet.js` |
| `blender/` | `dable_bridge.py`: solver, scene builder, renderer, add-on, CLI |
| `schema/` | `shot-packet.schema.json` |
| `examples/` | `rooftop.packet.json` ("The Last Stair", 7 shots) |
| `tests/`, `tools/`, `docs/` | tests, build script, report |
