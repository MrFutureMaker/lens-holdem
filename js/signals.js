// Head signals: a nod means yes, a shake means no. Ordinary looking around is ignored.
// Reads the same motion sensor as the head look. look.js asks for permission; this file never does.
//
//   const signals = createSignals({ onSignal: e => ... });  // e = {cmd:'yes'|'no', signal:'nod'|'shake', source}
//   signals.start();  // while a yes/no question is up
//   signals.stop();
//
// On a computer, the Y key is a nod and the N key is a shake.
//
// A gesture is three quick, even swings in a row (down-up-down, or left-right-left) with no pause between them
// and little movement the other way. So "nod twice" and a normal head shake count; one dip, a glance at the
// cards, or a turn to look at someone does not.

const DEG = Math.PI / 180;

export const TUNE = {
  swings: 3,
  nod: { min: 6, max: 30, turn: 3.5, longest: 500 },   // degrees, degrees, noise band, ms per swing
  shake: { min: 8, max: 65, turn: 4, longest: 600 },
  shortest: 60,     // ms: faster than a head can move
  pause: 180,       // ms: the longest rest allowed between two swings
  rest: 220,        // ms without going further: the swing is over
  total: 1600,      // ms for the whole gesture
  even: 0.4,        // smallest swing against the biggest
  speed: 25,        // degrees a second, on average, at least
  cross: 0.6,       // movement the other way, against the size of the swings
  quiet: 1000       // ms after a gesture before another can count
};

// Where the wearer looks, in degrees, from the W3C angles (the same working-out as js/look.js).
export function headingFrom(alpha, beta, gamma) {
  const a = alpha * DEG, b = beta * DEG, c = gamma * DEG;
  const east = -Math.sin(c) * Math.cos(a) - Math.cos(c) * Math.sin(b) * Math.sin(a);
  const north = -Math.sin(c) * Math.sin(a) + Math.cos(c) * Math.sin(b) * Math.cos(a);
  const up = -Math.cos(c) * Math.cos(b);
  return { yaw: Math.atan2(-east, north) / DEG, pitch: Math.asin(Math.max(-1, Math.min(1, up))) / DEG };
}

// Cuts one angle into swings: stretches of movement one way. A swing runs from the moment the head left one
// end to the moment it arrived at the other, so a rest at either end shows up as a pause between swings.
function swinger(band, emit) {
  let rest = null, pivot = null, far = null, way = 0;
  const finish = () => {
    emit({ from: pivot.left, to: far.t, size: Math.abs(far.v - pivot.v), way });
    pivot = far;
  };
  const end = (t, v) => ({ t, v, left: t }); // arrived at t, still within a degree of it at `left`
  return {
    push(t, v) {
      if (!rest) { rest = { t, v }; return; }
      if (!way) {
        if (Math.abs(v - rest.v) < band) {
          if (Math.abs(v - rest.v) < band / 2) rest = { t, v: rest.v };
          return;
        }
        way = Math.sign(v - rest.v);
        pivot = { t: rest.t, v: rest.v, left: rest.t };
        far = end(t, v);
        return;
      }
      if (Math.abs(v - far.v) <= 1) far.left = t;
      if ((v - far.v) * way > 0.4) far = end(t, v);
      else if ((far.v - v) * way >= band) { // turned back
        finish();
        way = -way;
        far = end(t, v);
      } else if (t - far.t > TUNE.rest) { // stopped
        finish();
        way = 0;
        rest = { t, v };
      }
    },
    reset() { rest = pivot = far = null; way = 0; }
  };
}

