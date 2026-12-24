// Chips: any amount as casino denominations, laid out as a player would stack it, drawn as instanced meshes.
// Two rules, both held by test/chipstacks.test.mjs:
//   * what is drawn adds up to the amount, to the chip, however big it is (nothing is ever cut off);
//   * the number of chips follows the money (about one per CHIP_PER, up to CHIP_CAP), so big stacks look big.
//
//   breakdown(2000)                -> chips of each of DENOMS, adding up to 2000
//   pileSlots({key:'stack0', value, x, y, z, face?}) -> [{x, y, z, row, turn, base}]  row = index into DENOMS
//   createChips(max)               -> {mesh, draw(piles, button, single)}   same calls as cards.js createChips
import * as THREE from 'three';
import { onFelt, BUTTON_SCALE } from './tableshape.js';

export const DENOMS = [1, 5, 25, 100, 500, 1000];
// casino colours: [body, edge spots]
export const CHIP_COLORS = {
  1: ['#ebe6d8', '#2f4a86'], 5: ['#bb2231', '#f5ecd8'], 25: ['#21824c', '#f5ecd8'],
  100: ['#34302c', '#f5ecd8'], 500: ['#6c3596', '#f5ecd8'], 1000: ['#e3ab26', '#3a2410']
};
export const CHIP_R = 0.027, CHIP_H = 0.0094;                // small enough that nine seats of stacks and bets never touch
export const BUTTON_ROW = DENOMS.length;                    // the dealer button's row in the chip picture
const ROWS = DENOMS.length + 1;
const GAP = CHIP_R * 2 + 0.0036;                            // centre to centre of neighbouring columns

// ---------------------------------------------------------------- how many of each

// How many chips an amount should look like: about one for every 40, up to a cap, so that the height of a stack
// follows the money. Exactness comes first: an amount that cannot be made with that many takes the nearest count
// that can (a chip or two more or less, as where four greens colour up to a black), and never fewer than the least.
export const CHIP_PER = 40, CHIP_CAP = 80;
const HANDFUL = 6;

/** The fewest chips that make this amount. */
export function fewestChips(amount) {
  let left = Math.max(0, Math.round(Number(amount) || 0)), n = 0;
  for (let i = DENOMS.length - 1; i >= 0; i--) { n += Math.floor(left / DENOMS[i]); left %= DENOMS[i]; }
  return n;
}

// (y, p) steps away from the preferred mix, nearest first
const STEPS = [];
for (let dy = -40; dy <= 40; dy++) for (let dp = -40; dp <= 40; dp++) STEPS.push([dy, dp, 3 * Math.abs(dy) + 2 * Math.abs(dp)]);
STEPS.sort((a, b) => a[2] - b[2]);

/**
 * Exactly n chips worth exactly v -> [whites, reds, greens, blacks, purples, yellows], or null if there is no way.
 * Since w + r + g + b + p + y = n, what is left to place is v - n = 4r + 24g + 99b + 499p + 999y.
 */
