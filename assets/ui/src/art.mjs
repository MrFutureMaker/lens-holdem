// Lens Hold'em UI art, drawn by hand in SVG. build.mjs turns this into the files in assets/ui/.
// Materials: walnut, brass, emerald, ivory, oxblood leather. Light comes from the lamp above.
// No neon, no cyan or pink, no four-pointed shapes, no text inside art.

const f = n => Math.round(n * 100) / 100;
const svg = (w, h, body, defs = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
  (defs ? `<defs>${defs}</defs>` : '') + body + '</svg>';
const grad = (id, stops, attrs = 'x1="0" y1="0" x2="0" y2="1"') =>
  `<linearGradient id="${id}" ${attrs}>${stops.map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}"${a === undefined ? '' : ` stop-opacity="${a}"`}/>`).join('')}</linearGradient>`;

/* ------------------------------------------------------------------ 9-slice frames
   Every frame is drawn as one square: corners S x S, edges T long. Each edge is the same strip turned, so stitches
   and grain repeat cleanly however wide the button is (border-image-repeat: round). */

// Three light levels: the top edge catches the lamp, the sides less, the bottom least.
const METAL = {
  rest: { top: ['#f6d58c', '#c9953f'], side: ['#d8a94f', '#a5762b'], bottom: ['#b88732', '#7a5520'], hi: '#ffe9b4' },
  lit:  { top: ['#fffbe6', '#ffd66e'], side: ['#ffe494', '#f4b73c'], bottom: ['#ffd36b', '#d8962c'], hi: '#ffffff' },
  down: { top: ['#9a7030', '#7c5722'], side: ['#90682a', '#6e4c1e'], bottom: ['#a87a32', '#6c4a1c'], hi: '#cfa154' }
};
const WOOD = {
  rest: { base: '#54301a', grain: ['#2d170a', '#7d4d2b', '#3c2011', '#8f5c34'] },
  lit:  { base: '#7a4724', grain: ['#4a2710', '#a96b39', '#5c3016', '#c0844c'] },
  down: { base: '#3d2111', grain: ['#1f0f06', '#5d381e', '#2a150a', '#6b4125'] }
};
const STITCH = { rest: '#dcc289', lit: '#fff6d6', down: '#a88c5a' };

const wave = (x0, x1, y, amp, period, phase, steps = 24) => {
  let d = '';
  for (let i = 0; i <= steps; i++) {
    const x = x0 + (x1 - x0) * i / steps;
    d += `${i ? 'L' : 'M'}${f(x)},${f(y + amp * Math.sin((x - x0) / period * Math.PI * 2 + phase))}`;
  }
  return d;
};

// state: rest | lit | down.  g: sizes in css px.
export function frameSvg(state, g) {
  const { S, T, R, rim, wood, fillet, stitchAt, stitches, cap, screw } = g;
  const W = 2 * S + T, m = METAL[state], w = WOOD[state];
  const inner = rim + 0.8 + wood;                    // where the inner brass line starts
  const pad = inner + fillet;                        // where the leather starts
  let defs = '';
  for (const k of ['top', 'side', 'bottom']) {
    defs += grad('m-' + k, [[0, m[k][0]], [1, m[k][1]]]);
  }
  defs += grad('recess', [[0, '#000', state === 'down' ? 0.7 : 0.5], [1, '#000', 0]]);
  defs += grad('lip', [[0, '#000', 0], [1, '#ffd9a0', state === 'down' ? 0.05 : 0.16]]);

  // one edge, lying along the top: x from S to S+T, y from 0 (outside) inwards
  const strip = side => {
    const k = side === 'top' ? 'top' : side === 'bottom' ? 'bottom' : 'side';
    let s = '';
    // shade the leather just inside the frame: deepest under the top edge
    if (side !== 'bottom') s += `<rect x="${S}" y="${pad}" width="${T}" height="${side === 'top' ? (state === 'down' ? 13 : 8) : 5}" fill="url(#recess)"/>`;
    else s += `<rect x="${S}" y="${pad}" width="${T}" height="5" fill="url(#lip)"/>`;
    // brass rim
    s += `<rect x="${S}" y="0" width="${T}" height="${rim}" fill="url(#m-${k})"/>`;
    s += `<rect x="${S}" y="0.3" width="${T}" height="0.7" fill="${m.hi}" opacity="${side === 'top' ? 0.9 : 0.35}"/>`;
    s += `<rect x="${S}" y="${rim}" width="${T}" height="0.8" fill="#150a03"/>`;
    // walnut band with grain that runs along the edge
    const y0 = rim + 0.8;
    s += `<rect x="${S}" y="${y0}" width="${T}" height="${wood}" fill="${w.base}"/>`;
    const lines = Math.max(3, Math.round(wood / 1.6));
    for (let i = 0; i < lines; i++) {
      const y = y0 + (i + 0.6) * wood / (lines + 0.2);
      s += `<path d="${wave(S, S + T, y, wood * 0.07 + (i % 3) * 0.12, i % 2 ? T : T / 2, i * 1.9)}" fill="none" stroke="${w.grain[i % w.grain.length]}" stroke-width="${f(0.45 + (i % 3) * 0.3)}" opacity="0.85"/>`;
    }
    // bevel: the wood rolls toward the light on top, away from it below
    s += `<rect x="${S}" y="${y0}" width="${T}" height="${f(wood * 0.3)}" fill="${side === 'bottom' ? '#000' : '#ffd9a0'}" opacity="${side === 'bottom' ? 0.28 : side === 'top' ? 0.2 : 0.09}"/>`;
    s += `<rect x="${S}" y="${f(y0 + wood * 0.72)}" width="${T}" height="${f(wood * 0.28)}" fill="${side === 'bottom' ? '#ffd9a0' : '#000'}" opacity="${side === 'bottom' ? 0.1 : 0.3}"/>`;
    // inner brass line
    s += `<rect x="${S}" y="${inner}" width="${T}" height="${fillet}" fill="url(#m-${side === 'top' ? 'bottom' : side === 'bottom' ? 'top' : 'side'})"/>`;
    s += `<rect x="${S}" y="${pad}" width="${T}" height="1" fill="#000" opacity="0.55"/>`;
    // saddle stitches
    if (stitches) {
      const p = T / stitches;
      for (let i = 0; i < stitches; i++) {
        const x = S + (i + 0.5) * p, l = p * 0.34, sl = 0.9;
        s += `<path d="M${f(x - l)},${f(stitchAt + sl + 0.9)}L${f(x + l)},${f(stitchAt - sl + 0.9)}" stroke="#000" stroke-width="2" stroke-linecap="round" opacity="0.5"/>`;
        s += `<path d="M${f(x - l)},${f(stitchAt + sl)}L${f(x + l)},${f(stitchAt - sl)}" stroke="${STITCH[state]}" stroke-width="1.7" stroke-linecap="round"/>`;
      }
    }
    return s;
  };

  // a corner, drawn as the top left one and mirrored; `low` corners are lit from below the other way round
  const corner = low => {
    const k = low ? 'bottom' : 'top';
    const round = (inset, r) => {
      const a = inset;
      return `M${a},${S}V${f(a + r)}Q${a},${a} ${f(a + r)},${a}H${S}`;
    };
    let s = '';
    // outer brass, walnut, inner brass as nested rounded corners
    s += `<path d="${round(0, R)}V${S}Z" fill="url(#m-${k})"/>`;
    s += `<path d="${round(rim, R - rim)}V${S}Z" fill="#150a03"/>`;
    s += `<path d="${round(rim + 0.8, Math.max(2, R - rim - 1))}V${S}Z" fill="${w.base}"/>`;
    s += `<path d="${round(inner, Math.max(2, R - inner))}V${S}Z" fill="url(#m-side)"/>`;
    // punch the leather area out again
    s += `<path d="${round(pad, Math.max(2, R - pad))}V${S}Z" fill="#000" data-hole="1"/>`;
    if (stitches) {
      const a = stitchAt;
      const bits = [[a + 1.5, a + 1.5, -45, 1.7], [a, S - 2.7, 90, 2.3], [S - 2.7, a, 0, 2.3]];
      for (const [x, y, deg, half] of bits) {
        const rad = deg * Math.PI / 180, dx = Math.cos(rad) * half, dy = Math.sin(rad) * half;
        s += `<path d="M${f(x - dx)},${f(y - dy)}L${f(x + dx)},${f(y + dy)}" stroke="${STITCH[state]}" stroke-width="1.7" stroke-linecap="round"/>`;
      }
    }
    // the brass corner cap with its screw
    const c = cap;
    const shape = `M0,${f(c * 0.96)}V${R}Q0,0 ${R},0H${f(c * 0.96)}` +
      `C${f(c * 0.9)},${f(c * 0.22)} ${f(c * 0.74)},${f(c * 0.37)} ${f(c * 0.56)},${f(c * 0.39)}` +
      `C${f(c * 0.45)},${f(c * 0.4)} ${f(c * 0.4)},${f(c * 0.45)} ${f(c * 0.39)},${f(c * 0.56)}` +
      `C${f(c * 0.37)},${f(c * 0.74)} ${f(c * 0.22)},${f(c * 0.9)} 0,${f(c * 0.96)}Z`;
    s += `<path d="${shape}" fill="#000" opacity="0.45" transform="translate(0.7,${low ? -0.9 : 1.1})"/>`;
    s += `<path d="${shape}" fill="url(#m-${k})" stroke="#4a3010" stroke-width="0.7"/>`;
    s += `<path d="M0.9,${f(c * 0.8)}V${R}Q0.9,0.9 ${R},0.9H${f(c * 0.8)}" fill="none" stroke="${m.hi}" stroke-width="0.8" opacity="${low ? 0.3 : 0.85}"/>`;
    const at = c * 0.3;
    s += `<circle cx="${f(at)}" cy="${f(at)}" r="${screw}" fill="url(#m-${k})" stroke="#4a3010" stroke-width="0.9"/>`;
    s += `<circle cx="${f(at - screw * 0.3)}" cy="${f(at + (low ? screw * 0.3 : -screw * 0.3))}" r="${f(screw * 0.36)}" fill="${m.hi}" opacity="0.8"/>`;
    s += `<path d="M${f(at - screw * 0.6)},${f(at + screw * 0.6)}L${f(at + screw * 0.6)},${f(at - screw * 0.6)}" stroke="#3c2609" stroke-width="${f(screw * 0.34)}" stroke-linecap="round"/>`;
    return s;
  };

  // corners need a real hole so the leather shows: cut it with a mask
  const masked = (inner_, id) => {
    const hole = inner_.match(/<path d="([^"]+)" fill="#000" data-hole="1"\/>/)[1];
    const mask = `<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${S}" height="${S}">` +
      `<rect width="${S}" height="${S}" fill="#fff"/><path d="${hole}" fill="#000"/></mask>`;
    // everything before the hole is cut; stitches and cap lie on top
    const [under, over] = inner_.split(/<path d="[^"]+" fill="#000" data-hole="1"\/>/);
    return `${mask}<g mask="url(#${id})">${under}</g>${over}`;
  };

  const turn = { top: '', bottom: `rotate(180 ${W / 2} ${W / 2})`, left: `rotate(-90 ${W / 2} ${W / 2})`, right: `rotate(90 ${W / 2} ${W / 2})` };
  // bottom is the top strip mirrored downward so its stitches still lean the same way
  let body = '';
  body += strip('top');
  body += `<g transform="translate(0 ${W}) scale(1 -1)">${strip('bottom')}</g>`;
  body += `<g transform="${turn.left}">${strip('left')}</g>`;
  body += `<g transform="${turn.right}">${strip('right')}</g>`;
  body += masked(corner(false), 'c1');
  body += `<g transform="translate(${W} 0) scale(-1 1)">${masked(corner(false), 'c2')}</g>`;
  body += `<g transform="translate(0 ${W}) scale(1 -1)">${masked(corner(true), 'c3')}</g>`;
  body += `<g transform="translate(${W} ${W}) scale(-1 -1)">${masked(corner(true), 'c4')}</g>`;
  return svg(W, W, body, defs);
}

