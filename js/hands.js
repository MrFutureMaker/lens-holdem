// Your own two paws at the table: what they hold, how they move, and how a swipe, a pinch or a drag works
// them, the way a player handles cards and chips at a real table. See SPEC.md, "Hands" and "Real-life card
// handling".
//
// createHands({scene, buildHand, hud, act, show, live, sound, muted, canExtend, extend, hold, onReady})
//   -> {setView, setEnabled, setActive, setSpeed, setHints, cancel, reset, ready, debug}
//
// The server decides every rule and amount. This file only turns a deliberate gesture into one move.
// Everything that moves a card or a chip is in the "Motion" part, so a physics engine can take it over.
import * as THREE from 'three';

const V3 = THREE.Vector3, Q4 = THREE.Quaternion;
const X = new V3(1, 0, 0), Y = new V3(0, 1, 0), Z = new V3(0, 0, 1);

// ---- drag feel, in "reaches": one reach is the drag that means "all the way" (learnt, see autoScale)
const REACH = 170;          // pointer units, until the device teaches us otherwise
const JITTER = 0.08;        // less than this is a pinch, not a drag
const DEAD = 0.2;           // ...and less than this does nothing at all
const PICK = 0.55;          // cards: below this they are squeezed, above it they come off the felt
const HELD = 0.75;          // cards: let go above this and they stay in your paws
const OVER_LINE = 0.6;      // chips: pushed this far they are over the betting line
const RAISE_AT = 0.85, RAISE_STEP = 0.22;   // chips: farther adds more
const FLICK = 3.5;          // reaches per second that make a short push a flick
const PEEK_BEND = 3.0;      // radians the near edge curls at a full squeeze
const HELD_Y = 474;         // screen height of held cards: low enough to read the shared cards over them

// taps: one pinch may arrive as Enter, as pointer events, or both
const ENTER_WAIT = 170, ENTER_MAX = 600, SAME_PINCH = 350, AFTER_DRAG = 400;
const TURN_GUARD = 350;     // a press meant for something else must not land on a new turn
const KNOCK_PAIR = 1300;    // ms allowed between the two knocks of a check
const RAKE_AFTER = 3;       // seconds before your pot comes to you by itself
const CHIP_SPOTS = [[0, 0], [0.052, 0.008], [-0.05, 0.012], [0.014, -0.048], [-0.04, -0.034]];
const SINGLE = [10, 5, 1];                // amounts the table draws as exactly one chip
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
const ORDER = ['chips', 'cards', 'pot', 'felt', 'deck'];        // left to right on the screen
// The few buttons, bottom right: the paw swipes to them like to anything else. They never take it by themselves.
const BUTTONS = { check: 'Check', time: 'More time', show: 'Show', muck: 'Muck', got: 'Got it' };
const NAMES = { chips: 'Chips', cards: 'Cards', pot: 'Pot', felt: 'Felt', deck: 'Deck', ...BUTTONS };
const LAST_CALL = 10000;    // ms left on the clock when More time is offered
const MOVED_GUARD = 700;    // a pinch is ignored this long after the paw moved by itself on your turn
const TAUGHT = 'lens-holdem-taught';
const LESSON = ['Your paws', 'Swipe: move your paw', 'Pinch: use what it is on', 'Pinch and move: pick up, push, slide',
  'Try it: swipe right to Got it, then pinch'];

