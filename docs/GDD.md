# WZ-3 : 잔열 (RESIDUAL HEAT) — Game Design Document

> Owner: Design Lead. Companion to `docs/BRIEF.md`, `docs/ARCHITECTURE.md`, and `docs/ROUND2_FIX_PLAN.md`.
> **Revision: Round 2c (final Round 2 config package).** **`src/game/config.js` is the single source of truth for all numbers and copy**; this document explains intent, pacing, assumptions, and the copy key map. If GDD prose and config ever disagree, config wins — flag it to Design Lead.

---

## 1. Fantasy & Pillars

**Fantasy.** You are one of four heat signatures pinned behind a five-segment barricade. North of the wall, everything that still holds heat is coming for you — and it does not stop for missing limbs, missing walls, or the dark. Hold seven waves until extraction.

**Tagline.** `벽 너머는, 그들 것이다.` — sub: `아직, 열은 남아 있다.` (The wall is lost; you are merely still on the near side of it.)

**Round 2 mandate (QA-R1-01).** Round 1 was too easy: active bots got S 5/5, the wall was never hit, the squad carried waves 1–4, and the expert run was 251 s. Round 2 makes the fantasy real: **brutes reach and crack the wall, breaches/repairs/revives become real decisions, the squad supports instead of carrying, S rank is earned, and an expert run lasts 330–430 s of game time** — while staying winnable by a skilled player.

**Round 2b micro-tune (after Round 2 profiler).** Round 2 profiler: accurate 5/5 (S3 A2) **307 s**, good 5/5 (S2 A3) 319 s, average 5/5 (A3 S1 B1) 341 s, casual 1/5, late 1/5, idle 0/5 (wave 2). Three gaps remained: (a) accurate avg 307 s < 330 s target, (b) W3 brute died ~90 px before the wall (0/5 W3 wall hits), (c) W7 max alive ~30 (target 35–50) and S still fairly common. Round 2b changes only: **`WEAPONS.carbine.fireRate` 9 → 8.0** (−11% player DPS), **`brute.hp` 650 → 800 and `brute.speed` 30 → 35**, **W3 brute moved to `north` lane with a walker + runner escort pocket**, **W6/W7 tails tightened** (last spawn 47.2 → **45.2 s**; 56.9 → **54.0 s**). Totals (370), fixed ids, limb masks, upgrades, PLAYER, WORLD, rank formula and copy are unchanged.

**Round 2c config package (final Round 2 delta).** Tested by Gameplay Lead with the current `game.js`: profiler → accurate 5/5 **A5, 326 s** (W3 wall hits 5/5, W6–W7 breaks 5/5, **W7 max alive ≈ 48**); good 5/5 A5; average 5/5 A4 B1; casual 0/5; late 0/5; idle 0/5 (wave 2). S remains earnable in real play via shove/orbital cancelling brute smash windups (the profiler never does this). Config deltas: (1) `carbine` upgrade `maxStacks` 3 → **2**, effect → **×1.16 dmg / mag +4 / reload ×0.92** (only `shotgun` keeps 3 stacks); (2) W6 appends 8 bodies (armless 4, stalker 2, tripod 2) → **86**; (3) W7 appends 10 bodies (armless 4, tripod 4, stalker 2) → **106**; totals **18/28/38/50/62/86/106 = 388**, brutes 9 and elites 30 unchanged, last spawns still W6 45.2 s / W7 54.0 s, max pocket 7 (≤ 8); (4) `WEAPONS.carbine.fireRate` 8.0 → **7.5** (trims real-60fps DPS; the 20 Hz profiler quantizes 7.5/8.0 the same). Rank formula, S gate, copy, fixed ids and limb masks unchanged.

| Pillar | What it means in play | Design consequence |
|---|---|---|
| **One wall, four signatures** | Everything converges on a single 5-segment barricade. | Lanes and smash targets spread across the wall; shoot vs. revive vs. repair is the core tension. |
| **Bodies that shouldn't move** | A one-armed crawler dragging itself up the wall is a signature sight. | 11 archetypes cover every limb-loss mask (§5); slow/broken bodies open every wave and are now faster (worm 26, one-arm crawler 30, crawler 34). |
| **Clinical eye, visceral subject** | FLIR-3 drone telemetry ("WZ-3 // THERMAL OPTIC // LIVE") over body horror. | Korean copy is terse and procedural; red is reserved for threat/targets; English microcopy is telemetry only. |
| **Desperate, but winnable** | Pressure is relentless; loss comes from being overwhelmed, not from cheap shots. | 388 infected, 9 brute appearances, 30 elites, 12 upgrades; run ≈ 6–9 min real. |

---

## 2. Core Loop & Run Structure

```
TITLE (menu diorama) → 방어 시작 → WAVE 1 brief (introDelay)
  → fight (pockets stream in from y 270–360; wall takes damage; squad can be downed)
  → wave_clear (+ clearBonus) → UPGRADE (3 of 12, pick 1; only supply refills mags)
  → 1.6s lull → next wave … → WAVE 7 clear → VICTORY (extraction)
Defeat: player hp ≤ 0 (player_down)  |  all 3 squadmates dead (squad_lost)
```

- **Wave clear** = all scheduled spawns emitted AND zero living infected. After wave 7 clear → victory (no upgrade offer).
- **Downed ≠ dead.** A downed squadmate can be revived by holding `E` for `PLAYER.reviveTime` (2.2 s) and returns with 45% of max HP. Downed timer 22 s (Gameplay constant per contract §8); at 0 → dead.
- **Squad is support, not a carry (Round 2, Gameplay §B.2).** Squad holds anchors (640 / 980 / 1320 south of the wall), auto-fires, reloads, backs off when crowded, and never blocks player hitscan. Gameplay applies an overall squad damage ×~0.6–0.65, longer burst pauses/reloads, shorter ranges, larger aim error, **×0.45 damage vs brutes**, and minimal knockback on smashing brutes. Squad alone (idle profile) must lose by wave 2–3; squad should take ~25–35% of kills, not carry.
- **Brute smash fantasy (Round 2, Gameplay §B.3 + Creature §C.1).** Brutes (**800 HP, speed 35**, `wallDamage 64 / 1.4 s`) walk to the nearest segment and hammer it. **Normal gunfire (carbine/shotgun/rifle/squad) must NOT cancel a brute's smash windup, reset its smash cycle, or push it off the wall anchor** (hyper-armor). **Shove and orbital strike are heavy** and may cancel/stagger it. With Gameplay's base 220 HP per segment, one untouched brute breaches a segment in 4 hits (first hit at arrival, breach ≈ 4.2 s later); `fortify` (286 HP) requires 5 hits. **W3 brute (Round 2c):** Gameplay spawns it ahead of the band on the central north lane (y ≈ 470–478, x ≈ 960–1000) with the walker/runner escort, so it reaches the wall almost immediately after spawning (≈ 12.5 s wave clock) and lands hits in 5/5 profiler seeds. W4–W7 brutes use the regular spawn band (mean wall arrival 5.9 s after spawn at speed 35).
- **Run shape (Round 2c):** 7 waves · **388 infected** (18/28/38/50/62/**86**/**106**) · **9 brute appearances** (W3 1, W4 1, W5 2, W6 2, W7 3) · **30 elites** (W4–W7: 5/7/9/9) · 6 upgrade picks → **expert game time ≈ 326 s profiler (A5)**; real 60 fps slightly longer (fireRate 7.5), plus 6 upgrade reads (~48–72 s) → **≈ 7–8.2 min real** (target 6–9 min).

---

## 3. Controls

| Input | Action |
|---|---|
| `WASD` / arrows | Move (bounds `WORLD.playerMinX..playerMaxX`, `playerMinY..playerMaxY`; never crosses wall) |
| `Shift` (hold) | Sprint (`speed × sprintMult`: 215 → 311.75 px/s) |
| Mouse move | Aim (`game.aimX/aimY`) |
| LMB (hold) | Fire current weapon |
| `1` / `2` | Carbine / Shotgun |
| `R` | Reload |
| `Space` | Shove — 82 px cone, 1.35 rad arc, 18 dmg, 360 knockback; breaks grabs; **heavy** (cancels brute smash windup) |
| `E` (hold) | Revive nearest downed squadmate (≤70 px) first; otherwise repair nearest wall segment (`repairRange` 95) |
| `Q` | Throw thermal lure at cursor (clamped to `lureRange` 430, inside world); draws infected for 6 s |
| `F` | Mark orbital thermal strike at cursor (1.25 s delay, radius 150, 190 dmg); **heavy** (cancels brute smash windup) |
| `Esc` / `P` | Pause / resume |
| `M` | Mute toggle |

