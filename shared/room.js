// One poker table: seats, turns, timers, computer players, what the dealer does and what each seat may see.
// No screen, network or clock code. Time comes in as `now` (ms). The room is plain data, so JSON can save it.
import {
  createGame, startHand, dealOrder, options, act as play, foldSeat, deal, botMove, best, handName,
  levelAt, HANDS_PER_LEVEL, TOURNAMENT_LEVELS
} from './poker.js';
import { BOTS, EMOTES, cleanAvatar, avatarName } from './catalog.js';

// The table sizes there are: 6-max (the usual one) and 9-max. A room knows its own: room.seats.length.
export const SEAT_CHOICES = [6, 9], SEATS = SEAT_CHOICES[0];
export const cleanSeats = n => SEAT_CHOICES.includes(n) ? n : SEATS;
export const STACK = 2000, TOURNAMENT_STACK = 3000, SMALL = 10, BIG = 20; // STACK: the cash buy-in
// The games there are. A turbo is a tournament for nine that is over in about ten minutes.
export const FORMATS = {
  cash: { stack: STACK },
  tournament: { stack: TOURNAMENT_STACK, perLevel: HANDS_PER_LEVEL },
  turbo: { stack: 1000, perLevel: 3, seats: 9 }
};
export const START_MS = 2500, STREET_MS = 1500, RUNOUT_MS = 3500, NEXT_MS = 6000, WINNER_MS = 15000;
// The end of a hand is watched: every hand shown down is turned up in turn and every pot has its own moment on the
// screen (js/scene.js). The wait for the next hand is made of those. After an all-in the last card is
// still being turned, slowly; and before the first card of a run-out the hands are turned up one by one.
export const HAND_UP_MS = 700, POT_MS = 3000, LAST_CARD_MS = 2500, LOOK_MS = 2500, REVEAL_MS = 500;
export const overMs = (g, fast) => {
  const r = g.result, pots = r.pots.length * POT_MS;
  if (g.runout && r.showdown) return LAST_CARD_MS + pots + LOOK_MS;
  const shown = r.showdown ? r.order.length * HAND_UP_MS + pots + LOOK_MS : 0;
  return Math.max(fast ? FAST_NEXT_MS : NEXT_MS, shown);
};
export const TURN_MS = 30000, EXTRA_MS = 30000, TIME_BANK = 4, SILENT_MS = 45000, EMOTE_MS = 2000;
// Somebody who says nothing for SILENT_MS, or lets MAX_MISSED turns run out, sits out: the chair and the chips stay
// theirs for AWAY_MS. While sitting out, a turn of theirs takes AWAY_ACT_MS.
export const AWAY_MS = 600000, AWAY_ACT_MS = 1000;
export const HOLD_MS = 4000, HOLD_MAX_MS = 8000; // how much later the next hand may be made to start
// Somebody who has stopped answering (let a turn run out, or has not been heard from for QUIET_MS) gets less time.
export const SHORT_TURN_MS = 10000, QUIET_MS = 12000;
// Once no person who is there holds live cards, the rest of the hand moves briskly: a computer's turn, a street,
// and the wait for the next hand. (A run-out after an all-in keeps its pauses: it is worth watching.)
export const FAST_THINK_MS = 500, FAST_STREET_MS = 1000, FAST_NEXT_MS = 3500;
// A table without a shot clock (practice) still has a deadline, a day away: clients tell turns apart by it.
export const NO_CLOCK_MS = 86400000;
const SLEEP_MS = 15000, KEEP_EVENTS = 60, MAX_MISSED = 3;
const NEW_NAME_MS = 10000; // how soon a seat may change the name it signs its movements with

// 'cash': blinds 10/20, broke players buy in again. 'tournament' and 'turbo': rising blinds, no rebuys, one winner.
export const cleanFormat = f => f === 'tournament' || f === 'turbo' ? f : 'cash';
export const tableSize = (format, seats) => FORMATS[cleanFormat(format)].seats || cleanSeats(seats);
const tourney = room => room.format !== 'cash';

