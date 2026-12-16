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

## Out of scope (prototype 3 candidates)

- Walk cycles and Mixamo retargeting onto Dable marks (mannequins slide for now).
- Paths with more than one waypoint, and blocking that carries over from shot to shot.
- Live sync (Blender add-on ⇄ browser over a socket).
- Real Claude calls and Poly Haven downloads are still untested in this container.
