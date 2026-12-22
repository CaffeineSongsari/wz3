# Integration Notes — `src/main.js` + `src/core/input.js`

Owner: Integration Engineer. This file documents wiring decisions and how to re-verify the integration.

## Boot & frame wiring (`src/main.js`)

- Static ES-module imports: `Game`, `Renderer`, `AudioEngine`, `Input`, `UI`.
- Boot order (verified in a deterministic mock-browser test):
  1. `game = new Game()` (creates `game.events`, phase `'menu'`)
  2. `renderer = new Renderer(canvas, game.events)` + `renderer.resize?.()` (constructor subscribes to FX; never attached twice)
  3. `audio = new AudioEngine()` + `audio.attach?.(game.events)` (exactly once)
  4. `input = new Input(canvas)`
  5. `ui = new UI({ game, audio })`
- `window.__WZ3 = { game, renderer, input, audio, ui }`; `window.__WZ3.ready = true` once booted.
- Boot failure (missing `#game-canvas`, constructor throw) shows a fixed `#wz3-boot-error` banner and logs `console.error` — no silent blank screen.
- rAF loop: next frame is scheduled first, then
  `dt = clamp((now - last)/1000, 0, 0.05)` → `raw = input.poll(renderer.camera)` →
  pause handling (`raw.pausePressed`: `playing → game.pause()`, `paused → game.resume()`) →
  mute handling (`raw.mutePressed`: `audio.setMuted(!audio.isMuted())`) →
  `game.update(dt, raw)` → `renderer.render(game, dt, now/1000)` → `audio.update(game, dt)` → `ui.update(game, now)`.
  No try/catch hides subsystem errors; an exception surfaces in the console while the loop keeps running.
- Phase transitions: whenever `game.phase` changes (caught before and after `game.update`), `input.reset()` runs so held keys / firing / buffered edges never leak across menu / pause / upgrade / result. Entering `'playing'` also blurs `document.activeElement` (a button clicked to start/resume/choose an upgrade must not stay focused, otherwise Space would re-activate it instead of shoving).
- HUD control focus: a delegated `click` listener on `#hud` blurs any HUD button after its click handlers run. Without it, clicking the HUD mute button during play left it focused, so the next `Space` re-toggled mute instead of shoving. Keyboard `Space` on any visible `.screen` button still activates that button natively (verified for resume / retry / upgrade).
- `M` is handled only in `main.js` via `raw.mutePressed`. UI reflects mute by reading `audio.isMuted()` / `audio.getVolume()` in `ui.update` (verified `#hud-mute[aria-pressed]` updates).
- Audio unlock: capture-phase `pointerdown` / `mousedown` / `keydown` listeners (registered once, removed after first gesture) call `audio.init()` and tolerate a rejecting/throwing `init()`. `audio.init()` is never called at boot (autoplay policy).
- `visibilitychange`: when `document.hidden` and `game.phase === 'playing'` → `game.pause()`; `input.reset()` on both hide and show.
- `Esc`/`P` toggles only between `'playing'` ↔ `'paused'`; ignored in `menu`, `upgrade`, `victory`, `defeat`. While the how-to modal is open, UI's capture-phase handler consumes `Esc` first (modal closes; phase stays `menu`). While the upgrade screen is open, UI's capture-phase handler consumes `1/2/3` first, so Input never queues a `weaponSlot` edge.

## Input (`src/core/input.js`)

