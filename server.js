import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { Game, MAX_PLAYERS, SPECIAL, shuffle } from './game.js';

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = join(import.meta.dirname, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/manifest+json',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

// What the browser runs. Open pages reconnect after a deploy, see a different version and reload.
const VERSION = createHash('sha256')
  .update(['index.html', 'app.js', 'style.css'].map((f) => readFileSync(join(PUBLIC, f), 'utf8')).join('\0'))
  .digest('hex')
  .slice(0, 12);

const server = http.createServer(async (req, res) => {
  try {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const file = join(PUBLIC, path === '/' ? 'index.html' : path);
    if (!file.startsWith(PUBLIC + '/') || !TYPES[extname(file)]) throw new Error('not found');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)], 'Cache-Control': 'no-cache' }).end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
});

const rooms = new Map();

// ---------- what outlives rooms and restarts: a small SQLite database ----------
// Every finished game and everyone's shiny collection. Every browser keeps a secret key; the
// player id is derived from it, so ids can be shown to everyone without letting anyone take
// over someone else's seat.

const DB_FILE = process.env.DB_FILE || join(import.meta.dirname, 'data', 'shithead.db');
mkdirSync(dirname(DB_FILE), { recursive: true });
const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS matches (id INTEGER PRIMARY KEY, room TEXT NOT NULL, round INTEGER NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS match_players (
    match_id INTEGER NOT NULL REFERENCES matches (id),
    player_id TEXT NOT NULL,
    name TEXT NOT NULL,
    bot INTEGER NOT NULL,
    place INTEGER, -- null: left the round
    shithead INTEGER NOT NULL,
    PRIMARY KEY (match_id, player_id)
  );
  CREATE INDEX IF NOT EXISTS match_players_by_player ON match_players (player_id, match_id);
  -- what happened in a game: per player biggest pile taken, burns and blind cards that fit
  -- (target ''), and per victim the 9s that made them pick up and the pokes and throws ('nine', 'pelt')
  CREATE TABLE IF NOT EXISTS match_stats (
    match_id INTEGER NOT NULL REFERENCES matches (id),
    player_id TEXT NOT NULL,
    stat TEXT NOT NULL,
    target_id TEXT NOT NULL,
    n INTEGER NOT NULL,
    PRIMARY KEY (match_id, player_id, stat, target_id)
  );
  CREATE TABLE IF NOT EXISTS dex (player_id TEXT NOT NULL, card TEXT NOT NULL, at INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (player_id, card));
`);
const sql = {
  addMatch: db.prepare('INSERT INTO matches (room, round, at) VALUES (?, ?, ?)'),
  addMatchPlayer: db.prepare('INSERT INTO match_players VALUES (?, ?, ?, ?, ?, ?)'),
  addMatchStat: db.prepare('INSERT INTO match_stats VALUES (?, ?, ?, ?, ?)'),
  matchStats: db.prepare('SELECT match_id, player_id, stat, target_id, n FROM match_stats WHERE match_id IN (SELECT value FROM json_each(?))'),
  lastMatch: db.prepare('SELECT max(id) AS id FROM matches'),
  // the last 200 games that every one of the given players (a JSON array of ids) played in
  history: db.prepare(`
    SELECT m.id, m.room, m.round, m.at, mp.player_id, mp.name, mp.bot, mp.place, mp.shithead
    FROM matches m JOIN match_players mp ON mp.match_id = m.id
    WHERE m.id IN (
      SELECT match_id FROM match_players WHERE player_id IN (SELECT value FROM json_each(:ids))
      GROUP BY match_id HAVING count(*) = json_array_length(:ids)
      ORDER BY match_id DESC LIMIT 200)
    ORDER BY m.id, coalesce(mp.place, 99)`),
  catchCard: db.prepare('INSERT INTO dex VALUES (?, ?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1'),
  dex: db.prepare('SELECT card, at, n FROM dex WHERE player_id = ?'),
};

function profileId(key) {
  if (typeof key !== 'string' || key.length < 16 || key.length > 128) throw new Error('Ungültiger Spieler-Schlüssel');
  return createHash('sha256').update(key).digest('hex').slice(0, 24);
}

// The games all these players played together, oldest first: their history and the stats built from it.
function historyOf(ids) {
  const matches = new Map();
  for (const r of sql.history.all({ ids: JSON.stringify(ids) })) {
    if (!matches.has(r.id)) matches.set(r.id, { room: r.room, round: r.round, at: r.at, players: [], stats: [] });
    matches.get(r.id).players.push({ id: r.player_id, name: r.name, bot: !!r.bot, place: r.place, shithead: !!r.shithead });
  }
  // as [player, stat, target, n], to keep the message small
  for (const r of sql.matchStats.all(JSON.stringify([...matches.keys()]))) matches.get(r.match_id).stats.push([r.player_id, r.stat, r.target_id, r.n]);
  return [...matches.values()];
}

function recordMatch(room) {
  const g = room.game;
  const placed = g.players.filter((p) => p.place).length;
  db.exec('BEGIN');
  const { lastInsertRowid } = sql.addMatch.run(room.code, room.round, Date.now());
  for (const p of g.players) {
    const bot = room.players.some((q) => q.id === p.id && q.bot);
    const place = p.place ?? (p.id === g.shithead ? placed + 1 : null);
    sql.addMatchPlayer.run(lastInsertRowid, p.id, p.name, bot ? 1 : 0, place, p.id === g.shithead ? 1 : 0);
    const s = g.stats[p.id];
    for (const stat of ['biggest', 'burns', 'blind']) if (s[stat]) sql.addMatchStat.run(lastInsertRowid, p.id, stat, '', s[stat]);
    for (const [stat, victims] of [['nine', s.nines], ['pelt', s.pelts]]) {
      for (const [target, n] of Object.entries(victims)) sql.addMatchStat.run(lastInsertRowid, p.id, stat, target, n);
    }
  }
  db.exec('COMMIT');
}

// History of the games everyone in `ids` played together, and my shiny collection: each only
// when it changed since this connection last got it.
function personal(ws, ids) {
  const out = {};
  const historyKey = `${ids}#${sql.lastMatch.get().id}`;
  if (ws.historyKey !== historyKey) {
    ws.historyKey = historyKey;
    out.history = historyOf(ids);
  }
  const dex = Object.fromEntries(sql.dex.all(ws.profile).map((r) => [r.card, { at: r.at, n: r.n }]));
  const dexKey = JSON.stringify(dex);
  if (ws.dexSent !== dexKey) {
    ws.dexSent = dexKey;
    out.dex = dex;
  }
  return out;
}

