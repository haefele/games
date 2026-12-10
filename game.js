// Shithead rules engine. Pure and server-authoritative: no networking here.
//
// Rules:
// - 2–5 players use one 52-card deck, 6–8 players use two.
// - Everyone gets 3 face-down cards, 3 face-up cards on top of them and 3 hand cards.
//   Before play, hand cards may be swapped with face-up cards.
// - The player with the lowest normal card in hand (3, then 4, …) starts.
// - Play one or more cards of the same rank that are equal to or higher than the top of the pile.
//   2, 7, 9 and 10 are special and can be played on anything.
//   2: anything can be played on it.
//   7: transparent – the card below it counts, as if the 7 was not there.
//   9: the next card must be lower than 9.
//   10: burns the pile; then it is the next player's turn.
//   Four cards of the same rank on top of the pile, looking through 7s, also burn it; the same player plays again
//   without drawing first (unless their hand is empty) and draws once their turn ends.
// - An ace spins a slot machine that moves the table to another place. Purely cosmetic.
// - Each card is shiny with a small chance, and every game has at least one. Also purely cosmetic.
// - Whoever cannot play must pick up the whole pile. Picking it up voluntarily is allowed too.
// - After playing, draw back up to 3 hand cards while the deck lasts.
// - With an empty hand and deck, play face-up cards, then face-down cards blind, one at a time.
//   A face-down card that does not fit goes to the hand together with the pile.
//   If no face-up card fits, the player plays one (or several of one rank) anyway and takes them
//   up together with the pile.
// - Players without cards are out. The last player left is the Shithead.
// - Extreme mode: every few turns a chaos wheel spins and really changes the game (CHAOS below).

export const MAX_PLAYERS = 8;
export const SHINY_CHANCE = 1 / 40;

const RANK_NAMES = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const SUIT_SYMBOLS = { S: '♠', H: '♥', D: '♦', C: '♣' };

export function rankName(rank) {
  return RANK_NAMES[rank] ?? String(rank);
}

function cardLabel(card) {
  return (card.shiny ? '✨' : '') + rankName(card.rank) + SUIT_SYMBOLS[card.suit];
}

export const SPECIAL = new Set([2, 7, 9, 10]);
export const FELTS = ['vegas', 'backroom', 'tv', 'saloon', 'stammtisch', 'yacht'];

// The card that decides what may be played next: the top card, looking through 7s.
export function effectiveTop(pile) {
  return pile.findLast((c) => c.rank !== 7);
}

// inverted: the chaos wheel's upside-down world, where the next card must be equal or lower
export function canPlayOn(rank, pile, inverted = false) {
  if (SPECIAL.has(rank)) return true;
  const top = effectiveTop(pile);
  if (!top || top.rank === 2) return true;
  if (top.rank === 9) return rank < 9;
  return inverted ? rank <= top.rank : rank >= top.rank;
}

// What the chaos wheel can land on in Extreme mode:
// reverse: the order of play turns around.
// handswap: everyone passes their hand on to the next player.
// inverted: for one round, cards must be equal or lower.
// robin: whoever holds the most hand cards gives 2 of them to whoever holds the fewest.
// xray: for one round, everyone sees all hand cards.
// secret: a random player gets an extra face-down card in a new spot, from the deck or, once that
//   is empty, one of the burned cards.
// curse: the whole pile goes to a random player.
// soulswap: two random players swap everything: hand, face-up and face-down cards.
// tornado: all hand cards are gathered, shuffled and dealt out again, everyone keeps their count.
// skip: whoever's turn it just became is skipped.
export const CHAOS = ['reverse', 'handswap', 'inverted', 'robin', 'xray', 'secret', 'curse', 'soulswap', 'tornado', 'skip'];

export function shuffle(cards, rng = Math.random) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

