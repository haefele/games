import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, canPlayOn } from './game.js';

let nextId = 1000;
const c = (rank, suit = 'S') => ({ id: nextId++, rank, suit });

// A game already in play, with the given cards (ranks or card objects) per player.
function setup(hands, { pile = [], deck = [], turn = 0 } = {}) {
  const g = new Game(hands.map((_, i) => ({ id: `p${i}`, name: `P${i}` })));
  const toCards = (xs = []) => xs.map((x) => (typeof x === 'number' ? c(x) : x));
  g.players.forEach((p, i) => {
    p.hand = toCards(hands[i].hand);
    p.up = toCards(hands[i].up);
    p.down = toCards(hands[i].down);
    p.ready = true;
  });
  g.pile = toCards(pile);
  g.deck = toCards(deck);
  g.phase = 'play';
  g.turn = `p${turn}`;
  return g;
}

test('pile rules for normal and special cards', () => {
  const pile = (...ranks) => ranks.map((r) => c(r));
  assert.equal(canPlayOn(3, []), true);
  assert.equal(canPlayOn(8, pile(8)), true);
  assert.equal(canPlayOn(6, pile(8)), false);
  assert.equal(canPlayOn(14, pile(13)), true);
  assert.equal(canPlayOn(13, pile(14)), false);
  // 2, 7, 9 and 10 go on anything
  for (const special of [2, 7, 9, 10]) assert.equal(canPlayOn(special, pile(14)), true);
  // anything goes on a 2
  assert.equal(canPlayOn(3, pile(14, 2)), true);
  // 9: the next card must be lower
  assert.equal(canPlayOn(8, pile(9)), true);
  assert.equal(canPlayOn(3, pile(9)), true);
  assert.equal(canPlayOn(11, pile(9)), false);
  assert.equal(canPlayOn(14, pile(9)), false);
  // 7 is transparent: the card below it counts
  assert.equal(canPlayOn(6, pile(12, 7)), false);
  assert.equal(canPlayOn(12, pile(12, 7)), true);
  assert.equal(canPlayOn(14, pile(9, 7, 7)), false);
  assert.equal(canPlayOn(8, pile(9, 7, 7)), true);
  assert.equal(canPlayOn(4, pile(14, 2, 7)), true);
  assert.equal(canPlayOn(3, pile(7)), true);
});

test('a 9 and transparent 7s are enforced in play', () => {
  const [ace, eight] = [c(14), c(8)];
  const g = setup([{ hand: [ace, eight, 3] }, { hand: [5] }], { pile: [9, 7] });
  assert.deepEqual(g.playableIds('p0').sort(), [eight.id, g.players[0].hand[2].id].sort());
  assert.throws(() => g.play('p0', [ace.id]), /passt nicht/);
  g.play('p0', [eight.id]);
  assert.equal(g.turn, 'p1');
});

test('an ace spins the slot machine without changing the game', () => {
  const ace = c(14);
  const g = setup([{ hand: [ace, 5] }, { hand: [3] }], { pile: [13] });
  const reels = [0.5, 0.1, 0.5]; // the five felts other than vegas: saloon, backroom, saloon
  g.rng = () => reels.shift();
  g.play('p0', [ace.id]);
  assert.deepEqual(g.slot.reels, ['saloon', 'backroom', 'saloon']);
  assert.equal(g.felt, 'saloon', 'the pair wins over the middle reel');
  assert.equal(g.turn, 'p1');
  assert.equal(g.pile.at(-1), ace);
});

test('playing several cards of one rank and drawing back up to three', () => {
  const a = c(8, 'H'), b = c(8, 'D');
  const g = setup([{ hand: [a, b, 12] }, { hand: [3] }], { pile: [6], deck: [4, 5, 9] });
  g.play('p0', [a.id, b.id]);
  assert.deepEqual(g.pile.map((x) => x.rank), [6, 8, 8]);
  assert.equal(g.players[0].hand.length, 3);
  assert.equal(g.deck.length, 1);
  assert.equal(g.turn, 'p1');
});