Title/pause/result/upgrade screens are fully mouse-usable; pause also exposes volume/mute.

---

## 4. Player, Weapons & Squad Tuning

### 4.1 Player (`PLAYER`)

| Group | Values | Notes |
|---|---|---|
| Body | `maxHp 100`, `speed 215`, `sprintMult 1.45`, `radius 15`, `invulnTime 0.25` | Round 2: invuln trimmed 0.35 → 0.25. No health regen; HP only via `plating`, `medical`. |
| Shove | `cooldown 1.15 s`, `range 82`, `arc 1.35 rad (~77°)`, `dmg 18`, `knock 360` | Utility/escape + heavy stagger vs brutes. |
| Interact | `repairRate 32 hp/s`, `repairRange 95`, `reviveTime 2.2 s`, `reviveHp 0.45` | Revive takes priority over repair. Breached segment reseals at `hp ≥ 25% maxHp`. |
| Lure `Q` | `cooldown 14 s` (start 0), `charges 1`, `range 430`, `duration 6 s`, `radius 340` | Works on either side of the wall; infected inside radius prefer it (brutes ignore lures). |
| Orbital `F` | `cooldown 40 s` (start 0), `radius 150`, `delay 1.25 s`, `damage 190` | Round 2: cd 34 → 40, dmg 240 → 190, radius 155 → 150. Radial falloff + heavy knockback; cancels brute smash. |
| Loadout | `startWeapon 0` (carbine); slots `[1] TR-9`, `[2] BR-12` | Ammo is always refillable by reloading (no reserve pool). |

### 4.2 Weapons (`WEAPONS` — Round 2c: carbine fire rate 9 → 8.0 → 7.5)

| Weapon | Mag | Dmg | Fire rate | Reload | Spread · Pellets | Knockback | Range / falloff | Burst DPS* | Sustained DPS* | Role |
|---|---|---|---|---|---|---|---|---|---|---|
| **TR-9 카빈** `carbine` (slot 1) | 30 | 24 | **7.5/s** | 1.45 s | 0.035 rad · 1 | 90 | 950 px; falloff starts 650 px → ×0.65 | **180** | **≈135** | Default answer; 720 dmg per mag; 3 hits kill a walker (0.27 s), **34 hits kill a brute (4.4 s of fire)**. Round 2c: `fireRate` 8.0 → 7.5 (trims real-60fps DPS; the 20 Hz profiler quantizes 7.5/8.0 the same; mag 30, dmg 24, reload 1.45, spread, range, falloffStart 650 unchanged). |
| **BR-12 브리처** `shotgun` (slot 2) | 6 | 13 | 1.5/s | 1.95 s | 0.22 rad · 7 | 150 (heavy) | 430 px; falloff starts 300 px → ×0.40 | ≈137 (91/shot) | ≈103 (full hits) | Close-range burst + knockback; strips groups and shoves tripods/stalkers (brutes barely move: `knockbackMult 0.18`). At max falloff only 36/shot. |

\* Full-hit, no-miss figures assuming linear falloff and empty-mag reload: carbine cycle 29/7.5 + 1.45 ≈ 5.32 s (30 shots span 29 intervals; mag dump 3.87 s + 1.45 s reload); shotgun cycle 5/1.5 + 1.95 ≈ 5.28 s. Spread is handled by Gameplay as a symmetric cone (±spread per pellet) or equivalent.

### 4.3 Squad (`SQUAD` — exactly 3, HUD order; config unchanged in Round 2)

| Slot | Callsign | Name | Role | Anchor (x,y) | Max HP | Weapon | Notes |
|---|---|---|---|---|---|---|---|
| 0 | `K-01` | 하나 | 소총수 / RIFLEMAN | 640, 632 | 100 | `carbine` | Gameplay cadence/range (base ~620 → shorter after Round 2 nerf). |
| 1 | `K-02` | 도윤 | 브리처 / BREACHER | 980, 640 | 110 | `shotgun` | Short-range (~400); bruiser of the trio. |
| 2 | `K-03` | 미르 | 지정사수 / MARKSMAN | 1320, 632 | 90 | `rifle` | Squad-only long rifle (~900). **`rifle` has no `WEAPONS` entry** — stats/cadence owned by Gameplay. |

Round 2c balance assumes **player + squad effective team DPS ≈ 100–110** across a wave: Round 2's accurate bot ran at an effective ≈120 DPS (measured 307 s ↔ model @120 = 307.3 s); carbine `fireRate` 9 → 8.0 → **7.5** cuts player burst DPS ~17% total, partly offset by fewer carbine stacks (upgrade `maxStacks` 3 → 2, ×1.16 per stack). The squad is unchanged from Round 2 (nerf ×~0.6–0.65, brute ×0.45). Boss profiler on the Round 2c package: accurate 5/5 **A5, 326 s** (W3 wall hits 5/5, W6–W7 breaks 5/5, W7 max alive ≈ 48); good 5/5 A5; average 5/5 A4 B1; casual 0/5; late 0/5; idle 0/5. See §6 for the sensitivity model.

---

## 5. Archetypes (`ARCHETYPES` — 11 ids) & Spawn Band

### 5.1 Spawn band (`WORLD`)

- `WORLD.spawnY = 270`, **`WORLD.spawnJitter = 90`** (added Round 2 field). Gameplay spawns at `y = spawnY + rng * spawnJitter` → **270–360** (mean 315), clamped north of `wallY − 110` (430). Menu diorama uses `spawnDemoSwarm` spread across the north field (unchanged).
- **W3 brute spawn-ahead (Round 2c, handled by Gameplay, not config):** the single W3 brute ignores the band and spawns at **y ≈ 470–478, x ≈ 960–1000** (central north lane, ~35 px from the wall standoff), so it reaches the wall within ~1 s of spawning and lands hits under accurate fire. This is a Game-side special case keyed to W3's north-lane brute; the config only carries `lane:'north'` + escort pocket.
- The north wall standoff is `y ≈ wallY − radius − 6 ≈ 520`. Travel distance is **160–250 px (mean ≈ 205 px)** — visible in the opening frame, so **combat starts at the first spawn (1.2–2.4 s after wave start)** and first wall contact lands ≈ 3.7–4.7 s after wave start.

| Archetype | Speed (px/s) | Travel to wall: mean (range) | Climb | Spawn → south (mean) |
|---|---|---|---|---|
| walker | 44 | 4.7 s (3.6–5.7) | 2.6 s | 7.3 s |
| runner | 94 | 2.2 s (1.7–2.7) | 1.7 s | 3.9 s |
| crawler | 34 | 6.0 s (4.7–7.4) | 3.6 s | 9.6 s |
| one_arm_crawler | 30 | 6.8 s (5.3–8.3) | 4.4 s | 11.2 s |
| one_arm | 41 | 5.0 s (3.9–6.1) | 3.0 s | 8.0 s |
| worm | 26 | 7.9 s (6.2–9.6) | 5.5 s | 13.4 s |
| hopper | 30–112 (burst) | ≈2.9 s mean | 2.0 s | ≈4.9 s |
| armless | 38 | 5.4 s (4.2–6.6) | 4.2 s | 9.6 s |
| tripod | 46 | 4.5 s (3.5–5.4) | 2.4 s | 6.9 s |
| stalker | 86 | 2.4 s (1.9–2.9) | 1.4 s | 3.8 s |
| brute | **35** | **5.9 s (4.6–7.1)** | — (smash) | 5.9 s to wall |

### 5.2 Archetype table

Body mask columns show `left/right`: `A` = arm present, `L` = leg present, `–` = missing (`body` value `0`, ragged stump). **All 11 body/limb masks are unchanged from Round 1.** Exact length/thickness scalars (`torso`, `bulk`, `head`, `jaw`, `claw`, `spine`, limb multipliers) live in `config.js`.