export class Game {
  // starter: the last round's Shithead, who opens the next round
  constructor(players, rng = Math.random, starter = null, { extreme = false, beforeChaos } = {}) {
    this.rng = rng;
    this.starter = starter;
    this.extreme = extreme;
    this.beforeChaos = beforeChaos;
    this.dir = 1;
    this.inverted = 0; // turns left in the upside-down world
    this.xray = 0; // turns left with all hands open
    this.chaos = null;
    this.chaosIn = this.chaosGap();
    if (players.length < 2 || players.length > MAX_PLAYERS) throw new Error('2 bis 8 Spieler');
    this.decks = players.length > 5 ? 2 : 1;
    const cards = [];
    for (let d = 0; d < this.decks; d++) {
      for (const suit of Object.keys(SUIT_SYMBOLS)) {
        for (let rank = 2; rank <= 14; rank++) cards.push({ rank, suit });
      }
    }
    shuffle(cards, rng);
    // Ids are assigned after shuffling so they reveal nothing about face-down cards.
    cards.forEach((card, i) => {
      card.id = i;
      if (rng() < SHINY_CHANCE) card.shiny = true;
    });
    if (!cards.some((card) => card.shiny)) cards[Math.floor(rng() * cards.length)].shiny = true;
    this.nextId = cards.length;
    this.players = players.map(({ id, name }) => ({
      id,
      name,
      down: cards.splice(0, 3),
      up: cards.splice(0, 3),
      hand: cards.splice(0, 3),
      ready: false,
      place: null,
      left: false,
    }));
    // Face-down and face-up cards keep their place on the table, so a played one leaves a gap.
    for (const p of this.players) for (const zone of [p.down, p.up]) zone.forEach((c, i) => (c.slot = i));
    this.deck = cards;
    this.pile = [];
    this.burned = 0;
    this.graveyard = []; // burned cards, for the chaos wheel's secret card
    this.phase = 'swap';
    this.turn = null;
    this.finished = [];
    this.shithead = null;
    this.log = [];
    this.felt = 'vegas';
    this.slot = null;
    this.seq = 0;
    // what each player did this round, for the awards at the end and the rivalries in the stats:
    // biggest pile taken, burns, blind cards that fit, and per victim the 9s that made them pick
    // up and the pokes and throws they got
    this.stats = Object.fromEntries(this.players.map((p) => [p.id, { biggest: 0, burns: 0, blind: 0, nines: {}, pelts: {} }]));
    this.lastPlay = null;
  }

  chaosGap() {
    return 2 + Math.floor(this.rng() * 3);
  }

  fits(rank) {
    return canPlayOn(rank, this.pile, this.inverted > 0);
  }

  // The chance that a random rank fits on the pile, shown while a blind card is being revealed.
  odds() {
    let n = 0;
    for (let rank = 2; rank <= 14; rank++) if (this.fits(rank)) n++;
    return n / 13;
  }

  // Someone takes cards from the pile; a 9 that forced it counts for whoever played it.
  tookPile(p, count) {
    const s = this.stats[p.id];
    s.biggest = Math.max(s.biggest, count);
    const nine = this.lastPlay?.rank === 9 && this.lastPlay.by !== p.id && this.stats[this.lastPlay.by];
    if (nine) nine.nines[p.id] = (nine.nines[p.id] ?? 0) + 1;
    this.lastPlay = null;
  }

  // A poke or a thrown thing, counted while the round runs.
  pelt(from, to) {
    const s = this.stats[from];
    if (this.phase === 'over' || !s || !this.stats[to] || from === to) return;
    s.pelts[to] = (s.pelts[to] ?? 0) + 1;
  }

  // Up to three awards for the round: whoever stood out most in something, past a minimum.
  awards() {
    const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
    const best = (score, min) => {
      let top = null;
      for (const p of this.players) {
        const n = score(this.stats[p.id]);
        if (n >= min && (!top || n > top.n)) top = { id: p.id, n };
      }
      return top;
    };
    return [
      ['vacuum', best((s) => s.biggest, 5)],
      ['pyro', best((s) => s.burns, 2)],
      ['nine', best((s) => sum(s.nines), 2)],
      ['lucky', best((s) => s.blind, 2)],
      ['pest', best((s) => sum(s.pelts), 10)],
    ]
      .filter(([, a]) => a)
      .slice(0, 3)
      .map(([kind, a]) => ({ kind, ...a }));
  }

  // Entries about moves carry who made them and with which cards, so clients can animate them.
  addLog(text, kind = 'info', move = {}) {
    this.log.push({ seq: ++this.seq, text, kind, ...move });
    if (this.log.length > 30) this.log.shift();
  }

