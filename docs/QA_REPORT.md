# WZ-3 : 잔열 (RESIDUAL HEAT) — Independent QA Report

> Author: QA Lead (independent; did not write feature code and did not modify feature modules).
> **Round 2 (release gate) is the top section below. Round 1 is kept verbatim as an archive at the bottom.**
> Companion: `docs/QA_CHECKLIST.md` (Round 2 traceability matrix), `docs/screenshots/final/` (Round 2 screenshots), `docs/screenshots/round1/` (Round 1 archive), `docs/ROUND2_FIX_PLAN.md`.

---

# ROUND 2 — Re-verification (release gate)

> Date: 2026-12-22. Code under test: Round 2c package; last feature change **11:34** (`src/game/config.js`); GDD 11:37. Round 2 suites ran 11:40–12:20. No feature module was modified by QA.

## R2-1. Verdict

**Round 2: PASS — release-ready for GitHub Pages deployment.** No functional or visual blockers remain.

- **QA-R1-01 (Major, difficulty) — FIXED.** Verified independently with `tools/qa-difficulty.mjs` (6 profiles × 5 seeds) and a real-browser 7-wave bot run. Accurate 5/5 (A4 S1, 324.6 s), good 5/5 (A5, 320.8 s), average 5/5 (A4 B1, 339.9 s); **casual 0/5, late 0/5 (defeats in waves 5–6), idle 0/5 (defeated in wave 2 at ~87 s)**. Brutes reach and hit the wall (wave-3 hits in 5/5 accurate/good/average seeds; wall breaks in 4/5 accurate seeds), the S gate works (1 S in 15 active runs, earned with wall 91 %, 3 living, 0 deaths), and the squad is support (8–11 % of kills in accurate play).
- **QA-R1-02 (Major, scanlines) — FIXED.** Bodies are solid white-hot; measured luminance ripple on a brute body column is **5.9 %** (240–255), inside the 5–8 % acceptance target. Visual review of title, wave 1/3/4/6/7, FX, low-HP and results confirms no venetian-blind ribbing.
- **QA-R1-03…08 (Minor/Nit) — FIXED** (zoom 1.26/1.12, stump/notch + survivor/player rigs, spawn band + north-field depth, how-to 13–14 px scroll-free, no weapon-class truncation, FLIR-3 copy, supply-only refill, maxStacks rejection).
- **New non-blocking findings:** **QA-R2-01 (Minor, borderline pacing)** — real-browser expert bot finishes in **328.2 s** game time, 1.8 s under the 330–430 s target floor (instant keyboard upgrade picks; with human upgrade reading ≈ 6.3–6.7 min, inside the 6–9 min DoD). **QA-R2-02 (Minor, performance)** — steady **56.8–56.9 fps** (p50 17.5 ms, p95 18.2 ms) vs 60.0 fps in Round 1, including on title/pause, i.e. a global ~5 % frame-cadence change rather than crowd load; stable with 0–1 long frames per 8 s. **QA-R2-03 (Nit)** — dense brute+crowd clusters at the wall merge into one white mass (brackets still identify the brute).
- One automated check stays visible as evidence of an open non-blocking item: `qa-fullrun` run-length (328.2 s < 330 s, QA-R2-01). Everything else is green: unit **76/76**, E2E **140/140**, edge **22/22**, layout **124/124**, perf **17/17**, deploy **15/15**, fullrun **10/11**.
- Live GitHub Pages deployment (D9) remains boss-owned and was not live-tested; static/subpath `/wz3/` deploy-readiness passes 15/15.

## R2-2. Environment, commands, test counts

Environment unchanged from Round 1: Windows 11, Node v24.22.1, npm 11.19.1, system Chrome + Playwright 1.66.1 (devDependency, headless, `--autoplay-policy=user-gesture-required`), GPU via ANGLE/D3D11 (NVIDIA GTX 1660 Ti), static server `node tools/serve.mjs 4185`.

| Suite | Command | Round 2 result | Round 1 |
|---|---|---|---|
| Unit / logic (Node `node --test`) | `npm test` | **76 / 76 pass** (config 12, infected 13, game-flow 18, game-combat 19, game-upgrades 14) | 68 / 68 |
| Browser E2E (1440×900 + 1280×720 + audio smoke) | `node tests/e2e/qa-e2e.mjs` | **140 / 140 pass** | 140 / 140 |
| Edge cases | `node tests/e2e/qa-edge.mjs` | **22 / 22 pass** | 22 / 22 |
| Layout / overflow / truncation (1024×640 … 1920×1080) | `node tests/e2e/qa-layout.mjs` | **124 / 124 pass** | 117 / 120 |
| Performance + leaks | `node tests/e2e/qa-perf.mjs` | **17 / 17 pass** (FPS finding QA-R2-02) | 13 / 13 |
| Deploy readiness | `node tests/e2e/qa-deploy.mjs` | **15 / 15 pass** | 15 / 15 |
| Full 7-wave real-browser bot (real DOM events) | `node tests/e2e/qa-fullrun.mjs --profile=accurate` | **10 / 11** (1 fail = run length 328.2 s < 330 s, QA-R2-01) | 7 / 8 |
| Difficulty profiler | `node tools/qa-difficulty.mjs` | 6 profiles × 5 seeds (data, §R2-5) | — |
| Screenshots | `node tests/e2e/qa-shots.mjs` | 19 candidates, 4/4 pages console-clean; 18 selected in `docs/screenshots/final/` | 16 candidates |

Zero console errors, zero warnings, zero page errors, zero failed/4xx requests and zero external requests in every browser run (E2E, edge, layout, perf, deploy, full run, screenshots). Fonts load locally (Barlow Condensed 700 + IBM Plex Mono 400 WOFF2; `document.fonts` loaded). Audio: context `none` before gesture, `running` after; peak 0.61 / RMS 0.21, limiter reduction −0.01 dB → no clipping; all events/phases exception-free; mute + volume (0.35) persist across reload; voices 10–17 after restarts.

### New / updated tests in Round 2

- `config.test.mjs`: new WORLD spawn band (270/90), PLAYER trims (invuln 0.25, strike 40 s / 150 / 190), carbine 7.5/s, brute 800 hp / 35 / 28 / 1.75 / 64 / 1.4 / 0.9 / 0.18, all archetype speeds, wave totals 18/28/38/50/62/86/106 = 388, full composition matrix, last-spawn offsets, pockets ≤ 8 (and ≥ 4 from W2), elites 30, brutes 9, upgrade copy/maxStacks, FLIR-3 feed, no `FLIR-B`.
- `infected.test.mjs`: brute 64 dmg cadence + new **hyper-armor test** (light stagger/knock every 0.2 s keeps 1.40 s cadence and anchor; `heavyStagger` cancels swing, consumes flag, blocks impacts ≥ 1.4 s, then re-plants).
- `game-flow.test.mjs`: 18-spawn wave 1 schedule in 270–360 band; **idle player loses in wave 2**; **smasher spawn-ahead corridors** (north x 960–1000 y 470–478; west 330–420; east 1500–1590); upgrade validation (**only supply refills**, unoffered/maxed rejected, carbine max 2); **rank formula + S gate** (9 scenarios: S with downed-but-living squad, wall gate 0.85 → A, squad death → A, index < 90 → A, speed curve 320/400/480/500, A/B/C boundaries); bot run 388 kills, wall pressure (W3 hits ≥ 1, breaches ≥ 1), squad share ≤ 25 %.
- `game-combat.test.mjs`: carbine 7.5/s cooldown, aim-settle with 5 rad/s turn, 0.2 s weapon-switch lockout, orbital 150 radius / 190 dmg / 40 s cooldown (incl. base-radius control), wave 7 = 106 spawns / 9 elites / 3 brutes, **brute hyper-armor in real Game** (light hits keep 1.40 s cadence & anchor; shove cancels; body-scaled shove reach 96 px brute hit / 104 px walker missed), squad damage ×0.42 / ×0.45 vs brutes.
- `game-upgrades.test.mjs`: carbine ×1.16/+4/×0.92 ×2, orbital ×0.80/×1.15 (25.6 s / 198.4 px runtime), plating +20/+20 ×2, 3rd-stack rejection, **only-supply-refills loop over all 12 upgrades**.
- `_helpers.mjs` Node bot rewritten to the Round 2 accurate profile (aim alignment gate for 5 rad/s turn, shotgun lockout, revive/repair/dodge, priority upgrade picks).
- `tools/qa-difficulty.mjs`: per-wave reporting fixed (wall hits/breaks, downs, max alive, min segment %, wall integrity); bot behaviour unchanged so numbers remain comparable to the boss's run.
- E2E/tools updated for 18/106 counts, radius 150, FLIR-3, supply-only refill, per-wave checks, 50-alive perf comparison, weapon-class truncation check.

## R2-3. Defect status (Round 1 → Round 2)

