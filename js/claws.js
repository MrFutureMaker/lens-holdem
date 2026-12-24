// Your claws, and what they do to your own two cards. The wristband gives no grip pressure, so gentleness is
// smoothness: a slow, steady pull keeps the claws tucked; yanking, shaking or jolting brings them out, and only
// after they have been showing for a moment do they mark the card. Only for show: nothing here is sent to the
// server or changes the game. See SPEC.md, "Claws".
//
// Units: pointer movement is in "reaches" (js/hands.js: one reach = the drag that means all the way), so the same
// numbers hold on any device. A place on a card is (u, v): 0..1 across it, v from the near (bottom) edge up.
//
// The logic needs nothing (it runs in node too). The drawing parts are handed three.js.
//
//
// Nothing here knows what the hand looks like. A hand (js/pawrig.js, or any other) only has to:
//   1. say how it moves:        grip.move(x, y, t)                        a pointer, a tracked wrist or fingertip
//   2. say where claws touch:   grip.update(t, {contacts, rough})         both optional; touching() makes contacts
//   3. take back how far out:   grip.update(t).out                        0 tucked .. 1 out: extend its claws by it
//
//   const wear = createWear(2);                              // what has happened to your two cards
//   const grip = createGrip({ species: 'bear', wear });
//   grip.grab(t, holds());                                   // contacts: [{slot, at:[u,v], face, id?}]
//   grip.move(dx, dy, t);                                    // reaches since the grab, y down, as on screen
//   const g = grip.update(t);                                // every frame: {out, state, rough, events}
//   grip.release();                                          // -> {perfect, marked}

const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
function seeded(seed) {
  let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => (s = s * 16807 % 2147483647) / 2147483647;
}
// steady speckle for one pixel
const speck = (i, j, seed) => {
  const h = Math.imul((i * 374761393 + j * 668265263 + seed * 362437) | 0, 1274126177);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967295;
};

// ====================================================================== the eight animals

// form: what is at the end of the paw. scratch / puncture / crease / smudge: how readily each happens (0 never).
// grooves, width, gap: the lines one paw leaves, in card-map pixels (the map is 128 x 180).
export const SPECIES = {
  badger:  { form: 'claw',    scratch: 1.0,  grooves: 4, width: 1.15, gap: 6.5,  puncture: 1.0,  crease: 0.25 },
  moose:   { form: 'hoof',    scratch: 0.4,  grooves: 2, width: 3.2,  gap: 9,   puncture: 0,    crease: 1.0, dent: true },
  frog:    { form: 'pad',     scratch: 0,    grooves: 0, width: 0,    gap: 0,   puncture: 0,    crease: 0.15, smudge: true, sticky: 0.22 },
  bear:    { form: 'claw',    scratch: 1.15, grooves: 4, width: 1.45, gap: 7.5,  puncture: 1.1,  crease: 0.45 },
  raccoon: { form: 'claw',    scratch: 0.65, grooves: 5, width: 0.8,  gap: 4.5, puncture: 0.45, crease: 0.15 },
  owl:     { form: 'talon',   scratch: 1.2,  grooves: 3, width: 1.15, gap: 8.5,  puncture: 1.5,  crease: 0.15 },
  fox:     { form: 'claw',    scratch: 0.8,  grooves: 3, width: 0.9,  gap: 5,    puncture: 0.6,  crease: 0.2 },
  walrus:  { form: 'flipper', scratch: 0.35, grooves: 3, width: 2.6,  gap: 7,   puncture: 0,    crease: 0.9, dent: true }
};

// ====================================================================== how gentle is the hand

export const GRIP = {
  minMove: 0.1,               // reaches covered in the last `window` ms before anything counts (pinches, twitches)
  window: 300,
  speed: [3.2, 7.5],          // reaches/s:   [still calm, fully rough]
  jolt: [45, 150],            // reaches/s^2: how hard the speed changes
  jerk: [1600, 7000],         // reaches/s^3: how suddenly it changes
  swing: 0.06,                // a turn-back smaller than this (reaches) is a tremble, not a shake
  turns: [2, 4.5],            // turn-backs counted over `turnWindow` ms
  turnWindow: 800
};
const STEP = 1000 / 60;       // the movement is looked at on a steady clock, whatever rate the events come at

// Pointer samples in; how rough the last moment was out. rough: 0 calm .. 1 rough .. 1.5 violent.
export function createGripMeter(limits = GRIP) {
  let raw, at, sx, sy, hist, axes, turns;
  function reset(t = 0, x = 0, y = 0) {
    raw = [{ t, x, y }];
    at = t; sx = x; sy = y;
    hist = Array.from({ length: 16 }, () => ({ x, y, vx: 0, vy: 0, ax: 0, ay: 0, v: 0, a: 0, j: 0 }));
    axes = [{ dir: 0, far: x }, { dir: 0, far: y }];
    turns = [[], []];
  }
  function move(t, x, y) {
    const last = raw[raw.length - 1];
    if (t <= last.t) { last.x = x; last.y = y; return; }
    raw.push({ t, x, y });
  }
  function posAt(t) {
    let i = raw.length - 1;
    while (i > 0 && raw[i].t > t) i--;
    const a = raw[i], b = raw[i + 1];
    if (!b) return a;
    const k = clamp((t - a.t) / (b.t - a.t));
    return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) };
  }
  function tick() {
    at += STEP;
    const p = posAt(at), k = 1 - Math.exp(-STEP / 30);
    sx += (p.x - sx) * k;
    sy += (p.y - sy) * k;
    const dt = STEP / 1000, n = hist.length, four = hist[n - 4], three = hist[n - 3];
    const h = { x: sx, y: sy };
    h.vx = (sx - four.x) / (4 * dt); h.vy = (sy - four.y) / (4 * dt);
    h.ax = (h.vx - four.vx) / (4 * dt); h.ay = (h.vy - four.vy) / (4 * dt);
    h.v = Math.hypot(h.vx, h.vy);
    h.a = Math.hypot(h.ax, h.ay);
    h.j = Math.hypot(h.ax - three.ax, h.ay - three.ay) / (3 * dt);
    hist.push(h);
    hist.shift();
    // turn-backs, one axis at a time: a new direction only counts once it has come `swing` back from the far end
    [sx, sy].forEach((value, i) => {
      const axis = axes[i];
      if (!axis.dir) {
        if (Math.abs(value - axis.far) >= limits.swing) { axis.dir = Math.sign(value - axis.far); axis.far = value; }
      } else if ((value - axis.far) * axis.dir > 0) axis.far = value;
      else if ((axis.far - value) * axis.dir >= limits.swing) { axis.dir = -axis.dir; axis.far = value; turns[i].push(at); }
    });
  }
  function read(now) {
    // never run ahead of the events by more than a gap between two of them: no staircases, no false jolts
    const until = Math.max(raw[raw.length - 1].t, now - 80);
    if (until - at > 1000) at = until - 1000;          // long pause: the hand was still
    while (at + STEP <= until) tick();
    let speed = 0, jolt = 0, jerk = 0;
    if (now - raw[raw.length - 1].t < 150) for (const h of hist.slice(-6)) {
      speed = Math.max(speed, h.v); jolt = Math.max(jolt, h.a); jerk = Math.max(jerk, h.j);
    }
    const from = now - limits.window, start = posAt(from);
    let x0 = start.x, x1 = start.x, y0 = start.y, y1 = start.y;
    for (const r of raw) if (r.t >= from) {
      x0 = Math.min(x0, r.x); x1 = Math.max(x1, r.x); y0 = Math.min(y0, r.y); y1 = Math.max(y1, r.y);
    }
    const moved = Math.hypot(x1 - x0, y1 - y0);
    for (const list of turns) while (list.length && list[0] < now - limits.turnWindow) list.shift();
    const shakes = Math.max(turns[0].length, turns[1].length);
    while (raw.length > 2 && raw[1].t < Math.min(from, at) - 50) raw.shift();
    const score = (v, [calm, harsh]) => clamp((v - calm) / (harsh - calm), 0, 1.5);
    const rough = moved < limits.minMove ? 0 : Math.max(
      score(speed, limits.speed), score(jolt, limits.jolt), score(jerk, limits.jerk) * 0.9,
      score(shakes, limits.turns) * clamp(speed / 1.5));
    return { rough, speed, jolt, jerk, shakes, moved, x: sx, y: sy };
  }
  reset();
  return { reset, move, read };
}

