// What every part of the game must agree on: puppet parts, emotes and the computer players.

export const HEADS = ['badger', 'moose', 'frog', 'bear', 'raccoon', 'owl', 'fox', 'walrus'];
export const OUTFITS = ['knit', 'plaid', 'velvet', 'corduroy', 'duster', 'peacoat'];
export const HATS = ['none', 'flatcap', 'captain', 'cowboy', 'beanie', 'tophat'];
export const GLASSES = ['none', 'round', 'shades', 'monocle'];
export const TINTS = ['#ffffff', '#e9c9a8', '#c8d4c0', '#d9c2c2', '#bfc4cf']; // multiplied on head+paw colour
export const EMOTES = ['Nice hand', 'Ha! Mine', 'Tick tock', 'Good game'];

// Anything that is not a number in range becomes a number in range (input may come from a stranger).
const index = (v, list) => Number.isFinite(v) ? Math.max(0, Math.min(list.length - 1, Math.trunc(v))) : 0;

export const cleanAvatar = a => ({
  head: index(a?.head, HEADS),
  outfit: index(a?.outfit, OUTFITS),
  hat: index(a?.hat, HATS),
  glasses: index(a?.glasses, GLASSES),
  tint: index(a?.tint, TINTS)
});

export const randomAvatar = (rand = Math.random) => {
  const pick = list => Math.min(list.length - 1, Math.floor(rand() * list.length));
  return { head: pick(HEADS), outfit: pick(OUTFITS), hat: pick(HATS), glasses: pick(GLASSES), tint: pick(TINTS) };
};

export const avatarName = a => {
  const head = HEADS[cleanAvatar(a).head];
  return head[0].toUpperCase() + head.slice(1);
};

const look = (head, outfit, hat, glasses, tint) => ({
  head: HEADS.indexOf(head), outfit: OUTFITS.indexOf(outfit), hat: HATS.indexOf(hat), glasses: GLASSES.indexOf(glasses), tint
});

// The computer players, in the same order as HEADS.
// style, read by botMove in poker.js. "Place" of a starting hand: 0 = best, 1 = worst.
//   before the flop
//     play      pays an ordinary price with hands up to this place (higher = more hands)
//     open      raises first with hands up to this place     openRaise  how often he does
//     openBB    size of that raise in big blinds            reraise    raises back with hands up to this place
//   after the flop
//     push      how often a strong hand is bet or raised    value      strength needed to bet (1 = average hand)
//     raiseEq   chance of winning needed to raise a bet     bluff      how often he bets with nothing
//     sizes     bet sizes as parts of the pot, picked without looking at the cards
//   calling
//     margin    needs this many times the fair price to call (under 1 = loose, over 1 = careful)
//     fear      extra caution when a lot of chips are asked  sticky    calls small bets with any little thing
//   all in
//     shove     how often a monster goes all in
//     allIn     all-in habit with a good hand (before the flop: place up to allInTop; after: strength over allInAt)
//     allInBluff the same with anything
//   reads     0..1 how much he notices what the others do     think  [shortest, longest] thinking time in ms
export const BOTS = [
  {
    id: 'barnaby', name: 'Barnaby', avatar: look('badger', 'knit', 'beanie', 'none', 0),
    bio: 'A grumpy lighthouse keeper. He folds a lot, and he means it when he raises.',
    style: { play: 0.17, open: 0.08, reraise: 0.03, openBB: 3.5, push: 0.75, value: 1.5, raiseEq: 0.8, bluff: 0,
      sizes: [0.75, 1], margin: 1.2, fear: 0.05, reads: 0.55, think: [1300, 1900] }
  },
  {
    id: 'marv', name: 'Big Marv', avatar: look('moose', 'plaid', 'none', 'none', 0),
    bio: 'A cheerful lumberjack who calls almost anything.',
    style: { play: 0.93, open: 0.025, reraise: 0.01, push: 0.35, value: 1.7, raiseEq: 0.88, bluff: 0.01,
      sizes: [0.5], margin: 0.64, fear: 0.08, sticky: 0.92, reads: 0.35, think: [900, 1400] }
  },
  {
    id: 'pip', name: 'Old Pip', avatar: look('frog', 'velvet', 'tophat', 'monocle', 2),
    bio: 'A very old watchmaker. He waits and waits, then strikes big.',
    style: { play: 0.18, open: 0.07, openRaise: 0.6, reraise: 0.025, openBB: 4.5, push: 0.7, value: 1.7, raiseEq: 0.8, bluff: 0.01,
      sizes: [1.3, 1.7], shove: 0.35, margin: 1.05, fear: 0.04, reads: 0.65, think: [1700, 2000] }
  },
  {
    id: 'bruno', name: 'Bruno', avatar: look('bear', 'knit', 'none', 'none', 1),
    bio: 'A loud baker who raises often.',
    style: { play: 0.47, open: 0.4, openRaise: 0.95, reraise: 0.09, push: 0.95, value: 1.05, raiseEq: 0.64, bluff: 0.22,
      sizes: [0.7, 0.9], margin: 0.92, fear: 0.05, reads: 0.65, think: [800, 1200] }
  },
  {
    id: 'sam', name: 'Sticky Sam', avatar: look('raccoon', 'corduroy', 'flatcap', 'shades', 0),
    bio: 'A fast-talking trickster who bluffs the most.',
    style: { play: 0.5, open: 0.14, reraise: 0.03, push: 0.6, value: 1.45, bluff: 0.6,
      sizes: [0.6, 0.75], margin: 0.95, fear: 0.05, reads: 0.65, think: [800, 1000] }
  },
  {
    id: 'quill', name: 'Professor Quill', avatar: look('owl', 'velvet', 'none', 'round', 0),
    bio: 'A fussy mathematician who goes by the odds.',
    style: { play: 0.28, open: 0.15, reraise: 0.03, push: 0.95, value: 1.3, raiseEq: 0.76, bluff: 0,
      sizes: [0.5], margin: 1, fear: 0.02, reads: 1, think: [1500, 1900] }
  },
  {
    id: 'rusty', name: 'Rusty', avatar: look('fox', 'duster', 'cowboy', 'none', 1),
    bio: 'A smooth horse trader who bluffs small and often.',
    style: { play: 0.4, open: 0.2, reraise: 0.035, openBB: 2.5, push: 0.7, value: 1.35, bluff: 0.42,
      sizes: [0.25, 0.35], margin: 0.95, fear: 0.05, reads: 0.9, think: [1000, 1500] }
  },
  {
    id: 'brine', name: 'Captain Brine', avatar: look('walrus', 'peacoat', 'captain', 'none', 0),
    bio: 'A booming sea captain who loves to go all in.',
    style: { play: 0.4, open: 0.16, reraise: 0.04, push: 0.7, value: 1.3, bluff: 0.06,
      sizes: [0.7, 1], margin: 0.95, fear: 0.03, allIn: 0.35, allInAt: 1.45, allInTop: 0.09, allInBluff: 0.02,
      reads: 0.55, think: [900, 1600] }
  }
];
