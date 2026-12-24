// Your two hands. One model per animal (assets/parts/hands, made by tools/make_hands.py), skinned to 21 joints in
// MediaPipe's order, used in every mode: wristband gestures, voice, and hand tracking. See SPEC.md, "The player's hand".
//
//   const rig = await createPawRig(THREE, { species: 'bear', outfit: 'knit', tint: '#ffffff' });
//   scene.add(rig.group);
//   rig.set(k, wrist, rot, curl, pose);   // k 0 left, 1 right: the same call as avatar.js buildHand
//   rig.hide(k);                          // that paw is not there until the next set()
//   rig.track(k, joints, t);              // 21 world points from a tracker (placeHands below), beats set()
//   rig.setClaws(k, out);                 // 0 tucked .. 1 out (claws.js createClawState().level)
//   rig.update(dt, t);                    // every frame
//
// `buildPawHand(avatar)` is what the game draws at your seat (avatar.js buildHand): the light models in
// assets/parts/hands/game/, sized by how far they are from your eyes, with short sleeves that come in from the
// bottom edge of your view.

import { makeHand, POSES, createOneEuro, flat, depthOf } from './handpose.js';
import { VIEW } from './tableshape.js';

const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, k) => a + (b - a) * k;
const ease = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

export const PAW_SIZE = 1.28;                       // over the size the model was made at
export const GAME_VIEW = { eye: [0, 1.40, 1.25], aim: [0, 0.86, -0.15], fov: 56, lift: -34, table: 0.75 };
// where a sleeve goes when nobody says otherwise: just below the bottom edge of your view
const SHOULDERS = [[-0.3, 1.45, 1.85], [0.3, 1.45, 1.85]];
const SLEEVE = 0.225;                               // the model's sleeve, wrist to far end, metres at size 1
const FAR = 22;                                     // one bone past the file's 22: the far end of the sleeve
const CHAINS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
const PALM = [5, 9, 13, 17];

// the sleeve and the turn-up at the wrist, by outfit (and by the outfits some animals wear under that name)
const SLEEVES = {
  knit: ['#d6c7a2', '#d8c8a2'], plaid: ['#b4252f', '#7a1e24'], velvet: ['#7a2038', '#ece3cc'], corduroy: ['#b07e2e', '#6a4424'],
  duster: ['#9a7248', '#6e4c2e'], peacoat: ['#3a5186', '#2c406e'], baker: ['#c4673a', '#f1ead8'], watchmaker: ['#e6ddc6', '#efe8d4'],
  plum: ['#7a478c', '#ece3cc'], olive: ['#75843a', '#4c5626']
};
const WARDROBE = { 'bear:knit': 'baker', 'frog:velvet': 'watchmaker', 'owl:velvet': 'plum', 'fox:duster': 'olive' };

// how furry each animal is: layers of hairs, their length in metres
const FUR = {
  badger: [3, 0.0034], bear: [3, 0.0032], fox: [3, 0.0040], raccoon: [2, 0.0022],
  moose: [2, 0.0026], owl: [1, 0.0016], frog: [0, 0], walrus: [0, 0], human: [0, 0]
};

// ====================================================================== the joints as frames (pure maths)

const V = {
  sub: (p, a, b) => [p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]],
  unit: v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; },
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
};

// turn v by the smallest rotation that takes direction a to direction b
function carry(v, a, b) {
  const axis = V.cross(a, b), s = Math.hypot(...axis), c = V.dot(a, b);
  if (s < 1e-6) return c > 0 ? v.slice() : [-v[0], v[1], -v[2]];
  const k = [axis[0] / s, axis[1] / s, axis[2] / s], kv = V.cross(k, v), d = V.dot(k, v) * (1 - c);
  return [0, 1, 2].map(i => v[i] * c + kv[i] * s + k[i] * d);
}

/**
 * For each of 22 bones: its axes [x, y, z] and the joint it starts at. joints: 63 numbers; right: a right hand.
 * z runs along the bone, y out of the back of the hand. elbow: where the sleeve goes to.
 */
export function boneFrames(joints, right, elbow) {
  const z = V.unit(V.sub(joints, 9, 0));
  let x = V.sub(joints, 17, 5);
  if (right) x = [-x[0], -x[1], -x[2]];
  const d = V.dot(x, z);
  x = V.unit([x[0] - z[0] * d, x[1] - z[1] * d, x[2] - z[2] * d]);
  const y = V.cross(z, x), palm = [x, y, z];
  const out = new Array(22);
  out[0] = { x, y, z, at: 0 };
  for (const chain of CHAINS) {
    let [cx, cy, cz] = palm;
    for (let i = 0; i < 3; i++) {
      const along = V.unit(V.sub(joints, chain[i + 1], chain[i]));
      cx = carry(cx, cz, along);
      cy = carry(cy, cz, along);
      cz = along;
      out[chain[i]] = { x: cx, y: cy, z: cz, at: chain[i] };
    }
    out[chain[3]] = { x: cx, y: cy, z: cz, at: chain[3] };
  }
  const back = elbow ? V.unit([joints[0] - elbow[0], joints[1] - elbow[1], joints[2] - elbow[2]]) : z;
  out[21] = { x: carry(x, z, back), y: carry(y, z, back), z: back, at: 0 };
  return out;
}