export const BUTTON_G = { S: 24, T: 48, R: 13, rim: 2.6, wood: 6, fillet: 1.6, stitchAt: 15.4, stitches: 5, cap: 23, screw: 2.6 };
// the slim one, for the 55px bottom row, the narrow panels and the bars at the table
export const SLIM_G   = { S: 16, T: 32, R: 10, rim: 2.1, wood: 3.8, fillet: 1.2, stitchAt: 10.6, stitches: 4, cap: 15, screw: 1.8 };
export const PANEL_G  = { S: 40, T: 80, R: 20, rim: 3.4, wood: 11, fillet: 2.2, stitchAt: 23, stitches: 0, cap: 39, screw: 3.8 };

// A name plate: thin brass rim with two nail heads a side. lit = whose turn, or a winner.
export function plate(state) {
  const S = 14, T = 28, W = 2 * S + T, m = METAL[state], R = 10, rim = state === 'lit' ? 2.6 : 1.8;
  const defs = grad('a', [[0, m.top[0]], [0.5, m.side[1]], [1, m.bottom[0]]]);
  const ring = (i, r) => `M${i + r},${i}H${W - i - r}Q${W - i},${i} ${W - i},${i + r}V${W - i - r}Q${W - i},${W - i} ${W - i - r},${W - i}H${i + r}Q${i},${W - i} ${i},${W - i - r}V${i + r}Q${i},${i} ${i + r},${i}Z`;
  let body = `<path fill-rule="evenodd" d="${ring(0, R)}${ring(rim, R - rim)}" fill="url(#a)"/>`;
  body += `<path fill-rule="evenodd" d="${ring(rim, R - rim)}${ring(rim + 1, R - rim - 1)}" fill="#000" opacity="0.65"/>`;
  body += `<path fill-rule="evenodd" d="${ring(rim + 1, R - rim - 1)}${ring(rim + 1.9, R - rim - 1.9)}" fill="${m.side[0]}" opacity="0.45"/>`;
  for (const [x, y] of [[6.4, 6.4], [W - 6.4, 6.4], [6.4, W - 6.4], [W - 6.4, W - 6.4]]) {
    body += `<circle cx="${x}" cy="${y}" r="1.7" fill="${m.top[0]}" stroke="#3c2609" stroke-width="0.6"/>`;
  }
  return svg(W, W, body, defs);
}

