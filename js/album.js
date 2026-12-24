// The hand album: the ten kinds of poker hand, each ticked the first time you make it, with your best one.
// Logic and storage only, no screen code. Cards are {r, s} as in shared/poker.js.
import { best, compare, handName, cardCode } from '../shared/poker.js';

const KEY = 'lens-holdem-album', VERSION = 1;

// Weakest to best. The names are the ones the game shows (poker.js's handName).
const idOf = name => name.toLowerCase().replace(/ /g, '-');
export const KINDS = [[0], [1], [2], [3], [4], [5], [6], [7], [8], [8, 14]]
  .map(score => ({ id: idOf(handName(score)), name: handName(score) }));

// A whole number, 0 or more; anything else is 0.
const num = v => Number.isSafeInteger(v) && v > 0 ? v : 0;
const isCard = c => !!c && Number.isInteger(c.r) && c.r >= 2 && c.r <= 14 && Number.isInteger(c.s) && c.s >= 0 && c.s <= 3;
const fiveCards = list => Array.isArray(list) && list.length === 5 && list.every(isCard) && new Set(list.map(cardCode)).size === 5;
// Saved cards are numbers 0..51.
const fromCode = n => ({ r: (n >> 2) + 2, s: n & 3 });
const fiveCodes = list => Array.isArray(list) && list.length === 5 && list.every(n => Number.isInteger(n) && n >= 0 && n < 52) &&
  new Set(list).size === 5;

const clean = () => ({ v: VERSION, hands: 0, wins: 0, pot: 0, streak: 0, top: 0, kinds: {}, seen: [] });
const REMEMBER = 50; // hand ids kept: only the latest hand can come back after a reload

// Only what is known and sound is taken from saved data.
function read(saved) {
  const data = clean();
  if (!saved || typeof saved !== 'object' || saved.v !== VERSION) return data;
  for (const k of ['hands', 'wins', 'pot', 'streak', 'top']) data[k] = num(saved[k]);
  data.top = Math.max(data.top, data.streak);
  if (Array.isArray(saved.seen)) data.seen = saved.seen.filter(id => typeof id === 'string').slice(-REMEMBER);
  for (const { id } of KINDS) {
    const k = saved.kinds?.[id];
    if (!k || !num(k.n)) continue;
    data.kinds[id] = {
      n: num(k.n), w: num(k.w), pot: num(k.pot),
      at: Number.isFinite(k.at) ? k.at : null, cards: fiveCodes(k.cards) ? k.cards.slice() : null
    };
  }
  return data;
}

const loadHere = () => JSON.parse(globalThis.localStorage.getItem(KEY));
const saveHere = data => globalThis.localStorage.setItem(KEY, JSON.stringify(data));

export function createAlbum({ load = loadHere, save = saveHere, now = Date.now } = {}) {
  let data;
  try { data = read(load()); } catch (e) { data = clean(); } // blocked or broken storage

  // One finished hand. A kind is ticked only when its five cards come with it.
  // id (may be left out): a name for this very hand. The same one is never counted twice.
  function record({ kind, cards, pot, won, id } = {}) {
    let firstTime = false, bestYet = false;
    if (typeof id === 'string' && id) {
      if (data.seen.includes(id)) return { firstTime, bestYet };
      data.seen = [...data.seen, id].slice(-REMEMBER);
    }
    const win = won === true, chips = win ? num(pot) : 0;
    data.hands++;
    if (win) {
      data.wins++;
      data.streak++;
      data.top = Math.max(data.top, data.streak);
      data.pot = Math.max(data.pot, chips);
    } else data.streak = 0;
    if (KINDS.some(k => k.id === kind) && fiveCards(cards)) {
      firstTime = !data.kinds[kind];
      const k = data.kinds[kind] ||= { n: 0, w: 0, pot: 0, at: now(), cards: null };
      k.n++;
      if (win) k.w++;
      bestYet = chips > k.pot;
      if (bestYet) k.pot = chips;
      if (bestYet || !k.cards) k.cards = cards.map(cardCode);
    }
    try { save(structuredClone(data)); } catch (e) { /* storage blocked: kept until the page closes */ }
    return { firstTime, bestYet };
  }

  const page = () => KINDS.map(({ id, name }) => {
    const k = data.kinds[id];
    return {
      id, name, found: !!k, count: k?.n || 0, wins: k?.w || 0, bestPot: k?.pot || 0,
      cards: k?.cards ? k.cards.map(fromCode) : [], firstAt: k?.at ?? null
    };
  });

  const summary = () => ({
    found: Object.keys(data.kinds).length, hands: data.hands, wins: data.wins,
    biggestPot: data.pot, streak: data.streak, bestStreak: data.top
  });

  return { record, page, summary };
}

// The five of these cards that make the best hand.
function bestFive(cards) {
  const top = best(cards);
  const find = (from, hand) => {
    if (hand.length === 5) return compare(best(hand), top) ? null : hand;
    for (let i = from; i < cards.length; i++) {
      const found = find(i + 1, [...hand, cards[i]]);
      if (found) return found;
    }
    return null;
  };
  return find(0, []);
}

// What to record from the view of a finished hand, for the player in seat `you`. null: nothing to record.
// A hand won before the flop has no five cards: it counts as a win, with kind null.
export function fromResult(view, you) {
  const result = view?.result, me = view?.seats?.[you];
  if (!result || !me || !me.inHand || me.folded || !me.cards) return null;
  const won = result.seats.includes(you);
  if (!won && !result.showdown) return null;
  const all = [...me.cards, ...view.board];
  const five = all.length >= 5 ? bestFive(all) : null;
  return {
    kind: five ? idOf(handName(best(five))) : null,
    cards: five ? five.map(c => ({ r: c.r, s: c.s })) : [],
    pot: won ? result.amounts[you] : 0,
    won, seats: view.seats.length, online: !!view.live
  };
}
