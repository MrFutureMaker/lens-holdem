// Your real hand, as a camera sees it, in the words the game already has for the wristband: your hand moves, a pinch
// takes hold, opening lets go (at the speed it was going, for throws), two knocks, a wave. Pure logic: runs in node.
// See research/hand-camera-integration.md.
//
//   const eye = createGestures({ view: 'glasses' });   // 'glasses': camera on your head. 'front': camera facing you.
//   const drive = createPointerDriver({ send, unit, hover, knock, wave });
//   for (const action of eye.update(frame)) drive(action);
//
// frame: what js/handtrack.js gives, { t: ms, aspect, hands: [{ score, landmarks, world }] }, and if you have it
// head: {yaw, pitch} in radians as js/look.js reads them, so that turning your head does not move your hand.
// Only one hand is followed (you play with one).
//
// actions, each with t: found lost | hover {dx, dy} | pinchstart, move {x, y, twist}, pinchend {x, y, vx, vy, speed},
// cancel {why} | knock | wave | still {ms} (a pinch that has not moved since it began, and for how long), moved (it no
// longer is) | fist (held still).   x is right, y is down (toward you), counted in "reaches" (js/hands.js's unit).
// A hand that is lost never counts as letting go: you get `cancel`, which puts things back.

import { createOneEuro, flat, shape, depthOf } from './handpose.js';

export const LIMITS = {
  score: 0.5,                     // below this a hand is not believed
  edge: 0.01,                     // ...nor with its palm this near the picture's edge
  reach: 2,                       // palm lengths of movement in one reach: about 18 cm, however far the camera is
  pinchOn: 0.36, pinchOff: 0.52,  // thumb tip to index tip, in palms: closed below the one, open above the other
  confirmOn: 60, confirmOff: 30,  // ms a new state must last (at 30 pictures a second: three pictures and two)
  // an opened hand seen from a poor angle can read just short of "open": so fingers that stay well apart from how
  // they were while holding let go too, after a little longer
  loose: 0.42, wide: 0.17, looseFor: 200,
  arm: 150,                       // ms open before a pinch can count: a hand that arrives closed takes hold of nothing
  blind: 250, lost: 400,          // ms unseen: after the first, letting go no longer counts; after the second, gone
  jump: 1.6, jumpSpeed: 22,       // palms in one step (or palms a second) that no hand makes: a glitch
  still: 0.05,                    // reaches a pinch must move before anything moves
  push: 0.6, slack: 0.12,         // how much of moving toward or from the camera counts, and palms of its wobble
  smooth: { minCutoff: 1.2, beta: 10 },       // steady when still, quick when moving (js/handpose.js, createOneEuro)
  depth: { minCutoff: 0.8, beta: 0.3 },
  // the model's idea of your hand's size jumps as fingers close and open, which looks like a jump in distance: so
  // distance is ignored while a pinch forms, and not counted in the last moment before letting go
  form: 250, parting: 80,         // ms
  window: 50, back: 80, backMost: 200,  // ms: what a speed is measured over, and how far before letting go to look
  strike: 2.0, far: 0.22, rebound: 0.12, between: [120, 1000], knuckles: 0.35,          // knock
  swing: 0.45, turns: 3, within: 1300, again: 1500,                                     // wave
  // the dial: your hand turned like a knob that faces you, read from the flat picture (the model's idea of depth
  // flips a hand inside out when the forearm twists past half way, which would run the dial backwards)
  twistDead: 15, twistClick: 20,  // degrees before the dial moves, and for each click of it after that
  twistStill: 0.4,                // reaches a second: a wrist moving faster than this is not turning a dial
  spin: 25,                       // degrees a second: a hand turning this fast is followed at the wrist
  shapeOff: 0.12,                 // a reading whose width against length is this far from your hand's is not believed
  headFast: 0.7,                  // radians a second: while your head turns this fast your hand does not count
  turnedOver: 40, turning: 25,    // degrees the palm turned just now: too many to start a pinch; and to let go quickly
  sureOff: 150,                   // ms open that it takes to let go while the hand is turning, or has not moved
  settle: 300,                    // ms after letting go in which nothing else starts
  unmoved: 0.12,                  // reaches (about 2 cm) a pinch may stray and still be "still"
  unclench: 0.4,                  // fingers this straight (curl, 0 to 1) and a closed hand that held something has let go
  fistFor: 1500, fistStill: 0.3,  // ms a fist is held, and the reaches it may stray, to mean "back"
  settling: 0.15                  // reaches the reading may shift just after a pinch (`form` ms) without it being a move
};

