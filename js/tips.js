// One line of friendly coaching for a beginner: what you hold, and what a sensible player would do. No screen code.
// It reads only what the player can see: their own two cards, the shared cards, the pot, the price, their chips and who
// is still in. Never anybody else's cards, even when the view holds them.
//
//   tipFor(view, you, {rand, trials}) -> null (not your turn, or no cards) or {text, advice, tone}
//   view: what viewFor() in shared/room.js gives seat `you`. advice: raise | call | all in | check | fold.
//   tone: strong | fine | weak.
//
// The chance to win comes from equity() in shared/poker.js, against random hands for everybody still in. js/odds.js
// cannot do that: it needs every hand face up.
import { cardCode, quickScore, best, compare, handName, equity } from '../shared/poker.js';

export const TRIALS = 3000; // a few milliseconds, and the same advice nearly every time
export const MAX_TEXT = 26;

const RANKS = ['', '', 'twos', 'threes', 'fours', 'fives', 'sixes', 'sevens', 'eights', 'nines', 'tens', 'jacks', 'queens', 'kings', 'aces'];

// Before the shared cards: a short list any beginner can learn. top: QQ+ and ace king. premium: also JJ, TT and ace
// queen of one suit. good: worth a small price.
function starting([x, y]) {
  const a = Math.max(x.r, y.r), b = Math.min(x.r, y.r), pair = a === b, suited = x.s === y.s;
  const top = pair ? a >= 12 : a === 14 && b === 13;
  const premium = top || (pair && a >= 10) || (suited && a === 14 && b === 12);
  const name = pair ? 'Pair of ' + RANKS[a] : b >= 10 ? 'Two high cards' : suited && a === 14 ? 'Ace, same suit'
    : suited && a - b === 1 && b >= 5 ? 'Same suit, in a row' : '';
  return { name: name || 'Weak hand', top, premium, good: !!name };
}

// Four cards to a flush or a straight, with at least one of your own cards in it. null when there is none.
function draw(cards, board) {
  if (board.length < 3 || board.length > 4) return null;
  const all = [...cards, ...board], more = board.length === 3; // two cards still to come
  for (let s = 0; s < 4; s++) {
    if (all.filter(c => c.s === s).length === 4 && cards.some(c => c.s === s)) return { name: 'Four to a flush', worth: more ? 0.3 : 0.2 };
  }
  const ranks = list => new Set(list.flatMap(c => c.r === 14 ? [14, 1] : [c.r]));
  const have = ranks(all), shared = ranks(board), fills = new Set();
  for (let low = 1; low <= 10; low++) {
    const run = [0, 1, 2, 3, 4].map(i => low + i), missing = run.filter(r => !have.has(r));
    if (missing.length === 1 && run.some(r => have.has(r) && !shared.has(r))) fills.add(missing[0] === 1 ? 14 : missing[0]);
  }
  if (!fills.size) return null;
  const open = fills.size > 1; // two ranks finish it, not one
  return { name: 'Four to a straight', worth: open ? (more ? 0.28 : 0.17) : (more ? 0.15 : 0.09) };
}

// The pairs, threes and fours in these cards, the two biggest: what a hand is made of, without its kickers.
function sets(cards) {
  const n = {};
  for (const c of cards) n[c.r] = (n[c.r] || 0) + 1;
  return Object.keys(n).filter(r => n[r] > 1).sort((a, b) => n[b] - n[a] || b - a).slice(0, 2).map(r => `${n[r]}x${r}`).join();
}

// The shared cards are a hand that no two unseen cards can beat.
function unbeatable(cards, board) {
  const used = new Set([...cards, ...board].map(cardCode)), shared = board.map(cardCode), top = quickScore(shared);
  const rest = [...Array(52).keys()].filter(c => !used.has(c));
  return rest.every((a, i) => rest.slice(i + 1).every(b => quickScore([...shared, a, b]) <= top));
}

// What the shared cards leave you with.
function made(cards, board) {
  const all = [...cards, ...board].map(cardCode), shared = board.map(cardCode);
  const score = quickScore(all), cat = score >> 20, boardCat = quickScore(shared) >> 20;
  // Do your own cards do anything? Also a higher straight or flush than the one lying on the table.
  const helps = cat > boardCat || (board.length === 5 && cat >= 4 && score > quickScore(shared));
  const full = best([...cards, ...board]);
  // Do your two cards add anything at all, if only a kicker? With fewer than five shared cards they are no hand of
  // their own yet, so only the pairs and threes are compared.
  const adds = board.length === 5 ? compare(full, best(board)) > 0 : helps || sets([...cards, ...board]) !== sets(board);
  let name = handName(full), top = false;
  if (!cat) name = board.length === 5 ? 'Only high card' : 'Nothing yet';
  else if (!adds) name = 'Only shared cards';
  else if (cat === 1) {
    name = 'Pair of ' + RANKS[full[1]];
    top = helps && full[1] >= Math.max(...board.map(c => c.r));
  }
  return { name, cat, boardCat, helps, adds, top };
}