- Frame shape: all contract §6 fields plus `mutePressed` (extra edge field used by `main.js`). A fresh object is returned per `poll(camera)`; edges are consumed by `poll()`.
- Keys read from `event.code` (layout independent) with `event.key` fallback only if `code` is missing.
- Movement: `KeyW/A/S/D` + arrows; diagonal normalized to unit length. Held: `ShiftLeft/ShiftRight` (sprint), `KeyE` (interact). Edges: `Space` shove, `KeyR` reload, `KeyQ` lure, `KeyF` strike, `Digit1/Numpad1 → 1`, `Digit2/Numpad2 → 2`, `Escape/KeyP → pausePressed`, `KeyM → mutePressed`. Auto-repeat and duplicate keydowns never re-arm an edge.
- Typing targets (`input`, `textarea`, `select`, contenteditable) receive every key untouched; `keyup` still releases held game keys so nothing sticks. Exception: a focused **range slider** (the volume control in title/pause) keeps arrows/Space/typing keys for itself, but `Escape`/`KeyP`/`KeyM` still pass through so Esc resumes even after dragging the volume slider.
- `Ctrl`/`Meta`/`Alt` combinations are never intercepted (Ctrl+R keeps reloading the page).
- `Space` on a focused, visible interactive control (`button`, `a`, `[role=button]`, …) is left to the control: no shove edge, no `preventDefault`, so native click fires once. Hidden / inert / `aria-hidden` controls (e.g. a button left focused inside a closed screen) do not swallow Space. `Enter` is never consumed.
- `preventDefault()` is applied to handled game keys (stops Space/arrow scrolling) except the button-Space case above.
- Mouse: `mousemove` on `window` tracks client coordinates; `mouseX/mouseY` are CSS px relative to the canvas rect; `aimX/aimY` are re-projected through `camera.screenToWorld(clientX, clientY)` on every `poll` so camera pan/zoom stays in sync even when the cursor is still. No valid camera → aim stays at last valid value (`0,0` if never valid). Before the first mouse event the cursor is the canvas centre (recomputed on resize).
- `firing` (LMB): `mousedown` arms it only on a game surface — `target === #game-canvas`, or a non-body element over the canvas that is not inside UI chrome. UI chrome selectors treated as non-firing: `button, a, input, select, textarea, label, summary, [role=button|link|dialog|menu|menuitem], [contenteditable], [data-ui], .screen, .overlay, .modal, .hud, .hud-layer, dialog, [id^="screen"], [id*="-screen"]`. Any `mouseup` (anywhere) clears it. A trusted `mousemove` with `buttons === 0` also clears it (recovers from a lost mouseup outside the window). Canvas mousedown calls `preventDefault()` and blurs any stale focused HUD control.
- `contextmenu` is prevented on the canvas only.
- `window` `blur`, `document` `visibilitychange` (hidden) and `reset()` clear held keys, firing and queued edges. `reset()` keeps the last cursor/aim position so resuming does not teleport aim to the canvas centre.
- `setEnabled(false)` clears state and makes `poll()` return a neutral frame (cursor/aim still updated) without consuming gameplay edges; main does not use it.
- `destroy()` (non-contract helper) detaches all listeners.

## Validation

All browser runs used the real installed Chrome (`C:/Program Files/Google/Chrome/Application/chrome.exe`) driven by Playwright 1.66.1 from the local npm cache; harness scripts live in `%TEMP%/opencode` and are **not** part of the repo.

