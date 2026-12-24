// One seat at one table. 'practice' runs the room inside this page, the other modes talk to the server.
// createSession({mode, avatar, code?, seats?, format?, chips?}) -> {code, seat, mode, onView(cb), onStatus(cb), act(move),
// show(), back(), skip(), emote(i), leave()}. seats (6 or 9) sizes a new table and format ('cash' or 'tournament') says what
// is played at it. An online session also has a `ticket`: keep it, and
// createSession({...ticket, kind: ticket.mode, mode: 'resume'}) sits back down after a reload.
// Only where the table can do it: hold(ms) keeps the next hand back, time() asks for more time on your turn.
// back() is "I'm back" after sitting out. Practice only: chips to sit down with, pause(true) and stake().
// Online, `live` is the table's line for movements (js/live.js), or null: live.poseFor(seat), live.send(pose) and
// live.gesture(name). onGesture(cb) hears the others' knocks and waves.
// A practice view also has `tells`: per seat, how good a computer player's hand is, for its habits (js/habits.js).
// onStatus reports 'ok', 'lost' (no connection, still trying) and 'gone' (the seat is not ours any more).
import { API } from './config.js';

const POLL_MS = 1000;
const MY_TURN_MS = 4500;   // nothing changes while the table waits for you, so ask less (still far inside 45 s)
const AWAY_POLL_MS = 5000; // sitting out: nothing waits for you, so asking now and then is enough
const TIMEOUT_MS = 7000;
const PRACTICE_MS = 200;
const HERE = /^https?:\/\/(localhost|127\.0\.0\.1)[:/]/;     // a test server on this computer

export class TableError extends Error {
  constructor(kind, detail) {
    super(detail || kind);
    this.kind = kind; // 'offline' or 'refused'
  }
}

export function createSession(options) {
  return options.mode === 'practice' ? practice(options) : online(options);
}

// With a test server on this computer the movements stay here too: from tab to tab, not through Supabase.
function tabBus(name) {
  let line = null;
  const bus = {
    onopen() {}, onmessage() {}, stats: { sent: 0, got: 0 },
    open() {
      if (line) return;
      line = new BroadcastChannel('live-' + name);
      line.onmessage = e => { bus.stats.got++; bus.onmessage(e.data.event, e.data.payload); };
      setTimeout(() => line && bus.onopen(), 0);
    },
    send(event, payload) {
      if (!line) return false;
      line.postMessage({ event, payload });
      bus.stats.sent++;
      return true;
    },
    close() { line?.close(); line = null; }
  };
  return bus;
}

function channel() {
  const viewers = new Set();
  const watchers = new Set();
  let last = null;
  let status = 'ok';
  return {
    onView(cb) { viewers.add(cb); if (last) cb(last); },
    onStatus(cb) { watchers.add(cb); if (status !== 'ok') cb(status); },
    view(v) { last = v; viewers.forEach(cb => cb(v)); },
    status(next) {
      if (next === status) return;
      status = next;
      watchers.forEach(cb => cb(next));
    },
    close() { viewers.clear(); watchers.clear(); }
  };
}

// What a computer player's habits may give away: 'strong', 'medium', 'weak', or 'bluff' (weak, and betting). A rough
// look at its own cards that draws no random numbers, so it changes nothing about how the game is played.
function bucketOf(p, board, best) {
  const [a, b] = p.cards;
  if (!a || !b) return undefined;
  const times = r => [a, b, ...board].filter(c => c.r === r).length;
  const paired = times(a.r) > 1 || times(b.r) > 1;
  let strong, medium;
  if (!board.length) {
    strong = a.r === b.r ? a.r >= 10 : Math.min(a.r, b.r) >= 12;
    medium = a.r === b.r || Math.max(a.r, b.r) >= 13 || a.r + b.r >= 21;
  } else {
    // two pair or better that your own cards have a part in; a straight or better counts whoever made it
    const rank = best([a, b, ...board])[0];
    strong = rank >= 4 || (rank >= 2 && paired);
    medium = paired;
  }
  if (strong) return 'strong';
  if (medium) return 'medium';
  return /^(Raise|All in)/.test(p.last) ? 'bluff' : 'weak';
}

