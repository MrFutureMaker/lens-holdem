// Draws the flat parts of the screen. No sessions or navigation here.
import { HEADS, OUTFITS, HATS, GLASSES, TINTS, EMOTES, avatarName } from '../shared/catalog.js';
import { cardCanvas } from './cardface.js';
import { BET_PLATE, PRICE_PLATE } from './tableshape.js';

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
    const top = el('div', 'ttop');
    const bot = el('i', 'tbot');            // a little screen: a computer player
    const name = el('span', 'tname');
    const pick = el('i', 'tpick hidden', 'Pick');   // your guess at who wins
    top.append(bot, pick, name);
    const low = el('div', 'tlow');
    const chips = el('span', 'tchips');
    const cards = el('span', 'tcards');
    low.append(chips, cards);
    const role = el('span', 'role hidden');   // 'Dealer', 'Small blind', 'Big blind': a third line
    role.style.lineHeight = '14px';
    const bar = el('i', 'tbar hidden');       // the time the player to act has left
    root.append(top, low, role, bar);
    $('tags').append(root);
    tag = { root, bot, pick, name, chips, role, cards, bar };
    tags.set(seat, tag);
  }
  return tag;
}

export function resetTable() {
  tags.forEach(t => t.root.remove());
  tags.clear();
  for (const id of ['pot', 'status', 'myChips', 'myLast', 'level', 'purseChips', 'purseChange']) if ($(id)) $(id).textContent = '';
  if ($('purseChips')) delete $('purseChips').dataset.n;      // a new table: no change to tell of
  $('purseChange')?.classList.add('hidden');
  for (const id of ['champ', 'away', 'myDealer', 'handName', 'price', 'street', 'spot']) $(id).classList.add('hidden');
  drawBets([]);
  drawSpot(null);
  potShown = 0;
  $('table').classList.remove('away', 'champion');
  for (const id of ['hole', 'board']) { $(id).replaceChildren(); $(id).dataset.key = ''; }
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

// 'D', 'SB', 'BB', as on the buttons on the felt: what this seat is in this hand, or ''.
export function roleMark(view, seat) {
  const { sb, bb } = blindSeats(view);
  return [seat === view.dealer && 'D', seat === sb && 'SB', seat === bb && 'BB'].filter(Boolean).join(' ');
}

const ROLE_WORDS = { D: 'Dealer', SB: 'Small blind', BB: 'Big blind' };

// The same, in words. data-role picks the colour (css/ui-theme.css). Heads up the dealer is the small blind too:
// at a size that can be read a plate has room for one of the words only, so it says 'Dealer'.
function drawRole(node, view, seat, show = true, plate = true) {
  const marks = show ? roleMark(view, seat).split(' ').filter(Boolean) : [];
  const words = (plate ? marks.slice(0, 1) : marks).map(mark => ROLE_WORDS[mark]).join(' \u00b7 ');
  setText(node, words);
  node.dataset.role = marks[0] || '';
  node.classList.toggle('hidden', !marks.length);
  return marks.length > 0;
}

// Long hand names are said shorter on a plate, which is narrow.
const PLATE_HAND = { 'Three of a kind': '3 of a kind', 'Four of a kind': '4 of a kind' };

// A word too wide for its plate is drawn smaller until it fits: fonts differ from one device to the next.
// room: pixels it may take (left out: the box the plate already gives it, where it would be cut short).
// most: a size it starts no bigger than.
export function fitWords(node, room, most) {
  const key = `${node.textContent}|${node.className}|${room || node.clientWidth}`;
  if (node.dataset.fit === key) return;
  node.style.fontSize = '';
  if (!node.textContent || !node.offsetWidth) { delete node.dataset.fit; return; }   // not on screen yet: next time
  node.dataset.fit = key;
  const over = room ? () => node.offsetWidth > room : () => node.scrollWidth > node.clientWidth;
  const size = Math.min(parseFloat(getComputedStyle(node).fontSize), most || Infinity);
  if (most) node.style.fontSize = size + 'px';
  for (let px = size - 1; px >= 12 && over(); px--) node.style.fontSize = px + 'px';
}

const winners = view => new Set(view.phase === 'done' && view.result ? view.result.seats : []);

// What a seat takes out of the pot of the hand just ended, 0 if nothing.
const winAmount = (view, seat) => view.phase === 'done' && view.result?.amounts?.[seat] || 0;

export const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
const outWords = s => s.place ? `Out · ${ordinal(s.place)}` : 'Out';

// The pots of the hand just ended, one award each, side pots first: as the dealer pushed them.
function awardsOf(view) {
  const events = view.events || [];
  return events.slice(events.map(e => e.type).lastIndexOf('hand') + 1).filter(e => e.type === 'award');
}

// ---------- blinds, sitting out, the end of a tournament ----------

// The pot (null: drawPot does it), and in the top left corner your chips and the blinds (in a tournament: the level and what is coming).
export function drawInfo(view, pot, code = '') {
  if (pot !== null) setText($('pot'), pot ? 'Pot ' + pot : '');
  const t = view.tournament, next = view.nextLevel;
  let words = `Blinds ${view.smallBlind}/${view.bigBlind}`;
  if (code) words = `Table ${code} · ${view.smallBlind}/${view.bigBlind}`;
  if (t) {                                             // few words: the corner is narrow
    const soon = next && view.handNumber > 0 && next.handsLeft < 3;
    words = soon ? `Next ${next.smallBlind}/${next.bigBlind}` : `${view.smallBlind}/${view.bigBlind} · ${t.left} left`;
  }
  setText($('level'), words);
}

// You are sitting out: how long your chair is still yours, and the way back.
export function drawAway(view, leftMs) {
  const away = !!view.seats[view.you]?.sittingOut;
  $('away').classList.toggle('hidden', !away);
  $('table').classList.toggle('away', away);
  if (!away) return;
  const s = Math.max(0, Math.ceil(leftMs / 1000));
  setText($('awayTime'), `Sitting out · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
}

// The tournament is over: who won, and everybody's place.
export function drawChampion(view, show) {
  const box = $('champ'), winner = view.tournament?.winner;
  box.classList.toggle('hidden', !show || !winner);
  $('table').classList.toggle('champion', !!show && !!winner);
  if (!show || !winner) return;
  const places = view.tournament.places.slice().sort((a, b) => a.place - b.place);
  refill(box, `${view.tournament.number}|${places.map(p => `${p.seat}.${p.place}`).join(' ')}`, () => {
    const title = el('h3', '', winner.seat === view.you ? 'You win!' : `${short(winner.name)} wins!`);
    const list = el('ul', places.length > 3 ? 'two' : '');
    list.append(...places.map(p =>
      el('li', p.seat === view.you ? 'me' : '', `${ordinal(p.place)} ${p.seat === view.you ? 'You' : short(p.name)}`)));
    return [title, list];
  });
}

const SUIT = ['\u2660', '\u2665', '\u2666', '\u2663'];  // spades, hearts, diamonds, clubs
const RANK = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
// 'Professor Quill' is 'Quill' on a plate; a second one ('Badger 2') keeps its word, not just the number.
export const short = name => {
  const words = String(name).split(' ');
  return words.slice(/^\d+$/.test(words[words.length - 1]) ? -2 : -1).join(' ');
};

// A shown card in print: big enough to read on a plate. Red for hearts and diamonds.
const printed = c => el('b', c.s === 1 || c.s === 2 ? 'red' : '', (RANK[c.r] || c.r) + SUIT[c.s]);

// What a seat did on this street, for the line under its name, or ''. It stays there until the next street.
export function didWords(s) {
  if (s.allIn) return 'All in';
  if (s.folded || !s.last || s.last === 'Blind' || s.last === 'Fold') return '';
  if (s.last === 'Check' || /\d/.test(s.last) || !s.bet) return s.last;            // 'Raise 60' already has its number
  return `${s.last} ${s.bet}`;
}

// What the picture shows of a view, to compare the next one with: what everybody did, and who has folded.
export const tableau = view => view.seats.map(s => ({ did: didWords(s), folded: !!s.folded }));
// Chips as they lie on the table: until the picture gives the pot away nobody's stack says who will get it.
const chipsNow = (view, s, over) => s.chips - (over ? 0 : winAmount(view, s.seat));

// Who on the first line, always; under it their chips, or in that place what they did on this street, or say (emotes). A
// third line for the Dealer and blind words; at an all-in for the chance to win, and at a showdown for what came of it.
// seen: tableau() of the view the picture has caught up with. over: the hand is over in the picture too, so what came
// of it may be said. winners: who the light is on just now. odds: seat -> percent.
export function drawTags(view, emotes, { seen = tableau(view), dealt = true, over = dealt, winners: lit = null, odds = null, turn = dealt ? view.turn : -1, pick = null } = {}) {
  const won = over ? lit ? new Set(lit) : winners(view) : new Set();
  $('tags').classList.toggle('six', view.seats.length <= 6);
  view.seats.forEach(s => {
    const tag = tagFor(s.seat);
    if (s.seat === view.you || !s.name) { tag.root.classList.add('hidden'); tag.gone = true; return; }
    tag.gone = false;
    tag.root.classList.remove('hidden');
    const { did: act, folded: gone } = seen[s.seat] || { did: '', folded: false };
    const winner = won.has(s.seat);
    tag.root.classList.toggle('turn', turn === s.seat);
    tag.root.classList.toggle('win', winner);
    const out = s.out && (dealt || view.phase !== 'done');
    const amount = over && (!lit || winner) ? winAmount(view, s.seat) : 0;
    const said = emotes.get(s.seat);
    const shown = s.cards && s.cards.length && (!s.folded || s.shown);
    const folded = gone && !shown && !out && !s.sittingOut;
    tag.root.classList.toggle('out', !winner && (folded || !s.inHand));
    const did = out ? outWords(s) : s.sittingOut ? 'Sitting out' : amount ? `Wins ${amount}` : folded ? '' : act;
    setText(tag.name, short(s.name));
    tag.pick.classList.toggle('hidden', pick !== s.seat);
    tag.bot.classList.toggle('hidden', !s.bot || pick === s.seat);   // who is a computer; "Pick" takes its place
    const words = said !== undefined ? EMOTES[said] : did;
    setText(tag.chips, shown ? '' : words || String(chipsNow(view, s, over)));
    tag.chips.classList.toggle('did', !shown && !!did && said === undefined);
    tag.chips.classList.toggle('said', !shown && said !== undefined);
    const chance = odds?.get(s.seat);
    const under = folded ? 'Folded' : !shown ? '' : chance !== undefined ? `${chance}%`
      : over && s.hand ? (amount ? `Wins ${amount}` : PLATE_HAND[s.hand] || s.hand) : said !== undefined ? words : '';
    let third = drawRole(tag.role, view, s.seat, !shown && !folded);
    if (under) {
      setText(tag.role, under);
      tag.role.dataset.role = '';
      tag.role.classList.remove('hidden');
      third = true;
    }
    tag.role.classList.toggle('hand', !!under);
    tag.role.classList.toggle('odds', !!under && chance !== undefined && !folded);
    tag.root.classList.toggle('roled', third);
    refill(tag.cards, shown ? cardKey(s.cards) : '', () => shown ? s.cards.map(printed) : []);
    const room = (tag.root.clientWidth || 96) - 10;           // inside the plate's carved edge
    fitWords(tag.role, room - 6, folded ? 14 : chance !== undefined ? 18 : view.seats.length > 6 ? 15 : 18);  // three lines must stand inside the plate
    fitWords(tag.chips, room);
    fitWords(tag.name);
  });
}

// The time the player to act has left, 0 to 1, as a thin bar along the foot of their plate. seat -1: nobody's.
export function drawClock(seat, left) {
  tags.forEach((tag, at) => {
    const on = at === seat && left > 0;
    tag.bar.classList.toggle('hidden', !on);
    if (on) tag.bar.style.transform = `scaleX(${Math.min(1, left).toFixed(3)})`;
  });
}

// The strip along the top is one line high: you on its left, whose turn or who won on its right. When both do not fit
// the blinds make room, then all of the left side, then the words get smaller.
function fitStrip() {
  const table = $('table'), info = $('info'), status = $('status');
  if (!info || !status) return;
  const key = info.textContent + '|' + status.textContent;
  if (status.dataset.strip === key || !status.offsetWidth) return;
  status.dataset.strip = key;
  status.style.fontSize = '';
  table.classList.remove('strip-tight', 'strip-wide');
  const room = $('purse') ? 486 : 590;                  // your plate takes the corner
  const over = () => status.offsetWidth + (info.offsetWidth || 0) > room;
  for (const less of ['strip-tight', 'strip-wide']) if (over()) table.classList.add(less);
  for (let px = 20; px >= 14 && over(); px--) status.style.fontSize = px + 'px';
}

// Each plate stands on its player's spot on the 3D table (labels from scene.labels(): beside or above that puppet, clear of
// every head, card and chip pile). Without the 3D table they stand in rows along the top. cover: where the cards in
// your paws are on the screen just now, if they are up; a plate they would pass under steps aside.
export function placeTags(view, labels, cover = null) {
  fitStrip();
  const n = view.seats.length;
  const rel = seat => (seat - view.you + n) % n;
  const spots = new Map((labels || []).map(l => [l.seat, l]));
  view.seats.forEach(({ seat }) => {
    const tag = tags.get(seat);
    if (!tag || tag.gone) return;
    const spot = spots.get(seat), i = rel(seat) - 1, perRow = 4;
    const x = spot ? spot.x : 78 + (i % perRow) * 148;
    const y = spot ? spot.y : 98 + Math.floor(i / perRow) * 52;
    // the room the table found for this plate, when it says
    const w = spot?.w ? spot.w + 'px' : '', h = spot?.h ? spot.h + 'px' : '';
    if (tag.root.style.width !== w) tag.root.style.width = w;
    if (tag.root.style.height !== h) tag.root.style.height = h;
    const move = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -50%)`;
    if (tag.root.style.transform !== move) tag.root.style.transform = move;
    const half = (spot?.w || 100) / 2, tall = (spot?.h || 54) / 2;
    tag.root.classList.toggle('under', !!cover && x - half < cover.x + cover.w && x + half > cover.x &&
      y - tall < cover.y + cover.h && y + tall > cover.y);
  });
}

