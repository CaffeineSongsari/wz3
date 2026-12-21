# WZ-3: 잔열 (RESIDUAL HEAT) — Project Brief

> Single source of truth for the team. Read this before touching code.
> Reference image: `reference.png` (460×296 thermal concept shot; ignore the white capture lines on the left/top).

## 1. What the user asked for (do not lose this)

- **Fantasy**: Survivors are pinned behind ONE wall while infected flood toward them. It must feel urgent, desperate, and hopeless — but still playable and winnable.
- **Look**: Overhead **thermal / FLIR drone camera** aesthetic. Near-monochrome white-hot silhouettes on charcoal/black, restrained red target accents, scanlines, HUD reticles, telemetry. This hides asset limitations and creates a cold, unfamiliar mood.
- **Silhouettes**: Because bodies are mostly white heat shapes, each silhouette must read instantly and feel **eerie**. Animation is **procedural** in the spirit of Rain World: soft-body wobble, IK limbs, twitchy weight shifts, jerky lunges, dragging limbs — never canned sprite loops.
- **Infected variety** (minimum):
  - Locomotion: crawling, limping, walking, running, pulling/dragging.
  - Bodies: missing one leg, both legs, one arm, both arms, one arm + two legs, two arms + one leg, and more invented variants.
  - They must **relentlessly** crawl and limp toward survivors. An armless, legless torso or a one-armed crawler clawing its way to the wall must be a signature sight.
- **Delivery**: No server budget → **single-player static web game deployable on GitHub Pages**. Auth: VS Code's GitHub login (Windows credential manager, account `CaffeineSongsari`).
- **Process**: Use subagents as unlimited teams (leads, devs, QC). QC must independently verify and send fixes back to dev before reporting to the user.
- **Context discipline**: The main session is the boss's only session with the user. Delegates write findings to files and return short reports. Boss keeps the main context lean.

## 2. Product decisions (boss, locked unless QC proves a blocker)

- **Repo**: `CaffeineSongsari/wz3` (public). **URL**: https://caffeinesongsari.github.io/wz3/
- **Engine**: Zero-dependency HTML5 Canvas 2D + Web Audio + DOM UI. No runtime CDN or external asset dependency. Static files served from repo root.
- **Title**: `WZ-3 : 잔열` / `RESIDUAL HEAT`.
- **Core loop**: 7 escalating waves. Player is one of four survivors holding a 5-segment barricade wall. Move/fire/shove, revive downed squadmates, repair wall segments, throw a thermal lure, call an orbital thermal lance. Clear a wave → pick 1 of 3 upgrades → next wave. Survive wave 7 → extraction/victory. Player dies or all squadmates dead → defeat.
- **Tone**: Clinical drone telemetry vs. visceral body horror. Korean primary copy, English technical microcopy (e.g. `THERMAL OPTIC`, `SIGNAL LOST`).
- **Input**: Desktop keyboard + mouse (WASD/arrows, mouse aim/fire, Shift sprint, Space shove, R reload, E hold interact, Q lure, F orbital strike, 1/2 weapons, Esc pause). Title/pause/result screens usable by mouse; no mobile requirement, but layout must not break on smaller windows.
- **No backend, no login, no analytics, no network calls at runtime.**

## 3. Controls

| Input | Action |
|---|---|
| `WASD` / arrows | Move |
| `Shift` (hold) | Sprint |
| Mouse move | Aim |
| Left mouse (hold) | Fire current weapon |
| `1` / `2` | Carbine / Shotgun |
| `R` | Reload |
| `Space` | Shove (arc knockback, also breaks grabs) |
| `E` (hold) | Revive downed squadmate first; otherwise repair nearby wall segment |
| `Q` | Throw thermal lure at cursor (within range; lures infected for a few seconds) |
| `F` | Mark orbital thermal strike at cursor (short delay, radial burn, cooldown) |
| `Esc` / `P` | Pause / resume |
| `M` | Mute toggle |

## 4. Definition of done

1. `index.html` runs from a plain static server with zero console errors/warnings in Chromium.
2. Title screen is visually striking, explains the fiction, and starts a run in one click; How-to-play is available.
3. Full run is completable in roughly 6–9 minutes: all 7 waves, upgrades, victory screen, defeat paths, retry, pause, mute and volume controls all work.
4. Every infected archetype and limb-loss variant visibly renders and reads as a silhouette; procedural animation is smooth and uncanny; crawlers/limpers reach the wall and climb/attack.
5. Thermal look matches the reference mood: overhead, white-hot silhouettes on dark textured ground, glow/bloom, scanline/noise/CRT treatment, red target/HUD accents, diegetic drone telemetry. Gameplay stays readable at all times.
6. Audio: fully synthesized Web Audio ambience, gunshots, impacts, growls, UI, stings; browser autoplay policy respected; mute persists.
7. Performance: stable 60 FPS target at 1280×720–1920×1080 with 60+ infected on screen; no unbounded arrays/leaks across retries.
8. QA passes on desktop 1440×900 and 1280×720: unit/logic tests, browser E2E flow, screenshots reviewed, no blockers. QA report in `docs/QA_REPORT.md`.
9. Deployed to GitHub Pages and verified live (HTTP 200, assets load, run starts). README documents controls and dev commands.

## 5. Team & file ownership (avoid concurrent-edit conflicts)

| Team | Owns | Must not edit |
|---|---|---|
| Boss | `docs/BRIEF.md`, `docs/ARCHITECTURE.md`, `src/core/math.js`, `src/core/events.js`, `src/core/rng.js`, git/deploy | feature modules |
| Design Lead | `docs/GDD.md`, `src/game/config.js` | other `src/**` |
| Gameplay Lead | `src/game/game.js`, `src/core/input.js`, `src/main.js` | config, rig/render/UI |
| Creature Lead | `src/game/infected.js`, `src/game/rig.js` | game.js, renderer |
| Visual Lead | `src/render/background.js`, `src/render/renderer.js`, `src/render/fx.js` | game logic, UI DOM/CSS |
| UI Lead | `index.html`, `styles/**`, `src/ui/ui.js`, `assets/fonts/**` | canvas renderer, game logic |
| Audio Lead | `src/audio/audio.js` | UI, game |
| QA Lead + Test Engineer | `tests/**`, `tools/**`, `docs/QA_REPORT.md`, `docs/QA_CHECKLIST.md` | feature code (they file bugs; devs fix) |

All code is ES modules. Shared utilities come from `src/core/*` (already provided). Contract details: `docs/ARCHITECTURE.md`.
