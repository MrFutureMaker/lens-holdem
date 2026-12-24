// Live motion, like VR poker: the people at your table move as you do. Only pose numbers travel, never a card and
// never a picture. Poses go straight between browsers (WebRTC data channels, one for each pair); Supabase Realtime
// only introduces them, and carries a slow copy for anyone a direct line cannot reach. See SPEC.md, "Live motion".
//
//   const live = createLive({ channel: view.live, seat: view.you, onGesture: (seat, name) => ... });
//   live.setSeats([{ seat: 2 }, { seat: 4, id }]);   // the other PEOPLE at the table (never computer players)
//   live.send(pose); live.gesture('knock');          // as often as you like: only changes are sent, rate limited
//   live.poseFor(seat);                              // the smoothed pose, or null: the puppet is its own again
//   live.close();
//
// pose: {head: {yaw, pitch}, paws: [left, right], cards: {lift, bend}, chips: {held, push}, fingers: [left, right]}
// All in the sitter's seat frame (the same as the puppet's own): x to your own left, y up from the felt, z towards
// the middle of the table; metres and radians. paw = {x, y, z, rx, ry, rz, grip}. fingers = 63 numbers (21 points
// measured from the wrist). head.yaw > 0 looks left, head.pitch > 0 looks up (as in js/look.js).

export const REALTIME = {
  url: 'wss://fyhvfejlnznczwstxpgq.supabase.co/realtime/v1/websocket',
  key: 'sb_publishable_jUQnSnKcGY5_z6jl1En6Ag_gCsKCMta'          // a publishable key: made to sit in a web page
};
// STUN only tells a browser its own outside address. There is no relay (TURN): that costs money.
export const ICE = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
export const GESTURES = ['none', 'knock', 'flick', 'push', 'allin', 'wave', 'riffle', 'nod', 'shake', 'clap', 'tap'];

export const TIMING = {
  tick: 50, gap: 100,            // direct: at most 10 poses a second...
  keep: 2000,                    // ...and one "still here" when nothing moves
  relayMin: 1500, relayEach: 500, // through the server: at most one per max(relayMin, people * relayEach) ms
  relayAfter: 6000,              // how long a direct line gets before the server copy starts
  relayGone: 60000,              // a line that dropped is only fed for this long, unless they are still heard
  iceWait: 1500, answerDelay: 300, retryAfter: 20000, helloAgain: 8000,
  quiet: 6000, quietRelay: 30000 // silence after which a puppet goes back to its own life
};
// what counts as a change worth sending: direct, and (much coarser) through the server
const FINE = { head: 0.035, pos: 0.012, rot: 0.08, grip: 0.08, card: 0.05, finger: 0.006 };
const COARSE = { head: 0.25, pos: 0.06, rot: 0.4, grip: 0.3, card: 0.25, finger: Infinity };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = v => Number.isFinite(v) ? v : 0;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const lerp = (a, b, k) => a + (b - a) * k;

// ---------------------------------------------------------------- the message: 4 to 152 bytes, numbers only

const MAGIC = 0xb1, MAX_BYTES = 160;
const STEP = { head: 0.0125, pos: 0.01, rot: 0.025, finger: 0.002 };
const SIZES = [2, 7, 7, 2, 2, 63, 63, 2];   // head, paw, paw, cards, chips, fingers, fingers, gesture: one flag bit each

