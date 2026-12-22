# WZ-3 : 잔열 (RESIDUAL HEAT) — Art Direction

> Owned by Visual Lead. UI and Audio should align to the palette, tone and motion rules here.
> One-line brief: **a cold military FLIR drone feed staring at a hot, desperate last stand — white-hot bodies on blue-black asphalt, cut by restrained red targeting marks.**

## 1. Mood & references

- Overhead **thermal / FLIR drone camera**, not a cartoon zombie game. Clinical telemetry vs. visceral body horror.
- Reference: `reference.png` — grainy charcoal ground, blazing white human shapes that merge into masses, sparse red reticles / dotted trackers, thin circular HUD reticle, horizontal scan texture.
- Tone words: cold, clinical, grainy, hopeless, urgent. Copy is Korean-first with terse English technical microcopy (`THERMAL OPTIC`, `BRUTE`, `K-01`, `LZ-3`).
- The world is **dark and low-saturation by default**. Heat (white) and threat (red) are the only things allowed to be bright. Contrast is the whole game.

## 2. Palette

| Token | Hex | Use |
|---|---|---|
| `--wz-void` | `#05070a` | canvas base fill, deepest shadows, post vignette edge |
| `--wz-bg` | `#0b0f14` | base ground, north dead-zone |
| `--wz-asphalt` | `#12171d` | asphalt slabs, road |
| `--wz-concrete` | `#1a2129` | yard pad, wall body base, crates |
| `--wz-steel` | `#28313b` | wall plates, metal ribs, generator, poles |
| `--wz-cold-haze` | `#3d4c5a` | cold fog, distant debris, far limbs, secondary labels |
| `--wz-mid` | `#7e8587` | cool thermal residue, fading corpses, dust |
| `--wz-warm-gray` | `#c9c7bd` | body extremities / inner hot core (rig) |
| `--wz-hot` | `#f2f0e6` | primary silhouette white (rig) |
| `--wz-hot-peak` | `#fffdf4` | muzzle cores, flares, strike flash, player highlight |
| `--wz-red` | `#ff3b30` | **threat/alert only**: elite/brute brackets, aim-on-target, breach, low HP, warnings |
| `--wz-red-deep` | `#c41e1e` | breach glow, red vignette pulse, danger bars |
| `--wz-red-dim` | `#7a1616` | red scan rings, dim alarm haze |
| `--wz-amber` | `#ffb054` | fire / lure / repair / orbital strike / wall bar at mid HP |
| `--wz-amber-dim` | `#a8682a` | faded hazard striping, warning paint |
| `--wz-iff` | `#a9d6e2` | friendly IFF tags (very sparing, ~0.7 alpha) — the only cool accent |

Rules:
- Red is **information**, never decoration. If something is red, it is dangerous, targeted, broken or dying.
- Amber is **heat events** (flare, repair, orbital strike, fire). Not used for ordinary bodies.
- Wall integrity bars: `#f2f0e6` (>60%) → `#ffb054` (25–60%) → `#ff3b30` (<25% / breached).
- No purple, no green, no saturated blue fills. Background luminance stays roughly in the 5–25% range so `#f2f0e6` bodies read instantly.

Suggested CSS variables for UI (optional, keep these names in sync): `--wz-void:#05070a; --wz-bg:#0b0f14; --wz-panel:#12171d; --wz-line:#28313b; --wz-mid:#7e8587; --wz-text:#e8e6dd; --wz-hot:#fffdf4; --wz-red:#ff3b30; --wz-amber:#ffb054; --wz-iff:#a9d6e2`.

Typography (UI): condensed uppercase telemetry, monospace/tabular numerals for anything numeric; Korean in a clean sans (`Pretendard`, `Malgun Gothic`, `Apple SD Gothic Neo`). Canvas diegetic labels use the system mono stack at 9–11px, uppercase, with a dark stroke halo for legibility over bright bodies; UI adds tracking on top.

## 3. Composition — the 1920×1160 checkpoint

