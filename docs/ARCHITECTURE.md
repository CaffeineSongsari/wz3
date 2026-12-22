# WZ-3: RESIDUAL HEAT — Technical Contract

This contract is authoritative. If something is ambiguous, choose the simplest option that keeps these shapes, note the decision in your report, and do not silently rename fields another team imports.

## 1. Runtime topology

```
index.html (DOM skeleton, HUD layers, screens)
  └─ styles/main.css (+ optional css files) — UI Lead
  └─ <script type="module" src="./src/main.js"> — Integrator/Gameplay Lead
        ├─ core/input.js      Input
        ├─ game/game.js       Game (single instance, mutable state + events)
        │     ├─ game/config.js     design data
        │     ├─ game/infected.js   Infected creation + AI update
        │     └─ game/rig.js        procedural silhouettes (called by renderer)
        ├─ render/renderer.js Renderer (+ background.js, fx.js)
        ├─ audio/audio.js     AudioEngine
        └─ ui/ui.js           UI (DOM HUD/screens, calls game/audio methods)
```

- Zero npm runtime dependencies, zero external URLs. Paths relative (`./assets/...`) so Pages subpath `/wz3/` works.
- ES modules only, no bundler required. `type="module"` defers execution; DOM is ready when scripts run.
- JS: modern evergreen browsers. No TypeScript. JSDoc welcome.
- `window.__WZ3 = { game, renderer, input, audio, ui }` exposed in `main.js` for QA/debug.
- Main loop: `requestAnimationFrame`; clamp `dt` to ≤ `0.05` s. Frame order: poll input → handle pause → `game.update(dt, frame)` → `renderer.render(game, dt, nowSec)` → `audio.update(game, dt)` → `ui.update(game, nowMs)`. Even in menu/pause/upgrade, `renderer.render` and `ui.update` run every frame. `game.update` handles all phases.
- `visibilitychange` (hidden while playing) → `game.pause()`.
- First user gesture calls `audio.init()`.

## 2. Coordinate system & world

- World units = pixels at 1280×720 reference. Origin top-left; x right, y down.
- `WORLD`: `w=1920`, `h=1160`; wall centerline `wallY=540`; wall spans x `170..1750` in 5 segments; north (infected) side y < 523; south (survivor yard) y > 557.
- Player bounds: x `[210, 1710]`, y `[600, 1090]`. Player never crosses the wall. Survivors spawn south.
- Renderer camera: logical view 1280×720 scaled to fit viewport; camera center `(x,y)` in world coords, clamps to world. `screenToWorld(clientX, clientY)` converts browser client coords to world coords (used by Input for aim).
- All simulation uses seconds. World coordinates and velocities in px, px/s.

## 3. Core utilities (boss-provided, stable)

`src/core/math.js`:
`TAU, clamp, lerp, invLerp, damp, smoothstep, dist, dist2, len, norm, angleOf, angleDiff, angleLerp, approachAngle, segCircle, circleHit, formatTime, pad2`
`segCircle(x0,y0,x1,y1,cx,cy,r)` → `{t,x,y,dist}` (closest approach, t clamped 0..1) — test `dist <= r` for hits. `angleDiff(a,b)` = shortest signed `a-b` in `[-PI,PI]`. `approachAngle(cur,target,maxStep)`.

`src/core/events.js`: `export class EventBus { on(type, fn) -> unsubscribe; off(type, fn); emit(type, payload); clear(); }`. Listener errors are caught and logged.

`src/core/rng.js`: `hashSeed(str)`, `mulberry32(seed)`, `range(rng,a,b)`, `int(rng,a,b)`, `pick(rng,arr)`, `shuffle(rng,arr)`, `chance(rng,p)`, `weighted(rng,items,weightFn)`.

## 4. Design data — `src/game/config.js` (Design Lead)

Named exports (exact names required):

```js
export const TITLE = { code:'WZ-3', ko:'잔열', en:'RESIDUAL HEAT', tagline:'...', intro:[...] };
export const WORLD = { w:1920, h:1160, wallY:540, wallX0:170, wallX1:1750, wallH:36, segmentCount:5,
  playerMinX:210, playerMaxX:1710, playerMinY:600, playerMaxY:1090, spawnY:90 };

export const PLAYER = { maxHp:100, speed:215, sprintMult:1.45, radius:15, invulnTime:0.35,
  shoveCooldown:1.15, shoveRange:82, shoveArc:1.35, shoveDamage:18, shoveKnock:360,
  repairRate:32, repairRange:95, reviveTime:2.2, reviveHp:0.45,
  lureCooldownMax:14, lureCooldownStart:0, lureCharges:1, lureRange:430, lureDuration:6, lureRadius:340,
  strikeCooldownMax:34, strikeCooldownStart:0, strikeRadius:155, strikeDelay:1.25, strikeDamage:240,
  startWeapon:0 };

export const WEAPONS = {
  carbine: { id:'carbine', slot:1, name:'TR-9 카빈', short:'TR-9', class:'ASSAULT RIFLE',
    mag:30, damage:24, fireRate:9, reload:1.45, spread:0.035, pellets:1, knockback:90, range:950,
    falloffStart:650, falloffMin:0.65, heavy:false, desc:'...' },
  shotgun: { id:'shotgun', slot:2, name:'BR-12 브리처', short:'BR-12', class:'BREACHER',
    mag:6, damage:13, fireRate:1.5, reload:1.95, spread:0.22, pellets:7, knockback:150, range:430,
    falloffStart:300, falloffMin:0.4, heavy:true, desc:'...' }
};

export const SQUAD = [ // exactly 3 entries; order = HUD order
  { id:'han', callsign:'K-01', name:'하나', role:'소총수', x:640, y:632, maxHp:100, weapon:'carbine' /* etc */ },
  { id:'doyun', callsign:'K-02', name:'도윤', role:'브리처', x:980, y:640, maxHp:110, weapon:'shotgun' },
  { id:'mir', callsign:'K-03', name:'미르', role:'지정사수', x:1320, y:632, maxHp:90, weapon:'rifle' }
];

export const ARCHETYPES = { /* id -> spec, see §5 */ };
export const WAVES = [ /* 7 entries, see §5 */ ];
export const UPGRADES = [ /* >=10 entries, see §5 */ ];
export const STRINGS = { /* Korean copy: menu, howto, radio, defeat/victory lines, tips, ranks */ };
```