export function encodePose(pose, seq = 0) {
  const out = [MAGIC, 0, (seq >> 8) & 255, seq & 255];
  const s = (v, step) => out.push(clamp(Math.round(num(v) / step), -127, 127) & 255);
  const u = v => out.push(clamp(Math.round(num(v) * 255), 0, 255));
  const { head, paws, cards, chips, fingers, gesture } = pose || {};
  if (head) { out[1] |= 1; s(head.yaw, STEP.head); s(head.pitch, STEP.head); }
  for (const k of [0, 1]) {
    const p = paws?.[k];
    if (!p) continue;
    out[1] |= 2 << k;
    s(p.x, STEP.pos); s(p.y, STEP.pos); s(p.z, STEP.pos);
    s(p.rx, STEP.rot); s(wrap(num(p.ry)), STEP.rot); s(p.rz, STEP.rot);
    u(p.grip);
  }
  if (cards) { out[1] |= 8; u(cards.lift); u(cards.bend); }      // how high and how bent, never which cards
  if (chips) { out[1] |= 16; out.push(clamp(Math.round(num(chips.held)), 0, 63)); u(chips.push); }
  for (const k of [0, 1]) {
    const f = fingers?.[k];
    if (!f || f.length !== 63) continue;
    out[1] |= 32 << k;
    for (let i = 0; i < 63; i++) s(f[i], STEP.finger);
  }
  const g = gesture ? GESTURES.indexOf(gesture.name) : -1;
  if (g > 0) { out[1] |= 128; out.push(g, gesture.n & 255); }
  return Uint8Array.from(out);
}

/** -> {seq, ...pose}, or null for anything that is not exactly one of our messages. */
export function decodePose(data) {
  const b = data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
  if (!b || b.length < 4 || b.length > MAX_BYTES || b[0] !== MAGIC) return null;
  const flags = b[1];
  if (b.length !== SIZES.reduce((n, size, i) => n + (flags & (1 << i) ? size : 0), 4)) return null;
  let at = 4;
  const s = (step, lo = -Infinity, hi = Infinity) => { const v = b[at++]; return clamp((v > 127 ? v - 256 : v) * step, lo, hi); };
  const u = () => b[at++] / 255;
  const pose = { seq: b[2] << 8 | b[3], head: null, paws: [null, null], cards: null, chips: null, fingers: [null, null], gesture: null };
  if (flags & 1) pose.head = { yaw: s(STEP.head, -1.4, 1.4), pitch: s(STEP.head, -0.8, 0.8) };
  for (const k of [0, 1]) {
    if (!(flags & (2 << k))) continue;
    pose.paws[k] = {
      x: s(STEP.pos, -0.6, 0.6), y: s(STEP.pos, 0, 0.6), z: s(STEP.pos, -0.2, 0.8),
      rx: s(STEP.rot), ry: s(STEP.rot), rz: s(STEP.rot), grip: u()
    };
  }
  if (flags & 8) pose.cards = { lift: u(), bend: u() };
  if (flags & 16) pose.chips = { held: Math.min(63, b[at++]), push: u() };
  for (const k of [0, 1]) {
    if (!(flags & (32 << k))) continue;
    pose.fingers[k] = Float32Array.from({ length: 63 }, () => s(STEP.finger));
  }
  if (flags & 128) {
    const name = GESTURES[b[at++]];
    if (!name || name === 'none') return null;
    pose.gesture = { name, n: b[at++] };
  }
  return pose;
}

// ---------------------------------------------------------------- what changed, and smoothing

export function changed(a, b, by = FINE) {
  if (!a || !b) return a !== b;
  const far = (x, y, t) => Math.abs(num(x) - num(y)) > t;
  if (!a.head !== !b.head || a.head && (far(a.head.yaw, b.head.yaw, by.head) || far(a.head.pitch, b.head.pitch, by.head))) return true;
  for (const k of [0, 1]) {
    const p = a.paws?.[k], q = b.paws?.[k];
    if (!p !== !q) return true;
    if (p && (far(p.x, q.x, by.pos) || far(p.y, q.y, by.pos) || far(p.z, q.z, by.pos) || far(p.grip, q.grip, by.grip) ||
      ['rx', 'ry', 'rz'].some(r => Math.abs(wrap(num(p[r]) - num(q[r]))) > by.rot))) return true;
    const f = a.fingers?.[k], g = b.fingers?.[k];
    if (by.finger < Infinity && (!f !== !g || f && f.some((v, i) => far(v, g[i], by.finger)))) return true;
  }
  if (far(a.cards?.lift, b.cards?.lift, by.card) || far(a.cards?.bend, b.cards?.bend, by.card)) return true;
  return far(a.chips?.held, b.chips?.held, 0) || far(a.chips?.push, b.chips?.push, by.card);
}

