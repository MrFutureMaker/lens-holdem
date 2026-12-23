// Screen and controls. Arrows move, Enter picks, Back (history) leaves a screen.
(function () {
  const SAVE = 'lens-holdem-v1';
  const $ = id => document.getElementById(id);
  const FACE = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  const BOT_MS = 900;

  let g = null;       // current game
  let raiseTo = null; // set while choosing a raise size
  let pending = null; // raise waiting for the chooser to close
  let timer = null;
  let wins = 0;

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE));
      if (!s) return;
      wins = s.wins || 0;
      if (s.g) g = Object.assign(s.g, { rand: Math.random });
    } catch (e) { g = null; }
  }

  function save() {
    try { localStorage.setItem(SAVE, JSON.stringify({ wins, g })); } catch (e) { /* storage full or blocked */ }
  }

  const me = () => g.players[0];
  const gameOver = () => g.street === 'done' && (me().chips <= 0 || g.players.filter(p => p.chips > 0).length < 2);

  function card(c, cls) {
    if (cls) return `<div class="card ${cls}"></div>`;
    const red = c.s === 1 || c.s === 2 ? ' red' : '';
    return `<div class="card${red}"><b>${FACE[c.r] || c.r}</b>${Poker.SUITS[c.s]}</div>`;
  }

  function message() {
    if (g.street === 'done') {
      if (gameOver()) return me().chips > 0 ? 'You took every chip. You win!' : 'You are out of chips.';
      const r = g.result;
      const who = r.names.join(' & ');
      const verb = r.names.length > 1 ? 'split' : who === 'You' ? 'win' : 'wins';
      return `${who} ${verb} ${r.pot}${r.hand ? ' · ' + r.hand : ''}`;
    }
    if (raiseTo !== null) return 'Left / right: amount · Back: cancel';
    if (me().folded) return 'You folded';
    const mine = g.board.length ? Poker.handName(Poker.best([...me().cards, ...g.board])) : '';
    if (g.turn === 0) return mine ? `Your turn · ${mine}` : 'Your turn';
    return mine || `Blinds ${g.small} / ${g.big}`;
  }

  function render() {
    const show = g.street === 'done' && g.result && g.result.showdown;
    const winners = g.street === 'done' && g.result ? g.result.names : [];
    $('foes').innerHTML = g.players.slice(1).map((p, i) => {
      const seat = i + 1;
      const out = p.folded || (p.chips <= 0 && !p.total);
      let cards = '';
      if (!out && p.cards.length) cards = p.cards.map(c => show ? card(c) : card(c, 'back')).join('');
      const cls = ['foe', g.turn === seat ? 'turn' : '', winners.includes(p.name) ? 'win' : '', out ? 'out' : ''].join(' ');
      const last = p.chips <= 0 && !p.total ? 'Out' : p.last;
      return `<div class="${cls}"><div class="name">${p.name}${g.dealer === seat ? ' Ⓓ' : ''}</div><div class="chips">${p.chips}</div><div class="mini">${cards}</div><div class="last">${last}</div></div>`;
    }).join('');

    const pot = g.street === 'done' ? g.result.pot : g.players.reduce((a, p) => a + p.total, 0);
    $('pot').textContent = 'Pot ' + pot;
    let board = '';
    for (let i = 0; i < 5; i++) board += g.board[i] ? card(g.board[i]) : card(null, 'slot');
    $('board').innerHTML = board;
    $('msg').textContent = message();
    $('mine').innerHTML = me().cards.map(c => card(c)).join('');
    $('mine').style.opacity = me().folded ? 0.4 : 1;
    $('meinfo').innerHTML = `You${g.dealer === 0 ? ' Ⓓ' : ''}<div class="chips">${me().chips}</div>`;
    $('meinfo2').innerHTML = `<div class="last">${me().last}</div>`;
    renderButtons();
  }

  function buttons(list, focus) {
    const box = $('actions');
    const old = [...box.children].indexOf(document.activeElement);
    box.innerHTML = '';
    list.forEach(([label, sub, fn, off]) => {
      const b = document.createElement('button');
      b.innerHTML = label + (sub ? `<small>${sub}</small>` : '');
      b.disabled = !!off;
      b.onclick = fn;
      box.appendChild(b);
    });
    const all = [...box.children];
    const want = all[focus !== undefined ? focus : old] || all[0];
    const target = want && !want.disabled ? want : all.find(b => !b.disabled);
    if (target) target.focus();
  }

  function renderButtons() {
    if (g.street === 'done') {
      raiseTo = null;
      buttons([[gameOver() ? 'New game' : 'Next hand', '', gameOver() ? newGame : nextHand], ['Menu', '', () => history.back()]], 0);
      return;
    }
    if (g.turn !== 0) {
      // Buttons stay put (dimmed) so the screen does not jump between turns.
      buttons([['Fold', '', null, true], ['Check', '', null, true], ['Raise', '', null, true]]);
      return;
    }
    const o = Poker.options(g);
    if (raiseTo !== null) {
      buttons([
        ['−', '', () => changeRaise(-1)],
        [raiseTo >= o.maxTo ? 'All in' : 'Raise to', raiseTo, confirmRaise],
        ['+', '', () => changeRaise(1)]
      ]);
      return;
    }
    const call = !o.need ? ['Check', ''] : o.need >= me().chips ? ['All in', o.need] : ['Call', o.need];
    const focused = document.activeElement;
    const keep = focused && focused.parentNode === $('actions') && !focused.disabled;
    buttons([
      ['Fold', '', () => move('fold')],
      [call[0], call[1], () => move('call')],
      ['Raise', '', openRaise, !o.canRaise]
    ], keep ? undefined : 1);
  }

  function openRaise() {
    raiseTo = Poker.options(g).minTo;
    $('msg').textContent = message();
    history.pushState({ screen: 'table', raise: true }, '');
    renderButtons();
    $('actions').children[1].focus();
  }

  function changeRaise(dir) {
    const o = Poker.options(g);
    const step = g.big * (raiseTo >= g.big * 15 ? 5 : raiseTo >= g.big * 6 ? 2 : 1);
    raiseTo = Math.max(o.minTo, Math.min(o.maxTo, raiseTo + dir * step));
    renderButtons();
  }

  function confirmRaise() {
    pending = raiseTo;
    history.back(); // closes the raise chooser, then the bet is made
  }

  function move(type, to) {
    if (g.turn !== 0) return;
    Poker.act(g, type, to);
    update();
  }

  // Draws the table, then plays the next computer move or card after a short pause.
  function update() {
    clearTimeout(timer);
    if (g.street === 'done' && !g.counted) {
      g.counted = true;
      if (gameOver() && me().chips > 0) wins++;
    }
    save();
    render();
    if (screen !== 'table' || g.street === 'done') return;
    if (g.turn > 0) {
      timer = setTimeout(() => {
        const m = Poker.botMove(g);
        Poker.act(g, m.type, m.to);
        update();
      }, BOT_MS);
    } else if (g.turn < 0) {
      timer = setTimeout(() => { Poker.deal(g); update(); }, BOT_MS);
    }
  }

  function nextHand() {
    g.counted = false;
    Poker.startHand(g);
    update();
  }

  function newGame() {
    g = Poker.createGame(['You', 'Rosa', 'Duke', 'Pip'], 1000);
    raiseTo = null;
    if (screen !== 'table') go('table');
    nextHand();
  }

  // Screens. Home is the first history entry; table and help sit one step above it.
  let screen = 'home';

  function go(name) {
    history.pushState({ screen: name }, '');
    open(name);
  }

  function open(name) {
    screen = name;
    clearTimeout(timer);
    ['home', 'help', 'table'].forEach(id => $(id).classList.toggle('hidden', id !== name));
    if (name === 'home') {
      raiseTo = null;
      const can = !!g && !gameOver();
      $('resume').classList.toggle('hidden', !can);
      $('record').textContent = wins ? `Tables won: ${wins}` : '';
      $(can ? 'resume' : 'new').focus();
    }
    if (name === 'help') $('back').focus();
    if (name === 'table') { $('actions').innerHTML = ''; update(); }
  }

  addEventListener('popstate', e => {
    const name = (e.state && e.state.screen) || 'home';
    if (name === 'table' && screen === 'table') {
      const to = pending;
      pending = raiseTo = null;
      if (to !== null) move('raise', to);
      else { render(); $('actions').children[2].focus(); }
      return;
    }
    open(name);
  });

  addEventListener('keydown', e => {
    if (e.key === 'Escape' || e.key === 'Backspace') {
      e.preventDefault();
      if (screen !== 'home') history.back();
      return;
    }
    const step = { ArrowLeft: -1, ArrowUp: screen === 'table' && raiseTo !== null ? 1 : -1, ArrowRight: 1, ArrowDown: screen === 'table' && raiseTo !== null ? -1 : 1 }[e.key];
    if (step) {
      e.preventDefault();
      if (screen === 'table' && raiseTo !== null) return changeRaise(step);
      const list = [...$(screen).querySelectorAll('button:not([disabled]):not(.hidden)')];
      if (!list.length) return;
      const i = list.indexOf(document.activeElement);
      // No wrapping: left from Fold stays on Fold.
      list[i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + step))].focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat && document.activeElement.tagName === 'BUTTON') document.activeElement.click();
    }
  });

  $('resume').onclick = () => { go('table'); if (g.street === 'idle') nextHand(); };
  $('new').onclick = newGame;
  $('helpbtn').onclick = () => go('help');
  $('back').onclick = () => history.back();
  $('ranks').innerHTML = ['Royal flush', 'Straight flush', 'Four of a kind', 'Full house', 'Flush', 'Straight', 'Three of a kind', 'Two pair', 'Pair', 'High card'].join('<br>');

  load();
  history.replaceState({ screen: 'home' }, '');
  open('home');
})();