test('rejects mixed ranks, cards that do not fit, and playing out of turn', () => {
  const [a, b] = [c(9), c(11)];
  const g = setup([{ hand: [a, b, c(4)] }, { hand: [3] }], { pile: [6] });
  assert.throws(() => g.play('p0', [a.id, b.id]), /gleichem Wert/);
  const low = g.players[0].hand[2];
  assert.throws(() => g.play('p0', [low.id]), /passt nicht/);
  assert.throws(() => g.play('p1', [g.players[1].hand[0].id]), /nicht dran/);
  assert.equal(g.pile.length, 1);
});

test('a 10 burns the pile and the next player goes', () => {
  const ten = c(10);
  const g = setup([{ hand: [ten, 3] }, { hand: [5] }], { pile: [14, 13] });
  g.play('p0', [ten.id]);
  assert.equal(g.pile.length, 0);
  assert.equal(g.burned, 3);
  assert.equal(g.turn, 'p1');
});

test('four of a kind across turns burns the pile', () => {
  const [a, b] = [c(5), c(5)];
  const g = setup([{ hand: [a, b, 9] }, { hand: [5, 12] }], { pile: [4, 5, 5] });
  g.play('p0', [a.id]);
  assert.equal(g.pile.length, 4); // only three fives on top
  assert.equal(g.turn, 'p1');
  g.play('p1', [g.players[1].hand.find((x) => x.rank === 5).id]);
  assert.equal(g.pile.length, 0);
  assert.equal(g.burned, 5);
  assert.equal(g.turn, 'p1', 'the burning player plays again');
});

test('all four 10s at once are a mega blast, and the turn passes like after any 10', () => {
  const tens = [c(10, 'S'), c(10, 'H'), c(10, 'D'), c(10, 'C')];
  const g = setup([{ hand: [...tens, 5] }, { hand: [3] }], { pile: [8] });
  g.play('p0', tens.map((x) => x.id));
  assert.equal(g.lastBurn.kind, 'mega');
  assert.equal(g.turn, 'p1');
  const g2 = setup([{ hand: [c(10), c(10), 5] }, { hand: [3] }], { pile: [8] });
  g2.play('p0', g2.players[0].hand.filter((x) => x.rank === 10).map((x) => x.id));
  assert.equal(g2.lastBurn.kind, 'ten', 'two 10s are an ordinary blast');
  assert.equal(g2.lastBurn.bombs, 2, 'with a bomb for each 10');
});

test('four of a kind looks through 7s', () => {
  const burns = (pile) => {
    const g = setup([{ hand: [4, 4, 12] }, { hand: [13] }], { pile });
    g.play('p0', g.players[0].hand.filter((x) => x.rank === 4).map((x) => x.id));
    return g.pile.length === 0;
  };
  assert.equal(burns([3, 4, 4, 7]), true);
  assert.equal(burns([4, 7, 4, 7]), true);
  assert.equal(burns([4, 5, 4, 7]), false, 'only three 4s: the 5 ends the run');
});

test('after four of a kind the player goes again before drawing and draws when the turn ends', () => {
  const [a, b] = [c(6), c(6)];
  const g = setup([{ hand: [a, b, 9, 12] }, { hand: [3] }], { pile: [6, 6], deck: [4, 5, 8, 11] });
  g.play('p0', [a.id, b.id]);
  assert.equal(g.turn, 'p0');
  assert.deepEqual(g.players[0].hand.map((x) => x.rank), [9, 12], 'no drawing between the burn and the extra play');
  assert.equal(g.deck.length, 4);
  g.play('p0', [g.players[0].hand[0].id]);
  assert.equal(g.turn, 'p1');
  assert.equal(g.players[0].hand.length, 3, 'draws back up to three once the turn ends');
});

test('after four of a kind with an empty hand the player draws before going again', () => {
  const [a, b] = [c(6), c(6)];
  const g = setup([{ hand: [a, b], up: [14] }, { hand: [3] }], { pile: [6, 6], deck: [4, 5] });
  g.play('p0', [a.id, b.id]);
  assert.equal(g.turn, 'p0');
  assert.equal(g.zone(g.players[0]), 'hand', 'face-up cards wait until the deck is gone');
  assert.equal(g.players[0].hand.length, 2);
});