async function practice({ avatar, seats, format, chips }) {
  const Room = await import('../shared/room.js');
  const { best } = await import('../shared/poker.js');
  const out = channel();
  // The practice clock stops while the page is hidden, so nothing happens behind your back.
  let shift = Date.now() - performance.now();
  let frozen = null;
  const now = () => frozen ?? Math.round(performance.now() + shift);

  // A fresh number each time, so the 3D table can tell one practice game from the next.
  const code = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
  const room = Room.newRoom(code, false, Math.random, now(), format, false, seats);
  const seat = Room.join(room, avatar, now());
  if (chips > 0) room.g.players[seat].chips = Math.round(chips);     // you go on with what you had (js/app.js)
  let sent = -1;
  let over = false;
  let waiting = false;     // a question about the whole game is up: nothing happens until it is answered

  const publish = force => {
    if (over || (!force && room.version === sent)) return;
    sent = room.version;
    const view = Room.viewFor(room, seat, now());
    view.tells = room.seats.map((s, i) => s.bot && room.g.players[i].dealt ? bucketOf(room.g.players[i], room.g.board, best) : undefined);
    out.view(view);
  };
  const step = () => {
    if (over || waiting || frozen !== null) return;
    Room.touch?.(room, seat, now()); // "still here", same as polling the server
    Room.tick(room, now());
    publish();
  };
  const visibility = () => {
    if (document.hidden) {
      if (frozen === null) frozen = now();
    } else if (frozen !== null) {
      shift = frozen - performance.now();
      frozen = null;
      publish(true);
    }
  };
  document.addEventListener('visibilitychange', visibility);
  const timer = setInterval(step, PRACTICE_MS);
  visibility();
  step();
  publish(true);

  return {
    code: room.code,
    seat,
    mode: 'practice',
    onView: out.onView,
    onStatus: out.onStatus,
    act(move) {
      const done = !over && Room.act(room, seat, move, now());
      publish();
      return Promise.resolve(!!done);
    },
    show() {
      const done = !over && Room.show(room, seat, now());
      publish();
      return Promise.resolve(!!done);
    },
    pause(b) { waiting = !!b; },
    // what is yours: during a hand, what you began it with (a hand that is broken off does not count)
    stake: () => { const p = room.g.players[seat]; return ['idle', 'done'].includes(room.g.street) || !p.dealt ? p.chips : p.start; },
    hold(ms) {
      if (!over && room.g.street === 'done' && room.next) room.next += ms;
    },
    // "Next hand" after you fold: the rest is played out at once (where the rules can)
    ...(typeof Room.skip === 'function' && {
      skip() {
        const done = !over && Room.skip(room, seat, now());
        publish();
        return Promise.resolve(!!done);
      }
    }),
    back() {
      const done = !over && Room.back(room, seat, now());
      publish();
      return Promise.resolve(!!done);
    },
    // the rules decide whether there is such a thing as more time; without it the button is not offered
    ...(typeof Room.extend === 'function' && {
      time() {
        const done = !over && Room.extend(room, seat, now());
        publish();
        return Promise.resolve(!!done);
      }
    }),
    emote(i) {
      if (!over) Room.emote(room, seat, i, now());
      publish();
      return Promise.resolve(!over);
    },
    leave() {
      if (over) return;
      over = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      out.close();
    }
  };
}

async function post(api, body) {
  const stop = new AbortController();
  const clock = setTimeout(() => stop.abort(), TIMEOUT_MS);
  let data;
  try {
    const res = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: stop.signal
    });
    data = await res.json();
  } catch (e) {
    throw new TableError('offline');
  } finally {
    clearTimeout(clock);
  }
  if (!data || data.ok !== true) throw new TableError('refused', data && data.error);
  return data;
}

// The server's words (supabase/functions/poker/api.js): our seat is no longer ours, or it is having trouble.
const SEAT_LOST = /not at this table/i;
const TROUBLE = /server|busy|too many/i;

