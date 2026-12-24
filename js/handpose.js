// What your hands are doing, from 21 landmarks per hand (MediaPipe's order). Pure logic: it runs in node too.
// See SPEC.md, "Hand tracking". Used by js/pawrig.js (the hand model's shape), js/handtrack.js and the lab.
//
// A frame:  { t: ms, aspect: width/height of the camera picture,
//             hands: [{ side: 'left'|'right', score, landmarks, world }] }
// landmarks: 21 points, x right and y down in 0..1 of the picture, z depth on the scale of x (smaller is nearer).
// world:     the same 21 points in metres about the hand's middle (x right, y down, z away), or null.
// Either may be [{x,y,z}], [[x,y,z]] or a flat array of 63 numbers. `side` is the wearer's own hand.
//
//   const eye = createRecognizer();
//   const s = eye.update(frame);   // {hands: {left, right}, cards, rub, fan, peek, lift, events}
//
// events: pinch grab release tap knock push flick rubStart rubStop lost.
// A hand that the tracker loses never counts as letting go: you get `lost`, not `release`.

export const FINGERS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];

const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, k) => a + (b - a) * k;

// ====================================================================== a hand made of numbers

// The right paw at rest, as tools/make_hands.py builds it: x to the thumb side, y up, z to the finger tips, metres.
export const REST_RIGHT = [
  [0.000, 0.000, 0.000],
  [0.022, -0.006, 0.018], [0.042, -0.009, 0.037], [0.055, -0.010, 0.054], [0.066, -0.011, 0.069],
  [0.022, 0.003, 0.056], [0.027, 0.003, 0.077], [0.030, 0.002, 0.092], [0.033, 0.000, 0.106],
  [0.002, 0.004, 0.058], [0.002, 0.004, 0.081], [0.002, 0.003, 0.098], [0.002, 0.001, 0.112],
  [-0.018, 0.003, 0.055], [-0.022, 0.003, 0.076], [-0.025, 0.002, 0.091], [-0.027, 0.000, 0.105],
  [-0.035, 0.001, 0.049], [-0.043, 0.001, 0.065], [-0.048, 0.000, 0.077], [-0.053, -0.002, 0.089]
];

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = a => Math.hypot(a[0], a[1], a[2]);
const unit = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const lengthsOf = chain => chain.slice(1).map((j, i) => len(sub(REST_RIGHT[j], REST_RIGHT[chain[i]])));
const SPREAD = [0, 0.15, 0.03, -0.09, -0.22];          // how each finger fans out, radians per unit of spread
const TOUCH = 0.0155;                                  // tip joints this far apart: the two soles just touch

function finger(f, curl, spread) {
  const chain = FINGERS[f], L = lengthsOf(chain);
  const mcp = REST_RIGHT[chain[0]];
  let d = unit(sub(REST_RIGHT[chain[1]], mcp));
  const turn = SPREAD[f] * spread, c = Math.cos(turn), s = Math.sin(turn);
  d = [d[0] * c + d[2] * s, d[1], -d[0] * s + d[2] * c];
  const down = unit(sub([0, -1, 0], mul(d, -d[1])));
  const pts = [mcp.slice()];
  let angle = 0;
  [1.25, 1.55, 1.05].forEach((most, i) => {
    angle += curl * most;
    pts.push(add(pts[i], add(mul(d, L[i] * Math.cos(angle)), mul(down, L[i] * Math.sin(angle)))));
  });
  return pts;
}

// The thumb reaches for a point: three bones from a fixed root, bowed outwards (FABRIK).
function thumbTo(target) {
  const root = REST_RIGHT[1], L = lengthsOf(FINGERS[0]), whole = L[0] + L[1] + L[2];
  const reach = sub(target, root), far = len(reach);
  const end = far > whole * 0.985 ? add(root, mul(reach, whole * 0.985 / far)) : target;
  const way = unit(sub(end, root)), pole = unit([0.9, 0.15, 0.25]);
  const p = [root.slice(), null, null, end.slice()];
  p[1] = add(root, mul(unit(add(way, mul(pole, 0.75))), L[0]));
  p[2] = add(p[1], mul(unit(add(way, mul(pole, 0.2))), L[1]));
  for (let n = 0; n < 12; n++) {
    p[3] = end.slice();
    for (let i = 2; i >= 1; i--) p[i] = add(p[i + 1], mul(unit(sub(p[i], p[i + 1])), L[i]));
    p[0] = root.slice();
    for (let i = 1; i <= 3; i++) p[i] = add(p[i - 1], mul(unit(sub(p[i], p[i - 1])), L[i - 1]));
  }
  return p;
}

/**
 * 21 joints of a hand, flat (63 numbers), wrist at `position`.
 * curl: [thumb, index, middle, ring, little] 0 straight .. 1 closed. pinch 0..1: thumb to index tip.
 * clamp 0..1: thumb also takes the middle finger (two cards). slide [along, across]: the thumb's sole moving over
 * the index finger, metres. rotation [yaw, pitch, roll] as three.js Euler 'YXZ'. A left hand is the mirror image.
 */
