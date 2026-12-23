// Real rigid-body physics for the table: chips, cards and paws, run by Bullet (vendor/ammo.wasm).
// Rendering-agnostic. Positions are scene.js metres, quaternions {x,y,z,w}, in the same frames as the meshes in
// cards.js (card: width X, height Y, face +Z; chip: axis Y). It only shows the game: the server decides rules.
//
//   const p = await createPhysics({ onImpact });          // rejects if the engine cannot load
//   const chip = p.addChip({ denom: 10, position });      // -> {id, kind, position, quaternion, asleep, onImpact}
//   const card = p.addCard({ position, quaternion: cardQuat(yaw, 0, Math.PI), velocity, spin });
//   p.step(dt);                                           // fixed 60 Hz inside; then read position/quaternion
//   p.grab(card); p.moveHeld(card, pos, quat); p.release(card, velocity, spin);
//
// Two things Bullet (this build) does badly are handled here:
//  * a tall pile of separate thin chips sags and slides, so chips that rest squarely on each other become one
//    rigid "column" that breaks back into loose chips when it is hit, tipped, knocked or partly picked up;
//  * resting bodies keep creeping, so a calm, supported body is frozen (made static) until something reaches it.

export const TABLE = {
  top: 0.75, halfX: 0.80, halfZ: 0.68, rail: 0.09,   // scene.js: TOP, HALF_X, HALF_Z, RAIL
  cornerX: 0.37, cornerZ: 0.29, round: 0.13,         // scene.js: outline()
  railInset: 0.083, railHeight: 0.034                // where the felt ends and how high the cushion stands
};
export const CHIP = { r: 0.026, h: 0.0092, mass: 0.011 };                    // cards.js: CHIP_R, CHIP_H
export const BUTTON = { r: 0.026 * 1.55, h: 0.0092 * 1.8, mass: 0.03 };      // the dealer button
export const CARD = { w: 0.118, h: 0.166, t: 0.002, mass: 0.0018 };          // cards.js: CARD_W, CARD_H

const S = 100;               // Bullet works in centimetres: it is poor with very small objects
const FIXED = 1 / 60, MAX_CATCH_UP = 4, G = 9.81, MAX_COLUMN = 30;
const HC = CHIP.h * S;

const DYNAMIC = 0, FROZEN = 1, KINEMATIC = 2;

// ------------------------------------------------------------------ small maths

export function tableOutline(t = TABLE, inset = 0, steps = 6) {
  const { halfX: X, halfZ: Z, cornerX: cx, cornerZ: cz, round } = t;
  const corners = [[-cx, -Z], [cx, -Z], [X, -cz], [X, cz], [cx, Z], [-cx, Z], [-X, cz], [-X, -cz]];
  const pts = [];
  corners.forEach((c, i) => {
    const toward = q => {
      const dx = q[0] - c[0], dz = q[1] - c[1], l = Math.hypot(dx, dz), d = Math.min(round, l / 2);
      return [c[0] + dx / l * d, c[1] + dz / l * d];
    };
    const a = toward(corners[(i + 7) % 8]), b = toward(corners[(i + 1) % 8]);
    for (let k = 0; k <= steps; k++) {
      const s = k / steps, u = 1 - s;
      pts.push([u * u * a[0] + 2 * u * s * c[0] + s * s * b[0], u * u * a[1] + 2 * u * s * c[1] + s * s * b[1]]);
    }
  });
  if (!inset) return pts;
  return pts.map((p, i) => {
    const a = pts[(i + pts.length - 1) % pts.length], b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    return [p[0] - dz / l * inset, p[1] + dx / l * inset];
  });
}

function inside(poly, x, z) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) hit = !hit;
  }
  return hit;
}

const qmul = (a, b) => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
});
const qaxis = (x, y, z, a) => { const s = Math.sin(a / 2); return { x: x * s, y: y * s, z: z * s, w: Math.cos(a / 2) }; };
function rotate(q, x, y, z) {
  const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
  return [x + q.w * tx + q.y * tz - q.z * ty, y + q.w * ty + q.z * tx - q.x * tz, z + q.w * tz + q.x * ty - q.y * tx];
}

// the same pose as cards.js draw(): yaw, then tilt (0 = lying flat), then flip (PI = face down)
export function cardQuat(yaw = 0, tilt = 0, flip = 0) {
  return qmul(qmul(qaxis(0, 1, 0, yaw), qaxis(1, 0, 0, tilt - Math.PI / 2)), qaxis(0, 1, 0, flip));
}
export const chipQuat = (yaw = 0) => qaxis(0, 1, 0, yaw);

// poses are [x, y, z, qx, qy, qz, qw] in Bullet units
const quatOf = a => ({ x: a[3], y: a[4], z: a[5], w: a[6] });
function mix(out, a, b, k) {
  for (let i = 0; i < 3; i++) out[i] = a[i] + (b[i] - a[i]) * k;
  const sign = a[3] * b[3] + a[4] * b[4] + a[5] * b[5] + a[6] * b[6] < 0 ? -1 : 1;
  let l = 0;
  for (let i = 3; i < 7; i++) { out[i] = a[i] + (b[i] * sign - a[i]) * k; l += out[i] * out[i]; }
  l = Math.sqrt(l) || 1;
  for (let i = 3; i < 7; i++) out[i] /= l;
  return out;
}
const poseOf = (position, q) => [position.x * S, position.y * S, position.z * S, q.x, q.y, q.z, q.w];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = a + 0x6D2B79F5 >>> 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ loading the engine

let loading = null;
const DOWNLOAD_MS = 60000, TRIES = 3;

// Rejects with `what` if the promise takes longer than ms.
function within(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(what)), ms); })
  ]).finally(() => clearTimeout(timer));
}

async function load(timeout) {
  const found = globalThis.Ammo;
  if (found && found.btVector3) return found;
  const js = new URL('../vendor/ammo.wasm.js', import.meta.url), wasm = new URL('../vendor/ammo.wasm.wasm', import.meta.url);
  let factory = found, wasmBinary;
  if (typeof document === 'undefined') {                      // Node (tests)
    const { createRequire } = await import('node:module');
    const { readFile } = await import('node:fs/promises');
    factory = factory || createRequire(import.meta.url)('../vendor/ammo.wasm.js');
    wasmBinary = await readFile(wasm);
  } else {
    // the download may be slow on a weak connection: it gets its own, long limit
    if (!factory) {
      const s = document.createElement('script');
      await within(new Promise((ok, fail) => {
        s.src = js.href;
        s.onload = ok;
        s.onerror = () => fail(new Error('physics: cannot load ' + js.pathname));
        document.head.appendChild(s);
      }), DOWNLOAD_MS, 'physics: download timed out').catch(error => { s.remove(); throw error; });
      factory = globalThis.Ammo;
    }
    const res = await within(fetch(wasm), DOWNLOAD_MS, 'physics: download timed out');
    if (!res.ok) throw new Error('physics: cannot load ' + wasm.pathname);
    wasmBinary = await within(res.arrayBuffer(), DOWNLOAD_MS, 'physics: download timed out');   // no streaming, so any MIME type works
  }
  // only now the clock for the engine itself
  return within(factory({ wasmBinary }), timeout, 'physics: engine did not start');
}

// Loads Bullet once for the page. The engine has `timeout` ms to start once it has arrived; a failed download or
// start is tried again a couple of times. Rejects after the last try, so the game goes on with simple motion.
export function loadAmmo(timeout = 10000) {
  if (!loading) {
    loading = (async () => {
      for (let tries = 1; ; tries++) {
        try { return await load(timeout); } catch (error) {
          if (tries >= TRIES) throw error;
          await new Promise(again => setTimeout(again, 2000 * tries));
        }
      }
    })();
    loading.catch(() => { loading = null; });
  }
  return loading;
}

export async function createPhysics(options = {}) {
  return makeWorld(options.ammo || await loadAmmo(options.timeout), options);
}

// ------------------------------------------------------------------ the world