test('picking up is allowed even when a card fits, then the turn passes', () => {
  const g = setup([{ hand: [4] }, { hand: [3] }], { pile: [12, 13] });
  assert.equal(g.canPickUp('p1'), false, 'not your turn');
  g.players[0].hand = [c(4), c(14)];
  assert.equal(g.canPickUp('p0'), true);
  g.players[0].hand = [c(4)];
  g.pickUp('p0');
  assert.deepEqual(g.players[0].hand.map((x) => x.rank).sort((x, y) => x - y), [4, 12, 13]);
  assert.equal(g.pile.length, 0);
  assert.equal(g.turn, 'p1');
});

test('face-up cards only after the hand is empty', () => {
  const up = c(9);
  const g = setup([{ hand: [3], up: [up], down: [5] }, { hand: [3] }], { pile: [] });
  assert.throws(() => g.play('p0', [up.id]), /nicht spielen/);
  g.players[0].hand = [];
  g.play('p0', [up.id]);
  assert.equal(g.pile.at(-1), up);
});

test('face-up cards that do not fit are played anyway and taken up with the pile', () => {
  const [a, b, k] = [c(4, 'H'), c(4, 'S'), c(13)];
  const g = setup([{ up: [a, b, k], down: [3] }, { hand: [3] }], { pile: [14] });
  assert.equal(g.canPickUp('p0'), false, 'plain pickup is not enough');
  assert.throws(() => g.pickUp('p0'), /offene Karte/);
  assert.equal(g.playableIds('p0').length, 3);
  assert.throws(() => g.play('p0', [a.id, k.id]), /gleichem Wert/);
  g.play('p0', [a.id, b.id]);
  assert.deepEqual(g.players[0].hand.map((x) => x.rank), [14, 4, 4]);
  assert.deepEqual(g.players[0].up, [k]);
  assert.equal(g.pile.length, 0);
  assert.equal(g.turn, 'p1');
});

test('with a fitting face-up card the others cannot be dumped', () => {
  const [low, ace] = [c(4), c(14)];
  const g = setup([{ up: [low, ace] }, { hand: [3] }], { pile: [12] });
  assert.deepEqual(g.playableIds('p0'), [ace.id]);
  assert.throws(() => g.play('p0', [low.id]), /passt nicht/);
  assert.equal(g.canPickUp('p0'), true, 'a voluntary pickup is still allowed');
});

test('a face-down card that does not fit goes to the hand with the pile', () => {
  const [d1, d2] = [c(4), c(9)];
  const g = setup([{ down: [d1, d2] }, { hand: [3] }], { pile: [6, 8] });
  assert.deepEqual(g.playableIds('p0').sort(), [d1.id, d2.id].sort());
  assert.throws(() => g.play('p0', [d1.id, d2.id]), /eine verdeckte/);
  g.play('p0', [d1.id]);
  assert.deepEqual(g.players[0].hand.map((x) => x.rank), [6, 8, 4]);
  assert.deepEqual(g.players[0].down, [d2]);
  assert.equal(g.pile.length, 0);
  assert.equal(g.turn, 'p1');
});

test('a blind card carries the odds it had before it was revealed, and whether it was the last one', () => {
  const [d1, d2] = [c(13), c(4)];
  const g = setup([{ down: [d1, d2] }, { hand: [3] }, { down: [c(5)] }], { pile: [6, 8] });
  g.play('p0', [d1.id]);
  // on an 8: 2, 7, 8, 9, 10, J, Q, K and A fit; on the K it became, only six would
  assert.deepEqual({ ...g.log.at(-1), seq: 0, text: '' }, { seq: 0, text: '', kind: 'play', by: 'p0', cards: [d1], blind: true, odds: 9 / 13, last: false });
  assert.equal(g.lastBlind.seq, g.log.at(-1).seq);
  g.pickUp('p1');
  g.play('p2', [g.players[2].down[0].id]);
  const flip = g.log.findLast((e) => e.kind === 'play'); // p2 is out, so a finish entry follows
  assert.equal(flip.last, true);
  assert.equal(flip.odds, 1, 'anything fits on an empty pile');
  assert.notEqual(g.lastBlind.seq, flip.seq, 'no suspense when it cannot fail');
});