export function makeHand({ side = 'right', curl = [0.1, 0.15, 0.18, 0.2, 0.24], spread = 0.4, pinch = 0, clamp: two = 0,
  slide = null, position = [0, 0, 0], rotation = [0, 0, 0], scale = 1, out = new Float32Array(63) } = {}) {
  const J = REST_RIGHT.map(p => p.slice());
  for (let f = 1; f < 5; f++) {
    let c = curl[f];
    if (two > 0 && f === 2) c = lerp(c, curl[1], two);
    finger(f, c, spread).forEach((p, i) => { J[FINGERS[f][i]] = p; });
  }
  // the thumb at rest, flexed a little towards the palm
  const bend = curl[0];
  const open = add(REST_RIGHT[4], [-0.022 * bend, -0.020 * bend, -0.004 * bend]);
  let target = open;
  if (pinch > 0) {
    const tip = two > 0 ? add(mul(J[8], 1 - two * 0.75), mul(J[12], two * 0.75)) : J[8];
    let meet = add(tip, mul(unit(sub(open, tip)), TOUCH));
    if (slide) {
      const along = unit(sub(J[8], J[6])), across = unit(cross(along, [0, 1, 0]));
      meet = add(meet, add(mul(along, slide[0]), mul(across, slide[1])));
    }
    target = add(mul(open, 1 - pinch), mul(meet, pinch));
  }
  thumbTo(target).forEach((p, i) => { J[FINGERS[0][i]] = p; });

  const [yaw, pitch, roll] = rotation;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
  const mirror = side === 'left' ? -1 : 1;
  J.forEach((p, i) => {
    let x = p[0] * mirror * scale, y = p[1] * scale, z = p[2] * scale;
    [x, y] = [x * cr - y * sr, x * sr + y * cr];
    [y, z] = [y * cp - z * sp, y * sp + z * cp];
    [x, z] = [x * cy + z * sy, -x * sy + z * cy];
    out[i * 3] = x + position[0]; out[i * 3 + 1] = y + position[1]; out[i * 3 + 2] = z + position[2];
  });
  return out;
}

/** The shapes a paw takes when nobody is tracking your fingers (the wristband, voice, idle). */
export const POSES = {
  rest: { curl: [0.12, 0.2, 0.25, 0.3, 0.36], spread: 0.35 },
  open: { curl: [0, 0.02, 0.02, 0.03, 0.05], spread: 1 },
  pinch: { curl: [0.2, 0.42, 0.5, 0.62, 0.7], spread: 0.25, pinch: 1 },
  hold2: { curl: [0.2, 0.36, 0.4, 0.55, 0.62], spread: -0.3, pinch: 1, clamp: 1 },
  peek: { curl: [0.2, 0.55, 0.45, 0.4, 0.42], spread: 0.15, pinch: 0.9 },
  fan: { curl: [0.2, 0.28, 0.34, 0.45, 0.55], spread: 0.9, pinch: 1, clamp: 0.6, slide: [-0.004, 0.012] },
  knock: { curl: [0.5, 0.82, 0.88, 0.92, 0.95], spread: 0 },
  push: { curl: [0.08, 0.12, 0.1, 0.14, 0.2], spread: 0.12 }
};

// ====================================================================== steady without being late

/** One Euro filter over an array: heavy smoothing when still, hardly any when moving fast. */
export function createOneEuro(n, { minCutoff = 1.5, beta = 6, dCutoff = 1 } = {}) {
  const value = new Float64Array(n), rate = new Float64Array(n), out = new Float32Array(n);
  let last = null;
  const alpha = (cut, dt) => { const r = 2 * Math.PI * cut * dt; return r / (r + 1); };
  return {
    out,
    reset() { last = null; },
    filter(x, t) {
      if (last === null || t - last > 400 || t < last) {
        for (let i = 0; i < n; i++) { value[i] = x[i]; rate[i] = 0; out[i] = x[i]; }
        last = t;
        return out;
      }
      if (t === last) return out;
      const dt = (t - last) / 1000, ad = alpha(dCutoff, dt);
      last = t;
      for (let i = 0; i < n; i++) {
        rate[i] += ad * ((x[i] - value[i]) / dt - rate[i]);
        value[i] += alpha(minCutoff + beta * Math.abs(rate[i]), dt) * (x[i] - value[i]);
        out[i] = value[i];
      }
      return out;
    }
  };
}

/** 21 points in any of the three forms -> flat array of 63. */
export function flat(points, out = new Float32Array(63)) {
  if (!points) return null;
  if (typeof points[0] === 'number') {
    for (let i = 0; i < 63; i++) out[i] = points[i];
  } else {
    for (let i = 0; i < 21; i++) {
      const p = points[i];
      out[i * 3] = p.x ?? p[0]; out[i * 3 + 1] = p.y ?? p[1]; out[i * 3 + 2] = p.z ?? p[2] ?? 0;
    }
  }
  return out;
}

// ====================================================================== shape of one hand

const gap = (p, a, b, flatOnly) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], flatOnly ? 0 : p[a * 3 + 2] - p[b * 3 + 2]);
const palmSize = (p, flatOnly) => Math.max(gap(p, 0, 9, flatOnly), gap(p, 0, 5, flatOnly), gap(p, 0, 17, flatOnly), 1.1 * gap(p, 5, 17, flatOnly));
const at = (p, i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];

/** Numbers that do not change with distance or turning: how closed the pinch and each finger are. */
export function shape(p) {
  const size = palmSize(p, false) || 1;
  const curl = FINGERS.map(([a, b, c, d]) => {
    const straight = gap(p, a, d) / (gap(p, a, b) + gap(p, b, c) + gap(p, c, d) || 1);
    return clamp((0.97 - straight) / 0.4);
  });
  // where the thumb's sole is on the index finger, in the hand's own directions
  const tip = at(p, 8), along = unit(sub(tip, at(p, 6))), palm = unit(cross(sub(at(p, 5), at(p, 0)), sub(at(p, 17), at(p, 0))));
  const across = unit(cross(along, palm)), r = sub(at(p, 4), tip);
  const h = clamp(dot(sub(at(p, 4), at(p, 7)), sub(tip, at(p, 7))) / (dot(sub(tip, at(p, 7)), sub(tip, at(p, 7))) || 1));
  const near = len(sub(at(p, 4), add(at(p, 7), mul(sub(tip, at(p, 7)), h))));
  return {
    size, curl, pinch: gap(p, 4, 8) / size, pinchMiddle: gap(p, 4, 12) / size,
    thumb: [dot(r, along) / size, dot(r, across) / size], contact: near / size
  };
}