// A shiny card is caught by whoever holds it, has it lying face up in front of them, or plays it.
function catchShinies(room) {
  const g = room.game;
  if (!g) return;
  g.caught ??= new Set();
  const take = (pid, c) => {
    if (!c.shiny || g.caught.has(`${pid}:${c.id}`) || room.players.some((q) => q.id === pid && q.bot)) return;
    g.caught.add(`${pid}:${c.id}`);
    sql.catchCard.run(pid, `${c.rank}${c.suit}`, Date.now());
  };
  for (const p of g.players) if (!p.left) for (const c of [...p.hand, ...p.up]) take(p.id, c);
  for (const e of g.log) if (e.kind === 'play' && e.seq > (g.caughtSeq ?? 0)) for (const c of e.cards) take(e.by, c);
  g.caughtSeq = g.seq;
}

const BOT_NAMES = ['Robo-Rudi', 'Blech-Bernd', 'Chip-Charlotte', 'Byte-Benno', 'Servo-Susi', 'Bit-Brigitte', 'Kolben-Klaus'];
const BOT_DELAY = 1500; // plus up to 0.8 s, so bots feel like people thinking
// how long the bomb falls before a burn explodes (BOMB in public/app.js), plus the chain when
// several 10s go off one by one (bombChain there); bots wait for it
const BOMB_BUILDUP = { ten: 1800, four: 3200, mega: 3200 };
const bombWait = (burn) => BOMB_BUILDUP[burn.kind] + (burn.bombs > 1 ? burn.bombs * 170 + 60 : 0);
// a blind card that may not fit is held up and revealed slowly (blindReveal in public/app.js)
const BLIND_REVEAL = { card: 2300, last: 3100 };
// what can be thrown at someone's seat; 'card' is a flung card bouncing off it
const THROWABLES = ['tomato', 'egg', 'poop', 'rose', 'beer', 'octopus', 'card'];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

