// The house dealer: a dapper penguin in shirt, burgundy waistcoat and bow tie, who holds the deck and whose
// flippers shuffle, pitch, burn, turn, gather and push. Same kind of puppet as the players (js/avatar.js): rigid
// pieces, two sleeve tubes bent in code, stop-motion steps. About six draw calls.
//
// He only moves. Cards and chips are moved by the scene; every action tells it when, and from where:
//   pitch(to, delay)        -> {at, from}          card leaves `from` (world) `at` seconds from now
//   burn(delay)             -> {at, from, to}
//   turn([spot], delay)     -> {at: [s], from, done}
//   gather([spot], pot, delay) -> {at: [s], done}  at[i]: his flipper reaches that bet; move those chips then
//   push(pot, to, delay)    -> {at, done}
//   muck([spot], delay)     -> {at: [s], to, done} collects dead cards into the muck by him
//   shuffle(delay)          -> {done}
// handle(event, where, delay) does the same from a view event (see the end of the file). All times in seconds.
import * as THREE from 'three';
import { DEALER, TABLE, MUCK_SPOT, BURN_SPOT } from './tableshape.js';

const { Vector3: V3, Color, Matrix4, Matrix3, Quaternion, Euler, BufferGeometry, BufferAttribute } = THREE;
const TAU = Math.PI * 2, TOP = TABLE.top, STEP = 1 / 30, TZ = -0.17, NECK = 0.305;

const SLATE = '#48527a', DEEP = '#343c5c', WHITE = '#efe8d8', SHADE = '#cfc6b4', VEST = '#7e2230', VEST_DARK = '#561622';
const BRASS = '#d8a94e', BEAK = '#e58f22', BEAK_DARK = '#b9641a', INK = '#1b2247';

const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------- material: the same woolly nap as the puppets