| ID | Severity | Area | Owner | Summary | Round 2 status |
|---|---|---|---|---|---|
| QA-R1-01 | Major | Difficulty / pacing | Design + Gameplay | Any active aim won 5/5 S with 0 wall hits & 0 damage; expert run 4:11 | **FIXED** (see §R2-5; borderline pacing → QA-R2-01) |
| QA-R1-02 | Major | Visual post-FX | Visual | Scanlines striped white-hot silhouettes | **FIXED** — ripple 5.9 % (240–255) on body column; bodies solid at 1× |
| QA-R1-03 | Minor | Visual / Rig | Visual + Creature | Small silhouettes, subtle stumps, survivors read as pins | **FIXED** — zoom 1.26/1.12, stump/notch rigs, armed survivors, distinct player |
| QA-R1-04 | Minor | Pacing / Visual | Design + Visual + Gameplay | Empty wave-1 opening; dead north field | **FIXED** — real T+4 s capture shows contact at wall; band 270–360; wreck/stencils/vents/embers |
| QA-R1-05 | Minor | UI typography | UI | How-to body < 13 px at ≤ 1440 | **FIXED** — 13.0 / 13.6 / 14.0 / 14.0 px; scroll-free |
| QA-R1-06 | Nit | UI | UI | `ASSAULT R…` truncation at 1024×640 | **FIXED** — `SLOT 01 // ASSAULT`, no overflow at 4 sizes |
| QA-R1-07 | Nit | Copy | Design + UI | FLIR-3 vs FLIR-B | **FIXED** — `FLIR-3 // 60Hz` |
| QA-R1-08 | Nit | Gameplay | Gameplay | Blanket refill; maxStacks not validated in chooseUpgrade | **FIXED** — only supply refills; invalid/maxed rejected |
| QA-R2-01 | Minor (borderline) | Pacing | Design + Gameplay | Real-browser expert run 328.2 s — 1.8 s under 330–430 s floor (instant upgrade picks); ≈ 6.3–6.7 min with human upgrade reads | **Open, non-blocking** |
| QA-R2-02 | Minor | Performance | Visual | Steady 56.8–56.9 fps (p50 17.5 ms) vs 60.0 fps in Round 1, also on title/pause; stable, 0–1 long frames/8 s | **Open, non-blocking** |
| QA-R2-03 | Nit | Visual polish | Visual | Dense wall clusters (brute + 3–4 bodies) merge into one white mass; brackets still identify the brute | **Open, polish** |

### QA-R2-01 · Minor (borderline) · Expert bot game time 328.2 s vs 330–430 s target floor (Design + Gameplay)

**Repro:** `node tests/e2e/qa-fullrun.mjs --profile=accurate --max-seconds=620` (real Chrome 1440×900, real DOM input, instant keyboard upgrade picks). Result: victory at **328.2 s** game time / 328.3 s real → the check `run length within 330–430 s` fails by 1.8 s (visible in the suite).

**Context:** the profiler (20 Hz) averages 324.6 s (range 312.8–349.4 s); the real browser bot measured 328.2 s, matching the GDD's own note ("326 s profiler is 4 s under the 330 s floor … real 60 fps slightly longer"). A human run adds 6 upgrade reads (~8–12 s each = 48–72 s) → ≈ 376–400 s (**6.3–6.7 min**, inside the DoD's 6–9 min) and less-perfect aim adds more. **Recommendation:** either accept (DoD is met for real play) or apply the GDD §10 lever: `WEAPONS.carbine.fireRate` 7.5 → 7.3, or append 1–2 heavy bodies (e.g., +1 brute or +2 tripods) to wave 7; re-run `qa:fullrun` + `qa:difficulty` and expect 340–360 s bot time. Not release-blocking.

### QA-R2-02 · Minor · Steady ~57 fps vs 60 fps target (Visual Lead)

**Repro:** `node tests/e2e/qa-perf.mjs`; or the minimal probe: rAF cadence on title = **57.0 fps (p50 17.4 ms)**, pause = **56.9 (17.5)**, gameplay with 60 bodies = **55.1 (17.6)**. Perf suite (8 s windows): 56.8–56.9 fps in all six runs — 70-body stress (avg 65–66 alive) **and** 48-body realistic W7 peak (avg 44 alive) — p50 17.5–17.6 ms, p95 18.2–18.3 ms, p99 18.5–18.7 ms; 0–1 frames > 33 ms, 0 > 50 ms. Render self-time p50 1.8–2.3 ms, game update 0.5–0.7 ms, UI 0.1 ms.

**Expected:** stable 60 fps (Round 1 measured 60.0 fps, p50 16.7 ms in the same environment). **Actual:** a constant ~17.5 ms frame cadence independent of body count and phase (even the menu), i.e. a global ~5 % per-frame cost/compositor change introduced in Round 2 rather than crowd rendering. **Impact:** low — gameplay is smooth and stable with no long frames; not a blocker. **Suggestion for Visual Lead:** check the Round 2 post pipeline for a redundant full-frame pass or an extra full-canvas composite (strong raster pre-pass + faint top scanline pass + hot-layer draw); if a cheap merge exists, recover 16.7 ms. Otherwise accept and document (~57 fps steady on GTX 1660 Ti headless).

### QA-R2-03 · Nit · Dense wall clusters merge into a single white mass (Visual Lead)

In the wave-7 horde (`docs/screenshots/final/06-horde-wave7-1440.jpg`, crop `%TEMP%\opencode\wz3-qa\r2-crop-horde-left.png`), a brute with 3–4 crawlers/others pressed against the same segment reads as one solid white mass; the red `BRUTE` bracket and wall gauge still carry the gameplay read, and bodies outside the cluster are individually distinct. Optional polish: slightly stronger contact separation for wall-planted bodies or a touch less bloom on stacked silhouettes.

## R2-4. Real-browser full run (genuine, real DOM input events)

`node tests/e2e/qa-fullrun.mjs --profile=accurate --max-seconds=620` — in-page bot dispatches real `mousemove`/`mousedown`/`keydown` events through `Input → Game → Renderer → Audio → UI`; upgrades picked via keyboard `1/2/3`.

**Result: VICTORY — 328.2 s game time (05:28), 388 / 388 kills, 6 upgrades, rank A (index 95.01), wall 82 %, 3/3 squad alive, 0 deaths, 0 downs, 0 player hurt; 0 console errors/warnings; heap 6.92 MB after GC.**

| Wave | Clear time | Cumulative | Max alive | Wall hits | Breaches | Squad downs | Min player HP | Wall integrity at clear |
|---|---|---|---|---|---|---|---|---|
| 1 첫 접촉 | 15.9 s | 15.9 s | 3 | 0 | 0 | 0 | 100 | 100 % |
| 2 맥동 | 23.5 s | 41.0 s | 9 | 0 | 0 | 0 | 100 | 100 % |
| 3 균열 | 35.7 s | 78.3 s | 15 | **3** | 0 | 0 | 100 | 91 % (S3 121/220) |
| 4 추격 | 40.5 s | 120.5 s | 18 | 0 | 0 | 0 | 120 | 91 % |
| 5 압박 | 59.9 s | 182.0 s | 25 | 2 | **1** (repaired) | 0 | 120 | 91 % |
| 6 침식 | 67.2 s | 250.8 s | **42** | 1 | 0 | 0 | 120 | 85 % |
| 7 홍수 | 75.8 s | **328.2 s** | **57** | 4 | **1** (repaired) | 0 | 120 | 82 % |

- Kills: player 265, orbital strike 80, squad 43 (**11.1 %** — support, not carry). 784 player shots; ability taps: lure 27, strike 9, shove 6, reload 85, weapon switches 236.
- Upgrades: carbine, medical, plating, lure, carbine, repair. Wall was repaired and re-sealed twice (W5, W7); final segment state `[220, 220, 121, 122, 220]` = 82.1 % → wall gate (< 90 %) blocks S → **A**. Score 8,858.
- **S gate:** 1 S in 15 active profiler runs (accurate seed 3: index 97.78, wall 91 %, 3 living incl. 1 downed, 0 deaths, 1 revive). Rank distribution: accurate A4 S1, good A5, average A4 B1, casual/late/idle F5 each. S is earnable (wall ≥ 90 % allows at most 110 damage = one brute hit, or two with fortify; clean play + shove/orbital cancels) and no longer default.
- Note: the browser bot does not use shove/orbital to cancel brute windups (same as the profiler) and its dodge/repair logic happened to keep the player untouched; the profiler's accurate/good profiles show 1.0–1.8 squad downs per run on average, so the revive loop is exercised in human-like play and in E2E/unit tests.

## R2-5. Difficulty verification (independent, `tools/qa-difficulty.mjs`, 5 seeds each)

