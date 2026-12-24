// The little the theme cannot do in CSS alone. It only adds classes and data attributes.
//  1. .is-pressed for a moment when a button is used (a pinch arrives as Enter, which never gives :active)
//  2. data-a on the role marks (D, SB, BB), so each gets its enamel colour
//  3. data-kind on the call button (check, call, allin), so it gets the right mark and leather
//  4. data-act on a plate's action words (fold, check, call, raise, allin, wins), for the action tags
//  5. fetches the lit and pressed frames early, so the first focus or press does not flash
(() => {
  const PRESS_MS = 250;
  function press(button) {
    if (!button || button.disabled) return;
    button.classList.remove('is-pressed');
    void button.offsetWidth;                       // restart the animation
    button.classList.add('is-pressed');
    clearTimeout(button.uiPress);
    button.uiPress = setTimeout(() => button.classList.remove('is-pressed'), PRESS_MS);
  }
  addEventListener('click', e => press(e.target.closest?.('button')), true);

  // 'D', 'SB', 'BB' (the first of them) picks the enamel colour of a role mark
  function mark(node) {
    const first = node.textContent.split(' ')[0];
    if (['D', 'SB', 'BB'].includes(first)) node.dataset.a = first;
    else delete node.dataset.a;
  }
  // 'Check', 'Call 20', 'All in 990' picks the call button's mark and leather
  function kind(node) {
    const words = node.textContent;
    node.dataset.kind = words.startsWith('All in') ? 'allin' : words.startsWith('Call') ? 'call' : 'check';
    if (words.length > 7) node.dataset.long = words.length > 8 ? '2' : '1';   // 'Call 180' has no room for a mark
    else delete node.dataset.long;
  }
  // what a player just did, on the second line of their plate: picks the enamel of the action tag
  const ACTS = [['Fold', 'fold'], ['Check', 'check'], ['Call', 'call'], ['Raise', 'raise'], ['Bet', 'raise'], ['All in', 'allin'], ['Wins', 'wins']];
  function act(node) {
    const hit = ACTS.find(([word]) => node.textContent === word || node.textContent.startsWith(word + ' '));
    if (hit) node.dataset.act = hit[1];
    else delete node.dataset.act;
  }
  function seen(node) {
    if (node.matches?.('.role')) mark(node);
    else if (node.matches?.('.tchips')) act(node);
    else if (node.matches?.('#call, #preCall')) kind(node);
  }
  function start() {
    const table = document.getElementById('table');
    if (!table) return;
    new MutationObserver(changes => {
      for (const change of changes) seen(change.target.nodeType === 1 ? change.target : change.target.parentElement);
    }).observe(table, { subtree: true, childList: true, characterData: true });
    table.querySelectorAll('.role, .tchips, #call, #preCall').forEach(seen);
  }
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', start);
  else start();

  const here = document.currentScript?.src || new URL('assets/ui/skin.js', location.href).href;
  for (const name of ['btn', 'btn-lit', 'btn-down', 'slim', 'slim-lit', 'slim-down', 'plate-lit', 'panel']) {
    new Image().src = new URL(`frame-${name}.webp`, here).href;
  }
})();
