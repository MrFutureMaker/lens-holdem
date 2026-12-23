// One poker table: seats, turns, timers, computer players, what the dealer does and what each seat may see.
// No screen, network or clock code. Time comes in as `now` (ms). The room is plain data, so JSON can save it.
import {
  createGame, startHand, dealOrder, options, act as play, foldSeat, deal, botMove, best, handName,
  levelAt, HANDS_PER_LEVEL, TOURNAMENT_LEVELS
} from './poker.js';
import { BOTS, EMOTES, cleanAvatar, avatarName } from './catalog.js';

export const SEATS = 4, STACK = 2000, TOURNAMENT_STACK = 3000, SMALL = 10, BIG = 20; // STACK: the cash buy-in
export const START_MS = 2500, STREET_MS = 1500, RUNOUT_MS = 2500, NEXT_MS = 6000, WINNER_MS = 15000;
export const TURN_MS = 30000, EXTRA_MS = 30000, TIME_BANK = 4, SILENT_MS = 45000, EMOTE_MS = 2000;
// A table without a shot clock (practice) still has a deadline, a day away: clients tell turns apart by it.
export const NO_CLOCK_MS = 86400000;
const SLEEP_MS = 15000, KEEP_EVENTS = 60, MAX_MISSED = 3;

// 'cash': blinds 10/20, broke players buy in again. 'tournament': rising blinds, no rebuys, one winner.
export const cleanFormat = f => f === 'tournament' ? 'tournament' : 'cash';
const tourney = room => room.format === 'tournament';

// Real randomness by default. A test (or the practice game) may give its own.
const cryptoRand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
const rands = new WeakMap();
export const setRand = (room, rand) => { rands.set(room, rand); };
const randOf = room => rands.get(room) || cryptoRand;

export const humans = room => room.seats.filter(s => !s.bot).length;
const isHuman = (room, seat) => Number.isInteger(seat) && seat >= 0 && seat < SEATS && !room.seats[seat].bot;
const live = g => g.street !== 'idle' && g.street !== 'done';

const botSeat = b => ({ bot: true, id: b.id, name: b.name, avatar: { ...b.avatar }, seen: 0, emoteAt: 0, timeBank: TIME_BANK });

function shuffled(list, rand) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// `timed`: people have a shot clock. The server asks for it; the practice game does not, so a learner is never
// folded for thinking.
export function newRoom(code, isPublic, rand, now, format, timed) {
  const room = {
    code, public: !!isPublic, format: cleanFormat(format), version: 1, n: 0, events: [], seats: [], next: 0, deadline: 0,
    ticked: now, g: null, level: 1, gathered: -1, revealed: false, games: 1, places: [], champion: null,
    timed: !!timed, hold: -1 // hold: the seat whose arrival the table is waiting for before the first hand
  };
  if (rand) rands.set(room, rand);
  const cast = shuffled(BOTS, randOf(room)).slice(0, SEATS);
  room.seats = cast.map(botSeat);
  room.g = createGame(cast.map(b => b.name), tourney(room) ? TOURNAMENT_STACK : STACK, undefined,
    tourney(room) ? TOURNAMENT_LEVELS : [SMALL]);
  delete room.g.rand; // functions do not survive JSON
  return room;
}

function event(room, e) {
  room.events.push({ n: ++room.n, ...e });
  if (room.events.length > KEEP_EVENTS) room.events.splice(0, room.events.length - KEEP_EVENTS);
}

// Sets the clock for whatever happens next.
function schedule(room, now) {
  const g = room.g;
  room.next = 0;
  room.deadline = 0;
  if (g.street === 'idle') room.next = now + START_MS;
  else if (g.street === 'done') room.next = now + (room.champion ? WINNER_MS : NEXT_MS);
  else if (g.turn < 0) room.next = now + (g.runout ? RUNOUT_MS : STREET_MS);
  else if (!room.seats[g.turn].bot) room.deadline = now + (room.timed ? TURN_MS : NO_CLOCK_MS);
  else {
    const [low, high] = BOTS.find(b => b.id === room.seats[g.turn].id).style.think;
    room.next = now + Math.round(low + randOf(room)() * (high - low));
  }
}

const liveSeats = g => g.players.map((p, i) => p.folded ? -1 : i).filter(i => i >= 0);
const nameOf = (g, p) => handName(best([...p.cards, ...g.board]));
const chipsIn = g => g.players.reduce((a, p) => a + (p.total || 0), g.ante || 0);

