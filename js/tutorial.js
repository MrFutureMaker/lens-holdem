// The first lesson: three short practice hands on the real nine-seat table, with a see-through paw that shows each
// move and waits for you to copy it. See SPEC.md "Morning quality bar" and research/gameplay.md, change 7.
//   Hand 1: move your paw, peek, pick up, wave, knock to check, use the Check button, win with a pair.
//   Hand 2: call, raise with your chips, the others fold, you win.
//   Hand 3: bad cards: fold them, Skip hand, then "Make my puppet" or "Play now".
// The hands are dealt on purpose at a throwaway table that lives in this page: no server, no real chips.
//
// createTutorial({root, scene, hands, buildHand, avatar, sound, onDone, Room, rand}) -> t
//   root: the #table element. scene(), hands(), avatar(): getters (they may not exist yet, or ever).
//   buildHand: the same one hands.js gets; its paws are the ghost. onDone({why, next}): why 'finished' | 'skipped'
//   | 'stopped', next 'puppet' | 'play'.
//   t.start() -> a session shaped like js/session.js's: show its views with scene, hands and ui as for practice.
//   t.stop(why, next)   t.active()   t.seen()   t.back()   t.action('wave')   t.ghost()   t.cardDamage()
//   t.cardStep(): the lesson is teaching your cards just now: swipes and pinches are the paw's, not the buttons'.
// Make this before createHands(): the key listener below has to hear Back and Enter first, and the old first-time
// card in hands.js is retired here.
import { BOARD, TABLE, seatPlaces, PAW_OUT } from './tableshape.js';
import { pawPlaces, sideSpots } from './pawrig.js';

export const SEEN = 'lens-holdem-tutorial';
const OLD_CARD = 'lens-holdem-taught';
const SEATS = 9;
const CARD_W = 0.118, CARD_H = 0.166, CHIP_R = 0.031, CHIP_H = 0.0104;   // as cards.js and chipstacks.js draw them
const HELD_Y = 380, HELD_D = 0.84;                                        // where hands.js holds your cards

const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, k) => a + (b - a) * k;
const ease = k => { const t = clamp(k); return t * t * (3 - 2 * t); };
const span = (t, a, b) => ease((t - a) / (b - a));
const keep = (key, value) => { try { localStorage.setItem(key, value); } catch (e) { /* storage blocked */ } };
const kept = key => { try { return localStorage.getItem(key); } catch (e) { return null; } };

// ====================================================================== the three hands

// "Qs" -> {r: 12, s: 0}, as shared/poker.js writes cards (suits ♠♥♦♣)
export const cards = text => text.split(' ').map(c => ({ r: '..23456789TJQKA'.indexOf(c[0]), s: 'shdc'.indexOf(c[1]) }));

// Seats are counted from you, going round (0 is you). `dealer` is where the button lies. Each street lists who acts
// and how, in turn order; for you it is the one move the lesson takes, or 'auto' (done for you, to save time).
export const LESSONS = [
  {
    dealer: 7,                                                            // you are the big blind
    cards: { 0: 'Qs Qh', 2: 'Ac Kd', 5: 'Jd Td' }, board: '9c 4d 2s 7h 3c',
    script: {
      preflop: [[1, 'fold'], [2, 'call'], [3, 'fold'], [4, 'fold'], [5, 'call'], [6, 'fold'], [7, 'fold'], [8, 'fold'], [0, 'check']],
      flop: [[0, 'check'], [2, 'check'], [5, 'check']],
      turn: [[0, 'auto'], [2, 'check'], [5, 'check']],
      river: [[0, 'auto'], [2, 'check'], [5, 'check']]
    }
  },
  {
    dealer: 6,                                                            // you act first
    cards: { 0: 'As Ks', 2: 'Qd Jc', 8: '8h 8c' }, board: 'Ad 7c 2h 9s 4c',
    script: {
      preflop: [[0, 'call'], [1, 'fold'], [2, 'call'], [3, 'fold'], [4, 'fold'], [5, 'fold'], [6, 'fold'], [7, 'fold'], [8, 'check']],
      flop: [[8, 'check'], [0, 'raise'], [2, 'fold'], [8, 'fold']]
    }
  },
  {
    dealer: 5,                                                            // the seat on your right raises first
    cards: { 0: '7c 2d', 1: 'Kd Qd', 8: 'Ah Ac' }, board: 'Ks 9h 4c Js 6d',
    script: {
      preflop: [[8, ['raise', 60]], [0, 'fold'], [1, 'call'], [2, 'fold'], [3, 'fold'], [4, 'fold'], [5, 'fold'], [6, 'fold'], [7, 'fold']],
      flop: [[8, 'check'], [1, 'check']], turn: [[8, 'check'], [1, 'check']], river: [[8, 'check'], [1, 'check']]
    }
  }
];

const DEAL_MS = 4200, STREET_MS = 1500, THINK = { fold: 420, check: 700, call: 800, raise: 1100 };

// The practice table: the real rules (shared/room.js), with chosen cards and computers that follow the script.
export function createLessonTable(Room, { avatar, rand, now = 0, code = 'LSN1' } = {}) {
  let seed = 11;
  const random = rand || (() => ((seed = (seed * 16807) % 2147483647) / 2147483647));
  const room = Room.newRoom(code, false, random, now, 'cash', false, SEATS);
  const seat = Room.join(room, avatar, now);
  const n = room.seats.length;
  const from = s => (s - seat + n) % n, at = k => (seat + k) % n;
  const moves = [];                                       // yours: {hand, street, type, by: 'you' | 'auto'}
  let hand = 0, script = null, due = 0, dealtAt = 0, quick = false, held = false;

  const g = () => room.g;
  const live = () => g().street !== 'idle' && g().street !== 'done';
  const need = () => Math.max(0, g().toCall - g().players[g().turn].bet);
  const next = () => (g().turn >= 0 ? script?.[g().street]?.[0] : null);

  function rig(lesson) {
    const used = new Set(), key = c => c.r * 4 + c.s;
    const take = list => { list.forEach(c => used.add(key(c))); return list; };
    const hole = Object.entries(lesson.cards).map(([k, text]) => [at(Number(k)), take(cards(text))]);
    const board = take(cards(lesson.board));
    const spare = [];
    for (let r = 2; r <= 14; r++) for (let s = 0; s < 4; s++) if (!used.has(r * 4 + s)) spare.push({ r, s });
    for (let i = spare.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [spare[i], spare[j]] = [spare[j], spare[i]];
    }
    const named = new Map(hole);
    g().players.forEach((p, i) => { if (p.dealt) p.cards = named.has(i) ? named.get(i) : [spare.pop(), spare.pop()]; });
    const burn = () => spare.pop();
    // dealt from the end: burn, three, burn, one, burn, one
    g().deck = [...spare.slice(0, 20), board[4], burn(), board[3], burn(), board[2], board[1], board[0], burn()];
  }

  // Deals lesson hand k (1, 2 or 3). The hand before must be over.
  function start(k, t) {
    if (live()) return false;
    const lesson = LESSONS[k - 1];
    hand = k;
    quick = held = false;
    script = structuredClone(lesson.script);
    delete g().bb;                                        // place the button by hand, as at a new table
    g().dealer = (at(lesson.dealer) + n - 1) % n;
    room.next = 0;
    Room.touch(room, seat, t);
    Room.tick(room, t);
    rig(lesson);
    dealtAt = due = t + DEAL_MS;
    return true;
  }

  // a move for any chair, through the same door a person's move goes
  function play(who, what, t) {
    const [type, to] = Array.isArray(what) ? what : [what];
    const chair = room.seats[who], bot = chair.bot;
    chair.bot = false;
    const ok = Room.act(room, who, { type: type === 'check' && need() ? 'call' : type, to }, t);
    chair.bot = bot;
    return ok;
  }

  // The one move the lesson wants from you now: 'check', 'call', 'raise', 'fold', or null.
  function expected() {
    if (!live() || g().turn !== seat) return null;
    const head = next();
    return head && head[0] === 0 && head[1] !== 'auto' ? head[1] : null;
  }

  function mine(type, to, by, t) {
    const street = g().street;
    if (!play(seat, type === 'raise' ? ['raise', to] : type, t)) return false;
    if (script[street]?.[0]?.[0] === 0) script[street].shift();
    moves.push({ hand, street, type, by });
    due = t + (quick ? 0 : THINK.check);
    return true;
  }

  // Your move. Only the one the lesson is waiting for is taken, so a slip cannot spoil the lesson.
  function act(move, t) {
    const want = expected();
    if (!want) return false;
    let type = move?.type;
    if (type === 'check' && need()) return false;
    if (type === 'call' && !need()) type = 'check';
    if (type !== want) return false;
    return mine(type, move.to, 'you', t);
  }

  // "Do it for me"
  function force(t) {
    const want = expected();
    if (!want) return false;
    const o = g().players[seat];
    return mine(want, want === 'raise' ? Math.min(g().toCall + g().minRaise, o.bet + o.chips) : undefined, 'auto', t);
  }

  // Does at most one thing that is due, so it can be watched.
  function tick(t) {
    if (!live() || held || t < due) return false;
    if (g().turn < 0) {                                    // the dealer turns the next cards
      room.next = 0;
      Room.touch(room, seat, t);
      Room.tick(room, t);
      due = t + (quick ? 0 : STREET_MS);
      return true;
    }
    const who = g().turn, k = from(who), head = next();
    if (k === 0) {
      if (head?.[1] === 'auto' || quick) return mine(need() ? 'fold' : 'check', undefined, 'auto', t);
      return false;                                        // your turn waits for you, however long
    }
    const what = head && head[0] === k ? script[g().street].shift()[1] : need() ? 'fold' : 'check';
    play(who, what, t);
    const after = next(), kind = after ? (Array.isArray(after[1]) ? after[1][0] : after[1]) : 'check';
    due = t + (quick ? 0 : THINK[kind] || THINK.check);
    return true;
  }

  return {
    room, seat, moves, start, act, force, tick, expected,
    rush() { quick = true; held = false; due = 0; },     // "Skip hand": play it out at once
    wait() { held = true; },                             // ...until then the others wait
    get hand() { return hand; },
    dealt: t => hand > 0 && t >= dealtAt,
    over: () => (hand > 0 && g().street === 'done' ? hand : 0),
    view(t) {
      const view = Room.viewFor(room, seat, t);
      view.lesson = true;                                  // no card damage at this table (see cardDamage)
      return view;
    }
  };
}