| Profile | Wins | Avg time | Ranks | Avg index | Avg wall hits | Avg breaks | Avg downs | Wall at end |
|---|---|---|---|---|---|---|---|---|
| accurate (perfect aim, shotgun, all tools, revive/repair/dodge) | **5/5** | 324.6 s (312.8–349.4) | A4 S1 | 86.7 | 11.6 | 2.4 | 1.8 | 71 % (S run 91 %) |
| good (±0.045 rad, 0.25 s reaction, abilities) | **5/5** | 320.8 s (313.2–325.9) | A5 | 84.7 | 7.8 | 1.8 | 1.0 | 60–63 % |
| average (carbine only, ±0.09 rad, 0.45 s reaction, abilities) | **5/5** | 339.9 s (331.5–346.6) | A4 B1 | 78.6 | 10.0 | 2.2 | 1.6 | 40–62 % |
| casual (carbine hold-fire, ±0.14 rad, 0.65 s reaction, no abilities/shotgun/move) | **0/5** | 253.0 s | F5 | 56.7 | 8.4 | 2.0 | 3.0 | defeat W5–6 (squad_lost ×3, player_down ×2) |
| late (only shoots infected after they cross the wall, ±0.12 rad, 0.5 s reaction) | **0/5** | 245.7 s | F5 | 54.1 | 7.2 | 1.6 | 3.0 | defeat W5–6 (squad_lost ×5) |
| idle (no player input) | **0/5** | 87.5 s | F5 | 54.8 | 0.0 | 0.0 | 2.8 | defeat W2 (player_down ×5; squad 25–29 kills) |

Boss-quoted numbers reproduced (accurate 324.6 s / A4 S1 / hits 11.6 / breaks 2.4 / downs 1.8; good 320.8 s A5; average 339.9 s A4 B1; casual 0/5; late 0/5; idle 0/5 wave 2).

**Plan acceptance checks:**
- **W3 wall hits 5/5** for accurate (1–3 hits), good (1–3), average (1–3) — **confirmed**. In the S run (accurate seed 3) W3 took 2 hits (min segment 42 %), then W5 took 2 hits (min segment 27 %, 1 down) and was repaired; W6–W7 clean (wall 91 %).
- **Breaches / danger beats:** accurate — ≥ 1 breach in waves 5–7 in **4/5** seeds (seed 0: W5 ×2 + W7 ×2; seed 1: W5 + W7; seed 2: W7; seed 4: W5 ×2 + W6 + W7 ×2); the S seed (seed 3) had no breach but a segment dipped to 27 % in W5 (serious danger beat). W6–W7 breaches in 4/5 seeds. Good: breaches in 5/5 seeds (1–2). Average: 5/5 (1–3). Casual/late: 1–3 breaches before defeat.
- **W6/W7 max alive:** accurate W6 26–41 (avg 36.6), W7 36–58 (avg 45.6); good W6 27–40, W7 38–48; average W7 32–52; browser run W6 42, W7 57. Waves 5–7 peak ≈ 25–57, centered on the 35–50 target in W6–W7 (W5 peaks 25–33).
- **S earnability/gate:** S only if index ≥ 90 AND wall ≥ 0.90 AND no squad deaths (downed counts living) — verified in 9 unit scenarios and 1/15 profiler runs; accurate/good/average never get S with wall < 90 % or a dead squadmate.
- **Squad:** kill share in accurate runs 30–44 of 388 = **7.7–11.3 %**; idle squad gets only 25–29 kills and loses in wave 2. Squad no longer carries (unit test + profiler).

## R2-6. Performance & leaks

`node tests/e2e/qa-perf.mjs` (17/17 checks). 8 s measurement windows, subsystem timings instrumented:

| Run | Viewport | FPS | Frame p50 / p95 / p99 / max (ms) | render p50 / p95 (ms) | update p50 | Alive avg / max | Frames > 33 / > 50 ms |
|---|---|---|---|---|---|---|---|
| 70-body stress | 1280×720 | 56.8 | 17.5 / 18.2 / 18.7 / 35.0 | 2.3 / 2.9 | 0.7 | 65.1 / 70 | 1 / 0 (of 452) |
| 70-body stress | 1440×900 | 56.8 | 17.6 / 18.2 / 18.7 / 18.8 | 2.3 / 2.9 | 0.7 | 66.5 / 70 | 0 / 0 (of 453) |
| 48-body (realistic W7 peak) | 1280×720 | 56.9 | 17.5 / 18.2 / 18.6 / 19.0 | 1.8 / 2.3 | 0.5 | 43.8 / 48 | 0 / 0 |
| 48-body (realistic W7 peak) | 1440×900 | 56.9 | 17.5 / 18.2 / 18.6 / 18.8 | 1.9 / 2.4 | 0.5 | 44.5 / 48 | 0 / 0 |
| GPU-ANGLE (GTX 1660 Ti) | 1440×900 | 56.9 | 17.5 / 18.3 / 18.5 / 18.9 | 2.3 / 2.9 | 0.6 | 64.5 / 70 | 0 / 0 |
| GPU-ANGLE (GTX 1660 Ti) | 1280×720 | 56.9 | 17.5 / 18.4 / 18.7 / 18.8 | 2.3 / 2.9 | 0.6 | 65.1 / 70 | 0 / 0 |

Round 1 measured 60.0 fps (p50 16.7 ms) in the same environment; the new cadence is a constant ~17.5 ms across 44–70 alive and also on title/pause → **QA-R2-02** (Minor, non-blocking). Gameplay remains smooth and stable; no long frames in GPU runs. 1920×1080 was layout-audited only.

**Leaks (5 restarts, GC-forced heap):** 5.88 → 5.95 → 6.21 → 6.26 → 6.36 MB (+0.48 MB from cycle 1 to 5), DOM nodes 554, EventBus listeners 77/30 types constant, audio voices 9–12; no corpses/infected carried into menu. No leak signal.

## R2-7. Visual / UX review (Round 2) — screenshots actually inspected

Reviewed 18 final screenshots (`docs/screenshots/final/`), layout captures at 1024×640/1280×720/1440×900/1920×1080, and 2–3× crops (`%TEMP%\opencode\wz3-qa\r2-crop-*.png`).

**Verdict: the Round 2 visual changes land.** The look moved from "promising but striped" to a coherent, premium tactical-horror product.

- **Scanlines (QA-R1-02): PASS.** Bodies are solid white-hot with a barely visible 4 px ripple; measured column through the brute body: luminance 240–255 → **5.9 % ripple** (Round 1 had 0.17-alpha dark bands + stepped bloom that read as venetian blinds). The CRT raster remains visible on the ground, wall and UI, so the FLIR/CRT mood survives. No ribbing on title, gameplay, FX, upgrade or result screens.
- **Silhouettes, stumps, survivors (QA-R1-03): PASS.** With 1.26× zoom (1440×900) / 1.12× (1280×720), crawlers on all fours, one-arm/legless torsos, tripods, worms, hoppers, stalkers and brutes read as distinct bodies; one-sided shoulders/ragged stumps are visible at 1×; survivors K-01/K-02/K-03 read as armed humans with carbine/shotgun/long rifle; the player K-00 is larger with a distinct pack/antenna silhouette and chevron. Minor polish: dense brute+crawler clusters at the wall merge into one white mass (**QA-R2-03**, Nit).
- **Zoom / framing: PASS.** Wall spans the middle at ~42–45 % screen height; north approach band (y 270–360) and yard are both visible; player sits at ~60–70 % height, clear of the bottom HUD; the HUD corners never cover the wall line or the action; center stays clear.
- **Wave-1 opening / north field (QA-R1-04): PASS.** Real (unstaged) capture at T+4 s shows the first infected at the wall with the reticle on one; establishing camera bias frames the north field; "QUARANTINE LINE" / "통행 금지" stencils, wrecked vehicle, barriers, debris, warm vent glows and embers make the top half feel populated before bodies arrive.
- **Title: PASS.** Solid, varied silhouettes (brute, crawler, stalkers) press against the wall under the reticle; lockup, lore and audio console remain readable; no clash with the enlarged swarm.
- **UI: PASS.** How-to body/tips/table 13.0 px @1024 → 14 px @1440, scroll-free at all four sizes; `SLOT 01 // ASSAULT` no longer truncates; HUD telemetry now reads `FLIR-3 // 60Hz`; upgrade copy matches new numbers (+20, +16 %, +4발, −8 %); pause/result screens unchanged and clean. Weapon class text, squad roles and ability labels remain readable at 1024×640.
- **FX & low HP: PASS.** Lure ring + orbital lance countdown/boom remain the visual highlight; low-HP red edge pulse is strong without hiding bodies; breach gap + repair ring + prompt read clearly.
- **Remaining visual items:** QA-R2-03 (Nit, cluster overlap), QA-R2-02 (perf, not visual), optional palette note from Round 1 (ground is still blue-grey with amber hazard paint rather than near-monochrome; now reads as intentional art direction — no action required).

### Round 2 screenshot index (`docs/screenshots/final/`, Round 1 archived in `docs/screenshots/round1/`)