// Call after anything that moves the hand on: tells what the dealer does now and sets the clock.
function settle(room, now) {
  const g = room.g;
  if (g.refund && !g.refund.told) {
    g.refund.told = true;
    event(room, { type: 'refund', seat: g.refund.seat, amount: g.refund.amount });
  }
  // The betting on this street is over: the bets are pulled into the middle.
  if (g.street !== 'idle' && g.turn < 0 && room.gathered !== g.board.length) {
    const bets = g.players.map((p, i) => ({ seat: i, amount: p.bet })).filter(b => b.amount > 0);
    if (bets.length) {
      room.gathered = g.board.length;
      event(room, { type: 'gather', bets, pot: chipsIn(g) });
    }
  }
  // Nobody can bet any more: the hands go face up before the rest of the board is dealt.
  if (g.runout && g.street !== 'done' && !room.revealed) {
    room.revealed = true;
    event(room, { type: 'show', seats: liveSeats(g), reason: 'allin' });
  }
  if (g.street === 'done') handOver(room);
  schedule(room, now);
  room.version++;
}

function handOver(room) {
  const g = room.g, r = g.result;
  // Showdown, one hand at a time: face up or into the muck. After a run-out they are all up already.
  if (!room.revealed) {
    for (const seat of r.order) {
      const p = g.players[seat];
      if (p.tabled) event(room, { type: 'show', seats: [seat], reason: 'showdown', hand: nameOf(g, p) });
      else event(room, { type: 'muck', seat });
    }
  }
  // Side pots are pushed first, the main pot (number 0) last.
  for (let i = r.pots.length - 1; i >= 0; i--) {
    const { amount, seats, hand } = r.pots[i];
    event(room, { type: 'award', pot: i, amount, seats: seats.slice(), hand });
  }
  event(room, { type: 'win', seats: r.seats.slice(), amount: r.pot, hand: r.hand, amounts: r.amounts.slice() });
  if (tourney(room)) eliminate(room);
}

// Tournament: players with no chips left are out. Whoever began the hand with more finishes higher (TDA 22).
function eliminate(room) {
  const g = room.g;
  const start = seat => g.players[seat].start;
  const broke = g.players.map((p, i) => i).filter(i => g.players[i].chips <= 0 && !g.players[i].out);
  if (!broke.length) return;
  const left = g.players.filter(p => p.chips > 0).length;
  broke.sort((a, b) => start(b) - start(a));
  const places = [];
  broke.forEach((seat, k) => places.push(k && start(seat) === start(broke[k - 1]) ? places[k - 1] : left + 1 + k));
  for (let k = broke.length - 1; k >= 0; k--) {
    const seat = broke[k];
    Object.assign(g.players[seat], { out: true, place: places[k] });
    room.places.push({ seat, name: room.seats[seat].name, place: places[k] });
    event(room, { type: 'out', seat, place: places[k] });
  }
  if (left !== 1) return;
  const seat = g.players.findIndex(p => p.chips > 0);
  g.players[seat].place = 1;
  room.champion = { seat, name: room.seats[seat].name };
  room.places.push({ ...room.champion, place: 1 });
  event(room, { type: 'champion', ...room.champion });
}

// A new tournament at the same table: fresh stacks, level 1, full time banks.
function restart(room) {
  const g = room.g;
  g.players.forEach(p => Object.assign(p, { chips: TOURNAMENT_STACK, out: false, place: null }));
  room.seats.forEach(s => { s.timeBank = TIME_BANK; });
  g.hands = 0;
  delete g.bb; // the button starts again from where it is
  Object.assign(room, { level: 1, games: room.games + 1, places: [], champion: null });
}

function move(room, seat, type, to, now) {
  const g = room.g, p = g.players[seat];
  const before = p.total, toCall = g.toCall;
  play(g, type, to);
  const back = g.refund && !g.refund.told && g.refund.seat === seat ? g.refund.amount : 0;
  const amount = p.total + back - before;
  if (type === 'fold') event(room, { type: 'fold', seat });
  else if (!amount) event(room, { type: 'check', seat });
  else {
    const bet = p.bet + back; // what is in front of the seat on this street
    const kind = p.chips <= 0 ? 'allin' : bet > toCall ? 'raise' : 'call';
    event(room, { type: 'bet', seat, move: kind, amount, bet, opening: toCall === 0 });
  }
  settle(room, now);
}

