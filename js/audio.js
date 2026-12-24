// Sound for the table: card-room effects, one voice for each puppet head, the dealer's calls and a quiet
// room loop. Nothing plays before unlock() (call it from a key press). Files are loaded when first needed
// (the small effects right after unlock). A missing or broken file is skipped without a word.
import { HEADS } from '../shared/catalog.js';

const ROOT = new URL('../assets/audio/', import.meta.url);
const EFFECTS = ['deal', 'flip', 'chip', 'chips', 'allin', 'win', 'lose', 'turn', 'click', 'join'];
const LINES = ['call', 'check', 'raise', 'fold', 'allin', 'win', 'emote0', 'emote1', 'emote2', 'emote3'];
const WAITING = 2;      // voice lines that may wait their turn; the oldest is dropped
const STALE_MS = 4500;  // a line that waited longer no longer fits the table
const LATE_MS = 1200;   // an effect that took longer to load is skipped
const FADE = 1.5;       // seconds the room loop overlaps itself
const CALLS = ['shuffle', 'blinds', 'flop', 'turn', 'river', 'check', 'call', 'bet', 'raise', 'raiseto', 'allin',
  'fold', 'allincall', 'showdown', 'wins', 'split', 'youraction', 'time', 'thirty', 'blindsup', 'seatopen',
  'eliminated', 'winner', 'highcard', 'pair', 'twopair', 'threeofakind', 'straight', 'flush', 'fullhouse',
  'fourofakind', 'straightflush', 'royalflush'];
const CALLS_WAITING = 4;      // dealer calls that may wait their turn; the oldest is dropped
const CALL_STALE_MS = 6000;
const BEFORE_NUMBER = 0.06;   // the dealer's breath between "raise to" and the amount
const DUCKED = 0.25;          // how loud the puppets stay while the dealer speaks

let ctx = null;
let master = null;
let enabled = true;
// The owner's rule (2026-12-24): only the sounds of the table itself (cards, chips). No voices, from the puppets
// or the dealer, and no room sound, ever. These two switches are the only way back; the files are not published.
const VOICES = false;
const ROOM = false;
let talking = VOICES;   // the puppets and the dealer may speak; card and chip sounds are apart from this
let wantRoom = false;
let room = null;        // the running room loop
let busy = false;       // the voice queue is being played
let voice = null;       // the line being spoken now
const queue = [];
const files = new Map(); // path -> Promise of a decoded sound, or of null
let chatter = null;      // the puppets' voices go through this, so the dealer can turn them down
let announcing = false;  // the dealer's queue is being played
const calls = [];
const mouth = [];        // the pieces of the call being spoken now

function load(path) {
  if (!files.has(path)) {
    files.set(path, fetch(new URL(path, ROOT))
      .then(reply => reply.ok ? reply.arrayBuffer().then(data => ctx.decodeAudioData(data)) : null)
      .catch(() => { files.delete(path); return null; })); // bad connection: try again next time
  }
  return files.get(path);
}

function start(buffer, out = master, at = 0) {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(out);
  source.start(at);
  return source;
}

// One voice at a time, so the puppets never talk over each other.
async function speak() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const { path, asked } = queue.shift();
    const buffer = await load(path);
    if (!buffer || !enabled || !talking || document.hidden || performance.now() - asked > STALE_MS) continue;
    await new Promise(done => {
      voice = start(buffer, chatter);
      voice.onended = done;
      setTimeout(done, buffer.duration * 1000 + 500); // in case onended never comes
    });
    voice = null;
  }
  busy = false;
}

// The clips that say a whole number from 1 to 100,000. A "-m" style name (h1m, k2m) is the same word said
// with the voice still up, for when more of the number follows.
function numberClips(amount) {
  const n = Math.round(amount);
  if (!(n >= 1 && n <= 100000)) return [];
  const parts = [];
  const under1000 = v => {
    const rest = v % 100;
    if (v >= 100) parts.push(`h${Math.floor(v / 100)}`);
    if (rest >= 20) {
      parts.push(`n${rest - rest % 10}`);
      if (rest % 10) parts.push(`n${rest % 10}`);
    } else if (rest) parts.push(`n${rest}`);
  };
  const thousands = Math.floor(n / 1000);
  if (thousands > 10) { under1000(thousands); parts.push('thousand'); }
  else if (thousands) parts.push(`k${thousands}`);
  under1000(n % 1000);
  // one to nineteen have only the one take
  return parts.map((part, i) => i < parts.length - 1 && !/^n1?\d$/.test(part) ? `${part}m` : part);
}

function duck(on) {
  chatter.gain.setTargetAtTime(on ? DUCKED : 1, ctx.currentTime, on ? 0.04 : 0.2);
}