| id | 이름 / EN | T | Wt | HP | Speed | Dmg | Rate / Range | r / Scale | Wall (climb s · smash) | Arms | Legs | Round 2 change & notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `walker` | 보행자 / SHAMBLER | 1 | 10 | 55 | **44** | 8 | 1.15 / 28 | 14 / 1.0 | climb 2.6 | A A | L L | speed 38 → 44. Baseline shambler. |
| `runner` | 질주자 / RUNNER | 1 | 6 | 38 | **94** | 7 | 1.60 / 26 | 12 / 0.92 | climb 1.7 | A A | L L | speed 88 → 94. Lean, `knockbackMult 1.15`. |
| `crawler` | 포복자 / CRAWLER | 1 | 6 | 42 | **34** | 7 | 1.00 / 24 | 12 / 0.9 | climb 3.6 | A A | – – | speed 30 → 34. Both legs missing; arm-over-arm drag. |
| `one_arm_crawler` | 외팔 포복자 / ONE-ARM CRAWLER | 1 | 4 | 38 | **30** | 8 | 0.95 / 24 | 12 / 0.9 | climb 4.4 | A – | – – | speed 26 → 30. One arm, no legs. |
| `one_arm` | 외팔 보행자 / ONE-ARM | 1 | 5 | 60 | **41** | 9 | 1.10 / 28 | 14 / 1.0 | climb 3.0 | – A | L L | speed 36 → 41. Left arm missing. |
| `worm` | 충체 / WORM | 2 | 3 | 50 | **26** | 8 | 0.85 / 26 | 15 / 1.0 | climb 5.5 | – – | – – | speed 22 → 26. No limbs; torso 1.5, jaw 1.35, spine 0.45. |
| `hopper` | 도약자 / HOPPER | 2 | 3 | 44 | **30–112** burst | 9 | 1.30 / 27 | 12.5 / 0.96 | climb 2.0 | A – | L – | speed {28,104} → {30,112}. One arm + one leg. |
| `armless` | 무완자 / ARMLESS | 2 | 3 | 72 | **38** | 10 | 1.05 / 28 | 14 / 1.02 | climb 4.2 | – – | L L | speed 34 → 38. Both arms missing; climbs by jaw + forehead. |
| `tripod` | 삼각체 / TRIPOD | 2 | 2 | 95 | **46** | 12 | 1.05 / 31 | 15 / 1.08 | climb 2.4 | A A | L – | speed 42 → 46. Two long arms + one leg; `staggerResist 0.10`. |
| `stalker` | 추적자 / STALKER | 3 | 2 | 85 | **86** | **17** | 1.50 / 29 | 13 / 1.04 | climb 1.4 | A A | L L | speed 76 → 86, dmg 14 → 17. `ai:'stalker'`, `prefer:'player'`, `preferDowned:true`, `tint:'elite'`. |
| `brute` | 파쇄자 / SMASHER | 3 | 1 | **800** | **35** | 26 | 0.90 / 42 | **28 / 1.75** | **smash 64 / 1.4 s** | A A | L L | **Round 2b (unchanged in 2c):** hp 650 → **800**, speed 30 → **35** (was 420/24 in Round 1). radius 28, scale 1.75, wallDamage 64, wallAttackRate 1.4, staggerResist 0.9, knockbackMult 0.18, `bulk 1.75`, `climbTime 0`, `canClimb:false` all unchanged. W3 brute uses Game-side spawn-ahead (y ≈ 470–478, x ≈ 960–1000). |

**Limb-loss coverage (all required masks present, unchanged):**

| Mask category | Archetype(s) |
|---|---|
| Missing one leg (two arms + one leg) | `tripod` |
| Missing one leg + one arm | `hopper` |
| Missing both legs | `crawler` (two arms), `one_arm_crawler` (one arm) |
| Missing one arm | `one_arm` (two legs), `one_arm_crawler` (no legs), `hopper` (one leg) |
| Missing one arm + two legs | `one_arm` |
| Missing both arms | `armless` (two legs), `worm` (no limbs) |
| No limbs (armless, legless torso) | `worm` |
| Full body (intact, lean, gaunt, huge) | `walker`, `runner`, `stalker`, `brute` |

**Field glossary.** `tier` 1–3 drives spawn weighting, kill score, and HUD elite marker. `weight` is for optional weighted/demo pools. `knockbackMult` scales incoming knockback (brute 0.18). `staggerResist` 0..1 resists stagger (brute 0.9; heavy shove/orbital still cancel smash per Gameplay). `tint` `'white' | 'elite' | 'brute'`. `wallDamage > 0` → smasher path (never climbs). `desc` is Korean flavor copy. `preferDowned` and `canClimb` are optional AI hints.

---

## 6. Wave Pacing (`WAVES` — 7 entries)

**Round 2c totals:** **18 / 28 / 38 / 50 / 62 / 86 / 106 = 388 infected** (W6 +8, W7 +10 appended pressure groups; totals 370 → 388). Intro delays **1.2 / 1.4 / 1.6 / 1.8 / 2.0 / 2.2 / 2.4 s**. Clear bonuses unchanged: 40 / 60 / 80 / 100 / 120 / 150 / 250 (Σ 800). Names, codes, briefs and quotes are unchanged. Brutes **9** (W3 1, W4 1, W5 2, W6 2, W7 3) and elites **30** (W4–W7: 5/7/9/9) are unchanged.

**Pacing rules (encoded in `WAVES`):**
- **Fast first contact:** every wave has a `t = 0` opener and an early runner/hopper/stalker; first wall contact lands **3.7–4.7 s** after wave start (W1 3.7–4.2 s; W2–W7 3.9–4.7 s); first spawn is visible and shootable at `introDelay` (1.2–2.4 s).
- **Pockets of 3–7 (safe bound ≤ 8):** spawns cluster into pockets within ~1.0 s (gaps 0.3–0.6 s). W1–W5 max pocket 4–6; Round 2c appended groups lift **W6 max pocket to 7** (two 7-pockets: 21.0–21.8 s and 36.8–37.4 s) and **W7 max pocket to 7** (three spots: 27.8–28.75 s, 30.9–31.4 s, 39.6–40.8 s). No 1.0 s window exceeds **7** (≤ 8 validation bound); no wave opens with more than 5 bodies at `t = 0`.
- **Slow/broken bodies open every wave:** crawlers at 0.0 s in every wave, worms at 2.2–3.2 s, armless at 5.0–6.4 s (W2–W7); one-arm crawlers in W1/W2/W3/W5/W6/W7.
- **Fast closers end every wave:** last spawn is a runner (W1, W2, W5, W6), hopper (W3, W4) or stalker (W7, elite at **54.0 s**).
- **Brutes (hp 800, speed 35):** W3 = 1 (**north lane + walker/runner escort pocket, 9.6–9.8 s; Gameplay spawns this brute ahead of the band at y ≈ 470–478, x ≈ 960–1000 so it reaches the wall ≈ 12.5 s wave clock**), W4 = 1 (east, 16.8 s → ≈ 24.5 s), W5 = 2 (north, 9.6 s → ≈ 17.5 s; north, 24.2 s → ≈ 32.1 s), W6 = 2 (west 9.4 s → ≈ 17.5 s; east 23.8 s → ≈ 31.9 s), W7 = 3 (west 9.0 s → ≈ 17.3 s; north 23.2 s → ≈ 31.5 s; east 35.8 s → ≈ 44.1 s). **Total 9.** Regular-band wall arrival = `intro + t + 205/35` (mean travel 5.9 s; ±1.3 s from spawn jitter).
- **Elites:** W4 5 (hopper 2, tripod 2, stalker 1), W5 7 (armless 2, tripod 2, hopper 2, stalker 1), W6 9 (armless 4, tripod 2, hopper 3), W7 9 (hopper 3, tripod 2, armless 2, stalker 2). **Total 30.**
- **Lanes:** `west` x 60–420, `east` x 1500–1860, `north`/`edge` full width (`north` = frontal, `edge` = wide flanking sweep), `scatter` random full width. W1/W2 use north/west/east/scatter; **all five lanes appear by wave 3** and in every wave from W3 on.
- **W3 brute pocket (Round 2b/2c):** at 9.6 s — brute ×1 (north), walker ×1 (north, moved from the 12.8 s group), runner ×1 (north, 9.8 s) + armless ×2 (edge, 9.6–10.1 s) = 5-spawn pocket; the 12.8 s group is walker ×2 + tripod ×2. Totals unchanged (38, walker 9). Gameplay spawns the W3 brute ahead of the band at **y ≈ 470–478, x ≈ 960–1000** (central north lane), which is what gets it to the wall under fire.
- **Wave 6 appended groups (Round 2c, total 78 → 86):** appended to the existing 78: armless ×2 (21.2 s, north, 0.45), stalker ×2 (31.2 s, scatter, 0.5), tripod ×2 (36.8 s, north, 0.6), armless ×2 (41.0 s, north, 0.4 — the Round 2c list summed to 85, so the last group is count 2 to hit the required 86 / 388 total). Act 3 still ends **45.2 s** (last spawn runner 45.2 s); brutes 2, elites 9 unchanged.
- **Wave 7 appended groups (Round 2c, total 96 → 106):** appended to the existing 96: armless ×2 (24.0 s, north, 0.4), tripod ×2 (27.8 s, scatter, 0.5), tripod ×2 (30.9 s, scatter, 0.5), stalker ×2 (39.6 s, scatter, 0.45), armless ×2 (44.4 s, north, 0.4). Last spawn still **elite stalker at 54.0 s**; brutes 3, elites 9 unchanged.
- **Wave 7 "홍수 / THE FLOOD"** is a three-act flood: **Act 1 (0–15 s, 24 bodies, brute 1), Act 2 (18–31 s, 28 bodies + 4 appended, brute 2), Act 3 (33.6–54.0 s, 44 bodies + 6 appended, brute 3 at 35.8 s)**. Every archetype and every lane appear.