// The same shape as createSession() in session.js, so the game shows it like any practice table.
export function lessonSession(Room, table, { clock = () => performance.now(), every = 200 } = {}) {
  const viewers = new Set();
  let last = null, stamp = '';
  const publish = force => {
    const { room } = table, key = `${room.n}|${room.g.turn}|${room.g.street}`;
    if (!force && key === stamp) return;
    stamp = key;
    last = table.view(clock());
    viewers.forEach(cb => cb(last));
  };
  const timer = setInterval(() => {
    if (globalThis.document?.hidden) return;
    table.tick(clock());
    publish();
  }, every);
  const done = ok => { publish(true); return Promise.resolve(!!ok); };
  return {
    code: table.room.code, seat: table.seat, mode: 'practice', lesson: true,
    onView(cb) { viewers.add(cb); if (last) cb(last); },
    onStatus() {},
    act: move => done(table.act(move, clock())),
    show: () => done(Room.show(table.room, table.seat, clock())),
    back: () => done(true),
    skip: () => {                                          // "Skip hand": the rest of this one, at once
      table.rush();
      for (let i = 0; i < 60 && table.tick(clock()); i++);
      return done(true);
    },
    emote: i => done(Room.emote(table.room, table.seat, i, clock())),
    hold() {},
    refresh: () => publish(true),
    leave() { clearInterval(timer); viewers.clear(); return Promise.resolve(true); }
  };
}

// ====================================================================== the steps

// card: something you do with your paws that is not a move (moved on by itself after `patience`).
// move: [street, move] the lesson waits for. choice: it waits for a button of its own.
export const STEPS = [
  // swiped: the game lighting your Call button when your turn comes is not you moving
  { id: 'move', hand: 1, card: true, patience: 35000, praise: 'That is your paw!', done: (o, s) => o.swiped !== false && (o.sel !== s.sel || o.focus !== s.focus) },
  { id: 'peek', hand: 1, card: true, patience: 35000, praise: 'Only you can see them', done: o => o.cards === 'peek' || o.cards === 'held' },
  { id: 'pickup', hand: 1, card: true, patience: 35000, praise: 'Got them!', done: o => o.cards === 'held' },
  { id: 'wave', hand: 1, card: true, patience: 25000, praise: 'Great wave!', done: o => o.waved },
  { id: 'knock', hand: 1, move: ['preflop', 'check'], praise: 'Knock knock. Checked!' },
  { id: 'knock2', hand: 1, move: ['flop', 'check'], praise: 'Checked again!' },
  { id: 'watch1', hand: 1, watch: true, hold: 4200, praise: 'Your two queens win!', done: o => o.over === 1 },
  { id: 'call', hand: 2, move: ['preflop', 'call'], praise: 'Called!' },
  { id: 'raise', hand: 2, move: ['flop', 'raise'], praise: 'Big bet!' },
  { id: 'watch2', hand: 2, watch: true, hold: 3800, praise: 'They folded. You win!', done: o => o.over === 2 },
  { id: 'fold', hand: 3, move: ['preflop', 'fold'], praise: 'Folded. Smart move.' },
  { id: 'next', hand: 3, choice: [['next', 'Skip hand']], done: o => o.over === 3, praise: 'On to the next one!' },
  { id: 'end', hand: 3, choice: [['puppet', 'Make my puppet'], ['play', 'Play now']] }
];

// What to say, which wrist picture to draw beside it, and what the ghost paw does: {text, icon, ghost}.
export function wording(id, o) {
  const say = (text, icon, ghost = null) => ({ text, icon, ghost });
  const cardsBack = () => say('Swipe back to your cards', 'swipe', 'goto-cards');
  const wait = text => say(text, 'watch');
  if (id === 'raise' && o.raising) return say('Pinch an amount', 'press', 'press');   // the game's four amounts are up
  // Your real hand: a quick pinch never bets or says yes, so the lines that ask for one say what does work
  if (o.camera && o.paws && o.myTurn) {
    if (id === 'raise' && o.chips === 'confirm') return say('All in! Hold a pinch: yes', 'pinch');
    // ...and an open hand cannot carry your paw off while it holds your cards up: they go down first
    if (['knock', 'knock2', 'call', 'raise'].includes(id) && o.cards === 'held') return say('Pinch, pull cards down', 'drag');
  }
  if (!o.paws) {                                           // Buttons setting, or no paws on this device
    const press = { knock: 'Press Check', knock2: 'Press Check again', call: 'Press Call', raise: 'Press Raise', fold: 'Press Fold' };
    if (press[id]) return o.myTurn ? say(press[id], 'press', 'press') : wait('Watch the others first');
  }
  if (o.keys === false) {                                  // swipes and pinches belong to the game's row of buttons
    const tap = (text, icon = 'press') => say(text, icon, 'press');
    switch (id) {
      case 'move': return say('Swipe: move along buttons', 'swipe');
      case 'peek': return o.sel !== 'cards' ? say('Swipe up to your cards', 'up', 'goto-cards') : say('Pinch, lift a little: peek', 'drag', 'peek');
      case 'pickup': return say('Swipe up to pick them up', 'up', 'pickup');
      case 'wave': return o.cards !== 'held' ? say('Swipe up to pick them up', 'up', 'pickup') : say('Pinch, hold and wave them', 'wave', 'wave');
      case 'knock': return tap('Knock: pinch on Check', 'pinch');
      case 'knock2': return tap('Easy way: pinch Check');
      case 'call': if (o.myTurn && o.drag !== 'chips') return tap('Easy way: pinch Call'); break;
      case 'raise':
        if (!o.myTurn) break;
        if (o.drag === 'chips') return say('Pull: more. Push: bet', 'drag', 'raise');
        if (o.sel !== 'chips') return say('Swipe down to your chips', 'down', 'goto-chips');
        return say('Pull chips back, push up', 'drag', 'raise');
      case 'fold':
        if (!o.myTurn) break;
        if (o.cards === 'askFold') return tap('Pinch to fold them', 'pinch');
        if (o.drag === 'cards') return say('Fast up, then let go!', 'drag', 'throw');
        return say('Flick them up, or Fold', 'drag', 'throw');
    }
  }
  switch (id) {
    case 'move': return say('Swipe left or right', 'swipe', 'move');
    case 'peek':
      if (o.sel !== 'cards') return cardsBack();
      return o.drag === 'cards' ? say('Up: closer to your eyes', 'drag', 'peek') : say('Pinch and lift: look', 'drag', 'peek');
    case 'pickup': return o.sel !== 'cards' ? cardsBack() : say('Pinch, lift them up close', 'drag', 'pickup');
    case 'wave':
      if (o.sel !== 'cards') return cardsBack();
      return say('Pinch, hold and wave them', 'wave', 'wave');
    case 'knock':
      if (!o.myTurn) return wait('Watch the others first');
      if (o.sel === 'check') return say('Pinch to check', 'pinch', 'press');
      if (o.sel !== 'felt') return say('Free! Swipe to the felt', 'swipe', 'goto-felt');
      return say('Pinch twice: knock, knock', 'pinch2', 'knock');
    case 'knock2':
      if (!o.myTurn) return wait('Watch the next cards');
      if (o.sel === 'check') return say('Pinch to check', 'pinch', 'press');
      // (not for your real hand: up takes it away from the buttons)
      if (o.button && o.sel === 'felt' && !o.camera) return say('Easy way: swipe up', 'up', 'goto-button');
      return o.sel !== 'felt' ? say('Still free: go to felt', 'swipe', 'goto-felt') : say('Knock twice again', 'pinch2', 'knock');
    case 'watch1': return wait('Watch the last two cards');
    case 'call':
      if (!o.myTurn) return wait('New hand: ace and king!');
      if (o.drag === 'chips') return say('Push over the line', 'drag', 'push');
      if (o.sel !== 'chips') return say('Call: swipe to chips', 'swipe', 'goto-chips');
      return o.camera ? say(`Pinch, push to call ${o.need || 20}`, 'drag', 'push') : say(`Pinch to call ${o.need || 20}`, 'pinch', 'push');
    case 'raise':
      if (!o.myTurn) return wait('Nice! Wait for the flop');
      if (o.chips === 'confirm') return say('All in! Pinch to say yes', 'pinch');
      if (o.drag === 'chips') return say('Pull: more. Push: bet', 'drag', 'raise');
      if (o.chips === 'hold') return say('Pinch to push them in', 'pinch', 'raise');
      if (o.sel !== 'chips') return say('Aces! Swipe to chips', 'swipe', 'goto-chips');
      return say('Pull back, then push up', 'drag', 'raise');
    case 'watch2': return wait('Watch them decide');
    case 'fold':
      if (!o.myTurn) return wait('Seven-two: worst cards');
      if (o.cards === 'askFold') return say('Pinch to fold them', 'pinch', 'throw');
      if (o.drag === 'cards') return say('Fast up, then let go!', 'drag', 'throw');
      if (o.sel !== 'cards') return say('Swipe back to your cards', 'swipe', 'goto-cards');
      return say('Flick them up to fold', 'drag', 'throw');
    case 'next': return say('No waiting: Skip hand', 'press', 'press');
    case 'end': return say('You are ready!', 'done');
    default: return say('', 'watch');
  }
}

