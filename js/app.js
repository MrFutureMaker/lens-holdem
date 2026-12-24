// Screens and controls. Arrows move, Enter picks, Back (history) leaves a screen.
import { createPinchGate } from './pinchgate.js';
import { EMOTES, cleanAvatar, randomAvatar } from '../shared/catalog.js';
import { createSession } from './session.js';
import * as ui from './ui.js';
import { createOdds, percents } from './odds.js';
import { createTutorial, SEEN } from './tutorial.js';
import { createCoach } from './tips.js';
import { createGuessing, LINES } from './waiting.js';
import { createAlbum, fromResult, KINDS } from './album.js';

const { $ } = ui;
const STORE = 'lens-holdem-3d';
const SECTION = {
  home: 'home', friends: 'friends', size: 'size', code: 'code', join: 'joinScreen', avatar: 'avatar', settings: 'settings',
  table: 'table', raise: 'table', menu: 'menu', emotes: 'emotes', gone: 'gone',
  voice: 'voice', tvoice: 'voice',         // the voice page, from Settings or from the table menu
  more: 'more', howto: 'howto', ranks: 'ranks', handtest: 'handtest'
};
const AT_TABLE = new Set(['table', 'raise', 'menu', 'emotes', 'gone', 'tvoice', 'howto']);
const PINCH_GUARD = 700;   // buttons and questions must be up this long before a pinch counts
const CATCH_UP_MS = 6000;  // the longest buttons and result words wait for the cards and chips to land
const CHOSEN_MS = 400;     // a move chosen ahead is played this long after your turn starts
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const SPEEDS = { slow: 0.7, normal: 1, fast: 1.45 };      // hand speed: how much a drag counts for
const WARN_MS = 10000;     // the warning sound, when this much of your turn is left
const ASK_MS = 20000;      // longest wait for an answer to the head-movement question
const SAME_PINCH = 350;    // an Enter and a pointer tap this close together are one pinch
const TAP_WAIT = 200;      // a pointer tap waits this long for an Enter to take its place

// ---------- saved choices ----------

function load() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; }
}
const saved = load();
const prefs = {
  sound: saved.sound !== false,
  // head look stays off unless the player switches it on: on real glasses a moving table was really annoying
  head: saved.headOptIn === true, headOptIn: saved.headOptIn === true,
  controls: saved.controls === 'buttons' ? 'buttons' : 'hands',
  hand: saved.hand === 'left' ? 'left' : 'right',          // the side you wear the wristband on: your one paw
  speed: saved.speed in SPEEDS ? saved.speed : 'normal', hints: saved.hints !== false,
  signals: saved.signals !== false,          // nod and shake; voice is never turned on by itself
  seatsPick: saved.seatsPick === 6 ? 6 : 9,  // the table size chosen last; nine is the game
  claws: saved.claws !== false,              // your claws may mark your own two cards when you shake them hard
  realHand: saved.realHand === true,         // your real hand by the glasses' camera: only ever switched on by you
  format: ['tournament', 'turbo'].includes(saved.format) ? saved.format : 'cash'   // ...and the game, for practice and your own table
};
const firstRun = !saved.avatar;
let avatar = firstRun ? randomAvatar(Math.random) : cleanAvatar(saved.avatar);

// An online seat, kept in case the page is reloaded (or the glasses sleep) before you leave the table.
const SEAT = 'lens-holdem-seat';
function savedSeat() {
  try {
    const t = JSON.parse(localStorage.getItem(SEAT));
    return t && /^\d{4}$/.test(t.code) && Number.isInteger(t.seat) && typeof t.token === 'string' ? t : null;
  } catch (e) { return null; }
}
function keepSeat(ticket) {
  try {
    if (ticket) localStorage.setItem(SEAT, JSON.stringify(ticket));
    else localStorage.removeItem(SEAT);
  } catch (e) { /* storage blocked */ }
}

// Your practice chips, kept on this device: Home offers to go on with them. {chips, seats}
const KEPT = 'lens-holdem-practice', STACK = 2000;      // a new stack, as in shared/room.js
function savedPractice() {
  try {
    const t = JSON.parse(localStorage.getItem(KEPT));
    return t && Number.isInteger(t.chips) && t.chips > 0 && t.chips < 1e9 ? { chips: t.chips, seats: t.seats === 6 ? 6 : 9 } : null;
  } catch (e) { return null; }
}
const practising = () => session?.mode === 'practice' && !session.lesson && view?.format === 'cash';
function keepPractice() {
  if (!practising() || !session.stake) return;
  try { localStorage.setItem(KEPT, JSON.stringify({ chips: session.stake() || STACK, seats: view.seats.length })); } catch (e) { /* storage blocked */ }
}

function persist() {
  try { localStorage.setItem(STORE, JSON.stringify({ ...prefs, avatar })); } catch (e) { /* storage blocked */ }
}

// ---------- state ----------

const stack = ['home'];       // one entry per history entry
let overlay = null;           // 'menu' or 'gone': laid over the table, without a history entry of its own
let pop = null;               // a move back that we asked for and is on its way
let session = null;
let view = null;
let viewAt = 0;
let lost = false;             // no connection to the server
let sent = false;             // our move is on its way
let lastEvent = -1;
let turnAt = 0;               // when it last became our turn
let movedMyself = false;      // our own action is on its way back to us
let myDeadline = 0;           // when our latest turn runs out: an action we did not make at that time was the clock's
let notice = null;            // {text, until, urgent}: what you just did, or that your time ran out
let seen = null;              // ui.tableau() of the view the picture has caught up with: what the name plates say
let actor = -1;               // the seat whose plate is lit
let result = null;            // {line, until}: who won the hand you skipped, over the table for a moment
let odds = null;              // all in: {key, sum: js/odds.js, percent: Map of seat -> 0..100 once it is worked out}
let brokeAsked = -1;          // the hand after which "Out of chips" has been said
let warned = 0;               // the turn deadline we have already warned about
let landed = 0;               // shared cards the words are written for
let boardCount = 0, boardAt = 0, boardSeen = 0, boardHand = -1;
let job = 0;                  // raised to drop an older connection attempt
let busy = false;
let askingLook = false;
let lookAsked = false;
let pre = null;               // a move chosen ahead: {kind: 'fold'} or {kind: 'call', need}
let showHeld = -1;            // the hand whose "Show cards" has already asked the table to wait
let rowKey = '';             // what the bottom row offers
const gate = createPinchGate();   // ...and a pinch begun before it changed does nothing (js/pinchgate.js)
gate.listen(window);        // the first listener of all: it must hear a pinch before anything takes it
let unsettled = 0;            // since when cards or chips have been on the move
let behind = false;           // the words and plates were last drawn before the picture had caught up
let wasMine = false;          // the last look said the buttons were yours
let tutorial = null;          // js/tutorial.js: the first lesson
let lessonDue = false;        // the lesson was asked for before the table had arrived
const coach = createCoach();        // js/tips.js: the tip on your turn
const guessing = createGuessing();  // js/waiting.js: "Who wins?" after you fold
const album = createAlbum();        // js/album.js: the kinds of hand you have made
const GUESSES = ['guess0', 'guess1', 'guess2'];
let guessUp = '';             // the hand whose "Who wins?" buttons have appeared
let finished = '';            // the hand whose end has been counted
let lines = [];               // words waiting for the strip, said one after another: {text, ms, until (0: the clock stands)}
let heldBefore;               // the button that had the focus before this look changed anything
let lessonStarting = 0;       // ...or is being laid on it just now (its job number)
let howtoFrom = 'menu';       // where "How to play" was opened: the table menu, or Home with a seat still yours
let askLesson = false;        // "How to play" is asking whether to give up this game for the lesson
let feltUp = false;           // on your turn your paw is on the felt: pinches knock, they do not press the row
let sizeFor = 'practice';     // what the table-size question is for: 'quick', 'practice' or 'create'
let row = 0;
let draft = { ...avatar };
const digits = [0, 0, 0, 0];
const bubbles = new Map();    // seat -> {emote, until}
const focusMemory = {};

const top = () => overlay || stack[stack.length - 1];

function attempt(fn) {
  const warn = error => console.warn(error);
  try { Promise.resolve(fn()).catch(warn); } catch (error) { warn(error); }
}

// ---------- extras that may be missing: sound, head look, the 3D table, hand names ----------

let audio = null;
const sound = {};
for (const name of ['unlock', 'setEnabled', 'play', 'say', 'dealer']) {
  sound[name] = (...args) => { try { return audio?.[name]?.(...args); } catch (e) { return undefined; } };
}
const audioReady = import('./audio.js')
  .then(m => {
    audio = m.audio || m.default || m;
    sound.setEnabled(prefs.sound);
  })
  .catch(error => console.warn('No sound:', error.message));

let look = null;
let scene = null;
let sceneMode = 'off';
let hands = null;
let noHands = false;          // no 3D table or no paws on this device: the buttons it is
const wantHands = () => prefs.controls === 'hands' && !noHands;
const loading = () => !scene && !noHands;   // the 3D table has not arrived yet, nor failed
const pawsUp = () => wantHands() && !!hands && hands.ready();   // until then the buttons do the work

import('./look.js')
  .then(m => {
    look = m.createLook((yaw, pitch) => attempt(() => scene?.look(yaw, pitch)));
    look.setEnabled(prefs.head);
  })
  .catch(error => console.warn('No head look:', error.message));

let poker = null;
import('../shared/poker.js').then(m => { poker = m; }).catch(() => {});
import('../shared/room.js').catch(() => {}); // fetched now, so practice still starts if the connection drops

async function emptyPuppets() {
  const THREE = await import('three');
  return { buildAvatar: async () => ({ group: new THREE.Group(), play() {}, update() {}, dispose() {} }) };
}

async function loadScene() {
  try {
    await audioReady;
    const [table, puppets, paws] = await Promise.all([
      import('./scene.js'), import('./avatar.js').catch(emptyPuppets),
      import('./hands.js').catch(error => console.warn('No hands:', error.message))
    ]);
    // made before the paws, so that it hears Back and Enter first and their old first-time card stays away
    tutorial = createTutorial({
      root: $('table'), scene: () => scene, hands: () => hands, buildHand: puppets.buildHand, avatar: () => avatar,
      hand: () => prefs.hand,
      camera: () => !!real?.seeing,
      sound, onDone: lessonDone
    });
    scene = await table.createScene($('gl'), { avatarModule: puppets, audio: sound });
    scene.onFlat(drawFlat);
    scene.setMotion(seat => session?.live?.poseFor(seat) || null);    // the others move their own puppets
    sceneMode = 'off';
    try { hands = makeHands(paws, puppets); } catch (error) { console.warn('No hands:', error.message); }
    noHands = !hands;
    syncScene();
    render();
    focusDefault();
  } catch (error) {
    scene = null;
    noHands = true;
    console.warn('No 3D table:', error.message);
    syncScene();
    focusDefault();
  }
  if (!lessonDue) return;
  if (!tutorial) {                          // nothing loaded at all: no lesson today
    lessonDue = false;
    popTo(0, () => { stack[0] = firstRun ? 'avatar' : 'home'; });
  } else if (top() === 'table') lesson();
  else lessonDue = false;                   // you have gone elsewhere meanwhile
}

// The row's buttons that your paw can also swipe to while nobody is waiting for you.
function rowExtras() {
  if (!view || top() !== 'table') return [];
  // while the lesson teaches your cards the swipes are the paw's, so it walks your three moves too
  const moves = lessonCards && myTurnNow() ? [['fold', 'Pinch: Fold'], ['call', 'Pinch: use it'], ['raise', 'Pinch: Raise']] : [];
  return [['voices', 'Pinch: sound on/off'], ...moves, ['preFold', 'Pinch: choose ahead'], ['preCall', 'Pinch: choose ahead'],
    ...GUESSES.map(id => [id, 'Pinch: your guess']),
    ['next', view.phase === 'done' ? 'Pinch: next hand' : 'Pinch: skip this hand']]
    .filter(([id]) => !$(id).classList.contains('hidden'))
    .map(([id, hint]) => ({ id, hint, button: $(id), press: () => press($(id)) }));
}

function makeHands(paws, puppets) {
  if (!paws || !puppets.buildHand) return null;
  const made = paws.createHands({
    scene, buildHand: puppets.buildHand, hud: $('table'), sound,
    camera: () => !!real?.seeing,
    stale: gate.stale, quiet: gate.quiet,
    // your paws ask before all in and before a big call themselves; folding when checking is free is asked here
    act: ({ sure, ...choice }) => {          // sure: thrown away twice, so not asked again
      if (sure || choice.type !== 'fold' || risk(choice) !== 'foldfree') return move(choice);
      setTimeout(() => question('foldfree'), 0);       // once the paws have finished what they are doing
      return Promise.resolve(false);
    },
    show: () => session ? session.show() : false,
    live: () => !!session && !lost && !sent,
    muted: () => !prefs.sound,
    canExtend: () => !!session?.time && !!view?.options?.canTime,
    extend: () => session?.time?.(),
    hold: () => session?.hold?.(4000),
    onGesture: name => session?.live?.gesture(name),
    extras: rowExtras,
    onReady: pawsReady,
    rowUp: () => top() === 'table' && myTurnNow(),
    toRow: () => feltChanged()
  });
  const own = $('table').querySelector('.hands-buttons');
  if (own) $('row').append(own);            // the paw's own buttons stand in the same row as the others
  return made;
}

