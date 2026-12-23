// Hand test: shows what the glasses send to the page, so gestures can be tuned on the real device.
(function () {
  var box, out, open = false, counts = {}, last = [], start = null, prev = null, total = { x: 0, y: 0 }, turn = 0, heading = null;
  function line(t) { if (last[0] && last[0].t === t) last[0].n++; else last.unshift({ t: t, n: 1 }); last.length = Math.min(last.length, 5); draw(); }
  function draw() {
    var keys = Object.keys(counts).map(function (k) { return k + ' ' + counts[k]; }).join(' · ') || 'nothing yet';
    out.textContent = 'Got: ' + keys + '\n\nMoved: ' + Math.round(total.x) + ', ' + Math.round(total.y) +
      '\nTurned: ' + Math.round(turn) + '°\n\n' + last.map(function (l) { return l.t + (l.n > 1 ? ' ×' + l.n : ''); }).join('\n');
  }
  function count(k) { counts[k] = (counts[k] || 0) + 1; }
  function onEvent(e) {
    if (!open) return;
    e.stopImmediatePropagation();
    if (e.cancelable && e.type !== 'keyup') e.preventDefault();
    if (e.type === 'keydown') { if (e.key === 'Escape') return close(); count('key'); line('key ' + e.key); }
    else if (e.type === 'wheel') { count('wheel'); line('wheel ' + Math.round(e.deltaX) + ', ' + Math.round(e.deltaY)); }
    else if (e.type === 'pointerdown') { count('grab'); prev = { x: e.clientX, y: e.clientY }; total = { x: 0, y: 0 }; turn = 0; heading = null; line('down at ' + Math.round(e.clientX) + ', ' + Math.round(e.clientY)); }
    else if (e.type === 'pointermove') {
      if (!prev) return;
      var dx = e.clientX - prev.x, dy = e.clientY - prev.y;
      if (!dx && !dy) { dx = e.movementX || 0; dy = e.movementY || 0; }
      prev = { x: e.clientX, y: e.clientY };
      total.x += dx; total.y += dy; count('move');
      if (Math.hypot(dx, dy) > 1.5) {
        var h = Math.atan2(dy, dx) * 180 / Math.PI;
        if (heading !== null) turn += ((h - heading + 540) % 360) - 180;
        heading = h;
      }
      draw();
    }
    else if (e.type === 'pointerup' || e.type === 'pointercancel') { prev = null; line(e.type === 'pointerup' ? 'let go' : 'drag lost'); }
  }
  function close() { if (!open) return; open = false; box.style.display = 'none'; }
  function show() {
    if (!box) {
      box = document.createElement('div');
      box.style.cssText = 'position:fixed;inset:0;z-index:98;background:#000;color:#fff;padding:22px;font:bold 24px/1.35 sans-serif;text-align:center';
      var head = document.createElement('div');
      head.style.cssText = 'color:#e0b15a;font-size:28px;margin-bottom:12px';
      head.textContent = 'Hand test';
      var tip = document.createElement('div');
      tip.style.cssText = 'font-size:21px;margin-bottom:14px';
      tip.textContent = 'Pinch and twist. Then pinch, hold and move. Middle pinch closes.';
      out = document.createElement('div');
      out.style.whiteSpace = 'pre-line';
      box.append(head, tip, out);
      document.body.append(box);
    }
    counts = {}; last = []; total = { x: 0, y: 0 }; turn = 0; prev = null; open = true; box.style.display = 'block'; draw();
  }
  ['keydown', 'keyup', 'wheel', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach(function (t) {
    addEventListener(t, onEvent, { capture: true, passive: false });
  });
  addEventListener('popstate', close);
  document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('#handTestButton')) show(); });
})();
