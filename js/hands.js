// Your one paw at the table, on the side you wear the wristband: what it holds, how it moves, and how a swipe, a
// pinch or a drag works it, the way a player handles cards and chips at a real table. See SPEC.md, "Hands" and "Free hands, like VR",
// and MASTER_PROMPT.md. The one rule of the hands: pinch to take hold, move to carry, let go to put down, or let
// go fast to throw.
//
// createHands({scene, buildHand, hud, act, show, live, sound, muted, canExtend, extend, hold, extras, onReady})
//   -> {setView, setEnabled, setActive, setKeys, look, setSpeed, setHints, setDamage, cancel, reset, ready, asking, answer,
//       motion, setHand, debug}
// motion() is what the others may see of you (js/live.js): your paw and how high and bent your cards are, never which
// cards. onGesture(name) says 'knock', 'riffle' or 'wave' as you do it.
// Drags use only how far the pointer moved (clientX/Y, or failing that movementX/Y), never where it is: the glasses
// make those numbers up. A wheel, a twisting pointer or a volume-like key turns the bet up and down like a dial,
// if the device ever sends one; a small circle of the arm does the same.
// extras() lists the game's own buttons the paw can swipe to just now: [{id, button, hint, press}].
// setKeys(false): swipes and pinches belong to the game's row of buttons; pinch-and-move still works the cards and
// chips. look(up) moves your paw up to your cards, or down to lay them flat, then over to your chips, and from there
// to the felt when checking is free. rowUp(): the game's row is showing your moves; on the felt, swipe up calls toRow().
// where() is what your paw is on. cardBox() is where your cards are on the screen while they are up, or null.
// asking() is the yes or no question your paw has up ('fold', 'show', 'allin', 'call' or null); answer(yes) answers.
//
// The server decides every rule and amount. This file only turns a deliberate gesture into one move.
// Everything that moves a card or a chip is in the "Motion" part, so a physics engine can take it over.
// The paw is js/pawrig.js (through buildHand); its claws and the wear on your two cards are js/claws.js.
import * as THREE from 'three';
import { pawPlaces, sideSpots } from './pawrig.js';
import { PAW_OUT } from './tableshape.js';
import { createGrip, createWear, createFlex, createClawSounds, holds as cardHolds, GRIP } from './claws.js';
// your real hand, seen by a camera, comes in as this pointer (the same number as in js/handgestures.js, which is
// only fetched once the camera is switched on; test/wiring.test.mjs keeps the two alike)
const CAMERA_POINTER = 7001;

const V3 = THREE.Vector3, Q4 = THREE.Quaternion;
const X = new V3(1, 0, 0), Y = new V3(0, 1, 0), Z = new V3(0, 0, 1);

// ---- drag feel, in "reaches": one reach is the drag that means "all the way" (learnt, see autoScale)
const REACH = 170;          // pointer units, until the device teaches us otherwise
const JITTER = 0.08;        // less than this is a pinch, not a drag
const DEAD = 0.2;           // ...and less than this does nothing at all
const PICK = 0.55;          // cards: below this they are squeezed, above it they come off the felt
const HELD = 0.75;          // cards: let go above this and they stay in your paw
const OVER_LINE = 0.6;      // chips: pushed this far they are over the betting line
// free hands: while you are pinched, your paw goes where your arm goes
const PX = 170;             // screen pixels (of 600) it travels for one reach: about one for one
const TABLE_X = 227, TABLE_Z = 190;         // screen pixels for a metre across, and towards you, where your cards lie
const THROW = 3;            // reaches a second at the moment of letting go that throw things sideways or at you
const FLING = 4.5;          // ...and up the screen, where a quick lift must not become a throw
const CAMERA_COMMIT = 4;     // ...and for your real hand seen by a camera, which slows as the fingers open: a brisk flick, not a violent one
const COMMIT = 5;           // ...and this fast, straight forward, folds your cards, or splashes your chips in
const BET_LINE = 0.5;       // chips: pushed this far forward of where you took them, letting go bets them
const PULL_ALL = 1.15;      // chips: pulled this far toward you is all in
const DIAL_START = 4.5, DIAL_CLICK = 0.8;   // chips: radians of a small circle before it counts, and for each click
const AIR_X = 130, AIR_UP = 90, AIR_DOWN = 30;    // how far cards in the air may go from where you read them, pixels
const ROAM = { x: 0.36, z0: 0.56, z1: 0.96 };     // where a moving paw may go: your side of the table
const REST = { x: 0.3, z0: 0.68, z1: 0.92 };      // ...and where it may come to rest, clear of the board and plates
const PLACE = { x0: -0.2, x1: 0.06, z0: -0.05, z1: 0.06 };   // where your pair may be left lying, from its own spot
const NEAR = { cards: 0.16, chips: 0.12 };        // this close and a pinch takes hold
const OFF_BUTTON = 14;      // pointer units: a pinch aimed at a button that moves farther was a grab (app.js agrees)
const LOST = 20000, STALE = 1500;                 // ms without a pointer event: put it back / a swipe takes over
const GRAVITY = 5;          // for thrown cards: a little floaty, so that the flight can be seen
const PEEK_BEND = 3.0;      // radians the near edge curls at a full squeeze
// held cards: screen height of their middle, how far from your eyes, half the gap between their middles (pixels).
// They fit between the shared cards (bottom at 320) and the nearest two name plates (top at 455), clear of the
// hint and the buttons.
const HELD_Y = 380, HELD_D = 0.84, HELD_GAP = 24;   // held cards: small and close enough to clear the players beside you
const SIDEWAYS = 0.45;      // reaches to the side that make a drag a wave: your cards come off the felt

// taps: one pinch may arrive as Enter, as pointer events, or both
const ENTER_WAIT = 170, ENTER_MAX = 600, SAME_PINCH = 350, AFTER_DRAG = 400;
const TURN_GUARD = 350;     // a press meant for something else must not land on a new turn
const KNOCK_PAIR = 1300;    // ms allowed between the two knocks of a check
const RAKE_AFTER = 3;       // seconds before your pot comes to you by itself
const CHIP_SPOTS = [[0, 0], [0.052, 0.008], [-0.05, 0.012], [0.014, -0.048], [-0.04, -0.034]];
const SINGLE = [10, 5, 1];                // amounts the table draws as exactly one chip
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
const ORDER = ['chips', 'cards', 'pot', 'felt', 'deck'];        // left to right on the screen, for a right paw
const ORDER_LEFT = ['felt', 'chips', 'cards', 'pot', 'deck'];   // ...and for a left one, which knocks on the left
// Claws: gentle hands keep them tucked, rough ones bring them out (that is the warning), and only a hand that is
// shaken about digs them into a card. Waving, however briskly, is play.
const ROUGH = { ...GRIP, speed: [5, 14], jolt: [60, 200], jerk: [2200, 8000], turns: [3, 6] };
const SHAKES = 5;                                               // turn-backs in 0.8 s: more than any wave
const SHAPES = ['knock', 'push', 'hold2', 'open', 'point'];     // the paw shapes laid over the curl (handpose.js)
// The few buttons, bottom right: the paw swipes to them like to anything else. They never take it by themselves.
const ROW_STEP = 0.35;      // reaches your open hand moves to step along the buttons, or onto and off them (camera)
const BUTTONS = { check: 'Check', time: 'More time', show: 'Show', muck: 'Muck', got: 'Got it' };
// where your puppet's paws rest, in its own measure (x to your own left, z towards the middle), left paw first
const IDLE_PAWS = [{ x: 0.135, y: 0.064, z: 0.028, ry: -0.22 }, { x: -0.135, y: 0.064, z: 0.028, ry: 0.22 }];
const LAST_CALL = 10000;    // ms left on the clock when More time is offered
const MOVED_GUARD = 700;    // a pinch is ignored this long after the paw moved by itself on your turn
const TAUGHT = 'lens-holdem-taught';
const LESSON = ['Swipe: move your paw', 'Pinch: use it', 'Hold and move: grab'];

const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, k) => a + (b - a) * k;
const ease = k => k * k * (3 - 2 * k);
const now = () => performance.now();
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
// how far past a dead zone of half-width `dead`
const beyond = (v, dead) => v - clamp(v, -dead, dead);

class Spring {
  constructor(x = 0, k = 170, c = 22) { this.x = x; this.v = 0; this.k = k; this.c = c; }
  step(to, dt) {
    for (let left = dt; left > 1e-6; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      this.v += ((to - this.x) * this.k - this.v * this.c) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
  set(x) { this.x = x; this.v = 0; }
}

function radial(stops) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const g = cv.getContext('2d'), r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [at, a] of stops) r.addColorStop(at, `rgba(255,255,255,${a})`);
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(cv);
}