// ====================================================================== the recognizer

export const LIMITS = {
  score: 0.4,            // below this a hand is not believed
  lost: 300,             // ms unseen before a hand is gone
  jump: 1.8,             // palms in one step: a glitch, not a movement
  pinchOn: 0.33, pinchOff: 0.5, confirm: 60,
  strike: 2.2, strikeFar: 0.22, between: [120, 900],     // knock: palms/s, palms, ms
  push: 0.12,            // share by which the hand must get farther away
  flickSpeed: 4.4, flickFar: 0.65,
  twoOn: 0.38, twoOff: 0.48,                             // thumb to middle tip: holding two cards
  rubNear: 1.25, rubFar: 1.55, rubSpeed: 0.7, rubStop: 0.3,
  slide: 0.09,           // a turn-back of the thumb smaller than this is tremble
  slideSpeed: 0.62,
  spin: 2.2
};

// where the hand is in front of the camera, from its shape in metres and its shape in the picture:
// every point must satisfy u * (Z + tz) = focal * (X + tx), and the same for v. Least squares for tx, ty, tz.
export function depthOf(img, world, aspect, focal) {
  let a0 = 0, a2 = 0, a1 = 0, a12 = 0, a22 = 0, b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < 63; i += 3) {
    const u = img[i] - aspect / 2, v = img[i + 1] - 0.5, X = world[i], Y = world[i + 1], Z = world[i + 2];
    const r1 = u * Z - focal * X, r2 = v * Z - focal * Y;
    a0 += focal * focal; a2 -= focal * u; a1 += focal * focal; a12 -= focal * v; a22 += u * u + v * v;
    b0 += focal * r1; b1 += focal * r2; b2 -= u * r1 + v * r2;
  }
  return (b2 - a2 * b0 / a0 - a12 * b1 / a1) / (a22 - a2 * a2 / a0 - a12 * a12 / a1);
}

// counts turn-backs of a number that moves back and forth, ignoring wobbles smaller than `swing`
function turnCounter(swing, window) {
  let dir = 0, far = null, turns = [];
  return {
    reset() { dir = 0; far = null; turns = []; },
    add(v, t) {
      if (far === null) far = v;
      else if (!dir) { if (Math.abs(v - far) >= swing) { dir = Math.sign(v - far); far = v; } }
      else if ((v - far) * dir > 0) far = v;
      else if ((far - v) * dir >= swing) { dir = -dir; far = v; turns.push(t); }
      turns = turns.filter(x => x > t - window);
      return turns.length;
    }
  };
}