function start(room, now) {
  const g = room.g;
  if (tourney(room)) {
    if (room.champion || g.players.filter(p => p.chips > 0).length < 2) restart(room);
    if (!g.hands) event(room, { type: 'tournament', number: room.games, stack: TOURNAMENT_STACK });
  } else {
    g.players.forEach((p, i) => {
      if (p.chips > 0) return;
      p.chips = STACK;
      event(room, { type: 'rebuy', seat: i, amount: STACK });
    });
  }
  g.players.forEach(p => { p.shown = false; p.inherited = false; });
  startHand(g, randOf(room));
  room.gathered = -1;
  room.revealed = false;
  if (g.level !== room.level) {
    room.level = g.level;
    event(room, { type: 'level', level: g.level, smallBlind: g.small, bigBlind: g.big, ante: g.anteSize });
  }
  event(room, { type: 'hand', dealer: g.dealer, number: g.hands, smallBlindSeat: g.sb, bigBlindSeat: g.bb });
  if (g.sb >= 0) event(room, { type: 'blind', seat: g.sb, amount: g.posted.small, kind: 'small' });
  event(room, { type: 'blind', seat: g.bb, amount: g.posted.big, kind: 'big' });
  if (g.posted.ante) event(room, { type: 'ante', seat: g.bb, amount: g.posted.ante });
  event(room, { type: 'deal', seats: g.players.map((p, i) => p.dealt ? i : -1).filter(i => i >= 0), order: dealOrder(g) });
  settle(room, now);
}

function street(room, now) {
  const g = room.g, had = g.board.length;
  deal(g);
  if (g.board.length > had) {
    event(room, { type: 'burn' });
    event(room, { type: 'board', cards: g.board.slice(had).map(c => ({ r: c.r, s: c.s })), street: g.street });
  }
  settle(room, now);
}

function computer(room, now) {
  const g = room.g, seat = g.turn;
  const { style } = BOTS.find(b => b.id === room.seats[seat].id);
  const m = botMove(g, room.trials || 300, { style, rand: randOf(room) });
  move(room, seat, m.type, m.to, now);
}

// Puts someone else in a chair. A hand in progress is folded; the newcomer plays from the next one.
// Chips already in the pot stay there. In a tournament the stack stays with the chair, and a hand that is
// all in is still played out (TDA 17).
function swap(room, seat, who, now) {
  const g = room.g, p = g.players[seat], was = `${g.street}/${g.turn}`;
  const keeps = tourney(room) && live(g) && p.allIn && !p.folded;
  const folded = !keeps && foldSeat(g, seat);
  if (folded) event(room, { type: 'fold', seat });
  event(room, { type: 'leave', seat });
  room.seats[seat] = who;
  Object.assign(p, { name: who.name, shown: false, read: null, did: null, place: null });
  if (keeps) p.inherited = true; // the newcomer does not get to see cards dealt to somebody else
  else {
    Object.assign(p, { cards: [], folded: true, allIn: false, acted: false, last: '', dealt: false, tabled: false, mucked: false, inherited: false });
    if (!tourney(room)) p.chips = STACK;
  }
  if (g.result) {
    const others = list => list.filter(s => s !== seat);
    const drop = r => {
      r.names = r.names.filter((n, i) => r.seats[i] !== seat);
      r.seats = others(r.seats);
    };
    drop(g.result);
    for (const pot of g.result.pots) { drop(pot); pot.eligible = others(pot.eligible); }
    g.result.amounts[seat] = 0;
  }
  if (room.hold === seat) { // whoever the table was waiting for has gone
    room.hold = -1;
    if (g.street === 'idle') room.next = now + START_MS;
  }
  event(room, { type: 'join', seat });
  if (folded && g.turn < 0) settle(room, now); // the fold ended the hand or the betting
  else {
    if (`${g.street}/${g.turn}` !== was) schedule(room, now);
    room.version++;
  }
}

export function join(room, avatar, now) {
  const look = cleanAvatar(avatar), g = room.g;
  // Best chair to take: in a tournament one that still has chips, then a computer that is not playing this hand,
  // then one wearing the same head.
  const cost = i => (tourney(room) && !room.champion && g.players[i].chips <= 0 ? 4 : 0) +
    (live(g) && !g.players[i].folded ? 2 : 0) + (room.seats[i].avatar.head === look.head ? 0 : 1);
  const free = room.seats.map((s, i) => s.bot ? i : -1).filter(i => i >= 0).sort((a, b) => cost(a) - cost(b));
  if (!free.length) return -1;
  const seat = free[0];
  swap(room, seat, { bot: false, name: avatarName(look), avatar: look, seen: now, emoteAt: 0, missed: 0, timeBank: TIME_BANK }, now);
  if (g.street === 'idle' && !room.next) room.next = now + START_MS;
  return seat;
}

