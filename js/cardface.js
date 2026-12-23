// The one design of a playing card, drawn in code. The 3D table (cards.js) and the flat screens (ui.js)
// both use it, so a card looks the same everywhere. No three.js here: the menus load it early.
export const CW = 128, CH = 180;                   // one card face, in pixels
export const INK = '#17110d', RUBY = '#b3202e', IVORY = '#efe6cf', GOLD = '#c99a48';
const RANKS = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };

// Suit shapes drawn as paths (font suit glyphs turn into emoji on some devices). h is the height.
function suit(g, s, x, y, h) {
  g.save();
  g.translate(x, y);
  g.scale(h, h);
  g.fillStyle = s === 1 || s === 2 ? RUBY : INK;
  g.beginPath();
  if (s === 1) {
    g.moveTo(0, 0.5);
    g.bezierCurveTo(-0.14, 0.3, -0.54, 0.1, -0.52, -0.18);
    g.bezierCurveTo(-0.5, -0.52, -0.09, -0.56, 0, -0.24);
    g.bezierCurveTo(0.09, -0.56, 0.5, -0.52, 0.52, -0.18);
    g.bezierCurveTo(0.54, 0.1, 0.14, 0.3, 0, 0.5);
  } else if (s === 2) {
    g.moveTo(0, -0.52);
    g.quadraticCurveTo(0.2, -0.24, 0.42, 0);
    g.quadraticCurveTo(0.2, 0.24, 0, 0.52);
    g.quadraticCurveTo(-0.2, 0.24, -0.42, 0);
    g.quadraticCurveTo(-0.2, -0.24, 0, -0.52);
  } else if (s === 0) {
    g.moveTo(0, -0.52);
    g.bezierCurveTo(0.14, -0.3, 0.52, -0.12, 0.5, 0.14);
    g.bezierCurveTo(0.48, 0.42, 0.14, 0.42, 0.05, 0.2);
    g.quadraticCurveTo(0.07, 0.4, 0.2, 0.52);
    g.lineTo(-0.2, 0.52);
    g.quadraticCurveTo(-0.07, 0.4, -0.05, 0.2);
    g.bezierCurveTo(-0.14, 0.42, -0.48, 0.42, -0.5, 0.14);
    g.bezierCurveTo(-0.52, -0.12, -0.14, -0.3, 0, -0.52);
  } else {
    for (const [cx, cy] of [[0, -0.27], [-0.27, 0.09], [0.27, 0.09]]) {
      g.moveTo(cx + 0.23, cy);
      g.arc(cx, cy, 0.23, 0, Math.PI * 2);
    }
    g.moveTo(-0.1, 0);
    g.lineTo(0.1, 0);
    g.quadraticCurveTo(0.07, 0.34, 0.22, 0.52);
    g.lineTo(-0.22, 0.52);
    g.quadraticCurveTo(-0.07, 0.34, -0.1, 0);
  }
  g.closePath();
  g.fill('nonzero');
  g.restore();
}

export function drawFace(g, r, s) {
  g.fillStyle = IVORY;
  g.fillRect(0, 0, CW, CH);
  g.strokeStyle = 'rgba(160,118,52,0.75)';
  g.lineWidth = 3;
  g.beginPath();
  g.roundRect(6, 6, CW - 12, CH - 12, 8);
  g.stroke();
  g.fillStyle = s === 1 || s === 2 ? RUBY : INK;
  // lining figures (all one height, on the line): Georgia's hang below it, where a squeeze cuts them off
  g.font = 'bold 98px "Times New Roman", "Noto Serif", Times, serif';
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.save();
  // a squeeze shows only the top of the card: the whole rank sits above that line
  g.translate(CW / 2, RANK_BASE);
  if (r === 10) g.scale(0.78, 1);
  if (r === 12) queen(g);
  else g.fillText(RANKS[r] || String(r), 0, 0);
  g.restore();
  suit(g, s, CW / 2, 138, 64);
  // small pips in two corners, as on a real card: they are what a squeeze shows first
  suit(g, s, 16, 19, 18);
  suit(g, s, CW - 16, CH - 19, 18);
}

// A font's Q hangs its tail under the line, where a squeeze cannot see it, and then it reads as a zero.
// So the Queen is an O with a heavy tail struck through its lower right, all of it above the line.
const RANK_BASE = 76;
function queen(g) {
  g.fillText('O', 0, 0);
  g.strokeStyle = g.fillStyle;
  g.lineWidth = 12;
  g.lineCap = 'butt';
  g.beginPath();
  g.moveTo(3, -27);
  g.lineTo(35, 1);
  g.stroke();
}

// A card as a canvas element, for the flat screens. CSS gives it its size.
export function cardCanvas(card, className) {
  const cv = document.createElement('canvas');
  cv.width = CW; cv.height = CH;
  cv.className = className;
  cv.setAttribute('role', 'img');
  cv.setAttribute('aria-label', `${NAMES[card.r] || card.r} of ${['spades', 'hearts', 'diamonds', 'clubs'][card.s]}`);
  drawFace(cv.getContext('2d'), card.r, card.s);
  return cv;
}
const NAMES = { 11: 'jack', 12: 'queen', 13: 'king', 14: 'ace' };
