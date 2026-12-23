// Screens and controls. Arrows move, Enter picks, Back (history) leaves a screen.
import { EMOTES, cleanAvatar, randomAvatar } from '../shared/catalog.js';
import { createSession } from './session.js';
import * as ui from './ui.js';

const { $ } = ui;
const STORE = 'lens-holdem-3d';
const SECTION = {
  home: 'home', friends: 'friends', size: 'size', code: 'code', join: 'joinScreen', avatar: 'avatar', settings: 'settings',
  table: 'table', raise: 'table', menu: 'menu', emotes: 'emotes', gone: 'gone'
};
const AT_TABLE = new Set(['table', 'raise', 'menu', 'emotes', 'gone']);
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const SPEEDS = { slow: 0.7, normal: 1, fast: 1.45 };      // hand speed: how much a drag counts for
const WARN_MS = 10000;     // the warning sound, when this much of your turn is left
const DEAL_MS = 8000;      // the longest the words wait for the table to lay the shared cards out
const ASK_MS = 20000;      // longest wait for an answer to the head-movement question
const SAME_PINCH = 350;    // an Enter and a pointer tap this close together are one pinch
const TAP_WAIT = 200;      // a pointer tap waits this long for an Enter to take its place

// ---------- saved choices ----------

function load() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; }
}
const saved = load();
const prefs = {
  sound: saved.sound !== false, head: saved.head !== false,
  controls: saved.controls === 'buttons' ? 'buttons' : 'hands',
  speed: saved.speed in SPEEDS ? saved.speed : 'normal', hints: saved.hints !== false,
  seats: saved.seats === 9 ? 9 : 6           // the table size chosen last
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
let lastMover = -1;           // the seat that made the latest move: its name plate says what it did
let warned = 0;               // the turn deadline we have already warned about
let landed = 0;               // shared cards the words are written for
let boardCount = 0, boardAt = 0;
let job = 0;                  // raised to drop an older connection attempt
let busy = false;
let askingLook = false;
let lookAsked = false;
let raiseTo = 0;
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
for (const name of ['unlock', 'setEnabled', 'play', 'say', 'ambient', 'dealer']) {
  sound[name] = (...args) => { try { return audio?.[name]?.(...args); } catch (e) { return undefined; } };
}
const audioReady = import('./audio.js')
  .then(m => {
    audio = m.audio || m.default || m;
    sound.setEnabled(prefs.sound);
    ambient = false;
    syncAmbient();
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
    scene = await table.createScene($('gl'), { avatarModule: puppets, audio: sound });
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
}

function makeHands(paws, puppets) {
  if (!paws || !puppets.buildHand) return null;
  return paws.createHands({
    scene, buildHand: puppets.buildHand, hud: $('table'), sound,
    act: choice => move(choice),
    show: () => session ? session.show() : false,
    live: () => !!session && !lost && !sent,
    muted: () => !prefs.sound,
    canExtend: () => !!session?.time && !!view?.options?.canTime,
    extend: () => session?.time?.(),
    hold: () => session?.hold?.(4000),
    onReady: pawsReady
  });
}

// Your paws are there (or cannot be made): swap the buttons for them.
function pawsReady(ok) {
  if (!ok) noHands = true;
  if (top() === 'raise' && pawsUp()) return popTo(stack.length - 2);
  syncScene();
  render();
  focusDefault();
}

// Hands or buttons: who works the table.
function syncHands() {
  const name = top();
  attempt(() => {
    scene.you.hidden = !pawsUp();           // with buttons the big flat cards show, so not the 3D pair too
    scene.you.touch();
    if (!hands) return;
    hands.setSpeed(SPEEDS[prefs.speed]);
    hands.setHints(prefs.hints);
    hands.setEnabled(wantHands() && AT_TABLE.has(name));
    if (view) hands.setView(view);
    hands.setActive(name === 'table' && !document.hidden && hands.ready());
  });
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

let ambient = false;
function syncAmbient() {
  const want = AT_TABLE.has(top()) && !document.hidden;
  if (want === ambient) return;
  ambient = want;
  sound.ambient(want);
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
    return;
  }
  userBack(depth);
});

// The system's Back. Nothing is ever pushed while handling it: entries are only added when a key is pressed.
function userBack(depth) {
  const from = top();
  forgetPending();
  askingLook = false;
  if (stack.length === 1) return overlay ? goHome() : undefined;
  stack.length = Math.max(1, Math.min(depth + 1, stack.length - 1));
  // leaving the table's entry shows the table menu, drawn over it
  if (from === 'table' || from === 'emotes') { overlay = 'menu'; delete focusMemory.menu; }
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
  if (name === 'table' || name === 'raise') {
    $('actions').classList.toggle('hidden', name === 'raise');
    $('raiser').classList.toggle('hidden', name !== 'raise');
  }
  syncScene();
  syncAmbient();
  render();
  focusDefault();
}

function usable(button) {
  return button && !button.disabled && button.getClientRects().length > 0;
}

function focusOn(button) {
  button?.focus({ preventScroll: true });
}

function focusDefault() {
  const name = top();
  const box = $(SECTION[name]);
  if (name === 'table') {
    if (live() && !pawsUp()) focusOn($('call'));
    else document.activeElement?.blur();
    return;
  }
  const remembered = focusMemory[name];
  if (remembered && box.contains(remembered) && usable(remembered)) return focusOn(remembered);
  if (name === 'raise') return focusOn($('raiseSet'));
  focusOn([...box.querySelectorAll('button')].find(usable));
}

document.addEventListener('focusin', event => {
  if ($(SECTION[top()]).contains(event.target)) focusMemory[top()] = event.target;
});

// Writes to the message line of the screen being shown.
function note(text, bad) {
  const line = $(SECTION[top()]).querySelector('[data-note]');
  if (!line) return;
  line.textContent = text || (top() === 'home' ? 'Play chips only · build 2' : '');
  line.classList.toggle('bad', !!bad);
}

function render() {
  const name = top();
  if (name === 'join') ui.drawDigits(digits);
  if (name === 'avatar') ui.drawAvatar(draft, row, !!scene, loading(), firstRun && stack.length === 1);
  if (name === 'home') {
    // you went Home without leaving your table, or the page was reloaded while you had a seat
    const seated = !!session || !!savedSeat();
    $('home').classList.toggle('seated', seated);
    $('returnButton').classList.toggle('hidden', !seated);
    $('returnButton').textContent = session ? 'Return to table' : 'Back to my table';
    const line = $('home').querySelector('[data-note]');
    if (line.textContent === (seated ? 'Play chips only · build 2' : '')) line.textContent = seated ? '' : 'Play chips only · build 2';
  }
  if (name === 'menu') $('menuCode').textContent = tableCode() ? 'Table ' + tableCode() : '';
  if (name === 'code') $('bigCode').textContent = session?.code || '';
  if (name === 'settings') {
    $('soundButton').textContent = 'Sound: ' + (prefs.sound ? 'On' : 'Off');
    $('headButton').textContent = 'Head look: ' + (prefs.head ? 'On' : 'Off');
    $('controlsButton').textContent = 'Controls: ' + (prefs.controls === 'hands' ? 'Hands' : 'Buttons');
    $('speedButton').textContent = 'Hand speed: ' + prefs.speed[0].toUpperCase() + prefs.speed.slice(1);
    $('hintsButton').textContent = 'Hints: ' + (prefs.hints ? 'On' : 'Off');
  }
  if (name === 'gone') $('goneText').textContent = 'You lost your seat at this table, maybe from being away too long.';
  if (AT_TABLE.has(name)) renderTable();
}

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
}