function mix(v, n) {
  if (!v) return n ? null : [0, 0, 0, 0, 0, 0];
  if (n < 1 || n > v) return null;
  const spare = v - n;
  // what a player likes to have in front of him: some change, then the big money
  const w0 = v % 5 + (v >= 1000 ? 5 : 0), r0 = Math.min(10, v / 12), g0 = Math.min(10, v / 80);
  const m = Math.max(0, Math.round(n - w0 - r0 - g0)), big = Math.max(0, v - w0 - 5 * r0 - 25 * g0);
  let y0 = 0, p0 = 0, b0 = 0;
  const each = m ? big / m : Infinity;
  if (each <= 100) b0 = Math.floor(big / 100);
  else if (each <= 500) { p0 = Math.round((big - 100 * m) / 400); b0 = m - p0; }
  else if (each <= 1000) { y0 = Math.round((big - 500 * m) / 500); p0 = m - y0; }
  else { y0 = Math.floor(big / 1000); p0 = Math.floor(big % 1000 / 500); b0 = Math.floor(big % 500 / 100); }

  let best = null, bestScore = Infinity, reach = Infinity;
  for (const [dy, dp, cost] of STEPS) {
    if (cost > reach) break;
    const y = y0 + dy, p = p0 + dp;
    if (y < 0 || p < 0) continue;
    const e = spare - 999 * y - 499 * p, s = n - y - p;    // left to place, and the chips left to place it with
    if (e < 0 || s < 0) continue;
    const lo = Math.max(0, Math.ceil((e - 24 * s) / 75)), hi = Math.min(Math.floor(e / 99), s);
    const res = (3 * e) % 4;                               // the blacks must leave a multiple of four
    const first = lo + (res - lo % 4 + 4) % 4;
    if (first > hi) continue;
    const last = first + Math.floor((hi - first) / 4) * 4;
    const near = first + 4 * Math.max(0, Math.min((last - first) / 4, Math.round((b0 - first) / 4)));
    for (let k = -4; k <= 4; k++) {
      const b = near + 4 * k;
      if (b < first || b > last) continue;
      const quarter = (e - 99 * b) / 4, t = s - b;          // 6g + r = quarter, and g + r + w = t
      const gLo = Math.max(0, Math.ceil((quarter - t) / 5)), gHi = Math.floor(quarter / 6);
      if (gLo > gHi) continue;
      for (const aim of [Math.round((w0 - t + quarter) / 5), Math.round((quarter - r0) / 6), Math.round(g0)]) {
        const g = Math.max(gLo, Math.min(gHi, aim));
        const r = quarter - 6 * g, w = t - g - r;
        const score = 2 * Math.abs(w - w0) + Math.abs(r - r0) + Math.abs(g - g0) + 1.5 * Math.abs(b - b0) +
          3 * Math.abs(p - p0) + 4 * Math.abs(y - y0);
        if (score < bestScore) { bestScore = score; best = [w, r, g, b, p, y]; }
      }
    }
    if (best && reach === Infinity) reach = cost + 4;      // look a little further for a tidier mix
  }
  return best;
}

// Mixes, worked out once.
const mixes = new Map();

function solve(amount, cap = CHIP_CAP) {
  const v = Math.max(0, Math.round(Number(amount) || 0)), key = v + '/' + cap;
  let got = mixes.get(key);
  if (got) return got;
  // (a small amount keeps a handful of change, so that 95 does not stand taller than 110)
  const least = fewestChips(v), want = Math.max(least, Math.min(cap, Math.round(v / CHIP_PER)), Math.min(HANDFUL, Math.floor(v / 5)));
  // the count wanted, or one or two more (a short stack), or one or two fewer; further off only if need be
  const near = d => (want + d >= least ? mix(v, want + d) : null);
  for (const d of [0, 1, 2, -1, -2]) if ((got = near(d))) break;
  for (let d = 3; !got && d <= v; d++) got = near(d) || near(-d);
  got ||= [v, 0, 0, 0, 0, 0];                            // (whites: cannot happen, and still exact if it did)
  if (mixes.size > 4000) mixes.clear();
  mixes.set(key, got);
  return got;
}

/** How many chips show this amount. */
export const chipCount = amount => solve(amount).reduce((a, b) => a + b, 0);

/** Counts of each of DENOMS adding up exactly to the amount (whole chips; anything below 0 counts as 0). `cap`: a pile
 * with less room shows the same amount in fewer, bigger chips. */
export const breakdown = (amount, cap) => solve(amount, cap).slice();

export const valueOf = list => list.reduce((sum, n, i) => sum + n * DENOMS[i], 0);

// ---------------------------------------------------------------- where each lies

// cols: columns side by side; high: chips in a column before another is started; rows run towards the middle.
// tidy: one block of level columns, the big chips at the bottom and left, so that a seat's money reads as one stack and
// its bet as one pile, never as several. Without it every colour stands in columns of its own.
const SHAPES = {
  stack: { cols: 3, high: 8, rows: [0], tidy: true },    // yours
  rack: { cols: 2, high: 7, rows: [0], tidy: true },     // an opponent's stack
  bet: { cols: 2, high: 6, rows: [0], tidy: true },      // one pile, its amount in print beside it (js/ui.js)
  pot: { cols: 3, high: 8, rows: [0], tidy: true },
  loose: { cols: 3, high: 10, rows: [0, 1, -1] }
};
const shapeOf = pile => SHAPES[pile.kind] || SHAPES[/^(stack|rack|bet|pot)/.exec(pile.key || '')?.[1]] || SHAPES.loose;

const hash = text => { let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619); return h >>> 0; };
const noise = (a, b, c) => { const v = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453; return v - Math.floor(v); };

