# Creature AI notes — `src/game/infected.js`

Owner: Creature AI Dev. Implements ARCHITECTURE.md §5a / §9a. Pure JS, Node-importable, no DOM.
Exports: `createInfected(type, x, y, rng, opts)`, `updateInfected(inf, dt, game)`, `spawnDemoSwarm(game, count = 26)`.
Imports: `ARCHETYPES`, `WORLD` from `./config.js`; `initRig`, `updateRig` from `./rig.js`; `clamp`, `approachAngle` from `../core/math.js`; `mulberry32`, `hashSeed`, `shuffle` from `../core/rng.js`.

## State machine

| state | meaning | anim modes typically used |
|---|---|---|
| `approach` | walking to wall point / breach entry / target; pressing against the wall while crowded | `walk`, `run`, `crawl`, `hop`, `idle` |
| `climb` | clinging to north wall face; `climbTimer` counts down from `climbDuration` (= `spec.climbTime`) | `climb` |
| `cross` | hauling over the wall top (`crossViaGap=false`) or squeezing through a breached segment (`crossViaGap=true`) | `climb` (over wall) / locomotion mode (gap) |
| `hunt` | closing on an accessible target; holding/swaying at kill distance; pacing at the wall under an unreachable north flare | locomotion modes |
| `attack` | melee wind-up (`windup` counting down from `attackTimer`) | `attack` |
| `stagger` | reeling from `staggerTimer > 0`; no wind-ups, steering or traversal progress | `stagger` |
| `smash` | smasher planted at the wall, cycle timer running / pounding | `smash` during wind-up, `walk`/`idle` between swings |
| `flare` | circling and clawing at a lure (no damage, no events) | `flare` |
| `dead` | pass-through only if Game calls `updateInfected` on `inf.dead`; Game owns removal | `dead` |

`inf.side` is `'north'` until a crossing completes (`y >= wallY + radius + 44`), then flips to `'south'` and never returns.

## Wall traversal

- **Target on same side** → direct hunt/combat/flare; no wall interaction.
- **North creature → south target** → `planWallRoute()` picks the cheapest route each frame:
  - **breached gap** if a breach is on the way / cheaper than climbing (or, for smashers, cheaper than breaking a fresh segment).
    Creatures enter the breach at their own lane (`x + gapBias`, clamped inside the segment), so a crowd fans out across the whole opening.
    Once horizontally inside the gap and near the wall face they switch to `cross` (`crossViaGap=true`), are x-clamped to the gap, and exit south at `wallY + radius + 44`.
  - **climb** (non-smashers) at `clamp(target.x + wallBias, wallX0 + r + 8, wallX1 - r - 8)`. `climb_start` `{x,y,type}` is emitted once when `climb` begins. Crowd pressure can start a climb wherever the creature is wedged against the wall (`pressTimer` ~0.32–0.67 s), so queueing never deadlocks. When `climbTimer` expires → `cross` over the top (`speed` 34–100 px/s) → `side='south'`, `hunt`.
  - **smash** (smashers, `isBrute = spec.wallDamage > 0`). At the wall they enter `smash`; cycle period = `spec.wallAttackRate`; the last `min(0.38, rate*0.42)` s of each cycle is the wind-up telegraph (`anim.mode='smash'`, `anim.attack` 0→1, body coils back ~8 px). At impact `game.damageWall(segmentAtX(inf.x), spec.wallDamage, inf)` is called; Game emits `wall_hit` / `wall_break`. A brute never climbs. When its segment is breached it re-plans via the gap and walks through.
- `wall_hit` / `wall_break` are **never** emitted by infected.js (Game.damageWall does that). Likewise `onInfectedAttack` / `onClimbStart` hooks are intentionally not called (they would double-emit).
- Clamp rules: north-side non-crossing `y <= wallY - radius - 4`; south `y >= wallY + radius + 4`; climbing pinned north of the wall face; demo `y <= wallY - radius - 6`. No infected can cross the wall plane outside `climb`/`cross`; crowd separation never moves anyone across the wall (`crossing` flag only allows a staggered creature that is already past the centreline mid-cross to tumble south).
- Missing/partial `game.wall` falls back to a synthetic 5-segment wall from `WORLD` (no wall damage can land without `game.damageWall`).

## Combat

