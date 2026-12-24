// All in, hands face up: how much of the pot each hand can expect, from the cards that can be seen. No screen code, no
// three.js. A pot that would be split counts for each winner's share, so the numbers always add up to 100.
//
//   createOdds([[card, card], ...], board) -> {exact, step(n), done, shares()}   n: how many boards to try now
//   chances(hands, board) -> [0..1, ...]          all of it at once
//   percents([0..1, ...]) -> [0..100, ...]        whole numbers that add up to 100
//
// With one or two cards to come every board is counted. With all five to come there are over a million, so SAMPLES of
// them are drawn: that is right to about half a percent. Folded cards are not known here, as at a real table.
import { cardCode, quickScore } from '../shared/poker.js';

export const SAMPLES = 40000;

export function createOdds(hands, board, { rand = Math.random, samples = SAMPLES } = {}) {
  const held = hands.map(h => h.map(cardCode)), shared = board.map(cardCode), seen = new Set([...held.flat(), ...shared]);
  const left = Array.from({ length: 52 }, (_, c) => c).filter(c => !seen.has(c));
  const need = 5 - shared.length, exact = need <= 2, wins = hands.map(() => 0), scores = hands.map(() => 0);
  const seven = [0, 0, 0, 0, 0, 0, 0];
  shared.forEach((c, i) => { seven[i] = c; });
  const total = need === 0 ? 1 : need === 1 ? left.length : exact ? left.length * (left.length - 1) / 2 : samples;
  let tried = 0, a = 0, b = 1;

  function judge() {
    let top = -1, ties = 0;
    for (let i = 0; i < held.length; i++) {
      seven[5] = held[i][0]; seven[6] = held[i][1];
      const s = scores[i] = quickScore(seven);
      if (s > top) { top = s; ties = 1; } else if (s === top) ties++;
    }
    for (let i = 0; i < held.length; i++) if (scores[i] === top) wins[i] += 1 / ties;
  }
  return {
    exact,
    get done() { return tried >= total; },
    step(n = 2000) {
      for (; n > 0 && tried < total; n--, tried++) {
        if (need === 1) seven[4] = left[tried];
        else if (need === 2) {
          seven[3] = left[a]; seven[4] = left[b];
          if (++b >= left.length) b = ++a + 1;
        } else if (need > 2) {
          for (let i = 0; i < need; i++) {                    // the first few of a shuffle
            const j = i + Math.floor(rand() * (left.length - i)), c = left[j];
            left[j] = left[i];
            left[i] = c;
            seven[shared.length + i] = c;
          }
        }
        judge();
      }
      return tried >= total;
    },
    shares: () => wins.map(w => tried ? w / tried : 0)
  };
}

export function chances(hands, board, options) {
  const odds = createOdds(hands, board, options);
  odds.step(Infinity);
  return odds.shares();
}

// Whole numbers that add up to 100. A hand that can still win never says 0, and one that can still lose never says 100.
export function percents(shares) {
  const out = shares.map(s => Math.floor(s * 100 + 1e-9));
  const byRest = shares.map((s, i) => [s * 100 - out[i], i]).sort((x, y) => y[0] - x[0]);
  for (let k = 0, over = 100 - out.reduce((x, y) => x + y, 0); k < over && k < byRest.length; k++) out[byRest[k][1]]++;
  shares.forEach((s, i) => {
    if (!(s > 1e-9) || out[i] > 0) return;
    out[i] = 1;
    out[out.indexOf(Math.max(...out))]--;
  });
  return out;
}