| File | Scene |
|---|---|
| `01-title-1440.jpg` / `02-title-1280.jpg` | Title / live diorama (solid silhouettes, brute center) |
| `03-wave1-opening-1440.jpg` | **Real, unstaged** wave-1 opening at T+4 s: contact at the wall, new north-field dressing |
| `04-midfight-mixed-brutes-1440.jpg` | Wave 4 mixed archetypes + 2 brutes at wall, player + 3 armed survivors |
| `05-wave3-brute-wall-hit-1440.jpg` | Wave 3: brute planted at S3 under fire (wall 88 %, S3 42 %), BRUTE bracket, reticle |
| `06-horde-wave7-1440.jpg` | Wave 7 flood: 59 remaining, 3 brutes at wall, S3 13 %, solid silhouettes |
| `07-brute-breach-repair-1440.jpg` | Segment 3 breached, hold-E repair prompt, K-01 down, brute at gap |
| `08-squad-down-revive-1440.jpg` | Squad down + hold-E revive ring/prompt |
| `09-lure-orbital-strike-warn-1440.jpg` / `10-lure-orbital-strike-boom-1440.jpg` | Lure + orbital lance countdown / detonation |
| `11-lowhp-desperate-1440.jpg` | 17/100 HP critical state, swarm south of wall incl. brute |
| `12-upgrade-cards-1440.jpg` | Upgrade screen with updated copy (+20, +16 %, +4발, −8 %) |
| `13-pause-1440.jpg` | Pause overlay |
| `14-victory-fullrun-1440.jpg` | **Genuine browser full run** result: 05:28, 388 kills, rank A, wall 82 %, 3/3 squad, 8,858 |
| `15-defeat-player-down-1440.jpg` | Defeat (`player_down`, rank F) |
| `16-wave1-opening-1280.jpg` / `17-horde-1280.jpg` | 1280×720 real opening + horde |
| `18-howto-1280.jpg` | How-to at 1280×720 (13.6 px body copy) |

## R2-8. Residual risks / known issues (non-blocking)

1. **QA-R2-01** — expert bot game time 328.2 s (1.8 s under the 330 s floor; ≈ 6.3–6.7 min with human upgrade reads). Optional 1-line nudge (`carbine.fireRate` 7.5 → 7.3 or +1–2 heavy W7 bodies) if the boss wants the bot itself ≥ 330 s.
2. **QA-R2-02** — steady ~57 fps vs 60 fps target (frame p50 17.5 ms) across all phases, unchanged by crowd size; smooth and stable, but a ~5 % regression vs Round 1. Optional Visual Lead look at the Round 2 post pipeline; low-end integrated GPUs and 1920×1080 gameplay remain unmeasured.
3. **QA-R2-03** — dense wall clusters merge into one white mass (Nit).
4. **D9** — live GitHub Pages deployment not verified by QA (boss-owned). After deploy, run a live smoke (`WZ3_URL=https://caffeinesongsari.github.io/wz3/ node tests/e2e/qa-e2e.mjs`) and confirm HTTP 200 + zero console/network errors.
5. **Audio** — verified by smoke/meter/persistence only; not judged by ear in headless QA. **1920×1080** layout-audited, not perf-measured.
6. **S rank in real human play** — verified in profiler (1/15) and unit gate tests; the browser bot never uses shove/orbital to cancel brute windups, so a human using those tools has a realistic path to S (e.g., one brute hit → wall 94.2 %, or two hits with fortify → 91 %).

## R2-9. QA-owned files changed in Round 2

- `tests/unit/{_helpers,config,infected,game-flow,game-combat,game-upgrades}.mjs` — updated to Round 2c config/behaviour + new tests (76 total).
- `tests/e2e/{qa-e2e,qa-layout,qa-perf,qa-fullrun,qa-shots}.mjs` — updated expectations, 50-alive perf comparison, Round 2 bot/staging.
- `tools/qa-difficulty.mjs` — per-wave instrumentation (wall hits/breaks, downs, max alive, min segment %, wall integrity); bot unchanged.
- `docs/QA_REPORT.md`, `docs/QA_CHECKLIST.md`, `docs/screenshots/final/*` (Round 2, 18 JPEGs ≈ 3.6 MB), `docs/screenshots/round1/*` (Round 1 archive, 14 JPEGs).
- No feature module, `index.html`, `styles/**`, or `tools/serve.mjs` was modified by QA. No git commit/push.

---
---

# ROUND 1 ARCHIVE (superseded by Round 2 above)

> The Round 1 report below is preserved for traceability. Every defect listed there (QA-R1-01…08) is **FIXED** per Round 2 verification above; its "Open" statuses and Round 1 numbers are historical.

# WZ-3 : 잔열 (RESIDUAL HEAT) — Independent QA Report · Round 1

> Author: QA Lead (independent; did not write feature code and did not modify feature modules).
> Date: 2026-12-22 (Round 1). Code under test: last feature-module change 09:32 (`src/render/renderer.js`); all browser passes ran 09:45–10:15.
> Companion: `docs/QA_CHECKLIST.md` (traceability matrix), `docs/screenshots/final/` (14 selected screenshots), `tests/**`, `tools/**`.

---

## 1. Verdict

**Round 1: PASS on functional correctness and deploy-readiness — no functional blockers — with 2 Major open items (difficulty/pacing and silhouette scanline treatment) that should be fixed before release.**

- The full product loop works end-to-end in real Chrome: title → how-to → start → all controls → squad down/revive → wall breach/repair → upgrades (mouse + keys) → both defeat paths → victory → retry/title; zero console errors, zero warnings, zero page errors, zero failed or external requests across every run (including a real-time 4-minute full run).
- Unit/logic layer is solid: 68/68 tests pass, including a complete 7-wave bot run, all 12 upgrades × stacks, every archetype climbing/crossing/attacking, brute breach, lure/strike, determinism and retry hygiene.
- Performance and memory are excellent: 59.4–60.0 fps with 59–70 living infected at 1280×720 and 1440×900 (render p50 ≈ 2 ms), stable heap/listeners/DOM over 5 restarts.
- **The two things that keep this from a clean PASS are the product fantasy, not crashes:**
  1. **QA-R1-01 (Major, tuning):** the game is far too easy for anyone who points and holds fire. Five distinct active skill profiles (including a "lazy" bot that only shoots infected after they cross the wall, with sloppy aim and no abilities/shotgun/movement) all win **5/5 with S rank**; in normal active play the wall is never hit, never breaks, no one is downed and the player takes zero damage. The wall-repair/reseal loop and brute-smash fantasy only appear if the player deliberately lets enemies through. A real-browser bot finishes in **251 s (4:11)**.
  2. **QA-R1-02 (Major, visual):** the 4px scanline overlay is composited over the white-hot bodies, turning every silhouette into a **ribbed/striped icon** at 1×; brutes in the horde read as white striped masses. The rigs underneath are genuinely detailed (claws, jaws, limbs, stumps) — the post-FX is hiding them.

Open items: **2 Major, 3 Minor, 3 Nit** (see §4). Three automated checks intentionally stay red as visible evidence of open defects: `qa-layout` how-to body font size (QA-R1-05 ×3 viewports) and `qa-fullrun` DoD run-length check (QA-R1-01).

---

## 2. Environment, scope, commands