function newCode() {
  let code;
  do code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  while (rooms.has(code));
  return code;
}

function cleanName(room, name) {
  const base = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 16) || 'Spieler';
  let candidate = base;
  for (let n = 2; room.players.some((p) => p.name === candidate); n++) candidate = `${base} (${n})`;
  return candidate;
}

function send(ws, msg) {
  if (ws?.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function pauseForChaos(room, game, effect) {
  const since = room.gameSeq;
  const move = game.log.findLast((e) => e.seq > since && (e.kind === 'play' || e.kind === 'pickup'));
  const burn = game.lastBurn?.seq > since ? bombWait(game.lastBurn) + 1100 : 0;
  const slot = game.slot?.seq > since ? Math.max(2900, 2600 + (game.slot.aces - 1) * 260) : 0;
  const blind = game.lastBlind?.seq > since ? BLIND_REVEAL[game.lastBlind.last ? 'last' : 'card'] : 0;
  const pickup = move?.kind === 'pickup' ? (move.cards?.length ? 950 : 150) + (Math.min(move.count, 18) - 1) * 45 + 550 : 0;
  const lead = Math.max(burn, slot, pickup, move ? 850 : 0);
  // Time for the last moving card or seat reaction in chaosEffect (public/app.js).
  const motion = { reverse: 1300, handswap: 2000, inverted: 1150, robin: 1650, xray: 1300,
    secret: 1600, curse: 1500, soulswap: 1600, tornado: 2050, skip: 2100 }[effect];
  // Extra read time for effects whose quip names people; the result banner stays up through motion too.
  const announce = { robin: 1200, soulswap: 1200, handswap: 1100 }[effect] ?? 900;
  // Capture a separate, already redacted view for each player before the wheel moves any cards.
  const before = new Map(room.players.filter((p) => !p.bot).map((p) => [p.id, structuredClone(game.view(p.id))]));
  const timing = { lead, spin: 1450, announce, motion, settle: effect === 'inverted' ? 750 : 250 };
  const pause = room.chaosPause = { game, before, timing };
  setTimeout(() => {
    if (rooms.get(room.code) !== room || room.chaosPause !== pause || room.game !== game) return;
    room.chaosPause = null;
    broadcast(room);
  }, blind + lead + timing.spin + timing.announce + motion + timing.settle);
}

function broadcast(room) {
  // The last round's Shithead wears the crown of shame until the next round ends.
  if (room.game?.phase === 'over' && room.game.shithead) room.lastShithead = room.game.shithead;
  // Every finished round goes into the database.
  const g = room.game;
  room.gameSeq = g?.seq ?? 0;
  if (room.chaosPause && (room.chaosPause.game !== g || g.phase !== 'play')) room.chaosPause = null;
  const pause = room.chaosPause;
  catchShinies(room);
  if (g?.phase === 'over' && room.recorded !== room.round) {
    room.recorded = room.round;
    recordMatch(room);
  }
  const online = new Set(room.players.filter((p) => p.ws).map((p) => p.id));
  // the history shown in a room: the games everyone here (bots aside) played together
  const humans = room.players.filter((q) => !q.bot).map((q) => q.id).sort();
  for (const p of room.players) {
    if (!p.ws) continue;
    const game = room.game?.view(p.id) ?? null;
    const before = pause?.before.get(p.id);
    for (const view of [game, before]) {
      for (const gp of view?.players ?? []) {
        gp.bot = room.players.some((q) => q.id === gp.id && q.bot);
        gp.connected = online.has(gp.id) || gp.bot;
      }
    }
    send(p.ws, {
      t: 'state',
      code: room.code,
      you: p.id,
      hostId: room.hostId,
      round: room.round,
      lastShithead: room.lastShithead ?? null,
      extreme: !!room.extreme,
      players: room.players.map((q) => ({ id: q.id, name: q.name, connected: !!q.ws || !!q.bot, bot: !!q.bot })),
      game,
      ...(pause && { chaosPause: { ...pause.timing, before } }),
      ...personal(p.ws, humans),
    });
  }
  scheduleBots(room);
}

// ---------- bots: server-side players that move after a short pause ----------

function scheduleBots(room) {
  const g = room.game;
  if (!g) return;
  const burnSeq = g.lastBurn?.seq ?? 0;
  const afterBurn = burnSeq && burnSeq !== room.botBurnSeq ? g.lastBurn : null;
  room.botBurnSeq = burnSeq;
  const blindSeq = g.lastBlind?.seq ?? 0;
  const afterBlind = blindSeq && blindSeq !== room.botBlindSeq ? g.lastBlind : null;
  room.botBlindSeq = blindSeq;
  if (room.botTimer || room.chaosPause) return;
  const isBot = (id) => room.players.some((q) => q.id === id && q.bot);
  const due =
    g.phase === 'swap' ? g.players.some((p) => isBot(p.id) && !p.ready && !p.left) : g.phase === 'play' && isBot(g.turn);
  if (!due) return;
  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    if (rooms.get(room.code) !== room || room.game !== g || room.chaosPause) {
      if (rooms.get(room.code) === room) scheduleBots(room);
      return;
    }
    try {
      botStep(room);
    } catch (err) {
      console.error('Bot-Fehler', err);
    }
    broadcast(room);
  }, (g.phase === 'swap' ? BOT_DELAY * 2 : BOT_DELAY + Math.random() * 800) + (afterBurn ? bombWait(afterBurn) : 0) + (afterBlind ? BLIND_REVEAL[afterBlind.last ? 'last' : 'card'] : 0));
}

