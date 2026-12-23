// Draws the flat parts of the screen. No sessions or navigation here.
import { HEADS, OUTFITS, HATS, GLASSES, TINTS, EMOTES, avatarName } from '../shared/catalog.js';
import { cardCanvas } from './cardface.js';

export const $ = id => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

// Rebuild a box only when what it shows has changed.
function refill(node, key, build) {
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  node.replaceChildren(...build());
}

const cardKey = cards => (cards || []).map(c => `${c.r}.${c.s}`).join(' ');

// The same card face as on the 3D table.
const bigCard = c => cardCanvas(c, 'card');
const smallCard = c => cardCanvas(c, 'mini');

// ---------- avatar editor ----------

export const ROWS = [
  { key: 'head', label: 'Head', list: HEADS },
  { key: 'outfit', label: 'Outfit', list: OUTFITS },
  { key: 'hat', label: 'Hat', list: HATS },
  { key: 'glasses', label: 'Glasses', list: GLASSES },
  { key: 'tint', label: 'Colour', list: TINTS }
];

const NICE = { none: 'None', flatcap: 'Flat cap', tophat: 'Top hat', peacoat: 'Pea coat', knit: 'Knit jumper', duster: 'Duster coat', round: 'Round specs' };
const TINT_NAMES = ['Natural', 'Honey', 'Sage', 'Clay', 'Slate'];
const nice = word => NICE[word] || word[0].toUpperCase() + word.slice(1);

export function drawAvatar(draft, rowIndex, has3d, loading, first) {
  const row = ROWS[rowIndex];
  const value = draft[row.key];
  refill($('tabs'), String(rowIndex), () => ROWS.map((r, i) => el('span', i === rowIndex ? 'on' : '', r.label)));
  const label = $('pickValue');
  if (row.key === 'tint') {
    const dot = el('i', 'swatch');
    dot.style.background = TINTS[value];
    label.replaceChildren(dot, document.createTextNode(TINT_NAMES[value] || 'Colour ' + (value + 1)));
  } else {
    label.textContent = nice(row.list[value]);
  }
  $('pickCount').textContent = `${value + 1} / ${row.list.length}`;
  // the very first time, say what this screen is for
  $('avatarName').textContent = first ? 'Make your puppet' : avatarName(draft);
  setText($('noPuppet'), loading ? 'Making your puppet…' : 'The puppet preview is not available.');
  $('noPuppet').classList.toggle('hidden', has3d);
}

// ---------- join code ----------

export function drawDigits(digits) {
  digits.forEach((d, i) => setText($('digit' + i).querySelector('b'), String(d)));
}

// ---------- table ----------

// One name plate for each of the others, however many seats the table has.
const tags = new Map();

function tagFor(seat) {
  let tag = tags.get(seat);
  if (!tag) {
    const root = el('div', 'tag hidden');
    const bubble = el('div', 'bubble hidden');
    const head = el('div', 'thead');
    const name = el('span', 'tname');
    const chips = el('span', 'tchips');
    head.append(name, chips);
    const line = el('div', 'tline');
    const bot = el('span', 'tbot', 'computer');
    const role = el('span', 'trole');
    line.append(bot, role);
    const note = el('div', 'tnote');
    root.append(bubble, head, line, note);
    $('tags').append(root);
    tag = { root, bubble, name, chips, bot, role, note };
    tags.set(seat, tag);
  }
  return tag;
}

export function resetTable() {
  tags.forEach(t => t.root.remove());
  tags.clear();
  for (const id of ['pot', 'status', 'myChips', 'myLast']) $(id).textContent = '';
  for (const id of ['hole', 'board']) { $(id).replaceChildren(); $(id).dataset.key = ''; }
  $('status').style.top = '';
  $('timer').classList.add('hidden');
}