| Item | Value |
|---|---|
| OS / shell | Windows 11, PowerShell |
| Node / npm | v24.22.1 / 11.19.1 |
| Browser | System Chrome (`C:/Program Files/Google/Chrome/Application/chrome.exe`), headless via Playwright **1.66.1** (devDependency only; runtime site stays dependency-free) |
| Browser flags | `--autoplay-policy=user-gesture-required`, background throttling disabled; GPU via ANGLE/D3D11 (NVIDIA GTX 1660 Ti) |
| Static server | `node tools/serve.mjs 4185` (QA port); `tools/serve-subpath.mjs 4186 /wz3/` for Pages subpath simulation |
| Test artifacts | `%TEMP%\opencode\wz3-qa\` (`e2e-final.log`, `layout-summary.json`, `perf-report.json`, `fullrun-accurate.json`, `shots\`, `final-png\`, `layout\`) |

### Test suites and results

| Suite | Command | Result | Runtime |
|---|---|---|---|
| Unit / logic (Node built-in `node --test`, no browser) | `npm test` | **68 / 68 pass**, exit 0 | 1.6 s |
| Browser E2E — real Chrome 1440×900 + 1280×720 + audio smoke | `node tests/e2e/qa-e2e.mjs` | **140 / 140 pass** | ~85 s |
| Edge cases (start-from-howto, dbl-click restart, blur, live resize, focus/Enter, 10× restart) | `node tests/e2e/qa-edge.mjs` | **22 / 22 pass** | ~25 s |
| Responsive / overflow / overlap (1024×640, 1280×720, 1440×900, 1920×1080) | `node tests/e2e/qa-layout.mjs` | **117 / 120** — 3 fails = QA-R1-05 | ~35 s |
| Performance + memory/listener leaks | `node tests/e2e/qa-perf.mjs` | **13 / 13 pass** | ~60 s |
| Deploy readiness (static audit + `/wz3/` subpath run) | `node tests/e2e/qa-deploy.mjs` | **15 / 15 pass** | ~10 s |
| Full 7-wave browser run (real DOM input events, 1440×900) | `node tests/e2e/qa-fullrun.mjs --profile=accurate` | **7 / 8** — 1 fail = QA-R1-01 run-length check (251 s < 280 s) | 251 s real time |
| Difficulty profiler (6 profiles × 5 seeds, Node sim) | `node tools/qa-difficulty.mjs` | data only (§6) | ~40 s |
| Screenshot capture (staged scenes) | `node tests/e2e/qa-shots.mjs` | 16 candidates, 4/4 pages console-clean | ~45 s |

### Unit test breakdown (`tests/unit/`)

| File | Tests | Coverage highlights |
|---|---|---|
| `config.test.mjs` | 12 | Title/WORLD/PLAYER/WEAPONS/SQUAD contract values; 11 archetypes + all 8 limb-mask signatures; brute spec; 7 waves × exact GDD composition matrix (289 total), lanes, elite counts, bonuses, ≤4 spawns/1 s, opening group 2–3, signature broken bodies every wave, wave 7 tail; 12 fixed upgrades + maxStacks; STRINGS surface, Korean copy, no external URLs |
| `infected.test.mjs` | 12 | `createInfected` fields/body resolution for all 11 (missing limbs stay 0 across seeds); determinism/fallbacks; every non-brute climbs → crosses → damages survivor; brute 62 dmg / 1.4 s ×4 breaches and walks gap, never climbs; intact wall blocks; breach gap crossing without climb; flare lure (brute ignores); stagger/knockback; crowd separation; demo swarm never crosses/damages/emits; bad-dt robustness |
| `game-flow.test.mjs` | 14 | Menu diorama 26 bodies + clean reset; startRun/retry; pause/resume + dt clamp; wave-1 schedule exact times/lanes; idle wave-1 clear → upgrade (3 distinct offers, bonus); chooseUpgrade + 1.6 s lull + next wave intro; maxed offers excluded; `player_down` (invuln, freeze, F rank, retry); `squad_lost` (22 s timers); `debugStartWave(6)` + `debugClearWave` → victory; debug hooks; full 7-wave bot run (289 kills, 6 picks, rank formula, 6–9 min); determinism + reproducible retry; 3 restart cycles (corpse cap, listeners, no NaN) |
| `game-combat.test.mjs` | 17 | Movement/sprint/bounds/wall; carbine kill, fire-rate, falloff (exact formula from muzzle); manual/auto reload + switch-cancel; shotgun 7 pellets/heavy knockback/mag 6/reload; shove cone/cooldown/arc/range/kill; lure clamp/targeting/expiry/cooldown; orbital delay/falloff/kills/knockback/cooldown; all 11 archetypes killable by real fire; wave 7 real scheduler spawns all 11 + 8 elites ×1.6 HP/×1.15 scale; brute breach + gap crossing + reseal at 25% + full repair; repair cancel/out-of-range; revive 2.2 s/45% HP/cancel/priority over repair; squad AI fire/down/revive; targeting (stalker player/downed, brute ignores lure, no friendly fire); elite ×1.25 damage |
| `game-upgrades.test.mjs` | 13 | Every one of the 12 upgrades applied to max stacks (2, or 3 for carbine/shotgun/plating) with exact numbers and runtime behaviour: fortify reseal, carbine ×1.82/mag 48/reload, shotgun 13 pellets/knockback, medical heal + 1.41 s revive, lure 6.86 s/9 s/449.65 px, orbital 17.63 s/223.2 px reaching 200 px, plating 175 HP, repair 76.9 hp/s, shove 0.647 s/2.11 rad/562.5 knock, supply reload ×0.67 + refill, medic_squad +50 HP/×1.2544, stalker_breaker ×1.5625 vs stalkers/brutes only |

---

## 3. Functional verification highlights (all independently reproduced)

- **Boot / zero-network:** `window.__WZ3.ready`; 26 demo bodies north of wall animating live on title; 0 external requests; only local WOFF2 (Barlow Condensed 700, IBM Plex Mono 400) fetched; fonts loaded; no fetch/XHR/WebSocket.
- **Title / How-to:** copy, live diorama, one-click `방어 시작`; How-to opens via button, closes via X, Esc and starts via `#btn-howto-start`; focus returns; clicking title/modal/HUD buttons never fires.
- **Real input:** WASD/arrows/Shift; aim↔camera round-trip; LMB hold fires and mouseup stops; carbine kills a spawned walker; R reload; 1/2 switch + HUD; Space shove; Q lure; F strike warn → boom; Esc/P pause (clock, infected and reload timer frozen) and resume; pause buttons; M/HUD mute + title mute; volume slider (0..100); persistence of mute + volume across reload; no AudioContext before first gesture, running after.
- **Squad:** forced down → HUD card downed; hold E real key 2.2 s → active at 45% HP; prompt/progress visible; priority over wall repair; downed timer 22 s → death → `squad_lost`.
- **Wall:** breach → alert, red HUD, `data-level=breach`; hold E repairs, stays breached below 25%, reseals at 25%, full repair emits `wall_repaired`.
- **Defeat/victory:** both defeat screens (OPERATOR DOWN / SQUAD LOST copy, rank F, stats, buttons), victory (`생존`, rank, 8 stats), retry/title, keyboard Enter on focused retry.
- **Upgrades:** card click, keys 1/2/3; picks apply and refill; digit keys during upgrade do not switch weapon; 1.6 s lull then next wave.
- **Edge cases:** blur clears held keys/firing (no stuck input); double-Esc; pause during reload; live resize 1440→1024→1920→1280 with HUD overlap/scroll checks and aim re-validation; 10× reset/start keeps listener count at 77; double-click restart.
- **Audio smoke:** all events/phases exception-free; post-master peak 0.45–0.61, RMS 0.17–0.22, limiter reduction ≈ 0 to −0.09 dB, voices 12–15 → no clipping observed.

---

## 4. Defects

| ID | Severity | Area | Owner | One-line summary | Status |
|---|---|---|---|---|---|
| QA-R1-01 | **Major** | Difficulty / pacing | Design Lead + Gameplay Lead | Any active aim wins 5/5 with S rank, 0 wall hits, 0 damage; wall/repair/revive tension never triggers; expert run 4:11 | Open |
| QA-R1-02 | **Major** | Visual post-FX | Visual Lead | Scanline overlay stripes every white-hot silhouette; brutes read as ribbed masses at 1× | Open |
| QA-R1-03 | Minor | Visual / Rig | Visual + Creature | Silhouettes small at 1×, limb-loss stumps subtle, survivors read as glowing pins; player only told apart by label | Open |
| QA-R1-04 | Minor | Pacing / Visual | Design + Visual + Gameplay | Wave 1 first ~8–10 s nearly empty; spawn band off-screen above default camera; north field is a dead zone | Open |
| QA-R1-05 | Minor | UI typography | UI Lead | How-to body/tip/table copy 11.84–12.8 px at 1024/1280/1440 (contract ≥ 13 px; passes only at 1920) | Open |
| QA-R1-06 | Nit | UI | UI Lead | Weapon class micro-label truncates to `SLOT 01 // ASSAULT R…` at 1024×640 | Open |
| QA-R1-07 | Nit | Copy | Design + UI | Unit named `FLIR-3` on title/result but `FLIR-B // 60Hz` in HUD telemetry | Open |
| QA-R1-08 | Nit | Gameplay | Gameplay Lead | Every upgrade pick refills both mags (dilutes `supply`); `chooseUpgrade` does not itself enforce maxStacks (unreachable via offers) | Open |

### QA-R1-01 · Major · Difficulty too low; core wall/repair tension never triggers (Design + Gameplay)

**Repro (fast, Node):**
1. `node tools/qa-difficulty.mjs` — inspect `casual` and `late` profiles (or run `node tools/qa-difficulty.mjs --json`).
2. Or in browser: `node tests/e2e/qa-fullrun.mjs --profile=accurate` (4 min) and watch `wallHits`, `wallBreaks`, `squadDowns`, `playerHurt`.

**Expected (brief/GDD §2, §10):** pressure escalates across 7 waves; first brute threatens the wall in wave 3; wall segments get hit/broken; the player must choose between shooting, reviving, repairing; S rank is earned; run ≈ 6–9 min.

**Actual:**
- Real-browser bot (real DOM input, 1440×900): **victory 251 s (4:11)**, 289 kills (player 202 / squad 58 / strike 29), 717 player shots, rank **S (index 100)**, wall **100 %** (0 hits, 0 breaks), squad 3/3, **0 downs, 0 revives, 0 player damage**, max alive 19 (wave 7). Zero console issues; heap 6.11 MB. See `docs/screenshots/final/13-victory-fullrun-1440.jpg`, `%TEMP%\opencode\wz3-qa\fullrun-accurate.json`.
- 5-seed profiler (avg):