/** The part with no browser in it: feed it angles, it answers 'nod', 'shake' or null. */
export function createDetector() {
  let history = [], found = null, quietUntil = 0, lastT = null, turn = 0, lastYaw = null;
  const swings = { nod: [], shake: [] };

  function judge(kind, swing) {
    const rules = TUNE[kind], list = swings[kind];
    list.push(swing);
    if (list.length > TUNE.swings) list.shift();
    if (list.length < TUNE.swings) return;
    let small = Infinity, big = 0, mean = 0;
    for (let i = 0; i < list.length; i++) {
      const s = list[i], long = s.to - s.from;
      if (s.size < rules.min || s.size > rules.max) return;
      if (long < TUNE.shortest || long > rules.longest || s.size / long * 1000 < TUNE.speed) return;
      if (i && (s.way === list[i - 1].way || s.from - list[i - 1].to > TUNE.pause)) return;
      small = Math.min(small, s.size);
      big = Math.max(big, s.size);
      mean += s.size / list.length;
    }
    const from = list[0].from, to = list[list.length - 1].to;
    if (to - from > TUNE.total || small / big < TUNE.even) return;
    let lo = Infinity, hi = -Infinity;
    for (const h of history) {
      if (h.t < from || h.t > to) continue;
      const other = kind === 'nod' ? h.yaw : h.pitch;
      lo = Math.min(lo, other);
      hi = Math.max(hi, other);
    }
    if (hi - lo > mean * TUNE.cross) return;
    found = kind;
  }

  const nod = swinger(TUNE.nod.turn, s => judge('nod', s));
  const shake = swinger(TUNE.shake.turn, s => judge('shake', s));

  function reset() {
    history = [];
    swings.nod = [];
    swings.shake = [];
    nod.reset();
    shake.reset();
    lastT = lastYaw = null;
    turn = 0;
  }

  return {
    reset,
    /** t in ms, yaw and pitch in degrees. */
    push(t, yaw, pitch) {
      if (lastT !== null && (t - lastT > 300 || t < lastT)) reset(); // the sensor stopped for a while
      lastT = t;
      // carry yaw past the 180 degree seam
      if (lastYaw !== null) {
        if (yaw - lastYaw > 180) turn -= 360;
        else if (yaw - lastYaw < -180) turn += 360;
      }
      lastYaw = yaw;
      const full = yaw + turn;
      history.push({ t, yaw: full, pitch });
      while (history.length && t - history[0].t > TUNE.total + 400) history.shift();
      if (t < quietUntil) return null;
      found = null;
      nod.push(t, pitch);
      shake.push(t, full);
      if (!found) return null;
      const kind = found;
      reset();
      quietUntil = t + TUNE.quiet;
      return kind;
    }
  };
}

const MEANS = { nod: 'yes', shake: 'no' };
const KEYS = { y: 'nod', n: 'shake' };

/**
 * Listens to the head (and the Y and N keys) between start() and stop(), only while the page is showing.
 */
export function createSignals({ onSignal = () => {}, env = globalThis } = {}) {
  const detector = createDetector();
  let running = false, listening = false;

  const say = (signal, source) => onSignal({ cmd: MEANS[signal], signal, source });

  function orient(e) {
    if (e.beta === null || e.beta === undefined) return;
    const h = headingFrom(e.alpha || 0, e.beta, e.gamma || 0);
    const signal = detector.push(env.performance.now(), h.yaw, h.pitch);
    if (signal) say(signal, 'head');
  }

  function key(e) {
    if (!running || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^(input|textarea)$/i.test(e.target?.tagName || '')) return;
    const signal = KEYS[String(e.key).toLowerCase()];
    if (signal) say(signal, 'key');
  }

  function listen() {
    const want = running && !env.document?.hidden;
    if (want === listening) return;
    listening = want;
    detector.reset();
    if (want) env.addEventListener('deviceorientation', orient);
    else env.removeEventListener('deviceorientation', orient);
  }

  env.addEventListener?.('keydown', key);
  env.document?.addEventListener('visibilitychange', listen);

  return {
    get running() { return running; },
    /** Forgets movement so far, so an earlier nod cannot answer a new question. */
    start() {
      running = true;
      detector.reset();
      listen();
    },
    stop() {
      running = false;
      listen();
    },
    /** For tests and buttons: act as if the head did it. */
    simulate(signal) {
      if (running && MEANS[signal]) say(signal, 'key');
    }
  };
}