- `game.chooseTarget(inf)` is called once per live update (after the stagger early-out). The returned `{kind, ref}` is validated: dead/invalid refs are rejected and a local fallback picks the lure (within radius, non-brute), nearest active/downed survivor, etc. `inf.targetKind` / `inf.targetId` / `inf.targetType` mirror the result (`targetId` = `ref.id`, `'player'` or `'flare'`).
- Effective reach = `max(spec.attackRange, contact + 2.5)` where `contact = (inf.radius * inf.scale + ref.radius) * 0.85` — the same body-collision distance Game uses for survivors vs infected. Without this, a brute (radius 27 × scale 1.7) would be held outside its 42 px `attackRange` by Game's collision push and never land a blow.
- Wind-up: 0.35–0.45 s (`brute .45`, `stalker .35`, `crawler .42`, `hopper .38`, `runner .36`, default `.40`; `spec.windup` / `spec.attackWindup` override within 0.25–1.2). The target ref is captured at wind-up start. When `windup` reaches 0: if the captured ref is alive, same side of the wall, and within `reach * 1.35`, `game.damageSurvivor(ref, spec.damage, inf)` is called and `infected_attack` `{x,y,type}` is emitted. Cooldown = `1 / spec.attackRate` from the hit.
- Downed refs are damaged through the same `damageSurvivor` path (Game handles downed timers). No damage is ever dealt across an intact wall or to a flare.
- Stalkers (`ai:'stalker'` / type `'stalker'`): coil just outside reach then lunge at **2.35×** speed for 0.32 s (cooldown 1.15 s); the pounce carries into the wind-up. Runners and stalkers use `run` when moving fast; crawlers/worm/one-arm crawler always `crawl`; hopper uses `hop`.
- Flare target: moves to the lure; within ~29–39 px enters `flare`, creeps around it on a breathing ring (`flareDir`, `flareOrbitR`) facing it and clawing (`anim.attack` pulse). No damage/events. When the flare expires, normal target selection resumes next frame.
- South creature + north flare (e.g. lure thrown over the wall): walks to the wall face below it and claws uselessly; never climbs back north, never attacks.

## Stagger / knockback

- Game writes `inf.knockVx/knockVy` (additive) and `inf.staggerTimer`. Knock velocity is integrated separately from steering with exponential drag (`knockDrag`, default 6.2 s⁻¹, zeroed under 1.5 px/s).
- `staggerTimer > 0` → state `stagger`, no steering input, melee/smash wind-ups cancelled, `climbTimer` paused. (Exception: planted smashers under light fire — see hyper-armor below.)
- **Flinch resume (design decision):** Game's squad fire applies a 0.16–0.3 s stagger on *every* bullet hit. If that reset a climb, climbers under fire would lose all progress and could never cross. Instead, a brief stagger during `climb`/`cross` keeps the timer/position; when the stagger ends, if the creature is still on the wall (`y >= wallY - r - 36`, `|x - anchor| <= 56/60`), it resumes without a new `climb_start`. A large knockback (shove 360, strike 720) throws it clear of that window, cancels the traversal, and the next climb emits a fresh `climb_start`. Tune the window in `stepLive` (resume block) if design wants every hit to dislodge climbers.

## Brute smash hyper-armor (Round 2, ROUND2_FIX_PLAN §C)

- **Gameplay contract:** set the one-shot flag `inf.heavyStagger = true` for heavy hits only (shove, orbital strike). Normal gunfire (player carbines/shotguns, squad fire) must NOT set it — and may keep setting `staggerTimer`/`knockVx/knockVy`, the armor tolerates both.
- **Armor rule (`stepLive`):** while `inf.isBrute` (or `spec.wallDamage > 0`) is in `inf.state === 'smash'` (or `smashWinding`), a stagger without `heavyStagger === true` is ignored: state stays `smash`, `smashWinding`, `smashCycle` and the anchor hold; `staggerTimer` simply decays via the normal timer tick and `anim.mode` keeps pulsing `smash`/`walk`/`idle`. Impacts stay on `spec.wallAttackRate`.
- **Planted bracing:** on armored frames `_a.planted` is true → knock velocity is not integrated into position (and is shed with drag ≥ 24 s⁻¹), and planted brutes take only 12 % of crowd separation push. Combined with the wider "engaged" `atWall` box (`yTol = r + 22`, `xTol = max(30, 0.9r)` while winding / coiled / light-staggered) and a `keepCadence` path that lets a still-pressed brute finish its swing while sliding back to the anchor, light hits and tiny jitters cannot reset the cycle. The wind-up coil-back (~8 px) now stays inside `atWall` (previously it only just fit the non-engaged box).
- **Heavy hits:** `inf.heavyStagger === true` is consumed (cleared to `false`) on the next update. If the creature is a smasher, `clearSmash()` wipes wind-up/cycle/impact pulse and `pressTimer`: the pending impact is skipped, knockback applies at full strength, state becomes `stagger` (when `staggerTimer > 0`), and after recovering the brute must re-plant and wait a full `wallAttackRate` before its next impact. A heavy flag with no remaining `staggerTimer` still breaks the wind-up and restarts the cycle. The flag is also consumed outside smash (e.g. a heavy hit while approaching), so it can never leak into a later light hit.
- **Scope:** brutes outside `smash` (approaching, attacking survivors south of the wall) stagger normally on light hits. Non-brutes (including climbers, which use flinch-resume) are completely unaffected by `heavyStagger`/armor.
- **Not covered:** damage. Armor never reduces incoming damage — a smashing brute still loses HP and dies through the normal Game hit path.