function detach() {
  if (session?.ticket) keepSeat(null);       // leaving for good
  session?.leave();
  session = null;
  view = null;
  lost = sent = movedMyself = false;
  notice = null;
  lastMover = -1;
  warned = landed = boardCount = myDeadline = 0;
  lastEvent = -1;
  bubbles.clear();
  attempt(() => hands?.reset());
  ui.resetTable();
  $('net').classList.add('hidden');
}

// The head-motion question must be asked from the Enter press, with no history change until it answers.
function withHeadLook(then) {
  if (busy || askingLook) return;
  if (!prefs.head || !look || lookAsked) return then();
  askingLook = true;
  const mine = job;
  let answer;
  try { answer = look.request(); } catch (e) { answer = false; }
  note('Allow head movement to look around');
  const done = allowed => {
    if (mine !== job || !askingLook) return;
    clearTimeout(giveUp);
    askingLook = false;
    lookAsked = true;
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

// ---------- the table ----------

const live = () => !!view && !!session && !lost && !sent && view.turn === view.you && !!view.options;

const tableCode = () => view && session && session.mode !== 'practice' && view.public === false ? view.code : '';

// How many shared cards are face up on the 3D table: the words about them wait for that.
function shownBoard() {
  const all = view.board.length;
  if (all !== boardCount) { boardCount = all; boardAt = performance.now(); }
  if (!scene || sceneMode !== 'table' || performance.now() - boardAt > DEAL_MS) return all;
  return Math.min(all, scene.boardShown());
}

function myHandWords(cards) {
  const me = view.seats[view.you];
  if (!poker || me.folded || !me.cards || cards < 3) return '';
  try {
    const score = poker.best([...me.cards, ...view.board.slice(0, cards)]);
    return ui.handWords(score, poker.handName(score));
  } catch (e) { return ''; }
}

const timeLeft = () => view.deadline && view.turn >= 0 ? view.deadline - view.now - (performance.now() - viewAt) : 0;

function statusText() {
  if (loading() && !live()) return 'Setting the table…';
  const mine = view.turn === view.you;
  if (view.phase === 'done' && landed < view.board.length) return 'Dealing…';
  const words = ui.statusLine(view, myHandWords(landed), {
    late: mine && timeLeft() > 0 && timeLeft() <= WARN_MS, code: tableCode()
  });
  if (!notice || mine) return words;
  if (view.phase !== 'done') return notice.text;
  return notice.urgent ? `${notice.text}\n${words.split('\n')[0]}` : words;
}

function renderTable() {
  if (!view) {
    $('status').textContent = 'Sitting down…';
    for (const id of ['fold', 'call', 'raise']) $(id).disabled = true;
    return;
  }
  const mySaid = bubbles.get(view.you)?.emote;
  const said = new Map([...bubbles].map(([seat, b]) => [seat, b.emote]));
  ui.drawTags(view, said, lastMover);
  ui.drawBoard(view, !!scene);
  ui.drawMine(view, mySaid);
  const pot = view.phase === 'done' && view.result ? view.result.pot : view.pot;
  // with hands, cards turned up at the end lie where this label sits, and the status line already says the pot
  $('pot').textContent = pot && !(pawsUp() && view.phase === 'done') ? 'Pot ' + pot : '';
  landed = shownBoard();
  $('status').textContent = statusText();
  if (top() === 'menu') $('menuCode').textContent = tableCode() ? 'Table ' + tableCode() : '';
  ui.drawActions(view, live());
  if (!live() && $('actions').contains(document.activeElement)) document.activeElement.blur();
  if (top() === 'raise' && view.options) ui.drawRaise(raiseTo, view.options);
  tickTable();
}

function tickTable() {
  if (!view) return;
  let spots = null;
  if (scene && sceneMode === 'table') attempt(() => { spots = scene.labels(); });
  ui.placeTags(view, spots);
  const left = timeLeft(), mine = view.turn === view.you;
  ui.drawTimer(left, mine);
  if (mine && left > 0 && left <= WARN_MS && warned !== view.deadline) {
    warned = view.deadline;
    sound.play('turn');                       // twice, so it is not taken for the start of the turn
    setTimeout(() => sound.play('turn'), 260);
    renderTable();
  }
}

function onView(next) {
  const first = !view;
  const wasLive = live();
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
  if (sceneMode === 'table') attempt(() => scene.setView(view));
  if (hands) attempt(() => hands.setView(view));
  if (!AT_TABLE.has(top())) return;
  const nowLive = live();
  if (view.turn === view.you && view.deadline) myDeadline = view.deadline;
  if (nowLive && !wasLive) {
    turnAt = performance.now();
    movedMyself = false;
    notice = null;
    if (!scene) sound.play('turn'); // the 3D table plays the game sounds; without it, at least this one
  }
  // the server deals nothing until the maker of a table sits down: say so again if the first time was lost
  if (view.waitingForHost && session.mode === 'create' && top() === 'table') session.sit?.();
  if (top() === 'raise' && !nowLive && !pop) return popTo(stack.length - 2);
  renderTable();
  if (nowLive && !wasLive && top() === 'table' && !pawsUp()) focusOn($('call'));
}

// What you just did, in words. If you did nothing, the clock did it for you.
function onEvent(event) {
  if (event.type === 'emote') bubbles.set(event.seat, { emote: event.emote, until: performance.now() + 3500 });
  if (event.type === 'hand') lastMover = -1;
  if (['fold', 'check', 'bet'].includes(event.type)) lastMover = event.seat;
  if (event.seat !== view.you || !['fold', 'check', 'bet'].includes(event.type)) return;
  const did = event.type === 'fold' ? 'folded' : event.type === 'check' ? 'checked'
    : event.move === 'call' ? `called ${event.amount}` : event.move === 'raise' ? `raised to ${event.bet}`
      : `went all in: ${event.bet}`;
  const clock = !movedMyself && myDeadline > 0 && view.now >= myDeadline - 500;
  notice = clock ? { text: `Time ran out: you ${did}`, until: performance.now() + 5000, urgent: true }
    : { text: 'You ' + did, until: performance.now() + 2500 };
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
  renderTable();
  return session.act(choice).then(done => {
    if (!done) movedMyself = false;
    if (!done && sent) {
      sent = false;
      renderTable();
    }
    return done;
  });
}

function stepRaise(direction) {
  const options = view?.options;
  if (!options) return;
  const big = view.bigBlind;
  const step = big * (raiseTo >= big * 15 ? 5 : raiseTo >= big * 6 ? 2 : 1);
  const next = Math.max(options.minTo, Math.min(options.maxTo, raiseTo + direction * step));
  if (next !== raiseTo) sound.play('click');
  raiseTo = next;
  ui.drawRaise(raiseTo, options);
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

// Six or nine players: asked before practice, a quick match or a new table.
function askSize(mode) {
  // This release has one table size (4), so the question is skipped.
  sizeFor = mode;
  if (mode === 'create') push('size');
  DO.size();
}

const DO = {
  quick: () => askSize('quick'),
  practice: () => askSize('practice'),
  size: () => {
    const seats = undefined;
    if (sizeFor !== 'create') return withHeadLook(() => sit({ mode: sizeFor, seats }));
    withHeadLook(() => connect(() => createSession({ mode: 'create', avatar, seats }), () => {
      stack[stack.length - 1] = 'code';       // the question's entry becomes the code page's
      history.replaceState({ d: stack.length - 1 }, '');
      show();
    }));
  },
  friends: () => push('friends'),
  settings: () => push('settings'),
  avatar: () => { draft = { ...avatar }; row = 0; push('avatar'); },
  save: () => {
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
    if (kept) connect(() => createSession({ ...kept, kind: kept.mode, mode: 'resume', avatar }), toTable, true);
  },
  join: () => push('join'),
  enter: () => withHeadLook(() => sit({ mode: 'join', code: digits.join('') })),
  sound: () => { prefs.sound = !prefs.sound; sound.setEnabled(prefs.sound); persist(); render(); },
  head: () => {
    prefs.head = !prefs.head;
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
  speed: () => {
    const all = Object.keys(SPEEDS);
    prefs.speed = all[(all.indexOf(prefs.speed) + 1) % all.length];
    persist();
    syncScene();
    render();
  },
  hints: () => { prefs.hints = !prefs.hints; persist(); syncScene(); render(); },
  fold: () => move({ type: 'fold' }),
  call: () => move({ type: 'call' }),
  raise: () => {
    if (!live() || justTurned() || !view.options.canRaise) return;
    raiseTo = view.options.minTo;
    push('raise');
  },
  confirm: () => {
    const to = raiseTo;
    popTo(stack.length - 2, () => move({ type: 'raise', to }));
  },
  resume: toSeat,
  say: () => push('emotes'),
  emote: button => {
    session?.emote(Number(button.dataset.i));
    stack[stack.length - 1] = 'table';        // the emotes' entry becomes the table's again
    history.replaceState({ d: stack.length - 1 }, '');
    show();
  },
  leave: () => {
    overlay = null;
    detach();
    popTo(0);
  },
  rejoin
};

function press(button) {
  if (button.disabled || pop || askingLook) return;
  const go = () => DO[button.dataset.do]?.(button);
  // The head-movement question has to come before the first change to history, or it may never be answered.
  if (top() === 'home' && !busy) withHeadLook(go);
  else go();
}

// With drag switched on, one pinch may arrive as Enter and as a pointer tap too. The gold ring decides:
// a tap never moves it, and waits a moment so an Enter from the same pinch can take its place.
let enterAt = -1e9;
let tap = 0;
document.addEventListener('pointerdown', event => {
  if (event.target.closest?.('button')) event.preventDefault();
});
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-do]');
  if (!button) return;
  if (!event.isTrusted) return press(button); // our own Enter, from below
  clearTimeout(tap);
  if (performance.now() - enterAt < SAME_PINCH) return;
  tap = setTimeout(() => {
    if ($(SECTION[top()]).contains(button)) press(button);
  }, TAP_WAIT);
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
  const buttons = () => [...$(SECTION[name]).querySelectorAll('button')].filter(usable);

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
    stepRaise(dx - dy);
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
    if (dx) moveFocus(buttons(), dx);
  } else if (name === 'settings') {
    moveFocus(buttons(), dx || dy * 2);       // two across
  } else {
    moveFocus(buttons(), dx || dy);
  }
}

addEventListener('keydown', event => {
  sound.unlock();
  const back = event.key === 'Escape' || event.key === 'Backspace';
  if (!back && event.key !== 'Enter' && !ARROWS[event.key]) return;
  event.preventDefault();
  if (pop || askingLook) return;
  if (back) {
    if (event.repeat) return;
    if (stack.length > 1) history.back();
    else if (overlay) goHome();
  } else if (event.key === 'Enter') {
    if (event.repeat) return;
    enterAt = performance.now();
    clearTimeout(tap);
    const button = document.activeElement;
    if (button?.tagName === 'BUTTON' && $(SECTION[top()]).contains(button) && !button.disabled) {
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

setInterval(() => {
  if (document.hidden || !AT_TABLE.has(top())) return;
  const now = performance.now();
  let changed = false;
  bubbles.forEach((b, seat) => { if (b.until < now) { bubbles.delete(seat); changed = true; } });
  if (notice && notice.until < now) { notice = null; changed = true; }
  if (view && shownBoard() !== landed) changed = true;
  if (changed) renderTable();
  else tickTable();
}, 66);

document.addEventListener('visibilitychange', () => {
  // The glasses may answer a second Back by putting the app away: come back to Home, the seat still yours.
  if (document.hidden && overlay === 'menu') goHome();
  syncScene();
  syncAmbient();
  if (!document.hidden && AT_TABLE.has(top())) renderTable();
});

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
  get hands() { return hands; }
};

// The very first time, start by making your puppet. The editor is then the first page of history, not a step
// on top of Home: nothing may change history before the head-movement question has been asked.
function welcome() {
  if (!firstRun || stack.length !== 1) return;
  draft = { ...avatar };
  row = 0;
  stack[0] = 'avatar';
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
