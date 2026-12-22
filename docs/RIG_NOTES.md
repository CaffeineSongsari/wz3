# RIG NOTES — `src/game/rig.js`

Owner: Procedural Rig / Silhouette Animation. Everything here is implemented in `src/game/rig.js` only.

## Exports (stable, per ARCHITECTURE §9b)

| Export | Purpose |
|---|---|
| `initRig(inf)` | Idempotent seed/lazy init of `inf.rig`. Tolerates missing/partial `inf`, `body`, `seed`, `rig`. Replaces a foreign/stale `inf.rig` (checked by `rig.__rig === 3`). |
| `updateRig(inf, dt, mode)` | Advances pose simulation and writes the local-space pose into `inf.rig`. `dt` is sanitized (NaN/negative → 0, clamped to ≤ 0.05 s). `dt = 0` still recomputes a valid pose. |
| `drawInfected(ctx, inf, now)` | White-hot infected silhouette. World coords; only `save/translate/rotate/restore`. No `filter`/`shadowBlur`. If `inf.rig` is missing it lazily inits + poses. `now` is ignored (pose lives on `inf.rig`). |
| `drawSurvivor(ctx, s, opts)` | Player/squad silhouette + weapon. `opts = { now, isPlayer, weaponId, weapon, state, vx, vy }`; reads `s.x/y/angle/radius/seed/walkPhase/weapon/weaponId/state/isPlayer`. `state`: `'active'` / `'downed'` (also draws dim collapsed for `'dead'`). |
| `drawCorpse(ctx, corpse, now)` | Cooling dark corpse silhouette (`#6c7473 → #30383a`, dims + fades over `t/ttl`), splayed limbs/stumps, dim residual core/embers. Uses `corpse.body` / `type` / `scale` / `seed`; ignores `corpse.rig`. |

No other files were modified. No runtime dependencies beyond `core/math.js` and `core/rng.js`.

## Pose model (`inf.rig`)

- All coordinates are **body-local pixels**: `+X` = heading (`inf.angle`), `+Y` = right/near side; `-Y` (left) is the "far" side, drawn first and dimmer. `R` already folds in `inf.radius`, `inf.scale` (compressed) and a per-archetype `size`, so drawing never scales by `inf.scale` again.
- 5-node spine `rig.sp[10]` (hip → neck) with soft lateral spring (`rig.sway/swayV`), lean spring (`rig.lean`), turning lag, mode arch/wave/crouch/lunge; body `spine` value scales writhe amplitude.
- Limbs: 2-bone IK (`solveIK`) with hand/foot targets softly followed (≈40 ms damp) so mode changes and twitches don't snap. Far/near shoulders and hips are anchored off the spine nodes; knees bow outward per side (`bend = -side`), elbows outward (`bend = +side`).
- Missing limbs (`body.leftArm/rightArm/leftLeg/rightLeg <= 0`) draw a ragged cauterized stump (`stubLen` ≈ 0.56 R arms / 0.54 R legs): white-hot flared sleeve → opaque **charcoal core** filling the last ~half of the stump (reads as a recessed/charred crater, survives bloom) + deep split → dim cool-tissue torn flaps and two twitching nubs. Nubs/flaps convulse faster on `twitchKind 4`, stagger, and idle. See "Round 2" below for the limb-loss asymmetry rules.
- `body.bulk`, `body.limbThickness` (optional extra field) and archetype modifiers scale thickness; `body.torso/head/jaw/claw` scale proportions. Seeded L/R length jitter ±12 % (`rig.asym`).
- Eeriness: 3–4 two-segment hooked fingers with brighter tips (4 for brutes/stalkers or large `claw`), split-maw jaw (two tapered mandibles + inward fangs; opens 0..1.15 with lunge/attack/smash/roar), shoulder tilt + swing, neck bend toward `anim.lookAngle`, seeded micro-tremor, and an LCG-driven twitch scheduler (`head flick / shoulder jerk / jaw snap / shiver / stump convulsion`).
- Hot palette (`#fffdf3` body) for `isBrute`, `isElite`, `spec.tint` brute/elite, or `tier >= 3`; otherwise `#f4f1e6` body / `#e5e2d7` near limbs / `#b9b8ae` far limbs.

## Mode handling

`mode` arg > `inf.anim.mode` > derived from `inf.state` / `inf.vx,vy` / limbs. Physical remaps: `walk|run` with 0 legs → `crawl`, with 1 leg → `hop`; `hop` with 0 legs → `crawl`.