### 5a. ARCHETYPES spec

Every key of `ARCHETYPES` is spawnable. Required keys (Design may add fields; Creature/Gameplay must honor these):
`walker, runner, crawler, one_arm_crawler, worm, hopper, armless, one_arm, tripod, stalker, brute` (11 minimum).

```js
walker: {
  id:'walker', name:'보행자', en:'SHAMBLER', tier:1, weight:1,
  hp:55, speed:38, damage:8, attackRate:1.15, attackRange:28, radius:14, scale:1.0,
  climbTime:2.6, wallDamage:0, wallAttackRate:0,
  body: { leftArm:1, rightArm:1, leftLeg:1, rightLeg:1, torso:1, bulk:1, head:1, jaw:1, claw:1, spine:0.12 },
  tint:'white' // 'white' | 'elite' | 'brute'
}
```
- `body`: limb values `0` = missing (draw ragged stump), `>0` = length multiplier (`1` normal). `bulk` scales torso/limb thickness; `torso` scales torso length; `jaw`, `claw`, `head` scale those features. Creature Lead may apply seeded ±10–15% asymmetry on top.
- `wallDamage > 0` means the creature **smashes the wall** at the nearest segment (does not climb); `wallAttackRate` seconds per hit. `climbTime` seconds to climb at wall (Game applies; shorter for agile types, longer for broken bodies). `staggerResist` optional 0..1 (brute 0.85).
- `speed` can be a number (px/s) or `{min,max}` for bursty movement (Game/Creature use `base = range`, with behavior in infected AI using `inf.burst` seed).
- Additional fields helpful for AI: `ai:'direct'|'stalker'|'brute'`, `prefer:'player'|'downed'|'nearest'`, `knockbackMult`.
- `tier` 1..3 controls spawn weighting/HUD elite marker.
- Brute must feel huge & slow: hp ~420, speed ~24, radius ~27, scale ~1.7, body.bulk ~1.7, wallDamage ~55–70, wallAttackRate ~1.4, climb not allowed.
- Wave 1–2: mostly walkers/runners/crawlers/one-arm variants; later waves introduce hoppers, armless, worms, stalkers, tripod, brutes.

### 5b. WAVES spec (7 entries)

```js
{ id:1, name:'첫 접촉', code:'CONTACT', brief:'라디오/브리핑 한 줄', quote:'…',
  introDelay:1.8,           // seconds from wave start until first spawn
  spawns:[ { t:0, type:'walker', count:3, lane:'north'|'west'|'east'|'scatter'|'edge', gap:0.6, elite:false } ],
  clearBonus: 40 }          // score bonus
```
- `t` = offset seconds from wave start; `gap` = seconds between individuals of a group; `lane` determines spawn region north of wall (west: x 60–420, east: x 1500–1860, north/edge: entire width, scatter: random). Multiple groups may overlap. Game computes total infected for `enemiesRemaining`.
- Last spawn of wave 7 should end around 45–65s; total run 6–9 min including clashes/upgrades. Waves grow from ~15 to ~60+ infected. Make final wave a memorable flood.
- Each wave must include at least one group of crawlers/limpers/armless/worm so the signature silhouettes appear early.
- Wave clear = all scheduled spawns emitted AND zero living infected. Then `wave_clear` → upgrade offer (except after wave 7 → victory).

### 5c. UPGRADES spec (>=10 entries; fixed ids below must exist)

```js
{ id:'fortify', name:'방벽 보강', tag:'방벽', icon:'▦', desc:'모든 방벽 구획 최대 내구도 +30%, 30% 수리', flavor:'...', maxStacks:2 }
```
Fixed IDs and their Game effects (Gameplay Lead implements in `game.js`; Design writes names/desc/flavor/icons and may add more IDs with documented effects):
- `fortify`: each wall segment maxHp ×1.3, heal 30% max; recompute integrity.
- `carbine`: carbine damage ×1.22, mag +6, reload ×0.9.
- `shotgun`: shotgun pellets +2, knockback ×1.3.
- `medical`: heal all active squad +40 and player +40; revive time ×0.8.
- `lure`: lure cooldown ×0.7, lure duration +1.5s, lure radius +15%.
- `orbital`: strike cooldown ×0.72, strike radius +20%.
- `plating`: player maxHp +25 and heal 25.
- `repair`: wall repair rate ×1.55.
- `shove`: shove cooldown ×0.75, shove arc +25%, shove knockback ×1.25.
- `supply`: both weapons reload ×0.82, immediately refill ammo; carbine reserve none (ammo is always refillable).
- `medic_squad`: squad maxHp +25, heal all +25, squad fire rate ×1.12.
- `stalker_breaker` (optional extra): damage vs stalkers/brutes +25%.
Offer 3 random distinct upgrades on each wave clear (avoid ones at maxStacks; if no repeats remain, allow). `game.upgradeChoices` holds the offered objects.

