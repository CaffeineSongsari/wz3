# WZ-3 — Round 2 Fix Plan (boss decisions after QA Round 1)

QA Round 1: functionality/deploy PASS; 68 unit + 140 E2E + 22 edge + 13 perf pass. Full report: `docs/QA_REPORT.md`.
Two **Major** items + minors to fix before release. Every owner edits ONLY their files; do not commit/push. Re-read `docs/BRIEF.md` + `docs/ARCHITECTURE.md` if unsure. New screenshots go under `docs/screenshots/round2/` (owners may add their own; QA owns `docs/screenshots/final/`).

## Shared gameplay tuning decisions (Design Lead + Gameplay Lead + Creature AI Dev must stay aligned)

Goal: the fantasy of a **desperate last wall** must actually happen in play — brutes reach and crack the wall, breaches/repairs/revives become real decisions, squad cannot carry, S rank is earned, and expert runs last ~6–9 min (330–430 s game time). It must remain winnable by a skilled player.

### A. Config (`src/game/config.js` + `docs/GDD.md`) — Design Lead

1. **Archetype tuning (target values; Design may adjust slightly and report final table):**
   - `brute`: `hp` ~**650**, `speed` ~**30**, `radius` 28, `scale` ~1.75, `wallDamage` ~64, `wallAttackRate` 1.4, `staggerResist` 0.9, `knockbackMult` 0.18, still cannot climb.
   - Faster pressure: `walker` speed 38→**44**; `crawler` 30→**34**; `one_arm_crawler` 26→**30**; `worm` 22→**26**; `armless` 34→**38**; `one_arm` 36→**41**; `hopper` `{min:30,max:112}`; `tripod` 42→**46**; `runner` 88→**94**; `stalker` speed 76→**86**, damage 14→**17**.
   - Keep body/limb-loss masks intact (all 11 archetypes, all missing-limb signatures preserved).
2. **Waves (escalate counts, concurrency, faster first contact):**
   - Total infected roughly **18 / 28 / 38 / 50 / 62 / 78 / 96** (Design may tune ±2 each; total ~365–375). Keep 7 waves, same names/identity, brutes W3=1, W4=1, W5=1–2, W6=2, W7=3. Keep signature slow bodies early in each wave; fast closers late; pockets of 3–6 simultaneous spawns so max alive target **35–50** in waves 5–7 under active play.
   - Wave 1: contact within ~4–5 s (use `introDelay` ~1.2–1.4 s and early walkers/crawlers/one runner group); still onboarding (no brute, no stalker). Keep every wave clearable.
   - Wave 7 "홍수": ~96 infected, 3 brutes, last spawn around 55–68 s; three-act structure. Run length target 330–430 s expert combat time.
   - Update elite counts if counts change (keep elites W4–W7, roughly 5–9 each). Keep `clearBonus` scaling.
3. **Spawn band (fixes empty opening QA-R1-04):**
   - `WORLD.spawnY`: 90 → **270**; add `WORLD.spawnJitter: 90`. Gameplay Lead will spawn at `y = spawnY + rng*spawnJitter` (~270–360), just north of wall and visible in the opening camera. Keep menu diorama spread across the north field (handled separately by `spawnDemoSwarm`).
4. **Player/ability trims (QA-R1-01 item 4):**
   - `PLAYER.invulnTime`: 0.35 → **0.25**.
   - `PLAYER.strikeCooldownMax`: 34 → **40**; `strikeDamage`: 240 → **190**; `strikeRadius`: 155 → **150**; delay 1.25 kept.
   - Upgrade formulas changed (Gameplay Lead implements; Design updates descriptions/maxStacks):
     - `orbital`: cooldown ×**0.80** (not 0.72), radius ×**1.15** (not 1.20), maxStacks 2.
     - `plating`: player maxHp +**20** and heal 20 (not 25), maxStacks 2.
     - `supply`: the ONLY upgrade that refills both magazines; all other picks no longer refill mags. Description must say so. Other upgrade numbers unchanged unless Design finds a clear outlier.
5. **Rank (QA-R1-01 item 5) — Gameplay computes, Design updates GDD/copy:**
   - Index weights: waves 45, wall 25, squad 20, speed 10. Speed score: full 10 at ≤ **320 s** game time, 0 at ≥ **480 s**, linear between.
   - Rank: **S** requires index ≥ 90 AND `wallIntegrity ≥ 0.90` AND no squad deaths (`squadLiving === 3`); **A** ≥ 72; **B** ≥ 55; **C** otherwise; defeat **F**. No "S for everyone".
6. **Copy nit QA-R1-07:** `STRINGS.hud.drone.feed` must use `FLIR-3` (currently `FLIR-B`) — harmonize with title/result.

