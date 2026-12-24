// The casino table: an oval with a padded, stitched leather rail, a lacquered wood racetrack, woven felt with a
// printed betting line, brass trim, the dealer's chip tray, the lamp, and soft contact shadows. Everything static
// is merged by material, so the whole table costs eight draw calls. No shadow maps.
// Its shape and the places on it are in js/tableshape.js.
// Textures come from tools/make_table_textures.py, which keeps the same shape numbers.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CHIP_COLORS } from './chipstacks.js';
import { TABLE, FELT_INSET, TRAY, DEALER, MUCK_SPOT, BURN_SPOT, frameAt as frame, tableOutline, onFelt, farAngleAt }
  from './tableshape.js';

export { TABLE, FELT_INSET, TRAY, DEALER, MUCK_SPOT, BURN_SPOT, tableOutline, onFelt };

const TOP = TABLE.top, TAU = Math.PI * 2;

// Frames round the whole table, or round all of it but the dealer's gap (margin: how far past the tray it stops).
function ring(margin = null, count = 112) {
  if (margin === null) {
    const all = Array.from({ length: count }, (_, i) => frame(i / count * TAU - Math.PI / 2));
    return { frames: [...all, all[0]], closed: true };
  }
  const from = farAngleAt(TRAY.x1 + margin), to = farAngleAt(TRAY.x0 - margin) + TAU;
  return { frames: Array.from({ length: count + 1 }, (_, i) => frame(from + (to - from) * i / count)), closed: false };
}

