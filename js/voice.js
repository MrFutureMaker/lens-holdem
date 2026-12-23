// Voice commands, worked out entirely on this device. No sound is stored or sent anywhere.
// Two ways in, one kind of command out: {cmd, amount?, by?, needsConfirm?, source}
//   cmd: check call raise allin fold show muck yes no
//
//   parseCommand(text)         words dictated into the glasses' text composer ("Say it")
//   createVoice({...}).start() hands-free: an on-device SpeechRecognition if the browser has one, otherwise a
//                              small keyword spotter that learns the player's voice (see createTeacher)
//
// The spotter hears the nine command words only. It cannot hear amounts: "raise" comes with no amount.

export const COMMANDS = ['check', 'call', 'raise', 'allin', 'fold', 'show', 'muck', 'yes', 'no'];
export const LABELS = { check: 'check', call: 'call', raise: 'raise', allin: 'all in', fold: 'fold', show: 'show', muck: 'muck', yes: 'yes', no: 'no' };
const NEEDS_CONFIRM = ['fold', 'allin'];

export function commandEvent(cmd, extra = {}) {
  const event = { cmd, ...extra };
  if (NEEDS_CONFIRM.includes(cmd)) event.needsConfirm = true;
  return event;
}

// ---------------------------------------------------------------------------------------------- dictated words

const WORDS = {
  check: 'check', checks: 'check', knock: 'check', czech: 'check', cheque: 'check',
  call: 'call', calls: 'call', raise: 'raise', raises: 'raise', rays: 'raise', raze: 'raise', bet: 'raise', bets: 'raise',
  allin: 'allin', shove: 'allin', fold: 'fold', folds: 'fold', show: 'show', muck: 'muck',
  yes: 'yes', yeah: 'yes', yep: 'yes', yup: 'yes', confirm: 'yes', no: 'no', nope: 'no', nah: 'no', cancel: 'no'
};
// Words that may stand around a command. Any other word means this was not meant as one.
const FILLER = new Set(('i im ill id will to the my it them this that your his her their please um uh er okay ok and ' +
  'chips cards card hand dollars dollar bucks now going gonna wanna want like just then so well hmm dealer action ' +
  'me of amount total by more for a go lets').split(' '));
const NEGATIONS = new Set(['not', 'dont', 'never', 'cant', 'wont', 'didnt', 'isnt', 'wouldnt', 'shouldnt']);
const ARTICLES = new Set(['the', 'your', 'that', 'his', 'her', 'their', 'a']);
const ONES = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { hundred: 100, thousand: 1000, grand: 1000 };
const MAX_AMOUNT = 10000000;

const isNumberWord = w => /^\d+$/.test(w) || w in ONES || w in TEENS || w in TENS || w in SCALES || w === 'zero';

// One run of number words to a number, or null if it could be read more than one way.
// "two hundred and fifty" 250, "two fifty" 250, "twelve hundred" 1200, "a thousand five hundred" 1500.
function amountOf(words) {
  let total = 0, group = 0, last = null, hundreds = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === 'a') {
      if (group || !(words[i + 1] in SCALES)) return null;
      group = 1; last = 'a';
    } else if (w === 'and') {
      if (last !== 'hundred' && last !== 'thousand') return null;
      last = 'and';
    } else if (/^\d+$/.test(w)) {
      if (last !== null && last !== 'thousand' && last !== 'and') return null;
      group += Number(w); last = 'digits';
    } else if (w in ONES) {
      if (last === 'one' || last === 'teen' || last === 'digits' || last === 'a') return null;
      group += ONES[w]; last = 'one';
    } else if (w in TEENS || w in TENS) {
      const value = TEENS[w] || TENS[w];
      if (last === 'one' || last === 'teen') { // "two fifty", "twelve fifty"
        if (hundreds || total || group >= 100) return null;
        group = group * 100 + value;
      } else if (last === 'tens' || last === 'digits' || last === 'a') return null;
      else group += value;
      last = w in TENS ? 'tens' : 'teen';
    } else if (w === 'hundred') {
      if (hundreds || !group || group >= 100 || last === 'and') return null; // a bare "hundred" may be a lost "two"
      group *= 100; last = 'hundred'; hundreds = true;
    } else if (w === 'thousand' || w === 'grand') {
      if (total || !group || last === 'and') return null;
      total = group * 1000; group = 0; last = 'thousand'; hundreds = false;
    } else return null;
  }
  if (last === 'and' || last === 'a') return null;
  const n = total + group;
  return Number.isInteger(n) && n >= 1 && n <= MAX_AMOUNT ? n : null;
}