// ---------------------------------------------------------------- small sums

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const at = (p, i) => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
const gap = (p, a, b, k) => Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], (p[a * 3 + 2] - p[b * 3 + 2]) * k);
const palm = (p, k) => Math.max(gap(p, 0, 9, k), gap(p, 0, 5, k), gap(p, 0, 17, k), 1.1 * gap(p, 5, 17, k));
const PALM = [0, 5, 9, 13, 17];       // the middle of these does not move when the fingers open or close

// counts turn-backs of a number going to and fro, ignoring wobbles smaller than `swing`
function turnCounter(swing, within) {
  let dir = 0, far = 0, low = Infinity, high = -Infinity, turns = [];
  return {
    reset() { dir = 0; low = Infinity; high = -Infinity; turns = []; },
    add(v, t) {
      if (!dir) {                                   // which way it is going first, wherever in the swing it began
        low = Math.min(low, v); high = Math.max(high, v);
        if (high - low >= swing) { dir = v - low >= high - v ? 1 : -1; far = v; }
      } else if ((v - far) * dir > 0) far = v;
      else if ((far - v) * dir >= swing) { dir = -dir; far = v; turns.push(t); }
      turns = turns.filter(x => x > t - within);
      return turns.length;
    }
  };
}

// the newest entry of [t, ...] that is at least `ago` ms older than the last one (or the oldest there is)
function past(list, ago, from = list.length - 1) {
  let i = from - 1;
  while (i > 0 && list[from][0] - list[i][0] < ago) i--;
  return list[Math.max(0, i)];
}

// ---------------------------------------------------------------- the recognizer