// Sweep a cross-section [[offset from the outer edge (negative is inwards), height over the felt], ...] along frames.
// Offsets run from the inside out. u counts metres along the table, v runs down the cross-section.
function sweep(frames, profile, uRepeat = 0.5, caps = 0) {
  const rows = profile.length, arc = [0];
  for (let j = 1; j < rows; j++) arc.push(arc[j - 1] + Math.hypot(profile[j][0] - profile[j - 1][0], profile[j][1] - profile[j - 1][1]));
  const total = arc[rows - 1] || 1;
  const columns = [];
  let along = 0;
  frames.forEach((f, i) => {
    if (i) along += Math.hypot(f.x - frames[i - 1].x, f.z - frames[i - 1].z);
    columns.push({ f, along, push: 0, scale: 1 });
  });
  if (caps) {
    // a rounded, padded end: the cross-section shrinks towards its middle as it goes on a little further
    const first = columns[0], last = columns[columns.length - 1];
    for (let k = 1; k <= 5; k++) {
      const a = k / 5 * Math.PI / 2, scale = Math.max(0.04, Math.cos(a)), push = caps * Math.sin(a);
      columns.unshift({ f: first.f, along: first.along - push, push: -push, scale });
      columns.push({ f: last.f, along: last.along + push, push, scale });
    }
  }
  const mid = profile.reduce((s, p) => [s[0] + p[0] / rows, s[1] + p[1] / rows], [0, 0]);
  const pos = [], uv = [], index = [];
  for (const { f, along: u, push, scale } of columns) {
    profile.forEach(([o0, y0], j) => {
      const o = mid[0] + (o0 - mid[0]) * scale, y = mid[1] + (y0 - mid[1]) * scale;
      pos.push(f.x + f.nx * o + f.tx * push, TOP + y, f.z + f.nz * o + f.tz * push);
      uv.push(u / uRepeat, 1 - arc[j] / total);
    });
  }
  for (let i = 0; i < columns.length - 1; i++) {
    for (let j = 0; j < rows - 1; j++) {
      const a = i * rows + j, b = a + rows;
      index.push(a, b, a + 1, b, b + 1, a + 1);                      // faces up and out
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

// a box whose whole skin takes one strip of its texture (v0..v1)
function block(x0, x1, y0, y1, z0, z1, v0 = 0.2, v1 = 0.8) {
  const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const uv = g.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * Math.max(x1 - x0, z1 - z0) / 0.5 + x0, v0 + uv.getY(i) * (v1 - v0));
  return g;
}

// ---------------------------------------------------------------- textures and materials

const assets = name => new URL('../assets/textures/' + name, import.meta.url).href;

function canvasTexture(w, h, draw) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  draw(cv.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// Give a material its painted texture when it arrives; until then it shows a flat colour.
function painted(material, file, emissive) {
  return new THREE.TextureLoader().loadAsync(assets(file)).then(t => {
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    t.wrapS = THREE.RepeatWrapping;
    material.map = t;
    material.color.set(0xffffff);
    if (emissive !== undefined) { material.emissiveMap = t; material.emissive.set(emissive); }
    material.needsUpdate = true;
  }).catch(() => { /* the flat colour stays */ });
}

// A lit brass ball, seen head on: metal takes its colour from where each facet points.
function brassMatcap() {
  return canvasTexture(128, 128, g => {
    const img = g.createImageData(128, 128);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const nx = (x - 63.5) / 63.5, ny = (63.5 - y) / 63.5, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
        const lamp = Math.max(0, nx * -0.34 + ny * 0.72 + nz * 0.6);
        const fill = Math.max(0, nx * 0.6 + ny * -0.1 + nz * 0.5);
        const glint = lamp ** 24, sheen = lamp ** 4;
        const band = Math.exp(-(((ny + 0.28) / 0.16) ** 2)) * 0.5;       // the felt and wood seen in the metal
        const i = (y * 128 + x) * 4;
        img.data[i] = Math.min(255, 62 + 118 * lamp + 36 * fill + 75 * sheen + 120 * glint);
        img.data[i + 1] = Math.min(255, 40 + 88 * lamp + 24 * fill + 62 * sheen + 120 * glint - 12 * band);
        img.data[i + 2] = Math.min(255, 14 + 34 * lamp + 8 * fill + 34 * sheen + 110 * glint - 10 * band);
        img.data[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  });
}

// The house bank lying in the tray, one row of chips on edge per groove. Each row of this picture is one groove:
// the edge stripes of ten chips, each turned its own way, and at the right the face of the end chip.
function bankTexture(denoms) {
  const ROW = 96, EDGE = 384;
  return canvasTexture(EDGE + ROW, ROW * denoms.length, g => {
    denoms.forEach((d, row) => {
      const [base, spot] = CHIP_COLORS[d], y0 = row * ROW, h = ROW / 10;
      for (let k = 0; k < 10; k++) {
        const y = y0 + k * h, turn = ((k * 0.618 + row * 0.37) % 1) * EDGE / 6;
        g.fillStyle = base; g.fillRect(0, y, EDGE, h);
        g.fillStyle = spot;
        for (let s = -1; s < 7; s++) g.fillRect(turn + s * EDGE / 6, y, EDGE / 17, h);
        g.fillStyle = 'rgba(15,8,3,0.62)'; g.fillRect(0, y, EDGE, 1.6);
        g.fillStyle = 'rgba(255,255,255,0.13)'; g.fillRect(0, y + 2, EDGE, 1.4);
      }
      g.save(); g.translate(EDGE + ROW / 2, y0 + ROW / 2);
      g.fillStyle = base; g.fillRect(-ROW / 2, -ROW / 2, ROW, ROW);
      g.fillStyle = spot;
      for (let s = 0; s < 6; s++) {
        g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, ROW / 2, s * TAU / 6 - 0.19, s * TAU / 6 + 0.19); g.fill();
      }
      g.fillStyle = base; g.beginPath(); g.arc(0, 0, ROW * 0.36, 0, TAU); g.fill();
      g.fillStyle = '#efe6cf'; g.beginPath(); g.arc(0, 0, ROW * 0.26, 0, TAU); g.fill();
      g.restore();
    });
  });
}

function glowTexture(stops, rgb) {
  return canvasTexture(128, 128, g => {
    const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [at, a] of stops) r.addColorStop(at, `rgba(${rgb},${a})`);
    g.fillStyle = r;
    g.fillRect(0, 0, 128, 128);
  });
}

// ---------------------------------------------------------------- parts

// one rouleau lying in a groove, its axis along x
function rouleau(row, rows, x0, x1, y, z, r) {
  const seg = 14, len = x1 - x0, EDGE = 0.8;                  // EDGE: share of the picture that is chip edges
  const side = new THREE.CylinderGeometry(r, r, len, seg, 1, true);
  const uv = side.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * EDGE, 1 - (row + 1 - uv.getY(i)) / rows);
  side.rotateZ(Math.PI / 2).translate((x0 + x1) / 2, y, z);
  const caps = [x0, x1].map((x, k) => {
    const cap = new THREE.CircleGeometry(r, seg), at = cap.getAttribute('uv');
    for (let i = 0; i < at.count; i++) at.setXY(i, EDGE + at.getX(i) * (1 - EDGE), 1 - (row + 1 - at.getY(i)) / rows);
    return cap.rotateY(k ? Math.PI / 2 : -Math.PI / 2).translate(x, y, z);
  });
  return mergeGeometries([side, ...caps]);
}

function buildTray(toWood, toBrass, toBank) {
  const x0 = -TRAY.z1, x1 = -TRAY.z0, z0 = TRAY.x0, z1 = TRAY.x1, grooves = TRAY.grooves, lip = 0.008, floor = -0.024, top = 0.012;
  const wood = [], brass = [], bank = [];                    // built with x running out from the middle, then swung round to the far side
  const Y = y => TOP + y;
  // floor, four walls and the dividers between the grooves
  wood.push(block(x0, x1, Y(floor - 0.01), Y(floor), z0, z1, 0.02, 0.1));
  wood.push(block(x0, x0 + lip, Y(floor), Y(top), z0, z1), block(x1 - lip, x1, Y(floor), Y(top), z0, z1));
  wood.push(block(x0 + lip, x1 - lip, Y(floor), Y(top), z0, z0 + lip), block(x0 + lip, x1 - lip, Y(floor), Y(top), z1 - lip, z1));
  const inner = z1 - z0 - 2 * lip, step = inner / grooves;
  for (let i = 1; i < grooves; i++) {
    const z = z0 + lip + i * step;
    wood.push(block(x0 + lip, x1 - lip, Y(floor), Y(0.0035), z - 0.0008, z + 0.0008, 0.45, 0.7));
    brass.push(new THREE.CylinderGeometry(0.0013, 0.0013, x1 - x0 - 2 * lip, 5, 1, true).rotateZ(Math.PI / 2).translate((x0 + x1) / 2, Y(0.0045), z));
  }
  for (let i = 0; i < grooves; i++) {
    bank.push(rouleau(i, grooves, x0 + lip + 0.001, x1 - lip - 0.001, Y(0.0035), z0 + lip + step * (i + 0.5), Math.min(0.025, step / 2 - 0.0008)));
  }
  // a brass bead round the lip, with a knob at each corner
  const bead = (from, to) => {
    const a = new THREE.Vector3(...from), d = new THREE.Vector3(...to).sub(a);
    const g = new THREE.CylinderGeometry(0.0034, 0.0034, d.length(), 7, 1, true);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()));
    brass.push(g.translate(a.x + d.x / 2, a.y + d.y / 2, a.z + d.z / 2));
  };
  const c = [[x0 + lip / 2, Y(top), z0 + lip / 2], [x1 - lip / 2, Y(top), z0 + lip / 2], [x1 - lip / 2, Y(top), z1 - lip / 2], [x0 + lip / 2, Y(top), z1 - lip / 2]];
  c.forEach((p, i) => { bead(p, c[(i + 1) % 4]); brass.push(new THREE.SphereGeometry(0.0056, 8, 6).translate(...p)); });
  for (const [list, made] of [[toWood, wood], [toBrass, brass], [toBank, bank]]) list.push(...made.map(g => g.rotateY(Math.PI / 2)));
}