// The claws: tucked, showing (the warning) or digging. They come out fast and go back slowly, and they can only
// dig once they have been showing for `grace` ms, so a careful player can always stop in time.
export const CLAWS = { show: 0.22, hide: 0.1, dig: 0.7, ease: 0.45, grace: 320, rise: 90, fall: 380 };

export function createClawState(rules = CLAWS) {
  let out = 0, state = 'tucked', warned = 0;
  return {
    step(rough, dt) {
      const want = clamp(rough);
      out += (want - out) * (1 - Math.exp(-dt / (want > out ? rules.rise : rules.fall)));
      if (state === 'tucked') {
        if (out >= rules.show) { state = 'warn'; warned = 0; }
      } else {
        warned += dt;
        if (out < rules.hide) { state = 'tucked'; warned = 0; }
        else if (state === 'warn' && warned >= rules.grace && out >= rules.dig && rough >= rules.dig) state = 'dig';
        else if (state === 'dig' && out < rules.ease) state = 'warn';
      }
      return { out, state, warned };
    },
    reset() { out = 0; state = 'tucked'; warned = 0; }
  };
}

// ====================================================================== what has happened to the cards

export const MAP_W = 128, MAP_H = 180;          // one face of the wear map, the size of a card face in cards.js
const LIMITS = { scratches: 9, punctures: 2, dents: 4, smudges: 7, fold: 0.55, creased: 2 };

// What must stay readable on the face (cardface.js): the big rank, the big suit and the two small corner suits.
const KEEP = [[64, 128, 40, 40], [64, 41, 36, 36], [19, 158, 13, 13], [109, 22, 13, 13]];
export function keepClear(x, y) {
  let k = 0;
  for (const [cx, cy, rx, ry] of KEEP) k = Math.max(k, 1 - smooth(1, 1.2, Math.hypot((x - cx) / rx, (y - cy) / ry)));
  return k;
}
// The nearest place to (x, y) where a hole of radius r covers nothing that must be read.
function clearSpot(x, y, r) {
  const fits = (px, py) => {
    if (px < r + 6 || px > MAP_W - r - 6 || py < r + 6 || py > MAP_H - r - 6) return false;
    for (let a = 0; a < 8; a++) if (keepClear(px + Math.cos(a * 0.785) * (r + 2), py + Math.sin(a * 0.785) * (r + 2)) > 0) return false;
    return keepClear(px, py) === 0;
  };
  for (let d = 0; d <= 120; d += 3) for (let a = 0; a < 24; a++) {
    const px = x + Math.cos(a * 0.2618) * d, py = y + Math.sin(a * 0.2618) * d;
    if (fits(px, py)) return [px, py];
  }
  return [12, 90];
}

// Corners: 0 top left, 1 top right, 2 bottom right, 3 bottom left. The two with a small suit fold shorter.
export const CORNERS = [[-1, 1, 20], [1, 1, 34], [1, -1, 20], [-1, -1, 34]];     // [side x, side y, fold length]

export function createWear(slots = 2) {
  const fresh = () => ({ marks: [], fold: [0, 0, 0, 0], version: 0 });
  const cards = Array.from({ length: slots }, fresh);
  const changed = card => { card.version = ++wear.version; };
  const wear = {
    slots, version: 0,
    card: slot => cards[slot],
    count(slot, type) { return cards[slot].marks.filter(m => m.type === type).length; },
    marked: () => cards.some(c => c.marks.length || c.fold.some(f => f)),
    // a claw line starts; extend() draws it on. Over the limit, the newest one is only drawn deeper.
    scratch(slot, face, u, v, opts) {
      const card = cards[slot], lines = card.marks.filter(m => m.type === 'scratch');
      if (lines.length >= LIMITS.scratches) return null;
      const mark = { type: 'scratch', slot, face, pts: [[u * MAP_W, v * MAP_H]], depth: 0.5, width: 1, grooves: 3, gap: 4, dull: 0,
        seed: wear.version + 11 + slot * 97, ...opts };
      card.marks.push(mark);
      changed(card);
      return mark;
    },
    extend(mark, u, v) {
      mark.pts.push([u * MAP_W, v * MAP_H]);
      changed(cards[mark.slot]);
    },
    // goes right through, so it is on both faces
    puncture(slot, u, v, r = 4.5) {
      const card = cards[slot];
      if (wear.count(slot, 'puncture') >= LIMITS.punctures) return false;
      let [x, y] = clearSpot(u * MAP_W, v * MAP_H, r);
      // two holes never run into one
      for (const m of card.marks) if (m.type === 'puncture' && Math.hypot(m.x - x, m.y - y) < r * 3) {
        [x, y] = clearSpot(x, y > MAP_H / 2 ? y - r * 4 : y + r * 4, r);
      }
      card.marks.push({ type: 'puncture', x, y, r, seed: wear.version + 29 + slot * 131 });
      changed(card);
      return true;
    },
    // bends a corner a little more. -> true when there is something new to hear
    crease(slot, corner, add) {
      const card = cards[slot];
      if (!card.fold[corner] && card.fold.filter(f => f).length >= LIMITS.creased) {
        corner = card.fold.findIndex(f => f);
      }
      const was = card.fold[corner], now = Math.min(LIMITS.fold, was + add);
      if (now === was) return false;
      card.fold[corner] = now;
      changed(card);
      return Math.floor((now + 0.06) / 0.14) > Math.floor((was + 0.06) / 0.14);
    },
    dent(slot, face, u, v, r = 9, depth = 0.7) {
      if (wear.count(slot, 'dent') >= LIMITS.dents) return false;
      cards[slot].marks.push({ type: 'dent', face, x: u * MAP_W, y: v * MAP_H, r, depth, seed: wear.version + 5 });
      changed(cards[slot]);
      return true;
    },
    smudge(slot, face, u, v, strength = 0.6) {
      if (wear.count(slot, 'smudge') >= LIMITS.smudges) return false;
      const seed = wear.version + 41 + slot * 61, r = seeded(seed);
      cards[slot].marks.push({ type: 'smudge', face, x: u * MAP_W, y: v * MAP_H,
        rx: 9 + r() * 4, ry: 12 + r() * 5, angle: r() * 3.14, strength, seed });
      changed(cards[slot]);
      return true;
    },
    // the dealer brings a fresh deck
    clear() {
      cards.forEach((c, i) => { cards[i] = fresh(); changed(cards[i]); });
    }
  };
  return wear;
}