| # | 이름 / CODE | Intro | Infected | HP pool* | Brutes / Elites | First wall contact (near / mean) | Spawn window (first–last start) | Rough clear† (DPS 110 / 105) | Bonus | Showcase |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 첫 접촉 / `CONTACT` | 1.2 s | **18** | 884 | 0 / 0 | 3.7 / 4.2 s | 0.0–13.2 s | ~15 / 15 s | 40 | Onboarding: walker 8, crawler 5, one_arm 2, one_arm_crawler 1, **runner 2**. No brute/stalker/worm/armless/hopper/tripod. |
| 2 | 맥동 / `PULSE` | 1.4 s | **28** | 1,424 | 0 / 0 | 3.9 / 4.4 s | 0.0–17.8 s | ~20 / 20 s | 60 | + runner 5, armless 3, worm 3; 7 pockets of 3–5. |
| 3 | 균열 / `FRACTURE` | 1.6 s | **38** | 2,784 | 1 / 0 | 3.9 / 4.4 s | 0.0–26.0 s | ~34 / 35 s | 80 | + hopper 5, tripod 3, **first brute** (north lane + walker/runner escort pocket at 9.6–9.8 s; **wall ≈ 17.1 s**). First `edge` spawn. |
| 4 | 추격 / `PURSUIT` | 1.8 s | **50** | 3,689 | 1 / 5 | 3.9 / 4.4 s | 0.0–31.2 s | ~42 / 43 s | 100 | + **first stalkers ×2** (one elite at 22.4 s), **first elites** (hopper ×2, tripod ×2, stalker ×1); brute east ≈ 24.5 s. |
| 5 | 압박 / `PRESSURE` | 2.0 s | **62** | 5,245 | **2** / 7 | 3.9 / 4.4 s | 0.0–36.5 s | ~58 / 60 s | 120 | **Two brutes** (wall ≈ 17.5 s & 32.1 s), 3 stalkers, 7 elites; 13 pockets (12 of size 3–6); all 5 lanes. |
| 6 | 침식 / `EROSION` | 2.2 s | **86** | 6,846 | 2 / 9 | 4.2 / 4.7 s | 0.0–**45.2 s** | ~76 / 78 s | 150 | Three acts (22 / 24 / 32) + **Round 2c appended**: armless ×2 (21.2 s), stalker ×2 (31.2 s), tripod ×2 (36.8 s), armless ×2 (41.0 s). **Two brutes** (≈ 17.5 s & 31.9 s), 6 stalkers, 12 runners, 9 elites; 19 pockets (14 of size 3–6, 2 of size 7; max 7); final pocket 44.6–45.2 s. |
| 7 | 홍수 / `THE FLOOD` | 2.4 s | **106** | 9,063 | 3 / 9 | 4.1 / 4.6 s | 0.0–**54.0 s** | ~98 / 102 s | 250 | Three acts (24 / 28 / 44) + **Round 2c appended**: armless ×2 (24.0 s), tripod ×2 (27.8 s), tripod ×2 (30.9 s), stalker ×2 (39.6 s), armless ×2 (44.4 s). **Brutes** ≈ 17.3 / 31.5 / 44.1 s. 17 tripods, 15 armless, 14 hoppers, 12 runners, 12 walkers, 10 crawlers, 8 worms, 8 stalkers, 4 one_arm, 3 one_arm_crawler. 25 pockets (20 of size 3–6, 1 of size 7; max 7). Last spawn: elite stalker 54.0 s. |
| **Σ** | | **12.6 s** | **388** | **29,935** | **9 / 30** | | | **≈ 352 / 363 s** | **800** | 6 lulls × 1.6 s included in totals. |

\* HP pool includes elite HP at ×1.6 (Gameplay `ELITE_HP_MULT`) and brute HP 800; base-only total is 28,665 (884 / 1,424 / 2,784 / 3,471 / 4,941 / **6,480** / **8,681**).
† Rough clear = wave start → last infected dead, from the FIFO throughput model described below (excludes upgrade-screen reading). **Total combat ≈ 352 s at 110 effective DPS, ≈ 363 s at 105 DPS, ≈ 375 s at 100 DPS, ≈ 389 s at 95 DPS, ≈ 405 s at 90 DPS, ≈ 423 s at 85 DPS**; add 6 upgrade reads (~48–72 s) → **≈ 7–8.2 min real** at 90–110 DPS. Target 330–430 s game time: landed at effective team DPS ≈ 85–110. (Boss profiler with the Round 2c package + current `game.js`: accurate 5/5 **A5, 326 s**, W3 wall hits 5/5, W6–W7 breaks 5/5, W7 max alive ≈ 48; real-browser 60 fps with `fireRate 7.5` runs slightly longer than the 20 Hz profiler, which quantizes 7.5 and 8.0 the same.)

**Wave composition matrix** (infected per type; `·` = absent):

| Type | W1 | W2 | W3 | W4 | W5 | W6 | W7 | Σ |
|---|---|---|---|---|---|---|---|---|
| walker | 8 | 8 | 9 | 11 | 10 | 13 | 12 | 71 |
| runner | 2 | 5 | 5 | 8 | 10 | 12 | 12 | 54 |
| crawler | 5 | 5 | 5 | 5 | 6 | 8 | 10 | 44 |
| one_arm | 2 | 3 | 3 | 3 | 3 | 4 | 4 | 22 |
| one_arm_crawler | 1 | 1 | 1 | 2 | 2 | 2 | 3 | 12 |
| worm | · | 3 | 3 | 3 | 5 | 6 | 8 | 28 |
| hopper | · | · | 5 | 7 | 9 | 12 | 14 | 47 |
| armless | · | 3 | 3 | 4 | 6 | **12** | **15** | **43** |
| tripod | · | · | 3 | 4 | 6 | **9** | **17** | **39** |
| stalker | · | · | · | 2 | 3 | **6** | **8** | **19** |
| brute | · | · | 1 | 1 | 2 | 2 | 3 | 9 |
| **Total** | **18** | **28** | **38** | **50** | **62** | **86** | **106** | **388** |

**Difficulty curve (effective HP incl. elites):** 884 → 1,424 → **2,784** → **3,689** → **5,245** → **6,846** → **9,063**. Wave 3 is the first wall-threat spike (first brute, 800 HP / speed 35, spawned ahead by Gameplay on the central north lane with an escort); W4 adds stalkers + elites; W5 doubles the brute count (2) at 62 bodies; W6–W7 stack 2 → 3 brutes with 9 elites each, plus the Round 2c appended armless/tripod/stalker pressure groups (W6 86, W7 106).

### 6.1 Concurrency & wave-length estimates (FIFO throughput model)

Planning model (not a simulation of the real AI): every spawn is queued in arrival order; each unit consumes `hp × (elite ? 1.6 : 1) / DPS + 0.12 s` of a single continuous "team DPS" server. `maxAlive` is the peak of spawned − finished; wave span = wave start → last kill (introDelay included, 1.6 s lull excluded).