function buildLamp(brass) {
  const g = new THREE.Group(), at = new THREE.Matrix4().compose(new THREE.Vector3(0, 2.02, -1.75), new THREE.Quaternion(), new THREE.Vector3().setScalar(1.12));
  const v = (r, y) => new THREE.Vector2(r, y);
  // fluted green glass shade
  const shade = new THREE.LatheGeometry([v(0.036, 0.128), v(0.07, 0.124), v(0.12, 0.103), v(0.165, 0.068), v(0.197, 0.03), v(0.212, 0.006), v(0.22, 0)], 48);
  const p = shade.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), flute = 1 + 0.022 * Math.abs(Math.sin(Math.atan2(x, z) * 12)) * (1 - y / 0.13);
    p.setXYZ(i, x * flute, y, z * flute);
  }
  shade.computeVertexNormals();
  g.add(new THREE.Mesh(shade.applyMatrix4(at), new THREE.MeshPhongMaterial({
    color: 0x1f5a3c, emissive: 0x15412a, specular: 0xbfe8c8, shininess: 80, side: THREE.DoubleSide })));
  const trim = [
    new THREE.TorusGeometry(0.22, 0.0085, 6, 36).rotateX(Math.PI / 2),
    new THREE.TorusGeometry(0.052, 0.007, 5, 20).rotateX(Math.PI / 2).translate(0, 0.126, 0),
    new THREE.CylinderGeometry(0.03, 0.044, 0.036, 14).translate(0, 0.146, 0),
    new THREE.SphereGeometry(0.02, 10, 7).translate(0, 0.172, 0)
  ];
  // a short chain up into the dark
  for (let i = 0; i < 9; i++) {
    trim.push(new THREE.TorusGeometry(0.012, 0.0028, 4, 8).scale(0.72, 1.25, 1).rotateY(i % 2 ? Math.PI / 2 : 0).translate(0, 0.2 + i * 0.024, 0));
  }
  brass.push(...trim.map(t => t.applyMatrix4(at)));
  const bulb = new THREE.Mesh(new THREE.CircleGeometry(0.205, 36).rotateX(Math.PI / 2).translate(0, 0.006, 0).applyMatrix4(at),
    new THREE.MeshBasicMaterial({ map: glowTexture([[0, 1], [0.3, 1], [0.75, 0.9], [1, 0.55]], '255,222,158'), side: THREE.DoubleSide, transparent: true }));
  g.add(bulb);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTexture([[0, 0.55], [0.3, 0.22], [1, 0]], '255,186,92'), blending: THREE.AdditiveBlending, depthWrite: false }));
  halo.scale.set(1.06, 0.52, 1);
  halo.position.set(0, 1.997, -1.728);
  g.add(halo);
  return g;
}