const palmLength = p => (PALM.reduce((sum, j) => sum + Math.hypot(...V.sub(p, j, 0)), 0)) / 4;
const segment = (p, a, b) => Math.hypot(...V.sub(p, b, a));

// ====================================================================== from a camera picture to the table

const basis = view => {
  const f = V.unit([view.aim[0] - view.eye[0], view.aim[1] - view.eye[1], view.aim[2] - view.eye[2]]);
  const r = V.unit(V.cross(f, [0, 1, 0]));
  return { f, r, u: V.cross(r, f) };
};

/**
 * A tracker frame (js/handpose.js format) -> {left, right}: 21 world points each, or null.
 * The hands appear on screen where the camera sees them, at the size of the paws, and never go through the felt.
 * camera: its upright field of view; rest: how far from it your hands usually are, metres.
 */
export function placeHands(frame, { view = GAME_VIEW, camera = 65, rest = 0.42, size = PAW_SIZE * 1.08, reach = 0.86 } = {}) {
  const aspect = frame.aspect || 0.75, focal = 0.5 / Math.tan(camera * Math.PI / 360), tan = Math.tan(view.fov * Math.PI / 360);
  const { f, r, u } = basis(view);
  const out = { left: null, right: null };
  const seen = [];
  for (const hand of frame.hands || []) {
    if ((hand.score ?? 1) < 0.4) continue;
    const img = flat(hand.landmarks), world = hand.world ? flat(hand.world) : null;
    for (let i = 0; i < 63; i += 3) { img[i] *= aspect; img[i + 2] *= aspect; }
    let z = world ? depthOf(img, world, aspect, focal) : 0;
    const span = palmLength(img) || 0.1;
    if (!(z > 0.05 && z < 3)) z = focal * 0.085 / span;
    let shape = world;
    if (!shape) shape = img.map((v, i) => (v - img[i % 3]) * z / focal);
    const distance = reach * clamp(1 + (z / rest - 1) * 0.75, 0.68, 1.45);
    const scale = 0.0605 * size / (palmLength(shape) || 0.085);
    // how big the palm looks on screen against how big it looks to the camera
    const shrink = clamp((palmLength(shape) * scale / distance / (2 * tan)) / span, 0.3, 1.1);
    seen.push({ side: hand.side, img, shape, distance, scale, shrink });
  }
  if (!seen.length) return out;
  // the pair moves over the screen about as your hands move over the picture; between the two, distances
  // shrink with the paws, so that touching hands give touching paws
  const mid = [0, 1].map(k => seen.reduce((sum, h) => sum + h.img[k], 0) / seen.length);
  const near = seen.reduce((sum, h) => sum + h.shrink, 0) / seen.length;
  for (const h of seen) {
    const px = 300 + ((mid[0] - aspect / 2) * 0.92 + (h.img[0] - mid[0]) * near) * 600;
    const py = 300 + ((mid[1] - 0.5) * 0.92 + (h.img[1] - mid[1]) * near) * 600;
    const sx = (px - 300) / 300 * tan, sy = (300 - (py + view.lift)) / 300 * tan;
    const wrist = [0, 1, 2].map(i => view.eye[i] + (f[i] + r[i] * sx + u[i] * sy) * h.distance);
    const pts = new Float32Array(63);
    let low = Infinity;
    for (let j = 0; j < 21; j++) {
      const x = (h.shape[j * 3] - h.shape[0]) * h.scale, y = (h.shape[j * 3 + 1] - h.shape[1]) * h.scale, zz = (h.shape[j * 3 + 2] - h.shape[2]) * h.scale;
      for (let i = 0; i < 3; i++) pts[j * 3 + i] = wrist[i] + r[i] * x - u[i] * y + f[i] * zz;
      low = Math.min(low, pts[j * 3 + 1]);
    }
    const sunk = view.table + 0.013 - low;
    if (sunk > 0) for (let j = 0; j < 21; j++) pts[j * 3 + 1] += sunk;
    out[h.side] = pts;
  }
  return out;
}

// ====================================================================== poses without a tracker