/* ------------------------------------------------------------------ discs and small marks */

// Dealer (ivory), small blind (emerald), big blind (brass): turned discs with an inlaid ring. Letters are real text.
export function disc(kind) {
  const c = {
    d:  { face: ['#fffaec', '#d9c497'], edge: ['#f6e7c2', '#8d7345'], ring: '#a8752c', tick: '#7a4a24' },
    sb: { face: ['#2f9461', '#0f4a2e'], edge: ['#57b886', '#0b2f1d'], ring: '#f0c873', tick: '#f3ead6' },
    bb: { face: ['#f4ce7c', '#a86f24'], edge: ['#ffe9b4', '#6e4716'], ring: '#5a3712', tick: '#fff4d6' }
  }[kind];
  const defs = grad('f', [[0, c.face[0]], [1, c.face[1]]]) + grad('e', [[0, c.edge[0]], [1, c.edge[1]]]);
  let s = `<circle cx="24" cy="25.6" r="22" fill="#000" opacity="0.45"/>`;
  s += `<circle cx="24" cy="23.4" r="22.6" fill="url(#e)"/>`;
  s += `<circle cx="24" cy="23.4" r="19.4" fill="url(#f)"/>`;
  s += `<circle cx="24" cy="23.4" r="16.4" fill="none" stroke="${c.ring}" stroke-width="1.4"/>`;
  for (let i = 0; i < 8; i++) {
    s += `<rect x="22.4" y="1.3" width="3.2" height="3.6" rx="0.8" fill="${c.tick}" transform="rotate(${i * 45 + 22.5} 24 23.4)" opacity="0.9"/>`;
  }
  return svg(48, 48, s, defs);
}

