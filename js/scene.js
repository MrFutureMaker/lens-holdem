// The 3D world: table, lamp, chairs, puppets, cards and chips, and the animations between views.
// createScene() is the only export. See SPEC.md for the view format.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createCards, createChips, pileSlots, cardIndex, CARD_W, CARD_H, CHIP_R, CHIP_H, DEALER_ROW } from './cards.js';
import { blindSeats } from './ui.js';

const TOP = 0.75;                                     // table top
const EYE = new THREE.Vector3(0, 1.40, 1.25), AIM = new THREE.Vector3(0, 0.86, -0.15);
const FOV = 56, LIFT = -34;                           // moves the picture down, so the heads stay under the name plates

// The table outline is a rounded octagon; opponents sit on its far edge and two far diagonals.
const HALF_X = 0.80, HALF_Z = 0.68, RAIL = 0.09;

// Places per seat, counted from you: 0 you, 1 left, 2 across, 3 right. [x, z] on the table.
// Spots are chosen around the HUD: name tags sit over the chests, your cards and buttons at the bottom.
const SIDE = {
  at: [-0.575, -0.505], face: 0.68, cards: [-0.565, -0.36], show: [-0.59, -0.21], stack: [-0.65, -0.17],
  bet: [-0.54, 0], button: [-0.63, 0.09], label: [-0.545, 0.905, -0.38], ring: [-0.50, -0.25]
};
const mirror = s => Object.fromEntries(Object.entries(s).map(([k, v]) =>
  [k, k === 'face' ? -v : [-v[0], ...v.slice(1)]]));
const PLACES = [
  { at: [0, 0.70], face: Math.PI, cards: [0, 0.47], show: [0, 0.45], stack: [-0.29, 0.45], bet: [-0.2, 0.27], button: [0.37, 0.36], label: [0, 0.76, 0.55], ring: [0, 0.43] },
  SIDE,
  { at: [0, -0.70], face: 0, cards: [-0.15, -0.50], show: [0, -0.43], stack: [0.26, -0.50], bet: [0.07, -0.47], button: [-0.29, -0.48], label: [0, 0.915, -0.56], aside: [0.35, 1.17, -0.66], ring: [0, -0.47] },
  mirror(SIDE)
];
// With buttons, the flat cards and buttons cover the near edge, so your chips sit farther in.
const WITH_BUTTONS = { ...PLACES[0], stack: [-0.29, 0.25], bet: [0.2, 0.23], button: [0.34, 0.24] };
const BOARD_SIZE = 1.36;                                  // the shared cards are drawn big, so they read
const BOARD_Z = 0.02, BOARD_GAP = CARD_W * BOARD_SIZE + 0.006, TILT = 0.76;   // ...and lean back toward your eyes
const POT = [0, 0.2], DECK = [0.55, 0.14], MUCK = [-0.4, 0.17];
const LINE = [[-0.52, 0.42], [0, 0.31], [0.52, 0.42]];    // your betting line: push chips past it to bet

// the pot is a wide, low heap so it sits between the board cards and the status line
const POT_SPOTS = [[0, 0], [0.057, 0.004], [-0.057, 0.002], [0.114, 0.006], [-0.114, 0.008], [0.029, 0.047], [-0.028, 0.048],
  [0.086, 0.05], [-0.085, 0.049], [0.143, 0.046], [-0.142, 0.047]];

const clamp01 = k => Math.min(1, Math.max(0, k));
const ease = k => k * k * (3 - 2 * k);
const lerp = (a, b, k) => a + (b - a) * k;
const lerpAngle = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;

// ------------------------------------------------------------------ drawn textures

function canvasTexture(w, h, draw) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  draw(cv.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function random(seed) {
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
}

// outline points of the table, pulled in by `inset`
function outline(inset = 0) {
  const cx = 0.37, cz = 0.29;
  const corners = [[-cx, -HALF_Z], [cx, -HALF_Z], [HALF_X, -cz], [HALF_X, cz], [cx, HALF_Z], [-cx, HALF_Z], [-HALF_X, cz], [-HALF_X, -cz]];
  const pts = [];
  const round = 0.13;
  corners.forEach((c, i) => {
    const p = corners[(i + 7) % 8], n = corners[(i + 1) % 8];
    const toward = q => {
      const dx = q[0] - c[0], dz = q[1] - c[1], l = Math.hypot(dx, dz), d = Math.min(round, l / 2);
      return [c[0] + dx / l * d, c[1] + dz / l * d];
    };
    const a = toward(p), b = toward(n);
    for (let k = 0; k <= 6; k++) {
      const t = k / 6, u = 1 - t;
      pts.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
    }
  });
  if (!inset) return pts;
  return pts.map((p, i) => {
    const n = normalAt(pts, i);
    return [p[0] - n[0] * inset, p[1] - n[1] * inset];
  });
}

function normalAt(pts, i) {
  const a = pts[(i + pts.length - 1) % pts.length], b = pts[(i + 1) % pts.length];
  const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
  return [dz / l, -dx / l];                           // outward for this winding
}

// Sweep a cross-section [[offset from the outer edge, height], ...] around the table.
function sweep(profile, uRepeat = 0.55) {
  const path = outline(), pos = [], uv = [], index = [];
  let along = 0;
  const rows = profile.length;
  for (let i = 0; i <= path.length; i++) {
    const p = path[i % path.length], n = normalAt(path, i % path.length);
    if (i) along += Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]);
    profile.forEach(([o, y], j) => {
      pos.push(p[0] + n[0] * o, y, p[1] + n[1] * o);
      uv.push(along / uRepeat, j / (rows - 1));
    });
  }
  for (let i = 0; i < path.length; i++) {
    for (let j = 0; j < rows - 1; j++) {
      const a = i * rows + j, b = a + rows;
      index.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

function drawFelt(g, w, h, photo) {
  const X = x => (x + HALF_X) / (2 * HALF_X) * w, Z = z => (z + HALF_Z) / (2 * HALF_Z) * h;
  const rand = random(7);
  g.fillStyle = '#1f6b45';
  g.fillRect(0, 0, w, h);
  if (photo) g.drawImage(photo, 0, 0, w, h);
  else {
    for (let i = 0; i < 26000; i++) {
      g.fillStyle = rand() < 0.5 ? 'rgba(170,230,180,0.07)' : 'rgba(0,25,10,0.13)';
      g.fillRect(rand() * w, rand() * h, 1 + rand() * 3, 1 + rand() * 2);
    }
  }
  // the lamp's pool of light, baked in
  const pool = g.createRadialGradient(X(0), Z(-0.06), 0, X(0), Z(-0.06), w * 0.6);
  pool.addColorStop(0, 'rgba(255,222,150,0.12)');
  pool.addColorStop(0.45, 'rgba(255,215,140,0.03)');
  pool.addColorStop(1, 'rgba(0,10,4,0.55)');
  g.fillStyle = pool;
  g.fillRect(0, 0, w, h);
  const line = (inset, width, alpha) => {
    g.strokeStyle = `rgba(226,182,104,${alpha})`;
    g.lineWidth = width;
    g.beginPath();
    outline(inset).forEach(([x, z], i) => g[i ? 'lineTo' : 'moveTo'](X(x), Z(z)));
    g.closePath();
    g.stroke();
  };
  line(RAIL + 0.028, 3, 0.55);
  line(RAIL + 0.05, 1.5, 0.3);
  // card rail where the five board cards stand, and a ring for the pot
  g.strokeStyle = 'rgba(226,182,104,0.42)';
  g.lineWidth = 3;
  g.beginPath();
  const half = 2 * BOARD_GAP + CARD_W * BOARD_SIZE / 2 + 0.014;
  g.roundRect(X(-half), Z(BOARD_Z - 0.095), X(half) - X(-half), Z(BOARD_Z + 0.095) - Z(BOARD_Z - 0.095), 18);
  g.stroke();
  g.strokeStyle = 'rgba(240,204,128,0.8)';
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(X(LINE[0][0]), Z(LINE[0][1]));
  g.quadraticCurveTo(X(LINE[1][0]), Z(LINE[1][1]), X(LINE[2][0]), Z(LINE[2][1]));
  g.stroke();
  g.lineWidth = 2;
  g.beginPath();
  g.ellipse(X(POT[0]), Z(POT[1]), w * 0.062, h * 0.05, 0, 0, Math.PI * 2);
  g.stroke();
}

function drawWood(g, w, h, photo) {
  if (photo) { g.drawImage(photo, 0, 0, w, h); return; }
  const rand = random(23);
  g.fillStyle = '#553220';
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 130; i++) {
    const y = rand() * h, amp = 1 + rand() * 5, f = 1 + Math.floor(rand() * 3), ph = rand() * 6.3;
    g.strokeStyle = rand() < 0.55 ? `rgba(24,10,3,${0.18 + rand() * 0.35})` : `rgba(176,112,62,${0.1 + rand() * 0.25})`;
    g.lineWidth = 0.6 + rand() * 2.6;
    g.beginPath();
    for (let x = 0; x <= w; x += 8) g[x ? 'lineTo' : 'moveTo'](x, y + Math.sin(x / w * Math.PI * 2 * f + ph) * amp);
    g.stroke();
  }
}

function drawLeather(g, w, h) {
  const rand = random(5);
  g.fillStyle = '#6a1f24';
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = rand() < 0.5 ? 'rgba(255,170,140,0.06)' : 'rgba(30,0,0,0.12)';
    g.fillRect(rand() * w, rand() * h, 2, 2);
  }
  // deep buttons in an offset grid
  for (let row = 0; row <= 2; row++) {
    for (let col = 0; col <= 2; col++) {
      const x = col * w / 2 + (row % 2) * w / 4, y = row * h / 2;
      const r = g.createRadialGradient(x, y, 0, x, y, w / 5);
      r.addColorStop(0, 'rgba(20,0,0,0.75)');
      r.addColorStop(1, 'rgba(20,0,0,0)');
      g.fillStyle = r;
      g.fillRect(x - w / 5, y - w / 5, w / 2.5, w / 2.5);
      g.fillStyle = '#b08440';
      g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill();
    }
  }
}