// Who has the blinds this hand, -1 for nobody: the view says, or failing that the blind events do.
export function blindSeats(view) {
  let sb = view.sbSeat ?? view.smallBlindSeat, bb = view.bbSeat ?? view.bigBlindSeat;
  if (sb === undefined || bb === undefined) {
    const events = view.events || [];
    const hand = events.slice(events.map(e => e.type).lastIndexOf('hand') + 1);
    const posted = kind => hand.find(e => e.type === 'blind' && e.kind === kind)?.seat ?? -1;
    sb ??= posted('small');
    bb ??= posted('big');
  }
  // a chair that was not dealt in has no button in front of it
  const held = seat => view.phase !== 'waiting' && view.seats[seat]?.inHand ? seat : -1;
  return { sb: held(sb), bb: held(bb) };
}

// 'Dealer', 'Small blind', 'Big blind': what this seat is in this hand, or ''.
export function roleWords(view, seat) {
  const { sb, bb } = blindSeats(view);
  return [seat === view.dealer && 'Dealer', seat === sb && 'Small blind', seat === bb && 'Big blind']
    .filter(Boolean).join(' · ');
}

const winners = view => new Set(view.phase === 'done' && view.result ? view.result.seats : []);

// A table of five or more others is crowded: there a plate is one short line, unless that player is to act, made
// the last move, is all in, or has cards to show.
export function drawTags(view, emotes, lastMover) {
  const won = winners(view);
  const crowded = view.seats.length > 4;
  view.seats.forEach(s => {
    const tag = tagFor(s.seat);
    if (s.seat === view.you || !s.name) { tag.root.classList.add('hidden'); tag.gone = true; return; }
    tag.gone = false;
    tag.root.classList.remove('hidden');
    tag.root.classList.toggle('turn', view.turn === s.seat);
    tag.root.classList.toggle('win', won.has(s.seat));
    tag.root.classList.toggle('out', !won.has(s.seat) && (s.folded || !s.inHand));
    const shown = s.cards && s.cards.length && (!s.folded || s.shown);
    const full = !crowded || view.turn === s.seat || lastMover === s.seat || s.allIn || shown || won.has(s.seat);
    tag.rank = view.turn === s.seat ? 3 : lastMover === s.seat || shown || won.has(s.seat) ? 2 : 1;
    tag.root.classList.toggle('crowded', crowded);
    tag.root.classList.toggle('brief', !full);
    tag.root.classList.toggle('cards', !!shown);
    setText(tag.name, s.name.split(' ').pop());       // 'Professor Quill' is 'Quill' on a plate
    setText(tag.role, roleWords(view, s.seat));
    tag.bot.classList.toggle('hidden', !s.bot);                        // who is a computer, always to be seen
    setText(tag.chips, String(s.chips));
    refill(tag.note, shown ? 'c' + cardKey(s.cards) : 't' + noteFor(view, s), () =>
      shown ? s.cards.map(smallCard) : [document.createTextNode(noteFor(view, s))]);
    const said = emotes.get(s.seat);
    tag.bubble.classList.toggle('hidden', said === undefined);
    if (said !== undefined) setText(tag.bubble, EMOTES[said] || '');
  });
}

function noteFor(view, s) {
  if (!s.inHand && view.phase !== 'waiting') return 'Waiting';
  if (s.folded) return 'Fold';
  if (s.allIn) return s.bet ? `All in ${s.bet}` : 'All in';
  if (s.last === 'Blind') return '';               // the plate already says which blind
  if (s.last === 'Check') return s.last;           // a check costs nothing, whatever is already in front of them
  if (!s.bet || /\d/.test(s.last)) return s.last; // 'Raise 60' already has its number
  return `${s.last || 'Bet'} ${s.bet}`;
}

const STATUS_TOP = 66;
const LOWEST = 328;                 // the shared cards begin here
const LOWEST_CARDS = 306;           // a plate with cards on it stays clear of the cards lying in front of that player
const GAP = 4;                      // room between plates, and for the dealer button on a corner

const overlaps = (x, y, w, h, o) => x < o.x + o.w + GAP && o.x < x + w + GAP && y < o.y + o.h + GAP && o.y < y + h + GAP;