const posed = new Map();
// one finger out: your free paw pointing at something on the table
const MORE = { point: { curl: [0.45, 0.04, 0.88, 0.92, 0.95], spread: 0 } };
function local(name, side, curl) {
  const key = name + side + curl;
  let j = posed.get(key);
  if (!j) {
    const base = POSES[name] || MORE[name] || POSES.rest;
    const shape = curl === undefined ? base : { ...base, curl: base.curl.map((c, i) => clamp(c + (curl - 0.2) * (i ? 1 : 0.5))) };
    posed.set(key, j = makeHand({ ...shape, side }));
  }
  return j;
}

/**
 * The joints (world) of a paw whose wrist is at `wrist`, turned by the Euler angles `rot` (order YXZ).
 * name: a pose of handpose.POSES, or {pose: how much of it, ...} laid over the curled hand. size: how big.
 */
export function poseJoints(k, wrist, rot, curl = 0.2, name, out = new Float32Array(63), size = PAW_SIZE) {
  const side = k ? 'right' : 'left', q = Math.round(clamp(curl) * 25) / 25;
  const over = name && typeof name === 'object' ? Object.entries(name).filter(([, w]) => w > 0.001) : [];
  if (name && typeof name === 'object') name = undefined;
  // no pose named: open and easy up to a third closed, then thumb to finger, as for holding
  const a = name ? local(name, side) : local('rest', side, q), b = name ? a : local('pinch', side);
  const w = name ? 0 : ease(0.3, 0.52, q);
  const laid = over.map(([pose, much]) => [local(pose, side), clamp(much)]);
  const at = i => laid.reduce((v, [j, much]) => lerp(v, j[i], much), lerp(a[i], b[i], w)) * size;
  const cy = Math.cos(rot.y), sy = Math.sin(rot.y), cp = Math.cos(rot.x), sp = Math.sin(rot.x), cr = Math.cos(rot.z), sr = Math.sin(rot.z);
  for (let i = 0; i < 63; i += 3) {
    let x = at(i), y = at(i + 1), z = at(i + 2);
    [x, y] = [x * cr - y * sr, x * sr + y * cr];
    [y, z] = [y * cp - z * sp, y * sp + z * cp];
    [x, z] = [x * cy + z * sy, -x * sy + z * cy];
    out[i] = x + wrist.x; out[i + 1] = y + wrist.y; out[i + 2] = z + wrist.z;
  }
  return out;
}

// ====================================================================== your own paws, seen from your chair

/**
 * view: {eye, aim, fov, lift} as js/tableshape.js VIEW. size(wrist): how big a paw there is drawn, so that it is
 * the size of a paw on the felt far off and no giant close to your eyes. sleeve(k, wrist): where its arm runs to,
 * towards the bottom edge of the picture, never more than `reach` pixels long.
 */
export function seatView(view, { near = 125, far = 58, reach = 430 } = {}) {
  const [ex, ey, ez] = view.eye, pitch = Math.atan2(view.aim[1] - ey, ez - view.aim[2]);
  const K = 300 / Math.tan(view.fov * Math.PI / 360), s = Math.sin(pitch), c = Math.cos(pitch);
  const zoom = Math.tan(view.fov * Math.PI / 360) / Math.tan(26.5 * Math.PI / 180);   // the sizes were chosen in a 53 degree view
  const project = ([x, y, z]) => {
    const ry = y - ey, rz = z - ez, d = ry * s - rz * c;
    return { x: 300 + (x - ex) / d * K, y: 300 - (ry * c + rz * s) / d * K + view.lift, d };
  };
  const unproject = (px, py, d) => {
    const a = (px - 300) / K * d, b = (300 - (py - view.lift)) / K * d;
    return [ex + a, ey + d * s + b * c, ez - d * c + b * s];
  };
  return {
    project, unproject,
    // the point at height y of the world that is seen at this pixel
    atHeight(px, py, y) {
      const a = unproject(px, py, 1), t = (y - ey) / (a[1] - ey);
      return [ex + (a[0] - ex) * t, y, ez + (a[2] - ez) * t];
    },
    // how long a paw this far off is drawn, wrist to finger tip, in pixels
    length: d => lerp(near, far, ease(0.65, 2.3, d * zoom)),
    size(wrist) {
      const { d } = project(wrist);
      return this.length(d) * d / (K * 0.112);                            // 0.112: wrist to finger tip of the model
    },
    sleeve(k, wrist) {
      const w = project(wrist), side = k ? 1 : -1;
      // your arm comes up from your side of the bottom edge, between the two nearest players, wherever the paw goes
      const x = clamp(300 + side * 40 + (w.x - 300) * 0.4, 248, 352), y = Math.max(w.y + 130, 668), depth = w.d * 0.9;
      // the elbow stays over the table, so the arm never runs through the raised rail at your edge
      let end = unproject(x, y, depth);
      if (end[1] < view.aim[1] + 0.15) end = this.atHeight(x, y, view.aim[1] + 0.15);
      // only so far along it, measured on the screen: never longer than `reach`
      const u = clamp(reach / Math.hypot(x - w.x, y - w.y));
      const t = u * w.d / (u * w.d + (1 - u) * project(end).d);
      return wrist.map((v, i) => lerp(v, end[i], t));
    }
  };
}