- `walk` lopsided shamble (seeded short/dragging leg), dominant arm reaching with splayed claws.
- `run` leaning, rapid cadence, both arms reaching. Archetype cadence: brute ×0.58, runner/stalker ×1.12.
- `crawl`: 2 arms alternate reach/pull; 1 arm (one-arm crawler) full stroke with body lurch; 0 arms + 0 legs = worm S-wave/peristaltic surge; 0 arms + legs (armless) = hitched leg-paddling drag.
- `hop`: 1 leg, body surge + wobble. `hopper` type = balance arm(s) flung wide; `tripod` type = both arms as alternating knuckle crutches.
- `climb`: arms reach past the head alternately, legs scramble behind; works with any limb set.
- `flare`: both arms extended toward hot point, fingers splayed + trembling; body shivers.
- `attack`: uses `anim.attack` (0→1 wind-up): coil/rear back with claws raised → lunge + cross-body swipe → extended follow-through. Falls back to a small procedural coil if `attack` is absent.
- `smash`: **impact at `anim.attack = 1.0`** (matches `infected.js`: progress 0→1 while `smashWinding`): arms rise overhead/rear back 0→0.55, slam forward-wide 0.62→1.0; if `inf.smashImpactPulse > 0` and `attack` reset to 0, the slammed pose is held while the pulse decays (0.2 s follow-through). Falls back to a 1.45 s loop if no attack value.
- `stagger`: recoil back, arms flail, legs scramble, settles exponentially (`modeT`).
- `idle`: low ready stance / twitchy micro-motions; legless bodies writhe or prop on arms.
- `dead`: static collapsed pose (renderer normally skips dead infected; corpses are drawn by `drawCorpse`).

## Survivors

- Visual scale: `R = radius × 1.12` (squad) / `× 1.18` (player, plus +6 % torso/shoulder width) so armed humans read at 1×; hitboxes untouched.
- Proportions: `L = 1.76 R`, torso half-width `0.68 R`, shoulders `±0.94 R`, helmet `0.46 R`, hips `±0.46 R`, wide staggered combat stance (legs bow outward via `solveLeg`), support arm long & trigger arm short (both 2-bone IK to grip/handguard).
- Draw order puts the helmet/head **on top of the rifle line**: pack → torso → shoulders/neck → support arm → weapon → trigger arm + hands → helmet; the gun rides the near (right) side at `y = +0.52 R`.
- Weapons (bold silhouettes, point `+X`): `carbine` (compact receiver, short handguard, stubby barrel, mag, top sight), `shotgun` (`shot`/`BR-12`/breacher → chunky stock, wide barrel + tube, fat pump, muzzle band), `rifle` (`rifle`/sniper/long → long thin barrel, scope tube + objective lens, brake, long mag). Unknown → carbine.
- Gait from `s.walkPhase` (×2π) or velocity (`opts.vx/vy`, `s.vx/vy`), blended with the combat stance; otherwise breath bob only.
- Player identity (beyond renderer K-00 marker): hotter palette (`#fffef6`), biggest silhouette, large rounded rucksack with seam, tall curved whip antenna with bright tip, shoulder radio stub antenna, armored collar bar, helmet crest ridge. Downed: crumpled sideways spine, bent/splayed limbs, helmet, dropped weapon, slow `now`-driven twitch + breathing, dimmer cool-white. Timestamps `> 1e5` are treated as milliseconds.

## Corpse

Collapsed twisted spine, splayed arms/legs via IK from the limb config, stumps for missing parts, slack jaw, dim inner heat core + dying embers. Fresh corpses are brighter gray (`#6c7473`, alpha ≈ 0.8); by `t/ttl → 1` they darken to `#30383a` and alpha ≈ 0.1, fading out over the last 14 % of `ttl`. Works with partial corpse objects.

## Verification done (temp harness outside repo, Playwright + Chrome)

- Visual sheets at 1×–5× of all 11 real `ARCHETYPES` (via `createInfected`) in walk/run/crawl/hop/climb/smash/attack/flare/stagger/idle, plus strips over time (gait cycles, hopper balance vs tripod crutches, worm undulation, brute slow stomp, stagger settle, smash sweep 0→1).
- Survivors (player/squad × carbine/shotgun/rifle × active/walking/downed), corpse age strips, 100-infected crowd and 57-infected staged live run inside the real game (`index.html`) with the real renderer: 60 fps headless, 0 console errors/warnings, `rig.poseReady` + finite pose on all live entities.
- Node fuzz: 15 body variants × 11 modes × 240 frames with dt = 1/60, 0, 0.5, 5, negative, NaN → no non-finite values; determinism same seed identical / different seed differs; `initRig` idempotent; 200k-frame run bounded (phase wrapped, constant keys); fallback mode derivation without `anim`.
- Hostile browser inputs (null ctx/inf, bare objects, stale rig, NaN fields, missing opts, ms timestamps): no throws, no console errors, ctx state fully restored (`save/restore`).
- Perf (headless Chrome, 100 mixed infected): `updateRig` ≈ 0.3–0.5 ms, `drawInfected` ≈ 1.7–2.7 ms per frame total.

## Round 2 — QA-R1-03 fixes (limb-loss reads, survivor/player identity at 1×)

Only `src/game/rig.js`, this file and `docs/screenshots/round2/rig_*.png` were touched.