- **North (y < 523): the dead zone / approach band.** Almost-black asphalt, blotchy cold patches, craters, scorch marks, dead trees, leaning lamp/utility poles, sagging cables, wrecked vehicles (incl. one in the visible approach band and one deep north), broken jersey barriers, dropped crates, rebar and debris clusters. Faded painted **quarantine line** across the approach (`y≈430`, `QUARANTINE LINE` / `통행 금지 // NO CROSSING`, south-pointing chevrons) tells the story of the failed checkpoint. Five recessed **heat vents** (`NORTH_VENTS`: steel grate, cold rim glint, baked warm residue, faint live steam/ember wisps from `fx.js`) keep the top half alive before bodies arrive. Spawn band is `y≈270–360` (`WORLD.spawnY + spawnJitter`). Everything stays low-contrast so white silhouettes pop.
- **Center (y 522–558, x 170–1750): the barricade.** A heavy improvised wall across the middle: concrete base + welded scrap plates, vertical ribs/braces, rivets, faded yellow/black hazard chevrons on the south face, sandbag clusters and floodlight posts. It must look *built by exhausted people*, dense and directional. Five segments with visible seams. Casts a soft shadow south.
- **South (y > 557): the survivor yard.** Slightly lighter concrete pad and a service road (`y≈780–930`) with worn dashed lane paint, tyre marks, cracks, hazard-striped keep-clear edge. Generator + cable runs (west), sandbag nests, ammo crates, fuel drums, floodlight tripods, an old truck silhouette by the road. **Extraction pad `LZ-3`** at the south-east (painted helipad circle, big worn `LZ-3` lettering, chevrons and hazard ticks) — the one piece of painted hope in the frame.
- Scenic props never collide with gameplay and stay low-contrast (luminance below the thermal mid-gray) so entities always win.
- Menu framing: camera ≈ `(960, 468)` with `zoomScale ≈ 1.13` (slightly tighter than 1.0 so bodies read large) and slow horizontal drift; wall sits just below vertical center, the glowing swarm fills the upper half beyond it, survivors and checkpoint pad in the lower half. No gameplay markers are drawn in the menu. 1280×720-safe plus 1440×900 breathing room; the DOM title overlay sits on top of the live diorama.
- Gameplay framing (Round 2, QA-R1-03/04): `zoomScale` baseline **1.12** → logical camera zoom **≈1.26 at 1440×900** (fit 1.125) and **≈1.12 at 1280×720** (fit 1.0). With 28→64 bodies alive it eases out to 1.065 (−0.055 max), a live strike takes another 0.03, clamp `[0.94, 1.15]`. Follow = player + up to 150px aim lookahead (weighted ×0.5) + **north bias −28 world px** + drift toward nearby south-side threats / flare / strike. **Wave-start establishing bias** adds −58 px (−84 on 16:9 short viewports) that ramps in ~0.12s and eases out between 2.8s and 4.4s: view top ≈273 at 1440×900 / ≈287 at 1280×720 covers the 270–360 approach band, player ≈72% / ≈78% of height; once settled the player sits at ≈65–67% screen height (clear of bottom HUD), wall at ≈30–43%, view top ≈317–351. LZ-3 and the service road sit in the south-east quadrant.

## 4. Thermal rendering pipeline (renderer.js)

1. **Background pass** — baked 1.5× offscreen world (ground + south of wall) and a separate baked wall layer; dynamic breach gaps, damage cracks, hit/repair flashes and pulsing breach beacons drawn live.
2. **Scorch decals** — dark additive-free scorch marks under entities (strike craters, fade over time).
2b. **CRT raster on cold layers only (Round 2 / QA-R1-02)** — the strong 4px scanline tile (`row alphas 0.24 / 0.08 / 0.02 / 0`, CSS-pixel aligned) is composited **after the background, wall and decals but BEFORE the hot layer and bloom**. Silhouettes, bloom, tracers and markers are drawn on top and never receive this pass, so bodies read as solid white-hot shapes.
3. **Hot layer** — transparent offscreen buffer (CSS resolution × DPR-hot ≤ 1.5, area-capped at ~2.3 MP) holding *only* hot things in world space: corpses (cool, dimmed ~⅓ in the buffer so living bodies stay hotter), flare pool (amber-white), infected, survivors. Rig functions draw opaque/near-white shapes; renderer never adds outlines inside the hot layer.
4. **Bloom** — the hot buffer is composited sharp onto the main canvas (`lighter`), then two downsampled blurred copies are laid over it (`lighter`): a wide halo at ⅓ res (`blur 3.8px`, alpha ≈ 0.94) and a tight halo at 1/1.7 res (`blur 2px`, alpha ≈ 0.42). If canvas filter time stays high, bloom auto-falls back to an unfiltered multi-offset upscale ("soft" mode); the scanline pipeline is identical in both modes. Silhouettes must stay *sharp* — bloom is a halo, never a smear.
5. **FX pass** — additive world-space particles/tracers/rings on the main canvas, plus low-alpha smoke/dust (vent steam, wall-hit dust, wall-break smoke).
6. **Markers pass** — crisp CSS-pixel hairlines, 1px, world-anchored: reticle, brackets, IFF tags, wall bars, interact arcs, strike designator, edge chevrons. Markers are never scanlined.
7. **Post pass** — faint CRT raster cohesion pass over everything (tile `row alphas 0.15 / 0.045 / 0.01 / 0`, global alpha **0.30 play / 0.32 menu** → ≈**4.5% / 4.8% peak luminance ripple**, measured median **5.0–5.9%** incl. grain/roll bar; hard rule: bodies must stay ≤ 8% ripple), animated grain, moving soft roll bar, vignette, occasional horizontal tear/glitch bursts, wave-start interference sweep, wave-clear cool sweep, low-HP red edge pulse, hit flash.