// Which step we are on. update(observation, time) -> what just happened: [{type: 'deal' | 'enter' | 'praise', ...}]
export function createCoach(steps = STEPS) {
  let i = -1, state = 'wait', since = 0, until = 0, snap = {}, hand = 0, praise = '';
  const enter = (k, o, t, out) => {
    i = k;
    const step = steps[i];
    state = 'doing';
    since = t;
    snap = { sel: o.sel, focus: o.focus };
    praise = '';
    if (step.hand !== hand) { hand = step.hand; state = 'deal'; out.push({ type: 'deal', hand }); }
    out.push({ type: 'enter', step });
  };
  const moved = (step, o) => o.moves.some(m => m.hand === step.hand && m.street === step.move[0] && m.type === step.move[1]);
  const finish = (step, t, out, words) => {
    state = 'praise';
    praise = words ?? step.praise ?? '';
    until = t + (step.hold || 1200);
    out.push({ type: 'praise', step, words: praise });
  };
  return {
    get step() { return steps[i] || null; },
    get state() { return state; },
    get praise() { return praise; },
    get hand() { return hand; },
    update(o, t) {
      const out = [];
      if (i < 0) { enter(0, o, t, out); return out; }
      const step = steps[i];
      if (state === 'deal') {                              // the cards are on their way
        if (o.hand !== step.hand || !o.dealt) return out;
        state = 'doing';
        since = t;
        snap = { sel: o.sel, focus: o.focus };
      }
      if (state === 'doing') {
        if (step.card && !o.paws) enter(i + 1, o, t, out);                        // nothing to do without paws
        else if (step.move ? moved(step, o) : step.done?.(o, snap)) finish(step, t, out);
        else if (step.patience && t - since > step.patience) finish(step, t, out, 'No problem. Moving on.');
      } else if (state === 'praise' && t >= until && i + 1 < steps.length) enter(i + 1, o, t, out);
      return out;
    },
    // a button of the step's own, "Do it for me", or the game saying so
    advance(o, t) {
      const out = [];
      if (i + 1 < steps.length) enter(i + 1, o, t, out);
      return out;
    },
    // time with a panel over the table does not count against you
    pause(ms) { since += ms; until += ms; }
  };
}

// A wave: the pinch held while the hand goes one way, back, and again. feed('down'|'move'|'up', x) -> true once.
export function waveDetector(min = 28) {
  let held = false, dir = 0, edge = 0, turns = 0;
  return (type, x) => {
    if (type === 'down') { held = true; dir = 0; edge = x; turns = 0; return false; }
    if (type === 'up') { held = false; return false; }
    if (!held) return false;
    if (!dir) { if (Math.abs(x - edge) > min) { dir = Math.sign(x - edge); edge = x; } return false; }
    if ((x - edge) * dir > 0) edge = x;
    else if ((edge - x) * dir > min) { dir = -dir; edge = x; if (++turns === 2) return true; }
    return false;
  };
}

// ====================================================================== the ghost paw's moves

// Spots on the table (metres), as scene.you.spots gives them; these are the values for your chair.
export const SPOTS = { top: TABLE.top, ...seatPlaces(SEATS)[0], pot: [0, -0.29] };
const placesOf = new WeakMap();                            // the paw's places (js/pawrig.js), worked out once a hand
function placesFor(spots, k) {
  const known = placesOf.get(spots) || placesOf.set(spots, []).get(spots);
  return known[k] ||= pawPlaces(sideSpots(spots, k));
}

export const GHOSTS = ['move', 'goto-cards', 'goto-chips', 'goto-felt', 'goto-button', 'peek', 'pickup', 'wave', 'knock', 'push', 'raise', 'throw', 'press'];
export const LOOP_MS = { move: 3600, wave: 2600, knock: 2000, throw: 2400, push: 2600, raise: 2800, pickup: 2600, peek: 2800, press: 1800 };

const fade = t => span(t, 0, 0.12) * (1 - span(t, 0.86, 1));
const mix = (a, b, k) => a.map((v, i) => lerp(v, b[i], k));
const paw = (k, wrist, tip, roll = 0, curl = 0.2, shape = {}) => ({ k, wrist, tip, roll, curl, shape });
const blend = (a, b, k) => ({
  k: a.k, roll: lerp(a.roll, b.roll, k), curl: lerp(a.curl, b.curl, k),
  wrist: mix(a.wrist, b.wrist, k), tip: mix(a.tip, b.tip, k),
  shape: Object.fromEntries(Object.keys({ ...a.shape, ...b.shape }).map(n => [n, lerp(a.shape[n] || 0, b.shape[n] || 0, k)]))
});

/**
 * One moment (t from 0 to 1) of a loop. Returns {alpha, paws, cards, chips, arrows, ripple}.
 * Places are [x, y, z] in the world (y above the felt is added here); `screen: true` marks [px, py, depth] instead,
 * for things held up in front of your eyes (scene.you.unproject turns them into world places).
 * k: the hand you play with, 1 right, 0 left. There is one ghost paw, as there is one of yours.
 */