// ---------- your real hand: the glasses' camera, or a phone that watches it (js/handinput.js) ----------
// Off unless you switch it on (Settings, More). Nothing of it is fetched before that: not the code, not the
// hand-finding model. Once on, the wristband is not needed.
let real = null, realLoading = null;
// A button pressed by your real hand: a hand wanders, so a fold or a call made that way is asked about first.
let cameraPressAt = -1e9;
let handRow = false;          // your turn, and your real hand has come down onto the row of buttons
const byCamera = () => performance.now() - cameraPressAt < 900;
function loadReal() {
  return realLoading ||= import('./handinput.js').then(m => {
    const ringed = () => document.activeElement?.tagName === 'BUTTON' ? document.activeElement : null;
    real = m.createHandInput({
      // What a move of your hand means here. At the table your paw follows your hand, also on your turn: reach out,
      // take your cards, wave them, throw them. Pull your hand toward you, off the table's edge, and it is on the
      // buttons: sideways walks along them, away from you goes back to the felt.
      mode: () => {
        if (top() !== 'table' && top() !== 'raise') return 'menu';
        if (top() === 'table' && tutorial?.menu?.()) return 'menu';     // the lesson's own buttons, or its menu
        if (!myTurnNow() || top() !== 'table' || ask || saying) handRow = false;
        if (top() === 'raise' || ask || saying || away()) return 'turn';
        if (!pawsUp()) return myTurnNow() ? 'turn' : 'menu';
        if (pawLesson()) return 'paw';
        if (myTurnNow() && handRow) return 'turn';
        return hands.atButton() ? 'row' : 'paw';
      },
      focused: () => (top() === 'table' && tutorial?.menu?.()) || (top() === 'table' && pawsUp() && hands.atButton() && hands.button()) || ringed(),
      // away from you, off the buttons: back to the felt. Toward you there is nothing more.
      key: name => {
        if (handRow && top() === 'table' && !ask && !saying && (name === 'ArrowUp' || name === 'ArrowDown')) {
          if (name === 'ArrowUp') { handRow = false; sound.play('click'); }
          return;
        }
        m.pressKey(name);
      },
      grab: () => top() === 'table' && pawsUp() && !ask && !saying && !handRow && hands.near(),
      hint: text => top() === 'table' ? tell(text) : note(text),
      hover: (x, y) => {
        if (!hands) return;
        let edge = false;
        const was = hands.where();
        try { edge = hands.hover(x, y) === 'edge'; } catch (error) { console.warn(error); }
        if (edge && myTurnNow() && top() === 'table' && !ask && !saying) {
          handRow = true;
          focusOn($('call'));
          sound.play('click');
          tell('Buttons: move sideways, hold a pinch');
        }
        if (hands.where() !== was) tutorial?.action?.('move');     // the lesson's first step
        if (onFelt() !== feltUp) feltChanged();
      },
      pressed: () => { cameraPressAt = performance.now(); },
      // your paw's own "All in?", "Call?", "Fold?" or "Show?": a pinch held still says yes
      asking: () => handsAsking(),
      yes: () => { hands.answer(true); },
      askEl: () => $('table').querySelector('.hands-label'),
      since: gate.since,
      knock: () => attempt(() => hands?.doubleKnock()),
      wave: () => attempt(() => hands?.wave()),
      onState: (source, state) => {
        if (state === 'connected') note('Phone connected');
        else if (state === 'quiet') note('The phone has gone quiet');
        else if (state === 'off') note('The camera is off');
        render();
      }
    });
    return real;
  }).catch(error => {
    realLoading = null;
    console.warn('No camera hands:', error.message);
    return null;
  });
}

// Call straight from a button press: the glasses only hand over the camera then.
let realBusy = false;
async function realCamera() {
  if (realBusy) return;
  if (real?.source === 'camera') {
    real.stop();
    prefs.realHand = false;
    persist();
    render();
    return note('Camera off');
  }
  realBusy = true;
  note('Starting the camera…');
  try {
    const made = await loadReal();
    if (!made) return note('The camera part could not be loaded', true);
    const result = await made.startCamera();
    prefs.realHand = !!result.ok;                  // next time it starts by itself, if the camera is still allowed
    persist();
    render();
    note(result.ok ? 'Camera on: raise your hand' : result.message || 'The camera could not start', !result.ok);
  } finally { realBusy = false; }
}
async function realPhone() {
  if (real?.source === 'phone') { real.stop(); render(); return note('Phone camera off'); }
  const made = await loadReal();
  if (!made) return note('The camera part could not be loaded', true);
  prefs.realHand = false;
  persist();
  const code = made.usePhone();
  render();
  note('On your phone open hand.html and type ' + code);
}

// You switched the camera on before, and this device still allows it: it starts by itself, with no press and no
// question. If the device wants a press first (the glasses may), your next press of anything starts it.
async function autoCamera(pressed = false) {
  if (!prefs.realHand || realBusy || document.hidden || (real && real.source !== 'off')) return;
  let allowed = false;
  try { allowed = (await navigator.permissions.query({ name: 'camera' })).state === 'granted'; } catch (e) { /* cannot tell: do not ask */ }
  if (!allowed || realBusy || document.hidden || (real && real.source !== 'off')) return;
  realBusy = true;
  try {
    const made = await loadReal();
    const result = made ? await made.startCamera() : { ok: false };
    render();
    if (result.ok) return top() === 'table' ? tell('Camera on: raise your hand') : note('Camera on: raise your hand');
    if (!pressed && made) {
      const again = () => {
        removeEventListener('keydown', again, true);
        removeEventListener('pointerdown', again, true);
        autoCamera(true);
      };
      addEventListener('keydown', again, true);
      addEventListener('pointerdown', again, true);
    }
  } finally { realBusy = false; }
}
autoCamera();
document.addEventListener('visibilitychange', () => { if (!document.hidden) autoCamera(); });

// Your paws are there (or cannot be made): swap the buttons for them.
function pawsReady(ok) {
  if (!ok) noHands = true;
  syncScene();
  render();
  focusDefault();
}

// Hands or buttons: who works the table.
function syncHands() {
  const name = top();
  if (!scene) return;                       // not there yet, or this device cannot draw it: the buttons it is
  attempt(() => {
    scene.you.hidden = false;               // the real pair lies on the felt, with buttons too: the flat copy is only for reading
    scene.you.touch();
    if (!hands) return;
    hands.setSpeed(SPEEDS[prefs.speed]);
    hands.setHand(prefs.hand);
    hands.setHints(prefs.hints);
    hands.setDamage(prefs.claws);
    hands.setEnabled(wantHands() && AT_TABLE.has(name));
    if (view) hands.setView(view);
    feltUp = onFelt();
    lessonCards = !!tutorial?.cardStep?.();
    // your turn: swipe and pinch work the row of buttons
    hands.setKeys(!(name === 'table' && myTurnNow()) || feltUp || lessonCards);
    // a question, "I'm back" and the "Say it" box take the keys
    $('table').classList.toggle('lefty', prefs.hand === 'left');
    hands.setActive(name === 'table' && !ask && !saying && !away() && !document.hidden && hands.ready());
  });
}

let lessonCards = false;       // the lesson is teaching you to handle your cards just now
// ...and it is your paw doing it: with buttons alone the gold ring stays on the row
const pawLesson = () => pawsUp() && !!tutorial?.cardStep?.();

// Your turn, checking is free and your paw is on the felt: two pinches there knock, as at a real table.
const onFelt = () => top() === 'table' && !ask && !saying && pawsUp() && myTurnNow() && !view.options.need &&
  hands.where() === 'felt';

// The paw has come to the felt, or left it: the keys go with it, and so does the gold ring.
function feltChanged() {
  syncHands();
  if (top() !== 'table' || ask || saying) return;
  if (feltUp) document.activeElement?.blur();
  else if (myTurnNow() && !pawLesson()) focusOn($('call'));
}

function syncScene() {
  const name = top();
  const on = name === 'avatar' || AT_TABLE.has(name);
  $('gl').classList.toggle('hidden', !on || !scene);
  $('table').classList.toggle('hands', pawsUp());
  if (!scene) return;
  const mode = name === 'avatar' ? 'preview' : on ? 'table' : 'off';
  attempt(() => {
    scene.setRunning(on && !document.hidden); // first: a stopped scene does not animate what setView brings
    if (mode === 'preview') scene.preview({ ...draft });
    else if (mode === 'table' && sceneMode !== 'table') {
      scene.table();
      if (view) scene.setView(view);
    }
  });
  sceneMode = mode;
  syncHands();
}

// ---------- voice, "Say it" and head signals ----------
// All optional: with voice off, or without these files, the game plays as it did before.

let voice = null;           // js/voice.js: the listener
let parse = null;           // and its reading of dictated words
let onDevice = false;       // the browser can recognise speech by itself, so nothing needs teaching
let signals = null;         // js/signals.js: nod and shake
let teaching = null;        // {say, index, total, why}: the word being taught
let voiceWhy = '';          // why voice stopped, or what it wants
let ask = null;             // {kind: 'fold'|'allin'|'raise', to, at}: a yes or no question on the table
let handsAsked = null;      // the question your paws had up, last time we looked
let headSensor = false;     // head movement was allowed
let sayNote = null;         // {text, until}: shown in the table menu
let typed = 0;              // letters in "Say it" a moment ago
let saying = false;         // your paws' "Say it" box is up on the table

import('./voice.js')
  .then(m => {
    parse = m.parseCommand;
    voice = m.createVoice({
      isBusy: () => !!audio?.speaking?.(),     // never listen to the dealer or the puppets
      onCommand: command,
      onState: voiceChanged,
      onHeard: heardSomething
    });
    m.onDeviceSpeech().then(found => { onDevice = !!found; });
    render();
  })
  .catch(error => console.warn('No voice:', error.message));

import('./signals.js')
  .then(m => {
    headingFrom = m.headingFrom;
    signals = m.createSignals({ onSignal: command });
  })
  .catch(error => console.warn('No head signals:', error.message));

const voiceOn = () => !!voice && !['off', 'denied', 'unavailable'].includes(voice.state);
const atVoice = () => top() === 'voice' || top() === 'tvoice';

function voiceChanged(state, why) {
  if (why) voiceWhy = why;
  const ear = $('ear');
  ear.classList.toggle('hidden', !voiceOn());
  ear.dataset.state = state;
  if (!voiceOn()) teaching = null;
  if (state === 'off' && why && AT_TABLE.has(top())) tell('Voice stopped: turn it on in the menu');
  if (atVoice() || top() === 'settings' || top() === 'menu') render();
}

// A sound that was not understood: worth saying only when you were probably talking to the table.
function heardSomething(heard) {
  if (heard.cmd || top() !== 'table' || !(ask || live())) return;
  if (heard.reason === 'not taught') return tell('Teach your voice first: Settings, Voice');
  if (heard.text || heard.reason === 'not close enough' || heard.reason === 'two words too alike') tell("Didn't catch that");
}

// From a key press: a browser opens a microphone only from one. Never on its own, and never again after a no
// until the button is pressed again.
function voiceStart() {
  voiceWhy = '';
  if (!onDevice && !voice.taught) return teach();      // the first time, teach it your voice right away
  voice.start().then(() => render());
}

function teach() {
  teaching = { say: '' };
  voice.teach({
    onPrompt: (p, last) => {
      if (!atVoice()) return voice.cancelTeach();       // you left while the microphone was opening
      teaching = { ...p, why: last && !last.ok ? last.reason : '' };
      render();
    },
    onDone: ({ saved }) => {
      teaching = null;
      voiceWhy = saved ? 'Done. At the table, say a move.' : 'Done, but it could not be saved.';
      render();
      focusDefault();
    }
  }).then(ok => { if (!ok) teaching = null; render(); });
  render();
}

function voiceWords() {
  const state = voice?.state || 'off';
  if (!voice) return 'Voice is not available here.';
  if (state === 'denied') return 'The microphone was not allowed. "Say it" in the table menu still works.';
  if (state === 'unavailable') {
    return 'No microphone here. It works only on your own glasses in Developer Mode. "Say it" in the table menu works for everyone.';
  }
  if (state === 'asking') return 'Allow the microphone…';
  if (voiceOn()) return voiceWhy || 'Listening. At the table, say a move.';
  return 'At the table say check, call, raise, fold, all in, show, muck, yes or no. It is worked out on the glasses: nothing is recorded or sent.';
}

function drawVoice() {
  const word = $('voiceWord'), asking = !!teaching?.say;
  word.classList.toggle('hidden', !asking);
  $('voiceText').classList.toggle('hidden', asking);
  if (asking) {
    const small = document.createElement('small');
    small.textContent = `${teaching.index + 1} of ${teaching.total}${teaching.why ? ' · ' + teaching.why : ''}`;
    word.replaceChildren(`Say: ${teaching.say}`, small);
  } else $('voiceText').textContent = voiceWords();
  $('voiceButton').textContent = voiceOn() ? 'Turn off voice' : 'Turn on voice';
  $('teachButton').classList.toggle('hidden', !(voiceOn() && voice.engine === 'spotter'));
  $('teachButton').textContent = teaching ? 'Stop teaching' : voice?.taught ? 'Teach again' : 'Teach my voice';
  if (!$('voice').contains(document.activeElement) || !usable(document.activeElement)) focusDefault();
}

// Writes on the status line at the table, also on your own turn. press: the small note that answers a button press: it
// is short, and also shows after the hand has ended.
function tell(text, press = false) {
  notice = { text, until: performance.now() + (press ? 1200 : 2500), voice: true, press };
  if (AT_TABLE.has(top())) renderTable();
}

// The yes or no question your paws are asking, if any.
const handsAsking = () => !ask && top() === 'table' && pawsUp() ? hands.asking() : null;

// Nod and shake are only listened for while something is asking for a yes or no.
function armSignals() {
  if (!signals) return;
  const paws = handsAsking();
  const open = prefs.signals && !document.hidden && (!!ask && ask.kind !== 'broke' || top() === 'raise' || !!paws);
  if (open !== signals.running) {
    if (open) signals.start();
    else signals.stop();
  }
  if (paws !== handsAsked) {
    handsAsked = paws;
    if (paws && prefs.signals && headSensor) tell('Nod twice: yes · shake: no');
  }
}

