# UI Notes — `index.html`, `styles/**`, `src/ui/ui.js`

Owner: UI Lead. This file documents the DOM contract, config usage, interaction rules and verification for QA / integration.

## Files

| Path | Purpose |
|---|---|
| `index.html` | Semantic DOM: `#game-canvas`, edge FX layer, `#hud`, `#screens` (`#screen-title`, `#screen-upgrade`, `#screen-pause`, `#screen-result`), modal `#screen-howto`, `#live-region`, `<noscript>`. |
| `styles/main.css` | Fonts, tokens, reset, shared controls (`btn`, `icon-btn`, `kbd`, range/audio console), app shell, title screen, how-to modal, no-script fallback. |
| `styles/hud.css` | HUD panels, wave / telemetry / wall / vitals / weapon / abilities / prompt / subtitle / squad cards, low-HP and wall-critical states. |
| `styles/screens.css` | Upgrade, pause and result overlays; responsive + reduced-motion rules. |
| `src/ui/ui.js` | `export class UI { constructor({ game, audio }); update(game, nowMs); destroy(); }` plus `export default UI`. |
| `assets/fonts/` | Local Latin subset WOFF2: Barlow Condensed 600/700 + IBM Plex Mono 400; OFL license texts alongside. Korean uses the system stack (`Pretendard`, `Malgun Gothic`, `Apple SD Gothic Neo`, `Noto Sans KR`). |

All URLs are relative (`./styles/...`, `../assets/fonts/...`), no CDN/imports/fetch at runtime. Favicon and grain are inline data URIs.

## Phase → screen map (owned by `UI.update`)

- Sets `document.body.dataset.phase = phase` every transition (also initial `data-phase="menu"` in HTML).
- `menu` → `#screen-title` visible; `#screen-howto` only via `#btn-howto` / `조작법` (modal, title becomes `inert` + `aria-hidden`).
- `playing` → `#hud` visible (`aria-hidden="false"`); all screens `hidden`, `inert`, `aria-hidden="true"`. Native cursor hidden via CSS (`body[data-phase="playing"]`).
- `paused` → `#screen-pause` visible; `#hud` stays visible but dimmed (`.is-dimmed`) and is `inert` + `aria-hidden="true"`.
- `upgrade` → `#screen-upgrade` visible; rebuilt whenever `upgradeChoices`, `upgradePicks` or the cleared wave changes.
- `victory` / `defeat` → `#screen-result` visible with `.is-victory` or `.is-defeat` and `data-outcome`.
- Hidden screens always carry `hidden`, `inert`, `aria-hidden="true"`; `[hidden] { display: none !important; }` prevents grid/flex overrides.
- Focus moves on transition: title → `#btn-start`; pause → `#btn-resume`; upgrade → first enabled `.upgrade-card`; result → `#btn-result-retry`; howto → `#btn-howto-close` (focus trap + Esc/backdrop/close button; returns focus to `#btn-howto`). Entering `playing` blurs any control inside a now-hidden screen.
- `#live-region` (polite) announces phase entries, wall breaks and chosen upgrades. `#hud-subtitle` is a `role="status"` live region.

## Input ownership (no conflicts with main/input)

