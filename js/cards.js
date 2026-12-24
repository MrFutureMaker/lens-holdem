// Playing pieces: cards and chips. Every face is drawn in code into one atlas, and all the cards
// (and all the chips) on the table are a single instanced mesh each, so they cost two draw calls.
import * as THREE from 'three';
import { CW, CH, INK, RUBY, IVORY, GOLD, drawFace } from './cardface.js';

export const CARD_W = 0.118, CARD_H = 0.166;      // bigger than a real card, so it reads on the glasses
export const CHIP_R = 0.026, CHIP_H = 0.0092;

const COLS = 13, ROWS = 5;                          // the atlas; row 4 holds the back

export const cardIndex = c => c.s * 13 + (c.r - 2);

function canvasTexture(w, h, draw) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  draw(cv.getContext('2d'));
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function drawBack(g) {
  const w = CW, h = CH;
  g.fillStyle = '#6d1621';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = IVORY;
  g.lineWidth = 5;
  g.beginPath(); g.roundRect(5, 5, w - 10, h - 10, 9); g.stroke();
  g.strokeStyle = GOLD;
  g.lineWidth = 3;
  g.beginPath(); g.roundRect(14, 14, w - 28, h - 28, 6); g.stroke();
  g.save();
  g.beginPath(); g.rect(18, 18, w - 36, h - 36); g.clip();
  g.strokeStyle = 'rgba(214,170,92,0.55)';
  g.lineWidth = 1.6;
  for (let k = -h; k < w + h; k += 16) {
    g.beginPath(); g.moveTo(k, 0); g.lineTo(k + h, h); g.stroke();
    g.beginPath(); g.moveTo(k, 0); g.lineTo(k - h, h); g.stroke();
  }
  // scroll curls in the four corners
  g.strokeStyle = GOLD;
  g.lineWidth = 3;
  for (const [x, y, a] of [[18, 18, 0], [w - 18, 18, 1], [w - 18, h - 18, 2], [18, h - 18, 3]]) {
    g.save(); g.translate(x, y); g.rotate(a * Math.PI / 2);
    g.fillStyle = '#6d1621';
    g.beginPath(); g.moveTo(0, 0); g.lineTo(38, 0); g.quadraticCurveTo(30, 30, 0, 38); g.closePath(); g.fill(); g.stroke();
    g.beginPath(); g.arc(13, 13, 8, 0, Math.PI * 1.6); g.stroke();
    g.restore();
  }
  g.restore();
  // centre medallion: a six-petal rosette inside two rings
  g.save();
  g.translate(w / 2, h / 2);
  g.fillStyle = '#6d1621';
  g.beginPath(); g.ellipse(0, 0, 34, 46, 0, 0, Math.PI * 2); g.fill();
  g.strokeStyle = GOLD; g.lineWidth = 3.5;
  g.stroke();
  g.lineWidth = 1.5;
  g.beginPath(); g.ellipse(0, 0, 28, 39, 0, 0, Math.PI * 2); g.stroke();
  g.fillStyle = GOLD;
  for (let i = 0; i < 6; i++) {
    g.save(); g.rotate(i * Math.PI / 3);
    g.beginPath(); g.ellipse(0, -14, 6, 11, 0, 0, Math.PI * 2); g.fill();
    g.restore();
  }
  g.fillStyle = IVORY;
  g.beginPath(); g.arc(0, 0, 6, 0, Math.PI * 2); g.fill();
  g.restore();
}