export function leave(room, seat, now) {
  if (!isHuman(room, seat)) return false;
  const others = room.seats.filter((s, i) => i !== seat);
  const taken = new Set(others.filter(s => s.bot).map(s => s.id));
  const worn = new Set(others.filter(s => !s.bot).map(s => s.avatar.head));
  const spare = BOTS.filter(b => !taken.has(b.id));
  const unworn = spare.filter(b => !worn.has(b.avatar.head));
  const pool = unworn.length ? unworn : spare;
  swap(room, seat, botSeat(pool[Math.floor(randOf(room)() * pool.length)]), now);
  return true;
}

// "This seat is still there." viewFor does it too.
export function touch(room, seat, now) {
  if (isHuman(room, seat)) room.seats[seat].seen = Math.max(room.seats[seat].seen, now);
}

export function act(room, seat, m, now) {
  const g = room.g;
  if (!isHuman(room, seat) || !live(g) || g.turn !== seat) return false;
  const type = m?.type;
  if (type !== 'fold' && type !== 'call' && type !== 'raise') return false;
  if (type === 'raise' && !options(g).canRaise) return false;
  touch(room, seat, now);
  room.seats[seat].missed = 0;
  move(room, seat, type, Number.isFinite(m.to) ? m.to : undefined, now);
  return true;
}

// 30 more seconds out of your time bank, on your own turn. Only once 30 seconds or less are left, so two
// presses in a row do not use up two.
const canExtend = (room, seat, now) => room.seats[seat].timeBank > 0 && now < room.deadline && room.deadline - now <= TURN_MS;
export function extend(room, seat, now) {
  const g = room.g;
  if (!isHuman(room, seat) || !live(g) || g.turn !== seat || !canExtend(room, seat, now)) return false;
  touch(room, seat, now);
  const s = room.seats[seat];
  s.missed = 0;
  s.timeBank--;
  room.deadline += EXTRA_MS;
  event(room, { type: 'time', seat, left: s.timeBank, deadline: room.deadline });
  room.version++;
  return true;
}

export function emote(room, seat, i, now) {
  if (!isHuman(room, seat) || !Number.isInteger(i) || i < 0 || i >= EMOTES.length) return false;
  if (now - room.seats[seat].emoteAt < EMOTE_MS) return false;
  room.seats[seat].emoteAt = now;
  room.seats[seat].missed = 0;
  event(room, { type: 'emote', seat, emote: i });
  room.version++;
  return true;
}

// Turns your own cards face up for everybody. Only between hands: after folding, after your beaten hand was
// mucked, or after winning without a showdown.
export function show(room, seat, now) {
  const g = room.g;
  if (!isHuman(room, seat) || g.street !== 'done') return false;
  const p = g.players[seat];
  if (!p.dealt || !p.cards.length || p.inherited || p.shown || (p.tabled && !p.folded)) return false; // no cards, or up already
  touch(room, seat, now);
  room.seats[seat].missed = 0;
  p.shown = true;
  event(room, { type: 'show', seats: [seat] });
  room.version++;
  return true;
}

// The person who made the table has sat down (they may have been reading its code): cards can be dealt.
export function sitDown(room, seat, now) {
  if (!isHuman(room, seat) || room.hold !== seat) return false;
  touch(room, seat, now);
  room.hold = -1;
  if (room.g.street === 'idle') room.next = now + START_MS;
  room.version++;
  return true;
}

// Gives away the chairs of people who let several turns in a row run out. The server calls it, so a forgotten page
// does not hold up the others or keep asking for ever. The practice game does not.
export function dropIdle(room, now) {
  let changed = false;
  room.seats.forEach((s, i) => { if (!s.bot && s.missed >= MAX_MISSED) changed = leave(room, i, now) || changed; });
  return changed;
}

// Does at most one thing that is due, so the players can watch it happen.
export function tick(room, now) {
  const gap = now - room.ticked;
  room.ticked = now;
  // A table with one person that nobody was running (screen off) does not punish them for it.
  const people = room.seats.filter(s => !s.bot);
  if (people.length === 1 && gap > SLEEP_MS) people[0].seen = now;

  let changed = false;
  for (let i = 0; i < SEATS; i++) {
    if (!room.seats[i].bot && now - room.seats[i].seen > SILENT_MS) changed = leave(room, i, now) || changed;
  }
  if (!humans(room)) return changed; // the owner of the room deletes it

  const g = room.g;
  if (!live(g)) {
    if (room.hold >= 0 || now < room.next) return changed;
    start(room, now);
  } else if (g.turn < 0) {
    if (now < room.next) return changed;
    street(room, now);
  } else if (room.seats[g.turn].bot) {
    if (now < room.next) return changed;
    computer(room, now);
  } else {
    if (now < room.deadline) return changed;
    room.seats[g.turn].missed++;
    move(room, g.turn, options(g).need ? 'fold' : 'call', undefined, now);
  }
  return true;
}