function drawAsk() {
  $('ask').classList.toggle('hidden', !ask);
  $('table').classList.toggle('asking', !!ask);
  $('table').classList.toggle('saying', saying);
  if (!ask) return;
  const chips = view.seats[view.you].chips;
  $('askText').textContent = ask.kind === 'fold' ? 'Fold?' : ask.kind === 'foldfree' ? 'Check is free' : ask.kind === 'prefold' ? 'Check or fold?'
    : ask.kind === 'precall' ? `Call ${ask.to} ahead?`
    : ask.kind === 'broke' ? `Out of chips.\nHere are ${STACK} more.` : ask.kind === 'bigcall' ? `Call ${view.options?.need ?? ''}?` : ask.kind === 'allin' ? `All in ${chips}?`
      : `‹ Raise to ${ask.to}? ›`;
  $('ask').classList.toggle('broke', ask.kind === 'broke');
  $('ask').classList.toggle('free', ask.kind === 'foldfree');   // the free check: its own colours, no tick or cross
  $('askNo').textContent = { foldfree: 'Check (free)', broke: 'Home' }[ask.kind] || 'No';
  $('askYes').textContent = { foldfree: 'Fold anyway', broke: 'Play on' }[ask.kind] || 'Yes';
}

// What a move would cost if it were a slip: the question to put first, or null.
function risk(choice) {
  if (!view?.options) return null;
  const { need, maxTo } = view.options, chips = view.seats[view.you].chips;
  if (choice.type === 'fold') return need ? (byCamera() ? 'fold' : null) : 'foldfree';
  if (choice.type === 'call' && need) return need >= chips ? 'allin' : need * 3 > chips || byCamera() ? 'bigcall' : null;
  return choice.type === 'raise' && choice.to >= maxTo ? 'allin' : null;
}

// 'prefold' and 'precall' are asked while you wait, 'broke' between hands; every other question on your turn.
const stillAskable = kind => kind === 'prefold' || kind === 'precall' ? waitingForTurn(view.seats[view.you]) : kind === 'broke' ? !live() : live();

function question(kind, to) {
  if (!view || top() !== 'table' || !stillAskable(kind)) return;
  closeSayIt();
  attempt(() => hands?.cancel());
  notice = null;
  ask = { kind, to, at: performance.now() };
  sound.play('click');
  drawAsk();
  syncHands();
  renderTable();
  focusAsk();
  armSignals();
}

// Every question starts on the safe answer; an amount you are choosing starts on Yes.
const focusAsk = () => focusOn($(ask.kind === 'raise' || ask.kind === 'broke' ? 'askYes' : 'askNo'));

function closeQuestion() {
  if (!ask) return;
  ask = null;
  drawAsk();
  syncHands();
  renderTable();
  focusDefault();
  armSignals();
}

function answer(yes) {
  if (!ask) return;
  if (yes && performance.now() - ask.at < PINCH_GUARD) return;   // the pinch that asked is not the answer
  const { kind, to } = ask;
  closeQuestion();
  if (kind === 'broke') {                          // Play on: the next hand is dealt. Home: your new chips wait for you
    session?.pause?.(false);
    return yes ? undefined : DO.leave();
  }
  if (!yes) return tell('Cancelled');
  if (!stillAskable(kind)) return tell('Too late');
  if (kind === 'prefold') { pre = { kind: 'fold' }; return renderTable(); }
  if (kind === 'precall') {                        // only the price you were asked about
    const me = view.seats[view.you];
    if (owed(me) !== to || !cheap(to, me)) return tell('The price changed');
    pre = { kind: 'call', need: to };
    return renderTable();
  }
  const { canRaise, maxTo } = view.options;
  if (kind === 'fold' || kind === 'foldfree') play({ type: 'fold' }, true);
  else if (kind === 'allin') play(canRaise ? { type: 'raise', to: maxTo } : { type: 'call' }, true);
  else if (kind === 'bigcall') play({ type: 'call' }, true);
  else play({ type: 'raise', to }, true);
}

// A move from a button, your voice or your head. One that would hurt if it were a slip is asked about first.
function play(choice, sure) {
  if (!live() || justTurned()) return;
  const why = !sure && risk(choice);
  if (why) return question(why);
  attempt(() => hands?.cancel());                 // whatever your paws hold goes back first
  move(choice).then(done => { if (!done) tell('That did not go through'); });
}

function showCards() {
  const me = view.seats[view.you];
  if (view.phase !== 'done' || !me.cards) return tell('Show is for after the hand', true);
  if (me.shown || (view.result?.hand && !me.folded)) return tell('Your cards are already up', true);
  Promise.resolve(session.show()).then(done => tell(done === false ? 'That did not go through' : 'Showing your cards', true));
}

// A move from your voice, from "Say it" or from your head: {cmd, amount?, by?}.
function command(event) {
  const { cmd, amount } = event;
  const at = top();
  if ((at !== 'table' && at !== 'raise') || !view || !session || pop) return;
  if (event.signal) session.live?.gesture(event.signal);      // the others see your nod or shake

  if (ask) {                                        // yes and no answer; saying the move again is a yes
    if (cmd === 'yes' || (cmd === ask.kind && amount === undefined)) return answer(true);
    if (cmd === 'no') return answer(false);
    if (cmd === 'raise' && ask.kind === 'raise') {
      const to = raiseAmount(event);
      if (to === null) return;
      ask = { kind: to >= view.options.maxTo ? 'allin' : 'raise', to, at: performance.now() };
      return drawAsk();
    }
    closeQuestion();                                // a different move: drop the question and take that
  }

  const paws = handsAsking();
  if (paws) {
    if (cmd === 'yes' || cmd === paws) return void hands.answer(true);
    attempt(() => hands.cancel());
    if (cmd === 'no') return tell('Cancelled');
  }

  if (at === 'raise') {                             // the four raise buttons are up
    if (cmd === 'no') return history.back();
    if (cmd === 'yes') return document.activeElement?.closest?.('#raiser') ? press(document.activeElement) : undefined;
    return popTo(stack.length - 2, () => command(event));
  }

  if (cmd === 'yes' || cmd === 'no') return;        // nothing was asked
  if (cmd === 'show') return showCards();
  if (cmd === 'muck') return tell(view.phase === 'done' ? 'Your cards stay hidden' : 'To give up the hand, say fold');
  if (!live()) return tell('Not your turn');
  const { need, canRaise, maxTo } = view.options;
  const chips = view.seats[view.you].chips;
  if (cmd === 'fold') return question('fold');
  if (cmd === 'check') return need ? tell(`No check: ${need} to call`) : play({ type: 'check' });
  if (cmd === 'call') {
    if (!need) return tell('Nothing to call: say check');
    if (amount !== undefined && amount !== Math.min(need, chips)) return tell(`It is ${Math.min(need, chips)} to call`);
    return need >= chips ? question('allin') : play({ type: 'call' });
  }
  if (cmd === 'allin') return canRaise || need >= chips ? question('allin') : tell('You can only call or fold');
  if (cmd !== 'raise') return;
  if (!canRaise) return tell(need ? 'No raise now: call or fold' : 'No raise now');
  if (amount === undefined) return question(view.options.minTo >= maxTo ? 'allin' : 'raise', view.options.minTo);
  const to = raiseAmount(event);
  if (to === null) return;
  return play({ type: 'raise', to });
}

// The total a spoken raise means, or null after saying why it cannot be done.
function raiseAmount({ amount, by }) {
  if (!view.options || amount === undefined) return null;
  const { need, minTo, maxTo } = view.options;
  const to = by ? view.seats[view.you].bet + need + amount : amount;
  if (to < minTo && to < maxTo) { tell(`Raise to at least ${minTo}`); return null; }
  return Math.min(to, maxTo);
}

// "Say it": the glasses' composer fills the box. The words are read here and go nowhere else.
function readSayIt(box) {
  const text = box.value.trim();
  box.value = '';
  typed = 0;
  if (!text || !parse || top() !== 'table') return;
  const event = parse(text);
  closeSayIt();
  if (!event) return tell('Try "raise to 200"');
  command({ ...event, source: 'say' });
}

{
  const box = $('sayTable');
  box.addEventListener('change', () => readSayIt(box));
  // The composer hands over the whole text in one go; typing arrives letter by letter and waits for Enter.
  box.addEventListener('input', () => {
    const length = box.value.length, whole = length - typed > 2;
    typed = length;
    if (whole) setTimeout(() => readSayIt(box), 300);
  });
}

function drawSaying() {
  $('saying').classList.toggle('hidden', !saying);
  drawAsk();
}

// The "Say it" button: a field to activate, which is what opens the composer. It is clicked at once, while the pinch
// still counts; if the glasses want a pinch of their own, the field is already under the gold ring.
function openSayIt() {
  if (top() !== 'table' || saying || ask || !parse) return;
  saying = true;
  typed = 0;
  $('sayTable').value = '';
  drawSaying();
  syncHands();
  focusOn($('sayTable'));
  $('sayTable').click();
}

function closeSayIt() {
  if (!saying) return;
  saying = false;
  $('sayTable').value = '';
  $('sayTable').blur();
  drawSaying();
  syncHands();
  focusDefault();
}

// ---------- moving between screens ----------

// Going anywhere else drops a table request that has not answered yet.
function forgetPending() {
  job++;
  busy = false;
}

function push(name) {
  forgetPending();
  overlay = null;
  delete focusMemory[name];
  stack.push(name);
  history.pushState({ d: stack.length - 1 }, '');
  show();
}

// Go back to the screen at `depth`, then run `then`.
function popTo(depth, then) {
  const here = stack.length - 1;
  if (pop) return;
  forgetPending();
  if (depth >= here) { then?.(); show(); return; }
  pop = { depth, then };
  history.go(depth - here);
}

addEventListener('popstate', event => {
  const depth = event.state?.d ?? 0;
  if (pop) {
    const { depth: to, then } = pop;
    pop = null;
    stack.length = to + 1;
    then?.();
    show();
    setTimeout(guardLesson, 0);
    return;
  }
  userBack(depth);
});

// The lesson stands two pages above Home, so that Back opens its menu (and once more closes it) without leaving the
// app. A Back uses a page up: the next press puts it back. Never during a Back.
const lessonComing = () => lessonDue || !!lessonStarting;
function guardLesson() {
  if (pop || askingLook || overlay || !(session?.lesson || lessonComing())) return;
  if (top() !== 'table' || stack.length >= 3) return;
  if (stack.length === 1) stack[0] = 'home';
  while (stack.length < 3) {
    stack.push('table');
    history.pushState({ d: stack.length - 1 }, '');
  }
}
// Heard when a key or pinch is let go: the lesson keeps its key presses to itself, and by then the press has been used.
for (const type of ['keyup', 'pointerup']) {
  addEventListener(type, e => { if (e.key !== 'Escape' && e.key !== 'Backspace') setTimeout(guardLesson, 0); }, true);
}

// Back was used by the lesson: the browser has stepped back already, and the entry it reached becomes the table's
// (nothing is pushed here).
function keepTable(depth) {
  stack.length = Math.max(1, Math.min(depth + 1, stack.length));
  stack[stack.length - 1] = 'table';
  history.replaceState({ d: stack.length - 1 }, '');
  overlay = null;
}

// The system's Back. Nothing is ever pushed while handling it: entries are only added when a key is pressed.
function userBack(depth) {
  const from = top();
  // the lesson is still on its way: there is nothing to go back from yet
  if (lessonComing() && AT_TABLE.has(from)) return keepTable(depth);
  forgetPending();
  askingLook = false;
  // during the lesson Back opens the lesson's own little menu, and the table stays
  if (session?.lesson && AT_TABLE.has(from) && from !== 'raise' && tutorial?.back()) {
    keepTable(depth);
    return show();
  }
  if (stack.length === 1) return overlay ? goHome() : undefined;
  stack.length = Math.max(1, Math.min(depth + 1, stack.length - 1));
  // leaving the table's entry shows the table menu, drawn over it
  if (['table', 'emotes', 'tvoice'].includes(from) || from === 'howto' && howtoFrom === 'menu') {
    overlay = 'menu';
    delete focusMemory.menu;
  }
  else if (from === 'gone') return goHome();
  else if (from === 'menu') return goHome();
  else if (from === 'code') detach();
  show();
}

// Back once more, from the menu: Home, keeping the seat (Home then has "Return to table").
function goHome() {
  if (overlay === 'gone') detach();
  overlay = null;
  delete focusMemory.home;
  show();
}

// Sit (again) at the table that is under the menu.
function toSeat() {
  overlay = null;
  if (stack.length === 1) return push('table');
  show();
}

function show() {
  const name = top();
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('hidden', s.id !== SECTION[name]));
  if (name !== 'table' && ask) { ask = null; drawAsk(); }          // leaving the table drops the question
  if (name !== 'howto') askLesson = false;
  if (name !== 'table' && saying) { saying = false; drawSaying(); }
  if (!atVoice() && teaching) { teaching = null; voice?.cancelTeach(); }
  syncScene();
  render();
  focusDefault();
  armSignals();
  if (name === 'handtest') htDraw();
}

function usable(button) {
  return button && !button.disabled && button.getClientRects().length > 0;
}

// A button as the player knows it: which one and what it says. null: nothing that can be pressed.
const buttonName = button => button?.tagName === 'BUTTON' && usable(button) ? `${button.id}|${button.textContent}` : null;

function focusOn(button) {
  button?.focus({ preventScroll: true });
}