function makeWorld(A, options) {
  const table = { ...TABLE, ...options.table };
  const sides = options.chipSides || 10, maxAwake = options.maxAwake || 120;
  const budgetMs = options.stepBudgetMs || 2;                 // two steps a frame: 4 ms at 30 fps
  const floorY = table.top * S;
  const rand = seeded(options.seed === undefined ? 7 : options.seed);
  const edge = tableOutline(table, -0.012);                   // past this a thing has left the table

  const config = new A.btDefaultCollisionConfiguration();
  const dispatcher = new A.btCollisionDispatcher(config);
  const broadphase = new A.btDbvtBroadphase();
  const solver = new A.btSequentialImpulseConstraintSolver();
  const world = new A.btDiscreteDynamicsWorld(dispatcher, broadphase, solver, config);
  const v1 = new A.btVector3(0, 0, 0), v2 = new A.btVector3(0, 0, 0);   // scratch: Bullet copies what it is given
  const q1 = new A.btQuaternion(0, 0, 0, 1), t1 = new A.btTransform();

  v1.setValue(0, -G * S, 0);
  world.setGravity(v1);
  world.getSolverInfo().set_m_numIterations(options.iterations || 10);
  world.getSolverInfo().set_m_splitImpulse(true);
  world.getDispatchInfo().set_m_enableSatConvex(true);       // flat faces meet in several points: stable resting

  const vec = (v, x, y, z) => { v.setValue(x, y, z); return v; };
  const setT = a => {
    t1.setIdentity();
    t1.setOrigin(vec(v2, a[0], a[1], a[2]));
    q1.setValue(a[3], a[4], a[5], a[6]);
    t1.setRotation(q1);
    return t1;
  };

  // ---------------------------------------------------------------- shapes

  const shapes = new Map();
  function hull(key, points) {
    let shape = shapes.get(key);
    if (shape) return shape;
    shape = new A.btConvexHullShape();
    for (const [x, y, z] of points()) shape.addPoint(vec(v1, x, y, z), true);
    shape.setMargin(0.01);
    shape.recalcLocalAabb();
    shape.initializePolyhedralFeatures();
    shapes.set(key, shape);
    return shape;
  }
  const boxPoints = (x, y, z) => {
    const out = [];
    for (const a of [-x, x]) for (const b of [-y, y]) for (const c of [-z, z]) out.push([a, b, c]);
    return out;
  };
  const boxShape = (x, y, z) => hull(`box ${x} ${y} ${z}`, () => boxPoints(x, y, z));
  const prismShape = (r, h) => hull(`prism ${r} ${h}`, () => {
    const out = [], rr = r / Math.sqrt((1 + Math.cos(Math.PI / sides)) / 2);
    for (let i = 0; i < sides; i++) {
      const a = i / sides * Math.PI * 2;
      out.push([rr * Math.cos(a), h / 2, rr * Math.sin(a)], [rr * Math.cos(a), -h / 2, rr * Math.sin(a)]);
    }
    return out;
  });

  function makeBody(shape, mass, pose, friction, restitution) {
    const motion = new A.btDefaultMotionState(setT(pose));
    vec(v1, 0, 0, 0);
    if (mass) shape.calculateLocalInertia(mass, v1);
    const inertia = [v1.x(), v1.y(), v1.z()];
    const info = new A.btRigidBodyConstructionInfo(mass, motion, shape, v1);
    const body = new A.btRigidBody(info);
    A.destroy(info);
    body.setFriction(friction);
    body.setRestitution(restitution);
    return { body, motion, inertia };
  }

  // ---------------------------------------------------------------- felt and rails (never move)

  const FELT = 1, RAILS = 2;
  const statics = [];
  function addStatic(uid, shape, pose, friction, restitution) {
    const b = makeBody(shape, 0, pose, friction, restitution);
    b.body.setUserIndex(uid);
    world.addRigidBody(b.body);
    statics.push(b);
  }
  addStatic(FELT, boxShape(table.halfX * S, 10, table.halfZ * S), [0, floorY - 10, 0, 0, 0, 0, 1], 1, 0.35);
  {
    const line = tableOutline(table, table.railInset, 2);
    const thick = (table.railInset + 0.004) * S, up = table.railHeight * S, down = 8;
    line.forEach((a, i) => {
      const b = line[(i + 1) % line.length];
      const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
      if (l < 0.002) return;
      const nx = dz / l, nz = -dx / l;                          // outward
      const q = chipQuat(Math.atan2(-dz, dx));
      addStatic(RAILS, boxShape(+((l * S + thick * 0.6) / 2).toFixed(3), (up + down) / 2, thick / 2), [
        (a[0] + b[0]) / 2 * S + nx * thick / 2, floorY + (up - down) / 2, (a[1] + b[1]) / 2 * S + nz * thick / 2,
        q.x, q.y, q.z, q.w], 0.6, 0.6);
    });
  }

  // ---------------------------------------------------------------- records (one Bullet body) and things

  const recs = new Map();
  let nextRec = 10, nextThing = 1, clock = 0, acc = 0, frame = 0, disposed = false;
  let lastMs = 0, avgMs = 0, listener = options.onImpact || null, respawnListener = options.onRespawn || null;

  class Thing {
    constructor(kind, denom) {
      this.id = nextThing++;
      this.kind = kind;                        // 'chip' | 'card' | 'button' | 'pusher'
      this.denom = denom;
      this.position = { x: 0, y: 0, z: 0 };
      this.quaternion = { x: 0, y: 0, z: 0, w: 1 };
      this.onImpact = null;
      this.data = null;                        // free for the caller
      this.rec = null;
      this.level = 0;                          // place in its column, from the bottom
      this.off = [0, 0, 0];                    // small x, z (units) and turn inside the column
      this.home = null;                        // where it comes back to if it leaves the table
    }
    get asleep() { return !!this.rec && this.rec.state === FROZEN; }
    get held() { return !!this.rec && this.rec.held; }
    get pinned() { return !!this.rec && this.rec.pinned; }
  }

  // ---- shape and size of a record
  function describe(type, items) {
    if (type === 'card') {
      const hw = CARD.w * S / 2, hh = CARD.h * S / 2, ht = CARD.t * S / 2;
      return { shape: boxShape(hw, hh, ht), mass: CARD.mass, hw, hh, ht, r: 6, halfH: ht, bound: Math.hypot(hw, hh),
        friction: 0.36, restitution: 0.05, angDamp: 0.15, ccd: ht, vmax: 500 };
    }
    if (type === 'pusher') return null;
    const def = type === 'button' ? BUTTON : CHIP, n = items.length;
    const r = def.r * S, halfH = def.h * S * n / 2;
    const flat = r / Math.sqrt((1 + Math.cos(Math.PI / sides)) / 2) * Math.cos(Math.PI / sides);   // centre to a rim facet
    return { shape: prismShape(r, halfH * 2), mass: def.mass * n, r, flat, halfH, bound: Math.hypot(r, halfH),
      friction: 0.55, restitution: 0.3, angDamp: 0.08, ccd: Math.min(def.h * S / 2, r), vmax: 400 };
  }

  function createRec(type, items, pose, state = DYNAMIC, extra) {
    const d = extra || describe(type, items);
    const made = makeBody(d.shape, d.mass, pose, d.friction, d.restitution);
    const rec = {
      ...d, ...made, type, items, uid: nextRec++, state: DYNAMIC, held: false, pinned: false,
      cur: pose.slice(), prev: pose.slice(), speed: 0, ema: 0.3, emaW: 1, calm: 0, noFreeze: 0, lastHit: -1,
      supports: new Set(), tween: null, target: null, history: null, dirty: true, dead: false, noMerge: 0, aim: null, edge: 0, slow: 0,
      phase: rand() * 6.28
    };
    rec.body.setUserIndex(rec.uid);
    rec.body.setActivationState(4);                             // Bullet's own sleeping is off; freeze() replaces it
    if (type !== 'pusher') {
      rec.body.setDamping(0, d.angDamp);
      rec.body.setCcdMotionThreshold(d.ccd);                    // fast things are swept so they cannot skip through
      rec.body.setCcdSweptSphereRadius(d.ccd * 0.9);
    }
    world.addRigidBody(rec.body);
    if (state === DYNAMIC && type !== 'pusher') {                // never start out inside the felt
      guard(rec);
      read(rec);
      rec.prev = rec.cur.slice();
    }
    recs.set(rec.uid, rec);
    items.forEach((t, i) => { t.rec = rec; t.level = i; });
    if (state === FROZEN) freeze(rec);
    else if (state === KINEMATIC) makeKinematic(rec);
    publishRec(rec, 1);
    return rec;
  }

  function destroyRec(rec, wakeOthers = true) {
    if (rec.dead) return;
    rec.dead = true;
    if (rec.tween) { const t = rec.tween; rec.tween = null; t.done(); }
    recs.delete(rec.uid);
    world.removeRigidBody(rec.body);
    A.destroy(rec.body);
    A.destroy(rec.motion);
    if (wakeOthers) wakeDependents(rec);
  }

  function setMass(rec, mass) {
    vec(v1, ...(mass ? rec.inertia : [0, 0, 0]));
    rec.body.setMassProps(mass, v1);
    rec.body.updateInertiaTensor();
  }
  function setVelocity(rec, v, w) {                             // units/s and rad/s
    rec.body.setLinearVelocity(vec(v1, v[0], v[1], v[2]));
    rec.body.setAngularVelocity(vec(v1, w[0], w[1], w[2]));
  }

  function freeze(rec, supports) {
    if (rec.type === 'pusher') return;
    setVelocity(rec, [0, 0, 0], [0, 0, 0]);
    setMass(rec, 0);
    rec.body.setCollisionFlags((rec.body.getCollisionFlags() & ~2) | 1);
    rec.body.forceActivationState(2);
    rec.state = FROZEN;
    rec.held = false;
    rec.supports = supports || supportsUnder(rec);
    rec.speed = rec.ema = rec.emaW = 0;
    rec.prev = rec.cur.slice();
    rec.dirty = true;
  }

  function thaw(rec, force = false) {
    if (rec.state !== FROZEN || rec.dead || (rec.pinned && !force)) return;
    rec.pinned = false;
    rec.body.setCollisionFlags(rec.body.getCollisionFlags() & ~3);
    setMass(rec, rec.mass);
    rec.body.forceActivationState(4);
    rec.state = DYNAMIC;
    rec.calm = 0;
    rec.ema = rec.emaW = 0.2;
    rec.noFreeze = clock + 0.25;
    rec.supports = new Set();
    wakeDependents(rec);
  }

  function wakeDependents(rec) {
    for (const r of recs.values()) if (r.state === FROZEN && r.supports.has(rec.uid)) thaw(r);
  }

  function makeKinematic(rec) {
    setMass(rec, 0);
    rec.body.setCollisionFlags((rec.body.getCollisionFlags() & ~5) | 2);
    rec.ghost = false;
    rec.body.forceActivationState(4);
    rec.state = KINEMATIC;
    rec.pinned = false;
    rec.supports = new Set();
    rec.target = rec.cur.slice();
    rec.motion.setWorldTransform(setT(rec.cur));
  }

  // a carried thing that touches nothing: no contact response
  function haunt(rec) {
    rec.ghost = true;
    rec.body.setCollisionFlags(rec.body.getCollisionFlags() | 4);
  }

  function makeDynamic(rec) {
    rec.body.setCollisionFlags(rec.body.getCollisionFlags() & ~7);
    rec.ghost = false;
    setMass(rec, rec.mass);
    rec.body.forceActivationState(4);
    rec.state = DYNAMIC;
    rec.held = false;
    rec.calm = 0;
    rec.ema = rec.emaW = 0.3;
    rec.noFreeze = clock + 0.25;
  }

  function read(rec) {
    const t = rec.body.getWorldTransform(), o = t.getOrigin(), c = rec.cur;
    c[0] = o.x(); c[1] = o.y(); c[2] = o.z();
    const q = t.getRotation();
    c[3] = q.x(); c[4] = q.y(); c[5] = q.z(); c[6] = q.w();
  }
  function place(rec, pose) {                                    // jump there
    rec.body.setWorldTransform(setT(pose));
    rec.motion.setWorldTransform(t1);
    rec.cur = pose.slice();
    rec.prev = pose.slice();
    rec.dirty = true;
  }

  // where an item sits relative to its record's centre
  // where a thing sits inside its body; a lone chip sits at the middle, whatever offset it had in a column
  const itemLocal = (rec, t) => rec.type === 'chips' && rec.items.length > 1
    ? [t.off[0], (t.level - (rec.items.length - 1) / 2) * HC, t.off[1]] : [0, 0, 0];
  function itemPose(rec, t, pose = rec.cur) {
    const q = quatOf(pose), l = itemLocal(rec, t), r = rotate(q, l[0], l[1], l[2]);
    const turned = t.off[2] ? qmul(q, chipQuat(t.off[2])) : q;
    return [pose[0] + r[0], pose[1] + r[1], pose[2] + r[2], turned.x, turned.y, turned.z, turned.w];
  }

  const drawn = [0, 0, 0, 0, 0, 0, 0];
  function publishRec(rec, alpha) {
    const pose = alpha >= 1 ? rec.cur : mix(drawn, rec.prev, rec.cur, alpha);
    for (const t of rec.items) {
      const a = rec.items.length === 1 ? pose : itemPose(rec, t, pose);
      t.position.x = a[0] / S; t.position.y = a[1] / S; t.position.z = a[2] / S;
      t.quaternion.x = a[3]; t.quaternion.y = a[4]; t.quaternion.z = a[5]; t.quaternion.w = a[6];
    }
  }

  const upY = a => 1 - 2 * (a[3] * a[3] + a[5] * a[5]);          // how upright a chip is (1 = flat)
  const normalY = a => 2 * (a[4] * a[5] - a[3] * a[6]);          // a card's face direction, up part
  // half the height of the body as it is turned now
  function extentY(rec, a, radius = rec.r) {
    const x = a[3], y = a[4], z = a[5], w = a[6];
    if (rec.type === 'card') {
      return Math.abs(2 * (x * y + z * w)) * rec.hw + Math.abs(1 - 2 * (x * x + z * z)) * rec.hh + Math.abs(2 * (y * z - x * w)) * rec.ht;
    }
    const u = upY(a);
    return Math.abs(u) * rec.halfH + Math.sqrt(Math.max(0, 1 - u * u)) * radius;
  }

  // things directly underneath (used when a record is frozen without contact points)
  function supportsUnder(rec) {
    const out = new Set(), bottom = rec.cur[1] - extentY(rec, rec.cur);
    if (bottom < floorY + 0.4) out.add(FELT);
    for (const o of recs.values()) {
      if (o === rec || o.type === 'pusher' || o.ghost) continue;
      const top = o.cur[1] + extentY(o, o.cur);
      if (Math.abs(top - bottom) > 0.5 || o.cur[1] >= rec.cur[1]) continue;
      const reach = (o.type === 'card' ? o.hh : o.r) + (rec.type === 'card' ? rec.hh : rec.r);
      if (Math.hypot(o.cur[0] - rec.cur[0], o.cur[2] - rec.cur[2]) < reach * 0.85) out.add(o.uid);
    }
    return out;
  }

  // ---------------------------------------------------------------- columns

  // Take a column apart from `level` up. The rest stays as a shorter column. Returns the loose records.
  function breakColumn(rec, level = 0, opts = {}) {
    if (rec.type !== 'chips' || rec.dead || rec.items.length < 1) return [];
    read(rec);
    const wasDynamic = rec.state === DYNAMIC, lv = rec.body.getLinearVelocity();
    const v = wasDynamic ? [lv.x(), lv.y(), lv.z()] : [0, 0, 0];
    const av = rec.body.getAngularVelocity(), w = wasDynamic ? [av.x(), av.y(), av.z()] : [0, 0, 0];
    const all = rec.items, poses = all.map(t => itemPose(rec, t));
    const centre = rec.cur.slice();
    const pinned = rec.pinned, from = clamp(level, 0, all.length - 1);
    destroyRec(rec, false);
    const made = [];
    const push = (r, pose) => {
      const rx = pose[0] - centre[0], ry = pose[1] - centre[1], rz = pose[2] - centre[2];
      const scatter = opts.scatter || 0;
      setVelocity(r, [
        v[0] + w[1] * rz - w[2] * ry + (rand() - 0.5) * scatter,
        v[1] + w[2] * rx - w[0] * rz,
        v[2] + w[0] * ry - w[1] * rx + (rand() - 0.5) * scatter], w);
      r.noFreeze = clock + 0.2;
      r.noMerge = clock + 0.3;                    // or a struck stack would knit itself together again
      r.ema = r.emaW = 0.3;
      made.push(r);
    };
    if (from > 0) {
      const base = all.slice(0, from), mid = [0, 1, 2].map(i => (poses[0][i] + poses[from - 1][i]) / 2);
      const q = quatOf(centre);
      base.forEach((t, i) => { t.level = i; });
      const pose = [centre[0], mid[1], centre[2], q.x, q.y, q.z, q.w];
      const r = createRec('chips', base, pose, pinned ? FROZEN : DYNAMIC);
      r.pinned = pinned;
      if (!pinned) push(r, pose);
    }
    for (let i = from; i < all.length; i++) {
      const t = all[i];
      t.off = [0, 0, 0];
      t.level = 0;
      push(createRec('chips', [t], poses[i]), poses[i]);
    }
    for (const r of recs.values()) if (r.state === FROZEN && r.supports.has(rec.uid)) thaw(r);
    return made;
  }

  // pull some chips out of their columns into one new column record, in the order given
  function gatherChips(things, pose) {
    const set = new Set(things), touched = new Set(things.map(t => t.rec));
    for (const rec of touched) {
      if (rec.items.length === 1) { destroyRec(rec); continue; }
      const keep = rec.items.filter(t => !set.has(t));
      if (!keep.length) { destroyRec(rec); continue; }
      const q = rec.cur, bottom = itemPose(rec, rec.items[0]);
      const base = [q[0], bottom[1] + (keep.length - 1) * HC / 2, q[2], q[3], q[4], q[5], q[6]];
      destroyRec(rec);
      createRec('chips', keep, base);
    }
    things.forEach(t => { t.off = [(rand() - 0.5) * 0.12, (rand() - 0.5) * 0.12, rand() * 6.28]; });
    return createRec('chips', things, pose);
  }

  // chips resting squarely on other chips become part of their column
  function merge() {
    const flat = [];
    for (const r of recs.values()) {
      if (r.type === 'chips' && r.state !== KINEMATIC && upY(r.cur) > 0.98 &&
        (r.state === FROZEN || (r.speed < 0.2 && clock > r.noMerge))) flat.push(r);
    }
    if (flat.length < 2) return;
    flat.sort((a, b) => a.cur[1] - b.cur[1]);
    for (let i = 0; i < flat.length; i++) {
      let base = flat[i];
      if (base.dead) continue;
      for (let j = i + 1; j < flat.length; j++) {
        const top = flat[j];
        if (top.dead || top.pinned || base.items.length + top.items.length > MAX_COLUMN) continue;
        if (Math.abs((top.cur[1] - top.halfH) - (base.cur[1] + base.halfH)) > HC * 0.45) continue;
        if (Math.hypot(top.cur[0] - base.cur[0], top.cur[2] - base.cur[2]) > base.r * 0.55) continue;
        base = join(base, top);
      }
    }
  }

  function join(base, top) {
    const items = [...base.items, ...top.items];
    const bottomY = base.cur[1] - base.halfH, x = base.cur[0], z = base.cur[2];
    const yawOf = a => { const d = rotate(quatOf(a), 1, 0, 0); return Math.atan2(-d[2], d[0]); };
    const yaw = yawOf(base.cur), c = Math.cos(yaw), s = Math.sin(yaw);
    const placed = [];
    for (const rec of [base, top]) {
      for (const t of rec.items) {
        const a = itemPose(rec, t), dx = a[0] - x, dz = a[2] - z, max = 0.3;   // a hand-made, not quite true stack
        placed.push([clamp(c * dx - s * dz, -max, max), clamp(s * dx + c * dz, -max, max), yawOf(a) - yaw]);
      }
    }
    const pinned = base.pinned, supports = base.state === FROZEN ? base.supports : null;   // else it may be in the air
    destroyRec(base, false);
    destroyRec(top, false);
    items.forEach((t, i) => { t.off = placed[i]; });
    const q = chipQuat(yaw);
    const rec = createRec('chips', items, [x, bottomY + items.length * HC / 2, z, q.x, q.y, q.z, q.w]);
    if (supports) freeze(rec, supports);
    rec.pinned = pinned;
    for (const r of recs.values()) {                               // whatever rested on the old parts rests on this
      if (r !== rec && (r.supports.delete(base.uid) | r.supports.delete(top.uid))) r.supports.add(rec.uid);
    }
    return rec;
  }

  // ---------------------------------------------------------------- forces and safety nets

  const AIR_NORMAL = 7.6, AIR_EDGE = 0.25;   // per metre: a falling card settles near 1.1 m/s, a thrown one glides
  function airDrag(rec, h) {
    const lv = rec.body.getLinearVelocity();
    const v = [lv.x() / S, lv.y() / S, lv.z() / S], speed = Math.hypot(...v);
    if (speed < 0.25) return;
    const q = quatOf(rec.cur), n = rotate(q, 0, 0, 1);
    const vn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
    const vt = [v[0] - n[0] * vn, v[1] - n[1] * vn, v[2] - n[2] * vn], edge = Math.hypot(...vt);
    const vn2 = vn / (1 + AIR_NORMAL * Math.abs(vn) * h), keep = 1 / (1 + AIR_EDGE * edge * h);
    rec.body.setLinearVelocity(vec(v1, (vt[0] * keep + n[0] * vn2) * S, (vt[1] * keep + n[1] * vn2) * S, (vt[2] * keep + n[2] * vn2) * S));

    // flutter: the air pushes ahead of the middle, toward the leading edge
    const av = rec.body.getAngularVelocity();
    const back = { x: -q.x, y: -q.y, z: -q.z, w: q.w };
    const w = rotate(back, av.x(), av.y(), av.z());                 // in the card's own frame
    const steady = 1 / (1 + 0.3 * Math.abs(w[2]));                 // a spinning card holds its line, as when pitched
    if (edge > 0.05) {
      const lever = 0.18 * CARD.w * (edge / speed) / edge * steady, J = CARD.mass * (vn2 - vn);
      const r = rotate(back, vt[0] * lever, vt[1] * lever, vt[2] * lever);
      w[0] += clamp(r[1] * J / (CARD.mass * CARD.h * CARD.h / 12), -4, 4);
      w[1] += clamp(-r[0] * J / (CARD.mass * CARD.w * CARD.w / 12), -4, 4);
    }
    w[0] += Math.sin(clock * 13 + rec.phase) * Math.abs(vn) * 14 * h * steady;   // a flat drop still rocks
    const tumble = 1 / (1 + 1.5 * h);
    w[0] *= tumble; w[1] *= tumble; w[2] /= 1 + 0.3 * h;
    const out = rotate(q, w[0], w[1], w[2]);
    rec.body.setAngularVelocity(vec(v1, out[0], out[1], out[2]));
  }

  // a practised dealer: a pitched card is eased toward its spot while it slides (collisions still win)
  function deliver(rec) {
    const aim = rec.aim, c = rec.cur, dx = aim.x - c[0] / S, dz = aim.z - c[2] / S, r = Math.hypot(dx, dz);
    const v = rec.body.getLinearVelocity(), vx = v.x() / S, vz = v.z() / S;
    if (r < 0.005 || clock > aim.until || Math.hypot(vx, vz) < 0.02) { rec.aim = null; return; }
    if (c[1] - floorY > 0.5) return;                              // not while still in the air
    const want = Math.sqrt(2 * 3.7 * r);
    let ax = dx / r * want - vx, az = dz / r * want - vz;
    const k = Math.min(1, 0.09 / (Math.hypot(ax, az) || 1));
    rec.body.setLinearVelocity(vec(v1, (vx + ax * k) * S, v.y(), (vz + az * k) * S));
  }

  // felt drags on a rolling chip; without this a chip on its edge can circle the table for ever
  function rollDrag(rec, h) {
    if (Math.abs(upY(rec.cur)) > 0.5 || rec.cur[1] - floorY > rec.r * 1.1) return;
    const k = Math.max(0, 1 - 1.4 * h), v = rec.body.getLinearVelocity();
    rec.body.setLinearVelocity(vec(v1, v.x() * k, v.y(), v.z() * k));
    const w = rec.body.getAngularVelocity();
    rec.body.setAngularVelocity(vec(v1, w.x() * k, w.y() * k, w.z() * k));
  }

  // nothing may sink through the felt, however hard it was thrown
  function guard(rec) {
    const t = rec.body.getWorldTransform(), o = t.getOrigin();
    const x = o.x(), y = o.y(), z = o.z();
    if (Math.abs(x) > table.halfX * S || Math.abs(z) > table.halfZ * S) return;
    if (y - rec.bound > floorY) return;
    const q = t.getRotation();
    // the chip's inner radius: a chip resting on a rim facet must not be lifted off the felt
    const low = y - extentY(rec, [0, 0, 0, q.x(), q.y(), q.z(), q.w()], rec.flat) - floorY;
    if (low >= -0.05) return;
    o.setY(y - low - 0.05);
    const v = rec.body.getLinearVelocity();
    if (v.y() < 0) rec.body.setLinearVelocity(vec(v1, v.x(), -v.y() * 0.08, v.z()));
  }

  function respawn(rec, above = 0) {
    const home = rec.items[0].home || { x: 0, y: table.top + 0.05, z: 0 };
    const q = rec.type === 'card' ? cardQuat(0, 0, Math.PI) : chipQuat(0);
    if (rec.items.length > 1) { breakColumn(rec, 0).forEach((r, i) => respawn(r, i * CHIP.h * 1.3)); return; }
    // never back into the same place as something else that just came back
    place(rec, [home.x * S, (Math.max(home.y, table.top + 0.03) + above) * S, home.z * S, q.x, q.y, q.z, q.w]);
    setVelocity(rec, [0, 0, 0], [0, 0, 0]);
    rec.ema = 0.3; rec.calm = 0; rec.noFreeze = clock + 0.2;
    if (respawnListener) respawnListener(rec.items[0]);
  }

  // a sleeping thing wakes before something moving reaches it, so momentum passes on properly
  function reachOut(h) {
    const movers = [];
    for (const m of recs.values()) {
      if (m.state === DYNAMIC && m.speed > 0.25) movers.push(m);
      else if (m.state === KINEMATIC && !m.ghost && m.speed > 0.015) movers.push(m);
    }
    if (!movers.length) return;
    for (const m of movers) {
      if (m.dead) continue;
      const mr = m.type === 'card' ? 7 : m.r, step = m.speed * S * h * 2 + 0.3;
      const c = m.cur;
      let vx, vz;
      if (m.state === DYNAMIC) { const v = m.body.getLinearVelocity(); vx = v.x() / S; vz = v.z() / S; }
      else { vx = (m.target[0] - c[0]) / h / S; vz = (m.target[2] - c[2]) / h / S; }
      const hard = m.state === KINEMATIC ? Math.hypot(vx, vz) > 0.5 : m.mass * Math.hypot(vx, vz) > 0.008;
      // something dropping straight down lands on a resting thing without budging it
      if (m.state === DYNAMIC && Math.hypot(vx, vz) < 0.2 && m.speed < 1.8) continue;
      for (const r of [...recs.values()]) {
        if (r === m || r.dead || r.pinned || r.state === KINEMATIC) continue;
        // a card is far too light to shift a stack of chips: it stops or glances off one that stays put
        if (m.type === 'card' && r.type !== 'card') continue;
        const column = r.type === 'chips' && r.items.length > 1;
        if (r.state !== FROZEN && !(column && hard)) continue;
        const rr = r.type === 'card' ? 8 : r.r;
        const flat = Math.hypot(c[0] - r.cur[0], c[2] - r.cur[2]);
        if (flat > mr + rr + step) continue;
        // only what it is heading for, or already touches: something leaving a stack does not strike it
        const ax = r.cur[0] - c[0], az = r.cur[2] - c[2], going = Math.hypot(vx, vz) || 1;
        const ahead = ax * vx + az * vz > 0 && Math.abs(ax * vz - az * vx) / going < mr + rr;
        if (!ahead && flat > mr + rr) continue;
        const tall = extentY(r, r.cur), mine = m.type === 'card' ? 1.5 : m.halfH;
        if (Math.abs(c[1] - r.cur[1]) > tall + mine + step) continue;
        const bottom = r.cur[1] - tall;
        if (column && hard && ahead && c[1] - mine < r.cur[1] + tall - HC * 0.6) {
          breakColumn(r, Math.floor((c[1] - mine * 0.5 - bottom) / HC), { scatter: 6 });   // hit from the side
        } else thaw(r);
      }
    }
  }

  // ---------------------------------------------------------------- impacts and settling

  // for each record in `want`: who it touches, the hardest contact and whether something holds it up
  function contacts(want) {
    const out = new Map();
    for (let i = 0, n = dispatcher.getNumManifolds(); i < n; i++) {
      const m = dispatcher.getManifoldByIndexInternal(i), count = m.getNumContacts();
      if (!count) continue;
      const a = m.getBody0().getUserIndex(), b = m.getBody1().getUserIndex();
      const wa = want.has(a), wb = want.has(b);
      if (!wa && !wb) continue;
      let near = false, impulse = -1, point = null;
      for (let j = 0; j < count; j++) {
        const p = m.getContactPoint(j);
        if (p.getDistance() < 0.15) near = true;
        const imp = p.getAppliedImpulse();
        if (imp > impulse) { impulse = imp; point = p; }
      }
      if (!near) continue;
      const at = point.getPositionWorldOnB(), pos = [at.x(), at.y(), at.z()];
      for (const [me, other] of [[a, b], [b, a]]) {
        if (!want.has(me)) continue;
        let e = out.get(me);
        if (!e) out.set(me, e = { supports: new Set(), others: 0, hardest: -1, other: 0, at: null });
        const rec = recs.get(me), o = recs.get(other);
        if (other === FELT || other === RAILS) e.supports.add(other);
        else if (o && o.type !== 'pusher' && !o.ghost) { e.others++; if (o.cur[1] < rec.cur[1] + 0.3) e.supports.add(other); }
        if (impulse > e.hardest) { e.hardest = impulse; e.other = other; e.at = pos; }
      }
    }
    return out;
  }

  const surfaceOf = uid => uid === FELT ? 'felt' : uid === RAILS ? 'rail'
    : recs.has(uid) ? (recs.get(uid).type === 'chips' ? 'chip' : recs.get(uid).type) : 'felt';

  function report(hits) {
    const touched = contacts(new Set(hits.map(x => x.rec.uid)));
    hits.sort((a, b) => b.speed - a.speed);
    let sent = 0;
    for (const { rec, speed } of hits) {
      const e = touched.get(rec.uid);
      if (!e || rec.dead) continue;
      rec.lastHit = clock;
      if (rec.type === 'chips' && rec.items.length > 1 && speed > 0.6) breakColumn(rec, 0, { scatter: 8 });
      if (sent >= 6) continue;
      sent++;
      const other = recs.get(e.other);
      const hit = {
        body: rec.items[0], other: other ? other.items[0] : null, surface: surfaceOf(e.other),
        kind: rec.type === 'chips' ? 'chip' : rec.type, speed,
        position: { x: e.at[0] / S, y: e.at[1] / S, z: e.at[2] / S }
      };
      if (hit.body.onImpact) hit.body.onImpact(hit);
      if (listener) listener(hit);
    }
  }

  // how far from lying flat (0) toward standing on its edge (1)
  const onEdge = rec => rec.type === 'card' ? 1 - Math.abs(normalY(rec.cur)) > 0.5
    : rec.items.length === 1 && Math.abs(upY(rec.cur)) < 0.4;

  function settle(h) {
    const strain = clamp(avgMs / budgetMs, 1, 4);              // a slow device lets things rest sooner
    const look = new Set();
    let awake = 0;
    for (const rec of [...recs.values()]) {
      if (rec.dead || rec.state !== DYNAMIC) continue;
      const [x, y, z] = rec.cur;
      if (!(y > floorY - 8) || !inside(edge, x / S, z / S)) { respawn(rec); continue; }
      awake++;
      if (rec.type === 'chips' && rec.items.length > 1 && upY(rec.cur) < 0.88) { breakColumn(rec, 0, { scatter: 3 }); continue; }
      const av = rec.body.getAngularVelocity(), w = Math.hypot(av.x(), av.y(), av.z());
      rec.ema += (rec.speed - rec.ema) * 0.25;
      rec.emaW += (w - rec.emaW) * 0.25;
      // a lone twitch from the solver only sets the count back a little
      rec.calm = rec.ema < 0.05 * strain && rec.emaW < 2.2 * strain ? rec.calm + h : Math.max(0, rec.calm - h * 2);
      rec.edge = rec.ema < 0.15 && onEdge(rec) ? rec.edge + h : 0;
      // creeping or buzzing in one place for a second and a half is the solver, not the game: damp it out
      rec.slow = rec.ema < 0.2 && rec.emaW < 10 ? rec.slow + h : 0;
      if (rec.slow > 1.5 && !onEdge(rec)) {
        const lv = rec.body.getLinearVelocity();
        lv.op_mul(0.85); rec.body.setLinearVelocity(lv);
        const spin = rec.body.getAngularVelocity();
        spin.op_mul(0.85); rec.body.setAngularVelocity(spin);
      }
      if ((rec.calm > 0.3 / strain && clock > rec.noFreeze) || rec.edge > 0.5) look.add(rec.uid);
    }
    if (awake > maxAwake) {                                      // over budget: rest the quietest first
      [...recs.values()].filter(r => r.state === DYNAMIC).sort((a, b) => a.ema - b.ema)
        .slice(0, awake - maxAwake).forEach(r => { if (r.ema < 0.2) look.add(r.uid); });
    }
    if (!look.size) return;
    const touched = contacts(look);
    for (const uid of look) {
      const rec = recs.get(uid), e = touched.get(uid);
      if (!rec || !e || !e.supports.size) continue;
      const alone = !e.others && !e.supports.has(RAILS);
      const level = Math.abs(rec.type === 'card' ? normalY(rec.cur) : upY(rec.cur));
      if (alone && level < 0.97 && !onEdge(rec)) continue;         // still on its way down: let it land
      if (onEdge(rec) && alone) {                                  // nothing to lean on: tip it over
        const q = quatOf(rec.cur), axis = rec.type === 'card' ? rotate(q, 0, 0, 1) : rotate(q, 0, 1, 0);
        const l = Math.hypot(axis[0], axis[2]) || 1, side = axis[1] < 0 ? -1 : 1;
        const dx = -axis[0] / l * side, dz = -axis[2] / l * side;  // the way it is already leaning
        const turn = 5.5, arm = rec.type === 'card' ? rec.hw : rec.flat;
        setVelocity(rec, [dx * turn * arm, 0, dz * turn * arm], [dz * turn, 0, -dx * turn]);
        rec.calm = rec.edge = rec.slow = 0;
        continue;
      }
      freeze(rec, e.supports);
    }
  }

  // ---------------------------------------------------------------- the step

  function advanceKinematic(h, stepsLeft) {
    for (const rec of recs.values()) {
      if (rec.state !== KINEMATIC) continue;
      const tw = rec.tween;
      if (tw) {
        tw.t += h;
        const k = clamp((tw.t - tw.delay) / tw.dur, 0, 1), e = k * k * (3 - 2 * k);
        mix(rec.target, tw.from, tw.to, e);
        rec.target[1] += Math.sin(Math.PI * k) * tw.lift;
      } else if (rec.goal) {
        // share the hand's movement over the steps of this frame, so it pushes at its real speed
        mix(rec.target, rec.cur, rec.goal, 1 / stepsLeft);
      }
      const d = Math.hypot(rec.target[0] - rec.cur[0], rec.target[1] - rec.cur[1], rec.target[2] - rec.cur[2]);
      const max = 6 * S * h;                                     // a paw is never faster than 6 m/s
      if (d > max) mix(rec.target, rec.cur, rec.target, max / d);
      rec.speed = Math.min(d, max) / h / S;
    }
  }

  const before = [];
  function fixedStep(h, stepsLeft) {
    clock += h;
    frame++;
    advanceKinematic(h, stepsLeft);

    let fastest = 0;
    for (const rec of recs.values()) {
      if (rec.state !== DYNAMIC) continue;
      const lv = rec.body.getLinearVelocity(), av = rec.body.getAngularVelocity();
      let s = Math.hypot(lv.x(), lv.y(), lv.z());
      if (s > rec.vmax) { lv.op_mul(rec.vmax / s); rec.body.setLinearVelocity(lv); s = rec.vmax; }
      if (Math.hypot(av.x(), av.y(), av.z()) > 45) { av.op_mul(45 / Math.hypot(av.x(), av.y(), av.z())); rec.body.setAngularVelocity(av); }
      if (rec.type === 'card') { airDrag(rec, h); if (rec.aim) deliver(rec); } else rollDrag(rec, h);
      rec.speed = s / S;
      if (s > fastest) fastest = s;
    }
    reachOut(h);

    before.length = 0;
    let live = false;
    for (const rec of recs.values()) {
      if (rec.state === FROZEN) continue;
      live = true;
      rec.prev = rec.cur.slice();
      if (rec.state === DYNAMIC) { const v = rec.body.getLinearVelocity(); before.push([rec, v.x(), v.y(), v.z()]); }
    }
    if (!live) return;

    const sub = fastest > 200 ? 2 : 1;
    for (let k = 0; k < sub; k++) {
      for (const rec of recs.values()) {
        if (rec.state === KINEMATIC) rec.motion.setWorldTransform(setT(mix(drawn, rec.cur, rec.target, (k + 1) / sub)));
      }
      world.stepSimulation(h / sub, 0, h / sub);
      for (const rec of recs.values()) if (rec.state === DYNAMIC) guard(rec);
    }

    const done = [];
    for (const rec of recs.values()) {
      if (rec.state === FROZEN) continue;
      read(rec);
      rec.dirty = true;
      if (rec.state === KINEMATIC) {
        if (rec.history) {
          rec.history.push([clock, rec.cur[0], rec.cur[1], rec.cur[2]]);
          if (rec.history.length > 7) rec.history.shift();
        }
        if (rec.tween && rec.tween.t >= rec.tween.delay + rec.tween.dur) done.push(rec);
      }
    }

    const hits = [];
    for (const [rec, x, y, z] of before) {
      const v = rec.body.getLinearVelocity();
      const speed = Math.hypot(v.x() - x, v.y() - y + G * S * h, v.z() - z) / S;
      rec.speed = Math.hypot(v.x(), v.y(), v.z()) / S;
      if (speed > 0.16 && clock - rec.lastHit > 0.07) hits.push({ rec, speed });
    }
    if (hits.length) report(hits);

    for (const rec of done) finishTween(rec);
    settle(h);
    if (frame % 2 === 0) merge();
  }

  function finishTween(rec) {
    const tw = rec.tween;
    rec.tween = null;
    place(rec, tw.to);
    const onFelt = rec.cur[1] - extentY(rec, rec.cur) < floorY + 0.5;
    const under = supportsUnder(rec);
    if (tw.pin || onFelt || under.size) { freeze(rec, under); rec.pinned = !!tw.pin; }
    else makeDynamic(rec);
    tw.done();
  }

  function startTween(rec, pose, { duration = 0.35, delay = 0, lift = 0, pin = false, ghost = false } = {}) {
    if (rec.tween) rec.tween.done();
    thaw(rec, true);
    wakeDependents(rec);
    makeKinematic(rec);
    if (ghost) haunt(rec);
    rec.held = false;
    rec.goal = null;
    return new Promise(done => {
      rec.tween = { from: rec.cur.slice(), to: pose, t: 0, dur: Math.max(FIXED, duration), delay, lift: lift * S, pin, done };
    });
  }

  // the speed that makes a card sent off `height` above the felt stop about d metres away: the short flight,
  // the grab of landing, then the slide with a little air against it
  function slideSpeed(d, height) {
    const fall = Math.sqrt(2 * Math.max(0.004, height) / G);
    const travel = v => {
      const landed = Math.max(0, v - 0.36 * G * fall);
      return v * fall + landed * landed / (2 * (0.36 * G + AIR_EDGE * landed * landed / 2));
    };
    let lo = 0, hi = 5;
    for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (travel(mid) < d) lo = mid; else hi = mid; }
    return hi;
  }

  // ---------------------------------------------------------------- public

  const homeOf = position => ({ x: position.x, y: position.y, z: position.z });

  function launch(rec, velocity, spin) {
    if (!velocity && !spin) return;
    const v = velocity || { x: 0, y: 0, z: 0 }, w = spin || { x: 0, y: 0, z: 0 };
    setVelocity(rec, [v.x * S, v.y * S, v.z * S], [w.x, w.y, w.z]);
    rec.speed = Math.hypot(v.x, v.y, v.z);
    rec.ema = Math.max(rec.ema, rec.speed);
  }

  const api = {
    table,

    set onImpact(fn) { listener = fn; },
    get onImpact() { return listener; },
    set onRespawn(fn) { respawnListener = fn; },
    get onRespawn() { return respawnListener; },

    // Advance by dt seconds in fixed 60 Hz steps (at most 4; more time than that is dropped). Returns the steps run.
    step(dt) {
      if (disposed) return 0;
      acc += clamp(dt || 0, 0, 0.25);
      let n = Math.floor(acc / FIXED + 1e-6);
      if (n > MAX_CATCH_UP) { n = MAX_CATCH_UP; acc = n * FIXED; }
      const t0 = now();
      for (let i = 0; i < n; i++) fixedStep(FIXED, n - i);
      acc = Math.max(0, acc - n * FIXED);
      if (n) { lastMs = (now() - t0) / n; avgMs += (lastMs - avgMs) * 0.05; }
      const alpha = clamp(acc / FIXED, 0, 1);
      for (const rec of recs.values()) {
        if (rec.state === DYNAMIC) publishRec(rec, alpha);
        else if (rec.dirty) { publishRec(rec, 1); if (rec.state === FROZEN) rec.dirty = false; }
      }
      return n;
    },

    addChip({ denom = 1, position, quaternion, yaw, velocity, spin, asleep = false, kind = 'chip' }) {
      const t = new Thing(kind === 'button' ? 'button' : 'chip', denom);
      t.home = homeOf(position);
      const q = quaternion || chipQuat(yaw === undefined ? rand() * 6.28 : yaw);
      const rec = createRec(kind === 'button' ? 'button' : 'chips', [t], poseOf(position, q), asleep ? FROZEN : DYNAMIC);
      launch(rec, velocity, spin);
      return t;
    },

    // A neat column, bottom first, already at rest. `position` is the felt spot under it. Returns the chips.
    addStack({ denoms, position, yaw = 0, asleep = true }) {
      const out = [];
      for (let from = 0, col = 0; from < denoms.length; from += MAX_COLUMN, col++) {
        const items = denoms.slice(from, from + MAX_COLUMN).map(d => new Thing('chip', d));
        const x = position.x + col * CHIP.r * 2.2;
        items.forEach(t => {
          t.off = [(rand() - 0.5) * 0.16, (rand() - 0.5) * 0.16, rand() * 6.28];
          t.home = { x, y: position.y + 0.02, z: position.z };
        });
        const q = chipQuat(yaw);
        createRec('chips', items, [x * S, position.y * S + items.length * HC / 2, position.z * S, q.x, q.y, q.z, q.w],
          asleep ? FROZEN : DYNAMIC);
        out.push(...items);
      }
      return out;
    },

    addCard({ position, quaternion, velocity, spin, asleep = false }) {
      const t = new Thing('card');
      t.home = homeOf(position);
      const rec = createRec('card', [t], poseOf(position, quaternion || cardQuat(0, 0, Math.PI)), asleep ? FROZEN : DYNAMIC);
      launch(rec, velocity, spin);
      return t;
    },

    // A card pitched from `from` so that it slides to about `to`, face down, spinning flat.
    pitch({ from, to, spin = 14, yaw = 0, flip = Math.PI }) {
      const dx = to.x - from.x, dz = to.z - from.z, d = Math.hypot(dx, dz) || 1e-6;
      const speed = slideSpeed(d, from.y - table.top);
      const card = api.addCard({
        position: from, quaternion: cardQuat(yaw, 0, flip),
        velocity: { x: dx / d * speed, y: 0, z: dz / d * speed }, spin: { x: 0, y: spin, z: 0 }
      });
      card.home = { x: to.x, y: table.top + 0.02, z: to.z };
      card.rec.aim = { x: to.x, z: to.z, until: clock + 2 };
      return card;
    },

    // Flick a card that is already on the table, or in a paw, so that it slides to about `to`.
    toss(body, to, spin = 14) {
      if (!api.grab(body)) return;
      const from = body.position, dx = to.x - from.x, dz = to.z - from.z, d = Math.hypot(dx, dz) || 1e-6;
      const speed = slideSpeed(d, from.y - table.top);
      api.release(body, { x: dx / d * speed, y: 0.2, z: dz / d * speed }, { x: 0, y: spin, z: 0 });
      body.home = { x: to.x, y: table.top + 0.02, z: to.z };
      body.rec.aim = { x: to.x, z: to.z, until: clock + 2 };
    },

    // A paw, or a rake bar with `half`: moved with moveHeld, it pushes whatever it meets.
    addPusher({ radius = 0.03, half, position, quaternion }) {
      const t = new Thing('pusher');
      const shape = half ? boxShape(half.x * S, half.y * S, half.z * S) : (() => {
        const key = 'ball ' + radius;
        if (!shapes.has(key)) shapes.set(key, new A.btSphereShape(radius * S));
        return shapes.get(key);
      })();
      const r = half ? Math.hypot(half.x, half.z) * S : radius * S;
      const rec = createRec('pusher', [t], poseOf(position, quaternion || chipQuat(0)), KINEMATIC,
        { shape, mass: 0, r, halfH: (half ? half.y : radius) * S, bound: r, friction: 0.8, restitution: 0.1, vmax: 600 });
      rec.held = true;
      rec.goal = rec.cur.slice();
      return t;
    },

    // Take hold. A chip picks up itself and the chips above it; a list of chips is gathered into one handful.
    // A `ghost` pushes nothing while it is carried.
    grab(body, { ghost = false } = {}) {
      const list = Array.isArray(body) ? body.filter(t => t && t.rec) : null;
      const t = list ? list[0] : body;
      if (!t || !t.rec) return null;
      let rec = t.rec;
      if (list && list.length > 1) {
        const a = itemPose(rec, t);
        rec = gatherChips(list, [a[0], a[1] + (list.length - 1) * HC / 2, a[2], a[3], a[4], a[5], a[6]]);
      } else if (rec.type === 'chips' && t.level > 0) {
        const above = rec.items.slice(t.level), a = itemPose(rec, t), q = rec.cur;
        rec = gatherChips(above, [a[0], a[1] + (above.length - 1) * HC / 2, a[2], q[3], q[4], q[5], q[6]]);
      }
      if (rec.tween) { rec.tween.done(); rec.tween = null; }
      thaw(rec, true);
      wakeDependents(rec);
      makeKinematic(rec);
      if (ghost) haunt(rec);
      rec.aim = null;
      rec.held = true;
      rec.goal = rec.cur.slice();
      rec.history = [[clock, rec.cur[0], rec.cur[1], rec.cur[2]]];
      return t;
    },

    // Set a carried chip down on the column standing under it: from then on they are one. Loose chips set down
    // one by one would slump before they knit (see the note at the top).
    stackOn(body, under) {
      api.release(body, { x: 0, y: 0, z: 0 });
      const top = body.rec, base = under && under.rec;
      if (!top || !base || top === base || top.type !== 'chips' || base.type !== 'chips') return;
      if (base.state === KINEMATIC || base.pinned || base.items.length + top.items.length > MAX_COLUMN) return;
      join(base, top);
      if (listener) listener({ body, other: under, surface: 'chip', kind: 'chip', speed: 0.25, position: { ...body.position } });
    },

    // Where the held thing should be. Others in the way get pushed.
    moveHeld(body, position, quaternion) {
      const rec = body && body.rec;
      if (!rec || !rec.held) return;
      const q = quaternion || quatOf(rec.goal);
      const l = itemLocal(rec, body), r = rotate(q, l[0], l[1], l[2]);
      rec.goal = [position.x * S - r[0], position.y * S - r[1], position.z * S - r[2], q.x, q.y, q.z, q.w];
    },

    // Let go. Without a velocity it keeps the speed the hand had.
    release(body, velocity, spin) {
      const rec = body && body.rec;
      if (!rec || !rec.held || rec.type === 'pusher') return;
      let v = velocity && { ...velocity };
      if (!v) {
        v = { x: 0, y: 0, z: 0 };
        const h = rec.history || [];
        if (h.length > 1) {
          const a = h[0], b = h[h.length - 1], dt = b[0] - a[0] || FIXED;
          v = { x: (b[1] - a[1]) / dt / S, y: (b[2] - a[2]) / dt / S, z: (b[3] - a[3]) / dt / S };
        }
      }
      makeDynamic(rec);
      rec.goal = rec.history = null;
      setVelocity(rec, [0, 0, 0], [0, 0, 0]);
      launch(rec, v, spin);
    },

    // A knock on the felt: things nearby jump.
    knock(point, strength = 1, radius = 0.28) {
      for (const rec of [...recs.values()]) {
        if (rec.dead || rec.state === KINEMATIC || rec.pinned || rec.type === 'pusher') continue;
        const d = Math.hypot(rec.cur[0] / S - point.x, rec.cur[2] / S - point.z);
        if (d > radius) continue;
        const f = strength * (1 - d / radius);
        if (f < 0.08) continue;
        if (rec.type === 'chips' && rec.items.length > 1 && f > 1.5) { breakColumn(rec, 0, { scatter: 20 }); continue; }
        thaw(rec);
        const spin = rec.type === 'chips' && rec.items.length > 1 ? 0.25 : 2;
        const v = rec.body.getLinearVelocity();
        setVelocity(rec,
          [v.x() + (rand() - 0.5) * 6 * f, v.y() + 45 * f, v.z() + (rand() - 0.5) * 6 * f],
          [(rand() - 0.5) * spin * f, (rand() - 0.5) * spin * f, (rand() - 0.5) * spin * f]);
        rec.speed = 0.45 * f;
        rec.ema = 0.3;
      }
      if (listener) {
        listener({ body: null, other: null, surface: 'felt', kind: 'knock', speed: strength,
          position: { x: point.x, y: table.top, z: point.z } });
      }
    },

    // Gently move things into readable places, as a dealer squares them up. Resolves when they are there.
    // list: [{body, position, quaternion, pin}]. `pin` holds it there (cards leaning back on the board).
    square(list, opts = {}) {
      return Promise.all(list.map(({ body, position, quaternion, pin }) => {
        const rec = body && body.rec;
        if (!rec) return null;
        const q = quaternion || quatOf(rec.cur);
        const l = itemLocal(rec, body), r = rotate(q, l[0], l[1], l[2]);
        body.home = { x: position.x, y: position.y + 0.02, z: position.z };
        return startTween(rec, [position.x * S - r[0], position.y * S - r[1], position.z * S - r[2], q.x, q.y, q.z, q.w],
          { ...opts, pin: pin === undefined ? opts.pin : pin });
      }));
    },

    // Arrange loose or stacked chips into neat columns at `position` (a felt spot). Resolves when done.
    async stackUp(chips, position, { perColumn = 10, duration = 0.4, lift = 0.05, stagger = 0.012 } = {}) {
      const list = chips.filter(t => t && t.rec);
      for (const rec of new Set(list.map(t => t.rec))) if (rec.items.length > 1) breakColumn(rec, 0);
      const spots = [[0, 0], [1, 0.1], [-1, 0.1], [0.5, 0.95], [-0.5, 0.95], [0.5, -0.95], [-0.5, -0.95], [1.5, 0.95], [-1.5, 0.95]];
      const columns = [];
      const moves = list.map((t, k) => {
        const c = Math.floor(k / perColumn), level = k % perColumn, [sx, sz] = spots[c % spots.length];
        const x = position.x + sx * CHIP.r * 2.15, z = position.z + sz * CHIP.r * 2.15;
        (columns[c] || (columns[c] = [])).push(t);
        t.home = { x, y: position.y + 0.02, z };
        const q = chipQuat(rand() * 6.28);
        return startTween(t.rec, [x * S + (rand() - 0.5) * 0.12, position.y * S + (level + 0.5) * HC, z * S + (rand() - 0.5) * 0.12,
          q.x, q.y, q.z, q.w], { duration, delay: k * stagger, lift, pin: true });
      });
      await Promise.all(moves);
      for (const items of columns) {
        let base = null;
        for (const t of items) {
          if (!t.rec || t.rec.state !== FROZEN) break;
          t.rec.pinned = false;
          base = base ? join(base, t.rec) : t.rec;
        }
      }
    },

    // Let a pinned or resting thing move again.
    wake(body) { if (body && body.rec) thaw(body.rec, true); },

    remove(body) {
      const rec = body && body.rec;
      if (!rec) return;
      body.rec = null;
      if (rec.type !== 'chips' || rec.items.length === 1) { destroyRec(rec); return; }
      const keep = rec.items.filter(t => t !== body), bottom = itemPose(rec, rec.items[0]), q = rec.cur;
      const pose = [q[0], bottom[1] + (keep.length - 1) * HC / 2, q[2], q[3], q[4], q[5], q[6]];
      const held = rec.held, pinned = rec.pinned;
      destroyRec(rec);
      const next = createRec('chips', keep, pose, held ? KINEMATIC : pinned ? FROZEN : DYNAMIC);
      if (held) { next.held = true; next.goal = next.cur.slice(); }
      next.pinned = pinned;
    },

    // Everything at rest and nothing moving in a paw or being squared up.
    settled() {
      for (const rec of recs.values()) {
        if (rec.state === DYNAMIC || rec.tween || (rec.held && rec.type !== 'pusher')) return false;
      }
      return true;
    },

    bodies() {
      const out = [];
      for (const rec of recs.values()) out.push(...rec.items);
      return out;
    },

    // the chips in the same column as this one, bottom first
    column: body => body && body.rec ? body.rec.items.slice() : [],

    stats() {
      let awake = 0, frozen = 0, chips = 0, cards = 0, columns = 0;
      for (const rec of recs.values()) {
        if (rec.state === FROZEN) frozen++; else if (rec.state === DYNAMIC) awake++;
        if (rec.type === 'chips') { chips += rec.items.length; if (rec.items.length > 1) columns++; }
        if (rec.type === 'card') cards++;
      }
      return { bodies: recs.size, awake, frozen, chips, cards, columns, ms: lastMs, avgMs };
    },

    // Remove everything except the table.
    reset() {
      for (const rec of [...recs.values()]) { for (const t of rec.items) t.rec = null; destroyRec(rec, false); }
      acc = 0;
    },

    dispose() {
      if (disposed) return;
      api.reset();
      disposed = true;
      for (const b of statics) { world.removeRigidBody(b.body); A.destroy(b.body); A.destroy(b.motion); }
      for (const s of shapes.values()) A.destroy(s);
      for (const x of [world, solver, broadphase, dispatcher, config, v1, v2, q1, t1]) A.destroy(x);
    }
  };
  return api;
}