const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, k) => a + (b - a) * k;
const ease = k => k * k * (3 - 2 * k);
const now = () => performance.now();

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
  canExtend = () => false, extend = null, hold = null, onReady = () => {} }) {
  const mine = scene.you, spots = mine.spots, TOP = spots.top;
  const CARDS = spots.cards, STACK = spots.stack, BET = spots.bet, POT = spots.pot, MUCK = spots.muck, DECK = spots.deck;
  const FELT = [0.24, 0.47];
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
  for (const [i, words] of LESSON.entries()) {
    const line = document.createElement(i ? 'p' : 'h3');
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
      if (!active || !enabled || now() - lastTap.at < SAME_PINCH) return;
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
    felt: [FELT[0], FELT[1], 0.2, 0.17], pot: [POT[0], POT[1], 0.4, 0.17], deck: [DECK[0], DECK[1], 0.18, 0.21]
  };
  const rings = Object.fromEntries(Object.keys(RINGS).map(k => [k, ringMesh(true)]));
  const ripple = ringMesh();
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

  let enabled = false, active = false, hints = true, speed = 1, armAt = 0;
  let view = null, lastN = 0, turnKey = '', sentKey = '', turnAt = 0;
  let sel = 'cards', back = 'cards', yours = false, holdUntil = 0, viewAt = 0, taught = loadTaught(), held = false;
  let clock = 0, flash = null, squeeze = 0, rakeSeen = false, dealSeen = false;
  let drag = null, pending = null, dragEndAt = -1e9, lastTap = { src: '', at: -1e9 };
  let knockT = 9, knocks = 0, lastKnock = -1e9, flickT = 9, flipT = 9, riffleT = -1;

  const cards = { mode: 'table', v: new Spring(0, 240, 27), hover: new Spring(0, 160, 20), flights: [], last: [null, null] };
  const chips = {
    mode: 'rest', idx: -1, levels: [], level: null, t: 0, u: 0, landed: false, drops: 0,
    pos: new V3(), from: new V3(), to: new V3(), vel: new V3(),
    leanX: new Spring(0, 150, 6), leanZ: new Spring(0, 150, 6)
  };
  const protect = { on: false, t: 0, pos: new V3(), from: new V3() };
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
  function offered() {
    if (!view || !active) return [];
    const list = [];
    if (myTurn() && sentKey !== turnKey && live()) {
      if (view.options.need === 0) list.push('check');
      if (canExtend() && timeLeft() > 0 && timeLeft() <= LAST_CALL) list.push('time');
    }
    if (handOver() && haveCards() && canShow()) list.push('show', 'muck');
    if (!taught) list.push('got');
    return list;
  }

  const things = () => ORDER.filter(t =>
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

  const say = (text, seconds = 1.6) => { flash = { text, until: clock + seconds }; };

  // Where you put your paw.
  function choose(thing) {
    if (thing === sel) return;
    letGo();
    if (!BUTTONS[sel]) back = sel;
    sel = thing;
    yours = true;
  }
  // It moves by itself only when what it was on has gone, or a prompt needs it. If a pinch could then bet or
  // check, pinches wait a moment and you are told where it went.
  function jump(thing) {
    if (thing === sel) return;
    choose(thing);
    yours = false;
    if (myTurn()) {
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
  // peek, pickUp, setDown, cardPose, throwCards, flyCards, pushChips, carryChips, dropChips, takeBackChips,
  // protectCards, moveProtector, riffleChips, rakePot, movePot, knockFelt, flickDeck, turnOver

  const peek = () => { cards.mode = 'peek'; sfx('flip'); };
  const pickUp = () => { cards.mode = 'held'; sfx('deal'); };
  const setDown = () => { cards.mode = 'table'; thud('deal'); };

  const tmpQ = new Q4(), heldQ = new Q4(), heldAt = new V3(), poses = [{ q: new Q4() }, { q: new Q4() }];
  const side = k => k ? -1 : 1;                 // the first card lies on the right

  // Where your card k is drawn. v: 0 flat on the felt, up to 1 held in your paws, below 0 pushed away.
  function cardPose(k, base) {
    const v = cards.v.x, hover = cards.hover.x, out = poses[k];
    const faceDown = (base.flip || 0) > 1;
    let { x, y, z, s } = base, bend = 0, dim = base.dim ?? 1, yaw = base.yaw;
    const moving = !!base.moving;               // being pitched or turned over: the table has it
    const push = moving ? 0 : clamp(-v, 0, 1.25), lifted = moving ? 0 : clamp((v - PICK) / (1 - PICK));
    const p = moving ? 0 : ease(clamp(v / PICK)), h = faceDown && !moving ? hover * (1 - p) : 0;
    // squeeze: they spread a little, come a little closer and the near edge curls up
    x = lerp(x, CARDS[0] + side(k) * 0.079, p);
    y += 0.022 * p + 0.012 * h;
    z += 0.02 * p;
    s *= 1 + 0.55 * p;
    yaw = lerp(yaw, Math.PI - side(k) * 0.07, p);
    bend = PEEK_BEND * p + 0.22 * h;
    // pushed towards the middle
    x -= 0.04 * push;
    z -= 0.2 * push;
    y += 0.006 * push;
    yaw += side(k) * 0.16 * push;
    dim *= 1 - 0.12 * clamp(push);
    out.q.setFromAxisAngle(Y, yaw)
      .multiply(tmpQ.setFromAxisAngle(X, (base.tilt || 0) - Math.PI / 2))
      .multiply(tmpQ.setFromAxisAngle(Y, base.flip || 0));
    if (lifted > 0) {                             // held up, fanned, facing you wherever your head points
      const t = ease(lifted);
      mine.unproject(300 + side(k) * 58, HELD_Y + Math.sin(clock * 1.9 + k) * 2, 0.6 - k * 0.004, heldAt);
      x = lerp(x, heldAt.x, t);
      y = lerp(y, heldAt.y, t) + Math.sin(Math.PI * t) * 0.03;
      z = lerp(z, heldAt.z, t);
      s = lerp(s, 1.02, t);
      bend = lerp(bend, 0.16, t);
      heldQ.copy(mine.facing).multiply(tmpQ.setFromAxisAngle(Z, -side(k) * 0.085));
      out.q.slerp(heldQ, t);
    }
    Object.assign(out, { x, y, z, s, bend, dim, face: base.face, held: Math.abs(v) > 0.02 || h > 0.02 });   // held: in your paws
    cards.last[k] = out;
    return moving ? base : out;
  }

  // Cards leave your paws for the middle: flicked in with a spin, or slid away low.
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
  function pushChips(idx, u) {
    const level = chips.levels[idx];
    if (!level) return;
    if (chips.mode === 'rest') {
      stackTop(chips.pos);
      mine.before = me().chips;
      chips.leanX.set(0);
      chips.leanZ.set(0);
    }
    const changed = chips.idx !== idx || !holding();
    chips.mode = 'hold';
    chips.idx = idx;
    chips.u = u ?? 0.24 + 0.3 * idx / Math.max(1, chips.levels.length - 1);
    mine.hold = level.add;
    if (changed) {
      sfx('chip');
      chips.leanX.v += (Math.random() - 0.5) * 0.3;
      chips.leanZ.v -= 0.22;
    }
  }

  function dropChips(level) {
    chips.mode = 'drop';
    chips.t = 0;
    chips.landed = false;
    chips.level = level;
    chips.from.copy(chips.pos);
    // the bet goes in even if the picture is not being drawn just then
    const thrown = ++chips.drops;
    setTimeout(() => { if (chips.drops === thrown) finishBet(); }, 900);
  }

  function takeBackChips() {
    if (!mine.hold) { chips.mode = 'rest'; chips.idx = -1; return; }
    chips.mode = 'back';
    chips.t = 0;
    chips.idx = -1;
    chips.from.copy(chips.pos);
    mine.add = 0;
  }

  const carried = { key: 'carried', value: 0, high: 7, spots: CHIP_SPOTS, x: 0, y: 0, z: 0, offset: null, moving: true, loose: false };
  const lean = (spot, k) => {
    const h = Math.pow((k + 1) / 7, 1.4);
    return [chips.leanX.x * h, 0, chips.leanZ.x * h];
  };
  const clatter = (spot, k) => {
    const q = clamp((chips.t - 0.22) / 0.34), left = (1 - q) * (1 - q), n = Math.sin(spot * 12.9 + k * 78.2);
    return [n * 0.012 * left, Math.abs(Math.sin(q * Math.PI * 2.6 + k * 0.7)) * 0.022 * left * (1 + k * 0.18), Math.cos(n * 40) * 0.012 * left];
  };

  function carryChips(dt) {
    const prev = chips.vel.copy(chips.pos);
    if (holding()) {
      pushPoint(chips.mode === 'confirm' ? 0.56 : pushedTo(chips.u), chips.to);
      chips.pos.lerp(chips.to, 1 - Math.exp(-dt * 13));
      chips.pos.y += Math.sin(clock * 3.4) * 0.0004;
    } else if (chips.mode === 'drop') {
      chips.t += dt;
      const k = clamp(chips.t / 0.22);
      betSpot(chips.to);
      chips.pos.set(lerp(chips.from.x, chips.to.x, ease(k)), lerp(chips.from.y, TOP, k * k), lerp(chips.from.z, chips.to.z, ease(k)));
      if (k >= 1 && !chips.landed) { chips.landed = true; thud('chips'); }
      if (chips.t >= 0.56) finishBet();
    } else if (chips.mode === 'back') {
      chips.t += dt;
      const k = clamp(chips.t / 0.3);
      chips.to.set(STACK[0], TOP + 0.03, STACK[1]);
      chips.pos.lerpVectors(chips.from, chips.to, ease(k));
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
      const aside = clamp((Math.abs(cards.v.x) - 0.05) * 3);
      at.set(CARDS[0] + aside * 0.17, TOP + 0.007 * (1 - aside), CARDS[1] - 0.03);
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
  function knockFelt() {
    knockT = 0;
    knockSound();
    mine.knock?.(FELT[0], FELT[1]);          // what lies near jumps
  }

  function flickDeck() {
    if (!mine.flick()) return;
    flickT = 0;
    sfx('deal');
    sel = 'cards';
  }

  function turnOver() {
    flipT = 0;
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

  function commitChips(confirmed) {
    const level = chips.levels[chips.idx];
    if (!level || !can()) return takeBackChips();
    if (level.allIn && !confirmed) {       // everything you have: ask once more, however it was chosen
      chips.mode = 'confirm';
      sfx('turn');
      return;
    }
    dropChips(level);
  }

  function fold(slide) {
    if (!can() || !haveCards()) { setDown(); return; }
    protectCards(false);
    throwCards(slide);
    send({ type: 'fold' }, () => {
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
    send({ type: 'call' }, () => {});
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
      send({ type: 'call' }, () => {});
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
    if (!view || now() < holdUntil) return;
    squeeze = 1;
    if (BUTTONS[sel]) return pressButton(sel);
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
    if (BUTTONS[sel]) {                       // they stand in a column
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
        if (chips.mode !== 'hold') chips.levels = betLevels();
        if (!chips.levels.length) return say('Nothing to bet');
        pushChips(chips.mode === 'hold' ? Math.min(chips.levels.length - 1, chips.idx + 1) : 0);
      } else if (holding()) {
        if (chips.idx > 0) pushChips(chips.idx - 1);
        else takeBackChips();
      } else protectCards(!protect.on);
    } else if (sel === 'felt') {
      if (!up) knock();
    } else if (sel === 'pot') {
      if (!up) rakePot();
    } else if (sel === 'deck') flickDeck();
  }

  // ================================================================== pinch and move

  function dragStart(e) {
    if (!active || !enabled || !view || drag) return;
    if (e.button !== 0 || e.shiftKey || e.isPrimary === false || e.target.closest?.('button')) return;
    if (now() < armAt) return;
    if (pending) { clearTimeout(pending.timer); pending = null; }     // this pinch belongs to the drag
    drag = {
      id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, at: now(), stamp: now(),
      far: 0, moves: 0, started: false, kind: sel, turn: turnKey, vy: 0, v: 0, r: 0, w: 0, flip: 0, from: 0, how: ''
    };
    squeeze = 1;
    e.preventDefault();
    try { e.target.setPointerCapture?.(e.pointerId); } catch (err) { /* a made-up pointer in a test */ }
  }

  function dragMove(e) {
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    const t = now(), dx = e.clientX - d.x0, dy = e.clientY - d.y0, far = Math.hypot(dx, dy);
    if (e.clientX !== d.x || e.clientY !== d.y) d.moves++;
    d.vy = lerp(d.vy, (e.clientY - d.y) / Math.max(8, t - d.stamp), 0.6);
    d.x = e.clientX; d.y = e.clientY; d.stamp = t;
    d.far = Math.max(d.far, far);
    const reachNow = R();
    if (!d.started && !dragBegin(d, dx, dy, far, reachNow)) return;
    // distance beyond the dead zone, so nothing jumps as the drag starts
    const past = v => (v - clamp(v, -DEAD * reachNow * 0.5, DEAD * reachNow * 0.5)) / reachNow;
    if (d.kind === 'cards') {
      if (d.how === 'flip') { d.flip = Math.abs(dx) / reachNow; return; }
      let v = d.from + past(dy);
      if (v < 0 && !(handOver() ? canShow() : can())) {
        v *= 0.22;
        if (!myTurn()) say('Not your turn to fold', 0.6);
      }
      d.v = clamp(v, -1.25, 1);
    } else if (d.kind === 'chips') {
      if (d.how === 'protect') { d.w = clamp(dx / reachNow); return; }
      const u = d.from + past(-dy);
      if (u < -0.1) { if (holding()) takeBackChips(); return; }
      if (!chipsFree() || !can() || d.turn !== turnKey) return;
      const n = chips.levels.length;
      const idx = u < RAISE_AT ? 0 : Math.min(n - 1, 1 + Math.floor((u - RAISE_AT) / RAISE_STEP));
      if (holding() || u > 0.02) pushChips(idx, clamp(u, 0, 1.8));
    } else if (d.kind === 'pot') d.r = clamp(dy / reachNow);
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
      if (sideways ? !canShow() : !haveCards()) return nothing(haveCards() ? 'Push up to fold, down to peek' : 'You have no cards');
      d.how = sideways ? 'flip' : 'slide';
      d.from = d.v = cards.mode === 'held' ? 1 : cards.mode === 'peek' ? PICK : cards.mode === 'askFold' ? -0.6 : 0;
      sfx('click');
    } else if (d.kind === 'chips') {
      if (sideways) {
        if (!haveCards()) return nothing('No cards to put a chip on');
        if (dx < 0 || holding()) return nothing('Drag right to put a chip on your cards');
        d.how = 'protect';
      } else {
        if (!myTurn()) {
          if (dy < 0) { riffleChips(); return false; }
          return nothing('Drag right to put a chip on your cards');
        }
        if (!can() || !chipsFree()) return false;
        if (!holding()) {
          if (dy > 0) return nothing('Push up to bet, right to cover your cards');   // pulling a resting stack
          chips.levels = betLevels();
          if (!chips.levels.length) return false;
        }
        d.how = 'push';
        d.from = holding() ? chips.u : 0;
      }
    } else if (d.kind === 'pot') {
      if (!mine.rake || rake.t >= 0 || dy < 0) return nothing('Pull the pot toward you');
    } else if (d.kind === 'deck') {
      flickDeck();
      return false;
    } else return nothing(`Your paw is on ${d.kind === 'felt' ? 'the felt' : BUTTONS[d.kind]}: swipe to move it`);
    d.started = true;
    return true;
  }

  // Learn how big this device's numbers are. Only ever grows at once; false means "do not act on this one".
  function autoScale(d) {
    weak = 0;
    const reachNow = R();
    if (d.far > reachNow * 3.5) {
      reach = clamp(d.far * speed / 1.2, 30, 4000);
      saveReach();
      return false;
    }
    if (d.far > reachNow * 1.9) {
      reach = clamp(lerp(reach, d.far * speed / 1.9, 0.5), 30, 4000);
      saveReach();
    }
    return true;
  }

  function dragEnd(e) {
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    drag = null;
    const t = now();
    if (!d.started) {
      if (d.far < R() * JITTER && t - d.at < 500) return pointerTap();
      // long, deliberate and still too small, twice over: the numbers on this device are small
      if (d.far >= R() * JITTER && t - d.at > 500 && d.moves >= 6 && ++weak >= 2) {
        reach = clamp(Math.max(d.far * speed * 2.2, reach * 0.6), 50, 4000);
        weak = 0;
        saveReach();
        say('Hand speed adjusted');
      }
      return;
    }
    dragEndAt = t;
    if (!autoScale(d)) {
      if (d.kind === 'chips') takeBackChips();
      if (d.kind === 'cards') cards.mode = 'table';
      return say('Hand speed adjusted: try again', 2.4);
    }
    const same = d.turn === turnKey;
    if (d.kind === 'cards') {
      if (d.how === 'flip') {
        if (d.flip >= 0.85 && canShow()) return turnOver();
        cards.mode = 'table';
        return;
      }
      if (d.v >= HELD) { if (cards.mode !== 'held') pickUp(); return; }
      const flick = d.v <= -0.45 && -d.vy / R() * 1000 >= FLICK && t - d.stamp < 90;
      const slid = d.v <= -1 && t - d.at >= 220;
      if ((flick || slid) && d.moves >= 3) {
        if (handOver()) { if (canShow()) return muckUnseen(); }
        else if (same && can()) return fold(false);
      }
      if (cards.mode === 'held' || cards.mode === 'peek') sfx('deal');
      cards.mode = 'table';                          // half a gesture: back where they were
    } else if (d.kind === 'chips') {
      if (d.how === 'protect') {
        if (d.w >= 0.55) protectCards(true);
        return;
      }
      if (!holding()) return;
      if (same && can() && chips.u >= OVER_LINE && d.moves >= 2) commitChips(false);
      else takeBackChips();
    } else if (d.kind === 'pot') {
      if (d.r >= 0.45) rakePot();
    }
  }

  // Cancelled, or the pointer went away: everything goes back.
  function dragDrop() {
    const d = drag;
    if (!d) return;
    drag = null;
    dragEndAt = now();
    if (!d.started) return;
    if (d.kind === 'cards') cards.mode = 'table';
    if (d.kind === 'chips') takeBackChips();
  }

  // ---------------------------------------------------------------- one pinch counts once

  function pointerTap() {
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

  function keyDown(e) {
    if (!active || !enabled) return;
    if (e.key === 'Escape' || e.key === 'Backspace') { cancel(); return; }   // goes on to open the menu
    const swiped = ARROWS.has(e.key);
    if (!swiped && e.key !== 'Enter') return;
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
  addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.id) dragDrop(); });
  addEventListener('lostpointercapture', e => { if (drag && e.pointerId === drag.id) dragDrop(); });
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

  // one paw: [x, y, z, yaw, pitch, roll, curl]
  const springs = [0, 1].map(() => Array.from({ length: 7 }, () => new Spring(0, 190, 22)));
  let placed = false;
  const tip = new V3(), wrist = new V3(), dir = new V3(), rot = new THREE.Euler(0, 0, 0, 'YXZ');
  const aim = (w, t, roll, curl) => {
    dir.subVectors(t, w).normalize();
    let yaw = Math.atan2(dir.x, dir.z);
    if (yaw < 0) yaw += Math.PI * 2;
    return [w.x, w.y, w.z, yaw, -Math.asin(dir.y), roll, curl];
  };
  // a pose on the table: wrist and finger tips, heights above the felt
  const on = (wx, wy, wz, tx, ty, tz, roll, curl) => aim(wrist.set(wx, TOP + wy, wz), tip.set(tx, TOP + ty, tz), roll, curl);
  const blend = (a, b, k) => a.map((v, i) => lerp(v, b[i], k));
  const eye = new V3(), eyeTip = new V3();

  function pawTarget(k) {
    const s = k ? 1 : -1;                       // screen side: left paw -1, right paw 1
    let pose = on(s * 0.21, 0.058, 0.615, s * 0.15, 0.04, 0.5, 0, 0.2);
    const v = cards.v.x;
    if ((sel === 'cards' && atCards()) || Math.abs(v) > 0.04) {
      pose = on(s * 0.175, 0.064, 0.61, s * 0.09, 0.034, 0.525, -s * 0.15, 0.2);
      const squeezed = ease(clamp(v / PICK)), lifted = ease(clamp((v - PICK) / (1 - PICK))), push = clamp(-v, 0, 1.25);
      if (squeezed > 0) pose = blend(pose, on(s * 0.235, 0.075, 0.625, s * 0.147, 0.05, 0.545, -s * 0.5, 0.55), squeezed);
      if (push > 0) pose = on(s * (0.175 - 0.07 * push), 0.064, 0.61 - 0.17 * push, s * (0.09 - 0.05 * push), 0.03, 0.525 - 0.2 * push, -s * 0.15, 0.1);
      if (lifted > 0) {
        mine.unproject(300 + s * 182, HELD_Y + 122, 0.56, eye);       // in front of the cards' outer corners
        mine.unproject(300 + s * 112, HELD_Y + 58, 0.565, eyeTip);
        pose = blend(pose, aim(eye, eyeTip, -s * 0.6, 0.34), lifted);
      }
    }
    if (k === 0) {
      if (sel === 'chips') pose = on(-0.43, 0.085, 0.58, -0.355, 0.05, 0.47, 0.25, 0.3);
      // carried chips are under the paw: it comes over the top and its toes close round the far side
      if (mine.hold && chips.mode !== 'sent') {
        const c = chips.pos;
        pose = aim(wrist.set(c.x - 0.036, c.y + 0.108, c.z + 0.098), tip.set(c.x + 0.004, c.y + 0.064, c.z - 0.028), 0.2, 0.85);
      }
      if (protect.on ? protect.t < 0.34 : mine.protect) {
        const c = protect.pos;
        pose = aim(wrist.set(c.x - 0.036, c.y + 0.066, c.z + 0.1), tip.set(c.x + 0.004, c.y + 0.016, c.z - 0.022), 0.2, 0.7);
      }
      if (riffleT >= 0) pose = on(-0.42, 0.09, 0.56, -0.33, 0.07, 0.46, 0.5, 0.45 + Math.sin(riffleT * 18) * 0.3);
    } else {
      if (sel === 'felt') pose = on(0.262, 0.128, 0.585, 0.212, 0.07, 0.48, 0, 0.92);
      if (sel === 'deck' && mine.dealing) pose = on(0.53, 0.12, 0.32, 0.545, 0.06, 0.19, -0.3, 0.35);
      if (flickT < 0.3) pose = on(0.47, 0.11, 0.3, 0.33, 0.09, 0.14, -0.9, 0.05);
    }
    if (mine.rake && (sel === 'pot' || rake.t >= 0 || (drag?.started && drag.kind === 'pot'))) {
      const r = rake.r.x, px = lerp(POT[0], STACK[0], r), pz = lerp(POT[1], STACK[1], r);
      pose = on(px + s * 0.15, 0.09, pz + 0.16, px + s * 0.1, 0.035, pz - 0.035, -s * 0.2, 0.4);
    }
    if (flipT < 0.5) pose = on(s * 0.16, 0.09, 0.57, s * 0.07, 0.05, 0.47, s * Math.sin(Math.PI * clamp(flipT / 0.5)) * 1.7, 0.45);
    // the grip closes as soon as the pinch does
    const busy = k === 0 ? sel === 'chips' || sel === 'cards' || sel === 'pot' : sel !== 'chips';
    if (busy) {
      pose[6] += (drag ? 0.3 : 0) + squeeze * 0.3;
      pose[1] -= squeeze * 0.012;
    }
    // a pull on something that is not yours to move yet
    if (drag && !drag.started && busy && drag.far > R() * DEAD) pose[2] -= 0.012;
    return pose;
  }

  function movePaws(dt) {
    if (!paws) return;
    for (let k = 0; k < 2; k++) {
      const want = pawTarget(k), sp = springs[k];
      if (!placed) want.forEach((v, i) => sp[i].set(v));
      const p = want.map((v, i) => sp[i].step(v, dt));
      let dip = 0;
      if (k === 1 && knockT < 0.22) dip = Math.sin(Math.PI * knockT / 0.22) * 0.05;
      wrist.set(p[0], p[1] + Math.sin(clock * 1.7 + k * 2.1) * 0.0028 - dip, p[2] - dip * 0.2);
      rot.set(p[4] + dip * 3, p[3], p[5]);
      paws.set(k, wrist, rot, p[6]);
      // the fingertips push what they touch on the felt
      tip.set(Math.sin(p[3]) * Math.cos(rot.x), -Math.sin(rot.x), Math.cos(p[3]) * Math.cos(rot.x)).multiplyScalar(0.11).add(wrist);
      mine.paw?.(k, tip.y < TOP + 0.075 && !(k === 0 && mine.hold) ? tip : null);
      const h = clamp(1 - (wrist.y - TOP - 0.05) * 3, 0.25, 1);
      shadow(k, wrist.x + Math.sin(p[3]) * 0.06, wrist.z + Math.cos(p[3]) * 0.06, 0.17 * h);
    }
    placed = true;
  }

  // ================================================================== each frame

  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const showNode = (node, visible) => node.classList.toggle('hidden', !visible);

  function cardTarget() {
    if (cards.mode === 'thrown') return 0;
    if (drag?.started && drag.kind === 'cards') return drag.how === 'flip' ? 0.06 : drag.v;
    return cards.mode === 'held' ? 1 : cards.mode === 'peek' || cards.mode === 'askShow' ? PICK : cards.mode === 'askFold' ? -0.6 : 0;
  }

  // What a pinch or a drag would do where the paw is. The line on screen puts the name of the thing in front.
  function hintText() {
    if (flash && clock < flash.until) return flash.text;
    if (!view) return '';
    const turn = myTurn(), need = view.options?.need || 0, p = me();
    const toCall = turn && need >= p.chips ? `go all in for ${p.chips}` : `call ${need}`;
    const resting = view.phase === 'waiting' ? 'next hand soon' : handOver() ? 'the hand is over'
      : p.folded ? 'you folded' : !p.inHand ? 'you play from the next hand' : 'wait for your turn';
    if (drag?.started) {
      if (drag.kind === 'cards') {
        if (drag.how === 'flip') return drag.flip >= 0.85 ? 'Let go to turn them over' : 'Roll them over to show';
        if (drag.v <= -1) return handOver() ? 'Let go to slide them away' : 'Let go to fold';
        if (drag.v < -0.1) return handOver() ? 'Slide them all the way' : turn ? 'Slide all the way to fold' : 'Not your turn to fold';
        if (drag.v >= HELD) return 'Let go to hold them';
        return drag.v > PICK ? 'Lift to pick them up' : 'Lift the edge to see more';
      }
      if (drag.kind === 'chips') {
        if (drag.how === 'protect') return drag.w >= 0.55 ? 'Let go on your cards' : 'Slide it onto your cards';
        const level = chips.levels[chips.idx];
        if (!holding() || !level) return 'Pulled back: nothing bet';
        if (chips.u < OVER_LINE) return 'Push them over the line';
        if (level.allIn) return 'Let go, then pinch for all in';
        return level.type === 'call' ? 'Let go to call · farther raises' : 'Let go to bet it';
      }
      if (drag.kind === 'pot') return 'Pull it to you';
    }
    if (sel === 'check') return 'Pinch to check';
    if (sel === 'time') return 'Pinch for 30 more seconds';
    if (sel === 'show') return 'Pinch to turn your cards up';
    if (sel === 'muck') return 'Pinch to slide them away unseen';
    if (sel === 'got') return 'Pinch to close';
    if (sel === 'pot') return mine.rake && rake.t < 0 ? 'Pinch: rake it in' : 'Raking it in';
    if (sel === 'deck') return 'Pinch to flick the deck';
    if (sel === 'cards') {
      if (cards.mode === 'askFold') return 'Fold? Pinch yes · ↓ no';
      if (cards.mode === 'askShow') return 'Pinch again to show · ↓ no';
      if (canShow()) return me().folded ? 'Pinch twice to show your fold' : 'Pinch twice to show · ↑ slide away';
      if (handOver() || !haveCards()) return resting;
      if (cards.mode === 'held') return turn ? 'Pinch: set down · ↑ fold' : 'Pinch: set them down';
      if (cards.mode === 'peek') return turn ? 'Pinch: lay flat · ↓ pick up · ↑ fold' : 'Pinch: lay flat · ↓ pick up';
      if (turn && need) return `Pinch peek · ‹ chips to ${toCall}`;
      return turn ? 'Pinch peek · ↑ fold · › Check' : 'Pinch peek · ↓ pick up · ‹ › move';
    }
    if (sel === 'chips') {
      if (chips.mode === 'confirm') return 'Pinch again for all in · ↓ no';
      if (chips.mode === 'hold') return 'Pinch: push in · ↑ ↓ amount';
      if (turn) return need > 0 ? `Pinch: ${toCall} · ↑ raise` : '↑ add chips to bet';
      if (!haveCards() || handOver()) return 'Pinch to riffle them';
      return protect.on ? 'Pinch: riffle · ↓ take chip back' : 'Pinch: riffle · ↓ chip on cards';
    }
    if (turn) return need === 0 ? (knocks ? 'Knock again to check' : 'Knock twice to check') : `‹ chips to ${toCall}`;
    return `${resting.replace(/^./, c => c.toUpperCase())} · ‹ › move`;
  }

  // the number for your chips, and Fold? and Show?: below the shared cards, to the right of the pot's chips
  const belowBoard = () => mine.project(0, TOP + 0.004, spots.board).y + 5;
  const ASIDE_X = 432;

  function drawFlat() {
    const loading = !paws && waiting, flashing = !!flash && clock < flash.until;
    let hint = active && loading ? 'Getting your paws ready…' : active && (hints || flashing) ? hintText() : '';
    if (hint && !loading && !flashing) {
      hint = `${NAMES[sel]}: ${hint.replace(/^Pinch: /, 'Pinch to ').replace(/^[A-Z]/, c => c.toLowerCase())}`;
    }
    setText(hintEl, hint);
    showNode(hintEl, !!hint);
    let text = '', x = 300, y = 300, warn = false;
    const level = chips.levels[chips.idx];
    if (holding() && level) {
      const amount = level.type === 'call' && !level.allIn ? level.add : level.to;
      text = chips.mode === 'confirm' ? `All in? ${amount}` : `${level.label} ${amount}`;
      warn = level.allIn;
      // before the flop it floats over the chips themselves; after it there is no room there
      const p = view.board.length ? null : mine.project(chips.pos.x, chips.pos.y + 0.1, chips.pos.z);
      x = p ? p.x : ASIDE_X; y = p ? p.y - 40 : belowBoard();
    } else if (mine.rake && sel === 'pot') {
      text = `Your pot ${mine.rake}`;
      const p = view.board.length ? null : mine.project(potPile.x, TOP + 0.09, potPile.z);
      x = p ? p.x : ASIDE_X; y = p ? p.y - 40 : belowBoard();
    } else if (sel === 'cards' && atCards()) {
      const dragging = drag?.started && drag.kind === 'cards';
      if (cards.mode === 'askFold') { text = 'Fold?'; warn = true; }
      else if (cards.mode === 'askShow') text = 'Show?';
      else if (dragging && drag.v <= -1) { text = handOver() ? 'Slide away' : 'Let go: fold'; warn = true; }
      else if (dragging && drag.how === 'flip' && drag.flip >= 0.85) text = 'Show';
      x = ASIDE_X;
      y = belowBoard();
    }
    setText(labelEl, text);
    showNode(labelEl, !!text && active);
    labelEl.classList.toggle('warn', warn);
    if (text) {
      const w = labelEl.offsetWidth;
      labelEl.style.transform = `translate(${Math.round(clamp(x - w / 2, 4, 596 - w))}px, ${Math.round(clamp(y, 66, 520))}px)`;
    }
    hud.classList.toggle('holding', cards.v.x > 0.3);
    drawButtons();
  }

  function drawButtons() {
    const list = offered();
    for (const [id, b] of Object.entries(buttons)) {
      b.classList.toggle('hidden', !list.includes(id));
      b.classList.toggle('on', sel === id);
    }
    showNode(barEl, list.length > 0);
    showNode(lessonEl, list.includes('got'));
    hud.classList.toggle('with-buttons', list.length > 0);
  }

  function drawProps() {
    const pulse = 0.5 + 0.5 * Math.sin(clock * 4.2), list = things();
    for (const [name, mesh] of Object.entries(rings)) {
      // one ring only: the thing your paw is on
      mesh.visible = active && name === sel && list.includes(name) && !(name === 'cards' && cards.v.x > 0.3);
      if (!mesh.visible) continue;
      const [x, z, w, d] = RINGS[name], grow = 1 + pulse * 0.07;
      mesh.position.set(x, TOP + 0.0018, z);
      mesh.scale.set(w * grow, 1, d * grow);
      mesh.material.opacity = 0.75 + 0.25 * pulse;
      mesh.material.color.setHex(name === 'cards' && cards.v.x < -0.3 ? 0xe23a44 : 0xffc450);
    }
    ripple.visible = knockT < 0.5;
    if (ripple.visible) {
      const k = knockT / 0.5;
      ripple.position.set(FELT[0], TOP + 0.003, FELT[1]);
      ripple.scale.set(0.08 + 0.26 * k, 1, 0.07 + 0.2 * k);
      ripple.material.opacity = 1 - k;
    }
    // a warm glow behind cards you are holding up
    const lifted = clamp((cards.v.x - PICK) / (1 - PICK));
    halo.visible = lifted > 0.05 && haveCards();
    if (halo.visible) {
      mine.unproject(300, HELD_Y, 0.64, halo.position);
      halo.quaternion.copy(mine.facing);
      halo.scale.set(0.38, 0.28, 1);
      halo.material.opacity = lifted * 0.55;
    }
    // shadows under whatever is off the felt
    const off = Math.abs(cards.v.x) + cards.hover.x * 0.5;
    for (let k = 0; k < 2; k++) {
      const c = cards.last[k], seen = !!c && haveCards() && off > 0.02 && cards.v.x < PICK + 0.25;
      shadow(2 + k, seen ? c.x : 0, seen ? c.z : 0, seen ? 0.15 * c.s : 0, seen ? 0.2 * c.s : 0);
    }
    const flying = holding() || chips.mode === 'drop' || chips.mode === 'back';
    shadow(4, chips.pos.x, chips.pos.z, flying ? 0.2 - (chips.pos.y - TOP) * 0.6 : 0);
  }

  function frame(dt) {
    if (!enabled || !view) return false;
    clock += dt;
    knockT += dt; flickT += dt; flipT += dt;
    squeeze = Math.max(0, squeeze - dt * 5);
    if (now() - lastKnock > KNOCK_PAIR) knocks = 0;
    // things that ask for a paw: your winnings, your deal. A paw you put somewhere stays there (both happen
    // by themselves anyway); a resting one goes over.
    if (mine.rake && !rakeSeen) { rakeSeen = true; if (!drag && !holding() && !yours) jump('pot'); }
    if (!mine.rake) { rakeSeen = false; if (sel === 'pot') backAgain(); }
    if (mine.dealing && !dealSeen) { dealSeen = true; if (!drag && sel !== 'pot' && !yours) jump('deck'); }
    if (!mine.dealing) { dealSeen = false; if (sel === 'deck') jump(home()); }
    // a button that has gone: the paw comes back
    if (BUTTONS[sel] && !offered().includes(sel)) backAgain();
    // Show or Muck: the next hand waits a moment for your answer, where the table allows it
    if (!held && offered().includes('show')) { held = true; hold?.(); }

    cards.v.step(cardTarget(), dt);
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
    Object.assign(cards, { mode: 'table', flights: [], last: [null, null] });
    cards.v.set(0);
    Object.assign(chips, { mode: 'rest', idx: -1, levels: [] });
    protect.on = false;
    rake.t = -1; rake.wait = 0; rake.r.set(0);
    mine.gone = false;
    mine.hold = mine.add = mine.protect = 0;
    mine.piles.length = mine.cards.length = 0;
    mine.riffle = null;
    riffleT = -1;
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
        if (timedOut || busy) say('Time ran out', 2.5);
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

  return {
    setView,
    // Hands or Buttons: off, the paws are gone and the table takes care of your cards and chips again
    setEnabled(b) {
      if (enabled === !!b) return;
      enabled = !!b;
      root.visible = enabled;
      mine.manual = enabled && !!paws;
      mine.pose = enabled ? cardPose : null;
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
    cancel,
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
      hud.classList.remove('with-buttons');
      for (const node of [hintEl, labelEl, lessonEl, barEl]) showNode(node, false);
    },
    ready: () => !!paws,
    // for tests
    debug: () => ({
      sel, cards: cards.mode, v: +cards.v.x.toFixed(3), chips: chips.mode, idx: chips.idx, u: +chips.u.toFixed(2),
      level: chips.levels[chips.idx] || null, levels: chips.levels, hold: mine.hold, add: mine.add, protect: mine.protect,
      rake: mine.rake, dealing: mine.dealing, gone: mine.gone, drag: drag && { kind: drag.kind, started: drag.started, how: drag.how },
      reach, active, enabled, turnKey, hint: hintText(), paws: !!paws, things: things(), buttons: offered(), line: hintEl.textContent
    })
  };
}