/** The spots as your playing paw uses them: a left one (k 0) knocks on its own side, clear of chips and cards. */
export const sideSpots = (spots, k) => k ? spots : { ...spots, felt: [-spots.felt[0], spots.felt[1] - 0.04] };

/**
 * Where your paws go on the table, from the spots of your own things (scene.you.spots, or js/tableshape.js):
 * {wrist, tip} as world points. k: 0 left, 1 right. js/hands.js moves the paws between these, and the lesson's
 * see-through paw shows the same places. Offsets are in pixels of 600, outwards and down.
 */
export function pawPlaces(spots, view = VIEW) {
  const seat = seatView(view), top = spots.top;
  const seen = ([x, z], h = 0) => seat.project([x, top + h, z]);
  const paw = (k, from, tip, wrist, tipUp, wristUp) => {
    const s = k ? 1 : -1;
    return {
      tip: seat.atHeight(from.x + s * tip[0], from.y + tip[1], top + tipUp),
      wrist: seat.atHeight(from.x + s * wrist[0], from.y + wrist[1], top + wristUp)
    };
  };
  const cards = seen(spots.cards), stack = seen(spots.stack, 0.05), felt = seen(spots.felt);
  return {
    seat,
    rest: k => paw(k, cards, [30, 40], [48, 87], 0.06, 0.1),               // on the rail, below your cards
    cards: k => paw(k, cards, [25, 20], [43, 66], 0.06, 0.1),              // at their near edge, ready
    over: (k, at) => paw(k, at, [-2, 8], [30, 46], 0.09, 0.13),            // over something that is seen at `at`
    chips: (k = 0) => paw(k, stack, [8, 5], k ? [34, 42] : [4, 50], 0.09, 0.12),   // never out over the near player
    felt: (k = 1) => paw(k, felt, [2, -20], [30, 20], 0.07, 0.11),
    button: (k = 1) => paw(k, cards, [54, 48], [70, 94], 0.06, 0.1),
    flick: k => paw(k, cards, [26, -6], [40, 40], 0.1, 0.12),               // the hand that has just let cards fly
    seen
  };
}

/**
 * Turns for a right paw holding something up to your eyes, card face towards you: [pitch, yaw, roll] (Euler 'YXZ').
 * For the left paw use [pitch, 2 * Math.PI - yaw, -roll].
 */
export const HELD = { hold2: [-0.65, 3.6, -1.25], fan: [-0.7, 3.65, -1.52], pinch: [-0.7, 3.85, 0.36] };

// ====================================================================== the model

const BONE = name => { const m = /^j(\d\d)/.exec(name); return m ? Number(m[1]) : name.startsWith('arm') ? 21 : -1; };

function mirrored(THREE, geometry) {
  const g = geometry.clone();
  for (const key of ['position', 'normal']) {
    const a = g.attributes[key];
    for (let i = 0; i < a.count; i++) a.setX(i, -a.getX(i));
  }
  const index = Array.from(g.index.array);
  for (let i = 0; i < index.length; i += 3) [index[i + 1], index[i + 2]] = [index[i + 2], index[i + 1]];
  g.setIndex(index);
  return g;
}

/** What the model file holds: the parts and where its joints are at rest, both in the same space. */
export function readModel(THREE, gltf) {
  const parts = [];
  let rest = null;
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse(o => {
    if (!o.isSkinnedMesh) return;
    const order = o.skeleton.bones.map(b => BONE(b.name));
    const g = o.geometry.clone().applyMatrix4(o.bindMatrix);
    // the file numbers its joints its own way: renumber to MediaPipe's
    const skin = g.attributes.skinIndex, weight = g.attributes.skinWeight;
    const index = new Uint16Array(skin.count * 4), w = new Float32Array(skin.count * 4);
    for (let i = 0; i < skin.count; i++) {
      for (let c = 0; c < 4; c++) {
        const bone = order[skin.getComponent(i, c)];
        index[i * 4 + c] = bone < 0 ? 0 : bone;
        w[i * 4 + c] = weight.getComponent(i, c);
      }
    }
    g.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(w, 4));
    if (!rest) {
      rest = new Float32Array(66);
      const m = new THREE.Matrix4();
      o.skeleton.boneInverses.forEach((inv, i) => {
        const bone = order[i];
        if (bone < 0) return;
        m.copy(inv).invert();
        rest.set([m.elements[12], m.elements[13], m.elements[14]], bone * 3);
      });
    }
    const material = Array.isArray(o.material) ? o.material[0] : o.material;
    if (material.name.startsWith('sleeve')) farEnd(THREE, g);
    parts.push({ name: material.name, geometry: g, map: material.map || null });
  });
  if (!parts.length) throw new Error('this hand model has no skinned parts');
  return { parts, rest };
}

