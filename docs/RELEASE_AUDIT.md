# WZ-3 : 잔열 (RESIDUAL HEAT) — Independent Release Audit

> **Auditor:** independent release auditor (did not build the game; no feature code, tests, `index.html`, styles, or git state edited; no commit/push).
> **When / where:** 2026-12-22 03:25–03:45 UTC (12:25–12:45 KST) · Windows 11 · Node v24.22.1 · Chrome 159.0.8154.110 (system) via Playwright 1.66.1, headless, 1440×900 / 1280×720 / 1024×640 · live target https://caffeinesongsari.github.io/wz3/ (`origin/main` = HEAD = `v1.0.0` = `167ff70`).
> **Evidence:** `%TEMP%\opencode\wz3-audit\` — `live-audit.json/.log`, `clean-check.json/.log`, `difficulty.log`, `shots\*.png` (28 live captures). Not copied into the repo (no bloat).
> **Limits:** audio checked by context state / events / mute only (not by ear); 1920×1080 perf, low-end GPUs, the 5.5-min browser bot and QA's own suites were not rerun. Independently run: custom live smoke, `npm.cmd test`, `node tools/qa-difficulty.mjs`, HTTP/HEAD checks.

## 1. Verdict

**SHIP WITH NOTES.** No ship-blocking defect found. The live GitHub Pages build boots, plays and completes the full loop with zero game-originated console errors/warnings, zero external/CDN requests, and all assets HTTP 200 under `/wz3/`. Notes are Minor/Nit: a still-sparse real wave-1 opening (AUD-01), dense wall clusters merging (QA-R2-03), an orbital label behind the top HUD at extreme aim (AUD-02), and unreferenced `docs/screenshots/round2/` working files (AUD-03).

## 2. Live deployment checks (fresh browser, not localhost)

| Area | Result | Evidence |
|---|---|---|
| HTTP / deploy | `/wz3/` **200** (33,934 B, `Server: GitHub.com`), `/wz3` 301 → `/wz3/`; CSS×3, `src/main.js`, fonts, `.nojekyll`, OFL texts, README, screenshot all 200; unknown path 404. Live `index.html` SHA-256 = local HEAD; live raw README = local. | HEAD/GET, hashes |
| Load / network | 21 requests, **all** `https://caffeinesongsari.github.io/wz3/…` HTTP 200; types: document, stylesheet, script, font only; **0 external, 0 failed, 0 ≥400, 0 fetch/XHR/WS**. `barlow-condensed-600.woff2` loads lazily when the HUD appears (local, 200 — not a defect). | `live-audit.json`, `clean-check.json` |
| Console | Clean session (title → start → 10 s real opening → upgrade → wave 2): **0 console entries of any kind**, 0 page errors. Full 36-step session: 0 errors, 0 pageerrors; the only warning (1 per viewport) was the auditor's own `getImageData` readback, removed in the clean pass. | both logs |
| Title | `잔열` / `RESIDUAL HEAT` visible, `방어 시작` + `조작법`, tagline/lore; Barlow Condensed 700 + IBM Plex Mono 400 loaded, 3 CSS sheets applied; canvas non-blank (PNG luma std 48.7, 177 colors) and animating; AudioContext `none` before gesture. | `clean-title-1440.png`, `title-*.png` |
| How-to 1024×640 | Panel 992×547 at (16,46), bottom 594 < 640, `scrollH == clientH`, doc 1024×640 (no overflow); body/tips/table 13.0 px, 12 rows, two columns readable; X + Esc close; `방어 시작` inside modal starts run. | `howto-1024x640.png` |
| Start / audio | Click → `playing`, title hidden, HUD visible (`WAVE 01 / 07`, 18 remaining); audio `ready`, state `running`. | `state()` probes |
| Controls (real input) | D/W/A move, Shift sprint faster; real mouse aim+fire kills a `debugSpawn`'d walker (kills 0→1, ammo 30→25, `shot`+`kill`); Space shove (event, cooldown, target damaged/knocked); Q lure (radius 340, >4 s, HUD cooling); F strike (warn 150, boom, kills cluster, cooldown 40 s); hold E on breached S3 repairs 0→≥25% and reseals (`wall_repaired`), prompt `방벽 수리`; hold E revives downed K-01 to active 45% HP; Esc pause (clock frozen) / resume; M mutes + HUD `aria-pressed`, M again unmutes. | per-step snapshots (0 new errors/warnings at every step) |
| Wave 7 horde + perf | `debugStartWave(6)` + 59 staged bodies (3 brutes at wall): rAF **56.7 fps** (1440×900) / **56.6** (1280×720), p50 17.6–17.7 ms, p95 18.1, max 18.6, **0 frames >25 ms** over 4 s, 59 alive; solid white-hot bodies, no scanline ribbing. | `horde-wave7-*.png` |
| Upgrade | `debugStartWave(0)` + `debugClearWave` → 3 cards (359 px wide, readable); real click applies pick (`upgrade_chosen`), after the 1.6 s lull wave 2 starts (`waveIndex 1`, HUD `WAVE 02 / 07`). | `clean-check.json`, `upgrade-*.png` |
| Victory / retry / defeat / title | Staged wave-7 clear → `생존 / SURVIVED`, rank A, 8 stats populated, no overflow; `다시 방어` → fresh run; player-down → `OPERATOR DOWN / 신호 소실`, rank F; `타이틀로` → title visible, HUD hidden. | `victory-*.png`, `defeat-*.png` |

