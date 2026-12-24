// The 3D world: table, lamp, chairs, puppets, cards and chips, and the animations between views.
// createScene() is the only export. See SPEC.md for the view format.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createCards, cardIndex, CARD_W, CARD_H } from './cards.js';
import { createCardWear } from './claws.js';
import { createChips, chipShadows, pileSlots, BUTTON_ROW, CHIP_R, CHIP_H } from './chipstacks.js';
import { createTable, createContactShadows } from './table.js';
import { createDealer } from './dealer.js';
import { createPuppetDriver } from './live.js';
import { createHabits } from './habits.js';
import { BOTS } from '../shared/catalog.js';
import { TABLE, MUCK_SPOT, BURN_SPOT, POT_SPOT, POT_LABEL, BOARD, BOARD_FRAME, VIEW, POT_PLATE, BET_PLATE, BET_RING, PRICE_PLATE, PLATE_GAP, PUPPET_SCALE, STACK_COLS, BET_COLS, POT_COLS, YOUR_COLS,
  DEALER_SCALE, YOUR_CARD, DOWN_CARD, SHOWN_CARD, YOUR_SHOWN, SHOWN_SPREAD, PILE_CAP, BUTTON_SCALE, seatPlaces, plateSize, copyBoxes, onTable, outlineOf } from './tableshape.js';
import { blindSeats } from './ui.js';
import { best, compare } from '../shared/poker.js';

const TOP = TABLE.top;                                // table top
const EYE = new THREE.Vector3(...VIEW.eye), AIM = new THREE.Vector3(...VIEW.aim);   // your chair (js/tableshape.js)
const FOV = VIEW.fov, LIFT = -VIEW.lift;              // LIFT below zero moves the picture down
// js/hands.js holds things `depth` metres ahead of your eyes, measured for a 56 degree view: in this narrower view
// they are held that much farther off, so that they look the same size
const HELD = Math.tan(THREE.MathUtils.degToRad(56 / 2)) / Math.tan(THREE.MathUtils.degToRad(FOV / 2));

// how much of the puppets' detail to keep (1 = all of it): nobody can tell across a table at 600 pixels
const DETAIL = { 6: 0.7, 9: 0.4 };
// Who sits where, counted from you (js/tableshape.js). The newer server seats 6 or 9; the one it replaces seats 4.
const PICK = { 4: [0, 1, 3, 5] };                      // four: one on each side and one across
function placesFor(count) {
  const all = seatPlaces(count);
  return PICK[count] ? PICK[count].map(i => all[i]) : all.slice(0, count);
}
const YOU = placesFor(6)[0];
const BOARD_SIZE = BOARD.size;                            // the shared cards are drawn big, so they read
const BOARD_Z = BOARD.z, BOARD_GAP = CARD_W * BOARD_SIZE + BOARD.gap, TILT = BOARD.tilt;   // ...and lean back toward your eyes
const POT = POT_SPOT, MUCK = MUCK_SPOT;
const LINE = [[-0.5, 0.735], [0, 0.735], [0.5, 0.735]];    // your betting line, as printed on the felt
const WIN_LIFT = 0.04, LOSE_DIM = 0.5;                    // the winning five stand up, the rest sink into the shade
const DEAL = 0.08;                                        // seconds between cards: a brisk casino pitch
// The end of a hand is a spotlight (js/ui.js drawSpot): how long it stays, in seconds. One pot, each of several, and a
// hand that everybody else folded. shared/room.js waits long enough for all of it before the next hand.
const SPOT_ONE = 3, SPOT_EACH = 2.5, SPOT_FOLDED = 1.8;
// All in: seconds between one hand and the next turning face up, and the word "Turn" or "River" before its card
const REVEAL = 0.5, WORD = { 4: 1.1, 5: 1.5 }, READ = 0.9;
const FOLDED_DIM = 0.5;                                   // how bright the puppet of a player who has folded is
// The others' own movements (js/live.js), in a puppet's own measure: how far one may reach and turn at this table
// without getting in anybody's way, where held cards are when the paws are not known, and how big they are drawn.
// At nine, those at the ends and next to them sit close to a name plate: there a head (antlers and all) hardly turns
// away from you or dips (REACH.tight).
const REACH = { x: 0.2, y: 0.25, z: 0.16, yaw: 0.45, pitch: 0.17, tight: { away: 0.06, down: 0.04 } };
const UNDER_A_PLATE = [2, 3, 6, 7];
const HOLDING = { x: 0, y: 0.17, z: 0.14, roll: 0 };
const HELD_SIZE = 0.43, HELD_TOP = 0.13;              // ...the highest paws go with cards in them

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

// Real chairs, one behind each of the others: a thick cushion on a walnut frame, four legs down to the floor with
// brass feet, a rail between them, and a padded back. Built about the sitter's spot, scaled from the table top.
function seatMatrix(p, scale) {
  return new THREE.Matrix4().makeRotationY(p.face).setPosition(p.at[0], 0, p.at[1])
    .multiply(new THREE.Matrix4().makeTranslation(0, TOP, 0)).multiply(new THREE.Matrix4().makeScale(scale, scale, scale))
    .multiply(new THREE.Matrix4().makeTranslation(0, -TOP, 0));
}
const roundedShape = (w, h, r) => {
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + r, -h / 2);
  s.lineTo(w / 2 - r, -h / 2); s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
  s.lineTo(w / 2, h / 2 - r); s.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
  s.lineTo(-w / 2 + r, h / 2); s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
  s.lineTo(-w / 2, -h / 2 + r); s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
  return s;
};

function buildChairs(places, scale, materials) {
  const parts = { wood: [], leather: [], brass: [] };
  const w = 0.50, h = 0.44, r = 0.11;
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(w / 2, 0);
  s.lineTo(w / 2, h - r);
  s.quadraticCurveTo(w / 2, h, w / 2 - r, h);
  s.quadraticCurveTo(0, h + 0.07, -w / 2 + r, h);
  s.quadraticCurveTo(-w / 2, h, -w / 2, h - r);
  s.closePath();
  const grown = (k, dy) => s.getPoints(4).map(p => new THREE.Vector2(p.x * k, (p.y - h / 2) * k + h / 2 + dy));
  const frame = new THREE.Shape(grown(1.16, 0.01));
  frame.holes.push(new THREE.Path(grown(0.97, 0.004)));
  const floor = 0;                                       // before the scaling: chairs stand as high as at a dining table
  const mine = [];                                       // each chair's points, for the overlap check

  for (const p of places.slice(1)) {
    const m = seatMatrix(p, scale), points = [];
    mine.push(points);
    const add = (list, g) => {
      const part = (g.index ? g.toNonIndexed() : g).applyMatrix4(m);
      points.push(part.attributes.position);
      list.push(part);
    };
    // the back
    add(parts.leather, new THREE.ExtrudeGeometry(s, {
      depth: 0.03, bevelThickness: 0.022, bevelSize: 0.018, bevelSegments: 1, curveSegments: 4
    }).translate(0, 0.66, -0.345));
    // in a walnut frame all round, proud of the leather in front and behind
    add(parts.wood, new THREE.ExtrudeGeometry(frame, { depth: 0.07, bevelThickness: 0.01, bevelSize: 0.008, bevelSegments: 1, curveSegments: 4 })
      .translate(0, 0.66, -0.365));
    for (const x of [-0.262, 0.262]) {
      add(parts.wood, new THREE.CylinderGeometry(0.022, 0.026, 0.76, 6, 1, true).translate(x, TOP + 0.02, -0.33));
      add(parts.brass, new THREE.SphereGeometry(0.033, 6, 4).translate(x, TOP + 0.41, -0.33));
    }
    // the seat cushion, puffed, on its frame
    add(parts.leather, new THREE.ExtrudeGeometry(roundedShape(0.47, 0.34, 0.09), {
      depth: 0.04, bevelThickness: 0.025, bevelSize: 0.022, bevelSegments: 2, curveSegments: 3
    }).rotateX(-Math.PI / 2).translate(0, TOP - 0.335, -0.16));
    add(parts.wood, new THREE.BoxGeometry(0.48, 0.045, 0.35).translate(0, TOP - 0.38, -0.16));
    // four legs to the floor, brass feet, and a rail for yours
    const top = TOP - 0.4, length = top - floor;
    for (const x of [-0.21, 0.21]) {
      for (const z of [-0.3, -0.02]) {
        add(parts.wood, new THREE.CylinderGeometry(0.026, 0.018, length, 6, 1, true).translate(x, floor + length / 2, z));
        add(parts.brass, new THREE.CylinderGeometry(0.022, 0.026, 0.035, 6, 1, true).translate(x, floor + 0.018, z));
      }
    }
    add(parts.wood, new THREE.CylinderGeometry(0.014, 0.014, 0.42, 6, 1, true).rotateZ(Math.PI / 2).translate(0, TOP - 0.56, -0.02));
  }
  const g = new THREE.Group();
  for (const key of ['wood', 'leather', 'brass']) g.add(new THREE.Mesh(mergeGeometries(parts[key]), materials[key]));
  g.userData.chairs = mine;
  return g;
}