### B. Game logic (`src/game/game.js`) — Gameplay Lead

1. **Spawn band:** use `WORLD.spawnY` + `WORLD.spawnJitter` (default 270+90 if absent) instead of hardcoded 70–140; always north of `wallY-110`. `debugSpawn(type,count)` without coordinates uses the new north band. Keep `debugSpawn(..., x,y)` semantics.
2. **Squad carry nerf:** squad alone must NOT clear waves 1–4 (target: idle loses by wave 2–3), and squad total kills should be roughly 25–35% (not carrying). Reduce squad DPS: overall damage multiplier ~0.6–0.65, longer burst pauses/reloads, slightly shorter range, larger aim error/spread; **squad damage vs brutes ×0.45** (armor) and minimal knockback on smashing brutes. Squad must still be useful support, can get downed, and revive/repair remain meaningful. Tune iteratively with `node tools/qa-difficulty.mjs`.
3. **Brute smash cadence / hyper-armor (with Creature AI Dev):**
   - Normal gunfire (carbine/shotgun/rifle/squad) must NOT cancel a brute's wall-smash windup or reset its smash cycle, and must not push it out of its wall anchor. Shove and orbital strike ARE heavy and may cancel/stagger it.
   - Gameplay: in hit application, mark `inf.heavyStagger = true` only for shove/orbital; while `inf.isBrute && inf.state === 'smash'` and not heavy, do not set `staggerTimer`; scale knock velocity to ~10–15% (or zero horizontal push) so wall anchor holds. Creature AI Dev adds matching armor logic in `infected.js` (`staggerTimer` ignored during brute smash unless `inf.heavyStagger`). Keep normal stagger on all non-brutes and on brutes outside smash.
   - Result: a brute hammering the wall lands hits ~1.4 s apart even under full squad fire.
4. **Upgrade semantics (QA-R1-08 + trims):**
   - Implement `orbital` cooldown ×0.80 / radius ×1.15; `plating` +20 maxHp/heal 20.
   - Remove blanket `_refillPlayerWeapons()` on every pick; refill both mags ONLY when chosen upgrade id is `supply` (and the pick itself should apply reload reduction correctly). Document behavior.
   - `chooseUpgrade(id)` rejects an id not in current `upgradeChoices` or already at `maxStacks` (returns false / no state change). Offers still exclude maxed.
   - `PLAYER.invulnTime`, `strike*` read from config so updated values take effect (remove hardcoded 0.35/240/155/34 if present).
5. **Rank:** implement new formula/S gate from section A.5. Result stats keep same fields; add `rankGate`/`sEligible` if helpful. Ensure F for defeat.
6. **Re-tune & verify:** run `node tools/qa-difficulty.mjs` after config lands. Acceptance (from QA):
   - `accurate`: wins A/S; at least 1 wall hit in wave 3 and at least 1 wall break or serious danger beat (segment <35%) in waves 6–7; time 330–430 s.
   - `good`: wins with A/B and some squad downs/repairs.
   - `casual` and `late`: lose or barely survive with B/C and wall <40% (not 5/5 S).
   - `idle`: loses by wave 2–3.
   - No profile gets S 100%; `accurate` may get S only if wall ≥90% and no squad deaths.
   - Report final per-profile table. If Game-side tuning alone cannot meet it, report exact numbers to boss/Design rather than silently failing.
7. Keep all existing event/field contracts; update `debug` hooks unaffected. Do not edit `config.js` or `infected.js`.

### C. Creature AI (`src/game/infected.js`) — Creature AI Dev

1. Brute smash hyper-armor: while `inf.isBrute` (or spec.wallDamage>0) is in `smash`/`smashWinding`, `staggerTimer > 0` must NOT cancel `smashWinding` / reset `smashCycle` unless `inf.heavyStagger === true` (set by Gameplay for shove/orbital). If a light stagger is active during smash, decay it without cancelling and keep cycling at `wallAttackRate`. Heavy stagger (`heavyStagger`) cancels normally and clears the flag. Ensure `atWall` tolerance/knock doesn't reset cycle on small hits. Non-brute behavior unchanged.
2. Verify with a probe: brute planted at wall with periodic small `staggerTimer`/knock (simulating squad fire) lands impacts ~1.4 s apart; heavy stagger (shove/strike) cancels and resets.
3. If needed, increase smash resilience to horizontal knock (clamp x drift while planted) without teleporting. Keep determinism, perf, demo behavior. Do not edit game.js/config.

### D. Visual/Thermal (`src/render/renderer.js`, `background.js`, optional `fx.js`, `docs/ART_DIRECTION.md`) — Visual Lead