// ---------- over the picture: what scene.flat() says ----------

// The amount of every bet, at its chips, and on its way to the pot: [{key, value, x, y}], the middle of its top edge.
const betPlates = [];
export function drawBets(bets) {
  while (betPlates.length < bets.length) { const node = el('b', 'bet'); $('bets')?.append(node); betPlates.push(node); }
  betPlates.forEach((node, i) => {
    const b = bets[i];
    node.classList.toggle('hidden', !b);
    if (!b) return;
    setText(node, String(b.value));
    node.style.width = BET_PLATE.w(b.value) + 'px';
    node.style.transform = `translate(${(b.x - BET_PLATE.w(b.value) / 2).toFixed(1)}px, ${b.y.toFixed(1)}px)`;
  });
}

// The pot, counting up to what has been pulled in. Call it again and again.
let potShown = 0;
export function drawPot(pot) {
  potShown = pot > potShown ? Math.min(pot, potShown + Math.max(1, Math.ceil((pot - potShown) * 0.3))) : pot;
  setText($('pot'), potShown ? 'Pot ' + potShown : '');
}

// The price at your betting spot: at = its middle on the screen, or null.
export function drawPrice(at, words) {
  const node = $('price');
  node.classList.toggle('hidden', !at || !words);
  if (!at || !words) return;
  setText(node, words);
  node.style.transform = `translate(${Math.round(at[0])}px, ${Math.round(at[1] + PRICE_PLATE.down)}px) translateX(-50%)`;
}