// Hips and legs for whoever is sitting: on the cushion, knees under the table, shoes by the foot rail.
// One mesh for the whole table, in each one's own trousers.
// (lifted well out of the dark: on the glasses whatever is near black is simply not there)
const TROUSERS = ['#8a6c54', '#5a729c', '#85587a', '#a4804a', '#927450', '#56709a'];     // by outfit
function buildLegs(sitters, scale, material) {
  const parts = [], colour = new THREE.Color(), mine = [];
  for (const { seat, place, outfit } of sitters) {
    const m = seatMatrix(place, scale), points = [];
    mine.push({ seat, points });
    const add = (hex, g) => {
      const soft = g.index ? g.toNonIndexed() : g;
      colour.set(hex);
      const c = new Float32Array(soft.attributes.position.count * 3);
      for (let i = 0; i < c.length; i += 3) colour.toArray(c, i);
      soft.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
      soft.deleteAttribute('uv');
      parts.push(soft.applyMatrix4(m));
      points.push(soft.attributes.position);
    };
    const cloth = TROUSERS[outfit] || TROUSERS[0];
    add(cloth, new THREE.SphereGeometry(1, 10, 6).scale(0.17, 0.11, 0.125).translate(0, TOP - 0.17, -0.15));
    for (const x of [-0.088, 0.088]) {
      add(cloth, new THREE.CylinderGeometry(0.06, 0.074, 0.24, 8, 1, true).rotateX(Math.PI / 2).translate(x, TOP - 0.21, -0.02));
      add(cloth, new THREE.SphereGeometry(0.062, 7, 4).translate(x, TOP - 0.213, 0.1));
      add(cloth, new THREE.CylinderGeometry(0.056, 0.042, 0.34, 8, 1, true).translate(x * 1.1, TOP - 0.39, 0.108));
      add('#6e4a2c', new THREE.SphereGeometry(1, 7, 4).scale(0.056, 0.038, 0.086).translate(x * 1.1, TOP - 0.565, 0.135));
    }
  }
  if (!parts.length) return null;
  const mesh = new THREE.Mesh(mergeGeometries(parts), material);
  mesh.userData.legs = mine;
  return mesh;
}

