// Head look. Turns device orientation (or a right-button drag on desktop) into yaw and pitch from centre.
// yaw > 0 looks left, pitch > 0 looks up (radians), the same way scene.look() reads them.
const DEG = Math.PI / 180;
const MAX_YAW = 70 * DEG, MAX_UP = 20 * DEG, MAX_DOWN = 35 * DEG;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

// Where the back of the device points (that is where the wearer looks), from the W3C angles.
function heading(alpha, beta, gamma) {
  const a = alpha * DEG, b = beta * DEG, c = gamma * DEG;
  const east = -Math.sin(c) * Math.cos(a) - Math.cos(c) * Math.sin(b) * Math.sin(a);
  const north = -Math.sin(c) * Math.sin(a) + Math.cos(c) * Math.sin(b) * Math.cos(a);
  const up = -Math.cos(c) * Math.cos(b);
  return { yaw: Math.atan2(-east, north), pitch: Math.asin(clamp(up, -1, 1)) };
}

export function createLook(onChange) {
  let enabled = true, allowed = false, listening = false, base = null, frame = 0, last = 0;
  const head = { yaw: 0, pitch: 0 }, drag = { yaw: 0, pitch: 0 }, cur = { yaw: 0, pitch: 0 };

  function tick(now) {
    const k = 1 - Math.exp(-Math.min(0.1, (now - last) / 1000) * 12);
    last = now;
    const yaw = enabled ? clamp(head.yaw + drag.yaw, -MAX_YAW, MAX_YAW) : 0;
    const pitch = enabled ? clamp(head.pitch + drag.pitch, -MAX_DOWN, MAX_UP) : 0;
    cur.yaw += (yaw - cur.yaw) * k;
    cur.pitch += (pitch - cur.pitch) * k;
    const done = Math.abs(yaw - cur.yaw) < 0.0008 && Math.abs(pitch - cur.pitch) < 0.0008;
    if (done) { cur.yaw = yaw; cur.pitch = pitch; }
    onChange(cur.yaw, cur.pitch);
    frame = done ? 0 : requestAnimationFrame(tick);
  }

  function kick() {
    if (!frame) { last = performance.now(); frame = requestAnimationFrame(tick); }
  }

  function orient(e) {
    if (!enabled || e.beta === null || e.beta === undefined) return;
    const h = heading(e.alpha || 0, e.beta, e.gamma || 0);
    if (!base) base = h;
    head.yaw = wrap(h.yaw - base.yaw);
    head.pitch = h.pitch - base.pitch;
    kick();
  }

  // Listen only while it is used: the sensor costs battery when nothing is looking.
  function listen() {
    const want = allowed && enabled && !document.hidden;
    if (want === listening) return;
    listening = want;
    if (want) addEventListener('deviceorientation', orient);
    else removeEventListener('deviceorientation', orient);
  }
  document.addEventListener('visibilitychange', listen);

  // browsers that need no permission send orientation straight away
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission !== 'function') {
    allowed = true;
    listen();
  }

  // Desktop only: drag with the right button (or Shift and the left one). A plain drag belongs to the hands.
  addEventListener('contextmenu', e => e.preventDefault());
  addEventListener('pointermove', e => {
    if (!enabled || e.pointerType !== 'mouse' || !(e.buttons & 2 || (e.shiftKey && e.buttons & 1))) return;
    drag.yaw = clamp(drag.yaw + e.movementX * 0.004, -MAX_YAW, MAX_YAW);
    drag.pitch = clamp(drag.pitch + e.movementY * 0.004, -MAX_DOWN, MAX_UP);
    kick();
  });

  return {
    // Call inside the Enter key handler. Resolves true if head motion is allowed.
    async request() {
      if (typeof DeviceOrientationEvent === 'undefined') return false;
      try {
        if (typeof DeviceOrientationEvent.requestPermission === 'function' &&
            await DeviceOrientationEvent.requestPermission() !== 'granted') return false;
      } catch (e) { return false; }
      allowed = true;
      listen();
      return true;
    },
    recenter() {
      base = null;
      head.yaw = head.pitch = drag.yaw = drag.pitch = 0;
      kick();
    },
    setEnabled(b) {
      enabled = !!b;
      if (enabled) base = null;
      listen();
      head.yaw = head.pitch = drag.yaw = drag.pitch = 0;
      kick();
    }
  };
}