| Profile | Wins | Avg time | Avg rank index | Wall hits | Wall breaks | Downs | Player hurt |
|---|---|---|---|---|---|---|---|
| accurate — perfect aim, shotgun, all abilities, revive/repair/dodge | 5/5 (S) | 248.0 s | 100.0 | 0 | 0 | 0 | 0 |
| good — ±0.045 rad aim error, 0.25 s reaction, abilities | 5/5 (S) | 254.6 s | 100.0 | 0 | 0 | 0 | 0 |
| average — carbine only, ±0.09 rad, 0.45 s reaction, abilities | 5/5 (S) | 279.5 s | 100.0 | 0 | 0 | 0 | 0 |
| casual — carbine hold-fire, ±0.14 rad, 0.65 s reaction, no abilities/shotgun/move | 5/5 (S) | 291.8 s | 100.0 | 0 | 0 | 0 | 0 |
| late — only shoots infected that already crossed the wall, ±0.12 rad, 0.5 s reaction | 5/5 (S) | 348.1 s | 90.8 | 8.4 | 1.8 | 0 | 0 |
| idle — no player input (squad only) | 0/5 (defeat wave 4–5) | 214.1 s | 61.9 | 4.2 | 0.2 | 1.6 | 11.6 |

- Squad-only probe: clears waves 1–4 with the player doing nothing (32.2 / 37.9 / 47.8 / 62.5 s) and kills a lone brute in **6.1 s** (21 hits, 426 dmg).
- Brute stagger bug/behaviour compounding this: while a brute is winding up at the wall, squad carbine/rifle hits apply small staggers (0.024–0.045 s) and knockback; stagger sets `smashWinding=false`, the knockback pushes the brute out of the `atWall` box, which resets `smashCycle = 0`. Probe with squad firing: wall hits landed at t=1.9 s and 4.6 s (**2.7 s apart**, not 1.4 s) and the brute died at 6.1 s before a third hit. Brutes therefore almost never break a segment when the squad is alive.
- Pacing: expert 251 s; adding 6 human upgrade reads (≈ 50–70 s) gives ≈ 5.0–5.4 min, below the 6–9 min target. The `qa-fullrun` check `run length 280–560 s` fails (251 s) and is left visible.

**Evidence:** `%TEMP%\opencode\wz3-qa\fullrun-accurate.json`, `fullrun-accurate.log`, `difficulty-run1.log`/`difficulty.json`, `docs/screenshots/final/13-victory-fullrun-1440.jpg`.

**Recommendation (Design + Gameplay, in priority order — do not just tweak one number):**
1. **Make brutes reach and hit the wall under accurate fire:** brute HP 420 → ~650–750 (or small-arms resistance: squad damage vs brute ×0.5 / armor 30 %), speed 24 → 30–34; keep `wallDamage 62 / 1.4 s`. Preserve smash cycle progress through small staggers (or halve squad knockback/stagger on brutes) so the 1.4 s cadence holds. Target: ≥ 1 wall hit in wave 3 and ≥ 1 segment in danger/breached in waves 6–7 with accurate play.
2. **Cut the squad carry:** squad alone clears waves 1–4 and deals ~58–224 kills. Reduce squad cadence/uptime (e.g., carbine burst pause 1.55 → 2.1 s, rifle 2.6 → 3.2 s, shotgun 1.9 → 2.4 s) and/or range (620 → 520, 900 → 760), or raise wave 4–7 HP pools ×1.4–1.6.
3. **Raise late-wave concurrency & speed:** walkers 38 → 44–48, crawlers 30 → 34–36, wave 6–7 counts +15–20 % (or tighter gaps). Active-play max alive is currently 15–19 in waves 6–7; target 35–50. Stalkers: speed 76 → 88, damage 14 → 18, pairs from wave 5.
4. **Trim player safety:** orbital damage 240 → 180 or cooldown 34 → 42 s; plating +25 → +20; invulnerability 0.35 → 0.25 s; consider not refilling both mags on every upgrade (QA-R1-08).
5. **Make S rank earned:** require wall ≥ 90 % (or no breach) and no squad deaths for S, or raise S threshold to ≥ 93; shift speed points to full at ≤ 320 s / zero at ≥ 480 s (currently full at 400 s, zero at 560 s, so fast runs get full marks easily).
6. **Acceptance for Round 2:** `node tools/qa-difficulty.mjs` — accurate still wins (A/S) with ≥ 1 wall hit in wave 3 and ≥ 1 break/danger beat in waves 6–7; `good` wins with A/B and some downs; `casual` and `late` lose or barely survive (B/C, wall < 40 %); expert run ≈ 330–430 s game time; S rank no longer 100 % across active profiles.

### QA-R1-02 · Major · Scanlines stripe white-hot silhouettes into ribbed cutouts (Visual Lead)

**Repro:** open the game at 1440×900 or 1280×720 → title diorama, wave 4/7 fight (`docs/screenshots/final/01`, `04`, `05`, `07`, `10`), zoom into any body (crops: `%TEMP%\opencode\wz3-qa\crop-midfight.png`, `crop-brute.png`).

**Expected (brief §1, §4.5; reference.png):** solid white-hot bodies on dark ground; scanlines/noise/CRT as a subtle display treatment that does not cut the bodies apart; silhouettes read instantly.

**Actual:** `makeScanTile()` (4 px period, `rgba(0,0,0,0.17)` dark row + 0.06 + 0.015) is tiled over the whole frame at `globalAlpha 0.82` in play (`0.94` in menu) **after** silhouettes and bloom (`renderer.js` ~L75–87, ~L1631–1638). Every silhouette shows 6–12 horizontal dark bands; the bloom edge steps into a "venetian blind" fringe. At 1×: small bodies look like striped icons; brutes at the wall look like white ribbed blobs; limb-loss stumps and claws (which the rigs do draw) are masked by the bands. The rigs are not the problem — the post-process is.

**Evidence:** `docs/screenshots/final/01-title-1440.jpg`, `04-midfight-mixed-brutes-1440.jpg`, `05-horde-wave7-1440.jpg`, `10-lowhp-desperate-1440.jpg`; zoom crops in `%TEMP%\opencode\wz3-qa\crop-*.png`.

**Recommendation (Visual Lead):**
- Apply the scanline pass **before** drawing silhouettes + bloom (ground/HUD get CRT texture; bodies stay solid white-hot), then optionally a very faint 0.03–0.05 alpha scanline pass over everything for cohesion.
- If keeping it on top: suppress dark bands where luma is high (mask by silhouette/bloom alpha), or drop play alpha to ≤ 0.35 and menu to ≤ 0.45; widen period to 3 px with ≤ 0.08 dark row.
- Acceptance: at 1×, bodies read as continuous white shapes (no more than a barely perceptible 5–8 % luminance ripple); re-capture 04/05 for comparison.

### QA-R1-03 · Minor · Silhouette scale, limb-loss legibility and survivor/player distinction at 1× (Visual + Creature)

**Repro:** compare 1× gameplay (`04`, `05`, `07`, 1280 `15-horde-1280` in temp) with zoomed crop.

**Actual:** rigs are genuinely varied (brute bulk, crawler on all fours, one-arm/legless torsos, claws/jaws) and procedural animation runs, but at 1440×900 (camera zoom 1.125) infected are ~30–70 px tall and at 1280×720 ~25–60 px. At that size missing-limb stumps read as tiny notches; the worm (no limbs) and one-arm crawler read as small striped shapes. Survivors K-01…K-03 read as glowing pins/bottles with a thin barrel; the player is distinguishable mainly by the `K-00` label/chevron, not by silhouette.

**Recommendation:**
- P1: after QA-R1-02, raise play zoom ~12–20 % (e.g., camera zoom 1.25 at 1440×900, 1.12 at 1280×720) or increase small-archetype rig scale ×1.15–1.2; keep enough north field visible (see QA-R1-04).
- P1: exaggerate missing-limb reads — longer ragged stump with a darker inner notch and shoulder/hip drop, slightly thinner torso on the missing side.
- P2: survivors +10 % with thicker/longer weapon silhouettes; give the player a hotter core and a clear antenna/pack or brighter chevron.

### QA-R1-04 · Minor · Wave 1 opening is nearly empty; north field is a dead zone (Design + Visual + Gameplay)

**Repro:** start a run and watch the first 10 s without firing (`qa-e2e` wave-1 start; real idle clear time 32 s). In the real-time capture at T+11 s only 0–2 bodies were on screen (03 in `final/` is a staged opening cast for this reason).

**Actual:** spawn band is y 70–140 while the default camera view starts at world y ≈ 315–355 (1440×900 with player at y 790 and 75 px lookahead; ≈ 355–395 at 1280×720). Walkers at 38 px/s need ~11 s to reach the wall, so the top half of the screen is empty dark ground for the opening seconds, unlike `reference.png` where bodies fill the top half.

