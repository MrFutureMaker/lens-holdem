// A pinch never changes meaning under your finger. When your turn starts, or the row's buttons change, a pinch that
// had already begun is dead (held or just let go), and so is one that begins within FRESH ms of the change. A pinch
// that begins after that works at once. A pinch arrives as Enter, as pointer events, or both.
// One exception: a change of the row that left the focused button as it was does not kill a press on that button.
export const FRESH = 700;
const SPENT = 1000;          // ms after letting go in which the old pinch's press may still arrive (the taps wait)
const STUCK = 15000;         // a let-go that never arrived

export function createPinchGate({ now = () => performance.now() } = {}) {
  let notBefore = -1e9;
  let spared = null, others = -1e9;   // the button the changes left alone, and the wait that still holds for it
  const pins = { key: null, pointer: null };
  return {
    /** What a pinch means has just changed. keep: the button (any name for it) that had the focus before and still means
     * the same. */
    change(keep = null) {
      if (keep === null || keep !== spared) others = notBefore;
      spared = keep;
      notBefore = now() + FRESH;
    },
    down(kind) {
      const other = kind === 'key' ? 'pointer' : 'key';
      if (pins[other]?.up && now() - pins[other].up > 100) pins[other] = null;    // that was an earlier pinch
      pins[kind] = { at: now(), up: 0 };
    },
    up(kind) { if (pins[kind] && !pins[kind].up) pins[kind].up = now(); },
    /** Just after a change: hints that offer a pinch are put away. */
    quiet: () => now() < notBefore,
    /** May the press that is arriving now not count? button: the name of the button it would press. */
    stale(button = null) {
      const t = now(), from = button !== null && button === spared ? others : notBefore;
      return t < from || Object.values(pins).some(p => !!p && p.at < from && (p.up ? t - p.up < SPENT : t - p.at < STUCK));
    },
    since: () => notBefore,
    listen(target) {
      target.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.repeat) this.down('key'); }, true);
      target.addEventListener('keyup', e => { if (e.key === 'Enter') this.up('key'); }, true);
      target.addEventListener('pointerdown', () => this.down('pointer'), true);
      for (const type of ['pointerup', 'pointercancel']) target.addEventListener(type, () => this.up('pointer'), true);
    }
  };
}