### 5d. Copy (Design Lead)

`STRINGS` should include Korean title lore, how-to steps, radio lines per wave (downed/revive/wall breach/low ammo optional), defeat/victory flavor, rank descriptions, tips. Keep copy sharp, terse, bleak; no purple prose. UI/Gameplay will use `TITLE`, `WAVES[i].brief/quote`, `STRINGS` keys as documented in `docs/GDD.md`; if a key is missing UI falls back gracefully. Design Lead must publish key list in `docs/GDD.md`.

## 6. Input — `src/core/input.js` (Gameplay Lead)

```js
export class Input {
  constructor(canvas);
  poll(camera) -> {
    moveX, moveY,            // -1..1 normalized
    mouseX, mouseY,          // CSS px relative to canvas
    aimX, aimY,              // world coords via camera.screenToWorld(clientX, clientY)
    firing,                  // LMB held (false when clicking UI buttons/overlays)
    sprint, interact,        // Shift / E held
    shove, reload, lure, strike, // edge-triggered: true only on the frame of press
    weaponSlot,              // 1 | 2 | null on press
    pausePressed             // Esc or P pressed this frame
  }
  reset();                   // clear held/edge state (on pause/blur/start)
  setEnabled(bool);          // optional: when false poll returns neutral frame
}
```
- Bind `keydown`/`keyup`/`mousemove`/`mousedown`/`mouseup`/`contextmenu`/`blur`. `preventDefault` for handled keys (Space, arrows, etc.) only while game is active/playing; ignore key events when target is input/textarea/select or when a screen is open? UI screens are buttons; for menu navigation let keys pass safely. When clicking buttons/links, firing must not become true and mouseup anywhere clears it. Right click disabled on canvas. On window blur clear keys/mouse.
- Edge flags reset on each `poll`. `pausePressed` edge true once.
- `camera.screenToWorld(clientX, clientY)` supplied by Renderer. Aim should keep last valid world position if mouse not yet moved (use viewport center/top).

## 7. Events — `game.events.emit(type, payload)`

Gameplay emits; Renderer (FX/camera), Audio, and UI subscribe. Subscribers must tolerate missing optional fields.

| Event | Payload |
|---|---|
| `run_start` | `{}` |
| `wave_start` | `{ wave, index }` |
| `wave_clear` | `{ wave, index, bonus }` |
| `upgrade_offer` | `{ choices }` (upgrade config objects) |
| `upgrade_chosen` | `{ upgrade }` |
| `shot` | `{ from:'player'|'squad', x, y, angle, weapon:'carbine'|'shotgun'|'rifle', rays:[{x0,y0,x1,y1}], pellets }` |
| `dryfire` | `{ from }` |
| `reload_start` / `reload_end` | `{ from, weapon }` |
| `weapon_switch` | `{ weapon }` |
| `hit` | `{ x, y, infectedId, type, damage, killed, heavy }` (`heavy` = brute/shotgun hit for bigger FX) |
| `kill` | `{ x, y, id, type, tier, angle, killedBy:'player'|'squad'|'strike' }` |
| `infected_attack` | `{ x, y, type }` |
| `player_hurt` | `{ hp, x, y }` |
| `shove` | `{ x, y, angle }` |
| `climb_start` | `{ x, y, type }` |
| `wall_hit` | `{ x, y, segment, heavy }` |
| `wall_break` | `{ segment, x, y }` |
| `wall_repaired` | `{ segment }` |
| `squad_down` | `{ id, name, x, y }` |
| `squad_revived` | `{ id, name, x, y }` |
| `squad_dead` | `{ id, name, x, y }` |
| `flare` | `{ x, y }` |
| `strike_warn` | `{ x, y, radius, delay }` |
| `strike_boom` | `{ x, y, radius }` |
| `subtitle` | `{ text, speaker, tone:'radio'|'alert'|'system', duration }` |
| `pause` / `resume` | `{}` |
| `victory` | `{ stats }` |
| `defeat` | `{ reason, stats }` |

## 8. Game — `src/game/game.js` (Gameplay Lead)

```js
export class Game {
  constructor()            // creates this.events = new EventBus(); builds MENU diorama (phase='menu')
  startRun()               // reset everything, phase='playing', start wave 1 after TITLE/brief
  update(dt, input)        // handles phase 'menu' (ambient), 'playing', 'upgrade', 'paused', 'victory', 'defeat'
  chooseUpgrade(id)        // valid in phase 'upgrade'
  pause() / resume()       // only from 'playing' <-> 'paused'
  resetToMenu()            // phase='menu', rebuild diorama
  debugSpawn(type, count=1, x?, y?) // test hook: spawn living infected north of wall, returns spawned array
  debugClearWave()         // test hook: kill all living infected + flush remaining spawns, wave clears on next update
  debugStartWave(index)    // test hook: jump directly to 0-based wave index (new run state if needed), phase='playing'
}
```

