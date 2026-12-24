// Texas Hold'em rules and computer players. No screen code here, so it can be tested alone.
export const SUITS = ['♠', '♥', '♦', '♣'];
const HAND_NAMES = ['High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush', 'Full house', 'Four of a kind', 'Straight flush'];
// Small blinds. They grow every 8 hands unless createGame is given another list.
const LEVELS = [10, 15, 25, 50, 75, 100, 150];
export const HANDS_PER_LEVEL = 8;
// Tournament levels. From level 3 the big blind also posts one ante, as big as the big blind, for the whole table.
export const TOURNAMENT_LEVELS = [[10, 0], [15, 0], [25, 50], [50, 100], [75, 150], [100, 200], [150, 300], [200, 400], [300, 600], [500, 1000]]
  .map(([small, ante]) => ({ small, big: small * 2, ante }));
// The level of hand number `hand` (1 is the first). An entry of `blinds` is a small blind or {small, big, ante}.
export function levelAt(blinds, hand, perLevel = HANDS_PER_LEVEL) {
  const i = Math.max(0, Math.min(Math.floor((hand - 1) / perLevel), blinds.length - 1));
  const b = blinds[i];
  return { n: i + 1, ante: 0, ...(typeof b === 'number' ? { small: b, big: b * 2 } : b) };
}

export function deck(rand) {
  const d = [];
  for (let s = 0; s < 4; s++) for (let r = 2; r <= 14; r++) d.push({ r, s });
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

// Score of exactly five cards: [category, tiebreak ranks...]
function score5(c) {
  const count = {};
  c.forEach(x => count[x.r] = (count[x.r] || 0) + 1);
  const ranks = Object.keys(count).map(Number).sort((a, b) => count[b] - count[a] || b - a);
  const flush = c.every(x => x.s === c[0].s);
  let straight = 0;
  if (ranks.length === 5) {
    if (ranks[0] - ranks[4] === 4) straight = ranks[0];
    else if (ranks[0] === 14 && ranks[1] === 5) straight = 5; // A-2-3-4-5
  }
  if (straight && flush) return [8, straight];
  if (count[ranks[0]] === 4) return [7, ...ranks];
  if (count[ranks[0]] === 3 && count[ranks[1]] === 2) return [6, ...ranks];
  if (flush) return [5, ...ranks];
  if (straight) return [4, straight];
  if (count[ranks[0]] === 3) return [3, ...ranks];
  if (count[ranks[0]] === 2 && count[ranks[1]] === 2) return [2, ...ranks];
  if (count[ranks[0]] === 2) return [1, ...ranks];
  return [0, ...ranks];
}

export function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d;
  }
  return 0;
}

// Best five-card score out of 5 to 7 cards.
export function best(cards) {
  let top = null;
  const pick = (start, hand) => {
    if (hand.length === 5) {
      const s = score5(hand);
      if (!top || compare(s, top) > 0) top = s;
      return;
    }
    for (let i = start; i <= cards.length - (5 - hand.length); i++) pick(i + 1, [...hand, cards[i]]);
  };
  pick(0, []);
  return top;
}

export function handName(score) {
  return score[0] === 8 && score[1] === 14 ? 'Royal flush' : HAND_NAMES[score[0]];
}

export function createGame(names, stack, rand, blinds, perLevel = HANDS_PER_LEVEL) {
  return {
    rand: rand || Math.random,
    blinds: blinds || LEVELS.slice(), perLevel,
    players: names.map(n => ({ name: n, chips: stack, cards: [], bet: 0, total: 0, folded: false, allIn: false, acted: false, last: '' })),
    dealer: -1, board: [], deck: [], burned: [], street: 'idle', turn: -1, toCall: 0, minRaise: 0, big: 20, small: 10, hands: 0, result: null,
    level: 1, anteSize: 0, ante: 0, aggressor: -1, runout: false, refund: null
  };
}

const inHand = g => g.players.filter(p => !p.folded);
const canAct = p => !p.folded && !p.allIn;

function nextSeat(g, from, ok) {
  for (let i = 1; i <= g.players.length; i++) {
    const s = (from + i) % g.players.length;
    if (ok(g.players[s])) return s;
  }
  return -1;
}