**Round 2c package result (boss profiler, current `game.js` + this config):** accurate 5/5 **A5, 326 s** (W3 wall hits 5/5, W6–W7 breaks 5/5, W7 max alive ≈ 48); good 5/5 A5; average 5/5 A4 B1; casual 0/5; late 0/5; idle 0/5 (wave 2). **S remains earnable in real play** by using shove/orbital to cancel brute smash windups (the profiler never does this), keeping wall ≥ 90% with no squad deaths. The profiler runs at 20 Hz, which quantizes `fireRate` 7.5 and 8.0 the same; real 60 fps play fires slightly slower, so real-browser run length ≈ 326 s+.

**Calibration.** Round 1 config @ DPS 115–120 reproduced QA's Round 1 accurate bot (W7 max alive 19, ≈ 248 s). Round 2 config @ DPS 120 = 307.3 s matched QA's Round 2 accurate avg 307 s. Round 2c adds +1,486 effective HP (W6 +648, W7 +838) and cuts carbine `fireRate` to 7.5; at DPS 105–110 the model gives **W6 41–43, W7 47–50**, matching the profiler's W7 ≈ 48, with run totals **362.7 s @105 / 351.7 s @110**.

| Wave | Max alive @ DPS 110 | @105 | @100 | @95 | @90 | @85 | Wave span @ 110 / 105 | Pockets (3–6) | Max pocket |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 3 | 3 | 3 | 3 | 3 | 3 | 14.9 / 14.9 s | 5 | 4 |
| 2 | 4 | 5 | 5 | 6 | 6 | 6 | 20.0 / 20.1 s | 7 | 5 |
| 3 | 14 | 14 | 15 | 16 | 16 | 17 | 33.7 / 34.6 s | 9 | 5 |
| 4 | 16 | 18 | 20 | 22 | 22 | 24 | 41.8 / 43.2 s | 11 | 6 |
| 5 | 23 | 25 | 27 | 29 | 30 | 32 | 58.1 / 60.1 s | 12 | 6 |
| 6 | 41 | 43 | 45 | 46 | 50 | 50 | 75.5 / 78.3 s | 14 (2× size 7) | 7 |
| 7 | 47 | 50 | 52 | 55 | 58 | 61 | 98.1 / 101.9 s | 20 (1× size 7) | 7 |
| **Run total** | **351.7 s** | **362.7 s** | **375.1 s** | **389.0 s** | **404.8 s** | **423.3 s** | incl. 6 lulls (9.6 s) | | |

- **Active-play max alive:** W6 41–43 and **W7 47–50** at 105–110 DPS — both inside the 35–50 target and matching the profiler's W7 ≈ 48. W5 (23–25) remains the ramp; W1–W4 build 3 → 24. W7 peaks in the appended-heavy Act 2–3 overlap (~28–52 s wave clock).
- **Round 2c rationale (what changed vs Round 2b):** (a) carbine upgrade `maxStacks` 3 → 2 and effect ×1.22/+6/−10% → **×1.16 / mag +4 / reload ×0.92** (only `shotgun` keeps 3 stacks) — stops the accurate bot's 3-stack carbine from trivializing late waves and leaves S to skilled play; (b) W6 +8 bodies (armless 4, stalker 2, tripod 2) and W7 +10 bodies (armless 4, tripod 4, stalker 2) appended without touching existing groups, brutes or elites; (c) the W3 brute reaches the wall because Gameplay spawns it ahead of the band at **y ≈ 470–478, x ≈ 960–1000** (central north lane); (d) `carbine.fireRate` 8.0 → 7.5 trims real-60fps DPS slightly for real-browser run length. Pockets grow to max 7 in W6/W7 (validated ≤ 8).
- **Lane caveat:** in Gameplay's `LANE_RANGES`, `north` is full width `[60, 1860]`; the W3 brute's central placement (x ≈ 960–1000) comes from Gameplay's spawn-ahead special case, not from the lane name. Other `north` groups still spawn uniformly across the wall.

---

## 7. Upgrades (`UPGRADES` — 12 fixed ids, no extras)

Offered: 3 random distinct upgrades on each wave clear, excluding maxed stacks (if fewer than 3 non-maxed remain, allow repeats/fallbacks per contract §5c). `chooseUpgrade(id)` must reject ids not in `upgradeChoices` or already at `maxStacks`. **Stacking:** each stack re-applies the entry's effect — multiplicative for `×` ratios, additive for `+` flats and pellet/mag counts. **Ammo rule (Round 2):** `supply` is the **only** upgrade that refills magazines; every other pick leaves current ammo untouched (no blanket refill on pick). Auto-reload still refills from the infinite reserve, so there is no ammo soft-lock.

| id | 이름 | Tag | Icon | Max | Effect per stack (Gameplay implements) | Flavor |
|---|---|---|---|---|---|---|
| `fortify` | 방벽 보강 | 방벽 | ▦ | 2 | Every wall segment `maxHp ×1.3`, heal `+30%` of max, recompute integrity. 2 stacks → maxHp ×1.69. | 벽은 두 번 무너지지 않는다. 적어도 오늘은. |
| `carbine` | TR-9 개조 | 주무기 | ⌖ | **2** | **Round 2c:** Carbine `damage ×1.16`, `mag +4`, `reload ×0.92`. 2 stacks → ×1.346 dmg, mag 38, reload ≈1.23 s. (Was ×1.22 / +6 / ×0.9, max 3.) | 한 발 더, 한 번 더. 그 사이에 벽이 버틴다. |
| `shotgun` | BR-12 산탄 확장 | 주무기 | ∴ | 3 | Shotgun `pellets +2`, `knockback ×1.3`. 3 stacks → 13 pellets, knockback ×2.20. | 가까이 오게 두고, 한 번에 쓸어라. |
| `medical` | 응급 처치 키트 | 의무 | ✚ | 2 | Heal all **active** squad `+40` and player `+40` (capped at max); `reviveTime ×0.8`. 2 stacks → revive ×0.64 (1.41 s). | 숨이 붙어 있으면, 아직 동료다. |
| `lure` | 열 미끼 증폭 | 기만 | ◎ | 2 | `lureCooldownMax ×0.7`, `lureDuration +1.5 s`, `lureRadius ×1.15`. 2 stacks → cd 6.86 s, 9 s, ≈450 px. | 저들은 열을 좇는다. 거짓 열을 준다. |
| `orbital` | 궤도 조준 보정 | 화력 | ✺ | 2 | **Round 2:** `strikeCooldownMax ×0.80`, `strikeRadius ×1.15`. 1 stack → 32 s / 172.5 px; 2 stacks → **25.6 s / 198.4 px**. | 하늘에 남은 건 우리뿐이다. 아직은. |
| `plating` | 장갑판 | 생존 | ▣ | **2** | **Round 2:** player `maxHp +20`, heal `+20`. 2 stacks → **140 HP**. | 살점 위에 강철을 얹는다. |
| `repair` | 비상 수리 키트 | 방벽 | ⟲ | 2 | `repairRate ×1.55`. 2 stacks → 76.9 hp/s. | 나사 하나, 용접 한 줄. 아직 버틴다. |
| `shove` | 충격 밀치기 | 근접 | ≫ | 2 | `shoveCooldown ×0.75`, `shoveArc ×1.25`, `shoveKnock ×1.25`. 2 stacks → 0.65 s, 2.11 rad, 562 knock. | 숨이 닿을 거리까지 오게 두지 마라. |
| `supply` | 보급 상자 | 탄약 | ▤ | 2 | Both weapons `reload ×0.82`; **immediately refill both mags — the only upgrade that refills magazines**. 2 stacks → reload ×0.67. | 탄약은 세어 가며 써라. 마지막 탄이 마지막 벽이다. |
| `medic_squad` | 분대 재정비 | 분대 | ✜ | 2 | Squad `maxHp +25`, heal `+25`, squad fire rate `×1.12`. 2 stacks → +50 maxHp, ×1.25 fire rate. | 셋이 함께 서 있을 때, 벽은 다섯 겹이다. |
| `stalker_breaker` | 대물 철갑탄 | 화력 | ⊘ | 2 | Damage vs `stalker` and `brute` `×1.25`. 2 stacks → ×1.25² (or +50%); Gameplay picks one and tests match. | 빠른 놈은 피를 흘리고, 큰 놈은 멈춘다. |