export function cog() {
  const teeth = 8;
  let d = '';
  for (let i = 0; i < teeth; i++) {
    const a = i / teeth * Math.PI * 2, step = Math.PI * 2 / teeth;
    const p = (ang, r) => `${f(12 + Math.cos(ang) * r)},${f(12 + Math.sin(ang) * r)}`;
    d += `${i ? 'L' : 'M'}${p(a, 8)}L${p(a + step * 0.14, 11.2)}L${p(a + step * 0.42, 11.2)}L${p(a + step * 0.56, 8)}`;
  }
  d += 'Z M12,8.2a3.8,3.8 0 1,0 0.01,0Z';
  return svg(24, 24, `<path d="${d}" fill="url(#a)" fill-rule="evenodd" stroke="#3c2609" stroke-width="0.8"/>`,
    grad('a', [[0, '#f6d58c'], [1, '#b98630']]));
}

export function chevron(dir) {
  const rot = { up: 0, right: 90, down: 180, left: 270 }[dir];
  return svg(32, 32, `<g transform="rotate(${rot} 16 16)"><path d="M5,21L16,10L27,21" fill="none" stroke="#3c2609" stroke-width="8.4" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M5,21L16,10L27,21" fill="none" stroke="url(#a)" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round"/></g>`,
    grad('a', [[0, '#fff0c4'], [1, '#e0a944']], 'x1="0" y1="6" x2="0" y2="26" gradientUnits="userSpaceOnUse"'));
}

/* ------------------------------------------------------------------ icons
   32 x 32, ivory with a dark keyline, so they read on any leather. */

