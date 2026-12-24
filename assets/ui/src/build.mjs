// Draws every file in assets/ui/ from art.mjs. Needs only Node 22 and Google Chrome:  node assets/ui/src/build.mjs
// SVG art is written as it is. Frames and textures are painted once in headless Chrome and saved as WebP.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as art from './art.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// ---------- plain SVG files ----------
const put = (name, text) => writeFileSync(join(OUT, name), text);
for (const name of art.ICON_NAMES) put(`icon-${name}.svg`, art.icon(name));
for (const k of ['d', 'sb', 'bb']) put(`disc-${k}.svg`, art.disc(k));
for (const d of ['up', 'down', 'left', 'right']) put(`chevron-${d}.svg`, art.chevron(d));
put('cog.svg', art.cog());
put('logo.svg', art.logo());

// ---------- painted files ----------
const jobs = [];
for (const state of ['rest', 'lit', 'down']) {
  const suffix = state === 'rest' ? '' : '-' + state;
  jobs.push({ name: `frame-btn${suffix}`, svg: art.frameSvg(state, art.BUTTON_G), scale: 2 });
}
for (const state of ['rest', 'lit', 'down']) {
  jobs.push({ name: `frame-slim${state === 'rest' ? '' : '-' + state}`, svg: art.frameSvg(state, art.SLIM_G), scale: 2 });
}
jobs.push({ name: 'frame-panel', svg: art.frameSvg('rest', art.PANEL_G), scale: 2 });
jobs.push({ name: 'frame-plate', svg: art.plate('rest'), scale: 2 });
jobs.push({ name: 'frame-plate-lit', svg: art.plate('lit'), scale: 2 });

// Runs inside Chrome. Pebbled leather and walnut, both seamless (they wrap at the edges).
const PAGE = `
const rng = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
// smooth noise that repeats every size px
function noise(size, cells, seed) {
  const r = rng(seed), g = Array.from({ length: cells * cells }, () => r());
  const s = t => t * t * (3 - 2 * t);
  return (x, y) => {
    const fx = ((x / size * cells) % cells + cells) % cells, fy = ((y / size * cells) % cells + cells) % cells;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = (x0 + 1) % cells, y1 = (y0 + 1) % cells;
    const tx = s(fx - x0), ty = s(fy - y0);
    const a = g[y0 * cells + x0] * (1 - tx) + g[y0 * cells + x1] * tx;
    const b = g[y1 * cells + x0] * (1 - tx) + g[y1 * cells + x1] * tx;
    return a * (1 - ty) + b * ty;
  };
}
function leather(rgb, seed) {
  const N = 256, G = 26, cell = N / G, r = rng(seed);
  const pts = [];
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) pts.push([(i + 0.15 + r() * 0.7) * cell, (j + 0.15 + r() * 0.7) * cell, r()]);
  const h = new Float32Array(N * N), tone = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let f1 = 1e9, f2 = 1e9, k = 0;
    const ci = Math.floor(x / cell), cj = Math.floor(y / cell);
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
      const i = (ci + di + G) % G, j = (cj + dj + G) % G, p = pts[j * G + i];
      let dx = Math.abs(x - p[0]), dy = Math.abs(y - p[1]);
      dx = Math.min(dx, N - dx); dy = Math.min(dy, N - dy);
      const d = Math.hypot(dx, dy);
      if (d < f1) { f2 = f1; f1 = d; k = p[2]; } else if (d < f2) f2 = d;
    }
    const groove = Math.min(1, (f2 - f1) / (cell * 0.34));
    h[y * N + x] = groove * (1 - 0.28 * Math.min(1, f1 / cell));
    tone[y * N + x] = k;
  }
  const big = noise(N, 4, seed + 7), mid = noise(N, 12, seed + 11);
  const c = canvas(N, N), ctx = c.getContext('2d'), img = ctx.createImageData(N, N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const lit = h[i] - h[((y + N - 2) % N) * N + (x + N - 1) % N];     // lamp from above
    const v = 0.80 + 0.20 * h[i] + 0.30 * lit + 0.07 * (tone[i] - 0.5) + 0.16 * (big(x, y) - 0.5) + 0.07 * (mid(x, y) - 0.5);
    const warm = Math.max(0, lit) * 30;
    img.data[i * 4] = rgb[0] * v + warm; img.data[i * 4 + 1] = rgb[1] * v + warm * 0.8;
    img.data[i * 4 + 2] = rgb[2] * v + warm * 0.45; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
function walnut(base, seed) {
  const N = 256, warp = noise(N, 3, seed), warp2 = noise(N, 9, seed + 3), fine = noise(N, 128, seed + 5), band = noise(N, 5, seed + 9);
  const c = canvas(N, N), ctx = c.getContext('2d'), img = ctx.createImageData(N, N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const w = (warp(x, y) - 0.5) * 2.2 + (warp2(x, y) - 0.5) * 0.4;
    const rings = Math.sin((y / N * 9 + w) * Math.PI * 2);
    const dark = Math.pow(Math.max(0, rings), 5);
    const light = Math.pow(Math.max(0, -rings), 3);
    const pore = fine(x * 0.5, y * 3) > 0.74 ? -0.14 : 0;
    const v = 1 - 0.23 * dark + 0.12 * light + pore * 0.7 + 0.28 * (band(x, y) - 0.5) + 0.08 * (fine(x, y) - 0.5);
    img.data[i * 4] = base[0] * v; img.data[i * 4 + 1] = base[1] * v; img.data[i * 4 + 2] = base[2] * v; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
async function paintSvg(text, scale) {
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
  await img.decode();
  const c = canvas(img.naturalWidth * scale, img.naturalHeight * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}
window.paint = async job => {
  const c = job.svg ? await paintSvg(job.svg, job.scale)
    : job.kind === 'walnut' ? walnut(job.rgb, job.seed) : leather(job.rgb, job.seed);
  return c.toDataURL('image/webp', job.q || 0.92).split(',')[1];
};
`;