function put(p, amount) {
  const a = Math.min(amount, p.chips);
  p.chips -= a; p.bet += a; p.total += a;
  if (p.chips === 0) p.allIn = true;
}

// Who is dealt in: somebody with chips who is not sitting out (a cash table sets `sitting`; no cards, no blinds).
const plays = p => p.chips > 0 && !p.sitting;

// Dead button (TDA 34 and 36): the big blind moves on by one player every hand. The small blind is where the big
// blind was and the button where the small blind was, even if that chair is empty now. Heads-up the button posts
// the small blind.
function moveButton(g) {
  const has = plays;
  const headsUp = g.players.filter(has).length === 2;
  let small;
  if (!(g.bb >= 0)) { // the first hand
    g.dealer = nextSeat(g, g.dealer, has);
    small = headsUp ? g.dealer : nextSeat(g, g.dealer, has);
    g.bb = nextSeat(g, small, has);
  } else {
    const big = nextSeat(g, g.bb, has);
    if (headsUp) small = g.dealer = g.players.findIndex((p, i) => i !== big && has(p));
    else { small = g.bb; g.dealer = g.sbSeat; }
    g.bb = big;
  }
  g.sbSeat = small;
  g.sb = has(g.players[small]) ? small : -1; // -1: dead small blind, nobody posts it
}

// The seats in the hand in the order the cards go out: one at a time, starting left of the button.
export const dealOrder = g => g.players.map((p, i) => (g.dealer + 1 + i) % g.players.length).filter(s => g.players[s].dealt);

export function startHand(g, rand = g.rand || Math.random) {
  if (g.players.filter(plays).length < 2) return false;
  g.hands++;
  const level = levelAt(g.blinds, g.hands, g.perLevel);
  g.level = level.n; g.small = level.small; g.big = level.big; g.anteSize = level.ante;
  g.deck = deck(rand); g.burned = []; g.board = []; g.result = null; g.street = 'preflop';
  g.ante = 0; g.aggressor = -1; g.runout = false; g.refund = null;
  g.players.forEach(p => {
    p.cards = []; p.bet = 0; p.total = 0; p.acted = false; p.actedAt = 0; p.last = ''; p.tabled = false; p.mucked = false;
    p.folded = !plays(p); p.allIn = false; p.dealt = !p.folded;
    p.start = p.chips; // what they began the hand with, less any ante: ranks players who bust together
    if (p.dealt) newRecord(p);
  });
  moveButton(g);
  const order = dealOrder(g);
  for (let i = 0; i < 2; i++) order.forEach(s => g.players[s].cards.push(g.deck.pop()));
  if (g.sb >= 0) { put(g.players[g.sb], g.small); g.players[g.sb].last = 'Blind'; }
  const big = g.players[g.bb];
  put(big, g.big); big.last = 'Blind';
  // The blind first, then the ante out of what is left (TDA RP-11). The ante is dead money, not part of a bet.
  g.ante = Math.min(g.anteSize, big.chips);
  big.chips -= g.ante; big.start -= g.ante;
  if (!big.chips) big.allIn = true;
  g.posted = { small: g.sb >= 0 ? g.players[g.sb].total : 0, big: big.total, ante: g.ante }; // before any refund
  g.toCall = g.big; g.minRaise = g.big;
  g.turn = g.bb;
  advance(g);
  return true;
}

export function options(g) {
  const p = g.players[g.turn];
  const need = Math.min(g.toCall - p.bet, p.chips);
  const maxTo = p.bet + p.chips;
  const minTo = Math.min(g.toCall + g.minRaise, maxTo);
  // An all-in for less than a full raise does not reopen the betting for somebody who already acted, unless such
  // all-ins together have added up to a full raise (TDA 49).
  const open = !p.acted || g.toCall - p.actedAt >= g.minRaise;
  const others = g.players.some(o => o !== p && canAct(o));
  return { need, minTo, maxTo, canRaise: open && maxTo > g.toCall && others };
}