export function createRecognizer({ fov = 65, limits = LIMITS } = {}) {
  const focal = 0.5 / Math.tan(fov * Math.PI / 360);       // in picture heights
  let slots = [], two = null, outEvents = [], oneRub = false;
  const newTwo = () => ({ on: false, since: 0, slow: 0, turnsX: turnCounter(0.14, 1100), turnsY: turnCounter(0.14, 1100), lastSeen: -1e9, speed: 0, friction: 0, gap: 9 });
  two = newTwo();

  const freshSlot = (side, t) => ({
    side, vote: side === 'right' ? 1 : -1, born: t, t, quiet: 0, history: [],
    img: createOneEuro(63, { minCutoff: 2.5, beta: 12 }), world: createOneEuro(63, { minCutoff: 2, beta: 40 }),
    depth: createOneEuro(1, { minCutoff: 1.6, beta: 4 }), thumb: createOneEuro(2, { minCutoff: 4, beta: 0.6 }),
    pinch: false, pinchWant: 0, grab: false, grabWant: 0, held: 0, holding: false, two: false,
    strike: null, tapAt: -1e9, pushReady: true, pushPeak: 0, pushing: null, flickUntil: 0,
    start: null, fan: 0,
    rub: { on: false, turnsA: turnCounter(limits.slide, 900), turnsB: turnCounter(limits.slide, 900), speed: 0, slow: 0, since: 0, spin: 0 }
  });

  const event = (type, s, t, more) => outEvents.push({ type, side: s?.side, t, ...more });

  // the sample `ago` ms before the newest (or the oldest there is)
  function past(history, ago) {
    const t = history[history.length - 1].t - ago;
    for (let i = history.length - 2; i >= 0; i--) if (history[i].t <= t) return history[i];
    return history[0];
  }
  const velocity = (s, key, ago = 90) => {
    const h = s.history, now = h[h.length - 1], then = past(h, ago), dt = (now.t - then.t) / 1000;
    return dt > 0 ? [(now[key][0] - then[key][0]) / dt / now.size, (now[key][1] - then[key][1]) / dt / now.size] : [0, 0];
  };

  function measure(s, hand, t, aspect) {
    const raw = flat(hand.landmarks);
    for (let i = 0; i < 63; i += 3) { raw[i] *= aspect; raw[i + 2] *= aspect; }
    const img = s.img.filter(raw, t);
    const world = hand.world ? s.world.filter(flat(hand.world), t) : null;
    const size = palmSize(img, true) || 0.001;
    const sh = shape(world || img);
    let depth = hand.world ? depthOf(raw, flat(hand.world), aspect, focal) : 0;
    if (!(depth > 0.05 && depth < 3)) depth = focal * 0.09 / size;
    depth = s.depth.filter([depth], t)[0];
    const thumb = s.thumb.filter(sh.thumb, t);
    const shaped = world || img;
    const sample = {
      t, size, depth,
      axis: unit(sub(at(shaped, 9), at(shaped, 0))), side: unit(sub(at(shaped, 17), at(shaped, 5))),
      wrist: [img[0], img[1]],
      knuckle: [img[27], img[28]],
      point: [(img[12] + img[24]) / 2, (img[13] + img[25]) / 2],
      tip: [img[24], img[25]],
      thumb: [thumb[0], thumb[1]], raw: [raw[0], raw[1]]
    };
    s.history.push(sample);
    while (s.history.length > 2 && s.history[0].t < t - 800) s.history.shift();
    s.now = sample;
    s.shape = sh;
    s.score = hand.score ?? 1;
  }

  // ------------------------------------------------------------------ one hand

  function states(s, t, dt) {
    const L = limits, sh = s.shape, quiet = t < s.quiet;
    const curled = sh.curl.slice(1).filter(c => c > 0.62).length;
    const wantGrab = s.grab ? curled >= 2 : curled >= 3 && sh.curl[1] > 0.55;
    const wantPinch = !wantGrab && (s.pinch ? sh.pinch < L.pinchOff : sh.pinch < L.pinchOn);
    s.pinchWant = wantPinch !== s.pinch ? s.pinchWant + dt : 0;
    s.grabWant = wantGrab !== s.grab ? s.grabWant + dt : 0;
    const before = { pinch: s.pinch, grab: s.grab, holding: s.holding };
    if (s.pinchWant >= L.confirm) { s.pinch = wantPinch; s.pinchWant = 0; }
    if (s.grabWant >= L.confirm) { s.grab = wantGrab; s.grabWant = 0; }
    s.holding = s.pinch || s.grab;
    if (quiet) return;
    if (s.grab && !before.grab) event('grab', s, t);
    else if (s.pinch && !before.pinch && !s.grab) event('pinch', s, t);
    if (s.holding && !before.holding) { s.held = t; s.start = null; }
    // what a peek, a lift or a fan is measured from: the grip once it has settled
    if (s.holding && !s.start && t - s.held >= 220) {
      s.start = { point: s.now.point.slice(), wrist: s.now.wrist.slice(), thumb: s.now.thumb.slice(), depth: s.now.depth };
    }
    if (!s.holding && before.holding) {
      event('release', s, t);
      s.pushing = null;                                    // letting go: it was a flick or nothing, not a push
      if (before.pinch && !before.grab && t - s.held >= 150) s.flickUntil = t + 180;
      s.start = null;
    }
    s.two = s.pinch && sh.pinchMiddle < (s.two ? limits.twoOff : limits.twoOn);
  }

  function knock(s, t) {
    const L = limits, v = velocity(s, 'knuckle', 70), n = s.now;
    if (t < s.quiet) { s.strike = null; return; }
    if (!s.strike) {
      if (v[1] > L.strike && Math.abs(v[0]) < v[1] && !s.pinch) {
        const from = past(s.history, 80);
        s.strike = { t: from.t, y: from.knuckle[1], x: from.knuckle[0], peak: v[1] };
      }
      return;
    }
    const k = s.strike;
    k.peak = Math.max(k.peak, v[1]);
    if (s.pinch || t - k.t > 450) { s.strike = null; return; }
    if (v[1] > k.peak * 0.35) return;                      // still on the way down
    const down = (n.knuckle[1] - k.y) / n.size, side = Math.abs(n.knuckle[0] - k.x) / n.size;
    s.strike = null;
    if (down < L.strikeFar || side > down * 0.8 || t - k.t > 400) return;
    const since = t - s.tapAt;
    s.pushing = null;                                      // a knock is never also a push
    if (since > L.between[0] && since < L.between[1]) { event('knock', s, t); s.tapAt = -1e9; }
    else { s.tapAt = t; event('tap', s, t); }
  }

  function push(s, t) {
    const n = s.now;
    // said a moment late, so that a flick (which lets go) or a lost hand can call it off
    if (s.pushing && t - s.pushing.t >= 170) {
      event('push', s, t, { strength: s.pushing.strength });
      s.pushing = null;
    }
    if (t < s.quiet || t - s.born < 350) return;
    const then = past(s.history, 380);
    if (n.t - then.t < 250) return;
    const farther = n.depth / then.depth - 1;
    const side = Math.abs(n.wrist[0] - then.wrist[0]) / n.size, down = (n.wrist[1] - then.wrist[1]) / n.size;
    if (!s.pushReady) {
      s.pushPeak = Math.max(s.pushPeak, n.depth);
      if (s.pushing) s.pushing.strength = Math.max(s.pushing.strength, clamp((s.pushPeak / s.pushing.from - 1.08) / 0.3));
      if (n.depth < s.pushPeak * 0.93 || farther < 0.02) s.pushReady = true;
      return;
    }
    if (farther > limits.push && side < 0.9 && down < 0.35 && t - s.tapAt > 600 && !s.strike) {
      s.pushing = { t, from: then.depth, strength: clamp((farther - 0.08) / 0.3) };
      s.pushReady = false;
      s.pushPeak = n.depth;
    }
  }

  function flick(s, t) {
    if (t > s.flickUntil) return;
    const n = s.now, then = past(s.history, 200);
    const far = Math.max(Math.hypot(n.tip[0] - then.tip[0], n.tip[1] - then.tip[1]),
      Math.hypot(n.wrist[0] - then.wrist[0], n.wrist[1] - then.wrist[1])) / n.size;
    let peak = 0;
    for (let i = 1; i < s.history.length; i++) {
      const a = s.history[i - 1], b = s.history[i];
      if (b.t < t - 220 || b.t <= a.t) continue;
      peak = Math.max(peak, Math.hypot(b.tip[0] - a.tip[0], b.tip[1] - a.tip[1]) / b.size / ((b.t - a.t) / 1000));
    }
    if (far < limits.flickFar || peak < limits.flickSpeed) return;
    event('flick', s, t, { strength: clamp(peak / 12), direction: [(n.tip[0] - then.tip[0]) / n.size, (n.tip[1] - then.tip[1]) / n.size] });
    s.flickUntil = 0;
  }

  // thumb sliding over the index finger: one hand rubbing two cards together
  function rubOne(s, t, dt) {
    const r = s.rub, then = past(s.history, 100), n = s.now, sec = (n.t - then.t) / 1000;
    const speed = sec > 0 ? Math.hypot(n.thumb[0] - then.thumb[0], n.thumb[1] - then.thumb[1]) / sec : 0;
    r.speed += (speed - r.speed) * Math.min(1, dt / 90);
    // how fast the whole hand is turning over, radians a second: a turning hand is not a rubbing one
    const turning = sec > 0 ? Math.max(Math.acos(clamp(dot(n.axis, then.axis), -1, 1)), Math.acos(clamp(dot(n.side, then.side), -1, 1))) / sec : 0;
    r.spin += (turning - r.spin) * Math.min(1, dt / 120);
    const touching = s.pinch && s.shape.pinch < 0.42 && s.shape.contact < 0.55 && r.spin < limits.spin && t >= s.quiet;
    if (!touching) { r.turnsA.reset(); r.turnsB.reset(); r.on = false; r.since = 0; return; }
    if (!r.since) r.since = t;
    const turns = Math.max(r.turnsA.add(n.thumb[0], t), r.turnsB.add(n.thumb[1], t));
    r.slow = r.speed < limits.slideSpeed * 0.55 ? r.slow + dt : 0;
    if (!r.on && turns >= 2 && r.speed > limits.slideSpeed && t - r.since > 150) r.on = true;
    else if (r.on && r.slow > 220) r.on = false;
  }

  function measures(s) {
    const n = s.now, start = s.start;
    let peek = 0, lift = 0, fan = 0;
    if (start && s.holding) {
      const rise = (start.point[1] - n.point[1]) / n.size, up = (start.wrist[1] - n.wrist[1]) / n.size;
      const moved = Math.hypot(n.wrist[0] - start.wrist[0], n.wrist[1] - start.wrist[1]) / n.size;
      lift = clamp((up - 0.45) / 1);
      // a peek: the fingers come up while the hand stays where it was
      if (s.pinch && moved < 0.4 && Math.abs(n.depth / start.depth - 1) < 0.1) peek = clamp((rise - 0.1) / 0.45);
      if (s.pinch && !s.rub.on && s.shape.contact < 0.55) fan = clamp((Math.abs(n.thumb[1] - start.thumb[1]) - 0.1) / 0.3);
    }
    s.fan = fan;
    return { peek, lift, fan };
  }

  // ------------------------------------------------------------------ two hands

  function rubTwo(t, dt, live) {
    const r = two, L = limits;
    const [a, b] = live;
    const stop = () => { r.on = false; r.since = 0; r.speed = 0; r.turnsX.reset(); r.turnsY.reset(); };
    if (live.length < 2 || !a.holding || !b.holding || t < a.quiet || t < b.quiet) {
      // hands touching often hide each other for a moment
      if (t - r.lastSeen > 200) stop();
      return;
    }
    const size = (a.now.size + b.now.size) / 2;
    const dx = (b.now.point[0] - a.now.point[0]) / size, dy = (b.now.point[1] - a.now.point[1]) / size;
    const d = Math.hypot(dx, dy);
    r.gap = d;
    if (d > (r.on ? L.rubFar : L.rubNear) || Math.abs(a.now.depth - b.now.depth) > 0.16) { stop(); return; }
    r.lastSeen = t;
    if (!r.since) r.since = t;
    const va = velocity(a, 'point', 100), vb = velocity(b, 'point', 100);
    let vx = vb[0] - va[0], vy = vb[1] - va[1];
    if (d > 0.75) {
      const toward = (vx * dx + vy * dy) / (d * d);          // coming together is not rubbing
      vx -= toward * dx; vy -= toward * dy;
    }
    const speed = Math.hypot(vx, vy);
    r.speed += (speed - r.speed) * Math.min(1, dt / 80);
    const turns = Math.max(r.turnsX.add(dx, t), r.turnsY.add(dy, t));
    r.slow = r.speed < L.rubStop ? r.slow + dt : 0;
    r.friction = clamp((1.35 - d) / 0.9);
    // rubbing goes back and forth: one card passing another once is not it
    if (!r.on && r.speed > L.rubSpeed && turns >= 2 && t - r.since > 130) r.on = true;
    else if (r.on && r.slow > 220) r.on = false;
  }

  // ------------------------------------------------------------------ a frame

  function match(hands, t, aspect) {
    const taken = new Set(), pairs = [];
    const list = hands.filter(h => (h.score ?? 1) >= limits.score).slice(0, 2)
      .map(h => { const p = flat(h.landmarks); return { hand: h, x: p[0] * aspect, y: p[1], size: palmSize(p, true) || 0.1 }; });
    const tries = [];
    list.forEach((c, i) => slots.forEach(s => tries.push({ i, s, d: Math.hypot(c.x - s.now.raw[0], c.y - s.now.raw[1]) / s.now.size })));
    tries.sort((a, b) => a.d - b.d);
    const used = new Set();
    for (const tr of tries) {
      if (used.has(tr.i) || taken.has(tr.s) || tr.d > 3.5) continue;
      used.add(tr.i); taken.add(tr.s);
      pairs.push({ slot: tr.s, hand: list[tr.i].hand, far: tr.d });
    }
    list.forEach((c, i) => {
      if (used.has(i)) return;
      const slot = freshSlot(c.hand.side, t);
      slot.quiet = t + 180;
      if (slots.length >= 2) {
        const stale = slots.find(s => !taken.has(s));
        if (stale) { event('lost', stale, t); slots.splice(slots.indexOf(stale), 1); }
      }
      slots.push(slot);
      taken.add(slot);
      pairs.push({ slot, hand: c.hand, far: 0 });
    });
    return pairs;
  }

  return {
    update(frame) {
      const t = frame.t, aspect = frame.aspect || 0.75;
      outEvents = [];
      const pairs = match(frame.hands || [], t, aspect);
      for (const { slot: s, hand, far } of pairs) {
        const fresh = !s.history.length, dt = fresh ? 0 : t - s.t;
        if (!fresh && dt <= 0) continue;
        if (!fresh && far > limits.jump && dt < 150) {
          // a jump no hand can make: forget how it got here, and give it a moment before anything counts
          s.history = []; s.img.reset(); s.world.reset(); s.depth.reset();
          s.strike = null; s.flickUntil = 0; s.quiet = t + 220;
        }
        s.t = t;
        s.vote = clamp(s.vote + (hand.side === 'right' ? 1 : -1), -5, 5);
        if (s.vote !== 0) s.side = s.vote > 0 ? 'right' : 'left';
        measure(s, hand, t, aspect);
        states(s, t, fresh ? 0 : dt);
        if (s.history.length > 2) {
          knock(s, t);
          push(s, t);
          flick(s, t);
          rubOne(s, t, dt);
        }
      }
      // two hands cannot both be the same one
      if (slots.length === 2 && slots[0].side === slots[1].side) {
        const weak = Math.abs(slots[0].vote) < Math.abs(slots[1].vote) ? slots[0] : slots[1];
        weak.side = weak.side === 'right' ? 'left' : 'right';
      }
      for (const s of [...slots]) {
        if (t - s.t > limits.lost) { event('lost', s, t); slots.splice(slots.indexOf(s), 1); }
      }
      const live = slots.filter(s => t - s.t < 150 && s.now);
      const step = clamp(t - (this.last ?? t), 0, 100);
      this.last = t;
      rubTwo(t, step, live);

      const out = { t, hands: { left: null, right: null }, cards: 0, rub: null, fan: 0, peek: 0, lift: 0, events: outEvents };
      let one = null;
      for (const s of slots) {
        if (!s.now) continue;
        const m = measures(s), v = velocity(s, 'point', 120);
        out.hands[s.side] = {
          side: s.side, score: s.score, pinch: s.pinch, grab: s.grab,
          holding: !s.holding ? 'none' : s.two ? 'two' : 'one',
          pinchAmount: clamp((0.75 - s.shape.pinch) / 0.5), curl: s.shape.curl,
          point: [s.now.point[0] / aspect, s.now.point[1]], wrist: [s.now.wrist[0] / aspect, s.now.wrist[1]],
          size: s.now.size, depth: s.now.depth, speed: Math.hypot(v[0], v[1]), ...m
        };
        if (s.pinch) out.cards += s.two ? 2 : 1;
        out.peek = Math.max(out.peek, m.peek);
        out.lift = Math.max(out.lift, m.lift);
        out.fan = Math.max(out.fan, m.fan);
        if (s.rub.on && (!one || s.rub.speed > one.rub.speed)) one = s;
      }
      out.cards = Math.min(2, out.cards);
      const rubbing = two.on || !!one;
      out.rub = two.on
        ? { active: true, hands: 2, speed: clamp(two.speed / 4), friction: two.friction }
        : one ? { active: true, hands: 1, speed: clamp(one.rub.speed / 3), friction: clamp((0.75 - one.shape.contact) / 0.5) }
          : { active: false, hands: 0, speed: 0, friction: 0 };
      if (rubbing !== oneRub) {
        oneRub = rubbing;
        outEvents.push({ type: rubbing ? 'rubStart' : 'rubStop', t, hands: out.rub.hands });
      }
      return out;
    },
    reset() { slots = []; two = newTwo(); oneRub = false; this.last = undefined; }
  };
}

