# WZ-3 : 잔열 — Audio Notes

Owner: Audio Lead. Source: `src/audio/audio.js` (single file, 100 % synthesized Web Audio API, zero assets, zero dependencies).

## 1. Public API (ARCHITECTURE §11 + optional helpers)

```js
const audio = new AudioEngine();   // no AudioContext yet (autoplay safe)
audio.attach(game.events);         // idempotent; replaces previous bus; 30 event types
await audio.init();                // call from first user gesture; idempotent; never throws
audio.update(game, dt);            // adaptive layers + sparse accents; cheap per frame
audio.setMuted(bool) / audio.isMuted()
audio.setVolume(0..1) / audio.getVolume()   // persisted in localStorage 'wz3.audio' (guarded)
await audio.suspend() / await audio.resume()
audio.uiClick() / audio.uiHover() / audio.uiSelect()   // optional UI sounds, safe no-ops before init/muted
```

Extras for QA/debug (not required by the contract):
- `audio.getLevel()` → `{ peak, rms }` post-master analyser (float 0..1).
- `audio.getDebugInfo()` → `{ ready, state, sampleRate, muted, volume, phase, threat, voices, compReduction }`.
- `audio.dispose()` → detach + stop scene + close context.
- `new AudioEngine({ context })` or `{ contextFactory }` → test/offline injection (normal code passes nothing).
- `audio.ctx` is `null` until `init()`.

`localStorage` key `wz3.audio` stores `{"volume":0.8,"muted":false}`. Defaults: volume `0.8`, unmuted. If Web Audio is missing/blocked, `init()` resolves `false`, logs one `console.warn`, and every method is a safe no-op. Module import is Node-safe (no top-level `window`/`AudioContext`/`localStorage`).

## 2. Graph & gain staging

```
music / ambience / sfx / voice buses ─┐
                                      ├─> masterSum ─> duck ─> glue comp ─> limiter ─> masterGain ─> destination
ui bus ───────────────────────────────┼───────────────────────────┘                         └> analyser (meter)
reverb (shared IR convolver) ─────────┘ (into masterSum)
```

- Bus gains: sfx 0.9, voice 0.8, ambience 0.8, music 0.75, ui 0.7. `ui` bypasses `duck` so pause/menu clicks stay crisp while the game bed dims.
- Glue compressor: threshold −16 dB, knee 14, ratio 3.5, attack 4 ms, release 170 ms. Limiter: threshold −2.5 dB, knee 0, ratio 20, attack 1 ms, release 80 ms. Note: WebAudio `DynamicsCompressorNode` adds automatic makeup gain (~+5 dB on quiet material); the layer gains below are tuned with that in mind.
- `masterGain = volume^1.5 × 0.95` (muted → 0). Default 0.8 → 0.68.
- Shared reverb: 1.5 s stereo procedural IR (dark one-pole noise tail + sparse early reflections), wet return 0.85, sends 0.05–0.5 per layer.
- Cached noise buffers: white 2 s, pink 2.2 s, brown 2.4 s. Every one-shot node disconnects on `ended`; persistent layer nodes exist only in the scene graph.
- Throttling per sound key (e.g. carbine player 45 ms, shotgun player 120 ms, hit 28 ms, kill 55 ms, infected_attack 70 ms, climb_start 90 ms, wall_hit 45 ms, wall_break 700 ms, subtitle 180 ms) plus a 46-slot logical voice cap (`_reserve`, audio-clock based) so 60 simultaneous strike kills or automatic fire cannot stack the limiter.

## 3. Event coverage (30/30 from ARCHITECTURE §7)

`run_start, wave_start, wave_clear, upgrade_offer, upgrade_chosen, shot, dryfire, reload_start, reload_end, weapon_switch, hit, kill, infected_attack, player_hurt, shove, climb_start, wall_hit, wall_break, wall_repaired, squad_down, squad_revived, squad_dead, flare, strike_warn, strike_boom, subtitle, pause, resume, victory, defeat`.

All handlers tolerate missing/odd payload fields (verified with `undefined`, `null`, wrong types). `subtitle` blips only when `tone === 'radio'` (open squelch + beep, closing squelch after `duration` clamped 0.5–2.6 s). Spatialization: x/y relative to `game.player` (stored in `update`) → pan (dx/520, clamped ±0.75) + distance gain (1.08 − dist/1500, clamped 0.42–1). Player shots stay near centre.

### Sound recipes (short)