**Recommendation:**
- Design/Gameplay: move the spawn band to y ≈ 260–380 (or add a 2 s wave-start establishing pan/zoom-out to the north field) and add 1–2 early runner/hopper groups to wave 1 so contact happens within ~4–5 s.
- Visual: add more north-field ground storytelling (scorch marks, wrecks, corpses, heat residue) so the top half is not a dark void before bodies arrive.

### QA-R1-05 · Minor · How-to body copy below 13 px at ≤ 1440×900 (UI Lead)

**Repro:** `node tests/e2e/qa-layout.mjs` → 3 fails.

**Actual (computed px):**

| Viewport | `#howto-goal-detail` | `.howto-tips p` | controls `td` |
|---|---|---|---|
| 1024×640 | 12.32 | **11.84** | 12.00 |
| 1280×720 | 12.80 | **12.16** | 12.32 |
| 1440×900 | 12.80 | **12.16** | 12.32 |
| 1920×1080 | 13.76 | 13.12 | 13.28 |

Contract (ARCHITECTURE §12): Korean body copy minimum 13–14 px; UI notes claim ≥ ~13 px. Panel fits without scrolling at all four sizes (1024×640: panel 498 px tall inside 640, foot bottom 555, ~15 px spare). **Expected:** ≥ 13 px body copy at all desktop sizes.

**Recommendation:** set howto body/tips/table font-size to `clamp(13px, 0.95vw + 0.2vh, 14px)` and trim ~10 px of vertical gaps at ≤ 640 px height to keep it scroll-free.

### QA-R1-06 · Nit · Weapon class label truncation at 1024×640 (UI Lead)

At 1024×640 the weapon card reads `SLOT 01 // ASSAULT R…` (see `%TEMP%\opencode\wz3-qa\layout\hud-1024x640.png`). Shorten to `ASSAULT` or let the label shrink slightly; non-blocking (desktop target is 1280+).

### QA-R1-07 · Nit · Drone designation mismatch (Design + UI)

Title and result dossier show `FLIR-3`; HUD telemetry (from `STRINGS.hud.drone.feed`) shows `FLIR-B // 60Hz` (see `01-title-1440.jpg` vs `04-…`). Pick one (suggest `FLIR-3 // 60Hz`) in `config.js`.

### QA-R1-08 · Nit · Upgrade refill semantics / maxStacks (Gameplay Lead)

`chooseUpgrade()` calls `_refillPlayerWeapons()` for every upgrade, so `supply`'s "immediately refill ammo" has no distinct identity and every pick is more generous than GDD §7. Also `chooseUpgrade` accepts a maxed id if one were somehow offered; offers exclude maxed ids and 6 picks over 12 upgrades always leave ≥ 9 eligible, so it is unreachable in normal play. Document or tighten in Round 2 if desired.

---

## 5. Visual / UX review (screenshots inspected at 1× and zoomed)

Reviewed: `docs/screenshots/final/01`–`14`, plus temp layout captures (`%TEMP%\opencode\wz3-qa\layout\*`) at 1024×640, 1280×720, 1440×900, 1920×1080 and crops.

### What works well (keep)
- **Title key art** (`01`, `02`): strong asymmetric lockup (huge `잔열` + condensed `RESIDUAL HEAT` + amber subline), live swarm diorama on the right with reticle and telemetry rails, clear primary CTA. Feels like a designed product, not a template.
- **HUD** (`03`–`10`): clinical telemetry strip, 5-segment wall gauge, big ammo/HP numerals, squad cards with states/countdowns, ability bars with cooldown numbers, contextual `E` prompt with progress bar, speaker-tagged subtitles. No overlaps, no scrollbars, center playfield kept clear across all 4 viewports. Low-HP red edge pulse and breach alert are immediately legible.
- **Screens** (`11`–`14`, howto): upgrade cards (tags, icons, stack pips, key hints), pause (controls + volume), victory (warm amber, `생존 / SURVIVED`, dossier with rank emblem S and 8 stats) and defeat (red, `전선 붕괴 / LINE BREACHED`, `OPERATOR DOWN / 신호 소실` or `SQUAD LOST / 분대 전멸`, rank F) are cohesive and polished. Korean typography is sharp; hierarchy is clear.
- **FX** (`08`, `09`): lure ring + cluster, orbital lance circles/`ORBITAL LANCE T-0.x`, blast flash/debris, tracers, wall breach gap with jagged edges and repair ring — strong, readable, on-brand.
- **World**: textured asphalt, sandbags, crates, wall hazard stripes, extraction marking, cables/roots give a believable top-down site; bloom does not wash out the HUD.

### What weakens the fantasy (honest critique)
1. **Striped bodies (QA-R1-02, Major):** scanlines are the dominant texture on every silhouette. At 1× the bodies look like white barcodes/ribbed cutouts; brutes become white striped masses at the wall; the "armless torso clawing to the wall" is not a signature sight yet because you cannot see its edges/stump. This is the #1 visual fix.
2. **Scale & limb reads (QA-R1-03, Minor):** camera is pulled far enough back that bodies are small; rig detail (claws, jaw, missing limbs, IK gait) only shows when zoomed. Survivors read as pins; player identity depends on label.
3. **Empty opening field (QA-R1-04, Minor):** first seconds show an empty dark north half; reference.png is dense with bodies top-to-bottom. Combined with QA-R1-01, the early game looks and plays quiet.
4. **Palette vs reference (observation, not a defect):** game ground is blue-grey with amber/yellow hazard paint and cyan IFF; reference is near-monochrome black/white with red. The game is coherent, but desaturating the ground ~15 % and pulling yellow hazard paint toward bone/amber-grey would let white-hot bodies and red threats dominate more like the reference.
5. **Minor UI polish:** how-to body font size (QA-R1-05), 1024 truncation (QA-R1-06), FLIR naming (QA-R1-07).

### Prioritized recommendations

| Priority | Owner | Change | Why |
|---|---|---|---|
| **P0** | Visual | Move scanlines under silhouettes/bloom (or mask them out of hot bodies); faint top pass only | Restores solid white-hot bodies; biggest single visual win (QA-R1-02) |
| **P0** | Design + Gameplay | Retune difficulty per QA-R1-01 (brute durability/cadence, squad DPS, late-wave speed/count, S criteria) | Restores urgency/desperation, wall-repair and revive loops, earned S rank, 6–9 min run |
| **P1** | Visual + Creature | +12–20 % play zoom or rig scale; exaggerate stumps/one-sided shoulders; thicker weapons, player hot core/antenna | Makes missing-limb silhouettes and player identity read at 1× (QA-R1-03) |
| **P1** | Design + Visual + Gameplay | Spawn closer / wave-start establishing pan / denser north-field set dressing; early runners in wave 1 | Removes empty opening and dead top half (QA-R1-04) |
| **P1** | UI | How-to body/tips/table ≥ 13 px while keeping 1024×640 scroll-free | Contract readability (QA-R1-05) |
| **P2** | Visual | Desaturate ground slightly; reduce amber/yellow paint; keep red exclusive to threat | Closer to reference FLIR palette |
| **P2** | UI/Design | Weapon label truncation; unify `FLIR-3` copy | Polish (QA-R1-06/07) |

---

## 6. Difficulty & pacing evidence (detail)

Profiler: `tools/qa-difficulty.mjs` — real `Game`/`infected`/`rig`/`config` in Node at 20 Hz fixed step, 5 seeds per profile (`default, 1, 2, 3, 4`). "accurate" matches the browser bot; "casual" holds fire at the nearest visible target with ±0.14 rad wobble refreshed every 0.35 s and 0.65 s retargeting, never uses abilities, shotgun, shove, movement, revive or repair; "late" only fires at infected that already crossed the wall.

Key per-seed facts:
- **accurate**: 5/5 victory, 245.9–249.3 s, rank S (index 100), 100 % wall, 0 damage; kills split player ≈ 193–201 / squad 64–78 / strike 16–31.
- **good**: 5/5, 252.8–256.4 s, S, 0 wall hits, 0 hurt.
- **average**: 5/5, 271.5–290.7 s, S, 0 wall hits, 0 hurt; squad takes 93–116 kills.
- **casual**: 5/5, 272.6–300.4 s, S, 0 wall hits, 0 hurt; squad 113–165 kills, player 124–176.
- **late**: 5/5, 335.5–362.2 s, S (index 90.8 avg), wall 60–76 %, 1–2 breaches, 6–10 wall hits, still 0 player hurt and 0 downs; player only lands 65–95 kills while the squad does 194–224.
- **idle**: 0/5 — player dies in waves 4–5 (168.8–243.7 s); 1.6 squad downs avg; squad alone still clears waves 1–4.

**Interpretation:** the squad is an auto-win backbone through wave 4 and a major DPS share through wave 7; the player's marginal contribution is mostly "hold fire at the screen". Because infected die before reaching the wall, the wall (220 HP/segment, brute 62 dmg/1.4 s) is effectively decorative in normal play, and revive/repair are never needed. Only deliberately letting the wave cross the wall produces 1–2 breaches, and even that still ends in S. Tuning must raise pressure enough that the wall is hit/breached in waves 3 and 6–7 for accurate play, and that casual/late profiles no longer cruise to S.