function mix(a, b, k) {
  const each = (x, y, turns) => {
    if (!x || !y) return y;
    const out = {};
    for (const key in y) out[key] = turns.includes(key) ? x[key] + wrap(y[key] - x[key]) * k : lerp(num(x[key]), y[key], k);
    return out;
  };
  const rest = { lift: 0, bend: 0 };
  return {
    head: each(a.head, b.head, ['yaw']),
    paws: [0, 1].map(i => each(a.paws[i], b.paws[i], ['rx', 'ry', 'rz'])),
    cards: a.cards || b.cards ? each(a.cards || rest, b.cards || rest, []) : null,
    chips: b.chips && { held: b.chips.held, push: lerp(a.chips?.push ?? 0, b.chips.push, k) },
    fingers: [0, 1].map(i => a.fingers[i] && b.fingers[i] ? b.fingers[i].map((v, j) => lerp(a.fingers[i][j], v, k)) : b.fingers[i])
  };
}

/** Glides from where the puppet is to the newest pose, over about the time between the last two messages. */
export function createSmoother() {
  let from = null, to = null, start = 0, time = 100, last = -Infinity;
  const sample = t => to && mix(from, to, clamp((t - start) / time, 0, 1));
  return {
    push(pose, t) {
      from = sample(t) || pose;
      to = pose;
      time = clamp(t - last, 40, 350);
      start = last = t;
    },
    sample
  };
}

// ---------------------------------------------------------------- Supabase Realtime, spoken directly (no library)

/** One broadcast channel. Counts what it sends and gets: that is what Supabase bills. */
export function realtimeBus({ channel, url = REALTIME.url, key = REALTIME.key, Socket = globalThis.WebSocket,
  beat = 25000, backoff = 1000 }) {
  const topic = 'realtime:live-' + channel;
  let ws = null, ref = 0, joinRef = '', joined = false, wanted = false, tries = 0, pulse = 0, again = 0, waiting = '';
  const bus = { onopen() {}, onmessage() {}, stats: { sent: 0, got: 0, joins: 0 } };
  const raw = (to, event, payload, join) => {
    const id = String(++ref);
    ws.send(JSON.stringify({ topic: to, event, payload, ref: id, ...(join && { join_ref: join }) }));
    return id;
  };
  function lost(socket) {
    if (socket !== ws) return;
    ws = null;
    joined = false;
    clearInterval(pulse);
    try { socket.close(); } catch (e) { /* already closing */ }
    if (wanted) again = setTimeout(connect, Math.min(30000, backoff * 2 ** tries++));
  }
  function connect() {
    clearTimeout(again);
    if (!wanted || ws || !Socket) return;
    let socket;
    try {
      socket = new Socket(`${url}?apikey=${encodeURIComponent(key)}&vsn=1.0.0`);
    } catch (e) { return; }
    ws = socket;
    waiting = '';
    socket.onopen = () => {
      if (socket !== ws) return;
      joinRef = String(ref + 1);
      raw(topic, 'phx_join', { config: { broadcast: { ack: false, self: false }, presence: { enabled: false }, private: false } }, joinRef);
      pulse = setInterval(() => {
        if (waiting) return lost(socket);                       // the last heartbeat was never answered
        waiting = raw('phoenix', 'heartbeat', {});
      }, beat);
    };
    socket.onmessage = e => {
      if (socket !== ws || typeof e.data !== 'string' || e.data.length > 100000) return;
      let m;
      try { m = JSON.parse(e.data); } catch (error) { return; }
      if (!m) return;
      if (m.topic === 'phoenix') { if (m.ref === waiting) waiting = ''; return; }
      if (m.topic !== topic) return;
      if (m.event === 'phx_reply' && m.ref === joinRef) {
        if (m.payload?.status !== 'ok') return lost(socket);
        joined = true;
        tries = 0;
        bus.stats.joins++;
        bus.onopen();
      } else if (m.event === 'broadcast') {
        bus.stats.got++;
        bus.onmessage(m.payload?.event, m.payload?.payload);
      } else if (m.event === 'phx_error' || m.event === 'phx_close') lost(socket);
    };
    socket.onclose = socket.onerror = () => lost(socket);
  }
  return Object.assign(bus, {
    open() { if (!wanted) { wanted = true; connect(); } },
    send(event, payload) {
      if (!joined || ws?.readyState !== 1) return false;
      raw(topic, 'broadcast', { type: 'broadcast', event, payload }, joinRef);
      bus.stats.sent++;
      return true;
    },
    close() {
      wanted = false;
      clearTimeout(again);
      if (ws && joined && ws.readyState === 1) raw(topic, 'phx_leave', {}, joinRef);
      if (ws) lost(ws);
    }
  });
}