// type: 'fold' | 'call' (also check) | 'raise' with `to` = total bet this street
export function act(g, type, to) {
  if (g.turn < 0) return false;
  const p = g.players[g.turn];
  const o = options(g);
  const toCall = g.toCall;
  if (type === 'fold') {
    p.folded = true; p.last = 'Fold';
  } else if (type === 'raise' && o.canRaise) {
    const target = Math.max(o.minTo, Math.min(Math.round(to) || o.minTo, o.maxTo));
    const size = target - g.toCall;
    put(p, target - p.bet);
    if (size >= g.minRaise) {
      g.minRaise = size;
      g.players.forEach(x => { if (x !== p) x.acted = false; });
    }
    g.toCall = Math.max(g.toCall, p.bet);
    p.last = p.allIn ? 'All in' : 'Raise ' + p.bet;
  } else {
    put(p, o.need);
    p.last = p.allIn ? 'All in' : o.need ? 'Call' : 'Check';
  }
  p.acted = true;
  p.actedAt = g.toCall;
  if (p.bet > toCall) g.aggressor = g.turn; // shows first if this is the river
  record(g, p, o.need, p.bet > toCall, toCall <= g.big);
  advance(g);
  return true;
}

// Folds a seat even out of turn (someone left the table). What they put in stays in the pot.
export function foldSeat(g, seat) {
  const p = g.players[seat];
  if (g.street === 'idle' || g.street === 'done' || p.folded) return false;
  if (g.turn === seat) return act(g, 'fold');
  p.folded = true; p.last = 'Fold';
  if (inHand(g).length === 1) finish(g);
  else if (g.turn < 0 || settled(g)) { g.turn = -1; closeBetting(g); }
  return true;
}

// One player left who can still bet, and everybody else is all in for no more than that player already put in:
// nothing to decide. (g.toCall may be higher: a blind posted short, or a bettor who left.)
function settled(g) {
  const able = g.players.filter(canAct);
  return able.length === 1 && inHand(g).every(p => p.bet <= able[0].bet);
}

function advance(g) {
  if (inHand(g).length === 1) return finish(g);
  const needs = p => canAct(p) && (p.bet < g.toCall || !p.acted);
  const s = settled(g) ? -1 : nextSeat(g, g.turn, needs);
  if (s >= 0) { g.turn = s; return; }
  g.turn = -1; // betting round over; call deal() to continue
  closeBetting(g);
}

// A bet nobody could or would match in full goes back to the player who made it.
function returnUncalled(g) {
  const [top, second] = [...g.players].sort((a, b) => b.total - a.total);
  const extra = top.total - second.total;
  if (!extra || top.folded) return;
  top.total -= extra; top.bet -= Math.min(extra, top.bet); top.chips += extra; top.allIn = false;
  g.refund = { seat: g.players.indexOf(top), amount: extra };
}

// Nobody is left to act on this street. If there can be no more betting, the hands are turned face up before the
// rest of the board is dealt (TDA 17).
function closeBetting(g) {
  returnUncalled(g);
  const live = inHand(g);
  if (live.filter(canAct).length > 1) return;
  g.runout = true;
  live.forEach(p => p.tabled = true);
}

// Deals the next street. The screen calls this so the player can watch.
export function deal(g) {
  if (g.turn >= 0 || g.street === 'idle' || g.street === 'done') return false;
  if (g.street === 'river') { finish(g); return true; }
  g.burned.push(g.deck.pop()); // one card face down before every street; nobody ever sees it
  const n = g.street === 'preflop' ? 3 : 1;
  for (let i = 0; i < n; i++) g.board.push(g.deck.pop());
  g.street = { preflop: 'flop', flop: 'turn', turn: 'river' }[g.street];
  g.players.forEach(p => { p.bet = 0; p.acted = false; p.actedAt = 0; if (!p.folded && !p.allIn) p.last = ''; });
  g.toCall = 0; g.minRaise = g.big; g.aggressor = -1;
  if (g.players.filter(canAct).length >= 2) g.turn = nextSeat(g, g.dealer, canAct);
  return true;
}

