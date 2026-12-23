// Texas Hold'em rules and computer players. No screen code here, so it can be tested alone.
(function (root) {
  const SUITS = ['♠', '♥', '♦', '♣'];
  const HAND_NAMES = ['High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush', 'Full house', 'Four of a kind', 'Straight flush'];

  function deck(rand) {
    const d = [];
    for (let s = 0; s < 4; s++) for (let r = 2; r <= 14; r++) d.push({ r, s });
    for (let i = d.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
  }

  // Score of exactly five cards: [category, tiebreak ranks...]
  function score5(c) {
    const count = {};
    c.forEach(x => count[x.r] = (count[x.r] || 0) + 1);
    const ranks = Object.keys(count).map(Number).sort((a, b) => count[b] - count[a] || b - a);
    const flush = c.every(x => x.s === c[0].s);
    let straight = 0;
    if (ranks.length === 5) {
      if (ranks[0] - ranks[4] === 4) straight = ranks[0];
      else if (ranks[0] === 14 && ranks[1] === 5) straight = 5; // A-2-3-4-5
    }
    if (straight && flush) return [8, straight];
    if (count[ranks[0]] === 4) return [7, ...ranks];
    if (count[ranks[0]] === 3 && count[ranks[1]] === 2) return [6, ...ranks];
    if (flush) return [5, ...ranks];
    if (straight) return [4, straight];
    if (count[ranks[0]] === 3) return [3, ...ranks];
    if (count[ranks[0]] === 2 && count[ranks[1]] === 2) return [2, ...ranks];
    if (count[ranks[0]] === 2) return [1, ...ranks];
    return [0, ...ranks];
  }

  function compare(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] || 0) - (b[i] || 0);
      if (d) return d;
    }
    return 0;
  }

  // Best five-card score out of 5 to 7 cards.
  function best(cards) {
    let top = null;
    const pick = (start, hand) => {
      if (hand.length === 5) {
        const s = score5(hand);
        if (!top || compare(s, top) > 0) top = s;
        return;
      }
      for (let i = start; i <= cards.length - (5 - hand.length); i++) pick(i + 1, [...hand, cards[i]]);
    };
    pick(0, []);
    return top;
  }

  function handName(score) {
    return score[0] === 8 && score[1] === 14 ? 'Royal flush' : HAND_NAMES[score[0]];
  }

  function createGame(names, stack, rand) {
    return {
      rand: rand || Math.random,
      players: names.map(n => ({ name: n, chips: stack, cards: [], bet: 0, total: 0, folded: false, allIn: false, acted: false, last: '' })),
      dealer: -1, board: [], deck: [], street: 'idle', turn: -1, toCall: 0, minRaise: 0, big: 20, small: 10, hands: 0, result: null
    };
  }

  const inHand = g => g.players.filter(p => !p.folded);
  const canAct = p => !p.folded && !p.allIn;

  function nextSeat(g, from, ok) {
    for (let i = 1; i <= g.players.length; i++) {
      const s = (from + i) % g.players.length;
      if (ok(g.players[s])) return s;
    }
    return -1;
  }

  function put(p, amount) {
    const a = Math.min(amount, p.chips);
    p.chips -= a; p.bet += a; p.total += a;
    if (p.chips === 0) p.allIn = true;
  }

  function startHand(g) {
    const alive = g.players.filter(p => p.chips > 0);
    if (alive.length < 2) return false;
    g.hands++;
    // Blinds grow every 8 hands so a game ends.
    const level = Math.min(Math.floor((g.hands - 1) / 8), 6);
    g.small = [10, 15, 25, 50, 75, 100, 150][level];
    g.big = g.small * 2;
    g.deck = deck(g.rand); g.board = []; g.result = null; g.street = 'preflop';
    g.players.forEach(p => {
      p.cards = []; p.bet = 0; p.total = 0; p.acted = false; p.last = '';
      p.folded = p.chips <= 0; p.allIn = false;
    });
    const has = p => p.chips > 0;
    g.dealer = nextSeat(g, g.dealer, has);
    // With two players the dealer posts the small blind.
    const sb = alive.length === 2 ? g.dealer : nextSeat(g, g.dealer, has);
    const bb = nextSeat(g, sb, has);
    for (let i = 0; i < 2; i++) g.players.forEach(p => { if (!p.folded) p.cards.push(g.deck.pop()); });
    put(g.players[sb], g.small); g.players[sb].last = 'Blind';
    put(g.players[bb], g.big); g.players[bb].last = 'Blind';
    g.toCall = g.big; g.minRaise = g.big;
    g.turn = bb;
    advance(g);
    return true;
  }

  function options(g) {
    const p = g.players[g.turn];
    const need = Math.min(g.toCall - p.bet, p.chips);
    const maxTo = p.bet + p.chips;
    const minTo = Math.min(g.toCall + g.minRaise, maxTo);
    // A short all-in does not reopen raising for players who already acted.
    const others = g.players.some(o => o !== p && canAct(o));
    return { need, minTo, maxTo, canRaise: !p.acted && maxTo > g.toCall && others };
  }

  // type: 'fold' | 'call' (also check) | 'raise' with `to` = total bet this street
  function act(g, type, to) {
    if (g.turn < 0) return false;
    const p = g.players[g.turn];
    const o = options(g);
    if (type === 'fold') {
      p.folded = true; p.last = 'Fold';
    } else if (type === 'raise' && o.canRaise) {
      const target = Math.max(o.minTo, Math.min(Math.round(to) || o.minTo, o.maxTo));
      const size = target - g.toCall;
      put(p, target - p.bet);
      if (size >= g.minRaise) {
        g.minRaise = size;
        g.players.forEach(x => { if (x !== p) x.acted = false; });
      }
      g.toCall = Math.max(g.toCall, p.bet);
      p.last = p.allIn ? 'All in' : 'Raise ' + p.bet;
    } else {
      put(p, o.need);
      p.last = p.allIn ? 'All in' : o.need ? 'Call' : 'Check';
    }
    p.acted = true;
    advance(g);
    return true;
  }

  function advance(g) {
    if (inHand(g).length === 1) return finish(g);
    const needs = p => canAct(p) && (p.bet < g.toCall || !p.acted);
    const able = g.players.filter(canAct);
    const lonely = able.length === 1 && able[0].bet >= g.toCall;
    const s = lonely ? -1 : nextSeat(g, g.turn, needs);
    if (s >= 0) { g.turn = s; return; }
    g.turn = -1; // betting round over; call deal() to continue
  }

  // Deals the next street. The screen calls this so the player can watch.
  function deal(g) {
    if (g.turn >= 0 || g.street === 'idle' || g.street === 'done') return false;
    if (g.street === 'river') { finish(g); return true; }
    const n = g.street === 'preflop' ? 3 : 1;
    for (let i = 0; i < n; i++) g.board.push(g.deck.pop());
    g.street = { preflop: 'flop', flop: 'turn', turn: 'river' }[g.street];
    g.players.forEach(p => { p.bet = 0; p.acted = false; if (!p.folded && !p.allIn) p.last = ''; });
    g.toCall = 0; g.minRaise = g.big;
    if (g.players.filter(canAct).length >= 2) g.turn = nextSeat(g, g.dealer, canAct);
    return true;
  }

  function finish(g) {
    g.turn = -1;
    const live = inHand(g);
    const showdown = live.length > 1;
    const scores = new Map();
    if (showdown) live.forEach(p => scores.set(p, best([...p.cards, ...g.board])));
    const won = new Map();
    let pot = 0;
    // Split the pot into layers so all-in players only win what they matched.
    const levels = [...new Set(g.players.map(p => p.total).filter(t => t > 0))].sort((a, b) => a - b);
    let prev = 0, lastWinners = [live[0]];
    for (const level of levels) {
      let amount = 0;
      g.players.forEach(p => amount += Math.max(0, Math.min(p.total, level) - prev));
      pot += amount;
      const eligible = live.filter(p => p.total >= level);
      let winners = lastWinners;
      if (eligible.length) {
        winners = eligible;
        if (showdown) {
          const top = eligible.reduce((a, p) => compare(scores.get(p), a) > 0 ? scores.get(p) : a, scores.get(eligible[0]));
          winners = eligible.filter(p => compare(scores.get(p), top) === 0);
        }
      }
      lastWinners = winners;
      const share = Math.floor(amount / winners.length);
      let extra = amount - share * winners.length;
      // Odd chips go to the first winners left of the dealer.
      const order = winners.slice().sort((a, b) => seatFromDealer(g, a) - seatFromDealer(g, b));
      order.forEach(p => {
        const got = share + (extra-- > 0 ? 1 : 0);
        p.chips += got;
        won.set(p, (won.get(p) || 0) + got);
      });
      prev = level;
    }
    g.street = 'done';
    // Getting your own unmatched chips back is not winning.
    const [first, second] = g.players.map(p => p.total).sort((x, y) => y - x);
    const winners = [...won.keys()].filter(p => won.get(p) > (p.total === first ? first - second : 0));
    g.result = { pot, showdown, names: winners.map(p => p.name), hand: showdown ? handName(scores.get(winners[0])) : '' };
  }

  const seatFromDealer = (g, p) => (g.players.indexOf(p) - g.dealer - 1 + g.players.length) % g.players.length;

  // How often these two cards win against `foes` random hands (quick simulation).
  function equity(cards, board, foes, rand, trials) {
    const seen = new Set([...cards, ...board].map(c => c.r * 4 + c.s));
    let score = 0;
    for (let t = 0; t < trials; t++) {
      const d = deck(rand).filter(c => !seen.has(c.r * 4 + c.s));
      const full = board.slice();
      while (full.length < 5) full.push(d.pop());
      const mine = best([...cards, ...full]);
      let result = 1, ties = 1;
      for (let f = 0; f < foes; f++) {
        const c = compare(best([d.pop(), d.pop(), ...full]), mine);
        if (c > 0) { result = 0; break; }
        if (c === 0) ties++;
      }
      score += result / ties;
    }
    return score / trials;
  }

  // Computer player. It only sees its own cards and the board.
  const STYLES = { Rosa: { tight: 1.1, push: 0.7, bluff: 0.04 }, Duke: { tight: 0.85, push: 1.4, bluff: 0.14 }, Pip: { tight: 0.75, push: 0.4, bluff: 0.06 } };

  function botMove(g, trials) {
    const p = g.players[g.turn];
    const st = STYLES[p.name] || { tight: 1, push: 1, bluff: 0.08 };
    const o = options(g);
    const foes = inHand(g).length - 1;
    const eq = equity(p.cards, g.board, foes, g.rand, trials || 80);
    const strength = eq * (foes + 1); // 1 means average
    const pot = g.players.reduce((a, x) => a + x.total, 0);
    const price = o.need / (pot + o.need || 1);
    const sized = frac => g.toCall + Math.max(g.minRaise, Math.round((pot * frac) / g.small) * g.small);
    const roll = g.rand();
    if (o.canRaise && strength > 1.5 && roll < 0.55 * st.push) return { type: 'raise', to: strength > 2.3 && roll < 0.1 ? o.maxTo : sized(0.6) };
    if (o.canRaise && roll < st.bluff && o.need <= g.big) return { type: 'raise', to: sized(0.5) };
    if (!o.need) return { type: 'call' };
    const bigBet = o.need > p.chips * 0.35;
    const enough = eq > price * st.tight && (!bigBet || strength > 1.35 * st.tight);
    // Cheap calls before the flop keep the table lively.
    const cheap = g.street === 'preflop' && o.need <= g.big && strength > 0.8 * st.tight;
    return { type: enough || cheap ? 'call' : 'fold' };
  }

  const api = { SUITS, deck, best, compare, handName, createGame, startHand, options, act, deal, equity, botMove };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Poker = api;
})(this);
