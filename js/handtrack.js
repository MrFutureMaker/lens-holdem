// Hand tracking with the camera: Google's MediaPipe HandLandmarker, from vendor/mediapipe/, all on the device.
// See SPEC.md, "Hand tracking". Importing this file loads nothing. The library, its WebAssembly and the model
// (about 22 MB) are fetched only by start() or load(), which the wearer has to ask for.
//
//   const tracker = createHandTracker({ onPose: frame => ..., onState: (state, why) => ... });
//   const r = await tracker.start();      // from a "Start camera" action. {ok} or {ok: false, reason}
//   tracker.stop();
//
// frame: the shape js/handpose.js takes. Nothing is stored and no picture leaves the glasses.
// The library as shipped reports usage figures to Google (odml.pa.googleapis.com); blockReporting() stops that.

export const HOME = new URL('../vendor/mediapipe/', import.meta.url).href;
export const FILES = ['vision_bundle.mjs', 'wasm/vision_wasm_internal.js', 'wasm/vision_wasm_internal.wasm', 'hand_landmarker.task'];

// Meta's camera page: ask from a clear action, `ideal` sizes only, no sound, never ask again by itself.
export const CAMERA = { video: { width: { ideal: 480 }, height: { ideal: 640 }, frameRate: { ideal: 30 } }, audio: false };

export const REASONS = {
  'files-missing': 'The hand tracking files are not there.',
  'no-camera-api': 'This browser cannot use a camera.',
  denied: 'Camera access was not granted.',
  unavailable: 'No camera is available to this page. On the glasses it needs verified Developer Mode.',
  busy: 'The camera is in use elsewhere.',
  unsupported: 'The camera cannot give a picture like that.',
  'load-failed': 'Hand tracking could not start.',
  'too-slow': 'Hand tracking is too slow on this device.',
  ended: 'The camera stopped.',
  failed: 'The camera could not start.'
};

// ---------------------------------------------------------------- keeping it on the device

const PHONING_HOME = url => {
  try {
    const u = new URL(url, globalThis.location?.href || 'http://localhost/');
    return u.hostname === 'odml.pa.googleapis.com' || (u.hostname.endsWith('.gstatic.com') && u.pathname.startsWith('/mediapipe'));
  } catch (e) { return false; }
};
export const blocked = { count: 0 };

/** Answers the library's usage reports here, so they are never sent. Safe to call twice. */
export function blockReporting(scope = globalThis) {
  if (scope.__handtrackGuard) return;
  scope.__handtrackGuard = true;
  const realFetch = scope.fetch;
  if (realFetch) {
    scope.fetch = function (input, init) {
      if (PHONING_HOME(input?.url ?? input)) { blocked.count++; return Promise.resolve(new scope.Response(null, { status: 200 })); }
      return realFetch.call(this ?? scope, input, init);
    };
  }
  const xhr = scope.XMLHttpRequest?.prototype;
  if (xhr) {
    const open = xhr.open, send = xhr.send;
    xhr.open = function (method, url, ...rest) {
      this.__blocked = PHONING_HOME(url);
      return open.call(this, method, this.__blocked ? 'data:,' : url, ...rest);
    };
    xhr.send = function (body) {
      if (this.__blocked) { blocked.count++; return send.call(this); }
      return send.call(this, body);
    };
  }
  const nav = scope.navigator;
  if (nav?.sendBeacon) {
    const beacon = nav.sendBeacon.bind(nav);
    try { nav.sendBeacon = (url, data) => PHONING_HOME(url) ? (blocked.count++, true) : beacon(url, data); } catch (e) { /* read only */ }
  }
}

// ---------------------------------------------------------------- what the library says, in our words

/**
 * A HandLandmarker result -> frame.
 * mirrored: the picture is flipped like a selfie (the glasses' camera is not). wearer: the camera is on your head,
 * so these are your own hands: which is which goes by where it is, then by what the model says. The model alone is
 * not to be trusted here: it mostly sees the backs of your hands, and on those its left and right came out swapped
 * between the two views in our tests (see handtrack-lab.html, "Test the model").
 */
export function toFrame(result, t, { mirrored = false, aspect = 0.75, wearer = !mirrored } = {}) {
  const sides = result.handedness || result.handednesses || [];
  const hands = (result.landmarks || []).map((landmarks, i) => {
    const said = sides[i]?.[0]?.categoryName || 'Right', score = sides[i]?.[0]?.score ?? 1;
    let right;
    if (wearer) {
      // on the back of a hand (what you mostly see of your own) the model's word is right as it stands
      const where = Math.max(-1, Math.min(1, (landmarks[0].x - 0.5) * 6));
      right = where + (said === 'Right' ? 0.35 : -0.35) * score >= 0;
    } else right = mirrored ? said === 'Right' : said === 'Left';      // its own rule: it expects a mirror image
    return { side: right ? 'right' : 'left', score, landmarks, world: result.worldLandmarks?.[i] || null };
  });
  if (wearer && hands.length === 2) {
    const [a, b] = hands, gap = a.landmarks[0].x - b.landmarks[0].x;
    if (Math.abs(gap) > 0.12) {
      a.side = gap < 0 ? 'left' : 'right';
      b.side = gap < 0 ? 'right' : 'left';
    }
  }
  return { t, aspect, hands };
}