/** Dictated text to a command event, or null when it is not clearly one. */
export function parseCommand(text) {
  if (typeof text !== 'string' || text.length > 120) return null;
  const clean = text.toLowerCase().replace(/[’']/g, '')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')                               // 1,200
    .replace(/(\d)\.00(?!\d)/g, '$1')
    .replace(/(\d+(?:\.\d+)?)\s*k\b/g, (m, n) => String(Math.round(Number(n) * 1000))) // 1.5k
    .replace(/(\d)\.(?=\d)/g, '$1 point ')                                // any other decimal is not an amount
    .replace(/\ball[\s-]*in\b/g, ' allin ')
    .replace(/\bnever[\s-]?mind\b/g, ' no ')
    .replace(/\bmake it\b/g, ' raise ')
    .replace(/[$.,!?;:"-]+/g, ' ');
  if (/[^a-z0-9 \n]/.test(clean)) return null;
  const words = clean.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 14) return null;

  const found = new Set(), numbers = [];
  let run = null, by = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (NEGATIONS.has(w)) return null;
    const starts = w === 'a' && words[i + 1] in SCALES;
    if (isNumberWord(w) || starts || (w === 'and' && run && isNumberWord(words[i + 1] || ''))) {
      if (!run) numbers.push(run = []);
      run.push(w);
      continue;
    }
    run = null;
    if (w === 'by' || w === 'more') by = true;
    const cmd = Object.hasOwn(WORDS, w) ? WORDS[w] : null;
    if (cmd) {
      // "call the raise", "i call your bet": there the word is a thing, not an order
      if ((cmd === 'raise' || cmd === 'call' || cmd === 'allin') && ARTICLES.has(words[i - 1]) && found.size) continue;
      found.add(cmd);
    } else if (!FILLER.has(w)) return null;
  }
  if (found.has('allin')) found.delete('raise'); // "raise all in", "bet it all in"
  if (found.size !== 1 || numbers.length > 1) return null;
  const [cmd] = found;
  if (!numbers.length) return commandEvent(cmd);
  if (cmd !== 'raise' && cmd !== 'call') return null;
  const amount = amountOf(numbers[0]);
  if (amount === null) return null;
  return commandEvent(cmd, cmd === 'raise' && by ? { amount, by: true } : { amount });
}

// ------------------------------------------------------------------------------------------------ sound shapes

const RATE = 16000, FRAME = 400, HOP = 160, NFFT = 512, MELS = 26, CEPS = 12;
const BASE = CEPS + 1, DIM = BASE * 2;
// how widely each number swings in speech; dividing by it gives every number a fair say
const SPREAD = [10.3, 6.7, 8.1, 8.4, 7.6, 6.5, 6.1, 6.2, 5.9, 5.8, 4.9, 4.4, 1.1,
  3.6, 2.6, 3.0, 3.2, 2.8, 2.7, 2.5, 2.5, 2.5, 2.3, 2.1, 2.0, 0.41];

export const TUNE = {
  floorDb: 45,        // bands quieter than this below the loudest are flattened
  lift: 0,            // the shared noise floor sits this far above the measured noise (dB)
  pitch: 0.5,         // how regular a frame must be to count as voice
  delta: 1,           // weight of how the sound changes
  worst: 0.6,         // how much the worst stretch of a match counts, against the average
  doubt: 6,           // highest doubt that still counts as heard: lower means fewer mistakes, more repeating
  odd: 3.5            // a taught take this far from the others is asked for again
};

export function resample(x, from, to = RATE) {
  if (from === to) return x;
  const step = from / to, cut = Math.min(1, to / from) * 0.95, half = Math.ceil(8 * Math.max(1, step));
  const out = new Float32Array(Math.floor(x.length / step));
  for (let i = 0; i < out.length; i++) {
    const c = i * step;
    let sum = 0, all = 0;
    for (let j = Math.max(0, Math.ceil(c - half)); j <= Math.min(x.length - 1, Math.floor(c + half)); j++) {
      const d = j - c, a = Math.PI * cut * d;
      const k = (d === 0 ? 1 : Math.sin(a) / a) * (0.5 + 0.5 * Math.cos(Math.PI * d / (half + 1)));
      sum += x[j] * k;
      all += k;
    }
    out[i] = sum / all;
  }
  return out;
}

const HAMMING = Float64Array.from({ length: FRAME }, (_, i) => 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (FRAME - 1)));
const COS = Float64Array.from({ length: NFFT / 2 }, (_, i) => Math.cos(2 * Math.PI * i / NFFT));
const SIN = Float64Array.from({ length: NFFT / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / NFFT));

