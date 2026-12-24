// The shape of the casino table, who sits where at 6 and 9 seats, and the view from your chair. No three.js in here,
// so that table.js, chipstacks.js, dealer.js, scene.js, physics.js and tests can all share it.
// tools/make_table_textures.py keeps the same numbers.
//
// A real card room's table seen from your own chair: a wide oval, its long side running left to right, the dealer in
// the middle of the far side, you in the middle of the near side, everybody else pulled up to the rail between.

// a: half its length (left to right), d: half its depth, z: where its middle lies, n: how square its ends are.
// b: how far it reaches towards you. Your own edge, z = b, is where js/hands.js expects your side of the table.
export const TABLE = { top: 0.75, a: 1.08, b: 1.12, d: 0.78, z: 0.34, n: 2.6, rail: 0.084, track: 0.034, railHeight: 0.043 };
export const FELT_INSET = TABLE.rail + TABLE.track;
const FAR = TABLE.z - TABLE.d;                                  // the far edge
// the dealer's chip tray, let into the far edge in front of him: across, and from the edge towards you
export const TRAY = { x0: -0.135, x1: 0.135, z0: FAR + 0.012, z1: FAR + 0.122, grooves: 5 };
// where the dealer sits (like a seat: the spot by the table edge, and the way he faces)
export const DEALER = { x: 0, z: FAR - 0.035, face: 0 };
// dead cards go here, in front of the dealer
export const MUCK_SPOT = [-0.062, FAR + 0.2];
export const BURN_SPOT = [0.066, FAR + 0.19];                 // burnt cards lie crosswise beside it
export const DEALER_SCALE = 0.64;
export const POT_SPOT = [0, 0.116];                            // between its amount and the shared cards
// the shared cards: middle of the table, leaning back towards your eyes, each about 43 x 60 pixels; gap: between two
export const BOARD = { z: 0.43, size: 1.75, tilt: 0.6, gap: 0.004 };
// the brass line round them: half its width, and how far it reaches past their middle away from you and towards you
export const BOARD_FRAME = { x: 0.548, far: 0.245, near: 0.142 };

// the view from your chair (scene.js camera): behind and above it, looking down at 50 degrees. lift moves the whole
// picture down the screen, in pixels of 600.
// The bottom 66 pixels belong to the row of big buttons, the top 32 to the status line.
export const VIEW = { fov: 48, eye: [0, 3.316, 2.493], aim: [0, 0.75, 0.34], lift: -10 };

// words on the screen: a name plate's size at 6 and at 9 seats, the pot's amount and where it goes
export const PLATE = { 6: [116, 60], 9: [98, 60] };
export const PAW_OUT = 0.12;   // metres: beside your cards your paw lies this far out, clear of the flat copy of them
export const PLATE_GAP = 15;                       // pixels; heads bob and lean up to this far while they play
export const POT_PLATE = [92, 22];
export const POT_LABEL = [0, 0.75, -0.08];                    // over the pot's chips
// the amount in print at the foot of every bet: its width for so many figures, its height, and how far below the
// middle of the bet it starts
export const BET_PLATE = { w: n => 12 + 7 * String(n).length, h: 16, down: 4 };
// your betting spot on your turn: a brass ring this wide (metres), and the price under it (pixels; the room kept
// for it is as wide as its longest words are drawn, "Raise to 12000": 103)
export const BET_RING = 0.056, PRICE_PLATE = { w: 104, h: 15, down: 11 };
// your two cards again, flat and always readable, in the gap between the two players beside you: the pair, then the
// name of your hand under them. For a right paw they are left of the arm; for a left paw all of it is mirrored.
export const COPY = { x: 206, y: 428, card: [56, 78], gap: 4, name: { y: 508, h: 22, w: 188 } };
export const copyBoxes = (left = false) => {
  const w = COPY.card[0] * 2 + COPY.gap, flip = b => left ? { ...b, x: 600 - b.x - b.w } : b;
  return { cards: flip({ x: COPY.x, y: COPY.y, w, h: COPY.card[1] }), name: flip({ x: COPY.x, y: COPY.name.y, w: COPY.name.w, h: COPY.name.h }) };
};
// the end of a hand, in the middle of the table over the shared cards: the headline, then the winning five
export const SPOT = { line: { x: 120, y: 216, w: 360, h: 32 }, cards: { x: 162, y: 253, w: 276, h: 74 } };