const IVORY = '#fbf0d6', GILT = '#e8b95c', KEY = '#1c0e05';
const ink = (d, fill = 'url(#i)', extra = '') => `<path d="${d}" fill="${fill}" stroke="${KEY}" stroke-width="1.6" stroke-linejoin="round" ${extra}/>`;
const line = (d, w = 3, col = IVORY) =>
  `<path d="${d}" fill="none" stroke="${KEY}" stroke-width="${w + 2.4}" stroke-linecap="round" stroke-linejoin="round"/>` +
  `<path d="${d}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const disk = (cx, cy, r) => `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0Z`;
const rrect = (x, y, w, h, r) => `M${x + r},${y}h${w - 2 * r}q${r},0 ${r},${r}v${h - 2 * r}q0,${r} ${-r},${r}h${-(w - 2 * r)}q${-r},0 ${-r},${-r}v${-(h - 2 * r)}q0,${-r} ${r},${-r}Z`;
const spade = (cx, cy, s) => `M${cx},${f(cy - 5 * s)}C${f(cx + 2 * s)},${f(cy - 2.4 * s)} ${f(cx + 5 * s)},${f(cy - s)} ${f(cx + 5 * s)},${f(cy + 1.4 * s)}C${f(cx + 5 * s)},${f(cy + 4 * s)} ${f(cx + 1.8 * s)},${f(cy + 4 * s)} ${f(cx + 0.6 * s)},${f(cy + 2.4 * s)}L${f(cx + 1.8 * s)},${f(cy + 5.2 * s)}H${f(cx - 1.8 * s)}L${f(cx - 0.6 * s)},${f(cy + 2.4 * s)}C${f(cx - 1.8 * s)},${f(cy + 4 * s)} ${f(cx - 5 * s)},${f(cy + 4 * s)} ${f(cx - 5 * s)},${f(cy + 1.4 * s)}C${f(cx - 5 * s)},${f(cy - s)} ${f(cx - 2 * s)},${f(cy - 2.4 * s)} ${cx},${f(cy - 5 * s)}Z`;
const paw = (cx, cy, s) => ink(`M${cx},${cy}c${f(4 * s)},0 ${f(8 * s)},${f(4 * s)} ${f(7.4 * s)},${f(7 * s)}c${f(-0.6 * s)},${f(3 * s)} ${f(-4 * s)},${f(1.6 * s)} ${f(-7.4 * s)},${f(1.6 * s)}s${f(-6.8 * s)},${f(1.4 * s)} ${f(-7.4 * s)},${f(-1.6 * s)}C${f(cx - 8 * s)},${f(cy + 4 * s)} ${f(cx - 4 * s)},${cy} ${cx},${cy}Z`) +
  [[-9, -0.6, 2.9], [-3.6, -5.4, 3], [3.6, -5.4, 3], [9, -0.6, 2.9]].map(([x, y, r]) => ink(disk(f(cx + x * s), f(cy + y * s), f(r * s)))).join('');
// a chip seen from above, with its edge stripes
const chip = (cx, cy, r, body = '#b3202e') => {
  let s = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${body}" stroke="${KEY}" stroke-width="1.6"/>`;
  for (let i = 0; i < 6; i++) {
    s += `<rect x="${f(cx - r * 0.17)}" y="${f(cy - r + 0.5)}" width="${f(r * 0.34)}" height="${f(r * 0.32)}" fill="${IVORY}" transform="rotate(${i * 60} ${cx} ${cy})"/>`;
  }
  s += `<circle cx="${cx}" cy="${cy}" r="${f(r * 0.48)}" fill="${IVORY}" stroke="${KEY}" stroke-width="1"/>`;
  s += `<circle cx="${cx}" cy="${cy}" r="${f(r * 0.22)}" fill="${body}"/>`;
  return s;
};
// a stack seen a little from above: n chips standing on y
const stack = (cx, y, n, w = 17, body = '#b3202e') => {
  const rx = w / 2, ry = f(w * 0.2), th = 4.2;
  let s = '';
  for (let i = 0; i < n; i++) {
    const low = y - ry - i * th, up = low - th;
    s += `<path d="M${f(cx - rx)},${f(up)}V${f(low)}A${f(rx)},${ry} 0 0 0 ${f(cx + rx)},${f(low)}V${f(up)}Z" fill="${body}" stroke="${KEY}" stroke-width="1.1" stroke-linejoin="round"/>`;
    for (const dx of [-0.62, 0, 0.62]) {
      s += `<path d="M${f(cx + dx * rx)},${f(up + ry * Math.sqrt(1 - dx * dx))}v${th}" stroke="${IVORY}" stroke-width="${f(w * 0.13)}"/>`;
    }
  }
  const top = y - ry - n * th;
  s += `<ellipse cx="${cx}" cy="${f(top)}" rx="${f(rx)}" ry="${ry}" fill="${body}" stroke="${KEY}" stroke-width="1.1"/>`;
  s += `<ellipse cx="${cx}" cy="${f(top)}" rx="${f(rx * 0.56)}" ry="${f(ry * 0.56)}" fill="${IVORY}"/>`;
  return s;
};