// "Turn" or "River", in the place where that card is about to lie: {text, x, y} or null.
export function drawStreet(street) {
  const node = $('street');
  node.classList.toggle('hidden', !street);
  if (!street) return;
  setText(node, street.text);
  node.style.transform = `translate(${Math.round(street.x)}px, ${Math.round(street.y)}px) translate(-50%, -50%)`;
}

// Who won what with which hand, in one line.
export function spotWords(view, spot) {
  const names = spot.seats.map(seat => seat === view.you ? 'You' : short(view.seats[seat].name));
  const first = names.length === 1 ? `${names[0]} ${spot.seats[0] === view.you ? 'win' : 'wins'} ${spot.amount}`
    : names.length === 2 ? `${names.join(' & ')} split ${spot.amount}` : `${names.length} players split ${spot.amount}`;
  const hand = spot.score ? handWords(spot.score, spot.hand) : spot.hand || 'Everyone folded';
  return `${spot.side ? spot.side + ': ' : ''}${first} \u00b7 ${hand}`;
}

// The end of a hand. spot: from scene.flat(), or {line} for a line alone, or null. head: the winner's head on the screen,
// which stays in the light.
export function drawSpot(spot, view, head) {
  const box = $('spot'), five = spot?.five;
  if (!box) return;
  box.classList.toggle('hidden', !spot);
  $('table').classList.toggle('spotting', !!five);
  if (!spot) return;
  setText($('spotLine'), spot.line || spotWords(view, spot));
  fitWords($('spotLine'), 352);
  refill($('spotCards'), five ? cardKey(five) + spot.n : '', () => (five || []).map(bigCard));
  if (five) {
    $('shade').style.setProperty('--x', (head ? Math.round(head[0]) : -300) + 'px');
    $('shade').style.setProperty('--y', (head ? Math.round(head[1]) : -300) + 'px');
  }
}