// The pots as the dealer makes them: a cut at every total that a player still in has put in. Chips of players who
// folded stay in. The big blind ante belongs to the main pot. Main pot first.
export function sidePots(g) {
  const seats = g.players.map((p, i) => i).filter(i => !g.players[i].folded);
  const cuts = [...new Set(seats.map(i => g.players[i].total))].sort((a, b) => a - b);
  let prev = 0;
  return cuts.map((cut, k) => {
    const to = k === cuts.length - 1 ? Infinity : cut;
    const amount = g.players.reduce((a, p) => a + Math.max(0, Math.min(p.total, to) - prev), k ? 0 : g.ante || 0);
    const eligible = seats.filter(i => g.players[i].total >= cut);
    prev = cut;
    return { amount, eligible };
  }).filter(pot => pot.amount > 0);
}

// Who turns their cards face up at the end (TDA 17 and 18). If anybody is all in, everybody still in does.
// Otherwise whoever bet or raised last on the river shows first (nobody did: the first left of the button), then
// clockwise, and a hand that cannot win or split any pot is mucked unseen. Returns the seats in that order.
function showdownOrder(g, scores, pots) {
  const n = g.players.length;
  const first = g.aggressor >= 0 && !g.players[g.aggressor].folded ? g.aggressor : nextSeat(g, g.dealer, p => !p.folded);
  const order = g.players.map((p, i) => (first + i) % n).filter(s => !g.players[s].folded);
  const allIn = order.some(s => g.players[s].allIn);
  for (const s of order) {
    const p = g.players[s], mine = scores.get(p);
    p.tabled = p.tabled || allIn || pots.some(pot => pot.eligible.includes(s) &&
      pot.eligible.every(o => !g.players[o].tabled || compare(mine, scores.get(g.players[o])) >= 0));
    p.mucked = !p.tabled;
  }
  return order;
}

function finish(g) {
  g.turn = -1;
  returnUncalled(g); // also when everybody else folded: chips nobody matched are not part of the pot
  const live = inHand(g);
  const showdown = live.length > 1;
  const scores = new Map();
  if (showdown) live.forEach(p => scores.set(p, best([...p.cards, ...g.board])));
  const won = new Map();
  const pots = sidePots(g);
  const awards = pots.map(({ amount, eligible }) => {
    let winners = eligible.map(i => g.players[i]);
    if (showdown) {
      const top = winners.reduce((a, p) => compare(scores.get(p), a) > 0 ? scores.get(p) : a, scores.get(winners[0]));
      winners = winners.filter(p => compare(scores.get(p), top) === 0);
    }
    const share = Math.floor(amount / winners.length);
    let extra = amount - share * winners.length;
    // Odd chips go to the first winners left of the button.
    winners.sort((a, b) => seatFromDealer(g, a) - seatFromDealer(g, b)).forEach(p => {
      const got = share + (extra-- > 0 ? 1 : 0);
      p.chips += got;
      if (got) won.set(p, (won.get(p) || 0) + got);
    });
    return {
      amount, seats: winners.map(p => g.players.indexOf(p)), names: winners.map(p => p.name),
      hand: showdown ? handName(scores.get(winners[0])) : '', eligible
    };
  });
  g.street = 'done';
  // With a dead small blind and no ante, a big blind that everybody folds to has nothing to collect.
  const winners = won.size ? [...won.keys()] : [live[0]];
  g.result = {
    pot: g.players.reduce((a, p) => a + p.total, g.ante || 0), showdown,
    seats: winners.map(p => g.players.indexOf(p)), names: winners.map(p => p.name),
    hand: showdown ? handName(scores.get(winners[0])) : '',
    pots: awards, amounts: g.players.map(p => won.get(p) || 0), // what each seat takes out of the pots
    order: showdown ? showdownOrder(g, scores, pots) : []
  };
}

const seatFromDealer = (g, p) => (g.players.indexOf(p) - g.dealer - 1 + g.players.length) % g.players.length;

// ---- Computer players ----
// They see their own cards, the board and what everybody has done in the open. Nothing else.

