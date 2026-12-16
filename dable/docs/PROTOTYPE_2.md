# Dable prototype 2: motion and round trip

## Where PR #1 left things

PR #1 (open, not merged, no review comments, no CI in this repo) delivered prototype 1:
- a web desk that plans shots by looking (galleries rendered from your scene, field locks, Claude interview, web/Google references);
- one camera solver in Python and JavaScript, parity-tested on 95 shots;
- a Blender bridge that builds the set, cameras and light rig and renders control passes;
- an export kit, prompts, a camera report and a conform step for AI takes.

Its gaps, from its own report and from reading the code:
1. **Nobody moves.** Characters stand on one mark for the whole film. Only the camera can move, so a walk-and-talk or an entrance can't be planned.
2. **Mid-move frames were not checked.** Parity covered the first and last frame of each move. The browser eases in-between frames with one curve, while Blender interpolated its two keyframes with its own Bezier curve, so they could drift apart mid-move.
3. **Blender is a dead end.** If you nudge a camera or a prop in Blender, Dable never hears about it, so the plan and the scene drift apart.
4. **No storyboard or animatic.** You asked for storyboarding first, and prototype 1 had no sheet to print or video to watch.

## Prototype 2 scope

| # | Feature | Done when |
|---|---|---|
| 1 | **Actor blocking over time.** A shot can move a character from its mark to a new spot and facing. Two new camera moves: `follow` (the camera travels with the subject) and `pan_with` (the camera stays and turns to keep the subject on its screen point) | Same in both solvers. The tracked subject stays on its screen point at every frame. Blender keys the walk |
| 2 | **Frame-exact moves.** `camera_at` / `character_at` ported to Python; Blender bakes every moving camera and character once per frame from the solver | Parity test compares in-between frames too (t = 0.25, 0.5, 0.75) |
| 3 | **Blender to Dable round trip.** The bridge stores the plan in the .blend. "Export Dable packet" (menu and `--export-packet`) writes edited cameras back as `camera_override`, and moved props and people as new marks. The web desk honours overrides, shows "set in Blender" and can return a shot to Dable's solve | bpy test: build, move a camera and a prop, export, re-solve. The override frames exactly what Blender shows |
| 4 | **Storyboard sheet and animatic.** Deliver → Storyboard (.png): a panel per shot with start and end frames, size, lens, move, action and duration. Deliver → Animatic (.webm): every shot played with its moves at real timing, with a slate burned in. The kit gains `storyboard.png` | Browser test saves both, and the kit contains the sheet |

## Scope, part two: from shots to scenes

You asked for this prototype to go further and be genuinely new. Every tool we found plans or generates **one shot at a time**; none of them checks the **cut**. Part two moves Dable from single shots to whole scenes. Each piece is built on a published method and tested here.

| # | Feature | Based on | Done when |
|---|---|---|---|
| 5 | **Two people placed exactly.** Set where both pairs of eyes sit in the frame (`screen2`) and the size; Dable finds the camera position and lens. | Toric space (Lino & Christie, SIGGRAPH 2015) | Both eyes land on both points in Python, JS and Blender's own projection |
| 6 | **Visibility.** Warns when something hides the subject (pillar, tank, another person), when the camera is inside a wall, or when a walker leaves the frame. "Find a clear view" makes the smallest change that clears it. | Analytic ray casting; visibility-aware camera planning (Christie et al. 2008 survey; Oskam et al. 2009) | Ray results agree with Blender's ray casts; the suggested view is clear in Blender too |
| 7 | **Film grammar at every cut.** Checks the 180° line, the 30° rule (jump cuts), screen direction of movement, eyelines in shot/reverse-shot and how far the eye has to jump. Each problem comes with a one-click fix. | Film grammar (Arijon 1976); Galvane et al. 2015; Smith 2012 | Each rule is caught on crafted cases and its fix clears it; clean sequences raise no flags |
| 8 | **Cover and cut a dialogue scene.** Type the lines; Dable sets up standard coverage on one side of the line and picks a shot per line with idiom costs (establish, speaker visible, no jump cuts, go tighter on tense beats, reactions). Exports an EDL and OTIO for Resolve or Blender. | He, Cohen & Salesin 1996; Leake et al. 2017 | The automatic cut has zero grammar errors; EDL and OTIO read back with OpenTimelineIO |
| 9 | **People who really walk.** Paths can turn corners and start or stop mid-shot. Where someone stops carries into the next shot. A procedural walk cycle keeps feet planted. | Gait studies (step length vs height and speed) | The stance foot stays put in Blender within 3 mm; Python and JS bodies match at every frame |
| 10 | **Hand-off to AI video, composition locked.** Blender writes per-shot depth and line guide videos (16 fps, 4n+1 frames) and a first frame. The kit gains `dable_comfy.py`, which builds ComfyUI workflows (Wan VACE video, ControlNet stills), runs them on your ComfyUI and collects the takes. | Wan / VACE conventions | Every workflow is checked against ComfyUI's own code at a pinned commit; the runner works end to end against a mock server |

A sourced research map is in [`RESEARCH_P2.md`](RESEARCH_P2.md).

## Out of scope (prototype 3 candidates)

- Mixamo retargeting onto Dable marks (the walk cycle is procedural).
- Live sync (Blender add-on ⇄ browser over a socket).
- Real Claude calls and Poly Haven downloads are still untested in this container.