const TAU = Math.PI * 2;
const spow = (v, p) => Math.sign(v) * Math.abs(v) ** p;
const pointAt = t => [TABLE.a * spow(Math.cos(t), 2 / TABLE.n), TABLE.z + TABLE.d * spow(Math.sin(t), 2 / TABLE.n)];

// the spot on the outer edge at angle t, and the way out from there
export function frameAt(t) {
  const p = pointAt(t), q = pointAt(t - 0.004), r = pointAt(t + 0.004);
  const dx = r[0] - q[0], dz = r[1] - q[1], l = Math.hypot(dx, dz) || 1;
  return { x: p[0], z: p[1], nx: dz / l, nz: -dx / l, tx: dx / l, tz: dz / l };
}

/** Points [[x, z]] round the table, pulled in by `inset` metres from the outer edge (FELT_INSET: where felt ends). */
export function tableOutline(inset = 0, count = 120) {
  return Array.from({ length: count }, (_, i) => {
    const f = frameAt(i / count * TAU - Math.PI / 2);
    return [f.x - f.nx * inset, f.z - f.nz * inset];
  });
}

/** Is a spot on the table, at least `margin` metres inside its outer edge? */
export function onTable(x, z, margin = 0) {
  return Math.abs(x / (TABLE.a - margin)) ** TABLE.n + Math.abs((z - TABLE.z) / (TABLE.d - margin)) ** TABLE.n <= 1;
}
/** Is a spot on the felt, at least `margin` metres inside its edge? */
export const onFelt = (x, z, margin = 0) => onTable(x, z, FELT_INSET + margin);

// the angle of the point of the far side at this x
export const farAngleAt = x => -Math.acos(spow(x / TABLE.a, TABLE.n / 2));

// ---------------------------------------------------------------- who sits where, at 6 or 9 seats

// how big the others are drawn, and their chip columns side by side
export const PUPPET_SCALE = { 6: 0.62, 9: 0.565 };
export const STACK_COLS = { 6: 2, 9: 2 };
export const BET_COLS = 2, POT_COLS = 3, YOUR_COLS = 3;
// the most chips one pile is drawn with: more money means fewer, bigger chips, not towers
export const PILE_CAP = { rack: 14, bet: 6, stack: 24, pot: 24 };
export const BUTTON_SCALE = 1.6;                               // the round Dealer and blind buttons, against a chip
export const YOUR_CARD = 1.05;                                // how big your own cards lie
export const DOWN_CARD = 0.66;                                // how big the others' cards lie, face down
// A hand turned up: about two thirds the size of the shared cards, so that the two never read as one row, the pair
// overlapping a little. SHOWN_SPREAD: each card's middle from the pair's, at size 1.
export const SHOWN_CARD = 0.8, YOUR_SHOWN = 1.0, SHOWN_SPREAD = 0.048;

const TOP = TABLE.top;
const TUCK = 0.012;                                      // how far inside the table's edge a sitter's own spot is
const YOU = { at: [0, 1.1], face: Math.PI, cards: [0, 0.889], show: [0, 0.889], stack: [-0.21, 0.868], bet: [0, 0.63], button: [0.272, 0.862],
  felt: [0.17, 0.76] };                                  // bare felt beside your cards, where you knock