// ---------------------------------------------------------------------- the wear map
// One picture of each face, four numbers a pixel: height (128 flat), paper showing through the print, smudge,
// and solid (0 where there is a hole). The back is stored as it is seen from behind.

export function createWearMap(slots) {
  const w = MAP_W * 2, data = new Uint8Array(w * MAP_H * slots * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = 128; data[i + 3] = 255; }
  return { data, width: w, height: MAP_H * slots };
}

export function paintWear(card, slot, map) {
  const { data, width } = map;
  const index = (face, i, j) => ((slot * MAP_H + j) * width + (face === 'back' ? MAP_W : 0) + i) * 4;
  for (const face of ['front', 'back']) for (let j = 0; j < MAP_H; j++) for (let i = 0; i < MAP_W; i++) {
    const o = index(face, i, j);
    data[o] = 128; data[o + 1] = 0; data[o + 2] = 0; data[o + 3] = 255;
  }
  // x is kept as seen from the front; this turns it round for the back
  const across = (face, x) => face === 'back' ? MAP_W - x : x;
  const each = (x0, y0, x1, y1, fn) => {
    for (let j = Math.max(0, Math.floor(y0)); j <= Math.min(MAP_H - 1, Math.ceil(y1)); j++) {
      for (let i = Math.max(0, Math.floor(x0)); i <= Math.min(MAP_W - 1, Math.ceil(x1)); i++) fn(i, j, i + 0.5, j + 0.5);
    }
  };
  const raise = (o, h) => { if (data[o] >= 128 && h > data[o]) data[o] = Math.min(255, h); };
  const sink = (o, h) => { if (h < data[o]) data[o] = Math.max(0, h); };
  const most = (o, v) => { if (v > data[o]) data[o] = Math.min(255, v); };

  // one claw line: several grooves side by side, each wandering, catching and skipping like a real claw
  function line(face, pts, m) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const total = cum[cum.length - 1];
    if (total < 2) return;
    const rand = seeded(m.seed * 7 + 3);
    for (let g = 0; g < m.grooves; g++) {
      const off = (g - (m.grooves - 1) / 2) * m.gap * (0.7 + 0.6 * rand()), deep = 0.55 + 0.45 * rand();
      const from = rand() * 0.22, to = 1 - rand() * 0.22, thick = 0.7 + 0.5 * rand();
      const phase = rand() * 6.28, wave = 0.1 + rand() * 0.14, arc = (rand() - 0.5) * 3.2;
      for (let s = 1; s < pts.length; s++) {
        const len = cum[s] - cum[s - 1];
        if (len < 0.01) continue;
        const dx = (pts[s][0] - pts[s - 1][0]) / len, dy = (pts[s][1] - pts[s - 1][1]) / len;
        const ax = pts[s - 1][0] - dy * off, ay = pts[s - 1][1] + dx * off, bx = ax + dx * len, by = ay + dy * len;
        const pad = m.width + 6;
        const widest = m.width * thick * 1.25 + 1.6 + 0.6 + Math.abs(arc);
        each(Math.min(ax, bx) - pad, Math.min(ay, by) - pad, Math.max(ax, bx) + pad, Math.max(ay, by) + pad, (i, j, x, y) => {
          const off0 = (x - ax) * -dy + (y - ay) * dx;
          if (off0 > widest || off0 < -widest) return;
          const run = (x - ax) * dx + (y - ay) * dy, t = clamp(run / len), along = cum[s - 1] + t * len;
          const q = (along / total - from) / (to - from);
          if (q <= 0 || q >= 1) return;
          const wander = Math.sin(along * wave + phase) * 0.6 + arc * Math.sin(Math.PI * q);
          const across = off0 - wander, over = run - len * t;
          const d = Math.sqrt(across * across + over * over);
          const taper = smooth(0, 0.14, q) * (1 - smooth(0.68, 1, q));
          const n = speck(i, j, m.seed);
          const half = m.width * thick * (0.3 + 0.7 * taper) * (0.75 + 0.5 * n);
          if (d > half + 1.6) return;
          // the claw catches and lets go: now and then the line all but vanishes
          const skip = Math.sin(along * 0.42 + phase * 2) * Math.sin(along * 0.17 + phase) < -0.45 ? 0.3 : 1;
          const keep = face === 'front' ? 1 - 0.55 * keepClear(x, y) : 1;
          const core = 1 - smooth(half * 0.35, half + 0.55, d);
          const depth = 100 * m.depth * deep * (0.4 + 0.6 * taper) * keep * skip;
          const o = index(face, i, j);
          if (core > 0) {
            sink(o, 128 - depth * core);
            // the print is scraped off down to the paper in the middle of a deep stroke
            const bare = smooth(0.35, 0.9, m.depth) * core * core * skip * (keep < 0.9 ? 0.45 : 1) * (n > 0.22 ? 1 : 0.15);
            most(o + 1, 255 * bare * (m.bare ?? 1));
            most(o + 2, 255 * m.dull * core * taper * (0.5 + 0.5 * n));
          } else if (across > 0) {
            // the paper pushed up along one side: this is what catches the lamp
            raise(o, 128 + depth * 0.45 * clamp(1 - Math.abs(d - half - 0.7)));
          }
        });
      }
    }
  }

  // a torn hole: ragged outline with a few splits running out of it, white fibres round the edge
  function hole(face, m) {
    const cx = across(face, m.x), cy = m.y, rand = seeded(m.seed);
    const lumps = Array.from({ length: 9 }, () => 0.72 + rand() * 0.5);
    const tears = Array.from({ length: 3 }, (_, i) => ({ a: (i + rand() * 0.7) * 2.1, len: 0.8 + rand() * 0.9 }));
    const reach = m.r * 3 + 5;
    each(cx - reach, cy - reach, cx + reach, cy + reach, (i, j, x, y) => {
      const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
      // the back shows the same hole mirrored
      let a = Math.atan2(dy, face === 'back' ? -dx : dx);
      if (a < 0) a += Math.PI * 2;
      const k = a / (Math.PI * 2) * 9, k0 = Math.floor(k) % 9;
      let edge = m.r * lerp(lumps[k0], lumps[(k0 + 1) % 9], k - Math.floor(k));
      let split = 0;
      for (const t of tears) {
        const off = Math.abs(Math.atan2(Math.sin(a - t.a), Math.cos(a - t.a)));
        const s = clamp(1 - off / 0.3);
        split = Math.max(split, s * s * t.len);
      }
      edge += m.r * split;
      edge *= 0.9 + 0.22 * speck(i, j, m.seed);
      const o = index(face, i, j), n = speck(i + 7, j + 3, m.seed);
      if (d < edge) { data[o + 3] = 0; return; }
      const rim = 1 - (d - edge) / 2.8;
      if (rim > 0) {
        most(o + 1, 255 * clamp(rim * 1.5) * (0.65 + 0.35 * n));
        // pushed in where the claw went in, burst outwards where it came out
        if (face === 'back') raise(o, 128 + 100 * rim * (0.6 + 0.4 * n));
        else sink(o, 128 - 80 * rim * (0.6 + 0.4 * n));
      } else if (d < edge + 4.5) most(o + 2, 70 * (1 - (d - edge - 2.8) / 1.7));
    });
    // hairline cracks in the print, off the ends of the splits
    for (const t of tears) {
      const a = face === 'back' ? Math.PI - t.a : t.a, r0 = m.r * (0.9 + t.len), r1 = r0 + 3 + t.len * 4;
      line(face, [[cx + Math.cos(a) * r0 * 0.8, cy + Math.sin(a) * r0 * 0.8], [cx + Math.cos(a + 0.12) * r1, cy + Math.sin(a + 0.12) * r1]],
        { grooves: 1, gap: 0, width: 0.7, depth: 0.7, dull: 0, seed: m.seed + 3 });
    }
  }

  function dent(face, m) {
    const cx = m.x, cy = m.y, r = m.r;
    each(cx - r * 1.5, cy - r * 1.5, cx + r * 1.5, cy + r * 1.5, (i, j, x, y) => {
      const q = Math.hypot(x - cx, (y - cy) * 0.8) / r;
      const o = index(face, i, j), k = face === 'front' ? 1 - 0.6 * keepClear(x, y) : 1;
      if (q < 1) sink(o, 128 - 60 * m.depth * (1 - q * q) * k);
      else if (q < 1.35) raise(o, 128 + 26 * m.depth * (1 - Math.abs(q - 1.15) / 0.2) * k);
      if (q < 1.1) most(o + 2, 34 * (1 - q * 0.8) * (0.6 + 0.4 * speck(i, j, m.seed)));
    });
  }

  function smudge(face, m) {
    const c = Math.cos(m.angle), s = Math.sin(m.angle), r = Math.max(m.rx, m.ry) + 1;
    each(m.x - r, m.y - r, m.x + r, m.y + r, (i, j, x, y) => {
      const u = ((x - m.x) * c + (y - m.y) * s) / m.rx, v = (-(x - m.x) * s + (y - m.y) * c) / m.ry;
      const q = Math.hypot(u, v);
      if (q >= 1) return;
      const n = speck(i, j, m.seed), ridge = 0.55 + 0.45 * Math.sin(q * 17 + u * 2.3 + n);     // a toe-pad print
      const fade = (1 - smooth(0.55, 1, q)) * (face === 'front' ? 1 - 0.55 * keepClear(x, y) : 1);
      most(index(face, i, j) + 2, 235 * m.strength * fade * ridge * (0.8 + 0.3 * n));
    });
  }

  // a sharp line across the corner: a ridge on one side of it, a hollow on the other
  function fold(face, corner, angle) {
    const [sx, sy, len] = CORNERS[corner];
    const cx = sx > 0 ? MAP_W : 0, cy = sy > 0 ? MAP_H : 0, hard = clamp(angle / 0.45);
    const nx = sx * Math.SQRT1_2, ny = sy * Math.SQRT1_2;
    each(cx - len - 4, cy - len - 4, cx + len + 4, cy + len + 4, (i, j, x, y) => {
      const fx = face === 'back' ? MAP_W - x : x;      // in front terms
      const d = (fx - cx) * nx + (y - cy) * ny + len * Math.SQRT1_2 + (speck(i, j, corner + 3) - 0.5) * 0.7;
      if (Math.abs(d) > 2.6) return;
      const o = index(face, i, j), k = 1 - Math.abs(d) / 2.6, up = (d > 0) === (face === 'front');
      if (up) raise(o, 128 + 80 * hard * k); else sink(o, 128 - 85 * hard * k);
      if (Math.abs(d) < 0.9 && hard > 0.3) most(o + 1, 200 * hard * (speck(i, j, corner + 9) > 0.3 ? 1 : 0.3));
    });
  }

  for (const face of ['front', 'back']) {
    for (const m of card.marks) {
      if (m.type === 'puncture') continue;
      if (m.face !== face) continue;
      if (m.type === 'scratch') line(face, m.pts.map(([x, y]) => [across(face, x), y]), m);
      else if (m.type === 'dent') dent(face, face === 'back' ? { ...m, x: MAP_W - m.x } : m);
      else smudge(face, face === 'back' ? { ...m, x: MAP_W - m.x } : m);
    }
    card.fold.forEach((angle, corner) => { if (angle) fold(face, corner, angle); });
    for (const m of card.marks) if (m.type === 'puncture') hole(face, m);
  }
}