// ------------------------------------------------------------------ the pieces of the game
// The scene says where every card and every pile of chips should be; this keeps one body for each and gets it
// there. What a paw carries follows the paw and pushes what it meets. What is at rest lies, gets knocked and
// settles by itself, and is put back in its place if it ends far from it.
//
//   const stage = createStage(p);
//   stage.card(key, pose, mode);                    // every frame, per card. key: any object that stays the same
//   stage.run(dt, [{key, value, slots, moving, loose, button}]);     // piles; slots: [{x,y,z,row,turn}]
//   stage.draw(cardList, chipList);                 // where everything really is
//
// card modes: 'hand' a paw has it, 'move' the script is moving it, 'rest' on the felt, 'pin' stood up to be read.
const NEAR = 0.004, STILL_V = { x: 0, y: 0, z: 0 };
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const over = (s, lift) => ({ x: s.x, y: s.y + lift, z: s.z });
const askew = (a, b) => 1 - Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);

export function createStage(p) {
  const piles = new Map();        // pile key -> {chips: [{body, row, i, off, tries, moved}], value, slots, moving, ...}
  const cards = new Map();        // card key -> {body, fly, busy, off, keep, gone, tag, look}
  const listed = new Map();       // the cards of this frame: key -> {pose, mode, pitch}
  const paws = [null, null];
  let time = 0, frameMs = 0, worstMs = 0, avgMs = 0;

  // ---- room on the felt
  const edges = tableOutline(p.table, p.table.railInset).map((a, i, all) => {
    const b = all[(i + 1) % all.length], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    return { x: a[0], z: a[1], nx: -dz / l, nz: dx / l };          // pointing in
  });
  // how far to move things so that every point stands at least r clear of the cushion
  function inward(points, r) {
    let x = 0, z = 0;
    for (const e of edges) {
      let deep = 0;
      for (const s of points) deep = Math.max(deep, r - ((s.x + x - e.x) * e.nx + (s.z + z - e.z) * e.nz));
      x += e.nx * deep;
      z += e.nz * deep;
    }
    return x || z ? { x, z } : null;
  }
  const fitSlots = pile => {
    const move = inward(pile.slots, (pile.button ? BUTTON.r : CHIP.r) + 0.002);
    return move ? { ...pile, slots: pile.slots.map(s => ({ ...s, x: s.x + move.x, z: s.z + move.z })) } : pile;
  };
  function fitCard(pose, q, size = pose.s ?? 1) {                    // measured as big as it is drawn
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
      const c = rotate(q, i * size * CARD.w / 2, j * size * CARD.h / 2, 0);
      return { x: pose.x + c[0], z: pose.z + c[2] };
    });
    const move = inward(corners, 0.002);
    return move ? { x: pose.x + move.x, y: pose.y, z: pose.z + move.z } : pose;
  }

  // ---- chips
  const take = (list, row, at) => {
    let best = -1, far = Infinity;
    for (let i = 0; i < list.length; i++) {
      if (list[i].row !== row) continue;
      const d = gap(list[i].body.position, at);
      if (d < far) { far = d; best = i; }
    }
    if (best < 0) return null;
    const [c] = list.splice(best, 1);
    c.moved = true;
    return c;
  };
  // the chip a paw really takes: the nearest of that colour in a pile at rest next to it
  const steal = (work, s) => {
    let from = null, at = -1, far = 0.16;
    for (const w of work) {
      if (w.pile.moving) continue;
      w.taken.forEach((c, i) => {
        if (!c || c.row !== s.row) return;
        const d = flat(c.body.position, s) - c.body.position.y * 0.5;          // the top one first
        if (d < far) { far = d; from = w; at = i; }
      });
    }
    if (!from) return null;
    const c = from.taken[at];
    from.taken[at] = undefined;
    c.moved = true;
    return c;
  };
  const spawn = (pile, s) => ({
    row: s.row, off: 0, tries: 0, moved: false,
    body: p.addChip({ position: { x: s.x, y: s.y, z: s.z }, quaternion: chipQuat(s.turn), asleep: true,
      kind: pile.button ? 'button' : 'chip' })
  });
  // Places of a pile that nothing can fill appear as they are, asleep. A whole new column appears as one, so that it
  // stands: separate chips stacked on each other slump in this Bullet build as soon as one of them wakes.
  function fill(pile, taken) {
    const { slots } = pile, together = (a, b) => a.row === b.row && flat(a, b) < 0.01;
    for (let i = 0, j; i < slots.length; i = j) {
      for (j = i + 1; !taken[i] && j < slots.length && !taken[j] && together(slots[i], slots[j]);) j++;
      if (taken[i]) continue;
      const bottom = !i || !together(slots[i - 1], slots[i]);
      if (j - i > 1 && bottom && !pile.moving) {
        const s = slots[i];
        p.addStack({ denoms: slots.slice(i, j).map(() => 1), position: { x: s.x, y: s.y - CHIP.h / 2, z: s.z } })
          .forEach((body, k) => { taken[i + k] = { row: s.row, off: 0, tries: 0, moved: false, body }; });
      } else for (let k = i; k < j; k++) taken[k] = spawn(pile, slots[k]);
    }
  }
  // out of its column, so it can be moved by itself
  function single(c) {
    const b = c.body;
    if (p.column(b).length < 2) return;
    const position = { ...b.position }, quaternion = { ...b.quaternion };
    p.remove(b);
    c.body = p.addChip({ position, quaternion, asleep: true });
  }

  function sort(list) {
    list = list.map(fitSlots);
    const spare = [], wanted = new Set(list.map(q => q.key));
    for (const [key, had] of piles) if (!wanted.has(key)) { spare.push(...had.chips); piles.delete(key); }
    const work = list.map(pile => {
      const had = piles.get(pile.key), same = !!had && had.value === pile.value;
      const taken = new Array(pile.slots.length), left = [];
      for (const c of had ? had.chips : []) {
        if (same && pile.slots[c.i] && pile.slots[c.i].row === c.row && !taken[c.i]) taken[c.i] = c;
        else left.push(c);
      }
      if (!same) for (const c of left) c.tries = 0;
      // the rest take the nearest place of their colour in the same pile
      pile.slots.forEach((s, i) => {
        if (taken[i]) return;
        const c = take(left, s.row, s);
        if (c) { c.moved = !same; taken[i] = c; }
      });
      spare.push(...left);
      return { pile, taken };
    });
    // empty places: carried piles first, as they take what is really being moved
    work.sort((a, b) => !!b.pile.moving - !!a.pile.moving);
    for (const { pile, taken } of work) {
      pile.slots.forEach((s, i) => {
        if (!taken[i]) taken[i] = take(spare, s.row, s) || (pile.moving && steal(work, s)) || undefined;
      });
      fill(pile, taken);
    }
    for (const c of spare) p.remove(c.body);
    for (const { pile, taken } of work) {
      taken.forEach((c, i) => { c.i = i; });
      piles.set(pile.key, { ...pile, chips: taken });
    }
  }

  // Chips of one colour are all alike, and columns knit themselves together in any order: the lowest one lying
  // in a column is the one that belongs lowest in it.
  function byHeight({ slots, chips }) {
    for (let i = 0, j; i < slots.length; i = j) {
      for (j = i + 1; j < slots.length && slots[j].row === slots[i].row && flat(slots[i], slots[j]) < 0.01;) j++;
      const at = [], lying = [];
      for (let k = i; k < j; k++) if (!chips[k].body.held) { at.push(k); lying.push(chips[k]); }
      lying.sort((a, b) => a.body.position.y - b.body.position.y);
      at.forEach((k, n) => { chips[k] = lying[n]; lying[n].i = k; });
    }
  }

  // Carried chips are ghosts: a paw lifting chips off a stack must not knock the rest of it over.
  function moveChips(dt) {
    for (const pile of piles.values()) {
      const { slots, chips } = pile;
      if (pile.moving) {                                        // top chips first, so columns come apart cleanly
        for (const c of chips.slice().sort((a, b) => b.body.position.y - a.body.position.y)) if (!c.body.held) single(c);
      } else byHeight(pile);
      chips.forEach((c, i) => {
        const s = slots[i];
        if (pile.loose) {                                       // let fall: physics has it from here
          if (c.body.held) p.release(c.body);
          return;
        }
        if (pile.moving) {
          if (!c.body.held) p.grab(c.body, { ghost: true });
          p.moveHeld(c.body, s, chipQuat(s.turn));
          c.moved = false;
          c.off = 0;
          return;
        }
        if (!c.body.held) {
          const wrong = flat(c.body.position, s) > 0.014 || Math.abs(c.body.position.y - s.y) > 0.012;
          if (!wrong) { c.off = 0; c.moved = false; return; }
          // new to this pile: now. Knocked out of place: once it has lain still a moment.
          if (!c.moved && !(c.body.asleep && (c.off += dt) > 0.8)) return;
          if (c.tries > 2) return;                              // something will not let it lie: leave it be
          if (!c.moved) c.tries++;
          single(c);
          p.grab(c.body, { ghost: true });
        }
        // carried over to just above its place, then let go so it clinks home
        const to = over(s, 0.003), here = c.body.position, k = Math.min(1, dt * 14), far = gap(here, to);
        p.moveHeld(c.body, far < 0.02 ? to
          : { x: here.x + (to.x - here.x) * k, y: here.y + (to.y - here.y) * k + Math.min(0.03, flat(here, to) * 0.3), z: here.z + (to.z - here.z) * k },
        chipQuat(s.turn));
        const below = i && flat(slots[i - 1], s) < 0.01 ? chips[i - 1] : null;     // the one under it goes first
        if (far < NEAR && !(below && below.body.held)) {
          if (below && gap(below.body.position, slots[i - 1]) < 0.015) p.stackOn(c.body, below.body);
          else p.release(c.body, STILL_V);
          c.moved = false;
          c.off = 0;
        }
      });
    }
  }

  // ---- cards
  const straighten = (st, pose, quaternion, opts) => {
    st.busy = time + opts.duration + 0.05;
    st.off = 0;
    p.square([{ body: st.body, position: pose, quaternion }], { ...opts, ghost: true });
  };

  function moveCards(dt) {
    for (const [key, { pose: asked, mode, pitch }] of listed) {
      let pose = asked;
      let st = cards.get(key);
      const q = pose.q ? { x: pose.q.x, y: pose.q.y, z: pose.q.z, w: pose.q.w } : cardQuat(pose.yaw, pose.tilt, pose.flip);
      if (!st) {
        st = { body: null, fly: 0, busy: 0, off: 0, keep: false, gone: 0 };
        if (pitch) {
          st.body = p.pitch({ from: pose, to: fitCard(pitch, cardQuat(pitch.yaw, pitch.tilt, pitch.flip), pitch.s), yaw: pose.yaw, flip: pose.flip });
          st.fly = 1.3;
        } else st.body = p.addCard({ position: pose, quaternion: q, asleep: true });
        cards.set(key, st);
      }
      st.keep = false;
      st.gone = 0;
      st.look = { s: pose.s, bend: pose.bend, face: pose.face, dim: pose.dim };
      const body = st.body;
      let landed = false;
      if (mode === 'rest') pose = fitCard(pose, q);
      if (st.fly > 0) {                                        // pitched across the felt: hands off while it flies
        st.fly -= dt;
        if (mode !== 'hand' && st.fly > 0 && !(body.asleep && st.fly < 1)) continue;
        st.fly = 0;
        landed = true;
      }
      if (mode === 'hand' || mode === 'move') {
        // cards in a paw push what they meet; cards the script deals or gathers pass through the chips in the way
        if (!body.held || st.ghost !== (mode === 'move')) p.grab(body, { ghost: st.ghost = mode === 'move' });
        p.moveHeld(body, pose, q);
        st.busy = 0;
      } else if (body.held) {
        const to = mode === 'pin' ? pose : over(pose, 0.004);
        p.moveHeld(body, to, q);
        if (gap(body.position, to) < 0.008) {
          if (mode === 'pin') straighten(st, pose, q, { duration: 0.1, pin: true });
          else p.release(body, STILL_V);
        }
      } else if (time >= st.busy) {
        if (mode === 'pin') {
          if (!body.pinned) straighten(st, pose, q, { duration: 0.2, pin: true });
        } else if (flat(body.position, pose) > 0.025 || askew(body.quaternion, q) > 0.012) {
          if (landed || (body.asleep && (st.off += dt) > 0.6)) straighten(st, pose, q, { duration: 0.22, lift: 0.008 });
        } else st.off = 0;
      }
    }
    for (const [key, st] of cards) {
      if (listed.has(key) || st.keep || st.gone > time) continue;
      p.remove(st.body);
      cards.delete(key);
    }
  }

  return {
    world: p,
    card(key, pose, mode, pitch) { listed.set(key, { pose, mode, pitch }); },
    // thrown away: it lies where it lands until gather() or drop()
    toss(key, to, tag, spin) {
      const st = cards.get(key);
      if (!st) return;
      st.keep = true;
      st.fly = 0;
      st.tag = tag;
      p.toss(st.body, to, spin);
    },
    gather(to) {
      for (const st of cards.values()) {
        if (!st.keep) continue;
        st.keep = false;
        st.gone = time + 0.4;
        p.square([{ body: st.body, position: to, quaternion: cardQuat(-0.2, 0, Math.PI) }], { duration: 0.32, lift: 0.06, ghost: true });
      }
    },
    drop(tag) {
      for (const st of cards.values()) if (st.keep && st.tag === tag) st.keep = false;
    },
    knock(point, strength = 2.4, radius = 0.6) { p.knock(point, strength, radius); },
    // a fingertip near the felt pushes what it meets; an idle paw never knocks a neat pile about
    paw(k, at) {
      if (at) {
        for (const pile of piles.values()) if (!pile.moving && pile.slots.some(s => flat(s, at) < 0.08)) { at = null; break; }
      }
      if (at) for (const st of cards.values()) if (!st.keep && flat(st.body.position, at) < 0.09) { at = null; break; }
      if (!at) {
        if (paws[k]) { p.remove(paws[k]); paws[k] = null; }
        return;
      }
      if (!paws[k]) paws[k] = p.addPusher({ radius: 0.022, position: at });
      p.moveHeld(paws[k], at);
    },
    // move everything on by dt; `list` holds this frame's piles
    run(dt, list) {
      const t0 = now();
      time += dt;
      sort(list);
      moveChips(dt);
      moveCards(dt);
      p.step(dt);
      frameMs = now() - t0;
      avgMs += (frameMs - avgMs) * 0.05;
      worstMs = Math.max(worstMs, frameMs);
    },
    draw(cardList, chipList) {
      for (const [key, st] of cards) {
        const { position: at, quaternion } = st.body, mucked = !listed.has(key), look = mucked ? st.look : listed.get(key).pose;
        cardList.push({ x: at.x, y: at.y, z: at.z, q: quaternion, face: look.face,
          s: mucked ? Math.min(look.s ?? 1, 0.62) : look.s, bend: mucked ? 0 : look.bend, dim: mucked ? 0.75 : look.dim });
      }
      for (const pile of piles.values()) {
        for (const c of pile.chips) {
          const { position: at, quaternion } = c.body;
          chipList.push({ x: at.x, y: at.y + (pile.raise || 0), z: at.z, q: quaternion, row: c.row, button: !!pile.button });
        }
      }
      listed.clear();
    },
    busy: () => !p.settled(),
    // for tests: how well each pile lies where it should (distances in metres)
    check: () => [...piles.values()].map(pile => ({
      key: pile.key, chips: pile.chips.length, moving: !!pile.moving,
      worst: +Math.max(0, ...pile.chips.map((c, i) => gap(c.body.position, pile.slots[i]))).toFixed(3),
      asleep: pile.chips.filter(c => c.body.asleep).length, held: pile.chips.filter(c => c.body.held).length,
      tries: Math.max(0, ...pile.chips.map(c => c.tries))
    })),
    stats: () => ({ ...p.stats(), frameMs, frameAvgMs: avgMs, frameWorstMs: worstMs }),
    resetWorst() { worstMs = 0; },
    reset() {
      p.reset();
      piles.clear();
      cards.clear();
      listed.clear();
      paws[0] = paws[1] = null;
    }
  };
}