// ---------------------------------------------------------------- who is who

// Every page makes its own signing key, and its id is the fingerprint of that key. So a message cannot borrow
// somebody else's id, and a seat once taken cannot be driven by anyone else. When the server's view carries the
// id of each seat (setSeats([{seat, id}])), nobody can even claim a seat first.
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const utf8 = text => new TextEncoder().encode(text);
const CURVE = { name: 'ECDSA', namedCurve: 'P-256' }, SIGN = { name: 'ECDSA', hash: 'SHA-256' };
const idOf = async (subtle, pub) => b64(await subtle.digest('SHA-256', pub)).replace(/\W/g, '').slice(0, 16);

const bucket = (burst, perSecond) => {
  let left = burst, at = 0;
  return t => {
    left = Math.min(burst, left + Math.max(0, t - at) * perSecond / 1000);
    at = t;
    if (left < 1) return false;
    left--;
    return true;
  };
};

// ---------------------------------------------------------------- the table

/**
 * direct: false never opens a peer connection (nobody learns your network address; the slow server copy is used).
 * manual: no timer, call tick() yourself (tests).
 */
export function createLive({ channel, seat, onGesture = () => {}, direct = true, bus, Peer = globalThis.RTCPeerConnection,
  iceServers = ICE, subtle = globalThis.crypto?.subtle, now = () => performance.now(), manual = false, timing = {} }) {
  const T = { ...TIMING, ...timing };
  const usable = !!subtle && typeof channel === 'string' && /^[\w-]{4,64}$/.test(channel) && (!!bus || !!globalThis.WebSocket);
  if (usable) bus ||= realtimeBus({ channel });
  const rtc = direct && !!Peer;
  const peers = new Map();                // id -> peer
  let seats = new Map();                  // seat -> the server's id for it, or ''
  let me = null, closed = false, open = false, timer = 0;
  let pose = null, seq = 0, gesture = null, gestureAt = -Infinity, gestures = 0, relayGesture = false;
  let sentDirect = null, sentDirectAt = -Infinity, sentRelay = null, relayAt = -Infinity, relayLeft = 2, relayFill = 0;
  let helloAt = -Infinity, hellos = 0, inbox = Promise.resolve(), answers = [], answerTimer = 0;
  const early = [];                       // messages from a seat our view does not show yet
  const keys = new Map();                 // public key text -> {key, id}
  const inbound = bucket(200, 80);
  const stats = { dropped: 0, direct: 0, directBytes: 0, relayed: 0 };

  // ---------------------------------------------------------- signed messages through the server

  async function start() {
    const pair = await subtle.generateKey(CURVE, false, ['sign', 'verify']);
    const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
    me = { pair, pub: b64(pub), id: await idOf(subtle, pub) };
    me.bye = await pack({ t: 'bye' });    // signed now, so that leaving a page can say it at once
    connect();
  }
  async function pack(body) {
    const m = JSON.stringify({ ...body, seat });
    return { m, p: me.pub, s: b64(await subtle.sign(SIGN, me.pair.privateKey, utf8(channel + '\n' + m))) };
  }
  const say = body => pack(body).then(wire => { if (!closed) bus.send('m', wire); }).catch(() => {});

  async function read(wire) {
    const { m, p, s } = wire;
    let known = keys.get(p);
    if (!known) {
      const raw = unb64(p);
      known = { key: await subtle.importKey('raw', raw, CURVE, false, ['verify']), id: await idOf(subtle, raw) };
      if (keys.size > 64) keys.clear();
      keys.set(p, known);
    }
    const good = await subtle.verify(SIGN, known.key, unb64(s), utf8(channel + '\n' + m));
    if (!good || known.id === me.id) { stats.dropped++; return; }
    handle(JSON.parse(m), known.id);
  }

  function receive(event, wire) {
    if (closed || !me) return;
    const sized = event === 'm' && typeof wire?.m === 'string' && wire.m.length <= 40000 &&
      typeof wire.p === 'string' && wire.p.length === 88 && typeof wire.s === 'string' && wire.s.length === 88;
    if (!sized || !inbound(now())) { stats.dropped++; return; }
    let peek;
    try { peek = JSON.parse(wire.m); } catch (e) { stats.dropped++; return; }
    if (peek?.to && peek.to !== me.id) return;                      // not for us: do not spend time on it
    if (peek?.t === 'answers' && !(Array.isArray(peek.list) && peek.list.some(a => a?.to === me.id))) return;
    inbox = inbox.then(() => read(wire)).catch(() => { stats.dropped++; });
  }

  /** The peer behind `id` if it may drive `theirSeat`, else null. */
  function admit(id, theirSeat) {
    if (!Number.isInteger(theirSeat) || theirSeat === seat || !seats.has(theirSeat)) return null;
    const vouched = seats.get(theirSeat);
    if (vouched && vouched !== id) return null;
    let peer = peers.get(id);
    if (peer) return peer.seat === theirSeat ? peer : null;       // one page, one seat
    const holder = bySeat(theirSeat);
    if (holder) {
      const stale = !holder.open && now() - holder.alive > T.quietRelay * 2;
      if (!vouched && !stale) return null;                        // first come stays, until it has gone quiet
      drop(holder);
    }
    peer = {
      id, seat: theirSeat, rtc: false, pc: null, dc: null, open: false, offering: false, tries: 0,
      first: now(), alive: now(), tried: now(), lost: 0, heard: null, relayHeard: -Infinity, seq: null, gesture: null,
      smooth: createSmoother(), limit: bucket(40, 30)
    };
    peers.set(id, peer);
    sentRelay = null;                                             // a newcomer gets the whole pose
    return peer;
  }
  const bySeat = n => { for (const peer of peers.values()) if (peer.seat === n) return peer; return null; };

  function handle(m, id, at = now()) {
    if (!seats.has(m.seat)) {                                     // our view may be a moment behind
      if (m.seat !== seat && ['hello', 'here', 'offer'].includes(m.t) && early.length < 16) early.push({ m, id, at });
      return;
    }
    const peer = admit(id, m.seat);
    if (!peer) { stats.dropped++; return; }
    peer.alive = now();
    if (m.t === 'hello' || m.t === 'here') {
      peer.rtc = !!m.rtc;
      if (rtc && peer.rtc) {
        if (!peer.pc || (!peer.open && now() - peer.tried > T.retryAfter)) offer(peer);
      } else if (m.t === 'hello') say({ t: 'here', to: id, rtc });
    } else if (m.t === 'offer' && rtc && typeof m.sdp === 'string' && m.sdp.length <= 8000) {
      peer.rtc = true;
      if (peer.offering && me.id < id) return;                    // we both offered: the smaller id keeps its own
      answer(peer, m.sdp);
    } else if (m.t === 'answers' && peer.offering) {
      const mine = m.list.find(a => a?.to === me.id);
      if (typeof mine?.sdp !== 'string' || mine.sdp.length > 8000) return;
      peer.offering = false;
      peer.pc.setRemoteDescription({ type: 'answer', sdp: mine.sdp }).catch(() => {});
    } else if (m.t === 'p' && typeof m.d === 'string' && m.d.length <= 216) {
      peer.relayHeard = now();
      feed(peer, unb64(m.d));
    } else if (m.t === 'bye') drop(peer);
  }

  // ---------------------------------------------------------- direct lines

  function connection(peer) {
    hangUp(peer);
    const pc = new Peer({ iceServers });
    peer.pc = pc;
    peer.tried = now();
    pc.onconnectionstatechange = () => {
      if (peer.pc === pc && ['failed', 'closed', 'disconnected'].includes(pc.connectionState)) down(peer);
    };
    return pc;
  }
  function use(peer, pc, dc) {
    peer.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => { if (peer.dc === dc) { peer.open = true; peer.lost = 0; sentDirect = null; } };
    dc.onclose = () => { if (peer.dc === dc) down(peer); };
    dc.onmessage = e => {
      if (peer.dc !== dc) return;
      if (!peer.limit(now())) { stats.dropped++; return; }
      peer.alive = now();
      feed(peer, e.data);
    };
  }
  function down(peer) {
    if (peer.open) { peer.open = false; peer.lost = now(); }
  }
  function hangUp(peer) {
    const { pc, dc } = peer;
    down(peer);
    peer.pc = peer.dc = null;
    peer.offering = false;
    try { dc?.close(); pc?.close(); } catch (e) { /* already gone */ }
  }
  // All of the addresses go in one message, rather than a message for each.
  const gathered = pc => new Promise(done => {
    if (pc.iceGatheringState === 'complete') return done();
    const limit = setTimeout(done, T.iceWait);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') { clearTimeout(limit); done(); }
    };
  });
  async function offer(peer) {
    try {
      const pc = connection(peer);
      peer.offering = true;
      use(peer, pc, pc.createDataChannel('pose', { ordered: false, maxRetransmits: 0 }));
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      if (peer.pc === pc && !closed) say({ t: 'offer', to: peer.id, sdp: pc.localDescription.sdp });
    } catch (e) { /* no direct line: the server copy takes over */ }
  }
  async function answer(peer, sdp) {
    try {
      const pc = connection(peer);
      pc.ondatachannel = e => { if (peer.pc === pc) use(peer, pc, e.channel); };
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      if (peer.pc !== pc || closed) return;
      answers.push({ to: peer.id, sdp: pc.localDescription.sdp });
      clearTimeout(answerTimer);                                  // answers to several offers go as one message
      answerTimer = setTimeout(() => { const list = answers; answers = []; if (!closed) say({ t: 'answers', list }); }, T.answerDelay);
    } catch (e) { /* as above */ }
  }
  function drop(peer) {
    hangUp(peer);
    peers.delete(peer.id);
  }

  // ---------------------------------------------------------- receiving and sending poses

  function feed(peer, data) {
    const next = decodePose(data);
    if (!next) { stats.dropped++; return; }
    const step = peer.seq === null ? 1 : (next.seq - peer.seq) & 0xffff;
    if (!step || step > 0x8000) return;                           // old or repeated
    peer.seq = next.seq;
    peer.heard = now();
    peer.smooth.push(next, peer.heard);
    if (next.gesture && next.gesture.n !== peer.gesture) {
      peer.gesture = next.gesture.n;
      onGesture(peer.seat, next.gesture.name);
    }
  }

  const packed = (body, t) => encodePose({ ...body, gesture: t - gestureAt < 600 ? gesture : null }, seq = (seq + 1) & 0xffff);

  function flush(t) {
    if (!pose && !gesture) return;
    const lines = [], cut = [];
    for (const peer of peers.values()) {
      if (peer.open) lines.push(peer);
      else if ((!rtc || !peer.rtc || t - peer.first > T.relayAfter) &&
        (!peer.lost || t - peer.lost < T.relayGone || peer.relayHeard > peer.lost)) cut.push(peer);
    }
    const urgent = t - gestureAt < 350;                           // a gesture is said a few times: the line may drop one
    if (lines.length && t - sentDirectAt >= T.gap &&
      (urgent || changed(pose, sentDirect, FINE) || t - sentDirectAt >= T.keep)) {
      const bytes = packed(pose, t);
      for (const peer of lines) {
        try { peer.dc.send(bytes); stats.direct++; stats.directBytes += bytes.length; } catch (e) { down(peer); }
      }
      sentDirect = pose;
      sentDirectAt = t;
    }
    if (!cut.length) return;
    const every = Math.max(T.relayMin, (seats.size + 1) * T.relayEach);
    relayLeft = Math.min(2, relayLeft + (t - relayFill) / every);
    relayFill = t;
    if (t - gestureAt > 3000) relayGesture = false;
    if (relayLeft < 1 || t - relayAt < 250 || !(relayGesture || changed(pose, sentRelay, COARSE))) return;
    const body = { ...pose, fingers: null, gesture: relayGesture ? gesture : null };
    say({ t: 'p', d: b64(encodePose(body, seq = (seq + 1) & 0xffff)) });
    stats.relayed++;
    relayLeft--;
    relayAt = t;
    relayGesture = false;
    sentRelay = pose;
  }

  // ---------------------------------------------------------- life

  function hello() {
    helloAt = now();
    hellos++;
    say({ t: 'hello', rtc });
  }
  function connect() {
    if (closed || !me || !seats.size || open) return;              // alone at the table: no connection at all
    open = true;
    bus.onmessage = receive;
    bus.onopen = () => { hellos = 0; hello(); };
    bus.open();
  }
  function disconnect() {
    if (!open) return;
    open = false;
    if (me) bus.send('m', me.bye);
    for (const peer of [...peers.values()]) drop(peer);
    bus.close();
  }

  function tick() {
    if (closed || !open) return;
    const t = now();
    for (const peer of peers.values()) {
      if (rtc && peer.rtc && !peer.open && peer.tries < 2 && me.id < peer.id && t - peer.tried > T.retryAfter) {
        peer.tries++;
        offer(peer);
      }
    }
    // somebody who should be here has not been heard: a message was lost, so say hello again (a few times only)
    if (hellos && hellos < 4 && t - helloAt > T.helloAgain * hellos && [...seats.keys()].some(n => !bySeat(n))) hello();
    flush(t);
  }

  const live = {
    /** Our own id, once ready: give it to the server so that it can vouch for this seat. */
    get id() { return me?.id || ''; },
    ready: null,
    setSeats(list) {
      const next = new Map();
      for (const s of list || []) if (Number.isInteger(s?.seat) && s.seat !== seat) next.set(s.seat, s.id || '');
      const added = [...next.keys()].some(n => !seats.has(n));
      seats = next;
      for (const peer of [...peers.values()]) {
        const vouched = seats.get(peer.seat);
        if (vouched === undefined || (vouched && vouched !== peer.id)) drop(peer);
      }
      if (closed || !usable) return;
      if (added) { hellos = Math.min(hellos, 1); helloAt = now(); }
      if (!seats.size) disconnect();
      else connect();
      for (const held of early.splice(0)) if (now() - held.at < 15000) handle(held.m, held.id, held.at);
    },
    send(next) {
      pose = next;
    },
    gesture(name) {
      if (GESTURES.indexOf(name) < 1) return;
      const t = now();
      gesture = { name, n: ++gestures & 255 };
      gestureAt = t;
      relayGesture = true;
      pose ||= {};
      if (open && t - sentDirectAt >= 50) { sentDirectAt = -Infinity; flush(t); }
    },
    /** The smoothed pose of the person in `theirSeat`, or null when there is nothing fresh. */
    poseFor(theirSeat, t = now()) {
      const peer = bySeat(theirSeat);
      if (!peer || peer.heard === null || t - peer.heard > (peer.open ? T.quiet : T.quietRelay)) return null;
      return peer.smooth.sample(t);
    },
    stats() {
      return {
        ...stats, rtc, id: me?.id || '',
        sent: bus?.stats?.sent || 0, got: bus?.stats?.got || 0,
        peers: [...peers.values()].map(p => ({ seat: p.seat, direct: p.open, rtc: p.rtc, heard: p.heard !== null }))
      };
    },
    tick,
    close() {
      if (closed) return;
      disconnect();
      closed = true;
      clearInterval(timer);
      clearTimeout(answerTimer);
    }
  };
  live.ready = usable ? start().catch(e => console.warn('Live motion is off:', e.message)) : Promise.resolve();
  if (usable && !manual) timer = setInterval(tick, T.tick);
  return live;
}