/**
 * The whole fixed table. -> {group, ready (textures in), dispose()}
 * The group sits in world space (table top at y = 0.75); give it the lights of scene.js.
 */
export function createTable() {
  const group = new THREE.Group();
  group.name = 'casino-table';
  const leather = [], wood = [], brass = [], bank = [];

  // the felt: a flat sheet out to the racetrack, painted in world metres
  const edge = tableOutline(FELT_INSET - 0.004);
  const felt = new THREE.ShapeGeometry(new THREE.Shape(edge.map(([x, z]) => new THREE.Vector2(x, -z))));
  for (let i = 0, p = felt.getAttribute('position'), uv = felt.getAttribute('uv'); i < p.count; i++) {
    uv.setXY(i, (p.getX(i) + TABLE.a) / (2 * TABLE.a), (p.getY(i) + TABLE.z + TABLE.d) / (2 * TABLE.d));
  }
  felt.rotateX(-Math.PI / 2).translate(0, TOP, 0);
  const feltMaterial = new THREE.MeshLambertMaterial({ color: 0x11644a, emissive: 0x0a2a1e });
  group.add(new THREE.Mesh(felt, feltMaterial));

  // the padded rail: stops either side of the dealer, with rounded ends
  const r = TABLE.rail;
  const open = ring(0.029);
  leather.push(sweep(open.frames, [[-r, 0.004], [-r + 0.0006, 0.016], [-0.072, 0.0282], [-0.06, 0.0366], [-0.042, TABLE.railHeight],
    [-0.022, 0.0392], [-0.008, 0.0322], [0.0004, 0.021], [0.0042, 0.008], [0.002, -0.004], [-0.006, -0.012]], 0.5, 0.022));

  // lacquered racetrack between felt and rail, and the apron below the rail all the way round
  const track = ring(0.004);
  wood.push(sweep(track.frames, [[-FELT_INSET + 0.0015, 0.0008], [-FELT_INSET + 0.006, 0.0072], [-r - 0.012, 0.0084], [-r + 0.004, 0.006]], 0.6));
  const all = ring();
  wood.push(sweep(all.frames, [[-0.006, -0.012], [-0.0035, -0.02], [-0.0025, -0.066], [-0.013, -0.084], [-0.022, -0.09], [-0.034, -0.122]], 0.6));

  // brass: a bead at the felt, a piping at the rail's foot, a band on the apron, and nailheads
  brass.push(sweep(track.frames, [[-FELT_INSET - 0.0035, 0.001], [-FELT_INSET - 0.0012, 0.0078], [-FELT_INSET + 0.0022, 0.0092], [-FELT_INSET + 0.0055, 0.0072]]));
  brass.push(sweep(open.frames, [[-r - 0.0048, 0.0082], [-r - 0.0028, 0.0118], [-r - 0.0002, 0.0112], [-r + 0.0018, 0.006]], 0.5, 0.004));
  brass.push(sweep(all.frames, [[-0.003, -0.046], [0.0045, -0.05], [0.0045, -0.058], [-0.003, -0.062]]));
  const nail = new THREE.ConeGeometry(0.0048, 0.0036, 6, 1, true).translate(0, 0.0018, 0).rotateX(Math.PI / 2);
  const rim = tableOutline(-0.0005, 160);
  rim.forEach(([x, z], i) => {
    const [px, pz] = rim[(i + rim.length - 1) % rim.length], [nx, nz] = rim[(i + 1) % rim.length];
    if (z < TABLE.z - 0.3) return;                                 // the far side's apron is never seen
    brass.push(nail.clone().rotateY(Math.atan2(nz - pz, -(nx - px))).translate(x, TOP - 0.0215, z));
  });
  // where the rail stops: brass caps on the padded ends
  for (const f of [open.frames[0], open.frames[open.frames.length - 1]]) {
    for (const [o, y] of [[-0.058, 0.035], [-0.02, 0.038]]) brass.push(new THREE.SphereGeometry(0.0062, 8, 6).translate(f.x + f.nx * o, TOP + y, f.z + f.nz * o));
  }

  // two turned walnut columns carry it, on round brass-shod feet: what is seen of them grounds the table
  const turned = (list, points, x) => {
    const g = new THREE.LatheGeometry(points.map(p => new THREE.Vector2(...p)), 24), uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 3, 0.06 + uv.getY(i) * 0.3);        // the quiet part of the wood
    list.push(g.translate(x, TOP, TABLE.z + 0.44));
  };
  for (const x of [-0.42, 0.42]) {
    turned(wood, [[0.2, -0.465], [0.196, -0.44], [0.185, -0.425], [0.12, -0.405], [0.1, -0.36], [0.09, -0.3], [0.13, -0.22], [0.14, -0.17], [0.1, -0.12]], x);
    turned(brass, [[0.204, -0.47], [0.211, -0.46], [0.204, -0.45], [0.196, -0.448]], x);
  }

  buildTray(wood, brass, bank);
  group.add(buildLamp(brass));

  const leatherMaterial = new THREE.MeshPhongMaterial({ color: 0x6e271f, specular: 0x4a281c, shininess: 26, emissive: 0x100403 });
  const woodMaterial = new THREE.MeshPhongMaterial({ color: 0x5a2a12, specular: 0x76583c, shininess: 110, emissive: 0x0c0603 });
  const brassMaterial = new THREE.MeshMatcapMaterial({ matcap: brassMatcap() });
  const bankMap = bankTexture([1, 5, 25, 100, 500]);
  const bankMaterial = new THREE.MeshLambertMaterial({ map: bankMap, emissiveMap: bankMap, emissive: 0x2c2014 });
  const soup = list => mergeGeometries(list.map(g => (g.index ? g.toNonIndexed() : g)));
  group.add(new THREE.Mesh(soup(leather), leatherMaterial), new THREE.Mesh(soup(wood), woodMaterial),
    new THREE.Mesh(soup(brass), brassMaterial), new THREE.Mesh(soup(bank), bankMaterial));
  group.traverse(o => { o.matrixAutoUpdate = false; o.updateMatrix(); });

  return {
    group,
    ready: Promise.all([
      painted(feltMaterial, 'table_felt.jpg', 0x242a28),
      painted(leatherMaterial, 'table_rail.jpg'),
      painted(woodMaterial, 'table_track.jpg')
    ]),
    dispose() {
      group.removeFromParent();
      group.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
    }
  };
}