// ====================================================================== the sound of card on card

/** A dry hiss that follows the rubbing. Call unlock() from a key press or pinch, set() every frame. */
export function createRubSound({ muted = () => false } = {}) {
  let ctx = null, gain = null, band = null, source = null;
  return {
    unlock() {
      try {
        if (!ctx) {
          ctx = new (globalThis.AudioContext || globalThis.webkitAudioContext)();
          const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate), data = buffer.getChannelData(0);
          let grain = 1, hold = 0;
          for (let i = 0; i < data.length; i++) {
            if (hold-- <= 0) { hold = Math.round(ctx.sampleRate * (0.002 + Math.random() * 0.012)); grain = 0.25 + Math.random() ** 2; }
            data[i] = (Math.random() * 2 - 1) * grain * 0.6;
          }
          source = ctx.createBufferSource();
          source.buffer = buffer;
          source.loop = true;
          band = ctx.createBiquadFilter();
          band.type = 'bandpass'; band.frequency.value = 3200; band.Q.value = 0.8;
          gain = ctx.createGain();
          gain.gain.value = 0;
          source.connect(band).connect(gain).connect(ctx.destination);
          source.start();
        }
        if (ctx.state !== 'running') ctx.resume().catch(() => {});
      } catch (e) { /* sound is optional */ }
    },
    /** speed and friction 0..1, as in state.rub */
    set(speed, friction) {
      if (!gain) return;
      const want = muted() || globalThis.document?.hidden ? 0 : clamp(speed * 1.6) * (0.35 + 0.65 * friction) * 0.32;
      gain.gain.setTargetAtTime(want, ctx.currentTime, 0.035);
      band.frequency.setTargetAtTime(2200 + 3400 * speed, ctx.currentTime, 0.06);
      source.playbackRate.setTargetAtTime(0.75 + 0.6 * speed, ctx.currentTime, 0.06);
    },
    close() { ctx?.close().catch(() => {}); ctx = gain = source = null; }
  };
}