// ---------------------------------------------------------------- helpers for the game

/** A paw from the world (your chair is at `at`, facing `face`, on a table `top` high) into the seat frame. */
export function toSeat(wrist, rot, grip, at = [0, 0.70], face = Math.PI, top = 0.75) {
  const dx = wrist.x - at[0], dz = wrist.z - at[1], c = Math.cos(face), s = Math.sin(face);
  return { x: dx * c - dz * s, y: wrist.y - top, z: dx * s + dz * c, rx: rot.x, ry: wrap(rot.y - face), rz: rot.z, grip };
}

/** 21 world points (63 numbers, as js/pawrig.js placeHands gives them) into 63 numbers from the wrist. */
export function fingersToSeat(joints, face = Math.PI) {
  const out = new Float32Array(63), c = Math.cos(face), s = Math.sin(face);
  for (let i = 0; i < 63; i += 3) {
    const dx = joints[i] - joints[0], dz = joints[i + 2] - joints[2];
    out[i] = dx * c - dz * s;
    out[i + 1] = joints[i + 1] - joints[1];
    out[i + 2] = dx * s + dz * c;
  }
  return out;
}

const ACT = { knock: 'check', tap: 'check', flick: 'fold', push: 'bet', allin: 'bet', wave: 'emote', clap: 'emote' };