// Real randomness by default. A test (or the practice game) may give its own.
const cryptoRand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
const rands = new WeakMap();
export const setRand = (room, rand) => { rands.set(room, rand); };
const randOf = room => rands.get(room) || cryptoRand;

export const humans = room => room.seats.filter(s => !s.bot).length;
const isHuman = (room, seat) => Number.isInteger(seat) && seat >= 0 && seat < room.seats.length && !room.seats[seat].bot;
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

// format: 'cash' or 'tournament'. timed: people have a shot clock; the server asks for it, the practice game does
// not, so a learner is never folded for thinking. seats: 6 or 9 (a turbo is always 9).
export function newRoom(code, isPublic, rand, now, format, timed, seats) {
  const size = tableSize(format, seats), { stack, perLevel } = FORMATS[cleanFormat(format)];
  const room = {
    code, public: !!isPublic, format: cleanFormat(format), size, version: 1, n: 0, events: [], seats: [], next: 0, deadline: 0,
    ticked: now, g: null, level: 1, gathered: -1, revealed: false, games: 1, places: [], champion: null,
    timed: !!timed, hold: -1 // hold: the seat whose arrival the table is waiting for before the first hand
  };
  if (rand) rands.set(room, rand);
  // Every chair starts with a computer player. With more chairs than characters one of them is there twice until
  // the first person sits down, and takes that chair.
  const cast = shuffled(BOTS, randOf(room));
  room.seats = Array.from({ length: size }, (s, i) => botSeat(cast[i % cast.length]));
  room.g = createGame(room.seats.map(s => s.name), stack, undefined, tourney(room) ? TOURNAMENT_LEVELS : [SMALL], perLevel);
  delete room.g.rand; // functions do not survive JSON
  return room;
}

function event(room, e) {
  room.events.push({ n: ++room.n, ...e });
  if (room.events.length > KEEP_EVENTS) room.events.splice(0, room.events.length - KEEP_EVENTS);
}

// Somebody is at the table, and nobody who is there holds live cards (folded, not dealt in, or knocked out).
const brisk = room => room.seats.some(s => !s.bot && !s.away) && room.seats.every((s, i) => {
  const p = room.g.players[i];
  return s.bot || s.away || !p.dealt || p.folded || p.inherited;
});