## Movement, speed, separation

- Speeds: `spec.speed` number or `{min,max}`. Seeded ±8 % per-creature `speedVar`. Bursty archetypes run a phase cycle (`burstPhase` / `burstPeriod`: hopper 1.5 s ±12 %, others 2.2 s ±12 %): lurch (max) → near-pause (~0.04) → recovery → coil. Limb asymmetry/one-leg walkers add a ±12 % limp surge (`gaitPhase`).
- Steering: acceleration-limited velocity toward a desired velocity (`inf.accel`, brute 120 → stalker 680 px/s²), ease-in on arrival; turning via `approachAngle` and `inf.turnRate` (brute 2.6 → stalker 10 rad/s). Body heading follows movement, target when winding/hunting, or wall when climbing/crossing.
- Separation: spatial hash of 96 px cells keyed by the `game.infected` array (WeakMap), rebuilt at most once per frame regardless of iteration order; 3×3 neighborhood query, masses weighted by radius². Climbing/crossing creatures only receive lateral push (never pushed back off the wall), and approach creatures yield more to them — this keeps breach flow and wall climbs from jamming under a 30+ crowd. Half a cell of slack handles brutes (body radius ≈ 41 px).
- World bounds: x `10 + min(18, r/2)` margin, north y ≥ 10, south y ≤ `h - 10`. `NaN`/infinite inputs are sanitized at the start and end of every update.
- No per-frame object allocation in the hot path (module scratch objects `_a`, `_plan`, `_tgt`; grid buckets reused; `inf.anim` mutated in place).

## Rig handoff

- Every update writes `inf.anim` in place: `{ mode, moving, speed (0..1), attack (0..1), lookAngle }`, then calls `updateRig(inf, dt, inf.anim.mode)`.
- Modes produced: `idle`, `walk`, `run`, `crawl`, `hop`, `climb`, `attack`, `stagger`, `smash`, `flare` (+ `dead` for the `inf.dead` pass-through, per §9a).
- `speed` = steering speed (knock excluded) / `speedRef` (= individual max speed); `moving` is true for locomotion beyond ~3 px/s and for climb/cross/attack/smash/flare states. `attack` is the wind-up progress for melee and smash, and the claw pulse in `flare`; 0 otherwise. `lookAngle` is smoothed toward the target (or wall/movement in demo).
- Extra AI hints for Rig/QA: `inf.locomotion` (`'walk'|'crawl'|'hop'|'run'`), `inf.isCrawler`, `inf.isHopper`, `inf.isStalker`, `inf.isRunner`, `inf.isBrute`, `inf.legCount`, `inf.armCount`, `inf.limpFlag`.

## Demo mode (`inf.demo === true` OR `game.phase === 'menu'`)

- Ambient loop in `stepDemo`: `press` (drift to `_demoAnchorX` on the north wall face at 50 % speed) → `climb` (climb-in-place 2.4–5.2 s, writhing, mode `climb`) → `mill` (short sideways/back drift) → `press` at a new nearby anchor. Only states `approach` / `climb`; forced `side='north'`, `y <= wallY - radius - 6`.
- Never calls `chooseTarget`, `damageSurvivor`, `damageWall`, never emits events. Brutes don't climb; they linger and pulse a cosmetic `smash` anim beat (state stays `approach`, no damage/events).
- `spawnDemoSwarm(game, count = 26)` returns a mixed swarm (every non-brute archetype once before weighted repeats, one brute when `count >= 9`), stratified across the wall width, ~half near the wall; 42 % of near-wall non-brutes start already climbing, others get varied press/mill timers. Uses `game.rng` when present, otherwise `mulberry32(hashSeed('wz3-demo-swarm-v1'))`, so repeated calls without rng are identical. `count` clamped to 0..80. Does not push into `game.infected`.