Icons are plain geometric Unicode glyphs (no emoji): `▦ ⌖ ∴ ✚ ◎ ✺ ▣ ⟲ ≫ ▤ ✜ ⊘`. `maxStacks`: **3 only for `shotgun`**; 2 for the other eleven (Round 2c: `carbine` 3 → 2; offers exclude maxed stacks and Gameplay caps offers at 2 for carbine).

---

## 8. Scoring, Stats & Rank (suggested formula — Gameplay implements)

`game.result.stats` / `victory` payload keeps `{ time, kills, wavesCleared, wallIntegrity, squadAlive, score, rank, weapon }` (contract §8; Gameplay may add `rankIndex`, `rankGate`/`sEligible`). `score` = raw points; `rank` = letter from a 0–100 performance index **plus the S gate** (so rank does not break if point constants are retuned).

**Suggested score events (unchanged)**

| Event | Suggested points |
|---|---|
| Kill, tier 1 (`walker`, `runner`, `crawler`, `one_arm_crawler`, `one_arm`) | 10 × elite factor |
| Kill, tier 2 (`worm`, `hopper`, `armless`, `tripod`) | 18 × elite factor |
| Kill, tier 3 (`stalker`, `brute`) | 35 × elite factor |
| Elite factor | ×1.5 |
| Combo multiplier (optional, on kills) | ×(1 + 0.02 × min(combo, 20)) → cap +40%; combo = consecutive kills within 3.0 s |
| Wave clear | `WAVES[i].clearBonus`: 40 / 60 / 80 / 100 / 120 / 150 / 250 (Σ 800) |
| Victory survival bonus | `round(200 × wallIntegrity) + 100 × squadAlive + round(100 × playerHp / player.maxHp)` → max 600; 0 on defeat |

Reference totals for the Round 2c waves (tier counts T1 **203** / T2 **157** / T3 **28**; 30 elites = 26 T2 + 4 T3; 388 infected): base kills **5,836** + elite bonus 304 + wave bonuses 800 = **6,940 on any victory**; + survival ≤ 600 → up to 7,540; + combo (typically +400–900) → **≈ 7,350–7,850 for a typical victory** (≈ 7,950–8,450 with a strong survival bonus; up to ≈ 9,996 with max combo + full survival).

**Round 2 rank formula (QA-R1-01 item 5)**

```
squadLiving = 3 − squadDeaths            // active + downed count as living; dead does not
waves = (wavesCleared / 7) × 45
wall  = clamp(wallIntegrity, 0, 1) × 25
squad = (squadLiving / 3) × 20           // 3→20, 2→13.33, 1→6.67, 0→0
speed = clamp((480 − time) / 160, 0, 1) × 10   // full 10 at ≤320 s, 0 at ≥480 s, linear
index = waves + wall + squad + speed

Victory:  S  if index ≥ 90 AND wallIntegrity ≥ 0.90 AND squadLiving === 3 (no squad deaths)
          A  else if index ≥ 72
          B  else if index ≥ 55
          C  otherwise
Defeat:   F
```

| Rank | Name / EN | Rule | Typical run |
|---|---|---|---|
| S | 불굴 / UNBROKEN | Victory, index ≥ 90, **wall ≥ 90%**, **no squad deaths** | Near-flawless: brutes killed before more than one lands (or fortify absorbs two hits), all three squadmates alive, fast. |
| A | 견고 / HARDENED | Victory, index ≥ 72 (and not S) | Victory with real damage: wall 40–90% or one squad death, or index 72–89. |
| B | 생존 / SURVIVOR | Victory, index 55–71.99 | Bruised win: wall < 40%, squad losses, slow clear. |
| C | 잔존 / RESIDUAL | Victory, index < 55 | Victory by the skin of the teeth. |
| F | 소실 / LOST | Defeat (`player_down` or `squad_lost`) | No extraction. |

**Gate math to keep in mind:** wall starts at 5 × 220 = 1,100 HP (Gameplay `WALL_BASE_HP`), so `wallIntegrity ≥ 0.90` allows at most **110 total damage** — exactly one brute hit (64 → 94.2%) is S-eligible; two hits (128 → 88.4%) are not, unless `fortify` was picked (5 × 286 = 1,430; 10% = 143 → two hits = 91.0%, still S-eligible). This is the intended "earned S": accurate play should take ~1 wall hit in W3 and avoid further hits in W6–W7.

**Examples:** wall 0.95, squad 3, time 360 s → 45 + 23.75 + 20 + 7.5 = **96.25 → S**. Same run with wall 0.85 → gate fails → **A**. Same run with one squad death (squadLiving 2) → 89.6 → **A**. Wall 0.60, squad 2, time 420 s → 45 + 15 + 13.33 + 3.75 = 77.1 → **A**. Wall 0.30, squad 2, time 450 s → 45 + 7.5 + 13.33 + 1.88 = 67.7 → **B**. Wall 0.10, squad 1, time 470 s → 45 + 2.5 + 6.67 + 0.63 = 54.8 → **C**. `time` is `game.time` (pause excluded); speed is only 10 points so upgrade reading speed cannot swing a rank. `STRINGS.ranks.S.desc` is aligned with the gate (`벽에 금은 가도, 셋 다 살아서 돌아왔다.`).

---

## 9. Copy & `STRINGS` Key Map

All copy lives in `TITLE`, `WAVES[i].name/code/brief/quote`, `ARCHETYPES[id].name/en/desc`, `UPGRADES[i].name/tag/icon/desc/flavor`, `WEAPONS[id].name/short/class/desc`, `SQUAD[i].role`, and `STRINGS`. UI/Gameplay read with optional chaining + fallbacks.

**Round 2 copy changes:** `STRINGS.hud.drone.feed` → **`FLIR-3 // 60Hz`** (was `FLIR-B`; now harmonized with title/result/`index.html`); `STRINGS.ranks.S.desc` → `벽에 금은 가도, 셋 다 살아서 돌아왔다.`; `UPGRADES` descriptions for `orbital`, `plating`, `supply` updated to the new numbers / refill rule; `STRINGS.tips` now 10 entries (added brute hyper-armor + supply-only refill tips). Key paths are otherwise unchanged from Round 1.

**Placeholders:** `{n}` wave number (or charge/stack count), `{total}` = 7, `{name}` context name (squadmate name for prompts/radio, wave name for banner, upgrade name for `upgrade.chosen`), `{code}` wave code, `{pct}` integer percent, `{ammo}` / `{mag}` / `{slot}` / `{short}` weapon fields, `{s}` seconds, `{segment}` 1–5, `{max}` max stacks. Arrays (`[]`) are interchangeable variants — pick randomly or cycle.

### 9.1 `TITLE`

| Key | Value / purpose |
|---|---|
| `code`, `ko`, `en` | `WZ-3`, `잔열`, `RESIDUAL HEAT` |
| `tagline` | `벽 너머는, 그들 것이다.` |
| `sub` | `아직, 열은 남아 있다.` |
| `intro[]` / `lore[]` | Alias pair, 3 lines of Korean title lore. |
| `start`, `howto` | Copy aliases for the two title buttons (`방어 시작`, `조작법`); canonical strings also in `STRINGS.title`. |

### 9.2 `WAVES[i]` copy fields

`name` (Korean wave title), `code` (English tag), `brief` (operator/radio one-liner at wave start), `quote` (survivor line, second subtitle line or flavor). Wave-specific radio copy is **not** duplicated in `STRINGS` — use `WAVES[i].brief` and `WAVES[i].quote`.

### 9.3 `STRINGS` — complete path list (178 keys; arrays expand to 225 strings)

**`common.*`** — shared UI: `mute`, `unmute`, `volume`, `close`, `back`, `loading`, `offline`.

**`title.*`** — `tagline`, `sub`, `lore[]` (3), `start`, `startHint`, `howto`, `footer`.

**`howto.*`** — `title`, `subtitle`, `objective`, `objectiveDetail`, `steps[]` (5 entries: `{key, title, text}`), `controls[]` (12 entries: `{keys, action}`), `close`, `start`, `tip`.

**`hud.*`**

