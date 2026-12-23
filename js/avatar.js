// Puppet avatars: felt puppets built in code, swapped for the art GLBs in assets/parts/ when they exist.
// buildAvatar(avatar) -> {group, play(action), update(dt), dispose()}   (SPEC.md, "js/avatar.js")
// A code-built puppet is 5 draw calls: head, face (moving bits), torso, arms, paw shadows.
import * as THREE from 'three';
import { HEADS, OUTFITS, HATS, GLASSES, TINTS, cleanAvatar } from '../shared/catalog.js';

const { Vector3: V3, Color, Matrix4, Matrix3, Quaternion, Euler, BufferGeometry, BufferAttribute } = THREE;

const TAU = Math.PI * 2;
const TZ = -0.15;              // torso centre, behind the table edge
const NECK_Y = 0.30;
const HEAD_SCALE = 1.14;       // code-built heads are a touch oversized, like real puppets
const STEP = 1 / 14;           // stop-motion pose rate
const VIEWER = new V3(0, 1.40, 1.25);
const ON_RAIL = 0.064;         // wrist height of a paw resting on the table's rail
const BRASS = '#d8a94e', IVORY = '#ece3cc', DARK = '#2b2226', MOUTH = '#6a2226';

const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

// ---------- noise and canvas textures ----------

function mulberry(seed) {
  return () => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function hash(x, y, z) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177);
  h = Math.imul(h ^ h >>> 13, 1103515245);
  return ((h ^ h >>> 16) >>> 0) / 4294967295;
}

function noise(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const s = v => v * v * (3 - 2 * v);
  const u = s(x - xi), v = s(y - yi), w = s(z - zi);
  const face = k => lerp(lerp(hash(xi, yi, k), hash(xi + 1, yi, k), u), lerp(hash(xi, yi + 1, k), hash(xi + 1, yi + 1, k), u), v);
  return lerp(face(zi), face(zi + 1), w);
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

let fibreTile = null;
/** 256x256 brightness factors of pressed wool: short crossing fibres, tileable. */
function fibres() {
  if (fibreTile) return fibreTile;
  const c = canvas(256, 256), g = c.getContext('2d', { willReadFrequently: true }), r = mulberry(7);
  g.fillStyle = '#808080';
  g.fillRect(0, 0, 256, 256);
  g.lineCap = 'round';
  for (let i = 0; i < 5200; i++) {
    const x = r() * 256, y = r() * 256, a = r() * TAU, len = 3 + r() * 8, v = r() < 0.5 ? 40 : 225;
    g.strokeStyle = `rgba(${v},${v},${v},${0.16 + r() * 0.3})`;
    g.lineWidth = 0.8 + r() * 1.2;
    for (const ox of [-256, 0, 256]) {
      for (const oy of [-256, 0, 256]) {
        if (x + ox < -12 || x + ox > 268 || y + oy < -12 || y + oy > 268) continue;
        g.beginPath();
        g.moveTo(x + ox, y + oy);
        g.quadraticCurveTo(x + ox + Math.cos(a + 0.6) * len * 0.5, y + oy + Math.sin(a + 0.6) * len * 0.5,
          x + ox + Math.cos(a) * len, y + oy + Math.sin(a) * len);
        g.stroke();
      }
    }
  }
  const d = g.getImageData(0, 0, 256, 256).data;
  fibreTile = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) fibreTile[i] = 1 + (d[i * 4] - 128) / 255 * 0.55;
  return fibreTile;
}

let fuzzTex = null;
/**
 * The nap of wool, felt and fur as a tileable height picture: clumps and hanging strands.
 * The felt material bumps the surface with it, speckles the colour and frays the silhouette.
 */
function fuzzTexture() {
  if (fuzzTex) return fuzzTex;
  const S = 256, c = canvas(S, S), g = c.getContext('2d', { willReadFrequently: true }), r = mulberry(101);
  g.fillStyle = '#808080';
  g.fillRect(0, 0, S, S);
  g.lineCap = 'round';
  const wrapped = (x, y, reach, draw) => {
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        if (x + ox > -reach && x + ox < S + reach && y + oy > -reach && y + oy < S + reach) draw(x + ox, y + oy);
      }
    }
  };
  // clumps about 1.5 cm across, so the nap still shows from across the table
  for (let i = 0; i < 520; i++) {
    const x = r() * S, y = r() * S, rad = 6 + r() * 9, v = r() < 0.5 ? 0 : 255, a = 0.25 + r() * 0.3;
    wrapped(x, y, rad, (px, py) => {
      const gr = g.createRadialGradient(px, py, 0, px, py, rad);
      gr.addColorStop(0, `rgba(${v},${v},${v},${a})`);
      gr.addColorStop(1, `rgba(${v},${v},${v},0)`);
      g.fillStyle = gr;
      g.fillRect(px - rad, py - rad, rad * 2, rad * 2);
    });
  }
  // strands, mostly hanging downwards
  for (let i = 0; i < 2400; i++) {
    const x = r() * S, y = r() * S, a = Math.PI / 2 + (r() - 0.5) * 1.7, len = 6 + r() * 12, v = r() < 0.5 ? 0 : 255;
    const style = `rgba(${v},${v},${v},${0.3 + r() * 0.45})`, width = 1.6 + r() * 2.2, bend = (r() - 0.5) * 1.4;
    wrapped(x, y, 20, (px, py) => {
      g.strokeStyle = style;
      g.lineWidth = width;
      g.beginPath();
      g.moveTo(px, py);
      g.quadraticCurveTo(px + Math.cos(a + bend) * len * 0.5, py + Math.sin(a + bend) * len * 0.5, px + Math.cos(a) * len, py + Math.sin(a) * len);
      g.stroke();
    });
  }
  const img = g.getImageData(0, 0, S, S), d = img.data;
  let sum = 0, square = 0;
  for (let i = 0; i < d.length; i += 4) { sum += d[i]; square += d[i] * d[i]; }
  const mean = sum / (S * S), spread = Math.sqrt(square / (S * S) - mean * mean) || 1;
  for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = clamp(128 + (d[i] - mean) / spread * 58, 0, 255);
  // the corner stays exactly mid grey: glossy parts (eyes, noses, brass) sample only there
  for (const [x, y] of [[0, 0], [S - 1, 0], [0, S - 1], [S - 1, S - 1], [1, 0], [0, 1], [1, 1]]) d.fill(128, (y * S + x) * 4, (y * S + x) * 4 + 3);
  g.putImageData(img, 0, 0);
  fuzzTex = new THREE.CanvasTexture(c);
  fuzzTex.wrapS = fuzzTex.wrapT = THREE.RepeatWrapping;
  fuzzTex.anisotropy = 4;
  return fuzzTex;
}

function texture(c) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

// Every atlas is 512x512. Rows 384..512 are plain white felt, coloured by vertex colour.
const RECT_A = { x: 0, y: 0, w: 512, h: 256 };
const RECT_B = { x: 0, y: 256, w: 256, h: 128 };
const RECT_C = { x: 256, y: 256, w: 256, h: 128 };
const SWATCH = { x: 4, y: 452, w: 504, h: 56 };

function fillFelt(img, y0, y1) {
  const f = fibres(), d = img.data;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < 512; x++) {
      const v = 246 * f[(y & 255) * 256 + (x & 255)], i = (y * 512 + x) * 4;
      d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
    }
  }
}

const rgb = hex => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const mix = (a, b, k) => k <= 0 ? a : k >= 1 ? b : [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

/** Paint a surface's markings, given as a function of the 3D point, into its atlas rectangle. */
function paintRect(img, rect, surf, paint) {
  const f = fibres(), d = img.data;
  for (let j = 0; j < rect.h; j++) {
    for (let i = 0; i < rect.w; i++) {
      const p = surf((i + 0.5) / rect.w, (j + 0.5) / rect.h);
      // ragged, felted edges between colours
      const jx = (noise(p.x * 170, p.y * 170, p.z * 170) - 0.5) * 0.012;
      const jy = (noise(p.y * 170 + 9, p.z * 170, p.x * 170) - 0.5) * 0.012;
      const c = paint(p.x + jx, p.y + jy, p.z);
      const x = rect.x + i, y = rect.y + j;
      const k = f[(y & 255) * 256 + (x & 255)] * (0.9 + 0.2 * noise(p.x * 45, p.y * 45, p.z * 45));
      const n = (y * 512 + x) * 4;
      d[n] = c[0] * k; d[n + 1] = c[1] * k; d[n + 2] = c[2] * k; d[n + 3] = 255;
    }
  }
}

const textures = new Map();
function cached(key, make) {
  let v = textures.get(key);
  if (!v) textures.set(key, v = make());
  return v;
}

// Colourways of the knit, velvet and duster patterns, and which pattern each one uses.
const DYE = {
  knit: ['#d6c7a2', '#a8946c', '#eee2c2', '#9f8a62', '#8b764f', '#dccda8', '#f3e8ca'],
  baker: ['#c4673a', '#8e4524', '#e08c58', '#8a4222', '#763619', '#cc7244', '#ea9864'],
  velvet: ['#7a2038', 'rgba(190,80,100,.34)', 'rgba(35,4,14,.38)', 'rgba(225,140,150,.16)'],
  plum: ['#7a478c', 'rgba(184,140,205,.36)', 'rgba(32,10,44,.36)', 'rgba(214,180,232,.17)'],
  duster: ['#9a7248', 'rgba(205,170,120,.4)', 'rgba(70,45,25,.35)', 'rgba(70,42,22,.45)', '#e2c692'],
  olive: ['#75843a', 'rgba(170,188,104,.42)', 'rgba(40,52,14,.35)', 'rgba(40,50,16,.45)', '#ddd89e'],
};
const PATTERN = { baker: 'knit', plum: 'velvet', olive: 'duster' };

// Cloth patterns are drawn at about 512 px per metre.
function drawCloth(g, style) {
  const outfit = PATTERN[style] || style, dye = DYE[style];
  const W = 512, H = 448, r = mulberry(31 + outfit.length);
  const fill = c => { g.fillStyle = c; g.fillRect(0, 0, W, H); };
  const line = (color, width, pts) => {
    g.strokeStyle = color; g.lineWidth = width;
    g.beginPath();
    pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y));
    g.stroke();
  };
  g.lineCap = g.lineJoin = 'round';
  if (outfit === 'knit') {
    fill(dye[0]);
    for (let x0 = 0; x0 < W; x0 += 64) {
      // little V stitches between the cables
      for (let y = -8; y < H; y += 11) {
        for (const x of [x0 + 7, x0 + 57]) {
          line(dye[1], 4.5, [[x - 6, y], [x, y + 8], [x + 6, y]]);
          line(dye[2], 2.5, [[x - 6, y - 3], [x, y + 5], [x + 6, y - 3]]);
        }
      }
      g.fillStyle = dye[3]; g.fillRect(x0 + 16, 0, 32, H);
      // two twisting strands
      for (let y = -48; y < H; y += 48) {
        for (const dir of [1, -1]) {
          const strand = [];
          for (let k = 0; k <= 8; k++) strand.push([x0 + 32 - dir * 8 * Math.cos(k / 8 * Math.PI), y + k * 6]);
          line(dye[4], 17, strand);
          line(dye[5], 13, strand);
          line(dye[6], 5, strand.map(([x, yy]) => [x - 2, yy - 2]));
        }
      }
    }
  } else if (outfit === 'watchmaker') {
    // a pinstriped work shirt
    fill('#e6ddc6');
    for (let x = 0; x < W; x += 21) {
      line('rgba(92,104,128,.6)', 4, [[x, 0], [x, H]]);
      line('rgba(150,96,60,.4)', 1.5, [[x + 10, 0], [x + 10, H]]);
    }
    for (let y = 0; y < H; y += 6) line('rgba(120,100,70,.12)', 1.5, [[0, y], [W, y]]);
  } else if (outfit === 'plaid') {
    fill('#b4252f');
    for (let x = 0; x < W; x += 64) { g.fillStyle = 'rgba(30,12,14,.62)'; g.fillRect(x, 0, 30, H); }
    for (let y = 0; y < H; y += 64) { g.fillStyle = 'rgba(30,12,14,.62)'; g.fillRect(0, y, W, 30); }
    for (let x = 46; x < W; x += 64) line('rgba(232,200,140,.55)', 2.5, [[x, 0], [x, H]]);
    for (let y = 46; y < H; y += 64) line('rgba(232,200,140,.55)', 2.5, [[0, y], [W, y]]);
    for (let k = -H; k < W; k += 5) line('rgba(0,0,0,.14)', 1.2, [[k, 0], [k + H, H]]);
  } else if (outfit === 'velvet') {
    fill(dye[0]);
    for (let i = 0; i < 90; i++) {
      const x = r() * W, y = r() * H, rad = 20 + r() * 55;
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, r() < 0.55 ? dye[1] : dye[2]);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    for (let i = 0; i < 9000; i++) line(dye[3], 1.3, [[r() * W, r() * H], [r() * W, r() * H]].map((p, k, a) => k ? [a[0][0] + 1, a[0][1] + 3] : p));
  } else if (outfit === 'corduroy') {
    fill('#b07e2e');
    for (let x = 0; x < W; x += 12.8) {
      g.fillStyle = '#8c6122'; g.fillRect(x, 0, 4.5, H);
      g.fillStyle = '#c6933e'; g.fillRect(x + 6, 0, 4.5, H);
    }
  } else if (outfit === 'duster') {
    fill(dye[0]);
    for (let i = 0; i < 70; i++) {
      const x = r() * W, y = r() * H, rad = 15 + r() * 45;
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, r() < 0.5 ? dye[1] : dye[2]);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    for (let i = 0; i < 150; i++) {
      const x = r() * W, y = r() * H;
      line(dye[3], 1.6, [[x, y], [x + 8 + r() * 20, y + r() * 10 - 5]]);
    }
    g.setLineDash([9, 7]);
    for (let x = 30; x < W; x += 128) line(dye[4], 3, [[x, 0], [x, H]]);
    g.setLineDash([]);
  } else {
    fill('#3a5186');
    for (let k = -H; k < W; k += 11) {
      line('rgba(150,175,225,.17)', 3.5, [[k, 0], [k + H, H]]);
      line('rgba(10,18,44,.18)', 3.5, [[k + 5, 0], [k + 5 + H, H]]);
    }
  }
}

function outfitTexture(outfit) {
  return cached('cloth:' + outfit, () => {
    const c = canvas(512, 512), g = c.getContext('2d', { willReadFrequently: true });
    drawCloth(g, outfit);
    const img = g.getImageData(0, 0, 512, 512), f = fibres(), d = img.data;
    for (let y = 0; y < 448; y++) {
      for (let x = 0; x < 512; x++) {
        const k = f[(y & 255) * 256 + (x & 255)], i = (y * 512 + x) * 4;
        d[i] *= k; d[i + 1] *= k; d[i + 2] *= k;
      }
    }
    fillFelt(img, 448, 512);
    g.putImageData(img, 0, 0);
    return texture(c);
  });
}

function headTexture(name, jobs) {
  return cached('head:' + name, () => {
    const c = canvas(512, 512), g = c.getContext('2d', { willReadFrequently: true });
    const img = g.createImageData(512, 512);
    fillFelt(img, 0, 512);
    for (const j of jobs) paintRect(img, j.rect, j.surf, j.paint);
    g.putImageData(img, 0, 0);
    return texture(c);
  });
}

const plainTexture = () => cached('plain', () => {
  const c = canvas(512, 512), g = c.getContext('2d');
  const img = g.createImageData(512, 512);
  fillFelt(img, 0, 512);
  g.putImageData(img, 0, 0);
  return texture(c);
});

// ---------- materials ----------

/**
 * Lambert made woolly: a canvas-drawn nap that bumps and speckles the surface (following the `rest`
 * positions, so it stays put as parts move), a warm key from the upper side and a ragged backlit rim.
 * Glossy parts and art models have rest = 0 and stay smooth.
 */