1. **P0 scanline fix (QA-R1-02):** silhouettes must read as solid white-hot bodies. Remove the post-silhouette 4 px scanline overlay from hot bodies: composite scanline/CRT raster on the background/cold layers BEFORE the hot layer+bloom (or mask scanlines off hot bodies), then at most a very faint top pass (alpha ≤0.03–0.05, subtle 3–4% luminance ripple) for cohesion. Keep grain/vignette/roll bar/CRT feel. Acceptance: at 1× no more than barely perceptible 5–8% luminance ripple across bodies; full bodies glow continuously; menu and gameplay both.
2. **Zoom/framing (QA-R1-03/04):** raise gameplay zoom ~12–18% (target camera zoom ≈1.24–1.27 at 1440×900, ≈1.11–1.14 at 1280×720; keep relative 1440/1280 consistency) and bias framing slightly north/up so **wall + player + north approach band (~y 270–360)** fit comfortably; player should not sit under bottom HUD (roughly 58–65% screen height, not near bottom edge). Do not over-zoom horde chaos; tune so 35–50 infected at wall still readable. Verify at 1280×720 and 1440×900 with real game after spawn-band change (world.spawnY≈270). Menu framing adjust if needed to keep title text clear and silhouettes prominent.
3. **North field depth (QA-R1-04):** add a little more readable set dressing/ground storytelling in the north approach (wreck, scorch, heat residue, broken barriers, faint steam/ember vents; low contrast, non-gameplay). Make the opening frame feel populated before bodies arrive. Keep 60fps.
4. Re-run camera round-trip/aim/perf checks; verify Playwright real page; save after screenshots to `docs/screenshots/round2/` (title, wave 4/7 midfight, 1280 & 1440). Update `docs/ART_DIRECTION.md` with scanline rule.

### E. Procedural Rig (`src/game/rig.js`, `docs/RIG_NOTES.md`) — Rig Dev

1. **Limb-loss legibility (QA-R1-03):** at 1× and with new zoom, missing limbs must read clearly: longer ragged stump (e.g., ~0.5–0.6 R), torn nubs, and a visible recessed/cauterized dark notch or split shape at the stump end so the eye reads absence; shoulder/hip drop + slight torso lean on the missing side; make legless crawlers/worm/one-arm crawler clearly torso-drag silhouettes. Do not break any body masks/animations. (Paint dark notch as actual darker thermal shape, not background-cut that bloom fills.)
2. **Survivors read as armed humans, not glowing pins/bottles (QA-R1-03):** broaden shoulders/torso, clearer legs/stance and both arms, larger/distinct weapon silhouettes (carbine compact, shotgun chunky, rifle long with scope); give the player an unmistakable silhouette identity (pack/antenna/helmet/posture) beyond the K-00 label. Squad members should read clearly as people holding guns at top-down 1×.
3. Optional: slightly increase visual presence of small broken-body archetypes (e.g., 5–10% larger rig local scale), keeping hitbox mismatch small. Verify via test sheets/crops at 1440×900 & 1280×720 with real renderer; update `docs/RIG_NOTES.md`.

### F. UI (`styles/**`, `src/ui/ui.js`, `index.html`) — UI Lead

1. **QA-R1-05:** how-to body copy / tips / controls table cells must compute to **≥13 px** at 1024×640, 1280×720, 1440×900 (ideally 13–14px), while how-to remains scroll-free/fitting at 1024×640 (tighten padding/line-height or allow internal scroll only if truly needed; prefer fitting). Re-run `node tests/e2e/qa-layout.mjs`.
2. **QA-R1-06:** stop `SLOT 01 // ASSAULT R…` truncation at 1024×640 — allow class label to fit (`ASSAULT` short form or smaller/letter-spaced/nowrap sizing); verify all 4 breakpoints.
3. FLIR-3 copy comes from config (Design updates). No other UI changes needed unless needed for new rank gate/result text. Update `docs/UI_NOTES.md` verification if changed.

### G. QA Lead — after A–F report done

- Update unit/E2E tests to new config/behaviors (counts, timings, upgrade math, rank gate, spawn band, squad nerf, smash armor, supply semantics).
- Re-run full Round 2 suites: `npm test`, e2e, edge, layout, perf, deploy, fullrun, difficulty. Visual review of new screenshots (scanline acceptance, silhouette legibility, framing, opening wave). Check no regressions. Publish Round 2 verdict in `docs/QA_REPORT.md` and updated screenshots in `docs/screenshots/final/`.

## Explicit non-goals / do not break

- Do not add runtime dependencies, external URLs, or build steps. Do not change gameplay contract event/field names. Do not edit another owner's files. Do not commit/push. Keep 60 fps target and no console errors.
