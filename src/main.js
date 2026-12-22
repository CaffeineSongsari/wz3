// WZ-3 : 잔열 (RESIDUAL HEAT) — application boot + main loop (integrator-owned).
//
// Runtime topology (docs/ARCHITECTURE.md §1):
//   index.html → src/main.js
//     ├─ core/input.js      Input
//     ├─ game/game.js       Game   (single instance; owns game.events EventBus)
//     ├─ render/renderer.js Renderer(canvas, game.events)   — subscribes in its constructor
//     ├─ audio/audio.js     AudioEngine — attach(game.events) once from here
//     └─ ui/ui.js           UI({ game, audio })             — subscribes in its constructor
//
// Frame order: poll input → pause/mute handling → game.update(dt, frame) →
//              renderer.render(game, dt, nowSec) → audio.update(game, dt) → ui.update(game, nowMs)

import { clamp } from './core/math.js';
import { Input } from './core/input.js';
import { Game } from './game/game.js';
import { Renderer } from './render/renderer.js';
import { AudioEngine } from './audio/audio.js';
import { UI } from './ui/ui.js';

const MAX_DT = 0.05; // seconds — clamp for tab switches / long frames

function showBootError(err) {
  console.error('[WZ3] Boot failed:', err);
  try {
    const box = document.createElement('pre');
    box.id = 'wz3-boot-error';
    box.setAttribute('role', 'alert');
    box.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;margin:0;padding:32px;' +
      'background:#050708;color:#ff5a48;font:13px/1.55 ui-monospace,Consolas,monospace;' +
      'white-space:pre-wrap;overflow:auto;';
    const detail = err && err.stack ? err.stack : String(err);
    const hint =
      location.protocol === 'file:'
        ? '\n\nES modules must be served over HTTP (npm run serve), not opened via file://.'
        : '';
    box.textContent = 'WZ-3 부팅 오류 // BOOT ERROR\n\n' + detail + hint;
    if (document.body) document.body.appendChild(box);
  } catch {
    /* nothing more we can do */
  }
}

function boot() {
  const canvas = document.getElementById('game-canvas');
  if (!canvas) throw new Error('[WZ3] Required element #game-canvas was not found in the DOM.');

  // 1. Game (creates game.events; phase starts as 'menu').
  const game = new Game();

  // 2. Renderer — constructor(canvas, events) already subscribes to the bus; do not attach twice.
  const renderer = new Renderer(canvas, game.events);
  if (typeof renderer.resize === 'function') renderer.resize();

  // 3. Audio — persistent bus subscription, exactly once.
  const audio = new AudioEngine();
  if (typeof audio.attach === 'function') audio.attach(game.events);

  // 4. Input (keyboard + mouse, bound to the canvas).
  const input = new Input(canvas);

  // 5. UI — reads game/audio every frame and subscribes to game.events itself.
  const ui = new UI({ game, audio });

  // Clicking a HUD control with the mouse (e.g. the mute button) must not leave it focused while
  // playing, or the next Space would re-activate that control instead of shoving. Pointer clicks
  // inside the HUD blur the control after its click handlers have run; M still toggles mute.
  const hudLayer = document.getElementById('hud');
  if (hudLayer && typeof hudLayer.addEventListener === 'function') {
    hudLayer.addEventListener('click', (e) => {
      const t = e.target;
      const ctl = t && typeof t.closest === 'function' ? t.closest('button, [role="button"], a') : null;
      if (ctl && typeof ctl.blur === 'function') {
        try {
          ctl.blur();
        } catch {
          /* ignore */
        }
      }
    });
  }

  // QA / debug handle.
  window.__WZ3 = { game, renderer, input, audio, ui };
  window.__WZ3.ready = true;

  // -------------------------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------------------------

  function blurActiveElement() {
    const ae = document.activeElement;
    if (ae && ae !== document.body && typeof ae.blur === 'function') {
      try {
        ae.blur();
      } catch {
        /* ignore */
      }
    }
  }

  function toggleMute() {
    if (typeof audio.setMuted !== 'function') return;
    let next = true;
    if (typeof audio.isMuted === 'function') next = !audio.isMuted();
    else if (typeof audio.muted === 'boolean') next = !audio.muted;
    audio.setMuted(next);
  }

  let lastPhase = game.phase;

  // Called around game.update so any phase transition (UI click, pause/resume, wave clear,
  // defeat, restart, ...) clears held keys/firing/buffered edges.
  function syncPhase() {
    if (game.phase === lastPhase) return;
    lastPhase = game.phase;
    input.reset();
    // A button clicked to enter gameplay must not keep focus, or Space would activate it again
    // instead of shoving (UI screens normally hide/inert themselves; this is belt-and-braces).
    if (game.phase === 'playing') blurActiveElement();
  }

  // -------------------------------------------------------------------------------------------
  // First-gesture audio unlock (autoplay policy). audio.init() is idempotent and safe to fail.
  // -------------------------------------------------------------------------------------------
  let audioUnlocked = false;
  function unlockAudio() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    window.removeEventListener('pointerdown', unlockAudio, true);
    window.removeEventListener('mousedown', unlockAudio, true);
    window.removeEventListener('keydown', unlockAudio, true);
    if (typeof audio.init !== 'function') return;
    try {
      const p = audio.init();
      if (p && typeof p.catch === 'function') {
        p.catch((err) => console.warn('[WZ3] audio.init() rejected:', err));
      }
    } catch (err) {
      console.warn('[WZ3] audio.init() failed:', err);
    }
  }
  window.addEventListener('pointerdown', unlockAudio, true);
  window.addEventListener('mousedown', unlockAudio, true);
  window.addEventListener('keydown', unlockAudio, true);

  // -------------------------------------------------------------------------------------------
  // Tab hidden while playing → pause. (Window blur / held-key clearing lives in Input.)
  // -------------------------------------------------------------------------------------------
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (game.phase === 'playing') game.pause();
      input.reset();
      syncPhase();
    } else {
      input.reset();
    }
  });

  // -------------------------------------------------------------------------------------------
  // Main loop
  // -------------------------------------------------------------------------------------------
  let last = performance.now();

  function frame(now) {
    // Schedule the next frame first: a transient subsystem error stays loud in the console
    // (never swallowed) but cannot permanently freeze rendering.
    requestAnimationFrame(frame);

    const dt = clamp((now - last) / 1000, 0, MAX_DT);
    last = now;

    const raw = input.poll(renderer.camera);

    // Esc / P → pause / resume. Other phases ignore the edge.
    if (raw.pausePressed) {
      if (game.phase === 'playing') {
        game.pause();
      } else if (game.phase === 'paused') {
        game.resume();
      }
    }

    // M → mute toggle. UI reflects audio.isMuted() during ui.update().
    if (raw.mutePressed) toggleMute();

    // Transitions caused by UI click handlers since the last frame, or by pause/resume above.
    syncPhase();

    game.update(dt, raw);

    // Transitions produced inside game.update (wave clear → upgrade, defeat, victory, ...).
    syncPhase();

    renderer.render(game, dt, now / 1000);
    if (typeof audio.update === 'function') audio.update(game, dt);
    ui.update(game, now);
  }

  requestAnimationFrame(frame);
}

function start() {
  try {
    boot();
  } catch (err) {
    showBootError(err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
  start();
}