const ICONS = {
  fold: () =>
    `<g transform="rotate(-24 13 15)">${ink(rrect(6, 4, 14, 21, 2.4))}<path d="${rrect(8.6, 6.6, 8.8, 15.8, 1.4)}" fill="#8c2a30"/></g>` +
    line('M22,12c5,3 6,9 1,14', 2.6, GILT) + line('M27.4,25.4L22.4,27L22,21.8', 2.6, GILT),
  check: () => paw(15, 17, 1.04) + line('M25.6,4.4c3,1.8 4.4,4.4 4.4,7.4', 2, GILT) + line('M6.4,4.4C3.4,6.2 2,8.8 2,11.8', 2, GILT),
  call: () => chip(16, 16, 13.4, '#1f6b45'),
  raise: () => stack(16, 31, 3, 22) + line('M7,10L16,2.6L25,10', 3.4, GILT),
  allin: () => stack(16, 24, 4, 15, '#2a1a10') + stack(8, 31, 3, 15) + stack(23.6, 31, 4, 15, '#1f6b45'),
  back: () => line('M9,13h11c4.4,0 7.4,3.2 7.4,7s-3,7-7.4,7H13', 3.4) + line('M14.6,6.4L7,13l7.6,6.6', 3.4),
  globe: () => ink(disk(16, 16, 13)) +
    `<path d="M3,16H29M16,3c-9,7-9,19 0,26M16,3c9,7 9,19 0,26M6,8.6c6,3.4 14,3.4 20,0M6,23.4c6-3.4 14-3.4 20,0" fill="none" stroke="#1f6b45" stroke-width="1.7"/>`,
  friends: () => paw(10.4, 11.6, 0.86) + paw(21.6, 23.2, 0.86),
  practice: () => `<g transform="rotate(-9 14 17)">${ink(rrect(4, 4, 16, 24, 2.6))}</g><g transform="rotate(10 20 17)">${ink(rrect(12, 4, 16, 24, 2.6))}<path d="${spade(20, 15.4, 1.1)}" fill="${KEY}"/></g>`,
  antlers: () => {
    const a = 'M13,16C10,16.4 6,15.6 3.8,13C2.2,11 1.4,8.4 1.6,5.6C2.6,7 3.6,7.6 4.8,7.8C4.2,6 4.4,4 5.4,2.4C6.2,4.6 7.2,6 8.6,6.6C8.4,5 8.8,3.6 10,2.4C10.6,5 11.2,7 12.2,8.6C13.6,10.8 14,13.6 13,16Z';
    return ink(a) + `<g transform="translate(32 0) scale(-1 1)">${ink(a)}</g>` +
      ink('M16,12.4c4,0 6.4,2.6 6.4,6.4c0,2.6-1.4,3.8-1.4,5.8c0,3.4-2.2,5.4-5,5.4s-5-2-5-5.4c0-2-1.4-3.2-1.4-5.8c0-3.8 2.4-6.4 6.4-6.4Z', GILT) +
      `<circle cx="13" cy="17.6" r="1.6" fill="${KEY}"/><circle cx="19" cy="17.6" r="1.6" fill="${KEY}"/><circle cx="14.2" cy="25.4" r="1.1" fill="${KEY}"/><circle cx="17.8" cy="25.4" r="1.1" fill="${KEY}"/>`;
  },
  cog: () => {
    let d = '';
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2, step = Math.PI / 4;
      const p = (ang, r) => `${f(16 + Math.cos(ang) * r)},${f(16 + Math.sin(ang) * r)}`;
      d += `${i ? 'L' : 'M'}${p(a, 10)}L${p(a + step * 0.14, 14)}L${p(a + step * 0.44, 14)}L${p(a + step * 0.58, 10)}`;
    }
    return ink(d + 'Z') + ink(disk(16, 16, 4.6), '#3c2011');
  },
  table: () => [[16, 4.4], [27.6, 16], [16, 27.6], [4.4, 16]].map(([x, y]) => ink(disk(x, y, 3.2), GILT)).join('') +
    ink(rrect(6.4, 9.4, 19.2, 13.2, 6.6)) + `<path d="${rrect(9.4, 12.2, 13.2, 7.6, 3.8)}" fill="#1f6b45" stroke="${KEY}" stroke-width="1"/>`,
  keys: () => [0, 1, 2].flatMap(y => [0, 1, 2].map(x => ink(rrect(3.6 + x * 9, 3.6 + y * 9, 6.8, 6.8, 2)))).join(''),
  chair: () => line('M9.4,19V6.4q0-2.8 2.8-2.8h7.6q2.8,0 2.8,2.8V19', 2.8) + line('M16,4.4V18', 2) +
    line('M8.4,24v5M23.6,24v5', 2.8) + ink(rrect(4.6, 18.4, 22.8, 6.4, 3), GILT),
  play: () => ink('M9,5.4L26.6,16L9,26.6Z'),
  talk: () => ink('M5,5h22q2.6,0 2.6,2.6v12q0,2.6-2.6,2.6H15l-7,6.4v-6.4H5q-2.6,0-2.6-2.6v-12Q2.4,5 5,5Z') + [9, 16, 23].map(x => `<circle cx="${x}" cy="13.8" r="2" fill="#3c2011"/>`).join(''),
  target: () => line(disk(16, 16, 9.6), 3) + line('M16,2v7M16,23v7M2,16h7M23,16h7', 2.6) + `<circle cx="16" cy="16" r="3" fill="${GILT}"/>`,
  door: () => ink(rrect(4, 3, 15, 26, 1.6), GILT) + `<circle cx="14.6" cy="16.4" r="1.8" fill="${KEY}"/>` + line('M17,16h12', 3.2) + line('M24,10.4L29.4,16L24,21.6', 3.2),
  mic: () => ink(rrect(11, 2.6, 10, 18, 5)) + line('M6.6,14.6c0,12 18.8,12 18.8,0M16,24.2v4.4M10.6,29h10.8', 2.6, GILT),
  bell: () => ink('M16,4c6,0 8.6,4.6 8.6,10.4c0,5 1.6,7 3.4,8.6H4c1.8-1.6 3.4-3.6 3.4-8.6C7.4,8.6 10,4 16,4Z') + ink('M12.4,25.4a3.6,3.4 0 0,0 7.2,0Z', GILT) + ink(disk(16, 3.6, 2.2), GILT),
  paw: () => paw(16, 17, 1.12),
  gauge: () => ink('M2.6,23C2.6,13 8.6,6.4 16,6.4S29.4,13 29.4,23Z') + `<path d="M6.4,21.4h2.8M9,13.6l2,2M16,10.2V13M23,13.6l-2,2M22.8,21.4h2.8" stroke="#3c2011" stroke-width="1.8" stroke-linecap="round"/>` + line('M16,23L22,15.4', 2.4, '#b3202e') + ink(disk(16, 23, 2.8), GILT),
  bulb: () => ink('M16,3c5.6,0 9.4,3.8 9.4,8.8c0,5-4.4,6.4-4.8,10.4h-9.2c-.4-4-4.8-5.4-4.8-10.4C6.6,6.8 10.4,3 16,3Z') + ink(rrect(11.4, 23.6, 9.2, 3, 1.2), GILT) + ink(rrect(12.6, 27.4, 6.8, 2.8, 1.2), GILT),
  eye: () => ink('M2,16C6,9 11,6.4 16,6.4S26,9 30,16C26,23 21,25.6 16,25.6S6,23 2,16Z') + ink(disk(16, 16, 6), '#1f6b45') + `<circle cx="16" cy="16" r="2.6" fill="${KEY}"/>`,
  nod: () => ink(disk(12, 16, 9)) + `<circle cx="9.4" cy="14.6" r="1.6" fill="${KEY}"/><circle cx="14.6" cy="14.6" r="1.6" fill="${KEY}"/><path d="M8.6,19.6c2,2 4.8,2 6.8,0" fill="none" stroke="${KEY}" stroke-width="1.6" stroke-linecap="round"/>` + line('M26,6v20', 2.4, GILT) + line('M22.8,9.4L26,6l3.2,3.4M22.8,22.6L26,26l3.2-3.4', 2.4, GILT),
  hourglass: () => ink('M8,4h16c0,7-5.4,9-5.4,12S24,21 24,28H8c0-7 5.4-9 5.4-12S8,11 8,4Z') + `<path d="M11,8.6h10c-1,3-3.6,4.4-5,6-1.4-1.6-4-3-5-6ZM11,26c.6-3 3-4.4 5-5 2,.6 4.4,2 5,5Z" fill="#a8752c"/>` + line('M5.6,3.4h20.8M5.6,28.6h20.8', 2.6, GILT),
  yes: () => line('M5,17l7.6,7.6L27,8.6', 4.6),
  no: () => line('M8,8l16,16M24,8L8,24', 4.6),
  more: () => [7, 16, 25].map(x => ink(disk(x, 16, 3.9), GILT)).join(''),
  book: () => ink('M16,8C12,4.6 7,4.6 2.6,6.4V25.6C7,23.8 12,23.8 16,27C20,23.8 25,23.8 29.4,25.6V6.4C25,4.6 20,4.6 16,8Z') + `<path d="M16,8.6V26M6,11c2.4-.6 4.6-.4 6.6.6M6,15.6c2.4-.6 4.6-.4 6.6.6M19.4,11.6c2-1 4.2-1.2 6.6-.6M19.4,16.2c2-1 4.2-1.2 6.6-.6" fill="none" stroke="#7a5424" stroke-width="1.7" stroke-linecap="round"/>`,
  chips: () => stack(11, 27, 4, 18) + stack(21.4, 31.4, 3, 18, '#1f6b45'),
  chip: () => chip(16, 16, 13.4)
};

