// The one file the game page needs: your real hand, seen by the glasses' own camera (or by a phone that watches it),
// turned into the same drags, swipes and taps the wristband makes, so the game hears it as it hears the wristband.
// See research/hand-camera-integration.md.
//
//   const real = createHandInput({ mode, hover, knock, wave, onState, hint });
//   await real.startCamera();          // the glasses' camera: call it from a button press
//   const code = real.usePhone();      // or a phone: show the code, the phone opens hand.html and types it
//   real.stop();

import { createHandTracker } from './handtrack.js';
import { createGestures, createPointerDriver, CAMERA_POINTER } from './handgestures.js';
import { createReceiver, newCode } from './handlink.js';
import { headingFrom } from './signals.js';

// one hand, never more than 20 looks a second (it starts at 15): the game is drawing on the same chip
export const LIGHT = [{ hz: 20, hands: 1 }, { hz: 15, hands: 1 }, { hz: 10, hands: 1 }, { hz: 6, hands: 1 }];

// the hand speed js/hands.js has learned: how many pointer units make one reach
export function savedReach() {
  try { return JSON.parse(localStorage.getItem('lens-holdem-hands'))?.reach || 170; } catch (e) { return 170; }
}

function pointerEvent(type, p) {
  const e = new PointerEvent(type, {
    pointerId: CAMERA_POINTER, pointerType: 'pen', isPrimary: true, bubbles: true, cancelable: true,
    button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
    clientX: p.x, clientY: p.y, twist: p.twist
  });
  if (p.handSpeed) e.handSpeed = p.handSpeed;
  document.body.dispatchEvent(e);
}

// ---------------------------------------------------------------- menus and buttons by hand

export const STEER = {
  step: 0.35,                       // reaches (about 6 cm) your open hand moves for one step of the gold ring
  tableUp: 0.6,                     // ...up or down at the table, where that lifts or lays down your cards
  pace: 250,                        // ms at least between two steps
  hold: 600, tableHold: 900,        // ms a still pinch takes to press: in menus, and where chips are at stake
  chosen: 8000,                     // ms a button you stepped to at the table stays chosen
  yesHold: 1200,                    // ms a still pinch takes to say yes to your paw's question ("All in?")
  yesAfter: 500                     // ms that question must have been up before a pinch that can answer it begins
};

/**
 * What a move of the hand means depends on the screen. mode():
 *   'menu'  moving steps the ring like a swipe; a pinch held still presses.
 *   'turn'  your turn, or a question: the same, but a press also needs a button you stepped to yourself, and longer;
 *           pinch-and-move still works your cards and chips.
 *   'paw'   the rest of the time at the table: your paw follows your hand.
 *   'row'   ...and it has come down onto the row of buttons (pull your hand toward you): moving walks along them,
 *           which the game does itself; a pinch held still presses the one it is on.
 * While your paw asks a question of its own (asking() names it), a pinch that begins after it came up and is held still
 * says yes to it (yes(kind)), and presses no button. askEl(): what brightens while that hold counts.
 * A fist held still is Back, everywhere.
 * drive(action): the pointer driver. key(name): press and let go of a key. focused(): the button the ring is on.
 * glow(button, ms): show a press coming; returns how to stop showing it.
 */