// ====================================================================== made-up hands, for tests and the lab

const ease = k => { k = clamp(k); return k * k * (3 - 2 * k); };
// a value that goes through [time, value] stations, smoothly
function track(t, ...stations) {
  if (t <= stations[0][0]) return stations[0][1];
  for (let i = 1; i < stations.length; i++) {
    const [b, vb] = stations[i], [a, va] = stations[i - 1];
    if (t <= b) {
      const k = ease((t - a) / (b - a || 1));
      return Array.isArray(va) ? va.map((v, j) => lerp(v, vb[j], k)) : lerp(va, vb, k);
    }
  }
  return stations[stations.length - 1][1];
}
const mixShape = (a, b, k) => ({
  curl: a.curl.map((v, i) => lerp(v, b.curl[i], k)), spread: lerp(a.spread, b.spread, k),
  pinch: lerp(a.pinch || 0, b.pinch || 0, k), clamp: lerp(a.clamp || 0, b.clamp || 0, k)
});
const R = { curl: [0.1, 0.15, 0.18, 0.2, 0.24], spread: 0.5 };

// a camera on the glasses, looking down and forward at your own hands
const TILT = 0.6, SIZE = 1.6, ASPECT = 0.75, FOV = 65;
const HOME = { right: [0.085, 0.13, 0.42], left: [-0.085, 0.13, 0.42] };