// A card as a number 0..51, and a quick score for up to 7 of them that orders hands the same way best() does.
// The hand's category (0 high card .. 8 straight flush) is score >> 20.
export const cardCode = c => (c.r - 2) * 4 + c.s;
const highest = m => 31 - Math.clz32(m);
const pack = (mask, n) => {
  let v = 0;
  for (let i = 0; i < n; i++) {
    const r = mask ? highest(mask) : 0;
    v = v << 4 | r;
    mask &= ~(1 << r);
  }
  return v;
};
const straightHigh = mask => {
  if (mask & 16384) mask |= 2; // the ace also counts as one
  const m = mask & mask << 1 & mask << 2 & mask << 3 & mask << 4;
  return m ? highest(m) : 0;
};
export function quickScore(codes) {
  let m1 = 0, m2 = 0, m3 = 0, m4 = 0, s0 = 0, s1 = 0, s2 = 0, s3 = 0, suits = 0;
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i], bit = 4 << (c >> 2), s = c & 3;
    m4 |= m3 & bit; m3 |= m2 & bit; m2 |= m1 & bit; m1 |= bit;
    if (s === 0) s0 |= bit; else if (s === 1) s1 |= bit; else if (s === 2) s2 |= bit; else s3 |= bit;
    suits += 1 << (s << 3);
  }
  const flush = (suits & 255) >= 5 ? s0 : (suits >>> 8 & 255) >= 5 ? s1 : (suits >>> 16 & 255) >= 5 ? s2 : (suits >>> 24) >= 5 ? s3 : 0;
  if (flush && straightHigh(flush)) return 8 << 20 | straightHigh(flush) << 16;
  if (m4) return 7 << 20 | highest(m4) << 16 | pack(m1 & ~(1 << highest(m4)), 1) << 12;
  if (m3) {
    const t = highest(m3), rest = m2 & ~(1 << t);
    if (rest) return 6 << 20 | t << 16 | highest(rest) << 12;
  }
  if (flush) return 5 << 20 | pack(flush, 5);
  const straight = straightHigh(m1);
  if (straight) return 4 << 20 | straight << 16;
  if (m3) return 3 << 20 | highest(m3) << 16 | pack(m1 & ~(1 << highest(m3)), 2) << 8;
  if (m2) {
    const a = highest(m2), rest = m2 & ~(1 << a);
    if (rest) return 2 << 20 | a << 16 | highest(rest) << 12 | pack(m1 & ~(1 << a) & ~(1 << highest(rest)), 1) << 8;
    return 1 << 20 | a << 16 | pack(m1 & ~(1 << a), 3) << 4;
  }
  return pack(m1, 5);
}

// Where two starting cards stand among all of them: 0 = the very best, 1 = the worst.
// Ordered by Bill Chen's points for a starting hand.
const PLACE = (() => {
  const points = (a, b, suited) => { // a >= b
    const high = a === 14 ? 10 : a === 13 ? 8 : a === 12 ? 7 : a === 11 ? 6 : a / 2;
    if (a === b) return Math.max(5, high * 2);
    const gap = a - b - 1;
    return high + (suited ? 2 : 0) - [0, 1, 2, 4, 5][Math.min(gap, 4)] + (gap < 2 && a < 12 ? 1 : 0);
  };
  const all = [];
  for (let x = 1; x < 52; x++) {
    for (let y = 0; y < x; y++) {
      const a = (Math.max(x, y) >> 2) + 2, b = (Math.min(x, y) >> 2) + 2;
      all.push([x, y, points(a, b, (x & 3) === (y & 3)) + a / 100 + b / 1000]);
    }
  }
  all.sort((p, q) => q[2] - p[2]);
  const place = new Float64Array(52 * 52);
  for (let i = 0, j = 0; i < all.length; i = j) {
    while (j < all.length && all[j][2] === all[i][2]) j++;
    for (let k = i; k < j; k++) place[all[k][0] * 52 + all[k][1]] = place[all[k][1] * 52 + all[k][0]] = (i + j) / 2 / all.length;
  }
  return place;
})();
export const handPlace = (a, b) => PLACE[cardCode(a) * 52 + cardCode(b)];