export function createSteering({ mode, drive, key, focused, hint = () => {}, glow = () => () => {}, limits = STEER,
  since = () => -1e9, clock = () => performance.now(), asking = () => null, yes = () => {}, askEl = () => null }) {
  const L = limits;
  let was = null, steppedAt = -1e9, chosen = null, chosenAt = 0, pinch = null;
  let question = null, askedAt = 0;                  // your paw's question, and when it was first seen
  // each way: how far since the last step, which way that was, and the farthest your hand got after it
  const across = { v: 0, lean: 0, far: 0 }, down = { v: 0, lean: 0, far: 0 };
  const settle = lean => { for (const axis of [across, down]) axis.v = axis.lean = axis.far = 0; return lean; };
  const unglow = () => { pinch?.stop?.(); if (pinch) pinch.stop = null; };

  // Coming back is counted from the farthest you got, so a step one way is always undone by one the other way.
  function reckon(axis, d, size) {
    axis.v += d;
    if (!axis.lean) return axis.v;
    axis.far = Math.max(axis.far, axis.v * axis.lean);
    const back = axis.far - axis.v * axis.lean;
    return back >= size ? -axis.lean * back : axis.v;
  }

  function step(a, now) {
    const up = now === 'turn' ? L.tableUp : L.step;
    const x = reckon(across, a.dx, L.step), y = reckon(down, a.dy, up);
    const sideways = Math.abs(x) >= L.step && Math.abs(x) >= 1.3 * Math.abs(y);
    const upright = Math.abs(y) >= up && Math.abs(y) >= 1.3 * Math.abs(x);
    if (!sideways && !upright) {
      if (Math.hypot(x, y) > 1.5 * up) settle();                     // a slanting wander is nothing
      return;
    }
    if (a.t - steppedAt < L.pace) return;
    steppedAt = a.t;
    key(sideways ? x > 0 ? 'ArrowRight' : 'ArrowLeft' : y > 0 ? 'ArrowDown' : 'ArrowUp');
    settle();
    const axis = sideways ? across : down;
    axis.lean = Math.sign(sideways ? x : y);
    // only a sideways step chooses a button; up and down go to your cards and chips
    chosen = sideways ? focused() : null;
    chosenAt = a.t;
  }

  function lookForQuestion() {
    const kind = asking();
    if (kind !== question) { question = kind; askedAt = clock(); }
  }

  // Held still while your paw asks: yes, but only for a pinch that began well after the question did.
  function holdForYes(a) {
    if (!pinch || pinch.done || pinch.moved) return;
    if (pinch.may !== question || pinch.mayAt !== askedAt) {       // ...and not for a newer question in the same words
      unglow();
      if (a.ms >= L.yesHold && !pinch.told) { pinch.told = true; hint('Let go, then hold a pinch for yes'); }
      return;
    }
    const el = askEl();
    if (el && !pinch.stop) { pinch.stop = glow(el, L.yesHold - a.ms); pinch.lit = true; }
    if (a.ms < L.yesHold) return;
    pinch.done = pinch.said = true;                  // one pinch, one yes
    unglow();
    yes(question);
  }

  function hold(a, now) {
    if (question && (now === 'paw' || now === 'turn')) return holdForYes(a);
    if (pinch?.lit) { pinch.lit = false; unglow(); }        // the question went away while you held
    if (!pinch || pinch.done || pinch.moved || now === 'paw' || pinch.mode !== now) return;
    if (now !== 'menu' && pinch.from < since()) return unglow();     // begun before your turn or these buttons
    const button = focused();
    if (!button || button !== pinch.button) return unglow();         // the ring moved by itself: not what you meant
    const need = now === 'menu' ? L.hold : L.tableHold;
    if (now === 'turn' && (button !== chosen || a.t - chosenAt > L.chosen)) {
      if (a.ms >= need && !pinch.told) { pinch.told = true; hint('Move your hand to a button, then hold the pinch'); }
      return;
    }
    pinch.stop ||= glow(button, need - a.ms);
    if (a.ms < need) return;
    pinch.done = true;                               // one pinch, one press
    unglow();
    if (now === 'turn') chosen = null;
    key('Enter');
  }

  function steer(a) {
    const now = mode();
    if (now !== was) { was = now; settle(); chosen = null; }
    switch (a.type) {
      case 'hover': return now === 'paw' || now === 'row' ? drive(a) : step(a, now);
      case 'pinchstart':
        settle();
        unglow();
        // in a menu, and on the row of buttons, there is nothing to drag: the game hears no pointer at all
        pinch = { mode: now, button: focused(), passed: now === 'paw' || now === 'turn', done: false, moved: false, kept: [],
          from: clock(), may: question && clock() - askedAt >= L.yesAfter ? question : null, mayAt: askedAt };
        return pinch.passed ? drive(a) : undefined;
      case 'still': return hold(a, now);
      case 'moved':
        if (!pinch || pinch.said) return;           // after a yes the rest of the pinch moves nothing
        pinch.moved = true;
        unglow();
        if (now === 'turn') chosen = null;           // you are handling your cards or chips now
        if (pinch.passed) for (const early of pinch.kept) drive(early);
        pinch.kept = [];
        return;
      case 'move':
        if (!pinch?.passed || pinch.said) return;
        if (pinch.moved) return drive(a);
        // Until it has really moved, the game hears none of the small wobble, so a held press stays a press. It is
        // kept, though: a flick is judged by how many steps it took.
        pinch.kept.push(a);
        if (pinch.kept.length > 4) pinch.kept.shift();
        return;
      case 'pinchend':
      case 'cancel': {
        if (a.type === 'pinchend' && (now === 'menu' || now === 'row') && pinch && !pinch.done && !pinch.moved) hint('Hold the pinch to press');
        const passed = pinch?.passed, said = pinch?.said;
        unglow();
        pinch = null;
        // After a yes, let go where the pinch began. Never as a cancel: that takes your chips back, which would be a no.
        return passed ? drive(said ? { type: 'pinchend', t: a.t, x: 0, y: 0, twist: 0, vx: 0, vy: 0 } : a) : undefined;
      }
      case 'fist': return key('Escape');
      case 'knock': return now === 'menu' ? undefined : drive(a);
      default:
        if (a.type === 'lost') { settle(); chosen = null; }
        return drive(a);
    }
  }
  // looked at before and after: what you have just done may itself have raised the question
  const take = a => {
    lookForQuestion();
    const done = steer(a);
    lookForQuestion();
    return done;
  };
  take.look = lookForQuestion;       // ...and between actions: a still hand makes none, and the question may be new
  return take;
}