export function createGestures({ view = 'glasses', limits = LIMITS, fov = 65, grab = () => false } = {}) {
  const L = limits, focal = 0.5 / Math.tan(fov * Math.PI / 360);       // in picture heights
  // On your head the picture is as you see it, and going away from the camera is going away from you.
  // Facing you it is the other way round on both counts.
  const mirror = view === 'front' ? -1 : 1, outward = view === 'front' ? 1 : -1;
  let hand = null, last = -Infinity, out = [], headLog = [], turnedAt = -1e9, wavedAt = -1e9;

  const say = (type, t, more) => out.push({ type, t, ...more });

  // ------------------------------------------------------------ which hand, and its numbers

  function pick(hands, aspect, t) {
    let best = null;
    for (const h of hands || []) {
      if (!h?.landmarks || (h.score ?? 1) < L.score) continue;
      const img = flat(h.landmarks);
      for (let i = 0; i < 63; i += 3) { img[i] *= aspect; img[i + 2] *= aspect; }
      const raw = [0, 0];
      for (const i of PALM) { raw[0] += img[i * 3] / 5; raw[1] += img[i * 3 + 1] / 5; }
      const x = raw[0] / aspect, y = raw[1], size = palm(img, 0);
      if (!(x > L.edge && x < 1 - L.edge && y > L.edge && y < 1 - L.edge) || !(size > 0.01)) continue;
      // the same hand as before, if we have one; else the biggest
      const rank = hand ? Math.hypot(raw[0] - hand.raw[0], raw[1] - hand.raw[1]) / hand.size : -size;
      if (hand && rank > Math.max(3, 1 + L.jumpSpeed * (t - hand.seen) / 1000)) continue;      // the other hand
      if (!best || rank < best.rank) best = { img, raw, wrist: [img[0], img[1]], size, rank, world: h.world ? flat(h.world) : null };
    }
    return best;
  }

  // picture heights per palm, and how far away it is in palms. From the hand's shape in metres, so that turning it
  // does not look like moving it.
  function scaleOf(c, aspect) {
    if (c.world) {
      const metres = palm(c.world, 1), depth = depthOf(c.img, c.world, aspect, focal);
      if (metres > 0.02 && depth > 0.05 && depth < 3) return [focal * metres / depth, depth / metres];
    }
    return [c.size, focal / c.size];
  }

  function fresh(c, t) {
    return {
      born: t, seen: t, raw: c.raw, size: c.size, suspect: null,
      smooth: createOneEuro(2, L.smooth), wrist: createOneEuro(2, L.smooth), scale: createOneEuro(1, { minCutoff: 0.8, beta: 1 }),
      deep: createOneEuro(1, L.depth),
      at: null, base: null, off: null, ref: 0, flats: null, build: 0, spin: 0, P: [0, 0], I: [0, 0], Q: [0, 0], trail: [], path: [],
      openSince: null, armed: false, closing: null, opening: null, pinched: false, ratio: 1,
      held: 0, soft: 0, openAt: null, origin: null, sent: null, turn: 0, dial: createOneEuro(1, { minCutoff: 2, beta: 0.02 }),
      pend: [0, 0], quiet: 0, strike: null, rap: null, waves: turnCounter(L.swing, L.within), poses: [],
      calm: false, fist: null, fisted: false, knocked: -1e9
    };
  }

  // ------------------------------------------------------------ letting go, one way or another

  function cancel(t, why) {
    if (!hand?.pinched) return;
    hand.pinched = false;
    hand.armed = false;
    hand.openSince = hand.closing = hand.opening = null;
    hand.quiet = t + L.settle;
    say('cancel', t, { why });
  }
  function gone(t, why) {
    if (!hand) return;
    cancel(t, why);
    say('lost', t);
    hand = null;
  }
  const unseen = t => { if (hand && t - hand.seen > L.lost) gone(t, 'lost'); };

  // path: [t, x, y, x and y by the picture alone]. The fastest stretch just before the fingers began to open, in
  // reaches a second. By the picture alone: the distance is too unsteady to take a speed from.
  function speedAt(path, end) {
    // with few pictures a second (or some with no hand in them) the fast part of a flick is further back in time
    const every = path.length > 1 ? (path[path.length - 1][0] - path[0][0]) / (path.length - 1) : 0;
    const back = Math.min(L.backMost, Math.max(L.back, every * 2.5));
    let best = [0, 0, 0];
    for (let i = path.length - 1; i > 0; i--) {
      if (path[i][0] > end) continue;
      if (path[i][0] < end - back) break;
      const a = past(path, L.window, i), span = Math.max(L.window, path[i][0] - a[0]) / 1000;
      const x = (path[i][3] - a[3]) / span, y = (path[i][4] - a[4]) / span, speed = Math.hypot(x, y);
      if (speed > best[2]) best = [x, y, speed];
    }
    return best;
  }

  // how far a pinch has carried, in reaches: nothing until it is past a little dead zone, and no jump after it
  function carried(h, x, y) {
    const dx = x - h.origin[0], dy = y - h.origin[1], r = Math.hypot(dx, dy);
    const k = r > L.still ? (r - L.still) / r : 0;
    return [dx * k, dy * k];
  }

  // ------------------------------------------------------------ the hand as a dial

  // the hand's long way (wrist to middle knuckle) and across it (knuckle row), as they lie in the picture
  const flatsOf = p => [[p[27] - p[0], p[28] - p[1]], [p[51] - p[15], p[52] - p[16]]];
  const buildOf = ([[a, b], [c, d]]) => Math.hypot(c, d) / (Math.hypot(a, b) || 1);       // width against length
  // degrees turned in the picture between two readings, clockwise as you see your own hand being positive. The one
  // that shows longer counts for more: an end-on line says little.
  function turnedBy(was, now) {
    let sum = 0, weight = 0;
    for (let k = 0; k < 2; k++) {
      const [a, b] = was[k], [c, d] = now[k], w = Math.min(a * a + b * b, c * c + d * d);
      sum += Math.atan2(a * d - b * c, a * c + b * d) * w;
      weight += w;
    }
    return weight > 0 ? mirror * sum / weight * 180 / Math.PI : 0;
  }

  function twist(h, t, step, turning) {
    const a = past(h.path, 120), b = h.path[h.path.length - 1];
    const speed = b[0] > a[0] ? Math.hypot(b[3] - a[3], b[4] - a[4]) / (b[0] - a[0]) * 1000 : 0;
    if (!turning && speed < L.twistStill && Math.abs(step) < 45) h.turn += step;
    const deg = h.dial.filter([h.turn], t)[0];
    return Math.sign(deg) * Math.max(0, Math.abs(deg) - L.twistDead) * 15 / L.twistClick;   // 15 = one click
  }

  // the hand's long way and across it, in the model's three dimensions
  function axesOf(p) {
    const long = unit(sub(at(p, 9), at(p, 0))), row = sub(at(p, 17), at(p, 5));
    return [long, unit(sub(row, mul(long, dot(row, long))))];
  }
  // Seen side-on, the model can think open fingers are pinched. So it matters how far the palm has just turned:
  // degrees between how it lies now and how it lay `ago` ms ago.
  function turnedLately(h, ago) {
    const now = h.poses[h.poses.length - 1], then = past(h.poses, ago);
    const angle = i => Math.acos(clamp(dot(now[i], then[i]), -1, 1)) * 180 / Math.PI;
    return Math.max(angle(1), angle(2));
  }

  // ------------------------------------------------------------ two knocks, and a wave

  function knock(h, t, curl) {
    const now = h.trail[h.trail.length - 1], then = past(h.trail, 70);
    const v = now[0] > then[0] ? (now[2] - then[2]) / (now[0] - then[0]) * 1000 : 0;      // palms a second, down
    if (h.rap) {
      h.rap.min = Math.min(h.rap.min, now[2]);
      if (t - h.rap.t > L.between[1]) h.rap = null;
    }
    const k = h.strike;
    if (!k) {
      if (v > L.strike && curl >= L.knuckles) {
        const from = past(h.trail, 90);
        h.strike = { t: from[0], x: from[1], y: from[2], low: now[2], peak: v };
      }
      return;
    }
    k.low = Math.max(k.low, now[2]);
    k.peak = Math.max(k.peak, v);
    if (t - k.t > 500) { h.strike = null; return; }
    if (v > k.peak * 0.35) return;                                    // still on the way down
    h.strike = null;
    const down = k.low - k.y, side = Math.abs(now[1] - k.x);
    if (down < L.far || side > down * 0.8) return;
    const r = h.rap;
    if (r && t - r.t >= L.between[0] && r.low - r.min >= L.rebound && Math.abs(now[1] - r.x) < 1.2) {
      say('knock', t);
      h.knocked = t;
      h.rap = null;
    } else h.rap = { t, x: now[1], low: k.low, min: k.low };
  }

  function wave(h, t, curl) {
    if (curl >= L.knuckles) return h.waves.reset();
    if (h.waves.add(h.Q[0], t) >= L.turns && t - wavedAt > L.again) {
      wavedAt = t;
      h.waves.reset();
      say('wave', t);
    }
  }

  // ------------------------------------------------------------ one picture of the hand

  function step(c, t, aspect, head, turning) {
    const h = hand, since = t - h.seen, blind = since > L.blind;
    if (blind) {
      h.smooth.reset(); h.wrist.reset(); h.scale.reset(); h.deep.reset();
      h.at = h.flats = null; h.path = []; h.trail = []; h.poses = []; h.strike = null; h.spin = 0; h.fist = null;
    }
    const [size, distance] = scaleOf(c, aspect);
    const a = h.smooth.filter(c.raw, t), w = h.wrist.filter(c.wrist, t);
    const per = h.scale.filter([size], t)[0], far = h.deep.filter([distance], t)[0];
    // while you hold something, a hand that suddenly has another shape has been misread: compare the next with the
    // last one that was believed
    const flats = flatsOf(c.img), sound = !h.pinched || Math.abs(buildOf(flats) / h.build - 1) < L.shapeOff;
    const step = sound && h.flats ? turnedBy(h.flats, flats) : 0;
    if (sound) h.flats = flats;
    if (since > 0 && h.at) h.spin += (step / since * 1000 - h.spin) * Math.min(1, since / 100);
    // where the picture has moved to because your head turned (only matters when the camera is on it)
    const off = view === 'glasses' && head ? [focal * head.yaw, focal * head.pitch] : [0, 0];
    let dx = 0, dy = 0;
    if (h.at) {
      // turning your hand swings the knuckles around the wrist: then only the wrist says whether the hand moved
      const [to, from] = h.pinched && Math.abs(h.spin) > L.spin ? [w, h.base] : [a, h.at];
      const mx = (to[0] - from[0] - (off[0] - h.off[0])) / per, my = (to[1] - from[1] - (off[1] - h.off[1])) / per;
      const forming = h.pinched && t - h.pinchedAt < L.form;
      const ref = forming ? far : clamp(h.ref, far - L.slack, far + L.slack), dz = forming ? 0 : ref - h.ref;
      h.ref = ref;
      if (!turning) {
        h.Q[0] += mx; h.Q[1] += my;                               // palms, as the picture has it
        // A hand coming toward a camera that faces you also slides outward in its picture: take that off. (On your
        // head the same slide reads as "away", which is what it is.)
        const slide = view === 'front' ? dz / focal : 0;
        dx = mirror * (mx + (a[0] - aspect / 2) * slide) / L.reach;          // reaches, as you have it
        dy = (my + (a[1] - 0.5) * slide + outward * L.push * dz) / L.reach;
        h.P[0] += dx; h.P[1] += dy;
        h.I[0] += dx; h.I[1] += my / L.reach;
      }
    } else h.ref = far;
    h.at = [a[0], a[1]];
    h.base = [w[0], w[1]];
    h.off = off;
    h.seen = t;
    h.raw = c.raw;
    h.size = c.size;
    h.trail.push([t, h.Q[0], h.Q[1]]);
    while (h.trail.length > 2 && h.trail[0][0] < t - 600) h.trail.shift();

    const s = shape(c.world || c.img);
    const fist = s.curl[1] > 0.7 && s.curl[2] > 0.75 && s.curl[3] > 0.75 && s.curl[4] > 0.75;
    const curl = (s.curl[1] + s.curl[2] + s.curl[3] + s.curl[4]) / 4;
    h.ratio = s.pinch;
    h.poses.push([t, ...axesOf(c.world || c.img)]);
    while (h.poses.length > 2 && h.poses[1][0] < t - 500) h.poses.shift();

    // a fist held still (not the loose fist left over from knocking); once, until the hand opens
    // seen from behind, a real fist often reads with a finger or two half open: the four together say more. Once
    // closed, a shaky reading does not start the count again.
    const clenched = curl > (h.fist ? 0.55 : 0.65) && s.curl.slice(1).filter(c => c > 0.5).length >= 3;
    // where there is something to take, a closed hand takes hold of it like a pinch: it is never "back" there
    const grabs = !!grab();
    if (clenched && !h.pinched && !turning && !grabs && t - h.knocked > 3000) {
      if (!h.fist || Math.hypot(h.P[0] - h.fist[1], h.P[1] - h.fist[2]) > L.fistStill) h.fist = [t, ...h.P];
      else if (!h.fisted && t - h.fist[0] >= L.fistFor) { h.fisted = true; say('fist', t); }
    } else {
      h.fist = null;
      if (s.pinch > L.pinchOff && !fist) h.fisted = false;
    }

    if (!h.pinched) {
      if (s.pinch > L.pinchOff && !fist && !(grabs && clenched)) {
        h.openSince ??= t;
        if (t - h.openSince >= L.arm) h.armed = true;
        h.closing = null;
      } else {
        h.openSince = null;
        if (h.armed && (grabs ? clenched || s.pinch < L.pinchOn : !fist && s.pinch < L.pinchOn) && t >= h.quiet) {
          h.closing ??= t;
          if (t - h.closing >= L.confirmOn && turnedLately(h, 400) > L.turnedOver) {
            h.armed = false;                          // the hand turned over: open it again before it counts
            h.closing = null;
          } else if (t - h.closing >= L.confirmOn) {
            h.pinched = true;
            h.pinchedAt = t;
            h.fistful = grabs && clenched;                             // held in a closed hand: opening the fingers lets go
            h.held = h.soft = s.pinch;                        // how your pinch reads, smoothed
            h.calm = true;
            h.build = buildOf(flats);
            h.closing = h.opening = h.openAt = h.strike = h.rap = null;
            h.origin = [h.P[0], h.P[1]];
            h.path = [[t, ...h.P, ...h.I]];
            h.sent = [0, 0, 0];
            h.turn = 0;
            h.dial.reset();
            h.pend = [0, 0];
            h.waves.reset();
            say('pinchstart', t);
          }
        } else h.closing = null;
      }
    } else {
      h.path.push([t, ...h.P, ...h.I]);
      while (h.path.length > 2 && h.path[1][0] < t - 400) h.path.shift();
      if (grabs && clenched && t - h.pinchedAt < 500) h.fistful = true;       // the pinch closed on into a fist
      const open = h.fistful ? curl < L.unclench : s.pinch > L.pinchOff;
      h.soft += (s.pinch - h.soft) * Math.min(1, since / 80);
      if (open || (!h.fistful && h.soft > Math.max(L.loose, h.held + L.wide))) {
        if (blind) return cancel(t, 'lost');        // what happened while it was out of sight cannot be known
        h.opening ??= t;
        h.openAt = open ? h.openAt ?? t : null;
        // (held still, a press may be coming: one poor picture or two must not end it)
        const unsure = h.calm || turnedLately(h, 200) > L.turning;
        if ((open && t - h.openAt >= (unsure ? L.sureOff : L.confirmOff)) || t - h.opening >= L.looseFor) {
          const [vx, vy, speed] = t - turnedAt < 200 ? [0, 0, 0] : speedAt(h.path, h.opening);
          // you let go where the hand was as the fingers began to open
          const end = h.path.findLast(p => p[0] <= h.opening) || h.path[0];
          const before = h.path.findLast(p => p[0] <= h.opening - L.parting) || h.path[0];
          const [x, y] = carried(h, end[1], end[4] + before[2] - before[4]);      // the picture now, the distance then
          h.pinched = false;
          h.openSince = h.opening;
          h.opening = h.openAt = null;
          h.quiet = t + L.settle;
          say('pinchend', t, { x, y, twist: h.sent[2], vx, vy, speed });
        }
        return;                                     // while the fingers open, nothing moves
      }
      h.opening = h.openAt = null;
      h.held = Math.min(h.held, h.soft);                    // the tightest your pinch has read
      // the reading settles for a moment as the fingers meet: a small shift then is not a drag
      if (h.calm && t - h.pinchedAt < L.form && Math.hypot(h.P[0] - h.origin[0], h.P[1] - h.origin[1]) < L.settling) {
        h.origin = [h.P[0], h.P[1]];
      }
      // a hand on its way into a fist passes through a pinch: if the fist closes at once, it was never one
      if (fist && !h.fistful && t - h.pinchedAt < 500 && Math.hypot(...carried(h, h.P[0], h.P[1])) < 0.2) return cancel(t, 'fist');
      const next = [...carried(h, h.P[0], h.P[1]), twist(h, t, step, turning)];
      // still, or has it moved? A still pinch held a while is how a button is pressed (js/handinput.js)
      if (h.calm && (Math.hypot(next[0], next[1]) > L.unmoved || next[2] !== 0)) { h.calm = false; say('moved', t); }
      if (h.calm && !h.fistful && s.pinch < L.pinchOn + 0.06) say('still', t, { ms: t - h.pinchedAt });
      if (next.some((v, i) => Math.abs(v - h.sent[i]) > (i < 2 ? 0.002 : 0.5))) {
        h.sent = next;
        say('move', t, { x: next[0], y: next[1], twist: next[2] });
      }
      return;
    }

    // an open (or closed) hand that holds nothing
    if (h.pinched || h.closing !== null || turning || t < h.quiet || t - h.born < 200) {
      h.pend = [0, 0];
      h.strike = null;
      return;
    }
    h.pend[0] += dx; h.pend[1] += dy;
    if (Math.hypot(h.pend[0], h.pend[1]) >= 0.02) {
      say('hover', t, { dx: h.pend[0], dy: h.pend[1] });
      h.pend = [0, 0];
    }
    knock(h, t, curl);
    wave(h, t, curl);
  }

  function headTurning(head, t) {
    if (view !== 'glasses' || !head) return false;
    headLog.push([t, head.yaw, head.pitch]);
    while (headLog.length > 2 && headLog[1][0] < t - 200) headLog.shift();
    const a = past(headLog, 60), b = headLog[headLog.length - 1], dt = (b[0] - a[0]) / 1000;
    if (dt > 0 && Math.hypot(b[1] - a[1], b[2] - a[2]) / dt > L.headFast) turnedAt = t;
    return t - turnedAt < 100;
  }

  return {
    update(frame) {
      out = [];
      const t = frame.t, aspect = frame.aspect || 0.75;
      if (!(t > last)) {
        if (!(t < last - 5000)) return out;          // late or twice: ignore it
        gone(t, 'lost');                             // the clock started again
        headLog = []; turnedAt = wavedAt = -1e9;
      }
      last = t;
      const turning = headTurning(frame.head, t);
      if (hand && t - hand.seen > L.lost) gone(t, 'lost');
      const c = pick(frame.hands, aspect, t);
      if (!c) { unseen(t); return out; }
      if (hand) {
        const far = Math.hypot(c.raw[0] - hand.raw[0], c.raw[1] - hand.raw[1]) / hand.size;
        if (far > Math.max(L.jump, L.jumpSpeed * (t - hand.seen) / 1000)) {
          // one wild picture is skipped; a second in the same new place means the hand really is elsewhere
          const s = hand.suspect;
          if (!s || Math.hypot(c.raw[0] - s[0], c.raw[1] - s[1]) / hand.size > L.jump) {
            hand.suspect = c.raw;
            unseen(t);
            return out;
          }
          cancel(t, 'glitch');
          hand = fresh(c, t);
        } else hand.suspect = null;
      }
      if (!hand) { hand = fresh(c, t); say('found', t); }
      step(c, t, aspect, frame.head, turning);
      return out;
    },
    /** The camera or the line has stopped: put down what is held. */
    drop(t = last) {
      out = [];
      gone(t, 'stopped');
      return out;
    },
    reset() { hand = null; last = -Infinity; headLog = []; turnedAt = wavedAt = -1e9; },
    get state() {
      return { seen: !!hand, pinched: !!hand?.pinched, armed: !!hand?.armed, ratio: hand?.ratio ?? null };
    }
  };
}