// The public record of a seat. Older hands count for less, so a change of habit is noticed.
const FADE = 0.96;
function newRecord(p) {
  const r = p.read || (p.read = { hands: 0, opens: 0, shoves: 0, plays: 0, acts: 0, bets: 0, faced: 0, folds: 0, firsts: 0, jams: 0 });
  for (const k in r) r[k] *= FADE;
  r.hands++;
  p.did = {}; // what they have done in this hand
}
// Called after every move. `need` is what they had to pay, `raised` whether they put the price up,
// `first` whether nobody had raised before them.
function record(g, p, need, raised, first) {
  const r = p.read, did = p.did;
  if (!r || !did) return;
  if (g.street === 'preflop') {
    // Paid a lot without raising: whoever does that has something, however loose they are otherwise.
    if (!p.folded && !raised && need >= 10 * g.big) did.bigCall = 1;
    if (!p.folded && (need || raised) && !did.play) { did.play = 1; r.plays++; }
    if (raised && !did.open) { did.open = 1; r.opens++; }
    if (raised && (p.allIn || p.bet >= 10 * g.big) && !did.shove) { did.shove = 1; r.shoves++; }
    // Out of the times nobody had raised before them: how often they went all in (or near it).
    if (first && !did.first) {
      did.first = 1; r.firsts = (r.firsts || 0) + 1;
      if (did.shove) { did.jam = 1; r.jams = (r.jams || 0) + 1; }
    }
  } else {
    r.acts++;
    if (raised) { did.bets = 1; r.bets++; }
    if (need) { r.faced++; if (p.folded) r.folds++; }
  }
}

const clamp = (v, low, high) => Math.max(low, Math.min(high, v));

// What `q` seems to be holding, judged by this hand's betting and their record. `st.reads` says how much
// this computer player notices; at 0 everybody is assumed to play like an ordinary person.
function rangeOf(q, st, big) {
  const r = q.read, did = q.did;
  if (!r || !did) return { top: 1, bluff: null };
  const often = (count, usual) => usual + ((count + usual * 5) / (r.hands + 5) - usual) * st.reads;
  let top = did.open ? often(r.opens, 0.22) : did.play ? often(r.plays, 0.5) : 1;
  if (did.shove) {
    // The fewer big blinds somebody has, the more hands it is right to go all in with. And somebody who does it
    // all the time is noticed by everybody, also by the players who notice little else.
    const short = clamp(3 * big / (q.total + q.chips || 1), 0.1, 0.45);
    top = (r.shoves + short * 5) / (r.hands + 5);
    // The times before this one: one all-in alone says nothing about a habit.
    if (did.jam) top = Math.max(top, (r.jams - 1 + short * 2) / (r.firsts - 1 + 2));
  }
  if (did.bigCall) top = Math.min(top, 0.15);
  let bluff = null; // how likely they are to bet a hand the board did nothing for
  if (did.bets) {
    const seen = clamp(((r.bets + 1.8) / (r.acts + 6) - 0.2) * 1.4, 0.05, 1);
    bluff = 0.2 + (seen - 0.2) * st.reads;
  }
  return { top: clamp(top, 0.03, 1), bluff };
}

// Do they give up when bet at? 1 = like most people, less = a bluff will be called.
function givesUp(foes, st) {
  const least = Math.min(...foes.map(q => q.read ? (q.read.folds + 2.7) / (q.read.faced + 6) : 0.45));
  return 1 + (clamp(least / 0.45, 0.15, 1.6) - 1) * st.reads;
}

// The starting hands a range allows out of the unseen cards, split into those the board helped and the rest.
function holdings({ top, bluff }, unseen, board) {
  if (bluff !== null && board.length < 3) bluff = null;
  if (top >= 1 && bluff === null) return null;
  const strong = [], weak = [], plain = bluff === null ? 0 : quickScore(board) >> 20;
  for (let i = 1; i < unseen.length; i++) {
    for (let j = 0; j < i; j++) {
      const x = unseen[i], y = unseen[j];
      if (PLACE[x * 52 + y] > top) continue;
      let helped = true;
      if (bluff !== null) {
        const cards = [...board, x, y];
        helped = quickScore(cards) >> 20 > plain ||
          board.length < 5 && [x, y].some(c => cards.filter(d => (d & 3) === (c & 3)).length === 4); // flush draw
      }
      (helped ? strong : weak).push(x << 6 | y);
    }
  }
  if (!strong.length && !weak.length) return null;
  return { strong, weak, share: !weak.length ? 1 : strong.length / (strong.length + bluff * weak.length) };
}