// the same keys the temple touchpad sends, to whatever has the ring
export function pressKey(name) {
  for (const type of ['keydown', 'keyup']) {
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true }));
  }
}
const ringed = () => globalThis.document?.activeElement?.tagName === 'BUTTON' ? document.activeElement : null;
function glowOn(button, ms) {
  const lit = button.animate?.([{ filter: 'brightness(1)' }, { filter: 'brightness(2)' }], { duration: Math.max(1, ms), fill: 'forwards' });
  return () => lit?.cancel();
}

/**
 * mode(): 'menu' | 'turn' | 'paw' (createSteering). hover(dx, dy): the empty hand moved (pointer units).
 * knock(): two knocks. wave(): a wave. hint(text): words for the player.
 * onState(source, state, why): source 'camera' | 'phone' | 'off'.
 * grab(): there is something in or near your paw, so closing your hand takes hold of it (and is not Back).
 * pressed(mode): a held pinch is about to press the ringed button (so the game can ask before a fold or a call).
 * asking(), yes(kind), askEl(): your paw's own yes or no question (createSteering).
 */
export function createHandInput({ mode = () => 'paw', hover, knock, wave, hint, onState = () => {}, pressed = () => {},
  grab = () => false, unit = savedReach, since,
  send = pointerEvent, key = pressKey, focused = ringed, glow = glowOn, deps = {},
  asking = () => null, yes = () => {}, askEl = () => null } = {}) {
  const now = deps.now || (() => performance.now());
  const drive = createSteering({ mode, focused, hint, glow, since, clock: now, asking, yes, askEl,
    key: name => { if (name === 'Enter') pressed(mode()); key(name); },
    drive: createPointerDriver({ send, unit, hover, knock, wave }) });
  let source = 'off', view = 'glasses', eye = createGestures({ view, grab }), tracker = null, receiver = null;
  let fed = 0, watch = null, head = null, turn = null;

  const run = actions => { for (const a of actions) drive(a); };
  function look(next) {
    if (next === view) return;
    run(eye.drop());
    view = next;
    eye = createGestures({ view, grab });
  }
  function feed(frame) {
    fed = now();
    drive.look();
    run(eye.update(frame));
  }

  // which way your head is turned, so that turning it does not move your hand
  function headMoved(e) {
    if (e.beta === null || e.beta === undefined) return;
    const h = headingFrom(e.alpha || 0, e.beta, e.gamma || 0);
    turn = turn ? { yaw: turn.yaw + ((h.yaw - turn.last) % 360 + 540) % 360 - 180, last: h.yaw } : { yaw: 0, last: h.yaw };
    head = { yaw: turn.yaw * Math.PI / 180, pitch: h.pitch * Math.PI / 180 };
  }

  function stop(why) {
    const was = source, camera = tracker, line = receiver;
    source = 'off';
    tracker = receiver = head = turn = null;       // first, so that what they say while closing is not heard
    run(eye.drop());
    eye.reset();
    camera?.stop();
    line?.close();
    if (watch !== null) clearInterval(watch);
    watch = null;
    globalThis.removeEventListener?.('deviceorientation', headMoved);
    if (was !== 'off') onState('off', 'off', why);
  }

  function begin(next) {
    stop();
    source = next;
    // if the pictures stop coming while you hold something, it is put back
    watch = setInterval(() => { if (eye.state.pinched && now() - fed > 700) run(eye.drop()); }, 200);
  }

  return {
    get source() { return source; },
    get tracker() { return tracker; },
    /** Pictures of your hand have just been coming in. */
    get seeing() { return fed > 0 && now() - fed < 2000; },
    feed,
    stop: () => stop(),
    /** The glasses' own camera: it looks the way you look. {ok} or {ok: false, reason, message}. */
    async startCamera() {
      begin('camera');
      look('glasses');
      const mine = tracker = (deps.createHandTracker || createHandTracker)({
        ladder: LIGHT,
        onPose: frame => { if (tracker === mine) feed(head ? { ...frame, head } : frame); },
        onState: (state, why) => {
          if (tracker !== mine) return;
          if (state === 'off') stop(why);
          else onState('camera', state, why);
        }
      });
      globalThis.addEventListener?.('deviceorientation', headMoved);
      return mine.start();
    },
    /** A phone instead. Returns the code to show on the glasses. */
    usePhone(code = newCode()) {
      begin('phone');
      receiver = (deps.createReceiver || createReceiver)({
        code,
        onFrame: (frame, from) => { look(from); feed(frame); },
        onState: state => { if (source === 'phone' && state !== 'off') onState('phone', state); }
      });
      receiver.open();
      return code;
    }
  };
}