// ---------------------------------------------------------------- the same words as the wristband's drag

export const CAMERA_POINTER = 7001;       // js/hands.js can tell the camera's drags from the wristband's by this

/**
 * Turns actions into pointer events. send(type, {x, y, twist, handSpeed}) makes the event; unit() is how many pointer
 * units make one reach (the hand speed the game has learned); hover(dx, dy) is the empty hand moving, in the same
 * units. handSpeed {x, y}, on pointerup, is the speed of letting go in pointer units a second.
 */
export function createPointerDriver({ send, unit = () => 170, hover = () => {}, knock = () => {}, wave = () => {} }) {
  let u = 170, held = false, x = 300, y = 300, turn = 180;
  const place = a => {
    x = 300 + a.x * u;
    y = 300 + a.y * u;
    turn = (180 + Math.round(a.twist || 0) % 360 + 360) % 360;
  };
  return a => {
    if (a.type === 'pinchstart') {
      u = unit();
      held = true;
      x = y = 300; turn = 180;
      send('pointerdown', { x, y, twist: turn });
    } else if (a.type === 'move' && held) {
      place(a);
      send('pointermove', { x, y, twist: turn });
    } else if (a.type === 'pinchend' && held) {
      held = false;
      place(a);
      send('pointerup', { x, y, twist: turn, handSpeed: { x: a.vx * u, y: a.vy * u } });
    } else if (a.type === 'cancel' && held) {
      held = false;
      send('pointercancel', { x, y, twist: turn });
    } else if (a.type === 'hover') hover(a.dx * unit(), a.dy * unit());
    else if (a.type === 'knock') knock();
    else if (a.type === 'wave') wave();
  };
}