export function createHands({ scene, buildHand, hud, act, show, live = () => true, sound = {}, muted = () => false,
  canExtend = () => false, extend = null, hold = null, extras = () => [], onReady = () => {}, rowUp = () => false,
  toRow = () => {}, onGesture = () => {}, stale = () => false, quiet = () => false, camera = () => false }) {
  const mine = scene.you, spots = mine.spots, TOP = spots.top;
  const CARDS = spots.cards, STACK = spots.stack, BET = spots.bet, POT = spots.pot, MUCK = spots.muck, DECK = spots.deck;
  // You play with one paw, on the side you wear the wristband: 1 right, 0 left (Settings, "Hand").
  let main = 1;
  const FELT = [...spots.felt];                                 // where you knock: on your paw's side
  let places = pawPlaces(spots), seat = places.seat;            // where your paw goes, from those spots
  const sfx = name => { try { sound.play?.(name); } catch (e) { /* sound is optional */ } };
  const thud = name => { if (!mine.physical) sfx(name); };   // with physics, pieces make their own noise on landing

  // ------------------------------------------------------------------ flat bits: hint and floating number

  const make = name => {
    const node = document.createElement('div');
    node.className = name + ' hidden';
    hud.append(node);
    return node;
  };
  const hintEl = make('hands-hint'), labelEl = make('hands-label'), lessonEl = make('hands-card'), barEl = make('hands-buttons');
  // one line (style.css keeps it between the two lowest name plates), under the flat copy of your cards
  Object.assign(hintEl.style, { top: '509px', width: 'max-content', textAlign: 'center', lineHeight: '22px' });
  for (const words of LESSON) {
    const line = document.createElement('p');
    line.textContent = words;
    lessonEl.append(line);
  }
  const buttons = Object.fromEntries(Object.entries(BUTTONS).map(([id, words]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.tabIndex = -1;                                   // the paw picks it, never the keyboard focus
    b.className = 'hidden';
    b.dataset.hands = id;
    b.textContent = words;
    b.addEventListener('pointerdown', e => e.preventDefault());
    b.addEventListener('click', () => {
      if (!active || !enabled || now() - lastTap.at < SAME_PINCH || stale()) return;
      if (drag?.moving || now() - dragEndAt < AFTER_DRAG) return;        // the end of a grab, not a press
      if (pending) { clearTimeout(pending.timer); pending = null; }       // the same pinch: it was for this button
      lastTap = { src: 'pointer', at: now() };
      pressButton(id);
    });
    barEl.append(b);
    return [id, b];
  }));
  function loadTaught() {
    try { return localStorage.getItem(TAUGHT) === '1'; } catch (e) { return false; }
  }

  // ------------------------------------------------------------------ props in the world

  const root = new THREE.Group();
  root.name = 'hands';
  root.visible = false;
  mine.attach(root);
  const flatPlane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const ringMap = radial([[0, 0], [0.5, 0.04], [0.68, 0.45], [0.78, 1], [0.86, 0.4], [1, 0]]);
  const glowMaterial = (map, color) => new THREE.MeshBasicMaterial({ map, color, transparent: true, depthWrite: false });
  const ringMesh = (onTop) => {
    const m = new THREE.Mesh(flatPlane, glowMaterial(ringMap, 0xffc450));
    if (onTop) { m.material.depthTest = false; m.renderOrder = 4; }   // never hidden under a paw or a card
    m.visible = false;
    root.add(m);
    return m;
  };
  // gold rings on the felt under what you can take hold of: [x, z, width, depth]
  const RINGS = {
    chips: [STACK[0], STACK[1], 0.25, 0.21], cards: [CARDS[0], CARDS[1], 0.3, 0.23],
    felt: [FELT[0], FELT[1], 0.14, 0.12], pot: [POT[0], POT[1], 0.4, 0.17], deck: [DECK[0], DECK[1], 0.18, 0.21]
  };
  const rings = Object.fromEntries(Object.keys(RINGS).map(k => [k, ringMesh(true)]));
  const ripple = ringMesh();
  // your turn: your side of the table glows
  const turnGlow = new THREE.Mesh(flatPlane, glowMaterial(radial([[0, 0.55], [0.55, 0.3], [1, 0]]), 0xffc450));
  turnGlow.position.set(CARDS[0], TOP + 0.0012, CARDS[1] - 0.02);
  turnGlow.scale.set(0.66, 1, 0.3);
  turnGlow.visible = false;
  root.add(turnGlow);
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
    glowMaterial(radial([[0, 0.55], [0.45, 0.35], [1, 0]]), 0xffc450));
  halo.visible = false;
  root.add(halo);
  const shadows = new THREE.InstancedMesh(flatPlane,
    new THREE.MeshBasicMaterial({ map: radial([[0, 0.6], [0.5, 0.35], [1, 0]]), color: 0x000000, transparent: true, depthWrite: false }), 5);
  shadows.frustumCulled = false;
  root.add(shadows);
  const matrix = new THREE.Matrix4(), flatQ = new Q4(), at = new V3(), size = new V3();
  function shadow(i, x, z, w, d = w) {
    shadows.setMatrixAt(i, matrix.compose(at.set(x, TOP + 0.0009, z), flatQ, size.set(w, 1, d)));
    shadows.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ state

  let enabled = false, active = false, keys = true, hints = true, speed = 1, armAt = 0;
  let view = null, lastN = 0, turnKey = '', sentKey = '', turnAt = 0, pressedKey = '';
  const row = { x: 0, y: 0, over: 0 };       // your real hand walking the row of buttons (hover)
  let sel = 'cards', back = 'cards', yours = false, holdUntil = 0, viewAt = 0, taught = loadTaught(), held = false;
  let clock = 0, flash = null, squeeze = 0, rakeSeen = false, dealSeen = false;
  let drag = null, pending = null, dragEndAt = -1e9, lastTap = { src: '', at: -1e9 };
  let onButton = null;         // a pinch aimed at a button, which is the button's until your arm moves
  let knockT = 9, knocks = 0, lastKnock = -1e9, flickT = 9, flipT = 9, throwT = 9, riffleT = -1;

  // what has happened to your two cards, and your grip on them. Only for show: the server never hears of it.
  const wear = createWear(2), flex = createFlex(), clawSounds = createClawSounds({ muted });
  let damage = true;                                   // may your claws mark your cards?
  const grip = createGrip({ wear, limits: ROUGH });
  let claw = { out: 0, state: 'tucked', rough: 0, shakes: 0 }, stock = { bow: 0, leanX: 0, leanY: 0, snap: 0 };

  // Your pair. v: how high (see cardPose). at: where you have left them lying, from their own spot (metres); slide
  // follows it, or your paw. hx: held cards moved sideways, in pixels. near: pulled closer than usual. only: the one
  // card in your paw, when you took one. loose: thrown cards on their way. caught: just snatched out of the air.
  const quick = x => new Spring(x, 1500, 74);                 // follows the arm with no lag to speak of
  const cards = { mode: 'table', v: new Spring(0, 700, 50), hover: new Spring(0, 160, 20), flights: [], last: [null, null],
    at: { x: 0, z: 0 }, slide: { x: quick(0), z: quick(0) }, hx: quick(0), near: new Spring(0, 400, 40),
    tx: 0, tz: 0, side: 0, closer: 0, only: null, loose: null, caught: null };
  // where your paw is when it is not on anything in particular
  const roam = { on: false, x: 0, z: 0, pick: null, waving: 0, said: 0, still: 0 };
  let freeFold = null, throwsMade = 0, wheelSum = 0;
  const chips = {
    mode: 'rest', idx: -1, levels: [], level: null, to: null, free: null, splash: false, t: 0, u: 0, landed: false, drops: 0,
    pos: new V3(), from: new V3(), to3: new V3(), vel: new V3(),
    leanX: new Spring(0, 150, 6), leanZ: new Spring(0, 150, 6)
  };
  const protect = { on: false, t: 0, pos: new V3(), from: new V3() };
  // cards in the air: where they are asked to be (screen pixels from where you read them), where they are, how fast
  const wave = { on: false, k: new Spring(0, 500, 40), tx: 0, ty: 0, x: 0, y: 0, vx: 0, vy: 0, spin: 0, turn: 0,
    swing: new Spring(0, 90, 7) };
  const rake = { t: -1, wait: 0, start: 0, r: new Spring(0, 200, 24) };

  function loadReach() {
    try { return clamp(JSON.parse(localStorage.getItem('lens-holdem-hands'))?.reach || REACH, 30, 4000); }
    catch (e) { return REACH; }              // first time, or storage is blocked
  }
  let reach = loadReach(), weak = 0;
  const saveReach = () => {
    try { localStorage.setItem('lens-holdem-hands', JSON.stringify({ reach: Math.round(reach) })); } catch (e) { /* blocked */ }
  };
  const R = () => reach / speed;

  // ------------------------------------------------------------------ what may be done now

  const me = () => view?.seats[view.you];
  const myTurn = () => !!view && view.turn === view.you && !!view.options;
  const can = () => myTurn() && sentKey !== turnKey && now() - turnAt > TURN_GUARD && live();
  const handOver = () => view?.phase === 'done';
  const haveCards = () => !!me() && me().hasCards && !me().folded && view.phase !== 'waiting' && !mine.gone;
  // Turning your cards up: only once the hand is over, also the ones you folded (at a showdown yours already are up).
  const canShow = () => handOver() && !!me().cards && !me().shown &&
    (me().folded || (!view.result?.hand && haveCards()));
  const atCards = () => haveCards() || canShow();
  const chipsFree = () => chips.mode === 'rest' || chips.mode === 'hold' || chips.mode === 'confirm' || chips.mode === 'back';
  const holding = () => chips.mode === 'hold' || chips.mode === 'confirm';

  const timeLeft = () => view?.deadline ? view.deadline - view.now - (now() - viewAt) : 0;
  // The buttons that would help right now.
  // everything that is not a thing on the table is a button: one of the paw's own, or one of the game's
  const isButton = id => !ORDER.includes(id);
  const extra = id => extras().find(e => e.id === id);
  function offered() {
    if (!view || !active || !keys) return [];           // with the game's row up, the paw has no buttons of its own
    const list = [];
    if (myTurn() && sentKey !== turnKey && live() && !rowUp()) {   // the game's row has these two of its own
      if (view.options.need === 0) list.push('check');
      if (canExtend() && timeLeft() > 0 && timeLeft() <= LAST_CALL) list.push('time');
    }
    if (handOver() && haveCards() && canShow()) list.push('show', 'muck');
    if (!taught) list.push('got');
    return list.concat(extras().map(e => e.id));
  }

  const things = () => (main ? ORDER : ORDER_LEFT).filter(t =>
    t === 'cards' ? atCards() : t === 'pot' ? mine.rake > 0 && rake.t < 0 : t === 'deck' ? !!mine.dealing : true)
    .concat(offered());

  // The amounts you can push in: the call first, then bigger raises, then everything.
  function betLevels() {
    const o = view.options, p = me();
    if (!o) return [];
    const list = [], toCall = p.bet + o.need;
    if (o.need > 0) list.push({ type: 'call', to: toCall, add: o.need, label: 'Call', allIn: o.need >= p.chips });
    if (o.canRaise) {
      const pot = view.pot + o.need, ten = v => Math.round(v / 10) * 10;
      let last = toCall;
      for (const want of [o.minTo, toCall + ten(pot / 2), toCall + pot, toCall + pot * 2, o.maxTo]) {
        const to = Math.min(o.maxTo, Math.max(o.minTo, want));
        const all = to >= o.maxTo;
        if (to <= last) continue;
        // steps that are nearly the same, or nearly everything, are not worth a swipe
        if (!all && (to > o.maxTo * 0.8 || (list.some(l => l.type === 'raise') && to < last * 1.3))) continue;
        last = to;
        list.push({ type: 'raise', to, add: to - p.bet, label: toCall ? 'Raise to' : 'Bet', allIn: all });
      }
    }
    for (const l of list) if (l.allIn) l.label = 'All in';
    return list;
  }

  // The bet in your paw: one of those amounts, or one you have dialled between them.
  function levelFor(to) {
    const o = view.options, p = me(), toCall = p.bet + o.need;
    if (!o.canRaise || (o.need > 0 && to <= toCall)) return chips.levels[0];
    const at = clamp(to, o.minTo, o.maxTo), all = at >= o.maxTo;
    return { type: 'raise', to: at, add: at - p.bet, label: all ? 'All in' : toCall ? 'Raise to' : 'Bet', allIn: all };
  }
  function current() {
    if (!chips.levels.length || chips.idx < 0) return null;
    if (chips.to === null || !view.options) return chips.levels[chips.idx] || null;
    return chips.levels.find(l => l.to === chips.to) || levelFor(chips.to);
  }
  // One click of the dial: a big blind more or less.
  function dial(step) {
    const o = view?.options, level = current();
    if (!o || !holding() || !level || !can()) return false;
    const toCall = me().bet + o.need, one = view.bigBlind || 20;
    let to = level.to;
    if (step > 0) to = !o.canRaise ? to : to < o.minTo ? o.minTo : Math.min(o.maxTo, to + one);
    else to = to <= o.minTo ? (o.need > 0 ? toCall : o.minTo) : Math.max(o.minTo, to - one);
    if (to === level.to) return false;
    chips.to = to;
    chips.mode = 'hold';
    mine.hold = current().add;
    sfx('chip');
    return true;
  }

  const say = (text, seconds = 1.6) => { flash = { text, until: clock + seconds }; };

  // Where you put your paw.
  function choose(thing) {
    roam.on = false;
    roam.pick = null;
    if (thing === sel) return;
    letGo();
    if (!isButton(sel)) back = sel;
    sel = thing;
    yours = true;
  }
  // It moves by itself only when what it was on has gone, or a prompt needs it. If a pinch could then bet or
  // check, pinches wait a moment and you are told where it went.
  function jump(thing) {
    if (thing === sel) return;
    choose(thing);
    yours = false;
    if (myTurn() && keys) {
      holdUntil = now() + MOVED_GUARD;
      say(`Paw moved to ${thing === 'cards' || thing === 'chips' ? 'your' : 'the'} ${thing}`);
    }
  }
  const home = () => haveCards() ? 'cards' : 'felt';
  const backAgain = () => jump(things().includes(back) ? back : home());
  function letGo() {
    if (cards.mode !== 'thrown') cards.mode = 'table';
    if (holding() || chips.mode === 'drop') takeBackChips();
    knocks = 0;
  }

  // ================================================================== Motion: cards and chips
  // peek, pickUp, setDown, cardPose, launch, flyLoose, throwCards, flyCards, pushChips, carryChips, dropChips,
  // takeBackChips, protectCards, moveProtector, riffleChips, rakePot, movePot, knockFelt, flickDeck, turnOver

  const gather = () => { cards.loose = null; cards.caught = null; };
  const peek = () => { gather(); cards.mode = 'peek'; sfx('flip'); };
  const pickUp = () => { gather(); cards.mode = 'held'; sfx('deal'); };
  const setDown = () => { gather(); cards.mode = 'table'; cards.only = null; thud('deal'); };
  const tidy = () => {                       // your pair back on its own spot
    gather();
    cards.only = null;
    cards.at.x = cards.at.z = 0;
  };

  const tmpQ = new Q4(), tmpFlat = new Q4(), heldQ = new Q4(), heldAt = new V3(), poses = [{ q: new Q4() }, { q: new Q4() }];
  const side = k => k ? -1 : 1;                 // the first card lies on the right

  // Where your card k is drawn. v: 0 flat on the felt, up to 1 held up close in your paw, below 0 pushed away (when
  // you are asked about folding). On top of that: where on the felt it lies, how far into the air it has been waved.
  function cardPose(k, base) {
    const moving = !!base.moving;               // being pitched or turned over: the table has it
    const flying = cards.loose?.[k];
    if (flying && !moving) return loosePose(k, base, flying);
    const own = !moving && (cards.only === null || cards.only === k);       // the card your paw has
    const v = own || moving ? cards.v.x : 0, hover = cards.hover.x, out = poses[k];
    const faceDown = (base.flip || 0) > 1;
    let { x, y, z, s } = base, bend = 0, dim = base.dim ?? 1, yaw = base.yaw;
    const sx = own ? cards.slide.x.x : 0, sz = own ? cards.slide.z.x : 0;
    x += sx;
    z += sz;
    const push = moving ? 0 : clamp(-v, 0, 1.25), lifted = moving ? 0 : clamp((v - PICK) / (1 - PICK));
    const p = moving ? 0 : ease(clamp(v / PICK)), h = faceDown && !moving ? hover * (1 - p) : 0;
    // squeeze: they spread a little, come a little closer and the near edge curls up
    const stand = ease(clamp((p - 0.4) / 0.6));       // farther than a squeeze, they stand up and face you, whole
    x = lerp(x, CARDS[0] + sx + side(k) * (0.079 + 0.024 * stand), p);
    y += 0.022 * p + 0.012 * h;
    z += 0.02 * p;
    s *= 1 + 0.5 * p + 0.22 * stand;
    y += 0.072 * s * stand;                             // the near edge stays just clear of the felt
    yaw = lerp(yaw, Math.PI - side(k) * 0.07, p);
    bend = PEEK_BEND * p * (1 - stand) + 0.1 * stand + 0.22 * h;
    // pushed towards the middle
    x -= 0.04 * push;
    z -= 0.2 * push;
    y += 0.006 * push;
    yaw += side(k) * 0.16 * push;
    dim *= 1 - 0.12 * clamp(push);
    const swing = own ? wave.swing.x : 0;
    out.q.setFromAxisAngle(Y, yaw + swing * (1 - lifted) * 0.5)
      .multiply(tmpQ.setFromAxisAngle(X, (base.tilt || 0) - Math.PI / 2))
      .multiply(tmpQ.setFromAxisAngle(Y, base.flip || 0));
    if (stand > 0) out.q.slerp(heldQ.copy(mine.facing).multiply(tmpQ.setFromAxisAngle(Z, -side(k) * 0.06 + swing)), stand);
    const depth = HELD_D - (1 - k) * 0.006 - (own ? cards.near.x : 0) * 0.3;     // fanned: the right-hand card on top
    if (lifted > 0) {                             // held up, fanned, facing you wherever your head points
      const t = ease(lifted);
      mine.unproject(300 + side(k) * HELD_GAP + cards.hx.x, HELD_Y + Math.sin(clock * 1.9 + k) * 2, depth, heldAt);
      x = lerp(x, heldAt.x, t);
      y = lerp(y, heldAt.y, t) + Math.sin(Math.PI * t) * 0.03;
      z = lerp(z, heldAt.z, t);
      s = lerp(s, 1.02, t);
      bend = lerp(bend, 0.16, t);
      heldQ.copy(mine.facing).multiply(tmpQ.setFromAxisAngle(Z, -side(k) * 0.16 + swing));
      out.q.slerp(heldQ, t);
    }
    const w = own ? clamp(wave.k.x) : 0;
    if (w > 0.002) {                              // in the air: they follow your paw, lean into the move and flap
      const fast = Math.hypot(wave.vx, wave.vy), fan = side(k) * (26 + clamp(fast / 40, 0, 12));
      mine.unproject(300 + wave.x + fan, HELD_Y + wave.y, depth, heldAt);
      x = lerp(x, heldAt.x, w);
      y = lerp(y, heldAt.y, w);
      z = lerp(z, heldAt.z, w);
      s = lerp(s, 1.02, w);
      bend = lerp(bend, 0.16 + Math.sin(clock * 23 + k * 2) * clamp(fast / 700) * 0.45, w);
      heldQ.copy(mine.facing)
        .multiply(tmpQ.setFromAxisAngle(Z, -side(k) * 0.17 + wave.spin + swing + clamp(-wave.vx / 900, -0.6, 0.6)))
        .multiply(tmpQ.setFromAxisAngle(X, clamp(wave.vy / 900, -0.5, 0.5)));
      out.q.slerp(heldQ, w);
    }
    // real card stock: it bows in your grip, leans as you move it and springs flat when you let go
    const up = moving ? 0 : Math.max(clamp(v / PICK), w);
    if (up > 0) out.q.multiply(tmpQ.setFromAxisAngle(X, stock.leanX * up)).multiply(tmpQ.setFromAxisAngle(Y, stock.leanY * up));
    out.wear = { slot: k, bow: stock.bow };
    const off = Math.abs(sx) + Math.abs(sz) > 0.002 || w > 0.002;
    Object.assign(out, { x, y, z, s, bend, dim, face: base.face, held: Math.abs(v) > 0.02 || h > 0.02 || off });   // held: in your paw
    const c = cards.caught;                       // just snatched out of the air: into your paw, not there at once
    if (c?.from[k] && !moving) {
      const t = ease(clamp(c.t / 0.14)), a = c.from[k];
      out.x = lerp(a.x, out.x, t); out.y = lerp(a.y, out.y, t); out.z = lerp(a.z, out.z, t); out.s = lerp(a.s, out.s, t);
      out.q.copy(tmpQ.copy(a.q).slerp(out.q, t));
      out.held = true;
    }
    cards.last[k] = out;
    return moving ? base : out;
  }

  // A thrown card: flying, lying where it fell, then sliding home.
  function loosePose(k, base, f) {
    const out = poses[k];
    flat(tmpFlat, base.yaw, f.down);
    if (f.phase === 'home') {
      const t = ease(clamp(f.t / 0.36));
      out.q.setFromAxisAngle(Y, base.yaw).multiply(tmpQ.setFromAxisAngle(X, (base.tilt || 0) - Math.PI / 2))
        .multiply(tmpQ.setFromAxisAngle(Y, base.flip || 0));
      tmpQ.copy(f.from.q).slerp(out.q, t);
      out.q.copy(tmpQ);
      out.x = lerp(f.from.x, base.x, t);
      out.y = lerp(f.from.y, base.y, t) + Math.sin(Math.PI * t) * 0.04;
      out.z = lerp(f.from.z, base.z, t);
      out.s = lerp(f.from.s, base.s, t);
      out.bend = 0;
    } else {
      const t = ease(clamp(f.air / f.dur));
      out.q.copy(f.q0).slerp(tmpFlat, t).premultiply(tmpQ.setFromAxisAngle(Y, f.spin));
      out.x = f.p.x; out.y = f.p.y; out.z = f.p.z;
      out.s = lerp(f.s0, base.s, t);
      out.bend = f.phase === 'lie' ? 0 : Math.abs(Math.sin(f.air * 17 + k)) * 0.22 * (1 - t);
    }
    Object.assign(out, { dim: base.dim ?? 1, face: base.face, held: true });
    out.wear = { slot: k, bow: stock.bow };
    cards.last[k] = out;
    return out;
  }
  // a card lying flat, turned `yaw`, face down or up
  const flat = (q, yaw, down) => q.setFromAxisAngle(Y, yaw).multiply(tmpQ.setFromAxisAngle(X, -Math.PI / 2))
    .multiply(tmpQ.setFromAxisAngle(Y, down ? Math.PI : 0));

  // Let fly: from where the cards are, at the speed your paw had (reaches a second), to somewhere on your side.
  function launch(vel) {
    const loose = [null, null];
    for (const k of [0, 1]) {
      const c = cards.last[k];
      if (!c || (cards.only !== null && cards.only !== k)) continue;
      // where on the table it is over, seen from your chair
      const seen = mine.project(c.x, c.y, c.z);
      const x0 = CARDS[0] + (seen.x - 300) / TABLE_X;
      const land = {
        x: clamp(x0 + vel.x * 0.022 + side(k) * 0.03, -0.38, 0.38),
        z: clamp(CARDS[1] + vel.y * 0.028 + k * 0.025, 0.57, 0.94)
      };
      const dur = 0.46 + k * 0.05, p = new V3(c.x, c.y, c.z), floor = TOP + 0.004 + k * 0.002;
      const q0 = c.q.clone();
      // face down or up: whichever it is nearer to now (cards held up land face up, so you can see them)
      const down = q0.angleTo(flat(tmpFlat, Math.PI, true)) < q0.angleTo(flat(tmpFlat, Math.PI, false));
      loose[k] = {
        phase: 'fly', t: 0, air: 0, dur, p, q0, down, s0: c.s, spin: 0, hit: false,
        v: new V3((land.x - p.x) / dur, (floor - p.y) / dur + GRAVITY * dur / 2, (land.z - p.z) / dur),
        w: clamp(vel.x * 1.6 + side(k) * (3 + Math.hypot(vel.x, vel.y) * 0.5), -16, 16)
      };
    }
    cards.loose = loose.some(Boolean) ? loose : null;
    cards.at.x = cards.at.z = 0;
    cards.slide.x.set(0); cards.slide.z.set(0); cards.hx.set(0); cards.near.set(0);
    cards.v.set(0);
    wave.on = false;
    wave.k.set(0);
    cards.mode = 'table';
    throwsMade++;
    throwT = 0;                                 // your paw follows through, open
    sfx('deal');
  }

  function flyLoose(dt) {
    if (cards.caught && (cards.caught.t += dt) >= 0.14) cards.caught = null;
    if (!cards.loose) return;
    let alive = false, landed = false;
    for (const k of [0, 1]) {
      const f = cards.loose[k];
      if (!f) continue;
      f.t += dt;
      if (f.phase === 'fly') {
        const floor = TOP + 0.004 + k * 0.002;
        f.air += dt;
        for (let left = dt; left > 1e-6; left -= 1 / 120) {
          const h = Math.min(left, 1 / 120);
          f.v.y -= GRAVITY * h;
          f.p.addScaledVector(f.v, h);
          if (f.p.y <= floor) {
            f.p.y = floor;
            if (f.v.y < -0.7) {                             // it bounces
              f.v.y *= -0.3; f.v.x *= 0.35; f.v.z *= 0.35; f.w *= 0.55;
              if (!f.hit) { f.hit = true; sfx('deal'); }
            } else {                                        // it slides to a stop
              f.v.y = 0;
              const speed = Math.hypot(f.v.x, f.v.z) || 1, cut = Math.max(0, speed - 2.2 * h) / speed;
              f.v.x *= cut; f.v.z *= cut; f.w *= Math.exp(-h * 6);
            }
          }
          if (f.p.y < TOP + 0.25) {                         // it stays on your side, clear of the shared cards
            if (Math.abs(f.p.x) > 0.42) { f.p.x = Math.sign(f.p.x) * 0.42; f.v.x *= -0.4; }
            if (f.p.z < 0.55) { f.p.z = 0.55; f.v.z *= -0.4; }
            if (f.p.z > 0.97) { f.p.z = 0.97; f.v.z *= -0.4; }
          }
        }
        f.spin += f.w * dt;
        const still = f.p.y < TOP + 0.01 && Math.hypot(f.v.x, f.v.z) < 0.04 && Math.abs(f.w) < 0.8;
        if ((still && f.air > f.dur) || f.t > 1.6) { f.phase = 'lie'; f.t = 0; landed = true; }
      } else if (f.phase === 'home' && f.t >= 0.37) { cards.loose[k] = null; continue; }
      // 'lie': they stay where they landed, to be picked up again; the next deal brings them home (newHand)
      alive = true;
    }
    if (!alive) return tidy();
    if (landed && !inFlight()) {                  // your paw, and what it lights, go to where they lie
      const lying = cards.loose.filter(Boolean);
      cards.at.x = lying.reduce((a, f) => a + f.p.x, 0) / lying.length - CARDS[0];
      cards.at.z = lying.reduce((a, f) => a + f.p.z, 0) / lying.length - CARDS[1];
    }
  }
  // thrown and still in the air (or sliding): not yet lying where they landed
  const inFlight = () => !!cards.loose?.some(f => f && f.phase !== 'lie');

  // Where your cards are on the screen while they are off the felt (peeked, held or waved), in pixels of 600.
  const corner = new V3();
  function cardBox() {
    if (!enabled || !haveCards() || (cards.v.x < 0.3 && wave.k.x < 0.1 && !inFlight())) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of cards.last) {
      if (!c) continue;
      for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        corner.set(i * 0.059 * c.s, j * 0.083 * c.s, 0).applyQuaternion(c.q);     // a card as cards.js draws it
        const p = mine.project(c.x + corner.x, c.y + corner.y, c.z + corner.z);
        x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
      }
    }
    return x0 > x1 ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  function moveWave(dt) {
    const k = wave.k.step(wave.on ? 1 : 0, dt);
    if (!wave.on) wave.tx = wave.ty = 0;
    const h = Math.max(dt, 1e-3), near = 1 - Math.exp(-dt * 42), px = wave.x, py = wave.y;
    wave.x += (wave.tx - wave.x) * near;
    wave.y += (wave.ty - wave.y) * near;
    const vx = lerp(wave.vx, (wave.x - px) / h, 0.4), vy = lerp(wave.vy, (wave.y - py) / h, 0.4);
    // going round in circles spins them
    if (wave.on && Math.hypot(vx, vy) > 120 && Math.hypot(wave.vx, wave.vy) > 120) {
      wave.turn += Math.atan2(wave.vx * vy - wave.vy * vx, wave.vx * vx + wave.vy * vy) * 1.6;
    }
    wave.turn *= Math.exp(-dt * 2.5);
    wave.spin += wave.turn * dt * 3;
    if (!wave.on) wave.spin += (Math.round(wave.spin / (Math.PI * 2)) * Math.PI * 2 - wave.spin) * (1 - Math.exp(-dt * 9));
    wave.vx = vx; wave.vy = vy;
    if (!wave.on && k < 0.002) wave.x = wave.y = wave.vx = wave.vy = wave.spin = wave.turn = 0;
    // they hang from your fingers: a swing that carries on a little after you stop
    const dragged = drag?.moving && drag.kind === 'cards';
    wave.swing.step(dragged ? clamp(-(cards.slide.x.v * TABLE_X + cards.hx.v + vx * wave.k.x) / 1100, -0.45, 0.45) : 0, dt);
  }

  // Cards leave your paw for the middle: flicked in with a spin, or slid away low.
  function throwCards(slide) {
    cards.flights = [0, 1].map(k => {
      const from = cards.last[k];
      if (!from) return null;
      return {
        t: -k * 0.05, dur: slide ? 0.55 : 0.44, slide,
        from: { ...from, q: from.q.clone() },
        to: { x: MUCK[0] + side(k) * 0.022, y: TOP + 0.003 + k * 0.002, z: MUCK[1] + k * 0.012 },
        q: new Q4().setFromAxisAngle(Y, 0.5 + k * 0.5).multiply(tmpQ.setFromAxisAngle(X, Math.PI / 2)),
        pose: { q: new Q4(), face: from.face }
      };
    }).filter(Boolean);
    mine.gone = true;
    mine.toss?.(slide);
    throwT = 0;
    tidy();
    wave.on = false;
    wave.k.set(0);
    cards.slide.x.set(0); cards.slide.z.set(0); cards.hx.set(0); cards.near.set(0);
    cards.mode = 'thrown';
    cards.v.set(0);
    sfx('deal');
  }

  function flyCards(dt) {
    mine.cards.length = 0;
    for (const f of cards.flights) {
      f.t += dt;
      const k = clamp(f.t / f.dur), e = 1 - (1 - k) * (1 - k), a = f.from, b = f.to, p = f.pose;
      const settle = clamp((f.t - f.dur) / 0.2);
      p.x = lerp(a.x, b.x, e);
      p.z = lerp(a.z, b.z, e);
      p.y = lerp(a.y, b.y, k) + Math.sin(Math.PI * k) * (f.slide ? 0.012 : 0.12) + Math.sin(Math.PI * settle) * 0.012;
      p.s = lerp(a.s, 0.6, e);
      p.dim = lerp(a.dim, 0.75, e);
      p.bend = lerp(a.bend, 0, clamp(k * 2)) + Math.abs(Math.sin(k * 9)) * (1 - k) * 0.35;
      p.q.copy(a.q).slerp(f.q, ease(k));
      if (!f.slide) p.q.premultiply(tmpQ.setFromAxisAngle(Y, (1 - e) * Math.PI * 2));
      if (f.t < f.dur + 0.55) mine.cards.push(p);
    }
  }

  const stackTop = v => v.set(STACK[0], TOP + 0.075, STACK[1]);
  const betSpot = v => v.set(BET[0], TOP, BET[1]);

  // A point on the way from your stack over the line: s 0 above the stack, 0.5 on the line, 1 at the bet spot.
  function pushPoint(s, out) {
    return out.set(lerp(STACK[0], BET[0], s), TOP + 0.062 + Math.sin(Math.PI * s) * 0.035, lerp(STACK[1], BET[1], s));
  }
  const pushedTo = u => u < OVER_LINE ? clamp(u / OVER_LINE) * 0.5 : 0.5 + clamp((u - OVER_LINE) / 1.0) * 0.5;

  // Take the chips for one amount into your paw.
  function liftStack() {
    if (chips.mode === 'rest') {
      stackTop(chips.pos);
      mine.before = me().chips;
      chips.leanX.set(0);
      chips.leanZ.set(0);
    }
  }
  function pushChips(idx, u) {
    const level = chips.levels[idx];
    if (!level) return;
    liftStack();
    const changed = chips.idx !== idx || !holding() || chips.to !== level.to;
    chips.mode = 'hold';
    chips.idx = idx;
    chips.to = level.to;
    chips.u = u ?? 0.24 + 0.3 * idx / Math.max(1, chips.levels.length - 1);
    if (u === undefined) chips.free = null;             // swiped: they sit on the way to the betting line
    mine.hold = level.add;
    if (changed) {
      sfx('chip');
      chips.leanX.v += (Math.random() - 0.5) * 0.3;
      chips.leanZ.v -= 0.22;
    }
  }

  function dropChips(level, splash = false) {
    chips.mode = 'drop';
    chips.t = 0;
    chips.landed = false;
    chips.level = level;
    chips.splash = splash;
    chips.free = null;
    chips.from.copy(chips.pos);
    // the bet goes in even if the picture is not being drawn just then
    const thrown = ++chips.drops;
    setTimeout(() => { if (chips.drops === thrown) finishBet(); }, 900);
  }

  function takeBackChips() {
    chips.free = null;
    chips.to = null;
    if (!mine.hold) { chips.mode = 'rest'; chips.idx = -1; return; }
    chips.mode = 'back';
    chips.t = 0;
    chips.idx = -1;
    chips.from.copy(chips.pos);
    mine.add = 0;
  }
  // Just play: a handful off your stack, when nothing can be bet with it.
  function takeHandful() {
    const value = Math.min(100, me().chips);
    if (!value || chips.mode !== 'rest') return false;
    liftStack();
    chips.mode = 'play';
    mine.hold = value;
    sfx('chip');
    return true;
  }
  // ...and flung about: they scatter where they are thrown, and come home.
  function tossChips(vel) {
    chips.mode = 'toss';
    chips.t = 0;
    chips.landed = false;
    chips.splash = true;
    chips.free = null;
    chips.from.copy(chips.pos);
    chips.to3.set(clamp(chips.pos.x + vel.x * 0.022, -0.36, 0.36), TOP, clamp(chips.pos.z + vel.y * 0.02, 0.55, 0.9));
    throwsMade++;
    sfx('chip');
  }

  const carried = { key: 'carried', value: 0, high: 7, spots: CHIP_SPOTS, x: 0, y: 0, z: 0, offset: null, moving: true, loose: false };
  const lean = (spot, k) => {
    const h = Math.pow((k + 1) / 7, 1.4);
    return [chips.leanX.x * h, 0, chips.leanZ.x * h];
  };
  const clatter = (spot, k) => {
    const q = clamp((chips.t - 0.22) / 0.34), left = (1 - q) * (1 - q) * (chips.splash ? 3.2 : 1), n = Math.sin(spot * 12.9 + k * 78.2);
    return [n * 0.012 * left, Math.abs(Math.sin(q * Math.PI * 2.6 + k * 0.7)) * 0.022 * left * (1 + k * 0.18), Math.cos(n * 40) * 0.012 * left];
  };

  function carryChips(dt) {
    const prev = chips.vel.copy(chips.pos);
    if (holding() || chips.mode === 'play') {
      if (chips.free && chips.mode !== 'confirm') {       // in your paw: where your arm has it
        chips.pos.lerp(chips.free, 1 - Math.exp(-dt * 40));
      } else {
        pushPoint(chips.mode === 'confirm' ? 0.56 : pushedTo(chips.u), chips.to3);
        chips.pos.lerp(chips.to3, 1 - Math.exp(-dt * 13));
      }
      chips.pos.y += Math.sin(clock * 3.4) * 0.0004;
    } else if (chips.mode === 'drop') {
      chips.t += dt;
      const k = clamp(chips.t / 0.22);
      betSpot(chips.to3);
      chips.pos.set(lerp(chips.from.x, chips.to3.x, ease(k)), lerp(chips.from.y, TOP, k * k) +
        (chips.splash ? Math.sin(Math.PI * k) * 0.09 : 0), lerp(chips.from.z, chips.to3.z, ease(k)));
      if (k >= 1 && !chips.landed) { chips.landed = true; thud('chips'); }
      if (chips.t >= 0.56) finishBet();
    } else if (chips.mode === 'toss') {
      chips.t += dt;
      const k = clamp(chips.t / 0.3);
      chips.pos.lerpVectors(chips.from, chips.to3, k);
      chips.pos.y += Math.sin(Math.PI * k) * 0.1;
      if (k >= 1 && !chips.landed) { chips.landed = true; thud('chips'); }
      if (chips.t >= 0.75) takeBackChips();
    } else if (chips.mode === 'back') {
      chips.t += dt;
      const k = clamp(chips.t / 0.3);
      chips.to3.set(STACK[0], TOP + 0.03, STACK[1]);
      chips.pos.lerpVectors(chips.from, chips.to3, ease(k));
      chips.pos.y += Math.sin(Math.PI * k) * 0.05;
      if (k >= 1) {
        chips.mode = 'rest';
        mine.hold = mine.add = 0;
        thud('chip');
      }
    } else return;
    const vel = prev.subVectors(chips.pos, prev).divideScalar(Math.max(dt, 1e-3));
    chips.leanX.step(clamp(-vel.x * 0.07, -0.035, 0.035), dt);
    chips.leanZ.step(clamp(-vel.z * 0.07, -0.035, 0.035), dt);
  }

  // A single chip laid on your cards, the way players mark a hand they are keeping.
  function protectCards(on) {
    if (on) {
      if (protect.on || !haveCards()) return;
      const value = SINGLE.find(d => d <= me().chips - mine.hold) || 0;
      if (!value) return;
      if (!mine.protect) protect.pos.set(STACK[0], TOP + 0.06, STACK[1]);
      Object.assign(protect, { on: true, t: 0 });
      protect.from.copy(protect.pos);
      mine.protect = value;
      sfx('chip');
    } else if (protect.on) {
      Object.assign(protect, { on: false, t: 0 });
      protect.from.copy(protect.pos);
    }
  }
  function moveProtector(dt) {
    if (!mine.protect) { protect.on = false; return false; }
    protect.t += dt;
    const k = clamp(protect.t / 0.34);
    if (protect.on) {
      // on the far half of the cards; it steps aside while they are up
      const aside = clamp((Math.abs(cards.v.x) + wave.k.x + (inFlight() ? 1 : 0) - 0.05) * 3);
      at.set(CARDS[0] + cards.slide.x.x * (1 - aside) + aside * 0.17, TOP + 0.007 * (1 - aside),
        CARDS[1] + cards.slide.z.x * (1 - aside) - 0.03);
      if (k >= 1) protect.pos.lerp(at, 1 - Math.exp(-dt * 16));
    } else at.set(STACK[0], TOP + 0.03, STACK[1]);
    if (k < 1) {
      protect.pos.lerpVectors(protect.from, at, ease(k));
      protect.pos.y += Math.sin(Math.PI * k) * 0.09;
    } else if (!protect.on) {
      mine.protect = 0;
      thud('chip');
      return false;
    }
    return true;
  }

  // Playing with your stack while you wait. It changes nothing.
  function riffleChips() {
    if (riffleT >= 0) return;
    riffleT = 0;
    onGesture('riffle');
    sfx('chips');
  }
  const riffle = (spot, k) => {
    const q = clamp(riffleT / 0.9 * 1.5 - k * 0.055), up = Math.sin(Math.PI * q);
    return [(k % 2 ? 1 : -1) * 0.026 * up, 0.02 * up + 0.012 * Math.max(0, Math.sin(Math.PI * (q * 2 - 1))), 0];
  };

  // Pull your winnings home.
  function rakePot() {
    if (!mine.rake || rake.t >= 0) return;
    rake.t = 0;
    rake.start = rake.r.x;
    sfx('chips');
  }
  const potPile = { key: 'rake', value: 0, high: 4, spots: CHIP_SPOTS, x: 0, y: TOP, z: 0, moving: false };
  function movePot(dt) {
    if (!mine.rake) {
      rake.t = -1;
      rake.wait = 0;
      rake.r.set(0);
      return false;
    }
    let r;
    if (rake.t >= 0) {
      rake.t += dt;
      r = lerp(rake.start, 1, ease(clamp(rake.t / 0.6)));
      rake.r.set(r);
      if (rake.t >= 0.6) {
        mine.raked();
        thud('chip');
        rake.t = -1;
        return false;
      }
    } else {
      const pulling = drag?.started && drag.kind === 'pot';
      r = rake.r.step(pulling ? drag.r : 0, dt);
      if (!pulling) rake.wait += dt;
      if (rake.wait >= RAKE_AFTER) rakePot();
    }
    Object.assign(potPile, { value: mine.rake, x: lerp(POT[0], STACK[0], r), z: lerp(POT[1], STACK[1], r),
      moving: rake.t >= 0 || Math.abs(r) > 0.005 });
    return true;
  }

  // A knock on the felt.
  let tone = null;
  function knockSound() {
    if (muted()) return;
    try {
      tone ||= new (window.AudioContext || window.webkitAudioContext)();
      if (tone.state !== 'running') tone.resume().catch(() => {});
      const t = tone.currentTime, osc = tone.createOscillator(), gain = tone.createGain();
      osc.frequency.setValueAtTime(210, t);
      osc.frequency.exponentialRampToValueAtTime(68, t + 0.09);
      gain.gain.setValueAtTime(0.7, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      osc.connect(gain).connect(tone.destination);
      osc.start(t);
      osc.stop(t + 0.15);
    } catch (e) { /* sound is optional */ }
  }
  const knockSpot = () => roam.on ? [roam.x, roam.z] : FELT;
  function knockFelt() {
    knockT = 0;
    onGesture('knock');
    knockSound();
    mine.knock?.(...knockSpot());          // what lies near jumps
  }

  function flickDeck() {
    if (!mine.flick()) return;
    flickT = 0;
    sfx('deal');
    sel = 'cards';
  }

  function turnOver() {
    flipT = 0;
    tidy();
    wave.on = false;
    cards.mode = 'table';
    cards.flights = [];
    cards.v.set(0);
    mine.gone = false;
    mine.cards.length = 0;
    protectCards(false);
    sfx('flip');
    const no = () => say('Not now');
    Promise.resolve(show?.()).then(done => { if (done === false) no(); }, no);
  }

  // ================================================================== moves (the only calls to the server)

  function send(move, undo) {
    const key = sentKey = turnKey;
    const failed = () => {
      if (sentKey === key) sentKey = '';     // refused or lost: the turn is still yours to try again
      say('That did not go through');
      undo();
    };
    Promise.resolve(act(move)).then(done => { if (done === false) failed(); }, failed);
  }

  function finishBet() {
    if (chips.mode !== 'drop') return;
    const level = chips.level;
    if (!can()) return takeBackChips();
    chips.mode = 'sent';
    mine.add = level.add;                  // the chips stay over the line while the table hears about it
    send(level.type === 'call' ? { type: 'call' } : { type: 'raise', to: level.to }, () => {
      if (!mine.hold) { chips.mode = 'rest'; return; }
      betSpot(chips.pos);
      takeBackChips();
    });
  }

  function commitChips(confirmed, splash = false) {
    const level = current();
    if (!level || !can()) return takeBackChips();
    const big = level.type === 'call' && level.add * 3 > me().chips;
    if ((level.allIn || big) && !confirmed) {   // everything, or more than a third: ask once more, however chosen
      chips.mode = 'confirm';
      chips.free = null;
      sfx('turn');
      return;
    }
    dropChips(level, splash);
  }

  function fold(slide, sure = false) {
    if (!can() || !haveCards()) { setDown(); return; }
    protectCards(false);
    throwCards(slide);
    send(sure ? { type: 'fold', sure: true } : { type: 'fold' }, () => {
      mine.gone = false;
      mine.cards.length = 0;
      cards.flights = [];
      cards.mode = 'table';
      cards.v.set(-0.9);                   // they slide back to you
      sel = 'cards';
    });
  }

  function knock() {
    knockFelt();
    knocks = now() - lastKnock < KNOCK_PAIR ? knocks + 1 : 1;
    lastKnock = now();
    if (!myTurn() || knocks < 2) return;
    knocks = 0;
    if (view.options.need > 0) return say(`No check: call ${view.options.need} or fold`);
    if (!can()) return;
    say('Check');
    send({ type: 'check' }, () => {});
  }

  function muckUnseen() {                  // the hand is over: push them away without showing
    protectCards(false);
    throwCards(true);
    say('Cards away, unseen');
  }

  function pressButton(id) {
    if (!offered().includes(id)) return;
    sfx('click');
    if (id === 'check') {
      if (!can()) return;
      knockFelt();
      say('Check');
      send({ type: 'check' }, () => {});
    } else if (extra(id)) {
      extra(id).press();
    } else if (id === 'time') {
      const no = () => say('No more time');
      Promise.resolve(extend?.()).then(done => done === false ? no() : say('More time'), no);
    } else if (id === 'show') turnOver();
    else if (id === 'muck') muckUnseen();
    else {
      taught = true;
      try { localStorage.setItem(TAUGHT, '1'); } catch (e) { /* storage blocked */ }
      backAgain();
    }
  }

  // ================================================================== pinch and swipe

  function tap() {
    if (!view || now() < holdUntil || stale()) return;      // stale: the pinch began before your turn did
    squeeze = 1;
    if (isButton(sel)) return pressButton(sel);
    if (sel === 'deck') return flickDeck();
    if (sel === 'pot') return rakePot();
    if (sel === 'felt') return knock();
    if (sel === 'cards') {
      if (!atCards()) return;
      if (cards.mode === 'askFold') return fold(false);
      if (cards.mode === 'askShow') return turnOver();
      if (canShow()) { cards.mode = 'askShow'; sfx('click'); return; }
      return cards.mode === 'table' ? peek() : setDown();
    }
    if (chips.mode === 'confirm') return commitChips(true);
    if (!myTurn()) return riffleChips();
    if (!can() || !chipsFree()) return;
    if (chips.mode === 'hold') return commitChips(false);
    chips.levels = betLevels();
    if (chips.levels[0]?.type !== 'call') return say(chips.levels.length ? '↑ adds chips to bet' : 'Nothing to bet');
    pushChips(0);
    commitChips(false);
  }

  function swipe(key) {
    if (!view || drag) return;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const list = things();
      const from = Math.max(0, list.indexOf(sel));
      const to = clamp(from + (key === 'ArrowLeft' ? -1 : 1), 0, list.length - 1);
      if (list[to] !== sel) { choose(list[to]); sfx('click'); }
      return;
    }
    const up = key === 'ArrowUp';
    if (isButton(sel)) {                      // up and down also walk along them
      const list = offered(), to = list[clamp(list.indexOf(sel) + (up ? -1 : 1), 0, list.length - 1)];
      if (to && to !== sel) { choose(to); sfx('click'); }
    } else if (sel === 'cards') {
      if (!atCards()) return;
      if (up) {
        if (handOver()) { if (haveCards() && canShow()) muckUnseen(); return; }
        if (!myTurn()) return say('Not your turn to fold');
        cards.mode = 'askFold';
        sfx('click');
      } else if (cards.mode === 'askFold' || cards.mode === 'askShow' || cards.mode === 'held') setDown();
      else if (haveCards()) pickUp();
    } else if (sel === 'chips') {
      if (!myTurn()) return up ? riffleChips() : protectCards(!protect.on);
      if (!chipsFree()) return;
      if (up) {
        if (chips.mode === 'confirm') return;
        const had = chips.mode === 'hold';
        if (!had) chips.levels = betLevels();
        if (!chips.levels.length) return say('Nothing to bet');
        if (!had) return pushChips(0);
        const i = chips.levels.findIndex(l => l.to > current().to);
        pushChips(i < 0 ? chips.levels.length - 1 : i);
      } else if (holding()) {
        let i = chips.levels.length - 1;
        while (i >= 0 && chips.levels[i].to >= current().to) i--;
        if (i >= 0) pushChips(i);
        else takeBackChips();
      } else protectCards(!protect.on);
    } else if (sel === 'felt') {
      if (!up) knock();
      else if (rowUp()) { choose(haveCards() ? 'cards' : 'chips'); sfx('click'); toRow(); }
    } else if (sel === 'pot') {
      if (!up) rakePot();
    } else if (sel === 'deck') flickDeck();
  }

  // ================================================================== pinch and move
  // Only how far the pointer has moved counts (drag.x, drag.y), in reaches. Cards follow the arm over the felt, rise
  // to your eyes as it goes up, and go anywhere once waved. Chips are pulled toward you for more and pushed away to
  // bet. An empty paw goes where you like on your side. Letting go fast throws.

  // What is near your paw, when it is not on anything.
  function nearThing() {
    const [x, z] = roam.on ? [roam.x, roam.z] : knockSpot();
    const far = (to, more = [0, 0]) => Math.hypot(x - to[0] - more[0], z - to[1] - more[1]);
    const toCards = atCards() ? far(CARDS, [cards.at.x, cards.at.z]) : 9, toStack = me()?.chips > 0 ? far(STACK) : 9;
    if (toCards < NEAR.cards && toCards <= toStack * 1.4) return 'cards';
    return toStack < NEAR.chips ? 'chips' : null;
  }
  // What a pinch takes hold of. Grabbing is generous: near counts. 'paw': nothing, the paw itself moves.
  function takeHold() {
    if (inFlight() && haveCards()) return 'cards';             // thrown cards can be snatched out of the air
    let thing = isButton(sel) ? back : sel;
    if (thing === 'felt') thing = nearThing() || 'paw';
    if (thing === 'cards' && !atCards()) thing = 'paw';
    if (thing === 'chips' && !(me()?.chips > 0 || holding())) thing = 'paw';
    return thing;
  }
  // One card or both: by the edge your paw is at.
  function takeCards() {
    cards.only = cards.loose ? null : cards.mode === 'held' || cards.mode === 'peek' ? cards.only : roam.pick;
    roam.pick = null;
    cards.tx = cards.at.x; cards.tz = cards.at.z; cards.side = 0; cards.closer = 0;
    if (!cards.loose) return;
    cards.caught = { t: 0, from: cards.last.map(c => c && { x: c.x, y: c.y, z: c.z, s: c.s, q: c.q.clone() }) };
    let sx = 0, sy = 0, n = 0;
    for (const c of cards.last) if (c) { const p = mine.project(c.x, c.y, c.z); sx += p.x; sy += p.y; n++; }
    cards.loose = null;
    if (!n) return;
    drag.caught = true;
    drag.waved = true;
    drag.ax = 300 - sx / n;                      // carried on from where you caught them
    drag.ay = (HELD_Y - sy / n) * R() / PX;
    wave.on = true;
    wave.x = wave.tx = clamp(sx / n - 300, -AIR_X, AIR_X);
    wave.y = wave.ty = clamp(sy / n - HELD_Y, -AIR_UP, AIR_DOWN);
    wave.k.set(1);
    sfx('click');
  }

  // Where the pointer is aimed does not matter, nor where on the screen: only how far it moves from there.
  function dragStart(e) {
    onButton = null;
    if (!active || !enabled || !view) return;
    if (e.button !== 0 || e.shiftKey || e.isPrimary === false) return;
    if (now() < armAt) return;
    if (drag) {                                                  // the last let-go never arrived
      if (e.pointerId === drag.id && now() - drag.at < 60) return;
      dragDrop();
    }
    // A still pinch on a button presses it (the button hears that itself). The glasses may also aim every pinch at
    // whatever button is lit, so it must still become a grab the moment your arm moves: offButton below.
    if (e.target.closest?.('button')) {
      onButton = { id: e.pointerId, lx: e.clientX, ly: e.clientY, x: 0, y: 0, at: now(), held: false };
      return;
    }
    grab(e, e.clientX, e.clientY, now(), e.target);
    e.preventDefault();
  }

  function offButton(e) {
    const b = onButton;
    if (e.pointerType === 'mouse' && !e.buttons && b.held) { onButton = null; return; }   // the let-go was lost
    if (e.buttons & 1) b.held = true;
    let mx = e.clientX - b.lx, my = e.clientY - b.ly;
    b.lx = e.clientX; b.ly = e.clientY;
    if (!mx && !my) { mx = e.movementX || 0; my = e.movementY || 0; }
    b.x += mx; b.y += my;
    if (Math.hypot(b.x, b.y) <= Math.max(OFF_BUTTON, JITTER * R())) return;
    onButton = null;
    if (!active || !enabled || !view) return;
    // counted from where the pinch began; the page takes the pointer, so letting go cannot click the button
    grab(e, e.clientX - b.x, e.clientY - b.y, b.at, document.body);
    dragMove(e);
  }

  // Take hold with this pinch. x, y: where it began; holder: who keeps the pointer till you let go.
  function grab(e, x, y, t, holder) {
    if (pending) { clearTimeout(pending.timer); pending = null; }     // this pinch belongs to the drag
    const kind = takeHold();
    drag = {
      id: e.pointerId, holder, lx: x, ly: y, x: 0, y: 0, at: t, stamp: now(), moved: t, hist: [[t, 0, 0]],
      far: 0, moves: 0, moving: false, started: false, kind, turn: turnKey, v: 0, r: 0, w: 0, flip: 0,
      from: 0, how: '', held: false, waved: false, caught: false, said: false, ax: 0, ay: 0, tall: 0, pressed: 0, up: 0,
      turns: { x: { dir: 0, edge: 0 }, y: { dir: 0, edge: 0 } }, back: [], x0: 0, y0: 0,
      heading: null, curl: 0, straight: 0, dialling: false, clicked: 0, mark: null, pull: 0, riffled: false, play: false,
      twist: typeof e.twist === 'number' ? e.twist : 0, goneX: 0, goneY: 0
    };
    clawSounds.unlock();
    if (kind === 'cards') {
      drag.held = cards.mode === 'held';
      drag.from = drag.held ? 1 : cards.mode === 'peek' ? PICK : 0;
      drag.v = drag.from;
      drag.x0 = cards.at.x; drag.y0 = cards.at.z;
      takeCards();
      if (haveCards()) grip.grab(t, cardHolds('front'));
    } else if (kind === 'paw') {
      const [px, pz] = roam.on ? [roam.x, roam.z] : sel === 'felt' ? FELT : sel === 'chips' ? STACK : CARDS;
      Object.assign(roam, { x: px, z: pz });
    }
    squeeze = 1;
    try { holder.setPointerCapture?.(e.pointerId); } catch (err) { /* a made-up pointer in a test */ }
  }

  // there and back again: each turn-back is remembered, to tell a wave or a shake from a throw
  function turnsBack(d, t) {
    for (const axis of ['x', 'y']) {
      const s = d.turns[axis], v = d[axis], far = R() * 0.17;
      if (!s.dir) { if (Math.abs(v - s.edge) > far) { s.dir = Math.sign(v - s.edge); s.edge = v; } }
      else if ((v - s.edge) * s.dir > 0) s.edge = v;
      else if ((s.edge - v) * s.dir > far) { s.dir = -s.dir; s.edge = v; d.back.push([t, axis]); }
    }
    while (d.back.length && t - d.back[0][0] > 900) d.back.shift();
  }
  const waving = (d, t) => d.back.filter(b => t - b[0] < 900).length >= 2;
  // chips waved about are never a bet: to and fro from side to side, or up and down more than pull-then-push
  const shaking = (d, t) => {
    const back = d.back.filter(b => t - b[0] < 900);
    return back.filter(b => b[1] === 'x').length >= 2 || back.filter(b => b[1] === 'y').length >= 3;
  };

  // the speed of your arm just now, in reaches a second; nothing if it had stopped
  function velocity(d, t) {
    if (d.thrown) return d.thrown;          // the camera says how fast the hand was going as the fingers opened
    const h = d.hist, last = h[h.length - 1];
    if (h.length < 2 || t - d.moved > 110) return { x: 0, y: 0, speed: 0 };
    let i = h.length - 2;
    while (i > 0 && last[0] - h[i][0] < 45) i--;
    const span = Math.max(16, last[0] - h[i][0]) / 1000 * R();
    const x = (last[1] - h[i][1]) / span, y = (last[2] - h[i][2]) / span;
    return { x, y, speed: Math.hypot(x, y) };
  }
  // how far it came up the screen in the last quarter second, in reaches: a throw is one decided stroke
  function stroke(d, t) {
    let low = d.y;
    for (const [at, , y] of d.hist) if (t - at < 280) low = Math.max(low, y);
    const seen = (low - d.y) / R();
    // the camera may have no picture between the start and the end of a flick: its speed says how far the last of it
    // went (never more than your hand really rose)
    return d.thrown ? Math.max(seen, Math.min(-d.y / R(), -d.thrown.y / 10)) : seen;
  }

  // ---- the dial: a small circle of the arm turns the bet, one way more, the other less
  function circle(d) {
    const size = R() * 0.05;
    if (!d.mark) { d.mark = { x: 0, y: 0, atX: 0, atY: 0 }; return; }
    const dx = d.x - d.mark.x, dy = d.y - d.mark.y;
    if (Math.hypot(dx, dy) < size) return;
    const heading = Math.atan2(dy, dx);
    d.mark.x = d.x; d.mark.y = d.y;
    if (d.heading !== null) {
      const turn = wrap(heading - d.heading);
      if (Math.abs(turn) > 2.2) stopCircle(d);                              // there and back is not a circle
      else if (Math.abs(turn) < 0.1) { if (++d.straight >= 3) stopCircle(d); }
      else {
        d.straight = 0;
        if (!d.curl || (Math.sign(turn) !== Math.sign(d.curl) && Math.abs(turn) > 0.3)) {
          stopCircle(d);
          Object.assign(d.mark, { atX: d.x - dx, atY: d.y - dy, to: chips.to, idx: chips.idx, u: chips.u });
        }
        d.curl += turn;
      }
    }
    d.heading = heading;
    if (!d.dialling && Math.abs(d.curl) >= DIAL_START) {
      d.dialling = true;                                   // the circle was no push and no pull: undo what it did
      if (d.mark.to !== undefined && holding()) {
        Object.assign(chips, { to: d.mark.to, idx: d.mark.idx, u: d.mark.u });
        mine.hold = current().add;
      }
      d.clicked = d.curl - Math.sign(d.curl) * DIAL_CLICK;
    }
    if (!d.dialling) return;
    while (d.curl - d.clicked >= DIAL_CLICK) { dial(1); d.clicked += DIAL_CLICK; }        // clockwise: more
    while (d.clicked - d.curl >= DIAL_CLICK) { dial(-1); d.clicked -= DIAL_CLICK; }
  }
  function stopCircle(d) {
    if (d.dialling) {                                      // where the circle took your paw does not count
      d.back.length = 0;                                   // ...nor do its turns: it was no shake
      d.goneX += d.x - d.mark.atX;
      d.goneY += d.y - d.mark.atY;
    }
    d.curl = 0;
    d.dialling = false;
  }
  // a pointer that can be twisted (a pen says so; the glasses have not yet told us)
  function twisted(d, twist) {
    let turn = ((twist - d.twist + 540) % 360) - 180;
    while (Math.abs(turn) >= 15) {
      const step = Math.sign(turn);
      dial(step);
      d.twist = (d.twist + step * 15 + 360) % 360;
      turn -= step * 15;
    }
  }

  function dragMove(e) {
    if (onButton && e.pointerId === onButton.id) return offButton(e);
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    // a let-go that never arrived: a mouse that has been saying its button is down now says it is up
    if (e.type !== 'pointerup' && e.pointerType === 'mouse' && e.buttons === 0 && d.pressed >= 2) {
      if (++d.up >= 2) dragDrop();
      return;
    }
    d.up = 0;
    // what moved: the change in where the pointer says it is, or failing that how far it says it moved
    let mx = e.clientX - d.lx, my = e.clientY - d.ly;
    d.lx = e.clientX; d.ly = e.clientY;
    if (!mx && !my) { mx = e.movementX || 0; my = e.movementY || 0; }
    const cap = R() * 3;
    mx = clamp(mx, -cap, cap); my = clamp(my, -cap, cap);
    const t = now();
    d.stamp = t;
    if (mx || my) {
      d.moves++;
      d.moved = t;
      d.x += mx; d.y += my;
      if (e.buttons & 1) d.pressed++;
      d.hist.push([t, d.x, d.y]);
      while (d.hist.length > 2 && t - d.hist[1][0] > 400) d.hist.shift();
      d.far = Math.max(d.far, Math.hypot(d.x, d.y));
      turnsBack(d, t);
    }
    const reachNow = R();
    grip.move(d.x / reachNow, d.y / reachNow, t);
    if (d.kind === 'chips' && typeof e.twist === 'number' && e.twist !== d.twist) twisted(d, e.twist);
    if (!d.moving) {
      if (d.far < reachNow * JITTER) return;
      d.moving = true;
      if (d.kind === 'paw') Object.assign(roam, { on: true, pick: null });
    }
    if (!d.started && d.kind !== 'paw') dragBegin(d, d.x, d.y, d.far, reachNow);
    follow(d, mx, my, reachNow, t);
  }

  function follow(d, mx, my, reachNow, t) {
    // distance beyond the dead zone, so nothing jumps as the drag starts
    const past = v => beyond(v, DEAD * reachNow * 0.5) / reachNow;
    const free = v => beyond(v, JITTER * reachNow) / reachNow;
    if (d.kind === 'paw') {
      yours = true;
      roam.x = clamp(roam.x + mx / reachNow * PX / TABLE_X, -ROAM.x, ROAM.x);
      roam.z = clamp(roam.z + my / reachNow * PX / TABLE_Z, ROAM.z0, ROAM.z1);
      if (waving(d, t)) {
        roam.waving = 0.5;
        if (t - roam.said > 1500) { roam.said = t; onGesture('wave'); }
      }
      const near = nearThing() || 'felt';
      if (near !== sel) { if (!isButton(sel)) back = sel; sel = near; }     // what a pinch would take lights up
    } else if (d.kind === 'cards') {
      if (!haveCards() && d.how !== 'flip') return;
      const up = past(-d.y), side = free(d.x) * PX;
      if (d.how === 'flip') {
        d.flip = Math.abs(d.x) / reachNow;
        d.tall = Math.max(d.tall, Math.abs(d.y) / reachNow);
      }
      d.v = clamp(d.from + up, 0, 1);
      cards.closer = clamp(d.from + up - 1, 0, 0.45);
      cards.side = side;
      if (!d.waved && d.how !== 'flip' && Math.abs(d.x) > reachNow * SIDEWAYS && Math.abs(d.x) > Math.abs(d.y) * 0.5) {
        d.waved = true;                             // they come off the felt into your paws, free to go anywhere
        d.ay = d.held ? 0 : d.y;
      }
      if (d.waved) {
        if (!wave.on) { wave.on = true; if (!d.said) { d.said = true; onGesture('wave'); } }
        wave.tx = clamp((d.x / reachNow) * PX - d.ax, -AIR_X, AIR_X);
        wave.ty = clamp(((d.y - d.ay) / reachNow) * PX, -AIR_UP, AIR_DOWN);
        cards.tx = 0; cards.tz = 0; cards.side = 0;
      } else {                                      // over the felt: sideways one for one, and toward you
        cards.tx = clamp(d.x0 + side / TABLE_X, -0.45, 0.45);
        cards.tz = clamp(d.y0 + Math.max(0, -(d.from + up)) * PX / TABLE_Z, -0.05, 0.17);
      }
    } else if (d.kind === 'chips') {
      followChips(d, past, reachNow, t);
    } else if (d.kind === 'pot') d.r = clamp(d.y / reachNow);
  }

  function followChips(d, past, reachNow, t) {
    if (!d.started) return;
    circle(d);
    const x = d.x - d.goneX, y = d.y - d.goneY;
    if (!d.play && !holding()) return;
    chips.free ||= new V3();
    chips.free.set(clamp(STACK[0] + x / reachNow * 0.45, -0.36, 0.36), TOP + 0.075 + clamp(velocity(d, t).speed * 0.01, 0, 0.07),
      clamp(STACK[1] + y / reachNow * 0.2, 0.49, 0.88));
    if (d.play) return;
    // a shake from side to side riffles your chips, and takes the bet right off the table
    const xs = d.back.filter(b => b[1] === 'x' && t - b[0] < 900).length;
    const tall = d.hist.reduce((m, h) => t - h[0] < 500 ? Math.max(m, Math.abs(h[2] - d.y)) : m, 0);
    if (!d.riffled && xs >= 2 && tall < reachNow * 0.13 && !d.dialling && Math.abs(d.curl) < 2) {
      d.riffled = true;
      takeBackChips();
      riffleChips();
      return;
    }
    if (d.riffled || d.dialling || d.turn !== turnKey || !can()) return;
    chips.u = d.from + past(-y);
    // pulled toward you: more, and it stays until you pull farther or turn the dial
    const n = chips.levels.length, pull = past(y) - d.from;
    const idx = n > 1 ? Math.min(n - 1, Math.floor(pull / (PULL_ALL / (n - 1)) + 0.02)) : 0;
    if (idx > d.pull) {                                     // never less than you have dialled
      d.pull = idx;
      if (chips.levels[idx].to > current().to) pushChips(idx, chips.u);
    }
  }

  // The first move past the dead zone decides what the drag is. False: it is nothing.
  function dragBegin(d, dx, dy, far, reachNow) {
    if (far < reachNow * DEAD) return false;
    const sideways = Math.abs(dx) > Math.abs(dy) * 1.4;
    const nothing = why => {                    // never silently: say what would have worked
      if (!d.told && far > reachNow * 0.4) { d.told = true; say(why, 2.2); }
      return false;
    };
    if (d.kind === 'cards') {
      const flip = sideways && canShow() && !d.held && !d.caught;
      if (!flip && !haveCards()) return nothing('You have no cards');
      d.how = flip ? 'flip' : 'slide';
      sfx('click');
    } else if (d.kind === 'chips') {
      if (myTurn() && can() && chipsFree()) {
        if (!holding()) {
          chips.levels = betLevels();
          if (!chips.levels.length) return false;
          pushChips(0, 0);                        // your paw picks up exactly the call, or the smallest bet
        }
        d.how = 'push';
        d.from = holding() ? chips.u : 0;
        d.pull = chips.idx;
      } else {
        if (!takeHandful()) return false;         // not your turn: chips to play with, nothing to bet
        d.how = 'play';
        d.play = true;
      }
    } else if (d.kind === 'pot') {
      if (!mine.rake || rake.t >= 0 || dy < 0) return nothing('Pull the pot toward you');
    } else if (d.kind === 'deck') {
      flickDeck();
      return false;
    } else return nothing('Swipe to move your paw');
    d.started = true;
    return true;
  }

  // Learn how big this device's numbers are. Only ever grows at once; false means "do not act on this one".
  function autoScale(d, grow = true) {
    weak = 0;
    if (d.id === CAMERA_POINTER) return true;   // the camera already counts in reaches: nothing to learn from it
    const reachNow = R();
    if (d.far > reachNow * 3.5) {
      reach = clamp(d.far * speed / 1.2, 30, 4000);
      saveReach();
      return false;
    }
    if (grow && d.far > reachNow * 1.9) {
      reach = clamp(lerp(reach, d.far * speed / 1.9, 0.5), 30, 4000);
      saveReach();
    }
    return true;
  }

  // you have let go of your cards: a smooth, clean lift snaps crisply flat
  function letGoGrip() {
    if (grip.held && grip.release(now()).perfect) clawSounds.play('snap', 1);
  }

  // What letting go of your cards would do just now. The screen says it before you do it (see hintText).
  function cardFate(d, t) {
    const vel = velocity(d, t), both = cards.only === null, up = -vel.y;
    // (a camera sees a flick in very few pictures, and says its speed itself)
    const camera = d.id === CAMERA_POINTER, fling = camera ? CAMERA_COMMIT : FLING, commit = camera ? CAMERA_COMMIT : COMMIT;
    const thrown = (d.moves >= 3 || (!!d.thrown && d.moves >= 1)) && (up > Math.abs(vel.x) ? up >= fling : vel.speed >= THROW);
    if (d.how === 'flip' && d.flip >= 0.85 && d.tall < 0.35 && !waving(d, t) && !thrown && canShow()) return { what: 'show', vel };
    // a fold: both cards, one decided stroke straight up the screen, fast. Never a wave.
    const clean = thrown && up >= commit && up >= Math.abs(vel.x) * 1.2 && !waving(d, t) && stroke(d, t) >= 0.45 &&
      d.far <= R() * 3.5 && both && haveCards();
    if (clean && handOver() && canShow()) return { what: 'muck', vel };
    if (clean && !handOver() && can() && d.turn === turnKey) return { what: 'fold', vel };
    if (thrown) return { what: vel.y > Math.abs(vel.x) ? 'slap' : 'fly', vel };
    if (d.held ? d.v >= 0.6 : d.v >= HELD) return { what: 'hold', vel };      // from your paws, a short way down sets them
    // set down where it is, or home again if that is off your side of the table
    const x = d.waved ? wave.tx / TABLE_X : cards.tx, z = d.waved ? 0 : cards.tz;
    if (!both || Math.abs(x) > 0.3) return { what: 'home', vel, x: 0, z: 0 };
    const moved = Math.abs(x) > 0.035 || z > 0.02;
    return { what: moved ? 'stay' : 'down', vel, x: clamp(x, PLACE.x0, PLACE.x1), z: clamp(z, PLACE.z0, PLACE.z1) };
  }
  const freeAgain = () => !!freeFold && freeFold.turn === turnKey && now() - freeFold.at < 8000;

  function dropCards(d, t) {
    let fate = cardFate(d, t);
    wave.on = false;
    // Your real hand: a throw is only a fold if the screen said so while you still held them. Otherwise they just
    // fly and land, and you can pick them up and throw again.
    if (d.id === CAMERA_POINTER && fate.what === 'fold' && !d.warned) fate = { what: 'fly', vel: fate.vel };
    const down = () => { cards.mode = 'table'; cards.only = null; };
    // too big a movement for one go: it only teaches the hand speed
    if (!d.waved && !autoScale(d, !['fly', 'slap', 'fold', 'muck'].includes(fate.what))) {
      cards.mode = d.held ? 'held' : 'table';
      return say('Hand speed adjusted: try again', 2.4);
    }
    if (fate.what === 'show') return turnOver();
    if (fate.what === 'muck') return muckUnseen();
    if (fate.what === 'fold') {
      if (view.options.need > 0) return fold(false);
      if (freeAgain()) { freeFold = null; return fold(false, true); }
      freeFold = { turn: turnKey, at: now() };              // checking costs nothing: ask before throwing them away
      say('Fold for free? Throw again', 5);
      fate = { what: 'fly', vel: fate.vel };
    }
    if (fate.what === 'fly') return launch(fate.vel);
    if (fate.what === 'slap') {                             // brought down hard: they smack the felt
      down();
      cards.v.set(0);
      wave.k.set(0);
      knockSound();
      mine.knock?.(CARDS[0] + cards.at.x, CARDS[1] + cards.at.z);
      return;
    }
    if (fate.what === 'hold') {
      if (cards.mode !== 'held') pickUp();
      return;
    }
    Object.assign(cards.at, { x: fate.x, z: fate.z });
    if (d.from > 0 || d.waved || fate.what === 'stay') sfx('deal');
    down();
  }

  function dropHeldChips(d, t) {
    const vel = velocity(d, t), up = -vel.y, x = d.x - d.goneX, y = d.y - d.goneY;
    const onCards = haveCards() && !d.riffled &&
      ((x > R() * 0.55 && x > Math.abs(y) * 1.4) ||
        (chips.free && Math.hypot(chips.free.x - CARDS[0] - cards.at.x, chips.free.z - CARDS[1]) < 0.14));
    if (d.play) {
      if (chips.mode !== 'play') return;
      if (onCards) { takeBackChips(); return protectCards(true); }
      return d.moves >= 3 && vel.speed >= THROW ? tossChips(vel) : takeBackChips();
    }
    if (!holding()) return;
    if (onCards) { takeBackChips(); return protectCards(true); }
    if (shaking(d, t) && !d.dialling) return takeBackChips();                    // waved about: nothing is bet
    const fling = d.moves >= 2 && up >= COMMIT && up >= Math.abs(vel.x) && stroke(d, t) >= 0.4;
    if (!autoScale(d, !fling)) {
      takeBackChips();
      return say('Hand speed adjusted: try again', 2.4);
    }
    if (d.turn === turnKey && can() && d.moves >= 2 && (chips.u >= BET_LINE || fling)) commitChips(false, fling);
    else takeBackChips();
  }

  // A quick pinch of your real hand never presses, answers or bets: those need it held (js/handinput.js).
  const cameraMayTap = d => d.id !== CAMERA_POINTER || !(isButton(sel) || asking() || (sel === 'chips' && myTurn()));

  function dragEnd(e) {
    if (onButton && e.pointerId === onButton.id) onButton = null;      // it never moved: the button's pinch
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    if (e.clientX !== d.lx || e.clientY !== d.ly) dragMove(e);      // the last of the movement may come with the let-go
    if (drag !== d) return;
    drag = null;
    if (d.id === CAMERA_POINTER && e.handSpeed) {
      const x = e.handSpeed.x / R(), y = e.handSpeed.y / R();
      d.thrown = { x, y, speed: Math.hypot(x, y) };
    }
    letGoGrip();
    const t = now();
    if (!d.started && d.kind !== 'paw') {
      wave.on = false;
      if (d.caught) return void (cards.mode = 'table');
      if (d.far < R() * JITTER && t - d.at < 500) return cameraMayTap(d) ? pointerTap() : undefined;
      // long, deliberate and still too small, twice over: the numbers on this device are small
      if (d.id !== CAMERA_POINTER && d.far >= R() * JITTER && t - d.at > 500 && d.moves >= 6 && ++weak >= 2) {
        reach = clamp(Math.max(d.far * speed * 2.2, reach * 0.6), 50, 4000);
        weak = 0;
        saveReach();
        say('Hand speed adjusted');
      }
      return;
    }
    if (d.kind === 'paw') {
      if (!d.moving) return d.far < R() * JITTER && t - d.at < 500 && cameraMayTap(d) ? pointerTap() : undefined;
      dragEndAt = t;
      return restPaw();
    }
    dragEndAt = t;
    if (d.kind === 'cards') dropCards(d, t);
    else if (d.kind === 'chips') dropHeldChips(d, t);
    else if (d.kind === 'pot') { if (d.r >= 0.45) rakePot(); }
  }

  // The empty paw stays where you leave it, clear of the board and the plates; near a thing, it goes to it.
  function restPaw() {
    roam.x = clamp(roam.x, -REST.x, REST.x);
    roam.z = clamp(roam.z, REST.z0, REST.z1);
    const thing = nearThing();
    if (thing) {
      const beside = roam.x - CARDS[0] - cards.at.x;
      roam.pick = thing === 'cards' && Math.abs(beside) > 0.075 ? (beside > 0 ? 0 : 1) : null;
      roam.on = false;
      sel = thing;
      if (thing === 'chips' && myTurn()) holdUntil = now() + 500;     // no call by the tail of the same pinch
    } else sel = 'felt';
  }

  // Cancelled, or the pointer went away: whatever you hold floats gently back.
  function dragDrop() {
    onButton = null;
    const d = drag;
    if (!d) return;
    drag = null;
    letGoGrip();
    dragEndAt = now();
    wave.on = false;
    if (d.kind === 'paw') { if (d.moving) restPaw(); return; }
    if (d.kind === 'cards') { cards.mode = d.held ? 'held' : 'table'; if (!d.held) cards.only = null; }
    if (d.kind === 'chips') takeBackChips();
  }

  // ---------------------------------------------------------------- one pinch counts once

  function pointerTap() {
    if (!keys && !asking()) return;              // the pinch was for one of the game's buttons
    const t = now();
    if (lastTap.src === 'key' && t - lastTap.at < SAME_PINCH) return;
    lastTap = { src: 'pointer', at: t };
    tap();
  }
  function keyTap() {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending = null;
    if (drag) return;
    lastTap = { src: 'key', at: now() };
    tap();
  }

  // A wheel, or a key that reads like a dial turning (the glasses may send a twist as either), while chips are in
  // your paw: up or right is more, down or left is less.
  function dialKey(e) {
    if (!holding()) return false;
    const step = /(Up|Right|Next)$|^[+=]$/.test(e.key) ? 1 : /(Down|Left|Prev|Previous)$|^-$/.test(e.key) ? -1 : 0;
    if (!step || ARROWS.has(e.key)) return false;
    e.preventDefault();
    e.stopImmediatePropagation();
    dial(step);
    return true;
  }
  function wheel(e) {
    if (!active || !enabled || !holding()) return;
    e.preventDefault();
    const turn = (e.deltaY || e.deltaX) * (e.deltaMode ? 40 : 1);
    if (!turn) return;
    wheelSum += clamp(turn, -100, 100);
    while (Math.abs(wheelSum) >= 40) {
      dial(wheelSum < 0 ? 1 : -1);
      wheelSum -= Math.sign(wheelSum) * Math.min(Math.abs(wheelSum), 100);
    }
  }

  function keyDown(e) {
    if (!active || !enabled) return;
    if (e.key === 'Escape' || e.key === 'Backspace') { cancel(); return; }   // goes on to open the menu
    if (dialKey(e)) return;
    // a swipe after a long stillness: the let-go was lost, put it back and take the swipe
    if (drag && ARROWS.has(e.key) && now() - drag.stamp > STALE) dragDrop();
    if (!keys && !asking()) return;                                          // the game's row of buttons has these
    const swiped = ARROWS.has(e.key);
    if (!swiped && e.key !== 'Enter') return;
    clawSounds.unlock();
    e.preventDefault();
    e.stopImmediatePropagation();
    try { sound.unlock?.(); } catch (err) { /* sound is optional */ }
    const t = now();
    if (t < armAt) return;
    if (swiped) { keyTap(); swipe(e.key); return; }
    if (e.repeat || drag) return;
    if (t - dragEndAt < AFTER_DRAG || (lastTap.src === 'pointer' && t - lastTap.at < SAME_PINCH)) return;
    keyTap();
    // wait a moment: if this pinch turns into a drag, the Enter must not act
    pending = { at: t, timer: setTimeout(keyTap, ENTER_MAX) };
  }
  function keyUp(e) {
    if (e.key !== 'Enter' || !pending || !active) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    clearTimeout(pending.timer);
    pending.timer = setTimeout(keyTap, Math.max(0, pending.at + ENTER_WAIT - now()));
  }

  addEventListener('keydown', keyDown, true);
  addEventListener('keyup', keyUp, true);
  addEventListener('pointerdown', dragStart);
  addEventListener('pointermove', dragMove);
  addEventListener('pointerup', dragEnd);
  addEventListener('wheel', wheel, { passive: false });
  addEventListener('pointercancel', e => {
    if (onButton && e.pointerId === onButton.id) onButton = null;
    if (drag && e.pointerId === drag.id) dragDrop();
  });
  // Only from whoever holds it for us: a touch on a button lets go of it when the page takes the pointer over.
  addEventListener('lostpointercapture', e => { if (drag && e.pointerId === drag.id && e.target === drag.holder) dragDrop(); });
  addEventListener('blur', dragDrop);
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); });

  // ================================================================== the paws

  let paws = null, pawKey = '', waiting = true;          // waiting: the first paws are still loading
  function dress(avatar) {
    const key = JSON.stringify(avatar);
    if (key === pawKey) return;
    pawKey = key;
    buildHand(avatar).then(hand => {
      waiting = false;
      if (pawKey !== key) return hand.dispose();
      paws?.dispose();
      paws = hand;
      grip.setSpecies(hand.rig?.species);
      root.add(hand.group);
      mine.manual = enabled;                 // until now the table laid your chips out clear of the buttons
      mine.touch();
      onReady(true);
    }).catch(err => {
      waiting = false;
      console.warn('your paws could not be built', err);
      if (!paws) onReady(false);
    });
  }

  // one paw: [x, y, z, yaw, pitch, roll, curl, and how much of each of SHAPES]
  const springs = [0, 1].map(() => Array.from({ length: 7 + SHAPES.length }, () => new Spring(0, 190, 22)));
  let placed = false;
  const tip = new V3(), wrist = new V3(), dir = new V3(), rot = new THREE.Euler(0, 0, 0, 'YXZ');
  const aim = (w, t, roll, curl, shape) => {
    dir.subVectors(t, w).normalize();
    let yaw = Math.atan2(dir.x, dir.z);
    if (yaw < 0) yaw += Math.PI * 2;
    return [w.x, w.y, w.z, yaw, -Math.asin(dir.y), roll, curl, ...SHAPES.map(name => shape?.[name] || 0)];
  };
  // one of the places of pawPlaces(), and a pose given by points of the world
  const to = (place, roll, curl, shape, dx = 0, dz = 0) => {
    wrist.fromArray(place.wrist); wrist.x += dx; wrist.z += dz;
    tip.fromArray(place.tip); tip.x += dx; tip.z += dz;
    return aim(wrist, tip, roll, curl, shape);
  };
  const points = (w, t, roll, curl, shape) => aim(wrist.set(...w), tip.set(...t), roll, curl, shape);
  const blend = (a, b, k) => a.map((v, i) => lerp(v, b[i], k));

  const eyeAt = new V3(), ahead = new V3(), probe = new V3();
  // how far ahead of your eyes a point is, in metres, and how many metres one step of scene.you.unproject is
  function measure(point) {
    mine.unproject(300, 300, 0, eyeAt);
    ahead.set(0, 0, -1).applyQuaternion(mine.facing);
    const unit = mine.unproject(300, 300, 1, probe).sub(eyeAt).dot(ahead);
    return { far: probe.copy(point).sub(eyeAt).dot(ahead), unit };
  }
  // the four corners of your card as it lies just now, on the screen and in the world
  function cornersOf(card) {
    const c = cards.last[card];
    if (!c) return [];
    const out = [];
    // a squeeze curls one end up and over (cards.js: beyond 0.3 of the card it follows a circle)
    const bend = c.bend || 0, curl = bend > 0.001 ? 0.7 * 0.166 / bend : 0;
    const curled = curl ? [-0.2 * 0.166 + curl * Math.sin(bend), -curl * (1 - Math.cos(bend))] : [0.083, 0];
    for (const i of [-1, 1]) for (const [y, z] of [[-0.083, 0], curled]) {
      corner.set(i * 0.059 * c.s, y * c.s, z * c.s).applyQuaternion(c.q);
      corner.x += c.x; corner.y += c.y; corner.z += c.z;
      const p = mine.project(corner.x, corner.y, corner.z);
      out.push({ x: p.x, y: p.y, point: corner.clone() });
    }
    return out;
  }
  // the near, outer corner: card 0 lies on the right
  function cornerOf(card) {
    const out = card ? -1 : 1;
    let best = null;
    for (const c of cornersOf(card)) if (!best || c.y + out * c.x > best.y + out * best.x) best = c;
    return best;
  }
  // the two corners nearest you, lowest on the screen
  const nearEdge = card => cornersOf(card).sort((a, b) => b.y - a.y).slice(0, 2);
  // the point at height y that is seen at this pixel
  function level(px, py, y, out) {
    mine.unproject(px, py, 0, eyeAt);
    mine.unproject(px, py, 1, out).sub(eyeAt);
    return out.multiplyScalar((y - eyeAt.y) / out.y).add(eyeAt);
  }
  // a paw with its fingertips on that corner, coming up from below and outside. On the felt it is kept above
  // the card; near your eyes it is simply just in front, its fingers well onto the card.
  const upTip = new V3(), upWrist = new V3();
  function pinching(k, c, roll, curl, shape) {
    const s = k ? 1 : -1, { far, unit } = measure(c.point), long = seat.length(far);
    const raised = ease(clamp((c.point.y - TOP - 0.1) / 0.5));
    // (curled, the fingers reach about 30 pixels short of the point aimed for: hence y, or the cards float above the paw)
    const x = c.x - s * lerp(3, 16, raised), y = c.y - 30;
    level(x, y, c.point.y + 0.03, tip);
    level(c.x + s * long * 0.22, y + long * 0.82, c.point.y + 0.07, wrist);
    if (raised > 0) {
      mine.unproject(x, y, far * 0.97 / unit, upTip);
      mine.unproject(c.x + s * long * 0.2, y + long * 0.84, far / unit, upWrist);
      tip.lerp(upTip, raised);
      wrist.lerp(upWrist, raised);
    }
    return aim(wrist, tip, roll, curl, shape);
  }

  // Where one paw takes your cards: a squeeze by the outer corner on its side (so the curled edge stays in sight),
  // held up at the middle of their near edges, below what there is to read.
  const gripPoint = new V3();
  function gripOf(s, up) {
    const own = cards.only ?? 1 - main;                     // the card on your paw's side, or the only one
    const corner0 = cornerOf(own);
    if (corner0) corner0.x -= s * 8;                        // a little inward, clear of the nearest player
    if (!corner0 || up <= 0) return corner0;
    let x = 0, y = 0, n = 0;
    gripPoint.set(0, 0, 0);
    for (const k of [0, 1]) {
      if (cards.only !== null && cards.only !== k) continue;
      for (const c of nearEdge(k)) { x += c.x; y += c.y; gripPoint.add(c.point); n++; }
    }
    if (!n) return corner0;
    gripPoint.multiplyScalar(1 / n).lerp(corner0.point, 1 - up);
    return { x: lerp(corner0.x, x / n + s * 3, up), y: lerp(corner0.y, y / n + 4, up), point: gripPoint };
  }

  function pawTarget() {
    const k = main, s = k ? 1 : -1;             // screen side: left -1, right 1
    let pose = to(places.rest(k), -s * 0.12, 0.2, null, s * PAW_OUT);
    const v = cards.v.x, waved = clamp(wave.k.x);
    const grabbing = drag?.kind === 'cards' && drag.moving;
    if ((sel === 'cards' && atCards()) || Math.abs(v) > 0.04 || grabbing) {
      pose = to(places.cards(k), -s * 0.2, 0.22, null, cards.slide.x.x + s * PAW_OUT, cards.slide.z.x);
    }
    // on your cards: pinched at their near edge to peek, both fanned in the one paw, pushed, or waved about
    const grab = ease(clamp(v / 0.3)), lifted = ease(clamp((v - PICK) / (1 - PICK))), push = clamp(-v / 0.6);
    const hold = Math.max(grab, push, waved, grabbing ? 1 : 0);
    const near = hold > 0.01 && haveCards() && !cards.loose ? gripOf(s, Math.max(lifted, waved)) : null;
    if (near) {
      const pushing = push > grab && push > waved;
      pose = blend(pose, pinching(k, near, -s * (0.35 + 0.25 * lifted) - wave.vx / 1400,
        pushing ? 0.1 : 0.55, pushing ? { push: 1 } : { hold2: Math.max(lifted, waved) }), hold);
    }
    if (sel === 'chips') pose = to(places.chips(k), -s * 0.2, 0.3);
    if (sel === 'felt' || knockT < 0.45) pose = to(places.felt(k), 0, 0.4, { knock: 1 });
    // your paw, gone where you like: open when waving, pointing when held out toward the middle
    if (roam.on && (sel === 'felt' || knockT < 0.45)) {
      const still = drag?.kind === 'paw' ? now() - drag.moved : 0;
      const shape = knockT < 0.45 ? { knock: 1 } : roam.waving > 0 ? { open: 1 } : still > 250 && roam.z < 0.68 ? { point: 1 } : null;
      const fast = drag?.kind === 'paw' ? velocity(drag, now()) : null;
      pose = to(places.over(k, places.seen([roam.x, roam.z])), fast ? clamp(-fast.x * 0.12, -0.7, 0.7) : s * -0.1,
        roam.waving > 0 ? 0.05 : 0.3, shape);
      if (fast) pose[1] += Math.min(0.09, fast.speed * 0.014);        // it lifts when moved quickly
    }
    if (sel === 'deck' && mine.dealing) pose = to(places.over(k, places.seen(DECK, 0.03)), s * -0.3, 0.35);
    if (flickT < 0.3) pose = to(places.over(k, places.seen(DECK, 0.03)), s * -0.9, 0.05, { open: 1 });
    // carried chips: the paw has them from your side, so the pile and its amount stay in sight
    if (mine.hold && chips.mode !== 'sent') {
      const c = chips.pos;
      // (a left paw comes from straight below: out to the side it would lie over the player there)
      const out = k ? 0.13 : -0.04, near = k ? 0.075 : -0.015;
      pose = points([c.x + out, c.y + 0.06, c.z + 0.24], [c.x + near, c.y - 0.01, c.z + 0.1], -s * 0.2, 0.7,
        { push: chips.mode === 'drop' ? 1 : clamp((chips.u - 0.25) / 0.3) });
    }
    if (protect.on ? protect.t < 0.34 : mine.protect) {
      const c = protect.pos;
      pose = points([c.x + s * 0.055, c.y + 0.1, c.z + 0.17], [c.x, c.y + 0.03, c.z - 0.01], -s * 0.2, 0.7);
    }
    if (riffleT >= 0) {
      pose = points([STACK[0] + s * 0.12, TOP + 0.16, STACK[1] + 0.15], [STACK[0] + s * 0.01, TOP + 0.08, STACK[1] + 0.02],
        -s * 0.5, 0.35 + Math.sin(riffleT * 18) * 0.3);
    }
    // your paw doesn't stretch across the table for the pot: it waits at your stack, where the chips arrive
    if (mine.rake && (sel === 'pot' || rake.t >= 0 || (drag?.started && drag.kind === 'pot'))) {
      pose = to(places.chips(k), -s * 0.2, 0.4, { push: 0.5 });
    }
    // the throw: the paw follows your cards out with open fingers, and comes back
    if (throwT < 0.55) pose = blend(pose, to(places.flick(k), -s * 0.25, 0.05, { open: 1 }), Math.sin(Math.PI * throwT / 0.55));
    if (flipT < 0.5) pose = to(places.cards(k), s * Math.sin(Math.PI * clamp(flipT / 0.5)) * 1.7, 0.45);
    // the grip closes as soon as the pinch does
    pose[6] += (drag ? 0.3 : 0) + squeeze * 0.3;
    pose[1] -= squeeze * 0.02;
    // a pull on something that is not yours to move yet
    if (drag && !drag.started && drag.far > R() * DEAD) pose[2] -= 0.02;
    return pose;
  }

  const drawnPaws = [null, null];             // where your paw was drawn last, for motion()
  function movePaws(dt) {
    if (!paws) return;
    const tight = !!drag?.moving;                            // pinched: no floaty lag behind your arm
    const k = main, other = 1 - main;
    paws.hide?.(other);                                      // one paw: the other is not there at all
    mine.paw?.(other, null);
    shadow(other, 0, 0, 0);
    drawnPaws[other] = null;
    const want = pawTarget(), sp = springs[k];
    for (const spring of sp) { spring.k = tight ? 1500 : 190; spring.c = tight ? 72 : 22; }
    if (!placed) want.forEach((v, i) => sp[i].set(v));
    const p = want.map((v, i) => sp[i].step(v, dt));
    const dip = knockT < 0.22 ? Math.sin(Math.PI * knockT / 0.22) * 0.07 : 0;
    wrist.set(p[0], p[1] + Math.sin(clock * 1.7) * 0.004 - dip, p[2] - dip * 0.2);
    rot.set(p[4] + dip * 2.5, p[3], p[5]);
    const shape = {};
    SHAPES.forEach((name, i) => { if (p[7 + i] > 0.01) shape[name] = p[7 + i]; });
    paws.rig?.setClaws(k, claw.out);
    paws.set(k, wrist, rot, clamp(p[6]), shape);
    drawnPaws[k] = [wrist.x, wrist.y, wrist.z, p[3], rot.x, rot.z, clamp(p[6])];
    // the fingertips push what they touch on the felt
    tip.set(Math.sin(p[3]) * Math.cos(rot.x), -Math.sin(rot.x), Math.cos(p[3]) * Math.cos(rot.x)).multiplyScalar(0.2).add(wrist);
    mine.paw?.(k, tip.y < TOP + 0.075 && tip.z < 0.98 && !mine.hold ? tip : null);
    const h = tip.z < 1 ? clamp(1 - (wrist.y - TOP - 0.08) * 2.5, 0.25, 1) : 0;
    shadow(k, wrist.x + Math.sin(p[3]) * 0.1, wrist.z + Math.cos(p[3]) * 0.1, 0.24 * h);
    placed = true;
  }

  // claws out by how rough you are, the card stock springing, and the sounds of both
  function moveClaws(dt) {
    // never in the lesson, and never by anything short of real shaking
    grip.setDamage(damage && !view?.lesson && claw.shakes >= SHAKES);
    claw = grip.update(now());
    for (const e of claw.events) if (e === 'puncture' || e === 'crease') clawSounds.play(e);
    clawSounds.scrape(claw.scrape);
    const held = drag?.started && drag.kind === 'cards';
    stock = flex.step(dt, { grip: held || cards.mode === 'held', rough: claw.rough,
      x: held ? drag.x / R() : 0, y: held ? drag.y / R() : 0 });
    if (stock.snap > 0.65) clawSounds.play('snap', stock.snap * 0.5);
  }

  // ================================================================== each frame

  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const showNode = (node, visible) => node.classList.toggle('hidden', !visible);

  function cardTarget() {
    if (cards.mode === 'thrown') return 0;
    if (drag?.moving && drag.kind === 'cards') return drag.how === 'flip' ? 0.06 : drag.v;
    return cards.mode === 'held' ? 1 : cards.mode === 'peek' || cards.mode === 'askShow' ? PICK : cards.mode === 'askFold' ? -0.6 : 0;
  }

  // While you are pinched the line always says what letting go will do, before you do it.
  function dragText() {
    const d = drag, t = now();
    if (d.kind === 'paw') {
      if (roam.waving > 0) return 'Waving!';
      if (myTurn() && sel === 'felt' && !view.options.need) return 'Let go, then knock twice';
      return sel === 'felt' ? 'Let go: your paw stays' : `Let go: paw on ${sel === 'chips' ? 'your chips' : 'your cards'}`;
    }
    if (d.kind === 'cards') {
      if (d.how === 'flip' && d.flip < 0.85 && !d.waved) return 'Roll farther to show';
      const fate = cardFate(d, t);
      if (fate.what === 'fold' || fate.what === 'muck') d.warned = true;     // the screen has said it
      return {
        show: 'Let go to turn them over', muck: 'Let go to hide them',
        fold: view.options?.need === 0 && !freeAgain() ? 'Let go: fold for free?' : 'Let go to fold',
        fly: 'Let go to throw them', slap: 'Let go to slap them down', hold: 'Let go to hold them',
        stay: 'Let go: they stay here', home: 'Let go: they slide home', down: 'Let go: they lie flat'
      }[fate.what];
    }
    if (d.kind === 'chips') {
      if (d.play) {
        const fate = velocity(d, t).speed >= THROW ? 'Let go to splash them' : 'Just play: nothing bet';
        return chips.free && haveCards() && Math.hypot(chips.free.x - CARDS[0], chips.free.z - CARDS[1]) < 0.14
          ? 'Let go on your cards' : fate;
      }
      if (d.riffled) return 'Riffle! Nothing bet';
      if (chips.free && haveCards() && Math.hypot(chips.free.x - CARDS[0] - cards.at.x, chips.free.z - CARDS[1]) < 0.14) {
        return 'Let go on your cards';
      }
      const level = current();
      if (!holding() || !level) return 'Let go: nothing bet';
      const fling = velocity(d, t);
      if (shaking(d, t) && !d.dialling) return 'Waving: nothing bet';
      if (chips.u < BET_LINE && !(-fling.y >= COMMIT)) return 'Let go: cancel. Push to bet';
      if (level.allIn) return 'Let go, then pinch: all in';
      return level.type === 'call' ? `Let go to call ${level.add}` : `Let go to bet ${level.to}`;
    }
    if (d.kind === 'pot') return d.r >= 0.45 ? 'Let go to rake it in' : 'Pull it to you';
    return '';
  }

  // What a pinch or a drag would do where the paw is. The line on screen puts the name of the thing in front.
  function hintText() {
    if (!view) return flash && clock < flash.until ? flash.text : '';
    if (damage && claw.state === 'dig' && claw.shakes >= SHAKES && !view.lesson) return 'Easy! Claws in your card';
    // (a fold is always said first, claws or not)
    if (claw.state !== 'tucked' && drag?.started && drag.kind === 'cards' && !['fold', 'muck'].includes(cardFate(drag, now()).what)) {
      return 'Gently: your claws are out';
    }
    if (drag?.moving && (drag.started || drag.kind === 'paw' || drag.kind === 'cards')) return dragText();
    if (flash && clock < flash.until) return flash.text;
    const turn = myTurn(), need = view.options?.need || 0, p = me();
    const toCall = turn && need >= p.chips ? `go all in for ${p.chips}` : `call ${need}`;
    const resting = p.out ? 'you are out' : view.phase === 'waiting' ? 'next hand soon' : handOver() ? ''
      : p.folded ? 'you folded' : !p.inHand ? 'you play from the next hand' : 'wait for your turn';
    if (sel === 'check') return 'Pinch to check';
    if (sel === 'time') return 'Pinch for 30 more seconds';
    if (sel === 'show') return 'Pinch: show your cards';
    if (sel === 'muck') return 'Pinch: hide your cards';
    if (sel === 'got') return 'Pinch to close';
    if (isButton(sel) && !BUTTONS[sel]) return extra(sel)?.hint || 'Pinch to press';
    if (sel === 'pot') return mine.rake && rake.t < 0 ? 'Pinch: rake it in' : 'Raking it in';
    if (sel === 'deck') return 'Pinch to flick the deck';
    if (sel === 'cards') {
      // (your real hand never says yes with a quick pinch: it holds it, js/handinput.js)
      if (cards.mode === 'askFold') return camera() ? 'Hold pinch: yes · pull down: no' : 'Fold? Pinch yes · ↓ no';
      if (cards.mode === 'askShow') return !camera() ? 'Pinch: show · ↓ no' : haveCards() ? 'Hold pinch: yes · pull down: no' : 'Hold pinch: yes';
      if (canShow()) return 'Pinch twice to show';
      if (handOver() || !haveCards()) return sentence(resting);
      if (cards.mode === 'held') return turn ? 'Pinch: set down · ↑ fold' : 'Pinch: set them down';
      if (cards.mode === 'peek') return 'Pinch: lay them flat';
      return 'Pinch: peek at cards';
    }
    if (sel === 'chips') {
      if (chips.mode === 'confirm') {
        if (camera()) return 'Hold pinch: yes · pull back: no';
        const level = current();
        return level && !level.allIn ? `Call ${level.add}? Pinch yes` : 'All in? Pinch · ↓ no';
      }
      if (chips.mode === 'hold') return 'Pinch: push it in';
      if (turn) return need > 0 ? `Pinch: ${toCall}` : '↑ add chips to bet';
      return 'Pinch: riffle chips';
    }
    if (turn) return need === 0 ? (knocks ? 'Knock again to check' : 'Knock twice to check') : `‹ chips to ${toCall}`;
    return sentence(resting);
  }
  const sentence = words => words.replace(/^./, c => c.toUpperCase());

  // the number for your chips, and Fold? and Show?: below the shared cards, to the right of the pot's chips
  // the amount floats in the strip between the shared cards and your own two: never lower than this
  const overMine = height => mine.project(spots.cards[0], TOP + 0.004, spots.cards[1] - 0.097).y - height - 2;
  const ASIDE_X = 432;
  // the word about your cards (Fold?, Show?): small, in the one gap beside them that no chair, bet, chip or card reaches
  // into at 6 or 9 seats (left edge and top, pixels)
  const CARD_WORD = { x: 328, y: 380 };

  function drawFlat() {
    const loading = !paws && waiting, flashing = !!flash && clock < flash.until;
    let hint = active && loading ? 'Getting your paw ready…' : active && (hints || flashing || drag?.moving) ? hintText() : '';
    if (!keys && !flashing && !drag?.moving && !asking()) hint = '';       // the row of buttons says it all
    if (quiet() && !flashing && !drag?.moving) hint = '';                  // no pinch is offered while none counts
    setText(hintEl, hint);
    showNode(hintEl, !!hint);
    let text = '', x = 300, y = 300, warn = false, aside = false;
    const level = current();
    if (holding() && level) {
      const amount = level.type === 'call' && !level.allIn ? level.add : level.to;
      text = chips.mode === 'confirm' ? `${level.label}? ${amount}` : `${level.label} ${amount}`;
      warn = level.allIn;
      // it rides above the chips; over the shared cards' place it goes under them instead
      const p = mine.project(chips.pos.x, chips.pos.y + 0.1, chips.pos.z);
      x = p.x; y = p.y - 40;
      if (view.board.length && y < 325) y = 999;
    } else if (mine.rake && sel === 'pot') {
      text = `Your pot ${mine.rake}`;
      const p = view.board.length ? null : mine.project(potPile.x, TOP + 0.09, potPile.z);
      x = p ? p.x : ASIDE_X; y = p ? p.y - 40 : 999;
    } else if (sel === 'cards' && atCards()) {
      const fate = drag?.started && drag.kind === 'cards' ? cardFate(drag, now()).what : '';
      if (cards.mode === 'askFold') { text = 'Fold?'; warn = true; }
      else if (cards.mode === 'askShow') text = 'Show?';
      else if (fate === 'fold') { text = 'Fold'; warn = true; }
      else if (fate === 'muck') text = 'Hide';
      else if (fate === 'show') text = 'Show';
      aside = true;
    }
    setText(labelEl, text);
    showNode(labelEl, !!text && active);
    labelEl.classList.toggle('warn', warn);
    labelEl.style.fontSize = aside ? '18px' : '';
    labelEl.style.padding = aside ? '0 9px' : '';
    if (text && aside) labelEl.style.transform = `translate(${CARD_WORD.x}px, ${CARD_WORD.y}px)`;
    else if (text) {
      const w = labelEl.offsetWidth;            // under the shared cards, between the two nearest puppets
      const top = clamp(y, 270, overMine(labelEl.offsetHeight));
      labelEl.style.transform = `translate(${Math.round(clamp(x - w / 2, 168, Math.max(168, 418 - w)))}px, ${Math.round(top)}px)`;
    }
    hud.classList.toggle('holding', cards.v.x > 0.3 || wave.k.x > 0.3);
    hud.classList.toggle('dragging', !!drag?.moving);
    drawButtons();
  }

  let ringed = null;
  function drawButtons() {
    const list = offered(), own = list.filter(id => BUTTONS[id]);
    for (const [id, b] of Object.entries(buttons)) {
      b.classList.toggle('hidden', !list.includes(id));
      b.classList.toggle('on', sel === id);
    }
    const ring = list.includes(sel) && !BUTTONS[sel] ? extra(sel)?.button || null : null;
    if (ring !== ringed) {
      ringed?.classList.remove('on');
      ring?.classList.add('on');
      ringed = ring;
    }
    showNode(barEl, own.length > 0);
    showNode(lessonEl, list.includes('got'));
    hud.classList.toggle('with-buttons', own.length > 0);
    hud.classList.toggle('lesson', list.includes('got'));
  }

  function drawProps() {
    const pulse = 0.5 + 0.5 * Math.sin(clock * 4.2), list = things();
    turnGlow.visible = active && myTurn();
    turnGlow.material.opacity = 0.4 + 0.2 * pulse;
    const aloft = cards.v.x > 0.3 || wave.k.x > 0.3 || inFlight();
    for (const [name, mesh] of Object.entries(rings)) {
      // one ring only: what your paw would take hold of. Softer while the game's buttons have your swipes.
      mesh.visible = active && name === sel && list.includes(name) && !(name === 'cards' && aloft);
      if (!mesh.visible) continue;
      let [x, z, w, d] = RINGS[name];
      const grow = 1 + pulse * 0.07;
      if (name === 'cards') {
        x += cards.slide.x.x; z += cards.slide.z.x;
        if (roam.pick !== null) { x += side(roam.pick) * 0.079; w *= 0.6; }        // just the one
      }
      if (name === 'felt' && roam.on) { x = roam.x; z = roam.z; }
      mesh.position.set(x, TOP + 0.0018, z);
      mesh.scale.set(w * grow, 1, d * grow);
      mesh.material.opacity = (0.75 + 0.25 * pulse) * (keys || drag ? 1 : 0.55);
      mesh.material.color.setHex(name === 'cards' && cards.v.x < -0.3 ? 0xe23a44 : 0xffc450);
    }
    ripple.visible = knockT < 0.5;
    if (ripple.visible) {
      const k = knockT / 0.5;
      const [rx, rz] = knockSpot();
      ripple.position.set(rx, TOP + 0.003, rz);
      ripple.scale.set(0.08 + 0.26 * k, 1, 0.07 + 0.2 * k);
      ripple.material.opacity = 1 - k;
    }
    // a warm glow behind cards you are holding up
    const lifted = clamp((cards.v.x - PICK) / (1 - PICK));
    halo.visible = lifted > 0.05 && haveCards();
    if (halo.visible) {
      mine.unproject(300 + cards.hx.x + wave.x * clamp(wave.k.x), HELD_Y + wave.y * clamp(wave.k.x), HELD_D + 0.04, halo.position);
      halo.quaternion.copy(mine.facing);
      halo.scale.set(0.38, 0.28, 1);
      halo.material.opacity = lifted * 0.55;
    }
    // shadows under whatever is off the felt
    const off = Math.abs(cards.v.x) + cards.hover.x * 0.5 + Math.abs(cards.slide.x.x) * 4 + wave.k.x;
    for (let k = 0; k < 2; k++) {
      const c = cards.last[k], seen = !!c && haveCards() && (!!cards.loose?.[k] || off > 0.02) && c.y < TOP + 0.45;
      const thin = seen ? clamp(1 - (c.y - TOP) * 1.6, 0.4, 1) : 0;           // higher: a smaller shadow
      shadow(2 + k, seen ? c.x : 0, seen ? c.z : 0, seen ? 0.15 * c.s * thin : 0, seen ? 0.2 * c.s * thin : 0);
    }
    const flying = holding() || chips.mode === 'drop' || chips.mode === 'back';
    shadow(4, chips.pos.x, chips.pos.z, flying ? 0.2 - (chips.pos.y - TOP) * 0.6 : 0);
  }

  function frame(dt) {
    if (!enabled || !view) return false;
    clock += dt;
    knockT += dt; flickT += dt; flipT += dt; throwT += dt;
    squeeze = Math.max(0, squeeze - dt * 5);
    if (now() - lastKnock > KNOCK_PAIR) knocks = 0;
    // things that ask for a paw: your winnings, your deal. A paw you put somewhere stays there (both happen
    // by themselves anyway); a resting one goes over.
    if (mine.rake && !rakeSeen) { rakeSeen = true; if (!drag && !holding() && !yours) jump('pot'); }
    if (!mine.rake) { rakeSeen = false; if (sel === 'pot') backAgain(); }
    if (mine.dealing && !dealSeen) { dealSeen = true; if (!drag && sel !== 'pot' && !yours) jump('deck'); }
    if (!mine.dealing) { dealSeen = false; if (sel === 'deck') jump(home()); }
    // a button that has gone: the paw comes back
    if (isButton(sel) && !offered().includes(sel)) backAgain();
    // Show or Muck: the next hand waits a moment for your answer, where the table allows it
    if (!held && offered().includes('show')) { held = true; hold?.(); }

    if (drag && now() - drag.stamp > LOST) dragDrop();        // the let-go was lost: it all floats back
    const grabbing = drag?.moving && drag.kind === 'cards';
    moveClaws(dt);
    cards.v.k = grabbing ? 900 : 240;
    cards.v.c = grabbing ? 57 : 27;
    cards.v.step(cardTarget(), dt);
    cards.slide.x.step(grabbing ? cards.tx : cards.at.x, dt);
    cards.slide.z.step(grabbing ? cards.tz : cards.at.z, dt);
    cards.hx.step(grabbing && !drag.waved ? cards.side : 0, dt);
    cards.near.step(grabbing ? cards.closer : 0, dt);
    roam.waving = Math.max(0, roam.waving - dt);
    flyLoose(dt);
    moveWave(dt);
    cards.hover.step(sel === 'cards' && haveCards() && active ? 1 : 0, dt);
    flyCards(dt);
    if (chips.mode === 'sent' && !mine.hold) { chips.mode = 'rest'; chips.idx = -1; }    // the table has your bet
    carryChips(dt);
    mine.lift = sel === 'chips' && active ? 0.014 + Math.sin(clock * 3) * 0.002 : 0;
    mine.piles.length = 0;
    // held where it is put: as a loose body it was knocked about and ended up under your cards
    if (moveProtector(dt)) mine.piles.push({ key: 'protect', value: mine.protect, x: protect.pos.x, y: protect.pos.y, z: protect.pos.z,
      high: 1, spots: CHIP_SPOTS, moving: true });
    if (mine.hold && chips.mode !== 'sent' && chips.mode !== 'rest') {
      const loose = chips.mode === 'drop' && chips.t > 0.17;      // let go just above the bet spot: they clatter down
      Object.assign(carried, { value: mine.hold, x: chips.pos.x, y: chips.pos.y, z: chips.pos.z,
        offset: chips.mode === 'drop' ? clatter : lean, moving: !loose, loose });
      mine.piles.push(carried);
    }
    if (movePot(dt)) mine.piles.push(potPile);
    if (riffleT >= 0) {
      riffleT += dt;
      if (riffleT > 0.9) { riffleT = -1; sfx('chip'); }
    }
    mine.riffle = riffleT >= 0 ? riffle : null;
    movePaws(dt);
    drawProps();
    drawFlat();
    return true;
  }
  mine.onFrame(frame);

  // ================================================================== the outside

  // keep: a paw you put somewhere stays there; otherwise it rests on your cards
  function newHand(keep) {
    holdUntil = 0;
    held = false;
    Object.assign(cards, { mode: 'table', flights: [], last: [null, null], tx: 0, tz: 0, side: 0, closer: 0 });
    tidy();
    cards.v.set(0);
    cards.slide.x.set(0); cards.slide.z.set(0); cards.hx.set(0); cards.near.set(0);
    Object.assign(chips, { mode: 'rest', idx: -1, levels: [], to: null, free: null });
    freeFold = null;
    wheelSum = 0;
    roam.pick = null;
    if (!(keep && sel === 'felt')) roam.on = false;          // your paw stays where you left it
    protect.on = false;
    wave.on = false; wave.k.set(0); wave.x = wave.y = wave.tx = wave.ty = wave.vx = wave.vy = wave.spin = wave.turn = 0;
    rake.t = -1; rake.wait = 0; rake.r.set(0);
    mine.gone = false;
    mine.hold = mine.add = mine.protect = 0;
    mine.piles.length = mine.cards.length = 0;
    mine.riffle = null;
    riffleT = -1;
    throwT = 9;
    if (wear.marked()) wear.clear();           // the dealer brings a fresh deck for a damaged one
    if (!(keep && yours && ['chips', 'cards', 'felt'].includes(sel))) { sel = 'cards'; yours = false; }
    back = 'cards';
    knocks = 0;
    flash = null;
    if (drag && drag.kind !== 'deck') drag = null;
  }

  function setView(next) {
    if (!next?.seats) return;
    const events = next.events || [];
    const newest = events.length ? events[events.length - 1].n : 0;
    const fresh = !view || view.code !== next.code || view.you !== next.you || newest < lastN;
    const added = fresh ? [] : events.filter(e => e.n > lastN);
    lastN = newest;
    view = next;
    viewAt = now();
    if (!enabled) return;
    if (fresh) { newHand(); turnKey = sentKey = ''; placed = false; }
    else if (added.some(e => e.type === 'hand')) newHand(true);
    if (next.seats[next.you].avatar) dress(next.seats[next.you].avatar);

    const key = myTurn() ? `${next.phase}|${next.deadline}|${next.seats[next.you].bet}` : '';
    if (key !== turnKey) {
      const was = turnKey;
      turnKey = key;
      // the turn ran out, or moved on, with something still in your paws
      if (was && sentKey !== was) {
        const timedOut = added.some(e => (e.type === 'fold' || e.type === 'check') && e.seat === next.you);
        const busy = holding() || chips.mode === 'drop' || cards.mode === 'askFold' || (drag?.started && drag.kind === 'chips');
        if (drag?.kind === 'chips') dragDrop();
        if (holding() || chips.mode === 'drop') takeBackChips();
        if (cards.mode === 'askFold') cards.mode = 'table';
        if ((timedOut || busy) && pressedKey !== was) say('Time ran out', 2.5);
      }
      if (key) {
        // a bet you made earlier in this hand is settled: your stack is free to push again
        if (chips.mode === 'sent') { chips.mode = 'rest'; chips.idx = -1; mine.hold = mine.add = 0; }
        turnAt = now();
        knocks = 0;                          // the paw stays where you left it
      }
    }
    if (next.phase === 'done') {
      if (cards.mode === 'askFold' || (next.result?.hand && cards.mode !== 'thrown')) cards.mode = 'table';
      protectCards(false);                      // the hand is over, the chip comes home
    }
    if (next.phase === 'waiting') letGo();
    if (sel === 'cards' && !atCards()) jump('felt');
    mine.touch();
  }

  function cancel() {
    if (pending) { clearTimeout(pending.timer); pending = null; }
    dragDrop();
    letGo();
  }

  // You have just moved with one of the game's buttons: what follows was no timeout.
  function moved() {
    pressedKey = turnKey;
  }

  // The yes or no question your paw has up, for a spoken or nodded answer.
  function asking() {
    if (!active || !enabled || !view) return null;
    if (sel === 'cards' && cards.mode === 'askFold') return 'fold';
    if (sel === 'cards' && cards.mode === 'askShow') return 'show';
    if (sel === 'chips' && chips.mode === 'confirm') return current()?.allIn ? 'allin' : 'call';
    return null;
  }
  // Yes does what a pinch would do; no puts everything back.
  function answer(yes) {
    if (!asking()) return false;
    if (yes) tap();
    else cancel();
    return true;
  }

  // ------------------------------------------------------------------ what the others see of you

  const around = a => Math.atan2(Math.sin(a), Math.cos(a));
  let restPaws = null;
  // Your paw is drawn close to your eyes and your puppet's are small and far from them, so what is sent is how far
  // your paw is from where it rests. With your cards up or waving, the puppet holds them up in front of itself. Only
  // the arm you play with is sent: the other one rests, as yours does.
  function motion() {
    const k = main;
    if (!enabled || !view || !drawnPaws[k]) return null;
    restPaws ||= to(places.rest(k), k ? -0.12 : 0.12, 0.2, null, (k ? 1 : -1) * PAW_OUT);
    const holds = haveCards(), v = cards.v.x, w = holds ? clamp(wave.k.x) : 0;
    const up = holds ? clamp(Math.max((v - PICK) / (1 - PICK), w)) : 0;
    const [x, y, z, yaw, pitch, roll, curl] = drawnPaws[k];
    const rest = restPaws, idle = IDLE_PAWS[k], s = k ? -1 : 1;
    const paw = {
      x: idle.x - (x - rest[0]) * 0.8, y: idle.y + (y - rest[1]), z: idle.z - (z - rest[2]) * 0.5,
      rx: around(pitch - rest[4]), ry: idle.ry + around(yaw - rest[3]), rz: around(roll - rest[5]), grip: curl
    };
    if (up > 0) {
      const held = { x: s * 0.035 - wave.x / AIR_X * 0.09, y: 0.18 - wave.y / AIR_UP * 0.06, z: 0.14,
        rx: -0.6, ry: -s * 0.35, rz: clamp(Math.sin(wave.spin) * 0.6 - wave.vx / 900, -0.7, 0.7), grip: 0.6 };
      for (const key in held) paw[key] = lerp(paw[key], held[key], up);
    }
    const still = up < 0.02 && Math.abs(paw.x - idle.x) <= 0.045 && Math.abs(paw.y - idle.y) <= 0.03 && Math.abs(paw.z - idle.z) <= 0.045;
    const both = [null, null];
    if (!still) both[k] = paw;
    // squeezed for a peek the near edge curls; up in your paw they are lifted; waved, they flap a little
    const bend = holds ? clamp(clamp(v / PICK) * (1 - up) + w * 0.3) : 0;
    return { paws: both, cards: up > 0.02 || bend > 0.05 ? { lift: up, bend } : null };
  }

  // Which hand you play with: 'right' or 'left'.
  function setHand(name) {
    const k = name === 'left' ? 0 : 1;
    if (k === main) return;
    cancel();
    main = k;
    const own = sideSpots(spots, k);
    FELT[0] = own.felt[0]; FELT[1] = own.felt[1];
    RINGS.felt[0] = FELT[0]; RINGS.felt[1] = FELT[1];
    places = pawPlaces(own);
    seat = places.seat;
    restPaws = null;
    placed = false;
    roam.on = false;
    roam.pick = null;
    paws?.hide?.(1 - k);
    mine.paw?.(1 - k, null);
    mine.touch();
  }

  return {
    setView,
    motion,
    setHand,
    // Hands or Buttons: off, the paws are gone and the table takes care of your cards and chips again
    setEnabled(b) {
      if (enabled === !!b) return;
      enabled = !!b;
      root.visible = enabled;
      mine.manual = enabled && !!paws;
      mine.pose = enabled ? cardPose : null;
      mine.wear = enabled ? wear : null;       // the table draws your cards with what has happened to them
      if (enabled) {
        const last = view;
        view = null;
        if (last) setView(last);
      } else {
        cancel();
        mine.raked();
        mine.flick();
        newHand();
        mine.clear();
        mine.paw?.(0, null); mine.paw?.(1, null);
        hud.classList.remove('holding', 'with-buttons');
        for (const node of [hintEl, labelEl, lessonEl, barEl]) showNode(node, false);
      }
      mine.touch();
    },
    // Listen to swipes and pinches only while the table is in front.
    setActive(b) {
      if (b && !active) armAt = now() + 300;
      if (!b && active) cancel();
      active = !!b;
      if (enabled) drawButtons();
      mine.touch();
    },
    setSpeed(v) { speed = v > 0 ? v : 1; },
    setHints(b) { hints = !!b; },
    // Settings, "Card damage": off means your claws leave no marks, and any already there are gone
    setDamage(b) {
      damage = !!b;
      if (!damage && wear.marked()) wear.clear();
    },
    cancel,
    moved,
    asking,
    answer,
    // ---- your real hand, seen by a camera (js/handinput.js)
    // an open hand carries your empty paw about, as a pinch and move on the felt does. x, y in pointer units.
    hover(x, y) {
      if (!active || !enabled || !view || drag || holding() || asking()) return;
      if (!['table', 'thrown'].includes(cards.mode) || !['rest', 'sent'].includes(chips.mode)) return;
      const reachNow = R();
      if (isButton(sel)) {
        // On the row of buttons: sideways walks along it, away from you goes back up to the felt. (Pressing is a
        // held pinch: js/handinput.js.)
        const list = offered();
        row.x += x / reachNow;
        row.y += y / reachNow;
        if (row.y <= -ROW_STEP || !list.includes(sel)) {
          sel = 'felt';
          Object.assign(roam, { x: clamp(roam.x, -REST.x, REST.x), z: ROAM.z1 - 0.04, on: true, pick: null });
          row.x = row.y = row.over = 0;
          sfx('click');
        } else if (Math.abs(row.x) >= ROW_STEP && Math.abs(row.x) >= 1.3 * Math.abs(row.y)) {
          const to = list[clamp(list.indexOf(sel) + Math.sign(row.x), 0, list.length - 1)];
          row.x = row.y = 0;
          if (to !== sel) { sel = to; sfx('click'); }
        } else if (row.y > 0) row.y = 0;                    // further toward you there is nothing
        yours = true;
        mine.touch();
        return;
      }
      if (!roam.on) {
        const [px, pz] = sel === 'felt' ? FELT : sel === 'chips' ? STACK : CARDS;
        Object.assign(roam, { x: px, z: pz, on: true, pick: null });
      }
      yours = true;
      roam.x = clamp(roam.x + x / reachNow * PX / TABLE_X, -ROAM.x, ROAM.x);
      const z = roam.z + y / reachNow * PX / TABLE_Z;
      roam.z = clamp(z, ROAM.z0, ROAM.z1);
      // Pulled toward you past the edge of the table: your paw comes down onto the row of buttons, if there are any
      // (when it is your turn the game's own row has the swipes, and there are none here).
      row.over = y > 0 && z > ROAM.z1 ? row.over + y / reachNow : y < 0 ? 0 : row.over;
      const list = offered();
      if (row.over >= ROW_STEP && !(list.length && keys)) { row.over = 0; mine.touch(); return 'edge'; }   // the game's own row
      if (row.over >= ROW_STEP && list.length && keys) {
        if (!isButton(sel)) back = sel;
        sel = list[roam.x < 0 ? 0 : list.length - 1];
        row.x = row.y = row.over = 0;
        sfx('click');
        mine.touch();
        return;
      }
      const near = nearThing() || 'felt';
      if (near !== sel) { if (!isButton(sel)) back = sel; sel = near; }
      mine.touch();
    },
    atButton: () => isButton(sel) && offered().includes(sel),
    // something is in your paw, or near enough to take: closing your real hand takes hold of it too (never "back")
    near: () => !!drag || holding() || cards.mode === 'held' || cards.mode === 'peek' || (!isButton(sel) && !!nearThing()),
    // the button your paw is on, as the page draws it (for the glow of a press that is coming)
    button: () => !isButton(sel) ? null : BUTTONS[sel] ? buttons[sel] || null : extra(sel)?.button || null,
    // two raps of your real knuckles: the same as two pinches on the felt
    doubleKnock() {
      if (!active || !enabled || !view || drag) return;
      knocks = 1;
      lastKnock = now();
      knock();
    },
    wave() {
      if (!active || !enabled || !view || drag) return;
      roam.waving = 0.8;
      onGesture('wave');
    },
    setKeys(b) {
      if (keys === !!b) return;
      keys = !!b;
      if (pending) { clearTimeout(pending.timer); pending = null; }
      if (keys) armAt = now() + 300;
      if (enabled) drawButtons();
    },
    // Up: your paws go to your cards and lift them to read. Down: lay them down; down again: your paws go to your
    // chips, so that a bet can still be pushed by hand while the game's buttons have the swipes.
    look(up) {
      if (!enabled || !view || drag) return false;
      if (up) {
        if (!haveCards()) return false;
        choose('cards');
        if (cards.mode !== 'held') pickUp();
      } else if (sel === 'cards' && haveCards() && cards.mode !== 'table') setDown();
      else if (sel === 'chips' && myTurn() && view.options.need === 0) {
        choose('felt');
        say('Knock twice to check');
      } else {
        choose('chips');
        say('Drag up to bet chips');
      }
      return true;
    },
    where: () => sel,
    cardBox,
    // for tests: the corners of each of your cards on the screen, in pixels of 600
    cardQuads: () => cards.last.filter(Boolean).map(c => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
      corner.set(i * 0.059 * c.s, j * 0.083 * c.s, 0).applyQuaternion(c.q);
      const p = mine.project(c.x + corner.x, c.y + corner.y, c.z + corner.z);
      return [Math.round(p.x), Math.round(p.y)];
    })),
    reset() {
      cancel();
      reach = loadReach();
      weak = 0;
      view = null;
      lastN = 0;
      turnKey = sentKey = '';
      newHand();
      mine.clear();
      mine.pose = enabled ? cardPose : null;        // clear() dropped it: your cards must still follow your paws
      if (wear.marked()) wear.clear();
      hud.classList.remove('with-buttons');
      for (const node of [hintEl, labelEl, lessonEl, barEl]) showNode(node, false);
    },
    ready: () => !!paws,
    // for tests: points of your drawn paw and sleeve on the screen, in pixels of 600
    pawPoints(step = 7) {
      const out = [], v = new V3();
      if (!paws?.group || !root.visible) return out;
      paws.group.updateMatrixWorld(true);
      paws.group.traverseVisible(o => {
        const at = o.isSkinnedMesh && o.geometry.getAttribute('position');
        if (!at) return;
        o.skeleton.update();
        for (let i = 0; i < at.count; i += step) {
          o.getVertexPosition(i, v);
          v.applyMatrix4(o.matrixWorld);
          const p = mine.project(v.x, v.y, v.z);
          out.push([Math.round(p.x), Math.round(p.y)]);
        }
      });
      return out;
    },
    // for tests and the lesson. A squeeze that shows the cards is a peek, also while the drag is still on.
    debug: () => ({
      cardsAt: [+(CARDS[0] + cards.at.x).toFixed(3), +(CARDS[1] + cards.at.z).toFixed(3)],
      hand: main ? 'right' : 'left', throws: throwsMade, loose: cards.loose ? cards.loose.map(f => f?.phase || null) : null, only: cards.only,
      at: { x: +cards.at.x.toFixed(3), z: +cards.at.z.toFixed(3) }, roam: { on: roam.on, x: +roam.x.toFixed(3), z: +roam.z.toFixed(3), pick: roam.pick },
      amount: current()?.to ?? null, dialling: !!drag?.dialling,
      sel, cards: drag?.started && drag.kind === 'cards' && cards.mode === 'table' && drag.v > 0.25 ? 'peek' : cards.mode,
      v: +cards.v.x.toFixed(3), chips: chips.mode, idx: chips.idx, u: +chips.u.toFixed(2),
      level: current(), levels: chips.levels, hold: mine.hold, add: mine.add, protect: mine.protect,
      rake: mine.rake, dealing: mine.dealing, gone: mine.gone, drag: drag && { kind: drag.kind, started: drag.started, how: drag.how },
      reach, active, enabled, keys, turnKey, hint: hintText(), paws: !!paws, things: things(), buttons: offered(), line: hintEl.textContent,
      wave: { on: wave.on, k: +wave.k.x.toFixed(2), x: Math.round(wave.x), y: Math.round(wave.y), spin: +wave.spin.toFixed(2) },
      claws: { out: +claw.out.toFixed(2), state: claw.state, shakes: claw.shakes, marked: wear.marked() }
    })
  };
}