**1. Limb-loss legibility (infected)**
- Stump length raised to ≈ 0.56 R (arms) / 0.54 R (legs); guaranteed minimum stump width `max(w1, 0.26 R)`.
- Stump drawing repainted as: white-hot flared sleeve → **opaque charcoal core** filling the last ~half of the stump (`#4b514e`, hot `#555b57`) with a near-black split line (`#2b302e`) and a white rim left around it → dim "cool tissue" torn flaps + two twitching nubs (`#c9c6ba` / `#9b9a90`, hot variants slightly brighter). The dark core is a painted thermal shape (not a cut-out), so bloom no longer fills the stump end back in.
- Limb-loss asymmetry per update (`rig.dropArmL/R`, `rig.dropLegL/R`, `rig.missL/R`, `rig.missingLean`):
  - missing-arm side: shoulder anchor pulled in 38 % and rotated back 0.26 R; torso edge narrows up to 22 % on that side (`rig.swL/swR` drive the torso polygon edges independently); spine leans toward the damaged side (`0.085 u + 0.05 sin(πu)` × R) and arches;
  - missing-leg side: hip anchor pulled in 32 %, shifted back 0.17 R, hip height/edge narrows up to 15 %;
  - legless bodies also get a narrower pelvis (×0.80) so crawlers / one-arm crawler / worm read as torso-drag silhouettes; both-arms-missing bodies hunch evenly (`armlessBal = 0.62`) instead of leaning to one side.
- Real body masks respected exactly (presence still only from `body.leftArm/rightArm/leftLeg/rightLeg > 0.02`; no archetype hard-coding of limb presence). Crawler (2 arms, 0 legs), one-arm crawler (1 arm, 0 legs), worm (0/0) and armless (0 arms, 2 legs, hitched leg-paddle crawl) remain distinct.
- Visual presence bump via archetype `size` only (hitboxes unchanged): crawler ×1.10, one-arm crawler ×1.12, worm ×1.08, hopper ×1.08, armless ×1.05, tripod ×1.05, one-arm ×1.04, runner ×1.06, stalker ×1.02.
- `solveLeg()` now picks the IK bend so the knee always bows outward (toward the body side) whether the foot is ahead of or behind the hip — fixes knock-kneed leading legs in walk/run and in the survivor stance.

**2. Survivors as armed humans**
- Effective visual scale +12 % (squad) / +18 % (player) with broader torso (half-width 0.68 R) and shoulders (±0.94 R), wide staggered IK stance with clearly bent legs, hips ±0.46 R.
- Gun moved to the near side (`yc = +0.52 R`) so it no longer covers the head; helmet drawn **on top** of the weapon with visor brim. Support arm drawn along the chest to the handguard (dim tone), trigger arm bent at the elbow.
- Weapon silhouettes enlarged/thickened: carbine compact (~3.4 R) with top sight + mag; shotgun chunky (~3.4 R, fat stock/receiver, twin barrel+tube, wide pump, muzzle band); rifle long (~3.9 R) with scope tube, objective lens, brake, long magazine.
- Player identity beyond K-00: hottest palette, largest body, big rounded rucksack with seam, tall curved whip antenna with bright tip, shoulder radio stub, armored collar bar, helmet crest ridge. Squadmates keep a small back pouch.
- Downed pose rebuilt for the new proportions (same visual scale, crumpled spine, splayed legs, one arm flung/twitching, dropped scaled-down weapon, dimmer palette).

**Round 2 verification (temp Playwright harness + real game `index.html`, outside repo)**
- Harness compare sheets: pre-Round-2 `rig.js` snapshot vs current, same seeds/poses/zoom (real `ARCHETYPES` row at 1.12×; survivors at 1.0× and 1.12×).
- 5× stump close-ups (crawler, one-arm crawler, worm, hopper, one-arm, tripod), climb set, smash/attack sweeps, corpse age strip, 100-infected crowd.
- Real renderer/game after Visual Lead's scanline + zoom update: staged 21-infected showcase in `playing` phase with live HUD at 1440×900 (zoom 1.26) and 1280×720 (zoom 1.12); 0 console errors/warnings; 2× crops inspected for charred stumps under bloom and survivor/player silhouettes. Live wave run: 57–60 fps headless, 0 invalid rigs, 0 errors.
- Node fuzz/determinism/idempotence/200k-frame run: ALL OK; hostile-input suite: all OK (ctx state restored).
- Perf after Round 2 (headless Chrome, 100 mixed infected): `updateRig` median ≈ 0.3 ms, `drawInfected` median ≈ 1.7–2.0 ms per 100 per frame (unchanged class; draw still allocation-free).

**Evidence (round 2):** `docs/screenshots/round2/rig_compare_archetypes.png` (before/after archetypes), `rig_compare_survivors.png` (before/after survivors at 1.0× & 1.12×), `rig_live_1440.png`, `rig_live_1280.png` (real renderer after scanline/zoom fix), `rig_live_1440_stumps_crop.png`, `rig_live_1440_survivors_crop.png` (2× crops of the live 1440 shot). Live "before" reference: `docs/screenshots/final/04-midfight-mixed-brutes-1440.jpg`, `05-horde-wave7-1440.jpg`.