test('a 9 counts for whoever played it only when it made the next one pick up', () => {
  const g = setup([{ hand: [9, 4, 4, 12] }, { hand: [3, 5] }, { hand: [9, 6] }], { pile: [3] });
  g.play('p0', [g.players[0].hand[0].id]);
  g.pickUp('p1');
  g.play('p2', [g.players[2].hand.find((x) => x.rank === 9).id]);
  // the 9 was answered with two 4s, so the pickup after that is not the 9's doing
  g.play('p0', g.players[0].hand.filter((x) => x.rank === 4).map((x) => x.id));
  g.pickUp('p1');
  assert.deepEqual(g.stats.p0.nines, { p1: 1 });
  assert.deepEqual(g.stats.p2.nines, {});
  assert.equal(g.stats.p1.biggest, 3, 'the biggest pile taken, not the total');
  g.pelt('p2', 'p1');
  g.pelt('p2', 'nobody');
  assert.deepEqual(g.stats.p2.pelts, { p1: 1 });
  g.stats.p1.biggest = 7;
  assert.deepEqual(g.awards(), [{ kind: 'vacuum', id: 'p1', n: 7 }], 'one forced pickup is not enough for the 9 award');
});

test('finished players are skipped and the last one left is the Shithead', () => {
  const last = c(13);
  const g = setup([{ hand: [last] }, { hand: [3, 4] }, { hand: [3, 5] }], { pile: [6] });
  g.play('p0', [last.id]);
  assert.equal(g.players[0].place, 1);
  assert.equal(g.turn, 'p1');
  g.pickUp('p1');
  g.play('p2', [g.players[2].hand[0].id]);
  assert.equal(g.turn, 'p1', 'p0 is skipped');
  g.players[1].hand = [c(14)];
  g.play('p1', [g.players[1].hand[0].id]);
  assert.equal(g.phase, 'over');
  assert.equal(g.players[1].place, 2);
  assert.equal(g.shithead, 'p2');
  assert.equal(g.view('p2').shitheadCards, 1, 'p2 played one of its two cards');
});

test('finishing with a 10 hands the turn on', () => {
  const ten = c(10);
  const g = setup([{ hand: [ten] }, { hand: [3] }, { hand: [4] }], { pile: [14] });
  g.play('p0', [ten.id]);
  assert.equal(g.players[0].place, 1);
  assert.equal(g.turn, 'p1');
});