function botStep(room) {
  const g = room.game;
  const bots = room.players.filter((q) => q.bot).map((q) => q.id);
  if (g.phase === 'swap') {
    for (const p of g.players) if (bots.includes(p.id) && !p.ready && !p.left) g.setReady(p.id);
    return;
  }
  const id = g.turn;
  if (g.phase !== 'play' || !bots.includes(id)) return;
  const p = g.player(id);
  const zone = g.zone(p);
  const playable = g.playableIds(id);
  if (!playable.length) return g.pickUp(id);
  if (zone === 'down') return g.play(id, [playable[Math.floor(Math.random() * playable.length)]]);
  // Get rid of the lowest normal cards first and keep the special ones for later.
  const cards = p[zone].filter((c) => playable.includes(c.id));
  const score = (c) => c.rank + (SPECIAL.has(c.rank) ? 100 : 0);
  const best = cards.reduce((a, b) => (score(b) < score(a) ? b : a));
  g.play(id, cards.filter((c) => c.rank === best.rank).map((c) => c.id));
}

function attach(ws, room, player) {
  const previous = ws.session;
  if (previous && previous.player !== player) {
    previous.player.ws = null;
    broadcast(previous.room);
  }
  if (player.ws && player.ws !== ws) {
    player.ws.session = null;
    send(player.ws, { t: 'replaced' });
    player.ws.close();
  }
  player.ws = ws;
  ws.session = { room, player };
  room.emptySince = null;
  send(ws, { t: 'session', code: room.code });
  broadcast(room);
}

function addPlayer(ws, room, name) {
  // whoever is already in the room just takes their seat again
  const seat = room.players.find((p) => p.id === ws.profile);
  if (seat) return attach(ws, room, seat);
  if (room.players.length >= MAX_PLAYERS) throw new Error('Der Raum ist voll (max. 8 Spieler)');
  const player = { id: ws.profile, name: cleanName(room, name), ws: null };
  room.players.push(player);
  room.hostId ??= player.id;
  attach(ws, room, player);
}