function focusDefault() {
  const name = top();
  const box = $(SECTION[name]);
  if (name === 'handtest') { document.activeElement?.blur(); return; }     // a pinch there presses nothing
  if (name === 'table' && ask) return focusAsk();
  if (name === 'table' && saying) return focusOn($('sayTable'));
  if (name === 'table' && away()) return focusOn($('backButton'));
  if (name === 'table') {
    // start on Check or Call; nothing chosen ahead is ever under the ring by itself
    if (myTurnNow() && !onFelt() && !pawLesson()) focusOn($('call'));
    else document.activeElement?.blur();
    return;
  }
  if (name === 'raise') return focusOn($('raiser').querySelector('button'));
  const remembered = focusMemory[name];
  if (remembered && box.contains(remembered) && usable(remembered)) return focusOn(remembered);
  focusOn([...box.querySelectorAll('button')].find(usable));
}

document.addEventListener('focusin', event => {
  if ($(SECTION[top()]).contains(event.target)) focusMemory[top()] = event.target;
});

// Writes to the message line of the screen being shown.
function note(text, bad) {
  const line = $(SECTION[top()]).querySelector('[data-note]');
  if (!line) return;
  line.textContent = text || (top() === 'home' ? 'Play chips only' : '');
  line.classList.toggle('bad', !!bad);
}

function render() {
  const name = top();
  if (name === 'join') ui.drawDigits(digits);
  if (name === 'avatar') ui.drawAvatar(draft, row, !!scene, loading(), firstRun && stack.length < 3);
  if (name === 'home') {
    // you went Home without leaving your table, or the page was reloaded while you had a seat
    // ...or there are practice chips from last time: the first button goes on where you were
    const kept = savedPractice(), chips = practising() ? session.stake?.() || STACK : !session && !savedSeat() && kept ? kept.chips : 0;
    const seated = !!session || !!savedSeat() || !!kept;
    $('home').classList.toggle('seated', seated);
    $('returnButton').classList.toggle('hidden', !seated);
    $('returnButton').textContent = chips ? `Continue \u00b7 ${chips} chips` : session ? 'Return to table' : 'Back to my table';
  }
  if (name === 'size') drawFormat();
  if (name === 'menu') drawMenu();
  if (name === 'howto') drawHowto();
  if (name === 'ranks') ui.drawAlbum(album.page(), album.summary());
  if (name === 'voice' || name === 'tvoice') drawVoice();
  if (name === 'code') $('bigCode').textContent = session?.code || '';
  if (name === 'settings' || name === 'more') {
    $('soundButton').textContent = 'Sound: ' + (prefs.sound ? 'On' : 'Off');
    $('headButton').textContent = 'Look around: ' + (prefs.head ? 'On' : 'Off');
    $('controlsButton').textContent = 'Controls: ' + (prefs.controls === 'hands' ? 'Hands' : 'Buttons');
    $('handButton').textContent = 'Hand: ' + (prefs.hand === 'left' ? 'Left' : 'Right');
    $('realCameraButton').textContent = 'Camera hand: ' + (real?.source === 'camera' ? 'On' : 'Off');
    $('realPhoneButton').textContent = 'Phone hand: ' + (real?.source === 'phone' ? 'On' : 'Off');
    $('speedButton').textContent = 'Hand speed: ' + prefs.speed[0].toUpperCase() + prefs.speed.slice(1);
    $('hintsButton').textContent = 'Hints: ' + (prefs.hints ? 'On' : 'Off');
    $('damageButton').textContent = 'Card marks: ' + (prefs.claws ? 'On' : 'Off');
    $('voiceSettings').textContent = 'Voice control: ' + (voiceOn() ? 'On' : 'Off');
    $('voiceSettings').classList.toggle('hidden', !micWorks());     // added by web address: no microphone
    $('recenterButton').classList.toggle('hidden', !prefs.head);
    $('signalsButton').textContent = 'Nod & shake: ' + (prefs.signals ? 'On' : 'Off');
  }
  // a tap leaves the ring where it was: if that button has just been put away, the ring moves to one that is there
  if (['settings', 'more', 'size', 'menu'].includes(name) && !usable(document.activeElement)) focusDefault();
  if (name === 'gone') $('goneText').textContent = 'You lost your seat at this table, maybe from being away too long.';
  if (AT_TABLE.has(name)) renderTable();
  coverCards();
}

// Online play is always a cash game.
function drawFormat() {
  const button = $('formatButton');
  button.classList.toggle('hidden', sizeFor === 'quick');
  const [name, words] = { cash: ['Cash', 'Free refills'], tournament: ['Tournament', 'One winner'], turbo: ['Turbo', '10 minutes'] }[prefs.format];
  const small = document.createElement('small');
  small.textContent = words;
  button.replaceChildren(`\u2039 Game: ${name} \u203a`, small);   // the arrows: a switch, not a choice of table
  // a turbo is always nine
  $('size').querySelector('[data-seats="6"]').classList.toggle('hidden', sizeFor !== 'quick' && prefs.format === 'turbo');
}

function drawMenu() {
  if (sayNote && sayNote.until < performance.now()) sayNote = null;
  $('menuCode').textContent = sayNote?.text || (tableCode() ? 'Table ' + tableCode() : '');
  $('menuVoice').textContent = 'Voice: On';
  $('menuVoice').classList.toggle('hidden', !voiceOn());
  $('menuRecenter').classList.toggle('hidden', !prefs.head);
}

// "How to play" at a table: the short card, or the question before the game is given up for the lesson.
function drawHowto() {
  $('howtoCard').classList.toggle('hidden', askLesson);
  $('howtoAsk').classList.toggle('hidden', !askLesson);
  $('lessonButton').classList.toggle('hidden', !!session?.ticket);   // online the lesson would give up your seat
}

const micWorks = () => !!navigator.mediaDevices?.getUserMedia && !['denied', 'unavailable'].includes(voice?.state);

// ---------- joining a table ----------

function errorText(error, resuming) {
  if (error.kind === 'offline') return "Can't reach the tables. Try again.";
  const why = String(error.message || '');
  if (/not at this table/i.test(why) || resuming && /no such table/i.test(why)) return 'Your seat at that table is gone.';
  if (/server full|busy|too many/i.test(why)) return 'The tables are busy. Try again soon.';
  if (/table full/i.test(why)) return 'That table is full.';
  if (/no such table/i.test(why)) return 'No table with that number.';
  if (why === 'closed') return 'That table has closed.';
  return 'That did not work. Try again.';
}

async function connect(make, then, resuming) {
  if (busy) return;
  busy = true;
  const mine = ++job;
  note('Finding a table…');
  let made;
  try {
    made = await make();
  } catch (error) {
    if (mine !== job) return;
    busy = false;
    console.warn('Could not sit down:', error.message);
    if (resuming && /not at this table|no such table/i.test(error.message)) {
      keepSeat(null);
      render();
      focusDefault();
    }
    note(errorText(error, resuming), true);
    return;
  }
  // the player went elsewhere meanwhile: a new seat is given up, a kept one stays
  if (mine !== job) return made.resumed ? made.close() : made.leave();
  busy = false;
  note('');
  attach(made);
  then();
}

function attach(made) {
  detach();
  delete focusMemory.home;
  session = made;
  if (made.ticket) keepSeat(made.ticket);
  made.onView(v => { if (session === made) onView(v); });
  made.onStatus(s => { if (session === made) onStatus(s); });
  // a knock or a wave from another player. On a direct line their paws already show it.
  made.onGesture?.((seat, name) => {
    if (session !== made || made.live?.stats().peers.some(peer => peer.seat === seat && peer.direct)) return;
    attempt(() => scene?.gesture(seat, name));
  });
}

function detach() {
  if (session?.lesson) tutorial?.stop();     // its cards, its words and its see-through paw go with it
  if (session?.ticket) keepSeat(null);       // leaving for good
  session?.leave();
  session = null;
  view = null;
  lost = sent = movedMyself = saying = behind = false;
  notice = pre = null;
  lines = [];
  guessing.drop();
  guessUp = finished = '';
  seen = result = odds = null;
  brokeAsked = -1;
  wasMine = false;
  rowKey = '';
  warned = landed = boardCount = boardSeen = myDeadline = unsettled = 0;
  boardHand = -1;
  showHeld = -1;
  lastEvent = -1;
  bubbles.clear();
  ask = handsAsked = sayNote = null;
  drawSaying();
  attempt(() => hands?.reset());
  ui.resetTable();
  $('net').classList.add('hidden');
}

// The head-motion question must be asked from the Enter press, with no history change until it answers.
function withHeadLook(then) {
  if (busy || askingLook) return;
  if ((!prefs.head && !prefs.signals) || !look || lookAsked) return then();
  askingLook = true;
  const mine = job;
  let answer;
  try { answer = look.request(); } catch (e) { answer = false; }
  note(prefs.head ? 'Allow head movement to look around' : 'Allow head movement for nod and shake');
  const done = allowed => {
    if (mine !== job || !askingLook) return;
    clearTimeout(giveUp);
    askingLook = false;
    lookAsked = true;
    headSensor = allowed === true;
    note('');
    then(allowed);
  };
  // The answer can stay away for ever, and keys are ignored while we wait, so do not wait for ever.
  const giveUp = setTimeout(done, ASK_MS);
  Promise.resolve(answer).catch(() => false).then(done);
}

// Sitting down leaves one history entry above Home: the table. The pages on the way there are dropped (the
// glasses keep at most five), and from deeper screens the entry is renamed rather than pushed.
function toTable() {
  overlay = null;
  if (stack.length === 1) return push('table');
  popTo(1, () => {
    stack[1] = 'table';
    delete focusMemory.table;
    history.replaceState({ d: 1 }, '');
  });
}

const sit = options => connect(() => createSession({ ...options, avatar }), toTable);

function rejoin() {
  const { code, mode } = session;
  const seats = view?.seats.length;
  connect(
    () => createSession({ mode: 'join', code, avatar }).catch(error => {
      // A public table that filled up or closed: any other public table will do.
      if (mode === 'quick' && error.kind === 'refused') return createSession({ mode: 'quick', avatar, seats });
      if (/no such table/i.test(error.message)) throw new Error('closed');
      throw error;
    }),
    toSeat
  );
}

// ---------- your movements, for the others ----------
// Your head, your paws and how high your cards are go to the people at your table (js/live.js). Never which cards,
// and nothing while you are not looking at the table. Your own view stays still unless Head look is on.

let headingFrom = null;                  // js/signals.js: where you look, from the motion sensor
let headTurned = null, headRest = null, headAt = 0, headHeard = false;

function headMoved(e) {
  if (e.beta === null || e.beta === undefined || !headingFrom) return;
  const h = headingFrom(e.alpha || 0, e.beta, e.gamma || 0), now = performance.now();
  headRest ||= { ...h };
  const k = Math.min(1, (now - headAt) / 20000);      // where you face for long becomes "straight ahead"
  headAt = now;
  const yaw = ((h.yaw - headRest.yaw) % 360 + 540) % 360 - 180, pitch = h.pitch - headRest.pitch;
  headRest.yaw += yaw * k;
  headRest.pitch += pitch * k;
  const radians = (v, most) => Math.max(-most, Math.min(most, v * Math.PI / 180));
  headTurned = { yaw: radians(yaw, 1.2), pitch: radians(pitch, 0.5) };
}

// the sensor is heard only while somebody else is there to see
function hearHead(want) {
  if (want === headHeard) return;
  headHeard = want;
  if (want) addEventListener('deviceorientation', headMoved);
  else {
    removeEventListener('deviceorientation', headMoved);
    headTurned = headRest = null;
  }
}

function shareMotion() {
  const link = session?.live;
  const here = !!link && !!view && !document.hidden && AT_TABLE.has(top()) && !away();
  hearHead(here && view.seats.some(s => s.seat !== view.you && !s.bot));
  if (!link) return;
  if (!here) return link.send(null);
  const pose = (pawsUp() && hands.motion()) || {};
  if (headTurned) pose.head = headTurned;
  link.send(pose.head || pose.paws ? pose : null);
}

// ---------- the first lesson ----------

// Three short hands with practice cards, at a table inside this page (js/tutorial.js).
async function lesson() {
  detach();
  if (top() !== 'table') toTable();
  lessonDue = !tutorial;
  if (!tutorial) return;                    // the table is still on its way: loadScene() starts it
  busy = true;
  const mine = ++job;
  lessonStarting = mine;
  const made = await tutorial.start().catch(error => console.warn('No lesson:', error.message));
  if (lessonStarting === mine) lessonStarting = 0;
  if (mine !== job) return tutorial.stop();
  busy = false;
  if (!made) return popTo(0);
  attach(made);
  show();
  guardLesson();
}

// The lesson is over, or was skipped: on to making your puppet, or to a practice table.
function lessonDone({ next }) {
  enterAt = performance.now();              // the pinch that chose this must not also press what comes up next
  const first = stack.length === 1;         // the very first visit: the lesson was the first page of history
  overlay = null;
  detach();
  persist();                                // the puppet you played with is yours: no longer the first run
  if (next === 'puppet') {
    draft = { ...avatar };
    row = 0;
    const editor = () => {
      stack[stack.length - 1] = 'avatar';   // the table's entry becomes the editor's
      history.replaceState({ d: stack.length - 1 }, '');
    };
    if (stack.length > 2) return popTo(1, editor);        // the lesson's second page goes first
    editor();
    return show();
  }
  if (first) stack[0] = 'home';             // and the practice table goes above Home, like any other
  const { seatsPick: seats, format } = prefs;
  withHeadLook(() => sit({ mode: 'practice', seats, format }));
}

// ---------- the table ----------

const live = () => !!view && !!session && !lost && !sent && view.turn === view.you && !!view.options;