Also set `game.aimX, game.aimY` to the current world-space cursor position every update (used by Renderer reticle and orbital strike marker; default to player + facing until mouse moves).

State fields (UI/Renderer/Audio/QA read these):
- `phase`: `'menu'|'playing'|'upgrade'|'paused'|'victory'|'defeat'`
- `time` (run seconds), `waveIndex` (0-based playing wave), `wave` (config wave object or null), `waveTime`, `waveElapsed`, `enemiesRemaining` (pending + alive), `aliveCount`
- `player`, `squad` (3 survivors), `wall` (5 segments), `infected` (array), `corpses` (array, capped), `flare` (`{x,y,radius,timeLeft,maxTime}|null`), `strike` (`{x,y,radius,timer,delay,active}|null`), `particles?` (optional internal)
- `wallIntegrity` (0..1 live weighted by maxHp), `kills`, `score`, `combo`, `upgradeChoices`, `upgradePicks`, `subtitle` (`{text,speaker,tone,until}|null`), `result`
- `menu` diorama: in phase `'menu'`, `infected` should contain ambient silhouettes north of the wall (pressing/climbing near wall) with `demo:true`, and player/squad placeholder survivors visible; no HUD damage progression. Renderer draws whatever is in the arrays. Reuse Infected with demo behavior.
- `player`: `{ x,y,angle,radius,hp,maxHp, weaponIndex, weapons:[...2 cloned WEAPONS + runtime], cooldown, reloadTimer, reloadDuration, reloading, shoveCooldown, shoveCooldownMax, lureCooldown, lureCooldownMax, lureCharges, strikeCooldown, strikeCooldownMax, interact:{type:'revive'|'repair', target, progress, x, y}|null, hurtFlash, invuln, muzzleFlash, sprinting, alive }`
  - Runtime weapon object: `{ ...configWeapon, mag:<capacity>, ammo, damage, pellets, knockback, reload, spread }`. UI reads `player.weapons[player.weaponIndex]`.
- `squad[i]`: `{ id,callsign,name,role,color?, x,y,angle,radius:14,hp,maxHp,state:'active'|'downed'|'dead', downedTimer, downedMax, reviveProgress, cooldown, reloadTimer, reloading, muzzleFlash, weapon:{...}, seed }`
- `wall[i]`: `{ index, x0, x1, y, hp, maxHp, breached, hits, lastHitAt, repairFlash }`
- Infected objects: see §9. Must expose at least `{id,type,x,y,angle,radius,scale,hp,maxHp,state,side:'north'|'south',rig,body,tier,isElite,isBrute,dead?}` for renderer/UI/QA.
- `debugSpawn(type, count=1, x, y)` spawns living infected north of wall for QA and returns array of spawned infected.

### Rules
- **Waves**: start wave with `introDelay` (subtitle + radio quote), process `spawns` by elapsed time and `gap`; lane maps to x range north (`spawnY` + jitter), safe clamp. Wave clears when all groups emitted and infected empty. `wave_clear` emits, then phase `'upgrade'` with 3 choices (unless final wave → victory after a short 1.5–2.5s slow-mo/clear beat? Keep simple: immediate phase `'victory'` after short timed delay handled in playing state, or emit victory once wave cleared. Must be deterministic for QA.) After `chooseUpgrade`, phase `'playing'`, apply effect, brief lull 2s, start next wave. Score: kills + wave clear bonus + survival; final stats include `{ time, kills, wavesCleared, wallIntegrity, squadAlive, score, rank, weapon }`.
- **Defeat**: player hp ≤ 0 (`reason:'player_down'`) → phase `'defeat'`, emit `defeat`; or all 3 squadmates `dead` (`reason:'squad_lost'`). Note: downed squadmates are not dead; all dead triggers defeat. Show brief 1.2s slow fade? Immediate phase change is acceptable, FX can catch up.
- **Player fire**: hitscan. For each pellet, ray from player along spread-adjusted angle up to weapon range; find nearest infected hit (not through breached wall? bullets pass over wall; full hitscan); apply falloff; emit `hit`; knockback/stagger; if hp ≤ 0 kill (`kill`). Track farthest hit point for tracer end, else range end. Player fire rate `1/fireRate`; auto reload when empty (and on R); weapon switch takes ~0.2s optional (no need); squads unlimited ammo with burst/reload cadence. Muzzle position ≈ player + 18px along angle.
- **Infected hits/targets**: targetable while alive, including climbing/crossing. Hit radius = `inf.radius * inf.scale * 1.1`; collision to infected center. Heavy weapons (`shotgun`, `strike`) push more.
- **Squad AI**: hold near anchors on south side, engage infected in range (~620 carbine, ~400 shotgun, ~900 rifle) prioritizing climbing/crossing/high-threat/close targets; smooth aim with slight error; don't shoot faster than config; reload pauses; if infected within ~60px, back away along wall while firing; when downed state, no firing. Downed: timer e.g. 22s, revive via player hold E for `reviveTime` → active with `reviveHp*maxHp`; when timer hits 0 → `dead` + `squad_dead`. Squad takes damage from infected attacks. Squad is never targeted by player hitscan.
- **Interaction**: hold E:
  - Nearest downed squadmate within 70px → revive progress (cancels if move away/release; `player.interact = {type:'revive', target, progress, x,y}`), complete via event.
  - Else nearest wall segment within `repairRange` from south side & hp < maxHp → repair at `repairRate`; if segment breached, it stays breached until hp ≥ 25% maxHp; emit `wall_repaired` once when crossing threshold/back to full; `player.interact={type:'repair', target:segment, progress: (max-hp)/max or threshold, x,y}`. Repair progress for UI: fraction to next meaningful threshold or raw hpPct; document.