async function online({ mode, code, avatar, seats, format, seat, token, kind, api = API }) {
  const resume = mode === 'resume';
  const first = await post(api, resume ? { op: 'state', code, seat, token, since: -1 }
    : mode === 'join' ? { op: 'join', code, avatar } : { op: mode, avatar, seats, format });
  const me = resume ? { code, seat, token } : { code: first.code, seat: first.seat, token: first.token };
  const how = resume ? kind : mode;
  const out = channel();
  let version = -1;
  let timer = 0;
  let polling = false;
  let fails = 0;
  let over = false;
  let mineNow = false;   // the last view said it is our turn
  let awayNow = false;   // ...or that we are sitting out
  let live = null;       // js/live.js: the others' movements come and go through it
  let starting = false;
  let others = [];       // [{seat, id}]: the other people here, with the names they sign their movements with
  const gestures = new Set();
  const bye = () => live?.close();

  const stop = () => {
    over = true;
    live?.close();
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', visibility);
    removeEventListener('pagehide', bye);
  };
  const lostSeat = () => {
    if (over) return;
    stop();
    out.status('gone');
  };
  // Live motion. Nothing connects until somebody else at the table has a name the server vouches for. A direct line
  // shows your network address to whoever is at the other end, so only a private table (friends) gets one: a public
  // table passes the movements through the server, slowly. Without the file, or without crypto, there is none.
  const startLive = view => {
    if (starting || !view.live) return;
    starting = true;
    // Direct lines would show players' internet addresses to each other: off until the owner chooses.
    const direct = false;
    const test = HERE.test(api) && typeof BroadcastChannel === 'function' && { bus: tabBus(view.live), iceServers: [] };
    import('./live.js')
      .then(m => {
        if (over) return;
        live = m.createLive({ channel: view.live, seat: me.seat, direct, ...test,
          onGesture: (seat, name) => gestures.forEach(cb => cb(seat, name)) });
        live.setSeats(others);
      })
      .catch(() => {});
  };
  const accept = view => {
    if (!view || over || view.version < version) return;
    if (view.seats[view.you]?.bot) return lostSeat();
    version = view.version;
    mineNow = view.turn === view.you;
    awayNow = !!view.seats[view.you]?.sittingOut;
    others = view.seats.filter(s => s.seat !== view.you && !s.bot && s.liveId).map(s => ({ seat: s.seat, id: s.liveId }));
    startLive(view);
    live?.setSeats(others);
    out.view(view);
  };
  const answered = () => {
    fails = 0;
    if (!over) out.status('ok');
  };
  const failed = error => {
    if (over) return;
    if (error.kind === 'refused' && !TROUBLE.test(error.message)) {
      if (SEAT_LOST.test(error.message)) return lostSeat();
      answered(); // the server is there, it just said no (not your turn)
      return;
    }
    if (++fails >= 2) out.status('lost');
  };
  const schedule = ms => {
    clearTimeout(timer);
    if (!over && !document.hidden) timer = setTimeout(poll, ms);
  };
  const wait = () => fails ? Math.min(POLL_MS * fails, 4000) : awayNow ? AWAY_POLL_MS : mineNow ? MY_TURN_MS : POLL_MS;
  async function poll() {
    clearTimeout(timer);
    if (over || polling || document.hidden) return;
    polling = true;
    try {
      const reply = await post(api, { op: 'state', ...me, since: version, ...(live?.id && { liveId: live.id }) });
      answered();
      accept(reply.view);
    } catch (error) {
      failed(error);
    }
    polling = false;
    schedule(wait());
  }
  async function send(body) {
    if (over) return false;
    try {
      const reply = await post(api, { ...body, ...me });
      answered();
      accept(reply.view);
      schedule(wait()); // our move may have ended our turn: go back to asking often
      return true;
    } catch (error) {
      failed(error);
      schedule(100);
      return false;
    }
  }
  function visibility() {
    if (document.hidden) clearTimeout(timer);
    else poll();
  }

  document.addEventListener('visibilitychange', visibility);
  addEventListener('pagehide', bye);
  accept(first.view);
  schedule(wait());

  return {
    get live() { return live; },
    onGesture: cb => gestures.add(cb),
    code: me.code,
    seat: me.seat,
    mode: how,
    ticket: { ...me, mode: how },
    resumed: resume,
    close() { stop(); out.close(); },          // stop listening but keep the seat
    onView: out.onView,
    onStatus: out.onStatus,
    act: move => send({ op: 'act', move }),
    show: () => send({ op: 'show' }),
    time: () => send({ op: 'time' }),
    hold: () => send({ op: 'hold' }),        // after a hand: the next one waits a moment while you decide to show
    back: () => send({ op: 'back' }),        // "I'm back"
    skip: () => send({ op: 'skip' }),        // "Next hand"
    sit: () => send({ op: 'sit' }),          // the person who made the table is in their chair: deal
    emote: i => send({ op: 'emote', emote: i }),
    leave() {
      if (over) return out.close();
      stop();
      out.close();
      post(api, { op: 'leave', ...me }).catch(() => {});
    }
  };
}