All post effects stay below the DOM HUD, so UI text is never blurred or scanned. Never use CSS filters on the canvas; never use `shadowBlur` in loops.

### Scanline rule (Round 2, QA-R1-02)
- **Strong raster = cold layers only** (before hot layer + bloom). **Top pass = barely perceptible cohesion only**: peak luminance ripple across a solid `#f2f0e6`/`#fffdf4` body must stay **≤ 5–8%** at 1× in both menu and gameplay, filter and soft bloom.
- Never draw a full-strength scanline tile after silhouettes/bloom again — it produces the "venetian blind" bodies QA flagged. If a future pass needs more CRT, add it to the background raster (Pass A.6), not the post pass.
- Rig-internal shading (far limbs `#b9b8ae`, dark stump notches) and transient FX dust are allowed to vary luminance inside a body; the scanline contribution itself is capped by the numbers above (`SCAN_TOP_ROWS` × `SCAN_TOP_ALPHA_*`).

## 5. Silhouette rules (rig + renderer)

- Bodies are **white-hot masses**: `#f2f0e6` fills/capsule strokes, `#c9c7bd` for far limbs/extremities, slight gray inner variation. Brutes are bigger, denser, slightly hotter (peak white). Elites read as white plus renderer brackets.
- Limbs must attach and merge; missing limbs end in ragged, twitchy stumps. Claws/fingers are thin tapered strokes. No black outlines, no facial detail, no textures.
- Corpses cool down: drawn by `drawCorpse` in dark-to-mid gray, fading into the asphalt.
- Player/survivors are the only silhouettes with clear **weapon shapes** (carbine, shotgun, long rifle). Player sits on top of the draw order and gets the brightest halo.
- Overlap is good: a crowd of white bodies merging into a bright mass near the wall is the signature image. Keep the ground around them dark so the merge reads.
- Menu diorama: ~26 demo bodies pressing and climbing at the wall, slow shambling variation, active bloom, heavier grain; no gameplay brackets/HUD markers.

## 6. FX rules (fx.js)

- Every pulse is **heat**: white core → amber edge → cooling gray. Blood/impact bursts are white-gray thermal droplets, **never red** (red is reserved for player hurt / alarms / warnings).
- Tracers: hot white core line with a short fading tail, life ~0.08–0.15s. Shotgun = fan of thin pellets. Squad weapons slightly dimmer/cooler than the player's.
- Muzzle flash: 1–2 frame warm star + small ground glow. Dry fire = tiny gray tick, no flash.
- Impacts: white flash + 3–8 thermal droplets + short sparks; heavy hits add a bigger burst. Kills leave a larger splash that cools quickly.
- Wall: hit → concrete chips, dust puff, sparks, wall flash. Break → jagged gap, 15–25 dark chunks, billowing dust, sparks, red alarm pulse + camera shake + glitch. Breached gaps keep a slow red beacon and occasional embers while open.
- Flare/lure: amber-white heat pool, rising embers, ignition ring, slow expanding heat rings, subtle radius ring.
- Orbital strike: designator (red/amber ring, rotating ticks, shrinking timer ring, scan sweep), converging particles, then full shockwave (white flash ring + amber ring), big glow bloom, embers, scorch decal, camera shake, screen flash and tear.
- Revive/heal: cool-white pulse ring + upward motes. Upgrade chosen: cool pulse around the player. Squad down: brief red ring; marker persists. Infected attack: restrained red claw slash + tiny red glow. Shove: cool arc wave + dust. Wave clear: cool blue-gray horizontal sweep (no particles).
- Ambient: north-field vents (`NORTH_VENTS`) emit faint gray steam puffs and tiny warm motes when in view (baked heat residue under them); sparse dust motes drift through the camera view. Purely scenic, bounded by the shared particle pool.
- Every pool is bounded (particles ≤ 900, tracers ≤ 64, rings ≤ 72, decals ≤ 12). FX are deterministic-ish (internal seeded PRNG), purely cosmetic, reset on `run_start`, cleared on entering the menu.