export const ICON_NAMES = Object.keys(ICONS);
export const icon = name => svg(32, 32, ICONS[name](), grad('i', [[0, '#fffaec'], [1, '#e9d2a0']]));

/* ------------------------------------------------------------------ title logo
   Our own letters (a flared slab face), cast in brass, with a moose antler each side like the card back. */

const rect = (x, y, w, h) => `M${x},${y}h${w}v${h}h${-w}Z`;
// Each letter: a list of filled shapes on a 100 high line, and its width.
const serifs = (x, w) => [rect(x - 7, 0, w + 14, 9), rect(x - 7, 91, w + 14, 9)];
const GLYPHS = {
  L: { w: 70, d: [rect(10, 0, 23, 100), rect(10, 79, 56, 21), ...serifs(10, 23), 'M54,79L66,60V100H54Z'] },
  E: { w: 70, d: [rect(10, 0, 23, 100), rect(10, 0, 52, 19), rect(10, 41, 36, 17), rect(10, 81, 56, 19), rect(3, 0, 10, 9), rect(3, 91, 10, 9), 'M50,0H62V36L50,19Z', 'M54,81L66,62V100H54Z', 'M38,31L46,41V58L38,69Z'] },
  N: { w: 90, d: [rect(10, 0, 16, 100), rect(66, 0, 16, 100), 'M10,0H36L82,100H56Z', rect(3, 0, 25, 9), rect(3, 91, 30, 9), rect(58, 0, 31, 9)] },
  H: { w: 90, d: [rect(10, 0, 23, 100), rect(58, 0, 23, 100), rect(30, 40, 30, 18), ...serifs(10, 23), ...serifs(58, 23)] },
  D: { w: 88, d: [`M10,0H46C72,0 86,21 86,50S72,100 46,100H10ZM33,19V81H43C55,81 61,69 61,50S55,19 43,19Z`, rect(3, 0, 10, 9), rect(3, 91, 10, 9)] },
  O: { w: 88, d: ['M45,-1C71,-1 87,21 87,50S71,101 45,101S3,79 3,50S19,-1 45,-1ZM45,18C34,18 28,31 28,50S34,82 45,82S62,69 62,50S56,18 45,18Z'] },
  M: { w: 106, d: ['M10,100V0H36L55,50L74,0H100V100H78V36L61,82H49L30,36V100Z', rect(3, 0, 12, 9), rect(95, 0, 12, 9), rect(3, 91, 34, 9), rect(71, 91, 36, 9)] },
  S: {
    w: 68, d: ['M62,0V34H52C49,23 43,17 34,17C27,17 23,20 23,26C23,33 30,35 41,39C57,45 66,54 66,70C66,89 52,101 35,101C27,101 20,98 15,93L8,100H4V64H15C18,77 25,83 35,83C43,83 47,79 47,73C47,65 40,62 29,58C13,52 4,43 4,28C4,11 17,-1 34,-1C42,-1 49,2 54,7L59,0Z']
  },
  "'": { w: 30, d: ['M16,0C25,0 30,6 30,14C30,30 19,40 5,45C13,38 17,32 17,27C9,27 3,21 3,14S8,0 16,0Z'] }
};