  player(id) {
    const p = this.players.find((p) => p.id === id);
    if (!p) throw new Error('Du spielst in dieser Runde nicht mit');
    return p;
  }

  active() {
    return this.players.filter((p) => p.place === null && !p.left);
  }

  zone(p) {
    if (p.hand.length) return 'hand';
    if (p.up.length) return 'up';
    if (p.down.length) return 'down';
    return null;
  }

  swap(id, handId, upId) {
    if (this.phase !== 'swap') throw new Error('Tauschen geht nur vor Spielbeginn');
    const p = this.player(id);
    if (p.ready) throw new Error('Du bist schon bereit');
    const hi = p.hand.findIndex((c) => c.id === handId);
    const ui = p.up.findIndex((c) => c.id === upId);
    if (hi < 0 || ui < 0) throw new Error('Ungültige Karte');
    [p.hand[hi], p.up[ui]] = [p.up[ui], p.hand[hi]];
    [p.up[ui].slot, p.hand[hi].slot] = [p.hand[hi].slot, undefined]; // the new card takes over the place
  }

  setReady(id) {
    if (this.phase !== 'swap') throw new Error('Das Spiel läuft schon');
    this.player(id).ready = true;
    this.startIfReady();
  }

  startIfReady() {
    if (!this.active().every((p) => p.ready)) return;
    this.phase = 'play';
    let best = null;
    for (const p of this.active()) {
      for (const c of p.hand) {
        if (!SPECIAL.has(c.rank) && (!best || c.rank < best.rank)) best = { rank: c.rank, p };
      }
    }
    const shithead = this.active().find((p) => p.id === this.starter);
    const starter = shithead ?? (best ? best.p : this.active()[0]);
    this.turn = starter.id;
    let text = `${starter.name} beginnt`;
    if (shithead) text = `💩 ${starter.name} war der Shithead und fängt an`;
    else if (best) text = `${starter.name} hat die niedrigste Karte (${rankName(best.rank)}) und beginnt`;
    this.addLog(text, 'start', { by: starter.id });
  }

  requireTurn(id) {
    if (this.phase !== 'play') throw new Error('Das Spiel läuft gerade nicht');
    if (this.turn !== id) throw new Error('Du bist nicht dran');
    return this.player(id);
  }

  playableIds(id) {
    if (this.phase !== 'play' || this.turn !== id) return [];
    const p = this.player(id);
    const zone = this.zone(p);
    if (zone === 'down' || this.mustTakeUp(p)) return p[zone].map((c) => c.id);
    return p[zone].filter((c) => this.fits(c.rank)).map((c) => c.id);
  }

  // Playing face-up cards and none fits: one of them must go up together with the pile.
  mustTakeUp(p) {
    return this.zone(p) === 'up' && !p.up.some((c) => this.fits(c.rank));
  }

  canPickUp(id) {
    if (this.phase !== 'play' || this.turn !== id) return false;
    const p = this.player(id);
    return this.zone(p) !== 'down' && this.pile.length > 0 && !this.mustTakeUp(p);
  }