jobs.push(
  { name: 'pad-oxblood', kind: 'leather', rgb: [138, 40, 36], seed: 11, q: 0.88 },
  { name: 'pad-emerald', kind: 'leather', rgb: [32, 112, 72], seed: 23, q: 0.88 },
  { name: 'pad-cognac', kind: 'leather', rgb: [136, 80, 24], seed: 37, q: 0.88 },
  { name: 'pad-ruby', kind: 'leather', rgb: [184, 32, 46], seed: 41, q: 0.88 },
  { name: 'pad-walnut', kind: 'walnut', rgb: [104, 62, 34], seed: 5, q: 0.9 }
);

const profile = mkdtempSync(join(tmpdir(), 'ui-build-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
try {
  const ws0 = await new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('Chrome did not start')), 20000);
    chrome.stderr.on('data', d => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(t); resolve(m[1]); }
    });
  });
  const pages = await (await fetch(`http://127.0.0.1:${new URL(ws0).port}/json/list`)).json();
  const ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const waiting = new Map();
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
  });
  const run = expression => new Promise((resolve, reject) => {
    const n = ++id;
    waiting.set(n, m => {
      const r = m.result;
      if (m.error || r.exceptionDetails) reject(new Error(m.error?.message || r.exceptionDetails.exception?.description));
      else resolve(r.result.value);
    });
    ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  });
  await run(PAGE);
  for (const job of jobs) {
    const data = await run(`paint(${JSON.stringify(job)})`);
    writeFileSync(join(OUT, job.name + '.webp'), Buffer.from(data, 'base64'));
  }
  ws.close();
  console.log(`wrote ${jobs.length} painted files and the SVG art to ${OUT}`);
} finally {
  chrome.kill();
  setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
}
