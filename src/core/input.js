// WZ-3: 잔열 (RESIDUAL HEAT) — keyboard / mouse input for the game canvas.
//
// Contract (docs/ARCHITECTURE.md §6):
//   new Input(canvas)
//   input.poll(camera) -> { moveX, moveY, mouseX, mouseY, aimX, aimY, firing, sprint,
//                           interact, shove, reload, lure, strike, weaponSlot, pausePressed }
//   input.reset()
//   input.setEnabled(bool)
//
// Extra edge fields read by src/main.js (non-breaking additions to the contract frame):
//   mutePressed   // M pressed this frame
//
// Design notes:
// - Keys are read from `event.code` so layout (KR/EN) never matters.
// - Edge flags are only queued on a fresh physical press (no auto-repeat, no duplicate).
// - Typing targets (input/textarea/select/contenteditable) never receive game-key handling.
// - Space on a focused, visible interactive control (button/link/...) is left to the control so
//   a UI button never double-fires as a shove. Enter is never consumed.
// - Ctrl/Meta/Alt shortcuts are never intercepted.
// - LMB only starts `firing` when the press lands on a game surface (the canvas, or a
//   non-interactive, non-overlay element over the canvas); UI presses never fire.
//   Mouse-up anywhere (or window blur / reset) clears firing.

const TYPING_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
].join(', ');

// Focusable controls that natively react to Space/Enter. If one of these (visible) has focus,
// Space belongs to the control, not to shove.
const INTERACTIVE_SELECTOR = [
  'button',
  'a',
  'summary',
  'label',
  'input',
  'select',
  'textarea',
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="tab"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

// UI containers/controls: a LMB press that lands on (or inside) any of these must never fire.
const UI_BLOCK_SELECTOR = [
  'button',
  'a',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="dialog"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[data-ui]',
  '.screen',
  '.overlay',
  '.modal',
  '.hud',
  '.hud-layer',
  'dialog',
  '[id^="screen"]',
  '[id*="-screen"]',
].join(', ');

const HANDLED_CODES = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'ShiftLeft', 'ShiftRight',
  'KeyE', 'Space', 'KeyR', 'KeyQ', 'KeyF',
  'Digit1', 'Digit2', 'Numpad1', 'Numpad2',
  'Escape', 'KeyP', 'KeyM',
]);

function freshEdges() {
  return {
    shove: false,
    reload: false,
    lure: false,
    strike: false,
    weaponSlot: null,
    pausePressed: false,
    mutePressed: false,
  };
}

function isElementLike(target) {
  return !!target && typeof target === 'object' && target.nodeType === 1;
}

// Fallback key normalisation for environments that omit `event.code` (kept layout-independent
// whenever `code` exists, which is always the case in evergreen browsers).
function keyCodeOf(e) {
  if (e.code) return e.code;
  const k = e.key;
  if (!k) return '';
  if (k === ' ' || k === 'Spacebar') return 'Space';
  if (k === 'Escape' || k === 'Esc') return 'Escape';
  if (k.length === 1) {
    const c = k.toUpperCase();
    if (c >= 'A' && c <= 'Z') return 'Key' + c;
    if (c >= '0' && c <= '9') return 'Digit' + c;
  }
  return '';
}

function isTypingTarget(target) {
  if (!isElementLike(target)) return false;
  if (target.isContentEditable === true) return true;
  if (typeof target.closest !== 'function') return false;
  const hit = target.closest(TYPING_SELECTOR);
  if (!hit) return false;
  // A contenteditable="false" island inside an editor is not a typing target.
  if (hit.getAttribute && hit.getAttribute('contenteditable') === 'false') return false;
  return true;
}

// A focused range slider (volume control) is not text entry: it keeps arrow keys, Space and
// typing keys entirely to itself, but global pause/mute hotkeys (Esc / P / M) must still work
// when it holds focus (e.g. after dragging the volume slider on the pause screen).
const SLIDER_PASSTHROUGH_CODES = new Set(['Escape', 'KeyP', 'KeyM']);

function isRangeInput(target) {
  if (!isElementLike(target)) return false;
  const el = typeof target.closest === 'function' ? target.closest('input') : null;
  if (!el) return false;
  const type = String((el.getAttribute && el.getAttribute('type')) || el.type || 'text').toLowerCase();
  return type === 'range';
}