export function ghostPose(kind, t, spots = SPOTS, k = 1) {
  const T = spots.top, [cx, cz] = spots.cards, [sx, sz] = spots.stack, [bx, bz] = spots.bet, [fx, fz] = sideSpots(spots, k).felt;
  const p = (x, y, z) => [x, T + y, z], s = k ? 1 : -1;
  // the same places hands.js takes your own paw to
  const at = placesFor(spots, k);
  const there = (place, roll, curl, shape) => paw(k, [...place.wrist], [...place.tip], roll, curl, shape);
  const over = (x, z, roll, curl, shape) => there(at.over(k, at.seen([x, z])), roll, curl, shape);
  const rest = () => {                                                    // beside your cards, on the rail
    const it = there(at.cards(k), -s * 0.2, 0.22);
    it.wrist[0] += s * PAW_OUT;
    it.tip[0] += s * PAW_OUT;
    return it;
  };
  const atChips = there(at.chips(k), -s * 0.2, 0.3);
  const atFelt = there(at.felt(k), 0, 0.4, { knock: 1 });
  const card = (x, y, z, more = {}) => ({ at: p(x, y, z), lift: 0, roll: 0, alpha: 1, ...more });
  const pair = (more = {}) => [card(cx - 0.044, 0.006, cz, { roll: 0.06, ...more }), card(cx + 0.044, 0.008, cz, { roll: -0.06, ...more })];
  const out = { alpha: fade(t), paws: [], cards: [], chips: null, arrows: [], ripple: null };

  if (kind === 'move' || kind.startsWith('goto-')) {
    let from, to, u = t, a = out.alpha;
    if (kind === 'move') {                                 // to the felt, then to the chips
      const half = t < 0.5 ? 0 : 1;
      u = (t * 2) % 1;
      a = fade(u);
      [from, to] = half ? [rest(), atChips] : [rest(), atFelt];
    } else if (kind === 'goto-chips') [from, to] = [rest(), atChips];
    else if (kind === 'goto-felt') [from, to] = [rest(), atFelt];
    else if (kind === 'goto-button') [from, to] = [rest(), there(at.button(k), -s * 0.35, 0.2)];
    else [from, to] = [atFelt, rest()];
    out.alpha = a;
    const now = blend(from, to, span(u, 0.2, 0.68));
    now.wrist[1] += Math.sin(Math.PI * span(u, 0.2, 0.68)) * 0.03;
    out.paws = [now];
    out.arrows = [{ from: from.tip, to: to.tip, bend: from.tip[0] < to.tip[0] ? -34 : 34 }];
    return out;
  }
  if (kind === 'peek') {
    const lifted = span(t, 0.24, 0.46) * (1 - span(t, 0.72, 0.86));
    const squeeze = over(cx + s * 0.16, cz + 0.11, -s * 0.4, 0.55, { hold2: 1 });
    out.paws = [blend(rest(), squeeze, lifted)];
    out.cards = pair({ lift: lifted * 1.05 });
    out.arrows = [{ from: p(cx, 0.01, cz + 0.085), to: p(cx, 0.14, cz + 0.045), bend: 0 }];
    return out;
  }
  if (kind === 'pickup' || kind === 'wave') {
    const up = kind === 'wave' ? 1 : span(t, 0.2, 0.62);
    const swing = kind === 'wave' ? Math.sin(t * Math.PI * 4) : 0;
    // both cards fanned, the one paw under the middle of them
    const held = paw(k, [300 + s * 74 + swing * 34, HELD_Y + 134, HELD_D], [300 + s * 22 + swing * 34, HELD_Y + 56, HELD_D - 0.02],
      -s * 0.55 + swing * 0.3, 0.55, { hold2: 1 });
    held.screen = true;
    out.paws = [{ ...held, from: rest(), up }];
    out.cards = [-1, 1].map(e => ({
      at: p(cx + e * 0.044, 0.008, cz), screen: [300 + e * 12 + swing * 34, HELD_Y - 6 - swing * e * 4, HELD_D + 0.02 - e * 0.004],
      up, lift: 0, roll: -e * 0.16 - swing * 0.22, alpha: 1
    }));
    out.arrows = kind === 'wave'
      ? [{ screen: true, from: [236, 336, 0], to: [364, 336, 0], bend: -20, both: true }]
      : [{ screen: true, from: [300 + s * 38, 382, 0], to: [300 + s * 38, 440, 0], bend: s * 14 }];
    return out;
  }
  if (kind === 'knock') {
    const hit = at => Math.max(0, 1 - Math.abs(t - at) / 0.09);
    const dip = Math.sin(hit(0.34) * Math.PI / 2) + Math.sin(hit(0.6) * Math.PI / 2);
    const now = blend(atFelt, atFelt, 0);
    now.wrist[1] += 0.035 - dip * 0.085;
    now.tip[1] += 0.02 - dip * 0.06;
    out.paws = [now];
    const since = t >= 0.6 ? t - 0.6 : t >= 0.34 ? t - 0.34 : -1;
    if (since >= 0 && since < 0.24) out.ripple = { at: p(fx, 0.004, fz), k: since / 0.24, n: t >= 0.6 ? 2 : 1 };
    return out;
  }
  if (kind === 'push' || kind === 'raise') {
    // well forward of your stack however near the bet spot lies, so the push can be seen
    const far = Math.min(bz, sz) - (kind === 'raise' ? 0.2 : 0.1);
    const more = kind === 'raise';                                   // pulled toward you for more, then pushed
    const back = more ? span(t, 0.18, 0.4) * (1 - span(t, 0.46, 0.7)) : 0;
    const go = more ? span(t, 0.46, 0.76) : span(t, 0.26, 0.66);
    const end = over(bx - 0.07 + s * 0.02, far, -s * 0.2, 0.3, { push: 1 });
    const pulled = over(sx + 0.01, sz + 0.13, -s * 0.2, 0.55);
    out.paws = [blend(blend(atChips, pulled, back), end, go)];
    out.chips = { at: p(lerp(sx + 0.01, bx - 0.07, go), 0.006 + Math.sin(Math.PI * go) * 0.03, lerp(sz - 0.03 + back * 0.13, far - 0.03, go)),
      count: more ? 4 + Math.round(6 * span(t, 0.2, 0.42)) : 4 };
    out.arrows = [{ from: p(sx + 0.05, 0.02, sz - 0.02), to: p(bx - 0.02, 0.02, far - 0.05), bend: -30 }];
    return out;
  }
  if (kind === 'throw') {
    const reach = span(t, 0.14, 0.3), flick = span(t, 0.34, 0.5), slide = span(t, 0.38, 0.8);
    const grab = over(cx + s * 0.1, cz + 0.07, -s * 0.3, 0.55);
    const away = over(cx + s * 0.06, cz - 0.22, -s * 0.15, 0.05, { open: 1 });
    out.paws = [blend(blend(rest(), grab, reach), away, flick)];
    out.cards = [-1, 1].map(e => card(cx + e * 0.044 + e * 0.02 * slide, 0.01 + Math.sin(Math.PI * slide) * 0.05,
      lerp(cz, 0.55 + e * 0.02, slide), { roll: -e * 0.06 + slide * 1.4 * e, alpha: 1 - span(t, 0.66, 0.84) }));
    out.arrows = [{ from: p(cx - s * 0.11, 0.02, cz - 0.02), to: p(cx - s * 0.1, 0.02, 0.56), bend: -s * 22 }];
    return out;
  }
  if (kind === 'press') {                                  // one pinch: the toes close and open, low and near you
    const shut = Math.sin(Math.PI * clamp((t - 0.3) / 0.36));
    const now = rest();
    now.curl = lerp(0.08, 1, shut);
    now.wrist[1] -= shut * 0.02;
    now.tip[1] -= shut * 0.03;
    out.paws = [now];
    if (t >= 0.48 && t < 0.72) out.ripple = { at: [...now.tip], k: (t - 0.48) / 0.24, n: '' };
    return out;
  }
  return out;
}

// ====================================================================== where the words go

const meets = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const area = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
export const overlapping = (rect, obstacles) => obstacles.filter(o => o && meets(rect, o));

// The bottom row first (all of it, or beside whatever buttons are in it). When that is taken, anywhere down the
// middle of the table that lies on nobody: the layout is searched, not assumed, so it may change under us.
export const SLOTS = [{ x: 6, w: 588 }, { x: 60, w: 534 }, { x: 6, w: 470 }, { x: 60, w: 424 }];
const THIN = SLOTS.length, MIDDLE = THIN + 1, WIDTHS = [240, 210, 180, 166], FLOOR = 598, ROW_TOP = 542;

/**
 * heightAt(width) -> how tall the card is at that width; keep: where it is now. Returns {x, y, w, h, slot}. Obstacles
 * of weight 20 and up (players, plates, buttons, your cards) are never covered while there is room anywhere else.
 * thin: the card as one line, fewer and fewer words: each () -> {w, h}. Tried when the bottom is taken.
 */
export function placeCard(heightAt, obstacles, keep = null, thin = []) {
  // between the players a little air is kept round the card
  const cost = (rect, hard) => {
    const m = rect.slot === MIDDLE ? 4 : 0, wide = { x: rect.x - m, y: rect.y - m, w: rect.w + 2 * m, h: rect.h + 2 * m };
    return obstacles.reduce((sum, o) => sum + (o && (o.weight >= 20) === hard ? area(wide, o) * (o.weight || 1) : 0), 0);
  };
  let best = null, least = Infinity;
  const weigh = rect => {
    const value = cost(rect, true) * 1e6 + cost(rect, false);
    if (value < least) { best = rect; least = value; }
    return value;
  };
  for (let i = 0; i < SLOTS.length; i++) {
    const s = SLOTS[i], h = heightAt(s.w);
    if (!weigh({ x: s.x, y: FLOOR - h, w: s.w, h, slot: i })) return best;
  }
  // The game's buttons have the bottom. One line that lies on nothing at all, no puppet, card or chip: just above
  // the buttons if it fits there, else higher up. Lying over the ghost paw's own path is the only thing forgiven.
  for (const list of [obstacles, obstacles.filter(o => o?.weight)]) {
    for (let v = 0; v < thin.length; v++) {
      const { w, h } = thin[v](), x = Math.round(300 - w / 2);
      const bare = y => !overlapping({ x, y, w, h }, list).length;
      if (keep?.slot === THIN && keep.v === v && bare(keep.y)) return { x, y: keep.y, w, h, slot: THIN, v };
      for (let y = ROW_TOP - 1 - h; y >= 2; y -= 1) if (bare(y)) return { x, y, w, h, slot: THIN, v };
    }
  }
  if (keep?.slot === MIDDLE) {                             // already between the players: stay while nobody is under it
    const h = heightAt(keep.w), same = { ...keep, h, y: Math.min(keep.y, FLOOR - h) };
    if (!cost(same, true)) return same;
  }
  for (const w of WIDTHS) {
    const h = heightAt(w);
    for (let y = 100; y <= FLOOR - h; y += 6) if (!weigh({ x: 300 - w / 2, y, w, h, slot: MIDDLE })) return best;
  }
  return best;
}

// ====================================================================== arrows that say what the words say

const ARROW = { swipe: [118, 26], up: [26, 70], down: [26, 70] };