// Have the cards and chips caught up with the rules? Waited for, but never long.
function settled() {
  if (!scene || sceneMode !== 'table' || typeof scene.caughtUp !== 'function' || scene.caughtUp()) {
    unsettled = 0;
    return true;
  }
  unsettled ||= performance.now();
  return performance.now() - unsettled > CATCH_UP_MS;
}
const myTurnNow = () => live() && settled() && !away();       // your buttons are up
const away = () => !!view?.seats[view.you]?.sittingOut;

const tableCode = () => view && session && session.mode !== 'practice' && view.public === false ? view.code : '';

// How many shared cards are face up on the 3D table: the words about them wait for that.
function shownBoard() {
  const all = view.board.length;
  if (all !== boardCount) { boardCount = all; boardAt = performance.now(); }
  if (view.handNumber !== boardHand) { boardHand = view.handNumber; boardSeen = 0; }
  if (!scene || sceneMode !== 'table') return all;
  // (as long as the picture is still acting, the words wait for it: see cardsForWords. Cards of the hand before, still
  // lying there, are not this hand's)
  const shown = scene.shownHand() === view.handNumber ? scene.boardShown() : 0;
  boardSeen = ui.cardsForWords({ all, shown, had: boardSeen, waited: performance.now() - boardAt, busy: !scene.caughtUp() });
  return boardSeen;
}

// What your cards make with the shared ones that lie face up. Never before your own can be seen.
function myHandWords(cards) {
  const me = view.seats[view.you];
  if (!poker || me.folded || !me.cards || (scene && !scene.cardsDown())) return '';
  try {
    if (cards < 3) return ui.twoWords(me.cards);
    const score = poker.best([...me.cards, ...view.board.slice(0, cards)]);
    return ui.handWords(score, poker.handName(score));
  } catch (e) { return ''; }
}

// 0 when nobody is timed: no timer bar and no warning (practice has no shot clock).
const timeLeft = () => view.shotClock !== false && view.deadline && view.turn >= 0
  ? view.deadline - view.now - (performance.now() - viewAt) : 0;
// How much of their time the player to act has left, 0 to 1. (An older server sends only a person's deadline.)
function turnSpan() {
  const at = view.now + (performance.now() - viewAt);
  if (view.turnTo > view.turnFrom) return (view.turnTo - at) / (view.turnTo - view.turnFrom);
  return view.turnTo === undefined ? timeLeft() / 30000 : 0;
}
const chairLeft = () => view.heldUntil - view.now - (performance.now() - viewAt);

function statusText() {
  if (loading() && !live()) return 'Setting the table…';
  const mine = view.turn === view.you;
  if (lines.length && lineMayShow()) return lines[0].text;    // a line of its own: the guess, the album
  if (view.phase === 'done' && landed < view.board.length) return allInShow() ? 'All in' : 'Dealing';
  const words = ui.statusLine(view, { late: mine && timeLeft() > 0 && timeLeft() <= WARN_MS, over: handIsOver() && !(onTable() && scene.flat().spot),
    dealing: onTable() && (scene.dealing() || landed < view.board.length) });
  if (!notice || (mine && !notice.voice)) return words;
  if (mine && view.phase !== 'done') return `${words} \u00b7 ${notice.text}`;   // your turn stays first
  if (view.phase !== 'done') return notice.text;
  if (notice.urgent) return `${notice.text} \u00b7 ${words}`;
  return notice.press ? notice.text : words;
}

// ---------- what the end of a hand adds up to ----------

// Words that wait their turn on the strip. They give way while your own turn has it, while another note is up and while
// you are away from the table, and their clock stands still for as long.
const lineMayShow = () => !!view && top() === 'table' && !document.hidden && view.turn !== view.you && !(loading() && !live()) &&
  !(notice && (view.phase !== 'done' || notice.urgent || notice.press));

// Runs the clock of the first line. A line that was cut short starts its time again in full. True: the strip changes.
function runLines() {
  const line = lines[0];
  if (!line) return false;
  const now = performance.now();
  if (line.until && now >= line.until) {
    lines.shift();
    runLines();
    return true;
  }
  if (!lineMayShow()) line.until = 0;
  else if (!line.until) {
    line.until = now + line.ms;
    return true;
  }
  return false;
}

// A result line goes in front of the other words that are still waiting their turn.
function say(text, more) {
  const line = { text, ms: 2500, until: 0, ...more }, i = line.result ? lines.findIndex(l => !l.result && !l.until) : -1;
  lines.splice(i < 0 ? lines.length : i, 0, line);
}

// Blinds and knocked-out players: they wait behind a result line, and otherwise take the strip at once.
function announce(text, ms, more) {
  if (lines.some(l => l.result)) say(text, { ms, ...more });
  else notice = { text, until: performance.now() + ms, ...more };
}

const dropQuestion = () => { lines = lines.filter(l => !l.question); };

// A hand is over and its result has been seen: the guess is settled and the album written, once. of: its last view.
function finishHand(of) {
  if (!session || session.lesson || of.phase !== 'done' || !of.result) return;
  // The same hand after a reload has the same name: the table, the hand, your cards and the shared ones.
  const id = [of.code, of.tournament?.number || 0, of.handNumber, ...[...(of.seats[of.you].cards || []), ...of.board].map(c => `${c.r}.${c.s}`)].join(':');
  if (id === finished) return;
  finished = id;
  dropQuestion();
  const before = guessing.stats().best, guess = guessing.settle(of, of.you);
  if (guess) {
    say(guess.right ? LINES.right(guess.streak) : LINES.wrong, { result: true });
    if (guess.best > before) say(LINES.best, { result: true });
  }
  const made = fromResult(of, of.you);
  if (made && album.record({ ...made, id }).firstTime) say(`New in your album: ${KINDS.find(k => k.id === made.kind).name}`, { result: true });
}

// The hand has been won in the picture too: before that nothing may say who won.
const onTable = () => !!scene && sceneMode === 'table';
// (a picture that runs a whole hand late still shows the winner of the hand before: that is not this hand's)
const handIsOver = () => view.phase === 'done' && (!onTable() || ui.overInPicture(view, scene.flat().won, scene.shownHand()));
// This hand is an all-in that is dealt out with the hands face up.
function allInShow() {
  const events = view.events || [], hand = events.slice(events.map(e => e.type).lastIndexOf('hand') + 1);
  return hand.some(e => e.type === 'show' && e.reason === 'allin');
}
// Everybody left is all in and their hands are face up: their seats, or null.
function facesUp() {
  if (!allInShow() || !onTable() || handIsOver() || !scene.handsUp()) return null;
  const up = view.seats.filter(s => s.inHand && !s.folded);
  return up.length > 1 && up.every(s => s.cards?.length === 2) ? up : null;
}
// Everybody's chance to win, worked out a little at a time so that the picture never stops for it.
function reckon() {
  const up = facesUp(), board = view.board.slice(0, shownBoard());
  const key = up && board.length !== 1 && board.length !== 2 ? `${view.handNumber}|${up.map(s => s.seat)}|${board.length}` : '';
  if (!up) { const had = !!odds?.percent; odds = null; return had; }
  if (key && odds?.key !== key) odds = { key, seats: up.map(s => s.seat), sum: createOdds(up.map(s => s.cards), board), percent: odds?.percent };
  if (!odds?.sum || !odds.sum.step(4000)) return false;
  const all = percents(odds.sum.shares());
  odds.percent = new Map(odds.seats.map((seat, i) => [seat, all[i]]));
  odds.sum = null;
  return true;
}

// Your two cards lie before you and you are still in the hand: their flat copy is up.
const copyUp = me => !!me.cards && me.inHand && !me.folded && view.phase !== 'waiting' && !handIsOver() && (!onTable() || scene.cardsDown());