// Beyond the cuff the cloth passes bit by bit to the far bone, so that an arm of any length keeps its turn-up
// short. `far`: 0 at the wrist .. 1 at the far end, for the fading edge too.
function farEnd(THREE, g) {
  const at = g.attributes.position, index = g.attributes.skinIndex, weight = g.attributes.skinWeight;
  const far = new Float32Array(at.count);
  for (let i = 0; i < at.count; i++) {
    far[i] = clamp((-at.getZ(i) - 0.04) / (SLEEVE - 0.04));
    const slots = [0, 1, 2, 3];
    const arm = slots.find(c => index.getComponent(i, c) === 21 && weight.getComponent(i, c) > 0);
    const free = slots.find(c => weight.getComponent(i, c) === 0);
    if (arm === undefined || free === undefined || !far[i]) continue;
    const all = weight.getComponent(i, arm);
    index.setComponent(i, free, FAR);
    weight.setComponent(i, free, all * far[i]);
    weight.setComponent(i, arm, all * (1 - far[i]));
  }
  g.setAttribute('far', new THREE.BufferAttribute(far, 1));
}

const NOISE = `
  float pawHash(vec3 p) { p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }`;

// soft puppet light: a warm lamp from the upper right, and a rim of light in the hairs against the dark
function felted(m, key, extra = {}) {
  m.onBeforeCompile = shader => {
    extra.uniforms && Object.assign(shader.uniforms, extra.uniforms);
    shader.vertexShader = 'varying vec3 vRest;\n' + (extra.vertexHead || '') +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vRest = position;' + (extra.vertex || ''));
    shader.fragmentShader = 'varying vec3 vRest;\n' + NOISE + '\n' + (extra.fragmentHead || '') + shader.fragmentShader
      .replace('#include <map_fragment>', '#include <map_fragment>\n' + (extra.fragment || ''))
      .replace('#include <opaque_fragment>', `
        {
          vec3 toEye = normalize(vViewPosition);
          float edge = 1.0 - clamp(abs(dot(toEye, normal)), 0.0, 1.0);
          float lamp = max(dot(normal, vec3(0.55, 0.66, 0.52)), 0.0);
          outgoingLight += diffuseColor.rgb * vec3(0.55, 0.40, 0.24) * lamp * lamp;
          outgoingLight += (diffuseColor.rgb * 1.5 + vec3(0.05, 0.028, 0.012)) * edge * edge * edge * vec3(1.0, 0.76, 0.5) * ${extra.rim ?? '0.9'};
          outgoingLight += diffuseColor.rgb * 0.1;
        }
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => 'paw-' + key;
  return m;
}

function materialsFor(THREE, part, { tint, cloth, cuff, fur }) {
  const color = c => new THREE.Color(c);
  if (part.name.startsWith('hard') || part.name.startsWith('hoof')) {
    return [new THREE.MeshPhongMaterial({ vertexColors: true, shininess: 60, specular: color('#5a4a34') })];
  }
  if (part.name.startsWith('feather')) {
    return [felted(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, color: color(tint) }), 'feather')];
  }
  if (part.name.startsWith('sleeve')) {
    // a short arm that ends somewhere over the table melts away; one that reaches the bottom edge never shows that
    const m = new THREE.MeshLambertMaterial({ map: part.map, side: THREE.DoubleSide, transparent: true });
    m.forceSinglePass = true;
    return [felted(m, 'sleeve', {
      rim: '0.35', uniforms: { cloth: { value: color(cloth) }, cuff: { value: color(cuff) } },
      vertexHead: 'attribute float far; varying float vFar;\n',
      vertex: '\n vFar = far;',
      fragmentHead: 'uniform vec3 cloth; uniform vec3 cuff; varying float vFar;\n',
      // the turn-up stands out from the arm, which has a few soft folds
      fragment: `diffuseColor.rgb = vMapUv.y < 0.198 ? diffuseColor.rgb * cuff * 1.15
          : mix(vec3(0.72), diffuseColor.rgb, 0.45) * cloth * (0.8 + 0.14 * sin(vFar * 26.0 + vRest.x * 90.0) * smoothstep(0.08, 0.3, vFar));
        diffuseColor.a *= 1.0 - smoothstep(0.9, 1.0, vFar);`
    })];
  }
  const out = [felted(new THREE.MeshLambertMaterial({ map: part.map, color: color(tint) }), 'skin', { rim: fur ? '0.8' : '0.65' })];
  // hairs: thin shells over the skin, each keeping fewer of the points, leaning back towards the wrist
  const [layers, length] = fur || [0, 0];
  for (let i = 1; i <= layers; i++) {
    const h = i / layers;
    out.push(felted(new THREE.MeshLambertMaterial({ map: part.map, color: color(tint) }), 'fur' + i + layers, {
      uniforms: { hairUp: { value: h }, hairLength: { value: length } },
      vertexHead: 'uniform float hairUp; uniform float hairLength;\n',
      vertex: '\n transformed += (normal * 0.85 + vec3(0.0, -0.25, -0.75)) * hairUp * hairLength;',
      fragmentHead: 'uniform float hairUp;\n',
      fragment: `
        float hair = pawHash(floor(vRest * vec3(1500.0, 1500.0, 520.0)));
        if (hair < 0.30 + 0.56 * hairUp) discard;
        diffuseColor.rgb *= 0.92 + 0.5 * hairUp;`,
      rim: '1.1'
    }));
  }
  return out;
}

function shadowTexture(THREE) {
  const size = 32, data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 15.5, y - 15.5) / 15.5;
      data.set([0, 0, 0, Math.round(255 * 0.55 * clamp(1 - d) ** 1.4)], (y * size + x) * 4);
    }
  }
  const t = new THREE.DataTexture(data, size, size);
  t.needsUpdate = true;
  t.magFilter = THREE.LinearFilter;
  return t;
}

// ====================================================================== the rig

export async function createPawRig(THREE, { species = 'bear', outfit = 'knit', tint = '#ffffff', shadows = true,
  fur = true, url = new URL('../assets/parts/hands/' + species + '.glb', import.meta.url).href, load, view } = {}) {
  if (!load) {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    load = u => new GLTFLoader().loadAsync(u);
  }
  const model = readModel(THREE, await load(url));
  const [cloth, cuff] = SLEEVES[WARDROBE[species + ':' + outfit] || outfit] || SLEEVES.knit;
  const group = new THREE.Group();
  group.name = 'your-paws';
  const owned = [];
  const shadowMap = shadows ? shadowTexture(THREE) : null;
  const seat = view ? seatView(view) : null;        // your paws at your own seat: sized and armed from there

  const hands = [0, 1].map(k => {
    const right = k === 1;
    const rest = model.rest.slice();
    if (!right) for (let i = 0; i < 66; i += 3) rest[i] = -rest[i];
    const restElbow = [rest[63], rest[64], rest[65]];
    const frames = boneFrames(rest, right, restElbow);
    const bones = [], inverses = [];
    [...frames, frames[21]].forEach(fr => {
      const bone = new THREE.Bone();
      bone.matrixAutoUpdate = false;
      bone.matrixWorldAutoUpdate = false;
      bones.push(bone);
      const o = fr.at * 3;
      inverses.push(new THREE.Matrix4().set(
        fr.x[0], fr.y[0], fr.z[0], rest[o], fr.x[1], fr.y[1], fr.z[1], rest[o + 1],
        fr.x[2], fr.y[2], fr.z[2], rest[o + 2], 0, 0, 0, 1).invert());
    });
    const skeleton = new THREE.Skeleton(bones, inverses);
    const holder = new THREE.Group();
    holder.visible = false;
    group.add(holder);
    const clawBones = new Map();            // tip joint -> where the claw's point is at rest
    for (const part of model.parts) {
      const geometry = right ? part.geometry : mirrored(THREE, part.geometry);
      if (!right) owned.push(geometry);
      for (const material of materialsFor(THREE, part, { tint, cloth, cuff, fur: fur ? FUR[species] : null })) {
        const mesh = new THREE.SkinnedMesh(geometry, material);
        mesh.bind(skeleton, new THREE.Matrix4());
        mesh.name = part.name;               // hand, hard (claws), hoof, feather, sleeve
        mesh.frustumCulled = false;
        holder.add(mesh);
        owned.push(material);
      }
      if (part.name.startsWith('hard')) {
        const at = geometry.attributes.position, joint = geometry.attributes.skinIndex;
        for (let i = 0; i < at.count; i++) {
          const j = joint.getX(i), far = Math.hypot(at.getX(i) - rest[j * 3], at.getY(i) - rest[j * 3 + 1], at.getZ(i) - rest[j * 3 + 2]);
          if (far > (clawBones.get(j)?.far ?? 0)) {
            clawBones.set(j, { far, point: new THREE.Vector3(at.getX(i), at.getY(i), at.getZ(i)).applyMatrix4(inverses[j]) });
          }
        }
      }
    }
    let shadow = null;
    if (shadowMap) {
      const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
      const m = new THREE.MeshBasicMaterial({ map: shadowMap, transparent: true, depthWrite: false });
      shadow = new THREE.Mesh(g, m);
      shadow.visible = false;
      group.add(shadow);
      owned.push(g, m);
    }
    return {
      k, right, rest, restFrames: frames, bones, holder, shadow, clawBones,
      shown: new Float32Array(63), target: new Float32Array(63), before: new Float32Array(63), rate: new Float32Array(63),
      elbow: null, wristband: null, tracked: null, filter: createOneEuro(63, { minCutoff: 1.7, beta: 28 }), claws: 0.55, ready: false,
      restPalm: palmLength(rest)
    };
  });

  const m = new THREE.Matrix4();

  // bend the model so that its joints are exactly at `joints`
  function skinTo(hand, joints) {
    // hands near the middle keep their elbows apart, or the two sleeves cover each other and the cards
    // the arm runs from the wrist to where it is told, else towards your shoulder, below the picture
    const elbow = hand.elbow || SHOULDERS[hand.k];
    const frames = boneFrames(joints, hand.right, elbow), rest = hand.rest;
    const k = palmLength(joints) / hand.restPalm;
    const length = Math.hypot(elbow[0] - joints[0], elbow[1] - joints[1], elbow[2] - joints[2]);
    const slim = hand.elbow ? 0.9 : 1;              // at your seat: a neat sleeve, not a sack
    for (let b = 0; b <= FAR; b++) {
      const fr = frames[Math.min(b, 21)], o = fr.at * 3;
      // the far end: where the arm runs out, and thicker, as a forearm is
      const out = b === FAR ? Math.max(0, length - SLEEVE * k) : 0, thick = b === FAR ? 1.08 : 1;
      let sx = k * thick * slim, sy = k * thick * slim, sz = k;
      const chain = CHAINS.find(c => c.includes(b));
      if (chain) {
        const i = chain.indexOf(b);
        if (i < 3) sz = clamp(segment(joints, b, chain[i + 1]) / segment(rest, b, chain[i + 1]), 0.55, 1.7);
        else sx = sy = sz = k * (0.34 + 0.66 * hand.claws);
      }
      hand.bones[b].matrixWorld.set(
        fr.x[0] * sx, fr.y[0] * sy, fr.z[0] * sz, joints[o] - fr.z[0] * out,
        fr.x[1] * sx, fr.y[1] * sy, fr.z[1] * sz, joints[o + 1] - fr.z[1] * out,
        fr.x[2] * sx, fr.y[2] * sy, fr.z[2] * sz, joints[o + 2] - fr.z[2] * out,
        0, 0, 0, 1);
    }
    if (hand.shadow) {
      const x = (joints[0] + joints[27] * 2) / 3, y = (joints[1] + joints[28] * 2) / 3, z = (joints[2] + joints[29] * 2) / 3;
      const up = clamp((y - GAME_VIEW.table) / 0.2);
      hand.shadow.visible = up < 0.98 && z < 0.72;
      hand.shadow.position.set(x, GAME_VIEW.table + 0.0012 + hand.k * 0.0002, z);
      const size = 0.17 * (1 + up);
      hand.shadow.scale.set(size, 1, size);
      hand.shadow.material.opacity = 1 - up;
    }
  }

  return {
    group,
    species,
    /** The wristband's way: wrist and turn in the world, how closed, or a pose from handpose.POSES (poseJoints). */
    set(k, wrist, rot, curl = 0.2, name) {
      const h = hands[k], at = [wrist.x, wrist.y, wrist.z];
      h.wristband = poseJoints(k, wrist, rot, curl, name, h.wristband || new Float32Array(63), seat ? seat.size(at) : PAW_SIZE);
      h.elbow = seat ? seat.sleeve(k, at) : null;
      if (!h.tracked && !h.ready) { h.shown.set(h.wristband); h.ready = true; }
    },
    /** That paw is not there until the next set(). */
    hide(k) {
      const h = hands[k];
      h.wristband = h.tracked = null;
      h.holder.visible = false;
      if (h.shadow) h.shadow.visible = false;
    },
    /** Put a paw exactly there: 21 world points (a lab or a cut scene). */
    place(k, joints) {
      const h = hands[k];
      h.wristband = Float32Array.from(joints);
      h.tracked = h.elbow = null;
      h.shown.set(joints);
      h.ready = true;
    },
    /** 21 world points from the tracker, seen at time t (ms). */
    track(k, joints, t) {
      const h = hands[k];
      const smooth = h.filter.filter(joints, t);
      const dt = h.tracked ? (t - h.tracked.t) / 1000 : 0;
      for (let i = 0; i < 63; i++) {
        h.rate[i] = dt > 0 && dt < 0.3 ? (smooth[i] - h.target[i]) / dt : 0;
        h.target[i] = smooth[i];
      }
      if (!h.ready) { h.shown.set(smooth); h.ready = true; }
      h.tracked = { t, since: h.tracked?.since ?? t };
    },
    /** dt in seconds, t on the clock that track() uses (ms). */
    update(dt, t = performance.now()) {
      for (const h of hands) {
        if (!h.ready) continue;
        let gone = 0;
        if (h.tracked) {
          gone = t - h.tracked.t;
          if (gone > 300 && (!h.wristband || gone > 1400)) { if (h.wristband) h.tracked = null; }
        }
        // the wristband's paws are already moved smoothly by whoever calls set()
        const follow = !h.tracked ? 1 : 1 - Math.exp(-dt / (gone > 300 ? 0.14 : 0.024));
        const back = h.tracked && gone > 300 && h.wristband;
        // between two pictures from the camera the hand carries on as it was going
        const ahead = h.tracked && gone < 120 ? Math.min(gone, 66) / 1000 * 0.65 : 0;
        for (let i = 0; i < 63; i++) {
          const want = !h.tracked || back ? (h.wristband ? h.wristband[i] : h.target[i]) : h.target[i] + h.rate[i] * ahead;
          h.shown[i] += (want - h.shown[i]) * follow;
        }
        // eased back to where the wristband has it: that is where it stays
        if (back && Math.abs(h.shown[1] - h.wristband[1]) < 0.004 && Math.abs(h.shown[0] - h.wristband[0]) < 0.004) h.tracked = null;
        h.holder.visible = !!(h.tracked || h.wristband);
        if (h.holder.visible) skinTo(h, h.shown);
        else if (h.shadow) h.shadow.visible = false;
      }
    },
    /** 0 tucked in .. 1 right out. */
    setClaws(k, out) { hands[k].claws = clamp(out); },
    isTracked(k) { return !!hands[k].tracked && hands[k].holder.visible; },
    joints(k) { return hands[k].shown; },
    /** The points of the claws in the world, for marking a card. */
    clawTips(k) {
      const h = hands[k];
      return [...h.clawBones].map(([j, claw]) => ({ joint: j, point: claw.point.clone().applyMatrix4(h.bones[j].matrixWorld) }));
    },
    /** Where a card held between thumb and finger sits: position and which way it faces. */
    grip(k, out = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() }) {
      const p = hands[k].shown, v = i => new THREE.Vector3(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
      out.position.addVectors(v(4), v(8)).multiplyScalar(0.5);
      const normal = v(4).sub(v(8)).normalize();                       // the card's face is on the thumb's side
      const along = v(8).sub(v(5));
      along.addScaledVector(normal, -along.dot(normal)).normalize();
      const across = new THREE.Vector3().crossVectors(along, normal);
      out.quaternion.setFromRotationMatrix(m.makeBasis(across, along, normal));
      return out;
    },
    dispose() {
      group.removeFromParent();
      owned.forEach(o => o.dispose());
      model.parts.forEach(p => { p.geometry.dispose(); p.map?.dispose(); });
      shadowMap?.dispose();
    },
    hands                                                                // for the lab and tests
  };
}

/** Your paws at your seat: {group, set(k, wrist, rot, curl, pose), hide(k), dispose()}, plus `rig`.
    view: null for a page with its own camera (claws-lab.html): then the paws are not sized to your seat. */
export async function buildPawHand(avatar, { view = VIEW } = {}) {
  const [THREE, C] = await Promise.all([import('three'), import('../shared/catalog.js')]);
  const a = C.cleanAvatar(avatar), species = C.HEADS[a.head];
  // the light model without fur shells (the fur is in its paint): a paw is some sixty pixels on the glasses
  const rig = await createPawRig(THREE, { species, outfit: C.OUTFITS[a.outfit], tint: C.TINTS[a.tint], view,
    fur: false, shadows: false, url: new URL('../assets/parts/hands/game/' + species + '.glb', import.meta.url).href });
  let last = performance.now();
  return {
    group: rig.group,
    rig,
    // hands.js calls set() for your playing paw every frame and never update(), so each call draws the paws as they are now
    set(k, wrist, rot, curl, name) {
      rig.set(k, wrist, rot, curl, name);
      const now = performance.now();
      rig.update(Math.min(0.1, (now - last) / 1000), now);
      last = now;
    },
    hide(k) { rig.hide(k); },
    dispose() { rig.dispose(); }
  };
}