| Key | Purpose |
|---|---|
| `waveFormat` | `WAVE {n} / {total}` (e.g., `WAVE 03 / 07`, pad `{n}`) |
| `waveLabel` | `파동` |
| `waveBanner`, `waveBannerSub` | `WAVE {n} / 7 — {name}`, `{code}` (wave-start banner / subtitle format) |
| `waveClear` | `파동 소탕` |
| `remaining`, `remainingShort` | `잔존 감염자`, `잔존` |
| `time`, `timeLong` | `경과` (HUD), `생존 시간` (results) |
| `wall`, `wallFormat`, `wallBreached`, `wallCritical` | `방벽`, `방벽 {pct}%`, `파손`, `위험` |
| `vitals`, `hpShort` | `체력`, `HP` |
| `squad`, `squadShort` | `분대`, `SQUAD` |
| `ammo`, `ammoFormat` | `탄약`, `{ammo} / {mag}` |
| `reload`, `reloading`, `reloadFormat` | `재장전`, `재장전 중…`, `재장전 {pct}%` |
| `weaponSlot` | `[{slot}] {short}` (e.g., `[1] TR-9`) |
| `abilities.{shove,lure,orbital,interact,revive,repair}` | Ability display names. |
| `abilityHints.{shove,lure,orbital,reload,interact}` | `[Space] 밀치기`, `[Q] 미끼`, `[F] 궤도 타격`, `[R] 재장전`, `[E] 상호작용` |
| `cooldown.{ready,cooling,charges,empty}` | `준비 완료`, `{s}초`, `×{n}`, `없음` |
| `squadStates.{active,downed,dead,reviving}` | `활성`, `다운`, `사망`, `복귀 중` (covers 복귀/활성/다운/사망) |
| `prompt.revive` | `[E] {name} 일으키기` |
| `prompt.reviving` | `{name} 복귀 중…` |
| `prompt.repair` | `[E] 방벽 수리` |
| `prompt.repairing` | `방벽 수리 중…` |
| `prompt.hold` | `길게 누르기` |
| `prompt.downedTimer` | `{s}초 후 사망` |
| `alerts.{wallBreach,wallCritical,lowHp,lowAmmo,squadDown,brute,stalker,horde,lastWave}` | Short alert flashes (`방벽 파손`, `방벽 위험`, `체력 위험`, `탄약 부족`, `분대원 다운`, `파쇄자 접근`, `추적자 접근`, `대규모 접근`, `최종 파동`). |
| `drone.{line,alt,link,feed,sector,compass}` | Decorative top-center telemetry (`WZ-3 // THERMAL OPTIC // LIVE`, `ALT 412M`, `LINK 96%`, **`FLIR-3 // 60Hz`**, `SECTOR 07 // NORTH WALL`, compass ticks). |
| `combo`, `comboFormat` | `연속 사살`, `{n} 연속` |
| `lowHp`, `lowAmmo` | `체력 위험`, `탄약 부족` |

**`upgrade.*`** — `header` (`재정비 // WAVE {n} 클리어`; pad `{n}`, e.g., `03`), `title`, `subtitle`, `prompt`, `hint`, `stackLabel`, `stackFormat` (`{n} / {max}`), `maxed`, `chosen` (`{name} 확보`), `tagFallback`.

**`pause.*`** — `code`, `title`, `subtitle`, `resume`, `restart`, `controls`, `toTitle`, `volume`, `mute`, `unmute`, `hint`.

**`result.*`**

| Key | Purpose |
|---|---|
| `victory.{code,title,subtitle}` | `EXTRACTION COMPLETE // WZ-3`, `철수 완료`, `벽은 버텼다. 우리는 살아남았다.` |
| `victory.flavor[]` (3) | Interchangeable victory lines. |
| `defeat.{code,title,subtitle}` | `SIGNAL LOST // THERMAL OPTIC OFFLINE`, `방어선 붕괴`, `열이 꺼졌다.` |
| `defeat.flavor[]` (1) | Defeat line. |
| `defeat.reasons.player_down.{code,title,line}` | `OPERATOR DOWN`, `신호 소실`, reason line (use when `reason === 'player_down'`). |
| `defeat.reasons.squad_lost.{code,title,line}` | `SQUAD LOST`, `분대 전멸`, reason line (use when `reason === 'squad_lost'`). |
| `stats.{time,kills,waves,wall,squad,score,rank,weapon}` | Result stat labels: `생존 시간`, `사살`, `돌파 파동`, `방벽 잔존율`, `생존 분대원`, `점수`, `등급`, `주력 무기`. |
| `wavesFormat`, `squadFormat` | `{n} / 7`, `{n} / 3` |
| `rankLabel` | `RANK` |
| `retry`, `toTitle` | `다시 방어`, `타이틀로` |

**`ranks.{S,A,B,C,F}.{name,en,desc}`** — `S 불굴/UNBROKEN` (desc: `벽에 금은 가도, 셋 다 살아서 돌아왔다.`), `A 견고/HARDENED`, `B 생존/SURVIVOR`, `C 잔존/RESIDUAL`, `F 소실/LOST` (defeat rank), each with a one-line `desc`.

**`radio.*`** — event radio/subtitle lines (arrays = variants; pass to `subtitle` event with a speaker from `radio.speakers`):

| Key | Placeholders | Trigger suggestion |
|---|---|---|
| `speakers.{control,wz3,han,doyun,mir}` | — | Speaker labels: `관제`, `WZ-3`, `K-01 하나`, `K-02 도윤`, `K-03 미르`. Wave `brief` → `control`/`wz3`; `quote` → a squad speaker. |
| `waveClear[]`, `waveClearLast[]` | — | Wave cleared; final wave cleared (pre-victory). |
| `lull[]` | — | Lull before next wave starts. |
| `wallBreach[]` | `{segment}` | `wall_break` event. |
| `wallCritical[]` | — | `wallIntegrity < 0.35`. |
| `squadDown[]` | `{name}`, `{s}` | `squad_down` event. |
| `squadRevived[]` | `{name}` | `squad_revived` event. |
| `squadDead[]` | `{name}` | `squad_dead` event. |
| `lowHp[]` | — | Player hp ≤ 30 (throttled). |
| `lowAmmo[]` | — | Current mag ≤ 20% and not reloading (throttled). |
| `flare[]` | — | `flare` event. |
| `orbital[]`, `orbitalBoom[]` | — | `strike_warn`, `strike_boom`. |
| `brute[]` | — | First brute on screen this wave (or each brute spawn). |
| `stalker[]` | — | First stalker on screen this wave. |
| `elite[]` | — | First elite on screen this wave. |
| `horde[]` | — | Wave 7 start / large surge. |
| `lastWave[]` | — | Wave 7 intro. |
| `extraction[]` | — | Optional victory beat / extraction. |

**`tips[]`** — **10** rotating one-line tips (how-to, pause, defeat screens): wall segments; slow crawlers/worms; 22 s revive window; shotgun range; lure + strike combo; brute smashes wall; **brute ignores gunfire, only shove/orbital stops it**; no HP regen; stalker targeting; **only `supply` refills magazines on upgrade picks**.

---

## 10. Open Tuning Risks & Levers