// Steps away from where a plate wants to be, cheapest first. Going up costs most: the faces are up there.
const STEPS = [];
for (let dx = -450; dx <= 450; dx += 6) for (let dy = -324; dy <= 168; dy += 6) STEPS.push([dx, dy]);
const cost = ([dx, dy]) => Math.abs(dx) + (dy < 0 ? -3 * dy : dy);
STEPS.sort((a, b) => cost(a) - cost(b));

// The nearest free place to where a plate wants to be.
function freeSpot(x, y, w, h, lowest, taken) {
  const inside = (px, py) => [Math.max(2, Math.min(592 - w, px)), Math.max(2, Math.min(lowest - h, py))];
  for (const [dx, dy] of STEPS) {
    const [px, py] = inside(x + dx, y + dy);
    if (!taken.some(o => overlaps(px, py, w, h, o))) return [px, py];
  }
  return inside(x, y);
}

// Each plate stands on its player's spot on the 3D table (labels from scene.labels()), and steps aside rather than
// cover another plate or the status line. Without the 3D table they stand in rows along the top, in seat order,
// and the status line goes under them.
export function placeTags(view, labels) {
  const n = view.seats.length;
  const rel = seat => (seat - view.you + n) % n;
  const spots = new Map((labels || []).map(l => [l.seat, l]));
  const list = view.seats.map(s => ({ seat: s.seat, tag: tags.get(s.seat) })).filter(x => x.tag && !x.tag.gone)
    .sort((a, b) => b.tag.rank - a.tag.rank || rel(a.seat) - rel(b.seat));
  const status = $('status');
  const taken = [];
  if (spots.size && status.offsetWidth) {
    taken.push({ x: 300 - status.offsetWidth / 2, y: STATUS_TOP, w: status.offsetWidth, h: status.offsetHeight });
  }
  const perRow = n > 4 ? Math.ceil((n - 1) / 2) : 3;
  const rowHeight = Math.max(0, ...list.map(x => x.tag.root.offsetHeight)) + GAP;
  let rows = 0;
  list.forEach(({ seat, tag }) => {
    const w = tag.root.offsetWidth, h = tag.root.offsetHeight;
    const spot = spots.get(seat);
    const i = rel(seat) - 1;
    const x = (spot ? spot.x : (i % perRow + 0.5) * 600 / perRow) - w / 2;
    const y = spot ? spot.y - h / 2 : 2 + Math.floor(i / perRow) * rowHeight;
    const [px, py] = freeSpot(x, y, w, h, tag.root.classList.contains('cards') ? LOWEST_CARDS : LOWEST, taken);
    taken.push({ x: px, y: py, w, h });
    if (!spot) rows = Math.max(rows, py + h);
    const move = `translate(${Math.round(px)}px, ${Math.round(py)}px)`;
    if (tag.root.style.transform !== move) tag.root.style.transform = move;
  });
  const top = rows + 2 > STATUS_TOP ? Math.round(rows + 2) + 'px' : '';
  if (status.style.top !== top) status.style.top = top;
}

export function drawBoard(view, has3d) {
  const box = $('board');
  box.classList.toggle('hidden', has3d);
  if (has3d) return;
  refill(box, 'b' + cardKey(view.board), () => {
    const list = [];
    for (let i = 0; i < 5; i++) list.push(view.board[i] ? bigCard(view.board[i]) : el('div', 'card slot'));
    return list;
  });
}

export function drawMine(view, said) {
  const me = view.seats[view.you];
  const won = winners(view).has(view.you);
  refill($('hole'), 'h' + cardKey(me.cards), () => (me.cards || []).map(bigCard));
  $('hole').classList.toggle('out', !!me.folded && !me.shown);
  setText($('myChips'), String(me.chips));
  $('mine').classList.toggle('win', won);
  const role = roleWords(view, view.you);          // your name plate is your chip count
  setText($('myDealer'), role);
  $('myDealer').className = role ? 'role' : 'role hidden';
  // only what you say: a box repeating your last move looked like a button
  setText($('myLast'), said !== undefined ? `"${EMOTES[said]}"` : '');
}

