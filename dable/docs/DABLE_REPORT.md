# Dable: report and build notes

*December 2026. Personal project. Claims marked **(unverified)** came from search snippets or memory that this session could not open at the source.*

## 1. Verdict

**Yes, build the Blender pipeline, but put Blender behind a decision tool, not in front of you.** Two things hurt you before: a 4-second shot took 5 hours, and it still missed. The tool to fix both is not a better prompt. It is a pipeline where:

1. You decide each shot by **looking** at options drawn from your own scene, not by describing it.
2. What you decide becomes a **locked contract**: subject, size, angle, lens, where the eyes sit, light. Nothing downstream may change it.
3. Blender builds that contract **exactly**. Any AI video step is then **checked against it** and reframed, or regenerated only when a crop can't fix it.

Text-to-video can't hold composition. PACE (arXiv 2609.19853) measured this: head height came out at 1.906× the target from words alone, and 0.955× with greybox control. Geometry is what holds a shot to your conviction.

**Feasible in a day?** Yes, for a 60–90 s piece with mannequins/greybox → styled frames. Rigged, lip-synced characters at final quality take longer. See §6.

## 2. What was built

Everything is in `dable/`. All of it runs offline except the Claude calls.

| Part | File | What it does | Verified |
|---|---|---|---|
| Geometry + camera solver | `blender/dable_bridge.py` (pure-Python half) | Shot size → frame height; elevation / camera-height levels; azimuth; lens; places the subject's eyes on the screen point you set; two-shot, over-the-shoulder (OTS), point-of-view (POV) and insert shots; 14 camera moves; light rig from mood + key direction | `tests/test_parity.py` |
| Same solver in the browser | `web/solver.js` | A line-for-line port, so the viewfinder and Blender frame the same shot | **103 shots, 0 mismatches** (95 in PR #1) with Python, including the eyes-land-on-the-screen-point check |
| Blender bridge | `blender/dable_bridge.py` | Add-on and CLI. Builds the greybox set and mannequins, one camera per shot bound to timeline markers (a playable animatic), keyframed moves and the light rig. Renders beauty, depth, lines (Freestyle), mask and normal passes | Run with bpy 5.3.1 (Cycles, CPU) |
| Real models over the greybox | same, `asset` field | Imports `.glb/.gltf/.fbx/.obj/.ply/.stl/.usd`, or downloads Poly Haven glTF by id. Fits it to the greybox box and sets it on the floor. Falls back to the greybox and says why | Test GLB placed exactly; Poly Haven code path **untested here** (host blocked) |
| Web desk (artifact) | `web/index.html`, `app.js`, `dable.css` | Stages Story · World · Blocking · Camera · Light · Deliver | `tests/test_web.mjs`, 28 checks pass (prototype 2) |
| Blender kit export | Deliver → "Blender kit" | A zip with `dable_scene.py` (bridge plus your plan embedded), `packet.json`, `prompts.md`, `camera_report.md` and `README.txt` | Kit exported from the browser, then built and rendered with bpy. **Blender's line pass lands exactly on the browser silhouette** |

| Camera report | Camera stage, Light stage, Deliver → "Camera report", `camera_report.md` in the kit | Per shot: frame range and timecode, lens with horizontal × vertical view angle, camera and aim-point position, height, pan/tilt/roll, height relative to the aim point, frame height at the subject, focus range (near/far/hyperfocal, CoC 0.03 mm) when depth of field is on, move distance, speed, pan, tilt and zoom. Light rig positions, watts, sizes, key:fill ratio, colour temperatures. Every number comes from the solver | Browser test checks every field and the kit file |
| Google and web search | References and model panels | Claude web search (cites what it read) plus one-click Google routes: Google Images, `site:` searches of shot.cafe / FilmGrab / Eyecannndy, cinematography breakdowns, YouTube breakdowns; for props, Sketchfab downloadable, Poly Haven, BlenderKit, Google "free glb/fbx/blend", and a product-photo search to feed image-to-3D; for characters, look and pose references. Drag any picture from Google Images into the pin box to keep it or to match its camera | Routes built and tested; Google itself opens in a new tab (the artifact's security policy blocks embedding outside images or calling Google from the page) |

**Prototype 2** ([`PROTOTYPE_2.md`](PROTOTYPE_2.md)) adds:
- characters that walk during a shot (`blocking`);
- `follow` and `pan_with` camera moves that keep the subject on its screen point every frame;
- frame-exact in-between frames, with parity checked at t = 0.25, 0.5, 0.75 (now **103 shots, 0 mismatches**);
- a Blender → Dable round trip: hand-placed cameras come back as locked `camera_override`, and moved props and people come back as new marks;
- a storyboard sheet and a real-time animatic (.webm).

Tests: `tests/test_blender.py` (13 checks, bpy 5.3.1) and `tests/test_web.mjs` (28 checks).

**Published app:** https://claude.ai/artifact/PX7MunsTJxepQuq2LR8bi6 (private to you).

### How the desk works (one contract, many views)

- **Story.**
  - Write or dictate the idea.
  - *Interview me*: Claude asks the 3/5/8 questions that most change the film. Any question about how something looks comes back as **pictures rendered from your scene** (show, don't ask).
  - *Ask me more* goes one level deeper. *Decide the rest* lets Claude fill the gaps.
  - *Build the plan* merges Claude's plan without touching anything you locked.
- **World.**
  - Time of day as a gallery of renders. Props as typed greybox pieces.
  - Per prop:
    - *Find models on the web* (Claude web search across Poly Haven, BlenderKit, Sketchfab, Fab, Smithsonian and NASA);
    - links to Google Images, Sketchfab, Poly Haven and BlenderKit;
    - a "Model file" field the Blender kit imports.
  - Place references from web search, plus pictures you drop or paste from Google Images.
- **Blocking.** Drag people and props on the floor plan. Drag the facing tick to turn someone. Every camera re-solves live. The 180° line is drawn, and Dable tells you which way the subject faces on screen.
- **Camera.**
  - Drag the ring in the frame to place the eyes.
  - *Show me* renders 3–6 options from your scene for size, height, where the camera stands, lens, framing and tilt. Click one to lock it.
  - *Find films with this shot* runs web search over shot.cafe, FilmGrab, Eyecannndy and breakdown articles, with sources listed.
  - *Match this* on a pinned still: Claude estimates the camera, then you pick from 4 renders of your own scene (its estimate, a longer lens, lower, higher).
- **Light.** Mood and key direction as galleries (front/butterfly, Rembrandt, split, edge), plus colour temperature and rim.
- **Deliver.**
  - Kit, packet and prompts downloads.
  - A per-shot prompt built from the plan (not written by AI) for any video model, a still restyle, frames-to-video, or Wan 2.2 VACE. It has a "generate one size wider" option.
  - A take checklist for any model that watches video (e.g. ChatGPT) or Claude on stills.
  - **Conform**: load a frame or clip, click eyes + neck/feet (or let Claude find them). Dable solves the scale, turn and shift that put them where the contract says. It previews the result, says whether a crop can fix it, and gives an `ffmpeg` line or a re-encoded `.webm`.
- **Locks.** Red dot = yours; dashed = Claude's proposal. The rail counts your locks per stage. Claude's merges never overwrite a red dot (tested).

## 3. The X factor (vs Higgsfield, CozyClay, PACE, Blender MCPs)

| | Higgsfield Blender add-on / MCP | Blender MCPs (official Blender Lab connector; mcp-for-blender) | CozyClay | PACE | **Dable** |
|---|---|---|---|---|---|
| Intent capture | prompt | chat | prompt + previs | typed spec | **interview + galleries from your scene** |
| Choices shown as | text | text | text | text | **renders of your blocked scene** |
| Locks your decisions | no | no | no | partly (spec) | **yes, field-level, survives every AI merge** |
| Exact camera solve | no | ad hoc scripts | basic | yes | **yes, parity-tested browser ↔ Blender** |
| Checks AI video vs geometry | no | no | no | stills only | **yes: measure, reframe, or regenerate** |
| Cost | credits | free | AGPL, free | MIT | free (your Claude plan) |

The gap nobody fills is the **closed loop**: choose by looking, then lock, compile exactly, verify and repair. Design Galleries (Marks et al. 1997) and preference-construction work (Slovic 1995; Koyama 2017/2020) explain why picking among rendered options beats describing: people don't hold a precise spec in their head, they recognise it when they see it.

## 4. The stack (mostly free)

| Job | Use | Cost | Why |
|---|---|---|---|
| Thinking, interview, search, vision | Claude via the artifact (`sample`, web search, images) | your plan | No API keys; you asked for "Claude native" |
| Previz, layout, cameras, passes | Blender 5.x + Dable bridge | free | Exact; scriptable; EEVEE for speed |
| Agentic Blender edits (optional) | Official Blender Lab MCP / Claude Blender connector (Apr 28 2026), or mcp-for-blender | free | Ad hoc edits once the scene exists. Dable's bridge is deterministic; MCP is for "make the railing rusty" **(release details from search, unverified)** |
| Props | Poly Haven (CC0), Blender 5.2 Essentials, BlenderKit free tier | free | Import straight into the kit |
| Props from a picture | Hunyuan3D 2.1 / TRELLIS.2 (MIT) / Meshy free (CC BY) | free tiers | Props only; see §7 |
| Rigging | Mixamo, AccuRIG 2, Rigify | free | Humanoids |
| Motion | Rokoko Vision (free video mocap), Mixamo library | free | Rough performance from phone video |
| Final pixels, exact | EEVEE / Cycles render of the beauty pass | free | 100% conformance |
| Final pixels, AI look | Wan 2.2 VACE / Fun-Control with Dable depth+lines (local GPU or RunComfy ≈ $0.99/h); Mickmumpitz "Blender to ComfyUI AI Renderer 2.0" for setup | free / cheap | Geometry-locked. Conventions: 16 fps, 4n+1 frames, depth with near = white, white-on-black lines |
| Hosted video, free | Google Flow free tier, frames-to-video | free tier | Start/end frames from Dable keyframes **(tier limits unverified)** |
| Paid alternatives | Luma Ray3.2 Modify, Runway Aleph 2, Kling motion control | paid | Video-to-video restyle of Blender renders |
| QA of takes | Dable checklist → ChatGPT (watches video) or Claude (stills); Dable Conform | free | |
| Edit | Blender 5.3 VSE (OTIO) or DaVinci Resolve (free) | free | |

**On ChatGPT Plus.** Per search results, Sora was discontinued in 2026 (announced 24 Mar), and GPT-6.3 Astra (11 Dec 2026) is a video and audio **understanding** model, not a generator **(both from search snippets, unverified at source)**. If that holds, that is why your 5-hour shot drifted: use Astra as the QA critic for the checklist, not as the camera.

## 5. Measured latency (this container: CPU only, software WebGL)

| Step | Time |
|---|---|
| Solve one shot (browser) | 11–17 µs |
| Solve all shots after any edit | 0.2–3.5 ms |
| Viewfinder frame | 1–4 ms |
| One gallery of 5 renders | 165–228 ms |
| Page load to 7 rendered thumbnails | ≈1.1–1.2 s |
| Blender, 1 shot × 3 passes, Cycles 12 samples (CPU) | 19 s |
| Blender, 1 shot × 5 passes, Cycles 12 samples (CPU) | 28 s |
| Claude calls | not measurable here; the app's top-right readout times every real call |

Latency choices in the app:
- Galleries are local renders, so there is no AI wait to see options.
- Interview and point-finding use the quick model tier. Answers stream, with a live character count.
- Search is only used on the three search buttons.
- Thumbnails render in an idle queue.

With a GPU, EEVEE previz is typically well under a second per frame **(general knowledge, not measured here)**.

## 6. Your one-day film, hour by hour (Blender + Claude + ChatGPT Plus)

| Time | Do | Dable stage |
|---|---|---|
| 0:00–0:45 | Write the idea, run 2 interview rounds, lock the beats. Aim for 60–90 s, 8–14 shots, one location, two characters | Story |
| 0:45–1:45 | Lay out the set from boxes; time of day by gallery; find 3–4 place references | World |
| 1:45–2:30 | Block people on the plan; check the 180° line | Blocking |
| 2:30–4:00 | Every shot: size, height, side, lens by gallery; drag the eyes; match 2–3 stills you love | Camera |
| 4:00–4:30 | Mood and key by gallery | Light |
| 4:30–5:30 | Export the kit. In Blender, swap hero props for Poly Haven or BlenderKit models; Mixamo-rig the two characters; pose or animate with Mixamo / Rokoko Vision | Deliver → Blender |
| 5:30–6:30 | Render passes for every shot (EEVEE). Play the animatic and fix timing | Blender |
| 6:30–9:00 | Final pixels. Either EEVEE beauty (safe), or restyle one keyframe per shot, then frames-to-video / Wan VACE with depth+lines, generating one size wider | Deliver prompts |
| 9:00–10:30 | Grade each take with the checklist (ChatGPT watches video). Conform the fixable ones; regenerate only the rest | Deliver → Conform |
| 10:30–12:00 | Cut in Resolve or the Blender VSE; sound; export | |

## 7. What happens inside image-to-3D (why "props, not faces")

Four generations:

1. **Score distillation** (DreamFusion 2209.14988; Magic3D 2211.10440). A 2D diffusion model grades renders of a 3D field. Slow, about 40 min–1.5 h per asset. Prone to "Janus" faces on several sides.
2. **Novel-view diffusion** (Zero-1-to-3 2303.11328, Zero123++ 2310.15110, MVDream 2308.16512, SyncDreamer, Wonder3D). Generate consistent views first, geometry second.
3. **Feed-forward reconstruction** (LRM 2311.04400: 500M params, ≈5 s; InstantMesh; LGM; TripoSR 2403.02151, under 0.5 s, MIT; SF3D adds UVs and "delighting"; SPAR3D adds a point cloud for the back).
4. **Native 3D latent diffusion, today's state of the art:**
   - 3DShape2VecSet latent; CLAY → Rodin.
   - Hunyuan3D 2.0/2.1 (2501.12202, 2506.15442): a flow DiT for shape, then "Paint" for texture. 3.3B + 2B params, about 29 GB of VRAM end to end.
   - TRELLIS (2412.01506) and TRELLIS.2 (2512.14692, 4B, MIT): sparse structured voxel latents decoded to Gaussians or meshes; TRELLIS.2 handles open, non-manifold surfaces and outputs physically based (PBR) materials.
   - Also: Step1X-3D, Direct3D-S2, SAM 3D Objects (2511.16624), which also predicts layout.

The pipeline inside Hunyuan3D-2.1, read from its code:

> image → DINOv2 tokens → flow-matching DiT on a shape latent → signed-distance field (SDF) → marching cubes → mesh → UV unwrap → multiview PBR diffusion from 6 rendered views → bake into UV → inpaint unseen texels → GLB.

The failure modes follow from that design:
- **The hidden side is guessed.** Hunyuan3D-2.1's bake weights the front view 1.0, the back 0.5 and the sides 0.1.
- **Thin or open parts break**, because of watertight-SDF training.
- **There is no metric scale.**
- **Lighting gets baked into the albedo.**
- **The topology is dense and unfriendly to rigging.**

So Dable treats every generated model as a **prop that must fit a box you already placed**. The bridge rescales it to the box and sets it on the floor, so blocking and cameras never move. Use rigged human bases (Mixamo, AccuRIG) for characters, not image-to-3D. Related: HoloCode (2612.11499, Dec 2026) has a vision-language model write Blender layout code, then fetches or generates objects into it. That independently validates "layout first, assets bound later".

## 8. Sculta: path-breaker?

**Not yet.** `wrong-nebula/sculta` (Rust, GPL-3.0, ≈26.6k stars since 2 Dec 2026, v0.4.7) is a hard-surface constructive-solid-geometry (CSG) modelling engine that agents drive. It does not sculpt, uses no ML, has no paper, and was largely written with AI help. The stars reflect a viral launch, not a new method.

Worth borrowing, and Dable does:
- name-based selectors (every Dable object and person has a stable id);
- strict validity checks with rollback (the packet is normalised before it can reach the solver; Blender falls back to the greybox on any asset error);
- short text summaries of changes (the slate line and the camera readout);
- a small tool surface.

Don't build on it.

## 9. Honest limits

- **Untested here:**
  - real Claude calls inside the published page (the logic was tested against stand-ins with the same shapes);
  - Poly Haven auto-download (host blocked in this container);
  - Blender versions other than 5.3;
  - EEVEE renders (this container has no GPU; Cycles CPU was used).
- **Mannequins are previz.** Final characters come from Mixamo/AccuRIG rigs posed to the same marks. The bridge does not yet retarget Mixamo animation onto marks.
- **Walking is a slide.** Prototype 2 moves a mannequin from mark to end mark with eased speed and no walk cycle. Walks are straight lines, one per shot; where a character ends does not carry into the next shot. The light rig stays where the shot starts.
- **Web search results** are Claude's; the page shows the sources and only links `https://` URLs. Pictures from Google Images must be dropped or pasted in: the artifact frame cannot load remote images.
- **Conform needs both points.** The `ffmpeg` line is exact without rotation; with rotation, use the in-browser export.
- **Pinned pictures** live for the session; the plan, answers, references and locks are saved.

## 10. Sources

- **Camera control and cinematography:** Blinn 1988; Gleicher & Witkin 1992 (through-the-lens camera control); Drucker & Zeltzer 1995; He, Cohen & Salesin 1996 (Virtual Cinematographer); Christie et al. 2008; Lino & Christie 2015 (toric space); Jiang et al. 2020; E.T./DIRECTOR 2024.
- **Choosing by looking:** Marks et al. 1997 (Design Galleries); Talton 2009; Brochu 2010; Koyama 2017/2020; Slovic 1995; GATE (2310.11589); Hahn et al. (2412.06771); Adaptive Prompt Elicitation (2602.04713); "Beyond expert users" (2606.30863); ProactGen (2610.22608); STaR-GATE; TO-GATE.
- **Controlled generation:** ControlNet (2302.05543); MotionCtrl; CameraCtrl; VACE (2503.07598); Diffusion as Shader; CineMaster; GEN3C; Uni3C; PACE (2609.19853, StudioPiLabs/pace-core).
- **Agents and previz:** LayoutGPT; SceneCraft; BlenderAlchemy; Holodeck; VideoDirectorGPT; FilmAgent; Mind-of-Director; StoryBlender (2604.03315); FilmFlow (2610.30753); PrevizWhiz (2602.03838); CineAssist (2611.07377); HoloCode (2612.11499).
- **Film theory and shot data:** Bordwell 2002; Cutting 2010; Cutting & Armstrong 2016; Rooney & Bálint 2018; Benini 2022; MovieShots (2008.03548); CineScale/CineScale2; ShotBench (2506.21356: vision-language models below 60% on shot recognition, which is why Dable has you confirm Claude's still-matching by picking from renders); CineTechBench; CameraBench.
- **Image-to-3D:** the papers cited in §7, plus code read in microsoft/TRELLIS, microsoft/TRELLIS.2, Tencent-Hunyuan/Hunyuan3D-2 and Hunyuan3D-2.1, and 3DTopia/OpenLRM.
- **Lighting vocabulary:** high key 1:1–2:1, low key ≥ 8:1; Rembrandt key at 45–60°, split at 90°, butterfly at 0° (raised 30–45°), rim at 135–180°.
- **Reference sites (linked, never hotlinked):** shot.cafe, FilmGrab, Eyecannndy. ShotDeck is paid and needs a login.