// Where the win banner or a menu panel stands, in pixels of 600: the table puts away any card it would cut in half.
// (offsets, not getBoundingClientRect: the cards of the banner are still rising while they are measured.)
function coverCards() {
  if (!scene?.cover) return;
  const panel = { menu: 'menu', emotes: 'emotes', howto: 'howto' }[top()];
  const list = panel ? [$(panel).querySelector('.panel')] : AT_TABLE.has(top()) ? [$('spotLine'), $('spotCards')] : [];
  scene.cover(list.filter(el => el?.offsetWidth && el.childNodes.length && (panel || $('table').classList.contains('spotting'))).map(el => {
    let x = 0, y = 0;
    for (let n = el; n && n !== document.body; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
    const by = panel ? 0 : 6;           // a little room beside the banner (its cards glow)
    return { x: x - by, y, w: el.offsetWidth + 2 * by, h: el.offsetHeight };
  }));
}

// What lies over the picture and moves with it: called for every new picture (scene.onFlat).
function drawFlat() {
  if (!view || !scene) return;
  const flat = scene.flat();
  ui.drawBets(flat.bets);
  ui.drawStreet(flat.street);
  const mine = flat.price && view.options, me = view.seats[view.you], picked = top() === 'raise' && document.activeElement?.dataset.to;
  ui.drawPrice(flat.price, !mine ? '' : picked ? `Raise to ${picked}` : mine.need ? `${Math.min(mine.need, me.chips)} to call` : 'Check is free');
  if (result && result.until < performance.now()) result = null;
  ui.drawSpot(flat.spot || result, view, flat.spot && scene.headSpot(flat.spot.seats[0]));
  coverCards();
}

function renderTable() {
  if (!view) {
    $('status').textContent = 'Sitting down…';
    $('actions').classList.add('hidden');
    return;
  }
  const before = heldBefore !== undefined ? heldBefore : buttonName(document.activeElement);
  heldBefore = undefined;
  const mySaid = bubbles.get(view.you)?.emote;
  const said = new Map([...bubbles].map(([seat, b]) => [seat, b.emote]));
  landed = shownBoard();
  const ready = settled(), dealt = ready && landed >= view.board.length;
  behind = !ready;
  const over = handIsOver(), me = view.seats[view.you];
  if (over) finishHand(view);
  runLines();
  if (ready || over || !seen || seen.length !== view.seats.length) seen = ui.tableau(view);
  // whose plate is lit: as soon as this hand's cards and this street's lie there, as the strip says it too
  actor = dealt || (onTable() && !scene.dealing() && landed >= view.board.length) ? view.turn : -1;
  ui.drawTags(view, said, { seen, dealt, over, turn: actor, winners: over && onTable() ? scene.flat().spot?.seats : null, odds: odds?.percent,
    pick: session?.lesson ? null : guessing.picked(view) });
  ui.drawBoard(view, !!scene);
  const tip = myTurnNow() && landed >= view.board.length ? coach(view, view.you, { hints: prefs.hints, lesson: !!session.lesson }) : null;
  ui.drawMine(view, mySaid, { over, show: copyUp(me), name: myHandWords(landed), odds: odds?.percent?.get(view.you), tip });
  ui.drawInfo(view, onTable() ? null : over ? 0 : view.pot, tableCode());
  $('table').classList.toggle('runout', !!view.runout || !!odds || (view.phase === 'done' && !over));
  const status = $('status');
  if (ready || notice || lines.length || over || onTable() || !status.textContent) {   // whose turn and who won wait for the picture
    const words = statusText();
    if (status.textContent !== words) status.textContent = words;
  }
  ui.drawChampion(view, dealt);                      // not before the last card is down
  if (top() === 'menu') drawMenu();
  drawRow(before);
  const mine = myTurnNow();
  if (mine !== wasMine) {
    wasMine = mine;
    if (mine) gate.change();
    syncHands();
    if (mine) {
      turnAt = performance.now();
      if (feltUp || pawLesson()) document.activeElement?.blur();
      else if (top() === 'table' && !ask && !saying) focusOn($('call'));
      playChosen();
    }
  }
  const held = document.activeElement;
  if (held && $('row').contains(held) && !usable(held)) {          // never leave the keys on a button that has gone
    if (mine && !feltUp && !pawLesson()) focusOn($('call'));
    else held.blur();
  }
  drawAsk();
  tickTable();
}

// What a call would cost you now, on your turn or not.
const owed = me => Math.max(0, Math.min((view.currentBet || 0) - me.bet, me.chips));
// May this be chosen ahead? Never all in, never more than a third of your stack: those are asked about on the turn.
const cheap = (need, me) => !need || (need < me.chips && need * 3 <= me.chips);
const waitingForTurn = me => !!session && !lost && view.turn !== view.you && !['done', 'waiting'].includes(view.phase) &&
  !view.runout && me.inHand && !me.folded && !me.allIn && !me.sittingOut && !me.out;
const mayShow = me => view.phase === 'done' && !!me.cards && !me.shown && !(view.result?.hand && !me.folded);

// The bottom row: your three moves on your turn, two pills to choose ahead while others act, "Skip hand" after you fold.
function drawRow(before) {
  const table = top() === 'table', me = view.seats[view.you], mine = myTurnNow();
  const set = (id, show) => $(id).classList.toggle('hidden', !show);
  set('actions', table && mine);
  if (table && mine) {
    ui.drawActions(view, true);
    drawSlot(timeLeft());
  }
  set('raiser', top() === 'raise');
  if (top() === 'raise' && view.options) ui.drawPresets(view);
  // (the lesson takes only the move it asks for; and nothing is chosen before your cards have landed)
  const choosing = table && !session?.lesson && waitingForTurn(me) && (!onTable() || scene.cardsDown());
  const need = choosing ? owed(me) : 0;
  if (pre && (me.folded || !me.inHand || view.phase === 'done' || choosing && pre.kind === 'call' && need !== pre.need)) pre = null;
  $('table').classList.toggle('choosing', choosing);
  set('raiseBack', top() === 'raise');
  set('voices', top() !== 'raise');
  set('preFold', choosing);
  set('preCall', choosing && cheap(need, me));
  if (choosing) $('preCall').textContent = need ? `Call ${need}` : 'Check';
  $('preFold').classList.toggle('chosen', pre?.kind === 'fold');
  $('preCall').classList.toggle('chosen', pre?.kind === 'call');
  const others = me.wantsSkip ? view.seats.filter(s => !s.bot && !s.sittingOut && !s.wantsSkip && s.seat !== view.you) : [];
  // the lesson asks with a button of its own, which one pinch presses
  set('next', table && !mine && !!session?.skip && !session.lesson && (!!view.canSkip || others.length > 0));
  if (!$('next').classList.contains('hidden')) {
    $('next').disabled = !view.canSkip;
    $('next').textContent = view.canSkip ? view.phase === 'done' ? 'Next hand' : 'Skip hand'
      : others.length === 1 ? `Waiting for ${others[0].name.match(/\S+( \d+)?$/)[0]}` : 'Waiting for others';
  }
  // (not after folding in the lesson: its own two choices have the swipes then, and nothing could reach it)
  const show = table && !pawsUp() && settled() && landed >= view.board.length && mayShow(me) && !(session?.lesson && me.folded);
  set('showCards', show);
  // as with the paw's Show: when you won without showing, the next hand waits a moment for your answer
  if (show && !me.folded && showHeld !== view.handNumber) {
    showHeld = view.handNumber;
    session?.hold?.(4000);
  }
  drawGuess(table && !mine);
  $('voices').classList.toggle('muted', !prefs.sound);       // the little speaker: all the game's sound
  $('voices').setAttribute('aria-pressed', String(prefs.sound));
  const key = [...$('row').querySelectorAll('button')]
    .filter(b => !b.closest('.hidden') && b.id !== 'moreTime' && b.id !== 'sayButton').map(b => b.id + b.textContent).join('|');
  if (key !== rowKey) {                                // new buttons, or new words on them: a pinch waits a moment
    rowKey = key;
    gate.change(before);                               // ...except on the focused button, if it is still the same one
  }
}

// "Who wins?": once two or three are left and you are not one of them, a button for each.
function drawGuess(may) {
  const offer = may && !session?.lesson ? guessing.offer(view, view.you) : null;
  // they first appear when the picture has caught up; after that they stay put while cards and chips move
  const seats = offer && offer.seats.length <= GUESSES.length &&
    (guessUp === offer.hand || settled() && landed >= view.board.length) ? offer.seats : [];
  GUESSES.forEach((id, i) => {
    const button = $(id), seat = seats[i];
    button.classList.toggle('hidden', seat === undefined);
    if (seat === undefined) return;
    button.dataset.seat = seat;
    const name = ui.short(view.seats[seat].name);
    if (button.textContent !== name) button.textContent = name;
    ui.fitWords(button);
  });
  if (seats.length && guessUp !== offer.hand) {
    guessUp = offer.hand;
    dropQuestion();
    if (!lines.length) notice = null;                  // the question takes the strip, but never from a result line
    say(LINES.question, { question: true });
    runLines();
    $('status').textContent = statusText();
  } else if (!offer && lines.some(l => l.question)) {  // answered, or nothing left to guess
    dropQuestion();
    runLines();
    $('status').textContent = statusText();
  }
}

// The fourth button on your turn: "Say it", or "More time" for the last ten seconds while your time bank has some.
function drawSlot(left) {
  const more = !!session.time && !!view.options?.canTime && left > 0 && left <= WARN_MS;
  const had = document.activeElement === $('moreTime') || document.activeElement === $('sayButton');
  $('moreTime').classList.toggle('hidden', !more);
  $('sayButton').classList.toggle('hidden', more || !parse || !!session.lesson);   // the lesson does not teach it
  if (had && !usable(document.activeElement)) focusOn($('call'));
}

// The move you chose ahead, a moment after your turn starts. If the price changed, you are simply asked.
function playChosen() {
  const choice = pre;
  if (!choice) return;
  pre = null;
  const number = view.turnNo;
  setTimeout(() => {
    if (!myTurnNow() || view.turnNo !== number || top() !== 'table' || ask || saying) return;
    const need = view.options.need;
    if (choice.kind === 'fold') play({ type: need ? 'fold' : 'check' });
    else if (need === choice.need) play({ type: need ? 'call' : 'check' });
  }, CHOSEN_MS);
}

function tickTable() {
  if (!view) return;
  let spots = null;
  if (onTable()) {
    attempt(() => { spots = scene.labels(); ui.placePot(scene.potSpot()); ui.drawPot(scene.flat().pot); });
    const bid = myTurnNow() && (top() === 'table' || top() === 'raise');
    if (scene.you.bid !== bid) { scene.you.bid = bid; scene.you.touch(); }
    attempt(drawFlat);
  }
  ui.placeTags(view, spots, pawsUp() ? hands.cardBox() : null);
  if (hands && onFelt() !== feltUp) feltChanged();
  if (hands && !!tutorial?.cardStep?.() !== lessonCards) {
    syncHands();
    if (top() === 'table') focusDefault();
  }
  const left = timeLeft(), mine = view.turn === view.you;
  ui.drawTimer(mine ? left : 0, mine);
  const span = turnSpan();
  ui.drawClock(mine ? -1 : actor, span);
  if (away()) ui.drawAway(view, chairLeft());
  else if (!$('away').classList.contains('hidden')) ui.drawAway(view, 0);
  if (top() === 'table' && myTurnNow()) drawSlot(left);
  if (mine && left > 0 && left <= WARN_MS && warned !== view.deadline) {
    warned = view.deadline;
    sound.play('turn');                       // twice, so it is not taken for the start of the turn
    setTimeout(() => sound.play('turn'), 260);
    renderTable();
  }
}

function onView(next) {
  if (AT_TABLE.has(top())) heldBefore = buttonName(document.activeElement);
  // the next hand is here before the picture showed the end of the last: it is counted now
  if (view && next.handNumber !== view.handNumber) finishHand(view);
  const first = !view;
  const wasLive = live();
  const wasAway = away();
  view = next;
  viewAt = performance.now();
  sent = false;
  const events = view.events || [];
  if (first) lastEvent = events.length ? events[events.length - 1].n : -1;
  for (const event of events) {
    if (event.n <= lastEvent) continue;
    lastEvent = event.n;
    onEvent(event);
  }
  keepPractice();
  if (sceneMode === 'table') attempt(() => scene.setView(view));
  if (hands) attempt(() => hands.setView(view));
  if (away() !== wasAway) {               // "I'm back" comes and goes, and with it who has the keys
    ui.drawAway(view, chairLeft());
    syncHands();
    if (top() === 'table') focusDefault();
  }
  if (!AT_TABLE.has(top())) return;
  const nowLive = live();
  if (view.turn === view.you && view.deadline) myDeadline = view.deadline;
  if (nowLive && !wasLive) {
    movedMyself = false;
    gate.change();                 // before the paws hear of the turn: a pinch already on its way is not for it
    if (!notice?.keep) notice = null;       // who won the hand you skipped stays up a moment
    if (!scene) sound.play('turn'); // the 3D table plays the game sounds; without it, at least this one
  }
  // the server deals nothing until the maker of a table sits down: say so again if the first time was lost
  if (view.waitingForHost && session.mode === 'create' && top() === 'table') session.sit?.();
  if (top() === 'raise' && !nowLive && !pop) return popTo(stack.length - 2);
  if (ask && !stillAskable(ask.kind)) {
    const words = ui.cutShortWords(ask.kind, STACK);
    closeQuestion();                                      // the turn moved on under the question
    // online the table does not wait: "Out of chips" may have been up for a blink only, so the strip says it too
    if (words) notice = { text: words, until: performance.now() + 6000, urgent: true, voice: true, keep: true };
  }
  if (saying && !nowLive) closeSayIt();
  renderTable();
}

// What you just did, in words. If you did nothing, the clock did it for you.
function onEvent(event) {
  if (event.type === 'emote') bubbles.set(event.seat, { emote: event.emote, until: performance.now() + 3500 });
  if (event.type === 'hand') {
    seen = null;
    pre = null;
  }
  // the rest of the hand was played out at once: the table shows how things stand instead of acting it all out
  if (event.type === 'skip') {
    guessing.drop();
    if (sceneMode === 'table') attempt(() => { scene.setRunning(false); scene.setRunning(true); });
    for (const node of [$('gl'), $('tags')]) {
      node.classList.remove('fading');
      void node.offsetWidth;                 // so that the fade starts again each time
      node.classList.add('fading');
    }
    const words = ui.winLine(view, event.n);
    if (words) result = { line: words, until: performance.now() + 2200 };
  }
  // cash game: a lost stack is filled up again as the next hand starts, and that is said
  if (event.type === 'rebuy') {
    const until = performance.now() + 6000;
    if (event.seat === view.you) {
      if (brokeAsked < 0 || brokeAsked !== view.handNumber - 1) notice = { text: `Out of chips \u00b7 New stack: ${event.amount}`, until, urgent: true, voice: true, keep: true };
    } else if (!notice && !lines.length) notice = { text: `${view.seats[event.seat].name.match(/\S+( \d+)?$/)[0]}: new stack ${event.amount}`, until };
  }
  if (event.type === 'level') announce(`Blinds go up: ${event.smallBlind}/${event.bigBlind}`, 4000);
  if (event.type === 'out') {
    const place = ui.ordinal(event.place);
    const text = event.seat === view.you ? `You are out: ${place} place` : `${view.seats[event.seat].name} is out: ${place}`;
    // two players can go out in one hand
    const waiting = lines.find(l => l.out);
    if (waiting) waiting.text += ` \u00b7 ${text}`;
    else announce(notice?.out ? `${notice.text} \u00b7 ${text}` : text, 5000, { urgent: true, out: true });
  }
  if (event.seat !== view.you || !['fold', 'check', 'bet'].includes(event.type)) return;
  const did = event.type === 'fold' ? 'folded' : event.type === 'check' ? 'checked'
    : event.move === 'call' ? `called ${event.amount}` : event.move === 'raise' ? `raised to ${event.bet}`
      : `went all in: ${event.bet}`;
  const clock = !movedMyself && myDeadline > 0 && view.now >= myDeadline - 500;
  // (what you did yourself is on the table to see)
  if (clock) notice = { text: `Time ran out: you ${did}`, until: performance.now() + 5000, urgent: true };
  movedMyself = false;
}

function onStatus(status) {
  if (status === 'gone') return seatLost();
  lost = status === 'lost';
  $('net').classList.toggle('hidden', !lost);
  if (AT_TABLE.has(top())) renderTable();
}

function seatLost() {
  if (pop) { setTimeout(seatLost, 50); return; }
  keepSeat(null);
  const name = top();
  if (name === 'code') {
    popTo(stack.length - 2, () => { detach(); setTimeout(() => note('That table has closed.', true), 0); });
    return;
  }
  if (!session || name === 'gone') return;
  if (!AT_TABLE.has(name)) {                  // you were elsewhere, keeping the seat: it is gone now
    detach();
    show();
    note('That table has closed.', true);
    return;
  }
  lost = false;
  $('net').classList.add('hidden');
  delete focusMemory.gone;
  if (name === 'raise') return popTo(stack.length - 2, () => { overlay = 'gone'; });
  overlay = 'gone';
  show();
}

const justTurned = () => performance.now() - turnAt < 350; // stops a press meant for something else

// Resolves to false when the move did not go through, so your paws can take it back.
function move(choice) {
  if (!live() || justTurned()) return Promise.resolve(false);
  sent = true;
  movedMyself = true;
  attempt(() => hands?.moved?.());
  renderTable();
  // the turn you are answering: a move that arrives late is refused, so it can never cost chips
  return session.act({ ...choice, turn: view.turnNo }).then(done => {
    if (!done) movedMyself = false;
    if (!done && sent) {
      sent = false;
      renderTable();
    }
    return done;
  });
}

// One step up or down from a raise amount, in bigger steps as it grows.
function stepped(amount, direction) {
  const options = view?.options;
  if (!options) return amount;
  const big = view.bigBlind;
  const step = big * (amount >= big * 15 ? 5 : amount >= big * 6 ? 2 : 1);
  return Math.max(options.minTo, Math.min(options.maxTo, amount + direction * step));
}

// ---------- buttons ----------

const emoteList = $('emoteList');
EMOTES.forEach((words, i) => {
  const button = document.createElement('button');
  button.dataset.do = 'emote';
  button.dataset.i = i;
  button.textContent = words;
  emoteList.append(button);
});
{
  const button = document.createElement('button');    // the way out, for everyone to see
  button.dataset.do = 'emotesDone';
  button.textContent = 'Back';
  emoteList.append(button);
}

// Six or nine players: asked before practice, a quick match or a new table.
function askSize(mode) {
  sizeFor = mode;
  push('size');
  const seats = mode !== 'quick' && prefs.format === 'turbo' ? 9 : prefs.seatsPick;
  focusOn($('size').querySelector(`[data-seats="${seats}"]`));
}

// The card damage switch, in Settings beside the other two.
const damageButton = document.createElement('button');
damageButton.id = 'damageButton';
damageButton.dataset.do = 'damage';
damageButton.style.setProperty('--icon', `url("${new URL('../assets/ui/icon-fold.svg', import.meta.url).href}")`);
$('settings').insertBefore(damageButton, $('settings').querySelector('[data-do="more"]'));

// A still tap on the little arrows of a join digit or of the puppet picker does what the arrow says. at: where the tap
// fell, 0 to 1 across or down the button (undefined for a pinch by key, which is always the plain press).
const zone = at => at === undefined ? 0 : at < 0.3 ? -1 : at > 0.7 ? 1 : 0;

const DO = {
  quick: () => askSize('quick'),
  practice: () => askSize('practice'),
  format: () => {
    const all = ['cash', 'tournament', 'turbo'];
    prefs.format = all[(all.indexOf(prefs.format) + 1) % all.length];
    persist();
    render();
  },
  size: button => {
    const seats = Number(button.dataset.seats);
    prefs.seatsPick = seats;
    persist();
    const format = sizeFor === 'quick' ? 'cash' : prefs.format;
    if (sizeFor !== 'create') return withHeadLook(() => sit({ mode: sizeFor, seats, format }));
    withHeadLook(() => connect(() => createSession({ mode: 'create', avatar, seats, format }), () => {
      stack[stack.length - 1] = 'code';       // the question's entry becomes the code page's
      history.replaceState({ d: stack.length - 1 }, '');
      show();
    }));
  },
  friends: () => push('friends'),
  handtest: () => push('handtest'),
  realCamera,
  realPhone,
  settings: () => push('settings'),
  avatar: () => { draft = { ...avatar }; row = 0; push('avatar'); },
  save: (button, at) => {
    const side = !at ? 0 : at.x < 0.16 ? -1 : at.x > 0.84 ? 1 : 0;   // the arrows stand at the two ends
    if (side && top() === 'avatar') return arrow(side < 0 ? 'ArrowLeft' : 'ArrowRight');
    avatar = cleanAvatar(draft);
    persist();
    if (stack.length > 1) return popTo(stack.length - 2);
    withHeadLook(() => { stack[0] = 'home'; show(); }); // first run: still on the first page of history
  },
  make: () => askSize('create'),
  sit: () => { toTable(); session?.sit?.(); },
  return: () => {
    if (session) return toSeat();
    const kept = savedSeat();
    if (kept) return connect(() => createSession({ ...kept, kind: kept.mode, mode: 'resume', avatar }), toTable, true);
    const mine = savedPractice();
    if (mine) withHeadLook(() => sit({ mode: 'practice', format: 'cash', ...mine }));
  },
  join: () => push('join'),
  enter: (button, at) => {
    const digit = [0, 1, 2, 3].find(i => button === $('digit' + i)), step = zone(at?.y);
    if (digit !== undefined && step) {
      digits[digit] = (digits[digit] - step + 10) % 10;
      sound.play('click');
      note('');
      return render();
    }
    withHeadLook(() => sit({ mode: 'join', code: digits.join('') }));
  },
  sound: () => { prefs.sound = !prefs.sound; sound.setEnabled(prefs.sound); persist(); render(); },
  head: () => {
    prefs.head = !prefs.head;
    prefs.headOptIn = prefs.head;
    persist();
    render();
    note('');
    attempt(() => look?.setEnabled(prefs.head));
    if (!prefs.head || !look) return;
    lookAsked = false;
    withHeadLook(allowed => { if (allowed === false) note('Head movement is not allowed here', true); });
  },
  recenter: () => {
    attempt(() => look?.recenter());
    if (top() === 'menu') toSeat();
    else note('View recentered');
  },
  controls: () => { prefs.controls = prefs.controls === 'hands' ? 'buttons' : 'hands'; persist(); syncScene(); render(); },
  hand: () => { prefs.hand = prefs.hand === 'left' ? 'right' : 'left'; persist(); syncScene(); render(); },
  speed: () => {
    const all = Object.keys(SPEEDS);
    prefs.speed = all[(all.indexOf(prefs.speed) + 1) % all.length];
    persist();
    syncScene();
    render();
  },
  hints: () => { prefs.hints = !prefs.hints; persist(); syncScene(); render(); },
  damage: () => { prefs.claws = !prefs.claws; persist(); syncScene(); render(); },
  fold: () => play({ type: 'fold' }),
  call: () => play({ type: view?.options?.need ? 'call' : 'check' }),
  raise: () => {
    if (!myTurnNow() || justTurned() || !view.options.canRaise) return;
    push('raise');
  },
  preset: button => {
    const to = Number(button.dataset.to);
    popTo(stack.length - 2, () => play({ type: 'raise', to }));
  },
  raiseBack: () => history.back(),
  sayit: openSayIt,
  preFold: () => {
    if (pre?.kind !== 'fold' && byCamera()) return question('prefold');   // by your real hand: asked first
    pre = pre?.kind === 'fold' ? null : { kind: 'fold' };
    renderTable();
  },
  preCall: () => {
    const need = owed(view.seats[view.you]);
    if (pre?.kind !== 'call' && need > 0 && byCamera()) return question('precall', need);   // chips, by your real hand: asked first
    pre = pre?.kind === 'call' ? null : { kind: 'call', need };
    renderTable();
  },
  // a guess is only a guess: nothing is sent to the table
  guess: button => {
    if (!view || session?.lesson || !guessing.pick(view, view.you, Number(button.dataset.seat))) return;
    dropQuestion();
    renderTable();
  },
  next: () => {
    if (!view?.canSkip || !session?.skip) return;
    Promise.resolve(session.skip()).then(done => { if (done === false) tell('That did not go through'); });
  },
  showCards,
  voices: () => {                   // the speaker in the table's row: the same switch as Sound in Settings
    DO.sound();
    tell(prefs.sound ? 'Sound on' : 'Sound off', true);
  },
  // "How to play" is the lesson. With a game under way it is the short card first: nothing is given up unasked.
  howto: () => {
    if (!session || session.lesson) return lesson();
    howtoFrom = top();
    askLesson = false;
    push('howto');
  },
  gotIt: () => {
    if (howtoFrom === 'home') return popTo(stack.length - 2);
    stack[stack.length - 1] = 'table';        // the card's entry becomes the table's again
    history.replaceState({ d: stack.length - 1 }, '');
    show();
  },
  ranks: () => push('ranks'),
  ranksDone: () => popTo(stack.length - 2),
  lessonAsk: () => { askLesson = true; render(); focusOn($('lessonNo')); },
  lessonNo: () => { askLesson = false; render(); focusOn($('lessonButton')); },
  lessonYes: () => lesson(),
  more: () => push('more'),
  time: () => {
    if (!live() || !session.time) return;
    Promise.resolve(session.time()).then(done => tell(done === false ? 'No more time' : 'More time'));
  },
  back: () => {
    if (!session?.back) return;
    Promise.resolve(session.back()).then(done => { if (done === false) tell('That did not go through'); });
  },
  resume: toSeat,
  say: () => push('emotes'),
  emotesDone: () => history.back(),
  voiceScreen: () => { voiceWhy = ''; push('voice'); },
  voiceDone: () => history.back(),
  voiceToggle: () => {
    if (!voice) return note('Voice is still loading', true);
    if (voiceOn()) voice.stop();
    else voiceStart();
    render();
  },
  voiceMenu: () => {
    if (!voice) return;
    if (voiceOn()) voice.stop();
    else if (!onDevice && !voice.taught) { push('tvoice'); voiceStart(); }   // teaching needs its page
    else voiceStart();
    render();
  },
  teach: () => {
    if (teaching) { teaching = null; voice.cancelTeach(); render(); }
    else teach();
  },
  signals: () => {
    prefs.signals = !prefs.signals;
    persist();
    render();
    note('');
    if (!prefs.signals) return armSignals();
    if (!headSensor) lookAsked = false;
    withHeadLook(allowed => { if (allowed === false) note('Head movement is not allowed here', true); });
  },
  askYes: () => answer(true),
  askNo: () => {
    if (ask?.kind !== 'foldfree') return answer(false);
    closeQuestion();                          // here the safe answer is a move: Check
    play({ type: 'check' }, true);
  },
  emote: button => {
    session?.emote(Number(button.dataset.i));
    stack[stack.length - 1] = 'table';        // the emotes' entry becomes the table's again
    history.replaceState({ d: stack.length - 1 }, '');
    show();
  },
  leave: () => {
    const kept = practising();
    overlay = null;
    detach();
    popTo(0);
    if (kept) setTimeout(() => top() === 'home' && note('Your chips are kept'), 300);
  },
  rejoin
};

function press(button, at) {
  if (button.disabled || pop || askingLook) return;
  // buttons that have only just appeared, or changed what they say, do not take a pinch yet
  const fresh = since => performance.now() - since < PINCH_GUARD;
  if ((top() === 'table' || top() === 'raise') && button.id !== 'voices' && gate.stale(buttonName(button))) return;
  if (ask && button.closest('#ask') && fresh(ask.at)) return;
  const go = () => DO[button.dataset.do]?.(button, at);
  // The head-movement question has to come before the first change to history, or it may never be answered.
  if (top() === 'home' && !busy) withHeadLook(go);
  else go();
}

// With drag switched on, one pinch may arrive as Enter and as a pointer tap too. The gold ring decides:
// a tap never moves it, and waits a moment so an Enter from the same pinch can take its place.
let enterAt = -1e9;
let tap = 0;
document.addEventListener('pointerdown', event => {
  if (event.target.tagName !== 'INPUT') event.preventDefault();     // a pinch never takes the ring away
});
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-do]');
  if (!button) return;
  if (!event.isTrusted) return press(button); // our own Enter, from below
  clearTimeout(tap);
  if (performance.now() - pinchMovedAt < AFTER_MOVE) return;     // the end of a pinch-and-move, not a press
  if (performance.now() - enterAt < SAME_PINCH) return;
  const box = button.getBoundingClientRect();
  const at = event.detail && box.width ? { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height } : undefined;
  tap = setTimeout(() => {
    if ($(SECTION[top()]).contains(button)) press(button, at);
  }, TAP_WAIT);
});