// ====================================================================== one grip: hand, claws and card together

// Where your paws have hold of your two cards when they are up: low on the outer side, just above the toes, so
// that what the claws do there can be seen. Card 0 is the right-hand one.
export const holds = (face = 'front') => [{ slot: 0, at: [0.88, 0.46], face }, { slot: 1, at: [0.12, 0.46], face }];

// Which claw tips touch which card. tips: [{x, y, z, id?}] in world metres; cards: [{slot, x, y, z, q, s}] placed
// as for cards.js draw(), w by h metres; near: how far off the face still counts. -> contacts for grip.update().
export function touching(tips, cards, { w, h, near = 0.02 }) {
  const found = [];
  for (const card of cards) {
    const q = card.q, scale = card.s ?? 1;
    tips.forEach((tip, i) => {
      // the tip in the card's own frame: turned back by q
      const dx = tip.x - card.x, dy = tip.y - card.y, dz = tip.z - card.z;
      const tx = 2 * (-q.y * dz + q.z * dy), ty = 2 * (-q.z * dx + q.x * dz), tz = 2 * (-q.x * dy + q.y * dx);
      const x = (dx + q.w * tx + (-q.y * tz + q.z * ty)) / scale;
      const y = (dy + q.w * ty + (-q.z * tx + q.x * tz)) / scale;
      const z = dz + q.w * tz + (-q.x * ty + q.y * tx);
      if (Math.abs(z) > near || Math.abs(x) > w / 2 || Math.abs(y) > h / 2) return;
      const face = z >= 0 ? 'front' : 'back', u = x / w + 0.5;
      found.push({ id: card.slot * 100 + (tip.id ?? i), slot: card.slot, at: [face === 'back' ? 1 - u : u, y / h + 0.5], face });
    });
  }
  return found;
}

const SLIP = 0.85;            // card widths a digging claw drags for one reach of movement
const STILL = { rough: 0, speed: 0, jolt: 0, jerk: 0, shakes: 0, moved: 0, x: 0, y: 0 };