**Pacing:** DoD target 6–9 min. Expert bot 251 s (4:11) + 6 human upgrade reads (≈ 50–70 s) ≈ 5.0–5.4 min; casual 292 s + reads ≈ 5.7–6.0 min. Fixing difficulty (more HP, slower kills) should naturally bring active runs into the 6–9 min window; verify in Round 2.

---

## 7. Performance & memory (detail)

`node tests/e2e/qa-perf.mjs` — 70 mixed infected (wave-7 composition, all 11 archetypes, 3 brutes) spawned across the north field, held fire + cursor sweep for 8 s, subsystem timings instrumented by wrapping `game.update` / `renderer.render` / `ui.update`:

| Run | Viewport | FPS | Frame p50 / p95 / p99 / max (ms) | render p50 / p95 (ms) | update p50 | ui p50 | Alive avg / max | Frames > 33 / > 50 ms |
|---|---|---|---|---|---|---|---|---|
| headless-default | 1280×720 | 59.4 | 16.7 / 16.8 / 16.8 / 66.6 | 2.0 / 2.5 | 0.6 | 0.1 | 59.0 / 70 | 2 / 2 (of 473) |
| headless-default | 1440×900 | 60.0 | 16.7 / 16.8 / 16.8 / 16.9 | 2.0 / 2.6 | 0.6 | 0.1 | 59.4 / 70 | 0 / 0 (of 479) |
| headless-gpu-angle (GTX 1660 Ti) | 1440×900 | 60.0 | 16.7 / 16.8 / 16.9 / 16.9 | 2.0 / 2.5 | 0.5 | 0.1 | 60.3 / 70 | 0 / 0 |
| headless-gpu-angle | 1280×720 | 60.0 | 16.7 / 16.8 / 16.9 / 16.9 | 1.9 / 2.5 | 0.6 | 0.1 | 63.7 / 70 | 0 / 0 |

The single 66.6 ms outlier at 1280×720 default occurred once during the warm-up sweep (2/473 frames); GPU runs had zero long frames. 1920×1080 was layout-audited only, not perf-measured. Headless software rendering was not forced; both default and explicit GPU paths used hardware ANGLE here, so low-end integrated GPUs remain an untested risk (canvas 2D + bloom buffers, DPR capped at 2).

**Memory / listeners across 5 restarts** (CDP `HeapProfiler.collectGarbage` + `Runtime.getHeapUsage`, each cycle: start → play wave 5 with spawns/fire/lure/strike/pause → title):

| Cycle | Heap (MB) | DOM nodes | EventBus listeners / types | Audio voices |
|---|---|---|---|---|
| 0 (fresh title) | 3.48 | 555 | 77 / 30 | 0 |
| 1 | 5.83 | 554 | 77 / 30 | 12 |
| 2 | 5.90 | 554 | 77 / 30 | 14 |
| 3 | 5.90 | 554 | 77 / 30 | 14 |
| 4 | 6.03 | 554 | 77 / 30 | 17 |
| 5 | 6.13 | 554 | 77 / 30 | 14 |

+0.30 MB over cycles 1→5, DOM/listeners constant, voices bounded (12–17); corpses capped at 36 (unit tests), infected cleared on restart. No leak signal.

---

## 8. Audio smoke (detail)

- Autoplay: before any gesture `audio.getDebugInfo().state === 'none'`, `audio.ctx === null`; after first pointer gesture `ready === true`, `ctx.state === 'running'`.
- Event sweep (shots, hits, kills, shove, lure, strike warn/boom, wall hits/break, squad down/revive, upgrade, victory, defeat, menu, restart): zero exceptions, zero console messages.
- Post-master meter during wave 7 combat: peak 0.45–0.61, RMS 0.17–0.22, limiter reduction ≈ 0 to −0.09 dB → **no clipping**; voices 12–15. (Audible mix/quality was not judged by ear — QA runs headless; no objective clipping or error signals.)
- Persistence: mute (`M`, HUD button, title button) and master volume (0.35 via pause slider, 0–100 range) survive `page.reload()`; HUD `aria-pressed`/labels sync; `M` toggles correctly.

---

## 9. Deploy readiness

- `index.html`: all `src`/`href` relative (`./styles/…`, `./src/main.js`); no inline JS; favicon/grain are data URIs; fonts local WOFF2 + OFL licenses; `.nojekyll` present.
- `styles/*.css`: no external/absolute `url()`; `src/**`: no `http(s)` literals, no `fetch`/XHR/WebSocket/EventSource.
- Simulated Pages subpath (`tools/serve-subpath.mjs`, root `/` → 404): app boots, fonts load, every resource is under `/wz3/`, run starts and accepts input/audio, zero console issues.
- Live URL `https://caffeinesongsari.github.io/wz3/` is **not verified** here (boss-owned deploy). After deploy, run `WZ3_URL=https://caffeinesongsari.github.io/wz3/ node tests/e2e/qa-e2e.mjs` (or a smoke subset) for the final live check.

---

## 10. Round 2 re-test plan

1. Re-run `npm test`, `qa-e2e`, `qa-edge`, `qa-deploy` — must stay 100 % (regression gate).
2. `qa-layout` — expect 120/120 after QA-R1-05 (how-to ≥ 13 px, still scroll-free at 1024×640); confirm QA-R1-06 if addressed.
3. `qa-fullrun` — after QA-R1-01 tuning, expect victory within 280–560 s game time, ≥ 1 wall hit in wave 3 and wall hits/breaks in waves 6–7, at least some squad downs/player damage, S not automatic; check zero console issues and heap.
4. `tools/qa-difficulty.mjs` — acceptance targets in QA-R1-01 §6 (accurate A/S with wall pressure; good A/B; casual & late lose or barely survive; idle still loses).
5. Visual re-capture (`qa-shots`) — compare 04/05/07 before/after scanline fix (QA-R1-02) and silhouette scale/limb changes (QA-R1-03); verify 1× bodies are solid white-hot and missing limbs read; check wave-1 opening (QA-R1-04).
6. `qa-perf` — confirm 60 fps / no long frames still holds after any FX/rig changes (especially if bloom/scanline pass is restructured).
7. Audio smoke — confirm no new exceptions after any audio changes.
8. Final: boss deploys, QA runs live-URL smoke (D9).

---

## 11. QA-owned files added / changed

- `tests/unit/_helpers.mjs`, `config.test.mjs`, `infected.test.mjs`, `game-flow.test.mjs`, `game-combat.test.mjs`, `game-upgrades.test.mjs` (68 tests).
- `tests/e2e/lib.mjs`, `qa-e2e.mjs`, `qa-edge.mjs`, `qa-layout.mjs`, `qa-perf.mjs`, `qa-deploy.mjs`, `qa-fullrun.mjs`, `qa-shots.mjs`.
- `tools/qa-difficulty.mjs`, `tools/serve-subpath.mjs` (`tools/serve.mjs` untouched).
- `package.json`: added `qa:*` scripts + `playwright` devDependency (runtime site unchanged, zero runtime deps).
- `docs/QA_REPORT.md`, `docs/QA_CHECKLIST.md`, `docs/screenshots/final/01…14` (14 JPEGs, ~2.9 MB total).
- No feature module was modified.

### Final screenshot index (`docs/screenshots/final/`)

| File | Scene |
|---|---|
| `01-title-1440.jpg` | Title / live diorama, 1440×900 |
| `02-title-1280.jpg` | Title, 1280×720 |
| `03-wave1-early-1440.jpg` | Wave 1 opening (staged representative cast): walkers/crawlers at wall, player at start |
| `04-midfight-mixed-brutes-1440.jpg` | Wave 4 mixed archetypes + 2 brutes at wall, player + squad |
| `05-horde-wave7-1440.jpg` | Wave 7 flood: 58 infected incl. 3 brutes at wall |
| `06-brute-breach-repair-1440.jpg` | Segment 3 breached, hold-E repair prompt, downed K-01, brute at gap |
| `07-squad-down-revive-1440.jpg` | Squad down, hold-E revive ring/prompt, mixed threats north |
| `08-lure-orbital-strike-warn-1440.jpg` | Thermal lure + orbital lance countdown over cluster |
| `09-lure-orbital-strike-boom-1440.jpg` | Orbital detonation, debris, cooldowns |
| `10-lowhp-desperate-1440.jpg` | 17/100 HP critical state, red edge pulse, swarm south of wall |
| `11-upgrade-cards-1440.jpg` | Upgrade screen, 3 cards |
| `12-pause-1440.jpg` | Pause overlay |
| `13-victory-fullrun-1440.jpg` | Victory result from the genuine browser full run (04:11, 289 kills, S, 100 % wall, 3/3 squad) |
| `14-defeat-player-down-1440.jpg` | Defeat result (`player_down`, rank F) |