// A control only "owns" Space if it is actually usable on screen. Hidden screens often keep
// focus on their last button (display:none / visibility:hidden / inert / aria-hidden), and the
// game must not silently swallow shove because of an invisible control.
function isVisibleControl(el) {
  if (!el || !isElementLike(el)) return false;
  if (el.disabled) return false;
  if (typeof el.closest === 'function' && el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (typeof el.getClientRects === 'function') {
    try {
      if (el.getClientRects().length === 0) return false;
    } catch {
      /* ignore */
    }
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const cs = window.getComputedStyle(el);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) return false;
    } catch {
      /* ignore */
    }
  }
  return true;
}

function isInteractiveTarget(target, canvas) {
  if (!isElementLike(target) || target === canvas) return false;
  if (typeof target.closest !== 'function') return false;
  const hit = target.closest(INTERACTIVE_SELECTOR);
  if (!hit || hit === canvas) return false;
  return isVisibleControl(hit);
}

export class Input {
  /**
   * @param {HTMLCanvasElement|null} canvas
   */
  constructor(canvas) {
    /** @type {HTMLCanvasElement|null} */
    this.canvas = canvas || null;
    /** When false, poll() returns a neutral frame (no movement / fire / edges). */
    this.enabled = true;

    /** @type {Set<string>} physical key codes currently held */
    this.pressed = new Set();
    /** LMB held on the game surface. */
    this.firing = false;
    /** Edge flags accumulated since the last poll(). */
    this.edges = freshEdges();

    // Cursor position in browser client coords (CSS px). Until the mouse moves this tracks the
    // canvas centre so aim starts in the middle of the view.
    this.hasMouse = false;
    this.clientX = 0;
    this.clientY = 0;
    /** Cursor position in CSS px relative to the canvas rect. */
    this.mouseX = 0;
    this.mouseY = 0;
    /** Last valid world-space aim point. */
    this.aimX = 0;
    this.aimY = 0;

    const rect = this._rect();
    this.clientX = rect.left + rect.width / 2;
    this.clientY = rect.top + rect.height / 2;
    this.mouseX = rect.width / 2;
    this.mouseY = rect.height / 2;

    this._onKeyDown = (e) => this._handleKeyDown(e);
    this._onKeyUp = (e) => this._handleKeyUp(e);
    this._onMouseMove = (e) => this._handleMouseMove(e);
    this._onMouseDown = (e) => this._handleMouseDown(e);
    this._onMouseUp = (e) => this._handleMouseUp(e);
    this._onBlur = () => this.reset();
    this._onContextMenu = (e) => {
      if (typeof e.preventDefault === 'function') e.preventDefault();
    };
    this._onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) this.reset();
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', this._onKeyDown);
      window.addEventListener('keyup', this._onKeyUp);
      window.addEventListener('mousemove', this._onMouseMove);
      window.addEventListener('mousedown', this._onMouseDown);
      window.addEventListener('mouseup', this._onMouseUp);
      window.addEventListener('blur', this._onBlur);
    }
    if (this.canvas && typeof this.canvas.addEventListener === 'function') {
      this.canvas.addEventListener('contextmenu', this._onContextMenu);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this._onVisibility);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Public API (contract §6)
  // ---------------------------------------------------------------------------------------------

  /**
   * Sample input for one frame. Edge flags are consumed by this call.
   * @param {{ screenToWorld?: (clientX:number, clientY:number) => {x:number, y:number} }} [camera]
   * @returns {{
   *   moveX:number, moveY:number, mouseX:number, mouseY:number, aimX:number, aimY:number,
   *   firing:boolean, sprint:boolean, interact:boolean,
   *   shove:boolean, reload:boolean, lure:boolean, strike:boolean,
   *   weaponSlot:(1|2|null), pausePressed:boolean, mutePressed:boolean
   * }}
   */
  poll(camera) {
    const rect = this._rect();
    if (!this.hasMouse) {
      // Track the canvas centre until the first real mouse event (survives resize/reflow).
      this.clientX = rect.left + rect.width / 2;
      this.clientY = rect.top + rect.height / 2;
    }
    this.mouseX = this.clientX - rect.left;
    this.mouseY = this.clientY - rect.top;

    // World-space aim: re-project every frame so camera pan/zoom keeps aim accurate even when
    // the cursor is stationary. Keep the last valid aim if the camera is missing/unavailable.
    if (camera && typeof camera.screenToWorld === 'function') {
      try {
        const p = camera.screenToWorld(this.clientX, this.clientY);
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
          this.aimX = p.x;
          this.aimY = p.y;
        }
      } catch {
        /* keep last valid aim */
      }
    }

    // Consume edges regardless of enabled state so stale presses never fire later.
    const edges = this.edges;
    this.edges = freshEdges();

    if (!this.enabled) {
      return {
        moveX: 0,
        moveY: 0,
        mouseX: this.mouseX,
        mouseY: this.mouseY,
        aimX: this.aimX,
        aimY: this.aimY,
        firing: false,
        sprint: false,
        interact: false,
        shove: false,
        reload: false,
        lure: false,
        strike: false,
        weaponSlot: null,
        pausePressed: false,
        mutePressed: false,
      };
    }

    const p = this.pressed;
    let moveX = 0;
    let moveY = 0;
    if (p.has('KeyA') || p.has('ArrowLeft')) moveX -= 1;
    if (p.has('KeyD') || p.has('ArrowRight')) moveX += 1;
    if (p.has('KeyW') || p.has('ArrowUp')) moveY -= 1;
    if (p.has('KeyS') || p.has('ArrowDown')) moveY += 1;
    if (moveX !== 0 && moveY !== 0) {
      moveX *= Math.SQRT1_2;
      moveY *= Math.SQRT1_2;
    }

    return {
      moveX,
      moveY,
      mouseX: this.mouseX,
      mouseY: this.mouseY,
      aimX: this.aimX,
      aimY: this.aimY,
      firing: this.firing,
      sprint: p.has('ShiftLeft') || p.has('ShiftRight'),
      interact: p.has('KeyE'),
      shove: edges.shove,
      reload: edges.reload,
      lure: edges.lure,
      strike: edges.strike,
      weaponSlot: edges.weaponSlot,
      pausePressed: edges.pausePressed,
      mutePressed: edges.mutePressed,
    };
  }

  /** Clear held keys, firing and queued edges. Cursor position / last aim are kept. */
  reset() {
    this.pressed.clear();
    this.firing = false;
    this.edges = freshEdges();
  }

  /** @param {boolean} enabled */
  setEnabled(enabled) {
    const next = !!enabled;
    if (!next) {
      // Drop anything held so nothing leaks when input is re-enabled.
      this.reset();
    }
    this.enabled = next;
  }

  /** Detach every DOM listener (used by tests / hot reload; not needed during normal play). */
  destroy() {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', this._onKeyDown);
      window.removeEventListener('keyup', this._onKeyUp);
      window.removeEventListener('mousemove', this._onMouseMove);
      window.removeEventListener('mousedown', this._onMouseDown);
      window.removeEventListener('mouseup', this._onMouseUp);
      window.removeEventListener('blur', this._onBlur);
    }
    if (this.canvas && typeof this.canvas.removeEventListener === 'function') {
      this.canvas.removeEventListener('contextmenu', this._onContextMenu);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this._onVisibility);
    }
    this.reset();
  }

  // ---------------------------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------------------------

  _rect() {
    const c = this.canvas;
    if (!c) return { left: 0, top: 0, width: 0, height: 0 };
    let r = null;
    if (typeof c.getBoundingClientRect === 'function') {
      try {
        r = c.getBoundingClientRect();
      } catch {
        r = null;
      }
    }
    if (r && (r.width > 0 || r.height > 0)) {
      return { left: r.left || 0, top: r.top || 0, width: r.width || 0, height: r.height || 0 };
    }
    // Fallback for detached / display:none / test canvases.
    const width = (r && r.width) || c.clientWidth || c.width || 0;
    const height = (r && r.height) || c.clientHeight || c.height || 0;
    return { left: (r && r.left) || 0, top: (r && r.top) || 0, width, height };
  }

  _handleKeyDown(e) {
    // IME composition (e.g. Korean input) never belongs to the game.
    if (e.isComposing || e.keyCode === 229) return;
    const code = keyCodeOf(e);
    if (!code || !HANDLED_CODES.has(code)) return;

    // Typing targets keep every key. A focused range slider (volume) keeps everything too,
    // except the global pause/mute hotkeys so Esc still resumes after dragging the slider.
    if (isRangeInput(e.target)) {
      if (!SLIDER_PASSTHROUGH_CODES.has(code)) return;
    } else if (isTypingTarget(e.target)) {
      return;
    }
    // Leave browser/OS shortcuts (Ctrl+R, Cmd+W, Alt+...) untouched.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!this.enabled) return;

    const interactive = isInteractiveTarget(e.target, this.canvas);
    // Space on a focused button/link activates that control; do not shove or preventDefault.
    if (code === 'Space' && interactive) return;

    // Stop page scrolling / other default actions for the keys the game owns.
    if (e.cancelable !== false && typeof e.preventDefault === 'function') e.preventDefault();

    const wasDown = this.pressed.has(code);
    this.pressed.add(code);
    if (wasDown || e.repeat) return; // auto-repeat: held state only, never a new edge

    switch (code) {
      case 'Space':
        this.edges.shove = true;
        break;
      case 'KeyR':
        this.edges.reload = true;
        break;
      case 'KeyQ':
        this.edges.lure = true;
        break;
      case 'KeyF':
        this.edges.strike = true;
        break;
      case 'Digit1':
      case 'Numpad1':
        this.edges.weaponSlot = 1;
        break;
      case 'Digit2':
      case 'Numpad2':
        this.edges.weaponSlot = 2;
        break;
      case 'Escape':
      case 'KeyP':
        this.edges.pausePressed = true;
        break;
      case 'KeyM':
        this.edges.mutePressed = true;
        break;
      default:
        break;
    }
  }

  _handleKeyUp(e) {
    const code = keyCodeOf(e);
    if (!code) return;
    // Always release, even if the keyup lands on a typing/UI target, so keys never stick.
    this.pressed.delete(code);
  }

  _handleMouseMove(e) {
    if (typeof e.clientX !== 'number' || typeof e.clientY !== 'number') return;
    this.clientX = e.clientX;
    this.clientY = e.clientY;
    this.hasMouse = true;
    // Recover from a mouseup that was lost outside the window: a trusted move with no buttons
    // pressed means LMB is physically up.
    if (this.firing && e.isTrusted && e.buttons === 0) this.firing = false;
  }

  _handleMouseDown(e) {
    if (e.button !== 0) return; // primary button only
    if (typeof e.clientX === 'number' && typeof e.clientY === 'number') {
      this.clientX = e.clientX;
      this.clientY = e.clientY;
      this.hasMouse = true;
    }
    if (!this.enabled) {
      this.firing = false;
      return;
    }
    if (this._isGameSurface(e.target)) {
      this.firing = true;
      // Avoid text selection / focus drag while firing on the world.
      if (e.cancelable !== false && typeof e.preventDefault === 'function') e.preventDefault();
      // Clicking the world releases any stale focus left on HUD controls so Space shoves again.
      const ae = typeof document !== 'undefined' ? document.activeElement : null;
      if (ae && ae !== document.body && ae !== this.canvas && typeof ae.blur === 'function') {
        try {
          ae.blur();
        } catch {
          /* ignore */
        }
      }
    } else {
      this.firing = false;
    }
  }

  _handleMouseUp() {
    // Mouse-up anywhere ends firing, even over UI or outside the canvas.
    this.firing = false;
  }

  _isGameSurface(target) {
    if (!this.canvas) return false;
    if (target === this.canvas) return true;
    // Tolerate a click landing on a non-interactive, non-UI element that sits over the canvas
    // (e.g. a layout wrapper), but never on body/html or anything inside UI chrome.
    if (!isElementLike(target)) return false;
    const doc = this.canvas.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (doc && (target === doc.body || target === doc.documentElement)) return false;
    if (typeof target.closest === 'function' && target.closest(UI_BLOCK_SELECTOR)) return false;
    const rect = this._rect();
    if (!(rect.width > 0 && rect.height > 0)) return false;
    return (
      this.clientX >= rect.left &&
      this.clientX <= rect.left + rect.width &&
      this.clientY >= rect.top &&
      this.clientY <= rect.top + rect.height
    );
  }
}

export default Input;
