// One seat at one table. 'practice' runs the room inside this page, the other modes talk to the server.
// createSession({mode, avatar, code?, seats?}) -> {code, seat, mode, onView(cb), onStatus(cb), act(move), show(),
// emote(i), leave()}. seats (6 or 9) sizes a new table. An online session also has a `ticket`: keep it, and
// createSession({...ticket, kind: ticket.mode, mode: 'resume'}) sits back down after a reload.
// Only where the table can do it: hold(ms) keeps the next hand back, time() asks for more time on your turn.
// onStatus reports 'ok', 'lost' (no connection, still trying) and 'gone' (the seat is not ours any more).
import { API } from './config.js';

const POLL_MS = 1000;
const MY_TURN_MS = 4500;   // nothing changes while the table waits for you, so ask less (still far inside 45 s)
const TIMEOUT_MS = 7000;
const PRACTICE_MS = 200;

export class TableError extends Error {
  constructor(kind, detail) {
    super(detail || kind);
    this.kind = kind; // 'offline' or 'refused'
  }
}

export function createSession(options) {
  return options.mode === 'practice' ? practice(options) : online(options);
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

async function practice({ avatar, seats }) {
  const Room = await import('../shared/room.js');
  const out = channel();
  // The practice clock stops while the page is hidden, so nothing happens behind your back.
  let shift = Date.now() - performance.now();
  let frozen = null;
  const now = () => frozen ?? Math.round(performance.now() + shift);

  // A fresh number each time, so the 3D table can tell one practice game from the next.
  const code = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
  const room = Room.newRoom(code, false, Math.random, now(), 'cash', false, seats);
  const seat = Room.join(room, avatar, now());
  let sent = -1;
  let over = false;

  const publish = force => {
    if (over || (!force && room.version === sent)) return;
    sent = room.version;
    out.view(Room.viewFor(room, seat, now()));
  };
  const step = () => {
    if (over || frozen !== null) return;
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
    hold(ms) {
      if (!over && room.g.street === 'done' && room.next) room.next += ms;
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

async function online({ mode, code, avatar, seats, seat, token, kind, api = API }) {
  const resume = mode === 'resume';
  const first = await post(api, resume ? { op: 'state', code, seat, token, since: -1 }
    : mode === 'join' ? { op: 'join', code, avatar } : { op: mode, avatar, seats });
  const me = resume ? { code, seat, token } : { code: first.code, seat: first.seat, token: first.token };
  const how = resume ? kind : mode;
  const out = channel();
  let version = -1;
  let timer = 0;
  let polling = false;
  let fails = 0;
  let over = false;
  let mineNow = false;   // the last view said it is our turn

  const stop = () => {
    over = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', visibility);
  };
  const lostSeat = () => {
    if (over) return;
    stop();
    out.status('gone');
  };
  const accept = view => {
    if (!view || over || view.version < version) return;
    if (view.seats[view.you]?.bot) return lostSeat();
    version = view.version;
    mineNow = view.turn === view.you;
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
  const wait = () => fails ? Math.min(POLL_MS * fails, 4000) : mineNow ? MY_TURN_MS : POLL_MS;
  async function poll() {
    clearTimeout(timer);
    if (over || polling || document.hidden) return;
    polling = true;
    try {
      const reply = await post(api, { op: 'state', ...me, since: version });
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
  accept(first.view);
  schedule(wait());

  return {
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