// Sets the clock for whatever happens next.
function schedule(room, now, revealing = false) {
  const g = room.g, fast = brisk(room);
  // Every turn has its own number. A page may send it back with its move, so that a late one is refused.
  const turn = live(g) && g.turn >= 0 ? `${g.hands} ${g.street} ${g.turn}` : '';
  if (turn && turn !== room.turnOf) room.turnNo = (room.turnNo || 0) + 1;
  room.turnOf = turn;
  room.next = 0;
  room.deadline = 0;
  room.since = now;
  if (g.street === 'idle') room.next = now + START_MS;
  else if (g.street === 'done') room.next = now + (room.champion ? WINNER_MS : overMs(g, fast));
  else if (g.turn < 0) room.next = now + (g.runout ? RUNOUT_MS + (revealing ? Math.max(0, liveSeats(g).length - 2) * REVEAL_MS : 0) : fast ? FAST_STREET_MS : STREET_MS);
  else if (room.seats[g.turn].away) room.next = now + AWAY_ACT_MS;
  else if (!room.seats[g.turn].bot) {
    const s = room.seats[g.turn], quiet = s.missed > 0 && s.returned !== 1 || now - s.seen > QUIET_MS;
    room.deadline = now + (!room.timed ? NO_CLOCK_MS : quiet ? SHORT_TURN_MS : TURN_MS);
  } else if (fast) room.next = now + FAST_THINK_MS;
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
  const revealing = g.runout && g.street !== 'done' && !room.revealed;
  if (revealing) {
    room.revealed = true;
    event(room, { type: 'show', seats: liveSeats(g), reason: 'allin' });
  }
  if (g.street === 'done') handOver(room);
  schedule(room, now, revealing);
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
  g.players.forEach(p => Object.assign(p, { chips: FORMATS[room.format].stack, out: false, place: null }));
  room.seats.forEach(s => { s.timeBank = TIME_BANK; delete s.left; });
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
    if (!g.hands) event(room, { type: 'tournament', number: room.games, stack: FORMATS[room.format].stack });
  } else {
    g.players.forEach((p, i) => {
      if (p.chips > 0 || room.seats[i].away) return; // nothing changes for somebody who is not there
      p.chips = STACK;
      event(room, { type: 'rebuy', seat: i, amount: STACK });
    });
  }
  room.held = 0;
  room.seats.forEach(s => { if (s.wantsSkip) s.wantsSkip = false; });
  g.players.forEach((p, i) => { p.shown = false; p.inherited = false; p.held = false; p.sitting = !tourney(room) && !!room.seats[i].away; });
  startHand(g, randOf(room));
  room.gathered = -1;
  room.revealed = false;
  if (g.level !== room.level) {
    room.level = g.level;
    event(room, { type: 'level', level: g.level, smallBlind: g.small, bigBlind: g.big, ante: g.anteSize });
  }
  event(room, { type: 'hand', dealer: g.dealer, number: g.hands, sbSeat: g.sb, bbSeat: g.bb });
  if (g.sb >= 0) event(room, { type: 'blind', seat: g.sb, amount: g.posted.small, blind: 'small' });
  event(room, { type: 'blind', seat: g.bb, amount: g.posted.big, blind: 'big' });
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
  if (room.hold === seat) release(room, now); // whoever the table was waiting for has gone
  event(room, { type: 'join', seat });
  if (folded && g.turn < 0) settle(room, now); // the fold ended the hand or the betting
  else {
    if (`${g.street}/${g.turn}` !== was) schedule(room, now);
    room.version++;
  }
}

// A tournament that has begun and has no winner yet.
const running = room => tourney(room) && room.g.hands > 0 && !room.champion;

// Which computers' chairs a newcomer may have in a tournament under way. Leaving and coming back must never win chips:
// a chair somebody left is filled first (the poorest one), then the computer with the fewest chips. A chair that is
// left and out of chips is filled first at a public table; at a private one a friend who comes late may play.
// `spent`: this newcomer's address was knocked out here already, so only a chair that is out will do.
function lateChairs(room, free, spent) {
  const { players } = room.g, isOut = i => !!players[i].out;
  if (spent) return free.filter(isOut);
  const left = free.filter(i => room.seats[i].left && (room.public || !isOut(i)));
  const playing = free.filter(i => !isOut(i));
  return left.length ? left : playing.length ? playing : free;
}

export function join(room, avatar, now, spent = false) {
  const look = cleanAvatar(avatar), g = room.g, late = running(room);
  // Best chair to take: a character who is there twice; in a tournament one that still has chips; a computer that
  // is not playing this hand; then one wearing the same head.
  const twice = i => room.seats.some((s, j) => j !== i && s.id === room.seats[i].id);
  const cost = i => (twice(i) ? 0 : 8) + (tourney(room) && !room.champion && g.players[i].chips <= 0 ? 4 : 0) +
    (live(g) && !g.players[i].folded ? 2 : 0) + (room.seats[i].avatar.head === look.head ? 0 : 1);
  const chips = i => late ? g.players[i].chips + (live(g) ? g.players[i].total : 0) : 0;
  const bots = room.seats.map((s, i) => s.bot ? i : -1).filter(i => i >= 0);
  const free = (late ? lateChairs(room, bots, spent) : bots).sort((a, b) => chips(a) - chips(b) || cost(a) - cost(b));
  if (!free.length) return -1;
  const seat = free[0];
  const taken = new Set(room.seats.map(s => s.name)); // two people with the same head get a number
  let name = avatarName(look);
  for (let k = 2; taken.has(name); k++) name = `${avatarName(look)} ${k}`;
  swap(room, seat, { bot: false, name, avatar: look, seen: now, emoteAt: 0, missed: 0, timeBank: TIME_BANK }, now);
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
  const pool = unworn.length ? unworn : spare.length ? spare : BOTS; // none spare: nobody is left to see it
  const bot = botSeat(pool[Math.floor(randOf(room)() * pool.length)]);
  if (running(room)) bot.left = true; // see lateChairs
  swap(room, seat, bot, now);
  return true;
}