function feltMaterial(params, napStrength = 1) {
  const m = new THREE.MeshLambertMaterial(params);
  m.onBeforeCompile = shader => {
    shader.uniforms.fuzzMap = { value: fuzzTexture() };
    shader.uniforms.napStrength = { value: napStrength };
    shader.vertexShader = 'attribute vec3 rest;\nvarying vec3 vRest;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vRest = rest;');
    shader.fragmentShader = 'uniform sampler2D fuzzMap;\nuniform float napStrength;\nvarying vec3 vRest;\n' + shader.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec3 q = vRest * 4.0;   // one tile of nap is 25 cm
        float nap = 0.5 * (texture2D(fuzzMap, vec2(q.x + 0.7 * q.z, q.y)).r + texture2D(fuzzMap, vec2(q.z - 0.7 * q.x, q.y + 0.45 * q.x)).r);
        diffuseColor.rgb *= 1.0 + (nap - 0.5) * 0.55 * napStrength;`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec2 slope = vec2(dFdx(nap), dFdy(nap)) * 2.0 * napStrength;
          vec3 sx = normalize(dFdx(-vViewPosition)), sy = normalize(dFdy(-vViewPosition));
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
          float det = dot(sx, r1) * faceDirection;
          normal = normalize(abs(det) * normal - sign(det) * (slope.x * r1 + slope.y * r2));
        }`)
      .replace('#include <opaque_fragment>', `
        {
          vec3 eye = normalize(vViewPosition);
          float edge = 1.0 - clamp(dot(eye, normal), 0.0, 1.0);
          #ifdef USE_MAP
            // loose hairs: painted fur and cloth (not the plain parts) get a ragged outline
            if (vMapUv.y > 0.26 && 1.0 - dot(eye, nonPerturbedNormal) > 0.68 && nap < 0.44) discard;
          #endif
          // less flat fill, more lamp: a warm key from the upper right, darker undersides
          outgoingLight -= reflectedLight.indirectDiffuse * 0.34;
          float keyLight = max(dot(normal, vec3(0.61, 0.56, 0.56)), 0.0);
          outgoingLight += diffuseColor.rgb * vec3(1.0, 0.7, 0.4) * keyLight * keyLight * 0.45;
          outgoingLight *= mix(vec3(0.6, 0.53, 0.5), vec3(1.04, 0.99, 0.93), smoothstep(-0.75, 0.4, normal.y));
          // backlight catching the hairs, strongest from above and the left
          float side = clamp(0.55 + 0.6 * normal.y - 0.45 * normal.x, 0.0, 1.0);
          float halo = edge * edge * edge * side * (0.2 + 1.7 * nap);
          outgoingLight += (diffuseColor.rgb * vec3(1.45, 0.98, 0.56) + vec3(0.07, 0.03, 0.008)) * halo;
          outgoingLight += diffuseColor.rgb * 0.08;
        }
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => 'felt-puppet-nap';
  return m;
}

const materials = new Map();
function material(key, make) {
  let m = materials.get(key);
  if (!m) materials.set(key, m = make());
  return m;
}
// Cloth takes a gentler nap than fur so its pattern reads; knit and corduroy also stand out in relief.
const atlasMaterial = (key, tex) => material(key, () => feltMaterial(
  { map: tex, vertexColors: true, ...(/^outfit:(knit|baker|corduroy)$/.test(key) && { bumpMap: tex, bumpScale: 3 }) },
  key.startsWith('outfit:') ? 0.6 : 1));

// ---------- geometry ----------

function geometry(pos, uv, col, index) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  g.setIndex(index);
  return g;
}

/** Smooth normals across seams and poles. */
function weldNormals(g) {
  g.computeVertexNormals();
  const p = g.attributes.position, n = g.attributes.normal, sums = new Map(), keys = [];
  for (let i = 0; i < p.count; i++) {
    const k = `${Math.round(p.getX(i) * 2e4)},${Math.round(p.getY(i) * 2e4)},${Math.round(p.getZ(i) * 2e4)}`;
    keys.push(k);
    let s = sums.get(k);
    if (!s) sums.set(k, s = [0, 0, 0]);
    s[0] += n.getX(i); s[1] += n.getY(i); s[2] += n.getZ(i);
  }
  for (let i = 0; i < p.count; i++) {
    const s = sums.get(keys[i]), l = Math.hypot(s[0], s[1], s[2]) || 1;
    n.setXYZ(i, s[0] / l, s[1] / l, s[2] / l);
  }
  return g;
}

const colorOf = c => c instanceof Color ? c : new Color(c);

/** A sheet over surf(s,t) -> {x,y,z}; s runs left to right and t top to bottom as seen from outside. */
function sheet(surf, nu, nv, color, uvOf) {
  const pos = [], uv = [], col = [], index = [];
  const fn = typeof color === 'function' ? color : null, flat = fn ? null : colorOf(color);
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const s = i / nu, t = j / nv, p = surf(s, t);
      pos.push(p.x, p.y, p.z);
      uv.push(...(uvOf ? uvOf(s, t) : [(SWATCH.x + s * SWATCH.w) / 512, 1 - (SWATCH.y + t * SWATCH.h) / 512]));
      const c = fn ? fn(p, s, t) : flat;
      col.push(c.r, c.g, c.b);
    }
  }
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i, b = a + nu + 1;
      index.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return weldNormals(geometry(pos, uv, col, index));
}

const inRect = rect => (s, t) => [(rect.x + 0.5 + s * (rect.w - 1)) / 512, 1 - (rect.y + 0.5 + t * (rect.h - 1)) / 512];

const blobSurf = (cx, cy, cz, rx, ry, rz, deform) => (s, t) => {
  const phi = (s - 0.5) * TAU, th = t * Math.PI;
  const p = { x: rx * Math.sin(th) * Math.sin(phi), y: ry * Math.cos(th), z: rz * Math.sin(th) * Math.cos(phi) };
  if (deform) deform(p);
  p.x += cx; p.y += cy; p.z += cz;
  return p;
};

/** Turn any three.js geometry into a part of an atlas mesh: plain felt UVs and one vertex colour. */
function part(g, color) {
  const n = g.attributes.position.count, uv = g.attributes.uv, col = new Float32Array(n * 3), c = colorOf(color);
  for (let i = 0; i < n; i++) {
    const u = uv ? clamp(uv.getX(i)) : 0.5, v = uv ? clamp(uv.getY(i)) : 0.5;
    uv?.setXY(i, (SWATCH.x + u * SWATCH.w) / 512, 1 - (SWATCH.y + v * SWATCH.h) / 512);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new BufferAttribute(col, 3));
  if (!g.index) g.setIndex([...Array(n).keys()]);
  return g;
}

/** Ellipsoid. o: {w, h (segments), rot: [x,y,z]} */
function ball(color, x, y, z, rx, ry = rx, rz = rx, o = {}) {
  const g = new THREE.SphereGeometry(1, o.w || 10, o.h || 7);
  g.scale(rx, ry, rz);
  if (o.rot) g.applyMatrix4(new Matrix4().makeRotationFromEuler(new Euler(...o.rot)));
  g.translate(x, y, z);
  return part(g, color);
}

/** Cone from a base point towards a tip point. */
function spike(color, from, to, radius, seg = 7, flat = 1) {
  const a = new V3(...from), d = new V3(...to).sub(a), len = d.length();
  const g = new THREE.ConeGeometry(radius, len, seg, 1);
  g.scale(1, 1, flat);
  g.translate(0, len / 2, 0);
  g.applyQuaternion(new Quaternion().setFromUnitVectors(new V3(0, 1, 0), d.normalize()));
  g.translate(a.x, a.y, a.z);
  return part(g, color);
}

/** Rounded tube through points; radius is a number or f(t). */
function tube(color, points, radius, seg = 6, rings = 10) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new V3(...p)));
  const rad = typeof radius === 'function' ? radius : () => radius;
  const pos = [], uv = [], col = [], index = [], c = colorOf(color);
  const n = new V3(), b = new V3(), t = new V3();
  let first = true;
  for (let i = -1; i <= rings + 1; i++) {
    const k = clamp(i / rings), cap = i < 0 || i > rings;
    const p = curve.getPoint(k);
    curve.getTangent(k, t);
    if (first) { n.set(0, 0, 1); if (Math.abs(t.z) > 0.9) n.set(1, 0, 0); first = false; }
    n.addScaledVector(t, -n.dot(t)).normalize();
    b.crossVectors(t, n);
    const r = cap ? 0.0001 : rad(k);
    if (cap) p.addScaledVector(t, (i < 0 ? -1 : 1) * rad(k) * 0.6);
    for (let j = 0; j <= seg; j++) {
      const a = j / seg * TAU, cs = Math.cos(a) * r, sn = Math.sin(a) * r;
      pos.push(p.x + n.x * cs + b.x * sn, p.y + n.y * cs + b.y * sn, p.z + n.z * cs + b.z * sn);
      uv.push((SWATCH.x + j / seg * SWATCH.w) / 512, 1 - (SWATCH.y + k * SWATCH.h) / 512);
      col.push(c.r, c.g, c.b);
    }
  }
  for (let i = 0; i < rings + 2; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * (seg + 1) + j, d = a + seg + 1;
      index.push(a, a + 1, d, d, a + 1, d + 1);
    }
  }
  return weldNormals(geometry(pos, uv, col, index));
}

/** A curled lock of wool, thick at the root. */
const tuft = (color, root, mid, tip, r) => tube(color, [root, mid, tip], t => r * (1 - t * 0.94), 6, 6);

/** A line stitched across the front of an ellipsoid muzzle: points are [x, y]. */
const stitch = (color, [cx, cy, cz], [rx, ry, rz], points, r) => tube(color, points.map(([x, y]) =>
  [cx + x, y, cz + rz * Math.sqrt(Math.max(0, 1 - (x / rx) ** 2 - ((y - cy) / ry) ** 2)) + r * 0.5]), r, 5, 12);

/** Solid of revolution; profile is [[r, y], ...] from the bottom centre, out, up and back in. */
function lathe(color, profile, seg = 24, deform) {
  const g = new THREE.LatheGeometry(profile.map(p => new THREE.Vector2(...p)), seg);
  if (deform) {
    const p = g.attributes.position, v = new V3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      deform(v);
      p.setXYZ(i, v.x, v.y, v.z);
    }
  }
  g.computeVertexNormals();
  return part(g, color);
}

function torus(color, R, r, x, y, z, o = {}) {
  const g = new THREE.TorusGeometry(R, r, o.seg || 5, o.around || 18, o.arc || TAU);
  if (o.rot) g.applyMatrix4(new Matrix4().makeRotationFromEuler(new Euler(...o.rot)));
  if (o.scale) g.scale(...o.scale);
  g.translate(x, y, z);
  return part(g, color);
}

function flip(g) {
  const i = g.index.array;
  for (let k = 0; k < i.length; k += 3) { const t = i[k]; i[k] = i[k + 2]; i[k + 2] = t; }
  return g;
}

/** The left-hand copy of a right-hand part. */
const mirrored = g => flip(g.clone().applyMatrix4(new Matrix4().makeScale(-1, 1, 1)));

/** A part without nap: eyes, noses, teeth, claws, brass. */
function gloss(g) {
  g.setAttribute('rest', new BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3));
  return g;
}

function merge(list) {
  let nv = 0, ni = 0;
  for (const g of list) { nv += g.attributes.position.count; ni += g.index.count; }
  const out = new BufferGeometry();
  const index = new (nv > 65535 ? Uint32Array : Uint16Array)(ni);
  // `rest` is where the nap of the felt is pinned: the unposed position unless a piece says otherwise
  for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2], ['color', 3], ['rest', 3]]) {
    const a = new Float32Array(nv * size);
    let o = 0;
    for (const g of list) {
      const from = g.attributes[name] || g.attributes.position;
      a.set(from.array, o); o += from.count * size;
    }
    out.setAttribute(name, new BufferAttribute(a, size));
  }
  let o = 0, base = 0;
  for (const g of list) {
    for (const i of g.index.array) index[o++] = i + base;
    base += g.attributes.position.count;
  }
  out.setIndex(new BufferAttribute(index, 1));
  list.forEach(g => g.dispose());
  return out;
}

/** Many moving pieces in one mesh: each piece has a pivot and is re-posed on the CPU. */
class Rig {
  constructor(pieces, mat) {
    this.pieces = new Map();
    let start = 0;
    const geoms = [];
    for (const p of pieces) {
      const g = merge(p.geoms), count = g.attributes.position.count;
      this.pieces.set(p.name, { start, count, pivot: new V3(...p.pivot), last: '', pos: g.attributes.position.array.slice(), nrm: g.attributes.normal.array.slice() });
      start += count;
      geoms.push(g);
    }
    this.geometry = merge(geoms);
    this.geometry.computeBoundingSphere();
    this.geometry.boundingSphere.radius *= 1.6;
    this.mesh = new THREE.Mesh(this.geometry, mat);
  }

  /** v: {x,y,z offsets, rx,ry,rz, s, sy} */
  set(name, v) {
    const p = this.pieces.get(name);
    if (!p) return;
    const key = [v.x, v.y, v.z, v.rx, v.ry, v.rz, v.s, v.sy].map(n => Math.round((n || 0) * 1e4)).join();
    if (key === p.last) return;
    p.last = key;
    const s = 1 + (v.s || 0);
    M.compose(P.copy(p.pivot).add(Q3.set(v.x || 0, v.y || 0, v.z || 0)), Q.setFromEuler(E.set(v.rx || 0, v.ry || 0, v.rz || 0, 'ZXY')), Q3.set(s, s + (v.sy || 0), s));
    N.getNormalMatrix(M);
    const pos = this.geometry.attributes.position.array, nrm = this.geometry.attributes.normal.array;
    for (let i = 0, o = p.start * 3; i < p.count; i++, o += 3) {
      P.fromArray(p.pos, i * 3).sub(p.pivot).applyMatrix4(M).toArray(pos, o);
      P.fromArray(p.nrm, i * 3).applyMatrix3(N).normalize().toArray(nrm, o);
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.normal.needsUpdate = true;
  }
}
const M = new Matrix4(), N = new Matrix3(), Q = new Quaternion(), E = new Euler(), P = new V3(), Q3 = new V3();

// ---------- heads ----------
// Head space: origin at the neck bottom, +y up, +z out of the face, about 0.28 tall and 0.30 wide.

function kit(hatOn, tint) {
  const k = {
    hatOn, tint, jobs: [], solid: [], rigs: new Map(),
    rest: { lid: 0.12, angry: 0, brow: 0, jaw: 0 },
    add: (...g) => k.solid.push(...g),
    // a part in the animal's own colour (the chosen tint applies to fur and skin only)
    fur: hex => new Color(hex).multiply(tint),
    skin(surf, nu, nv, rect, paint) {
      k.jobs.push({ surf, rect, paint });
      k.solid.push(sheet(surf, nu, nv, tint, inRect(rect)));
    },
    rig(name, pivot, ...geoms) {
      let r = k.rigs.get(name);
      if (!r) k.rigs.set(name, r = { name, pivot, geoms: [] });
      r.geoms.push(...geoms);
    },
  };
  return k;
}

/** Eyeballs, moving irises and two lids. */
function eyes(k, o) {
  const { x, y, z, r, iris = '#4a2a14', irisR = 0.64, pupil = 0.38, lid, rim = DARK, sy = 1, pupilX = 1 } = o;
  k.eyes = { x, y, z, r };
  for (const side of [-1, 1]) {
    const cx = side * x, name = side < 0 ? 'lidL' : 'lidR';
    k.add(gloss(ball('#f4eeda', cx, y, z, r, r * sy, r * 0.92, { w: 12, h: 8 })));
    k.rig('gaze', [0, y, z],
      gloss(ball(iris, cx, y, z + r * 0.8, r * irisR, r * irisR * sy, r * 0.22, { w: 12, h: 8 })),
      gloss(ball('#1c1214', cx, y, z + r * 0.93, r * pupil * pupilX, r * pupil * sy / Math.sqrt(pupilX), r * 0.14, { w: 10, h: 6 })),
      gloss(ball('#ffffff', cx + r * 0.2, y + r * 0.22 * sy, z + r * 1.07, r * 0.13, r * 0.13, r * 0.06, { w: 6, h: 4 })));
    const R = r * 1.2;
    const cap = new THREE.SphereGeometry(R, 12, 5, 0, TAU, 0, Math.PI * 0.52);
    cap.scale(1, sy, 1);
    cap.translate(cx, y, z);
    k.rig(name, [cx, y, z], part(cap, k.fur(lid)),
      torus(k.fur(rim), R * 0.995, r * 0.09, cx, y - R * 0.06 * sy, z, { rot: [Math.PI / 2, 0, 0], arc: Math.PI, around: 14, seg: 4 }));
  }
}

function brows(k, x, y, z, color, len, thick, roll = 0) {
  for (const side of [-1, 1]) {
    k.rig(side < 0 ? 'browL' : 'browR', [side * x, y, z],
      ball(color, side * x, y, z, len, thick, thick * 1.2, { rot: [0, side * 0.35, side * roll] }),
      ball(color, side * (x + len * 0.55), y - thick * 0.15, z - thick * 0.5, len * 0.6, thick * 0.8, thick, { rot: [0, side * 0.6, side * (roll - 0.3)] }));
  }
}

const nose = (k, x, y, z, rx, ry, rz, color = DARK) => k.add(
  gloss(ball(color, x, y, z, rx, ry, rz, { w: 14, h: 10 })),
  gloss(ball('#f0e8dc', x - rx * 0.35, y + ry * 0.45, z + rz * 0.82, rx * 0.2, ry * 0.16, rz * 0.2, { w: 6, h: 4 })));

const HEAD = {
  badger(k) {
    const white = rgb('#ebe4d0'), black = rgb('#2e282c'), grey = rgb('#665c5c');
    const paint = (x, y, z) => {
      const up = clamp((y - 0.09) / 0.13), cx = 0.036 + up * 0.068, w = 0.008 + clamp((y - 0.1) / 0.06) * 0.031;
      let c = white;
      c = mix(c, grey, smooth(-0.03, -0.085, z));
      c = mix(c, grey, smooth(0.07, 0.045, y));
      if (z > -0.06) c = mix(c, black, smooth(w + 0.004, w - 0.004, Math.abs(Math.abs(x) - cx)) * smooth(0.096, 0.116, y));
      return c;
    };
    k.skin(blobSurf(0, 0.14, 0, 0.14, 0.126, 0.118, p => { const low = smooth(0.02, -0.07, p.y); p.x *= 1 + 0.12 * low; }), 32, 22, RECT_A, paint);
    k.skin(blobSurf(0, 0.108, 0.108, 0.064, 0.05, 0.092, p => { const f = 1 - 0.42 * clamp(p.z / 0.092); p.x *= f; p.y *= f; }), 20, 14, RECT_B, paint);
    nose(k, 0, 0.117, 0.198, 0.029, 0.022, 0.019);
    for (const s of [-1, 1]) {
      // cheek ruff and whiskers
      for (let i = 0; i < 3; i++) k.add(tuft(k.fur('#e2dac6'), [s * 0.1, 0.098 - i * 0.02, 0.02], [s * 0.15, 0.088 - i * 0.028, 0.026], [s * (0.178 - i * 0.012), 0.062 - i * 0.03, 0.012], 0.027 - i * 0.003));
      for (let i = 0; i < 3; i++) k.rig('whisk', [0, 0.095, 0.17], gloss(tube(IVORY, [[s * 0.03, 0.095 - i * 0.01, 0.175], [s * 0.1, 0.098 - i * 0.022, 0.185], [s * 0.165, 0.08 - i * 0.032, 0.16]], t => 0.0022 * (1 - t * 0.7), 4, 6)));
      const ex = s * 0.103, name = s < 0 ? 'earL' : 'earR';
      k.rig(name, [ex, 0.235, -0.01],
        ball(k.fur('#3a3236'), ex, 0.256, -0.01, 0.038, 0.042, 0.022),
        ball(k.fur('#f0eadb'), ex, 0.274, 0.004, 0.027, 0.022, 0.014),
        ball(k.fur('#8a7a76'), ex, 0.25, 0.01, 0.019, 0.022, 0.01));
    }
    k.add(tube(DARK, [[-0.043, 0.066, 0.15], [-0.024, 0.08, 0.177], [0, 0.084, 0.188], [0.024, 0.08, 0.177], [0.043, 0.066, 0.15]], 0.0046, 5, 10));
    k.add(tube(DARK, [[0, 0.084, 0.188], [0, 0.1, 0.195]], 0.0035, 4, 3));
    k.add(ball(MOUTH, 0, 0.078, 0.11, 0.024, 0.01, 0.034));
    k.rig('jaw', [0, 0.085, 0.075], ball(k.fur('#d8cfbb'), 0, 0.067, 0.122, 0.038, 0.019, 0.052));
    eyes(k, { x: 0.056, y: 0.168, z: 0.103, r: 0.027, iris: '#a8741c', lid: '#3a3034', rim: '#8d807a' });
    brows(k, 0.058, 0.203, 0.118, k.fur('#f1ecdc'), 0.034, 0.0105);
    Object.assign(k.rest, { lid: 0.13, angry: 0.36 });
    return { hat: [0, 0.248, -0.008], hatScale: 1, side: 0.142, chin: [0.06, 0.15], neck: '#a59c98', paw: ['mitt', '#3a3236'] };
  },

  moose(k) {
    const brown = rgb('#855030'), dark = rgb('#5c3520'), tan = rgb('#b88a5e');
    k.skin(blobSurf(0, 0.172, -0.012, 0.106, 0.114, 0.102), 24, 18, RECT_A, (x, y) => {
      let c = mix(brown, dark, smooth(0.235, 0.28, y));
      return mix(c, tan, smooth(0.035, 0.012, Math.hypot(Math.abs(x) - 0.05, (y - 0.238) * 1.6)));
    });
    // the great big nose
    k.skin(blobSurf(0, 0.09, 0.092, 0.08, 0.072, 0.088, p => { const low = smooth(0.03, -0.05, p.y); p.x *= 1 + 0.1 * low; p.z *= 1 + 0.06 * low; }), 24, 16, RECT_B,
      (x, y, z) => mix(rgb('#8d5a36'), tan, smooth(0.11, 0.06, y) * smooth(0.06, 0.12, z)));
    for (const s of [-1, 1]) k.add(gloss(ball(DARK, s * 0.037, 0.108, 0.172, 0.014, 0.021, 0.009, { rot: [0, s * 0.45, s * 0.35] })),
      torus(k.fur('#a5764e'), 0.018, 0.0055, s * 0.037, 0.108, 0.169, { rot: [0, s * 0.45, s * 0.35], scale: [1, 1.3, 1] }));
    k.add(ball(MOUTH, 0, 0.035, 0.1, 0.05, 0.022, 0.055));
    for (const s of [-1, 1]) k.add(gloss(ball('#fbf5e2', s * 0.0125, 0.027, 0.141, 0.0115, 0.017, 0.007)));
    k.add(stitch(DARK, [0, 0.09, 0.094], [0.086, 0.074, 0.091], [[-0.064, 0.066], [-0.04, 0.042], [0, 0.036], [0.04, 0.042], [0.064, 0.066]], 0.0042));
    k.rig('jaw', [0, 0.045, 0.04],
      ball(k.fur('#8a5634'), 0, 0.006, 0.09, 0.054, 0.021, 0.064, { w: 16, h: 10 }),
      tuft(k.fur('#5c3520'), [0, -0.004, 0.074], [0, -0.032, 0.09], [0, -0.062, 0.078], 0.018));
    eyes(k, { x: 0.046, y: 0.21, z: 0.07, r: 0.033, iris: '#5a3214', irisR: 0.56, pupil: 0.33, lid: '#80492a', rim: '#3e2414' });
    brows(k, 0.052, 0.25, 0.076, k.fur('#4a2a18'), 0.027, 0.0085, -0.12);
    // forelock
    for (let i = -2; i <= 2; i++) k.add(tuft(k.fur(i % 2 ? '#5c3520' : '#6e4026'), [i * 0.014, 0.268, 0.022], [i * 0.022, 0.31 - Math.abs(i) * 0.01, 0.042], [i * 0.038 + 0.01, 0.318 - Math.abs(i) * 0.014, 0.06 - Math.abs(i) * 0.008], 0.015));
    // leaf ears
    for (const s of [-1, 1]) {
      const name = s < 0 ? 'earL' : 'earR', drop = k.hatOn ? -0.028 : 0;
      k.rig(name, [s * 0.09, 0.205 + drop, -0.02],
        ball(k.fur('#7a472a'), s * 0.142, 0.213 + drop, -0.02, 0.062, 0.028, 0.02, { rot: [0, 0, s * 0.22] }),
        ball(k.fur('#c09070'), s * 0.148, 0.215 + drop, -0.004, 0.043, 0.015, 0.008, { rot: [0, 0, s * 0.22] }));
    }
    // palmate antlers
    const sh = new THREE.Shape();
    sh.moveTo(0, -0.012);
    sh.quadraticCurveTo(0.06, -0.012, 0.1, 0.012);
    sh.quadraticCurveTo(0.17, 0.012, 0.2, 0.075);
    for (const [vx, vy, tx, ty, nx, ny] of [[0.208, 0.09, 0.218, 0.142, 0.17, 0.085], [0.165, 0.085, 0.156, 0.166, 0.124, 0.092], [0.118, 0.09, 0.096, 0.162, 0.074, 0.082], [0.066, 0.078, 0.034, 0.132, 0.03, 0.06]]) {
      sh.lineTo(vx, vy);
      sh.quadraticCurveTo(tx - 0.014, ty - 0.012, tx, ty);
      sh.quadraticCurveTo(tx + 0.016, ty - 0.008, (tx + nx) / 2 + 0.012, (ty + ny) / 2);
      sh.lineTo(nx, ny);
    }
    sh.quadraticCurveTo(0.012, 0.05, 0, 0.016);
    const ex = new THREE.ExtrudeGeometry(sh, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.009, bevelSize: 0.009, bevelSegments: 2, curveSegments: 3 });
    ex.deleteAttribute('uv');
    ex.setAttribute('uv', new BufferAttribute(new Float32Array(ex.attributes.position.count * 2).fill(0.5), 2));
    ex.translate(0, 0, -0.006);
    const bend = ex.attributes.position;
    for (let i = 0; i < bend.count; i++) bend.setZ(i, bend.getZ(i) + bend.getX(i) ** 2 * 1.1);
    const antler = weldNormals(part(ex, '#dcb985'));
    antler.applyMatrix4(new Matrix4().makeRotationFromEuler(new Euler(-0.12, 0, 0.2)));
    antler.translate(0.098, 0.285, -0.03);
    const stem = tube('#c29a66', [[0.045, 0.262, -0.01], [0.07, 0.292, -0.025], [0.112, 0.29, -0.03]], t => 0.022 - t * 0.006, 7, 6);
    k.rig('antler', [0, 0.27, -0.02], mirrored(antler), mirrored(stem), antler, stem);
    Object.assign(k.rest, { lid: 0.02, jaw: 0.1, brow: 0.004 });
    return { hat: [0, 0.272, -0.012], hatScale: 0.8, side: 0.108, chin: [0.0, 0.14], neck: '#6e4026', paw: ['hoof', '#6a3f24'] };
  },

  frog(k) {
    const green = rgb('#76993f'), deep = rgb('#4f6a2b'), belly = rgb('#cdc57a');
    const skin = (x, y, z) => {
      let c = mix(green, deep, smooth(0.6, 0.72, noise(x * 48 + 3, y * 48, z * 48)));
      return mix(c, belly, smooth(0.092, 0.07, y));
    };
    k.skin(blobSurf(0, 0.11, 0, 0.148, 0.092, 0.116, p => {
      const low = smooth(0.03, -0.05, p.y);
      p.x *= 1 + 0.06 * low; p.z *= 1 + 0.05 * low; if (p.y < -0.06) p.y = -0.06 + (p.y + 0.06) * 0.5;
    }), 26, 18, RECT_A, skin);
    for (const s of [-1, 1]) {
      k.skin(blobSurf(s * 0.068, 0.188, 0.022, 0.053, 0.052, 0.05), 14, 10, s < 0 ? RECT_B : RECT_C, skin);
      k.add(torus(k.fur('#5d7a30'), 0.04, 0.006, s * 0.069, 0.196, 0.058, { rot: [0, 0, Math.PI + 0.45], arc: Math.PI - 0.9, around: 14, seg: 5 }));
      k.add(ball(DARK, s * 0.016, 0.142, 0.115, 0.005, 0.0045, 0.004));
      for (const [wx, wy, wz, wr] of [[0.11, 0.14, 0.066, 0.012], [0.132, 0.116, 0.04, 0.009], [0.09, 0.158, 0.06, 0.008]]) k.add(ball(k.fur('#86a84c'), s * wx, wy, wz, wr, wr * 0.7, wr));
    }
    k.add(tube('#2c3016', [[-0.132, 0.104, 0.056], [-0.082, 0.083, 0.1], [0, 0.08, 0.121], [0.082, 0.083, 0.1], [0.132, 0.104, 0.056]], 0.0052, 5, 14));
    k.add(ball(MOUTH, 0, 0.072, 0.062, 0.082, 0.018, 0.048));
    k.rig('jaw', [0, 0.082, 0.02], ball(k.fur('#bcb86c'), 0, 0.058, 0.047, 0.118, 0.028, 0.072, { w: 14, h: 8 }));
    k.rig('throat', [0, 0.055, 0.02], ball(k.fur('#d6cd86'), 0, 0.032, 0.034, 0.074, 0.034, 0.062, { w: 12, h: 8 }));
    // the old watchmaker's moustache and brows: loose locks of oatmeal wool from a fluffy root
    const rnd = mulberry(23), wool = ['#c9bea6', '#ada28c', '#ded5c0'], jitter = () => (rnd() - 0.5) * 0.013;
    const lock = (root, mid, tip, r) => tube(wool[rnd() * 3 | 0], [root, mid, tip], t => r * (1 + 0.35 * Math.sin(t * Math.PI) - t * 0.8), 3, 5);
    const whisk = [];
    for (const s of [-1, 1]) {
      // two soft pads of felted wool carry the locks
      whisk.push(ball(wool[0], s * 0.03, 0.11, 0.119, 0.034, 0.02, 0.019, { w: 8, h: 6, rot: [0, s * 0.3, s * -0.35] }),
        ball(wool[2], s * 0.067, 0.095, 0.116, 0.028, 0.016, 0.015, { w: 8, h: 6, rot: [0, s * 0.45, s * -0.65] }));
      for (let i = 0; i < 9; i++) {
        const u = i / 8;
        whisk.push(lock([s * (0.005 + rnd() * 0.022), 0.121 - u * 0.012, 0.126],
          [s * (0.058 + u * 0.004) + jitter(), 0.117 - u * 0.04 + jitter(), 0.135],
          [s * (0.128 - u * 0.062) + jitter(), 0.072 - u * 0.046 + jitter(), 0.09 + u * 0.034], 0.0096));
      }
      for (let i = 0; i < 6; i++) {
        const u = i / 5;
        k.rig(s < 0 ? 'browL' : 'browR', [s * 0.07, 0.238, 0.05], lock(
          [s * (0.026 + u * 0.062), 0.232 + Math.sin(u * Math.PI) * 0.012, 0.064 - u * 0.012],
          [s * (0.052 + u * 0.062), 0.25 - u * 0.008 + jitter(), 0.064 - u * 0.016],
          [s * (0.072 + u * 0.08), 0.246 - u * u * 0.044 + jitter(), 0.044 - u * 0.022], 0.0078));
      }
    }
    k.rig('whisk', [0, 0.12, 0.11], ...whisk);
    eyes(k, { x: 0.069, y: 0.197, z: 0.045, r: 0.035, iris: '#d8a62a', irisR: 0.74, pupil: 0.4, pupilX: 1.7, lid: '#6b8a37', rim: '#35461c' });
    Object.assign(k.rest, { lid: 0.08 });
    return { hat: [0, 0.192, -0.048], hatScale: 0.84, hatTilt: -0.2, side: 0.148, chin: [0.03, 0.13], neck: '#a8b060', paw: ['frog', '#83a446'] };
  },

  bear(k) {
    const brown = rgb('#7a4a28'), light = rgb('#94623a'), flour = rgb('#f2ead8');
    k.skin(blobSurf(0, 0.14, 0, 0.142, 0.132, 0.122, p => { p.x *= 1 + 0.05 * smooth(0.02, -0.08, p.y); }), 32, 22, RECT_A, (x, y, z) => {
      let c = mix(brown, light, smooth(0.11, 0.05, y));
      c = mix(c, light, smooth(0.05, 0.02, Math.hypot(Math.abs(x) - 0.088, y - 0.105)));
      // a baker's floury smudge
      const d = Math.hypot(x - 0.09, (y - 0.108) * 1.4, z - 0.085);
      return mix(c, flour, smooth(0.05, 0.015, d) * (0.45 + 0.5 * smooth(0.3, 0.7, noise(x * 150, y * 150, z * 150))));
    });
    k.skin(blobSurf(0, 0.102, 0.112, 0.07, 0.054, 0.056), 20, 14, RECT_B, () => rgb('#cfa474'));
    nose(k, 0, 0.133, 0.164, 0.033, 0.023, 0.02, '#33201a');
    k.add(tube(DARK, [[0, 0.116, 0.172], [0, 0.092, 0.17]], 0.0036, 4, 4));
    k.add(tube(DARK, [[-0.041, 0.094, 0.152], [-0.02, 0.08, 0.166], [0, 0.092, 0.17], [0.02, 0.08, 0.166], [0.041, 0.094, 0.152]], 0.004, 5, 12));
    k.add(ball(MOUTH, 0, 0.074, 0.122, 0.034, 0.015, 0.036));
    k.rig('jaw', [0, 0.085, 0.08],
      ball(k.fur('#bd9062'), 0, 0.06, 0.122, 0.046, 0.022, 0.042, { w: 16, h: 10 }),
      ball('#c04a46', 0, 0.072, 0.13, 0.022, 0.009, 0.024));
    for (const s of [-1, 1]) {
      const name = s < 0 ? 'earL' : 'earR', ex = s * (k.hatOn ? 0.13 : 0.112), ey = k.hatOn ? 0.232 : 0.258;
      k.rig(name, [ex * 0.9, ey - 0.02, -0.01],
        ball(k.fur('#71442a'), ex, ey, -0.01, 0.047, 0.046, 0.026, { w: 14, h: 10 }),
        ball(k.fur('#c8956a'), ex, ey - 0.002, 0.012, 0.027, 0.027, 0.01));
    }
    eyes(k, { x: 0.053, y: 0.183, z: 0.106, r: 0.024, iris: '#3a2010', irisR: 0.72, pupil: 0.45, lid: '#7a4a28' });
    brows(k, 0.056, 0.217, 0.113, k.fur('#3d2414'), 0.031, 0.01, -0.1);
    Object.assign(k.rest, { lid: 0.03, jaw: 0.24, brow: 0.006 });
    return { hat: [0, 0.256, -0.008], hatScale: 1.04, side: 0.142, chin: [0.04, 0.14], neck: '#6a4024', paw: ['mitt', '#6a4024'] };
  },

  raccoon(k) {
    const grey = rgb('#9a948c'), black = rgb('#27222a'), white = rgb('#efe9da'), mid = rgb('#57505a');
    const paint = (x, y, z) => {
      let c = grey;
      c = mix(c, white, smooth(0.118, 0.098, y) * smooth(0, 0.04, z) * smooth(0.11, 0.085, Math.abs(x)));
      for (const s of [-1, 1]) {
        const dx = x - s * 0.07, dy = y - 0.151, ca = Math.cos(s * 0.38), sa = Math.sin(s * 0.38);
        const u = dx * ca - dy * sa, v = dx * sa + dy * ca;
        if (z > 0) {
          c = mix(c, white, smooth(1.12, 0.92, Math.hypot(u / 0.082, (v - 0.046) / 0.024)));
          c = mix(c, black, smooth(1.08, 0.94, Math.hypot(u / 0.074, v / 0.042)));
        }
      }
      return mix(c, mid, smooth(0.017, 0.006, Math.abs(x)) * smooth(0.125, 0.14, y) * smooth(0, 0.02, z));
    };
    k.skin(blobSurf(0, 0.136, 0, 0.134, 0.116, 0.112, p => { const low = Math.exp(-(((p.y + 0.045) / 0.035) ** 2)); p.x *= 1 + 0.18 * low; }), 32, 22, RECT_A, paint);
    k.skin(blobSurf(0, 0.1, 0.108, 0.05, 0.038, 0.064, p => { const f = 1 - 0.38 * clamp(p.z / 0.064); p.x *= f; p.y *= f; }), 20, 14, RECT_B,
      (x, y) => mix(white, mid, smooth(0.012, 0.005, Math.abs(x)) * smooth(0.112, 0.126, y)));
    nose(k, 0, 0.111, 0.169, 0.021, 0.016, 0.015);
    // a crooked, up-to-something grin
    k.add(tube(DARK, [[-0.033, 0.079, 0.138], [-0.012, 0.07, 0.156], [0.012, 0.074, 0.158], [0.042, 0.095, 0.132]], 0.0038, 5, 10));
    k.add(gloss(ball('#fbf5e2', 0.024, 0.072, 0.152, 0.006, 0.008, 0.004)));
    k.add(ball(MOUTH, 0, 0.072, 0.11, 0.024, 0.01, 0.034));
    k.rig('jaw', [0, 0.08, 0.07], ball(k.fur('#e4ddcc'), 0, 0.062, 0.108, 0.03, 0.015, 0.042));
    for (const s of [-1, 1]) {
      for (let i = 0; i < 3; i++) k.add(tuft(k.fur(i ? '#8a847e' : '#d8d2c4'), [s * 0.1, 0.112 - i * 0.022, 0.014], [s * 0.155, 0.102 - i * 0.03, 0.018], [s * (0.19 - i * 0.016), 0.076 - i * 0.032, 0.0], 0.029 - i * 0.003));
      const name = s < 0 ? 'earL' : 'earR', tx = s * (k.hatOn ? 0.165 : 0.124), ty = k.hatOn ? 0.262 : 0.312;
      k.rig(name, [s * 0.095, 0.22, -0.012],
        spike(k.fur('#e8e2d4'), [s * 0.09, 0.212, -0.018], [tx, ty, -0.02], 0.05, 9, 0.5),
        spike(k.fur('#3a343c'), [s * 0.093, 0.214, -0.002], [s * 0.09 + (tx - s * 0.09) * 0.82, 0.214 + (ty - 0.214) * 0.82, -0.006], 0.033, 9, 0.42));
    }
    eyes(k, { x: 0.055, y: 0.156, z: 0.095, r: 0.027, iris: '#c88a1c', irisR: 0.66, pupil: 0.36, lid: '#332e38', rim: '#8e8890' });
    brows(k, 0.056, 0.193, 0.11, k.fur('#f1ecdc'), 0.026, 0.0075, 0.1);
    Object.assign(k.rest, { lid: 0.1 });
    return { hat: [0, 0.236, -0.008], hatScale: 0.95, side: 0.136, chin: [0.04, 0.14], neck: '#8a847e', paw: ['hand', '#453a40'] };
  },

  owl(k) {
    const brown = rgb('#8a6038'), deep = rgb('#4e3220'), cream = rgb('#ecdcb2'), rimc = rgb('#5a3820');
    k.skin(blobSurf(0, 0.14, 0, 0.146, 0.14, 0.114, p => {
      const hi = smooth(0.02, 0.11, p.y), low = smooth(-0.04, -0.13, p.y);
      p.x *= 1 + 0.12 * hi - 0.16 * low;
      if (p.y > 0.06) p.y = 0.06 + (p.y - 0.06) * 0.74;
    }), 32, 22, RECT_A, (x, y, z) => {
      // rows of scalloped feathers
      const v = y / 0.024, row = Math.floor(v), u = Math.atan2(x, z) * 0.14 / 0.026 + row * 0.5;
      const d = Math.hypot((u - Math.floor(u) - 0.5) * 1.1, v - row - 0.95);
      let c = mix(brown, deep, smooth(0.1, 0.03, Math.abs(d - 0.6)));
      c = mix(c, cream, smooth(0.74, 0.85, noise(x * 75, y * 75, z * 75)));
      c = mix(c, cream, smooth(0.085, 0.045, y) * smooth(0.02, 0.07, z) * 0.6);
      if (z > 0) {
        for (const s of [-1, 1]) {
          const e = Math.hypot((x - s * 0.064) / 0.078, (y - 0.152) / 0.078);
          c = mix(c, rimc, smooth(1.17, 1.07, e));
          c = mix(c, rgb('#f6e9c6'), smooth(0.98, 0.9, e));
          c = mix(c, rgb('#c9a870'), smooth(0.08, 0.02, Math.abs(e - 0.7)) * 0.8);
        }
        // widow's peak
        c = mix(c, deep, smooth(0.004, -0.004, Math.abs(x) - 0.004 - 0.55 * Math.max(0, y - 0.155)) * smooth(0.15, 0.162, y));
      }
      return c;
    });
    k.add(gloss(spike('#e0a83c', [0, 0.14, 0.108], [0, 0.083, 0.155], 0.027, 10, 0.85)), gloss(ball('#e0a83c', 0, 0.137, 0.112, 0.022, 0.018, 0.02)));
    k.rig('jaw', [0, 0.11, 0.09], gloss(spike('#b8802a', [0, 0.11, 0.1], [0, 0.074, 0.132], 0.017, 8, 0.8)));
    for (const [n, y, z, col] of [[2, 0.012, 0.066, '#7a5230'], [3, 0.036, 0.074, '#a8804e']]) {
      for (let i = 0; i < n * 2 - 1; i++) {
        const x = (i - (n - 1)) * 0.034;
        k.add(ball(k.fur(col), x, y + Math.abs(x) * 0.12, z - x * x * 4, 0.022, 0.024, 0.01, { w: 8, h: 6, rot: [-0.3, x * 7, 0] }));
      }
    }
    for (const s of [-1, 1]) {
      const name = s < 0 ? 'earL' : 'earR';
      const lift = k.hatOn ? -0.035 : 0, out = k.hatOn ? 0.04 : 0;
      k.rig(name, [s * 0.09, 0.24 + lift, -0.01],
        spike(k.fur('#6e4828'), [s * 0.072, 0.245 + lift, -0.005], [s * (0.145 + out), 0.338 + lift, -0.015], 0.036, 8, 0.45),
        spike(k.fur('#4a2e1c'), [s * 0.096, 0.236 + lift, -0.012], [s * (0.182 + out), 0.298 + lift, -0.02], 0.026, 7, 0.45),
        spike(k.fur('#d8c290'), [s * 0.075, 0.25 + lift, 0.012], [s * (0.128 + out), 0.318 + lift, 0.0], 0.018, 6, 0.4));
    }
    eyes(k, { x: 0.059, y: 0.158, z: 0.084, r: 0.044, iris: '#eda61c', irisR: 0.74, pupil: 0.44, lid: '#8a6038', rim: '#4a2e1c' });
    brows(k, 0.062, 0.218, 0.108, k.fur('#e8d6a8'), 0.044, 0.0095, 0.34);
    Object.assign(k.rest, { lid: 0.06 });
    return { hat: [0, 0.266, -0.012], hatScale: 0.95, side: 0.148, chin: [0.05, 0.13], neck: '#6e4828', paw: ['wing', '#8a6038'] };
  },

  fox(k) {
    const orange = rgb('#cf6a22'), burnt = rgb('#a94d14'), white = rgb('#f2ebda');
    k.skin(blobSurf(0, 0.14, 0, 0.122, 0.112, 0.108, p => { const low = Math.exp(-(((p.y + 0.04) / 0.033) ** 2)); p.x *= 1 + 0.3 * low; }), 32, 22, RECT_A, (x, y, z) => {
      const edge = Math.min(0.158, 0.098 + Math.abs(x) * 0.52);
      let c = mix(orange, burnt, smooth(0.2, 0.25, y) + smooth(0.02, -0.08, z));
      return mix(c, white, smooth(edge + 0.008, edge - 0.008, y) * smooth(-0.06, -0.02, z));
    });
    k.skin(blobSurf(0, 0.11, 0.115, 0.05, 0.042, 0.094, p => { const f = 1 - 0.55 * clamp(p.z / 0.094); p.x *= f; p.y *= f; p.y += 0.012 * clamp(p.z / 0.094) ** 2; }), 22, 14, RECT_B,
      (x, y) => mix(orange, white, smooth(0.115, 0.102, y + Math.abs(x) * -0.2)));
    nose(k, 0, 0.128, 0.208, 0.021, 0.017, 0.017);
    k.add(tube(DARK, [[-0.042, 0.092, 0.142], [-0.018, 0.089, 0.176], [0, 0.092, 0.196], [0.018, 0.089, 0.176], [0.045, 0.108, 0.14]], 0.0034, 5, 12));
    k.add(ball(MOUTH, 0, 0.082, 0.128, 0.019, 0.01, 0.048));
    k.rig('jaw', [0, 0.092, 0.075], ball(k.fur('#e9e1cd'), 0, 0.072, 0.13, 0.026, 0.014, 0.058));
    for (const s of [-1, 1]) {
      for (let i = 0; i < 3; i++) k.add(spike(k.fur('#f2ebda'), [s * 0.098, 0.11 - i * 0.02, 0.02], [s * (0.21 - i * 0.03), 0.122 - i * 0.046, 0.002], 0.026 - i * 0.002, 9, 0.62));
      const name = s < 0 ? 'earL' : 'earR', bx = s * 0.072, tx = s * (k.hatOn ? 0.18 : 0.122), ty = k.hatOn ? 0.3 : 0.37;
      const at = f => [bx + (tx - bx) * f, 0.21 + (ty - 0.21) * f, -0.015];
      k.rig(name, [s * 0.082, 0.225, -0.015],
        spike(k.fur('#c4601c'), [bx, 0.21, -0.018], [tx, ty, -0.018], 0.057, 10, 0.45),
        spike(k.fur('#f0e2c4'), [bx + s * 0.004, 0.222, 0.0], at(0.74).map((v, i) => i === 2 ? -0.002 : v), 0.034, 9, 0.35),
        spike('#2c2024', at(0.66).map((v, i) => i === 2 ? -0.014 : v), [tx * 1.012, ty + 0.006, -0.015], 0.023, 10, 0.55));
    }
    eyes(k, { x: 0.048, y: 0.173, z: 0.09, r: 0.026, sy: 0.82, iris: '#e0a624', irisR: 0.66, pupil: 0.36, pupilX: 0.55, lid: '#c4601c', rim: '#4a2410' });
    brows(k, 0.052, 0.208, 0.104, k.fur('#f6dcae'), 0.027, 0.0065, 0.06);
    Object.assign(k.rest, { lid: 0.09, angry: 0.2 });
    return { hat: [0, 0.24, -0.008], hatScale: 0.88, side: 0.124, chin: [0.05, 0.15], neck: '#d8cdb6', paw: ['mitt', '#3d2a22'] };
  },

  walrus(k) {
    const skin = rgb('#98694c'), fold = rgb('#6e4833'), pale = rgb('#b4886a');
    k.skin(blobSurf(0, 0.148, -0.012, 0.128, 0.122, 0.108, p => { p.x *= 1 + 0.14 * smooth(0.0, -0.09, p.y); }), 32, 22, RECT_A, (x, y, z) => {
      let c = mix(skin, pale, smooth(0.12, 0.06, y) * 0.6);
      const line = Math.abs(((y + 0.008 * Math.sin(Math.abs(x) * 55)) / 0.022) % 1 - 0.5);
      if (z > 0 && y > 0.212 && Math.abs(x) < 0.07) c = mix(c, fold, smooth(0.14, 0.04, line));
      return mix(c, fold, smooth(0.62, 0.8, noise(x * 55, y * 55, z * 55)) * 0.45);
    });
    const whisk = [], rnd = mulberry(11);
    for (const s of [-1, 1]) {
      whisk.push(ball(k.fur('#d2b48e'), s * 0.045, 0.096, 0.098, 0.059, 0.046, 0.045, { w: 18, h: 12, rot: [0, s * 0.25, s * -0.14] }));
      for (let i = 0; i < 6; i++) {
        const u = (i % 3) / 2, row = i < 3 ? 0 : 1;
        const bx = s * (0.028 + u * 0.05), by = 0.102 - row * 0.022 - u * 0.006, bz = 0.14 - u * 0.02 - row * 0.002;
        whisk.push(gloss(tube('#f6efdd', [[bx, by, bz], [bx + s * 0.028 * (0.4 + u), by - 0.018, bz + 0.014], [bx + s * (0.05 + u * 0.03), by - 0.062 - rnd() * 0.02, bz - 0.004]], t => 0.0034 * (1 - t * 0.75), 4, 6)));
        whisk.push(ball(k.fur('#6e4a34'), bx - s * 0.004, by + 0.01 - rnd() * 0.005, bz - 0.001, 0.0038, 0.0038, 0.003, { w: 5, h: 4 }));
      }
      k.add(gloss(tube('#f7efd6', [[s * 0.028, 0.08, 0.108], [s * 0.038, 0.02, 0.138], [s * 0.052, -0.035, 0.143], [s * 0.05, -0.078, 0.128]], t => 0.0165 * (1 - t * 0.72), 8, 12)));
    }
    k.rig('whisk', [0, 0.11, 0.09], ...whisk);
    nose(k, 0, 0.136, 0.125, 0.033, 0.02, 0.022, '#3a2420');
    k.add(ball(MOUTH, 0, 0.052, 0.058, 0.036, 0.018, 0.034));
    k.rig('jaw', [0, 0.07, 0.02], ball(k.fur('#8a5e44'), 0, 0.035, 0.066, 0.066, 0.033, 0.058, { w: 16, h: 10 }));
    eyes(k, { x: 0.05, y: 0.182, z: 0.086, r: 0.026, iris: '#3a2010', irisR: 0.68, pupil: 0.44, lid: '#8d6046' });
    brows(k, 0.06, 0.224, 0.094, k.fur('#f4efe2'), 0.036, 0.012, 0.06);
    Object.assign(k.rest, { lid: 0.03, angry: 0.06 });
    return { hat: [0, 0.254, -0.014], hatScale: 1.0, side: 0.132, chin: [0.02, 0.15], neck: '#85593f', paw: ['flipper', '#85593f'] };
  },
};

// ---------- hats and glasses ----------
// Hats sit with their bottom centre at the origin; a head is about 0.09 in radius there.

const HAT = {
  flatcap() {
    const tweed = '#8a7050', shade = '#66513a';
    const dome = blobSurf(0, 0.008, 0.004, 0.106, 0.052, 0.112);
    return [
      sheet((s, t) => { const p = dome(s, t * 0.55); p.y += p.z * 0.06; return p; }, 24, 8, p => new Color(noise(p.x * 160, p.y * 160, p.z * 160) > 0.55 ? shade : tweed)),
      lathe(shade, [[0.0001, 0], [0.1, 0], [0.104, 0.008], [0.0001, 0.012]], 20),
      ball(tweed, 0, 0.006, 0.098, 0.072, 0.009, 0.046, { rot: [0.22, 0, 0] }),
      ball(shade, 0, 0.061, 0.008, 0.014, 0.007, 0.014),
    ];
  },
  captain() {
    return [
      lathe('#2f4678', [[0.0001, 0], [0.088, 0], [0.09, 0.034], [0.0001, 0.034]], 24),
      lathe('#efe8d6', [[0.088, 0.032], [0.114, 0.066], [0.109, 0.082], [0.06, 0.094], [0.0001, 0.096]], 24),
      torus(BRASS, 0.091, 0.0045, 0, 0.008, 0, { rot: [Math.PI / 2, 0, 0], around: 28 }),
      ball('#2a2430', 0, -0.002, 0.092, 0.07, 0.007, 0.046, { rot: [0.3, 0, 0] }),
      ball('#8a7a92', -0.018, 0.004, 0.11, 0.022, 0.002, 0.01, { rot: [0.3, 0.4, 0] }),
      // brass anchor badge
      torus(BRASS, 0.017, 0.0042, 0, 0.042, 0.103, { rot: [-0.45, 0, 0], around: 16 }),
      tube(BRASS, [[0, 0.056, 0.098], [0, 0.028, 0.102]], 0.0036, 5, 3),
      torus(BRASS, 0.012, 0.0036, 0, 0.033, 0.104, { rot: [-0.3, 0, Math.PI], arc: Math.PI, around: 10 }),
    ];
  },
  cowboy() {
    const leather = '#9a6536', deep = '#7a4c26';
    const curl = v => {
      const r = Math.hypot(v.x, v.z), side = r ? (v.x / r) ** 2 : 0;
      v.y += smooth(0.085, 0.17, r) * (0.058 * side - 0.012);
    };
    return [
      lathe(leather, [[0.07, 0], [0.11, 0.001], [0.15, 0.002], [0.17, 0.006], [0.168, 0.014], [0.15, 0.013], [0.11, 0.012], [0.082, 0.012]], 32, curl),
      lathe(leather, [[0.084, 0.01], [0.078, 0.052], [0.068, 0.092], [0.05, 0.102], [0.025, 0.09], [0.0001, 0.086]], 24,
        v => { if (v.y > 0.06) { v.x *= 1 - 0.18 * smooth(0.06, 0.095, v.y); v.z *= 1.08; } }),
      torus(deep, 0.082, 0.009, 0, 0.022, 0, { rot: [Math.PI / 2, 0, 0], around: 28 }),
      ball(BRASS, 0, 0.022, 0.091, 0.012, 0.01, 0.005),
    ];
  },
  beanie() {
    const wool = new Color('#cf9230'), deep = new Color('#a06c1e');
    const dome = blobSurf(0, -0.004, 0, 0.108, 0.098, 0.11);
    const g = [sheet((s, t) => {
      const p = dome(s, t * 0.52), rib = 1 + 0.035 * Math.abs(Math.sin(s * TAU * 11));
      p.x *= rib; p.z *= rib;
      return p;
    }, 36, 8, (p, s) => Math.abs(Math.sin(s * TAU * 11)) < 0.45 ? deep : wool)];
    g.push(sheet((s, t) => {
      const a = (s - 0.5) * TAU, b = t * TAU, rib = 1 + 0.12 * Math.sin(s * TAU * 20), r = 0.018 * rib;
      const R = 0.108 + r * Math.sin(b);
      return { x: R * Math.sin(a), y: 0.008 + r * 1.25 * Math.cos(b), z: R * Math.cos(a) };
    }, 40, 6, (p, s) => Math.sin(s * TAU * 20) < 0 ? deep : wool));
    const fluff = new THREE.IcosahedronGeometry(0.034, 1);
    const q = fluff.attributes.position;
    for (let i = 0; i < q.count; i++) {
      const v = new V3().fromBufferAttribute(q, i);
      v.multiplyScalar(0.85 + 0.35 * noise(v.x * 140, v.y * 140, v.z * 140));
      q.setXYZ(i, v.x, v.y, v.z);
    }
    fluff.computeVertexNormals();
    fluff.translate(0, 0.116, -0.006);
    g.push(part(fluff, IVORY));
    return g;
  },
  tophat() {
    const felt = '#483d50';
    return [
      lathe(felt, [[0.06, 0], [0.128, 0], [0.138, 0.012], [0.128, 0.016], [0.08, 0.01]], 22, v => { v.y += 0.018 * smooth(0.09, 0.138, Math.abs(v.x)); }),
      lathe(felt, [[0.08, 0.006], [0.074, 0.06], [0.084, 0.148], [0.076, 0.156], [0.0001, 0.158]], 22),
      lathe('#b3202e', [[0.078, 0.014], [0.082, 0.016], [0.079, 0.044], [0.074, 0.046]], 22),
      ball(BRASS, 0, 0.03, 0.082, 0.01, 0.012, 0.004),
    ];
  },
};

/** Glasses around the given eyes; origin of the result is the head's origin. */
function glassesGeoms(kind, eye, side) {
  const { x, y, r } = eye, z = eye.z + r * 1.36, R = Math.max(r * 1.18, 0.027);
  const out = [];
  const temples = (color, thick) => {
    for (const s of [-1, 1]) out.push(tube(color, [[s * (x + R), y, z], [s * (side + 0.004), y + 0.008, z - 0.05], [s * (side + 0.002), y + 0.006, z - 0.13]], thick, 4, 8));
  };
  const bridge = color => out.push(tube(color, [[-(x - R), y + R * 0.2, z], [0, y + R * 0.55, z + 0.006], [x - R, y + R * 0.2, z]], 0.0035, 4, 6));
  if (kind === 'round') {
    for (const s of [-1, 1]) out.push(torus('#e8bc5c', R, 0.0042, s * x, y, z, { around: 20 }),
      torus('#fff6dc', R * 0.72, 0.0014, s * x, y, z + 0.002, { rot: [0, 0, 1.9], arc: 0.9, around: 8, seg: 4 }));
    bridge('#e8bc5c');
    temples('#e8bc5c', 0.0032);
  } else if (kind === 'shades') {
    for (const s of [-1, 1]) {
      const w = R * 1.12;
      out.push(ball('#3c2410', s * (x + 0.002), y - r * 0.05, z - 0.004, w, R * 0.94, 0.008, { w: 16, h: 8 }),
        torus('#b0702a', 1, 0.11, s * (x + 0.002), y - r * 0.05, z, { scale: [w, R * 0.94, R], around: 20 }),
        ball('#f4dcae', s * x - w * 0.3, y + R * 0.3, z + 0.006, w * 0.32, R * 0.09, 0.002, { w: 8, h: 4, rot: [0, 0, 0.6] }));
    }
    bridge('#b0702a');
    temples('#b0702a', 0.005);
  } else if (kind === 'monocle') {
    out.push(torus('#efc25e', R * 1.06, 0.0058, x, y, z, { around: 26, seg: 6 }),
      torus('#fff6dc', R * 0.76, 0.0016, x, y, z + 0.002, { rot: [0, 0, 1.9], arc: 0.9, around: 8, seg: 4 }),
      tube('#c99a45', [[x + R, y - R * 0.3, z], [x + R * 1.5, y - 0.07, z - 0.006], [x + R * 1.1, y - 0.13, z - 0.03], [side * 0.85, y - 0.14, z - 0.09]], 0.0022, 4, 12));
    for (let i = 1; i < 5; i++) out.push(ball('#efc25e', x + R + Math.sin(i * 0.7) * 0.014, y - R * 0.3 - i * 0.02, z, 0.0042, 0.0042, 0.0042, { w: 6, h: 4 }));
  }
  return out.map(gloss);
}

function hatGeoms(name, anchor, scale, tilt = 0) {
  const g = HAT[name]?.() ?? [];
  const m = new Matrix4().compose(new V3(...anchor), new Quaternion().setFromEuler(new Euler(tilt, 0, 0)), new V3(scale, scale, scale));
  g.forEach(x => x.applyMatrix4(m));
  return g;
}

// ---------- paws ----------
// Right paw: origin at the wrist, pointing +z, about 0.12 long. The thumb is on the inner (-x) side.

function pawGeoms(style, color, tint) {
  const c = new Color(color).multiply(tint), deep = c.clone().multiplyScalar(0.72), pale = c.clone().lerp(new Color(IVORY), 0.3);
  const out = [];
  const claws = (xs, z, y) => xs.forEach(x => out.push(gloss(spike('#efe6cc', [x, y, z], [x, y - 0.016, z + 0.024], 0.0062, 5))));
  if (style === 'mitt') {
    out.push(ball(c, 0, 0, 0.046, 0.044, 0.029, 0.052, { w: 12, h: 8 }), ball(c, 0, -0.002, 0.006, 0.038, 0.029, 0.03));
    const xs = [-0.022, 0.002, 0.026];
    xs.forEach(x => out.push(ball(c, x, 0.001, 0.09, 0.0158, 0.019, 0.022, { w: 8, h: 6 })));
    out.push(ball(c, -0.04, -0.006, 0.045, 0.017, 0.016, 0.028, { w: 8, h: 6, rot: [0, -0.5, 0] }));
    claws(xs, 0.106, 0.003);
  } else if (style === 'hoof') {
    out.push(ball(c, 0, 0.003, 0.02, 0.042, 0.036, 0.045, { w: 12, h: 8 }));
    for (let i = 0; i < 7; i++) out.push(spike(deep, [Math.sin(i * 0.9 - 2.7) * 0.033, Math.cos(i * 0.9 - 2.7) * 0.029, 0.028], [Math.sin(i * 0.9 - 2.7) * 0.045, Math.cos(i * 0.9 - 2.7) * 0.036, 0.074], 0.015, 5, 0.6));
    for (const s of [-1, 1]) out.push(ball('#4a3426', s * 0.022, -0.003, 0.084, 0.0205, 0.029, 0.04, { w: 10, h: 8, rot: [0, s * 0.16, 0] }),
      ball('#8a7060', s * 0.024, 0.02, 0.088, 0.007, 0.005, 0.018, { w: 6, h: 4 }));
  } else if (style === 'frog') {
    // a broad palm that reaches out of the cuff, fat fingers and webbing between them: one hand, not loose toes
    out.push(ball(c, 0, -0.002, 0.014, 0.04, 0.027, 0.036), ball(c, 0, -0.004, 0.05, 0.043, 0.019, 0.036, { w: 12, h: 8 }));
    const toes = [[-0.055, 0.082], [-0.021, 0.111], [0.017, 0.115], [0.05, 0.097]];
    toes.forEach(([tx, tz], i) => {
      out.push(tube(c, [[tx * 0.45, -0.003, 0.048], [tx * 0.78, 0.008, tz * 0.8], [tx, -0.008, tz]], t => 0.0145 - t * 0.0045, 7, 6),
        ball(pale, tx, -0.008, tz, 0.0145, 0.011, 0.0145, { w: 8, h: 6 }));
      if (!i) return;
      const [px, pz] = toes[i - 1];
      out.push(ball(deep, (tx + px) * 0.4, -0.006, (tz + pz) * 0.34 + 0.006, 0.019, 0.006, 0.024, { w: 8, h: 5 }));
    });
  } else if (style === 'hand') {
    out.push(ball(c, 0, -0.002, 0.032, 0.03, 0.02, 0.036), ball('#8f8a84', 0, 0, 0.0, 0.032, 0.026, 0.022));
    for (const [tx, tz] of [[-0.032, 0.1], [-0.01, 0.113], [0.013, 0.111], [0.034, 0.094]]) {
      out.push(tube(c, [[tx * 0.55, 0, 0.045], [tx * 0.85, 0.012, tz * 0.8], [tx, -0.006, tz]], t => 0.0098 - t * 0.0028, 6, 6));
    }
    out.push(tube(c, [[-0.02, -0.004, 0.022], [-0.046, -0.004, 0.044], [-0.048, -0.008, 0.066]], 0.0092, 6, 5));
  } else if (style === 'wing') {
    out.push(ball(c, 0, 0.002, 0.022, 0.04, 0.025, 0.038));
    [[-0.046, 0.066, 0.036, -0.5, pale], [-0.022, 0.086, 0.048, -0.22, deep], [0.006, 0.092, 0.054, 0.02, c], [0.032, 0.086, 0.05, 0.26, deep], [0.052, 0.068, 0.038, 0.52, pale]]
      .forEach(([x, z, len, yaw, col], i) => out.push(ball(col, x, -0.006 + (i % 2) * 0.006, z, 0.015, 0.008, len, { w: 8, h: 6, rot: [0, yaw, 0] })));
  } else {
    const g = ball(c, 0, -0.006, 0.058, 0.052, 0.02, 0.07, { w: 14, h: 8 });
    out.push(g, ball(c, 0, 0, 0.01, 0.038, 0.028, 0.036), ball(c, -0.044, -0.008, 0.05, 0.018, 0.013, 0.04, { rot: [0, -0.55, 0] }));
    for (const x of [-0.02, 0.002, 0.024]) out.push(tube(deep, [[x * 0.4, 0.012, 0.038], [x * 0.9, 0.012, 0.085], [x * 1.15, -0.002, 0.118]], 0.0044, 4, 5),
      ball('#efe6cc', x * 1.18, -0.003, 0.122, 0.0065, 0.0045, 0.0085, { w: 6, h: 4 }));
  }
  return merge(out);
}

// ---------- torso and clothes ----------

const PROFILE = [[-0.06, 0.182, 0.122], [0.05, 0.188, 0.125], [0.14, 0.212, 0.128], [0.2, 0.228, 0.122], [0.238, 0.214, 0.11], [0.268, 0.168, 0.094], [0.29, 0.11, 0.076], [0.303, 0.068, 0.058], [0.312, 0.03, 0.028]];

function profile(y) {
  let i = 1;
  while (i < PROFILE.length - 1 && PROFILE[i][0] < y) i++;
  const a = PROFILE[i - 1], b = PROFILE[i], k = clamp((y - a[0]) / (b[0] - a[0]));
  return [lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
}

const bulge = v => Math.sign(v) * Math.abs(v) ** 0.82;
function torsoRaw(s, y) {
  const phi = (s - 0.5) * TAU, [rx, rz] = profile(y);
  return { x: rx * bulge(Math.sin(phi)), y, z: rz * bulge(Math.cos(phi)) };
}
function torsoPoint(s, y, off = 0) {
  const p = torsoRaw(s, y);
  if (!off) return p;
  const [rx, rz] = profile(y), [ux, uz] = profile(y + 0.008);
  const phi = (s - 0.5) * TAU, nx = Math.sin(phi) / rx, nz = Math.cos(phi) / rz, l = Math.hypot(nx, nz);
  const slope = ((rx - ux) * Math.abs(Math.sin(phi)) + (rz - uz) * Math.abs(Math.cos(phi))) / 0.008;
  const h = 1 / Math.hypot(1, slope);
  return { x: p.x + nx / l * off * h, y: p.y + slope * off * h, z: p.z + nz / l * off * h };
}
const sAt = (x, y) => 0.5 + Math.asin(clamp(x / profile(y)[0], -1, 1)) / TAU;
const onTorso = (x, y, off = 0) => torsoPoint(sAt(x, y), y, off);

/** A cloth shape laid on the torso between heights y1 (top) and y0, from x = left(y) to right(y). */
const patch = (color, y1, y0, left, right, off = 0.006, nu = 5, nv = 9) => sheet((s, t) => {
  const y = lerp(y1, y0, t);
  return torsoPoint(lerp(sAt(left(y), y), sAt(right(y), y), s), y, off);
}, nu, nv, color);

const button = (color, x, y, r = 0.012) => {
  const p = onTorso(x, y, 0.009);
  return [gloss(ball(color, p.x, p.y, p.z, r, r, r * 0.5, { w: 8, h: 5 })), gloss(ball('#fff2cc', p.x - r * 0.3, p.y + r * 0.3, p.z + r * 0.46, r * 0.22, r * 0.2, r * 0.1, { w: 5, h: 4 }))];
};

const ribbedCollar = (color, R, r, y, ribs = 24) => sheet((s, t) => {
  const a = (s - 0.5) * TAU, b = t * TAU, rr = r * (1 + 0.1 * Math.sin(s * TAU * ribs));
  const d = R + rr * Math.sin(b);
  return { x: d * Math.sin(a), y: y + rr * 1.1 * Math.cos(b), z: d * 0.86 * Math.cos(a) };
}, ribs * 2, 6, (p, s) => new Color(color).multiplyScalar(Math.sin(s * TAU * ribs) < 0 ? 0.74 : 1));

/** Lapels either side of an open front: inner edge follows the V, outer edge flares wide. */
function lapels(color, vTop, vBottom, inner, wide, edge) {
  const out = [];
  for (const s of [-1, 1]) {
    const v = y => inner * clamp((y - vBottom) / (vTop - vBottom));
    const o = y => v(y) + 0.008 + wide * smooth(vBottom, vBottom + 0.1, y) * (y > vTop - 0.04 ? 0.75 : 1);
    const a = y => s * v(y), b = y => s * o(y);
    out.push(patch(color, vTop, vBottom, s < 0 ? b : a, s < 0 ? a : b, 0.009, 3, 9));
    if (edge) out.push(tube(edge, [vTop, vTop - 0.05, lerp(vTop, vBottom, 0.6), vBottom].map(y => { const p = onTorso(b(y), y, 0.011); return [p.x, p.y, p.z]; }), 0.0032, 4, 10));
  }
  return out;
}

const vFront = (color, top, bottom, w) => patch(color, top, bottom, y => -w * clamp((y - bottom) / (top - bottom)), y => w * clamp((y - bottom) / (top - bottom)), 0.005, 6, 8);

const strap = (color, pts, r = 0.0105) => tube(color, pts.map(([x, y]) => { const p = onTorso(x, y, 0.017); return [p.x, p.y, p.z]; }), r, 6, 12);

/** A bib apron over the chest and lap, with neck straps, a waist tie and a pocket. */
function apron(cloth, shade, mottle) {
  const base = new Color(cloth), dark = new Color(cloth).multiplyScalar(mottle);
  const paint = p => noise(p.x * 55, p.y * 55, p.z * 55) > 0.6 ? dark : base;
  const out = [
    patch(paint, 0.212, 0.128, () => -0.078, () => 0.078, 0.012, 10, 5),
    patch(paint, 0.132, -0.055, y => -0.084 - 0.05 * smooth(0.13, 0.08, y), y => 0.084 + 0.05 * smooth(0.13, 0.08, y), 0.012, 12, 9),
    strap(shade, [[-0.136, 0.118], [-0.07, 0.126], [0, 0.129], [0.07, 0.126], [0.136, 0.118]], 0.008),
    strap(shade, [[-0.078, 0.213], [0, 0.216], [0.078, 0.213]], 0.006),
    patch(shade, 0.088, 0.03, () => -0.06, () => 0.06, 0.016, 6, 3),
    patch(paint, 0.08, 0.034, () => -0.053, () => 0.053, 0.019, 6, 3),
  ];
  for (const s of [-1, 1]) out.push(strap(shade, [[s * 0.066, 0.208], [s * 0.082, 0.248], [s * 0.078, 0.282]]), ...button(BRASS, s * 0.066, 0.2, 0.011));
  return out;
}

/** A velvet dinner jacket with a shirt front and a bow tie. */
const dinnerJacket = (lapel, edge) => () => {
  const g = [vFront('#efe6d0', 0.296, 0.105, 0.062), ...lapels(lapel, 0.29, 0.085, 0.064, 0.052, edge)];
  const p = onTorso(0, 0.272, 0.022);
  for (const s of [-1, 1]) g.push(spike('#e0ae4c', [p.x + s * 0.052, p.y, p.z - 0.006], [p.x, p.y, p.z], 0.024, 8, 0.45));
  g.push(ball('#b8862e', p.x, p.y, p.z + 0.002, 0.012, 0.012, 0.01));
  g.push(...button(BRASS, 0, 0.07), ...button(BRASS, 0, 0.03), patch('#efe6d0', 0.185, 0.155, y => 0.1 + (0.185 - y) * 0.6, y => 0.145 - (0.185 - y) * 0.6, 0.008, 3, 3));
  return g;
};

/** A long riding coat with a ruby neckerchief and a buckled belt. */
const ridingCoat = (lapel, edge) => () => {
  const g = [...lapels(lapel, 0.292, 0.1, 0.07, 0.07, edge)];
  // ruby neckerchief
  g.push(patch('#b3202e', 0.296, 0.165, y => -0.095 * smooth(0.14, 0.296, y), y => 0.095 * smooth(0.14, 0.296, y), 0.014, 8, 8),
    ribbedCollar('#b3202e', 0.068, 0.017, 0.29, 14));
  for (const [x, y] of [[-0.035, 0.255], [0.035, 0.255], [0, 0.235], [-0.018, 0.21], [0.018, 0.21], [0, 0.188]]) {
    const p = onTorso(x, y, 0.017);
    g.push(ball('#f3ead6', p.x, p.y, p.z, 0.0045, 0.0045, 0.003, { w: 6, h: 4 }));
  }
  g.push(sheet((s, t) => torsoPoint(s, 0.09 - t * 0.032, 0.008), 28, 2, '#4a2c18'), patch('#e0b15a', 0.098, 0.05, () => -0.03, () => 0.03, 0.014, 4, 3), patch('#4a2c18', 0.088, 0.06, () => -0.017, () => 0.017, 0.016, 3, 3));
  return g;
};

// The characters' own clothes: the same cuts in their own colours, so no two computer players look alike.
const WARDROBE = { 'bear:knit': 'baker', 'frog:velvet': 'watchmaker', 'owl:velvet': 'plum', 'fox:duster': 'olive' };
const styleOf = (head, outfit) => WARDROBE[head + ':' + outfit] || outfit;

const CLOTHES = {
  knit: { cuff: '#d8c8a2', trim: () => [ribbedCollar('#e2d3ae', 0.07, 0.027, 0.29)] },
  // the baker: a rust jumper under a floury white apron
  baker: { cuff: '#f1ead8', trim: () => [ribbedCollar('#c96b3c', 0.07, 0.027, 0.29), ...apron('#f2ede2', '#cfc4ad', 0.88)] },
  // the watchmaker: pinstriped shirt sleeves, a leather apron, a watch chain and a brass cog
  watchmaker: {
    cuff: '#efe8d4', trim: () => {
      const g = [...apron('#8a5530', '#5c3519', 0.82)];
      for (const s of [-1, 1]) g.push(spike('#efe8d4', [s * 0.012, 0.296, 0.07], [s * 0.078, 0.252, 0.094], 0.026, 6, 0.3));
      g.push(gloss(tube(BRASS, [[-0.068, 0.205], [-0.034, 0.172], [0.012, 0.168], [0.05, 0.19]].map(([x, y]) => { const p = onTorso(x, y, 0.022); return [p.x, p.y, p.z]; }), 0.0046, 5, 16)));
      const c = onTorso(0.054, 0.196, 0.025);
      g.push(gloss(torus('#efc25e', 0.019, 0.0058, c.x, c.y, c.z, { around: 18 })), gloss(ball('#efc25e', c.x, c.y, c.z, 0.0055, 0.0055, 0.004, { w: 6, h: 4 })));
      for (let i = 0; i < 8; i++) {
        const a = i / 8 * TAU, at = r => [c.x + Math.cos(a) * r, c.y + Math.sin(a) * r, c.z];
        g.push(gloss(spike('#efc25e', at(0.02), at(0.032), 0.0062, 4)));
        if (i % 2 === 0) g.push(gloss(tube('#c99a45', [[c.x, c.y, c.z], at(0.018)], 0.0024, 3, 2)));
      }
      return g;
    },
  },
  plum: { cuff: '#ece3cc', trim: dinnerJacket('#4a2660', '#e0b15a') },
  olive: { cuff: '#4c5626', trim: ridingCoat('#525e28', '#ddd49a') },
  plaid: {
    cuff: '#7a1e24', trim: () => {
      const g = [...lapels('#8e1f27', 0.292, 0.232, 0.028, 0.05, '#e8c88c'), patch('#7a1a22', 0.235, 0.0, () => -0.016, () => 0.016, 0.004, 2, 8)];
      for (const y of [0.21, 0.15, 0.09]) g.push(...button('#f0e4c4', 0, y, 0.0085));
      for (const s of [-1, 1]) {
        g.push(tube('#8a5a30', [0.285, 0.245, 0.19, 0.11, 0.02].map((y, i) => { const p = onTorso(s * (0.075 + i * 0.008), y, 0.012); return [p.x, p.y, p.z]; }), 0.0125, 6, 14),
          ...button(BRASS, s * 0.1, 0.1, 0.015));
      }
      return g;
    },
  },
  velvet: { cuff: '#ece3cc', trim: dinnerJacket('#4c1222', '#c9707e') },
  corduroy: {
    cuff: '#6a4424', elbow: '#6a4424', trim: () => {
      const g = [vFront('#e8dcc0', 0.296, 0.13, 0.055), ...lapels('#6a4424', 0.292, 0.11, 0.057, 0.048, '#c99a58')];
      for (const y of [0.09, 0.04]) g.push(...button('#4a2e18', 0, y, 0.013));
      g.push(patch('#8a6024', 0.165, 0.11, () => 0.085, () => 0.155, 0.007, 3, 3), ...button('#e8dcc0', 0, 0.21, 0.007), ...button('#e8dcc0', 0, 0.165, 0.007));
      return g;
    },
  },
  duster: { cuff: '#6e4c2e', trim: ridingCoat('#6e4a2a', '#e2c692') },
  peacoat: {
    cuff: '#2c406e', trim: () => {
      const g = [ribbedCollar('#e8dcc0', 0.064, 0.022, 0.293, 18), ...lapels('#2a3c68', 0.288, 0.13, 0.045, 0.08, '#93a8d8')];
      for (const y of [0.155, 0.1, 0.045]) for (const s of [-1, 1]) g.push(...button(BRASS, s * 0.052, y, 0.0145));
      return g;
    },
  },
};

function torsoMesh(outfit, mat) {
  const surf = (s, t) => torsoPoint(s, 0.312 - t * 0.372);
  // darker under the arms and under the chin, so arms, chest and head read apart
  const shade = p => {
    const side = smooth(0.1, 0.19, Math.abs(p.x)) * smooth(0.235, 0.17, p.y);
    const chin = smooth(0.24, 0.3, p.y) * smooth(0, 0.05, p.z);
    return new Color(1, 1, 1).multiplyScalar(1 - 0.5 * side - 0.22 * chin);
  };
  const body = sheet(surf, 28, 18, shade, (s, t) => [s * 1.15, 1 - (0.004 + t * 0.372)]);
  return new THREE.Mesh(merge([body, ...CLOTHES[outfit].trim()]), mat);
}

// ---------- arms ----------

const SLEEVE_T = [0, 0.04, 0.12, 0.22, 0.34, 0.46, 0.58, 0.7, 0.8, 0.88, 0.88, 0.97, 1];
const SLEEVE_R = [0.006, 0.042, 0.059, 0.057, 0.052, 0.05, 0.047, 0.044, 0.042, 0.042, 0.05, 0.048, 0.02];
const SEG = 10;

/** Both sleeves, plus the code-built paws when there is no paw model, in one mesh. */
class Arms {
  constructor(outfit, paws, mat, sleeveOnly) {
    const style = CLOTHES[outfit], cuff = new Color(style.cuff);
    const elbow = style.elbow && new Color(style.elbow), white = new Color('#ffffff');
    const sleeves = [-1, 1].map(side => {
      const pos = [], uv = [], col = [], index = [];
      SLEEVE_T.forEach((t, j) => {
        for (let i = 0; i <= SEG; i++) {
          pos.push(0, 0, 0);
          const isCuff = j >= 10;
          const isElbow = elbow && j >= 4 && j <= 6 && (i <= 2 || i >= SEG - 2);
          const plain = isCuff || isElbow;
          if (sleeveOnly) uv.push(i / SEG, 1 - t);
          else if (plain) uv.push((SWATCH.x + i / SEG * SWATCH.w) / 512, 1 - (SWATCH.y + t * SWATCH.h) / 512);
          else uv.push(i / SEG * 0.34 + (side > 0 ? 0.5 : 0), 1 - (0.01 + t * 0.36));
          const c = isCuff ? (sleeveOnly ? white : cuff) : isElbow && !sleeveOnly ? elbow : white;
          // the inner side of each arm sits in the shadow of the chest
          const under = 1 - 0.32 * Math.max(0, -Math.cos(i / SEG * TAU));   // i = 0 faces outwards
          col.push(c.r * under, c.g * under, c.b * under);
        }
      });
      for (let j = 0; j < SLEEVE_T.length - 1; j++) {
        for (let i = 0; i < SEG; i++) {
          const a = j * (SEG + 1) + i, b = a + SEG + 1;
          index.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
      const g = geometry(pos, uv, col, index);
      g.setAttribute('normal', new BufferAttribute(new Float32Array(pos.length), 3));
      // the nap is pinned to a straight hanging sleeve, so it does not crawl as the arm bends
      g.setAttribute('rest', new BufferAttribute(new Float32Array(SLEEVE_T.flatMap((t, j) => Array.from({ length: SEG + 1 }, (_, i) =>
        [side * 0.2 + Math.cos(i / SEG * TAU) * SLEEVE_R[j], -t * 0.45, Math.sin(i / SEG * TAU) * SLEEVE_R[j]]).flat())), 3));
      return g;
    });
    this.sleeveVerts = sleeves[0].attributes.position.count;
    this.paws = paws && paws.map(g => ({ pos: g.attributes.position.array.slice(), nrm: g.attributes.normal.array.slice(), count: g.attributes.position.count }));
    this.geometry = merge([...sleeves, ...(paws || [])]);
    this.geometry.boundingSphere = new THREE.Sphere(new V3(0, 0.2, 0), 0.75);
    this.mesh = new THREE.Mesh(this.geometry, mat);
    this.curve = new THREE.CubicBezierCurve3();
  }

  /** shoulder, wrist: Vector3 per side; rot: Euler per side; out: how far the elbow sticks out. */
  set(k, shoulder, wrist, rot, out = 0) {
    const side = k ? 1 : -1, c = this.curve;
    const pos = this.geometry.attributes.position.array, nrm = this.geometry.attributes.normal.array;
    const fwd = Q3.set(0, 0, 1).applyEuler(rot);
    c.v0.copy(shoulder);
    c.v1.copy(shoulder).add(P.set(side * (0.085 + out), -0.075, 0));
    c.v2.copy(wrist).addScaledVector(fwd, -0.11);
    c.v2.x += side * (0.035 + out * 0.5);
    c.v3.copy(wrist).addScaledVector(fwd, 0.008);
    const n = SIDE.set(side, 0, 0), b = new V3(), t = new V3(), p = new V3();
    let o = k * this.sleeveVerts * 3;
    for (let j = 0; j < SLEEVE_T.length; j++) {
      const u = SLEEVE_T[j], r = SLEEVE_R[j];
      c.getPoint(u, p);
      c.getTangent(clamp(u, 0.001, 0.999), t);
      n.addScaledVector(t, -n.dot(t)).normalize();
      b.crossVectors(t, n);
      for (let i = 0; i <= SEG; i++, o += 3) {
        const a = i / SEG * TAU, cs = Math.cos(a), sn = Math.sin(a);
        const nx = n.x * cs + b.x * sn, ny = n.y * cs + b.y * sn, nz = n.z * cs + b.z * sn;
        pos[o] = p.x + nx * r; pos[o + 1] = p.y + ny * r; pos[o + 2] = p.z + nz * r;
        nrm[o] = nx; nrm[o + 1] = ny; nrm[o + 2] = nz;
      }
    }
    if (this.paws) {
      const paw = this.paws[k];
      let start = this.sleeveVerts * 2 + (k ? this.paws[0].count : 0);
      M.makeRotationFromEuler(rot).setPosition(wrist);
      N.setFromMatrix4(M);
      for (let i = 0; i < paw.count; i++, start++) {
        P.fromArray(paw.pos, i * 3).applyMatrix4(M).toArray(pos, start * 3);
        P.fromArray(paw.nrm, i * 3).applyMatrix3(N).toArray(nrm, start * 3);
      }
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.normal.needsUpdate = true;
  }
}
const SIDE = new V3();

// ---------- paw shadows ----------

const shadowMaterial = () => material('shadow', () => {
  const c = canvas(64, 64), g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 4, 32, 32, 32);
  gr.addColorStop(0, 'rgba(0,0,0,.55)');
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  return new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false });
});

function shadowMesh() {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(24), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array([0, 1, 1, 1, 0, 0, 1, 0, 0, 1, 1, 1, 0, 0, 1, 0]), 2));
  g.setIndex([0, 2, 1, 2, 3, 1, 4, 6, 5, 6, 7, 5]);
  g.boundingSphere = new THREE.Sphere(new V3(), 0.6);
  return new THREE.Mesh(g, shadowMaterial());
}

function placeShadow(mesh, k, wrist, rot) {
  const fwd = Q3.set(0, 0, 0.06).applyEuler(rot);
  const x = wrist.x + fwd.x, z = wrist.z + fwd.z, lift = clamp((wrist.y - ON_RAIL) * 7);
  // nothing to fall on behind the table edge
  const r = z < -0.02 ? 0 : 0.085 * (1 - 0.6 * lift);
  const a = mesh.geometry.attributes.position.array, o = k * 12;
  const y = ON_RAIL - 0.028;
  a.set([x - r, y, z - r, x + r, y, z - r, x - r, y, z + r, x + r, y, z + r], o);
  mesh.geometry.attributes.position.needsUpdate = true;
}

// ---------- art models ----------

const PARTS = new URL('../assets/parts/', import.meta.url);
let manifestPromise = null, loaderPromise = null;
const glbs = new Map(), images = new Map(), converted = new Map();

const manifest = () => manifestPromise ||= fetch(new URL('manifest.json', PARTS))
  .then(r => r.ok ? r.json() : null).catch(() => null);

function loadGlb(file) {
  if (!file) return null;
  let p = glbs.get(file);
  if (!p) {
    loaderPromise ||= import('three/addons/loaders/GLTFLoader.js').then(m => new m.GLTFLoader());
    p = loaderPromise.then(l => l.loadAsync(new URL(file, PARTS).href)).then(g => g.scene)
      .catch(e => { console.warn('avatar: could not load', file, e.message); return null; });
    glbs.set(file, p);
  }
  return p;
}

/** Sleeve cloth from the art folder; the path may be relative to assets/parts/ or to assets/. */
function loadCloth(file) {
  if (!file) return null;
  let p = images.get(file);
  if (!p) {
    const l = new THREE.TextureLoader();
    const tryOne = base => l.loadAsync(new URL(file, base).href);
    p = tryOne(PARTS).catch(() => tryOne(new URL('../', PARTS))).then(t => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      return t;
    }).catch(() => null);
    images.set(file, p);
  }
  return p;
}

/** A copy of an art model sharing geometry, with cheaper felt materials and the tint applied. */
function instance(scene, tint) {
  const root = scene.clone(true);
  root.traverse(o => {
    if (!o.isMesh) return;
    const convert = m => {
      const key = m.uuid + tint;
      let c = converted.get(key);
      if (!c) {
        c = feltMaterial({ map: m.map, normalMap: m.normalMap, vertexColors: m.vertexColors, side: m.side, transparent: m.transparent, alphaTest: m.alphaTest });
        c.color.copy(m.color).multiply(new Color(tint));
        converted.set(key, c);
      }
      return c;
    };
    o.material = Array.isArray(o.material) ? o.material.map(convert) : convert(o.material);
  });
  return root;
}

// ---------- animation ----------

const REST_PAW = { Lx: -0.135, Ly: ON_RAIL, Lz: 0.028, Lrx: 0, Lry: 0.22, Lrz: 0, Rx: 0.135, Ry: ON_RAIL, Rz: 0.028, Rrx: 0, Rry: -0.22, Rrz: 0 };
const REST = { hx: 0, hy: 0, hz: 0, hrx: 0, hry: 0, hrz: 0, by: 0, brx: 0, brz: 0, br: 0, lidL: 0, lidR: 0, gx: 0, gy: 0, brow: 0, angry: 0, jaw: 0, ears: 0, throat: 0, whisk: 0, ...REST_PAW };

const env = (k, a = 0.15, b = 0.8) => smooth(0, a, k) * (1 - smooth(b, 1, k));
const wave = (t, f) => Math.sin(t * f * TAU);

/** Move one paw (side 'L' or 'R') towards [x, y, z, pitch, yaw, roll] by weight w. */
function paw(p, side, to, w) {
  ['x', 'y', 'z', 'rx', 'ry', 'rz'].forEach((k, i) => { if (to[i] !== undefined) p[side + k] = lerp(p[side + k], to[i], w); });
}
/** Both paws, mirrored from the right-hand values. */
function paws(p, [x, y, z, rx = 0, ry = 0, rz = 0], w) {
  paw(p, 'R', [x, y, z, rx, ry, rz], w);
  paw(p, 'L', [-x, y, z, rx, -ry, -rz], w);
}
const lids = (p, v, w) => { p.lidL = lerp(p.lidL, v, w); p.lidR = lerp(p.lidR, v, w); };

// Paws held up to the face. c.chin is the chin in puppet space.
const atChin = (c, side = 1) => [side * 0.055, c.chin[1] - 0.095, c.chin[2] + 0.015, -1.25, -side * 0.5, side * 0.25];

// Idle habits: [seconds, pose(p, k 0..1, seconds, ctx)]. Two or three per head.
const HABITS = {
  badger: [
    // sweeping the sea like his lighthouse beam
    [4.5, (p, k, t) => { const e = env(k); p.hry += Math.sin(k * TAU) * 0.65 * e; lids(p, 0.32, e); p.gx += Math.sin(k * TAU + 0.5) * e; p.hrx -= 0.05 * e; }],
    // muttering
    [2.6, (p, k, t) => { const e = env(k); p.angry += 0.2 * e; p.jaw += Math.abs(wave(t, 2.4)) * 0.22 * e; p.hry += wave(t, 1.1) * 0.1 * e; p.hrx += 0.08 * e; paw(p, 'R', [0.12, ON_RAIL + Math.max(0, wave(t, 3)) * 0.02, 0.05], e); }],
  ],
  moose: [
    [2.4, (p, k, t) => { const e = env(k); const b = Math.abs(wave(t, 2.6)); p.by += b * 0.018 * e; p.jaw += (0.25 + b * 0.25) * e; p.hrz += wave(t, 1.3) * 0.12 * e; p.ears += b * 0.25 * e; p.brow += 0.01 * e; }],
    // scratching at an antler
    [3.2, (p, k, t) => { const e = env(k, 0.25, 0.75); paw(p, 'R', [0.185 + wave(t, 3.5) * 0.02, 0.43, TZ + 0.11, -1.5, 0, 0.3], e); p.hrz -= 0.17 * e; lids(p, 0.32, e); p.hry -= 0.1 * e; }],
  ],
  frog: [
    // nodding off, then waking with a jolt
    [4, (p, k) => { const e = smooth(0, 0.55, k) * (1 - smooth(0.74, 0.77, k)); lids(p, 0.62, clamp(e * 1.3)); p.hrx += 0.34 * e; p.by -= 0.012 * e; p.hrz += 0.1 * e; const jolt = env(clamp((k - 0.74) / 0.26), 0.1, 0.3); p.hrx -= 0.2 * jolt; lids(p, 0, jolt); p.brow += 0.012 * jolt; }],
    // setting his spectacles straight
    [3, (p, k, t, c) => { const e = env(k, 0.3, 0.7); paw(p, 'R', [0.11, c.chin[1] - 0.01, c.chin[2] + 0.035 + wave(t, 2) * 0.005, -1.35, -0.6, 0.4], e); p.hrx += 0.09 * e; p.gy -= 0.5 * e; }],
    [2.8, (p, k, t) => { const e = env(k); p.throat += (0.22 + 0.2 * wave(t, 1.6)) * e; lids(p, 0.34, e); p.whisk += wave(t, 1.6) * 0.004 * e; }],
  ],
  bear: [
    // kneading dough
    [3.6, (p, k, t) => { const e = env(k); const a = wave(t, 1.3); paw(p, 'L', [-0.085, ON_RAIL + Math.max(0, a) * 0.05, 0.07, Math.max(0, a) * -0.4, 0.3], e); paw(p, 'R', [0.085, ON_RAIL + Math.max(0, -a) * 0.05, 0.07, Math.max(0, -a) * -0.4, -0.3], e); p.brx += (0.08 + Math.abs(a) * 0.03) * e; p.hrx += 0.14 * e; p.gy -= 0.7 * e; }],
    // something in the oven
    [2.6, (p, k, t) => { const e = env(k); p.hrx -= (0.22 + wave(t, 4) * 0.04) * e; p.hy += 0.008 * e; lids(p, 0.45, e); p.jaw -= 0.08 * e; p.br += 2 * e; }],
  ],
  raccoon: [
    // rubbing his hands together
    [2.4, (p, k, t) => { const e = env(k); const a = wave(t, 4.5) * 0.02; paw(p, 'L', [-0.03, 0.14 + a, 0.03, -0.55, 0.95, -0.5], e); paw(p, 'R', [0.03, 0.14 - a, 0.03, -0.55, -0.95, 0.5], e); p.brx += 0.09 * e; p.hrx += 0.08 * e; p.angry += 0.2 * e; p.hrz += wave(t, 0.8) * 0.06 * e; }],
    // shifty eyes
    [2.8, (p, k) => { const e = env(k, 0.05, 0.92); const d = k < 0.3 ? -1 : k < 0.6 ? 1 : k < 0.78 ? -1 : 0; p.gx += d * 1.2 * e; p.hry += d * 0.09 * e; lids(p, 0.3, e); p.ears += 0.15 * d * e; }],
  ],
  owl: [
    // a sharp swivel and back
    [3, (p, k) => { const d = k < 0.34 ? 1.05 : k < 0.66 ? -0.95 : 0; p.hry += d * env(k, 0.02, 0.95); p.brow += 0.008 * env(k); }],
    [2.6, (p, k) => { const e = env(k, 0.12, 0.82); p.hrz += 0.5 * e; p.gx -= 0.4 * e; p.brow += 0.01 * e; }],
    // checking the arithmetic on the table
    [3.2, (p, k, t) => { const e = env(k); const step = Math.floor(t * 3) % 3; paw(p, 'R', [0.05 + step * 0.04, ON_RAIL + Math.abs(wave(t, 3)) * 0.035, 0.085], e); p.hrx += 0.22 * e; p.gy -= 0.8 * e; p.jaw += Math.abs(wave(t, 3)) * 0.2 * e; }],
  ],
  fox: [
    [3.4, (p, k, t, c) => { const e = env(k, 0.25, 0.75); paw(p, 'R', atChin(c), e); p.Ry += wave(t, 1.2) * 0.012 * e; p.hrz += 0.13 * e; lids(p, 0.28, e); p.gx += 0.6 * e; }],
    // a wink
    [1.8, (p, k) => { const e = env(k, 0.2, 0.7); p.lidR = lerp(p.lidR, 1, e); p.hrz -= 0.14 * e; p.hry += 0.12 * e; p.jaw += 0.14 * e; p.ears += 0.18 * e; }],
    [3.8, (p, k) => { const e = env(k, 0.25, 0.75); p.brz += 0.13 * e; p.hrz -= 0.09 * e; paw(p, 'L', [-0.19, ON_RAIL, 0.06, 0, 0.9], e); lids(p, 0.24, e); }],
  ],
  walrus: [
    // smoothing his whiskers
    [3, (p, k, t, c) => { const e = env(k, 0.25, 0.75); const d = wave(t, 1.1); paw(p, 'R', [0.075 + d * 0.015, c.chin[1] - 0.05 - d * 0.02, c.chin[2] + 0.045, -1.15, -0.8, 0.3], e); p.whisk -= (0.006 + d * 0.004) * e; lids(p, 0.34, e); p.hrx += 0.05 * e; }],
    // harrumph
    [1.8, (p, k, t) => { const e = env(k, 0.1, 0.5); p.whisk += Math.abs(wave(t, 3.2)) * 0.016 * e; p.br += 3 * e; p.hrx -= 0.14 * e; p.brow += 0.012 * e; p.jaw += 0.18 * e; }],
  ],
};

const THINK = {
  badger: (p, t) => { lids(p, 0.3, 1); p.angry += 0.15; p.hrx += 0.1; p.gx += wave(t, 0.17) * 0.8; paw(p, 'L', [-0.1, ON_RAIL, 0.06, 0, 0.6], 1); },
  moose: (p, t, c) => { paw(p, 'R', atChin(c), 1); p.gy += 0.9; p.gx += 0.5; p.hrz += 0.16; p.jaw += 0.1; p.brow += 0.012; },
  frog: (p, t) => { lids(p, 0.24, 1); p.hrx += 0.08; p.throat += 0.14 + 0.12 * wave(t, 0.45); paws(p, [0.05, 0.072, 0.05, -0.1, -0.7, 0], 1); },
  bear: (p, t, c) => { paw(p, 'R', atChin(c), 1); p.hrz -= 0.18; p.gy += 0.6; p.gx -= 0.5; },
  raccoon: (p, t) => { paw(p, 'L', [-0.03, 0.13, 0.035, -0.5, 0.95, -0.5], 1); paw(p, 'R', [0.03, 0.13, 0.035, -0.5, -0.95, 0.5], 1); p.gx += Math.sign(wave(t, 0.55)) * 1.1; p.hrx += 0.06; },
  owl: (p, t) => { p.hrz += Math.sign(wave(t, 0.22)) * 0.28; p.gy += 0.8; paw(p, 'R', [0.07 + (Math.floor(t * 2.5) % 3) * 0.035, ON_RAIL + Math.abs(wave(t, 2.5)) * 0.03, 0.08], 1); },
  fox: (p, t, c) => { paw(p, 'R', atChin(c), 1); p.Ry += wave(t, 0.8) * 0.01; p.hrz += 0.14; lids(p, 0.26, 1); p.gx += 0.7; p.brz -= 0.05; },
  walrus: (p, t, c) => { const d = wave(t, 0.7); paw(p, 'R', [0.075 + d * 0.012, c.chin[1] - 0.05 - d * 0.018, c.chin[2] + 0.045, -1.15, -0.8, 0.3], 1); p.whisk -= 0.005 + d * 0.003; p.hrx += 0.07; lids(p, 0.26, 1); },
};

const bigLaugh = (p, k, t, e) => { p.hrx -= (0.3 + wave(t, 3) * 0.07) * e; p.jaw += (0.3 + Math.abs(wave(t, 3)) * 0.25) * e; p.by += Math.abs(wave(t, 3)) * 0.02 * e; lids(p, 0.85, e); };

const WIN = {
  // all he allows himself: two nods and the ghost of a smile
  badger: (p, k, t) => { const e = env(k); p.hrx += Math.max(0, wave(t, 1.5)) * 0.22 * e; lids(p, 0.45, e); p.angry -= 0.34 * e; p.brow += 0.008 * e; p.jaw += 0.1 * e; paw(p, 'R', [0.11, ON_RAIL + Math.max(0, wave(t, 3)) * 0.035, 0.06], e); },
  moose: (p, k, t) => { const e = env(k); const b = Math.abs(wave(t, 2)); paws(p, [0.3, 0.4 + b * 0.07, TZ + 0.12, -1.45, 0, -0.3], e); p.by += b * 0.035 * e; p.jaw += 0.45 * e; p.hrz += wave(t, 1) * 0.18 * e; p.brow += 0.015 * e; p.ears += 0.3 * e; },
  frog: (p, k, t) => { const e = env(k, 0.35, 0.8); paw(p, 'R', [0.24, 0.34, TZ + 0.14, -1.45, 0, wave(t, 0.8) * 0.2], e); p.throat += (0.35 + 0.15 * wave(t, 1.4)) * e; p.hrx -= 0.18 * e; lids(p, 0.55, env(k, 0.3, 0.55)); p.jaw += 0.14 * e; p.whisk += 0.006 * e; },
  bear: (p, k, t) => { const e = env(k); paws(p, [0.27, 0.43 + wave(t, 2.2) * 0.04, TZ + 0.13, -1.55, -0.2, 0], e); bigLaugh(p, k, t, e); },
  // raking it all in
  raccoon: (p, k, t) => { const e = env(k); const s = (t * 1.6) % 1; paws(p, [0.17 - s * 0.13, 0.072, 0.19 - s * 0.19, 0, -0.5 - s * 0.6, 0], e); p.brx += (0.16 - s * 0.12) * e; p.by += Math.abs(wave(t, 4.5)) * 0.01 * e; p.angry += 0.28 * e; p.jaw += (0.15 + Math.abs(wave(t, 4.5)) * 0.18) * e; p.hrz += wave(t, 1.6) * 0.12 * e; },
  owl: (p, k, t) => { const e = env(k); paw(p, 'R', [0.2, 0.42, TZ + 0.14, -1.55, 0, 0], e); p.hrx += Math.max(0, wave(t, 1.4)) * 0.2 * e - 0.08 * e; p.ears += wave(t, 7) * 0.18 * env(k, 0.3, 0.6); p.hry += wave(t, 7) * 0.07 * env(k, 0.3, 0.6); p.brow += 0.012 * e; p.br += 3 * e; },
  fox: (p, k, t, c) => { const e = env(k); paw(p, 'R', atChin(c), e); p.brx -= 0.1 * e; p.hrz += 0.18 * e; p.hrx -= 0.12 * e; lids(p, 0.28, e); p.lidR = lerp(p.lidR, 1, env(clamp((k - 0.35) / 0.35), 0.25, 0.75)); p.jaw += 0.18 * e; p.ears += 0.2 * e; },
  walrus: (p, k, t) => { const e = env(k); const slap = Math.max(0, wave(t, 1.5)); paws(p, [0.21, ON_RAIL + slap * 0.16, 0.06, -slap * 0.9, -0.2, 0], e); bigLaugh(p, k, t, e); p.whisk += Math.abs(wave(t, 3)) * 0.012 * e; },
};

const sink = (p, e) => { p.hrx += 0.32 * e; p.by -= 0.022 * e; p.brx += 0.08 * e; p.ears -= 0.45 * e; p.gy -= 0.7 * e; };

const LOSE = {
  badger: (p, k, t) => { const e = env(k); p.hry += 0.55 * e; p.hrx += 0.1 * e; p.angry += 0.3 * e; lids(p, 0.6, e); p.jaw += Math.abs(wave(t, 2.6)) * 0.2 * e; paws(p, [0.05, 0.085, 0.04, 0, -1.1, 0], e); },
  // shrugs it off and grins anyway
  moose: (p, k, t) => { const e = env(clamp(k / 0.6)); paws(p, [0.3, 0.2, TZ + 0.2, -0.3, 0.4, -1.3], e); p.hrz += 0.26 * e; p.by += 0.02 * e; p.brow += 0.016 * e; const g = smooth(0.55, 0.75, k) * (1 - smooth(0.9, 1, k)); p.jaw += 0.35 * g; p.by += Math.abs(wave(t, 3)) * 0.015 * g; },
  frog: (p, k) => { const e = env(k, 0.45, 0.82); sink(p, e); lids(p, 1, e); p.by -= 0.02 * e; p.throat -= 0.15 * e; p.whisk -= 0.01 * e; },
  bear: (p, k, t) => { const e = env(k); sink(p, e); p.angry -= 0.3 * e; p.jaw += 0.2 * e; paws(p, [0.2, ON_RAIL, 0.1, 0, 0.3, 0], e); p.hry += wave(t, 0.8) * 0.2 * e; },
  // face in his paw
  raccoon: (p, k, t, c) => { const e = env(k, 0.2, 0.8); paw(p, 'R', [0.06, c.chin[1] - 0.02, c.chin[2] + 0.05, -1.45, -0.55, 0.2], e); p.hrx += 0.2 * e; lids(p, 1, e); p.hry += wave(t, 1) * 0.12 * e; p.ears -= 0.4 * e; },
  // indignant: that was not probable
  owl: (p, k, t) => { const e = env(k); p.hry += wave(t, 2.2) * 0.4 * e; p.ears += wave(t, 8) * 0.2 * e; p.brow += 0.016 * e; p.jaw += Math.abs(wave(t, 3)) * 0.35 * e; paws(p, [0.27, 0.16 + Math.abs(wave(t, 3)) * 0.06, TZ + 0.17, -0.4, 0.3, -0.7], e); },
  fox: (p, k) => { const e = env(k); p.br += 4 * env(k, 0.3, 0.45); paws(p, [0.27, 0.17, TZ + 0.2, -0.25, 0.4, -1.2], env(clamp((k - 0.15) / 0.7))); p.hrz -= 0.22 * e; lids(p, 0.7, e); p.ears -= 0.3 * e; p.angry -= 0.3 * e; p.gx -= 0.6 * e; },
  walrus: (p, k, t) => { const e = env(k); const s = Math.max(0, wave(t, 2)); paws(p, [0.13, ON_RAIL + s * 0.2, 0.06, -s * 1.1, -0.25, 0], e); p.brx += (0.1 - s * 0.08) * e; p.angry += 0.3 * e; p.whisk += Math.abs(wave(t, 4)) * 0.014 * e; p.jaw += 0.22 * e; p.hry += wave(t, 2) * 0.12 * e; },
};

// Betting styles: [wind-up lift, reach, speed]
const BET = { badger: [0.03, 0.19, 1], moose: [0.11, 0.2, 1], frog: [0.02, 0.18, 0.7], bear: [0.19, 0.22, 1.25], raccoon: [0.05, 0.21, 1.4], owl: [0.06, 0.18, 1], fox: [0.08, 0.22, 1.3], walrus: [0.22, 0.2, 1.1] };

const ACTIONS = {
  think: [31, (p, k, t, c) => { THINK[c.head](p, t, c); }],
  bet: [1.7, (p, k, t, c) => {
    const [lift, reach, speed] = BET[c.head], u = clamp(k * speed);
    const up = env(clamp(u / 0.42), 0.6, 0.6), push = env(clamp((u - 0.3) / 0.7), 0.3, 0.6);
    paw(p, 'R', [0.11, ON_RAIL + lift, 0.02, -lift * 3, -0.2], up);
    paw(p, 'R', [0.06, 0.07, reach, 0.05, -0.15, 0], push);
    p.brx += 0.17 * push; p.hrx += 0.14 * push; p.gy -= 0.8 * push; p.hry -= 0.08 * push;
    if (c.head === 'bear' || c.head === 'walrus' || c.head === 'moose') p.jaw += 0.3 * push;
    if (c.head === 'fox') p.lidR = lerp(p.lidR, 1, env(clamp((k - 0.55) / 0.4)));
  }],
  check: [1.3, (p, k, t, c) => {
    const e = env(k, 0.2, 0.75), knock = Math.abs(Math.sin(clamp((k - 0.12) / 0.66) * Math.PI * 2));
    paw(p, 'R', [0.1, ON_RAIL + knock * 0.085, 0.065, -knock * 0.6, -0.15], e);
    p.hrx += (0.1 - knock * 0.09) * e; p.brx += 0.04 * e;
    if (c.head === 'owl') p.hrz += 0.15 * e;
  }],
  fold: [1.6, (p, k, t, c) => {
    const e = env(k, 0.2, 0.7), flick = smooth(0.18, 0.38, k);
    paw(p, 'R', [lerp(0.06, 0.29, flick), 0.075, lerp(0.05, 0.17, flick), -0.1, lerp(-0.5, 0.75, flick), -flick * 0.5], e);
    p.hry += -0.3 * e; p.hrx += 0.08 * e; lids(p, c.head === 'owl' ? 0.3 : 0.45, e); p.ears -= 0.2 * e; p.brx -= 0.05 * e;
    if (c.head === 'badger' || c.head === 'walrus') p.jaw += Math.abs(wave(t, 2.5)) * 0.18 * e;
    if (c.head === 'moose') { p.jaw += 0.2 * e; p.brow += 0.012 * e; }
  }],
  win: [3.1, (p, k, t, c) => WIN[c.head](p, k, t, c)],
  lose: [3.1, (p, k, t, c) => LOSE[c.head](p, k, t, c)],
  emote: [2.4, (p, k, t, c) => {
    const e = env(k, 0.2, 0.78);
    paw(p, 'R', [0.265 + wave(t, 2) * 0.035, 0.33, TZ + 0.19, -1.5, 0, wave(t, 2) * 0.45], e);
    p.hrz -= 0.14 * e; p.jaw += Math.abs(wave(t, 3.4)) * 0.4 * env(k, 0.2, 0.6); p.brow += 0.012 * e; p.by += Math.abs(wave(t, 2)) * 0.008 * e;
    if (c.head === 'frog' || c.head === 'badger') p.hrz += 0.08 * e;
    p.throat += Math.abs(wave(t, 3.4)) * 0.2 * e; p.whisk += Math.abs(wave(t, 3.4)) * 0.008 * e; p.ears += 0.2 * e;
  }],
};

// How each character sits when nothing is happening: paws [left, right] as [x, y, z, pitch, yaw, roll],
// lean and head tilt, build [wide, tall, deep] and how far the elbows stick out.
const sit = ([Lx, Ly, Lz, Lrx, Lry, Lrz], [Rx, Ry, Rz, Rrx, Rry, Rrz], lean, size, elbow = [0, 0]) =>
  ({ pose: { Lx, Ly, Lz, Lrx, Lry, Lrz, Rx, Ry, Rz, Rrx, Rry, Rrz, ...lean }, size, elbow });
const POSTURE = {
  // grumpy: arms crossed on the rail, chin down, side-eye
  badger: sit([0.045, 0.072, 0.05, 0, 1.3, 0], [-0.045, 0.102, 0.045, 0, -1.3, 0],
    { brx: -0.03, hrx: 0.13, hry: -0.2, hrz: -0.06, gx: 0.6 }, [1.04, 0.97, 1], [0.035, 0.035]),
  // cheerful: leaning right in, paws wide and flat, head on one side
  moose: sit([-0.225, ON_RAIL, 0.085, 0, -0.45, 0], [0.225, ON_RAIL, 0.085, 0, 0.45, 0],
    { brx: 0.11, hrx: -0.12, hrz: 0.17, brz: -0.03 }, [1.08, 1.03, 1.05], [0.03, 0.03]),
  // very old: small and hunched, hands folded one over the other, head poked forward
  frog: sit([-0.035, 0.072, 0.075, 0, 1.05, 0.2], [0.035, 0.094, 0.08, 0, -1.05, -0.2],
    { brx: 0.15, by: -0.014, hz: 0.032, hrx: -0.1, hrz: 0.08 }, [0.9, 0.9, 0.94]),
  // loud: sat back, chin up, one paw spread on the rail and the other on his belly
  bear: sit([-0.225, ON_RAIL, 0.045, 0, 0.6, 0], [0.05, 0.128, 0.004, -0.15, -1.35, 0],
    { brx: -0.07, brz: 0.04, hrx: -0.14, hrz: -0.11 }, [1.13, 1.05, 1.1], [0, 0.07]),
  // scheming: tipped to one side, one paw on his lapel and the other creeping towards the pot
  raccoon: sit([-0.035, 0.155, -0.005, -0.35, 1.3, -0.3], [0.085, ON_RAIL, 0.15, 0.08, -0.45, 0],
    { brx: 0.1, brz: 0.12, hrz: -0.23, hry: 0.14, gx: -0.55 }, [0.93, 0.97, 0.95], [0.04, 0.03]),
  // fussy: bolt upright, head cocked, wing-tips pressed together while he works out the odds
  owl: sit([-0.028, 0.135, 0.06, -0.85, 0.6, -0.55], [0.028, 0.135, 0.06, -0.85, -0.6, 0.55],
    { brx: -0.035, hrx: -0.03, hrz: 0.26, gy: 0.8 }, [0.94, 0.99, 0.98], [0.055, 0.055]),
  // smooth: lounging on one elbow, the other paw hooked in his coat
  fox: sit([-0.255, ON_RAIL, 0.055, 0, 1.3, 0], [0.06, 0.168, -0.012, -0.6, -1.15, 0.1],
    { brz: -0.16, brx: -0.02, hrz: 0.2, hry: -0.14, gx: 0.65 }, [0.93, 1.04, 0.92], [0.05, 0.02]),
  // booming: chest out, chin up, fists planted and elbows wide
  walrus: sit([-0.19, 0.07, 0.06, 0, 1.05, 0], [0.19, 0.07, 0.06, 0, -1.05, 0],
    { brx: -0.065, hrx: -0.12 }, [1.15, 1.02, 1.12], [0.095, 0.095]),
};

class Animator {
  constructor(head, rest, chin) {
    this.ctx = { head, chin };
    this.base = { ...REST, lidL: rest.lid, lidR: rest.lid, angry: rest.angry, brow: rest.brow, jaw: rest.jaw, ...POSTURE[head].pose };
    this.cur = { ...this.base };
    this.time = 0; this.acc = 0;
    this.action = null; this.habit = null; this.habitCount = Math.floor(Math.random() * 3);
    this.nextHabit = 1.5 + Math.random() * 4;
    this.nextBlink = 1 + Math.random() * 3; this.blinkEnd = 0;
    this.phase = Math.random() * 10;
  }

  /** Start idle habit number i now (the lab uses this). */
  showHabit(i) {
    this.action = null;
    this.habit = { index: i % HABITS[this.ctx.head].length, start: this.time };
  }

  play(name) {
    if (name === 'idle') { this.action = null; return; }
    if (!ACTIONS[name]) return;
    this.action = { name, start: this.time };
    this.habit = null;
  }

  /** Returns true when a new stop-motion frame was posed. */
  update(dt, lookYaw) {
    dt = clamp(dt || 0, 0, 1);
    this.time += dt;
    this.acc += dt;
    if (this.acc < STEP) return false;
    const steps = Math.floor(this.acc / STEP);
    this.acc -= steps * STEP;
    const t = this.time, p = { ...this.base }, head = this.ctx.head;
    p.br = wave(t + this.phase, 0.27);
    p.hry += lookYaw + wave(t + this.phase, 0.07) * 0.07;
    p.hrx += -0.05 + wave(t + this.phase, 0.27) * 0.012;

    let act = this.action;
    if (act && t - act.start > ACTIONS[act.name][0]) {
      act = this.action = null;
      this.nextHabit = t + 3 + Math.random() * 4;
    }
    // actions and habits move paws from the plain spot on the rail, not from folded arms
    const q = { ...p, ...REST_PAW };
    if (act) {
      const [dur, fn] = ACTIONS[act.name], a = t - act.start;
      fn(q, clamp(a / dur), a, this.ctx);
    } else {
      if (!this.habit && t >= this.nextHabit) this.habit = { index: this.habitCount++ % HABITS[head].length, start: t };
      if (this.habit) {
        const [dur, fn] = HABITS[head][this.habit.index], a = t - this.habit.start;
        if (a >= dur) { this.habit = null; this.nextHabit = t + 2.5 + Math.random() * 5; }
        else fn(q, a / dur, a, this.ctx);
      }
    }
    // and whoever is not using his paws keeps sitting the way he sits
    if (Object.keys(REST_PAW).every(k => q[k] === REST_PAW[k])) for (const k in REST_PAW) q[k] = p[k];

    // ease towards the target, a frame at a time
    const ease = 1 - Math.pow(0.42, steps), c = this.cur;
    for (const k in q) c[k] += (q[k] - c[k]) * ease;

    if (t >= this.nextBlink) {
      this.blinkEnd = t + (head === 'frog' ? 0.42 : 0.14);
      this.nextBlink = t + 1.8 + Math.random() * 3.8;
    }
    this.blink = t < this.blinkEnd;
    this.boil = (hash(Math.round(t / STEP), 3, this.phase * 1000 | 0) - 0.5) * 0.01;
    return true;
  }
}

/** A part that sits on the head like a spring: it trails each move, swings past, then settles. */
class Spring {
  constructor(hz, damping) {
    this.k = (hz * TAU) ** 2; this.d = 2 * damping * hz * TAU;
    this.at = null; this.v = [0, 0, 0, 0]; this.lag = [0, 0, 0, 0];
  }

  /** head: [pitch, yaw, roll, height] now. Returns how far behind each of them the part is. */
  step(head, dt) {
    const at = this.at ||= head.slice(), v = this.v;
    for (let left = Math.min(dt, 0.3); left > 1e-4; left -= 1 / 60) {
      const h = Math.min(left, 1 / 60);
      for (let i = 0; i < 4; i++) { v[i] += (this.k * (head[i] - at[i]) - this.d * v[i]) * h; at[i] += v[i] * h; }
    }
    for (let i = 0; i < 4; i++) this.lag[i] = at[i] - head[i];
    return this.lag;
  }
}

// ---------- the avatar ----------

export async function buildAvatar(avatar) {
  const a = cleanAvatar(avatar);
  const headName = HEADS[a.head], outfit = OUTFITS[a.outfit], hat = HATS[a.hat], glasses = GLASSES[a.glasses];
  const tintHex = TINTS[a.tint], tint = new Color(tintHex);
  const art = await manifest();
  const headArt = art?.heads?.[headName], outfitArt = art?.outfits?.[outfit];
  const [headGlb, torsoGlb, pawGlb, hatGlb] = await Promise.all([
    loadGlb(headArt?.file), loadGlb(outfitArt?.file), loadGlb(art?.paw?.file), loadGlb(art?.hats?.[hat]?.file)]);
  const sleeveCloth = torsoGlb ? await loadCloth(outfitArt?.sleeve) : null;

  const group = new THREE.Group(), body = new THREE.Group(), head = new THREE.Group();
  group.name = 'avatar:' + headName;
  body.position.set(0, 0, TZ);
  head.position.set(0, NECK_Y, 0.012);
  head.rotation.order = 'YXZ';
  body.add(head);
  group.add(body);
  const owned = [];                      // geometries that belong to this puppet only
  const own = mesh => { owned.push(mesh.geometry); return mesh; };

  // --- head ---
  const kitty = kit(hat !== 'none', tint);
  const spec = HEAD[headName](kitty);
  kitty.add(ball(kitty.fur(spec.neck), 0, 0.02, -0.014, 0.064, 0.056, 0.062, { w: 12, h: 8 }));
  let face = null;
  const headScale = headGlb ? 1 : HEAD_SCALE, chin = spec.chin;
  if (headGlb) {
    kitty.solid.forEach(g => g.dispose());
    head.add(instance(headGlb, tintHex));
    const extra = [];
    if (hat !== 'none' && !hatGlb) extra.push(...hatGeoms(hat, headArt.hat || spec.hat, headArt.hatScale || 1, 0));
    if (glasses !== 'none') {
      const g = glassesGeoms(glasses, { x: 0.05, y: 0, z: -0.034, r: 0.025 }, 0.13);
      const m = new Matrix4().compose(new V3(...(headArt.glasses || [0, kitty.eyes.y, 0.13])), new Quaternion(), new V3().setScalar(headArt.glassesScale || 1));
      g.forEach(x => x.applyMatrix4(m));
      extra.push(...g);
    }
    if (extra.length) head.add(own(new THREE.Mesh(merge(extra), atlasMaterial('plain', plainTexture()))));
  } else {
    const mat = atlasMaterial('head:' + headName, headTexture(headName, kitty.jobs));
    const solid = kitty.solid;
    // the hat is a moving piece, so it can wobble
    if (hat !== 'none' && !hatGlb) kitty.rig('hat', spec.hat, ...hatGeoms(hat, spec.hat, spec.hatScale, spec.hatTilt));
    if (glasses !== 'none') solid.push(...glassesGeoms(glasses, kitty.eyes, spec.side));
    head.add(own(new THREE.Mesh(merge(solid), mat)));
    face = new Rig([...kitty.rigs.values()], mat);
    head.add(own(face.mesh));
  }
  let hatModel = null;
  if (hat !== 'none' && hatGlb) {
    hatModel = instance(hatGlb, '#ffffff');
    hatModel.position.fromArray(headGlb ? headArt.hat || spec.hat : spec.hat);
    hatModel.scale.setScalar(headGlb ? headArt.hatScale || 1 : spec.hatScale);
    head.add(hatModel);
  }

  // --- body ---
  const style = styleOf(headName, outfit);
  const cloth = atlasMaterial('outfit:' + style, outfitTexture(style));
  body.add(torsoGlb ? instance(torsoGlb, '#ffffff') : own(torsoMesh(style, cloth)));
  const pawColor = headArt?.paw || spec.paw[1];
  let codePaws = null, pawModels = null;
  if (pawGlb) {
    const color = '#' + new Color(pawColor).multiply(tint).getHexString();
    pawModels = [-1, 1].map(side => {
      const holder = new THREE.Group(), model = instance(pawGlb, color);
      model.scale.x *= side;
      holder.add(model);
      group.add(holder);
      return holder;
    });
  } else {
    const right = pawGeoms(spec.paw[0], pawColor, tint);
    codePaws = [mirrored(right), right];
  }
  const armMat = sleeveCloth && !codePaws
    ? material('sleeve:' + outfit, () => feltMaterial({ map: sleeveCloth, vertexColors: true }))
    : cloth;
  const arms = new Arms(style, codePaws, armMat, armMat !== cloth);
  group.add(own(arms.mesh));
  const shadow = own(shadowMesh());
  group.add(shadow);

  // --- motion ---
  const anim = new Animator(headName, kitty.rest, [0, NECK_Y + chin[0] * headScale, TZ + 0.012 + chin[1] * headScale]);
  const shoulder = new V3(), wrist = new V3(), rot = new Euler(0, 0, 0, 'YXZ'), seen = new V3();
  const { size, elbow } = POSTURE[headName];
  const springs = { ears: new Spring(3, 0.15), hat: new Spring(2.5, 0.19), antler: new Spring(2, 0.12), whisk: new Spring(3.2, 0.14) };
  let unposed = 0;                       // seconds since the last stop-motion frame

  /** Hats, ears, antlers and whiskers carry momentum from the head's own motion. */
  function wobble(dt) {
    const c = anim.cur, to = [c.brx + c.hrx, c.hry, c.hrz - c.brz, c.by + c.hy];
    const lim = (v, m) => clamp(v, -m, m);
    const ear = springs.ears.step(to, dt), top = springs.hat.step(to, dt), horn = springs.antler.step(to, dt), lip = springs.whisk.step(to, dt);
    const flop = lim(ear[3] * 30, 0.4), ex = lim(ear[0] * 2.8, 0.4), ey = lim(ear[1] * 1.5, 0.3), ez = lim(ear[2] * 2.6, 0.3);
    const hatPose = { y: clamp(top[3] * 1.6, 0, 0.018), rx: lim(top[0] * 2, 0.17), ry: lim(top[1] * 0.8, 0.22), rz: lim(top[2] * 2, 0.15) };
    if (face) {
      face.set('earL', { rx: ex, ry: ey, rz: c.ears + ez - flop });
      face.set('earR', { rx: ex, ry: ey, rz: -c.ears + ez + flop });
      face.set('hat', hatPose);
      face.set('antler', { rx: lim(horn[0] * 1.2 + horn[3] * 5, 0.14), ry: lim(horn[1] * 0.8, 0.2), rz: lim(horn[2] * 1.4, 0.13) });
      face.set('whisk', {
        y: c.whisk + lim(lip[3] * 1, 0.012), rx: -c.whisk * 6 + lim(lip[0] * 2.5 + lip[3] * 14, 0.28),
        ry: lim(lip[1] * 1.2, 0.22), rz: lim(lip[2] * 2.2, 0.22),
      });
    }
    hatModel?.rotation.set(hatPose.rx, hatPose.ry, hatPose.rz);
  }

  /** Turn part of the way towards the player across the table. */
  function lookYaw() {
    group.updateWorldMatrix(true, false);
    group.worldToLocal(seen.copy(VIEWER));
    const yaw = Math.atan2(seen.x, seen.z - TZ);
    return clamp(yaw * 0.62, -0.62, 0.62) * (1 - smooth(1.9, 2.6, Math.abs(yaw)));
  }

  function pose(dt = 0) {
    const c = anim.cur, rest = kitty.rest;
    body.position.y = c.by;
    body.rotation.set(c.brx, 0, -c.brz);
    body.scale.set(size[0] * (1 + c.br * 0.006), size[1] * (1 + c.br * 0.012), size[2] * (1 + c.br * 0.008));
    head.position.set(c.hx, NECK_Y + c.hy, 0.012 + c.hz);
    head.rotation.set(c.hrx, c.hry, c.hrz + anim.boil);
    head.scale.set(headScale / body.scale.x, headScale / body.scale.y, headScale / body.scale.z);
    body.updateMatrix();

    if (face) {
      for (const [name, side] of [['lidL', -1], ['lidR', 1]]) {
        const shut = anim.blink ? 1 : clamp(c[name]);
        face.set(name, { rx: lerp(-0.85, 1.56, shut), rz: side * c.angry * (1 - shut * 0.7) });
      }
      face.set('browL', { y: c.brow, rz: -c.angry });
      face.set('browR', { y: c.brow, rz: c.angry });
      const r = kitty.eyes.r;
      face.set('gaze', { x: clamp(c.gx, -1.2, 1.2) * r * 0.22, y: clamp(c.gy, -1, 1) * r * 0.18 });
      face.set('jaw', { rx: clamp(c.jaw, -0.06, 0.6) * (headName === 'frog' ? 0.55 : 1) });
      face.set('throat', { s: c.throat });
    }
    wobble(dt);

    for (let k = 0; k < 2; k++) {
      const s = k ? 'R' : 'L';
      shoulder.set((k ? 1 : -1) * 0.17, 0.222, 0).applyMatrix4(body.matrix);
      wrist.set(c[s + 'x'], c[s + 'y'], c[s + 'z']);
      rot.set(c[s + 'rx'], c[s + 'ry'], c[s + 'rz']);
      arms.set(k, shoulder, wrist, rot, elbow[k]);
      if (pawModels) { pawModels[k].position.copy(wrist); pawModels[k].rotation.copy(rot); }
      placeShadow(shadow, k, wrist, rot);
    }
  }

  anim.update(STEP, 0);
  anim.cur = { ...anim.base };
  pose();

  return {
    group,
    play: name => anim.play(name),
    update(dt) {
      unposed += clamp(dt || 0, 0, 1);
      if (!anim.update(dt, lookYaw())) return;
      pose(unposed);
      unposed = 0;
    },
    dispose() {
      group.removeFromParent();
      owned.forEach(g => g.dispose());
    },
    anim,   // for avatar-lab.html only
  };
}

// ---------- your own paws ----------
// Seen from your chair: two paws and their sleeves, coming up from just below your eyes. js/hands.js
// says where they are each frame. They are the same shape and colour as the paws of your puppet.

const SHOULDERS = [new V3(-0.33, 0.78, 1.14), new V3(0.33, 0.78, 1.14)];  // left, right: just out of sight
const HAND_SIZE = 1.12;

/** Bend a paw's toes under, as when it takes hold of something. curl 0 = open, 1 = closed. thumb: its side, -1 or 1. */
function curlPaw(pos, nrm, outPos, outNrm, curl, thumb) {
  const KNUCKLE = 0.042, REACH = 0.075;
  for (let i = 0; i < pos.length; i += 3) {
    let x = pos[i], y = pos[i + 1], z = pos[i + 2];
    let ny = nrm[i + 1], nz = nrm[i + 2];
    const t = clamp((z - KNUCKLE) / REACH);
    if (t > 0) {
      const a = curl * 1.55 * t, c = Math.cos(a), s = Math.sin(a), d = z - KNUCKLE;
      [y, z] = [y * c - d * s, KNUCKLE + y * s + d * c];
      [ny, nz] = [ny * c - nz * s, ny * s + nz * c];
      x *= 1 - 0.14 * curl * t;
    }
    if (x * thumb > 0.028) { x -= thumb * curl * 0.012; y -= curl * 0.01; }
    outPos[i] = x * HAND_SIZE; outPos[i + 1] = y * HAND_SIZE; outPos[i + 2] = z * HAND_SIZE;
    outNrm[i] = nrm[i]; outNrm[i + 1] = ny; outNrm[i + 2] = nz;
  }
}

/** -> {group, set(k, wrist, rot, curl), dispose()} with k 0 left, 1 right; wrist and rot in world space. */
export async function buildHand(avatar) {
  const a = cleanAvatar(avatar);
  const headName = HEADS[a.head], outfit = OUTFITS[a.outfit], tint = new Color(TINTS[a.tint]);
  const art = await manifest();
  const headArt = art?.heads?.[headName], outfitArt = art?.outfits?.[outfit];
  const pawGlb = await loadGlb(art?.paw?.file);
  const sleeveCloth = pawGlb ? await loadCloth(outfitArt?.sleeve) : null;

  // the head's recipe also says what its paws look like; the head itself is thrown away
  const kitty = kit(false, tint);
  const spec = HEAD[headName](kitty);
  kitty.solid.forEach(g => g.dispose());
  kitty.rigs.forEach(r => r.geoms.forEach(g => g.dispose()));

  const group = new THREE.Group();
  group.name = 'your-paws';
  const style = styleOf(headName, outfit);                 // your sleeves match your puppet's clothes
  const cloth = atlasMaterial('outfit:' + style, outfitTexture(style));
  let codePaws = null, models = null;
  if (pawGlb) {
    const color = '#' + new Color(headArt?.paw || spec.paw[1]).multiply(tint).getHexString();
    models = [0, 1].map(k => {
      const holder = new THREE.Group(), model = instance(pawGlb, color), parts = [];
      if (k) model.scale.x = -1;
      model.updateMatrixWorld(true);
      model.traverse(o => {
        if (!o.isMesh) return;
        const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
        if (k) flip(g);
        const mesh = new THREE.Mesh(g, o.material);
        mesh.frustumCulled = false;
        holder.add(mesh);
        parts.push({ g, pos: Float32Array.from(g.attributes.position.array), nrm: Float32Array.from(g.attributes.normal.array) });
      });
      group.add(holder);
      return { holder, parts, curl: -1 };
    });
  } else {
    const right = pawGeoms(spec.paw[0], headArt?.paw || spec.paw[1], tint);
    codePaws = [right, mirrored(right)];          // turned to face away from you, each thumb points inwards
  }
  const armMat = sleeveCloth && !codePaws
    ? material('sleeve:' + outfit, () => feltMaterial({ map: sleeveCloth, vertexColors: true }))
    : cloth;
  const arms = new Arms(style, codePaws, armMat, armMat !== cloth);
  arms.mesh.frustumCulled = false;
  group.add(arms.mesh);
  const base = codePaws && arms.paws.map(p => ({ pos: p.pos.slice(), nrm: p.nrm.slice(), curl: -1 }));

  return {
    group,
    set(k, wrist, rot, curl) {
      const thumb = k ? 1 : -1;
      const c = Math.round(clamp(curl) * 40) / 40;
      if (base && base[k].curl !== c) {
        base[k].curl = c;
        curlPaw(base[k].pos, base[k].nrm, arms.paws[k].pos, arms.paws[k].nrm, c, thumb);
      }
      arms.set(k, SHOULDERS[k], wrist, rot);
      if (models) {
        const m = models[k];
        m.holder.position.copy(wrist);
        m.holder.rotation.copy(rot);
        if (m.curl !== c) {
          m.curl = c;
          for (const part of m.parts) {
            const { position, normal } = part.g.attributes;
            curlPaw(part.pos, part.nrm, position.array, normal.array, c, thumb);
            position.needsUpdate = normal.needsUpdate = true;
          }
        }
      }
    },
    dispose() {
      group.removeFromParent();
      arms.geometry.dispose();
      models?.forEach(m => m.parts.forEach(part => part.g.dispose()));
    },
  };
}
