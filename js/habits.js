// The computer players' little habits: which motion each puppet makes by itself, and when. Pure logic: no DOM, no
// three.js, and it never sees a card. js/scene.js asks next() at each moment and plays what comes back.
// Every motion is one a puppet can already play (GESTURES in js/live.js). Those that would read as folding or betting
// (flick, push, allin) are left alone, and so is riffle, which a puppet cannot show.
//
// A habit: {motion, when: 'idle' | 'thinking' | 'afterBet' | 'afterWin' | 'afterLoss', chance, tell?}. An idle moment
// comes about once a second, the others once each time they happen. The tight players have a higher idle chance than
// their character suggests: they are folded (and so still) most of the time.
// A tell (practice games only) is {bucket}: at its moment it is shown 7 times in 10 when the hand is that bucket and 3
// times in 10 when it is not. With no bucket (online) it is a plain idle habit that says nothing.
export const HABITS = {
  // tight, honest and grumpy: hardly moves, and nods to himself when he means it
  barnaby: [
    { motion: 'nod', when: 'afterBet', chance: 0.02, tell: { bucket: 'strong' } },
    { motion: 'shake', when: 'idle', chance: 0.14 }
  ],
  // cheerful and calls anything: friendly and never quiet
  marv: [
    { motion: 'wave', when: 'idle', chance: 0.05 },
    { motion: 'clap', when: 'afterWin', chance: 0.8 },
    { motion: 'nod', when: 'thinking', chance: 0.3 }
  ],
  // very old and patient: a slow nod, and one tap when the wait has paid off
  pip: [
    { motion: 'tap', when: 'afterBet', chance: 0.035, tell: { bucket: 'strong' } },
    { motion: 'nod', when: 'idle', chance: 0.12 }
  ],
  // loud raiser: bangs the table, most of all when he has nothing
  bruno: [
    { motion: 'knock', when: 'afterBet', chance: 0.07, tell: { bucket: 'bluff' } },
    { motion: 'clap', when: 'afterWin', chance: 0.75 },
    { motion: 'wave', when: 'idle', chance: 0.045 }
  ],
  // the wild bluffer: fidgets all the time
  sam: [
    { motion: 'shake', when: 'afterBet', chance: 0.08, tell: { bucket: 'bluff' } },
    { motion: 'tap', when: 'idle', chance: 0.08 },
    { motion: 'wave', when: 'thinking', chance: 0.2 }
  ],
  // fussy mathematician: still and tidy
  quill: [
    { motion: 'nod', when: 'thinking', chance: 0.035, tell: { bucket: 'strong' } },
    { motion: 'shake', when: 'idle', chance: 0.07 }
  ],
  // smooth trader who bluffs small and often
  rusty: [
    { motion: 'tap', when: 'afterBet', chance: 0.05, tell: { bucket: 'bluff' } },
    { motion: 'nod', when: 'idle', chance: 0.09 },
    { motion: 'wave', when: 'afterWin', chance: 0.6 }
  ],
  // booming captain: big arms
  brine: [
    { motion: 'shake', when: 'thinking', chance: 0.06, tell: { bucket: 'weak' } },
    { motion: 'wave', when: 'idle', chance: 0.05 },
    { motion: 'clap', when: 'afterWin', chance: 0.85 }
  ]
};

export const TELL = { hit: 0.7, miss: 0.3 };
export const SEAT_MS = 6000;      // one puppet moves at most once in this long
export const TABLE_MS = 1500;     // and the whole table at most once in this long

export function createHabits({ rand = Math.random, now = () => Date.now() } = {}) {
  const moved = new Map();        // seat -> when
  let table = -Infinity;
  return {
    // bot: its id. seat: a number, or the view's seat ({seat, folded, sittingOut}). -> {motion} or null
    next({ bot, seat, when, bucket, busy }) {
      const list = HABITS[bot];
      if (busy || !list || seat?.folded || seat?.sittingOut) return null;
      const at = typeof seat === 'object' ? seat.seat : seat, t = now();
      if (t - table < TABLE_MS || t - (moved.get(at) ?? -Infinity) < SEAT_MS) return null;
      for (const h of list) {
        let chance = 0;
        if (h.tell && bucket) {
          if (h.when === when) chance = bucket === h.tell.bucket ? TELL.hit : TELL.miss;
        } else if (h.tell ? when === 'idle' : h.when === when) chance = h.chance;
        if (chance && rand() < chance) {
          table = t;
          moved.set(at, t);
          return { motion: h.motion };
        }
      }
      return null;
    }
  };
}
