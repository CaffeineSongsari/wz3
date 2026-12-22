# WZ-3 : 잔열 — QA Traceability Checklist (Round 2 — release gate)

> Owner: QA Lead. Companion to `docs/QA_REPORT.md` (Round 2 section at top; Round 1 report archived below it).
> Status legend: **PASS** = independently verified by automated test + evidence; **PARTIAL** = works, with a residual issue noted; **FAIL** = requirement not met; **NOT VERIFIED** = outside QA's environment (boss-owned).
> Round 2 code under test: last feature change 11:34 (`src/game/config.js`); Round 2 suites ran 11:40–12:20.

## 1. Round 2 verification runs (all re-runnable)

| Suite | Command | Result (Round 2) | Evidence |
|---|---|---|---|
| Unit / logic (Node built-in runner, no browser) | `npm test` | **76 / 76 pass**, exit 0 (config 12, infected 13, game-flow 18, game-combat 19, game-upgrades 14) | `tests/unit/*.test.mjs` |
| Browser E2E — real Chrome, real input (1440×900 + 1280×720 + audio smoke) | `node tests/e2e/qa-e2e.mjs` | **140 / 140 pass** | `tests/e2e/qa-e2e.mjs` |
| Edge cases (start-from-howto, dbl-click restart, blur, live resize, focus/Enter, 10× restart) | `node tests/e2e/qa-edge.mjs` | **22 / 22 pass** | `tests/e2e/qa-edge.mjs` |
| Responsive / overflow / overlap / truncation (1024×640, 1280×720, 1440×900, 1920×1080) | `node tests/e2e/qa-layout.mjs` | **124 / 124 pass** | `%TEMP%\opencode\wz3-qa\layout\*.png`, `layout-summary.json` |
| Performance + leaks (70 mixed infected + ~48 realistic W7 peak; 5 restarts) | `node tests/e2e/qa-perf.mjs` | **17 / 17 pass** (FPS finding QA-R2-02) | `%TEMP%\opencode\wz3-qa\perf-report.json` |
| Deploy readiness (relative URLs, zero network, `/wz3/` subpath) | `node tests/e2e/qa-deploy.mjs` | **15 / 15 pass** | `tests/e2e/qa-deploy.mjs`, `tools/serve-subpath.mjs` |
| Full 7-wave real-browser auto-bot run (real DOM input events, 1440×900) | `node tests/e2e/qa-fullrun.mjs --profile=accurate` | **10 / 11** — 1 fail = run length 328.2 s vs 330 s floor (QA-R2-01, borderline) | `%TEMP%\opencode\wz3-qa\fullrun-accurate.json`, `docs/screenshots/final/14-victory-fullrun-1440.jpg` |
| Difficulty profiler (6 skill profiles × 5 seeds, Node sim) | `node tools/qa-difficulty.mjs` | data only — confirms Round 2 tuning (see report §R2-5) | `tools/qa-difficulty.mjs` |
| Screenshot capture (staged + real opening) | `node tests/e2e/qa-shots.mjs` | 19 candidates, 4/4 pages console-clean; 18 selected | `docs/screenshots/final/` (Round 1 archived in `docs/screenshots/round1/`) |

Environment: Windows 11, Node v24.22.1, npm 11.19.1, system Chrome + Playwright 1.66.1 (devDependency; headless, `--autoplay-policy=user-gesture-required`), GPU via ANGLE/D3D11 (NVIDIA GTX 1660 Ti). Static server `node tools/serve.mjs 4185`.

## 2. Round 1 defects — status after independent Round 2 verification

| ID | Severity | Summary | Round 2 verification | Status |
|---|---|---|---|---|
| QA-R1-01 | Major | Difficulty too low; wall/repair/revive tension never triggers; S ubiquitous | Profiler: accurate 5/5 **A4 S1** (324.6 s, 11.6 wall hits, 2.4 breaks, 1.8 downs); good 5/5 A5 (320.8 s, 1.8 breaks); average 5/5 A4 B1 (339.9 s); **casual 0/5** (defeat W5–6); **late 0/5** (defeat W5–6); **idle 0/5** (defeat W2, 87.5 s). Real-browser run: 388 kills, wall 82 %, 10 wall hits, 2 breaches (both repaired), max alive 57, rank A (idx 95.01, wall gate blocks S), squad share 11.1 %. W3 wall hits 5/5 accurate/good/average. S earned once in 15 active runs (accurate seed 3: idx 97.78, wall 91 %, 3 living, 0 deaths). Browser game time 328.2 s — 1.8 s under 330 s floor → **QA-R2-01** | **FIXED** (borderline pacing → QA-R2-01) |
| QA-R1-02 | Major | Scanline overlay stripes white-hot silhouettes | Bodies now solid white; measured luminance ripple on a brute body column **5.9 %** (240–255, target 5–8 %); scanlines visible on ground/cold layers only; verified at 1× and 2× crop across title, HUD, horde, FX | **FIXED** |
| QA-R1-03 | Minor | Silhouettes small; stumps subtle; survivors read as pins | Play zoom 1.26 @1440×900 / 1.12 @1280×720; brute/crawler/armless/tripod/worm read as distinct bodies; stumps/notches visible; survivors read as armed humans with carbine/shotgun/rifle; player K-00 distinct | **FIXED** |
| QA-R1-04 | Minor | Empty opening; north field dead zone | Spawn band 270–360 + intro 1.2 s; real (unstaged) wave-1 capture at T+4 s shows infected at the wall; establishing north camera bias; north-field wreck/stencils/vents/embers | **FIXED** |
| QA-R1-05 | Minor | How-to body copy 11.84–12.8 px | 13.0 px @1024×640, 13.6 @1280×720, 14.0 @1440×900/1920×1080; panel fits scroll-free at all 4 sizes | **FIXED** |
| QA-R1-06 | Nit | `ASSAULT R…` truncation at 1024×640 | Label reads `SLOT 01 // ASSAULT`; scrollWidth ≤ clientWidth at all 4 viewports | **FIXED** |
| QA-R1-07 | Nit | FLIR-3 vs FLIR-B copy mismatch | `STRINGS.hud.drone.feed = "FLIR-3 // 60Hz"`; no `FLIR-B` left in STRINGS; visible in HUD | **FIXED** |
| QA-R1-08 | Nit | Every pick refilled mags; maxStacks not enforced in chooseUpgrade | Only `supply` refills (verified for all 12 upgrades in unit + E2E); `chooseUpgrade` rejects unoffered/maxed ids; carbine/plating capped at 2 stacks | **FIXED** |