// The paw takes some pinches for itself and keeps them from the listener below, so Enter is noted here first: the tap
// that comes with the same pinch must not press a second thing. The gold ring decides.
addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.repeat) return;
  enterAt = performance.now();
  clearTimeout(tap);
}, true);

// ---------- a pinch, or the start of pinch-and-move ----------
// With your paws up a pinch on the table's buttons waits for the pinch to end: if your arm moves meanwhile, it was a
// grab, and nothing is pressed. (How far the pointer moved is what counts, never where it is.)
const PINCH_MOVE = 14, ENTER_WAIT = 170, ENTER_MAX = 600, AFTER_MOVE = 400;
let pinching = null, pinchMovedAt = -1e9, waiting = null;
function dropWaiting() {
  clearTimeout(waiting?.timer);
  waiting = null;
}
function pressWaiting() {
  const button = waiting?.button;
  dropWaiting();
  if (!button || top() !== 'table' || !usable(button) || pinching?.far > PINCH_MOVE) return;
  if (performance.now() - pinchMovedAt < AFTER_MOVE) return;
  sound.play('click');
  button.click();
}
addEventListener('pointerdown', e => { pinching = { x: e.clientX, y: e.clientY, sx: 0, sy: 0, far: 0 }; }, true);
addEventListener('pointermove', e => {
  if (!pinching) return;
  const dx = e.clientX - pinching.x, dy = e.clientY - pinching.y;
  pinching.x = e.clientX; pinching.y = e.clientY;
  pinching.sx += dx || e.movementX || 0;
  pinching.sy += dy || e.movementY || 0;
  pinching.far = Math.max(pinching.far, Math.hypot(pinching.sx, pinching.sy));
  if (pinching.far > PINCH_MOVE) { pinchMovedAt = performance.now(); dropWaiting(); }
}, true);
for (const type of ['pointerup', 'pointercancel']) {
  addEventListener(type, () => {
    if (pinching?.far > PINCH_MOVE) { pinchMovedAt = performance.now(); dropWaiting(); }
    pinching = null;
  }, true);
}
addEventListener('keyup', e => {
  if (e.key !== 'Enter' || !waiting) return;
  clearTimeout(waiting.timer);
  waiting.timer = setTimeout(pressWaiting, Math.max(0, waiting.at + ENTER_WAIT - performance.now()));
});

// ---------- keys ----------

function moveFocus(list, step) {
  if (!list.length) return;
  const at = list.indexOf(document.activeElement);
  // No wrapping: left from Fold stays on Fold.
  const next = list[at < 0 ? 0 : Math.max(0, Math.min(list.length - 1, at + step))];
  if (next !== document.activeElement) sound.play('click');
  focusOn(next);
}

function arrow(key) {
  const [dx, dy] = ARROWS[key];
  const name = top();
  // the table's row is walked as it is drawn, the voices switch at its left end; the paw's own are not ours to walk
  const buttons = () => [...$(SECTION[name]).querySelectorAll('button, input')].filter(usable)
    .filter(b => !b.closest('.hands-buttons'));

  if (name === 'table' && saying) {                 // the box: down (or Back) puts it away
    if (key === 'ArrowDown') closeSayIt();
    return;
  }

  if (name === 'table' && ask) {                    // a question: left and right change a raise, down is no
    if (key === 'ArrowDown') return answer(false);
    if (ask.kind === 'raise' || (ask.kind === 'allin' && ask.to !== undefined)) {
      const to = stepped(ask.to, dx - dy);
      if (to !== ask.to) {
        sound.play('click');
        ask = { kind: to >= view.options.maxTo ? 'allin' : 'raise', to, at: ask.at };
        drawAsk();
      }
    } else if (dx) moveFocus(buttons(), dx);
    return;
  }

  if (name === 'avatar') {
    if (dy) row = (row + dy + ui.ROWS.length) % ui.ROWS.length;
    else {
      const { key: part, list } = ui.ROWS[row];
      draft[part] = (draft[part] + dx + list.length) % list.length;
      attempt(() => scene?.preview({ ...draft }));
    }
    sound.play('click');
    render();
  } else if (name === 'raise') {
    if (dy > 0) history.back();                // swipe down: back to your three moves
    else moveFocus(buttons().filter(b => b.closest('#row')), dx || dy);
  } else if (name === 'join') {
    const digit = [0, 1, 2, 3].find(i => document.activeElement === $('digit' + i));
    if (dy && digit !== undefined) {
      digits[digit] = (digits[digit] - dy + 10) % 10;
      sound.play('click');
      note('');
      render();
    } else {
      moveFocus(buttons(), dx || dy);
    }
  } else if (name === 'table') {
    // should the ring ever be lost on your turn, the first swipe brings it back to Check or Call
    if (dx && myTurnNow() && !buttons().includes(document.activeElement)) focusOn($('call'));
    else if (dx) moveFocus(buttons(), dx);
    // swipe up: your cards to your eyes; down: lay them down, then your chips, then (checking free) the felt
    else if (pawsUp()) {
      attempt(() => hands.look(dy < 0));
      if (onFelt() !== feltUp) feltChanged();
    }
  } else if (name === 'handtest') {
    if (dx) {                                  // left and right: the hand speed, to try it at once
      const all = Object.keys(SPEEDS);
      prefs.speed = all[Math.max(0, Math.min(all.length - 1, all.indexOf(prefs.speed) + dx))];
      persist();
      sound.play('click');
      htDraw();
    }
  } else if (['settings', 'more', 'emotes'].includes(name)) {
    moveFocus(buttons(), dx || dy * 2);       // two across
  } else {
    moveFocus(buttons(), dx || dy);
  }
}