| # | Risk / unknown | Current assumption | Lever if it's off |
|---|---|---|---|
| 1 | **Run length / rank after Round 2c.** Round 2: accurate 5/5 (S3 A2) 307 s, good (S2 A3) 319 s, average (A3 S1 B1) 341 s, casual 1/5, late 1/5, idle 0/5. Round 2b probe (fireRate 8.0, 370 bodies): accurate 5/5 298.5 s (S4 A1), W7 max alive 24.4, W3 0/5 hits. **Round 2c package (boss profiler, current `game.js`):** accurate 5/5 **A5, 326 s** (W3 wall hits 5/5, W6–W7 breaks 5/5, W7 max alive ≈ 48); good 5/5 A5; average 5/5 A4 B1; casual 0/5; late 0/5; idle 0/5 (wave 2). | 326 s profiler is 4 s under the 330 s floor; the 20 Hz profiler quantizes `fireRate` 7.5 and 8.0 the same, so real 60 fps play runs slightly longer. A5 across accurate is the wall gate (S needs wall ≥ 0.90 + no squad deaths); the profiler never cancels brute smashes with shove/orbital, so S stays earnable in real play. | If real-browser run length is still < 330 s, nudge `carbine.fireRate` to 7.0 or add 1–2 heavy bodies to W7; if > 430 s, revert to 8.0. If a human-style run still cannot reach S, review the wall gate with boss sign-off (do not remove it). |
| 2 | **W5 has 2 brutes** (allowed 1–2; total 9). Wall arrivals ≈ 17.5 s and 32.1 s (speed 35); the second overlaps the final pockets. | Intended mid-game escalation; Round 2 accurate 5/5 and good 5/5 show W5 is survivable; unchanged in 2c. | Drop W5 to 1 brute (replace with 2–4 lighter bodies, total stays 62–64) if `good`/`average` collapse in W5. |
| 3 | **W3 brute reaches the wall — closed in Round 2c.** Round 2b (800 HP, speed 35, north + escort, regular band) still died 60–128 px short (0/5 W3 wall hits) because `north` is full-width and the accurate bot focused it. **Round 2c:** Gameplay spawns the W3 brute ahead of the band at **y ≈ 470–478, x ≈ 960–1000** (central north lane) with the walker/runner escort; config keeps `lane:'north'` + escort. | Boss profiler: **W3 wall hits 5/5**, W6–W7 breaks 5/5. Wall 220/segment: 64 dmg / 1.4 s → 4 hits breach (≈4.2 s after first hit); `fortify` (286) → 5 hits; S gate (≤ 110 dmg) allows 1 hit (or 2 with fortify). | If W3 brute ever breaches too easily on slower profiles, Gameplay can move the spawn-ahead back to y ≈ 455–465 or shorten the escort; Design can drop brute hp to 750 with boss sign-off. |
| 4 | **Hyper-armor must be implemented on both sides** (Gameplay sets `heavyStagger` only for shove/orbital; Creature ignores light stagger during `smash`/`smashWinding` unless `heavyStagger`). Without it, squad fire cancels smash windup and brutes never break segments (Round 1 bug). | Brutes land hits ~1.4 s apart under full squad fire; shove/orbital cancels and resets the cycle. This is also the skilled-play route to S (cancel smashes to keep wall ≥ 90%). | QA smash-armor probe: brute planted at wall with periodic small stagger must land impacts ~1.4 s apart; heavy stagger cancels. |
| 5 | **Concurrency (W7 target max alive 35–50) — closed in Round 2c.** Round 2b probe: W7 18–28 (avg 24.4), W6 19–27. **Round 2c boss profiler: W7 max alive ≈ 48.** FIFO model @105–110 DPS: W5 23–25, W6 41–43, W7 47–50. | W6/W7 appended pressure groups (+8 / +10 bodies) lifted both into the 35–50 target; max pocket 7 (≤ 8 safe bound). | If perf drops with ~48 alive, spread the W6/W7 appended groups 0.3–0.5 s apart or lower `spawnJitter`; if concurrency falls below 35 in real-browser runs, tighten W7 Act 3 by 1–2 s (last spawn 54.0 → 52.5). |
| 6 | **Wave length / lag (Round 2c).** Model spans at 110 / 105 DPS: W5 58–60 s, W6 76–78 s, W7 98–102 s; total **352–363 s** (at 100 DPS 375 s; at 90 DPS 405 s; at 85 DPS 423 s). W7 carries a ~44–48 s kill backlog after the last spawn (54.0 s); W6 ~30–33 s after 45.2 s. | Boss profiler accurate 326 s (A5); real 60 fps slightly longer; add upgrade reads (~48–72 s) → ≈ 6.5–8 min real. W7 is a ~1.6–1.7-minute flood at 105–110 DPS. | If W7 drags in real play, cut 2–4 units from W7's appended groups (armless/tripod) or move 2 to W6; if total > 430 s, revert `fireRate` to 8.0. |
| 7 | **Spawn band is a new WORLD field** (`spawnY 270`, `spawnJitter 90`). Old `game.js` clamps to `SPAWN_Y0/Y1` 70–140 and would ignore it. | Gameplay uses `y = spawnY + rng * spawnJitter` (270–360), always ≤ `wallY − 110` (430); `debugSpawn(type,count)` without coords uses the same band; menu diorama unchanged. | If renderer framing shows spawns too close/far, adjust `spawnJitter` (70–110) rather than `spawnY`; wave timings assume mean travel ≈ 205 px. |
| 8 | **Elite multipliers (Gameplay constants).** `ELITE_HP_MULT 1.6`, `ELITE_SCALE_MULT 1.15`, `ELITE_DAMAGE_MULT 1.25`; 30 elites total (26 T2 + 4 T3). | HP table includes ×1.6 for elites. Elites sit on heavy units in W7 (tripod ×2, armless ×2, stalker ×2, hopper ×3). | If elites feel spongy, lower `ELITE_HP_MULT` to 1.45 or reduce W6/W7 armless elite groups (4 → 2 in W6). |
| 9 | **Stalker pressure.** **19 stalkers total** (W4 2, W5 3, W6 6, W7 8 — Round 2c appended +2 in W6 at 31.2 s and +2 in W7 at 39.6 s); speed 86, dmg 17 (elite 21.25), prefer player/downed. W7 last spawn = **elite stalker at 54.0 s**; earlier elite stalker at 40.2 s; elite-armless pocket at 49.0 s. | W7 hunter packs + the 54.0 s elite stalker are the main player-death risk and the final "finish him" beat. Boss profiler: accurate 5/5 (A5), good 5/5 (A5), average 5/5 (A4 B1) — no accurate defeats. | If accurate bot dies too often in W7 (player_down > ~1/5 seeds), convert 1–2 W7 stalkers to tripods or drop the appended 39.6 s stalker pair; keep `prefer:'player'` and dmg 17 unless QA shows one-shot-like spikes. |
| 10 | **Upgrade stacking & refill semantics (Round 2c).** `maxStacks`: **3 only for `shotgun`**; 2 for the other eleven (`carbine` 3 → 2; effect ×1.16 dmg / mag +4 / reload ×0.92 per stack). `supply` is the only refill; non-supply picks leave ammo unchanged. | Carbine 2 stacks → ×1.346 dmg, mag 38, reload ≈1.23 s; orbital 2 stacks → 25.6 s cd, 198.4 px; plating 2 stacks → 140 HP; `stalker_breaker` ×1.25 per stack (test it). | If late waves still trivialize for a lucky upgrade run, trim `shotgun` to 2 stacks or `stalker_breaker` to 1; if carbine feels weak after the cap, restore ×1.20 per stack (desc + GDD sync). |
| 11 | **Rank gate tuning (Round 2c).** S = index ≥ 90 + wall ≥ 0.90 + no squad deaths; A ≥ 72, B ≥ 55, C otherwise; speed full ≤ 320 s, zero ≥ 480 s. **Unchanged in 2c.** | **Boss profiler (2c):** accurate 5/5 **A5** (326 s; W3 wall hits 5/5, W6–W7 breaks 5/5 → wall < 90% or a squad death blocks S), good 5/5 A5, average 5/5 A4 B1. **S remains earnable in real play** by using shove/orbital to cancel brute smash windups (the profiler never does), keeping wall ≥ 90% and all 3 squadmates alive. | Gate unchanged by request. If human-style QA shows S unreachable, review the wall gate (0.85) with boss sign-off — do not remove it (QA-R1-01 item 5). |
| 12 | **Repair vs. brute.** `repairRate 32/s` < one brute's 45.7 DPS (64/1.4). | Intentional: base repair cannot out-heal a brute; kill it, shove it (heavy cancel), or take `repair` (76.9/s at 2 stacks). | If repairs feel hopeless, raise base `repairRate` to 36 or reduce `brute.wallDamage` to 60 (still in 55–70). |
| 13 | **Lane semantics & W3 spawn-ahead.** `edge` maps to west/east 50/50; `north`/`scatter` are full width `[60,1860]` in Gameplay's `LANE_RANGES`. | W3–W7 use all 5 lanes; W1–W2 use 4 lanes. The W3 brute's central placement (x ≈ 960–1000, y ≈ 470–478) comes from Gameplay's spawn-ahead special case, not from the `north` lane name; other `north` groups still spawn uniformly across the wall. | If `north` should read as a true center lane for other groups, Gameplay can bias its x-range; WAVES never depend on exact x. |

---

*End of GDD (Round 2c). Changes to numbers or copy go in `src/game/config.js` first, then this document and its §9 key map are updated in the same change.*