// "This seat is still there." viewFor does it too.
export function touch(room, seat, now) {
  if (isHuman(room, seat)) room.seats[seat].seen = Math.max(room.seats[seat].seen, now);
}

// The table was waiting for one person before the first hand; it no longer is.
function release(room, now) {
  room.hold = -1;
  if (room.g.street === 'idle') room.next = now + START_MS;
}

// Is there anything to deal? A cash table waits while every person is sitting out. A tournament under way goes on
// (that is how somebody who is not there gets blinded off), but a new one waits for a person.
function canDeal(room) {
  const g = room.g, present = room.seats.some(s => !s.bot && !s.away);
  if (tourney(room)) return present || (g.hands > 0 && !room.champion);
  return present && room.seats.filter(s => !s.away).length >= 2;
}

// Sitting out keeps the chair and the chips. At a cash table: no cards and no blinds until they are back. In a
// tournament the cards and blinds go on, and their hand is checked or folded for them.
// `idle`: because they let their turns run out. Somebody who keeps coming back only to let the next turn run out too
// loses the chair AWAY_MS after the first time (idleFrom); a move wipes that out.
function sitOut(room, seat, now, idle) {
  room.seats[seat].away = now;
  if (idle) room.seats[seat].idleFrom ||= now;
  event(room, { type: 'sitout', seat });
  if (room.hold === seat) release(room, now);
  if (live(room.g) && room.g.turn === seat) schedule(room, now);
  room.version++;
}

// Op 'back': "I'm back". Dealt in again from the next hand (in a tournament they never stopped being dealt).
// Turns they missed still count until they make a move. The first turn after coming back has the full clock (returned:
// 1); somebody who comes back again and again without a move (2) gets the short one.
export function back(room, seat, now) {
  if (!isHuman(room, seat)) return false;
  const s = room.seats[seat];
  touch(room, seat, now);
  if (!s.away) return true;
  const paused = !canDeal(room);
  s.away = 0;
  s.returned = s.returned ? 2 : 1;
  event(room, { type: 'back', seat });
  if (live(room.g)) {
    if (room.g.turn === seat) schedule(room, now);
  } else if (paused) room.next = now + START_MS;
  room.version++;
  return true;
}

export function act(room, seat, m, now) {
  const g = room.g;
  if (!isHuman(room, seat) || !live(g) || g.turn !== seat) return false;
  const type = m?.type;
  if (type !== 'fold' && type !== 'check' && type !== 'call' && type !== 'raise') return false;
  if (type === 'raise' && !options(g).canRaise) return false;
  // A move sent for an earlier turn (a slow link, a page that slept) is refused. A page that sends no number is believed.
  if (m.turn !== undefined && m.turn !== room.turnNo) return false;
  // 'check' never pays: if a bet came in while it was on its way, it is refused.
  if (type === 'check' && options(g).need) return false;
  back(room, seat, now); // somebody who makes a move is here
  Object.assign(room.seats[seat], { missed: 0, returned: 0, idleFrom: 0 });
  move(room, seat, type === 'check' ? 'call' : type, Number.isFinite(m.to) ? m.to : undefined, now);
  return true;
}

// Op 'time': 30 more seconds out of your time bank, on your own turn. Only once 30 seconds or less are left, so two
// presses in a row do not use up two.
const canExtend = (room, seat, now) => room.seats[seat].timeBank > 0 && now < room.deadline && room.deadline - now <= TURN_MS;
export function extend(room, seat, now) {
  const g = room.g;
  if (!isHuman(room, seat) || !live(g) || g.turn !== seat || !canExtend(room, seat, now)) return false;
  touch(room, seat, now);
  const s = room.seats[seat];
  s.timeBank--;
  room.deadline += EXTRA_MS;
  event(room, { type: 'time', seat, left: s.timeBank, deadline: room.deadline });
  room.version++;
  return true;
}

