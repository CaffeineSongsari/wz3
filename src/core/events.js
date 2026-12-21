// Tiny synchronous event bus shared by Game, Renderer, Audio and UI.

export class EventBus {
  constructor() {
    /** @type {Map<string, Set<Function>>} */
    this.listeners = new Map();
  }

  /**
   * Subscribe. Returns an unsubscribe function.
   * `on('*', fn)` receives every event as (type, payload).
   */
  on(type, fn) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
    return () => this.off(type, fn);
  }

  off(type, fn) {
    const set = this.listeners.get(type);
    if (!set) return;
    set.delete(fn);
    if (set.size === 0) this.listeners.delete(type);
  }

  emit(type, payload) {
    const set = this.listeners.get(type);
    if (set) {
      for (const fn of Array.from(set)) {
        try {
          fn(payload);
        } catch (err) {
          console.error(`[EventBus] listener for "${type}" failed:`, err);
        }
      }
    }
    const any = this.listeners.get('*');
    if (any) {
      for (const fn of Array.from(any)) {
        try {
          fn(type, payload);
        } catch (err) {
          console.error(`[EventBus] wildcard listener failed:`, err);
        }
      }
    }
  }

  clear() {
    this.listeners.clear();
  }
}