/** One synthetic hand: {side, at: [x,y,z] wrist in camera metres, turn: [yaw,pitch,roll], ...makeHand shape} */
export function cameraHand({ side = 'right', at = HOME[side], turn = [0, 0, 0], ...shapeOf }, noise = 0, rand = Math.random) {
  const local = makeHand({ ...shapeOf, side, rotation: turn, scale: SIZE });
  const c = Math.cos(TILT), s = Math.sin(TILT), f = 0.5 / Math.tan(FOV * Math.PI / 360);
  const cam = new Float32Array(63), image = new Float32Array(63), world = new Float32Array(63);
  for (let i = 0; i < 63; i += 3) {
    const x = local[i], y = local[i + 1], z = local[i + 2];
    cam[i] = -x + at[0]; cam[i + 1] = -y * c - z * s + at[1]; cam[i + 2] = -y * s + z * c + at[2];
  }
  const middle = [0, 0, 0];
  for (let i = 0; i < 63; i++) middle[i % 3] += cam[i] / 21;
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand() * 0.999999)) * Math.cos(2 * Math.PI * rand());
  for (let i = 0; i < 63; i += 3) {
    image[i] = 0.5 + f * cam[i] / cam[i + 2] / ASPECT;
    image[i + 1] = 0.5 + f * cam[i + 1] / cam[i + 2];
    image[i + 2] = (cam[i + 2] - cam[2]) * f / cam[2] / ASPECT;
    for (let k = 0; k < 3; k++) world[i + k] = cam[i + k] - middle[k];
    if (noise) {
      image[i] += gauss() * noise * 0.0025; image[i + 1] += gauss() * noise * 0.002; image[i + 2] += gauss() * noise * 0.004;
      for (let k = 0; k < 3; k++) world[i + k] += gauss() * noise * 0.0022;
    }
  }
  return { side, score: 0.96, landmarks: image, world };
}

const right = o => ({ side: 'right', ...o });
const left = o => ({ side: 'left', ...o });
const held = (who, o = {}) => who({ ...POSES.pinch, ...o });
const move = (side, dx, dy, dz) => [HOME[side][0] + dx, HOME[side][1] + dy, HOME[side][2] + dz];
const oscillate = (t, from, to, hz) => t > from && t < to ? Math.sin((t - from) * Math.PI * 2 * hz) * ease((t - from) * 6) * ease((to - t) * 6) : 0;