// The first wording that fits on the line.
function line(name, advice, { free, dear }) {
  const extra = advice === 'check' && free ? `${name}: check, free` : advice === 'fold' && dear ? `${name}, big price: fold` : '';
  return extra && extra.length <= MAX_TEXT ? extra : `${name}: ${advice}`;
}

export function tipFor(view, you, { rand = Math.random, trials = TRIALS } = {}) {
  const me = view?.seats?.[you], o = view?.options;
  if (!me || !o || view.turn !== you || me.cards?.length !== 2) return null;
  const cards = me.cards, board = view.board;
  const need = o.need, free = !need, allIn = !free && need >= me.chips;
  // Only `inHand`, `folded` and `bet` are read from the others.
  const others = view.seats.filter((s, i) => i !== you && s.inHand && !s.folded);
  const foes = Math.max(1, others.length);
  // What a bigger bet than you can match puts in the pot is not yours to win.
  const over = others.reduce((a, s) => a + Math.max(0, s.bet - me.bet - need), 0);
  const price = free ? 0 : need / Math.max(need, view.pot - over + need);
  const big = !free && (need > me.chips * 0.25 || (board.length ? price >= 0.33 && need > 3 * view.bigBlind : need > 4 * view.bigBlind));
  // a call that takes your last chip is named as the button names it
  const answer = (name, advice, tone) => {
    const word = advice === 'call' && allIn ? 'all in' : advice;
    return { text: line(name, word, { free, dear: big }), advice: word, tone };
  };
  const raise = name => answer(name, o.canRaise ? 'raise' : free ? 'check' : 'call', 'strong');

  if (!board.length) {
    const h = starting(cards);
    if (allIn) return h.top ? answer(h.name, 'call', 'strong') : answer(h.name, 'fold', h.good ? 'fine' : 'weak');
    if (h.premium) return h.top || !big ? raise(h.name) : answer(h.name, 'call', 'fine');
    if (free) return answer(h.name, 'check', h.good ? 'fine' : 'weak');
    // A tiny price is worth a look with anything that has a real chance.
    const cheap = !big && price <= 0.12 && equity(cards, board, foes, rand, trials) >= price;
    return (h.good && !big) || cheap ? answer(h.name, 'call', h.good ? 'fine' : 'weak') : answer(h.name, 'fold', 'weak');
  }

  const m = made(cards, board), d = draw(cards, board);
  // Nobody can beat what lies on the table: paying can not lose.
  if (board.length === 5 && !m.adds && unbeatable(cards, board)) return answer(m.name, free ? 'check' : 'call', 'fine');
  const win = equity(cards, board, foes, rand, trials);
  const own = m.helps && m.cat >= 1;
  // Clearly strong: well over an equal share of the pot, with your own cards in the hand.
  const strong = own && win >= Math.min(0.75, Math.max(0.25, 1.7 / (foes + 1)));
  const solid = own && m.cat >= 2 && !(m.cat === 2 && m.boardCat === 1); // more than one pair of your own
  const tone = strong ? 'strong' : own ? 'fine' : 'weak';
  // A draw is what to talk about while nothing better has been made.
  const name = d && !own ? d.name : m.name;

  if (allIn) {
    const call = win > price && ((strong && solid) || win >= 0.9);
    return call ? answer(m.name, 'call', 'strong') : answer(name, 'fold', tone === 'strong' ? 'fine' : tone);
  }
  if (strong && (solid || !big)) return raise(m.name);
  if (free) return answer(name, 'check', d && !own ? 'fine' : tone);

  let call;
  if (own) call = (!big || solid || m.top) && (strong || win >= price + (big ? 0.15 : 0.03));
  else if (m.cat && !d) call = win >= price + 0.1; // the shared cards are the hand
  else call = price <= 0.1 && win >= price * 2; // nothing: only for next to nothing
  if (call) return answer(m.name, 'call', tone === 'weak' ? 'weak' : 'fine');
  if (d && price <= d.worth) return answer(d.name, 'call', 'fine');
  return answer(name, 'fold', 'weak');
}

// The tip for the screen: worked out once for each turn and kept, so a redraw never draws a new one.
// hints: the "Hints" setting. lesson: the lesson has words of its own.
export function createCoach(tip = tipFor) {
  let key = '', kept = null;
  return (view, you, { hints = true, lesson = false } = {}) => {
    if (!hints || lesson || !view?.options || view.turn !== you) return null;
    const turn = [view.code, view.tournament?.number || 0, view.handNumber, view.turnNo, you].join(':');
    if (turn !== key) {
      const made = tip(view, you);
      if (!made) return null;
      key = turn;
      kept = made;
    }
    return kept;
  };
}