  // speed: how hard the cards were flicked, only for the show
  play(id, ids, { speed = 0 } = {}) {
    const p = this.requireTurn(id);
    if (!Array.isArray(ids) || ids.length === 0) throw new Error('Keine Karte gewählt');
    if (new Set(ids).size !== ids.length) throw new Error('Ungültige Karten');
    const zone = this.zone(p);
    const cards = ids.map((cid) => p[zone].find((c) => c.id === cid));
    if (cards.some((c) => !c)) throw new Error('Diese Karte kannst du gerade nicht spielen');
    const shown = speed > 0 ? { speed } : {};

    let blind = null;
    if (zone === 'down') {
      if (cards.length !== 1) throw new Error('Nur eine verdeckte Karte auf einmal');
      const [card] = cards;
      // how likely it was to fit, and whether it was the very last card
      blind = { blind: true, odds: this.odds(), last: p.down.length === 1 };
      p.down = p.down.filter((c) => c !== card);
      if (!this.fits(card.rank)) {
        const count = this.pile.length + 1;
        this.tookPile(p, count);
        p.hand.push(...this.pile, card);
        this.pile = [];
        this.addLog(`${p.name} deckt ${cardLabel(card)} auf – passt nicht! Nimmt ${count} Karten auf`, 'pickup', { by: p.id, count, cards: [card], ...blind });
        this.noteBlind(blind);
        this.advance();
        return;
      }
      this.stats[p.id].blind++;
    } else {
      if (!cards.every((c) => c.rank === cards[0].rank)) throw new Error('Nur Karten mit gleichem Wert zusammen');
      if (this.mustTakeUp(p)) {
        const count = this.pile.length + cards.length;
        this.tookPile(p, count);
        p.up = p.up.filter((c) => !cards.includes(c));
        p.hand.push(...this.pile, ...cards);
        this.pile = [];
        this.addLog(`${p.name} legt ${cards.map(cardLabel).join(' ')} – passt nicht! Nimmt ${count} Karten auf`, 'pickup', { by: p.id, count, cards, ...shown });
        this.advance();
        return;
      }
      if (!this.fits(cards[0].rank)) throw new Error('Die Karte passt nicht auf den Stapel');
      p[zone] = p[zone].filter((c) => !cards.includes(c));
    }

    this.pile.push(...cards);
    const rank = cards[0].rank;
    const what = cards.length > 1 ? `${cards.length}× ${rankName(rank)}` : cardLabel(cards[0]);
    this.addLog(`${p.name}${zone === 'down' ? ' deckt auf und' : ''} legt ${what}`, 'play', { by: p.id, cards, ...shown, ...blind });
    const played = this.log.at(-1);
    if (blind) this.noteBlind(blind);
    this.lastPlay = { by: p.id, rank };
    if (rank === 14) this.spinSlot(cards.length);

    // 7s are transparent here too: 4, 4, 7, 4, 4 are four 4s
    let sameOnTop = 0;
    for (const c of this.pile.toReversed()) {
      if (c.rank === rank) sameOnTop++;
      else if (c.rank !== 7) break;
    }
    const burn = rank === 10 || sameOnTop >= 4;
    if (burn) {
      this.burned += this.pile.length;
      this.graveyard.push(...this.pile);
      this.addLog(rank === 10 ? `💥 BOOM! ${p.name} sprengt den Stapel mit einer 10!` : `💥 BOOM! Vier gleiche – ${p.name} sprengt den Stapel!`, 'burn');
      // all four 10s at once (or more, with two decks): a mega blast, purely for the show;
      // every 10 drops its own bomb, up to four
      const kind = rank === 10 ? (cards.length >= 4 ? 'mega' : 'ten') : 'four';
      this.lastBurn = { seq: this.seq, cards: this.pile.slice(-6), kind, bombs: rank === 10 ? Math.min(cards.length, 4) : 1 };
      this.stats[p.id].burns++;
      this.lastPlay = null;
      this.pile = [];
    }

    // Four of a kind: the same player goes again and only draws when the turn really ends,
    // or right away if the hand is empty, so face-up cards never come before the deck is gone.
    const again = burn && rank !== 10;
    if (!again || !p.hand.length) while (p.hand.length < 3 && this.deck.length) p.hand.push(this.deck.pop());
    if (zone === 'hand' && !p.hand.length) played.lastHand = true; // the hand is gone for good: BÄM
    const done = !p.hand.length && !p.up.length && !p.down.length;
    if (done) this.finish(p);
    if (this.phase === 'over') return;
    if (again && !done) return;
    this.advance();
  }

  // A blind card that might not have fit is revealed slowly on every screen; bots wait for it.
  noteBlind(blind) {
    if (blind.odds < 1) this.lastBlind = { seq: this.log.at(-1).seq, last: blind.last };
  }

  // Three reels; a pair or triple picks the new felt, otherwise the middle reel does.
  // Several aces at once always hit the jackpot: three of the same.
  // The reels never show the current felt, so the table always moves somewhere else.
  spinSlot(aces = 1) {
    const others = FELTS.filter((f) => f !== this.felt);
    const pick = () => others[Math.floor(this.rng() * others.length)];
    const reels = aces > 1 ? Array(3).fill(pick()) : [pick(), pick(), pick()];
    this.felt = reels.find((s, i) => reels.indexOf(s) !== i) ?? reels[1];
    this.slot = { seq: this.seq, reels, felt: this.felt, aces };
  }