// One card: a front face and a back face, told apart by the isBack attribute. It is cut into rows so
// the near edge can curl up when the hands squeeze it off the felt.
function cardGeometry() {
  const R = 0.009, W = CARD_W / 2, H = CARD_H / 2;
  // small steps round the corners, even steps between them
  const ys = [-H, -H + R * 0.15, -H + R * 0.5];
  for (let i = 0; i <= 8; i++) ys.push(-H + R + (CARD_H - 2 * R) * i / 8);
  ys.push(H - R * 0.5, H - R * 0.15, H);
  const half = y => {
    const d = Math.abs(y) - (H - R);
    return d <= 0 ? W : W - R + Math.sqrt(Math.max(0, R * R - d * d));
  };
  const flat = [];
  for (let j = 0; j < ys.length - 1; j++) {
    const a = ys[j], b = ys[j + 1], wa = half(a), wb = half(b);
    flat.push([-wa, a], [wa, a], [wb, b], [-wa, a], [wb, b], [-wb, b]);
  }
  const n = flat.length;
  const pos = new Float32Array(n * 6), uv = new Float32Array(n * 4), isBack = new Float32Array(n * 2);
  flat.forEach(([x, y], i) => {
    pos.set([x, y, 0.0007], i * 3);
    uv.set([x / CARD_W + 0.5, y / CARD_H + 0.5], i * 2);
  });
  // back face: same triangles, mirrored and wound the other way
  for (let i = 0; i < n; i += 3) {
    [0, 2, 1].forEach((from, to) => {
      const [x, y] = flat[i + from], k = n + i + to;
      pos.set([x, y, -0.0007], k * 3);
      uv.set([0.5 - x / CARD_W, y / CARD_H + 0.5], k * 2);
      isBack[k] = 1;
    });
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('isBack', new THREE.BufferAttribute(isBack, 1));
  return geo;
}

// Where the curl starts, as a share of the card's length from the far edge.
const CURL_FROM = 0.3;

const GOLD_EDGE = 0.011;                            // the gold band of a winning card, in metres of card

// All cards on the table. draw() takes [{x,y,z,yaw,tilt,flip,s,face,dim,glow}], face = cardIndex or -1.
// A card in the hands may give q (a quaternion, instead of yaw/tilt/flip) and bend: the angle, in radians,
// that its top edge is curled back through (towards the card's own back).
export function createCards(max = 40, { map } = {}) {        // map: another set's pictures, to share them
  const atlas = map || canvasTexture(CW * COLS, CH * ROWS, g => {
    for (let s = 0; s < 4; s++) for (let r = 2; r <= 14; r++) {
      g.save(); g.translate((r - 2) * CW, s * CH);
      g.beginPath(); g.rect(0, 0, CW, CH); g.clip();
      drawFace(g, r, s);
      g.restore();
    }
    for (let c = 0; c < COLS; c++) { g.save(); g.translate(c * CW, 4 * CH); drawBack(g); g.restore(); }
  });
  const geo = cardGeometry();
  const cell = new THREE.InstancedBufferAttribute(new Float32Array(max * 2), 2);
  geo.setAttribute('aCell', cell);
  const bend = new THREE.InstancedBufferAttribute(new Float32Array(max), 1);
  geo.setAttribute('aBend', bend);
  const glow = new THREE.InstancedBufferAttribute(new Float32Array(max), 1);     // 1: a winning card, edged in gold
  geo.setAttribute('aGlow', glow);
  const mat = new THREE.MeshBasicMaterial({ map: atlas, color: 0xf4efe4 });
  mat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float isBack;\nattribute vec2 aCell;\nattribute float aBend;\nattribute float aGlow;\nvarying vec3 vEdge;')
      // the far part lies flat; past CURL_FROM the card follows a circle, so it keeps its length
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float along = position.y / ${CARD_H} + 0.5;
        if (aBend > 0.001 && along > ${CURL_FROM}) {
          float span = ${(1 - CURL_FROM) * CARD_H};
          float turn = aBend * (along - ${CURL_FROM}) / ${1 - CURL_FROM};
          float radius = span / aBend;
          transformed.y = ${(CURL_FROM - 0.5) * CARD_H} + radius * sin(turn) + position.z * sin(turn);
          transformed.z = -radius * (1.0 - cos(turn)) + position.z * cos(turn);
        }`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vec2 cardCell = isBack > 0.5 ? vec2(0.0, 4.0) : aCell;
        vMapUv = vec2((cardCell.x + uv.x) / ${COLS}.0, 1.0 - (cardCell.y + 1.0 - uv.y) / ${ROWS}.0);
        vEdge = vec3(uv, aGlow);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vEdge;')
      // a band of bright gold round a winning card, and a dark hair inside it so it reads against the ivory
      .replace('#include <map_fragment>', `#include <map_fragment>
        if (vEdge.z > 0.5) {
          float in_x = min(vEdge.x, 1.0 - vEdge.x) * ${CARD_W}, in_y = min(vEdge.y, 1.0 - vEdge.y) * ${CARD_H};
          float deep = min(in_x, in_y);
          if (deep < ${GOLD_EDGE}) diffuseColor.rgb = vec3(1.0, 0.56, 0.05);
          else if (deep < ${GOLD_EDGE} * 1.35) diffuseColor.rgb = vec3(0.16, 0.08, 0.0);
        }`);
  };
  mat.customProgramCacheKey = () => 'lens-cards';
  const mesh = new THREE.InstancedMesh(geo, mat, max);
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
  const qa = new THREE.Quaternion(), X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);
  const col = new THREE.Color();
  mesh.setColorAt(0, col.setScalar(1));

  return {
    mesh,
    // an optional painted back (assets/textures/cardback.jpg) replaces the drawn one
    setBack(image) {
      const g = atlas.image.getContext('2d');
      for (let c = 0; c < COLS; c++) g.drawImage(image, c * CW, 4 * CH, CW, CH);
      atlas.needsUpdate = true;
    },
    draw(list) {
      const n = Math.min(list.length, max);
      for (let i = 0; i < n; i++) {
        const c = list[i];
        p.set(c.x, c.y, c.z);
        if (c.q) q.copy(c.q);
        else {
          q.setFromAxisAngle(Y, c.yaw || 0);
          q.multiply(qa.setFromAxisAngle(X, (c.tilt || 0) - Math.PI / 2));
          q.multiply(qa.setFromAxisAngle(Y, c.flip || 0));
        }
        bend.setX(i, c.bend || 0);
        glow.setX(i, c.glow ? 1 : 0);
        sc.setScalar(c.s === undefined ? 1 : c.s);
        mesh.setMatrixAt(i, m.compose(p, q, sc));
        const f = c.face;
        cell.setXY(i, f >= 0 ? f % 13 : 0, f >= 0 ? Math.floor(f / 13) : 4);
        mesh.setColorAt(i, col.setScalar(c.dim === undefined ? 1 : c.dim));
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      cell.needsUpdate = true;
      bend.needsUpdate = true;
      glow.needsUpdate = true;
    }
  };
}

// ---------------------------------------------------------------- chips

const DENOMS = [500, 100, 50, 10, 5, 1];
const CHIP_COLORS = [['#d6a441', '#fff4d8'], ['#31477d', '#f3ead6'], ['#b3202e', '#f3ead6'],
  ['#e9dcbc', '#9c2a30'], ['#2f7d55', '#f3ead6'], ['#8a5a36', '#f3ead6']];
export const DEALER_ROW = 6;
const CHIP_ROWS = 7;

// How many chips of each denomination show an amount. Keeps some small ones so stacks look full.
export function chipCounts(value) {
  const n = DENOMS.map(() => 0);
  let rest = Math.max(0, Math.round(value));
  for (const [i, most] of [[3, 6], [2, 4], [1, 4]]) {
    const t = Math.min(most, Math.floor(rest / DENOMS[i]));
    n[i] += t; rest -= t * DENOMS[i];
  }
  DENOMS.forEach((d, i) => { const t = Math.floor(rest / d); n[i] += t; rest -= t * d; });
  return n;
}

const STILL = [0, 0, 0];

// column positions inside a pile, centre first (metres)
const SPOTS = [[0, 0], [0.056, 0.006], [-0.056, 0.004], [0.028, 0.05], [-0.029, 0.049],
  [0.027, -0.049], [-0.028, -0.048], [0.084, 0.054], [-0.083, 0.055]];

function chipGeometry() {
  const side = new THREE.CylinderGeometry(CHIP_R, CHIP_R, CHIP_H, 16, 1, true);
  const top = new THREE.CircleGeometry(CHIP_R, 16).rotateX(-Math.PI / 2).translate(0, CHIP_H / 2, 0);
  const row = v => 1 - 1 / CHIP_ROWS + v / CHIP_ROWS;
  for (let i = 0, uv = side.getAttribute('uv'); i < uv.count; i++) uv.setXY(i, 0.25 + 0.75 * uv.getX(i), row(uv.getY(i)));
  for (let i = 0, uv = top.getAttribute('uv'); i < uv.count; i++) uv.setXY(i, 0.25 * uv.getX(i), row(uv.getY(i)));
  const pos = [], nor = [], uvs = [];
  for (const g of [side.toNonIndexed(), top.toNonIndexed()]) {
    pos.push(...g.getAttribute('position').array);
    nor.push(...g.getAttribute('normal').array);
    uvs.push(...g.getAttribute('uv').array);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return geo;
}

function chipAtlas() {
  return canvasTexture(256, 64 * CHIP_ROWS, g => {
    CHIP_COLORS.forEach(([base, stripe], row) => {
      g.save(); g.translate(0, row * 64);
      g.fillStyle = base; g.fillRect(0, 0, 256, 64);
      // top face
      g.fillStyle = stripe;
      for (let i = 0; i < 6; i++) {
        g.beginPath(); g.moveTo(32, 32);
        g.arc(32, 32, 32, i * Math.PI / 3 - 0.2, i * Math.PI / 3 + 0.2); g.closePath(); g.fill();
      }
      g.fillStyle = base; g.beginPath(); g.arc(32, 32, 23, 0, Math.PI * 2); g.fill();
      g.strokeStyle = stripe; g.lineWidth = 3; g.beginPath(); g.arc(32, 32, 17, 0, Math.PI * 2); g.stroke();
      g.fillStyle = 'rgba(0,0,0,0.14)'; g.beginPath(); g.arc(32, 32, 10, 0, Math.PI * 2); g.fill();
      // edge: six stripes, and a dark seam so each chip in a stack reads separately
      g.fillStyle = stripe;
      for (let i = 0; i < 6; i++) g.fillRect(64 + i * 32 + 8, 0, 13, 64);
      g.fillStyle = 'rgba(20,10,4,0.6)';
      g.fillRect(64, 0, 192, 11); g.fillRect(64, 53, 192, 11);
      g.restore();
    });
    // the dealer button: ivory disc, brass ring, a walnut D
    g.save(); g.translate(0, DEALER_ROW * 64);
    g.fillStyle = '#f1e7ce'; g.fillRect(0, 0, 256, 64);
    g.strokeStyle = '#c8943c'; g.lineWidth = 6; g.beginPath(); g.arc(32, 32, 27, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#4a2c1a'; g.font = 'bold 40px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('D', 32, 34);
    g.fillStyle = '#c8943c'; g.fillRect(64, 22, 192, 20);
    g.restore();
  });
}

const wobble = i => { const v = Math.sin(i * 91.7) * 4375.85; return v - Math.floor(v); };

// Where every chip of a pile lies: [{x,y,z,row,turn}], column by column from the bottom.
export function pileSlots(pile, out = []) {
  const counts = chipCounts(pile.value), spots = pile.spots || SPOTS;
  let spot = 0;
  counts.forEach((left, row) => {
    while (left > 0 && spot < spots.length) {
      const h = Math.min(left, pile.high || 9);
      left -= h;
      const [dx, dz] = spots[spot];
      for (let k = 0; k < h; k++) {
        const w = wobble(spot * 17 + k);
        const [ox, oy, oz] = pile.offset ? pile.offset(spot, k) : STILL;
        out.push({ x: pile.x + dx + (w - 0.5) * 0.004 + ox, y: pile.y + CHIP_H * (k + 0.5) + oy,
          z: pile.z + dz + (wobble(w * 57) - 0.5) * 0.004 + oz, row, turn: w * 6.28 });
      }
      spot++;
    }
  });
  return out;
}

// All chips on the table. draw() takes piles [{x,y,z,value,high?,spots?,offset?}], an optional dealer button {x,y,z}
// and single chips [{x,y,z,q,row,button?}] that physics has placed (then there are no piles to lay out).
// offset(column, chip) -> [x,y,z] moves single chips, for a pile that is carried or has just been put down.
export function createChips(max = 420) {
  const geo = chipGeometry();
  const rows = new THREE.InstancedBufferAttribute(new Float32Array(max), 1);
  geo.setAttribute('aRow', rows);
  const atlas = chipAtlas();
  const mat = new THREE.MeshLambertMaterial({ map: atlas, emissive: 0x2a1c10, emissiveMap: atlas });
  mat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aRow;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vMapUv.y -= aRow / ${CHIP_ROWS}.0;
        vEmissiveMapUv = vMapUv;`);
  };
  mat.customProgramCacheKey = () => 'lens-chips';
  const mesh = new THREE.InstancedMesh(geo, mat, max);
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);

  return {
    mesh,
    draw(piles, button, single = []) {
      let n = 0;
      const add = (x, y, z, row, turn, sx, sy) => {
        if (n >= max) return;
        q.setFromAxisAngle(Y, turn);
        mesh.setMatrixAt(n, m.compose(p.set(x, y, z), q, s.set(sx, sy, sx)));
        rows.setX(n, row);
        n++;
      };
      for (const pile of piles) for (const c of pileSlots(pile)) add(c.x, c.y + (pile.raise || 0), c.z, c.row, c.turn, 1, 1);
      if (button) add(button.x, button.y + CHIP_H, button.z, DEALER_ROW, 0, 1.55, 1.8);
      for (const c of single) {
        if (n >= max) break;
        mesh.setMatrixAt(n, m.compose(p.set(c.x, c.y, c.z), q.copy(c.q), c.button ? s.set(1.55, 1.8, 1.55) : s.set(1, 1, 1)));
        rows.setX(n, c.row);
        n++;
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      rows.needsUpdate = true;
    }
  };
}