function removePlayer(room, player) {
  room.players = room.players.filter((p) => p !== player);
  room.game?.leave(player.id);
  if (player.ws) {
    player.ws.session = null;
    send(player.ws, { t: 'left', ...personal(player.ws, [player.id]) });
  }
  if (!room.players.some((p) => !p.bot)) {
    clearTimeout(room.botTimer);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === player.id) room.hostId = room.players.find((p) => !p.bot).id;
  broadcast(room);
}

function handle(ws, msg) {
  // the first message of every connection says who this is
  if (msg.t === 'hello') {
    ws.profile = profileId(msg.key);
    send(ws, { t: 'me', id: ws.profile, v: VERSION, ...personal(ws, [ws.profile]) });
    return;
  }
  if (!ws.profile) throw new Error('Unbekannter Spieler');
  if (msg.t === 'create') {
    const room = { code: newCode(), players: [], hostId: null, game: null, round: 0, emptySince: null };
    rooms.set(room.code, room);
    addPlayer(ws, room, msg.name);
    return;
  }
  if (msg.t === 'join' || msg.t === 'resume') {
    const room = rooms.get(String(msg.code ?? '').toUpperCase().trim());
    if (!room) throw Object.assign(new Error('Raum nicht gefunden'), { code: 'no_room' });
    if (msg.t === 'join') return addPlayer(ws, room, msg.name);
    const player = room.players.find((p) => p.id === ws.profile);
    if (!player) throw Object.assign(new Error('Du bist nicht in diesem Raum'), { code: 'not_member' });
    return attach(ws, room, player);
  }

  if (!ws.session) throw new Error('Du bist in keinem Raum');
  const { room, player } = ws.session;
  const isHost = room.hostId === player.id;
  const game = room.game;
  if (['swap', 'ready', 'play', 'pickup'].includes(msg.t) && !game) throw new Error('Kein Spiel aktiv');
  if (room.chaosPause && (msg.t === 'play' || msg.t === 'pickup')) throw new Error('Warte, bis das Chaos-Rad fertig ist');
  switch (msg.t) {
    case 'start':
      // the host starts the first game; after that anyone can deal the next round, and when two
      // press at once, the second press finds the round already running
      if (!game && !isHost) throw new Error('Nur der Host kann starten');
      if (game && game.phase !== 'over') return;
      if (room.players.length < 2) throw new Error('Mindestens 2 Spieler nötig');
      // new seats every round; the last Shithead opens it
      room.game = new Game(shuffle([...room.players]), Math.random, room.lastShithead, {
        extreme: !!room.extreme,
        beforeChaos: (game, effect) => pauseForChaos(room, game, effect),
      });
      room.round++;
      break;
    case 'extreme':
      // takes effect with the next round
      if (!isHost) throw new Error('Nur der Host kann den Modus wählen');
      room.extreme = !!msg.on;
      break;
    case 'addbot': {
      if (!isHost) throw new Error('Nur der Host kann Bots hinzufügen');
      if (room.players.length >= MAX_PLAYERS) throw new Error('Der Raum ist voll (max. 8 Spieler)');
      const free = BOT_NAMES.filter((n) => !room.players.some((p) => p.name === n));
      const name = (free.length ? free : BOT_NAMES)[Math.floor(Math.random() * (free.length || BOT_NAMES.length))];
      room.players.push({ id: randomUUID(), name: cleanName(room, name), ws: null, bot: true });
      break;
    }
    case 'poke': {
      // tapping someone's seat pokes them: everyone else sees it, the poked one most of all
      const target = room.players.find((q) => q.id === msg.to);
      if (!target || target === player) throw new Error('Ungültige Aktion');
      const now = Date.now();
      player.pokes = (player.pokes ?? []).filter((t) => now - t < 2000);
      if (player.pokes.length >= 6) return;
      player.pokes.push(now);
      room.game?.pelt(player.id, target.id);
      for (const q of room.players) if (q !== player && q.ws) send(q.ws, { t: 'poke', from: player.id, to: target.id });
      return;
    }
    case 'throw': {
      // something thrown at someone's seat, from a long press on it, or a flung card bouncing off it
      const target = room.players.find((q) => q.id === msg.to);
      if (!target || target === player || !THROWABLES.includes(msg.kind)) throw new Error('Ungültige Aktion');
      const now = Date.now();
      player.throws = (player.throws ?? []).filter((t) => now - t < 3000);
      if (player.throws.length >= 6) return;
      player.throws.push(now);
      room.game?.pelt(player.id, target.id);
      for (const q of room.players) if (q !== player && q.ws) send(q.ws, { t: 'throw', from: player.id, to: target.id, kind: msg.kind });
      return;
    }
    case 'doodle': {
      // a scribble on the felt, passed on to everyone else
      const pts = msg.p;
      const ok = Number.isInteger(msg.s) && Array.isArray(pts) && pts.length > 0 && pts.length <= 60
        && pts.every((p) => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === 'number' && v > -4 && v < 5));
      if (!ok) throw new Error('Ungültige Aktion');
      const now = Date.now();
      player.doodles = (player.doodles ?? []).filter((t) => now - t < 1000);
      if (player.doodles.length >= 40) return;
      player.doodles.push(now);
      for (const q of room.players) if (q !== player && q.ws) send(q.ws, { t: 'doodle', from: player.id, s: msg.s, p: pts });
      return;
    }
    case 'tap': {
      // a tap on the scene around the table, shown on every screen; k: the kind of thing it hit
      const ok = [msg.x, msg.y].every((v) => typeof v === 'number' && v > -4 && v < 5) && (msg.k === undefined || /^[a-z]{1,12}$/.test(msg.k));
      if (!ok) throw new Error('Ungültige Aktion');
      const now = Date.now();
      player.taps = (player.taps ?? []).filter((t) => now - t < 1000);
      if (player.taps.length >= 8) return;
      player.taps.push(now);
      for (const q of room.players) if (q !== player && q.ws) send(q.ws, { t: 'tap', x: msg.x, y: msg.y, k: msg.k });
      return;
    }
    case 'abort':
      if (!isHost) throw new Error('Nur der Host kann die Runde abbrechen');
      room.game = null;
      break;
    case 'kick': {
      if (!isHost) throw new Error('Nur der Host kann Spieler entfernen');
      const target = room.players.find((p) => p.id === msg.id);
      if (!target || target === player) throw new Error('Ungültiger Spieler');
      removePlayer(room, target);
      return;
    }
    case 'leave':
      removePlayer(room, player);
      return;
    case 'swap':
      game.swap(player.id, msg.hand, msg.up);
      break;
    case 'ready':
      game.setReady(player.id);
      break;
    case 'play':
      // how hard the cards were flicked, so every screen shows the same landing
      game.play(player.id, msg.cards, { speed: Math.round(Math.min(4, Math.max(0, Number(msg.speed) || 0)) * 100) / 100 });
      break;
    case 'pickup':
      game.pickUp(player.id);
      break;
    default:
      throw new Error('Unbekannte Aktion');
  }
  broadcast(room);
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

wss.on('connection', (ws) => {
  ws.alive = true;
  ws.on('pong', () => (ws.alive = true));
  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      if (!msg || typeof msg !== 'object') throw new Error('Ungültige Nachricht');
      handle(ws, msg);
    } catch (err) {
      send(ws, { t: 'error', message: err.message, code: err.code });
    }
  });
  ws.on('close', () => {
    const session = ws.session;
    if (!session || session.player.ws !== ws) return;
    session.player.ws = null;
    if (!session.room.players.some((p) => p.ws)) session.room.emptySince = Date.now();
    broadcast(session.room);
  });
});

// Drop dead connections (phones going to sleep) and rooms nobody has been in for 30 minutes.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) ws.terminate();
    else {
      ws.alive = false;
      ws.ping();
    }
  }
  for (const [code, room] of rooms) {
    if (room.emptySince && Date.now() - room.emptySince > 30 * 60_000) rooms.delete(code);
  }
}, 30_000);

server.listen(PORT, () => console.log(`Shithead läuft auf http://localhost:${PORT}`));

// A redeploy stops the old container with SIGTERM. Without a handler Node dies from the signal,
// and npm reports that as a failed command, so every deploy looks like a crash.
process.on('SIGTERM', () => process.exit(0));