## Determinism

- `createInfected` consumes only the provided `rng` (or a hash-seeded fallback from type/id/x/y). `updateInfected` never touches `Math.random` or `game.rng`; all jitter comes from `hash01(inf.seed, salt)` and per-creature clocks. Same seed + same calls ⇒ identical state.

## Validation performed (Node, harness kept outside repo)

Harness: fake Game using real `config.js` (chooseTarget, damageSurvivor, damageWall, EventBus, wall/player/squad/flare/rng/phase/time) + a real `Game` integration pass. 13 groups, all passing:

1. `createInfected` contract for all 11 archetypes (required fields, missing limbs stay 0, ±15 % asymmetry cap, deterministic creation, speedVar 0.92–1.08, `initRig` ran, fallbacks).
2. Solo 30 s run per archetype (spawn 960,140 → player 960,650): every non-brute climbs once (duration within spec ±25 %), crosses south, lands hits; brute never climbs, breaks segment 2 after 4 hits (≈5.6 s) and attacks south. Modes verified: `crawl` for crawler/one_arm_crawler/worm, `hop` for hopper, `run` + lunge burst (max 181 px/s vs 76 base) for stalker, `smash` for brute. South times: runner 6.9 s, stalker 7.1 s, hopper 7.8 s, walker 13.1 s, tripod 14.0 s, one_arm 15.9 s, armless 17.6 s, crawler 18.3 s, one_arm_crawler 20.2 s, worm 23.5 s, brute 23.2 s.
3. Stagger/knockback/NaN injection (wind-up cancelled, no hits while staggered, recovers; NaN/Infinity inputs sanitized).
4. Flinch during climb: 0.16 s stagger + small knock keeps `climbTimer` paused and resumes with one `climb_start`; 0.5 s shove-sized knock knocks the climber off and it re-climbs (second `climb_start`) and crosses.
5. Flare north: circles (≈27–31 px from lure), `flare` mode/state, zero damage/events/climb; expires → retargets, climbs, attacks. Flare south: one climb, crosses, circles. Stalker prefers downed squadmate and routes damage to that ref.
6. Edge cases: south-side spawn attacks without climbing; south creature + north flare paces under it without climbing/attacking; a repaired gap mid-approach re-plans to a climb.
7. 80 mixed swarm (76 non-brutes + 4 brutes, wall 220 hp/segment): no NaN, no wall violations, 46/76 non-brutes south at 30 s → 76/76 by 40 s, 4/4 brutes south by 50 s, segment 2 breached at 31.5 s (4 hits), 513 hits landed on god-mode survivors, 0 heavy overlap pairs at t=10 s, ≈0.45 ms per frame for all 80 (fake Game included).
8. 50 creatures stacked at one point separate to RMS radius ≈132 px, 0 pairs < 10 px after 3 s.
9. Demo: `spawnDemoSwarm(g, 26)` → 26 creatures, 11 types, 1 brute; 30 s in menu: all `side='north'`, `y <= wallY - r - 6`, states only `approach`/`climb`, zero combat/wall/damage events, modes include `climb`, `crawl`, `hop`, `walk`, `run`, `smash`, rigs changed pose. Demo works in `phase:'playing'` too; `phase:'menu'` forces ambient for `demo:false` creatures; missing-rng fallback deterministic.
10. Determinism: identical seeds produce bit-identical positions/states/anim after 8 s; different seed differs.
11. Defensive: missing/empty/throwing game, null refs, junk targets, throwing `damageSurvivor`/`damageWall`, `NaN`/negative/huge `dt`, hand-built raw infected object, `updateInfected(null)` — no throws, no NaN.
12. Real `Game` integration: menu diorama (26 demo, 5 s, 0 events, hp untouched) → `startRun()` → `debugSpawn` of all 11 types + fodder flood + 3 brutes → 26 s with survivors kept alive: `climb_start` 32, `infected_attack` 95, `wall_hit` 4, `wall_break` 1 (segment index 3), `player_hurt` 7, 19/46 spawned non-brutes observed south, no demo leak, no NaN.
13. Real `Game` waves 4/6/7 idle-god smoke (100 s each): brute wall damage/breach, 20–38 creatures reaching south per wave, 23–89 melee hits on survivors per wave, 0 wall-clamp violations across all sampled frames; wave 7 reached `victory` with no errors.

Round 2 probe (external script, real config + real `Game`; 11 groups, all passing; re-run of the 13 groups above also green, plus repo `tests/unit/*.test.mjs` 68/68):