function fft(re, im) {
  for (let i = 1, j = 0; i < NFFT; i++) {
    let bit = NFFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= NFFT; size <<= 1) {
    const half = size >> 1, step = NFFT / size;
    for (let i = 0; i < NFFT; i += size) {
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half, c = COS[k * step], s = SIN[k * step];
        const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

const mel = f => 2595 * Math.log10(1 + f / 700);
const BANKS = (() => {
  const lo = mel(120), hi = mel(7200);
  const at = Array.from({ length: MELS + 2 }, (_, i) => (700 * (10 ** ((lo + (hi - lo) * i / (MELS + 1)) / 2595) - 1)) * NFFT / RATE);
  return Array.from({ length: MELS }, (_, m) => {
    const weights = [];
    for (let k = Math.ceil(at[m]); k <= Math.floor(at[m + 2]); k++) {
      const w = k <= at[m + 1] ? (k - at[m]) / (at[m + 1] - at[m]) : (at[m + 2] - k) / (at[m + 2] - at[m + 1]);
      if (w > 0) weights.push([k, w]);
    }
    return weights;
  });
})();
const DCT = Array.from({ length: CEPS }, (_, n) => Float64Array.from({ length: MELS },
  (_, m) => Math.cos(Math.PI * (n + 1) * (m + 0.5) / MELS) * Math.sqrt(2 / MELS) * (1 + 6 * Math.sin(Math.PI * (n + 1) / 22))));

// Is there a voice pitch (75 to 400 Hz) in this frame? Claps, knocks and hiss have none.
function voiced(x, at) {
  // smooth away the hiss above about 1 kHz first, so a pitch shows through room noise
  const y = new Float64Array(FRAME);
  let level = 0;
  for (let i = 0; i < FRAME; i++) { level += (x[at + i] - level) * 0.3; y[i] = level; }
  for (let lag = 40; lag <= 213; lag++) {
    let sum = 0, a = 0, b = 0;
    for (let i = 0; i + lag < FRAME; i++) {
      const u = y[i], v = y[i + lag];
      sum += u * v; a += u * u; b += v * v;
    }
    if (sum > TUNE.pitch * Math.sqrt(a * b) && sum > 0) return true;
  }
  return false;
}

/**
 * Sound (any rate) to what the matcher needs: loudness in 26 pitch bands every 10 ms (dB under the loudest),
 * and the same for the room's noise. Returns null when there is no usable speech in it.
 */
export function features(samples, sampleRate) {
  if (!samples?.length) return null;
  const x = resample(samples, sampleRate);
  const count = Math.floor((x.length - FRAME) / HOP) + 1;
  if (count < 8) return null;
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  const banks = [];
  const loud = new Float64Array(count);
  let top = 1e-12;
  for (let f = 0; f < count; f++) {
    const at = f * HOP;
    re.fill(0); im.fill(0);
    for (let i = 0; i < FRAME; i++) re[i] = (x[at + i] - 0.97 * (at + i ? x[at + i - 1] : 0)) * HAMMING[i];
    fft(re, im);
    const bands = new Float64Array(MELS);
    let all = 0;
    for (let m = 0; m < MELS; m++) {
      let s = 0;
      for (const [k, w] of BANKS[m]) s += (re[k] * re[k] + im[k] * im[k]) * w;
      bands[m] = s;
      all += s;
      if (s > top) top = s;
    }
    banks.push(bands);
    loud[f] = 10 * Math.log10(all + 1e-12);
  }

  // the room's noise, from the quietest part
  const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => loud[a] - loud[b]);
  const quiet = order.slice(0, Math.max(4, Math.floor(count * 0.15)));
  const noise = new Float32Array(MELS);
  for (let m = 0; m < MELS; m++) {
    let s = 0;
    for (const f of quiet) s += banks[f][m] / quiet.length;
    noise[m] = 10 * Math.log10(s / top + 1e-9);
  }
  const noiseDb = quiet.reduce((s, f) => s + loud[f], 0) / quiet.length;

  // keep the speech and a little around it: frames that stand above the noise, band by band
  const peak = loud[order[count - 1]];
  const active = new Uint8Array(count);
  let first = -1, final = -1;
  for (let f = 0; f < count; f++) {
    let over = 0;
    for (let m = 0; m < MELS; m++) over += Math.max(0, 10 * Math.log10(banks[f][m] / top + 1e-9) - noise[m] - 4);
    if (over / MELS > 2.5 && loud[f] > peak - 34) { active[f] = 1; if (first < 0) first = f; final = f; }
  }
  if (first < 0 || final - first < 8) return null;
  let voices = 0;
  for (let f = first; f <= final && voices < 12; f++) if (active[f] && voiced(x, f * HOP)) voices++;
  const length = final - first + 1;
  first = Math.max(0, first - 4);
  final = Math.min(count - 1, final + 4);
  const n = final - first + 1;
  const mel = new Float32Array(n * MELS);
  for (let f = 0; f < n; f++) for (let m = 0; m < MELS; m++) mel[f * MELS + m] = 10 * Math.log10(banks[first + f][m] / top + 1e-9);
  return { n, length, mel, noise, voiced: voices, snr: peak - noiseDb };
}

// The numbers actually compared. Both sounds are first given the same noise floor, so a word taught in a quiet
// room still matches the same word said over a noisy one, and both are trimmed to what stands above it.
function shape(sound, floor) {
  const { n, mel } = sound;
  const banks = new Float64Array(n * MELS), loud = new Float64Array(n), flat = new Float64Array(MELS);
  let peak = -1e9, base0 = 0;
  for (let m = 0; m < MELS; m++) { flat[m] = 10 ** (floor[m] / 10); base0 += flat[m]; }
  for (let f = 0; f < n; f++) {
    let all = 0;
    for (let m = 0; m < MELS; m++) {
      const p = 10 ** (mel[f * MELS + m] / 10) + flat[m];
      banks[f * MELS + m] = Math.log(p);
      all += p;
    }
    loud[f] = 10 * Math.log10(all);
    if (loud[f] > peak) peak = loud[f];
  }
  const gate = Math.max(peak - 30, 10 * Math.log10(base0) + 3);
  let first = 0, final = n - 1;
  while (first < final && loud[first] < gate) first++;
  while (final > first && loud[final] < gate) final--;
  first = Math.max(0, first - 2);
  final = Math.min(n - 1, final + 2);
  const len = final - first + 1;

  const base = new Float32Array(len * BASE);
  for (let f = 0; f < len; f++) {
    for (let c = 0; c < CEPS; c++) {
      let s = 0;
      for (let m = 0; m < MELS; m++) s += DCT[c][m] * banks[(first + f) * MELS + m];
      base[f * BASE + c] = s;
    }
    base[f * BASE + CEPS] = Math.max(-30, loud[first + f] - peak) * 0.15;
  }
  // take out what the microphone and the room add to every frame alike
  for (let c = 0; c < CEPS; c++) {
    let mean = 0;
    for (let f = 0; f < len; f++) mean += base[f * BASE + c] / len;
    for (let f = 0; f < len; f++) base[f * BASE + c] -= mean;
  }
  const data = new Float32Array(len * DIM);
  for (let f = 0; f < len; f++) {
    for (let c = 0; c < BASE; c++) {
      data[f * DIM + c] = base[f * BASE + c] / SPREAD[c];
      let d = 0;
      for (let k = 1; k <= 3; k++) d += k * (base[Math.min(len - 1, f + k) * BASE + c] - base[Math.max(0, f - k) * BASE + c]);
      data[f * DIM + BASE + c] = d / 28 / SPREAD[BASE + c] * TUNE.delta;
    }
  }
  return { n: len, data };
}

/**
 * How unlike two sounds are, letting either one be said faster or slower (dynamic time warping). The average
 * mismatch, mixed with the worst stretch of it: that is where "old" and "fold" differ.
 */
export function distance(one, two) {
  const floor = new Float64Array(MELS);
  for (let m = 0; m < MELS; m++) floor[m] = Math.max(-TUNE.floorDb, one.noise[m] + TUNE.lift, two.noise[m] + TUNE.lift);
  const a = shape(one, floor), b = shape(two, floor);
  const n = a.n, m = b.n;
  if (n > m * 1.8 || m > n * 1.8) return Infinity;
  const band = Math.max(8, Math.ceil(Math.max(n, m) * 0.2)), W = m + 1;
  const sum = new Float64Array((n + 1) * W).fill(Infinity), cost = new Float64Array((n + 1) * W);
  const from = new Uint8Array((n + 1) * W);
  sum[0] = 0;
  for (let i = 1; i <= n; i++) {
    const mid = Math.round(i * m / n);
    for (let j = Math.max(1, mid - band); j <= Math.min(m, mid + band); j++) {
      let s = 0;
      for (let k = 0, p = (i - 1) * DIM, q = (j - 1) * DIM; k < DIM; k++) { const d = a.data[p + k] - b.data[q + k]; s += d * d; }
      const c = Math.sqrt(s), at = i * W + j;
      cost[at] = c;
      let best = sum[at - W - 1] + 2 * c, step = 1;
      if (sum[at - W] + c < best) { best = sum[at - W] + c; step = 2; }
      if (sum[at - 1] + c < best) { best = sum[at - 1] + c; step = 3; }
      sum[at] = best;
      from[at] = step;
    }
  }
  const mean = sum[n * W + m] / (n + m);
  if (!Number.isFinite(mean)) return Infinity;
  const path = [];
  for (let i = n, j = m; i > 0 && j > 0;) {
    path.push(cost[i * W + j]);
    const step = from[i * W + j];
    if (step !== 3) i--;
    if (step !== 2) j--;
  }
  const span = Math.max(5, Math.round(path.length * 0.2));
  let run = 0, top = 0;
  for (let k = 0; k < path.length; k++) {
    run += path[k];
    if (k >= span) run -= path[k - span];
    if (k >= span - 1) top = Math.max(top, run / span);
  }
  return mean * (1 - TUNE.worst) + (top || mean) * TUNE.worst;
}

// ------------------------------------------------------------------------------------------------ the spotter

// A word's score is the average of its two nearest takes.
function scores(sound, templates, skip) {
  const out = [];
  for (const cmd of Object.keys(templates)) {
    const d = templates[cmd].filter(t => t !== skip).map(t => distance(sound, t)).sort((a, b) => a - b);
    if (d.length) out.push({ cmd, d: d.length > 1 ? (d[0] + d[1]) / 2 : d[0] });
  }
  return out.sort((a, b) => a.d - b.d);
}

/** How far off each word's own takes are from each other: the yardstick for accepting it later. */
export function spreads(templates) {
  const out = {};
  for (const [cmd, takes] of Object.entries(templates)) {
    const d = takes.map(t => scores(t, { [cmd]: takes }, t)[0]?.d).filter(Number.isFinite);
    // never below 1.5: three takes said exactly alike must not make every later one look strange
    out[cmd] = Math.max(1.5, d.length ? d.reduce((s, v) => s + v, 0) / d.length : 1.6);
  }
  return out;
}

export function createSpotter(model) {
  const spread = spreads(model.words);
  return {
    // Returns {cmd} with cmd null when unsure, plus what it was thinking, for the test page.
    classify(samples, sampleRate) {
      const sound = features(samples, sampleRate);
      if (!sound || sound.voiced < 5) return { cmd: null, reason: 'not speech' };
      if (sound.length > 150) return { cmd: null, reason: 'too long' };
      const list = scores(sound, model.words);
      const [best, next] = list;
      if (!best || !Number.isFinite(best.d)) return { cmd: null, reason: 'no match' };
      const near = v => (Number.isFinite(v) ? v : best.d * 2);
      // Four signs of doubt, weighed together (weights fitted on words spoken by the Mac's voices, not people):
      // how far off it is, how close the runner-up came, how it compares with a typical word,
      // and how it compares with the player's own takes of that word.
      const margin = next ? best.d / near(next.d) : 0.5;
      const middle = list.length > 2 ? best.d / near(list[list.length >> 1].d) : 0.4;
      const own = Math.log(best.d / spread[best.cmd]);
      const doubt = 1.3 * best.d + 4.6 * margin + 0.6 * middle + 0.7 * own;
      const seen = { guess: best.cmd, doubt, margin, runnerUp: next?.cmd };
      if (doubt > TUNE.doubt) return { cmd: null, reason: margin > 0.85 ? 'two words too alike' : 'not close enough', ...seen };
      return { cmd: best.cmd, ...seen };
    }
  };
}

// ------------------------------------------------------------------------------------------------ teaching

const KEY = 'lens.voice.v1';
// Kept as bytes: band loudness from -90 to 0 dB, two steps to a dB. These are not sound and cannot be played.
function pack(sound) {
  let s = '';
  const put = v => { s += String.fromCharCode(Math.max(0, Math.min(255, Math.round((v + 90) * 2)))); };
  sound.noise.forEach(put);
  sound.mel.forEach(put);
  return btoa(s);
}

function unpack(text) {
  const s = atob(text), all = new Float32Array(s.length);
  for (let i = 0; i < s.length; i++) all[i] = s.charCodeAt(i) / 2 - 90;
  const n = (s.length - MELS) / MELS;
  return { n, noise: all.slice(0, MELS), mel: all.slice(MELS) };
}

export function saveModel(model, storage) {
  const words = {};
  for (const [cmd, takes] of Object.entries(model.words)) words[cmd] = takes.map(pack);
  try { storage.setItem(KEY, JSON.stringify({ v: 1, words })); return true; } catch (e) { return false; }
}

export function loadModel(storage) {
  try {
    const saved = JSON.parse(storage.getItem(KEY));
    if (saved?.v !== 1) return null;
    const words = {};
    for (const cmd of COMMANDS) {
      const takes = (saved.words[cmd] || []).map(unpack).filter(t => Number.isInteger(t.n) && t.n > 0);
      if (takes.length) words[cmd] = takes;
    }
    return Object.keys(words).length ? { words } : null;
  } catch (e) { return null; }
}

export function forgetModel(storage) {
  try { storage.removeItem(KEY); } catch (e) { /* nothing to forget */ }
}

/** The one-minute "teach your voice" step: every word, then every word again, three rounds. */
export function createTeacher({ takes = 3, words = COMMANDS } = {}) {
  const list = [];
  for (let t = 0; t < takes; t++) for (const cmd of words) list.push(cmd);
  const got = Object.fromEntries(words.map(cmd => [cmd, []]));
  let at = 0, misses = 0;
  return {
    get done() { return at >= list.length; },
    prompt() {
      return at < list.length ? { cmd: list[at], say: LABELS[list[at]], index: at, total: list.length } : null;
    },
    add(samples, sampleRate) {
      const cmd = list[at];
      if (!cmd) return { ok: false, reason: 'done' };
      const sound = features(samples, sampleRate);
      if (!sound || sound.voiced < 5) return { ok: false, reason: 'I did not hear a word. Say it again.' };
      if (sound.length > 150) return { ok: false, reason: 'Too long. Say just the word.' };
      if (sound.snr < 12) return { ok: false, reason: 'Too noisy. Say it again, a little louder.' };
      const same = got[cmd];
      // a take far from the others is likely a cough or another word; after two misses, take it
      if (same.length && misses < 2 && Math.min(...same.map(t => distance(sound, t))) > TUNE.odd) {
        misses++;
        return { ok: false, reason: 'That sounded different. Say it again.' };
      }
      same.push(sound);
      misses = 0;
      at++;
      return { ok: true };
    },
    model() { return { words: got }; }
  };
}

// ------------------------------------------------------------------------------------------ cutting out words

/** Watches a stream of samples and hands over each burst of sound with a little quiet around it. */
export function createSegmenter({ sampleRate, onUtterance, onStart, hangMs = 300, maxMs = 1900 }) {
  const size = Math.round(sampleRate / 100); // 10 ms blocks
  const block = new Float32Array(size);
  let filled = 0, floor = -55, talking = false, loud = 0, silent = 0, pre = [], held = [], tooLong = false;
  const quiet = []; // loudness of the last second or two of blocks, to know how loud the room is

  function room(db) {
    quiet.push(db);
    if (quiet.length > 150) quiet.shift();
    if (quiet.length % 5 === 0) floor = quiet.slice().sort((a, b) => a - b)[Math.floor(quiet.length * 0.3)];
  }

  function step(chunk) {
    let sum = 0;
    for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
    const db = Math.max(-90, 10 * Math.log10(sum / chunk.length + 1e-12));
    if (!talking) {
      room(db);
      const above = quiet.length >= 10 && db > Math.max(floor + 10, -50);
      pre.push(chunk);
      if (pre.length > 25) pre.shift();
      loud = above ? loud + 1 : Math.max(0, loud - 1);
      if (loud >= 4) {
        talking = true; held = pre; pre = []; silent = 0; tooLong = false;
        onStart?.();
      }
      return;
    }
    silent = db > Math.max(floor + 7, -54) ? 0 : silent + 1;
    if (held.length * 10 < maxMs + 250) held.push(chunk);
    else tooLong = true;
    if (tooLong) room(db); // a noise that never stops becomes the room's own
    if (silent * 10 >= hangMs) {
      talking = false; loud = 0;
      if (!tooLong) {
        const out = new Float32Array(held.length * size);
        held.forEach((b, i) => out.set(b, i * size));
        onUtterance({ samples: out, sampleRate });
      } else onUtterance({ tooLong: true });
      held = [];
    }
  }

  return {
    get talking() { return talking; },
    get floor() { return floor; },
    push(samples) {
      for (let i = 0; i < samples.length; i++) {
        block[filled++] = samples[i];
        if (filled === size) { filled = 0; step(block.slice()); }
      }
    },
    reset() { filled = 0; talking = false; loud = 0; silent = 0; pre = []; held = []; }
  };
}

// ------------------------------------------------------------------------------------------------ the engine

/** A SpeechRecognition that promises to work on this device alone, or null. Never downloads anything. */
export async function onDeviceSpeech(env = globalThis) {
  const Speech = env.SpeechRecognition || env.webkitSpeechRecognition;
  if (typeof Speech?.available !== 'function') return null; // older kind: it sends sound to a server
  try {
    const ready = await Speech.available({ langs: ['en-US'], processLocally: true });
    return ready === 'available' && 'processLocally' in Speech.prototype ? Speech : null;
  } catch (e) { return null; }
}

const TAP = `registerProcessor('lens-mic', class extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) for (let i = 0; i < channel.length; i++) {
      this.buf[this.n++] = channel[i];
      if (this.n === 1024) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
    }
    return true;
  }
});`;

/**
 * onCommand(event)  a command was heard
 * onState(state, detail)  off | asking | listening | hearing | muted | teaching | denied | unavailable
 * onHeard(result)  every burst of sound and what was made of it (for "Didn't catch that" and testing)
 * onLevel(db)  how loud the microphone is now, for a meter
 * isBusy()  true while the game is making sound: nothing is listened to then, or just after
 */
export function createVoice({ onCommand = () => {}, onState = () => {}, onHeard = () => {}, onLevel, isBusy = () => false,
  storage = globalThis.localStorage, env = globalThis } = {}) {
  let state = 'off', engine = null, stream = null, context = null, segmenter = null, recognition = null;
  let spotter = null, teaching = null, holdUntil = 0, run = 0, watch = 0, busyAt = -1e9, spokeAt = 0;
  let nodes = null; // held so the browser does not tidy the microphone's wiring away

  const now = () => env.performance.now();
  const model = () => loadModel(storage);
  function set(next, detail) {
    if (next === state && !detail) return;
    state = next;
    onState(state, detail);
  }
  const idle = () => set(teaching ? 'teaching' : 'listening');

  function busy() {
    if (now() < holdUntil || isBusy()) { busyAt = now(); return true; }
    return now() - busyAt < 250; // the speaker's tail
  }

  function utterance({ samples, sampleRate, tooLong }) {
    if (teaching) {
      const result = tooLong ? { ok: false, reason: 'Too long. Say just the word.' } : teaching.teacher.add(samples, sampleRate);
      if (teaching.teacher.done) {
        const taught = teaching.teacher.model(), done = teaching.onDone;
        const saved = saveModel(taught, storage);
        teaching = null;
        spotter = createSpotter(taught);
        idle();
        done?.({ saved });
      } else {
        set('teaching');
        teaching.onPrompt?.(teaching.teacher.prompt(), result);
      }
      return;
    }
    idle();
    if (engine !== 'spotter') return;
    if (!spotter) return onHeard({ cmd: null, reason: 'not taught' });
    const heard = tooLong ? { cmd: null, reason: 'too long' } : spotter.classify(samples, sampleRate);
    onHeard(heard);
    if (heard.cmd) onCommand(commandEvent(heard.cmd, { source: 'voice' }));
  }

  function chunk(samples) {
    if (onLevel) {
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      onLevel(10 * Math.log10(sum / samples.length + 1e-9));
    }
    if (busy()) {
      segmenter.reset();
      set('muted');
      return;
    }
    if (state === 'muted') idle();
    segmenter.push(samples);
  }

  async function openMic(id) {
    const Context = env.AudioContext || env.webkitAudioContext;
    context = new Context(); // made before any waiting, while the key press still counts
    const got = await env.navigator.mediaDevices.getUserMedia({ audio: true });
    if (id !== run) { got.getTracks().forEach(t => t.stop()); return false; }
    stream = got;
    for (const track of got.getTracks()) track.addEventListener('ended', () => { if (stream === got) stop('The microphone stopped.'); });
    const source = context.createMediaStreamSource(got);
    segmenter = createSegmenter({ sampleRate: context.sampleRate, onUtterance: utterance, onStart: () => set(teaching ? 'teaching' : 'hearing') });
    let worklet = false;
    if (context.audioWorklet && env.AudioWorkletNode) {
      const url = env.URL.createObjectURL(new env.Blob([TAP], { type: 'text/javascript' }));
      try { await context.audioWorklet.addModule(url); worklet = true; } catch (e) { /* the older way below */ }
      env.URL.revokeObjectURL(url);
      if (id !== run) return false;
    }
    if (worklet) {
      const node = new env.AudioWorkletNode(context, 'lens-mic', { numberOfOutputs: 0 });
      node.port.onmessage = e => { if (id === run) chunk(e.data); };
      source.connect(node);
      nodes = [source, node];
    } else {
      const node = context.createScriptProcessor(1024, 1, 1);
      node.onaudioprocess = e => { if (id === run) chunk(e.inputBuffer.getChannelData(0).slice()); };
      source.connect(node);
      node.connect(context.destination); // it writes nothing, but must be connected to run
      nodes = [source, node];
    }
    await context.resume();
    return true;
  }

  function openSpeech(Speech, id) {
    const speech = new Speech();
    speech.lang = 'en-US';
    speech.processLocally = true;
    speech.continuous = true;
    speech.interimResults = false;
    speech.onspeechstart = () => { spokeAt = now(); if (state === 'listening') set('hearing'); };
    speech.onresult = e => {
      if (id !== run) return;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (!e.results[i].isFinal) continue;
        const text = e.results[i][0].transcript;
        const event = busyAt >= spokeAt - 300 ? null : parseCommand(text); // the game was talking
        onHeard({ cmd: event?.cmd ?? null, text });
        if (event) onCommand({ ...event, source: 'voice' });
      }
      if (state === 'hearing') set('listening');
    };
    speech.onerror = e => {
      if (id !== run || e.error === 'no-speech' || e.error === 'aborted') return;
      if (e.error === 'not-allowed') { stop(); set('denied'); return; }
      // the on-device one does not work here after all: use the spotter
      recognition = null;
      speech.onend = null;
      useSpotter(id).catch(fail);
    };
    speech.onend = () => { if (id === run && recognition === speech) { try { speech.start(); } catch (e) { stop(); } } };
    recognition = speech;
    speech.start();
    watch = env.setInterval(() => {
      const was = state;
      if (busy()) set('muted');
      else if (was === 'muted') set('listening');
    }, 100);
  }

  async function useSpotter(id) {
    env.clearInterval(watch);
    engine = 'spotter';
    const taught = model();
    spotter = taught ? createSpotter(taught) : null;
    if (await openMic(id)) set('listening', taught ? undefined : 'Teach your voice to use it.');
  }

  function fail(error) {
    const name = error?.name;
    stop();
    set(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable', name);
  }

  function release() {
    run++;
    env.clearInterval(watch);
    if (recognition) { recognition.onend = null; try { recognition.abort(); } catch (e) { /* already stopped */ } }
    recognition = null;
    stream?.getTracks().forEach(t => t.stop());
    stream = null;
    context?.close().catch(() => {});
    context = null;
    segmenter = null;
    nodes = null;
    teaching = null;
    engine = null;
  }

  function stop(why) {
    release();
    set('off', why);
  }

  async function start({ spotterOnly = false } = {}) {
    if (state !== 'off' && state !== 'denied' && state !== 'unavailable') return true;
    if (!env.navigator?.mediaDevices?.getUserMedia) { set('unavailable'); return false; }
    const id = ++run;
    set('asking');
    try {
      const Speech = spotterOnly ? null : await onDeviceSpeech(env);
      if (id !== run) return false;
      if (Speech) {
        try {
          engine = 'device';
          openSpeech(Speech, id);
          set('listening');
        } catch (e) { // it would not start: use the spotter instead
          env.clearInterval(watch);
          recognition = null;
          await useSpotter(id);
        }
      } else await useSpotter(id);
      return id === run;
    } catch (error) {
      if (id === run) fail(error);
      return false;
    }
  }

  // The docs ask that capture ends when the app is hidden and does not come back by itself.
  env.document?.addEventListener('visibilitychange', () => {
    if (env.document.hidden && state !== 'off') stop('Voice stopped while the app was hidden. Turn it on again.');
  });

  return {
    get state() { return state; },
    get engine() { return engine; },
    get taught() { return !!model(); },

    /** Call from the "Turn on voice" key press. Resolves true when listening. */
    start,

    stop() { stop(); },

    /** Ignore everything for this long (for a sound of known length). */
    hold(ms) { holdUntil = Math.max(holdUntil, now() + ms); },

    /**
     * The "teach your voice" step. onPrompt({say, index, total}, lastResult) asks for each word;
     * onDone({saved}) when finished. Starts the microphone if needed, so call it from a key press.
     */
    async teach({ onPrompt, onDone, takes = 3 } = {}) {
      if (engine !== 'spotter' || !segmenter) {
        if (state !== 'off') stop();
        if (!await start({ spotterOnly: true })) return false;
      }
      teaching = { teacher: createTeacher({ takes }), onPrompt, onDone };
      segmenter.reset();
      set('teaching');
      onPrompt?.(teaching.teacher.prompt(), null);
      return true;
    },

    cancelTeach() { if (teaching) { teaching = null; idle(); } },

    forget() { forgetModel(storage); spotter = null; }
  };
}
