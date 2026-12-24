// "Who wins?": a free guessing game for the wait after you fold. No chips are ever bet, won or lost on a guess.
// Logic and storage only; the screen uses what these functions return. `view` is viewFor() from shared/room.js.
const KEY = 'lens-holdem-guess', VERSION = 1;
const RUNNING = ['preflop', 'flop', 'turn', 'river'];

// The words on the screen, each 26 characters at most.
export const LINES = {
  question: 'Who wins?',
  right: streak => `You got it! Streak: ${streak}`,
  wrong: 'Not this time. Try again!',
  best: 'New best streak!'
};

const loadLocal = () => {
  try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; }
};
const saveLocal = data => {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* storage blocked */ }
};

const clean = () => ({ streak: 0, best: 0, made: 0, right: 0 });

// What was saved, or a clean start if it is missing, from another version or damaged.
function read(load) {
  let d;
  try { d = load(); } catch (e) { return clean(); }
  if (!d || d.v !== VERSION) return clean();
  const { streak, best, made, right } = d;
  const whole = [streak, best, made, right].every(n => Number.isSafeInteger(n) && n >= 0);
  return whole && streak <= best && best <= right && right <= made ? { streak, best, made, right } : clean();
}

// One hand at one table. A tournament counts its hands from 1 again, so its number is part of it; the blind seats
// tell apart two tables that happen to have the same code and hand number.
const handId = view => [view.code, view.tournament?.number || 0, view.handNumber, view.dealer, view.sbSeat, view.bbSeat].join(':');

const stillIn = s => !!s && s.inHand && !s.folded;

export function createGuessing({ load = loadLocal, save = saveLocal } = {}) {
  const stats = read(load);
  let pick = null; // { hand, seat, name, bot, answer }

  // Somebody else sits in the picked chair now (the player left, a computer took it over).
  const moved = view => view.seats[pick.seat]?.name !== pick.name || view.seats[pick.seat]?.bot !== pick.bot;

  // The pick for the hand in this view. Any other hand (or a table waiting to start) throws the old one away, and so
  // does a change of player in the picked chair.
  function current(view) {
    if (pick && (view.phase === 'waiting' || pick.hand !== handId(view) || moved(view))) pick = null;
    return pick;
  }

  function offer(view, you) {
    if (current(view)) return null;
    if (!RUNNING.includes(view.phase) || view.result) return null;
    // All in: the hands are turned face up, so there is nothing left to guess.
    if (view.runout) return null;
    const me = view.seats[you];
    if (!me || stillIn(me)) return null;
    const seats = view.seats.filter(s => s.seat !== you && stillIn(s)).map(s => s.seat);
    return seats.length >= 2 ? { seats, hand: handId(view) } : null;
  }

  return {
    offer,

    pick(view, you, seat) {
      const o = offer(view, you);
      if (!o || !o.seats.includes(seat)) return false;
      pick = { hand: o.hand, seat, name: view.seats[seat].name, bot: view.seats[seat].bot, answer: null };
      return true;
    },

    settle(view, you) {
      const p = current(view);
      if (!p) return null;
      if (p.answer) return { ...p.answer };
      if (view.phase !== 'done' || !view.result) return null;
      // The picked player left the table: their chair is out of the hand, so the guess does not count.
      if (!view.seats[p.seat]?.inHand) return null;
      // Winning chips from any pot, main or side, is winning. A hand with no pot at all (nothing to collect) only
      // names the winner.
      const { pots, seats } = view.result;
      const right = pots.length ? pots.some(pot => pot.seats.includes(p.seat)) : seats.includes(p.seat);
      stats.made++;
      if (right) stats.right++;
      stats.streak = right ? stats.streak + 1 : 0;
      stats.best = Math.max(stats.best, stats.streak);
      p.answer = { right, seat: p.seat, streak: stats.streak, best: stats.best };
      try { save({ v: VERSION, ...stats }); } catch (e) { /* storage blocked: kept until the page closes */ }
      return { ...p.answer };
    },

    picked: view => current(view)?.seat ?? null,

    // The hand was played out unseen (skipped): the guess is forgotten and counts for nothing.
    drop() { pick = null; },

    stats: () => ({ ...stats })
  };
}