// The share of the pot these cards can expect against `foes` opponents (quick simulation). Their cards are
// random, or picked from `ranges` (one {top, bluff} for each, see rangeOf).
export function equity(cards, board, foes, rand, trials, ranges = []) {
  const mine = cards.map(cardCode), shared = board.map(cardCode);
  const known = new Set([...mine, ...shared]);
  const unseen = [];
  for (let c = 0; c < 52; c++) if (!known.has(c)) unseen.push(c);
  const lists = [];
  for (let f = 0; f < foes; f++) lists.push(ranges[f] ? holdings(ranges[f], unseen, shared) : null);
  // Its own small random numbers: much quicker than asking the secure source thousands of times.
  let seed = (rand() * 4294967296) >>> 0 || 1;
  const draw = n => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % n; };
  const used = new Int32Array(52), full = [0, 0, 0, 0, 0, 0, 0], held = [];
  let trial = 0;
  const next = () => {
    let c;
    do c = unseen[draw(unseen.length)]; while (used[c] === trial);
    used[c] = trial;
    return c;
  };
  let score = 0;
  for (trial = 1; trial <= trials; trial++) {
    for (let f = 0; f < foes; f++) {
      const list = lists[f];
      let found = false;
      for (let tries = 0; list && tries < 12 && !found; tries++) {
        const pool = draw(1000) < list.share * 1000 ? list.strong : list.weak;
        const h = pool[draw(pool.length)], x = h >> 6, y = h & 63;
        if (used[x] === trial || used[y] === trial) continue;
        used[x] = used[y] = trial;
        held[2 * f] = x; held[2 * f + 1] = y;
        found = true;
      }
      if (!found) { held[2 * f] = next(); held[2 * f + 1] = next(); }
    }
    for (let i = 0; i < 5; i++) full[i] = i < shared.length ? shared[i] : next();
    full[5] = mine[0]; full[6] = mine[1];
    const me = quickScore(full);
    let result = 1, ties = 1;
    for (let f = 0; f < foes; f++) {
      full[5] = held[2 * f]; full[6] = held[2 * f + 1];
      const theirs = quickScore(full);
      if (theirs > me) { result = 0; break; }
      if (theirs === me) ties++;
    }
    score += result / ties;
  }
  return score / trials;
}

// `style` is one of the BOTS styles in catalog.js (every field there is explained); missing fields come from here.
const PLAIN = {
  play: 0.35, open: 0.15, openRaise: 0.9, reraise: 0.04, openBB: 3, push: 0.8, value: 1.35, raiseEq: 0.75, bluff: 0.08,
  margin: 1, fear: 0.04, sticky: 0, sizes: [0.6], shove: 0, allIn: 0, allInAt: 9, allInTop: 0, allInBluff: 0, reads: 0.6
};