// The name a player's page signs its live movements with (js/live.js). The others get it from the table, so nobody
// can move another person's puppet. It goes with the chair when somebody else takes it.
export function nameLive(room, seat, id, now) {
  if (!isHuman(room, seat) || typeof id !== 'string' || !/^\w{1,32}$/.test(id) || room.seats[seat].liveId === id) return false;
  if (now - room.seats[seat].namedAt < NEW_NAME_MS) return false; // the page asks again with its next call
  room.seats[seat].liveId = id;
  if (now) room.seats[seat].namedAt = now;
  room.version++;
  return true;
}

export function emote(room, seat, i, now) {
  if (!isHuman(room, seat) || !Number.isInteger(i) || i < 0 || i >= EMOTES.length) return false;
  if (now - room.seats[seat].emoteAt < EMOTE_MS) return false;
  room.seats[seat].emoteAt = now;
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
  p.shown = true;
  event(room, { type: 'show', seats: [seat] });
  room.version++;
  return true;
}

// Op 'hold': a moment more before the next hand, to decide whether to show. Once a hand for each person who has
// cards to decide about, and never more than HOLD_MAX_MS for the table, so nobody can stall it.
export function linger(room, seat, now) {
  const g = room.g;
  if (!isHuman(room, seat) || g.street !== 'done' || !room.next) return false;
  const p = g.players[seat];
  if (!p.dealt || !p.cards.length || p.inherited || p.held || p.shown || (p.tabled && !p.folded)) return false;
  const more = Math.min(HOLD_MS, HOLD_MAX_MS - (room.held || 0));
  if (more <= 0) return false;
  touch(room, seat, now);
  p.held = true;
  room.held = (room.held || 0) + more;
  room.next += more;
  room.version++;
  return true;
}

// May the rest of this hand be skipped? Only when nothing in it waits on a person.
const skippable = room => room.g.street !== 'idle' && !room.champion && brisk(room);