// ---------------------------------------------------------------- contact shadows

/**
 * Soft dark patches under things standing or lying on the table: one draw call for all of them.
 * draw([{x, z, sx, sz, yaw?, y?}]) - centre, size in metres, and the height of what it lies on (the felt by default).
 */
export function createContactShadows(max = 160) {
  const map = canvasTexture(64, 64, g => {
    const img = g.createImageData(64, 64);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const dx = Math.abs(x - 31.5) / 31.5, dy = Math.abs(y - 31.5) / 31.5;
        const d = (dx ** 3 + dy ** 3) ** (1 / 3);
        const k = Math.min(1, Math.max(0, (1 - d) / 0.46));
        img.data[(y * 64 + x) * 4 + 3] = 255 * 0.66 * k * k * (3 - 2 * k);
      }
    }
    g.putImageData(img, 0, 0);
  });
  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false }), max);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  mesh.count = 0;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
  return {
    mesh,
    draw(list) {
      const n = Math.min(list.length, max);
      for (let i = 0; i < n; i++) {
        const c = list[i];
        q.setFromAxisAngle(Y, c.yaw || 0);
        mesh.setMatrixAt(i, m.compose(p.set(c.x, (c.y ?? TOP) + 0.0009, c.z), q, s.set(c.sx, 1, c.sz)));
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    }
  };
}