export function createGrip({ species = 'badger', wear, damage = true, limits = GRIP, rules = CLAWS, rand = Math.random } = {}) {
  const meter = createGripMeter(limits), claws = createClawState(rules);
  let kind = SPECIES[species] || SPECIES.badger, on = damage, held = null, last = 0, state = 'tucked';

  // where a held place is on the card, counted from the front. seen: (u, v) as the player sees that face
  const front = (hold, u) => hold.face === 'back' ? 1 - u : u;
  const jitter = k => (rand() - 0.5) * k;

  function mark(t, dt, m, events) {
    const step = Math.hypot(m.x - held.x, m.y - held.y), dx = m.x - held.x, dy = m.y - held.y;
    const idOf = c => c.id ?? c.slot;
    let s = held.stroke;
    // a claw that has lifted off the card ends its line
    const same = s && held.holds.find(c => idOf(c) === s.id && c.slot === s.hold.slot && c.face === s.hold.face);
    if (s && !same) s = held.stroke = null;
    const hold = held.holds[held.turn % held.holds.length], slot = hold.slot, face = hold.face || 'front';
    const hard = clamp((m.rough - 0.6) / 0.8);
    held.dug += dt;

    if (kind.scratch) {
      if (!s && (step > 0.01 || held.rubbed > 0.0015) && t >= held.restUntil) {
        const u = clamp(hold.at[0] + jitter(0.22), 0.06, 0.94), v = clamp(hold.at[1] + jitter(0.3), 0.08, 0.92);
        const line = wear.scratch(slot, face, front(hold, u), v, {
          grooves: kind.grooves, gap: kind.gap, width: kind.width, depth: clamp(0.4 + 0.5 * hard) * Math.min(1, kind.scratch),
          dull: kind.form === 'hoof' || kind.form === 'flipper' ? 0.5 : 0, bare: kind.form === 'hoof' || kind.form === 'flipper' ? 0.3 : 1
        });
        if (line) {
          s = held.stroke = { line, hold, id: idOf(hold), cu: hold.at[0], cv: hold.at[1],
            u, v, tu: u, tv: v, du: 0, dv: 0, length: 0, slant: jitter(1.1) };
          events.push('scratch');
        } else held.restUntil = t + 500;
      }
      if (s) {
        // the claw drags the way the hand pulls, and stops at the edge of the card
        s.u += dx * SLIP * (1 + jitter(0.5));
        s.v -= (dy * (1 + jitter(0.5)) + dx * s.slant) * SLIP * (MAP_W / MAP_H);
        // and where the claw itself has travelled over the card (a tracked hand rubbing)
        const now = held.holds.find(c => idOf(c) === s.id);
        if (now) {
          s.u += now.at[0] - s.cu;
          s.v += now.at[1] - s.cv;
          s.cu = now.at[0]; s.cv = now.at[1];
        }
        const du = (s.u - s.tu) * MAP_W, dv = (s.v - s.tv) * MAP_H, d = Math.hypot(du, dv);
        const turned = d >= 4 && (du * s.du + dv * s.dv) < -0.2 * d * Math.hypot(s.du, s.dv);
        const off = s.u < 0.03 || s.u > 0.97 || s.v < 0.02 || s.v > 0.98;
        if (turned || off || s.length > 70) {
          held.stroke = null;
          held.turn++;                                  // the other paw digs in next
          held.restUntil = t + 70;
        } else if (d >= 4) {
          wear.extend(s.line, front(s.hold, s.u), s.v);
          s.line.depth = Math.max(s.line.depth, clamp(0.4 + 0.5 * hard) * Math.min(1, kind.scratch));
          s.tu = s.u; s.tv = s.v; s.du = du; s.dv = dv; s.length += d;
        }
      }
    }

    // claw tips right through: only with violent handling that goes on
    if (kind.puncture && held.dug >= 220 && m.rough >= 1.5 - 0.25 * kind.puncture && t - held.holeAt >= 800) {
      held.holeAt = t;
      if (wear.puncture(slot, front(hold, hold.at[0] + jitter(0.1)), hold.at[1] + jitter(0.2), 3.6 + kind.puncture * 1.2 + rand())) {
        events.push('puncture');
      }
    }

    if (kind.crease) {
      // the free corner whips and folds: the top one on the side that is held (the paw hides the lower ones)
      const corner = front(hold, hold.at[0]) < 0.5 ? 0 : 1;
      if (wear.crease(slot, corner, kind.crease * m.rough * dt / 1000 * 0.55)) events.push('crease');
    }

    if (kind.dent && !held.dented[slot]) {
      held.dented[slot] = true;
      if (wear.dent(slot, face, front(hold, clamp(hold.at[0] + jitter(0.12), 0.1, 0.9)), hold.at[1] + jitter(0.12), 9 + rand() * 4)) {
        events.push('crease');
      }
    }

    if (kind.smudge && t - held.smudgeAt > 260) {
      held.smudgeAt = t;
      held.turn++;
      const u = clamp(hold.at[0] + jitter(0.25), 0.08, 0.92), v = clamp(hold.at[1] + jitter(0.3), 0.1, 0.9);
      if (wear.smudge(slot, face, front(hold, u), v, clamp(0.45 + 0.4 * hard))) {
        events.push('smudge');
      }
    }
  }

  return {
    get held() { return !!held; },
    setSpecies(name) { kind = SPECIES[name] || kind; },
    get sticky() { return kind.sticky || 0; },
    // Settings can turn card damage off: the claws still show, but nothing is ever marked.
    setDamage(b) { on = !!b; },
    // contacts: where your claws have the cards: [{slot, at:[u,v] as seen, face:'front'|'back', id?}]
    grab(t, contacts) {
      meter.reset(t, 0, 0);
      held = { holds: contacts, far: 0, max: 0, version: wear.version, x: 0, y: 0, rubbed: 0, stroke: null, turn: 0,
        restUntil: 0, dug: 0, holeAt: -1e9, smudgeAt: -1e9, dented: [] };
      last = t;
    },
    move(x, y, t) { if (held) meter.move(t, x, y); },
    // contacts: where the claws are now, if the hand knows (else where they took hold).
    // rough: 0..1.5 from anywhere else (a hard squeeze seen by a tracker); the larger of it and the movement counts.
    update(t, { contacts, rough = 0 } = {}) {
      const dt = clamp(t - last, 0, 100);
      last = t;
      const m = held ? { ...meter.read(t) } : STILL;
      if (held) {
        m.rough = Math.max(m.rough, rough);
        held.rubbed = 0;
        if (contacts?.length) {
          for (const c of contacts) {
            const was = held.holds.find(h => h.slot === c.slot && (h.id ?? h.slot) === (c.id ?? c.slot));
            if (was) held.rubbed = Math.max(held.rubbed, Math.hypot(c.at[0] - was.at[0], c.at[1] - was.at[1]));
          }
          held.holds = contacts;
        }
      }
      const c = claws.step(m.rough, dt), events = [];
      if (c.state !== state) {
        if (state === 'tucked' && c.state === 'warn') events.push('warn');
        else if (c.state === 'dig') events.push('dig');
        else if (c.state === 'tucked') events.push('calm');
        state = c.state;
      }
      let scrape = 0;
      if (held) {
        held.max = Math.max(held.max, m.rough);
        held.far = Math.max(held.far, Math.hypot(m.x, m.y));
        if (c.state === 'dig' && on) {
          mark(t, dt, m, events);
          if (kind.form !== 'pad') scrape = clamp(m.speed / 5);
        } else { held.stroke = null; held.dug = 0; held.dented.length = 0; }
        held.x = m.x; held.y = m.y;
      }
      return { out: c.out, state: c.state, warned: c.warned, ...m, events, scrape };
    },
    // perfect: a real lift, smooth all the way, that left nothing behind
    release() {
      if (!held) return { perfect: false, marked: false, max: 0 };
      const marked = wear.version !== held.version;
      const result = { perfect: !marked && held.max < 0.15 && held.far >= 0.7, marked, max: held.max };
      held = null;
      return result;
    }
  };
}

// ====================================================================== the springy card

// Real card stock: it bows in your grip, lags a little as you move it, and snaps flat when you let go.
export function createFlex() {
  const spring = (k, c) => ({ x: 0, v: 0, step(to, dt) {
    for (let left = dt; left > 1e-6; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      this.v += ((to - this.x) * k - this.v * c) * h;
      this.x += this.v * h;
    }
    return this.x;
  } });
  const bow = spring(900, 15), leanX = spring(260, 17), leanY = spring(260, 17);
  let px = 0, py = 0, was = false, peak = 0;
  return {
    // x, y: the grip in reaches; grip: held or not; rough: from the meter.
    // -> {bow (metres), leanX, leanY (radians), snap (0..1, the moment it springs flat)}
    step(dt, { grip = false, x = 0, y = 0, rough = 0 } = {}) {
      const h = Math.max(dt, 1e-3), vx = grip && was ? (x - px) / h : 0, vy = grip && was ? (y - py) / h : 0;
      px = x; py = y;
      const released = was && !grip;
      was = grip;
      const b = bow.step(grip ? 0.0042 + 0.0045 * Math.min(1.2, rough) : 0, dt);
      const snap = released ? clamp(peak / 0.008) : 0;
      peak = grip ? Math.max(peak, b) : 0;
      return { bow: b, leanX: leanX.step(clamp(vy * 0.07, -0.3, 0.3), dt), leanY: leanY.step(clamp(vx * 0.07, -0.3, 0.3), dt), snap };
    }
  };
}