// Op 'skip', "Next hand". When every person who is there has asked, the rest of the hand is played out at once (the
// same moves, without the waiting) and the next one dealt. A tournament that ends on the way stops on its winner.
export function skip(room, seat, now) {
  const g = room.g;
  if (!isHuman(room, seat) || room.seats[seat].away || !skippable(room)) return false;
  touch(room, seat, now);
  if (!room.seats[seat].wantsSkip) room.version++; // asking twice changes nothing
  room.seats[seat].wantsSkip = true;
  if (room.seats.some(s => !s.bot && !s.away && !s.wantsSkip)) return true; // waiting for the others
  while (live(g)) {
    if (g.turn < 0) street(room, now);
    else if (room.seats[g.turn].bot) computer(room, now);
    else move(room, g.turn, options(g).need ? 'fold' : 'call', undefined, now); // somebody sitting out
  }
  event(room, { type: 'skip' }); // tells the screen that what came before need not be played out
  if (!room.champion && canDeal(room)) start(room, now);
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

// Does at most one thing that is due, so the players can watch it happen.
export function tick(room, now) {
  const gap = now - room.ticked;
  room.ticked = now;
  // A table with one person that nobody was running (screen off) does not punish them for it.
  const people = room.seats.filter(s => !s.bot);
  if (people.length === 1 && gap > SLEEP_MS) {
    people[0].seen = now;
    if (people[0].away) people[0].away = now;
    if (people[0].idleFrom) people[0].idleFrom = now;
  }

  let changed = false;
  for (let i = 0; i < room.seats.length; i++) {
    const s = room.seats[i];
    if (s.bot) continue;
    // Sitting out for too long (a forgotten page is stopped by this too): a computer takes the chair.
    if (s.away && now - s.away >= AWAY_MS) changed = leave(room, i, now) || changed;
    else if (!s.away && now - s.seen > SILENT_MS) { sitOut(room, i, now); changed = true; }
  }
  if (!humans(room)) return changed; // the owner of the room deletes it

  const g = room.g;
  if (!live(g)) {
    if (room.hold >= 0 || now < room.next || !canDeal(room)) return changed;
    start(room, now);
  } else if (g.turn < 0) {
    if (now < room.next) return changed;
    street(room, now);
  } else if (room.seats[g.turn].bot) {
    if (now < room.next) return changed;
    computer(room, now);
  } else {
    const seat = g.turn, s = room.seats[seat];
    if (now < (s.away ? room.next : room.deadline)) return changed;
    const late = !s.away;
    move(room, seat, options(g).need ? 'fold' : 'call', undefined, now);
    if (late && ++s.missed >= MAX_MISSED) {
      if (s.idleFrom && now - s.idleFrom >= AWAY_MS) leave(room, seat, now);
      else sitOut(room, seat, now, true);
    }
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

// The time the player to act has, for the bar on their name plate. Not for a person at a table without a shot clock.
function turnSpan(room) {
  const g = room.g, s = live(g) && g.turn >= 0 && room.seats[g.turn], to = !s ? 0 : s.bot || s.away ? room.next : room.timed ? room.deadline : 0;
  return { turnFrom: to ? room.since || 0 : 0, turnTo: to };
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
      out: t && !!p.out, place: p.place || null, timeBank: s.timeBank, sittingOut: !!s.away, liveId: s.liveId || '',
      wantsSkip: !!s.wantsSkip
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
    const next = levelAt(g.blinds, g.level * g.perLevel + 1, g.perLevel);
    nextLevel = { smallBlind: next.small, bigBlind: next.big, ante: next.ante, handsLeft: g.level * g.perLevel - g.hands };
  }
  return {
    code: room.code, version: room.version, public: room.public, you: seat,
    phase: g.street === 'idle' ? 'waiting' : g.street,
    seats, board: copy(g.board),
    pot: done ? g.result.pot : chipsIn(g),
    // turnFrom, turnTo: the player to act has from then until then (a computer: until it will move). 0: nobody is timed.
    ...turnSpan(room),
    dealer: g.dealer, turn: running ? g.turn : -1, turnNo: room.turnNo || 0, deadline: room.deadline, now,
    smallBlind: g.small, bigBlind: g.big,
    options: yours ? { ...options(g), canTime: canExtend(room, seat, now) } : null,
    result,
    events: room.events.map(e => structuredClone(e)),
    format: room.format, handNumber: g.hands, level: g.level, ante: g.anteSize, nextLevel,
    shotClock: room.timed, waitingForHost: room.hold >= 0,
    sbSeat: g.sb ?? -1, bbSeat: g.bb ?? -1, // the blind buttons; sbSeat -1: dead small blind, nobody posts it
    currentBet: running ? g.toCall : 0, runout: running && g.runout,
    pots: done ? result.pots.map(({ amount, eligible }) => ({ amount, eligible: eligible.slice() })) : running ? potsSoFar(g) : [],
    timeBank: isHuman(room, seat) ? room.seats[seat].timeBank : 0,
    // While you sit out: when your chair is given away. 0: you are not sitting out.
    heldUntil: isHuman(room, seat) && room.seats[seat].away ? room.seats[seat].away + AWAY_MS : 0,
    // The table's channel for live movements, for the people sitting at it. The server makes it up; practice has none.
    live: isHuman(room, seat) ? room.live || null : null,
    // "Next hand" may be offered: nothing in this hand waits on a person, and you have not asked yet.
    canSkip: isHuman(room, seat) && !room.seats[seat].away && !room.seats[seat].wantsSkip && skippable(room),
    tournament: t ? {
      number: room.games, players: room.seats.length, left: g.players.filter(p => !p.out).length,
      places: room.places.map(x => ({ ...x })), winner: room.champion ? { ...room.champion } : null
    } : null
  };
}