// soft warm light, used for the turn ring, the winner glow and the lamp
function glowTexture(stops, rgb = '255,186,92') {
  return canvasTexture(128, 128, g => {
    const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [at, a] of stops) r.addColorStop(at, `rgba(${rgb},${a})`);
    g.fillStyle = r;
    g.fillRect(0, 0, 128, 128);
  });
}

// plain (not additive) blending: added light turns lime on green felt, paint stays gold
function goldMaterial(map, opacity = 1) {
  return new THREE.MeshBasicMaterial({ map, transparent: true, opacity, depthWrite: false });
}

// ------------------------------------------------------------------ the fixed furniture

function buildTable() {
  const group = new THREE.Group();
  const felt = canvasTexture(1024, 896, drawFelt);
  const wood = canvasTexture(512, 128, drawWood);
  wood.wrapS = THREE.RepeatWrapping;

  const shape = new THREE.Shape(outline(RAIL - 0.008).map(([x, z]) => new THREE.Vector2(x, -z)));
  const top = new THREE.ShapeGeometry(shape);
  for (let i = 0, p = top.getAttribute('position'), uv = top.getAttribute('uv'); i < p.count; i++) {
    uv.setXY(i, (p.getX(i) + HALF_X) / (2 * HALF_X), (p.getY(i) + HALF_Z) / (2 * HALF_Z));
  }
  top.rotateX(-Math.PI / 2).translate(0, TOP, 0);
  // a slightly cool tint keeps the felt emerald under the amber light
  group.add(new THREE.Mesh(top, new THREE.MeshLambertMaterial({ map: felt, color: 0xd2f4ee, emissive: 0x262e2c, emissiveMap: felt })));

  // padded walnut rim, then the apron below it
  const rim = sweep([[-RAIL, TOP - 0.002], [-RAIL + 0.008, TOP + 0.017], [-0.062, TOP + 0.031], [-0.037, TOP + 0.034],
    [-0.012, TOP + 0.026], [0.004, TOP + 0.008], [0.004, TOP - 0.035], [-0.035, TOP - 0.05], [-0.04, TOP - 0.12]]);
  group.add(new THREE.Mesh(rim, new THREE.MeshPhongMaterial({
    map: wood, specular: 0x34261c, shininess: 55, emissive: 0x0c0705, side: THREE.DoubleSide })));

  const brass = new THREE.MeshPhongMaterial({ color: 0xc69647, specular: 0xfff0c8, shininess: 55, emissive: 0x3a2708, side: THREE.DoubleSide });
  const inner = sweep([[-RAIL - 0.011, TOP + 0.001], [-RAIL - 0.005, TOP + 0.008], [-RAIL + 0.003, TOP + 0.008], [-RAIL + 0.007, TOP + 0.003]]);
  const outer = sweep([[0.002, TOP + 0.013], [0.009, TOP + 0.006], [0.01, TOP - 0.002], [0.004, TOP - 0.008]]);
  group.add(new THREE.Mesh(mergeGeometries([inner, outer]), brass));

  group.userData = { felt, wood, brass };
  return group;
}