test('the player with the lowest normal card starts after everyone is ready', () => {
  const g = new Game([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
  g.players[0].hand = [c(2), c(7), c(5)];
  g.players[1].hand = [c(4), c(9), c(12)];
  g.players[2].hand = [c(10), c(2), c(13)];
  g.setReady('a');
  g.setReady('b');
  assert.equal(g.phase, 'swap');
  g.setReady('c');
  assert.equal(g.phase, 'play');
  assert.equal(g.turn, 'b');
});

test('from the second round on the last Shithead starts', () => {
  const g = new Game([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }], Math.random, 'c');
  g.players[1].hand = [c(3), c(9), c(12)]; // b has the lowest card, but c was the Shithead
  for (const id of ['a', 'b', 'c']) g.setReady(id);
  assert.equal(g.turn, 'c');
});

test('swapping hand and face-up cards before the start', () => {
  const g = new Game([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const [h, u] = [g.players[0].hand[1], g.players[0].up[2]];
  g.swap('a', h.id, u.id);
  assert.equal(g.players[0].hand[1], u);
  assert.equal(g.players[0].up[2], h);
  assert.throws(() => g.swap('a', u.id, u.id), /Ungültige/);
  g.setReady('a');
  assert.throws(() => g.swap('a', u.id, h.id), /schon bereit/);
});

test('leaving: the turn moves on, and a quitter who leaves one player behind is the Shithead', () => {
  const g = setup([{ hand: [3] }, { hand: [4] }, { hand: [5] }], { pile: [] });
  g.leave('p0');
  assert.equal(g.turn, 'p1');
  g.leave('p2');
  assert.equal(g.phase, 'over');
  assert.equal(g.shithead, 'p2');
  assert.equal(g.players[1].place, 1);
});

test('every game has at least one shiny card', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const g = new Game([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], mulberry32(seed));
    const all = [...g.deck, ...g.players.flatMap((p) => [...p.hand, ...p.up, ...p.down])];
    assert.ok(all.some((c) => c.shiny), `seed ${seed}`);
  }
});

test('the view hides other hands and face-down ranks', () => {
  const g = new Game([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const v = g.view('a');
  assert.equal(v.me.hand.length, 3);
  assert.ok(v.me.down.every((x) => Object.keys(x).join() === 'id,slot'), 'only the place, not even shininess leaks');
  assert.ok(v.players.every((p) => !('hand' in p) && !('down' in p)));
  assert.ok(!('deck' in v));
});

function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('random full games always end, conserve every card, and keep the rules', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const rng = mulberry32(seed);
    const n = 2 + (seed % 7);
    // every other game in Extreme mode, where the chaos wheel moves cards around too
    const g = new Game(Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` })), rng, null, { extreme: seed % 2 === 0 });
    const total = g.decks * 52;
    for (const p of g.players) g.setReady(p.id);
    let moves = 0;
    while (g.phase === 'play') {
      assert.ok(++moves < 20000, `seed ${seed} did not finish`);
      const count = g.deck.length + g.pile.length + g.burned + g.players.reduce((s, p) => s + p.hand.length + p.up.length + p.down.length, 0);
      assert.equal(count, total, `seed ${seed}: cards lost`);
      const id = g.turn;
      const p = g.player(id);
      assert.equal(p.place, null);
      const playable = g.playableIds(id);
      if (!playable.length) {
        g.pickUp(id);
        continue;
      }
      const zone = g.zone(p);
      const pickId = playable[Math.floor(rng() * playable.length)];
      const pick = p[zone].find((x) => x.id === pickId);
      const ids = zone === 'down' ? [pick.id] : p[zone].filter((x) => x.rank === pick.rank).map((x) => x.id);
      g.play(id, ids);
    }
    assert.equal(g.finished.length, n - 1);
    assert.equal(g.players.filter((p) => p.place === null).map((p) => p.id)[0], g.shithead);
  }
});

test('players who are out see all cards, the others do not', () => {
  const g = setup([{ hand: [13] }, { hand: [3, 4], down: [5] }, { hand: [6], down: [8] }], { pile: [6] });
  g.play('p0', [g.players[0].hand[0].id]);
  const out = g.view('p0').players[1];
  assert.deepEqual(out.hand.map((x) => x.rank), [3, 4]);
  assert.deepEqual(out.down.map((x) => x.rank), [5]);
  const stillIn = g.view('p2').players[1];
  assert.equal(stillIn.hand, undefined);
  assert.equal(stillIn.down, undefined);
  assert.equal(g.view('p2').players[2].down, undefined, 'not even your own face-down cards');
  assert.equal(g.view('p2').me.down[0].rank, undefined);
});

test('when the round is over the Shithead sees their own face-down cards', () => {
  const g = setup([{ hand: [13] }, { hand: [3], down: [5, 8] }], { pile: [6] });
  assert.equal(g.view('p1').me.down[0].rank, undefined);
  g.play('p0', [g.players[0].hand[0].id]);
  assert.equal(g.phase, 'over');
  assert.deepEqual(g.view('p1').me.down.map((x) => x.rank), [5, 8]);
});

test('the slot machine never lands on the felt the table already has', () => {
  const g = setup([{ hand: [3] }, { hand: [3] }]);
  for (let i = 0; i < 200; i++) {
    const before = g.felt;
    g.spinSlot(1 + (i % 3));
    assert.notEqual(g.felt, before);
    assert.ok(!g.slot.reels.includes(before));
    if (i % 3) assert.equal(new Set(g.slot.reels).size, 1, 'several aces hit the jackpot');
  }
});

test('playing the last hand card is marked, drawing from the deck is not', () => {
  const a = c(5), b = c(6), d = c(8);
  const g = setup([{ hand: [a], up: [12] }, { hand: [b], up: [12] }], { pile: [3], deck: [4] });
  g.play('p0', [a.id]);
  assert.equal(g.log.at(-1).lastHand, undefined, 'p0 drew a card, the hand is not gone');
  g.play('p1', [b.id]);
  assert.equal(g.log.at(-1).lastHand, true, 'deck empty, p1 played the last hand card');
  g.players[0].hand = [d];
  g.play('p0', [d.id]);
  assert.equal(g.log.at(-1).lastHand, true);
});

test('face-up and face-down cards keep their place when others are swapped or played', () => {
  const g = new Game([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const p = g.players[0];
  const [h, u] = [p.hand[0], p.up[1]];
  g.swap('a', h.id, u.id);
  assert.equal(h.slot, 1, 'the swapped-in card takes the place of the one it replaced');
  assert.deepEqual(g.view('a').players[0].up.map((x) => x.slot), [0, 1, 2]);
  g.setReady('a');
  g.setReady('b');
  p.hand = [];
  g.deck = [];
  g.pile = [];
  g.turn = 'a';
  const first = p.up.find((x) => x.slot === 0);
  g.play('a', [first.id]);
  assert.deepEqual(g.view('a').players[0].up.map((x) => x.slot), [1, 2]);
  assert.deepEqual(g.view('b').players[0].downSlots, [0, 1, 2]);
});

test('extreme: reverse turns the order of play around', () => {
  const g = setup([{ hand: [3, 3] }, { hand: [4, 4] }, { hand: [5, 5] }]);
  g.extreme = true;
  g.spinChaos('reverse');
  g.chaosIn = 99; // no other spin in between
  g.play('p0', [g.players[0].hand[0].id]);
  assert.equal(g.turn, 'p2');
  g.play('p2', [g.players[2].hand[0].id]);
  assert.equal(g.turn, 'p1');
});

test('extreme: the upside-down world lasts one round, then cards go up again', () => {
  const g = setup([{ hand: [8, 6, 13] }, { hand: [5, 12] }, { hand: [4, 14] }], { pile: [8] });
  g.extreme = true;
  g.spinChaos('inverted');
  g.chaosIn = 99; // no other spin in between
  // lower or equal now; specials still go, and a 9 still asks for lower
  assert.deepEqual(g.playableIds('p0').map((id) => g.players[0].hand.find((x) => x.id === id).rank).sort(), [6, 8]);
  assert.equal(canPlayOn(9, [c(14)], true), true);
  assert.equal(canPlayOn(11, [c(9)], true), false);
  assert.equal(canPlayOn(3, [c(14), c(2)], true), true);
  g.play('p0', [g.players[0].hand.find((x) => x.rank === 6).id]);
  g.play('p1', [g.players[1].hand.find((x) => x.rank === 5).id]);
  g.play('p2', [g.players[2].hand.find((x) => x.rank === 4).id]);
  // three turns are over: back to normal, a 13 goes on the 4
  assert.equal(g.inverted, 0);
  assert.ok(g.playableIds('p0').includes(g.players[0].hand.find((x) => x.rank === 13).id));
});

test('extreme: hands are passed on in the order of play', () => {
  const g = setup([{ hand: [3], up: [5] }, { hand: [4, 4] }, { hand: [6, 6, 6] }, { hand: [], up: [8] }]);
  g.players[3].place = 1;
  g.extreme = true;
  g.spinChaos('reverse');
  g.spinChaos('handswap');
  const ranks = (i) => g.players[i].hand.map((x) => x.rank);
  // backwards: p0 passes to p2, p2 to p1, p1 to p0
  assert.deepEqual(ranks(0), [4, 4]);
  assert.deepEqual(ranks(1), [6, 6, 6]);
  assert.deepEqual(ranks(2), [3]);
  assert.deepEqual(ranks(3), []);
});

test('extreme: Robin Hood takes 2 hand cards from the richest and gives them to the poorest', () => {
  const g = setup([{ hand: [3, 4, 5, 6, 8] }, { hand: [], up: [11] }, { hand: [12, 13] }]);
  g.extreme = true;
  g.spinChaos('robin');
  assert.deepEqual(g.players.map((p) => p.hand.length), [3, 2, 2]);
  assert.equal(g.chaos.from, 'p0');
  assert.equal(g.chaos.to, 'p1');
  assert.ok(g.players[1].hand.every((x) => [3, 4, 5, 6, 8].includes(x.rank)));
});

test('extreme: X-ray shows everyone the hand cards for one round, never the face-down ones', () => {
  const g = setup([{ hand: [3, 4], down: [5] }, { hand: [6], down: [8] }]);
  g.extreme = true;
  g.spinChaos('xray');
  g.chaosIn = 99; // no other spin in between
  assert.deepEqual(g.view('p1').players[0].hand.map((x) => x.rank), [3, 4]);
  assert.equal(g.view('p1').players[0].down, undefined);
  g.play('p0', [g.players[0].hand[0].id]);
  g.play('p1', [g.players[1].hand[0].id]);
  assert.equal(g.view('p1').players[0].hand, undefined);
});

test('the chaos wheel only spins in Extreme mode, and only on what can change something', () => {
  const normal = setup([{ hand: [3, 3] }, { hand: [4, 4] }]);
  normal.chaosIn = 1;
  normal.play('p0', [normal.players[0].hand[0].id]);
  assert.equal(normal.chaos, null);
  for (let k = 0; k < 50; k++) {
    // one player has no hand cards and nobody holds 3 more than another: no hand swap, no Robin Hood;
    // no deck and nothing burned: no secret card; an empty pile: no curse
    const g = setup([{ hand: [3] }, { hand: [], up: [5] }]);
    g.extreme = true;
    g.rng = Math.random;
    g.spinChaos();
    // and only one player holds hand cards: no tornado
    // and with only two players left, turning around changes nothing
    assert.ok(['inverted', 'xray', 'soulswap', 'skip'].includes(g.chaos.effect), g.chaos.effect);
  }
});

test('extreme: a secret card goes to the first free spot, from the deck or else from the burned cards', () => {
  const g = setup([{ hand: [3], down: [5, 6, 8] }, { hand: [4] }], { deck: [11] });
  g.players[0].down.forEach((x, i) => (x.slot = i));
  g.extreme = true;
  g.rng = () => 0; // always the first player
  g.spinChaos('secret');
  const p = g.players[0];
  assert.equal(g.deck.length, 0);
  assert.deepEqual(p.down.map((x) => [x.rank, x.slot]), [[5, 0], [6, 1], [8, 2], [11, 3]]);
  assert.equal(g.view('p1').players[0].downCount, 4);
  assert.equal(g.view('p0').me.down.at(-1).rank, undefined, 'even the owner does not see it');
  // the deck is empty: a burned card comes back, under a new id
  g.pile = [c(4), c(10)];
  g.turn = 'p1';
  g.players[1].hand.push(c(10));
  g.play('p1', [g.players[1].hand.at(-1).id]);
  assert.equal(g.burned, 3);
  const ids = new Set(g.graveyard.map((x) => x.id));
  g.spinChaos('secret');
  assert.equal(g.burned, 2);
  assert.equal(g.players[0].down.length, 5);
  assert.ok(!ids.has(g.players[0].down.at(-1).id));
});

test('extreme: the curse drops the whole pile on someone, soul swap swaps everything', () => {
  const g = setup([{ hand: [3], up: [13], down: [5] }, { hand: [4, 4], up: [12], down: [6, 8] }], { pile: [9, 7, 2] });
  g.extreme = true;
  g.rng = () => 0.99; // always the last player
  let shownBefore;
  g.beforeChaos = (game, effect) => {
    if (effect === 'curse') {
      const { pile, me } = game.view('p1');
      shownBefore = [pile.map((c) => c.rank), me.hand.map((c) => c.rank)];
    }
  };
  g.spinChaos('curse');
  assert.deepEqual(shownBefore, [[9, 7, 2], [4, 4]]);
  assert.equal(g.pile.length, 0);
  assert.deepEqual(g.players[1].hand.map((x) => x.rank), [4, 4, 9, 7, 2]);
  assert.deepEqual([g.chaos.to, g.chaos.count], ['p1', 3]);
  g.rng = () => 0;
  g.spinChaos('soulswap');
  assert.deepEqual(g.players[0].hand.map((x) => x.rank), [4, 4, 9, 7, 2]);
  assert.deepEqual(g.players[0].down.map((x) => x.rank), [6, 8]);
  assert.deepEqual(g.players[1].up.map((x) => x.rank), [13]);
  assert.deepEqual([g.chaos.a, g.chaos.b], ['p0', 'p1']);
});

test('extreme: the tornado deals all hand cards anew, skip jumps over the next player', () => {
  const g = setup([{ hand: [3, 4, 5] }, { hand: [6] }, { hand: [8, 11] }]);
  g.extreme = true;
  g.spinChaos('tornado');
  assert.deepEqual(g.players.map((p) => p.hand.length), [3, 1, 2]);
  assert.deepEqual(g.players.flatMap((p) => p.hand.map((x) => x.rank)).sort((a, b) => a - b), [3, 4, 5, 6, 8, 11]);
  g.spinChaos('skip');
  assert.equal(g.chaos.skipped, 'p0');
  assert.equal(g.turn, 'p1');
});