// ---------------------------------------------------------------- loading

export async function checkFiles(base = HOME, fetchFn = globalThis.fetch) {
  const missing = [];
  await Promise.all(FILES.map(async name => {
    try {
      const r = await fetchFn(base + name, { method: 'HEAD' });
      if (!r.ok) missing.push(name);
    } catch (e) { missing.push(name); }
  }));
  return { ok: !missing.length, missing };
}

/** The landmarker itself. delegate 'GPU' falls back to 'CPU'. importVision: for tests. */
export async function load({ base = HOME, delegate = 'GPU', numHands = 2, runningMode = 'VIDEO',
  importVision = url => import(url) } = {}) {
  blockReporting();
  const { FilesetResolver, HandLandmarker } = await importVision(base + 'vision_bundle.mjs');
  const files = await FilesetResolver.forVisionTasks(base + 'wasm');
  const make = d => HandLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: base + 'hand_landmarker.task', delegate: d },
    runningMode, numHands,
    minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5
  });
  try {
    return Object.assign(await make(delegate), { delegateUsed: delegate });
  } catch (error) {
    if (delegate !== 'GPU') throw error;
    console.warn('Hand tracking: the graphics chip would not take the model, using the processor.', error);
    return Object.assign(await make('CPU'), { delegateUsed: 'CPU' });
  }
}

// ---------------------------------------------------------------- not spoiling the game

// each rung asks less of the chip than the one above. (A smaller picture would not: the model cuts its own small
// squares out of it, and 320 lines cost the same as 640 when timed, so the camera's picture goes in as it is.)
export const LADDER = [
  { hz: 24, hands: 2 },
  { hz: 15, hands: 2 },
  { hz: 10, hands: 2 },
  { hz: 10, hands: 1 },
  { hz: 6, hands: 1 }
];
export const PACE = { most: 0.4, little: 0.18, down: 1500, up: 8000, hopeless: 90 };

/** Give it each inference's time; it says which rung to be on. level -1: give up. */
export function createPacer(ladder = LADDER, limits = PACE, start = 1) {
  let level = start, ms = null, over = 0, under = 0, last = null, barred = -1;
  return {
    get level() { return level; },
    get ms() { return ms; },
    get rung() { return ladder[Math.max(0, level)]; },
    report(took, t) {
      const step = last === null ? 0 : Math.min(500, t - last);
      last = t;
      ms = ms === null ? took : ms + (took - ms) * 0.15;
      const busy = ms * ladder[level].hz / 1000;       // share of all time spent looking
      over = busy > limits.most ? over + step : 0;
      under = busy < limits.little ? under + step : 0;
      if (over >= limits.down) {
        over = 0;
        if (level < ladder.length - 1) { barred = level; level++; }
        else if (ms > limits.hopeless) return -1;
      } else if (under >= limits.up && level > 0) {
        under = 0;
        if (level - 1 !== barred) level--;              // a rung that was too much is not tried again
      }
      return level;
    }
  };
}

// ---------------------------------------------------------------- the tracker