const RANK_WORDS = { 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace' };
const many = r => (RANK_WORDS[r] || r) + 's';

// Your best hand in words: 'pair of 2s', 'two pair, Kings and 4s', 'a flush'. name is poker.js's handName.
export function handWords(score, name) {
  const [kind, a, b] = score;
  if (kind === 0) return `${RANK_WORDS[a] || a} high`;
  if (kind === 1) return `pair of ${many(a)}`;
  if (kind === 2) return `two pair, ${many(a)} and ${many(b)}`;
  if (kind === 3) return `three ${many(a)}`;
  if (kind === 7) return `four ${many(a)}`;
  return 'a ' + name.toLowerCase();
}

// Up to two lines: whose turn (and what it costs you), then what you have.
export function statusLine(view, hand, { late = false, code = '' } = {}) {
  const me = view.seats[view.you];
  const { sb, bb } = blindSeats(view);
  const blind = view.you === sb ? 'small blind' : view.you === bb ? 'big blind' : '';
  // before the flop there is no hand to name yet: say which blind you are
  const own = hand ? `\nYou have: ${hand}`
    : blind && !view.board.length && !me.folded ? `\nYou are the ${blind}` : '';
  const table = code ? `\nTable ${code}` : '';
  if (view.phase === 'done' && view.result) {
    const r = view.result;
    const names = r.seats.map(seat => seat === view.you ? 'You' : view.seats[seat].name);
    if (!names.length) return 'Hand over' + table;
    const verb = names.length > 1 ? 'split' : names[0] === 'You' ? 'win' : 'wins';
    // a big table can split a pot many ways: count rather than list them
    const who = names.length <= 2 ? names.join(' & ')
      : names.includes('You') ? `You and ${names.length - 1} others` : `${names.length} players`;
    return `${who} ${verb} ${r.pot}${r.hand ? ' · ' + r.hand : ''}${table}`;
  }
  if (view.phase === 'waiting') return 'Waiting for the next hand' + table;
  if (!me.inHand) return 'You play from the next hand' + table;
  if (view.turn === view.you) {
    const need = view.options?.need || 0;
    const costs = !need ? 'check or bet' : need >= me.chips ? `${me.chips} to go all in` : `${need} to call`;
    return `${late ? '10 seconds left' : 'Your turn'} · ${costs}${own}`;
  }
  if (me.folded) return 'You folded';
  const other = view.turn >= 0 && view.seats[view.turn]?.name;
  if (other) return `${other}'s turn${own}`;
  return hand ? `You have: ${hand}` : own.slice(1) || `Small blind ${view.smallBlind} · Big blind ${view.bigBlind}`;
}

// live: it is our turn and a press would count. The labels keep the real price even while locked.
export function drawActions(view, live) {
  const o = view.options;
  const chips = view.seats[view.you].chips;
  const call = !o || !o.need ? ['Check', ''] : o.need >= chips ? ['All in', o.need] : ['Call', o.need];
  const set = (button, label, amount, off) => {
    refill(button, `${label}|${amount}`, () =>
      amount === '' ? [document.createTextNode(label)] : [document.createTextNode(label), el('small', '', String(amount))]);
    button.disabled = off;
  };
  set($('fold'), 'Fold', '', !live);
  set($('call'), call[0], call[1], !live);
  set($('raise'), 'Raise', '', !live || !o.canRaise);
}

export function drawRaise(amount, options) {
  const allIn = amount >= options.maxTo;
  refill($('raiseSet'), `${allIn}|${amount}`, () =>
    [document.createTextNode(allIn ? 'All in' : 'Raise to'), el('small', '', String(amount))]);
  $('less').classList.toggle('end', amount <= options.minTo);
  $('more').classList.toggle('end', allIn);
}

export function drawTimer(leftMs, mine) {
  const bar = $('timer');
  const show = leftMs > 0;
  bar.classList.toggle('hidden', !show);
  if (!show) return;
  bar.classList.toggle('mine', mine);
  bar.classList.toggle('late', leftMs <= 10000);
  bar.firstElementChild.style.width = Math.min(100, leftMs / 300) + '%';
}