export function logo() {
  const word = "LENS HOLD'EM", SPACE = 34, GAP = 9;
  let x = 0;
  const letters = [];
  for (const ch of word) {
    if (ch === ' ') { x += SPACE; continue; }
    const g = GLYPHS[ch];
    letters.push({ x, g });
    x += g.w + GAP + 4;
  }
  const textW = x - GAP - 4;
  const art = textW + 300, H = 150;           // drawing units; shown 520 x 60
  const left = (art - textW) / 2, top = 24;
  const glyphs = (fill, extra = '') => letters.map(({ x: lx, g }) =>
    `<g transform="translate(${f(left + lx)} ${top})">${g.d.map(d => `<path d="${d}" fill="${fill}" fill-rule="evenodd" ${extra}/>`).join('')}</g>`).join('');
  const defs =
    grad('brass', [[0, '#fff6d4'], [0.2, '#f8d987'], [0.5, '#dfa843'], [0.56, '#b57a26'], [0.78, '#e8b857'], [1, '#ffe29a']], `x1="0" y1="${top}" x2="0" y2="${top + 100}" gradientUnits="userSpaceOnUse"`) +
    grad('horn', [[0, '#f7ead0'], [1, '#c19a5e']]);
  let s = '';
  // carved depth, then keyline, then the brass face
  s += `<g transform="translate(0 11)">${glyphs('#2b1707', 'stroke="#2b1707" stroke-width="9" stroke-linejoin="round"')}</g>`;
  s += `<g transform="translate(0 6)">${glyphs('#7c4a1c', 'stroke="#7c4a1c" stroke-width="3" stroke-linejoin="round"')}</g>`;
  s += glyphs('none', 'stroke="#3a2008" stroke-width="7" stroke-linejoin="round"');
  s += glyphs('url(#brass)');
  // a soft line of lamp light across the top of the letters
  s += `<clipPath id="face">${letters.map(({ x: lx, g }) => g.d.map(d => `<path d="${d}" clip-rule="evenodd" transform="translate(${f(left + lx)} ${top})"/>`).join('')).join('')}</clipPath>`;
  s += `<g clip-path="url(#face)"><rect x="0" y="${top + 3}" width="${art}" height="4" fill="#fffdf2" opacity="0.85"/><rect x="0" y="${top + 52}" width="${art}" height="3" fill="#6e4514" opacity="0.6"/></g>`;
  // antlers: a broad moose palm with five tines and a brow tine
  const antler = 'M126,108C112,108 101,105 91,99C70,101 42,99 23,87C12,80 4,70 2,56C9,61 17,64 25,63C17,52 10,38 10,21C21,29 28,40 39,46C33,34 31,20 35,5C45,15 50,29 56,40C55,27 58,15 67,4C73,16 74,30 72,42C77,33 84,27 95,23C91,33 88,43 88,52C90,68 96,80 107,89C113,93 119,96 126,97Z';
  const brow = 'M100,101C89,104 76,109 64,120C79,121 96,116 110,107Z';
  const bone = d => `<path d="${d}" fill="#000" opacity="0.5" transform="translate(3 7)"/><path d="${d}" fill="url(#horn)" stroke="#4a2c12" stroke-width="3.4" stroke-linejoin="round"/>`;
  const one = bone(brow) + bone(antler) +
    `<path d="M106,97C80,94 52,86 30,68M66,89C54,73 44,60 38,47M80,91C72,72 66,52 64,30M95,88C87,70 83,52 87,39" fill="none" stroke="#9a7340" stroke-width="2.6" stroke-linecap="round" opacity="0.75"/>`;
  s += `<g transform="translate(${f(left - 146)} ${top - 10})">${one}</g>`;
  s += `<g transform="translate(${f(left + textW + 146)} ${top - 10}) scale(-1 1)">${one}</g>`;
  return svg(art, H, s, defs);
}