/**
 * Works a puppet from js/avatar.js with poses. apply(pose) every frame; apply(null) gives it back its own habits.
 * It reaches into puppet.anim, so avatar.js needs no change. A puppet paw has no fingers: only place and turn show.
 */
export function createPuppetDriver(puppet) {
  const anim = puppet?.anim;
  if (!anim) return { apply() {}, gesture() {} };
  const own = { ...anim.base }, update = anim.update.bind(anim);
  let driven = false, seeing = false;
  anim.update = (dt, lookYaw) => update(dt, seeing ? 0 : lookYaw);       // their head goes where they look
  return {
    apply(pose) {
      const b = anim.base;
      seeing = !!pose?.head;
      if (!pose) {
        if (driven) { Object.assign(b, own); driven = false; anim.nextHabit = anim.time + 3; }
        return;
      }
      driven = true;
      // paws that are moving are theirs; paws at rest leave the puppet its little habits
      if (pose.paws?.[0] || pose.paws?.[1]) { anim.habit = null; anim.nextHabit = Infinity; }
      else if (anim.nextHabit === Infinity) anim.nextHabit = anim.time + 3;
      b.hry = pose.head ? clamp(pose.head.yaw, -1.2, 1.2) : own.hry;
      b.hrx = pose.head ? clamp(-pose.head.pitch, -0.5, 0.6) + 0.05 : own.hrx;
      // your left paw is the one on the puppet's +x side, which avatar.js calls R
      for (const [i, side] of [[0, 'R'], [1, 'L']]) {
        const p = pose.paws?.[i];
        const to = p && {
          x: clamp(p.x, -0.32, 0.32), y: clamp(p.y, 0.055, 0.45), z: clamp(p.z, -0.05, 0.26),
          rx: clamp(p.rx, -1.7, 1.7), ry: clamp(p.ry, -1.7, 1.7), rz: clamp(p.rz, -1.7, 1.7)
        };
        for (const k of ['x', 'y', 'z', 'rx', 'ry', 'rz']) b[side + k] = to ? to[k] : own[side + k];
      }
    },
    gesture(name) { if (ACT[name]) puppet.play(ACT[name]); }
  };
}