function buildChairs(wood, brass) {
  const parts = { wood: [], leather: [], brass: [] };
  const leather = canvasTexture(256, 256, drawLeather);
  leather.wrapS = leather.wrapT = THREE.RepeatWrapping;
  leather.repeat.set(4.4, 4.4);

  const w = 0.50, h = 0.44, r = 0.11;
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(w / 2, 0);
  s.lineTo(w / 2, h - r);
  s.quadraticCurveTo(w / 2, h, w / 2 - r, h);
  s.quadraticCurveTo(0, h + 0.07, -w / 2 + r, h);
  s.quadraticCurveTo(-w / 2, h, -w / 2, h - r);
  s.closePath();

  for (const rel of [1, 2, 3]) {
    const p = PLACES[rel];
    const back = 0.30;
    const m = new THREE.Matrix4().makeRotationY(p.face)
      .setPosition(p.at[0] - Math.sin(p.face) * back, 0, p.at[1] - Math.cos(p.face) * back);
    const add = (list, g) => list.push((g.index ? g.toNonIndexed() : g).applyMatrix4(m));
    add(parts.leather, new THREE.ExtrudeGeometry(s, {
      depth: 0.03, bevelThickness: 0.022, bevelSize: 0.018, bevelSegments: 2, curveSegments: 6
    }).translate(0, 0.66, -0.045));
    for (const x of [-0.278, 0.278]) {
      add(parts.wood, new THREE.CylinderGeometry(0.023, 0.027, 0.62, 8).translate(x, 0.81, -0.03));
      add(parts.brass, new THREE.SphereGeometry(0.033, 10, 7).translate(x, 1.155, -0.03));
      add(parts.brass, new THREE.CylinderGeometry(0.018, 0.028, 0.02, 8).translate(x, 1.118, -0.03));
    }
    add(parts.wood, new THREE.TorusGeometry(0.272, 0.02, 6, 20, Math.PI).scale(1, 0.34, 1).translate(0, 1.07, -0.035));
  }
  const g = new THREE.Group();
  g.add(new THREE.Mesh(mergeGeometries(parts.wood),
    new THREE.MeshPhongMaterial({ map: wood, specular: 0x34261c, shininess: 55, emissive: 0x0c0705 })));
  g.add(new THREE.Mesh(mergeGeometries(parts.leather),
    new THREE.MeshPhongMaterial({ map: leather, specular: 0x3a1a14, shininess: 16, emissive: 0x140405 })));
  g.add(new THREE.Mesh(mergeGeometries(parts.brass), brass));
  return g;
}

// the hanging lamp, behind the far player: its rim and light show at the top, all of it when you look up
function buildLamp(brass) {
  const g = new THREE.Group();
  const profile = [[0.035, 0.125], [0.085, 0.115], [0.15, 0.078], [0.195, 0.028], [0.215, 0]].map(([r, y]) => new THREE.Vector2(r, y));
  g.add(new THREE.Mesh(new THREE.LatheGeometry(profile, 20), new THREE.MeshPhongMaterial({
    color: 0x1f5238, emissive: 0x123a25, specular: 0x88b890, shininess: 50, side: THREE.DoubleSide })));
  const trim = mergeGeometries([
    new THREE.TorusGeometry(0.215, 0.008, 6, 28).rotateX(Math.PI / 2),
    new THREE.CylinderGeometry(0.032, 0.042, 0.03, 10).translate(0, 0.135, 0),
    new THREE.CylinderGeometry(0.005, 0.005, 0.6, 5).translate(0, 0.44, 0)
  ]);
  g.add(new THREE.Mesh(trim, brass));
  const bulb = new THREE.Mesh(new THREE.CircleGeometry(0.2, 24).rotateX(Math.PI / 2).translate(0, 0.004, 0),
    new THREE.MeshBasicMaterial({ color: 0xffd596, side: THREE.DoubleSide }));
  g.add(bulb);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture([[0, 0.55], [0.3, 0.22], [1, 0]]), blending: THREE.AdditiveBlending, depthWrite: false }));
  halo.scale.set(0.95, 0.46, 1);
  halo.position.set(0, -0.02, 0.02);
  g.add(halo);
  g.position.set(0, 1.505, -1.12);
  g.scale.setScalar(1.12);
  return g;
}

function loadImage(url) {
  return new Promise(done => {
    const img = new Image();
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = url;
  });
}

// ------------------------------------------------------------------ scene