// name: [seconds, t => hands]
export const SEQUENCES = {
  still: [2, () => [left(R), right(R)]],
  pinch: [2.2, t => [right(mixShape(R, POSES.pinch, track(t, [0.4, 0], [0.65, 1], [1.5, 1], [1.85, 0])))]],
  grab: [2, t => [right(mixShape(R, POSES.knock, track(t, [0.4, 0], [0.65, 1], [1.4, 1], [1.7, 0])))]],
  holdOne: [1.4, t => [right(mixShape(R, POSES.pinch, track(t, [0.2, 0], [0.45, 1])))]],
  holdTwo: [1.4, t => [right(mixShape(R, POSES.hold2, track(t, [0.2, 0], [0.45, 1])))]],
  bothHold: [1.6, t => { const k = track(t, [0.2, 0], [0.45, 1]); return [left(mixShape(R, POSES.pinch, k)), right(mixShape(R, POSES.pinch, k))]; }],
  fan: [2.2, t => [right({ ...mixShape(R, POSES.hold2, track(t, [0.2, 0], [0.45, 1])), slide: [0, track(t, [0.9, 0], [1.7, 0.018])] })]],
  peek: [2, t => [right({ ...mixShape(R, POSES.pinch, track(t, [0.2, 0], [0.45, 1])), turn: [0, track(t, [0.8, 0], [1.4, -0.42]), 0] })]],
  lift: [2, t => [right({ ...mixShape(R, POSES.pinch, track(t, [0.2, 0], [0.45, 1])), at: track(t, [0.8, HOME.right], [1.4, move('right', 0, -0.13, 0)]) })]],
  rubTwo: [3, t => {
    const k = track(t, [0.2, 0], [0.45, 1]), near = track(t, [0.5, 0], [1.0, 1]), s = oscillate(t, 1.1, 2.6, 2.6);
    const l = mixShape(R, POSES.pinch, k), r = mixShape(R, POSES.pinch, k);
    return [left({ ...l, at: move('left', near * 0.022, 0, 0) }),
      right({ ...r, at: move('right', -near * 0.026 + s * 0.022, s * 0.012, 0) })];
  }],
  rubOne: [2.6, t => [right({ ...mixShape(R, POSES.pinch, track(t, [0.2, 0], [0.45, 1])), slide: [oscillate(t, 0.9, 2.2, 3) * 0.011, oscillate(t, 0.9, 2.2, 3) * 0.004] })]],
  knock: [2.2, t => {
    const y = track(t, [0.6, -0.05], [0.72, 0.02], [0.8, 0.02], [1.02, -0.05], [1.16, -0.05], [1.28, 0.02], [1.36, 0.02], [1.6, -0.05]);
    return [right({ ...POSES.knock, at: move('right', 0, y, 0) })];
  }],
  push: [2.2, t => [right(held(right, {
    pinch: track(t, [0.2, 0], [0.4, 1], [1.7, 1], [1.95, 0]),
    at: track(t, [0.8, move('right', 0, 0, -0.04)], [1.25, move('right', 0, -0.012, 0.09)])
  }))]],
  flick: [1.8, t => [right({
    ...mixShape(mixShape(R, POSES.pinch, track(t, [0.2, 0], [0.4, 1])), POSES.open, track(t, [1.02, 0], [1.12, 1])),
    at: track(t, [1.0, HOME.right], [1.14, move('right', -0.02, -0.07, 0.06)]),
    turn: [0, track(t, [1.0, 0], [1.14, -0.35]), 0]
  })]],

  // ---- these must not set anything off
  moveWhilePinch: [2.4, t => [right({ ...mixShape(R, POSES.pinch, track(t, [0.2, 0], [0.4, 1])), at: move('right', oscillate(t, 0.6, 2.2, 1.8) * 0.06 - 0.02, oscillate(t, 0.6, 2.2, 0.9) * 0.015, 0) })]],
  handsPass: [2, t => [left(held(left)), right(held(right, { at: track(t, [0.6, move('right', 0.04, 0, 0)], [1.15, move('right', -0.19, -0.005, 0)]) }))]],
  handsApproach: [2.2, t => [left(held(left, { at: track(t, [0.5, HOME.left], [1.1, move('left', 0.06, 0, 0)]) })),
    right(held(right, { at: track(t, [0.5, HOME.right], [1.1, move('right', -0.066, 0, 0)]) }))]],
  waveNear: [2.4, t => [left({ ...POSES.open, at: move('left', 0.05 + oscillate(t, 0.3, 2.2, 2) * 0.03, 0, 0) }),
    right({ ...POSES.open, at: move('right', -0.05 - oscillate(t, 0.3, 2.2, 2) * 0.03, 0, 0) })]],
  pinchUnpinch: [2.6, t => [right(mixShape(R, POSES.pinch, track(t, [0.3, 0], [0.45, 1], [0.7, 1], [0.85, 0], [1.1, 0], [1.25, 1], [1.5, 1], [1.65, 0], [1.9, 0], [2.05, 1], [2.3, 1], [2.45, 0])))]],
  oneTap: [2, t => [right({ ...POSES.knock, at: move('right', 0, track(t, [0.6, -0.05], [0.72, 0.02], [1.0, 0.02], [1.6, -0.02]), 0) })]],
  slowLower: [2.4, t => [right({ ...R, at: move('right', 0, track(t, [0.4, -0.08], [1.8, 0.04]), 0) })]],
  turning: [2.6, t => [right({ ...mixShape(R, POSES.pinch, track(t, [0.2, 0], [0.4, 1])), turn: [oscillate(t, 0.7, 2.3, 1.4) * 0.6, 0, oscillate(t, 0.7, 2.3, 1.4) * 0.4] })]],
  lostMidPinch: [2, t => t > 1 ? [] : [right(mixShape(R, POSES.pinch, track(t, [0.3, 0], [0.5, 1])))]],
  lostWhileMoving: [1.8, t => t > 0.95 ? [] : [right(held(right, { at: track(t, [0.6, HOME.right], [1.0, move('right', 0, -0.08, 0.1)]) }))]],
  labelFlip: [2, t => [{ ...mixShape(R, POSES.pinch, track(t, [0.3, 0], [0.5, 1])), side: 'right', flip: Math.floor(t * 30) % 11 === 5 }]],
  glitch: [2, t => [right(held(right, { at: Math.abs(t - 1.2) < 0.017 ? move('right', -0.17, -0.12, 0.05) : HOME.right }))]]
};

function seeded(seed) {
  let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => (s = s * 16807 % 2147483647) / 2147483647;
}

/** Frames of a named sequence, with tracker-like noise (1 = typical) and uneven timing. */
export function synth(name, { fps = 30, noise = 1, seed = 1 } = {}) {
  const [seconds, hands] = SEQUENCES[name], rand = seeded(seed * 7919 + 13), frames = [];
  let t = 0;
  while (t <= seconds) {
    const list = hands(t).map(h => {
      const made = cameraHand(h, noise, rand);
      if (h.flip) made.side = h.side === 'right' ? 'left' : 'right';
      return made;
    });
    frames.push({ t: 1000 + t * 1000, aspect: ASPECT, hands: list });
    t += (1 / fps) * (0.8 + 0.4 * rand());
  }
  return frames;
}