- Light gunfire while held in wind-up (stagger 0.024–0.045 s + knock every 0.117 s, 40 hits): impacts at 6.13 / 7.53 / 8.93 / 10.33 s → gaps **1.400 / 1.400 / 1.400 s** (= `wallAttackRate`), max stagger observed while smashing 0.045 s, anchor drift 0.02 px, 4th hit breaches.
- Continuous light fire from approach (107 hits, every 0.083 s): still plants and hits **1.400 / 1.400 / 1.400 s** apart.
- Unscaled jitter on a planted brute (raw knock 120 px/s sideways + 80 px/s north + tiny stagger every 0.067 s): lateral drift 0.00 px, y variation 5.79 px (wind-up coil-back only), gaps 1.400 s ×3.
- Heavy shove mid-wind-up (stagger 0.6, knock `PLAYER.shoveKnock`): state → `stagger`, `heavyStagger` cleared, `smashWinding=false`, `smashCycle=0`, pending impact (due in 0.27 s) skipped, knocked back 8.8 px; after re-plant the first impact lands **1.383 s** later (full fresh cycle).
- Strike-sized heavy hit (stagger 0.95, knock 720): cancels + resets, next impact at t=6.32 s after re-planting.
- Flag semantics: `heavyStagger=true` with no timer still breaks the wind-up and restarts the cycle (fresh impact after 1.400 s); a heavy flag while approaching staggers normally, is consumed, and a later light hit during smash is still treated as light.
- Scope: approaching brute and south-side attacking brute stagger normally on light hits; walker climber still takes the flinch-resume path (state `stagger`, `climbInterrupted=true`), heavy flag consumed.
- Determinism: identical light+heavy hit script → identical hit times/positions/state.
- Real `Game`: brute planted under actual squad fire (current `game.js`, `maxStaggerWhileSmash=0.028 s`) → wall hits at 9.40 / 10.80 / 12.20 / 13.60 s, gaps **1.400 / 1.400 / 1.400 s**, segment breaches.
- Real `Game` heavy path: when Gameplay's marking was not yet present in `game.js`, `_applyHit` was called with the documented flag set manually (plus real `_tryShove()` first); brute staggered, `smashWinding=false`, `smashCycle=0`, pending impact skipped, knocked back 6.5 px. Re-run once Gameplay's `heavyStagger` marking lands.
- Real `Game` lethality: planted smashing brute under live player + squad fire still takes full damage (20 hits, 420 → 0 HP), dies, kill counted, 1 wall impact landed before death.

## Known risks / notes for other teams

- **Heavy-hit flag dependency (Round 2):** brute hyper-armor relies on Gameplay setting `inf.heavyStagger = true` for shove and orbital strike (`_applyHit`/shove path). If that marking is missing, shove/strike will *not* interrupt a planted brute (light-fire armor will ignore their stagger and knock). `infected.js` consumes/clears the flag itself; Gameplay must not clear or reuse it for gunfire.
- **Shove reach observation:** `_tryShove` checks center distance ≤ `PLAYER.shoveRange` to the infected center. A brute planted on the north face sits at `y ≈ wallY − radius − 5`, while the player is clamped to `y ≥ PLAYER.playerMinY` (≈ 600): with current numbers the nearest player center is ~90–95 px away vs `shoveRange` 82, so a real shove may not reach a wall-planted brute at all (orbital strike does). That is a Gameplay/config geometry decision, not an infected.js bug — flagged to Gameplay Lead.
- **Squad stagger vs climbing** is handled by flinch-resume (see above). If Gameplay/Design changes per-hit stagger numbers drastically (e.g. every bullet ≥ 0.5 s) climbers would be pinned again; tune resume window or stagger values together.
- **Brutes ignore lures only if `game.chooseTarget` does.** Real Game does; if a custom/fake chooseTarget returns a flare for a brute, it will smash the wall near the flare and then circle the flare after crossing.
- **`infected_attack` and `climb_start` are emitted by infected.js**, so Game should not also call `onInfectedAttack` / `onClimbStart` from inside `damageSurvivor` / `updateInfected` (would double-fire).
- `inf.anim` identity is stable (mutated in place); renderer/rig should read fields rather than replacing the object. `inf.targetType` is kept as an alias of `inf.targetKind` for §8 wording.
- Corpse building is Game's job using `inf.rig`, `inf.body`, `inf.angle`, `inf.scale`, `inf.seed` (all present; `inf.rig` is updated through the last living frame).