// Somewhere for a flat arrow that lies on nothing: in the middle and low down first. null if there is no such place.
export function arrowSpot(icon, obstacles, keep = null) {
  if (!ARROW[icon]) return null;
  const [w, h] = ARROW[icon];
  const free = ([x, y]) => !overlapping({ x: x - w / 2, y: y - h / 2, w, h }, obstacles).length;
  if (keep && free(keep)) return keep;
  for (const dx of [0, -40, 40, -80, 80, -120, 120]) {
    for (let y = FLOOR - h / 2; y >= 40 + h / 2; y -= 2) if (free([300 + dx, y])) return [300 + dx, y];
  }
  return null;
}

// A swipe gets a flat two-headed arrow, "up" and "down" a straight one that way, a drag or a wave the paw's own path,
// and a pinch none at all. at: where the flat ones go, from arrowSpot.
export function matchArrows(icon, arrows, at) {
  if (icon === 'drag' || icon === 'wave') return arrows;
  if (!ARROW[icon] || !at) return [];
  const [x, y] = at, [dx, dy] = { swipe: [54, 0], up: [0, -30], down: [0, 30] }[icon];
  return [{ screen: true, from: [x - dx, y - dy, 0], to: [x + dx, y + dy, 0], bend: 0, both: icon === 'swipe' }];
}

// ====================================================================== pictures of what your fingers do

const PAD = (x, y, cls = '') => `<ellipse class="${cls}" cx="${x}" cy="${y}" rx="7" ry="10"/>`;
const HEAD = (d, cls = '') => `<path class="way ${cls}" d="${d}"/>`;
const ICONS = {
  swipe: `<path class="track" d="M9 24h30"/>${HEAD('M12 17l-7 7 7 7M36 17l7 7-7 7')}<circle class="nudge-x" cx="24" cy="24" r="6"/>`,
  up: `<path class="track" d="M24 39V9"/>${HEAD('M17 14l7-7 7 7')}<circle class="nudge-up" cx="24" cy="28" r="6"/>`,
  down: `<path class="track" d="M24 9v30"/>${HEAD('M17 34l7 7 7-7')}<circle class="nudge-down" cx="24" cy="20" r="6"/>`,
  pinch: `<circle class="ping" cx="24" cy="24" r="12"/>${PAD(13, 24, 'near-l')}${PAD(35, 24, 'near-r')}`,
  pinch2: `<circle class="ping twice" cx="24" cy="21" r="12"/>${PAD(13, 21, 'near-l twice')}${PAD(35, 21, 'near-r twice')}<text x="24" y="45">x2</text>`,
  drag: `<g class="slide-up">${PAD(17, 31)}${PAD(31, 31)}</g>${HEAD('M24 17V5M18 11l6-6 6 6')}`,
  wave: `<g class="slide-x">${PAD(17, 30)}${PAD(31, 30)}</g>${HEAD('M9 13c9-8 21-8 30 0M9 13l1-7M9 13l7 1M39 13l-1-7M39 13l-7 1')}`,
  press: `<rect class="key" x="6" y="26" width="36" height="16" rx="6"/><g class="slide-down">${PAD(24, 16)}</g>`,
  watch: `<path class="way" d="M5 24c10-14 28-14 38 0-10 14-28 14-38 0z"/><circle class="blink" cx="24" cy="24" r="7"/>`,
  done: `<circle class="seal" cx="24" cy="24" r="19"/><path class="tick" d="M14 25l7 7 14-15"/>`
};
const icon = name => `<svg viewBox="0 0 48 48" aria-hidden="true">${ICONS[name] || ''}</svg>`;

// ====================================================================== on screen

let current = null;                                        // the lesson that is running, for the listeners below
if (typeof window !== 'undefined') {
  addEventListener('keydown', e => current?.key(e), true);
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    addEventListener(type, e => current?.pointer(type === 'pointercancel' ? 'up' : type.slice(7), e.clientX), true);
  }
}