## 3. Round 2 new findings

| ID | Severity | Area | Owner | Summary | Status |
|---|---|---|---|---|---|
| QA-R2-01 | Minor (borderline) | Pacing | Design + Gameplay | Real-browser expert bot finishes in **328.2 s** game time — 1.8 s under the 330–430 s target floor (instant keyboard upgrade picks). With 6 human upgrade reads (~48–72 s) real sessions are ≈ 6.3–6.7 min, inside DoD 6–9 min. Optional nudge per GDD §10 lever (carbine `fireRate` 7.5 → 7.3 or +1–2 heavy W7 bodies) or accept | Open (non-blocking) |
| QA-R2-02 | Minor | Performance | Visual | Frame cadence **56.8–56.9 fps** (p50 17.5–17.6 ms, p95 18.2–18.3 ms) at 44–70 infected — and also on title (57.0) / pause (56.9) — vs 60.0 fps in Round 1. Render self-time only 1.8–2.3 ms; stable, 0–1 frames >33 ms per 8 s, 0 >50 ms | Open (non-blocking) |
| QA-R2-03 | Nit | Visual polish | Visual | Dense wall clusters (brute + 3–4 bodies) merge into one solid white mass; individual bodies readable outside clusters, brute still marked by red brackets | Open (polish) |

## 4. Brief §1 — User requirements (Round 2)

| # | Requirement (BRIEF.md) | Verification | Status | Notes |
|---|---|---|---|---|
| U1 | Fantasy: survivors pinned behind ONE wall; infected relentlessly crawl/limp/climb/smash; urgent, desperate, hopeless — but winnable | Profiler, browser full run, screenshots 03–11 | **PASS** | Brutes now reach and hammer the wall (W3 hits 5/5; browser run: 10 wall hits, 2 breaches repaired, wall 82 %); casual/late/idle all lose; accurate/good win with A/S; squad support 8–11 % of kills. |
| U2 | Thermal/FLIR look: white-hot silhouettes on charcoal, restrained red, scanlines, HUD, telemetry | Screenshots 01–17, ripple measurement | **PASS** | Bodies solid white-hot (5.9 % ripple); CRT texture retained on cold layers; red reserved for threats/alerts. |
| U3 | Silhouettes read instantly, eerie, procedural; limb-loss readable | Rig unit tests, screenshots 04–06/11/17 + crops | **PASS** (QA-R2-03 polish) | 11 archetypes read as distinct bodies at 1.26× zoom; stumps/one-sided bodies visible; survivors armed & distinct. Dense wall clusters merge (Nit). |
| U4 | Infected variety & relentless crawl/limp/climb/smash | `config`/`infected`/`game-combat` tests, wave-7 scheduler (106 spawns, 9 elites, 3 brutes) | **PASS** | All 11 archetypes + 8 limb signatures preserved; new speeds (walker 44 … stalker 86/dmg 17, hopper 30–112). |
| U5 | Static zero-dependency delivery under `/wz3/`; no network | `qa-deploy` 15/15; E2E network assertions | **PASS** (static/subpath) / **NOT VERIFIED** (live URL) | Live GitHub Pages deploy is boss-owned; re-run `qa-deploy` + live smoke after deploy. |
| U6 | Independent QC verification before reporting | This checklist + report | **PASS** | All findings reproduced by QA-owned scripts. |

## 5. Brief §4 — Definition of Done (Round 2)