// The pot's amount stands where the table keeps a place for it (scene.potSpot()), clear of every plate and puppet.
export function placePot(spot) {
  if (!spot) return;
  const style = $('pot').style;
  for (const [key, value] of [['left', spot.x], ['top', spot.y], ['width', spot.w], ['height', spot.h]]) {
    if (style[key] !== value + 'px') style[key] = value + 'px';
  }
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

// Your own line in the corner, and your two cards again, flat, with what they make. show: they lie before you and you are
// still in the hand (left out: as the rules have it). name: '' while the cards cannot be seen. odds: your chance, or undefined.
export function drawMine(view, said, { over = true, show, name = '', odds, tip = null } = {}) {
  const me = view.seats[view.you];
  const won = over && winners(view).has(view.you);
  const up = show ?? (!!me.cards && !me.folded && me.inHand !== false && view.phase !== 'done');
  refill($('hole'), 'h' + cardKey(me.cards), () => (me.cards || []).map(bigCard));
  $('hole').classList.toggle('away', !up);
  const words = $('handName');
  if (words) {                                      // the lab pages have none
    words.classList.toggle('hidden', !up || !(name || odds !== undefined));
    setText($('myOdds'), odds === undefined ? '' : odds + '%');
    const coach = odds === undefined ? tip : null, line = words.lastElementChild;   // the chances come first
    setText(line, coach ? coach.text : name);
    line.dataset.tone = coach?.tone || '';
    if (coach) fitWords(line, 170);                  // the box is 188 wide at most, 9 of it padding on each side
    else line.style.fontSize = '', delete line.dataset.fit;
  }
  if ($('purse')) {
    drawPurse(chipsNow(view, me, over));
    $('purse').classList.toggle('win', won);
  } else {                                          // the lab pages have the one line in the corner
    setText($('myChips'), 'You ' + chipsNow(view, me, over));
    $('info')?.classList.toggle('win', won);        // the paw lab page has no info box
  }
  drawRole($('myDealer'), view, view.you, true, false);
  setText($('myLast'), said !== undefined ? `"${EMOTES[said]}"` : '');
}

// Your chips, on your own plate, and for two seconds what just came in (+, gold) or went out (-, red). n is what the
// picture may tell (chipsNow): a win is not in it before the cards have shown who won.
let changeTimer = 0;
function drawPurse(n) {
  const number = $('purseChips'), was = number.dataset.n;
  if (was !== String(n)) {
    number.dataset.n = n;
    setText(number, n.toLocaleString('en-US'));
    if (was !== undefined) {
      const by = n - Number(was), change = $('purseChange');
      setText(change, (by > 0 ? '+' : '-') + Math.abs(by).toLocaleString('en-US'));
      change.classList.toggle('out', by < 0);
      change.classList.remove('hidden');
      fitWords(change);                             // a very long one is drawn smaller, never wider than the plate
      clearTimeout(changeTimer);
      changeTimer = setTimeout(() => change.classList.add('hidden'), 2000);
    }
  }
  fitWords(number, 84);                             // inside the plate's carved edge, up to 1,000,000 and more
}

const RANK_WORDS = { 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace' };
const many = r => (RANK_WORDS[r] || r) + 's';

// Your best hand in a few words: 'Pair of 2s', 'Two pair', 'Flush'. name is poker.js's handName.
export function handWords(score, name) {
  const [kind, a] = score;
  if (kind === 0) return `${RANK_WORDS[a] || a} high`;
  if (kind === 1) return `Pair of ${many(a)}`;
  if (kind === 3) return `Three ${many(a)}`;
  if (kind === 7) return `Four ${many(a)}`;
  return name[0].toUpperCase() + name.slice(1).toLowerCase();
}

// The same before there are five cards: two cards alone.
export function twoWords([a, b]) {
  return a.r === b.r ? `Pair of ${many(a.r)}` : `${RANK_WORDS[Math.max(a.r, b.r)] || Math.max(a.r, b.r)} high`;
}

// ---------- the hand album: "What beats what", with the kinds you have made ticked ----------

// page, summary: from js/album.js. A kind you have made shows your own five cards in place of the example.
export function drawAlbum(page, summary) {
  setText($('albumLine'), `${summary.found} of ${page.length} found \u00b7 most wins in a row ${summary.bestStreak}`);
  for (const kind of page) {
    const row = document.querySelector(`#ranks li[data-kind="${kind.id}"]`);
    if (!row) continue;
    row.classList.toggle('found', kind.found);
    row.classList.toggle('unfound', !kind.found);
    const mine = row.querySelector('.mine'), own = kind.cards.length === 5;
    row.querySelector('.example').classList.toggle('hidden', own);
    mine.classList.toggle('hidden', !own);
    refill(mine, own ? cardKey(kind.cards) : '', () => own ? inOrder(kind.cards).map(printed) : []);
    setText(row.querySelector('.times'), kind.found ? '\u00d7' + kind.count : '');
  }
}
// Pairs and threes first, then by rank, as a player lays a hand down.
const inOrder = cards => {
  const of = r => cards.filter(c => c.r === r).length;
  return cards.slice().sort((a, b) => of(b.r) - of(a.r) || b.r - a.r);
};

// Who took what. With side pots, a short line for each pot, as the dealer pushed them.
function resultWords(view) {
  const r = view.result;
  const nameAt = seat => seat === view.you ? 'You' : short(view.seats[seat].name);
  // a big table can split a pot many ways: count rather than list them
  const who = seats => seats.length <= 2 ? seats.map(nameAt).join(' & ') : `${seats.length} players`;
  const awards = awardsOf(view);
  if (awards.length > 1) {
    // the strip is one line: one name, or how many share it
    const lines = awards.slice(-3).map(a => `${a.pot ? 'Side' : 'Main'} ${a.amount}: ${a.seats.length > 1 ? `${a.seats.length} split` : nameAt(a.seats[0])}`);
    return lines.join(' \u00b7 ');
  }
  const seats = r.seats;
  if (!seats.length) return 'Hand over';
  // result.amounts is what each seat takes from the middle
  const takes = seat => r.amounts?.[seat] ?? Math.floor(r.pot / seats.length);
  const first = seats.length === 1
    ? `${nameAt(seats[0])} ${seats[0] === view.you ? 'win' : 'wins'} ${takes(seats[0])}`
    : seats.length === 2 ? `${who(seats)} split` : `${seats.length} players split`;
  return r.hand ? `${first} \u00b7 ${r.hand[0].toUpperCase() + r.hand.slice(1)}` : first;
}

// Who won the hand that was played out at once (its 'win' event came before the 'skip'), or ''.
export function winLine(view, before) {
  const win = (view.events || []).filter(e => e.type === 'win' && e.n < before).pop();
  if (!win?.seats?.length) return '';
  const [seat] = win.seats;
  const first = win.seats.length > 1 ? `${win.seats.length} players split`
    : `${seat === view.you ? 'You' : short(view.seats[seat].name)} won ${win.amounts?.[seat] ?? win.amount}`;
  return win.hand ? `${first} \u00b7 ${win.hand[0].toUpperCase() + win.hand.slice(1)}` : first;
}

// How many of the shared cards the words may speak of (your hand's name, the chances at an all-in, "Showdown").
// all: cards the rules have dealt. shown: cards lying face up in the picture. had: how many the words spoke of already
// in this hand. waited: ms since the rules dealt the last of them. busy: the picture is still acting things out.
// The words wait for the picture for as long as it is still acting (an all-in is shown card by card, and the picture
// can run late): otherwise they would say who wins before the last card turns. A picture with nothing left to act out
// gets WORDS_WAIT_MS, and nothing waits longer than WORDS_MOST_MS. A card that has landed stays landed: when the
// winning cards lift, the words do not go back.
export function cardsForWords({ all, shown, had = 0, waited = 0, busy = false }) {
  if (waited > WORDS_MOST_MS || (waited > WORDS_WAIT_MS && !busy)) return all;
  return Math.min(all, Math.max(had, shown));
}
export const WORDS_WAIT_MS = 8000, WORDS_MOST_MS = 60000;

// The hand is over in the picture too: only then may anything say who won. pictureHand: the number of the hand the
// picture is showing. A picture that runs a whole hand late still shows the winner of the hand before: not this hand's.
export const overInPicture = (view, won, pictureHand) => view.phase === 'done' && !!won && pictureHand === view.handNumber;

// A question was taken down unanswered because the game moved on under it: what the strip says instead. Only "Out of
// chips" needs words: online the table does not wait for the answer, and the question may have been up for a blink.
export const cutShortWords = (kind, stack) => kind === 'broke' ? `Out of chips \u00b7 New stack: ${stack}` : '';

// One line, always true: whose turn it is, or what the table is doing. (What you have is said under your cards, the price
// on the buttons.) dealing: this hand's cards are still on their way. over: the picture has said who won.
export function statusLine(view, { late = false, dealing = false, over = true } = {}) {
  const me = view.seats[view.you];
  if (view.phase === 'done' && view.result) return over ? resultWords(view) : view.result.showdown ? 'Showdown' : 'Hand over';
  if (view.waitingForHost) return 'Waiting for host';
  if (me.sittingOut) return 'You are sitting out';
  if (me.out) return `You are out${me.place ? ` \u00b7 ${ordinal(me.place)} place` : ''}`;
  if (view.phase === 'waiting') return 'Next hand soon';
  if (view.runout) return 'All in';
  if (dealing) return 'Dealing';
  if (!me.inHand) return 'You play next hand';
  if (view.turn === view.you) return late ? '10 seconds left' : 'Your turn';
  const other = view.turn >= 0 && view.seats[view.turn]?.name;
  return other ? `${short(other)}'s turn` : 'Dealing';
}

// live: it is our turn and a press would count. The labels keep the real price even while locked.
export function drawActions(view, live) {
  const o = view.options;
  const chips = view.seats[view.you].chips;
  const call = !o || !o.need ? 'Check' : o.need >= chips ? `All in ${o.need}` : `Call ${o.need}`;
  setText($('fold'), 'Fold');
  setText($('call'), call);
  setText($('raise'), 'Raise');
  $('fold').disabled = $('call').disabled = !live;
  $('raise').disabled = !live || !o?.canRaise;
}

// The four raise buttons: the least, half the pot, the pot, everything. Same amounts are shown once.
export function raiseChoices(view) {
  const o = view.options;
  if (!o) return [];
  const me = view.seats[view.you], high = me.bet + o.need;            // the bet you would be raising
  const after = view.pot + o.need;                                    // the pot, once you had called
  const fit = to => Math.max(o.minTo, Math.min(o.maxTo, Math.round(to / 10) * 10));
  const list = [['Min', o.minTo], ['Half pot', fit(high + after / 2)], ['Pot', fit(high + after)], ['All in', o.maxTo]];
  return list.filter(([label, to], i) => label === 'All in' || to < o.maxTo && !list.slice(0, i).some(x => x[1] === to));
}

export function drawPresets(view) {
  const list = raiseChoices(view);
  refill($('raiser'), list.map(x => x.join('.')).join(' '), () => list.map(([label, to]) => {
    const button = el('button', '', label);
    button.dataset.do = 'preset';
    button.dataset.to = to;
    button.append(el('small', '', String(to)));
    return button;
  }));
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