// The pot in layers while the hand runs: a new one above each all-in. Their amounts add up to the pot.
function potsSoFar(g) {
  const seats = liveSeats(g);
  const cuts = [...new Set(seats.filter(i => g.players[i].allIn).map(i => g.players[i].total))].sort((a, b) => a - b);
  cuts.push(Infinity);
  let prev = 0;
  return cuts.map((cut, k) => {
    const amount = g.players.reduce((a, p) => a + Math.max(0, Math.min(p.total, cut) - prev), k ? 0 : g.ante || 0);
    const eligible = seats.filter(i => !g.players[i].allIn || g.players[i].total >= cut);
    prev = cut;
    return { amount, eligible };
  }).filter(pot => pot.amount > 0);
}

// Everything seat `seat` is allowed to know. Never the deck or the burned cards, never another seat's hidden cards.
export function viewFor(room, seat, now) {
  touch(room, seat, now);
  const g = room.g, done = g.street === 'done', running = live(g), t = tourney(room);
  const copy = cards => cards.map(c => ({ r: c.r, s: c.s }));
  const seats = room.seats.map((s, i) => {
    const p = g.players[i];
    const dealt = !!p.dealt;
    const mine = i === seat && !s.bot && !p.inherited;
    // Face up for everybody: tabled by the rules (run-out or showdown), or by its owner after the hand.
    const shown = dealt && !!((p.tabled && !p.folded) || (done && p.shown));
    const mucked = done && dealt && !!p.mucked && !shown;
    return {
      seat: i, name: s.name, avatar: { ...s.avatar }, bot: s.bot, chips: p.chips,
      bet: done ? 0 : p.bet, folded: dealt && p.folded, allIn: p.allIn, inHand: dealt,
      hasCards: dealt && ((!p.folded && !mucked) || shown), shown,
      cards: dealt && p.cards.length && (mine || shown) ? copy(p.cards) : null,
      last: p.last,
      mucked, hand: shown && g.board.length >= 3 ? nameOf(g, p) : '',
      out: t && !!p.out, place: p.place || null, timeBank: s.timeBank
    };
  });
  const yours = isHuman(room, seat) && running && g.turn === seat;
  const result = done ? {
    pot: g.result.pot, seats: g.result.seats.slice(), names: g.result.names.slice(), hand: g.result.hand,
    showdown: g.result.showdown, pots: structuredClone(g.result.pots), amounts: g.result.amounts.slice(),
    refund: g.refund ? { seat: g.refund.seat, amount: g.refund.amount } : null
  } : null;
  let nextLevel = null;
  if (t && g.level < g.blinds.length) {
    const next = levelAt(g.blinds, g.level * HANDS_PER_LEVEL + 1);
    nextLevel = { smallBlind: next.small, bigBlind: next.big, ante: next.ante, handsLeft: g.level * HANDS_PER_LEVEL - g.hands };
  }
  return {
    code: room.code, version: room.version, public: room.public, you: seat,
    phase: g.street === 'idle' ? 'waiting' : g.street,
    seats, board: copy(g.board),
    pot: done ? g.result.pot : chipsIn(g),
    dealer: g.dealer, turn: running ? g.turn : -1, deadline: room.deadline, now,
    smallBlind: g.small, bigBlind: g.big,
    options: yours ? { ...options(g), canTime: canExtend(room, seat, now) } : null,
    result,
    events: room.events.map(e => structuredClone(e)),
    format: room.format, handNumber: g.hands, level: g.level, ante: g.anteSize, nextLevel,
    shotClock: room.timed, waitingForHost: room.hold >= 0,
    smallBlindSeat: g.sb ?? -1, bigBlindSeat: g.bb ?? -1,
    currentBet: running ? g.toCall : 0, runout: running && g.runout,
    pots: done ? result.pots.map(({ amount, eligible }) => ({ amount, eligible: eligible.slice() })) : running ? potsSoFar(g) : [],
    timeBank: isHuman(room, seat) ? room.seats[seat].timeBank : 0,
    tournament: t ? {
      number: room.games, players: SEATS, left: g.players.filter(p => !p.out).length,
      places: room.places.map(x => ({ ...x })), winner: room.champion ? { ...room.champion } : null
    } : null
  };
}
