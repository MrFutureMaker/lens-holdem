// A phone that watches your hand, paired with the game by a short code. Only the points of the hand travel, never a
// picture. Through Supabase Realtime, as js/live.js; on this computer through BroadcastChannel, so two windows can be
// tried with no network. (The glasses' own camera needs none of this: see js/handinput.js.)
//
//   game:  const r = createReceiver({ code: newCode(), onFrame: (frame, view) => ..., onState }); r.open();
//   phone: const s = createSender({ code, onState }); s.open(); s.push(frame, { busy });
//
// The first phone to answer a code keeps it; another is told it is busy until the first has been silent 10 seconds.

import { realtimeBus } from './live.js';
import { flat } from './handpose.js';

export const CODE_LENGTH = 6;
export const newCode = (random = globalThis.crypto) =>
  String(random.getRandomValues(new Uint32Array(1))[0] % 10 ** CODE_LENGTH).padStart(CODE_LENGTH, '0');
export const cleanCode = text => String(text ?? '').replace(/\D/g, '').slice(0, CODE_LENGTH);

export const isLocal = (where = globalThis.location) => ['localhost', '127.0.0.1', '[::1]'].includes(where?.hostname);

/** The same shape as js/live.js's realtimeBus, between windows of one browser. */
export function tabBus(name) {
  let line = null;
  const bus = {
    onopen() {}, onmessage() {},
    open() {
      if (line) return;
      line = new BroadcastChannel(name);
      line.onmessage = e => bus.onmessage(e.data?.event, e.data?.payload);
      setTimeout(() => line && bus.onopen(), 0);
    },
    send(event, payload) {
      if (!line) return false;
      line.postMessage({ event, payload });
      return true;
    },
    close() { line?.close(); line = null; }
  };
  return bus;
}

export const busFor = code => isLocal() && typeof BroadcastChannel === 'function'
  ? tabBus('hand-' + code) : realtimeBus({ channel: 'hand-' + code });

// ---------------------------------------------------------------- one picture's hand, as a short message

const SCALE = 10000;           // whole numbers: a ten-thousandth of the picture, or a tenth of a millimetre

/** frame -> [t, aspect] with no hand, else [t, aspect, score, base64 of 63 picture and 63 metre numbers]. */
export function pack(frame) {
  const aspect = +(frame.aspect || 0.75).toFixed(4), head = [Math.round(frame.t), aspect];
  let best = null, size = -1;
  for (const hand of frame.hands || []) {
    const p = flat(hand.landmarks);
    const across = p ? Math.hypot((p[27] - p[0]) * aspect, p[28] - p[1]) : -1;    // wrist to middle knuckle
    if (across > size) { best = hand; size = across; }
  }
  if (!best) return head;
  const points = flat(best.landmarks), world = best.world ? flat(best.world) : null;
  const whole = new Int16Array(world ? 126 : 63);
  for (let i = 0; i < whole.length; i++) {
    const v = Math.round((i < 63 ? points[i] : world[i - 63]) * SCALE);
    whole[i] = Math.max(-32767, Math.min(32767, v || 0));
  }
  return [...head, +(best.score ?? 1).toFixed(2), btoa(String.fromCharCode(...new Uint8Array(whole.buffer)))];
}

/** The other way. Anything that is not such a message gives null. */
export function unpack(sample) {
  if (!Array.isArray(sample)) return null;
  const [t, aspect, score, text] = sample;
  if (!Number.isFinite(t) || !(aspect > 0.2 && aspect < 5)) return null;
  if (sample.length === 2) return { t, aspect, hands: [] };
  if (!Number.isFinite(score) || typeof text !== 'string' || (text.length !== 168 && text.length !== 336) ||
    !/^[A-Za-z0-9+/]+$/.test(text)) return null;
  const whole = new Int16Array(Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer);
  const numbers = from => Float32Array.from(whole.subarray(from, from + 63), v => v / SCALE);
  return { t, aspect, hands: [{ score, landmarks: numbers(0), world: whole.length === 126 ? numbers(63) : null }] };
}

// ---------------------------------------------------------------- the phone