| Event | Layers (all synthesized) |
|---|---|
| `shot` carbine (player) | BP crack 3.1k→950 Hz (1.5 ms attack) · HP bite 4.2k→1.6k · LP mid blast 3.6k→600 Hz · presence BP 1.6k→900 Hz · sine thump 132→54 Hz · sub 88→42 Hz · action click @+36 ms · two room-tail noises (L/R, reverb) · 3-bounce brass casing @+0.3 s |
| `shot` shotgun (player) | HP crack + BP presence punch · LP low blast 1.45k→140 Hz · BP mid punch 760→190 Hz · boom 86→32 Hz · sub 58→27 Hz · two wide tails · slow pump clacks @+0.24/+0.43 s (152 Hz then 118 Hz bodies, <50 ms ~2.9 kHz rings) · heavy hull clatter |
| `shot` rifle (squad) | BP crack 1.9k→600 Hz + HP bite · LP blast 2.8k→360 Hz · body 112→48 Hz · long dark tail (0.72 gain, slightly rolled off) |
| `shot` squad carbine / shotgun | Same recipes at ~0.5 / ~0.34 gain, darker filter, no/quiet pump, quieter casings |
| `hit` / `kill` | Wet thud (sine 150→58 Hz; heavy 112→44 Hz) + BP body noise + crunch · kill adds sawtooth throat gurgle 168→82 Hz, two resonant breath bursts, wet squelch |
| `infected_attack` / `climb_start` | Voice bus: saw snarl 128→74 Hz through LP 560 Hz + BP rasp + 3 rattle clicks · two upward claw scrapes 1.5k→3.1k + low grunt + bone rattle |
| `player_hurt` | Dull thud 118→42 Hz + LP noise + cloth tear + triangle sting + quiet 1.25 s tinnitus ping (3.9 kHz + 5.9 kHz) |
| `shove` | Rising/falling BP whoosh (380→1500→520 Hz) + cloth + delayed body thump @+70 ms |
| `wall_hit` | Thud 108→40 Hz (heavy lower/longer) + concrete crunch + 3 inharmonic triangle/sine partials (196/287/431 Hz) + HP crack |
| `wall_break` | 74→26 Hz boom + sub 54→22 Hz + 2k→110 Hz crash + concrete crack + 3 rebar partials + 5 rubble bursts + **short 2-cycle two-tone klaxon** (415→311 Hz, LP 1.15 kHz, reverb) |
| `wall_repaired` | Two ratchet clacks + warm 392→587 Hz confirm fifth + settle thud |
| `squad_down` | 86→38 Hz sub hit + falling saw alarm 760→540 Hz + radio squelch |
| `squad_revived` | Warm Aadd9 pad swell (220/277/330/440 Hz) + inhale/exhale breaths + soft pulse thump |
| `squad_dead` | Sagging 466→430 Hz tone + 68→33 Hz tomb hit + fading static |
| `flare` | Ignition pop + 250→130 Hz thump + HP hiss bloom + flame whoosh + 6 crackle sparks |
| `strike_warn` | 3 lock chirps (1320/1560/1860 Hz) + rising charge siren 170→880 Hz (swell) + octave layer + rising BP noise over `delay` |
| `strike_boom` | 98→24 Hz sub drop + 62→20 Hz rumble + HP explosion crack + 4.2k→90 Hz blast + mid body + 2 rolling rumbles + 6 debris pops + 2.4 s ringing tail (4.2 k/6.28 kHz sines + narrow 3.3 kHz noise) |
| `run_start` | Boot thump + radio static open + A4→E5 confirm tones + air swell |
| `wave_start` | 5-voice detuned saw brass swell 55–110 Hz (opens filter, scales with wave index) + BP air riser + downbeat accent (82→38 Hz + LP blast + click + triangle stab) |
| `wave_clear` | Dadd9 relief chord (D3 A3 E4 F#4 A4, slow attack) + air swell + soft thump + tick |
| `upgrade_offer` / `upgrade_chosen` | BP scanner sweep + 4 rising glass chimes (880/1175/1568/1760 Hz) + data bed · rising 587→880 Hz confirm + sparkle + grounding thump |
| `subtitle` (radio) | Open squelch burst + 1080→980 Hz beep + closing squelch at end of line |
| `pause` / `resume` | Soft falling / rising two-note blips on the UI bus |
| `victory` | Dm → Bb → C → F progression (sine/triangle pads, slow attack, ~7 s) + sparse A5/F5/E5/A5 bell motif + airy swell + low root |
| `defeat` | Opening blow + 86→28 Hz descending sub + sagging saw/triangle cluster + static wash + fading flatline beep |
| UI | `uiClick` BP tick + 680→520 Hz triangle · `uiHover` 1.24 kHz sine tick + tiny noise · `uiSelect` 660→990 Hz two-tone + scan noise |

## 4. Adaptive layers (`update(game, dt)`)

Persistent scene built once in `init()` (all start silent; only AudioParams are automated via cached `setTargetAtTime`):

| Layer | Source | Controlled by |
|---|---|---|
| Wind | pink noise → wandering BP 430 Hz (LFOs) → LP | phase (menu 0.55, playing 0.36, upgrade 0.24, paused 0.05, victory 0.30, defeat 0.26) |
| Menu drone | 2 detuned saws 43.65/44.12 Hz + sine 87.3 + triangle 65.4 → LP 185 Hz | phase (menu 0.9, upgrade 0.3, victory 0.26, defeat 0.1, playing 0) |
| Generator hum | saw 58 Hz + triangle 116 + sine 29 + brown rumble | phase (menu 0.42, playing 0.82, upgrade 0.2, paused 0.03) |
| FLIR drone hum | triangles 103.8/108.7 Hz (beating) + 33 Hz-chopped saw 217.6 Hz | phase (menu 0.68, playing 0.78, upgrade 0.34) |
| Tension cluster | saws 92.5/93.15 + triangle 138.6 + saw 185.1 → LP 230→1230 Hz + subtle pitch rise | `threat` (0..1) |
| Swarm hiss | white noise → BP 1250 Hz Q 1.5 → HP 420 Hz | `threat²` |
| Flare hiss | white noise → HP 1400 → BP 3700 Hz, flicker LFOs, panned to lure | `game.flare` active & playing |
| Orbital whine | saw 190 + triangle 380 through moving BP, vibrato LFO | `game.strike.active`; pitch/level/filter rise as `timer/delay` → 0; cut immediately on `strike_boom` |

`threat = clamp(0.10 + 0.34·wave/6 + 0.26·alive/48 + 0.20·proximity + 0.24·criticalWall)` (proximity = nearest south-side infected to player, sampled at 5 Hz; criticalWall kicks in below 55 % wall integrity). `duck` gain: 1 playing/menu, 0.86 upgrade, 0.82 victory, 0.80 defeat, 0.30 paused (set by `pause`/`resume` events and phase polling).

Sparse accents (timer-driven, never per-frame nodes):
- **Low-HP heartbeat**: starts under 50 % HP; interval `1.05 → 0.42 s` and gain rise with `(0.5 − hp%) / 0.5`; two low-passed sine thumps (64→42 Hz lub, 56→38 Hz dub at +150 ms).
- **Ambient vocalizations/events**: menu — distant moans (55 %), metallic creaks, hollow knocks, radio static every 2–4.8 s; playing — same palette at interval `(3.6 − 2.3·threat) × 0.7–1.4 s`, moan gain/brightness scale with threat; upgrade — occasional static; paused/victory/defeat — none.
- **Flare crackle pops** every 45–170 ms while a lure burns.

## 5. Measured levels

Method: headless Chrome (real-time `AudioContext`, 48 kHz, `--autoplay-policy=no-user-gesture-required`), post-`masterGain` capture via `AudioWorklet`, **volume = 1.0 (worst case)**, fresh engine per event, 280 ms compressor warm-up. At the default volume 0.8 multiply peaks by ≈ 0.716 (−2.9 dB).

| Event | Peak (vol 1.0) | Event | Peak (vol 1.0) |
|---|---|---|---|
| shot carbine player | 0.73–0.77 | wall_hit / heavy | 0.52 / 0.56 |
| shot shotgun player | 0.80–0.83 | wall_break | 0.86–0.87 |
| shot rifle squad | 0.41–0.47 | wall_repaired | 0.30 |
| shot carbine squad | 0.28–0.32 | squad_down / revived / dead | 0.43 / 0.30 / 0.51 |
| shot shotgun squad | 0.37–0.52 | flare | 0.47 |
| dryfire | 0.15 | strike_warn | 0.38 |
| reload_start / reload_end | 0.19 / 0.27–0.31 | strike_boom | 0.87–0.88 |
| weapon_switch | 0.22 | run_start / wave_start / wave_clear | 0.44 / 0.72 / 0.34 |
| hit / heavy / kill | 0.33 / 0.41 / 0.28–0.34 | upgrade_offer / chosen | 0.28 / 0.37 |
| infected_attack / climb_start | 0.14–0.17 / 0.13 | subtitle radio | 0.13 |
| player_hurt / shove | 0.56 / 0.46 | pause / resume | 0.10 / 0.11 |
| victory / defeat | 0.54 / 0.69 | uiClick / uiHover / uiSelect | 0.14–0.16 / 0.06 / 0.14–0.18 |
| heartbeat strong / weak | 0.46 / 0.26 | ambient moan / creak / knock / static / flarePop | 0.12–0.19 / 0.07 / 0.10 / 0.04 / 0.02 |
| dense volley (3 carbine + shotgun) | 0.86–0.88 | dense battle (boom + break + volley + wall) | 0.89–0.90 |
| 10-shot carbine autofire | 0.84–0.85 | mixed squad fire (8 carbine + 3 rifle) | 0.60–0.71 |

Headroom: worst measured peak 0.903 (dense battle) at volume 1.0 → limiter ceiling respected, no clipping (limit 1.0). A 3.6 s scripted real-time battle at volume 1.0 (carbine burst + squad rifle + shotgun + hits/kills + strike warn/boom + wall break + flare + pause/resume) peaked at 0.8685, max compressor reduction −4.3 dB.

Background beds (offline render with 250 ms compressor warm-up, 2.6–4.8 s window, volume 1.0):

| Phase | Peak | RMS |
|---|---|---|
| menu | 0.249 | 0.0625 (−24.1 dB) |
| playing low (wave 1) | 0.185 | 0.0453 (−26.9 dB) |
| playing mid (wave 4) | 0.183 | 0.0471 (−26.5 dB) |
| playing high (wave 7, low HP, flare, strike) | 0.263 | 0.0614 (−24.2 dB) |
| upgrade | 0.093 | 0.0234 (−32.6 dB) |
| paused | 0.007 | 0.0016 (−55.9 dB) |
| victory / defeat | 0.122 / 0.089 | 0.0264 / 0.0212 |

Spectral sanity (first 45 ms, real-time capture): shotgun player ≈ 93 % below 150 Hz with presence/bite ~3 % (matches the reference shotgun's ~92 % low profile); carbine player has the crack/bite/presence layers above the chest thump; squad rifle ≈ 77 % low + 8.6 % 500–2k + 7 % 2–6k + 6 % >6k; mechanical clacks use <50 ms ~2.9 kHz rings, never sustained 2–4 kHz tones; no 6 ms fade-ins on transients (crack attacks 1–1.5 ms, noise 0.8–1 ms for ticks).

## 6. Notes for QA / testers

- **Warm-up**: Chrome's `DynamicsCompressorNode` has a ~200 ms start-up transient (the first ~150 ms of audio is attenuated / gain is still settling). Wait ≥ 250 ms after `init()` (or after starting an `OfflineAudioContext` render) before measuring peaks.
- **OfflineAudioContext quirk (Chrome 14x, observed)**: offline renders of abrupt-attack highpass-noise voices scheduled after a `suspend()` (or alongside other voices) occasionally produce a single-sample spike at the voice onset that does **not** occur in real-time `AudioContext` playback (verified with an AudioWorklet tap: 6 shotgun + 18 carbine real-time shots peaked at 0.859 with clean pump clacks 0.15–0.24). Use real-time capture for peak assertions; offline renders are fine for beds/RMS/spectra.
- **QA hooks**: `window.__WZ3.audio.getDebugInfo()`, `getLevel()`, `ctx.state`; persisted settings in `localStorage['wz3.audio']`.
- **Unavailable path**: `new AudioEngine({ contextFactory: () => { throw new Error('x'); } })` → `init()` resolves `false`, one warning, all methods no-op.
- Validated in headless Chrome (real-time harness): 21/21 assertions pass — no ctx before `init`, pre-init attach/emit/update safe, `init()` idempotent, double-attach guard, 30 subscribed types, full + malformed payloads for every event, phase update loops (menu → waves 0–6 → upgrade → paused → victory → defeat → menu → null), threat values (menu 0, wave 1 0.127, wave 7 extreme 1.0, paused 0), mute/volume persistence across instances, suspend/resume, unavailable path, dispose, UI sounds, meter. Zero console errors/warnings in normal operation (the single warning only appears in the intentional unavailable-engine test). Real game page smoke: start button → audio running, firing carbine/shotgun, pause duck 0.31, resume → 1, `M` mute persisted, no console output.