- `node --check src/core/input.js` + `node --check src/main.js` → clean.
- **Input unit suite** (isolated `Input` on a test page, real browser): **66/66** — movement/diagonal normalization/sprint/arrows, every edge key + single-frame consumption + auto-repeat, preventDefault matrix (body / typing / button / Ctrl/Meta), focused-button Space clicks once without shove, hidden-button Space still shoves, range slider (arrows kept, Esc/P/M pass), mouse aim vs `camera.screenToWorld`, firing on canvas / blocked on buttons / cleared on mouseup-over-UI & blur, contextmenu, reset, disabled frame, missing/invalid camera, resize centering.
- **Main-loop mock suite** (real `src/main.js` text with imports swapped to mocks, manual rAF stepping): **43/43** — boot order, `__WZ3`, single `audio.attach`, frame order, dt clamp (16 ms, > 5 s gap, backwards), aim propagation through `renderer.camera`, Escape/P only in playing↔paused, mute reaching UI, single `audio.init()` on first gesture, input reset on pause/resume/upgrade transitions and `visibilitychange`, renderer/audio/ui still updating while paused.
- **Live E2E** (`index.html` + real `main.js`, `Game`, `Renderer`, `AudioEngine`, `Input`, `UI`; 1440×900 → 1280×720): **34/34**, 0 console errors, 0 warnings, 0 page errors. Covers boot + `__WZ3.ready`, title → click `#btn-start` → `playing`, WASD/arrows/Shift movement, mouse aim ↔ `camera.screenToWorld` / `worldToScreen` round trip (settled camera; `input.poll(camera)` exact even while moving), LMB fire on a spawned walker (kills/ammo change), R reload, 1/2 weapon switch, Space shove, Q flare, F strike, Esc/P pause+resume, M mute toggle, `debugClearWave` → upgrade card click → playing, aim re-validation after resize to 1280×720.
- **Real-UI focus/keyboard ownership suite**: **43/43**, 0 console errors/warnings/page errors. Covers title overlay blocking fire, how-to modal Esc (closes modal, stays `menu`), pause → `#btn-resume` focused → Space resumes *without* shoving → next Space shoves, volume slider focused → arrows adjust slider → Esc still resumes, HUD mute click (no fire, toggles mute, releases focus, next Space shoves and does not toggle mute), upgrade cards focused → Digit2 picks card via UI (no weapon switch, no queued edge) → Space shoves, result retry focused → Space retries (no shove), `visibilitychange` hidden during play → paused + UI pause screen, M/`aria-pressed` sync.
- **Soak**: wave 7 (`debugStartWave(6)`) for ~9 s with held fire, movement, lure, strike, shove, reload and weapon switch → 57.7 rAF/s (headless), game time advanced, 0 errors/warnings.
- Live modules present at final run: `index.html`, `styles/{main,hud,screens}.css`, `src/game/{config,game,infected,rig}.js`, `src/render/{background,fx,renderer}.js`, `src/audio/audio.js`, `src/ui/ui.js` — all matched the contract signatures used by `main.js` (no import/signature mismatches).

## Interface mismatches / coordination items

- **No blocking mismatches.** All APIs used by `main.js` exist as specified: `new Game()`, `game.events`, `game.update(dt, frame)`, `game.pause()/resume()/phase`; `new Renderer(canvas, events)`, `renderer.resize()`, `renderer.camera.screenToWorld(clientX, clientY)`, `renderer.render(game, dt, nowSec)`; `new AudioEngine()`, `attach(events)`, `init()`, `update(game, dt)`, `setMuted/isMuted`; `new UI({ game, audio })`, `ui.update(game, nowMs)`. Renderer subscribes in its constructor; audio is attached once by `main.js`; UI subscribes itself.
- **Extra frame field**: `Input.poll()` returns `mutePressed` in addition to the contract §6 fields (used by `main.js` only; `Game._readInput` ignores unknown fields).
- **HUD mute focus** (handled in `main.js`, no UI edit): UI does not blur `#hud-mute` after a pointer click; `main.js` delegates a blur on `#hud` clicks so Space does not re-toggle mute during play.
- **Volume slider** (handled in `Input`, no UI edit): UI does not move focus off the pause volume slider after dragging; `Input` lets Esc/P/M through on range inputs while keeping arrows for the slider.
- **Camera aim lookahead**: Renderer's camera eases toward `game.aimX/aimY` after cursor movement and `input.poll()` runs before `renderer.render()` in the mandated frame order, so `game.aimX/aimY` can lag the *current* camera by a few px while the camera is actively panning; `input.poll(camera).aimX/aimY` always equals `camera.screenToWorld(cursor)` exactly, and `game.aim` matches to the pixel once the camera settles. Not a bug; QA comparing `game.aim` to `camera.screenToWorld` must wait for camera settle (or compare via `input.poll`).
- **Mouse coordinates are integers in Chromium** (clientX/Y rounding), so round-trip checks need ~1–2.5 px tolerance.

## Re-test commands

```powershell
npm run serve            # or: node tools/serve.mjs 4173
# then open http://127.0.0.1:4173/ and check window.__WZ3.ready === true
node --check src/core/input.js
node --check src/main.js
```