function fuzz() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#808080';
  g.fillRect(0, 0, 128, 128);
  let seed = 31;
  const rand = () => ((seed = seed * 16807 % 2147483647) / 2147483647);
  g.lineCap = 'round';
  for (let i = 0; i < 900; i++) {
    const x = rand() * 128, y = rand() * 128, a = Math.PI / 2 + (rand() - 0.5) * 1.6, len = 3 + rand() * 7;
    g.strokeStyle = rand() < 0.5 ? `rgba(0,0,0,${0.2 + rand() * 0.35})` : `rgba(255,255,255,${0.2 + rand() * 0.35})`;
    g.lineWidth = 0.8 + rand() * 1.4;
    for (const ox of [-128, 0, 128]) for (const oy of [-128, 0, 128]) {
      g.beginPath(); g.moveTo(x + ox, y + oy); g.lineTo(x + ox + Math.cos(a) * len, y + oy + Math.sin(a) * len); g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function feltMaterial() {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  const map = fuzz();
  m.onBeforeCompile = shader => {
    shader.uniforms.fuzzMap = { value: map };
    shader.vertexShader = 'attribute vec3 rest;\nvarying vec3 vRest;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vRest = rest;');
    shader.fragmentShader = 'uniform sampler2D fuzzMap;\nvarying vec3 vRest;\n' + shader.fragmentShader
      .replace('#include <map_fragment>', `
        vec3 q = vRest * 6.0;
        float nap = 0.5 * (texture2D(fuzzMap, vec2(q.x + 0.7 * q.z, q.y)).r + texture2D(fuzzMap, vec2(q.z - 0.7 * q.x, q.y + 0.45 * q.x)).r);
        diffuseColor.rgb *= 1.0 + (nap - 0.5) * 0.42;`)
      .replace('#include <opaque_fragment>', `
        {
          vec3 eye = normalize(vViewPosition);
          float edge = 1.0 - clamp(dot(eye, normal), 0.0, 1.0);
          outgoingLight -= reflectedLight.indirectDiffuse * 0.3;
          float keyLight = max(dot(normal, vec3(0.61, 0.56, 0.56)), 0.0);
          outgoingLight += diffuseColor.rgb * vec3(1.0, 0.7, 0.4) * keyLight * keyLight * 0.45;
          outgoingLight *= mix(vec3(0.62, 0.55, 0.52), vec3(1.04, 0.99, 0.93), smoothstep(-0.75, 0.4, normal.y));
          float side = clamp(0.55 + 0.6 * normal.y - 0.45 * normal.x, 0.0, 1.0);
          float halo = edge * edge * edge * side * (0.3 + 1.4 * nap);
          outgoingLight += (diffuseColor.rgb * vec3(1.4, 0.98, 0.6) + vec3(0.075, 0.05, 0.03)) * halo;
          outgoingLight += diffuseColor.rgb * 0.1;
        }
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => 'lens-dealer-felt';
  return m;
}

// ---------------------------------------------------------------- geometry pieces (position, normal, color, rest)

function finish(g, color, glossy = false) {
  g = g.index ? g.toNonIndexed() : g;
  const n = g.getAttribute('position').count, col = new Float32Array(n * 3), c = new Color(color);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new BufferAttribute(col, 3));
  g.setAttribute('rest', new BufferAttribute(glossy ? new Float32Array(n * 3) : g.getAttribute('position').array.slice(), 3));
  g.deleteAttribute('uv');
  return g;
}

function merge(list) {
  let n = 0;
  for (const g of list) n += g.getAttribute('position').count;
  const out = new BufferGeometry();
  for (const name of ['position', 'normal', 'color', 'rest']) {
    const a = new Float32Array(n * 3);
    let o = 0;
    for (const g of list) { a.set(g.getAttribute(name).array, o); o += g.getAttribute(name).count * 3; }
    out.setAttribute(name, new BufferAttribute(a, 3));
  }
  list.forEach(g => g.dispose());
  return out;
}

function ball(color, x, y, z, rx, ry = rx, rz = rx, o = {}) {
  const g = new THREE.SphereGeometry(1, o.w || 9, o.h || 6);
  g.scale(rx, ry, rz);
  if (o.rot) g.applyMatrix4(new Matrix4().makeRotationFromEuler(new Euler(...o.rot)));
  return finish(g.translate(x, y, z), color, o.gloss);
}

function cone(color, from, to, radius, o = {}) {
  const a = new V3(...from), d = new V3(...to).sub(a), len = d.length();
  const g = new THREE.ConeGeometry(radius, len, o.seg || 9, 2).translate(0, len / 2, 0);
  g.applyQuaternion(new Quaternion().setFromUnitVectors(new V3(0, 1, 0), d.normalize()));
  return finish(g.translate(a.x, a.y, a.z), color, o.gloss);
}

function tube(color, points, radius, seg = 6, rings = 12, gloss = false) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new V3(...p)));
  return finish(new THREE.TubeGeometry(curve, rings, radius, seg, false), color, gloss);
}

// ---------------------------------------------------------------- the body

// [height over the table, half width, half depth]: a penguin, wide below and narrow at the neck
const PROFILE = [[-0.09, 0.17, 0.118], [0.0, 0.196, 0.136], [0.08, 0.198, 0.138], [0.15, 0.188, 0.126], [0.205, 0.178, 0.114],
  [0.245, 0.152, 0.1], [0.278, 0.108, 0.082], [0.3, 0.076, 0.066], [0.345, 0.064, 0.058]];

function profile(y) {
  let i = 1;
  while (i < PROFILE.length - 1 && PROFILE[i][0] < y) i++;
  const a = PROFILE[i - 1], b = PROFILE[i], k = clamp((y - a[0]) / (b[0] - a[0]));
  return [lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
}

// angle 0 is straight ahead; `off` lifts a layer of clothing off the body
function onBody(angle, y, off = 0) {
  const [rx, rz] = profile(y);
  return new V3((rx + off) * Math.sin(angle), y, (rz + off) * Math.cos(angle));
}

// a sheet over the body between two heights, from angle left(y) to right(y)
function patch(color, y1, y0, left, right, off, nu = 10, nv = 10) {
  const pos = [], index = [];
  for (let j = 0; j <= nv; j++) {
    const y = lerp(y1, y0, j / nv);
    for (let i = 0; i <= nu; i++) pos.push(...onBody(lerp(left(y), right(y), i / nu), y, off).toArray());
  }
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i, b = a + nu + 1;
      index.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return finish(g, color);
}

function bodyGeometry() {
  const out = [];
  const full = () => -Math.PI, round = () => Math.PI;
  out.push(patch(SLATE, 0.345, 0.27, full, round, 0, 20, 4));             // neck and shoulders
  out.push(patch(WHITE, 0.3, -0.09, () => -1.45, () => 1.45, 0.0025, 16, 11));   // shirt front
  out.push(patch(SLATE, 0.3, -0.09, () => 1.4, () => TAU - 1.4, 0, 12, 8));      // back
  // the waistcoat: two fronts that open in a V down to the second button
  const open = y => 0.05 + 0.55 * smooth(0.07, 0.262, y);
  for (const s of [-1, 1]) {
    const inner = y => s * open(y), outer = () => s * 1.95;
    out.push(patch(VEST, 0.252, -0.085, s < 0 ? outer : inner, s < 0 ? inner : outer, 0.0075, 9, 12));
    // a darker welt along the opening, and a pocket
    const edge = [];
    for (let j = 0; j <= 10; j++) { const y = lerp(0.252, 0.07, j / 10); edge.push(onBody(s * (open(y) + 0.015), y, 0.0095).toArray()); }
    edge.push(onBody(s * 0.02, 0.05, 0.0095).toArray(), onBody(s * 0.012, -0.08, 0.0095).toArray());
    out.push(tube(VEST_DARK, edge, 0.0048, 4, 14));
    out.push(tube(VEST_DARK, [onBody(s * 0.42, 0.058, 0.0095).toArray(), onBody(s * 0.66, 0.064, 0.0098).toArray(), onBody(s * 0.9, 0.07, 0.0095).toArray()], 0.0042, 5, 8));
  }
  // brass buttons, and a watch chain from one of them to the pocket
  for (const y of [0.038, -0.004, -0.046]) {
    const p = onBody(0.045, y, 0.012);
    out.push(ball(BRASS, p.x, p.y, p.z, 0.0105, 0.0105, 0.006, { gloss: true, w: 9, h: 6 }),
      ball('#fff0c4', p.x - 0.003, p.y + 0.003, p.z + 0.0055, 0.0027, 0.0025, 0.0015, { gloss: true, w: 5, h: 4 }));
  }
  out.push(tube(BRASS, [onBody(0.06, 0.036, 0.015).toArray(), onBody(0.24, 0.01, 0.017).toArray(), onBody(0.46, 0.03, 0.015).toArray(), onBody(0.55, 0.06, 0.012).toArray()], 0.0026, 5, 14, true));
  // the name badge, without a name
  const badge = onBody(-0.55, 0.16, 0.0105);
  out.push(finish(new THREE.BoxGeometry(0.05, 0.017, 0.006).rotateY(-0.55).translate(badge.x, badge.y, badge.z), BRASS, true));
  // shirt studs
  for (const y of [0.2, 0.16, 0.12]) { const p = onBody(0, y, 0.0055); out.push(ball(INK, p.x, p.y, p.z, 0.0048, 0.0048, 0.003, { gloss: true, w: 6, h: 4 })); }
  // wing collar
  for (const s of [-1, 1]) {
    const a = onBody(s * 0.06, 0.295, 0.009), b = onBody(s * 0.62, 0.3, 0.007), c = onBody(s * 0.27, 0.247, 0.016);
    const tri = new BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute((s > 0 ? [a, c, b] : [a, b, c]).flatMap(v => v.toArray()), 3));
    tri.computeVertexNormals();
    out.push(finish(tri, '#fbf6ea'));
    out.push(tube(SHADE, [a.toArray(), c.toArray(), b.toArray()], 0.0022, 4, 10));
  }
  out.push(tube(WHITE, [-0.75, -0.35, 0, 0.35, 0.75].map(a => onBody(a, 0.296, 0.004).toArray()), 0.0065, 6, 16));
  // the bow tie
  const knot = onBody(0, 0.262, 0.026);
  for (const s of [-1, 1]) {
    out.push(cone(INK, [s * 0.056, knot.y, knot.z - 0.014], [s * 0.004, knot.y, knot.z], 0.028, { seg: 8 }));
    out.push(ball('#3a4478', s * 0.03, knot.y + 0.011, knot.z + 0.004, 0.016, 0.0035, 0.008, { gloss: true, rot: [0, 0, s * 0.36] }));
  }
  out.push(ball(INK, 0, knot.y, knot.z + 0.004, 0.014, 0.017, 0.013));
  return merge(out);
}

// ---------------------------------------------------------------- the head (origin at the neck, +z is the face)

function headGeometry() {
  const out = [];
  out.push(ball(SLATE, 0, 0.095, -0.004, 0.11, 0.108, 0.1, { w: 18, h: 13 }));
  out.push(ball(SLATE, 0, 0.03, -0.006, 0.08, 0.07, 0.072, { w: 11, h: 8 }));
  // the white face: two round patches about the eyes, and the chin and throat
  for (const s of [-1, 1]) out.push(ball(WHITE, s * 0.038, 0.104, 0.058, 0.056, 0.06, 0.05, { w: 13, h: 10 }));
  out.push(ball(WHITE, 0, 0.06, 0.05, 0.078, 0.052, 0.056, { w: 13, h: 9 }));
  out.push(ball(WHITE, 0, 0.018, 0.034, 0.058, 0.045, 0.046));
  for (const s of [-1, 1]) {
    // rosy cheeks are left out: a dealer keeps a straight face. Eyes, then slim brows
    out.push(ball('#fbf7ee', s * 0.04, 0.116, 0.096, 0.025, 0.027, 0.02, { gloss: true }),
      ball('#3b2413', s * 0.038, 0.114, 0.113, 0.0145, 0.016, 0.006, { gloss: true }),
      ball('#120b08', s * 0.038, 0.114, 0.1175, 0.0085, 0.0095, 0.003, { gloss: true }),
      ball('#ffffff', s * 0.038 + 0.006, 0.121, 0.1205, 0.0036, 0.0036, 0.0016, { gloss: true, w: 6, h: 4 }));
    out.push(ball(DEEP, s * 0.043, 0.154, 0.098, 0.031, 0.0085, 0.012, { rot: [0.2, s * 0.25, -s * 0.16] }));
    // lid rims
    out.push(tube(SLATE, [[s * 0.012, 0.128, 0.11], [s * 0.04, 0.14, 0.117], [s * 0.067, 0.126, 0.104]], 0.0042, 5, 8));
  }
  // the top of the beak, with a nostril ridge
  out.push(cone(BEAK, [0, 0.084, 0.092], [0, 0.066, 0.196], 0.036, { seg: 12 }));
  out.push(ball(BEAK, 0, 0.084, 0.108, 0.034, 0.018, 0.032));
  out.push(tube('#f6b04a', [[0, 0.102, 0.11], [0, 0.09, 0.152], [0, 0.072, 0.186]], 0.0046, 5, 10, true));
  for (const s of [-1, 1]) out.push(ball(BEAK_DARK, s * 0.012, 0.096, 0.126, 0.003, 0.002, 0.006, { gloss: true, w: 5, h: 4 }));
  // a neat slicked tuft
  for (let i = 0; i < 4; i++) {
    out.push(tube(i % 2 ? DEEP : SLATE, [[-0.012 + i * 0.008, 0.196, 0.02 - i * 0.006], [-0.004 + i * 0.009, 0.222 + i % 2 * 0.006, 0.03], [0.02 + i * 0.009, 0.214, 0.05 - i * 0.004]], 0.0055 - i * 0.0006, 5, 8));
  }
  // a brass monocle on its cord
  out.push(finish(new THREE.TorusGeometry(0.031, 0.0036, 6, 22).translate(0.04, 0.115, 0.121), BRASS, true));
  out.push(tube(BRASS, [[0.069, 0.103, 0.116], [0.092, 0.05, 0.085], [0.075, -0.01, 0.075], [0.05, -0.05, 0.09]], 0.0017, 4, 16, true));
  return merge(out);
}

function lowerBeakGeometry() {
  return merge([cone(BEAK_DARK, [0, -0.004, 0], [0, -0.012, 0.075], 0.025, { seg: 8 }),
    ball(BEAK_DARK, 0, -0.005, 0.014, 0.025, 0.011, 0.024)]);
}

function lidGeometry() {
  const out = [];
  for (const s of [-1, 1]) {
    out.push(ball(SLATE, s * 0.04, 0.116, 0.101, 0.0275, 0.0285, 0.022));
    out.push(tube(DEEP, [[s * 0.016, 0.113, 0.122], [s * 0.04, 0.108, 0.126], [s * 0.064, 0.114, 0.12]], 0.0028, 4, 6));
  }
  return merge(out);
}

// ---------------------------------------------------------------- arms: two sleeves and two flippers in one mesh

const T = [0, 0.06, 0.14, 0.22, 0.23, 0.3, 0.31, 0.45, 0.6, 0.74, 0.86, 0.87, 0.97, 1];
const R = [0.02, 0.052, 0.058, 0.052, 0.057, 0.055, 0.047, 0.042, 0.038, 0.035, 0.033, 0.042, 0.04, 0.02];
const HUE = [WHITE, WHITE, WHITE, WHITE, VEST, VEST, WHITE, WHITE, WHITE, WHITE, SHADE, '#fbf6ea', '#fbf6ea', SHADE];
const SEG = 8;

function flipperGeometry(side) {
  // origin at the wrist, pointing +z: a flat tapering flipper with a little thumb, which is how he holds cards
  const out = [ball(SLATE, 0, -0.002, 0.036, 0.033, 0.0145, 0.046, { w: 10, h: 6 }),
    ball(SLATE, side * 0.006, -0.004, 0.078, 0.023, 0.009, 0.036),
    ball(SLATE, -side * 0.028, -0.001, 0.042, 0.012, 0.0095, 0.028, { rot: [0, -side * 0.55, 0] }),
    ball(SHADE, side * 0.004, -0.0125, 0.05, 0.022, 0.005, 0.044),
    ball(SLATE, 0, 0, 0.004, 0.026, 0.02, 0.024),
    ball(BRASS, side * 0.04, 0.004, -0.02, 0.0075, 0.0075, 0.0055, { gloss: true, w: 7, h: 5 })];
  return merge(out);
}

class Arms {
  constructor(material) {
    const rows = T.length, per = (rows - 1) * SEG * 6;
    const flippers = [flipperGeometry(-1), flipperGeometry(1)];
    this.sleeve = per;
    this.flips = flippers.map(g => ({ n: g.getAttribute('position').count, pos: g.getAttribute('position').array.slice(), nrm: g.getAttribute('normal').array.slice() }));
    const sleeves = [0, 1].map(k => {
      const pos = new Float32Array(per * 3), col = new Float32Array(per * 3), rest = new Float32Array(per * 3);
      let o = 0;
      for (let j = 0; j < rows - 1; j++) {
        for (let i = 0; i < SEG; i++) {
          for (const [dj, di] of [[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]]) {
            const c = new Color(HUE[j + dj]).multiplyScalar(1 - 0.2 * Math.max(0, -Math.cos((i + di) / SEG * TAU)));
            col.set([c.r, c.g, c.b], o);
            rest.set([(k ? 0.2 : -0.2) + Math.cos((i + di) / SEG * TAU) * 0.04, -T[j + dj] * 0.4, Math.sin((i + di) / SEG * TAU) * 0.04], o);
            o += 3;
          }
        }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setAttribute('normal', new BufferAttribute(new Float32Array(per * 3), 3));
      g.setAttribute('color', new BufferAttribute(col, 3));
      g.setAttribute('rest', new BufferAttribute(rest, 3));
      return g;
    });
    this.geometry = merge([...sleeves, ...flippers]);
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.frustumCulled = false;
    this.curve = new THREE.CubicBezierCurve3();
    this.ring = Array.from({ length: rows }, () => ({ p: new V3(), n: new V3(), b: new V3() }));
    this.m = new Matrix4(); this.nm = new Matrix3(); this.v = new V3(); this.t = new V3(); this.side = new V3(); this.fwd = new V3();
  }

  set(k, shoulder, wrist, rot) {
    const side = k ? 1 : -1, c = this.curve, fwd = this.fwd.set(0, 0, 1).applyEuler(rot);
    c.v0.copy(shoulder);
    c.v1.set(shoulder.x + side * 0.09, shoulder.y - 0.07, shoulder.z + 0.02);
    c.v2.copy(wrist).addScaledVector(fwd, -0.11);
    c.v2.x += side * 0.04;
    c.v2.y += 0.035;
    c.v3.copy(wrist).addScaledVector(fwd, 0.006);
    const pos = this.geometry.getAttribute('position').array, nrm = this.geometry.getAttribute('normal').array;
    const n = this.side.set(side, 0, 0);
    T.forEach((u, j) => {
      const ring = this.ring[j];
      c.getPoint(u, ring.p);
      c.getTangent(clamp(u, 0.001, 0.999), this.t);
      n.addScaledVector(this.t, -n.dot(this.t)).normalize();
      ring.n.copy(n);
      ring.b.crossVectors(this.t, n);
    });
    let o = k * this.sleeve * 3;
    for (let j = 0; j < T.length - 1; j++) {
      for (let i = 0; i < SEG; i++) {
        for (const [dj, di] of [[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]]) {
          const ring = this.ring[j + dj], a = (i + di) / SEG * TAU, cs = Math.cos(a), sn = Math.sin(a), r = R[j + dj];
          const x = ring.n.x * cs + ring.b.x * sn, y = ring.n.y * cs + ring.b.y * sn, z = ring.n.z * cs + ring.b.z * sn;
          pos[o] = ring.p.x + x * r; pos[o + 1] = ring.p.y + y * r; pos[o + 2] = ring.p.z + z * r;
          nrm[o] = x; nrm[o + 1] = y; nrm[o + 2] = z;
          o += 3;
        }
      }
    }
    const flip = this.flips[k];
    let start = (this.sleeve * 2 + (k ? this.flips[0].n : 0)) * 3;
    this.m.makeRotationFromEuler(rot).setPosition(wrist);
    this.nm.setFromMatrix4(this.m);
    for (let i = 0; i < flip.n; i++, start += 3) {
      this.v.fromArray(flip.pos, i * 3).applyMatrix4(this.m).toArray(pos, start);
      this.v.fromArray(flip.nrm, i * 3).applyMatrix3(this.nm).toArray(nrm, start);
    }
    this.geometry.getAttribute('position').needsUpdate = true;
    this.geometry.getAttribute('normal').needsUpdate = true;
  }
}

// ---------------------------------------------------------------- the deck in his flipper

const DECK_W = 0.094, DECK_L = 0.133;

function deckTexture(back) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 192;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  const draw = image => {
    const g = c.getContext('2d');
    // the top card's back
    g.fillStyle = '#efe6cf'; g.fillRect(0, 0, 128, 180);
    g.fillStyle = '#6d1621'; g.fillRect(8, 8, 112, 164);
    g.strokeStyle = '#c99a48'; g.lineWidth = 3; g.strokeRect(14, 14, 100, 152);
    if (image) g.drawImage(image, 0, 0, 128, 180);
    // the edges of the stack: fine lines of card
    g.fillStyle = '#eae0c6'; g.fillRect(128, 0, 128, 64);
    g.fillStyle = 'rgba(70,48,20,0.5)';
    for (let y = 4; y < 64; y += 6) g.fillRect(128, y, 128, 1.5);
    // the cut card under the stub
    g.fillStyle = '#c03a2a'; g.fillRect(128, 64, 128, 64);
    g.fillStyle = 'rgba(255,220,190,0.25)'; g.fillRect(128, 64, 128, 8);
    t.needsUpdate = true;
  };
  draw(null);
  if (back) new THREE.ImageLoader().load(back, draw, undefined, () => { /* the drawn back stays */ });
  return t;
}

// a block of cards: back on top, lines on the sides, the red cut card along the bottom
function deckGeometry(h) {
  const g = new THREE.BoxGeometry(DECK_W, h, DECK_L), uv = g.getAttribute('uv'), pos = g.getAttribute('position'), nrm = g.getAttribute('normal');
  const U = x => x / 256, V = y => 1 - y / 192;
  for (let i = 0; i < pos.count; i++) {
    const ny = nrm.getY(i);
    if (ny > 0.5) uv.setXY(i, U(uv.getX(i) * 128), V(180 - uv.getY(i) * 180));
    else if (ny < -0.5) uv.setXY(i, U(150 + uv.getX(i) * 80), V(100 + uv.getY(i) * 20));
    else {
      const up = pos.getY(i) / h + 0.5;
      uv.setXY(i, U(128 + uv.getX(i) * 128), V(up > 0.5 ? 2 : 62));
    }
  }
  return g;
}

function buildDeck(back) {
  const material = new THREE.MeshBasicMaterial({ map: deckTexture(back), color: 0xf2ede2 });
  const group = new THREE.Group();
  const stub = new THREE.Mesh(deckGeometry(0.022), material);
  const cut = deckGeometry(0.0032);
  const uv = cut.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.55 + uv.getX(i) * 0.001, 1 - 96 / 192);
  const cutMesh = new THREE.Mesh(cut, material);
  cutMesh.position.set(0.002, -0.0128, 0.0015);
  const whole = new THREE.Group();
  whole.add(stub, cutMesh);
  const halves = [-1, 1].map(() => {
    const h = new THREE.Mesh(deckGeometry(0.012), material);
    h.visible = false;
    group.add(h);
    return h;
  });
  group.add(whole);
  return { group, whole, halves };
}

// ---------------------------------------------------------------- the chair behind him

function chairGeometry() {
  const s = new THREE.Shape();
  const w = 0.4, h = 0.4, r = 0.09;
  s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(w / 2, h - r);
  s.quadraticCurveTo(w / 2, h, w / 2 - r, h); s.quadraticCurveTo(0, h + 0.06, -w / 2 + r, h);
  s.quadraticCurveTo(-w / 2, h, -w / 2, h - r); s.closePath();
  const out = [finish(new THREE.ExtrudeGeometry(s, { depth: 0.026, bevelThickness: 0.018, bevelSize: 0.015, bevelSegments: 2, curveSegments: 6 })
    .translate(0, -0.14, -0.3), '#5c1d22')];
  for (const x of [-0.228, 0.228]) {
    out.push(finish(new THREE.CylinderGeometry(0.019, 0.023, 0.5, 8).translate(x, 0.07, -0.285), '#4a2c1a'));
    out.push(ball(BRASS, x, 0.34, -0.285, 0.028, 0.028, 0.028, { gloss: true }));
  }
  // a thick seat cushion on a walnut frame, and four legs to the floor
  out.push(finish(new THREE.BoxGeometry(0.46, 0.07, 0.34).translate(0, -0.23, -0.14), '#5c1d22'));
  out.push(finish(new THREE.BoxGeometry(0.47, 0.035, 0.35).translate(0, -0.282, -0.14), '#4a2c1a'));
  for (const x of [-0.2, 0.2]) {
    for (const z of [-0.28, 0]) out.push(finish(new THREE.CylinderGeometry(0.024, 0.017, 0.45, 6).translate(x, -0.525, z), '#4a2c1a'));
  }
  return merge(out);
}

// ---------------------------------------------------------------- the dealer

// wrist poses: [x, y, z, pitch, yaw, roll] in his own frame (+z towards the middle of the table)
const REST_R = [-0.125, 0.062, 0.085, 0.05, 0.34, 0.1];
const REST_L = [0.01, 0.118, 0.085, -0.12, -0.3, -0.12];
const DECK_AT = new V3(0.006, 0.014, 0.075);              // the deck, from the left wrist
const SHOULDERS = [new V3(-0.165, 0.212, TZ + 0.004), new V3(0.165, 0.212, TZ + 0.004)];
const REACH = 0.6;

/** -> the dealer; add `group` to the world and call update(dt) every frame. */
export function createDealer({ seat = DEALER, back = new URL('../assets/textures/cardback.jpg', import.meta.url).href } = {}) {
  const group = new THREE.Group();
  group.name = 'dealer';
  group.position.set(seat.x, TOP, seat.z);
  group.rotation.y = seat.face;
  group.updateMatrixWorld(true);

  const material = feltMaterial();
  const chair = new THREE.Mesh(chairGeometry(), material);
  chair.position.set(0, 0, TZ + 0.08);
  group.add(chair);
  const body = new THREE.Group(), head = new THREE.Group();
  body.position.set(0, 0, TZ);
  head.position.set(0, NECK, 0.012);
  head.rotation.order = 'YXZ';
  const torso = new THREE.Mesh(bodyGeometry(), material);
  const face = new THREE.Mesh(headGeometry(), material);
  const lower = new THREE.Mesh(lowerBeakGeometry(), material);
  lower.position.set(0, 0.068, 0.108);
  const lids = new THREE.Mesh(lidGeometry(), material);
  lids.visible = false;
  head.add(face, lower, lids);
  body.add(torso, head);
  group.add(body);
  const arms = new Arms(material);
  group.add(arms.mesh);
  const deck = buildDeck(back);
  group.add(deck.group);

  // ---- where things are

  const toLocal = p => group.worldToLocal(new V3(p.x, p.y ?? TOP, p.z));
  // a spot his flipper can get to on the way to a world spot: never farther than his arm from the shoulder
  function reach(spot, k = 0, height = 0.05) {
    const p = toLocal(spot);
    p.y = height;
    const from = SHOULDERS[k], d = p.clone().sub(from), l = d.length();
    if (l > REACH) p.copy(from).addScaledVector(d, REACH / l).setY(Math.max(height, 0.05));
    return p;
  }
  const wristAt = (p, k, roll = 0, pitch = 0.12) => {
    // point the flipper from the shoulder towards the spot, wrist just short of it
    const d = p.clone().sub(SHOULDERS[k]), yaw = Math.atan2(d.x, d.z);
    return [p.x - Math.sin(yaw) * 0.065, p.y, p.z - Math.cos(yaw) * 0.065, pitch, yaw, roll];
  };

  // ---- gestures: each owns some of his parts for a while

  let clock = 0, gestures = [], unposed = 0, dirty = true;
  const current = { R: [...REST_R], L: [...REST_L], lean: 0, twist: 0, hx: 0.12, hy: 0, beak: 0, tilt: 0, split: 0, spread: 0 };
  // run(k, pose) with k 0..1 over dur seconds, starting `delay` seconds from now
  const add = (delay, dur, run) => { gestures.push({ t0: clock + delay, dur, run }); };
  // blend a hand towards a pose with weight w
  const hand = (pose, key, target, w) => { const h = pose[key]; for (let i = 0; i < 6; i++) h[i] = lerp(h[i], target[i], w); };
  const bell = (k, up = 0.3, down = 0.7) => smooth(0, up, k) * (1 - smooth(down, 1, k));

  function deckWorld(out = new V3()) {
    out.set(...current.L.slice(0, 3)).add(DECK_AT);
    out.y += 0.014;
    return group.localToWorld(out);
  }
  // where the deck will be while he deals: the left flipper's home
  const dealFrom = () => group.localToWorld(new V3(REST_L[0], REST_L[1] + 0.02, REST_L[2] + DECK_AT.z));
  const deckPose = () => {
    const p = new V3(REST_L[0], REST_L[1], REST_L[2]).add(DECK_AT);
    return wristAt(p.setY(p.y + 0.03), 0, -0.35, 0.3);
  };

  function pitch(to, delay = 0) {
    const local = toLocal(to), dir = local.clone().sub(new V3(...REST_L.slice(0, 3))).setY(0).normalize();
    const yaw = Math.atan2(dir.x, dir.z), from = new V3(REST_L[0], REST_L[1] + 0.028, REST_L[2] + DECK_AT.z);
    const grab = [from.x - 0.062, from.y + 0.012, from.z - 0.035, 0.28, 0.75, -0.2];
    const flick = [from.x + dir.x * 0.085 - 0.04, from.y - 0.006, from.z + dir.z * 0.085, -0.14, yaw, -0.55];
    add(delay, 0.26, (k, p) => {
      hand(p, 'R', k < 0.4 ? grab : flick, bell(k, 0.22, 0.8));
      p.tilt += 0.3 * bell(k, 0.2, 0.7);
      p.hy += clamp(yaw * 0.35, -0.5, 0.5) * bell(k, 0.2, 0.8);
      p.hx += 0.12 * bell(k, 0.2, 0.8);
      p.lean += 0.012 * bell(k);
    });
    return { at: delay + 0.12, from: group.localToWorld(from.clone()) };
  }

  function burn(delay = 0) {
    const spot = { x: BURN_SPOT[0], z: BURN_SPOT[1] };
    const there = wristAt(reach(spot, 0, 0.042), 0, 0.15);
    add(delay, 0.62, (k, p) => {
      hand(p, 'R', k < 0.3 ? deckPose() : there, bell(k, 0.18, 0.78));
      p.lean += 0.03 * bell(k);
      p.hx += 0.22 * bell(k, 0.25, 0.75);
    });
    return { at: delay + 0.18, from: dealFrom(), to: { x: spot.x, y: TOP + 0.004, z: spot.z } };
  }

  function turn(spots, delay = 0) {
    const each = 0.3;
    spots.forEach((spot, i) => {
      const there = wristAt(reach(spot, 0, 0.075), 0, 0);
      add(delay + i * each, 0.46, (k, p) => {
        const w = bell(k, 0.25, 0.7);
        const h = k < 0.25 ? deckPose() : [...there];
        if (k >= 0.25) h[5] = lerp(-1.4, 0.9, smooth(0.35, 0.65, k));        // the flip of the wrist
        hand(p, 'R', h, w);
        p.lean += 0.075 * w;
        p.twist += clamp(there[4] * 0.16, -0.2, 0.2) * w;
        p.hx += 0.24 * w;
        p.hy += clamp(there[4] * 0.3, -0.45, 0.45) * w;
      });
    });
    return { at: spots.map((s, i) => delay + i * each + 0.08), from: dealFrom(), done: delay + spots.length * each + 0.2 };
  }

  function gather(spots, pot, delay = 0) {
    const each = 0.34;
    spots.forEach((spot, i) => {
      const there = wristAt(reach(spot, 0, 0.05), 0, 0.1);
      const back = wristAt(reach(pot, 0, 0.05), 0, 0.1);
      add(delay + i * each, 0.48, (k, p) => {
        const w = bell(k, 0.3, 0.75), pull = smooth(0.45, 0.8, k);
        hand(p, 'R', there.map((v, j) => lerp(v, back[j], pull)), w);
        p.lean += 0.11 * w;
        p.hx += 0.2 * w;
        p.hy += clamp(there[4] * 0.35, -0.5, 0.5) * w;
        p.twist += clamp(there[4] * 0.18, -0.22, 0.22) * w;
      });
    });
    return { at: spots.map((s, i) => delay + i * each + 0.18), done: delay + spots.length * each + 0.2 };
  }

  function push(pot, to, delay = 0) {
    const start = reach(pot, 0, 0.05), end = reach(to, 0, 0.05);
    const a = wristAt(start, 0, 0.5), b = wristAt(end, 0, 0.3);
    const dx = end.x - start.x, dz = end.z - start.z, d = Math.hypot(dx, dz) || 1;
    const beside = (h, s) => { const o = [...h]; o[0] += -dz / d * s * 0.075; o[2] += dx / d * s * 0.075; o[5] = -s * 0.6; return o; };
    add(delay, 1.1, (k, p) => {
      const w = bell(k, 0.24, 0.8), go = smooth(0.3, 0.72, k);
      const mid = a.map((v, j) => lerp(v, b[j], go));
      hand(p, 'R', beside(mid, -1), w);
      // the deck stays put: a casino dealer pushes with his free flipper, the other guards the stub
      p.lean += (0.09 + 0.05 * go) * w;
      p.hx += 0.2 * w;
      p.hy += clamp(mid[4] * 0.35, -0.5, 0.5) * w;
    });
    return { at: delay + 0.34, done: delay + 0.85 };
  }

  function muck(spots, delay = 0) {
    const each = 0.3, to = { x: MUCK_SPOT[0], y: TOP + 0.004, z: MUCK_SPOT[1] };
    const home = wristAt(reach(to, 0, 0.05), 0, 0.1);
    spots.forEach((spot, i) => {
      const there = wristAt(reach(spot, 0, 0.045), 0, 0.1);
      add(delay + i * each, 0.46, (k, p) => {
        const w = bell(k, 0.3, 0.76), pull = smooth(0.45, 0.82, k);
        hand(p, 'R', there.map((v, j) => lerp(v, home[j], pull)), w);
        p.lean += 0.07 * w;
        p.hx += 0.2 * w;
        p.hy += clamp(there[4] * 0.35, -0.5, 0.5) * w;
      });
    });
    return { at: spots.map((s, i) => delay + i * each + 0.2), to, done: delay + spots.length * each + 0.2 };
  }

  function shuffle(delay = 0) {
    add(delay, 1.9, (k, p) => {
      const w = bell(k, 0.14, 0.88), split = smooth(0.08, 0.2, k) * (1 - smooth(0.78, 0.9, k));
      // two halves side by side, thumbs lift the corners, they riffle together and are squared, twice over
      const round = clamp((k - 0.14) / 0.64), phase = (round * 2) % 1;
      const apart = 1 - smooth(0.35, 0.8, phase), flutter = Math.sin(phase * TAU * 6) * (phase > 0.35 && phase < 0.8 ? 1 : 0);
      const x = 0.062 + 0.036 * apart;
      hand(p, 'R', [-x, 0.085 + flutter * 0.004, 0.11, 0.12, 0.62, 0.25 + 0.2 * apart], w);
      hand(p, 'L', [x, 0.085 - flutter * 0.004, 0.11, 0.12, -0.62, -0.25 - 0.2 * apart], w);
      p.split = Math.max(p.split, split);
      p.spread = split * apart;
      p.hx += 0.3 * w;
      p.lean += 0.025 * w;
    });
    return { done: delay + 1.9 };
  }

  function say(seconds = 0.8, delay = 0) {
    add(delay, seconds, (k, p, t) => { p.beak = Math.max(p.beak, Math.abs(Math.sin(t * 19)) * (0.5 + 0.5 * Math.sin(t * 7)) * bell(k, 0.1, 0.85)); });
  }

  function look(spot, delay = 0, seconds = 1.1) {
    const p0 = toLocal(spot), yaw = clamp(Math.atan2(p0.x, p0.z - TZ), -0.8, 0.8);
    add(delay, seconds, (k, p) => { p.hy += yaw * bell(k, 0.2, 0.75); });
  }

  // ---- posing

  const shoulder = new V3(), wrist = new V3(), rot = new Euler(0, 0, 0, 'YXZ');
  let nextBlink = 2, blinkEnd = 0, nextIdle = 5;

  function pose(dt) {
    const t = clock;
    const want = {
      R: [...REST_R], L: [...REST_L], lean: 0, twist: 0, beak: 0, tilt: 0, split: 0, spread: 0,
      hx: 0.14 + Math.sin(t * 1.7) * 0.012, hy: -0.2 + Math.sin(t * 0.43) * 0.14
    };
    for (const g of gestures) if (t >= g.t0 && t < g.t0 + g.dur) g.run((t - g.t0) / g.dur, want, t);
    gestures = gestures.filter(g => t < g.t0 + g.dur);
    // ease towards it, a step at a time
    const ease = 1 - Math.pow(0.34, dt / STEP);
    for (const key in current) {
      if (Array.isArray(current[key])) current[key] = current[key].map((v, i) => lerp(v, want[key][i], ease));
      else current[key] = lerp(current[key], want[key], key === 'beak' || key === 'split' || key === 'spread' ? 1 : ease);
    }
    const c = current;
    body.position.set(0, Math.sin(t * 1.9) * 0.0025, TZ + c.lean);
    body.rotation.set(c.lean * 0.9, c.twist, 0);
    head.rotation.set(c.hx - c.lean * 0.5, c.hy - c.twist * 0.4, Math.sin(t * 0.6) * 0.035);
    lower.rotation.x = 0.06 + c.beak * 0.42;
    lids.visible = t < blinkEnd;
    body.updateMatrix();
    for (let k = 0; k < 2; k++) {
      const h = k ? c.L : c.R;
      shoulder.copy(SHOULDERS[k]).setZ(SHOULDERS[k].z - TZ).applyMatrix4(body.matrix);
      wrist.set(h[0], h[1], h[2]);
      rot.set(h[3], h[4], h[5]);
      arms.set(k, shoulder, wrist, rot);
    }
    // the deck rides on the left flipper; while shuffling it is two halves, one in each
    deck.whole.visible = c.split < 0.5;
    deck.whole.position.set(c.L[0], c.L[1], c.L[2]).add(DECK_AT);
    deck.whole.rotation.set(-0.14 - c.tilt * 0.3, -0.3, -0.14 - c.tilt);
    deck.halves.forEach((half, i) => {
      half.visible = c.split >= 0.5;
      if (!half.visible) return;
      const s = i ? 1 : -1;
      half.position.set(s * (0.047 + 0.046 * c.spread), 0.095 + (i ? 0.004 : 0), 0.175);
      half.rotation.set(0, -s * 0.1, -s * 0.32 * (1 - c.spread * 0.4));
    });
  }

  function update(dt) {
    dt = clamp(dt || 0, 0, 1);
    clock += dt;
    unposed += dt;
    if (clock >= nextBlink) { blinkEnd = clock + 0.13; nextBlink = clock + 2 + Math.random() * 3.5; }
    // a habit between hands: squaring the deck, a glance round the table
    if (clock >= nextIdle) {
      nextIdle = clock + 6 + Math.random() * 7;
      if (!gestures.length) {
        if (Math.random() < 0.55) {
          add(0, 0.9, (k, p) => {
            const w = bell(k, 0.25, 0.75), tap = Math.abs(Math.sin(k * Math.PI * 4));
            hand(p, 'R', [-0.052, 0.12 + tap * 0.012, 0.13, 0.1, 0.85, -0.3], w);
            p.hx += 0.14 * w;
          });
        } else look({ x: (Math.random() - 0.5) * 1.1, z: (Math.random() - 0.3) * 0.7 }, 0, 1.6);
      }
    }
    if (unposed < STEP) return false;
    pose(unposed);
    unposed = 0;
    return true;
  }

  /**
   * The view's events, turned into his movements. `where` answers for spots (world {x, z}):
   *   cards(seat) -> [spot, spot], bet(seat), stack(seat), board(i), pot, button(seat), dealOrder (seats, first first)
   * Returns what to move and when (seconds from now), and `duration`: how long before the next event may start.
   */
  function handle(ev, where, delay = 0) {
    switch (ev.type) {
      case 'hand': {
        const mucked = muck(where.loose ? where.loose() : [], delay);
        const mix = shuffle(mucked.done);
        say(0.5, mix.done - 0.2);
        return { muck: mucked, duration: mix.done - delay };
      }
      case 'deal': {
        const cards = [];
        let at = delay;
        for (let k = 0; k < 2; k++) {
          for (const seat of where.dealOrder || ev.seats) {
            cards.push({ seat, k, ...pitch(where.cards(seat)[k], at) });
            at += where.each || 0.16;
          }
        }
        return { cards, duration: at - delay + 0.4 };
      }
      case 'board': {
        say(0.6, delay);
        const b = burn(delay);
        const spots = ev.cards.map((c, i) => where.board(where.index ? where.index(c, i) : i));
        const t = turn(spots, delay + 0.5);
        return { burn: b, turn: t, duration: t.done - delay };
      }
      case 'collect': {                                       // bets into the pot, between streets and before a win
        const g = gather(ev.seats.map(where.bet), where.pot, delay);
        return { gather: g, duration: g.done - delay };
      }
      case 'bet':
      case 'check':
      case 'fold':
        look(where.cards(ev.seat)[0], delay, 1);
        say(ev.type === 'bet' ? 0.7 : 0.35, delay);
        return { duration: 0 };
      case 'show':
        say(0.6, delay);
        return { duration: 0 };
      case 'win': {
        const pushes = ev.seats.map((seat, i) => ({ seat, ...push(where.pot, where.stack(seat), delay + i * 0.95) }));
        say(1.1, delay);
        return { pushes, duration: ev.seats.length * 0.95 + 0.2 };
      }
      default:
        return { duration: 0 };
    }
  }

  function reset() {
    gestures = [];
    Object.assign(current, { R: [...REST_R], L: [...REST_L], lean: 0, twist: 0, hx: 0.14, hy: -0.2, beak: 0, tilt: 0, split: 0, spread: 0 });
    pose(STEP);
  }

  reset();
  return {
    group, update, reset, pitch, burn, turn, gather, push, muck, shuffle, say, look, handle,
    deck: deckWorld,
    /** Soft shadows under his flippers when they are low, for table.js createContactShadows(). */
    shadows(out = []) {
      for (const h of [current.R, current.L]) {
        if (h[1] > 0.13) continue;
        const p = group.localToWorld(new V3(h[0] + Math.sin(h[4]) * 0.055, 0, h[2] + Math.cos(h[4]) * 0.055));
        const size = 0.13 * (1 - clamp((h[1] - 0.05) * 7, 0, 0.7));
        out.push({ x: p.x, z: p.z, y: TOP + 0.009, sx: size, sz: size });
      }
      return out;
    },
    get busy() { return gestures.length > 0; },
    dispose() {
      group.removeFromParent();
      group.traverse(o => o.geometry?.dispose());
      material.dispose();
    }
  };
}