  pickUp(id) {
    const p = this.requireTurn(id);
    if (!this.canPickUp(id)) {
      if (!this.pile.length) throw new Error('Der Stapel ist leer');
      throw new Error(this.zone(p) === 'down' ? 'Verdeckte Karten musst du aufdecken' : 'Nichts passt: Leg eine offene Karte, sie kommt mit dem Stapel auf die Hand');
    }
    const count = this.pile.length;
    this.tookPile(p, count);
    p.hand.push(...this.pile);
    this.pile = [];
    this.addLog(`${p.name} nimmt den Stapel auf (${count} ${count === 1 ? 'Karte' : 'Karten'})`, 'pickup', { by: p.id, count });
    this.advance();
  }

  // A player leaving mid-round: their cards are removed from play.
  // If that leaves only one player, the round ends and the quitter is the Shithead.
  leave(id) {
    const p = this.players.find((p) => p.id === id);
    if (!p || p.left || this.phase === 'over') return;
    const wasActive = p.place === null;
    p.left = true;
    this.burned += p.hand.length + p.up.length + p.down.length;
    p.hand = [];
    p.up = [];
    p.down = [];
    this.addLog(`${p.name} hat das Spiel verlassen`);
    if (!wasActive) return;
    const rest = this.active();
    if (rest.length <= 1) {
      for (const q of rest) this.placePlayer(q);
      this.end(p);
      return;
    }
    if (this.phase === 'swap') this.startIfReady();
    else if (this.turn === id) this.advance();
  }

  placePlayer(p) {
    this.finished.push(p.id);
    p.place = this.finished.length;
  }

  finish(p) {
    this.placePlayer(p);
    this.addLog(`🏆 ${p.name} ist raus – Platz ${p.place}!`, 'finish', { by: p.id });
    const rest = this.active();
    if (rest.length <= 1) this.end(rest[0]);
  }

  end(shithead) {
    this.phase = 'over';
    this.turn = null;
    this.shithead = shithead?.id ?? null;
    this.shitheadCards = shithead ? shithead.hand.length + shithead.up.length + shithead.down.length : 0;
    if (shithead) this.addLog(`💩 ${shithead.name} ist der Shithead!`, 'over');
  }

  advance() {
    this.step();
    if (!this.extreme) return;
    if (this.inverted) this.inverted--;
    if (this.xray) this.xray--;
    if (--this.chaosIn <= 0) this.spinChaos();
  }

  step() {
    const n = this.players.length;
    let i = this.players.findIndex((p) => p.id === this.turn);
    do i = (i + this.dir + n) % n;
    while (this.players[i].place !== null || this.players[i].left);
    this.turn = this.players[i].id;
  }