// The seats on your left, from the nearest to the farthest. t: where along the rail, in degrees from the middle of
// your side round to the left (180: the dealer). turn: how far they turn from the table towards you, in degrees.
// Then, in metres on the table, where their cards, chips, round button and shown hand lie, and the middle of their
// name plate in pixels of the screen (wide: narrower than the others, to stand over its own player). onHead: that
// plate comes down to PLATE_GAP over its own player's head, however tall their hat (never higher than `plate`);
// centred: and stands over the middle of that head; armsUp: {head: pixels} more room for a head that throws its arms
// that much higher than its hat when it wins. The right side mirrors the left; at six RIGHT has seats of its own. Every bet leaves room for its amount in print under it.
const NEAR = { t: 30, turn: 12 }, END = { t: 86, turn: 5 };
const LEFT = {
  6: [
    { ...NEAR, cards: [-0.452, 0.756], stack: [-0.756, 0.624], bet: [-0.587, 0.538], button: [-0.316, 0.714], show: [-0.456, 0.725], plate: [61, 501] },
    { ...END, onHead: true, cards: [-0.831, 0.424], stack: [-0.808, 0.198], bet: [-0.674, 0.305], button: [-0.714, 0.518], show: [-0.802, 0.411], plate: [59, 157] },
    { t: 150, turn: 0, onHead: true, centred: true, cards: [-0.572, -0.14], stack: [-0.366, -0.163], bet: [-0.484, -0.005], button: [-0.666, 0.063], show: [-0.552, -0.039], plate: [180, 63] }
  ],
  9: [
    { ...NEAR, cards: [-0.493, 0.759], stack: [-0.732, 0.638], bet: [-0.586, 0.542], button: [-0.354, 0.727], show: [-0.501, 0.725], plate: [52, 501] },
    { ...END, onHead: true, cards: [-0.822, 0.421], stack: [-0.81, 0.204], bet: [-0.663, 0.308], button: [-0.709, 0.519], show: [-0.805, 0.412], plate: [50, 170] },
    { t: 142, turn: 0, cards: [-0.765, -0.037], stack: [-0.624, -0.102], bet: [-0.538, -0.003], button: [-0.686, 0.122], show: [-0.767, 0.007], plate: [145, 63], wide: 82 },
    { t: 164.1, turn: 0, cards: [-0.41, -0.159], stack: [-0.276, -0.207], bet: [-0.313, -0.006], button: [-0.168, -0.269], show: [-0.427, -0.108], plate: [229, 63], wide: 82 }
  ]
};
const RIGHT = {
  6: [
    { t: 150, turn: 0, onHead: true, centred: true, cards: [0.569, -0.139], stack: [0.377, -0.158], bet: [0.471, -0.004], button: [0.645, 0.08], show: [0.557, -0.034], plate: [420, 63] },
    { t: 58, turn: 12, onHead: true, armsUp: { 3: 11 }, cards: [0.765, 0.579], stack: [0.819, 0.353], bet: [0.655, 0.367], button: [0.594, 0.62], show: [0.734, 0.589], plate: [541, 212] }
  ]
};

/**
 * Places for every seat of a table of 6 or 9, counted from you and going round from your left (clockwise):
 * [{at, face, cards, show, stack, bet, button, head: [x, y, z], plate: [x, y], wide?}] (you have no plate).
 * `head` is where the middle of the puppet's head is in the world (you have none).
 */
export function seatPlaces(seats = 6) {
  const n = seats > 6 ? 9 : 6, scale = PUPPET_SCALE[n];
  const mirror = s => ({ ...Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Array.isArray(v) ? [-v[0], v[1]] : v])),
    plate: [600 - s.plate[0], s.plate[1]] });
  const side = (list, s) => list.map(({ t, turn, ...spot }) => {
    // pulled up to the table: the belly at the rail, the paws on it
    const f = frameAt((90 + s * t) * Math.PI / 180), x = f.x - f.nx * TUCK, z = f.z - f.nz * TUCK;
    const face = Math.atan2(-f.nx, -f.nz) + s * -turn * Math.PI / 180;
    const fx = Math.sin(face), fz = Math.cos(face);
    return { ...spot, at: [x, z], face, head: [x - fx * 0.13 * scale, TOP + 0.43 * scale, z - fz * 0.13 * scale] };
  });
  return [{ ...YOU }, ...side(LEFT[n], 1), ...side(RIGHT[n] || LEFT[n].map(mirror).reverse(), -1)];
}