- **Shove**: cone 82px / 1.35 rad in front; damage 18, knockback 360, staggers; cooldown. Emit `shove`.
- **Lure**: Q throws flare at cursor clamped within `lureRange` of player and inside world, `flare={x,y,radius,timeLeft,maxTime}`; cooldown and charges from player. Infected within radius prefer heading to flare until it expires (`inf.targetType='flare'`), including stopping/attacking it if adjacent. Flare can be on either side of wall; infected will path to it (climb if needed). Emit `flare`.
- **Orbital strike**: F sets `strike={x,y,radius,timer:delay,delay,active:true}`; emit `strike_warn`; when timer ≤ 0 apply `strikeDamage` falloff to infected in radius, heavy knockback, huge FX, camera shake, emit `strike_boom`, clear strike. Clamp target inside world; maybe clamp to 900px from player? Keep anywhere in world but UI reticle; cursor world.
- **Collision/separation**: survivors (player+squad) soft-separate from each other and from infected (don't overlap heavily); player cannot pass wall; infected pathing/crossing handled by Infected AI (§9). Infected must not attack through intact wall. Melee attacks: when in range & cooldown ready, windup ~0.35s then damage (emit `infected_attack`); implement via Infected state with Game callback.
- **Wall smashing**: brutes (`wallDamage>0`) reach north wall and attack segment: damage segment on `wallAttackRate` cadence with `wall_hit` every swing and `wall_break` at 0. When breached, mark `breached=true`, emit `wall_break`; segments block non-breached path. If repaired above 25%, set `breached=false`. Normal climbers crossing a non-breached segment still need `climbTime`; if segment breaches while they're near, path straight through.
- **Menu diorama**: on construction and `resetToMenu()`, create ambient background state: player at (960, 720) facing wall, squad at anchors, wall full, ~26 demo infected north of wall in `approach`/`climb` states with `demo:true`, no defeat/victory, no shooting. Update them for ambient motion (creatures can loiter/press/climb slightly without crossing & damaging). Renderer will frame it; UI overlays title. Ensure `run_start` from menu transitions cleanly with fresh arrays.
- **Determinism**: use seeded RNG (`mulberry32`) reset in `startRun()` (fixed seed default, optional constructor param) for consistent tests. Game update must not throw if input is partial; default missing fields to neutral.

## 9. Infected + procedural rigs — `src/game/infected.js`, `src/game/rig.js` (Creature Lead)

### 9a. `infected.js` exports

```js
// rig.js exports consumed by infected.js:
//   initRig(inf) -> void
//   updateRig(inf, dt, mode) -> void   // reads inf.anim, inf.vx/vy, inf.angle; writes inf.rig pose
// Shared anim hint object written by infected.js every update:
//   inf.anim = { mode:'idle'|'walk'|'run'|'crawl'|'hop'|'climb'|'attack'|'stagger'|'smash'|'flare'|'dead',
//                moving:boolean, speed:0..1, attack:0..1 (windup progress), lookAngle:number }
// Infected AI calls updateRig(inf, dt, inf.anim.mode) once per update (after setting inf.anim).
// Rig must also work if inf.rig/anim are missing (lazy init/fallback).

export function createInfected(type, x, y, rng, opts = {}) -> inf
// inf fields: id, type, spec (archetype), x,y, vx,vy, angle, radius, scale, hp,maxHp,
//   state: 'approach'|'climb'|'cross'|'hunt'|'attack'|'stagger'|'smash'|'dead'|'flare',
//   side:'north'|'south', demo:false, body:{resolved limb lengths}, rig:{...}, tier, isElite, isBrute, seed,
//   targetKind, targetId, climbTimer, climbDuration, attackTimer, windup, attackCd, staggerTimer,
//   knockVx, knockVy, burstPhase, dead, deadTimer, killedBy, ...
export function updateInfected(inf, dt, game) // AI + movement + rig pose update; calls game callbacks
export function spawnDemoSwarm(game, count = 26) -> infected[] // optional helper for Game menu diorama
```
Gameplay Lead owns spawn scheduling, arrays, hit application, removal, and wall/survivor state. Creature Lead owns per-infected AI/movement/attack state and rig pose updates.

**Game services `updateInfected` may call** (Gameplay Lead implements these exact methods on Game):
- `game.chooseTarget(inf)` → `{kind:'survivor'|'downed'|'flare', ref}`; respects active flare (`game.flare`) if within its radius, prefer downed for stalkers/some infected, otherwise nearest active survivor (player counts as survivor with `isPlayer:true` and `state:'active'`; player has `.hp`). Returns valid object; never null when any active survivor exists. If all survivors invalid, still returns player.
- `game.getSurvivorState(s)` → not needed; use object fields `.x,.y,.state,.hp`.
- `game.damageSurvivor(survivor, amount, inf)` — applies hp/defeat/downed logic, emits events; safe if already downed/dead.
- `game.damageWall(segment, amount, inf)` — applies wall damage, sets breach, emits wall_hit/wall_break; safe if already breached (may still emit light hits). Returns actual damage.
- `game.onInfectedAttack(inf, target)` — optional hook, or simply call `game.damageSurvivor` directly. Prefer `game.damageSurvivor` when windup completes and in range; emit `infected_attack` from infected or Game.
- `game.wallSegments`? Use `game.wall` (array of 5 segments `{index,x0,x1,y,breached,hp,...}`). `game.wallY` via `WORLD.wallY` imported from config.
- `game.player`, `game.squad`, `game.flare`, `game.time`, `game.rng`, `game.events`.

**Infected behavior requirements**:
- Spawn north (`side='north'`). Navigate toward target (or flare). When target is south and wall intact between, go to nearest wall point (segment x-clamped to target.x), enter `climb` for `climbTime` (emit `climb_start`), then `cross` across wall (move y to wallY+45), set `side='south'`, then `hunt`. If path crosses a breached segment, pass through gap without climb. If target is north (flare) or same side, go direct.
- Smashers (`spec.wallDamage > 0`, e.g. brute): move to wall north side near target.x, state `smash`, every `wallAttackRate` seconds deal `spec.wallDamage` via `game.damageWall(segment, amount, inf)`; when wall segment breached (or they somehow are south), move through gap and attack survivors. They do not climb.
- Once south (or target accessible), close distance; when within `attackRange` start windup ~0.35s, then if still in range call `game.damageSurvivor(target, damage, inf)` and emit `'infected_attack'`; cooldown `1/attackRate`. Stalkers faster/lunging; crawlers slow pull; hopper bursty.
- Flare target: move to flare position; when within ~30px, linger/claw at it (no damage to flare needed, duration handled by Game).
- Stagger: knockback applied via `inf.knockVx/knockVy`; Game hit application sets these & `staggerTimer`; updateInfected integrates knock friction and prevents acting while staggered. Expose `inf.applyKnockback?(vx,vy,stagger)`? Simpler Game writes fields documented in `infected.js` header: `inf.knockVx += ..., inf.knockVy += ..., inf.staggerTimer = max(...)`.
- Separation: avoid heavy stacking with other infected (local neighbor push using spatial hash/grid or sampled neighbors) and don't pass through intact wall; keep within world bounds.
- Demo mode: `inf.demo=true` → no damage/death, loiter/press/climb in place north of wall, max y ≈ wallY-20 before turning back; update rigs; no events that trigger combat audio (Renderer/Audio may check `game.phase==='menu'`). `createInfected(...,{demo:true})`.
- Death: Game removes living infected from `game.infected` and pushes a corpse entry `{x,y,angle,type,rig,seed,body,scale,t,ttl}` into `game.corpses` (cap ~40); rig can supply `drawCorpse(ctx, corpse, alpha)`. Or Game keeps `inf.dead` in array briefly? Contract: Game moves dead infected to `game.corpses`; renderer calls `drawCorpse` from rig.js. Keep corpse object compatible with `drawCorpse`.

### 9b. `rig.js` exports

```js
export function drawSurvivor(ctx, s, opts = {})  // thermal white silhouette; s has x,y,angle,isPlayer,weaponId/weapon,downed state etc. opts: {now, isPlayer, role, weapon, state, flash, heal?}
export function drawInfected(ctx, inf, now)       // white-hot silhouette; computes/uses inf.rig pose
export function drawCorpse(ctx, corpse, now)      // dark/cool fading corpse silhouette; corpse has rig/body/scale/angle/t
```
- All draw functions paint **opaque/near-white thermal strokes/fills** onto the context passed in (world transform already applied by Renderer; no camera transforms inside). Renderer handles glow/bloom/composite. Use `ctx.save()/restore()`.
- Style: thick capsule strokes with round caps/joins; overlapping silhouettes must merge into clean white body masses. Use near-white `#f2f0e6` with slight gray (`#c9c7bd`) for extremities or inner hot core; brutes slightly hotter/white with bulky mass; elites may use hot white with renderer red marker (renderer draws brackets based on `inf.tier/isElite`). No outlines that break silhouette readability.
- **Eeriness**: fingers/claws (3–4 thin tapered strokes on hands reaching forward), gaping jaw wedge, elongated shoulders, bent neck, spine arch, uneven limbs. Missing limbs = short jagged stump with 1–2 twitchy nubs, not just invisible.
- **Procedural locomotion (Rain World spirit)**:
  - Body center + heading; soft spine chain (3–5 nodes) with inertia/curve sway; torso lean toward velocity.
  - Legs/arms via 2-bone IK with foot/hand targets cycling in gait phase; stance vs swing, foot drag for weak leg, hop arcs for one-leg, arms pulling torso for crawlers/worm/armless (body undulates and inches forward), tri-pod uses long arms as crutches, brute heavy slow stomp with wide shoulders and ground-shaking sway.
  - Running: faster cadence, forward lean, arms reaching aggressively; walking: lopsided asymmetric gait; crawlers: alternating arm-over-arm drag with legs/stumps trailing; worm/armless: body flexion waves; climbers: arms reach upward/alternating; attack: lunge + claw swipe toward target angle; stagger: crumple/lean back; death handled by corpse.
  - Seed-based asymmetry, occasional twitch/head flick, pulsing claws. Must be deterministic enough not to jitter wildly; use `inf.rig` state updated in `updateInfected` (or lazy in draw using dt-less phase if needed).
  - Draw order: shadow? no (renderer handles); far limbs slightly dimmer gray, near limbs white; body/head/jaw brightest. Limbs should be attached at shoulder/hip joints from spine nodes.
- **Survivors**: readable human silhouette with weapon shape (carbine/shotgun/long rifle), distinct player (slightly larger pack/antenna or bright chevron handled by Renderer), downed pose (lying, slow twitch), dead omitted or corpse. Active squad pose follows `s.angle`; slight step bounce while moving if velocity known (`s.moving`, `s.walkPhase` optional; Game sets `s.vx, s.vy` if available, Rig can infer from angle only if not). Expose optional functions `updateRig` if Game needs; keep rig state self-contained.
- Performance: drawing up to ~90 infected must stay fast. Avoid per-frame allocations in hot loops, avoid canvas filter/shadowBlur inside rig functions (Renderer handles post FX). Cache gradients where possible.

## 10. Renderer — `src/render/renderer.js`, `background.js`, `fx.js` (Visual Lead)

```js
export class Renderer {
  constructor(canvas, events) // events = game.events EventBus; subscribes FX
  camera // { x,y,zoom, viewW,viewH, cssW,cssH, dpr, screenToWorld(clientX,clientY), worldToScreen(x,y), shake(power) }
  resize()
  render(game, dt, nowSec)  // full pipeline for all phases
  screenToWorld(clientX, clientY)
  worldToScreen(x, y)
}
```
- Owns responsive canvas sizing (DPR capped at 2), framebuffers for thermal glow/bloom, camera follow/shake, postprocessing, world-anchored UI markers (IFF tags, elite brackets, target reticles, wall segment health bars, repair/revive progress rings, interaction prompt text, strike warning ring, extraction/extraction zone?).
- **Budget/perf**: use low-res bloom buffer; avoid huge per-frame allocations; no CSS filters on canvas (CPU/GPU cost unpredictable); use canvas composite `'lighter'`. Handle `prefers-reduced-motion` by reducing shake/glitch amplitude, never remove readability.
- **Look**: overhead FLIR drone. Deep charcoal/blue-black world with procedural texture (asphalt, cracks, scorch marks, debris, crate/sandbag shapes, yard markings, extraction zone, wall body with hot edge). White-hot silhouettes with layered bloom. Red accents restricted to threats/targets/alerts. CRT: subtle scanlines, grain, vignette, slow rolling bar, occasional interference/tear (stronger on wave transitions/wall break/explosion). HUD-like world overlays: brackets, tick marks, numeric telemetry, dotted target trackers like reference. Menu framing should be cinematic: wall across middle, swarm glowing beyond, player/squad visible, title overlay readable.
- Use `game` fields only per contract; tolerate missing optional arrays/fields. Never mutate game simulation state (except camera). Do not draw DOM HUD (UI Lead owns).
- Read `docs/ART_DIRECTION.md` once Visual Lead/UI Lead/Audio Lead align on palette/typography. Visual Lead writes it early (concise) and owns it.
- For rigs: call `drawSurvivor`, `drawInfected`, `drawCorpse` from `rig.js`. Do not reimplement bodies.

## 11. Audio — `src/audio/audio.js` (Audio Lead)

```js
export class AudioEngine {
  constructor()
  async init()                  // idempotent; create/resume AudioContext on user gesture; safe if unavailable
  attach(events)                // subscribe once to game EventBus
  update(game, dt)              // adaptive layers: heartbeat/low-hp, threat intensity, flare hiss, ambience per phase
  setMuted(bool) / isMuted()
  setVolume(v) / getVolume()    // master 0..1 (persist in localStorage key 'wz3.audio')
  suspend() / resume()
}
```
- 100% synthesized Web Audio API: no sample files/network. Gunshots must feel weighty and dangerous (use `webgame-gun-audio-reference` skill guidance: transient crack, low thump, mechanical click, tails; carbine vs shotgun vs squad rifle distinct; spatial falloff by distance from camera/player optional). Creature vocalizations: organic filtered noise / saw growls / clicks; quiet but unsettling. Ambience: wind, generator hum, distant moans, radio static, low drone. UI sounds: hover/click/scan; wave stings; wall-break alarm; flare ignition/hiss; orbital strike charge + boom; heartbeat at low HP; defeat/victory motifs. Master compressor/limiter to avoid clipping. Do not allocate nodes in `update` except sparse scheduling.
- Respect autoplay: no AudioContext until `init()` called from gesture. Mute toggle (`M`) should be wired in main/ui; volume slider in UI calls `audio.setVolume`. Persist settings.
- Audio is important but must never block gameplay or throw if context unavailable. Clean up voices/oscillators on ended.

## 12. UI — `index.html`, `styles/**`, `src/ui/ui.js` (UI Lead)

```js
export class UI {
  constructor({ game, audio })
  update(game, nowMs) // every frame; cheap DOM updates (throttle non-critical text), screen visibility, HUD state
  // listens to game.events for screen entrances/subtitles/toasts if needed
}
```
- DOM structure: canvas + HUD layer + screens (`title/menu`, `howto` modal/panel, `upgrade`, `pause`, `result` victory/defeat). All UI copy uses `src/game/config.js` (`TITLE`, `STRINGS`, `UPGRADES`, `WAVES`) with safe fallbacks. UI buttons call `game.startRun()`, `game.chooseUpgrade(id)`, `game.resume()`, `game.resetToMenu()`, `audio.init()`, mute/volume. `Escape` pause is handled by main/input; UI reflects `game.phase`. Do not call `game.update` from UI.
- **Title**: logo `WZ-3 / 잔열 / RESIDUAL HEAT`, tagline, one-click `방어 시작` (calls audio.init + game.startRun), `조작법`, mute/volume. Background is live canvas diorama; overlay must let silhouettes show (don't fully cover canvas with opaque panel). Visually striking, restrained, not cluttered.
- **HUD (during playing / paused)**: 
  - top-left: wave `WAVE 03 / 07`, wave name, enemies remaining (`잔존 감염자`), time.
  - top-center: drone telemetry strip (`WZ-3 // THERMAL OPTIC // LIVE`, altitude/link, compass ticks) — decorative, unobtrusive.
  - top-right: wall integrity (`방벽 82%`) + 5 segment mini-bars + squad status mini.
  - bottom-left: player vitals (HP bar, number), weapon card (name, class, ammo `24 / 30` large, reload bar), weapon slots `[1] TR-9 [2] BR-12`, abilities `[Q] 미끼` `[F] 궤도 타격` `[Space] 밀치기` with radial/bar cooldown states.
  - bottom-right: squad cards (callsign, name, role, HP/state: 복귀/활성/다운/사망, downed timer) — 3 compact cards.
  - bottom-center: contextual prompt e.g. `[E] 하나 일으키기` / `[E] 방벽 수리` when `game.player.interact`; subtitle/radio line (`game.subtitle`) above bottom HUD with speaker; low-HP red vignette pulse via CSS class; wave-start banner handled by Game subtitle or UI event; keep center of screen clear of HUD.
  - HUD must not intercept clicks (`pointer-events:none`) except interactive buttons (mute). Screens hidden while playing. Do not clutter gameplay; use opacity/blur.
- **Upgrade screen**: 3 cards (icon, tag, name, desc, flavor, stack pips), click or keys 1/2/3 to pick; calls `game.chooseUpgrade(id)`. Short header e.g. `재정비 // WAVE 03 클리어`. Let some canvas show through with dark gradient. Animate in briefly.
- **Pause**: resume, restart, controls list, volume/mute; overlay. **Result**: victory/defeat title with Korean flavor, stats grid (time, kills, waves, wall integrity, squad survived, score, rank), buttons retry / title. Focus management & `aria-hidden`/`inert` for hidden screens. Sound on button clicks via `audio.uiClick?` if audio exposes; optional custom event or call methods only if present.
- **Styling**: custom CSS, no frameworks/fonts CDN. Bundle Latin display/mono fonts locally if possible (assets/fonts with license) or use solid system stacks incl. Korean (`Pretendard`, `Malgun Gothic`, `Apple SD Gothic Neo`, sans-serif). Dark thermal palette, white-hot text, red alerts, subtle glass/grain/scanlines, thin 1px lines, condensed uppercase telemetry, Korean copy readable (min 13–14px for body). Responsive from 1024×640 to 1920×1080; no horizontal scroll; HUD not overlapping at 1280×720. Respect `prefers-reduced-motion`.
- Game must still show canvas/HUD properly if JS fields briefly missing; guard optional chains.

## 13. QA — `tests/**`, `docs/QA_REPORT.md` (QA Lead)

- Unit/logic tests runnable via `npm test` (Node built-in `node --test`, no browser needed for pure modules) + Playwright E2E if browser install succeeds. Package setup by QA (root `package.json` scripts allowed; coordinate with boss if exists). Tests cover: config integrity (11+ archetypes, limb-loss variety, 7 waves, upgrade IDs present), infected creation/limb configs, Game wave flow/upgrade/victory/defeat/revive/repair/flare/strike via simulated inputs, no NaN, full-run smoke via debug/cheat or bot.
- Browser QA: serve statically (`npx http-server` or `tools/serve.mjs`), Chromium 1440×900 and 1280×720; check zero console errors, title → start → move → fire → hit/kill → pause/resume → upgrade by forcing wave clear (use `window.__WZ3`) → victory/defeat → retry → menu; mute persistence; screenshots at key moments (title, gameplay moments, upgrade, results) saved under `docs/screenshots/` (reasonable size; commit only selected final images) and **visually inspected** for silhouette eeriness, layout overlaps, readability, thermal look. Performance check with 60+ infected (rough FPS from rAF or game debug). Edge cases: rapid restart, window resize, tab blur, clicking buttons doesn't fire, zero state bugs.
- QC files bugs in `docs/QA_REPORT.md` with severity, repro, expected/actual, owner team. Sends back to devs via boss. After fixes, re-test. Final report: verdict PASS/FAIL, known issues, evidence.

## 14. Definition of interface stability

- Do not rename files/exports/fields in this contract without telling boss. Extra helpers/fields are fine.
- If a file owned by another team is missing while you develop, code against this contract and use dynamic import only where natural; do not create stub files in others' ownership.
- Report format back to boss (short!): status, files changed, how verified, open risks/blockers, anything the boss must integrate. No file dumps.