// A warm light along the edges, as from a lamp behind, so that dark wood and cloth keep their outline on a
// see-through lens.
function rimLit(material, strength) {
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      {
        float edge = 1.0 - clamp(abs(dot(normalize(vViewPosition), normal)), 0.0, 1.0);
        outgoingLight += vec3(1.0, 0.56, 0.22) * (edge * edge * ${strength.toFixed(3)});
      }
      #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'rim-' + strength;
  return material;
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
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));   // sharp: one dot per dot of the display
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
  const lampLight = new THREE.PointLight(0xffbf74, 1.1, 4.5);
  lampLight.position.set(0, 1.7, -0.25);
  scene.add(hemi, key, rim, lampLight);

  // table world
  const world = new THREE.Group();
  scene.add(world);
  const wood = canvasTexture(512, 128, drawWood);
  wood.wrapS = THREE.RepeatWrapping;
  const leather = canvasTexture(256, 256, drawLeather);
  leather.wrapS = leather.wrapT = THREE.RepeatWrapping;
  leather.repeat.set(4.4, 4.4);
  const materials = {
    wood: rimLit(new THREE.MeshPhongMaterial({ map: wood, specular: 0x34261c, shininess: 55, emissive: 0x2e1a0c }), 0.22),
    leather: rimLit(new THREE.MeshPhongMaterial({ map: leather, specular: 0x3a1a14, shininess: 16, emissive: 0x24090a }), 0.14),
    brass: new THREE.MeshPhongMaterial({ color: 0xc69647, specular: 0xfff0c8, shininess: 55, emissive: 0x3a2708, side: THREE.DoubleSide }),
    trousers: rimLit(new THREE.MeshPhongMaterial({ vertexColors: true, specular: 0x1a140e, shininess: 8, emissive: 0x1a120c }), 0.2)
  };
  const table = createTable(), dealer = createDealer();
  dealer.group.scale.setScalar(DEALER_SCALE);            // small enough to sit clear of the seats beside him
  world.add(table.group, dealer.group);
  // a brass line round the shared cards' place, so that they are never read as part of anybody's hand
  const frameShape = roundedShape(BOARD_FRAME.x * 2, BOARD_FRAME.far + BOARD_FRAME.near, 0.045);
  frameShape.holes.push(roundedShape(BOARD_FRAME.x * 2 - 0.018, BOARD_FRAME.far + BOARD_FRAME.near - 0.018, 0.037));
  world.add(new THREE.Mesh(new THREE.ShapeGeometry(frameShape, 3).rotateX(-Math.PI / 2)
    .translate(0, TOP + 0.0012, BOARD_Z + (BOARD_FRAME.near - BOARD_FRAME.far) / 2),
    new THREE.MeshBasicMaterial({ color: 0xc99a46 })));
  table.ready.then(() => { dirty = true; });

  const cards = createCards(72), chips = createChips(900), shadows = createContactShadows(400);
  world.add(cards.mesh, chips.mesh, shadows.mesh);
  // While your paws have them, your two cards (those with `wear`) are drawn by a mesh of their own, cut finely
  // enough to bow, crease and show claw marks (js/claws.js). Only those two: it is many more triangles a card.
  let own = null, ownWear = null;
  const ownList = [], otherList = [];
  function drawCards(list) {
    if (mine.wear && !own) {
      own = createCards(2, { map: cards.mesh.material.map });
      ownWear = createCardWear(THREE, own, mine.wear, { w: CARD_W, h: CARD_H, cols: 6, rows: 6 });
      world.add(own.mesh);
    }
    ownList.length = otherList.length = 0;
    for (const c of list) (own && c.wear ? ownList : otherList).push(c);
    cards.draw(otherList);
    if (!own) return;
    own.draw(ownList);
    ownWear.apply(ownList);
  }

  // gold light on the felt: whose turn it is, and who won
  const flat = (w, h) => new THREE.PlaneGeometry(w, h).rotateX(-Math.PI / 2);
  const turnRing = new THREE.Mesh(flat(0.36, 0.3),
    goldMaterial(glowTexture([[0, 0], [0.55, 0.06], [0.7, 0.55], [0.76, 1], [0.82, 0.55], [1, 0]], '255,192,78')));
  turnRing.visible = false;
  world.add(turnRing);
  // your betting spot, on your turn: a brass ring on the felt, with the price in print under it (js/ui.js)
  const bidRing = new THREE.Mesh(new THREE.RingGeometry(BET_RING - 0.008, BET_RING, 40).rotateX(-Math.PI / 2)
    .translate(YOU.bet[0], TOP + 0.0016, YOU.bet[1]), new THREE.MeshBasicMaterial({ color: 0xffd071 }));
  bidRing.visible = false;
  world.add(bidRing);
  // round table buttons for the blinds, made like the dealer's: an ivory disc, a coloured ring, walnut letters
  const blindDiscs = [['SMALL', '#31477d'], ['BIG', '#b3202e']].map(([text, ring]) => {
    const face = canvasTexture(128, 128, g => {
      g.fillStyle = '#f1e7ce'; g.fillRect(0, 0, 128, 128);
      g.strokeStyle = ring; g.lineWidth = 12; g.beginPath(); g.arc(64, 64, 54, 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#3a2113'; g.font = '900 31px Arial Narrow, Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(text, 64, 50, 92);
      g.fillText('BLIND', 64, 82, 92);
    });
    const geo = new THREE.CylinderGeometry(CHIP_R * BUTTON_SCALE, CHIP_R * BUTTON_SCALE, CHIP_H * 1.6, 24);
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
  const winDiscs = Array.from({ length: 9 }, () => {
    const d = new THREE.Mesh(flat(0.44, 0.36), goldMaterial(discMap, 0.8));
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
  loadImage('assets/textures/wood.jpg').then(i => i && redraw(wood, drawWood, i));
  loadImage('assets/textures/cardback.jpg').then(i => { if (i) { cards.setBack(i); dirty = true; } });

  // ---------------------------------------------------------------- state on screen

  let view = null, lastN = 0, mode = 'table', running = true;
  let clock = 0, queueEnd = 0, settleDue = false, dirty = true, shownTurn = -1;
  const tweens = [];
  const hole = [];                                                       // by seat
  const board = [null, null, null, null, null];
  const loose = new Set();                                               // cards on their way out
  const flying = new Set();                                              // chip piles in the air
  const shown = { stack: [], bet: [], pot: 0 };
  let winners = [], burnt = [], allIn = false, winning = null;   // winning: the faces of the winning five
  let dealtHand = -1;                                       // the number of the hand whose two cards lie before you
  let shownHand = -1;                                       // the number of the hand the picture is showing
  let spotlight = null, street = null, flatHook = null;     // what the flat screen says about the picture (flat())
  const button = { x: 0, y: TOP, z: POT[1], seat: -1 };

  // the table's size comes from the view: 6 or 9 seats
  let count = 0, PLACES = [], chairs = null, legs = null, legsKey = '';
  const rel = seat => (seat - (view ? view.you : 0) + count) % count;
  const place = seat => PLACES[rel(seat)];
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
      yaw: p.face + side * 0.17, tilt: 0, flip: Math.PI, s: mine ? YOUR_CARD : DOWN_CARD, dim: 1
    };
  };
  // Once the winner is announced: the five cards that made the winning hand stand up with a gold edge, the other
  // shared and turned-up cards go dim.
  const marked = (pose, face) => {
    if (!winning) return { ...pose, glow: 0 };
    if (!winning.has(face)) return { ...pose, dim: LOSE_DIM, glow: 0 };
    return { ...pose, y: pose.y + WIN_LIFT, glow: 1 };
  };
  const upPose = (seat, k) => {
    const p = place(seat), side = k ? 1 : -1, size = rel(seat) === 0 ? YOUR_SHOWN : SHOWN_CARD;
    // tipped up just off the felt, in front of its owner, the right hand card a hair over the left
    return marked({ x: p.show[0] + side * SHOWN_SPREAD * size, y: TOP + 0.02 + CARD_H * size / 2 * Math.sin(TILT) + k * 0.0016,
      z: p.show[1], yaw: 0, tilt: TILT, flip: 0, s: size, dim: 1 }, view ? faceOf(view.seats[seat], k) : -1);
  };
  const boardPose = i => marked({
    x: (i - 2) * BOARD_GAP, y: TOP + 0.004 + CARD_H * BOARD_SIZE / 2 * Math.sin(TILT), z: BOARD_Z,
    yaw: 0, tilt: TILT, flip: 0, s: BOARD_SIZE, dim: 1
  }, view && view.board[i] ? cardIndex(view.board[i]) : -1);
  // the deck is in the dealer's flipper; `from` is where a card leaves it
  const deckSpot = new THREE.Vector3();
  const deckPose = (from = dealer.deck(deckSpot)) =>
    ({ x: from.x, y: from.y, z: from.z, yaw: -0.2, tilt: 0, flip: Math.PI, s: 0.7, dim: 1 });
  const muckPose = () => ({ x: MUCK[0] + (Math.random() - 0.5) * 0.05, y: TOP + 0.004, z: MUCK[1] + (Math.random() - 0.5) * 0.04,
    yaw: -0.3 + (Math.random() - 0.5) * 1.1, tilt: 0, flip: Math.PI, s: 0.55, dim: 0.66 });
  // burnt cards lie crosswise beside the muck, each on the last
  const burnPose = n => ({ x: BURN_SPOT[0], y: TOP + 0.004 + n * 0.0022, z: BURN_SPOT[1],
    yaw: Math.PI / 2 + n * 0.16 - 0.12, tilt: 0, flip: Math.PI, s: 0.55, dim: 0.66 });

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
    // the muck has chips on both sides and the shared cards in front of it: cards fly over and drop onto the pile
    const over = seat !== undefined, far = Math.hypot(card.x - to.x, card.z - to.z);
    const dur = over ? 0.3 + far * 0.16 : 0.3;
    move(card, to, delay, dur, over ? 0.1 + far * 0.14 : 0.05);
    later(delay + dur + 0.04, 0, () => {
      if (seat !== undefined) phys?.toss(card, to, seat);  // and there it stays, until the next hand
      loose.delete(card);
    });
  }

  // chips fly from one pile to another
  let flights = 0;
  // said: the amount travels with them in print
  function throwChips(value, from, to, delay, dur, take, give, said = false) {
    later(delay, dur, () => {
      take();
      const pile = { key: 'fly' + flights++, kind: 'bet', cap: PILE_CAP.bet, moving: true, x: from[0], y: TOP, z: from[1], value, said };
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
      for (let s = 0; s < count; s++) {
        const v = shown.bet[s];
        if (!v) continue;
        any = true;
        throwChips(v, place(s).bet, POT, 0, 0.34, () => { shown.bet[s] = 0; }, () => { shown.pot += v; }, true);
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
    bid: false,        // your turn: the ring at your betting spot is lit
    rake: 0,           // your winnings, still in the middle until you pull them in
    get physical() { return !!phys; },
    // your paws threw your cards in
    toss(slide) {
      // forward, past your line: the dealer's muck is too far to reach, with the shared cards in the way
      physically(world => view && hole[view.you].forEach((c, k) => {
        if (c) world.toss(c, { x: (k ? -1 : 1) * 0.035, y: TOP + 0.003, z: 0.62 + k * 0.012 }, view.you, slide ? 2 : 16);
      }));
      dirty = true;
    },
    knock(x, z) { physically(world => world.knock({ x, y: TOP, z })); dirty = true; },
    paw(k, at) { physically(world => world.paw(k, at)); },
    dealing: 0,        // your deal: the time the cards leave the deck by themselves
    wear: null,        // what has happened to your two cards (js/claws.js createWear), while your paws have them
    piles: [],         // more chip piles to draw
    cards: [],         // more cards to draw
    spots: { top: TOP, ...YOU, pot: POT, muck: MUCK, deck: [dealer.deck().x, dealer.deck().z], line: LINE,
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
      return out.multiplyScalar(depth * HELD / ahead).add(camera.position);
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

  const actors = [];                                        // by seat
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

  async function dress(a, spec, detail = 1) {
    const want = a.key;
    try {
      const puppet = await avatarModule.buildAvatar(spec, { detail });
      if (a.key !== want) { puppet.dispose(); return; }
      dropPuppet(a);
      a.puppet = puppet;
      a.built = want;
      puppet.group.scale.setScalar(a.size || 1);
      a.holder.add(puppet.group);
      // how high their head and hat reach on the screen as they sit down: some name plates stand just over it
      a.headTop = null;
      a.head = spec.head | 0;
      if (actors.includes(a)) {
        aimCamera();
        const head = puppet.group.children[0].children.find(c => c.isGroup);
        a.headTop = around(shapePoints(head))?.y ?? null;
        dirty = true;
      }
      if (a.shaded) shadeSeat(actors.indexOf(a), true);
    } catch (e) {
      console.warn('avatar failed to build', e);
    }
  }

  // a table of another size: other places, chairs and puppets
  function layout(n) {
    if (n === count) return;
    count = n;
    PLACES = placesFor(n);
    const size = n > 6 ? 9 : 6;
    if (chairs) {
      world.remove(chairs);
      chairs.children.forEach(c => c.geometry.dispose());
    }
    chairs = buildChairs(PLACES, PUPPET_SCALE[size], materials);
    world.add(chairs);
    for (const a of actors.splice(n)) { a.key = ''; dropPuppet(a); world.remove(a.holder); }
    while (actors.length < n) {
      const holder = new THREE.Group();
      world.add(holder);
      actors.push({ holder, puppet: null, key: '', size: 1, driver: null, lift: 0, bend: 0, waveUntil: 0,
        hold: { ...HOLDING }, q: [new THREE.Quaternion(), new THREE.Quaternion()] });
    }
    actors.forEach(a => { a.size = PUPPET_SCALE[size]; a.puppet?.group.scale.setScalar(a.size); });
    hole.length = 0;
    for (let i = 0; i < n; i++) hole.push([null, null]);
    shown.stack = Array(n).fill(0);
    shown.bet = Array(n).fill(0);
    shown.pot = 0;
    burnt = [];
    winners = [];
  }

  // Somebody who has folded sits in the shade: the same materials, darker, made once for all of them.
  const dark = new Map();
  function darker(m) {
    let d = dark.get(m);
    if (!d) {
      d = m.clone();
      d.onBeforeCompile = m.onBeforeCompile;               // clone() leaves these two out
      d.customProgramCacheKey = m.customProgramCacheKey;
      d.color?.multiplyScalar(FOLDED_DIM);
      d.emissive?.multiplyScalar(FOLDED_DIM);
      dark.set(m, d);
    }
    return d;
  }
  function shadeSeat(seat, on) {
    const a = actors[seat];
    if (!a) return;
    a.shaded = on;
    if (!a.puppet || (a.shadedBy === a.puppet && a.isShaded === on)) return;
    a.shadedBy = a.puppet;
    a.isShaded = on;
    a.puppet.group.traverse(o => {
      if (!o.isMesh || o.name === 'shadow') return;
      const lit = o.userData.lit ||= o.material;
      o.material = !on ? lit : Array.isArray(lit) ? lit.map(darker) : darker(lit);
    });
    dirty = true;
  }

  // hips and legs follow who is in the chairs
  function seatLegs() {
    const sitters = view.seats.filter(s => s.seat !== view.you && s.avatar)
      .map(s => ({ seat: s.seat, place: place(s.seat), outfit: s.avatar.outfit | 0 }));
    const key = count + JSON.stringify(sitters.map(x => [x.place.at, x.outfit]));
    if (key === legsKey) return;
    legsKey = key;
    if (legs) { world.remove(legs); legs.geometry.dispose(); }
    legs = buildLegs(sitters, PUPPET_SCALE[count > 6 ? 9 : 6], materials.trousers);
    if (legs) world.add(legs);
  }

  function seatPuppets() {
    seatLegs();
    const detail = DETAIL[count > 6 ? 9 : 6];
    view.seats.forEach(s => {
      const a = actors[s.seat];
      const wanted = s.seat !== view.you && s.avatar ? JSON.stringify(s.avatar) + detail : '';
      const p = place(s.seat);
      a.holder.position.set(p.at[0], TOP, p.at[1]);
      a.holder.rotation.y = p.face;
      if (a.key === wanted) return;
      a.key = wanted;
      if (!wanted) dropPuppet(a);
      else dress(a, s.avatar, detail);
    });
  }

  // ---------------------------------------------------------------- the others' own movements
  // setMotion(fn): fn(seat) gives the pose of the person in that chair, or null when there is none. Their puppet's
  // head and paws move with it, and their two cards rise into their paws and wave: backs only, never faces.

  let motion = null;
  const Q = THREE.Quaternion, UP = new THREE.Vector3(0, 1, 0), RIGHT = new THREE.Vector3(1, 0, 0), OUT = new THREE.Vector3(0, 0, 1);
  const turned = new Q(), upright = new Q();
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function within(pose, seat) {
    const { head } = pose, right = rel(seat) > count / 2, tight = count > 6 && UNDER_A_PLATE.includes(rel(seat));
    const away = tight ? REACH.tight.away : REACH.yaw;
    return {
      head: head && { yaw: clamp(head.yaw, right ? -away : -REACH.yaw, right ? REACH.yaw : away),
        pitch: clamp(head.pitch, -(tight ? REACH.tight.down : REACH.pitch), REACH.pitch) },
      paws: [0, 1].map(i => {
        const p = pose.paws?.[i], top = lerp(REACH.y, HELD_TOP, clamp01(pose.cards?.lift || 0));
        return p && { ...p, x: clamp(p.x, -REACH.x, REACH.x), y: clamp(p.y, 0.06, top), z: clamp(p.z, -0.02, REACH.z) };
      })
    };
  }

  // a wave that only reached us as a word (the slow copy through the server): act it out
  function waving(pose) {
    const swing = Math.sin(clock * 11);
    // one arm, as players have: the one that was last seen moving, else their right
    const i = pose?.paws?.[0] && !pose.paws[1] ? 0 : 1, side = i ? -1 : 1, paws = [null, null];
    paws[i] = { x: side * 0.035 + swing * 0.08, y: 0.18 + Math.abs(swing) * 0.03, z: 0.14,
      rx: -0.6, ry: -side * 0.35, rz: swing * 0.45, grip: 0.6 };
    return { head: pose?.head, paws, cards: { lift: 1, bend: 0 } };
  }

  const driverOf = a => a.driver?.puppet === a.puppet ? a.driver
    : a.driver = { puppet: a.puppet, ...createPuppetDriver(a.puppet) };

  function moveThem(dt) {
    const near = 1 - Math.exp(-dt * 12);
    actors.forEach((a, seat) => {
      if (!a.puppet) { a.lift = a.bend = 0; return; }
      let pose = motion?.(seat) || null;
      if (a.waveUntil > clock) pose = waving(pose);
      if (pose && !pose.head && !pose.paws?.some(Boolean) && !pose.cards) pose = null;
      const shaped = pose && within(pose, seat);
      if (shaped) driverOf(a).apply(shaped);
      else if (a.driver?.puppet === a.puppet) a.driver.apply(null);
      // their own paws beat the long "thinking" habit of a computer player
      if (shaped?.paws.some(Boolean) && a.puppet.anim?.action?.name === 'think') a.puppet.play('idle');

      const was = a.lift + a.bend;
      a.lift += ((pose?.cards?.lift || 0) - a.lift) * near;
      a.bend += ((pose?.cards?.bend || 0) - a.bend) * near;
      if (a.lift < 0.004) a.lift = 0;
      if (a.bend < 0.004) a.bend = 0;
      const [l, r] = shaped?.paws || [];
      if (l || r) {                                        // held cards go where the paw (or both) is
        const u = l || r, v = r || l;
        Object.assign(a.hold, { x: clamp((u.x + v.x) / 2, -0.1, 0.1), y: (u.y + v.y) / 2, z: (u.z + v.z) / 2,
          roll: clamp((u.rz + v.rz) / 2, -0.7, 0.7) });
      }
      if (was || a.lift || a.bend) dirty = true;
    });
  }

  // One of their cards, on its way from the felt into their paws, where it stands up with its back to the table.
  // Only a card lying face down: a hand that has been turned up stays where the rules put it.
  function theirCard(seat, k, card) {
    const a = actors[seat];
    if (!a || !(a.lift || a.bend) || card.moving || card.tilt > 0.01 || !(card.flip > 3)) return card;
    const p = place(seat), side = k ? 1 : -1, c = Math.cos(p.face), s = Math.sin(p.face), t = ease(clamp01(a.lift));
    const x = a.hold.x + side * 0.038, y = Math.min(a.hold.y, HELD_TOP) - 0.018, z = a.hold.z + 0.036;
    const q = a.q[k];
    q.setFromAxisAngle(UP, card.yaw).multiply(turned.setFromAxisAngle(RIGHT, -Math.PI / 2)).multiply(turned.setFromAxisAngle(UP, Math.PI));
    if (t > 0) {
      upright.setFromAxisAngle(UP, p.face).multiply(turned.setFromAxisAngle(RIGHT, 1.15 - Math.PI / 2))
        .multiply(turned.setFromAxisAngle(UP, Math.PI)).multiply(turned.setFromAxisAngle(OUT, side * 0.16 + a.hold.roll));
      q.slerp(upright, t);
    }
    return {
      ...card, face: -1, q, theirs: true, lifted: t > 0.05,
      x: lerp(card.x, p.at[0] + a.size * (x * c + z * s), t),
      y: lerp(card.y, TOP + a.size * y, t) + Math.sin(Math.PI * t) * 0.06 + a.bend * 0.006,
      z: lerp(card.z, p.at[1] + a.size * (z * c - x * s), t),
      s: lerp(card.s, HELD_SIZE, t), bend: a.bend * 2.4 * (1 - t) + 0.1 * t
    };
  }

  // ---------------------------------------------------------------- the computer players' habits (js/habits.js)

  // Only for the eyes: nothing here reaches the rules or the network. A practice view says what kind of hand each has
  // (view.tells); without that (online) they only have their idle habits. None during the lesson.
  const habits = createHabits({ now: () => clock * 1000 });
  const HABIT_WAIT = 6;            // a moment that could not be acted on within this long has passed
  let habitsOn = true, habitAt = 0, habitFrom = 0, dealUntil = 0, moments = [];
  const habitLog = [];
  const botOf = s => s?.bot ? BOTS.find(b => b.name === s.name)?.id : undefined;
  const moment = (seat, when) => {
    if (botOf(view.seats[seat])) moments.push({ seat, when, bucket: view.tells?.[seat], until: clock + HABIT_WAIT });
  };

  // the moments in the news: a bet or a raise, and how the hand ended for those who stayed in
  function noteHabits(events) {
    if (!view.tells) return;
    for (const e of events) {
      if (e.type === 'bet' && e.move !== 'call') moment(e.seat, 'afterBet');
      else if (e.type === 'win') {
        for (const s of view.seats) if (s.inHand && !s.folded) moment(s.seat, e.seats.includes(s.seat) ? 'afterWin' : 'afterLoss');
      }
    }
  }

  // in the middle of something of its own: the long think is the only thing a habit may break into
  const occupied = a => a.waveUntil > clock || (!!a.puppet.anim?.action && a.puppet.anim.action.name !== 'think');

  function tryHabit(seat, when, bucket, busy) {
    const a = actors[seat], s = view.seats[seat], bot = botOf(s);
    if (!bot || !a?.puppet || occupied(a)) return;
    const out = s.sittingOut || s.out || (view.phase !== 'waiting' && !s.inHand);
    const got = habits.next({ bot, seat: { seat, folded: s.folded, sittingOut: out }, when, bucket, busy });
    if (!got) return;
    api.gesture(seat, got.motion);
    a.rethink = true;
    habitLog.push({ at: clock, seat, bot, when, motion: got.motion, folded: s.folded, busy });
    if (habitLog.length > 2000) habitLog.shift();
  }

  function liveHabits() {
    if (!view || view.lesson) return;
    // the thinking goes on after a habit that broke into it
    actors.forEach((a, seat) => {
      if (!a.rethink || !a.puppet || a.puppet.anim?.action || a.waveUntil > clock) return;
      a.rethink = false;
      if (shownTurn === seat && playing()) a.puppet.play('think');
    });
    if (!habitsOn) return;
    // not while cards are being dealt, during an all-in's run-out, or from the end of a hand until its winner has been shown
    const busy = clock < dealUntil || !!spotlight || (allIn && playing()) || (view.phase === 'done' && clock < queueEnd);
    const turn = playing() && view.turn !== view.you ? view.turn : -1;
    if (view.tells && turn >= 0 && habitFrom !== view.turnNo) {
      if (!busy) { habitFrom = view.turnNo; tryHabit(turn, 'thinking', view.tells?.[turn], busy); }
    }
    moments = moments.filter(m => {
      if (clock > m.until) return false;
      if (busy || !actors[m.seat]?.puppet || occupied(actors[m.seat])) return true;
      tryHabit(m.seat, m.when, m.bucket, busy);
      return false;
    });
    if (clock < habitAt) return;
    habitAt = clock + 1;
    // starting somewhere else each time, so the first chairs do not get every turn at the table
    const from = Math.floor(Math.random() * count);
    for (let i = 0; i < count; i++) {
      const seat = (from + i) % count;
      if (seat !== turn && seat !== view.you) tryHabit(seat, 'idle', view.tells?.[seat], busy);
    }
  }

  // ---------------------------------------------------------------- settle: make the screen match the view

  const live = s => view.phase !== 'waiting' && s.hasCards && (!s.folded || !!s.shown);
  const showdown = () => view.phase === 'done' && !!(view.result && view.result.hand);
  const faceUp = s => !!s.cards && (s.seat !== view.you || showdown() || !!s.shown);
  const faceOf = (s, k) => s.cards && s.cards[k] ? cardIndex(s.cards[k]) : -1;
  const playing = () => view.phase !== 'waiting' && view.phase !== 'done';

  // The best five of a seat's two cards and the five shared ones: {score, five}, or null when they are not all to be seen.
  function bestFive(seat) {
    const two = view.seats[seat]?.cards;
    if (!two || view.board.length < 5) return null;
    const seven = [...two, ...view.board];
    let top = null, five = null;
    for (let a = 0; a < 7; a++) {
      for (let b = a + 1; b < 7; b++) {
        const pick = seven.filter((_, i) => i !== a && i !== b), score = best(pick);
        if (!top || compare(score, top) > 0) { top = score; five = pick; }
      }
    }
    return { score: top, five };
  }
  // The faces of the winning five of each of these winners (left out: of everybody who won anything), at a showdown.
  function winningCards(seats) {
    const r = view.result;
    if (view.phase !== 'done' || !r || !r.hand) return null;
    const used = new Set();
    for (const seat of seats || r.seats) bestFive(seat)?.five.forEach(c => used.add(cardIndex(c)));
    return used.size ? used : null;
  }
  // light up the winning five on the cards already lying there
  function showWinning(seats) {
    winning = winningCards(seats);
    board.forEach((c, i) => c && view.board[i] && fit(board, i, boardPose(i), cardIndex(view.board[i]), false));
    for (const s of view.seats) {
      if (live(s) && faceUp(s)) hole[s.seat].forEach((c, k) => c && fit(hole[s.seat], k, upPose(s.seat, k), faceOf(s, k), false));
    }
  }

  function fit(holder, i, target, face, instant) {
    let card = holder[i];
    if (!target) { holder[i] = null; return; }
    if (!card || instant) { holder[i] = { ...target, face }; return; }
    if (face >= 0 || target.flip > 0) card.face = face;
    card.glow = target.glow;
    if (differs(card, target) && !card.moving) move(card, target, 0, 0.25);
  }

  function settle(instant) {
    winning = winningCards();                              // the queue is done, or we have jumped to the present
    if (instant) {
      tweens.length = 0; loose.clear(); flying.clear(); queueEnd = clock; settleDue = false;
      actors.forEach(a => a.holder.scale.setScalar(1));
      button.y = TOP;
      blindDiscs.forEach(b => { b.y = TOP; });
      mine.rake = mine.dealing = 0;
      dealtHand = shownHand = view.handNumber;
      spotlight = street = null;
      // (is this hand an all-in that is dealt out face up? Not what the last hand the picture played was)
      const events = view.events || [];
      allIn = events.slice(events.findLastIndex(e => e.type === 'hand') + 1).some(e => e.type === 'show' && e.reason === 'allin');
      phys?.reset();
      dealer.reset();
      // one card was burnt before the flop, the turn and the river
      burnt = view.phase === 'waiting' ? [] : Array.from({ length: Math.max(0, view.board.length - 2) }, (_, i) => ({ ...burnPose(i), face: -1 }));
    }
    // the street's bets are in the pot already, though the players' own numbers stand until the next cards
    const last = view.events?.findLast(e => ['gather', 'hand', 'board', 'blind', 'ante', 'bet'].includes(e.type));
    const pulledIn = last?.type === 'gather';
    for (const s of view.seats) {
      const has = live(s);
      for (let k = 0; k < 2; k++) {
        const up = has && faceUp(s);
        fit(hole[s.seat], k, has ? (up ? upPose(s.seat, k) : downPose(s.seat, k)) : null, faceOf(s, k), instant);
      }
      shown.stack[s.seat] = s.seat === view.you ? Math.max(0, s.chips - mine.rake) : s.chips;
      shown.bet[s.seat] = view.phase === 'done' || pulledIn ? 0 : s.bet;
    }
    // the view has caught up with what your paws did
    const me = view.seats[view.you];
    if (mine.hold && me.chips !== mine.before) mine.hold = mine.add = 0;
    if (!me.hasCards || me.shown || (instant && !me.folded)) mine.gone = false;
    for (let i = 0; i < 5; i++) {
      const c = view.phase === 'waiting' ? null : view.board[i];
      fit(board, i, c ? boardPose(i) : null, c ? cardIndex(c) : -1, instant);
    }
    const bets = view.seats.reduce((t, s) => t + (view.phase === 'done' || pulledIn ? 0 : s.bet), 0);
    shown.pot = view.phase === 'done' || view.phase === 'waiting' ? 0 : Math.max(0, view.pot - bets);
    winners = view.phase === 'done' && view.result ? view.result.seats : [];
    moveButton(view.dealer, instant ? 0 : 0.35);
    moveBlinds(instant ? 0 : 0.35);

    view.seats.forEach(s => shadeSeat(s.seat, view.phase !== 'waiting' && (s.folded || !s.inHand) && !s.shown));

    const turn = playing() ? view.turn : -1;
    if (turn !== shownTurn && !instant && turn >= 0) {
      if (turn === view.you) { sfx('turn'); call('youraction'); }
      else if (!actors[turn]?.rethink) act(turn, 'think');       // (a habit of its own first: the think follows it)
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
      const p = place(seat), shared = seat === view.dealer ? 0.095 : 0;    // one step towards the middle
      const to = [p.button[0] + Math.sin(p.face) * shared, p.button[1] + Math.cos(p.face) * shared];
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

  // where things are, for the dealer
  const spot = ([x, z]) => ({ x, z });
  const where = {
    cards: seat => [downPose(seat, 0), downPose(seat, 1)],
    bet: seat => spot(place(seat).bet),
    stack: seat => spot(place(seat).stack),
    button: seat => spot(place(seat).button),
    board: i => boardPose(i),
    pot: spot(POT),
    loose: () => [...hole.flat(), ...board].filter(Boolean).slice(0, 3).map(c => ({ x: c.x, z: c.z }))
  };

  // a share of the pot goes to a seat, `at` seconds from now
  function payOut(seat, share, at, dur) {
    if (seat === view.you && mine.manual) {
      // your pot waits in the middle for you to rake it in
      later(at + dur, 0, () => { mine.rake += share; shown.pot = Math.max(0, shown.pot - share); });
      return;
    }
    throwChips(share, POT, place(seat).stack, at, dur,
      () => { shown.pot = Math.max(0, shown.pot - share); },
      () => { shown.stack[seat] += share; land('chips'); });
  }

  // a player's cards go into the muck
  function throwIn(seat, thrown) {
    hole[seat].forEach((c, k) => {
      if (!c) return;
      if (!thrown) discard(c, k * 0.04, muckPose(), seat);
      hole[seat][k] = null;
    });
  }

  // Cards as a player lays them out: pairs and more first, then high to low.
  const inOrder = five => {
    const many = c => five.filter(x => x.r === c.r).length, low = five.some(c => c.r === 14) && five.some(c => c.r === 5) && five.every(c => many(c) === 1) &&
      five.every(c => c.r === 14 || c.r <= 5);              // the ace is the one in A 2 3 4 5
    const rank = c => low && c.r === 14 ? 1 : c.r;
    return [...five].sort((a, b) => many(b) - many(a) || rank(b) - rank(a) || a.s - b.s);
  };
  // Somebody has won: the dealer says so, the winners are glad and the others are not.
  function cheer(ev) {
    if (ev.seats.length > 1) call('split');
    else {
      if (ev.hand) call(ev.hand);
      call('wins', ev.amount);
    }
    dealer.shuffle(1.2);                                    // ready for the next hand before it is due
    for (const seat of ev.seats) {
      act(seat, 'win');
      if (seat !== view.you) say(seat, 'win');
    }
    const me = view.seats[view.you];
    if (ev.seats.includes(view.you)) sfx('win');
    else if (ev.hand && !me.folded && me.inHand) sfx('lose');
    // the others who saw it to the end take it badly
    for (const seat of view.seats) {
      if (ev.hand && !ev.seats.includes(seat.seat) && seat.inHand && !seat.folded) act(seat.seat, 'lose');
    }
  }

  // Schedules one event at `t` seconds from now and returns how long it holds up the next one.
  function animate(ev, t, batch) {
    const s = ev.seat === undefined ? null : view.seats[ev.seat];
    const other = ev.seat !== view.you;
    const chance = p => (ev.n * 0.618) % 1 < p;
    switch (ev.type) {
      case 'hand': {
        // (set here and not when the hand begins on screen: an all-in that is heard of before then sets it again, and
        // the cards after it are planned by it)
        allIn = false;
        later(t, 0, () => {
          let i = 0;
          dealer.muck(where.loose());
          phys?.gather(deckPose());
          for (const holder of [...hole, board, burnt]) {
            holder.forEach((c, k) => { if (c) { c.glow = 0; discard(c, i++ * 0.02, deckPose()); holder[k] = null; } });
          }
          burnt = [];
          winners = [];
          winning = null;
          shownHand = ev.number;
          shownTurn = -1;
          spotlight = street = null;
          actors.forEach((a, seat) => shadeSeat(seat, !view.seats[seat].inHand));
          shown.pot = 0;
          shown.bet.fill(0);
          mine.gone = false;
          mine.hold = mine.add = mine.protect = mine.rake = 0;
          // stacks as they were before the blinds of this hand
          for (const seat of view.seats) {
            shown.stack[seat.seat] = seat.chips + batch.reduce((sum, e) =>
              sum + (e.n > ev.n && e.seat === seat.seat && ['blind', 'ante', 'bet'].includes(e.type) ? e.amount : 0), 0);
          }
          moveButton(ev.dealer, 0.4);
        });
        return 0.45;                                       // the old cards go back
      }
      case 'blind':
      case 'bet': {
        const value = ev.amount;
        later(t, 0, () => {
          const byHand = !other && mine.hold > 0;          // your paws have already pushed these in
          if (ev.type === 'blind') { land('chip'); moveBlinds(0.35); }
          else {
            act(ev.seat, 'bet');
            dealer.handle(ev, where);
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
        return ev.type === 'blind' ? 0.1 : 0.5;
      }
      case 'ante':                                         // the big blind pays it, straight into the middle
        later(t, 0, () => {
          throwChips(ev.amount, place(ev.seat).stack, POT, 0, 0.34,
            () => { shown.stack[ev.seat] = Math.max(0, shown.stack[ev.seat] - ev.amount); },
            () => { shown.pot += ev.amount; });
        });
        return 0.2;
      case 'refund':                                       // the part of a bet nobody matched goes back
        later(t, 0, () => {
          throwChips(ev.amount, place(ev.seat).bet, place(ev.seat).stack, 0, 0.32,
            () => { shown.bet[ev.seat] = Math.max(0, shown.bet[ev.seat] - ev.amount); },
            () => { shown.stack[ev.seat] += ev.amount; });
        });
        return 0.35;
      case 'gather': {                                     // the dealer pulls the bets into the pot
        const bets = ev.bets.map(b => b.seat);
        later(t, 0, () => {
          dealer.gather(bets.filter((_, i) => i % Math.ceil(bets.length / 3) === 0).map(where.bet), where.pot);
          let any = false;
          bets.forEach((seat, i) => {
            later(0.12 + i * 0.03, 0, () => {
              const v = shown.bet[seat];
              if (!v) return;
              throwChips(v, place(seat).bet, POT, 0, 0.34, () => { shown.bet[seat] = 0; }, () => { shown.pot += v; }, true);
              if (!any) { any = true; land('chips'); }
            });
          });
        });
        return 0.6 + bets.length * 0.03;
      }
      case 'check':
        later(t, 0, () => {
          act(ev.seat, 'check');
          dealer.handle(ev, where);
          call('check');
          if (other && chance(0.6)) say(ev.seat, 'check');
        });
        return 0.4;
      case 'fold':
        later(t, 0, () => {
          act(ev.seat, 'fold');
          dealer.handle(ev, where);
          call('fold');
          if (other && chance(0.6)) say(ev.seat, 'fold');
          const thrown = !other && mine.gone;               // your paws have already thrown them in
          if (!thrown) land('deal');
          throwIn(ev.seat, thrown);
          shadeSeat(ev.seat, other);
        });
        return 0.4;
      case 'muck':                                          // a beaten hand, thrown in unseen
        later(t, 0, () => { land('deal'); throwIn(ev.seat, !other && mine.gone); });
        return 0.35;
      case 'deal': {
        // one card at a time, twice round, from the left of the button
        const order = ev.order || [...ev.seats].sort((a, b) =>
          ((a - view.dealer - 1 + count) % count) - ((b - view.dealer - 1 + count) % count));
        later(t, 0, () => {
          const plan = dealer.handle({ type: 'deal', seats: order }, { ...where, dealOrder: order, each: DEAL });
          for (const c of plan.cards) {
            later(c.at, 0, () => {
              const card = { ...deckPose(c.from), face: faceOf(view.seats[c.seat], c.k) };
              hole[c.seat][c.k] = card;
              land('deal');
              pitchCard(card, downPose(c.seat, c.k), 0);
            });
          }
          const own = plan.cards.filter(c => c.seat === view.you).pop(), number = view.handNumber;
          if (own) later(own.at + 0.44, 0, () => { dealtHand = number; });
        });
        return order.length * 2 * DEAL + 0.45;
      }
      case 'board': {
        collectBets(t);
        const last = ev.cards[ev.cards.length - 1];
        const total = view.board.findIndex(b => b.r === last.r && b.s === last.s) + 1;
        const word = allIn && ev.cards.length === 1 ? WORD[total] || 0 : 0;      // all in: its name first, then the card
        const d = t + (allIn || batch.some(e => e.type === 'gather') ? 0.15 : 0.45) + word;
        const slow = allIn && total === 5 && ev.cards.length === 1;
        if (word) later(d - word, 0, () => { street = { text: total === 5 ? 'River' : 'Turn', slot: total - 1 }; });
        later(d, 0, () => {
          if (!slow) call(ev.cards.length === 3 ? 'flop' : total === 5 ? 'river' : 'turn');
          const slots = ev.cards.map((c, j) => {
            const i = view.board.findIndex(b => b.r === c.r && b.s === c.s);
            return i < 0 ? j : i;
          });
          // the dealer burns one, then turns the street over card by card
          const plan = dealer.handle({ type: 'board', cards: ev.cards }, { ...where, index: (c, j) => slots[j] });
          if (slow) {
            // everybody still in leans over it
            view.seats.forEach(p => { if (p.inHand && !p.folded && p.seat !== view.you) act(p.seat, 'think'); });
          }
          later(plan.burn.at, 0, () => {
            const card = { ...deckPose(plan.burn.from), face: -1 };
            const to = burnPose(burnt.length);
            burnt.push(card);
            move(card, to, 0, 0.3, 0.03);
          });
          ev.cards.forEach((c, j) => {
            later(plan.turn.at[j], 0, () => {
              street = null;
              const to = boardPose(slots[j]);
              const card = { ...deckPose(plan.turn.from), face: cardIndex(c) };
              board[slots[j]] = card;
              move(card, { ...to, flip: Math.PI }, 0, 0.24, 0.07);
              if (!slow) { move(card, to, 0.26, 0.26, 0.09, () => sfx('flip')); return; }
              // all in, last card: it waits face down, lifts by its edge, and only then turns over
              move(card, { ...to, flip: Math.PI, tilt: TILT + 0.42, y: to.y + 0.03 }, 1.25, 0.55);
              move(card, to, 1.85, 0.4, 0.06, () => { sfx('flip'); call('river'); });
            });
          });
        });
        return d - t + 1.1 + ev.cards.length * 0.3 + (slow ? 1.6 : 0) + (allIn ? READ : 0);
      }
      case 'show': {
        const gap = ev.reason === 'allin' ? REVEAL : 0;    // all in: one player after another
        if (gap) allIn = true;
        later(t, 0, () => {
          sfx('flip');
          dealer.handle(ev, where);
          if (ev.seats.length > 1) call('showdown');
          ev.seats.forEach((seat, n) => {
            const data = view.seats[seat];
            if (!hole[seat][0]) phys?.drop(seat);          // they come back out of the muck
            hole[seat].forEach((card, k) => {
              if (!data.cards) return;
              const c = card || (hole[seat][k] = { ...muckPose(), face: -1 });
              c.face = faceOf(data, k);
              move(c, upPose(seat, k), n * gap + k * 0.1, 0.45, 0.07);
            });
          });
        });
        return (gap ? 0.9 : 0.7) + gap * (ev.seats.length - 1);
      }
      case 'award': {                                      // one pot (side pots first, the main pot last)
        collectBets(t);
        const share = Math.floor(ev.amount / ev.seats.length), all = batch.filter(e => e.type === 'award');
        const stay = !ev.hand ? SPOT_FOLDED : all.length > 1 ? SPOT_EACH : SPOT_ONE, from = t + (ev === all[0] ? 0.2 : 0);
        const win = ev === all[all.length - 1] && batch.find(e => e.type === 'win');
        later(from, 0, () => {
          winners = ev.seats;
          showWinning(ev.seats);
          const top = ev.hand ? bestFive(ev.seats[0]) : null;
          spotlight = { n: ev.n, seats: ev.seats, amount: ev.amount, side: all.length > 1 ? (ev.pot ? 'Side pot' : 'Main pot') : '',
            hand: ev.hand, score: top?.score || null, five: top ? inOrder(top.five) : null };
          const plan = dealer.handle({ type: 'win', seats: ev.seats, amount: ev.amount }, where);
          ev.seats.forEach((seat, i) => {
            const push = plan.pushes[i], odd = i ? 0 : ev.amount - share * ev.seats.length;
            payOut(seat, share + odd, push.at, Math.max(0.2, push.done - push.at));
          });
          if (win) cheer(win);
        });
        const light = Math.max(stay, 0.2 + ev.seats.length * 0.95);
        if (ev !== all[all.length - 1]) return from - t + light;    // the next pot takes the light over
        later(from + light, 0, () => { if (spotlight?.n === ev.n) spotlight = null; });
        return from - t + light + 0.15;
      }
      case 'win': {
        const paid = batch.some(e => e.type === 'award');  // the pots have been pushed one by one, with all that goes with it
        if (paid) { later(t, 0, () => { winners = ev.seats; showWinning(); }); return 0.1; }
        collectBets(t);
        later(t + 0.45, 0, () => {
          winners = ev.seats;
          showWinning();
          const share = Math.floor(ev.amount / ev.seats.length);
          const plan = dealer.handle({ type: 'win', seats: ev.seats, amount: ev.amount }, where);
          cheer(ev);
          ev.seats.forEach((seat, i) => payOut(seat, share, plan.pushes[i].at, Math.max(0.2, plan.pushes[i].done - plan.pushes[i].at)));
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
        return 0;                                          // 'burn' is dealt with in 'board'; the rest is words
    }
  }

  function setView(next) {
    if (!next || !next.seats) return;
    const fresh = !view || view.code !== next.code || view.you !== next.you || next.seats.length !== count;
    const events = next.events || [];
    const newest = events.length ? events[events.length - 1].n : 0;
    const reset = !fresh && newest < lastN;              // the table was restarted
    const added = events.filter(e => e.n > lastN);
    view = next;
    layout(next.seats.length);
    seatPuppets();

    if (fresh || reset) {
      button.seat = -1;
      blindDiscs.forEach(b => { b.seat = -1; });
      // a hand that has only just been dealt is worth watching; anything older is shown as it is
      const at = events.map(e => e.type).lastIndexOf('hand');
      const opening = at >= 0 ? events.slice(at) : [];
      lastN = newest;
      settle(true);
      moments = [];
      habitFrom = 0;
      if (next.phase === 'preflop' && opening.length && opening.every(e => ['hand', 'blind', 'deal', 'join', 'leave'].includes(e.type))) {
        hole.forEach(h => h.fill(null));
        dealtHand = -1;
        schedule(opening);
      }
      return;
    }
    lastN = Math.max(lastN, newest);
    if (added.length && mine.dealing) mine.flick();       // nobody waits for the dealer
    const behind = queueEnd - clock;
    // missed a lot (tab was asleep, screen off, lost connection): jump straight to the present
    const missed = added.length > 0 && performance.now() < catchUp;
    const news = added.filter(e => e.type !== 'emote');    // (what somebody says is not worth skipping a showdown for)
    if (added.length > 16 || (news.length && behind > MOST_BEHIND) || missed || document.hidden || !running || mode !== 'table') {
      catchUp = 0;
      settle(true);
      moments = [];
      return;
    }
    noteHabits(added);
    for (const e of added) if (e.type === 'emote') animate(e, 0, added);
    if (news.length) schedule(news);
    else if (!settleDue) settle(false);
  }

  const MOST_BEHIND = 8;
  function schedule(events) {
    let t = Math.max(0, queueEnd - clock);
    for (const ev of events) {
      t += animate(ev, t, events);
      if (ev.type === 'hand' || ev.type === 'deal' || ev.type === 'board') dealUntil = clock + t;
    }
    queueEnd = clock + t;
    settleDue = true;
  }

  // ---------------------------------------------------------------- drawing

  const cardList = [], pileList = [], placed = [], single = [], shadowList = [], allShadows = [];
  // what a card is doing, for physics: in a paw, moved by the script, stood up to be read, or lying there
  const doing = (card, drawn) => drawn.theirs ? 'move' : drawn.held ? 'hand' : card.moving ? 'move' : drawn.tilt > 0.1 ? 'pin' : 'rest';
  const put = (card, drawn = card) => {
    if (phys) phys.card(card, drawn, doing(card, drawn), card.moving ? card.pitch : null);
    else cardList.push(drawn);
  };
  // where a banner or a panel stands (js/app.js coverCards): a card it would cut in half is not drawn
  let covered = [], coveredKey = '[]';
  const under = c => {
    const b = around(c.q ? turnedPoints(c) : cardPoints(c));
    return !!b && covered.some(r => b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y);
  };
  function redrawPieces(dt = 0) {
    cardList.length = 0;
    hole.forEach((h, seat) => h.forEach((c, k) => {
      if (!c) return;
      if (!view) return put(c);
      if (seat !== view.you) return put(c, theirCard(seat, k, c));
      if (mine.gone || mine.hidden) return;
      const drawn = mine.pose ? mine.pose(k, c) : c;
      if (drawn) put(c, drawn);
    }));
    if (!phys) cardList.push(...mine.cards);           // thrown cards: with physics they are the real ones
    for (const c of board) if (c) put(c);
    for (const c of burnt) put(c);
    for (const c of loose) put(c);

    pileList.length = 0;
    if (view) {
      for (let s = 0; s < count; s++) {
        const me = s === view.you, face = place(s).face, size = count > 6 ? 9 : 6;
        const stack = shown.stack[s] - (me ? mine.hold + mine.protect : 0), bet = shown.bet[s] + (me ? mine.add : 0);
        // the others' stacks stand in narrow racks, so nine of them find room
        if (stack > 0) pileList.push({ key: 'stack' + s, x: place(s).stack[0], y: TOP, raise: me ? mine.lift : 0, z: place(s).stack[1],
          face, value: stack, offset: me ? mine.riffle : null, moving: me && !!mine.riffle, ...(me ? { cols: YOUR_COLS, cap: PILE_CAP.stack } : { kind: 'rack', cols: STACK_COLS[size], cap: PILE_CAP.rack }) });
        if (bet > 0) pileList.push({ key: 'bet' + s, x: place(s).bet[0], y: TOP, z: place(s).bet[1], face, value: bet, cols: BET_COLS, cap: PILE_CAP.bet });
      }
      if (shown.pot > 0) pileList.push({ key: 'pot', x: POT[0], y: TOP, z: POT[1], value: shown.pot, face: 0, cols: POT_COLS, cap: PILE_CAP.pot });
      for (const p of flying) pileList.push(p);
      pileList.push(...mine.piles);
    }

    if (phys) {
      try {
        placed.length = single.length = 0;
        for (const { key, value, raise, moving, loose } of pileList) placed.push({ key, value, raise, moving, loose });
        placed.forEach((p, i) => { p.slots = pileSlots(pileList[i]); });
        if (button.seat >= 0) placed.push({ key: 'button', button: true, moving: Math.abs(button.y - TOP) > 0.002,
          slots: [{ x: button.x, y: button.y + CHIP_H * 0.8, z: button.z, row: BUTTON_ROW, turn: -Math.PI / 2 }] });
        phys.run(dt, placed);
        phys.draw(cardList, single);
      } catch (error) {
        console.warn('Physics stopped:', error);
        phys = null;
        return redrawPieces();
      }
    }
    // The chips are always drawn in their own places, so that every pile shows exactly its money. The physics still
    // carries its own (they knock, clink and stop the cards), but one that toppled or lay off its pile was left there
    // for the rest of the hand, and that stack then looked poorer than its owner.
    chips.draw(pileList, button.seat >= 0 ? button : null);
    blindDiscs.forEach(b => b.mesh.position.set(b.x, b.y + CHIP_H * 0.8, b.z));
    if (covered.length) {                                   // and the other card of its pair goes with it
      const [mx, mz] = view ? place(view.you).cards : [0, 0];
      const cut = cardList.filter(under);
      const gone = c => Math.hypot(c.x - mx, c.z - mz) > CARD_W * 1.6 &&        // never your own two
        cut.some(g => Math.hypot(g.x - c.x, g.z - c.z) < CARD_W * (g.s ?? 1) * 1.3);
      cardList.splice(0, cardList.length, ...cardList.filter(c => !gone(c)));
    }
    drawCards(cardList);
    shade();
    dirty = false;
  }

  // soft contact shadows under the chips and cards
  function shade() {
    shadowList.length = 0;
    chipShadows(chips.slots, TOP, shadowList);
    if (button.seat >= 0) shadowList.push({ x: button.x + 0.004, z: button.z + 0.006, sx: CHIP_R * 4.2, sz: CHIP_R * 4.2 });
    for (const c of cardList) {
      if (c.y > TOP + 0.3 || c.lifted) continue;            // held up by your paws, or by theirs
      // a card stood up to be read has none: its shadow stuck out under it as a black oval, and black is see-through
      // on the glasses, so it read as a hole in the table
      if (c.tilt >= 0.2) continue;
      const size = c.s ?? 1;
      shadowList.push({ x: c.x + 0.003, z: c.z + 0.005, sx: CARD_W * size * 1.22, sz: CARD_H * size * 1.16, yaw: c.yaw });
    }
  }
  // the dealer's flippers throw shadows too, and move on their own
  function drawShadows() {
    allShadows.length = 0;
    allShadows.push(...shadowList);
    dealer.shadows(allShadows);
    shadows.draw(allShadows);
  }

  function updateGlows() {
    const pulse = 0.5 + 0.5 * Math.sin(clock * 3.2);
    bidRing.visible = mine.bid;
    // with the paws, a gold ring means "your paw is here": your own turn is said in words and by the timer
    turnRing.visible = shownTurn >= 0 && !(mine.manual && view && shownTurn === view.you);
    if (turnRing.visible) {
      const p = place(shownTurn).cards;
      turnRing.position.set(p[0], TOP + 0.0015, p[1]);
      turnRing.material.opacity = 0.6 + 0.4 * pulse;
      turnRing.scale.setScalar((rel(shownTurn) === 0 ? 1.2 : 1) + pulse * 0.06);
    }
    winDiscs.forEach((d, i) => {
      d.visible = i < winners.length;
      if (!d.visible) return;
      const p = place(winners[i]).cards;
      d.position.set(p[0], TOP + 0.001, p[1]);
      d.material.opacity = 0.65 + 0.35 * pulse;
    });
  }

  // ---------------------------------------------------------------- avatar creator

  const stage = new THREE.Group();
  stage.visible = false;
  scene.add(stage);
  const plinth = new THREE.Group();
  plinth.add(new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.36, 0.07, 40).translate(0, TOP - 0.037, 0), materials.wood));
  plinth.add(new THREE.Mesh(new THREE.CircleGeometry(0.295, 40).rotateX(-Math.PI / 2).translate(0, TOP, 0),
    new THREE.MeshLambertMaterial({ color: 0x1f6b45, emissive: 0x07170f })));
  plinth.add(new THREE.Mesh(mergeGeometries([
    new THREE.TorusGeometry(0.33, 0.008, 6, 48).rotateX(Math.PI / 2).translate(0, TOP - 0.002, 0),
    new THREE.TorusGeometry(0.36, 0.006, 6, 48).rotateX(Math.PI / 2).translate(0, TOP - 0.07, 0)
  ]), materials.brass));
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
      liveHabits();
      moveThem(dt);
      const posed = dealer.update(dt), redrawn = dirty || !!phys?.busy();
      if (redrawn) redrawPieces(dt);
      if (redrawn || posed) drawShadows();
      updateGlows();
      for (const a of actors) if (a.puppet) a.puppet.update(dt);
      renderer.render(scene, camera);
      if (redrawn) try { flatHook?.(); } catch (error) { console.warn(error); }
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
  layout(6);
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
  const onScreen = (x, y, z) => { v.set(x, y, z).project(camera); return [(v.x + 1) * 300, (1 - v.y) * 300]; };
  // The bets with their amounts, those on their way to the pot too: [{key, seat, value, x, y}], the middle of the top edge of
  // each number in pixels of 600. Yours stands to the left of its chips: the price is under them.
  function betNumbers() {
    if (!view) return [];
    const out = [];
    for (let s = 0; s < count; s++) {
      const value = shown.bet[s] + (s === view.you ? mine.add : 0);
      if (value <= 0) continue;
      const at = place(s).bet, [x, y] = onScreen(at[0], TOP, at[1]);
      out.push(s === view.you ? { key: 'bet' + s, seat: s, value, x: x - 16 - BET_PLATE.w(value) / 2, y: y - BET_PLATE.h / 2 }
        : { key: 'bet' + s, seat: s, value, x, y: y + BET_PLATE.down });
    }
    for (const p of flying) {
      if (!p.said) continue;
      const [x, y] = onScreen(p.x, p.y, p.z);
      out.push({ key: p.key, seat: -1, value: p.value, x, y: y + BET_PLATE.down });
    }
    return out;
  }
  // the rectangle on screen around some world points, or around every corner of an object's visible shapes
  function around(points) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const seen = [];
    for (const [x, y, z] of points) {
      if (y < TOP - 0.001) {                             // below the table top: hidden if you look at it through the table
        const k = (TOP - EYE.y) / (y - EYE.y);
        const tx = EYE.x + (x - EYE.x) * k, tz = EYE.z + (z - EYE.z) * k;
        if (onTable(tx, tz)) continue;
      }
      v.set(x, y, z).project(camera);
      x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      seen.push([(v.x + 1) * 300, (1 - v.y) * 300]);
    }
    if (x0 > x1) return null;
    return { x: Math.round((x0 + 1) * 300), y: Math.round((1 - y1) * 300), w: Math.round((x1 - x0) * 300), h: Math.round((y1 - y0) * 300), outline: outlineOf(seen) };
  }
  function shapePoints(object, except, out = []) {
    object.updateWorldMatrix(true, true);
    const corner = new THREE.Vector3();
    const walk = o => {
      if (!o.visible || o === except || o.name === 'shadow') return;
      if (o.isMesh) {
        const a = o.geometry.getAttribute('position');
        for (let i = 0; i < a.count; i++) {
          corner.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld);
          out.push([corner.x, corner.y, corner.z]);
        }
      }
      o.children.forEach(walk);
    };
    walk(object);
    return out;
  }
  const cardPoints = c => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
    const u = i * CARD_W * (c.s ?? 1) / 2, w = j * CARD_H * (c.s ?? 1) / 2;
    const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), ct = Math.cos(c.tilt), st = Math.sin(c.tilt);
    return [c.x + u * cy + w * sy * ct, c.y - w * st, c.z - u * sy + w * cy * ct];
  });
  const turnedPoints = c => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) =>
    new THREE.Vector3(i * CARD_W * c.s / 2, j * CARD_H * c.s / 2, 0).applyQuaternion(c.q).add(c).toArray());
  const roundPoints = (x, y, z, r, h) => [y, y + h].flatMap(at => [[x - r, at, z], [x + r, at, z], [x, at, z - r], [x, at, z + r]]);

  const api = {
    setView,
    cover(rects) {                                          // what lies over the picture just now, in pixels of 600
      const key = JSON.stringify(rects);
      if (key !== coveredKey) { covered = rects; coveredKey = key; dirty = true; }
    },
    /**
     * Everything that must not be in another's way, as it lies now: [{name, of, x, y, w, h, outline}] in pixels of 600, for
     * tableshape.js touching(). Puppets (head and the rest), dealer, name plates, pot label, cards, chip piles,
     * the round buttons, the shared cards, and the two strips the flat screen keeps for its words and big buttons.
     * copy: 'right' or 'left' adds the flat copy of your cards, as it lies for that paw.
     */
    boxes({ copy = null } = {}) {
      aimCamera();
      // (the turn timer's rail is at 537 and the buttons at 542)
      const out = [{ name: 'statusStrip', of: 'status', x: 0, y: 0, w: 600, h: 32 }, { name: 'buttonRow', of: 'buttons', x: 0, y: 534, w: 600, h: 66 }];
      const add = (name, of, points, more) => { const box = points.length && around(points); if (box) out.push({ name, of, ...box, ...more }); };
      const flat = list => list.flatMap(a => Array.from({ length: a.count }, (_, i) => [a.getX(i), a.getY(i), a.getZ(i)]));
      actors.forEach((a, seat) => {
        if (!a.puppet) return;
        const head = a.puppet.group.children[0].children.find(c => c.isGroup);
        const z = place(seat).at[1];                     // nearer you: larger
        add('head' + seat, 'p' + seat, shapePoints(head), { z });
        add('body' + seat, 'p' + seat, shapePoints(a.puppet.group, head), { z });
      });
      for (const l of legs?.userData.legs || []) add('legs' + l.seat, 'p' + l.seat, flat(l.points), { z: place(l.seat).at[1] });
      (chairs?.userData.chairs || []).forEach((points, i) => add('chair' + (i + 1), 'h' + (i + 1), flat(points), { z: PLACES[i + 1].at[1] }));
      add('dealer', 'dealer', shapePoints(dealer.group));
      if (!view) return out;
      for (const l of this.labels()) if (l.visible) out.push({ name: 'plate' + l.seat, of: 'l' + l.seat, x: l.x - l.w / 2, y: l.y - l.h / 2, w: l.w, h: l.h });
      // the flat things js/ui.js lays over the picture: the numbers on the bets, the price at your spot, and your two
      // cards again with the name of your hand (for the paw you play with; left: the other one)
      for (const b of betNumbers()) {
        if (b.seat >= 0) out.push({ name: 'betNumber' + b.seat, of: 'b' + b.seat, x: b.x - BET_PLATE.w(b.value) / 2, y: b.y, w: BET_PLATE.w(b.value), h: BET_PLATE.h });
      }
      if (mine.bid) {
        const [x, y] = onScreen(YOU.bet[0], TOP, YOU.bet[1]);
        out.push({ name: 'price', of: 'price', x: x - PRICE_PLATE.w / 2, y: y + PRICE_PLATE.down, w: PRICE_PLATE.w, h: PRICE_PLATE.h });
      }
      if (copy) {
        const { cards, name } = copyBoxes(copy === 'left');
        out.push({ name: 'copyCards', of: 'copy', ...cards }, { name: 'copyName', of: 'copy', ...name });
      }
      if (shown.pot > 0) out.push({ name: 'potLabel', of: 'potLabel', ...this.potSpot() });
      hole.forEach((pair, seat) => {
        const cards = pair.filter(Boolean);
        if (!cards.length || (seat === view.you && (mine.hidden || mine.gone))) return;
        const theirs = seat === view.you ? [] : pair.map((c, k) => c && theirCard(seat, k, c)).filter(c => c?.lifted);
        if (theirs.length) return add('held' + seat, 'c' + seat, theirs.flatMap(turnedPoints), { z: Math.max(...theirs.map(c => c.z)) });
        const up = cards[0].tilt > 0.3;
        add((up ? 'shown' : seat === view.you ? 'yourCards' : 'cards') + seat, 'c' + seat, cards.flatMap(cardPoints));
      });
      board.forEach((c, i) => c && add('board' + i, 'board', cardPoints(c)));
      burnt.forEach((c, i) => add('burn' + i, 'dealer', cardPoints(c)));
      for (const pile of pileList) {
        if (!/^(stack|bet|pot)/.test(pile.key) || pile.moving) continue;
        const of = pile.key === 'pot' ? 'pot' : pile.key.replace(/^(.).*?(\d+)$/, '$1$2');
        add(pile.key, of, pileSlots(pile).flatMap(c => roundPoints(c.x, c.y - CHIP_H / 2, c.z, CHIP_R, CHIP_H)));
      }
      const R = CHIP_R * BUTTON_SCALE;
      if (button.seat >= 0) add('dealerButton', 'dealerButton', roundPoints(button.x, button.y, button.z, R, CHIP_H * 1.6));
      blindDiscs.forEach((b, i) => b.mesh.visible && add(i ? 'bigBlind' : 'smallBlind', 'blind' + i, roundPoints(b.x, b.y, b.z, R, CHIP_H * 1.6)));
      return out;
    },
    /** Where the pot's amount goes: {x, y, w, h} in pixels of 600. */
    potSpot() {
      aimCamera();
      v.set(...POT_LABEL).project(camera);
      return { x: Math.round((v.x + 1) * 300 - POT_PLATE[0] / 2), y: Math.round((1 - v.y) * 300 - POT_PLATE[1] / 2), w: POT_PLATE[0], h: POT_PLATE[1] };
    },
    you: mine,
    // how many of the others have sat down as they should look (puppets are built one after another)
    puppets: () => actors.filter(a => a.puppet && a.built === a.key).length,
    // false while cards and chips are still acting out what happened: buttons and result words can wait for it
    caughtUp: () => !running || mode !== 'table' || (!settleDue && clock >= queueEnd),
    /** What the flat screen says about the picture as it stands: see js/ui.js. Called for every new picture by onFlat's fn. */
    flat() {
      const slot = street && boardPose(street.slot), at = slot && onScreen(slot.x, slot.y, slot.z);
      return {
        bets: betNumbers(),
        // the pot is what has been pulled in; once it is being given away it is no longer the pot
        pot: view && !winners.length ? shown.pot : 0,
        won: winners.length > 0,
        street: street && { text: street.text, x: at[0], y: at[1] },
        spot: spotlight,
        price: mine.bid ? onScreen(YOU.bet[0], TOP, YOU.bet[1]) : null
      };
    },
    onFlat(fn) { flatHook = fn; },
    // the number of the hand the picture is showing (it can run behind the rules)
    shownHand: () => shownHand,
    // your two cards of this hand have landed in front of you
    cardsDown: () => !!view && dealtHand === view.handNumber && view.phase !== 'waiting',
    // every hand still in lies face up (an all-in: they are turned over one after another)
    handsUp: () => !!view && view.seats.every(s => !live(s) || hole[s.seat].every(c => c && !c.moving && c.flip < 0.1)),
    // the hand is still being dealt out
    dealing: () => !!view && playing() && dealtHand !== view.handNumber && !!view.seats[view.you].inHand,
    // the middle of a player's head on the screen, in pixels of 600
    headSpot(seat) {
      const p = view && place(seat);
      return p?.head ? onScreen(...p.head) : null;
    },
    // how many of the shared cards lie face up on the table, for words that must not come before them
    boardShown: () => board.reduce((n, c) => n + (c && !c.moving && c.flip < 0.1 ? 1 : 0), 0),
    // move the whole picture down (negative) or up: the flat screen needs different room in each control mode
    setLift(px) {
      camera.setViewOffset(600, 600, 0, px, 600, 600);
      dirty = true;
    },
    look(y, p) { yaw = y; pitch = p; },
    setMotion(fn) { motion = fn; },
    // A word from somebody whose paws we only hear about now and then: their puppet acts it out.
    gesture(seat, name) {
      const a = actors[seat];
      if (!a?.puppet) return;
      if (name === 'wave' && hole[seat]?.some(Boolean)) a.waveUntil = clock + 2;
      else if (name === 'nod' || name === 'shake') a.puppet.play(name);
      else driverOf(a).gesture(name);
    },
    // for tests: the habits that have been played, and a way to switch them off
    habitLog: () => habitLog.slice(),
    play: act,                                             // one of a puppet's actions, for measuring (overlap-lab.html)
    setHabits(on) { habitsOn = !!on; moments = []; },
    // where each name plate goes, its middle and the room it has: the same spot all game, clear of everything
    labels() {
      if (!view) return [];
      aimCamera();
      return view.seats.map(s => {
        const p = place(s.seat), [w, h] = plateSize(count, p);
        if (s.seat === view.you || !p.plate) return { seat: s.seat, x: 300, y: 560, w, h, visible: false };
        let [x, y] = p.plate;
        const top = actors[s.seat]?.puppet ? actors[s.seat].headTop : null;
        if (p.onHead && top !== null) {
          y = Math.max(y, Math.round(top - PLATE_GAP - (p.armsUp?.[actors[s.seat].head] || 0) - h / 2));
          if (p.centred) x = Math.round(onScreen(...p.head)[0]);
        }
        return { seat: s.seat, x, y, w, h, visible: mode === 'table' };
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
  return api;
}