- **Escape / P pause-resume and M mute are NOT handled by UI.** `main.js` owns both (Input's `pausePressed` / `mutePressed`); UI reads `audio.isMuted()` / `audio.getVolume()` to reflect mute/volume changes (throttled ~140 ms, plus immediate local reflection on UI clicks).
- UI listens to `keydown` in capture phase for:
  - `Escape` while `#screen-howto` is open → closes modal, `preventDefault` + `stopImmediatePropagation` so nothing else reacts. How-to is only openable from `menu`, so pause/resume can never be toggled by this Esc.
  - `1` / `2` / `3` while `game.phase === 'upgrade'` and target is not input/textarea/select/contenteditable; calls `game.chooseUpgrade(id)`. Delayed/ignored repeats, modifier combos ignored, disabled maxed cards ignored.
  - Tab is trapped inside the how-to modal only.
- All interactive UI during `playing` is `#hud-mute` (plus how-to none). `.hud-layer` is `pointer-events: none`; only buttons override to `auto`; `.screen-stack` is `pointer-events: none` while screens are hidden. HUD panels are click-through to the canvas (verified via `elementFromPoint` + Input.firing).

## Config usage (`src/game/config.js`)

Imported as a namespace (`import * as CONFIG`), read defensively with optional shapes and static fallbacks. Expected exports/keys:

- `TITLE`: `code`, `ko`, `en`, `tagline`, `sub`, `intro[]` (or `lore[]`), `start`, `howto` (aliases `STRINGS.title.*` used as fallback).
- `WAVES`: `name`, `code` per entry (total count drives `/ 07`, result `wavesFormat`, etc.).
- `SQUAD`: fallback squad cards before a run / if `game.squad` is empty; `role`, `callsign`, `name`, `maxHp`.
- `WEAPONS`: `name`, `short`, `class`, `slot`, `mag`, `reload`, `desc` (fallback + result weapon display).
- `PLAYER.reviveRange` optional (default 76 to match Game's `REVIVE_RANGE` for the `[E] 부활 가능` hint).
- `STRINGS.common`: `mute`, `unmute`, `loading`.
- `STRINGS.title`: `tagline`, `sub`, `start`, `howto`, `startHint`, `footer`.
- `STRINGS.howto`: `title`, `subtitle`, `objective`, `objectiveDetail`, `steps[0,2,3].text` (tip copy; the three tip titles remain fixed as required: `벽을 지켜라`, `쓰러진 동료를 일으켜라`, `무리 사이에 미끼와 궤도 타격`), `controls[{keys, action}]` (renders both how-to table and pause reminder), `close`, `start`, `tip`.
- `STRINGS.hud`: `waveFormat`, `wall`, `vitals`, `time`, `reload`, `reloadFormat`, `wallBreached`, `wallCritical`, `squadStates.{active,downed,dead,reviving}`, `prompt.{revive,repair,hold,downedTimer}`, `cooldown.{ready,cooling,charges,empty}`, `alerts.wallBreach`, `drone.{line,alt,link,feed}`.
- `STRINGS.upgrade`: `header`, `subtitle`, `prompt`, `stackLabel`, `stackFormat`, `maxed`, `chosen`, `tagFallback`.
- `STRINGS.pause`: `code`, `title`, `subtitle`, `resume`, `restart`, `controls`, `toTitle`, `hint`.
- `STRINGS.result`: `victory.{code,title,subtitle,flavor[]}`, `defeat.{code,subtitle,flavor[]}`, `defeat.reasons.<player_down|squad_lost>.{code,title,line}`, `stats.{time,kills,waves,wall,squad,score,rank,weapon}`, `wavesFormat`, `squadFormat`, `rankLabel`, `retry`, `toTitle`.
- `STRINGS.ranks.<grade>`: `{ name, en, desc }`; `UI` also falls back to `stats.rankLabel`, `stats.rankEn`, `stats.rankDesc` supplied by Game.

Upgrade card data comes from `game.upgradeChoices[i]` (`id, name, tag, icon, desc, flavor, maxStacks`); stack counts come from `game.upgradePicks` (supports array of ids, array of `{id,count}`, or object/map).
Result data is read from `game.result` (`reason`, `title`, `code`, `flavor`, `stats` or `game.result.stats`), with live-state fallbacks (`game.time`, `game.kills`, `game.wavesCleared`, `game.wallIntegrity`, `game.squad`, `game.score`, `game.player.weapons`) when fields are missing.
Events subscribed (optional; all guarded): `run_start`, `wave_clear`, `wave_start`, `upgrade_offer`, `upgrade_chosen`, `wall_break`, `wall_hit`. `update()` works without the event bus.

## HUD state semantics / QA hooks

| Need | Where |
|---|---|
| Wave / time | `#hud-wave-text` (`WAVE 03 / 07`), `#hud-wave-name`, `#hud-wave-code`, `#hud-time` (`mm:ss`), `#hud-enemies`, `#hud-kills`, `#hud-score`. |
| Wall | `#hud-wall[data-level=ok|warn|danger]`, `#hud-wall-pct`, `#hud-wall-alert` (shown for any breach or <30%: `파손 · S-03` / `위험`), `#hud-wall-state`, `#hud-wall-segs .wall-seg[data-seg="0..4"][data-level=ok|warn|danger|breach]` (thresholds: `<25%` danger/red, `<60%` warn/amber, else white; breached = hazard stripes + blink). `#hud.hud--wall-critical` when any breach or integrity <30%. |
| Vitals | `#hud-vitals.is-warn` (<60%), `.is-low` (<30%); `#hud-hp-num`, `#hud-hp-max`, `#hud-hp-state`, `#hud-hp-fill` (scaleX). `#hud.hud--low-hp` adds the edge-only red pulse overlay (`.hud-layer::before`). |
| Weapon | `#hud-weapon.is-reloading` / `.is-low-ammo` (≤25% mag) / `.is-empty`; `#hud-weapon-name`, `#hud-weapon-class`, `#hud-weapon-slot`, `#hud-ammo`, `#hud-mag`, `#hud-reload-label`, `#hud-reload-fill`; `.weapon-slot[data-weapon-slot="0|1"].is-active` with `.ws-name` (short config name). |
| Abilities | `[data-ability="lure|strike|shove"]` with `.is-ready` / `.is-cooling` / `.is-empty`; `[data-ab-state]`, `[data-ab-charge]` (lure charges; hidden for strike/shove unless `strikeCharges` exists), `[data-ab-fill]`. Labels: `[Q] 열 미끼`, `[F] 궤도 타격`, `[SPACE] 밀치기`. |
| Interact prompt | `#hud-prompt[data-type="revive|repair"]` with `#hud-prompt-text`, `#hud-prompt-pct`, `#hud-prompt-fill`, `#hud-prompt-sub`. Revive copy drops the template's leading `[E]` because the keycap renders `E`. |
| Subtitle | `#hud-subtitle[data-tone="radio|alert|system"]`, `#hud-subtitle-speaker`, `#hud-subtitle-text`; `style.opacity` fades in (~0.2 s) and out over the last 0.55 s before `until`; hidden at `game.time >= until` / null. |
| Squad | `#hud-squad-list > .squad-card[data-squad-id][data-state="active|downed|dead"]`, classes `.is-hurt` (<45%), `.is-critical` (<25%), `.is-revivable` (downed + within 76 px + not interacting, note `[E] 부활 가능`), `.is-interacting` (badge `복귀 중`, note `NN%`). `.squad-hp-num` shows `HP N` when active, `mm:ss` downed countdown, `—` when dead. `.squad-note` shows `18초 후 사망` when out of range. |
| HUD mute | `#hud-mute[data-audio-mute]`; all `[data-audio-mute]` share `aria-pressed`, `aria-label`, `.is-muted`. Sliders `[data-audio-volume]`, values `[data-audio-value]`. |
| Upgrade | `#upgrade-title` (spans `#upgrade-title-main`, `#upgrade-title-wave`; exact header text `재정비 // WAVE 01 클리어`), `#upgrade-prompt`, `#upgrade-subtitle`, `#upgrade-grid > button.upgrade-card[data-upgrade-id]` (`--card-i`, `--card-accent`, `.is-maxed`, `.upgrade-key/tag/uindex/icon/name/desc/flavor/stack`, `.stack-pip.is-filled`, `.upgrade-cta`), `#upgrade-hint`. |
| Pause | `#screen-pause`, `#pause-title`, `#pause-code`, `#pause-subtitle`, `#pause-meta`, `#pause-controls-list li`, `#pause-tip`, `#btn-resume`, `#btn-restart`, `#btn-pause-title`, audio console. |
| Result | `#screen-result.is-victory|.is-defeat[data-outcome]`; big `#result-title` is always `생존` (victory) or `전선 붕괴` (defeat); `#result-en` English display line; `#result-code` kicker from `STRINGS.result.victory.code` / defeat reason code+title; `#result-reason` = config title — subtitle (victory) or reason `.line` (defeat); `#result-flavor` avoids duplicating the reason line (falls back to `result.defeat.flavor[0]`); `[data-stat-value="time|kills|waves|wall|squad|score|rank|weapon"]`, `[data-stat-label]`, `[data-stat-note="squad"]` (`총 N / 4` when `survivorsAlive` exists); rank block `#result-emblem-letter` (adds `.is-long` for >1 glyph), `#result-rank-code`, `#result-rank-name`, `#result-rank-en`, `#result-rank-desc`. Buttons: `#btn-result-retry`, `#btn-result-title`. |

Action buttons: `#btn-start`, `#btn-howto-start`, `#btn-restart`, `#btn-result-retry` → `audio.init()` + `audio.uiClick?.()` + `game.startRun()`. `#btn-resume` → `game.resume()` only in `paused`. `#btn-pause-title`, `#btn-result-title` → `game.resetToMenu()`. Every mute slider/button calls `audio.init()` when needed; mute → `audio.setMuted(bool)`; volume → `audio.setVolume(0..1)`.

## Design decisions / notes

- Title is a live-canvas key-art composition: left charcoal wash + hero lockup (huge `잔열`, condensed `RESIDUAL HEAT`, amber heat subline, lore, white/red primary CTA) and a thin target reticle on the right over the swarm. Canvas remains visible through the right ~55% and behind edge gradients.
- Results keep fixed unambiguous Korean headline words (`생존` / `전선 붕괴`) for instant reading and QA stability; config's `result.victory.title` (`철수 완료`) and `result.defeat.reasons.*.title/line` feed kicker/reason copy. Victory uses amber/white accents, defeat switches to red accent, red-tinted title, red dossier and rank F.
- Red is reserved for threat/alert/danger plus the tiny reticle arc + brand slash; card accents cycle hot white / amber / cold gray (no cyan on cards). Cyan (`--wz-iff`) is only friendly IFF (callsigns, active badge/bar, radio subtitle bar).
- Korean body copy is ≥13 px. How-to body copy uses `--howto-body-size: clamp(13px, calc(0.95vw + 0.2vh), 14px)` on `#howto-goal-detail`, `.howto-tips p`, `#howto-controls-body td`, and `.howto-foot-note` → **13.0 px** at 1024×640, **13.6 px** at 1280×720, **14.0 px** at 1440×900 / 1920×1080; padding/line-height tightness keeps the panel scroll-free at 1024×640 (QA-R1-05). Dense HUD micro labels use mono 9–12 px like a tactical display.
- Weapon card class label adapts to card width (QA-R1-06): `formatWeaponClassLabel()` in `ui.js` shows the full config class (`ASSAULT RIFLE`) at viewports ≥1200 px, and a compact form below 1200 px (`ASSAULT RIFLE` → `ASSAULT`; other multi-word classes drop to their first word; single-word `BREACHER` unchanged). At 1024×640 the card reads `SLOT 01 // ASSAULT` / `SLOT 02 // BREACHER` with no ellipsis; resizing across 1200 px re-evaluates live.
- `STRINGS.hud.drone.feed` is read from config (Design Lead's QA-R1-07 fix → `FLIR-3 // 60Hz`); the `index.html` / `ui.js` fallback is also `FLIR-3 // 60Hz`.
- Telemetry sample values are decorative (`aria-hidden`), labels are config-driven. `#hud-time` gets `aria-label="경과 시간"`.
- Fonts: Barlow Condensed (600/700) and IBM Plex Mono (400) are latin-subset WOFF2 from Google Fonts; licenses `assets/fonts/OFL-BarlowCondensed.txt`, `assets/fonts/OFL-IBMPlexMono.txt`. Preload only Barlow 700; font-display swap.

## Verification (temp Playwright harness, system Chrome, `tools/serve.mjs`)

All checks run against the real page + real Game/Renderer/Audio/Input at `http://127.0.0.1:4199/`; artifacts under `%TEMP%/opencode/pw-check/wz3-ui-out/`.

- `node --check src/ui/ui.js` → clean.
- `wz3-ui-flow.mjs`: **133 passed, 0 failed, 0 console errors/warnings**. Covers title copy/fonts, how-to copy/fit 1440/1280/1024 + focus trap/Esc/backdrop/close, HUD normal at 1440×900/1280×720/1024×640/1920×1080, alert injection (low HP, breach, segment levels, subtitle, revive prompt, reload, weapon switch, repair prompt), HUD mute, M reflection, pause (fit 1024×640, slider→audio/localStorage, mute, resume, restart, title), upgrade (3 cards, header, pips, focus, fits 1024×640, keyboard `2`, card click), victory (title/code/reason/flavor/rank/stats/fit 1024×640, retry), defeat `player_down` + `squad_lost`, resilience loop over null/partial/unknown phases.
- `wz3-ui-edge.mjs`: **0 failures, 0 console issues**. Backdrop close, title slider/mute, subtitle fade timing (`opacity 1 → 0.33 → hidden`), downed `[E] 부활 가능` / countdown / out-of-range copy, reduced-motion computed `animationName: none` (and active normally), upgrade stack pips/maxed disabled state, keyboard `1`.
- `wz3-ui-final.mjs`: **PASS**. JS-disabled `<noscript>` visible; 20 requests all local (no CDN/failed requests); HUD pointer-events click-through (`elementFromPoint` over wave/vitals panels = `#game-canvas`, mute = button/SVG), Input.firing arms on canvas and not on HUD mute, mouse up clears; Space on focused HUD mute toggles mute without shove; only `#hud-mute` is interactive during play.
- Layout metrics: no overlaps among top wave/telemetry/mute/wall or bottom-left/prompt/subtitle/squad-right at any tested viewport (1280×720, 1440×900, 1024×640, 1920×1080); no document scroll (`scrollWidth/Height == innerWidth/Height`) for title/HUD/pause/upgrade/result; how-to fits 1024×640 and 1280×720 without scrolling.

Screenshots saved in the temp folder: title (4 sizes), how-to (3 sizes), HUD normal/alert/reload/repair/muted, pause (2 sizes), upgrade (3 sizes), result victory (3 sizes), result defeat (2 sizes), no-script fallback.

### Round 2 (QA-R1-05 / QA-R1-06)

- `node --check src/ui/ui.js` → clean.
- `node tests/e2e/qa-layout.mjs` → **120 / 120 passed, 0 failed** (Round 1 baseline was 117/120; the three how-to font-size checks now pass). Covers 1024×640, 1280×720, 1440×900, 1920×1080 with zero console errors/warnings.
- How-to measured (goal detail / tips / controls `td` / foot note): 1024×640 = **13 / 13 / 13 / 13 px** (panel 547 px tall, top 46 / bottom 594, no internal scroll); 1280×720 = **13.6 / 13.6 / 13.6 / 13.6 px** (panel 633 px); 1440×900 = **14 / 14 / 14 / 14 px** (panel 654 px); 1920×1080 = **14 / 14 / 14 / 14 px** (panel 658 px). All panels fit their viewport with no root/grid/panel scroll.
- Weapon class label verified for both weapons at all 4 breakpoints (Playwright, real HUD): 1024×640 → `SLOT 01 // ASSAULT` / `SLOT 02 // BREACHER`; 1280/1440/1920 → `SLOT 01 // ASSAULT RIFLE` / `SLOT 02 // BREACHER`. `scrollWidth === clientWidth` on `.weapon-id .micro` and `.weapon-id` in every case (no clipping/ellipsis); live resize 1024→1280 restores `ASSAULT RIFLE` without overflow. Round 2 artifacts: `%TEMP%/opencode/pw-check/wz3-ui-out/r2-*.png` and `round2-report.txt`.