| # | DoD item | Verification | Status | Notes |
|---|---|---|---|---|
| D1 | Plain static server; zero console errors/warnings | E2E 140, edge 22, layout 124, perf 17, deploy 15, fullrun 11 checks | **PASS** | 0 errors/warnings/page errors/failed/external requests in every run incl. 328 s full run. |
| D2 | Title striking, explains fiction, one-click start, How-to | E2E, layout, screenshots 01/02/18 | **PASS** | New title diorama (solid bodies, brute center) reads strongly. |
| D3 | Full run ≈ 6–9 min: 7 waves, upgrades, victory, both defeats, retry, pause, mute, volume | Full-run bot, profiler, E2E | **PARTIAL** | All systems work; 388 kills, 6 picks, victory 328.2 s bot game time (1.8 s under 330 s floor; ≈ 6.3–6.7 min with human upgrade reads). **QA-R2-01**. |
| D4 | Every archetype & limb variant renders/reads; crawlers/limpers reach wall, climb, attack | `infected` tests, wave-7 scheduler, screenshots | **PASS** | Zoom + rig updates + scanline fix make bodies read; dense-cluster polish QA-R2-03. |
| D5 | Thermal look matches reference mood; gameplay readable at all times | Visual review of 18 final screenshots + layout audits | **PASS** | Wall + player + approach band framed; HUD clear of center; 1024×640–1920×1080 clean. |
| D6 | Fully synthesized Web Audio; autoplay respected; mute persists | E2E audio smoke | **PASS** | Context none before gesture, running after; peak 0.61 / RMS 0.21 (no clipping); no exceptions across all events/phases; mute + volume persist. Audible quality not judged by ear. |
| D7 | Stable 60 FPS at 1280×720–1920×1080 with 60+ infected; no leaks | `qa-perf` (17 checks), restart soak | **PARTIAL** | Leaks: PASS (heap 5.88→6.36 MB over 5 restarts, DOM 554, listeners 77, voices 9–12). FPS: **56.8–56.9 fps** steady (p50 17.5 ms, p95 18.2 ms; 0–1 long frames/8 s) — ~5 % below 60 target (**QA-R2-02**). 1920×1080 layout-only. |
| D8 | QA passes on 1440×900 & 1280×720; screenshots reviewed; no blockers; report | This report/checklist | **PASS** (with 2 non-blocking Minors + 1 Nit) | No functional or visual blockers. |
| D9 | Deployed to GitHub Pages and verified live; README docs | `qa-deploy` static/subpath; README read | **PARTIAL / NOT VERIFIED** | Subpath `/wz3/` simulated and passing; live deploy boss-owned. |

## 6. Round 2 feature-specific checks

| Area | Verification | Status |
|---|---|---|
| Config totals 18/28/38/50/62/86/106 = 388; brutes 0/0/1/1/2/2/3 = 9; elites 0/0/0/5/7/9/9 = 30; last spawns 13.2/17.8/26.0/31.2/36.5/45.2/54.0; pockets ≤ 8 (max 7) | `config.test.mjs` | **PASS** |
| Spawn band 270–360 (`WORLD.spawnY=270, spawnJitter=90`), brutes spawn-ahead (north-lane x 960–1000, y 470–478; west 330–420 / east 1500–1590 at band y) | `config.test.mjs`, `game-flow` schedule + smasher-focus tests | **PASS** |
| Brute hyper-armor: light fire keeps 1.4 s cadence & anchor; shove heavy stagger cancels; orbital heavy flag; shove reach = 82 + radius×scale×0.75 (planted brute at ~96 px reachable, 104 px walker not) | `infected.test.mjs` (2), `game-combat.test.mjs` (2) | **PASS** |
| Squad nerf: damage ×0.42, ×0.45 vs brutes; slow cadence/ranges; idle loses wave 2; squad kill share ≤ 25 % | `game-combat` squad nerf test, `game-flow` idle test, `qa-fullrun`, profiler | **PASS** |
| Upgrades: carbine ×1.16/+4/×0.92 max 2; orbital ×0.80/×1.15 max 2 (40 s/150 → 25.6 s/198.4); plating +20/+20 max 2; only supply refills; chooseUpgrade rejects unoffered/maxed | `game-upgrades` (14), `game-flow` validation test | **PASS** |
| Player trims: invuln 0.25, strike 40 s / 190 dmg / 150 radius, carbine fireRate 7.5; aim turn 5 rad/s; 0.2 s switch lockout | `config`, `game-combat` | **PASS** |
| Rank: 45/25/20/10 weights, speed full ≤320 s → 0 ≥480 s, S iff index ≥ 90 + wall ≥ 0.90 + squadLiving 3, A ≥ 72, B ≥ 55, C, F defeat; `rankGate`/`sEligible` | `game-flow` rank test (9 scenarios) + bot run | **PASS** |
| Copy: `FLIR-3 // 60Hz`, updated upgrade descriptions, S desc aligned with gate | `config.test.mjs`, screenshots | **PASS** |
| UI: how-to ≥ 13 px & scroll-free at all 4 viewports; weapon class not truncated at 1024×640 | `qa-layout` 124/124 | **PASS** |
| Audio regression | E2E audio smoke | **PASS** |
| Deploy regression (zero network, `/wz3/` subpath) | `qa-deploy` 15/15 | **PASS** |