  // The chaos wheel only lands on what changes something right now.
  spinChaos(effect) {
    this.chaosIn = this.chaosGap();
    const active = this.active();
    const counts = active.map((p) => p.hand.length);
    const options = CHAOS.filter((e) => {
      if (e === 'reverse') return active.length > 2; // with two left, both directions are the same
      if (e === 'handswap') return counts.every((c) => c > 0); // nobody may run out of cards by it
      if (e === 'robin') return Math.max(...counts) >= Math.min(...counts) + 3;
      if (e === 'secret') return this.deck.length > 0 || this.graveyard.length > 0;
      if (e === 'curse') return this.pile.length > 0;
      if (e === 'tornado') return counts.filter((c) => c > 0).length >= 2;
      return true;
    });
    const pick = (list) => list[Math.floor(this.rng() * list.length)];
    effect ??= pick(options);
    const chaos = { effect };
    this.beforeChaos?.(this, effect);
    if (effect === 'reverse') this.dir = -this.dir;
    if (effect === 'inverted') this.inverted = active.length;
    if (effect === 'xray') this.xray = active.length;
    if (effect === 'handswap') {
      // in the order of play: everyone gets the hand of the one before them
      const ring = this.dir > 0 ? active : active.toReversed();
      const hands = ring.map((p) => p.hand);
      ring.forEach((p, i) => (p.hand = hands[(i - 1 + ring.length) % ring.length]));
      chaos.ring = ring.map((p) => p.id);
    }
    if (effect === 'robin') {
      const most = Math.max(...counts);
      const fewest = Math.min(...counts);
      const rich = pick(active.filter((p) => p.hand.length === most));
      const poor = pick(active.filter((p) => p.hand.length === fewest));
      const given = shuffle([...rich.hand], this.rng).slice(0, 2);
      rich.hand = rich.hand.filter((c) => !given.includes(c));
      poor.hand.push(...given);
      chaos.from = rich.id;
      chaos.to = poor.id;
    }
    if (effect === 'secret') {
      const p = pick(active);
      chaos.fromDeck = this.deck.length > 0;
      let card;
      if (chaos.fromDeck) card = this.deck.pop();
      else {
        card = this.graveyard.splice(Math.floor(this.rng() * this.graveyard.length), 1)[0];
        this.burned--;
        card.id = this.nextId++; // everyone saw it burn; a new id keeps it secret
      }
      // the first free spot on the table: a gap left by played cards, else a new fourth one
      let slot = 0;
      while ([...p.down, ...p.up].some((c) => c.slot === slot)) slot++;
      card.slot = slot;
      p.down.push(card);
      chaos.to = p.id;
    }
    if (effect === 'curse') {
      const p = pick(active);
      chaos.to = p.id;
      chaos.count = this.pile.length;
      p.hand.push(...this.pile);
      this.pile = [];
    }
    if (effect === 'soulswap') {
      const a = pick(active);
      const b = pick(active.filter((p) => p !== a));
      for (const zone of ['hand', 'up', 'down']) [a[zone], b[zone]] = [b[zone], a[zone]];
      chaos.a = a.id;
      chaos.b = b.id;
    }
    if (effect === 'tornado') {
      const all = shuffle(active.flatMap((p) => p.hand), this.rng);
      for (const p of active) p.hand = all.splice(0, p.hand.length);
    }
    if (effect === 'skip') {
      chaos.skipped = this.turn;
      this.step();
    }
    this.addLog(`🎡 Chaos-Rad: ${effect}`, 'chaos');
    this.chaos = { seq: this.seq, ...chaos };
  }

  view(viewerId) {
    const me = this.players.find((p) => p.id === viewerId && !p.left);
    // Once you are out (or the round is over) there is nothing left to hide from you.
    const reveal = this.phase === 'over' || !!me?.place;
    return {
      phase: this.phase,
      turn: this.turn,
      decks: this.decks,
      deckCount: this.deck.length,
      pile: this.pile.slice(-6),
      pileCount: this.pile.length,
      burned: this.burned,
      lastBurn: this.lastBurn ?? null,
      felt: this.felt,
      extreme: this.extreme,
      dir: this.dir,
      inverted: this.inverted,
      xray: this.xray,
      chaos: this.chaos,
      shitheadCards: this.shitheadCards ?? 0,
      awards: this.phase === 'over' ? this.awards() : null,
      slot: this.slot,
      shithead: this.shithead,
      log: this.log.slice(-10),
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        handCount: p.hand.length,
        up: p.up,
        downCount: p.down.length,
        downSlots: p.down.map((c, i) => c.slot ?? i),
        ...(this.xray > 0 && { hand: p.hand }),
        ...(reveal && { hand: p.hand, down: p.down }),
        ready: p.ready,
        place: p.place,
        left: p.left,
      })),
      me: me && {
        hand: me.hand,
        up: me.up,
        // face-down cards stay hidden even from their owner, until the round is over
        down: this.phase === 'over' ? me.down : me.down.map((c, i) => ({ id: c.id, slot: c.slot ?? i })),
        zone: this.zone(me),
        ready: me.ready,
        playable: this.playableIds(me.id),
        canPickUp: this.canPickUp(me.id),
        mustTakeUp: this.phase === 'play' && this.turn === me.id && this.pile.length > 0 && this.mustTakeUp(me),
      },
    };
  }
}