// One list for each column: the chips from the bottom up, each as its row in DENOMS. Biggest denominations first.
function columnsFor(list, high, tidy = false) {
  const out = [];
  if (tidy) {
    const all = [];
    for (let row = DENOMS.length - 1; row >= 0; row--) for (let i = 0; i < list[row]; i++) all.push(row);
    const k = Math.ceil(all.length / high), n = Math.ceil(all.length / k);
    for (let i = 0; i < all.length; i += n) out.push(all.slice(i, i + n));
    return out;
  }
  for (let row = DENOMS.length - 1; row >= 0; row--) {
    const n = list[row];
    if (!n) continue;
    const k = Math.ceil(n / high);
    for (let i = 0; i < k; i++) out.push(Array(Math.floor(n / k) + (i < n % k ? 1 : 0)).fill(row));
  }
  return out;
}

// Move a whole pile towards the middle until every column stands on the felt.
function ontoFelt(x, z, places) {
  const d = Math.hypot(x, z) || 1;
  let dx = 0, dz = 0;
  for (let i = 0; i < 40 && places.some(([px, pz]) => !onFelt(x + dx + px, z + dz + pz, CHIP_R + 0.003)); i++) {
    dx -= x / d * 0.006;
    dz -= z / d * 0.006;
  }
  return [dx, dz];
}

/**
 * Every chip of a pile, column by column from the bottom: [{x, y, z, row, turn, base}].
 * pile: {value, x, y, z, key?, kind?: 'stack'|'rack'|'bet'|'pot', face?, cols?} and, as in cards.js, {spots?, high?, offset?}.
 * `top` marks the chip on top of its column: the only one whose face can be seen.
 * face is the way the owner looks (radians); left out, the pile faces the middle of the table.
 */
export function pileSlots(pile, out = []) {
  const shape = shapeOf(pile), have = breakdown(pile.value, pile.cap);
  // spots and high come from the old layout's callers; a pile with more chips than they hold just grows
  const cols = pile.cols || shape.cols, most = pile.spots ? pile.spots.length : cols * shape.rows.length;
  const tidy = !!shape.tidy && !pile.spots, tallest = tidy ? have.reduce((a, b) => a + b, 0) : Math.max(...have);
  let high = Math.max(pile.high || 0, shape.high), list = columnsFor(have, high, tidy);
  while (list.length > most && high < tallest) list = columnsFor(have, high = Math.ceil(high * (tidy ? 1.05 : 1.15)), tidy);
  if (!list.length) return out;

  const face = pile.face ?? Math.atan2(-(pile.x || 0), -(pile.z || 0));
  const fx = Math.sin(face), fz = Math.cos(face);          // forward, towards the middle
  const places = [];
  if (pile.spots) {
    for (let i = 0; i < list.length; i++) {                // too few spots for every colour: start another row behind
      const [dx, dz] = pile.spots[i % pile.spots.length];
      places.push([dx * CHIP_R / 0.026, dz * CHIP_R / 0.026 + GAP * Math.floor(i / pile.spots.length)]);
    }
  } else {
    const rows = Math.min(shape.rows.length, Math.ceil(list.length / cols));
    const lanes = shape.rows.slice(0, rows).sort((a, b) => b - a);          // the front row is filled first
    const per = Math.ceil(list.length / rows);
    lanes.forEach((lane, r) => {
      const n = Math.min(per, list.length - r * per);
      for (let i = 0; i < n; i++) {
        const side = (i - (n - 1) / 2) * GAP;
        places.push([fx * lane * GAP + fz * side, fz * lane * GAP - fx * side]);
      }
    });
  }
  const [sx, sz] = pile.moving || pile.spots ? STILL : ontoFelt(pile.x, pile.z, places.slice(0, list.length));

  const seed = hash(String(pile.key || 'pile'));
  list.forEach((column, spot) => {
    const [dx, dz] = places[spot], n = column.length;
    // no two columns sit quite square, and here and there a chip is out of line
    const lx = (noise(seed % 977, spot, 1) - 0.5) * 0.0024, lz = (noise(seed % 977, spot, 2) - 0.5) * 0.0024;
    for (let k = 0; k < n; k++) {
      const a = noise(seed % 1013 + k, spot, 3), b = noise(seed % 1013 + k, spot, 4), c = noise(seed % 1013 + k, spot, 5);
      const nudge = c > 0.86 ? 0.005 : 0.0018;
      const [ox, oy, oz] = pile.offset ? pile.offset(spot, k) : STILL;
      out.push({
        x: pile.x + sx + dx + lx + (a - 0.5) * nudge + ox,
        y: pile.y + CHIP_H * (k + 0.5) + oy,
        z: pile.z + (pile.moving || pile.spots ? 0 : sz) + dz + lz + (b - 0.5) * nudge + oz,
        row: column[k], turn: noise(seed % 733, spot * 31 + k, 6) * Math.PI * 2, base: k === 0, top: k === n - 1
      });
    }
  });
  return out;
}
const STILL = [0, 0, 0];