// how often the hand is sent: while it holds or moves something, while it is only there, and while it is not
export const PACE = { busy: 66, there: 200, gone: 1000 };
const newId = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');

export function createSender({ code, bus = busFor(code), view = 'front', now = () => performance.now(), onState = () => {},
  every = (fn, ms) => setInterval(fn, ms), stopEvery = id => clearInterval(id), id = newId() }) {
  let state = 'off', timer = null, heard = -Infinity, hiAt = -Infinity, sentAt = -Infinity;
  let queue = [], wasBusy = false, hadHand = false, looking = view;
  const say = next => { if (next !== state) { state = next; onState(state); } };
  const hello = () => { hiAt = now(); bus.send('hi', { from: id }); };
  function flush(urgent) {
    if (!queue.length || (!urgent && now() - sentAt < (wasBusy ? PACE.busy : hadHand ? PACE.there : PACE.gone))) return;
    bus.send('f', { from: id, view: looking, f: queue });
    queue = [];
    sentAt = now();
  }
  function tick() {
    if (state !== 'looking' && now() - heard > 8000) say('looking');
    if (now() - hiAt >= (state === 'connected' ? 3000 : 1000)) hello();
    flush(false);
  }
  return {
    get state() { return state; },
    open() {
      if (state !== 'off') return;
      bus.onopen = hello;
      bus.onmessage = (event, payload) => {
        if (payload?.to !== id || state === 'off') return;
        heard = now();
        if (event === 'ok') say('connected');
        else if (event === 'busy') say('busy');
      };
      say('looking');
      bus.open();
      timer = every(tick, 100);
    },
    /** busy: the hand is pinching or moving, so send it quickly. */
    push(frame, { busy = false } = {}) {
      if (state !== 'connected') return;
      const sample = pack(frame), has = sample.length > 2;
      const urgent = busy !== wasBusy || has !== hadHand;
      if (!has && !hadHand) queue = [sample];                 // one "nothing there" is as good as ten
      else queue.push(sample);
      if (queue.length > 6) queue.shift();
      wasBusy = busy;
      hadHand = has;
      flush(urgent);
    },
    /** 'front': the camera faces you. 'glasses': it looks the way you look. */
    setView(next) { looking = next; },
    close() {
      if (state === 'off') return;
      bus.send('bye', { from: id });
      stopEvery(timer);
      queue = [];
      say('off');
      bus.close();
    }
  };
}

// ---------------------------------------------------------------- the game

const ID = /^[\w-]{4,32}$/;

export function createReceiver({ code, bus = busFor(code), now = () => performance.now(), onFrame = () => {},
  onState = () => {}, every = (fn, ms) => setInterval(fn, ms), stopEvery = id => clearInterval(id) }) {
  let state = 'off', timer = null, partner = null, heard = -Infinity, last = -Infinity;
  const say = next => { if (next !== state) { state = next; onState(state); } };
  function message(event, payload) {
    if (state === 'off' || !payload || typeof payload.from !== 'string' || !ID.test(payload.from)) return;
    const { from } = payload, t = now();
    if (event === 'hi') {
      if (partner && partner !== from && t - heard <= 10000) return void bus.send('busy', { to: from });
      if (partner !== from) { partner = from; last = -Infinity; }
      heard = t;
      bus.send('ok', { to: from });
      say('connected');
    } else if (from !== partner) return;
    else if (event === 'bye') {
      partner = null;
      say('waiting');
    } else if (event === 'f' && Array.isArray(payload.f) && payload.f.length <= 8) {
      heard = t;
      say('connected');
      const view = payload.view === 'glasses' ? 'glasses' : 'front';
      for (const sample of payload.f) {
        const frame = unpack(sample);
        if (!frame || frame.t <= last) continue;
        last = frame.t;
        onFrame(frame, view);
      }
    }
  }
  return {
    get state() { return state; },
    code,
    open() {
      if (state !== 'off') return;
      bus.onmessage = message;
      say('waiting');
      bus.open();
      timer = every(() => { if (state === 'connected' && now() - heard > 4000) say('quiet'); }, 500);
    },
    close() {
      if (state === 'off') return;
      stopEvery(timer);
      partner = null;
      say('off');
      bus.close();
    }
  };
}
