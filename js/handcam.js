// The phone page (hand.html): the phone's camera watches your hand and sends its points to the game, by the code the
// game shows. The video never leaves the phone.

import { createHandTracker, blockReporting } from './handtrack.js';
import { createGestures } from './handgestures.js';
import { createSender, cleanCode, isLocal, CODE_LENGTH } from './handlink.js';
import { flat } from './handpose.js';

blockReporting();

const $ = id => document.getElementById(id);
const video = $('video'), outline = $('outline');
const KEPT = 'lens-holdem-handcam-code';
// one hand: the phone can look often
const ONE_HAND = [{ hz: 30, hands: 1 }, { hz: 24, hands: 1 }, { hz: 15, hands: 1 }, { hz: 10, hands: 1 }, { hz: 6, hands: 1 }];
const LINKS = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
const TROUBLE = {
  'files-missing': 'The hand tracking did not load. Check the internet and try again.',
  'no-camera-api': 'This browser cannot use the camera. Open this page in Safari or Chrome.',
  denied: 'The camera was not allowed. Allow it in your browser settings, then try again.',
  unavailable: 'No camera was found.',
  busy: 'Another app is using the camera. Close it and try again.',
  unsupported: 'This camera cannot be used.',
  'load-failed': 'Hand tracking could not start. Reload the page and try again.',
  'too-slow': 'This phone is too slow for hand tracking.',
  ended: 'The camera stopped. Press Start camera.',
  failed: 'The camera could not start. Try again.'
};
const LINE = { off: 'Not connected', looking: 'Looking for your glasses…', connected: 'Connected to your glasses',
  busy: 'Another phone is connected to that code' };

let facing = 'user';                 // 'user': the camera faces you. 'environment': it looks the way you look
let link = null, eye = null, running = false, dark = false, movedAt = -1e9, actTimer = 0, lock = null, attempt = 0;
const view = () => facing === 'user' ? 'front' : 'glasses';
const say = text => { $('say').textContent = text; };
const flashAct = text => {
  $('act').textContent = text;
  clearTimeout(actTimer);
  actTimer = setTimeout(() => { $('act').textContent = ''; }, 900);
};

function showLink(state) {
  $('link').textContent = LINE[state];
  $('link').classList.toggle('on', state === 'connected');
}

function draw(frame) {
  const g = outline.getContext('2d');
  const w = video.videoWidth || 480, h = video.videoHeight || 640;
  if (outline.width !== w || outline.height !== h) { outline.width = w; outline.height = h; }
  g.clearRect(0, 0, w, h);
  g.strokeStyle = g.fillStyle = eye?.state.pinched ? '#ffd36b' : '#f3ead6';
  g.lineWidth = Math.max(3, w / 130);
  for (const hand of frame.hands) {
    const p = flat(hand.landmarks);
    for (const [a, b] of LINKS) {
      g.beginPath(); g.moveTo(p[a * 3] * w, p[a * 3 + 1] * h); g.lineTo(p[b * 3] * w, p[b * 3 + 1] * h); g.stroke();
    }
    for (let i = 0; i < 21; i++) { g.beginPath(); g.arc(p[i * 3] * w, p[i * 3 + 1] * h, g.lineWidth * 1.1, 0, 7); g.fill(); }
  }
}

/** One picture's worth of hand: draw it, say what is seen, send it. */
function onPose(frame) {
  if (!running) return;
  const t = performance.now();
  // the game works this out again on its side; here it is only so that you can see it working
  for (const a of eye.update(frame)) {
    if (a.type === 'move' || a.type === 'hover') movedAt = t;
    else if (a.type === 'knock') flashAct('Knock!');
    else if (a.type === 'wave') flashAct('Wave!');
    else if (a.type === 'pinchend') flashAct(a.speed >= 3 ? 'Thrown!' : 'Let go');
  }
  const pinched = eye.state.pinched;
  draw(frame);
  if (dark) say('Too dark. Turn on a light.');
  else if (pinched) say('Holding (pinched)');
  else if (frame.hands.length) say('I see your hand');
  else say('Show me your hand');
  link?.push(frame, { busy: pinched || t - movedAt < 300 });
}