export function createHandTracker({ base = HOME, mirrored = false, delegate = 'GPU', ladder = LADDER,
  onPose = () => {}, onState = () => {}, deps = {} } = {}) {
  const env = {
    fetch: (...a) => globalThis.fetch(...a),
    getUserMedia: globalThis.navigator?.mediaDevices?.getUserMedia?.bind(globalThis.navigator.mediaDevices),
    importVision: undefined,
    now: () => performance.now(),
    later: (fn, ms) => setTimeout(fn, ms),
    cancel: id => clearTimeout(id),
    document: globalThis.document,
    window: globalThis.window,
    ...deps
  };
  let state = 'off', stream = null, video = null, landmarker = null, timer = null, run = 0, hands = 2;
  const stats = { ms: 0, hz: 0, rung: 0, frames: 0, delegate: '', loadMs: 0 };
  let pacer = createPacer(ladder);

  const say = (next, why) => { state = next; onState(next, why); };

  function release() {
    if (timer !== null) env.cancel(timer);
    timer = null;
    stream?.getTracks().forEach(t => t.stop());
    stream = null;
    if (video) video.srcObject = null;
    try { landmarker?.close(); } catch (e) { /* closing twice */ }
    landmarker = null;
    env.document?.removeEventListener?.('visibilitychange', hidden);
    env.window?.removeEventListener?.('pagehide', leaving);
  }
  function stop(reason) {
    run++;
    release();
    say('off', reason);
  }
  const hidden = () => { if (env.document.hidden) stop(); };
  const leaving = () => stop();

  /** One picture through the model. */
  function detect(source, t = env.now()) {
    const w = source.videoWidth || source.width, h = source.videoHeight || source.height;
    const before = env.now();
    const result = landmarker.detectForVideo(source, t);
    const took = env.now() - before;
    stats.ms += (took - stats.ms) * (stats.frames ? 0.15 : 1);
    stats.frames++;
    return toFrame(result, t, { mirrored, aspect: w / h || 0.75 });
  }

  function loop(source, mine) {
    let seen = -1, stamp = 0;
    const tick = () => {
      if (mine !== run) return;
      const start = env.now();
      try {
        const fresh = source.currentTime === undefined || source.currentTime !== seen;
        if (fresh && (source.readyState === undefined || source.readyState >= 2)) {
          seen = source.currentTime;
          stamp = Math.max(stamp + 1, start);
          const frame = detect(source, stamp);
          const level = pacer.report(env.now() - start, start);
          if (level < 0) return stop('too-slow');
          const rung = pacer.rung;
          stats.rung = level;
          stats.hz = rung.hz;
          if (rung.hands !== hands) { hands = rung.hands; landmarker.setOptions?.({ numHands: hands }); }
          onPose(frame);
        }
      } catch (error) {
        console.warn('Hand tracking stopped:', error);
        return stop('load-failed');
      }
      timer = env.later(tick, Math.max(4, 1000 / pacer.rung.hz - (env.now() - start)));
    };
    tick();
  }

  async function prepare(mine) {
    const files = await checkFiles(base, env.fetch);
    if (mine !== run) return null;
    if (!files.ok) return { ok: false, reason: 'files-missing', missing: files.missing };
    return { ok: true };
  }
  async function open(mine) {
    const before = env.now();
    pacer = createPacer(ladder);
    hands = pacer.rung.hands;
    const made = await load({ base, delegate, numHands: hands, ...(env.importVision && { importVision: env.importVision }) });
    if (mine !== run) { made.close(); return false; }
    landmarker = made;
    // the first picture makes the chip build its programs, which can take seconds: better now than mid-hand
    const blank = env.document?.createElement?.('canvas');
    if (blank) {
      blank.width = blank.height = 64;
      try { landmarker.detectForVideo(blank, 1); } catch (e) { /* the first real picture will do it */ }
    }
    stats.delegate = made.delegateUsed;
    stats.loadMs = env.now() - before;
    stats.frames = 0;
    return true;
  }

  const fail = (reason, more) => { release(); say('off', reason); return { ok: false, reason, message: REASONS[reason], ...more }; };

  return {
    get state() { return state; },
    stats,
    /** Turns the camera on. Call it only when the wearer has asked for it. */
    async start() {
      if (state !== 'off') return { ok: state === 'on', reason: 'busy' };
      const mine = ++run;
      say('starting');
      if (!env.getUserMedia) return fail('no-camera-api');
      const ready = await prepare(mine);
      if (!ready) return { ok: false, reason: 'ended' };
      if (!ready.ok) return fail(ready.reason, { missing: ready.missing });   // never ask for a camera we cannot use
      try {
        const got = await env.getUserMedia(CAMERA);
        if (mine !== run || env.document?.hidden) { got.getTracks().forEach(t => t.stop()); return fail('ended'); }
        stream = got;
      } catch (error) {
        const reason = { NotAllowedError: 'denied', NotFoundError: 'unavailable', NotReadableError: 'busy', OverconstrainedError: 'unsupported' }[error.name];
        return fail(reason || 'failed');
      }
      stream.getTracks().forEach(t => t.addEventListener?.('ended', () => { if (mine === run) stop('ended'); }));
      env.document?.addEventListener?.('visibilitychange', hidden);
      env.window?.addEventListener?.('pagehide', leaving);
      try {
        video = deps.video || env.document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        await video.play?.();
        if (!await open(mine)) return { ok: false, reason: 'ended' };
      } catch (error) {
        console.warn('Hand tracking could not start:', error);
        return mine === run ? fail('load-failed') : { ok: false, reason: 'ended' };
      }
      say('on');
      loop(video, mine);
      return { ok: true };
    },
    /** The same on a picture or canvas of our own, with no camera: for the lab. */
    async watch(source) {
      if (state !== 'off') return { ok: false, reason: 'busy' };
      const mine = ++run;
      say('starting');
      const ready = await prepare(mine);
      if (!ready) return { ok: false, reason: 'ended' };
      if (!ready.ok) return fail(ready.reason, { missing: ready.missing });
      try {
        if (!await open(mine)) return { ok: false, reason: 'ended' };
      } catch (error) {
        console.warn('Hand tracking could not start:', error);
        return mine === run ? fail('load-failed') : { ok: false, reason: 'ended' };
      }
      say('on');
      if (source) loop(source, mine);
      return { ok: true };
    },
    detect,
    stop: () => stop()
  };
}