/** Contact shadows under the columns of these chips, for table.js createContactShadows(). */
export function chipShadows(slots, top, out = []) {
  for (const s of slots) if (s.base) out.push({ x: s.x + 0.003, z: s.z + 0.004, y: top, sx: CHIP_R * 3.1, sz: CHIP_R * 3.1 });
  return out;
}

// ---------------------------------------------------------------- the picture on them

const TILE = 128, ATLAS_W = 1024, EDGE_FROM = TILE / ATLAS_W, TAU = Math.PI * 2;

function chipFace(g, value, base, spot) {
  const R = TILE / 2;
  g.fillStyle = base; g.fillRect(-R, -R, TILE, TILE);
  // six inlaid edge spots, each split by two fine lines
  for (let i = 0; i < 6; i++) {
    const a = i * TAU / 6;
    g.fillStyle = spot;
    g.beginPath(); g.arc(0, 0, R + 1, a - 0.23, a + 0.23); g.arc(0, 0, R * 0.73, a + 0.23, a - 0.23, true); g.fill();
    g.strokeStyle = base; g.lineWidth = 2.6;
    for (const d of [-0.082, 0.082]) {
      g.beginPath(); g.moveTo(Math.cos(a + d) * R * 0.72, Math.sin(a + d) * R * 0.72); g.lineTo(Math.cos(a + d) * R, Math.sin(a + d) * R); g.stroke();
    }
  }
  // moulded ring of dashes between the spots
  g.strokeStyle = spot; g.lineWidth = 3.2; g.globalAlpha = 0.75;
  for (let i = 0; i < 6; i++) {
    for (let j = -1; j <= 1; j++) {
      const a = (i + 0.5) * TAU / 6 + j * 0.2;
      g.beginPath(); g.arc(0, 0, R * 0.83, a - 0.055, a + 0.055); g.stroke();
    }
  }
  g.globalAlpha = 1;
  // the printed inlay with the value, as large as the chip allows
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.beginPath(); g.arc(0, 1.5, R * 0.68, 0, TAU); g.fill();
  g.fillStyle = '#f4ecd6'; g.beginPath(); g.arc(0, 0, R * 0.66, 0, TAU); g.fill();
  g.strokeStyle = '#c29a50'; g.lineWidth = 1.6; g.beginPath(); g.arc(0, 0, R * 0.6, 0, TAU); g.stroke();
  const label = value >= 1000 ? value / 1000 + 'K' : String(value);
  g.fillStyle = value === 1 ? spot : value === 1000 ? '#86590a' : value === 100 ? '#1c1714' : base;
  g.font = `900 ${label.length > 2 ? 38 : 52}px Arial Narrow, Arial, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, 0, 3);
  // the clay catches the lamp on one side and shades away on the other
  const lit = g.createLinearGradient(-R, -R, R, R);
  lit.addColorStop(0, 'rgba(255,246,222,0.2)'); lit.addColorStop(0.45, 'rgba(255,246,222,0)'); lit.addColorStop(1, 'rgba(20,8,0,0.2)');
  g.fillStyle = lit; g.fillRect(-R, -R, TILE, TILE);
}

function chipEdge(g, base, spot) {
  const x0 = TILE, w = ATLAS_W - TILE;
  g.fillStyle = base; g.fillRect(x0, 0, w, TILE);
  for (let i = 0; i <= 6; i++) {
    const c = x0 + w * i / 6, half = w / 6 * 0.23;
    g.fillStyle = spot;
    const a = Math.max(x0, c - half), b = Math.min(ATLAS_W, c + half);
    g.fillRect(a, 0, b - a, TILE);
    g.fillStyle = base;
    for (const d of [-half * 0.36, half * 0.36]) if (c + d > x0 && c + d < ATLAS_W) g.fillRect(c + d - 3, 0, 6, TILE);
  }
  // rounded clay: dark seams top and bottom so that each chip in a stack reads on its own
  const shade = g.createLinearGradient(0, 0, 0, TILE);
  shade.addColorStop(0, 'rgba(255,240,210,0.34)');
  shade.addColorStop(0.16, 'rgba(255,240,210,0.08)');
  shade.addColorStop(0.62, 'rgba(20,8,0,0.02)');
  shade.addColorStop(0.82, 'rgba(20,8,0,0.3)');
  shade.addColorStop(0.9, 'rgba(14,6,0,0.82)');
  shade.addColorStop(1, 'rgba(14,6,0,0.9)');
  g.fillStyle = shade; g.fillRect(x0, 0, w, TILE);
}

function chipPicture() {
  const cv = document.createElement('canvas');
  cv.width = ATLAS_W; cv.height = TILE * ROWS;
  const g = cv.getContext('2d');
  DENOMS.forEach((value, row) => {
    const [base, spot] = CHIP_COLORS[value];
    g.save(); g.translate(0, row * TILE);
    g.save(); g.beginPath(); g.rect(0, 0, TILE, TILE); g.clip(); g.translate(TILE / 2, TILE / 2); chipFace(g, value, base, spot); g.restore();
    chipEdge(g, base, spot);
    g.restore();
  });
  // the dealer button: an ivory puck with a brass ring
  g.save(); g.translate(0, BUTTON_ROW * TILE);
  g.fillStyle = '#efe6cc'; g.fillRect(0, 0, ATLAS_W, TILE);
  g.fillStyle = '#b88c3c'; g.fillRect(TILE, TILE * 0.38, ATLAS_W - TILE, TILE * 0.22);
  g.fillStyle = 'rgba(30,14,0,0.55)'; g.fillRect(TILE, TILE * 0.9, ATLAS_W - TILE, TILE * 0.1);
  g.translate(TILE / 2, TILE / 2);
  g.strokeStyle = '#b88c3c'; g.lineWidth = 7; g.beginPath(); g.arc(0, 0, TILE * 0.43, 0, TAU); g.stroke();
  g.fillStyle = '#3d2314'; g.font = '900 27px Arial Narrow, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('DEALER', 0, 2, TILE * 0.78);
  g.restore();
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// ---------------------------------------------------------------- the mesh

/**
 * One chip: flat faces, a straight edge and a small bevel on top, which shows the spots wrapping over.
 * buried: a chip with another on top of it, where only the edge can be seen (24 triangles instead of 72).
 */
export function chipGeometry(seg = 12, buried = false) {
  const pos = [], nor = [], uv = [];
  const H = CHIP_H / 2, B = 0.0016, rows = ROWS;
  const face = (a, rho) => [(TILE / 2 + Math.cos(a) * rho * TILE / 2) / ATLAS_W, 1 - (TILE / 2 + Math.sin(a) * rho * TILE / 2) / (TILE * rows)];
  const edge = (i, top) => [EDGE_FROM + (1 - EDGE_FROM) * i / seg, 1 - (top ? 0.004 : 0.996) / rows];
  const vert = (a, r, y, n, t) => {
    pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
    nor.push(Math.cos(a) * n[0], n[1], Math.sin(a) * n[0]);
    uv.push(...t);
  };
  const flat = (y, ny, t) => { pos.push(0, y, 0); nor.push(0, ny, 0); uv.push(...t); };
  for (let i = 0; i < seg; i++) {
    const a = i / seg * TAU, b = (i + 1) / seg * TAU, inner = 1 - B / CHIP_R;
    const side = [1, 0], bevel = [0.7071, 0.7071], up = [0, 1], down = [0, -1];
    // edge
    const rise = buried ? H : H - B;
    vert(a, CHIP_R, -H, side, edge(i, false)); vert(b, CHIP_R, rise, side, edge(i + 1, true)); vert(b, CHIP_R, -H, side, edge(i + 1, false));
    vert(a, CHIP_R, -H, side, edge(i, false)); vert(a, CHIP_R, rise, side, edge(i, true)); vert(b, CHIP_R, rise, side, edge(i + 1, true));
    if (buried) continue;
    // bevel
    vert(a, CHIP_R, H - B, bevel, face(a, 1)); vert(b, CHIP_R - B, H, bevel, face(b, inner)); vert(b, CHIP_R, H - B, bevel, face(b, 1));
    vert(a, CHIP_R, H - B, bevel, face(a, 1)); vert(a, CHIP_R - B, H, bevel, face(a, inner)); vert(b, CHIP_R - B, H, bevel, face(b, inner));
    // faces
    flat(H, 1, face(0, 0)); vert(b, CHIP_R - B, H, up, face(b, inner)); vert(a, CHIP_R - B, H, up, face(a, inner));
    flat(-H, -1, face(0, 0)); vert(a, CHIP_R, -H, down, face(a, 1)); vert(b, CHIP_R, -H, down, face(b, 1));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

/**
 * All chips on the table. draw() takes piles (see pileSlots; `raise` lifts a whole pile), an optional dealer
 * button {x, y, z} and single chips [{x, y, z, q, row, button?, buried?}] that physics has placed.
 * `slots` holds the chips of the piles as last drawn (for shadows), `count` how many chips that made.
 * Two draw calls: `mesh` for chips whose faces show, and inside it one for the edges of the chips under them.
 * Each grows if it ever needs to.
 */
export function createChips(max = 900) {
  const map = chipPicture();
  // the little part of a chip face left showing by one that sits crooked shows its inside wall: draw both sides
  const material = side => {
    const mat = new THREE.MeshPhongMaterial({ map, side, emissive: 0x35261a, emissiveMap: map, specular: 0x342c20, shininess: 36 });
    mat.onBeforeCompile = sh => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aRow;')
        .replace('#include <uv_vertex>', `#include <uv_vertex>
          vMapUv.y -= aRow / ${ROWS}.0;
          vEmissiveMapUv = vMapUv;`);
    };
    mat.customProgramCacheKey = () => 'lens-chipstacks';
    return mat;
  };
  const batch = (geo, side, size) => {
    let rows = new THREE.InstancedBufferAttribute(new Float32Array(size), 1);
    geo.setAttribute('aRow', rows);
    const mesh = new THREE.InstancedMesh(geo, material(side), size);
    mesh.frustumCulled = false;
    mesh.count = 0;
    let n = 0;
    return {
      mesh,
      start(need) {
        n = 0;
        if (need <= size) return;
        while (size < need) size *= 2;
        geo.dispose();                                     // lets the renderer drop the old, smaller buffers
        mesh.dispose();
        rows = new THREE.InstancedBufferAttribute(new Float32Array(size), 1);
        geo.setAttribute('aRow', rows);
        mesh.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(size * 16), 16);
      },
      add(matrix, row) { mesh.setMatrixAt(n, matrix); rows.setX(n++, row); },
      done() { mesh.count = n; mesh.instanceMatrix.needsUpdate = true; rows.needsUpdate = true; }
    };
  };
  const top = batch(chipGeometry(), THREE.FrontSide, max), body = batch(chipGeometry(12, true), THREE.DoubleSide, max);
  top.mesh.add(body.mesh);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0), slots = [];

  return {
    mesh: top.mesh, meshes: [top.mesh, body.mesh], slots,
    get count() { return top.mesh.count + body.mesh.count; },
    draw(piles, button, single = []) {
      slots.length = 0;
      const lifts = [];
      for (const pile of piles) {
        pileSlots(pile, slots);
        while (lifts.length < slots.length) lifts.push(pile.raise || 0);
      }
      top.start(slots.length + single.length + 1);
      body.start(slots.length + single.length);
      const set = (x, y, z, turn, sx, sy) => {
        q.setFromAxisAngle(Y, turn);
        return m.compose(p.set(x, y, z), q, s.set(sx, sy, sx));
      };
      slots.forEach((c, i) => (c.top ? top : body).add(set(c.x, c.y + lifts[i], c.z, c.turn, 1, 1), c.row));
      if (button) top.add(set(button.x, button.y + CHIP_H * 0.8, button.z, -Math.PI / 2, BUTTON_SCALE, 1.6), BUTTON_ROW);
      for (const c of single) (c.buried ? body : top).add(m.compose(p.set(c.x, c.y, c.z), q.copy(c.q), c.button ? s.set(BUTTON_SCALE, 1.6, BUTTON_SCALE) : s.set(1, 1, 1)), c.row);
      top.done();
      body.done();
    }
  };
}