addEventListener('keydown', event => {
  sound.unlock();
  // In the "Say it" box: Enter belongs to the composer, and once something is written so do the editing keys.
  if (event.target.tagName === 'INPUT') {
    if (event.key === 'Enter') return;
    if (event.target.value && ['Backspace', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  }
  const back = event.key === 'Escape' || event.key === 'Backspace';
  if (!back && event.key !== 'Enter' && !ARROWS[event.key]) return;
  event.preventDefault();
  if (pop || askingLook) return;
  if (back) {
    dropWaiting();
    if (event.repeat) return;
    if (saying && top() === 'table') closeSayIt();
    else if (stack.length > 1) history.back();
    else if (overlay) goHome();
  } else if (event.key === 'Enter') {
    if (event.repeat || top() === 'handtest') return;
    enterAt = performance.now();
    clearTimeout(tap);
    const button = document.activeElement;
    if (button?.tagName === 'BUTTON' && $(SECTION[top()]).contains(button) && !button.disabled) {
      if (top() === 'table' && pawsUp() && button.closest('#row')) {
        if (pinching?.far > PINCH_MOVE || performance.now() - pinchMovedAt < AFTER_MOVE) return;
        dropWaiting();
        waiting = { button, at: performance.now(), timer: setTimeout(pressWaiting, ENTER_MAX) };
        return;
      }
      sound.play('click');
      button.click();
    } else {
      focusDefault();
    }
  } else {
    arrow(event.key);
  }
});

// ---------- time passing ----------

let lastStage = '';
// Your last chip is gone, in a cash game: there is always a new stack, and it is said before the next hand.
function askBroke() {
  if (view.phase !== 'done' || view.format !== 'cash' || view.seats[view.you].chips > 0 || !view.seats[view.you].inHand) return;
  if (brokeAsked === view.handNumber || !handIsOver() || (onTable() && (scene.flat().spot || !scene.caughtUp()))) return;
  brokeAsked = view.handNumber;
  question('broke');
}

setInterval(() => {
  attempt(shareMotion);
  if (document.hidden || !AT_TABLE.has(top())) {
    if (lines[0]) lines[0].until = 0;     // nobody can see the strip: the line's clock stands still
    return;
  }
  const now = performance.now();
  let changed = false;
  bubbles.forEach((b, seat) => { if (b.until < now) { bubbles.delete(seat); changed = true; } });
  if (notice && notice.until < now) { notice = null; changed = true; }
  if (view && runLines()) changed = true;
  // (behind: after an all-in the result comes with nothing else changing, and must be drawn once the cards are down)
  if (view && (shownBoard() !== landed || myTurnNow() !== wasMine || settled() && behind)) changed = true;
  if (view && reckon()) changed = true;
  // the picture has moved on by itself: your cards have landed, or the light is on a winner
  const stage = view && onTable() ? [scene.cardsDown(), handIsOver(), scene.flat().spot?.n, scene.dealing()].join() : '';
  if (stage !== lastStage) { lastStage = stage; changed = true; }
  if (view && !session?.lesson && top() === 'table' && !ask && !saying) askBroke();
  session?.pause?.(ask?.kind === 'broke');
  if (changed) renderTable();
  else tickTable();
  armSignals();                                   // your paws may have put a question up
}, 66);

document.addEventListener('visibilitychange', () => {
  attempt(shareMotion);                   // hidden: stop sending at once
  // The glasses may answer a second Back by putting the app away: come back to Home, the seat still yours.
  if (document.hidden && overlay === 'menu') goHome();
  syncScene();
  armSignals();
  if (!document.hidden && AT_TABLE.has(top())) renderTable();
});

// ---------- Hand test: what the glasses send while you pinch and move ----------
// Every kind of event it might be, shown as it comes, so that a twist, a wheel or an odd key can be found on the real
// device. Nothing is stored or sent. Middle pinch (Back) leaves.
const HT_TYPES = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'wheel', 'keydown',
  'keyup', 'click', 'contextmenu', 'touchstart', 'touchmove', 'touchend', 'gesturestart', 'popstate'];
const ht = { counts: {}, log: [], times: [], path: [[0, 0]], down: false, x: 0, y: 0, lx: 0, ly: 0, far: 0, now: 0, top: 0,
  info: null, last: [], aim: '' };
// What the pinch was aimed at when it began: a button by its words, anything else by its name on the page.
function htAim(el) {
  const button = el.closest?.('button');
  if (button) return `button "${button.textContent.trim().slice(0, 14)}"`;
  return (el.tagName || '?').toLowerCase() + (el.id ? ' #' + el.id : el.classList?.[0] ? ' .' + el.classList[0] : '');
}
function htSee(e) {
  if (top() !== 'handtest') return;
  const t = performance.now(), type = e.type;
  ht.counts[type] = (ht.counts[type] || 0) + 1;
  const pointer = type.startsWith('pointer');
  if (type === 'pointerdown') {
    Object.assign(ht, { down: true, x: 0, y: 0, far: 0, now: 0, top: 0, path: [[0, 0]], last: [[t, 0, 0]], lx: e.clientX, ly: e.clientY,
      aim: `${htAim(e.target)} from ${Math.round(e.clientX)},${Math.round(e.clientY)}` });
    try { e.target.setPointerCapture?.(e.pointerId); } catch (err) { /* a made-up pointer in a test */ }
  }
  if (type === 'pointermove') {
    ht.times.push(t);
    if (ht.down) {
      // as the game counts it: the change in position, or failing that how far it says it moved
      let dx = e.clientX - ht.lx, dy = e.clientY - ht.ly;
      if (!dx && !dy) { dx = e.movementX || 0; dy = e.movementY || 0; }
      ht.lx = e.clientX; ht.ly = e.clientY;
      ht.x += dx; ht.y += dy;
      ht.far = Math.max(ht.far, Math.hypot(ht.x, ht.y));
      ht.path.push([ht.x, ht.y]);
      if (ht.path.length > 600) ht.path.shift();
      ht.last.push([t, ht.x, ht.y]);
      while (ht.last.length > 2 && t - ht.last[1][0] > 80) ht.last.shift();
      const [t0, x0, y0] = ht.last[0];
      ht.now = Math.hypot(ht.x - x0, ht.y - y0) / Math.max(16, t - t0) * 1000;
      ht.top = Math.max(ht.top, ht.now);
    }
  }
  if (type === 'pointerup' || type === 'pointercancel') ht.down = false;
  if (pointer) {
    ht.info = { kind: e.pointerType || '?', buttons: e.buttons,
      x: Math.round(e.clientX), y: Math.round(e.clientY), mx: e.movementX, my: e.movementY, twist: e.twist,
      pressure: e.pressure, primary: e.isPrimary };
  }
  // the list: not every move, or nothing else would be seen
  if (type !== 'pointermove' && type !== 'touchmove') {
    let line = type;
    if (type.startsWith('key')) line += ` "${e.key}"${e.code && e.code !== e.key ? ' ' + e.code : ''}`;
    else if (type === 'wheel') line += ` x ${Math.round(e.deltaX)}  y ${Math.round(e.deltaY)}`;
    else if (pointer) line += ` (${e.pointerType || '?'}, button ${e.button})`;
    ht.log.unshift(line);
    ht.log.length = Math.min(ht.log.length, 5);
  }
  htDraw();
}
for (const type of HT_TYPES) addEventListener(type, htSee, { capture: true, passive: true });

function htDraw() {
  if (top() !== 'handtest') return;
  const t = performance.now();
  while (ht.times.length && t - ht.times[0] > 1000) ht.times.shift();
  let reach = 170;
  try { reach = JSON.parse(localStorage.getItem('lens-holdem-hands'))?.reach || reach; } catch (e) { /* none saved */ }
  const R = reach / SPEEDS[prefs.speed], i = ht.info;
  const way = (v, less, more) => `${v < 0 ? less : more} ${Math.abs(Math.round(v))}`;
  $('htNow').textContent = `${ht.times.length} moves a second${ht.down ? ' · pinched' : ''}\n` +
    `from the start: ${way(ht.x, 'left', 'right')}, ${way(ht.y, 'up', 'down')} · far ${Math.round(ht.far)}\n` +
    `speed ${(ht.now / R).toFixed(1)}, top ${(ht.top / R).toFixed(1)} reaches a second (a throw: 5)\n` +
    (i ? `aimed at ${ht.aim || '-'}, now ${i.x},${i.y}\n` +
      `${i.kind} · move ${i.mx ?? '-'},${i.my ?? '-'} · buttons ${i.buttons} · twist ${i.twist ?? '-'} · pressure ${(i.pressure ?? 0).toFixed(1)}`
      : ' \n ');
  const c = ht.counts;
  $('htCounts').textContent = `down ${c.pointerdown || 0} · move ${c.pointermove || 0} · up ${c.pointerup || 0} · ` +
    `cancel ${c.pointercancel || 0} · keys ${c.keydown || 0} · wheel ${c.wheel || 0}`;
  $('htLog').replaceChildren(...ht.log.map(line => Object.assign(document.createElement('li'), { textContent: line })));
  $('htHint').textContent = `Pinch and move \u00b7 Swipe: speed ${prefs.speed} \u00b7 Middle pinch: back`;
  // the path of the last pinch and move: the start in the middle, drawn smaller if it would leave the pad
  const pad = $('htPad').getContext('2d'), w = 560, h = 190;
  pad.clearRect(0, 0, w, h);
  const scale = Math.min(0.5, ...ht.path.flatMap(([x, y]) => [x ? (w / 2 - 12) / Math.abs(x) : 1, y ? (h / 2 - 12) / Math.abs(y) : 1]));
  const px = ([x, y]) => [w / 2 + x * scale, h / 2 + y * scale];
  pad.strokeStyle = '#8c6a34'; pad.lineWidth = 1;
  pad.beginPath(); pad.moveTo(w / 2, 8); pad.lineTo(w / 2, h - 8); pad.moveTo(8, h / 2); pad.lineTo(w - 8, h / 2); pad.stroke();
  pad.strokeStyle = '#ffc450'; pad.lineWidth = 3; pad.lineJoin = 'round';
  pad.beginPath();
  ht.path.forEach((p, k) => { const [x, y] = px(p); k ? pad.lineTo(x, y) : pad.moveTo(x, y); });
  pad.stroke();
  const [ex, ey] = px(ht.path[ht.path.length - 1]);
  pad.fillStyle = ht.down ? '#2a8a5b' : '#f3ead6';
  pad.beginPath(); pad.arc(ex, ey, 9, 0, Math.PI * 2); pad.fill();
}
setInterval(htDraw, 200);

// ---------- start ----------

// The stage is 600 x 600. A smaller window shrinks it, a larger one only centres it (style.css).
function fit() {
  document.body.style.setProperty('--fit', Math.min(1, innerWidth / 600, innerHeight / 600));
}
addEventListener('resize', fit);
fit();

window.__lens = {
  get view() { return view; },
  get session() { return session; },
  get scene() { return scene; },
  get hands() { return hands; },
  get voice() { return voice; },
  get signals() { return signals; },
  get ask() { return ask; },
  get tutorial() { return tutorial; },
  get real() { return real; },
  loadReal
};

function lessonSeen() {
  try { return !!localStorage.getItem(SEEN); } catch (e) { return false; }
}

// The very first time: the lesson, which ends by offering to make your puppet. It gets pages of its own above Home at
// once, so that Back does not leave the app. (Seen it but no puppet yet: the editor, as the first page of history.)
function welcome() {
  if (stack.length !== 1) return;
  if (!lessonSeen() && !savedSeat()) {
    stack[0] = 'table';
    lessonDue = true;
    guardLesson();                        // at once: Back may be the very first thing done
    if (scene || noHands) return lesson();
  } else if (firstRun) {
    draft = { ...avatar };
    row = 0;
    stack[0] = 'avatar';
  } else return;
  show();
}

// A reload can leave us part way up the history; walk back to the bottom first.
if (history.state?.d > 0) {
  const rewind = { depth: 0, then: () => setTimeout(welcome, 0) };
  pop = rewind;
  history.go(-history.state.d);
  // Never stay deaf to keys if the browser does not answer.
  setTimeout(() => { if (pop === rewind) { pop = null; welcome(); } }, 800);
  show();
} else {
  history.replaceState({ d: 0 }, '');
  show();
  welcome();
}
setTimeout(loadScene, 0);

window.bootDone?.();