// One call at a time, its pieces back to back, so the dealer never talks over himself.
async function announce() {
  if (announcing) return;
  announcing = true;
  while (calls.length) {
    const { clips, asked } = calls.shift();
    const buffers = await Promise.all(clips.map(clip => load(`dealer/${clip}.mp3`)));
    if (!buffers[0] || !enabled || !talking || document.hidden || performance.now() - asked > CALL_STALE_MS) continue;
    const said = buffers.every(Boolean) ? buffers : [buffers[0]]; // half a number is worse than none
    duck(true);
    await new Promise(done => {
      let at = ctx.currentTime + 0.02;
      said.forEach((buffer, i) => {
        mouth.push(start(buffer, master, at));
        at += buffer.duration + (i === 0 ? BEFORE_NUMBER : 0);
      });
      mouth[mouth.length - 1].onended = done;
      setTimeout(done, (at - ctx.currentTime) * 1000 + 500); // in case onended never comes
    });
    mouth.splice(0).forEach(source => source.stop()); // nothing is left to run into the next call
  }
  duck(false);
  announcing = false;
}

// The loop is played as copies that cross-fade into each other, so the seam cannot be heard.
function startRoom() {
  const copies = new Set();
  let stopped = false;
  let timer = 0;
  const rise = Float32Array.from({ length: 32 }, (_, i) => Math.sin(i / 31 * Math.PI / 2));
  const fall = rise.slice().reverse();

  load('ambient.mp3').then(buffer => {
    if (!buffer || stopped) return;
    let next = ctx.currentTime;
    const tick = () => {
      if (next - ctx.currentTime > 2) return; // the audio clock stands still while hidden
      const at = Math.max(next, ctx.currentTime);
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = buffer;
      source.connect(gain);
      gain.connect(master);
      gain.gain.setValueCurveAtTime(rise, at, FADE);
      gain.gain.setValueCurveAtTime(fall, at + buffer.duration - FADE, FADE);
      source.onended = () => { copies.delete(source); gain.disconnect(); };
      source.start(at);
      copies.add(source);
      next = at + buffer.duration - FADE;
    };
    tick();
    timer = setInterval(tick, 500);
  }).catch(() => {});

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      copies.forEach(source => source.stop());
    }
  };
}

// Stops whoever is speaking and forgets what was waiting to be said.
function hush() {
  queue.length = 0;
  voice?.stop();
  calls.length = 0;
  mouth.forEach(source => source.stop());
}

function syncRoom() {
  const on = !!ctx && enabled && wantRoom;
  if (on && !room) room = startRoom();
  if (!on && room) { room.stop(); room = null; }
}

export const audio = {
  unlock() {
    try {
      if (!ctx) {
        const context = new (window.AudioContext || window.webkitAudioContext)();
        master = context.createGain();
        master.gain.value = enabled ? 1 : 0;
        master.connect(context.destination);
        chatter = context.createGain();
        chatter.connect(master);
        ctx = context;
        EFFECTS.forEach(name => load(`sfx/${name}.mp3`));
        document.addEventListener('visibilitychange', () => {
          (document.hidden ? ctx.suspend() : ctx.resume()).catch(() => {});
        });
      }
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
      syncRoom();
    } catch (e) { /* sound is optional */ }
  },

  setEnabled(on) {
    enabled = !!on;
    if (master) master.gain.value = enabled ? 1 : 0;
    if (!enabled) hush();
    syncRoom();
  },

  // Voices only: the characters and the dealer. Sounds of cards, chips and the room stay.
  setVoices(on) {
    talking = VOICES && !!on;
    if (!talking) hush();
  },

  play(name) {
    if (!ctx || !enabled || document.hidden || !EFFECTS.includes(name)) return;
    const asked = performance.now();
    load(`sfx/${name}.mp3`).then(buffer => {
      if (buffer && enabled && performance.now() - asked < LATE_MS) start(buffer);
    }).catch(() => {});
  },

  say(headIndex, line) {
    const head = HEADS[headIndex];
    if (!ctx || !enabled || !talking || document.hidden || !head || !LINES.includes(line)) return;
    queue.push({ path: `voice/${head}-${line}.mp3`, asked: performance.now() });
    if (queue.length > WAITING) queue.shift();
    speak().catch(() => { busy = false; });
  },

  // key: one of CALLS; the game's hand names work too ("Two pair"). amount: said after it, if given.
  dealer(key, amount) {
    const name = String(key).toLowerCase().replace(/[^a-z]/g, '');
    if (!ctx || !enabled || !talking || document.hidden || !CALLS.includes(name)) return;
    calls.push({ clips: [name, ...numberClips(amount)], asked: performance.now() });
    if (calls.length > CALLS_WAITING) calls.shift();
    announce().catch(() => { announcing = false; mouth.length = 0; duck(false); });
  },

  ambient(on) {
    wantRoom = ROOM && !!on;
    syncRoom();
  },

  // Is the dealer or a puppet talking right now? The microphone does not listen then, since the dealer says
  // the very words it waits for ("Check", "Fold"). The room loop and the small effects do not count.
  speaking() {
    return !!ctx && enabled && talking && !document.hidden && (mouth.length > 0 || voice !== null);
  }
};