export async function createScene(canvas, { avatarModule, audio } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(1);
  renderer.setSize(600, 600, false);
  renderer.setClearColor(0x000000, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 12);
  camera.position.copy(EYE);
  camera.rotation.order = 'YXZ';
  camera.setViewOffset(600, 600, 0, LIFT, 600, 600);
  const basePitch = Math.atan2(AIM.y - EYE.y, EYE.z - AIM.z);
  let yaw = 0, pitch = 0;
  const aimCamera = () => {
    camera.rotation.set(basePitch + pitch, yaw, 0);
    camera.updateMatrixWorld();
  };
  aimCamera();

  // avatar creator: the puppet stands between the title and the editor buttons
  const previewCamera = new THREE.PerspectiveCamera(36, 1, 0.05, 12);
  previewCamera.position.set(0, 1.36, 2.76);        // far enough that antlers and a top hat stay under the title
  previewCamera.lookAt(0, 1.10, 0);
  previewCamera.setViewOffset(600, 600, 0, 56, 600, 600);

  const hemi = new THREE.HemisphereLight(0xffe6c2, 0x2a1a0e, 1.25);
  const key = new THREE.DirectionalLight(0xffdcae, 1.5);
  key.position.set(0.7, 2.3, 1.6);
  const rim = new THREE.DirectionalLight(0xffb566, 1.4);
  rim.position.set(-0.7, 1.9, -1.8);
  const lampLight = new THREE.PointLight(0xffbf74, 0.9, 3.5);
  lampLight.position.set(0, 1.5, -0.3);
  scene.add(hemi, key, rim, lampLight);

  // table world
  const world = new THREE.Group();
  scene.add(world);
  const table = buildTable();
  const { felt, wood, brass } = table.userData;
  world.add(table, buildChairs(wood, brass), buildLamp(brass));

  const cards = createCards(40), chips = createChips(420);
  world.add(cards.mesh, chips.mesh);

  // gold light on the felt: whose turn it is, and who won
  const flat = (w, h) => new THREE.PlaneGeometry(w, h).rotateX(-Math.PI / 2);
  const turnRing = new THREE.Mesh(flat(0.44, 0.35),
    goldMaterial(glowTexture([[0, 0], [0.55, 0.06], [0.7, 0.55], [0.76, 1], [0.82, 0.55], [1, 0]], '255,192,78')));
  turnRing.visible = false;
  world.add(turnRing);
  // round table buttons for the blinds, made like the dealer's: an ivory disc, a coloured ring, walnut letters
  const blindDiscs = [['SB', '#31477d'], ['BB', '#b3202e']].map(([text, ring]) => {
    const face = canvasTexture(128, 128, g => {
      g.fillStyle = '#f1e7ce'; g.fillRect(0, 0, 128, 128);
      g.strokeStyle = ring; g.lineWidth = 12; g.beginPath(); g.arc(64, 64, 54, 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#4a2c1a'; g.font = 'bold 56px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(text, 64, 68);
    });
    const geo = new THREE.CylinderGeometry(CHIP_R * 1.55, CHIP_R * 1.55, CHIP_H * 1.8, 20);
    const uv = geo.getAttribute('uv'), normal = geo.getAttribute('normal');
    for (let i = 0; i < uv.count; i++) if (Math.abs(normal.getY(i)) < 0.5) uv.setXY(i, 0.5, 1 - 10 / 128); // rim: ring colour
    geo.clearGroups();                                    // one material, one draw call
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: face, emissive: 0x2a1c10, emissiveMap: face }));
    mesh.rotation.y = Math.PI / 2;                        // letters upright from your chair
    mesh.visible = false;
    world.add(mesh);
    return { mesh, seat: -1, x: 0, y: TOP, z: 0 };
  });
  const discMap = glowTexture([[0, 0.95], [0.5, 0.7], [1, 0]], '250,180,60');
  const winDiscs = [0, 1, 2, 3].map(() => {
    const d = new THREE.Mesh(flat(0.58, 0.44), goldMaterial(discMap, 0.8));
    d.visible = false;
    world.add(d);
    return d;
  });

  // optional painted textures replace the drawn ones if the art has arrived
  const redraw = (tex, draw, img) => {
    const cv = tex.image;
    draw(cv.getContext('2d'), cv.width, cv.height, img);
    tex.needsUpdate = true;
  };
  loadImage('assets/textures/felt.jpg').then(i => i && redraw(felt, drawFelt, i));
  loadImage('assets/textures/wood.jpg').then(i => i && redraw(wood, drawWood, i));
  loadImage('assets/textures/cardback.jpg').then(i => { if (i) { cards.setBack(i); dirty = true; } });

  // ---------------------------------------------------------------- state on screen

  let view = null, lastN = 0, mode = 'table', running = true;
  let clock = 0, queueEnd = 0, settleDue = false, dirty = true, shownTurn = -1;
  const tweens = [];
  const hole = [[null, null], [null, null], [null, null], [null, null]];  // by seat
  const board = [null, null, null, null, null];
  const loose = new Set();                                               // cards on their way out
  const flying = new Set();                                              // chip piles in the air
  const shown = { stack: [0, 0, 0, 0], bet: [0, 0, 0, 0], pot: 0 };
  let winners = [];
  const button = { x: PLACES[2].button[0], y: TOP, z: PLACES[2].button[1], seat: -1 };

  const rel = seat => (seat - (view ? view.you : 0) + 4) % 4;
  const place = seat => { const r = rel(seat); return r || mine.manual ? PLACES[r] : WITH_BUTTONS; };
  const sfx = name => { try { audio && audio.play(name); } catch (e) { /* sound is optional */ } };
  // Real physics for the cards and chips (js/physics.js). Null until it has loaded, or if it cannot.
  let phys = null;
  const land = name => { if (!phys) sfx(name); };      // with physics, pieces make their own noise on landing
  // a fault in the physics must never stop a move: drop it and go back to the scripted motion
  const physically = fn => {
    if (!phys) return;
    try { fn(phys); } catch (error) { console.warn('Physics stopped:', error); phys = null; dirty = true; }
  };
  const heard = { chip: -1, chips: -1, deal: -1 };
  let knocks = [];
  function impact({ kind, speed }) {
    if (speed < 0.18 || (kind !== 'chip' && kind !== 'card')) return;
    const play = (name, gap) => { if (clock - heard[name] >= gap) { heard[name] = clock; sfx(name); } };
    if (kind === 'card') { if (speed > 0.25) play('deal', 0.1); return; }
    knocks = knocks.filter(t => clock - t < 0.12);
    knocks.push(clock);
    if (knocks.length > 3) play('chips', 0.45);
    else play('chip', 0.09);
  }
  // the house dealer's voice
  const call = (key, amount) => { try { audio?.dealer?.(key, amount); } catch (e) { /* sound is optional */ } };
  const say = (seat, line) => {
    const s = view && view.seats[seat];
    if (!s || !s.avatar) return;
    try { audio && audio.say(s.avatar.head, line); } catch (e) { /* sound is optional */ }
  };

  // run `start` after `delay` seconds; it returns a function of 0..1 that is called for `dur` seconds
  const later = (delay, dur, start) => tweens.push({ t0: clock + delay, dur, start, step: null });

  function runTweens() {
    for (let i = 0; i < tweens.length; i++) {
      const t = tweens[i];
      if (clock < t.t0) continue;
      if (t.start) { t.step = t.start() || null; t.start = null; }
      const k = t.dur ? clamp01((clock - t.t0) / t.dur) : 1;
      if (t.step) t.step(k);
      dirty = true;
      if (k >= 1) { tweens.splice(i--, 1); }
    }
  }

  // ---------------------------------------------------------------- card poses

  const downPose = (seat, k) => {
    const p = place(seat), side = k ? 1 : -1, c = Math.cos(p.face), s = Math.sin(p.face);
    const mine = rel(seat) === 0;
    return {
      x: p.cards[0] + c * side * 0.034, y: TOP + 0.002 + k * 0.0018, z: p.cards[1] - s * side * 0.034,
      yaw: p.face + side * 0.17, tilt: 0, flip: Math.PI, s: mine ? 0.8 : 0.74, dim: 1
    };
  };
  const upPose = (seat, k) => {
    const p = place(seat), side = k ? 1 : -1;
    return { x: p.show[0] + side * 0.061, y: TOP + 0.081, z: p.show[1], yaw: 0, tilt: TILT, flip: 0, s: 0.98, dim: 1 };
  };
  const boardPose = i => ({
    x: (i - 2) * BOARD_GAP, y: TOP + 0.004 + CARD_H * BOARD_SIZE / 2 * Math.sin(TILT), z: BOARD_Z,
    yaw: 0, tilt: TILT, flip: 0, s: BOARD_SIZE, dim: 1
  });
  const deckPose = () => ({ x: DECK[0], y: TOP + 0.03, z: DECK[1], yaw: -0.2, tilt: 0, flip: Math.PI, s: 0.8, dim: 1 });
  const muckPose = () => ({ x: MUCK[0], y: TOP + 0.004, z: MUCK[1], yaw: 0.6, tilt: 0, flip: Math.PI, s: 0.55, dim: 0.7 });

  const POSE = ['x', 'y', 'z', 'tilt', 'flip', 's', 'dim'];
  const differs = (a, b) => POSE.some(k => Math.abs(a[k] - b[k]) > 0.001) ||
    Math.abs(lerpAngle(0, a.yaw - b.yaw, 1)) > 0.001;

  // move a card to a pose; `arc` lifts it on the way
  function move(card, to, delay, dur, arc = 0, onStart) {
    later(delay, dur, () => {
      const from = { ...card };
      card.moving = (card.moving || 0) + 1;
      if (onStart) onStart();
      return k => {
        const e = ease(k);
        for (const key of POSE) card[key] = lerp(from[key], to[key], e);
        card.yaw = lerpAngle(from.yaw, to.yaw, e);
        card.y += Math.sin(Math.PI * k) * arc;
        if (k >= 1) card.moving--;
      };
    });
  }

  // A card pitched across the felt face down: quick off the deck, spinning, slowing as it slides home.
  function pitchCard(card, to, delay) {
    card.pitch = to;
    later(delay, 0.42, () => {
      const from = { ...card };
      card.moving = (card.moving || 0) + 1;
      return k => {
        const e = 1 - (1 - k) ** 2.6;
        for (const key of ['x', 'z', 'tilt', 'flip', 's', 'dim']) card[key] = lerp(from[key], to[key], e);
        card.y = lerp(from.y, to.y, clamp01(k * 2.2)) + Math.sin(Math.PI * clamp01(k * 1.6)) * 0.016;
        card.yaw = to.yaw + (1 - e) * 5.6;
        if (k >= 1) card.moving--;
      };
    });
  }

  // Cards leaving play. With a `seat` they are thrown in, and then lie in the muck until the next hand.
  function discard(card, delay, to, seat) {
    loose.add(card);
    if (phys && seat !== undefined) {
      later(delay, 0, () => { phys?.toss(card, to, seat); loose.delete(card); });
      return;
    }
    move(card, to, delay, 0.3, 0.05);
    later(delay + 0.34, 0, () => { loose.delete(card); });
  }

  // chips fly from one pile to another
  let flights = 0;
  function throwChips(value, from, to, delay, dur, take, give) {
    later(delay, dur, () => {
      take();
      const pile = { key: 'fly' + flights++, moving: true, x: from[0], y: TOP, z: from[1], value };
      flying.add(pile);
      return k => {
        const e = ease(k);
        pile.x = lerp(from[0], to[0], e);
        pile.z = lerp(from[1], to[1], e);
        pile.y = TOP + Math.sin(Math.PI * e) * 0.1;
        if (k >= 1) { flying.delete(pile); give(); }
      };
    });
  }

  function collectBets(delay) {
    let any = false;
    later(delay, 0, () => {
      for (let s = 0; s < 4; s++) {
        const v = shown.bet[s];
        if (!v) continue;
        any = true;
        throwChips(v, place(s).bet, POT, 0, 0.34, () => { shown.bet[s] = 0; }, () => { shown.pot += v; });
      }
      if (any) land('chips');
    });
  }

  // ---------------------------------------------------------------- your side of the table
  // js/hands.js works this: it says where your own cards and chips are while your paws have them.
  let frameHook = null;
  const ray = new THREE.Vector3();
  const mine = {
    manual: false,     // the hands are in use: you rake in your own pot and may flick your own deal
    hidden: false,     // your pair is not drawn on the table (the flat screen already shows it big)
    pose: null,        // (k, card) -> what to draw instead of your card k, or null to draw nothing
    gone: false,       // you have thrown your cards in; the view may not say so yet
    hold: 0,           // chips out of your stack that the view does not count yet
    add: 0,            // how many of those already lie over the betting line
    before: 0,         // your chips when they left the stack
    protect: 0,        // the chip lying on your cards
    lift: 0,           // your stack floats a little when a paw is on it
    riffle: null,      // moves single chips of your stack while you play with them
    rake: 0,           // your winnings, still in the middle until you pull them in
    get physical() { return !!phys; },
    // your paws threw your cards in
    toss(slide) {
      physically(world => view && hole[view.you].forEach((c, k) => {
        if (c) world.toss(c, { x: MUCK[0] + (k ? -1 : 1) * 0.022, y: TOP + 0.003, z: MUCK[1] + k * 0.012 }, view.you, slide ? 2 : 16);
      }));
      dirty = true;
    },
    knock(x, z) { physically(world => world.knock({ x, y: TOP, z })); dirty = true; },
    paw(k, at) { physically(world => world.paw(k, at)); },
    dealing: 0,        // your deal: the time the cards leave the deck by themselves
    piles: [],         // more chip piles to draw
    cards: [],         // more cards to draw
    spots: { top: TOP, ...PLACES[0], pot: POT, muck: MUCK, deck: DECK, line: LINE,
      board: BOARD_Z + CARD_H * BOARD_SIZE / 2 * Math.cos(TILT) },   // the near edge of the shared cards
    clear() {
      mine.pose = null;
      mine.gone = false;
      mine.riffle = null;
      mine.hold = mine.add = mine.protect = mine.lift = mine.rake = mine.dealing = 0;
      mine.piles.length = mine.cards.length = 0;
      dirty = true;
    },
    attach(object) { world.add(object); },
    onFrame(fn) { frameHook = fn; },
    touch() { dirty = true; },
    // screen pixels of a point, and the point `depth` metres ahead under a pixel
    project(x, y, z) {
      ray.set(x, y, z).project(camera);
      return { x: (ray.x + 1) * 300, y: (1 - ray.y) * 300 };
    },
    unproject(px, py, depth, out = new THREE.Vector3()) {
      out.set(px / 300 - 1, 1 - py / 300, 0.5).unproject(camera).sub(camera.position);
      const ahead = -ray.set(0, 0, 1).applyQuaternion(camera.quaternion).dot(out);
      return out.multiplyScalar(depth / ahead).add(camera.position);
    },
    facing: camera.quaternion,
    raked() {
      if (!mine.rake || !view) return;
      shown.stack[view.you] += mine.rake;
      mine.rake = 0;
      dirty = true;
    },
    flick() {
      if (!mine.dealing) return false;
      const wait = mine.dealing - clock;
      if (wait > 0) {
        for (const t of tweens) if (t.t0 >= mine.dealing - 0.001) t.t0 -= wait;
        queueEnd -= wait;
      }
      mine.dealing = 0;
      return true;
    }
  };

  // ---------------------------------------------------------------- puppets

  const actors = [0, 1, 2, 3].map(() => {
    const holder = new THREE.Group();
    world.add(holder);
    return { holder, puppet: null, key: '' };
  });
  const act = (seat, action) => {
    const a = actors[seat];
    if (a && a.puppet) a.puppet.play(action);
  };

  function dropPuppet(a) {
    if (!a.puppet) return;
    a.holder.remove(a.puppet.group);
    try { a.puppet.dispose(); } catch (e) { console.warn('avatar dispose failed', e); }
    a.puppet = null;
  }

  async function dress(a, spec) {
    const want = a.key;
    try {
      const puppet = await avatarModule.buildAvatar(spec);
      if (a.key !== want) { puppet.dispose(); return; }
      dropPuppet(a);
      a.puppet = puppet;
      a.holder.add(puppet.group);
    } catch (e) {
      console.warn('avatar failed to build', e);
    }
  }

  function seatPuppets() {
    view.seats.forEach(s => {
      const a = actors[s.seat];
      const wanted = s.seat !== view.you && s.avatar ? JSON.stringify(s.avatar) : '';
      const p = place(s.seat);
      a.holder.position.set(p.at[0], TOP, p.at[1]);
      a.holder.rotation.y = p.face;
      if (a.key === wanted) return;
      a.key = wanted;
      if (!wanted) dropPuppet(a);
      else dress(a, s.avatar);
    });
  }

  // ---------------------------------------------------------------- settle: make the screen match the view

  const live = s => view.phase !== 'waiting' && s.hasCards && (!s.folded || !!s.shown);
  const showdown = () => view.phase === 'done' && !!(view.result && view.result.hand);
  const faceUp = s => !!s.cards && (s.seat !== view.you || showdown() || !!s.shown);
  const faceOf = (s, k) => s.cards && s.cards[k] ? cardIndex(s.cards[k]) : -1;
  const playing = () => view.phase !== 'waiting' && view.phase !== 'done';

  function fit(holder, i, target, face, instant) {
    let card = holder[i];
    if (!target) { holder[i] = null; return; }
    if (!card || instant) { holder[i] = { ...target, face }; return; }
    if (face >= 0 || target.flip > 0) card.face = face;
    if (differs(card, target) && !card.moving) move(card, target, 0, 0.25);
  }

  function settle(instant) {
    if (instant) {
      tweens.length = 0; loose.clear(); flying.clear(); queueEnd = clock; settleDue = false;
      actors.forEach(a => a.holder.scale.setScalar(1));
      button.y = TOP;
      blindDiscs.forEach(b => { b.y = TOP; });
      mine.rake = mine.dealing = 0;
      phys?.reset();
    }
    for (const s of view.seats) {
      const has = live(s);
      for (let k = 0; k < 2; k++) {
        const up = has && faceUp(s);
        fit(hole[s.seat], k, has ? (up ? upPose(s.seat, k) : downPose(s.seat, k)) : null, faceOf(s, k), instant);
      }
      shown.stack[s.seat] = s.seat === view.you ? Math.max(0, s.chips - mine.rake) : s.chips;
      shown.bet[s.seat] = view.phase === 'done' ? 0 : s.bet;
    }
    // the view has caught up with what your paws did
    const me = view.seats[view.you];
    if (mine.hold && me.chips !== mine.before) mine.hold = mine.add = 0;
    if (!me.hasCards || me.shown || (instant && !me.folded)) mine.gone = false;
    for (let i = 0; i < 5; i++) {
      const c = view.phase === 'waiting' ? null : view.board[i];
      fit(board, i, c ? boardPose(i) : null, c ? cardIndex(c) : -1, instant);
    }
    const bets = view.seats.reduce((t, s) => t + (view.phase === 'done' ? 0 : s.bet), 0);
    shown.pot = view.phase === 'done' || view.phase === 'waiting' ? 0 : Math.max(0, view.pot - bets);
    winners = view.phase === 'done' && view.result ? view.result.seats : [];
    moveButton(view.dealer, instant ? 0 : 0.35);
    moveBlinds(instant ? 0 : 0.35);

    const turn = playing() ? view.turn : -1;
    if (turn !== shownTurn && !instant && turn >= 0) {
      if (turn === view.you) { sfx('turn'); call('youraction'); }
      else act(turn, 'think');
    }
    shownTurn = turn;
    dirty = true;
  }

  // The blinds' buttons lie where that player's dealer button would, stepping aside if the dealer button is there too.
  function moveBlinds(dur) {
    const { sb, bb } = blindSeats(view);
    [sb, bb].forEach((seat, i) => {
      const b = blindDiscs[i];
      if (b.mesh.visible !== seat >= 0) { b.mesh.visible = seat >= 0; dirty = true; }
      if (seat < 0) { b.seat = -1; return; }
      const p = place(seat), side = p.at[0] !== 0, shared = seat === view.dealer ? 0.09 : 0;
      const to = [p.button[0] + (side ? 0 : p.button[0] > 0 ? -shared : shared), p.button[1] + (side ? shared : 0)];
      if (b.seat === seat && Math.hypot(b.x - to[0], b.z - to[1]) < 0.001) return;
      const slide = dur && b.seat >= 0;
      b.seat = seat;
      if (!slide) { b.x = to[0]; b.z = to[1]; dirty = true; return; }
      later(0, dur, () => {
        const x = b.x, z = b.z;
        return k => {
          const e = ease(k);
          b.x = lerp(x, to[0], e);
          b.z = lerp(z, to[1], e);
          b.y = TOP + Math.sin(Math.PI * k) * 0.08;
        };
      });
    });
  }

  function moveButton(seat, dur) {
    if (seat < 0 || seat === undefined || seat === null) return;
    const to = place(seat).button;
    if (button.seat === seat && Math.hypot(button.x - to[0], button.z - to[1]) < 0.001) return;
    button.seat = seat;
    if (!dur) { button.x = to[0]; button.z = to[1]; dirty = true; return; }
    later(0, dur, () => {
      const x = button.x, z = button.z;
      return k => {
        const e = ease(k);
        button.x = lerp(x, to[0], e);
        button.z = lerp(z, to[1], e);
        button.y = TOP + Math.sin(Math.PI * k) * 0.08;
      };
    });
  }

  // ---------------------------------------------------------------- events

  // Schedules one event at `t` seconds from now and returns how long it holds up the next one.
  function animate(ev, t, batch) {
    const s = ev.seat === undefined ? null : view.seats[ev.seat];
    const other = ev.seat !== view.you;
    const chance = p => (ev.n * 0.618) % 1 < p;
    switch (ev.type) {
      case 'hand': {
        later(t, 0, () => {
          let i = 0;
          phys?.gather(deckPose());
          for (const holder of [...hole, board]) {
            holder.forEach((c, k) => { if (c) { discard(c, i++ * 0.02, deckPose()); holder[k] = null; } });
          }
          winners = [];
          shownTurn = -1;
          shown.pot = 0;
          shown.bet.fill(0);
          mine.gone = false;
          mine.hold = mine.add = mine.protect = mine.rake = 0;
          // stacks as they were before the blinds of this hand
          for (const seat of view.seats) {
            shown.stack[seat.seat] = seat.chips + batch.reduce((sum, e) =>
              sum + (e.n > ev.n && e.seat === seat.seat && (e.type === 'blind' || e.type === 'bet') ? e.amount : 0), 0);
          }
          moveButton(ev.dealer, 0.4);
        });
        return 0.5;
      }
      case 'blind':
      case 'bet': {
        const value = ev.amount;
        later(t, 0, () => {
          const byHand = !other && mine.hold > 0;          // your paws have already pushed these in
          if (ev.type === 'blind') { land('chip'); moveBlinds(0.35); }
          else {
            act(ev.seat, 'bet');
            if (ev.move === 'raise') call('raiseto', ev.bet);
            else call(ev.move);                 // 'call' or 'allin'
            if (ev.move === 'allin') sfx('allin');
            else if (!byHand) land(ev.move === 'raise' ? 'chips' : 'chip');
            if (other && (ev.move !== 'call' || chance(0.6))) say(ev.seat, ev.move);
          }
          if (byHand) {
            shown.stack[ev.seat] = Math.max(0, shown.stack[ev.seat] - value);
            shown.bet[ev.seat] += value;
            mine.hold = mine.add = 0;
          } else if (value) {
            throwChips(value, place(ev.seat).stack, place(ev.seat).bet, 0, 0.32,
              () => { shown.stack[ev.seat] = Math.max(0, shown.stack[ev.seat] - value); },
              () => { shown.bet[ev.seat] += value; });
          }
        });
        return ev.type === 'blind' ? 0.2 : 0.5;
      }
      case 'check':
        later(t, 0, () => {
          act(ev.seat, 'check');
          call('check');
          if (other && chance(0.6)) say(ev.seat, 'check');
        });
        return 0.4;
      case 'fold':
        later(t, 0, () => {
          act(ev.seat, 'fold');
          call('fold');
          if (other && chance(0.6)) say(ev.seat, 'fold');
          const thrown = !other && mine.gone;               // your paws have already thrown them in
          if (!thrown) land('deal');
          hole[ev.seat].forEach((c, k) => { if (c) { if (!thrown) discard(c, k * 0.04, muckPose(), ev.seat); hole[ev.seat][k] = null; } });
        });
        return 0.4;
      case 'deal': {
        const order = [...ev.seats].sort((a, b) =>
          ((a - view.dealer + 3) % 4) - ((b - view.dealer + 3) % 4));
        // your deal: the deck waits for your flick, but never long
        const wait = mine.manual && view.dealer === view.you ? 3 : 0;
        if (wait) later(t, 0, () => { mine.dealing = clock + wait; });
        let i = 0;
        for (let k = 0; k < 2; k++) {
          for (const seat of order) {
            const at = t + wait + i++ * 0.11;
            later(at, 0, () => {
              const data = view.seats[seat];
              const card = { ...deckPose(), face: faceOf(data, k) };
              hole[seat][k] = card;
              land('deal');
              pitchCard(card, downPose(seat, k), 0);
            });
          }
        }
        return wait + i * 0.11 + 0.4;
      }
      case 'board': {
        collectBets(t);
        let d = t + 0.45;
        const last = ev.cards[ev.cards.length - 1];
        const count = view.board.findIndex(b => b.r === last.r && b.s === last.s) + 1;
        later(d, 0, () => call(ev.cards.length === 3 ? 'flop' : count === 5 ? 'river' : 'turn'));
        ev.cards.forEach((c, j) => {
          let i = view.board.findIndex(b => b.r === c.r && b.s === c.s);
          if (i < 0) i = j;
          const at = d;
          d += 0.2;
          later(at, 0, () => {
            const to = boardPose(i);
            const card = { ...deckPose(), face: cardIndex(c) };
            board[i] = card;
            move(card, { ...to, flip: Math.PI }, 0, 0.24, 0.07);
            move(card, to, 0.26, 0.26, 0.09, () => sfx('flip'));
          });
        });
        return d - t + 0.45;
      }
      case 'show':
        later(t, 0, () => {
          sfx('flip');
          if (ev.seats.length > 1) call('showdown');
          ev.seats.forEach(seat => {
            const data = view.seats[seat];
            if (!hole[seat][0]) phys?.drop(seat);          // they come back out of the muck
            hole[seat].forEach((card, k) => {
              if (!data.cards) return;
              const c = card || (hole[seat][k] = { ...muckPose(), face: -1 });
              c.face = faceOf(data, k);
              move(c, upPose(seat, k), k * 0.1, 0.45, 0.07);
            });
          });
        });
        return 0.9;
      case 'win': {
        collectBets(t);
        later(t + 0.45, 0, () => {
          winners = ev.seats;
          const share = Math.floor(ev.amount / ev.seats.length);
          if (ev.seats.length > 1) call('split');
          else {
            if (ev.hand) call(ev.hand);
            call('wins', ev.amount);
          }
          ev.seats.forEach(seat => {
            act(seat, 'win');
            if (seat !== view.you) say(seat, 'win');
            if (seat === view.you && mine.manual) {
              // your pot waits in the middle for you to rake it in
              later(0.35, 0, () => { mine.rake += share; shown.pot = Math.max(0, shown.pot - share); });
              return;
            }
            throwChips(share, POT, place(seat).stack, 0.35, 0.6,
              () => { shown.pot = Math.max(0, shown.pot - share); },
              () => { shown.stack[seat] += share; land('chips'); });
          });
          const me = view.seats[view.you];
          if (ev.seats.includes(view.you)) sfx('win');
          else if (ev.hand && !me.folded && me.inHand) sfx('lose');
          // the others who saw it to the end take it badly
          for (const seat of view.seats) {
            if (ev.hand && !ev.seats.includes(seat.seat) && seat.inHand && !seat.folded) act(seat.seat, 'lose');
          }
        });
        return 1.6;
      }
      case 'emote':
        later(t, 0, () => {
          act(ev.seat, 'emote');
          say(ev.seat, 'emote' + ev.emote);
        });
        return 0.1;
      case 'join':
        later(t, 0.4, () => {
          sfx('join');
          const holder = actors[ev.seat].holder;
          return k => holder.scale.setScalar(0.85 + 0.15 * ease(k));
        });
        return 0.2;
      default:
        return 0;
    }
  }

  function setView(next) {
    if (!next || !next.seats) return;
    const fresh = !view || view.code !== next.code || view.you !== next.you;
    const events = next.events || [];
    const newest = events.length ? events[events.length - 1].n : 0;
    const reset = !fresh && newest < lastN;              // the table was restarted
    const added = events.filter(e => e.n > lastN);
    view = next;
    seatPuppets();

    if (fresh || reset) {
      button.seat = -1;
      blindDiscs.forEach(b => { b.seat = -1; });
      // a hand that has only just been dealt is worth watching; anything older is shown as it is
      const at = events.map(e => e.type).lastIndexOf('hand');
      const opening = at >= 0 ? events.slice(at) : [];
      lastN = newest;
      settle(true);
      if (next.phase === 'preflop' && opening.length && opening.every(e => ['hand', 'blind', 'deal', 'join', 'leave'].includes(e.type))) {
        hole.forEach(h => h.fill(null));
        schedule(opening);
      }
      return;
    }
    lastN = Math.max(lastN, newest);
    if (added.length && mine.dealing) mine.flick();       // nobody waits for the dealer
    const behind = queueEnd - clock;
    // missed a lot (tab was asleep, screen off, lost connection): jump straight to the present
    const missed = added.length > 0 && performance.now() < catchUp;
    if (added.length > 16 || behind > 6 || missed || document.hidden || !running || mode !== 'table') {
      catchUp = 0;
      settle(true);
      return;
    }
    if (added.length) schedule(added);
    else if (!settleDue) settle(false);
  }

  function schedule(events) {
    let t = Math.max(0, queueEnd - clock);
    for (const ev of events) t += animate(ev, t, events);
    queueEnd = clock + t;
    settleDue = true;
  }

  // ---------------------------------------------------------------- drawing

  const cardList = [], pileList = [], placed = [], single = [];
  // what a card is doing, for physics: in a paw, moved by the script, stood up to be read, or lying there
  const doing = (card, drawn) => drawn.held ? 'hand' : card.moving ? 'move' : drawn.tilt > 0.1 ? 'pin' : 'rest';
  const put = (card, drawn = card) => {
    if (phys) phys.card(card, drawn, doing(card, drawn), card.moving ? card.pitch : null);
    else cardList.push(drawn);
  };
  function redrawPieces(dt = 0) {
    cardList.length = 0;
    for (let i = 0; i < 4; i++) cardList.push({ ...deckPose(), y: TOP + 0.004 + i * 0.006, face: -1 });
    hole.forEach((h, seat) => h.forEach((c, k) => {
      if (!c) return;
      if (!view || seat !== view.you) return put(c);
      if (mine.gone || mine.hidden) return;
      const drawn = mine.pose ? mine.pose(k, c) : c;
      if (drawn) put(c, drawn);
    }));
    if (!phys) cardList.push(...mine.cards);           // thrown cards: with physics they are the real ones
    for (const c of board) if (c) put(c);
    for (const c of loose) put(c);

    pileList.length = 0;
    if (view) {
      for (let s = 0; s < 4; s++) {
        const me = s === view.you;
        const stack = shown.stack[s] - (me ? mine.hold + mine.protect : 0), bet = shown.bet[s] + (me ? mine.add : 0);
        if (stack > 0) pileList.push({ key: 'stack' + s, x: place(s).stack[0], y: TOP, raise: me ? mine.lift : 0, z: place(s).stack[1],
          value: stack, offset: me ? mine.riffle : null, moving: me && !!mine.riffle });
        if (bet > 0) pileList.push({ key: 'bet' + s, x: place(s).bet[0], y: TOP, z: place(s).bet[1], value: bet });
      }
      if (shown.pot > 0) pileList.push({ key: 'pot', x: POT[0], y: TOP, z: POT[1], value: shown.pot, high: 3, spots: POT_SPOTS });
      for (const p of flying) pileList.push(p);
      pileList.push(...mine.piles);
    }

    if (phys) {
      try {
        placed.length = single.length = 0;
        for (const { key, value, raise, moving, loose } of pileList) placed.push({ key, value, raise, moving, loose });
        placed.forEach((p, i) => { p.slots = pileSlots(pileList[i]); });
        placed.push({ key: 'button', button: true, moving: Math.abs(button.y - TOP) > 0.002,
          slots: [{ x: button.x, y: button.y + CHIP_H * 0.9, z: button.z, row: DEALER_ROW, turn: 0 }] });
        phys.run(dt, placed);
        phys.draw(cardList, single);
      } catch (error) {
        console.warn('Physics stopped:', error);
        phys = null;
        return redrawPieces();
      }
      chips.draw([], null, single);
    } else chips.draw(pileList, button);
    blindDiscs.forEach(b => b.mesh.position.set(b.x, b.y + CHIP_H * 0.9, b.z));
    cards.draw(cardList);
    dirty = false;
  }

  function updateGlows() {
    const pulse = 0.5 + 0.5 * Math.sin(clock * 3.2);
    // with the paws, a gold ring means "your paw is here": your own turn is said in words and by the timer
    turnRing.visible = shownTurn >= 0 && !(mine.manual && view && shownTurn === view.you);
    if (turnRing.visible) {
      const p = place(shownTurn).ring;
      turnRing.position.set(p[0], TOP + 0.0015, p[1]);
      turnRing.material.opacity = 0.6 + 0.4 * pulse;
      turnRing.scale.setScalar(1 + pulse * 0.06);
    }
    winDiscs.forEach((d, i) => {
      d.visible = i < winners.length;
      if (!d.visible) return;
      const p = place(winners[i]).ring;
      d.position.set(p[0], TOP + 0.001, p[1]);
      d.material.opacity = 0.65 + 0.35 * pulse;
    });
  }

  // ---------------------------------------------------------------- avatar creator

  const stage = new THREE.Group();
  stage.visible = false;
  scene.add(stage);
  const plinth = new THREE.Group();
  plinth.add(new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.36, 0.07, 40).translate(0, TOP - 0.037, 0),
    new THREE.MeshPhongMaterial({ map: wood, specular: 0x34261c, shininess: 55, emissive: 0x0c0705 })));
  plinth.add(new THREE.Mesh(new THREE.CircleGeometry(0.295, 40).rotateX(-Math.PI / 2).translate(0, TOP, 0),
    new THREE.MeshLambertMaterial({ color: 0x1f6b45, emissive: 0x07170f })));
  plinth.add(new THREE.Mesh(mergeGeometries([
    new THREE.TorusGeometry(0.33, 0.008, 6, 48).rotateX(Math.PI / 2).translate(0, TOP - 0.002, 0),
    new THREE.TorusGeometry(0.36, 0.006, 6, 48).rotateX(Math.PI / 2).translate(0, TOP - 0.07, 0)
  ]), brass));
  stage.add(plinth);
  const model = { holder: new THREE.Group(), puppet: null, key: '' };
  model.holder.position.set(0, TOP, 0);
  stage.add(model.holder);
  let spin = 0;

  // ---------------------------------------------------------------- loop

  let raf = 0, last = 0, due = 0;
  function step(dt) {
    clock += dt;
    runTweens();
    if (settleDue && clock >= queueEnd) { settleDue = false; settle(false); }
    if (mode === 'table') {
      aimCamera();
      if (mine.dealing && clock >= mine.dealing) mine.dealing = 0;
      if (frameHook && frameHook(dt)) dirty = true;
      if (dirty || phys?.busy()) redrawPieces(dt);
      updateGlows();
      for (const a of actors) if (a.puppet) a.puppet.update(dt);
      renderer.render(scene, camera);
    } else {
      spin += dt;
      model.holder.rotation.y = Math.sin(spin * 0.75) * 0.75;
      if (model.puppet) model.puppet.update(dt);
      renderer.render(scene, previewCamera);
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (now < due - 3) return;                          // 30 frames a second is plenty
    due = Math.max(due + 1000 / 30, now);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    step(dt);
  }

  // Back after the screen was off: the board and your cards are there at once, and the next news (what happened
  // meanwhile) is shown as it stands too, instead of being acted out card by card.
  let away = false, catchUp = 0;
  function resume() {
    if (!away || document.hidden) return;
    away = false;
    if (mode !== 'table' || !view) return;
    catchUp = performance.now() + 4000;
    settle(true);
  }

  function start() {
    if (raf || !running || document.hidden) return;
    last = due = performance.now();
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { away = true; stop(); }
    else { resume(); start(); }
  });
  step(0);
  start();
  // physics loads behind the first picture; until it is there the scripted motion stands, and if it cannot load it stays
  setTimeout(() => import('./physics.js')
    .then(async m => {
      phys = m.createStage(await m.createPhysics({ onImpact: impact }));
      dirty = true;
    })
    .catch(error => console.warn('No physics:', error.message)), 0);

  const v = new THREE.Vector3();
  return {
    setView,
    you: mine,
    // how many of the shared cards lie face up on the table, for words that must not come before them
    boardShown: () => board.reduce((n, c) => n + (c && !c.moving && c.flip < 0.1 ? 1 : 0), 0),
    // move the whole picture down (negative) or up: the flat screen needs different room in each control mode
    setLift(px) {
      camera.setViewOffset(600, 600, 0, px, 600, 600);
      dirty = true;
    },
    look(y, p) { yaw = y; pitch = p; },
    labels() {
      if (!view) return [];
      aimCamera();
      return view.seats.map(s => {
        // the far player's tag steps aside while the cards on their chest are face up
        const p = place(s.seat), turned = p.aside && s.cards && (!s.folded || s.shown);
        const [x, y, z] = turned ? p.aside : p.label;
        v.set(x, y, z).project(camera);
        const px = Math.round((v.x + 1) * 300), py = Math.round((1 - v.y) * 300);
        return {
          seat: s.seat, x: px, y: py,
          visible: mode === 'table' && s.seat !== view.you && v.z < 1 && px > 0 && px < 600 && py > 0 && py < 600
        };
      });
    },
    preview(avatar) {
      if (mode !== 'preview') { mode = 'preview'; spin = 0; }
      world.visible = false;
      stage.visible = true;
      const key = JSON.stringify(avatar);
      if (model.key !== key) { model.key = key; dress(model, avatar); }
      start();
    },
    table() {
      if (mode === 'table') return;
      mode = 'table';
      stage.visible = false;
      world.visible = true;
      dirty = true;
      if (view) settle(true);
    },
    setRunning(b) {
      running = !!b;
      if (!running) away = true;
      else resume();
      running ? start() : stop();
    },
    // for tests: cost of the last frame, and a way to move time on by hand
    info: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
      textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries, busy: tweens.length,
      physics: phys ? phys.stats() : null, piles: phys ? phys.check() : null }),
    advance(seconds) {
      for (let t = 0; t < seconds; t += 1 / 30) step(1 / 30);
    }
  };
}