export function botMove(g, trials, { style = {}, rand = g.rand || Math.random } = {}) {
  const st = { ...PLAIN, ...style };
  const p = g.players[g.turn];
  const o = options(g);
  const foes = g.players.filter(x => x !== p && !x.folded);
  const stack = p.total + p.chips;
  const pot = g.players.reduce((a, x) => a + Math.min(x.total, stack), g.ante || 0); // what you cannot match you cannot win
  const price = o.need / (pot + o.need || 1);
  const large = o.need > 6 * g.big || o.need > p.chips * 0.35;
  const CALL = { type: 'call' }, FOLD = { type: 'fold' };
  const raiseTo = to => ({ type: 'raise', to: Math.round(to) });
  const allIn = () => raiseTo(o.maxTo);
  // The size of a bet is picked without looking at the cards, so it gives nothing away.
  const bet = () => raiseTo(g.toCall + Math.max(g.minRaise, Math.round(pot * st.sizes[Math.floor(rand() * st.sizes.length)] / g.small) * g.small));
  const bluffing = move => ({ ...move, bluff: true });
  const odds = (ranges, against = ranges.length) => equity(p.cards, g.board, against, rand, trials || 300, ranges);

  if (g.street === 'preflop') {
    const place = handPlace(p.cards[0], p.cards[1]);
    if (o.canRaise && st.allIn && rand() < (place <= st.allInTop ? st.allIn : st.allInBluff)) return allIn();
    // Short of chips and first in: all in, with more hands the shorter the stack.
    const depth = (p.total + p.chips) / g.big;
    if (o.canRaise && depth <= 12 && g.toCall <= g.big && place <= Math.min(0.6, 4 / depth)) return allIn();
    if (g.toCall <= g.big) { // nobody has raised
      const open = () => raiseTo(g.big * (st.openBB + foes.filter(x => x.did?.play).length));
      if (o.canRaise && place <= st.open && rand() < st.openRaise) return open();
      if (o.canRaise && rand() < st.bluff * 0.15) return bluffing(open());
      if (!o.need) return CALL;
      return place <= st.play * (o.need < g.big ? 1.6 : 1) ? CALL : FOLD;
    }
    const committed = foes.filter(x => x.allIn || x.bet >= g.toCall);
    const eq = odds(committed.map(q => rangeOf(q, st, g.big)), committed.length || 1);
    const top = place <= 0.012; // aces, kings, queens are never thrown away
    const jammed = committed.some(x => x.allIn); // against an all-in it is the odds that count, however small it is
    if (!large && !jammed) {
      // Somebody who raises all the time is not believed: more hands are played and raised back.
      const wild = Math.max(1, ...committed.map(q => q.did?.open ? rangeOf(q, st, g.big).top / 0.25 : 1));
      const play = st.play * wild;
      if (o.canRaise && place <= st.reraise * wild && rand() < st.push) return raiseTo(g.toCall * 3);
      if (o.canRaise && place < 0.3 && rand() < st.bluff * 0.12) return bluffing(raiseTo(g.toCall * 3));
      const fair = eq >= Math.min(0.45, price * st.margin * 0.8);
      return top || (place <= play && fair) || (price < 0.2 && place <= play * 1.6) || price < 0.12 ? CALL : FOLD;
    }
    // A lot of chips: how do these cards do against what the raiser seems to hold?
    if (o.canRaise && eq > 0.64 && rand() < st.push) return allIn();
    const behind = foes.length - committed.length;
    const fear = st.fear - (jammed ? 0.02 : 0); // nothing more can be lost later in the hand
    // Loose callers are loose for ordinary bets; nobody puts a deep stack in with any little thing.
    const margin = o.need > 30 * g.big ? Math.max(st.margin, 1) : st.margin;
    return top || eq >= Math.min(0.58, price * margin + fear + 0.02 * behind) ? CALL : FOLD;
  }

  const board = g.board.map(cardCode);
  const made = quickScore([...p.cards.map(cardCode), ...board]) >> 20 > quickScore(board) >> 20;
  const eq = odds(foes.map(q => rangeOf(q, st, g.big)));
  const strength = eq * (foes.length + 1); // 1 means average
  const folds = givesUp(foes, st);
  const crowd = foes.length === 1 ? 1 : foes.length === 2 ? 0.4 : 0.15;
  const open = !foes.some(x => x.allIn); // somebody all in cannot be bluffed
  if (o.canRaise) {
    const monster = eq > 0.85 && rand() < st.shove;
    if (st.allIn && (strength > st.allInAt ? rand() < st.allIn : open && !o.need && rand() < st.allInBluff)) return allIn();
    if (!o.need) {
      if (strength > st.value - (1 - folds) * 0.25 && eq > 0.4 && rand() < st.push) return monster ? allIn() : bet();
      if (open && rand() < st.bluff * crowd * folds) return bluffing(bet());
    } else {
      if (eq > st.raiseEq && rand() < st.push * (large ? 0.5 : 0.8)) return monster ? allIn() : bet();
      if (open && !large && rand() < st.bluff * crowd * folds * 0.25) return bluffing(bet());
    }
  }
  if (!o.need) return CALL;
  if (eq >= Math.min(0.6, price * st.margin + (large ? st.fear : 0))) return CALL;
  if (made && !large && rand() < st.sticky) return CALL;
  // Whatever the others seem to hold, a very strong hand is not thrown away.
  return equity(p.cards, g.board, foes.length, rand, 200) >= 0.8 ? CALL : FOLD;
}