## 3. Findings

| ID | Severity | Area / owner | Summary | Repro / evidence |
|---|---|---|---|---|
| AUD-01 | Minor (non-blocking) | Pacing/Visual · Design + Visual | **Real wave-1 opening still sparse on screen.** Idle live run at 1440×900: in-view infected 0 @T+2 s, 1 @T+4 s (runner, 87 px from wall), 1 @T+6 s (at wall, 17 px), 1 @T+8 s, 2 @T+10 s — while 2/4/6/9/11 are alive. Spawn band y 270–360 sits mostly above the default camera's top edge (~y 365), so bodies trickle in from the top. QA's "contact at T+4 s" is optimistic (≈T+6 s). Later waves are dense; onboarding only. | Live → `방어 시작` → stay idle → `shots\real-wave1-t4/t6/t8.png`; QA `final/03`, `16` likewise show a single runner at T+4 s. Optional: wave-1 opening camera bias north, lower spawn band, or 2–3 fast early bodies. |
| AUD-02 | Nit | Visual · Visual | Orbital countdown label (`ORBITAL LANCE T-x.x`) draws behind the top-center telemetry HUD when the strike is near the top of the viewport (live aim world y≈312; also faint behind telemetry in `final/09` at T-0.9). Ring + HUD cooldown still carry the read. | `strike-warn-1440x900.png`, `docs/screenshots/final/09-…jpg` |
| AUD-03 | Nit | Repo hygiene · Boss | `docs/screenshots/round2/` (15 files, 7.81 MB) is unreferenced working evidence (not in README or QA report). Optional cleanup/`.gitignore`; repo size is still reasonable. | `git ls-files docs/screenshots/round2` |
| QA-R2-03 | Nit (confirmed) | Visual polish · Visual | Dense wall clusters (brute + 3–4 bodies) merge into one white mass, most visibly at 1280×720 (center/right clusters near-solid blobs) and in live 1440 horde. `BRUTE` brackets and the wall gauge keep the gameplay read; bodies outside clusters are distinct. Agree with QA: polish, not blocking. | `horde-wave7-1280x720.png`, `horde-wave7-1440x900.png`, `final/06/17` |

No broken layouts, unreadable HUD, misleading copy, or broken links found. `docs/screenshots/final/01`–`18` were all inspected: title, mixed mid-fight, wave-3 brute wall hit, wave-7 horde, breach/repair, revive, lure/strike, low-HP, upgrade, pause, genuine full-run victory (`05:28`, 388 kills, rank A, 82% wall, 8,858), defeat, 1280 opening/horde and how-to all match their captions; no visual blocker.

## 4. Repo / deploy audit

- **Git:** clean at audit start (`## main...origin/main`); HEAD `167ff70` = `origin/main`; annotated tag `v1.0.0` (`3101b28`) → `167ff70`, present on `origin`; remote `https://github.com/CaffeineSongsari/wz3.git`. GitHub API: public, default branch `main`, homepage set, `has_pages: true`.
- **Tests:** `npm.cmd test` → **76 / 76 pass** (fail 0, ~1.8 s). Difficulty profiler reproduced QA's table: accurate 5/5 324.6 s, good 5/5 320.8 s, average 5/5 339.9 s, casual 0/5, late 0/5, idle 0/5 (wave 2, 87.5 s).
- **README on GitHub:** rendered HTML rewrites all 6 images to `/CaffeineSongsari/wz3/raw/main/docs/screenshots/final/…` (all HTTP 200 `image/jpeg`); Play URL present. Local README image paths all exist.
- **Hygiene:** `.nojekyll` tracked and served 200; 0 `node_modules` tracked; pattern scan over tracked files (GitHub tokens `gho_`/`ghp_`/`ghs_`/`github_pat_`, AWS `AKIA`, private keys, `password=`, `api_key=`, `secret=`, Slack tokens) found **none**; no `TODO/FIXME` in runtime code. 105 tracked files / 15.82 MB (screenshots 14.18 MB: final 3.58, round1 2.79, round2 7.81); runtime code 21,987 lines (`index.html` + `src` + `styles`). Live `index.html` uses relative `./assets`, `./styles`, `./src/main.js` and CSS `../assets/fonts/…` — no root-absolute or external URLs.

## 5. Auditor position on QA's known non-blockers

- **QA-R2-01 run length (328.2 s vs 330 s floor): agree, non-blocking.** Profiler accurate 324.6 s reproduced; 6 human upgrade reads add ~48–72 s → ≈6.3–6.7 min, inside DoD 6–9 min. (Browser bot not rerun by me.) Optional 1-line nudge only if the bot itself must clear 330 s.
- **QA-R2-02 ~57 fps: agree, non-blocking, independently confirmed live** (56.6–56.7 fps, p50 17.6–17.7 ms, p95 18.1, max 18.6, 0 frames >25 ms over 4 s at 59 alive). Smooth and stable; ~5 % under the 60 target. Residual risk: 1920×1080 and low-end GPUs unmeasured.
- **QA-R2-03 wall cluster merge: agree, nit/polish** (see table). **Audio:** verified only at state/event level (running after gesture, mute toggle), not judged by ear.