export function createTutorial({ root, scene = () => null, hands = () => null, buildHand = null, avatar = () => undefined,
  hand = () => 'right', camera = () => false,
  sound = {}, onDone = () => {}, Room = null, rand } = {}) {
  keep(OLD_CARD, '1');                                     // this lesson replaces the old first-time card in hands.js
  const sfx = name => { try { sound.play?.(name); } catch (e) { /* sound is optional */ } };
  const get = fn => { try { return typeof fn === 'function' ? fn() : fn; } catch (e) { return null; } };
  const side = () => get(hand) === 'left' ? 0 : 1;          // the hand you play with
  let run = null;                                          // everything of one running lesson

  // ------------------------------------------------------------------ the flat parts

  function build() {
    const node = (tag, cls, parent, text) => {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      if (text) el.textContent = text;
      parent?.append(el);
      return el;
    };
    const box = node('div', 'tutor', root);
    const ink = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    ink.setAttribute('class', 'tutor-ink');
    ink.setAttribute('viewBox', '0 0 600 600');
    box.append(ink);
    const layer = (tag, cls) => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
      el.setAttribute('class', cls);
      ink.append(el);
      return el;
    };
    const arrows = layer('g', 'arrows'), ripple = layer('g', 'ripple'), ring = layer('rect', 'easy off'), cheer = layer('circle', 'cheer off');
    ring.setAttribute('rx', 22);
    cheer.setAttribute('r', 30);
    const card = node('div', 'tutor-card', box);
    card.setAttribute('role', 'status');
    card.style.visibility = 'hidden';                      // until it has its words and place: else it flashes over your chips
    const pic = node('div', 'tutor-pic', card);
    const tag = node('div', 'tutor-tag', card);
    const line = node('div', 'tutor-line', card);
    const choices = node('div', 'tutor-choices', card);
    const skip = node('button', 'tutor-skip', card);
    skip.type = 'button';
    skip.tabIndex = -1;
    skip.innerHTML = '<b>Skip</b> <span>middle pinch</span>';
    skip.addEventListener('click', () => end('skipped', 'play'));
    const panel = node('div', 'tutor-panel hidden', box);
    node('h3', '', panel, 'Practice lesson');
    const picks = [['go', 'Keep going'], ['help', 'Do it for me'], ['skip', 'Skip lesson']].map(([id, text]) => {
      const b = node('button', 'tutor-button', panel, text);
      b.type = 'button';
      b.tabIndex = -1;
      b.dataset.tutor = id;
      b.addEventListener('click', () => choose(id));
      return b;
    });
    return { box, arrows, ripple, ring, cheer, card, pic, tag, line, choices, skip, panel, picks };
  }

  // ------------------------------------------------------------------ the ghost paw

  async function makeGhost(mine) {
    const table = get(scene);
    if (!table || !buildHand) return;
    const THREE = await import('three');
    const hand = await buildHand(get(avatar));
    if (run !== mine) return hand.dispose();
    // see-through ivory with a bright edge. One pass that writes depth: cheap, and the paw stays one clean shape
    const skin = () => {
      const m = new THREE.MeshPhongMaterial({ color: 0x000000, emissive: 0xffe3a6, specular: 0x000000, transparent: true, opacity: 0 });
      m.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>',
          'float rim = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 1.5);\n' +
          '  gl_FragColor = vec4(mix(totalEmissiveRadiance, vec3(1.0, 0.98, 0.93), rim), diffuseColor.a * (0.55 + 0.45 * rim));');
      };
      return m;
    };
    const material = skin(), disc = skin();
    const see = (mesh, mat) => {
      mesh.material = mat;
      mesh.renderOrder = 21;                               // after the table and its shadows
      mesh.frustumCulled = false;
    };
    const meshes = [];
    hand.group.traverse(o => { if (o.isMesh) meshes.push(o); });
    for (const mesh of meshes) {
      const old = mesh.material;
      if (/shadow/i.test(mesh.name) || (old && old.transparent && old.depthWrite === false)) mesh.visible = false;
      else see(mesh, material);
    }
    const root3d = new THREE.Group();
    root3d.name = 'lesson-ghost';
    root3d.visible = false;
    root3d.add(hand.group);
    // ghost cards: a gold edge and a faint face, so your real cards stay readable under them
    const rounded = (path, w, h, r) => {
      const x = w / 2, y = h / 2;
      path.moveTo(r - x, -y);
      path.lineTo(x - r, -y); path.quadraticCurveTo(x, -y, x, r - y);
      path.lineTo(x, y - r); path.quadraticCurveTo(x, y, x - r, y);
      path.lineTo(r - x, y); path.quadraticCurveTo(-x, y, -x, y - r);
      path.lineTo(-x, r - y); path.quadraticCurveTo(-x, -y, r - x, -y);
      return path;
    };
    const outline = rounded(new THREE.Shape(), CARD_W, CARD_H, 0.012);
    outline.holes.push(rounded(new THREE.Path(), CARD_W - 0.011, CARD_H - 0.011, 0.007));
    const edge = new THREE.ShapeGeometry(outline, 6).rotateX(-Math.PI / 2);
    const face = new THREE.ShapeGeometry(rounded(new THREE.Shape(), CARD_W, CARD_H, 0.012), 6).rotateX(-Math.PI / 2);
    const round = new THREE.CylinderGeometry(CHIP_R, CHIP_R, CHIP_H * 0.82, 18);
    const flat2 = o => new THREE.MeshBasicMaterial({ color: o, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    const rimInk = flat2(0xffe3a6), faceInk = flat2(0xfff3d8);
    const flats = [0, 1].map(() => {
      const pivot = new THREE.Group(), mesh = new THREE.Group();
      for (const [shape, ink] of [[face, faceInk], [edge, rimInk]]) {
        const part = new THREE.Mesh(shape, ink);
        part.renderOrder = 22;
        part.frustumCulled = false;
        mesh.add(part);
      }
      pivot.add(mesh);
      root3d.add(pivot);
      return { pivot, mesh };
    });
    const stack = new THREE.Group();
    for (let i = 0; i < 10; i++) {
      const chip = new THREE.Mesh(round, disc);
      see(chip, disc);
      chip.position.y = i * CHIP_H;
      stack.add(chip);
    }
    root3d.add(stack);
    table.you.attach(root3d);

    const V = THREE.Vector3, wrist = new V(), tip = new V(), dir = new V(), rot = new THREE.Euler(0, 0, 0, 'YXZ');
    const flat = new THREE.Quaternion().setFromAxisAngle(new V(1, 0, 0), Math.PI / 2), turn = new THREE.Quaternion(), still = new THREE.Quaternion();
    const Z = new V(0, 0, 1);
    const place = (p, screen, out) => screen ? table.you.unproject(p[0], p[1], p[2], out) : out.set(p[0], p[1], p[2]);
    const put = (k, w, t, roll, curl, shape) => {
      dir.subVectors(t, w).normalize();
      let yaw = Math.atan2(dir.x, dir.z);
      if (yaw < 0) yaw += Math.PI * 2;
      rot.set(-Math.asin(clamp(dir.y, -1, 1)), yaw, roll);
      hand.set(k, w, rot, curl, shape);
    };

    const probe = new V();
    mine.ghost = {
      tip: new V(),
      // for the lab: how many points of the ghost land on a player (every fifth point is enough)
      hits(boxes) {
        if (!root3d.visible) return 0;
        let n = 0;
        root3d.updateMatrixWorld(true);
        root3d.traverseVisible(o => {
          const at = o.isMesh && o.geometry.getAttribute('position');
          if (at && o.isSkinnedMesh) o.skeleton.update();
          for (let i = 0; at && i < at.count; i += 5) {
            if (o.isSkinnedMesh) o.getVertexPosition(i, probe);           // the paw as its bones have bent it
            else probe.fromBufferAttribute(at, i);
            probe.applyMatrix4(o.matrixWorld);
            const p = table.you.project(probe.x, probe.y, probe.z);
            if (p.y < 600 && boxes.some(b => p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h)) n++;
          }
        });
        return n;
      },
      draw(pose) {
        root3d.visible = !!pose && pose.alpha > 0.01;
        if (!root3d.visible) return;
        material.opacity = pose.alpha * 0.82;
        rimInk.opacity = pose.alpha * 0.95;
        faceInk.opacity = pose.alpha * 0.1;
        disc.opacity = pose.alpha;
        const used = new Set();
        for (const q of pose.paws) {
          place(q.wrist, q.screen, wrist);
          place(q.tip, q.screen, tip);
          if (q.from) {                                    // on its way up from the table
            wrist.lerpVectors(new V(...q.from.wrist), wrist, q.up);
            tip.lerpVectors(new V(...q.from.tip), tip, q.up);
          }
          put(q.k, wrist, tip, q.from ? lerp(q.from.roll, q.roll, q.up) : q.roll, q.curl, q.shape);
          used.add(q.k);
          mine.ghost.tip.copy(tip);
        }
        for (const k of [0, 1]) if (!used.has(k)) hand.hide(k);        // the paw a step does not use is not there
        flats.forEach(({ pivot, mesh }, i) => {
          const c = pose.cards[i];
          pivot.visible = !!c && c.alpha > 0.02;
          if (!pivot.visible) return;
          if (c.screen && c.up > 0) {                      // held up, facing your eyes
            const at = table.you.unproject(c.screen[0], c.screen[1], c.screen[2], new V());
            pivot.position.set(...c.at).lerp(at, c.up);
            turn.copy(table.you.facing).multiply(still.setFromAxisAngle(Z, c.roll)).multiply(flat);
            pivot.quaternion.identity().slerp(turn, c.up);
            mesh.position.set(0, 0, 0);
            mesh.rotation.set(0, 0, 0);
          } else {                                         // on the felt: the edge nearest you lifts from the far one
            pivot.position.set(c.at[0], c.at[1], c.at[2] - CARD_H / 2);
            pivot.rotation.set(0, c.roll, 0);
            pivot.rotateX(-c.lift);
            mesh.position.set(0, 0, CARD_H / 2);
          }
        });
        stack.visible = !!pose.chips;
        if (pose.chips) {
          stack.position.set(...pose.chips.at);
          stack.children.forEach((chip, i) => { chip.visible = i < pose.chips.count; });
        }
        table.you.touch();
      },
      dispose() {
        root3d.removeFromParent();
        hand.dispose();
        for (const x of [edge, face, round, material, disc, rimInk, faceInk]) x.dispose();
      }
    };
  }

  // ------------------------------------------------------------------ what is going on

  function observe(t) {
    const h = get(hands), d = h?.debug?.() || null, view = run.view, table = run.table;
    const paws = !!d && d.paws && d.enabled;
    if (!run.pawsBy) run.pawsBy = t + 9000;                // the table and the paws may still be loading
    const coming = !paws && t < run.pawsBy && (!d || (!d.paws && d.enabled));
    return {
      paws: paws || coming, camera: !!get(camera), swiped: run.swiped, keys: d?.keys !== false, raising: !!root.querySelector('#raiser:not(.hidden)'),
      focus:document.activeElement?.closest?.('#table') ? document.activeElement.id : null,
      sel: d?.sel, cards: d?.cards, chips: d?.chips, drag: d?.drag?.started ? d.drag.kind : null,
      myTurn: !!view && view.turn === view.you && !!view.options, need: view?.options?.need || 0,
      moves: table.moves, over: table.over(), hand: table.hand, dealt: table.dealt(t), waved: run.waved
    };
  }

  const scaleOf = () => { const r = root.getBoundingClientRect(); return { left: r.left, top: r.top, k: r.width / 600 || 1 }; };
  function boxOf(el, at) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') return null;
    return { x: (r.left - at.left) / at.k, y: (r.top - at.top) / at.k, w: r.width / at.k, h: r.height / at.k };
  }

  // the real button for the move the step wants, if one is on screen: the easy way
  function easyButton(want) {
    const ids = { check: ['#call', '[data-hands="check"]'], call: ['#call'], raise: ['#raise'], fold: ['#fold'], next: ['#next'] }[want] || [];
    const at = scaleOf();
    for (const id of ids) {
      const el = root.querySelector(id);
      if (el && !el.disabled) { const box = boxOf(el, at); if (box) return box; }
    }
    return null;
  }

  // What lies where, from the scene ([{name, x, y, w, h}]), and how much the words mind covering it
  const WEIGHTS = [[/^(head|body|dealer\b)/, 50], [/^yourCards/, 30], [/^(legs|plate|potLabel)/, 20],
    [/^board/, 30], [/^(shown|cards|burn)/, 8], [/^stack0$/, 6], [/^(stack|bet|pot|dealerButton|smallBlind|bigBlind)/, 2]];
  function things(table) {
    let list = [];
    try { list = table?.boxes?.() || []; } catch (e) { /* see below */ }
    const known = list.flatMap(b => {
      const weight = WEIGHTS.find(([re]) => re.test(b.name))?.[1];
      return weight ? [{ name: b.name, x: b.x, y: b.y, w: b.w, h: b.h, weight }] : [];      // chairs, strips: not minded
    });
    // if the scene cannot say where the players are, the whole of both sides counts as taken
    if (!known.some(o => o.name.startsWith('head'))) {
      known.push({ name: 'side', x: 0, y: 0, w: 182, h: 510, weight: 50 }, { name: 'side', x: 418, y: 0, w: 182, h: 510, weight: 50 });
    }
    return known;
  }

  // Everything the words must stay off: players, their plates, the shared cards, buttons, and the ghost's own moves.
  function obstacles(kind) {
    const list = [], table = get(scene), at = scaleOf();
    list.push(...things(table));
    const up = get(hands)?.cardBox?.();                    // your cards while the paws hold them up
    if (up) list.push({ name: 'heldCards', ...up, weight: 30 });
    for (const el of root.querySelectorAll('.tag, .bar, button, #status, #info, #purse, #pot, #price, #hole .card, #board .card')) {
      if (el.closest('.tutor')) continue;
      const box = boxOf(el, at);
      if (box) list.push({ ...box, weight: 20 });
    }
    const you = table?.you;
    if (you) {
      if (run.view?.board?.length && !list.some(o => o.name?.startsWith('board'))) {
        const h = CARD_H * BOARD.size, w = CARD_W * BOARD.size * 2.6;
        const near = you.project(-w, TABLE.top, BOARD.z + h / 2 * Math.cos(BOARD.tilt));
        const far = you.project(w, TABLE.top + h * Math.sin(BOARD.tilt), BOARD.z - h / 2 * Math.cos(BOARD.tilt));
        list.push({ x: near.x, y: far.y, w: far.x - near.x, h: near.y - far.y, weight: 8 });
      }
      if (kind) {
        const spots = you.spots, xs = [], ys = [];
        for (let i = 1; i < 8; i++) {
          const pose = ghostPose(kind, i / 8, spots, side());
          for (const q of pose.paws) if (!q.screen) { const s = you.project(...q.tip); xs.push(s.x); ys.push(s.y); }
          for (const c of pose.cards) { const s = c.screen && c.up > 0.9 ? { x: c.screen[0], y: c.screen[1] } : you.project(...c.at); xs.push(s.x); ys.push(s.y); }
        }
        if (xs.length) {
          const x = Math.min(...xs) - 18, y = Math.min(...ys) - 18;
          list.push({ x, y, w: Math.max(...xs) + 18 - x, h: Math.max(...ys) + 18 - y });
        }
      }
    }
    return list;
  }

  function layout(kind, icon) {
    const card = run.ui.card;
    const heightAt = w => {
      card.classList.remove('strip', 'bare');
      if (card.style.width !== w + 'px') {
        card.style.width = w + 'px';
        card.classList.toggle('narrow', w < 260);
      }
      return card.offsetHeight;
    };
    // one line, as wide as its words; bare: without Skip too (Back still opens the lesson's menu)
    const strip = bare => () => {
      card.style.width = '';
      card.classList.remove('narrow');
      card.classList.add('strip');
      card.classList.toggle('bare', bare);
      return { w: card.offsetWidth, h: card.offsetHeight };
    };
    const thin = run.ui.choices.childElementCount ? [] : [strip(false), strip(true)];
    const form = r => r.slot === THIN ? thin[r.v]?.() : { w: r.w, h: heightAt(r.w) };
    const list = obstacles(kind), now = performance.now();
    const old = run.rect;
    let at = placeCard(heightAt, list, old && run.coach.step.id === run.rectStep ? old : null, thin);
    // going back to a better place waits a moment, so a button that comes and goes does not make the card hop
    if (old && at.slot < old.slot && run.coach.step.id === run.rectStep) {
      const size = form(old);
      if (size) {
        const still = { ...old, ...size, y: old.slot < THIN ? FLOOR - size.h : Math.min(old.y, FLOOR - size.h) };
        if (old.slot === THIN) still.x = Math.round(300 - size.w / 2);
        if (!overlapping(still, list).length) {
          if (!run.betterAt) run.betterAt = now;
          if (now - run.betterAt < 1500) at = still;
        }
      }
    } else run.betterAt = 0;
    form(at);
    run.rect = at;
    run.rectStep = run.coach.step.id;
    run.arrowAt = arrowSpot(icon, [...obstacles(null), at], run.arrowAt);
    const to = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
    card.style.visibility = '';
    if (card.style.transform === to) return;
    const was = card.style.transform.match(/-?\d+/g)?.map(Number);
    const jumped = !was || Math.abs(was[0] - at.x) > 4 || Math.abs(was[1] - at.y) > 24;
    card.style.transform = to;
    if (jumped) {                                          // it fades in where it is: it never slides across a player
      card.classList.remove('enter');
      void card.offsetWidth;
      card.classList.add('enter');
    }
  }

  // the arrows, knock rings, the ring round the easy button and the cheer
  function draw(pose, button, praising) {
    const you = get(scene)?.you, { arrows, ripple, ring, cheer } = run.ui;
    const at = (p, screen) => screen ? { x: p[0], y: p[1] } : you.project(...p);
    const n = v => v.toFixed(1);
    let lines = '', rings = '';
    if (pose && you) {
      for (const a of pose.arrows) {
        const from = at(a.from, a.screen), to = at(a.to, a.screen);
        const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2, len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
        const qx = mx - (to.y - from.y) / len * a.bend, qy = my + (to.x - from.x) / len * a.bend;
        const head = (tip, back) => {
          const l = Math.hypot(tip.x - back.x, tip.y - back.y) || 1, ux = (tip.x - back.x) / l, uy = (tip.y - back.y) / l;
          return `M${n(tip.x - ux * 12 - uy * 8)} ${n(tip.y - uy * 12 + ux * 8)}L${n(tip.x)} ${n(tip.y)}L${n(tip.x - ux * 12 + uy * 8)} ${n(tip.y - uy * 12 - ux * 8)}`;
        };
        const curve = `M${n(from.x)} ${n(from.y)}Q${n(qx)} ${n(qy)} ${n(to.x)} ${n(to.y)}`;
        const heads = head(to, { x: qx, y: qy }) + (a.both ? head(from, { x: qx, y: qy }) : '');
        lines += `<path class="under" d="${curve}${heads}"/><path class="flow${a.both ? ' both' : ''}" d="${curve}"/><path class="head" d="${heads}"/>`;
      }
      if (pose.ripple) {
        const c = at(pose.ripple.at), k = pose.ripple.k;
        rings = `<ellipse class="knock" cx="${n(c.x)}" cy="${n(c.y)}" rx="${n(10 + 34 * k)}" ry="${n(7 + 24 * k)}" style="opacity:${(1 - k).toFixed(2)}"/>` +
          `<text class="count" x="${n(c.x + 46)}" y="${n(c.y - 8)}" style="opacity:${(1 - k).toFixed(2)}">${pose.ripple.n}</text>`;
      }
    }
    if (lines !== run.inked) arrows.innerHTML = run.inked = lines;
    arrows.style.opacity = pose ? pose.alpha.toFixed(2) : 0;
    if (rings || ripple.firstChild) ripple.innerHTML = rings;
    ring.classList.toggle('off', !button);
    if (button) for (const [k, v] of [['x', button.x - 6], ['y', button.y - 6], ['width', button.w + 12], ['height', button.h + 12]]) ring.setAttribute(k, n(v));
    const show = praising && !!run.cheerAt;
    if (show) { cheer.setAttribute('cx', run.cheerAt.x); cheer.setAttribute('cy', run.cheerAt.y); }
    cheer.classList.toggle('off', !show);
  }

  function showChoices(list) {
    const { choices, skip, card } = run.ui;
    const key = list.map(c => c[0]).join();
    if (key === run.choiceKey) return;
    run.choiceKey = key;
    run.focus = 0;
    run.choiceAt = performance.now();
    choices.replaceChildren(...list.map(([id, text], i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.tabIndex = -1;
      b.className = 'tutor-button' + (i ? '' : ' on');
      b.dataset.tutor = id;
      b.textContent = text;
      b.addEventListener('click', () => choose(id));
      return b;
    }));
    skip.classList.toggle('hidden', !!list.length);
    card.classList.toggle('asks', !!list.length);
  }

  // the paws listen only while the lesson has no buttons of its own up
  function quiet(want) {
    if (want === run.quiet) return;
    run.quiet = want;
    get(hands)?.setActive?.(!want);
  }

  const focusList = () => run.panel ? run.ui.picks : [...run.ui.choices.children];
  function setFocus(i) {
    const list = focusList();
    run.focus = (i + list.length) % list.length;
    list.forEach((b, k) => b.classList.toggle('on', k === run.focus));
  }

  function openPanel(open) {
    if (!run || run.panel === open) return;
    run.panel = open;
    run.ui.panel.classList.toggle('hidden', !open);
    run.ui.card.classList.toggle('hidden', open);
    if (open) { run.pausedAt = performance.now(); run.choiceAt = performance.now(); setFocus(0); }
    else run.coach.pause(performance.now() - run.pausedAt);
    sfx('click');
  }

  function choose(id) {
    if (!run) return;
    const t = performance.now();
    if (t - run.choiceAt < 350) return;                    // the pinch that brought the button up is not for it
    run.choiceAt = t;
    sfx('click');
    if (id === 'go') return openPanel(false);
    if (id === 'skip' || id === 'play' || id === 'puppet') return end(id === 'skip' ? 'skipped' : 'finished', id === 'puppet' ? 'puppet' : 'play');
    if (id === 'next') {
      run.session.skip();
      return handle(run.coach.advance(observe(t), t), t);
    }
    openPanel(false);                                      // "Do it for me"
    const step = run.coach.step;
    if (step.move) { if (run.table.force(t)) run.session.refresh(); }
    else if (step.watch) run.session.skip();
    else if (step.id === 'next') { run.session.skip(); handle(run.coach.advance(observe(t), t), t); }
    else if (step.id !== 'end') handle(run.coach.advance(observe(t), t), t);
  }

  function handle(events, t) {
    for (const e of events) {
      if (e.type === 'deal') {
        if (!run.table.start(e.hand, t)) { run.table.rush(); run.waiting = e.hand; } else run.session.refresh();
      } else if (e.type === 'enter') {
        if (e.step.id === 'next') run.table.wait();
        run.since = t;
        run.cheerAt = null;
      } else if (e.type === 'praise') {
        sfx(e.step.watch ? 'turn' : 'join');
        const g = run.ghost;
        const you = get(scene)?.you;
        if (!e.step.watch && g && you) {
          const p = you.project(g.tip.x, g.tip.y, g.tip.z);
          run.cheerAt = { x: Math.round(clamp(p.x, 190, 410)), y: Math.round(clamp(p.y, 330, 520)) };
        }
      }
    }
  }

  function frame(t) {
    if (!run) return;
    run.raf = requestAnimationFrame(frame);
    if (t - run.last < 30 || !run.view) return;
    if (run.last && t - run.last > 1000) run.coach.pause(t - run.last);   // the glasses slept: that was not dawdling
    run.last = t;
    const covered = !!document.querySelector('.overlay:not(.hidden)') || root.classList.contains('hidden');
    run.ui.box.classList.toggle('hidden', covered);
    if (covered) { run.ghost?.draw(null); return; }
    if (run.waiting && run.table.start(run.waiting, t)) { run.waiting = 0; run.session.refresh(); }
    const o = observe(t);
    // (the first step is entered even with the lesson's menu already up: Back can come before the first frame)
    if (!run.panel || !run.coach.step) handle(run.coach.update(o, t), t);
    if (!run) return;
    const step = run.coach.step, praising = run.coach.state === 'praise', dealing = run.coach.state === 'deal';
    if (dealing) run.swiped = false;                       // nothing counts before the cards are there
    // (not while folding: there the pinch is the paw's, so no button is pointed at)
    const button = step.move && o.myTurn && step.id !== 'fold' ? easyButton(step.move[1]) : step.id === 'next' ? easyButton('next') : null;
    o.button = !!button;
    const w = praising ? { text: run.coach.praise, icon: 'done', ghost: null }
      : dealing ? { text: step.hand === 1 ? 'Here come your cards' : 'New hand. Shuffling...', icon: 'watch', ghost: null }
        : wording(step.id, o);
    // no second "Skip hand" when the game has its own
    const own = !dealing && step.choice && !(step.id === 'next' && button) ? step.choice : [];
    showChoices(own);
    quiet(run.panel || !!own.length);

    const { ui } = run;
    const tag = `Practice ${step.hand} of 3`;
    if (ui.tag.textContent !== tag) ui.tag.textContent = tag;
    let changed = false;
    if (ui.line.textContent !== w.text) { ui.line.textContent = w.text; changed = true; }
    if (run.icon !== w.icon) { run.icon = w.icon; ui.pic.innerHTML = icon(w.icon); }
    ui.card.classList.toggle('praise', praising);
    // the board cards and your own are what the lesson is about: the pot label stands aside while you handle cards
    root.classList.toggle('tutor-cards', !!step.card || step.id === 'fold');
    const key = `${step.id}|${w.ghost}|${run.choiceKey}|${!!button}`;
    if (!run.panel && (changed || key !== run.laid || t - run.laidAt > 700)) {
      run.laid = key;
      run.laidAt = t;
      layout(w.ghost, w.icon);
    }

    if (w.ghost !== run.kind) { run.kind = w.ghost; run.since = t; }
    let pose = null;
    if (w.ghost && !run.panel) {
      const loop = LOOP_MS[w.ghost] || 2600;
      pose = ghostPose(w.ghost, ((t - run.since) % loop) / loop, get(scene)?.you?.spots || SPOTS, side());
      pose.arrows = matchArrows(w.icon, pose.arrows, run.arrowAt);
    }
    run.ghost?.draw(pose);
    run.pose = pose;
    draw(pose, button, praising);
  }

  // ------------------------------------------------------------------ keys and the wrist

  // Back opens the lesson's own little menu. While it, or the lesson's buttons, are up, swipes and pinches are theirs.
  function key(e) {
    if (!run || document.querySelector('.overlay:not(.hidden)')) return;
    if (!run.panel && e.key.startsWith('Arrow')) run.swiped = true;
    const back = e.key === 'Escape' || e.key === 'Backspace';
    const used = back || ((run.panel || run.ui.choices.childElementCount) && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter'].includes(e.key));
    if (!used) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (back) return openPanel(!run.panel);
    if (e.key === 'Enter') return choose(focusList()[run.focus]?.dataset.tutor);
    setFocus(run.focus + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1));
    sfx('click');
  }

  function pointer(type, x) {
    if (!run || run.waved) return;
    const d = get(hands)?.debug?.();
    if (run.wave(type, x) && d && (d.wave?.on || d.cards === 'held' || d.drag?.kind === 'cards' || d.sel === 'cards')) run.waved = true;
  }

  // ------------------------------------------------------------------ the outside

  async function start() {
    if (run) stop('stopped');
    const rules = Room || await import('../shared/room.js');
    // a fresh table number each time, as in practice, so the 3D table can tell one lesson from the next
    const code = 'L' + String(Date.now() % 1000).padStart(3, '0');
    const table = createLessonTable(rules, { avatar: get(avatar), rand, code, now: performance.now() });
    const session = lessonSession(rules, table);
    const mine = run = {
      table, session, coach: createCoach(), ui: build(), view: null, ghost: null, pose: null, kind: null, since: 0,
      last: 0, swiped: false, waved: false, wave: waveDetector(), panel: false, focus: 0, choiceKey: '', choiceAt: 0,
      laid: '', laidAt: 0, rect: null, arrowAt: null, rectStep: '', betterAt: 0, quiet: false, pawsBy: 0, waiting: 0, cheerAt: null, inked: '', icon: ''
    };
    session.onView(view => { mine.view = view; });
    session.refresh();
    root.classList.add('tutoring');
    current = api;
    makeGhost(mine).catch(error => console.warn('No ghost paw:', error.message));
    mine.raf = requestAnimationFrame(frame);
    return session;
  }

  function stop(why = 'stopped') {
    if (!run) return false;
    const mine = run;
    cancelAnimationFrame(mine.raf);
    if (mine.quiet) get(hands)?.setActive?.(true);
    mine.ghost?.dispose();
    mine.ui.box.remove();
    root.classList.remove('tutoring', 'tutor-cards');
    mine.session.leave();
    run = null;
    if (current === api) current = null;
    get(scene)?.you?.touch?.();
    return why;
  }

  // the lesson ends for the player: remembered, and the game is told where to go next
  function end(why, next) {
    if (!run) return;
    keep(SEEN, why === 'skipped' ? 'skipped' : 'done');
    stop(why);
    onDone({ why, next });
  }

  const api = {
    start, key, pointer,
    stop: (why = 'stopped', next = 'play') => (why === 'skipped' || why === 'finished' ? end(why, next) : stop(why)),
    active: () => !!run,
    seen: () => !!kept(SEEN),
    // the game may report what it sees: 'wave' when your cards have been waved, 'move' when your real hand has
    // carried your paw to something else (the wristband's swipes are heard here as keys)
    action(name) {
      if (run && name === 'wave') run.waved = true;
      if (run && name === 'move' && run.coach.state !== 'deal') run.swiped = true;
    },
    // the lit button of the lesson's own choices or menu, when they are up: your real hand steps and presses it
    menu: () => (run && focusList()[run.focus]) || null,
    // Back arriving some other way than a key: true when the lesson used it
    back() { if (!run) return false; openPanel(!run.panel); return true; },
    // "Do it for me": the step you are on, done for you
    help() { if (run) { run.choiceAt = 0; choose('help'); } },
    // while the cards are being taught, and while throwing them away is, a pinch is the paw's and never a button's
    cardStep: () => !!(run?.coach.step?.card || run?.coach.step?.id === 'fold'),
    // cards are never torn or creased while learning
    cardDamage: () => !run,
    // where the ghost paw is on screen now, in pixels of 600
    ghost() {
      const you = get(scene)?.you;
      if (!run?.ghost || !run.pose || !you) return { step: run?.coach.step?.id || null, x: 0, y: 0, visible: false };
      const p = you.project(run.ghost.tip.x, run.ghost.tip.y, run.ghost.tip.z);
      return { step: run.coach.step.id, x: Math.round(p.x), y: Math.round(p.y), visible: run.pose.alpha > 0.05 };
    },
    debug: () => run && {
      step: run.coach.step?.id, state: run.coach.state, hand: run.table.hand, line: run.ui.line.textContent, kind: run.kind,
      card: run.rect, moves: run.table.moves, panel: run.panel, focus: run.focus, waved: run.waved, ghost: !!run.ghost
    },
    // for the lab: the card's box, what it must stay off and whether it does; and ghost points lying on a puppet's face
    check() {
      if (!run?.rect) return null;
      const list = obstacles(run.kind).filter(o => o.weight >= 20);
      const card = boxOf(run.ui.card, scaleOf());
      const faces = list.filter(o => /^(head|dealer)/.test(o.name));
      return { card, over: card ? overlapping(card, list) : [], players: faces.length, ghost: run.ghost?.hits(faces) || 0 };
    }
  };
  return api;
}