// is there light enough? A small copy of the picture, twice a second
const small = document.createElement('canvas');
small.width = 32; small.height = 24;
function checkLight() {
  if (!running || video.readyState < 2) return;
  const g = small.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, 0, 0, 32, 24);
  const data = g.getImageData(0, 0, 32, 24).data;
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += data[i] * 0.3 + data[i + 1] * 0.6 + data[i + 2] * 0.1;
  const bright = sum / (data.length / 4);
  dark = dark ? bright < 50 : bright < 38;
  if (dark) say('Too dark. Turn on a light.');
}
setInterval(checkLight, 500);

// the screen must stay on: the camera stops when it sleeps
async function keepAwake() {
  try { lock = await navigator.wakeLock?.request('screen'); } catch (e) { /* not on this phone, or not now */ }
}

const tracker = createHandTracker({
  ladder: ONE_HAND,
  onPose,
  onState: (state, why) => {
    if (state === 'off' && running) finish(why ? TROUBLE[why] || TROUBLE.failed : 'The camera paused. Press Start camera.');
  },
  deps: {
    video,
    ...(navigator.mediaDevices?.getUserMedia && {
      getUserMedia: want => navigator.mediaDevices.getUserMedia({ ...want, video: { ...want.video, facingMode: facing } })
    })
  }
});

function buttons(on) {
  $('start').disabled = on;
  $('stop').disabled = !on;
  $('code').disabled = on;
}

function finish(text) {
  if (!running) return;
  running = false;
  link?.close();
  link = null;
  tracker.stop();
  lock?.release().catch(() => {});
  lock = null;
  outline.getContext('2d').clearRect(0, 0, outline.width, outline.height);
  $('stage').classList.remove('live');
  $('act').textContent = '';
  buttons(false);
  say(text);
}

async function start() {
  if (running) return;
  const code = cleanCode($('code').value);
  if (code.length !== CODE_LENGTH) {
    say('First type all ' + CODE_LENGTH + ' numbers from your glasses.');
    $('code').focus();
    return;
  }
  try { localStorage.setItem(KEPT, code); } catch (e) { /* storage blocked */ }
  running = true;
  const mine = ++attempt;
  dark = false;
  buttons(true);
  say('Getting ready. The first time takes a little while.');
  eye = createGestures({ view: view() });
  link = createSender({ code, view: view(), onState: showLink });
  link.open();
  $('stage').classList.add('live');
  $('stage').classList.toggle('mirror', facing === 'user');
  const result = await tracker.start();
  if (mine !== attempt) return;                    // stopped, or started again, while it was getting ready
  if (!result.ok) return finish(TROUBLE[result.reason] || TROUBLE.failed);
  if (!running) return tracker.stop();
  keepAwake();
  say('Show me your hand');
}

$('start').onclick = start;
$('stop').onclick = () => finish('Stopped. Press Start camera.');
$('code').oninput = () => { $('code').value = cleanCode($('code').value); };
$('code').onkeydown = e => { if (e.key === 'Enter') start(); };
$('flip').onclick = () => {
  const was = running;
  if (was) finish('Changing camera…');
  facing = facing === 'user' ? 'environment' : 'user';
  $('flip').textContent = facing === 'user' ? 'Use back camera' : 'Use front camera';
  $('where').textContent = facing === 'user' ? 'Stand the phone up in front of you, so it can see your hand.'
    : 'Hold the phone behind your hand, looking the way you look.';
  if (was) start();
};
document.addEventListener('visibilitychange', () => { if (!document.hidden && running) keepAwake(); });
addEventListener('pagehide', () => finish('Stopped. Press Start camera.'));

try { $('code').value = cleanCode(localStorage.getItem(KEPT)); } catch (e) { /* storage blocked */ }

// for tests on this computer: pictures of a hand can be fed in with no camera
if (isLocal()) window.__handcam = { feed: onPose, tracker, get link() { return link; }, get eye() { return eye; },
  /** as if the camera had started: sends what is fed, to the code typed */
  pretend(code) {
    finish('');
    running = true;
    buttons(true);
    eye = createGestures({ view: view() });
    link = createSender({ code, view: view(), onState: showLink });
    link.open();
    $('stage').classList.add('live');
  } };