// ---------------------------------------------------------------- is anything in the way of anything else?

/** A name plate's size: [w, h]. */
export const plateSize = (seats, place) => { const [w, h] = PLATE[seats > 6 ? 9 : 6]; return [place?.wide || w, h]; };

/** The outline round some points of the screen: the corners of the smallest shape without dents that holds them all. */
export function outlineOf(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const half = list => {
    const out = [];
    for (const q of list) {
      while (out.length > 1) {
        const [a, b] = out.slice(-2);
        if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(q);
    }
    return out.slice(0, -1);
  };
  return [...half(p), ...half(p.reverse())];
}

// Do two outlines come closer than `gap`? They do not if some line can be drawn between them.
function meet(a, b, gap) {
  for (const shape of [a, b]) {
    for (let i = 0; i < shape.length; i++) {
      const [x0, y0] = shape[i], [x1, y1] = shape[(i + 1) % shape.length];
      const l = Math.hypot(x1 - x0, y1 - y0);
      if (!l) continue;
      const nx = (y1 - y0) / l, ny = (x0 - x1) / l;
      const along = list => list.map(([x, y]) => x * nx + y * ny);
      const pa = along(a), pb = along(b);
      if (Math.max(...pa) + gap <= Math.min(...pb) || Math.max(...pb) + gap <= Math.min(...pa)) return false;
    }
  }
  return true;
}
const corners = b => [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];

/**
 * Every pair of screen boxes that touch or cross: boxes [{name, of, x, y, w, h, outline?}] in pixels of 600, closer than `gap`.
 * Things with an `outline` (outlineOf) are judged by that: a player leaning over a rail does not fill the box round him.
 * Cards in a player's paws ('held') may lie over that player's own body.
 * Boxes that share `of` are parts of one thing and may lie over each other; so may shown cards over
 * a bet, since the bets are in the pot before any hand is shown. Legs and chairs may crowd one another under the
 * table's edge, and a chair counts only where it stands in front of somebody else (its `z` is nearer you).
 * -> [[name, name, across, down]]
 */
export function touching(boxes, gap = 1) {
  const found = [];
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => {
    if (a.of === b.of || (a.name.startsWith('shown') && b.name.startsWith('bet')) || (b.name.startsWith('shown') && a.name.startsWith('bet'))) return;
    // cards held up in a player's paws are in front of that player's own body, legs and chair, never their head; the
    // two beside you hold theirs beyond their head, seen from your chair
    const holds = (h, o) => h.name.startsWith('held') && o.of.slice(1) === h.of.slice(1) &&
      (/^(body|legs|chair)/.test(o.name) || (/^head/.test(o.name) && h.z < o.z - 0.05));
    if (holds(a, b) || holds(b, a)) return;
    if (/^(legs|chair)/.test(a.name) && /^(legs|chair)/.test(b.name)) return;
    const chair = a.name.startsWith('chair') ? a : b.name.startsWith('chair') ? b : null;
    if (chair) {
      const other = chair === a ? b : a;
      if (!/^(head|body|legs)/.test(other.name) || other.of.slice(1) === chair.of.slice(1) || chair.z <= other.z) return;
    }
    const across = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + gap;
    const down = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + gap;
    if (across > 0 && down > 0 && (!(a.outline || b.outline) || meet(a.outline || corners(a), b.outline || corners(b), gap))) found.push([a.name, b.name, Math.round(across), Math.round(down)]);
  }));
  return found;
}