// ====================================================================== clean paws

// Hands in a row that left no mark. Kept on the device; quiet, never a big show.
export function createStreak(storage, key = 'lens-holdem-claws') {
  let data = { streak: 0, best: 0 };
  try { storage ||= globalThis.localStorage; data = { ...data, ...JSON.parse(storage.getItem(key)) }; } catch (e) { /* blocked */ }
  return {
    get streak() { return data.streak; },
    get best() { return data.best; },
    // call once for each hand in which you handled your cards
    hand(marked) {
      data.streak = marked ? 0 : data.streak + 1;
      data.best = Math.max(data.best, data.streak);
      try { storage.setItem(key, JSON.stringify(data)); } catch (e) { /* blocked */ }
      return data.streak;
    }
  };
}

// ====================================================================== sound

// The four sounds are made here in code, so there is nothing to load. -> samples, peak 0.9
const toPeak = samples => {
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < samples.length; i++) samples[i] *= 0.9 / (peak || 1);
  return samples;
};

export function synth(name, rate = 44100) {
  const rand = seeded({ scrape: 11, puncture: 23, crease: 37, snap: 53 }[name]);
  const noise = () => rand() * 2 - 1;
  const seconds = { scrape: 0.9, puncture: 0.24, crease: 0.3, snap: 0.13 }[name];
  const out = new Float32Array(Math.round(seconds * rate));
  // a two-pole filter: kind 'band' or 'high'
  const filter = (kind, f, q) => {
    const w = 2 * Math.PI * f / rate, alpha = Math.sin(w) / (2 * q), cos = Math.cos(w), a0 = 1 + alpha;
    const b = kind === 'band' ? [alpha, 0, -alpha] : [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return x => {
      const y = (b[0] * x + b[1] * x1 + b[2] * x2 + 2 * cos * y1 - (1 - alpha) * y2) / a0;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      return y;
    };
  };
  const add = (from, length, fn) => {
    const start = Math.round(from * rate);
    for (let i = 0; i < length * rate && start + i < out.length; i++) out[start + i] += fn(i / rate);
  };
  if (name === 'scrape') {
    // a claw on card: hiss that catches and slips
    const a = filter('band', 3400, 1.4), b = filter('band', 6200, 2.5);
    let grain = 0.5, hold = 0;
    add(0, seconds, () => {
      if (hold-- <= 0) { hold = Math.round(rate * (0.002 + rand() * 0.011)); grain = Math.pow(rand(), 2) * 1.6; }
      const n = noise();
      return (a(n) + 0.6 * b(n)) * grain + (rand() < 0.0008 ? noise() * 0.7 : 0);
    });
    const fade = Math.round(rate * 0.06);                  // so that it loops without a click
    for (let i = 0; i < fade; i++) {
      const k = i / fade;
      out[i] = out[i] * k + out[out.length - fade + i] * (1 - k);
    }
    return toPeak(out.subarray(0, out.length - fade));
  }
  if (name === 'puncture') {
    add(0, 0.003, () => noise() * 1.1);
    let phase = 0;
    add(0.001, 0.09, t => { phase += 2 * Math.PI * (90 + 130 * Math.exp(-t * 60)) / rate; return Math.sin(phase) * Math.exp(-t * 45) * 0.9; });
    const rip = filter('high', 1800, 0.7);
    let grain = 1, hold = 0;
    add(0.008, 0.2, t => {
      if (hold-- <= 0) { hold = Math.round(rate * (0.001 + rand() * 0.005)); grain = rand(); }
      return rip(noise()) * grain * Math.exp(-t * 26) * 0.8;
    });
  } else if (name === 'crease') {
    for (let k = 0; k < 46; k++) {
      const at = Math.pow(rand(), 1.6) * 0.24, f = filter('band', 1800 + rand() * 4200, 3);
      const loud = (0.35 + rand()) * (1 - at / 0.32);
      add(at, 0.006, t => f(noise()) * loud * Math.exp(-t * 900) * 2.2);
    }
    const thud = filter('band', 420, 0.8);
    add(0.004, 0.07, t => thud(noise()) * Math.exp(-t * 60) * 1.4);
  } else {
    add(0, 0.0015, () => noise());
    const edge = filter('band', 4600, 1.2);
    add(0.0005, 0.05, t => edge(noise()) * Math.exp(-t * 190) * 1.8);
    add(0.001, 0.12, t => Math.sin(2 * Math.PI * 2250 * t) * Math.exp(-t * 62) * 0.35 + Math.sin(2 * Math.PI * 3710 * t) * Math.exp(-t * 110) * 0.2);
    add(0.001, 0.05, t => Math.sin(2 * Math.PI * 310 * t) * Math.exp(-t * 90) * 0.3);
  }
  return toPeak(out);
}

export function createClawSounds({ muted = () => false } = {}) {
  const LOUD = { scrape: 0.32, puncture: 0.8, crease: 0.55, snap: 0.5 };
  let ctx = null, buffers = null, loop = null, gain = null;
  const ready = () => ctx && ctx.state === 'running' && !muted() && !globalThis.document?.hidden;
  return {
    // call from a key press or a pinch, like audio.unlock()
    unlock() {
      try {
        if (!ctx) {
          ctx = new (globalThis.AudioContext || globalThis.webkitAudioContext)();
          buffers = Object.fromEntries(Object.keys(LOUD).map(name => {
            const samples = synth(name, ctx.sampleRate), buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
            buffer.copyToChannel(samples, 0);
            return [name, buffer];
          }));
        }
        if (ctx.state !== 'running') ctx.resume().catch(() => {});
      } catch (e) { /* sound is optional */ }
    },
    play(name, level = 1) {
      if (!ready() || !buffers[name]) return;
      const source = ctx.createBufferSource(), volume = ctx.createGain();
      source.buffer = buffers[name];
      source.playbackRate.value = 0.92 + Math.random() * 0.16;      // never twice quite the same
      volume.gain.value = LOUD[name] * level;
      source.connect(volume).connect(ctx.destination);
      source.start();
    },
    // friction follows the hand: call every frame with how fast a claw is dragging (0 none .. 1)
    scrape(level) {
      if (!ctx) return;
      const want = ready() ? level : 0;
      if (want > 0 && !loop) {
        loop = ctx.createBufferSource();
        loop.buffer = buffers.scrape;
        loop.loop = true;
        gain = ctx.createGain();
        gain.gain.value = 0;
        loop.connect(gain).connect(ctx.destination);
        loop.start();
      }
      if (!loop) return;
      gain.gain.setTargetAtTime(want * LOUD.scrape, ctx.currentTime, 0.03);
      loop.playbackRate.setTargetAtTime(0.7 + want * 0.6, ctx.currentTime, 0.05);
    }
  };
}

// ====================================================================== drawing: the cards

// The card as a fine sheet (cards.js cuts it into rows only), so it can bow and fold at a corner.
function sheetGeometry(THREE, w, h, cols = 8, rows = 10) {
  const R = 0.009, W = w / 2, H = h / 2;
  const ys = [-H, -H + R * 0.15, -H + R * 0.5];
  for (let i = 0; i <= rows; i++) ys.push(-H + R + (h - 2 * R) * i / rows);
  ys.push(H - R * 0.5, H - R * 0.15, H);
  const half = y => {
    const d = Math.abs(y) - (H - R);
    return d <= 0 ? W : W - R + Math.sqrt(Math.max(0, R * R - d * d));
  };
  const pos = [], uv = [], isBack = [], index = [];
  for (const back of [0, 1]) {
    const base = pos.length / 3;
    for (const y of ys) for (let i = 0; i <= cols; i++) {
      const x = -half(y) + 2 * half(y) * i / cols;
      pos.push(x, y, back ? -0.0007 : 0.0007);
      uv.push(back ? 0.5 - x / w : x / w + 0.5, y / h + 0.5);
      isBack.push(back);
    }
    for (let j = 0; j < ys.length - 1; j++) for (let i = 0; i < cols; i++) {
      const a = base + j * (cols + 1) + i, b = a + 1, c = a + cols + 2, d = a + cols + 1;
      if (back) index.push(a, c, b, a, d, c);
      else index.push(a, b, c, a, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('isBack', new THREE.Float32BufferAttribute(isBack, 1));
  geo.setIndex(index);
  return geo;
}

const num = v => v.toFixed(6);

// Teaches the cards mesh of cards.js to show wear, without a single extra draw call.
// After cards.draw(list), call apply(list): an item with wear:{slot, bow} is one of your own cards.
export function createCardWear(THREE, cards, wear, { w, h, cols, rows }) {     // cols, rows: how finely cut
  const mesh = cards.mesh, max = mesh.instanceMatrix.count, old = mesh.geometry;
  const geo = sheetGeometry(THREE, w, h, cols, rows);
  for (const name of ['aCell', 'aBend', 'aGlow']) geo.setAttribute(name, old.getAttribute(name));
  const own = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2);      // map slot (-1: none), bow
  const folds = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
  for (let i = 0; i < max; i++) own.setX(i, -1);
  geo.setAttribute('aWear', own);
  geo.setAttribute('aCrease', folds);
  mesh.geometry = geo;
  old.dispose();

  const map = createWearMap(wear.slots);
  const texture = new THREE.DataTexture(map.data, map.width, map.height, THREE.RGBAFormat);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  // the lamp is taken as fixed to your view: upper left, a little towards you
  const uniforms = { wearMap: { value: texture }, wearLight: { value: new THREE.Vector3(-0.45, 0.75, 0.5).normalize() } };

  const fold = (k, i) => {
    const [sx, sy, len] = CORNERS[i];
    return `wearFold(transformed, position.xy, vec2(${num(sx * Math.SQRT1_2)}, ${num(sy * Math.SQRT1_2)}), ` +
      `vec2(${num(sx * w / 2)}, ${num(sy * h / 2)}), ${num(len / MAP_W * w * Math.SQRT1_2)}, aCrease.${k});`;
  };
  const material = mesh.material, before = material.onBeforeCompile;
  material.onBeforeCompile = (sh, renderer) => {
    before.call(material, sh, renderer);
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec2 aWear;
        attribute vec4 aCrease;
        varying vec3 vWearUv;
        varying vec3 vWearT, vWearB, vWearN, vWearView;
        void wearFold(inout vec3 at, vec2 flatAt, vec2 n, vec2 corner, float reach, float angle) {
          float d = dot(flatAt - corner, n) + reach;
          if (angle > 0.001 && d > 0.0) {
            at.xy -= n * d * (1.0 - cos(angle));
            at.z += d * sin(angle);
          }
        }`)
      // after the curl of a squeeze: the bow of the grip, then the bent corners
      .replace('#include <project_vertex>', `
        float across = position.x / ${num(w / 2)};
        transformed.z += aWear.y * (0.55 - across * across);
        ${['x', 'y', 'z', 'w'].map(fold).join('\n        ')}
        #include <project_vertex>
        mat3 toView = mat3(modelViewMatrix);
        #ifdef USE_INSTANCING
          toView = toView * mat3(instanceMatrix);
        #endif
        float faceSign = isBack > 0.5 ? -1.0 : 1.0;
        vWearT = toView * vec3(faceSign, 0.0, 0.0);
        vWearB = toView * vec3(0.0, 1.0, 0.0);
        vWearN = toView * vec3(0.0, 0.0, faceSign);
        vWearView = -mvPosition.xyz;
        vec2 wearAt = clamp(uv, vec2(0.004, 0.003), vec2(0.996, 0.997));
        vWearUv = vec3((isBack + wearAt.x) * 0.5, (max(aWear.x, 0.0) + wearAt.y) / ${wear.slots}.0, aWear.x);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D wearMap;
        uniform vec3 wearLight;
        varying vec3 vWearUv;
        varying vec3 vWearT, vWearB, vWearN, vWearView;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        if (vWearUv.z > -0.5) {
          vec4 worn = texture2D(wearMap, vWearUv.xy);
          if (worn.a < 0.5) discard;                                   // a hole: you see through it
          vec2 px = vec2(${num(0.6 / (MAP_W * 2))}, ${num(0.6 / (MAP_H * wear.slots))});
          float hx = texture2D(wearMap, vWearUv.xy + vec2(px.x, 0.0)).r - texture2D(wearMap, vWearUv.xy - vec2(px.x, 0.0)).r;
          float hy = texture2D(wearMap, vWearUv.xy + vec2(0.0, px.y)).r - texture2D(wearMap, vWearUv.xy - vec2(0.0, px.y)).r;
          vec3 flatN = normalize(vWearN);
          vec3 n = normalize(flatN - normalize(vWearT) * hx * 3.4 - normalize(vWearB) * hy * 3.4);
          // bare paper where the print has come off, a greasy dull patch where a pad has been
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.88, 0.76), worn.g * 0.92);
          diffuseColor.rgb *= 1.0 - worn.b * vec3(0.42, 0.5, 0.62);
          // the walls of a groove, lit or shaded by the lamp: they change as the card tilts
          float lit = dot(n, wearLight) - dot(flatN, wearLight);
          diffuseColor.rgb *= clamp(1.0 + lit * 1.3, 0.35, 1.3);
          float groove = clamp((0.5 - worn.r) * 2.2, 0.0, 1.0);
          diffuseColor.rgb *= 1.0 - groove * (1.0 - 0.45 * worn.g) * vec3(0.55, 0.62, 0.7);
          float relief = clamp(length(vec2(hx, hy)) * 4.0, 0.0, 1.0);
          vec3 halfway = normalize(wearLight + normalize(vWearView));
          diffuseColor.rgb += vec3(1.0, 0.86, 0.62) * relief * pow(max(dot(n, halfway), 0.0), 22.0) * 0.45 * (1.0 - worn.b * 0.7);
        }`);
  };
  material.customProgramCacheKey = () => 'lens-cards-wear';
  material.needsUpdate = true;

  const painted = Array(wear.slots).fill(-1);
  let next = 0;
  const paint = i => {
    painted[i] = wear.card(i).version;
    paintWear(wear.card(i), i, map);
    texture.needsUpdate = true;
  };
  return {
    texture, map,
    // force: paint everything now, however lately it was painted
    apply(list, force = false) {
      const now = performance.now(), due = [...painted.keys()].filter(i => painted[i] !== wear.card(i).version);
      if (due.length && (force || now >= next)) {
        // one card at a time, the longest waiting first, so that no frame pays for two
        due.sort((a, b) => painted[a] - painted[b]);
        (force ? due : due.slice(0, 1)).forEach(paint);
        next = now + (due.length > 1 && !force ? 0 : 66);
      }
      for (let i = 0, n = Math.min(list.length, max); i < n; i++) {
        const it = list[i].wear;
        if (!it) { own.setXY(i, -1, 0); folds.setXYZW(i, 0, 0, 0, 0); continue; }
        own.setXY(i, it.slot, it.bow || 0);
        folds.setXYZW(i, ...wear.card(it.slot).fold);
      }
      own.needsUpdate = true;
      folds.needsUpdate = true;
    }
  };
}

// ====================================================================== drawing: the claws

// What grows at each finger tip. finger: 0 thumb .. 4 little finger (MediaPipe tips 4, 8, 12, 16, 20); long, r: the
// claw's length and root radius in metres; drop: how far it hooks under. A rig with its own claws can use just this.
const claw = (long, r, drop) => finger => ({ finger, long, r, drop });
const SPECS = {
  badger: [claw(0.026, 0.0058, 0.012)(0), ...[1, 2, 3, 4].map(claw(0.046, 0.0072, 0.018))],
  bear: [claw(0.024, 0.0068, 0.014)(0), ...[1, 2, 3, 4].map(claw(0.038, 0.0086, 0.02))],
  fox: [1, 2, 3, 4].map(claw(0.033, 0.0052, 0.013)),
  raccoon: [0, 1, 2, 3, 4].map(claw(0.024, 0.0046, 0.016)),
  owl: [claw(0.034, 0.0075, 0.028)(0), ...[1, 2, 3].map(claw(0.054, 0.0084, 0.044))],
  walrus: [0, 1, 2, 3].map(claw(0.018, 0.0092, 0.006)),
  moose: [1, 2].map(claw(0.026, 0.0064, 0.008)),                 // the hard edges of a cloven hoof
  frog: [1, 2, 3, 4].map(claw(0, 0.0164, 0))                    // sticky pads
};
export const clawSpec = species => SPECS[species] || SPECS.badger;

const COLOURS = {                       // root, tip: pale tips, so that they read on black
  badger: ['#8d7f68', '#fff2d2'], bear: ['#5a4330', '#f0dcb0'], fox: ['#5c4034', '#f6e2bd'], raccoon: ['#4a4046', '#e8ded2'],
  owl: ['#2a2019', '#d8c59c'], walrus: ['#b5a178', '#fff2cc'], moose: ['#3a281a', '#c9a877'], frog: ['#5f7f2e', '#c5dd7c']
};
const SEG = 6;

// One hand's claws, in world space. set(tips, out): tips[finger] = {p, d, u}: the finger tip, the way the finger
// points and the way the back of the finger faces (unit vectors). A finger with no entry has no claw.
export function createClawMesh(THREE, species) {
  const spec = clawSpec(species), form = SPECIES[species]?.form;
  const pad = form === 'pad', blunt = form === 'flipper' || form === 'hoof', RING = pad ? 10 : 6;
  const per = (SEG + 1) * RING;
  const pos = new Float32Array(spec.length * per * 3), col = new Float32Array(spec.length * per * 3), index = [];
  for (let n = 0; n < spec.length; n++) for (let j = 0; j < SEG; j++) for (let i = 0; i < RING; i++) {
    const a = n * per + j * RING + i, b = n * per + j * RING + (i + 1) % RING, c = a + RING, d = b + RING;
    index.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(index);
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  mesh.frustumCulled = false;
  const [root, tip] = (COLOURS[species] || COLOURS.badger).map(c => new THREE.Color(c));
  const colour = new THREE.Color(), V = () => new THREE.Vector3();
  const lamp = V().set(0.25, 0.9, 0.3).normalize();
  const p = V(), t = V(), side = V(), v = V(), a = V(), b = V(), c = V(), d = V(), u = V();

  return {
    mesh,
    set(tips, out) {
      mesh.visible = out > 0.04;
      if (!mesh.visible) return;
      const grow = 0.3 + 0.7 * clamp(out);
      spec.forEach((s, n) => {
        const at = tips[s.finger];
        if (at) {
          d.copy(at.d).normalize();
          u.copy(at.u).normalize();
          a.copy(at.p).addScaledVector(u, 0.002).addScaledVector(d, -0.004);
          b.copy(at.p).addScaledVector(d, s.long * 0.55).addScaledVector(u, s.long * 0.24);
          c.copy(at.p).addScaledVector(d, s.long).addScaledVector(u, -s.drop);
        }
        for (let j = 0; j <= SEG; j++) {
          const k = j / SEG;
          let r = 0;
          if (!at) p.set(0, 0, 0);
          else if (pad) {
            // a sticky toe pad that swells: a flat round blob
            const phi = (k - 0.5) * Math.PI;
            r = s.r * (0.85 + 0.3 * out) * Math.cos(phi);
            p.copy(at.p).addScaledVector(u, Math.sin(phi) * s.r * 0.82);
            t.copy(u);
          } else {
            const w0 = (1 - k) * (1 - k), w1 = 2 * k * (1 - k), w2 = k * k;
            p.set(a.x * w0 + b.x * w1 + c.x * w2, a.y * w0 + b.y * w1 + c.y * w2, a.z * w0 + b.z * w1 + c.z * w2);
            // sharp claws grow out; hooves and flippers slide their blunt edge forward
            if (blunt) p.addScaledVector(d, (out - 1) * 0.02);
            else p.sub(a).multiplyScalar(grow).add(a);
            t.set(b.x - a.x + (c.x - 2 * b.x + a.x) * k, b.y - a.y + (c.y - 2 * b.y + a.y) * k, b.z - a.z + (c.z - 2 * b.z + a.z) * k).normalize();
            r = s.r * (blunt ? Math.sin(Math.PI * (0.12 + 0.76 * k)) * (0.5 + 0.5 * out) : (1 - k * 0.93) * (0.6 + 0.4 * out));
          }
          side.crossVectors(t, pad || Math.abs(t.dot(u)) > 0.95 ? d : u).normalize();
          v.crossVectors(t, side).normalize();
          for (let i = 0; i < RING; i++) {
            const ang = i / RING * Math.PI * 2, cs = Math.cos(ang), sn = Math.sin(ang);
            const nx = side.x * cs + v.x * sn, ny = side.y * cs + v.y * sn, nz = side.z * cs + v.z * sn;
            const o = (n * per + j * RING + i) * 3;
            pos[o] = p.x + nx * r; pos[o + 1] = p.y + ny * r; pos[o + 2] = p.z + nz * r;
            const facing = Math.max(0, nx * lamp.x + ny * lamp.y + nz * lamp.z);
            colour.copy(root).lerp(tip, pad ? 0.7 * facing ** 6 : k).multiplyScalar(0.55 + (pad ? 0.4 : 0.6) * facing);
            if (facing > 0.93) colour.lerp(tip, 0.6);                   // the glint along the top of a claw
            col[o] = colour.r; col[o + 1] = colour.g; col[o + 2] = colour.b;
          }
        }
      });
      geo.attributes.position.needsUpdate = true;
      geo.attributes.color.needsUpdate = true;
    },
    dispose() { mesh.removeFromParent(); geo.dispose(); mesh.material.dispose(); }
  };
}