## 7. Markers & HUD overlay motifs (canvas)

- **Reticle**: at `game.aimX/aimY` — thin ring + 4 ticks + center dot; cold gray-white normally. When hovering a living infected it flips to `--wz-red` with a rotating dashed ring, diagonal ticks and a `TGT` micro-label. Never a big crosshair.
- **Threat brackets** (restrained): only elites/brutes get red corner brackets (`BRUTE` / `ELITE` micro-label + tiny HP pips); climbers/crossers/smashers get a small pulsing red chevron `^`; the aimed target gets a red tick ring. Nothing else is bracketed.
- **IFF tags**: tiny cold chevron + callsign above player (`K-00`) and squad (`K-01..K-03`, from `s.callsign`) with a 1px micro HP bar; downed shows `DOWN`. Low alpha so the bodies stay the stars.
- **Wall bars**: thin segment bars just south of the wall (world `y = wall + 34`, below pressed bodies), numeric `%`, `S1..S5`, hit flash, repair pulse, red flashing `봉쇄` on breached gaps.
- **Interact ring**: arc around `player.interact.x/y`, progress 0–1, `E` key cap + `REPAIR/REVIVE n%` label, cold-white for revive, amber for repair.
- **Strike designator**: radius ring, rotating dashed tracker, scan wedge, shrinking timer ring, corner ticks, `ORBITAL LANCE T-n.n` label, incoming vertical lance streak in the last 0.5s.
- **Edge chevrons**: small red chevrons on the viewport border pointing at off-screen south-side threats (max 5 + `+N` count).
- DOM HUD motifs (UI Lead): thin 1px rules, tiny uppercase tracking labels, tabular numerals, corner brackets, dotted leaders, telemetry strips (`WZ-3 // THERMAL OPTIC // LIVE`, compass ticks). Panels should be translucent dark glass (`rgba(8,11,15,0.55–0.75)`) with hairline `#28313b` borders, no chunky rounded cards, no drop shadows, no bright accent colors beyond red/amber. Title overlay should sit over the canvas with generous negative space; let the swarm show.

## 8. Motion & post

- Camera shake: decaying trauma from wall breaks, strike, heavy wall hits, nearby player hurt, shotgun blasts. Translation only (keeps aim consistent: `camera.screenToWorld` always uses the rendered, shaken frame).
- Glitch/tear bursts: short (0.15–0.4s) on wave start, wall break, strike, heavy damage, defeat/victory. Wave start also gets a quick vertical interference sweep; wave clear gets a cool horizontal sweep.
- Low HP (<42%): red edge pulse synced roughly to heartbeat; stronger below 20%.
- `prefers-reduced-motion`: camera shake ×0.25, glitch amplitude ×0.3, no continuous camera drift (menu still), grain slightly reduced; scanlines/readability remain.
- Subtle, never nauseating: no rolling full-screen rotation, no heavy blur on the HUD, no strobe faster than ~3Hz.
- Ground paint is slightly desaturated vs Round 1 (hazard stripes/road dashes muted ~15–20%, puddles less blue) so amber/red stay reserved for heat events and threats (QA P2).

## 9. Do / Don't

**Do**
- Keep ground dark, desaturated and textured; let silhouettes and bloom carry the frame.
- Keep bloom soft around bodies while the body core stays crisp.
- Use red only for threats, targeting, breaches and lethal warnings; use amber for heat events.
- Keep the center of the screen gameplay-clear; canvas markers are thin and sparse.
- Cull off-screen entities and particles; bound every pool; reuse sprites/patterns.
- Make the world feel like a real checkpoint: barricade, generator, sandbags, crates, road, LZ-3.

**Don't**
- Don't paint bodies, blood or gore red; don't use red decoration.
- Don't add outlines, drop shadows or cartoon colors to silhouettes.
- Don't blow out the whole frame with bloom, constant flashes or thick HUD chrome.
- Don't draw DOM-style HUD panels on canvas (UI owns panels); only diegetic world markers.
- Don't use external images, fonts, CDNs or runtime network calls.
- Don't mutate game state from render/FX; don't let FX affect simulation.
