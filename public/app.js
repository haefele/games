const SUITS = { S: '♠', H: '♥', D: '♦', C: '♣' };
const RANKS = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const SPECIAL = { 2: '↺', 7: '👻', 9: '↓', 10: '💥' };
const rankName = (r) => RANKS[r] ?? String(r);
// Where the table stands, changed by the ace slot machine: reel symbol and where it goes.
const FELTS = { vegas: ['🎰', 'nach Vegas'], backroom: ['🚬', 'ins Hinterzimmer'], tv: ['📺', 'ins Fernsehen'], saloon: ['🤠', 'in den Saloon'], stammtisch: ['🍺', 'an den Stammtisch'], yacht: ['🛥️', 'auf die Yacht'] };
const DEFAULT_NAMES = ['Herz-Dame', 'Pik-Bube', 'Kreuz-König', 'Karo-Ass', 'Kartenhai', 'Pokerface', 'Glückspilz', 'Joker', 'Bluffmeister', 'Zocker-Zoe', 'Stapel-Stefan', 'Lucky Luke'];
const defaultName = DEFAULT_NAMES[Math.floor(Math.random() * DEFAULT_NAMES.length)];

const app = document.getElementById('app');
const toasts = document.getElementById('toasts');

let ws = null;
let connected = false;
let retry = 0;
let retryTimer = null;
let replaced = false;
let version = null; // of the page the server serves; a new deploy changes it
// Who I am: a secret key made on the first visit. The server derives my player id from it,
// so I get my seat in my rooms back, my history and my shiny collection on every visit.
const myKey =
  localStorage.getItem('shithead-key') ||
  (() => {
    const key = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('shithead-key', key);
    return key;
  })();
let myId = null;
let dex = {}; // my shiny collection: `${rank}${suit}` -> { at, n }
let state = null;
let selected = new Set();
let swapPick = null; // { zone: 'hand' | 'up', id }
let sheet = null; // 'menu' | 'rules' | 'stats'
let matchHistory = []; // finished rounds, oldest first: in a room those everyone here played together, else all of mine
let seen = { code: null, round: null, seq: 0, burn: 0, slot: 0, chaos: 0 };
let slotPending = null;
let chaosShow = null;
let shinySeen = new Set();
let ceremonyPending = false;
let finalePending = false;
let burning = null;
let fireStart = 0;
let prevPileIds = new Set();
let muted = localStorage.getItem('shithead-muted') === '1';
let audio = null;
let boomPending = null; // the burn whose bomb still has to drop: { kind: 'ten' | 'four' | 'mega', bombs }
let boomSeq = 0; // the server's number for that blast, so every screen shows the same quip
let pendingMoves = []; // plays and pickups to animate once the table is rendered
let launch = null; // where my last played card left my fingers
let lastPlay = null; // the last move that put cards on the pile
let pendingPlay = null; // my thrown cards lying on the pile while more of that rank may follow
const FOLLOW_MS = 2200;
let heldStates = null; // states arriving while a blind card is being revealed
let revealed = null; // the revealed blind card, hanging there until its move animates

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- networking ----------

function connect() {
  clearTimeout(retryTimer);
  if (replaced || (ws && ws.readyState <= WebSocket.OPEN)) return;
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    connected = true;
    retry = 0;
    send({ t: 'hello', key: myKey });
    // the room in the address: back to my seat, if I have one there
    const code = new URLSearchParams(location.search).get('room');
    if (code) send({ t: 'resume', code });
    render();
  };
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = () => {
    connected = false;
    render();
    retryTimer = setTimeout(connect, Math.min(4000, 300 * 2 ** retry++));
  };
}

// The game runs in an Amp orb, which pauses about 20 minutes after its last HTTP request; the
// WebSocket alone does not count. While someone has the game open, a tiny request every few
// minutes keeps it awake; when everyone is gone it pauses, and the next visit wakes it again.
function stayAwake() {
  if (document.visibilityState === 'visible') fetch('/icon.svg', { method: 'HEAD', cache: 'no-store' }).catch(() => {});
}
setInterval(stayAwake, 5 * 60_000);

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  stayAwake();
  connect();
});

function send(msg) {
  if ((msg.t === 'play' || msg.t === 'pickup') && chaosBusy()) return;
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  else toast('Keine Verbindung – einen Moment…', 'error');
}

function setRoom(code) {
  history.replaceState(null, '', code ? `/?room=${code}` : '/');
}

function onMessage(msg) {
  switch (msg.t) {
    case 'me':
      // reconnected to a server that serves a newer page: load it
      if (version && msg.v !== version) return location.reload();
      version = msg.v;
      myId = msg.id;
      if (msg.history) matchHistory = msg.history;
      if (msg.dex) dex = msg.dex;
      render();
      break;
    case 'session':
      setRoom(msg.code);
      break;
    case 'state':
      onState(msg);
      break;
    case 'left':
      setRoom(null);
      if (msg.history) matchHistory = msg.history;
      state = null;
      sheet = null;
      render();
      break;
    case 'replaced':
      replaced = true;
      state = null;
      app.innerHTML = `<div class="home"><div class="panel"><p>Dieses Spiel wurde in einem anderen Tab geöffnet.</p><button class="btn primary" onclick="location.reload()">Hier weiterspielen</button></div></div>`;
      break;
    case 'poke':
      poke(msg.to, msg.from);
      break;
    case 'throw':
      throwAt(msg.to, msg.from, msg.kind);
      break;
    case 'doodle':
      addStrokePoints(msg.from, msg.s, msg.p);
      break;
    case 'tap': {
      const r = sceneRect();
      if (r && app.querySelector('.game')) hitScene(r.left + msg.x * r.width, r.top + msg.y * r.height, msg.k);
      break;
    }
    case 'error':
      // an invite link to a room that is gone: back to the start page, where any code can be typed
      if (msg.code === 'no_room') {
        state = null;
        setRoom(null);
        render();
      }
      // not (or no longer) in that room: the start page offers to join it
      if (msg.code === 'not_member') {
        state = null;
        return render();
      }
      toast(msg.code === 'no_room' ? 'Diesen Raum gibt es nicht mehr. Gib den aktuellen Code ein.' : msg.message, 'error');
      launch?.ghost?.remove();
      launch = null;
      if (state) render(); // brings back cards hidden by a rejected drag
      break;
  }
}

function onState(msg) {
  // A blind card that might not fit is revealed first; until then the table stays as it was,
  // so neither the pile nor anyone's cards give the result away.
  if (heldStates) return void heldStates.push(msg);
  const flip = state && msg.code === seen.code && msg.round === seen.round && msg.game?.log.find((e) => e.seq > seen.seq && e.seq > (seen.blind ?? 0) && e.blind && e.odds < 1);
  if (flip) {
    seen.blind = flip.seq;
    heldStates = [msg];
    const release = () => {
      const queue = heldStates;
      heldStates = null;
      for (const m of queue ?? []) onState(m);
    };
    // a bomb still falling from the last move goes off first, the reveal needs the stage
    const wait = bombBusy() ? burning.boomAt + 1000 - Date.now() : 0;
    setTimeout(() => {
      try {
        blindReveal(flip, release);
      } catch (err) {
        // a broken reveal must never freeze the table
        console.error(err);
        release();
      }
    }, wait);
    return;
  }
  const prev = state;
  state = msg;
  if (msg.history) matchHistory = msg.history;
  // shiny cards I caught for the first time fly into my Shinydex
  const caught = msg.dex ? Object.keys(msg.dex).filter((k) => !dex[k]) : [];
  if (msg.dex) dex = msg.dex;
  if (prev) caught.forEach((key, i) => setTimeout(() => dexCatch(key), i * 1200));
  const g = msg.game;
  if (g) {
    const maxSeq = g.log.at(-1)?.seq ?? 0;
    if (seen.round !== msg.round || seen.code !== msg.code) {
      // Fresh page load: don't replay old events. New round: show everything.
      const fresh = !prev;
      seen = { code: msg.code, round: msg.round, seq: fresh ? maxSeq : 0, burn: fresh ? (g.lastBurn?.seq ?? 0) : 0, slot: fresh ? (g.slot?.seq ?? 0) : 0, chaos: fresh ? (g.chaos?.seq ?? 0) : 0 };
      setFelt(g.felt);
      const crowned = !fresh && msg.players.find((p) => p.id === msg.lastShithead);
      if (crowned) toast(`💩 ${crowned.name} trägt die Krone der Schande`, 'pickup');
      shinySeen = new Set();
      prevPileIds = new Set(fresh ? g.pile.map((c) => c.id) : []);
    }
    // Moves are shown by animations, not text; a burn first drops a bomb on the pile.
    const newBurn = g.lastBurn && g.lastBurn.seq > seen.burn ? g.lastBurn : null;
    const fuse = newBurn ? fuseTime(newBurn.kind) : 0;
    for (const entry of g.log) {
      if (entry.seq <= seen.seq) continue;
      if (entry.kind === 'play') pendingMoves.push({ ...entry, next: msg.chaosPause?.before?.turn ?? g.turn, burned: !!newBurn });
      else if (entry.kind === 'pickup') pendingMoves.push({ ...entry, pile: prev?.game?.pile ?? [] });
      else if (entry.kind === 'finish') pendingMoves.push(entry);
      else if (!['burn', 'over', 'start', 'chaos'].includes(entry.kind)) toast(entry.text, entry.kind);
    }
    seen.seq = Math.max(seen.seq, maxSeq);
    if (newBurn) {
      seen.burn = newBurn.seq;
      const boomAt = Date.now() + fuse;
      burning = { cards: newBurn.cards, boomAt, until: boomAt + 1100 };
      fireStart = boomAt;
      boomPending = newBurn;
      boomSeq = newBurn.seq;
    }
    if (g.slot && g.slot.seq > seen.slot) {
      seen.slot = g.slot.seq;
      slotPending = g.slot;
    }
    if (g.chaos && g.chaos.seq > seen.chaos) {
      seen.chaos = g.chaos.seq;
      if (msg.chaosPause?.before) {
        selected.clear();
        const show = chaosShow = { code: msg.code, round: msg.round, chaos: g.chaos, ...msg.chaosPause };
        setTimeout(() => {
          if (currentChaos() === show) chaosWheel(show);
        }, show.lead);
      }
    }
    if (g.phase === 'over' && prev?.game?.phase === 'play' && prev.round === msg.round) ceremonyPending = finalePending = true;
    const shownMe = currentChaos()?.before?.me ?? g.me;
    for (const c of [...(shownMe?.hand ?? []), ...(shownMe?.up ?? [])]) {
      if (!c.shiny || shinySeen.has(c.id)) continue;
      shinySeen.add(c.id);
      if (!prev || caught.includes(`${c.rank}${c.suit}`)) continue; // no fanfare for cards held before a reload
      toast(`✨ Shiny-Karte: ${rankName(c.rank)}${SUITS[c.suit]}!`, 'finish');
      [1568, 2093, 2637, 3136].forEach((f, i) => blip(f, 0.35, 'sine', i * 0.07, 0.12));
    }
    if (!chaosBusy() && g.turn === msg.you && (prev?.game?.turn !== msg.you || prev?.chaosPause)) navigator.vibrate?.(60);
    const me = g.me;
    const valid = new Set(me?.playable ?? []);
    selected = new Set([...selected].filter((id) => valid.has(id)));
    if (g.phase !== 'swap') swapPick = null;
  } else {
    selected.clear();
    swapPick = null;
    setFelt('vegas');
  }
  render();
}

// ---------- rendering ----------

function cardHTML(c, cls = '', attrs = '') {
  if (!c || !('rank' in c)) return `<div class="card back ${cls}" ${attrs}></div>`;
  const r = rankName(c.rank);
  const s = SUITS[c.suit];
  const color = c.suit === 'H' || c.suit === 'D' ? 'red' : 'black';
  const court = c.rank >= 11 && c.rank <= 13;
  return `<div class="card face ${color} ${c.shiny ? 'shiny' : ''} ${cls}" ${attrs}>
    <div class="corner tl"><b>${r}</b><i>${s}</i></div>
    <div class="pip ${court ? 'court' : ''} ${c.rank === 14 ? 'ace' : ''}">${court ? `<b>${r}</b><i>${s}</i>` : s}</div>
    <div class="corner br"><b>${r}</b><i>${s}</i></div>
    ${SPECIAL[c.rank] ? `<div class="special">${SPECIAL[c.rank]}</div>` : ''}
    ${c.shiny ? '<i class="shine"></i>' : ''}
  </div>`;
}

function logoHTML() {
  return `<div class="logo">
    <div class="logo-cards">
      ${cardHTML({ rank: 10, suit: 'D' }, 'l1')}${cardHTML({ rank: 14, suit: 'S' }, 'l2')}${cardHTML({ rank: 2, suit: 'H' }, 'l3')}
    </div>
    <h1><span>SHIT</span><span class="gold">HEAD</span></h1>
    <p class="tagline">Wer zuletzt Karten hat, ist der Shithead. 💩</p>
  </div>`;
}

// Updates the page in place to match new HTML and keeps every element that is still there.
// Rebuilding everything on each move made cards flicker on some phones and restarted every
// entrance animation, such as the stats sheet's. Cards (and other elements with data-id or
// data-cid) are matched by that key, everything else by position.
function morph(from, to) {
  if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) return from.replaceWith(to);
  if (from.nodeType !== 1) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const { name, value } of to.attributes) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  morphChildren(from, to);
}

function morphChildren(from, to) {
  const key = (n) => (n.nodeType === 1 ? n.getAttribute('data-id') ?? n.getAttribute('data-cid') : null);
  const keyed = new Map();
  for (const n of from.childNodes) {
    const k = key(n);
    if (k !== null) keyed.set(`${n.nodeName}:${k}`, n);
  }
  let cur = from.firstChild;
  for (const node of [...to.childNodes]) {
    const k = key(node);
    let match = null;
    if (k !== null) {
      match = keyed.get(`${node.nodeName}:${k}`) ?? null;
      keyed.delete(`${node.nodeName}:${k}`);
    } else if (cur && key(cur) === null) match = cur;
    if (!match) {
      from.insertBefore(node, cur);
      continue;
    }
    if (match === cur) cur = cur.nextSibling;
    else from.insertBefore(match, cur);
    morph(match, node);
  }
  while (cur) {
    const next = cur.nextSibling;
    cur.remove();
    cur = next;
  }
}

function render() {
  if (chaosShow && !currentChaos()) {
    chaosShow.el?.remove();
    chaosShow = null;
  }
  const keep = {};
  for (const el of app.querySelectorAll('input[id]')) keep[el.id] = el.value;
  let html;
  if (!state) html = homeHTML();
  else if (!state.game) html = lobbyHTML();
  else html = gameHTML();
  const next = document.createElement('div');
  next.innerHTML = html + (connected || replaced ? '' : `<div class="offline-bar">Verbindung wird hergestellt…</div>`) + sheetHTML();
  morphChildren(app, next);
  for (const [id, value] of Object.entries(keep)) {
    const el = document.getElementById(id);
    if (el) el.value = value;
  }
  refreshHeldCards();
  // cards someone is holding or flinging stay hidden in the hand
  for (const gh of ghosts) for (const id of gh.ids) app.querySelector(`[data-act="card"][data-id="${id}"]`)?.classList.add('dragging');
  layoutHand();
  // In game, toasts sit just below the opponents instead of covering them.
  const table = document.querySelector('.table');
  toasts.style.top = table ? `${table.getBoundingClientRect().top + 6}px` : '';
  for (const m of pendingMoves.splice(0)) animateMove(m);
  if (boomPending) {
    const { kind, bombs } = boomPending;
    boomPending = null;
    dropBomb(kind, bombs);
  }
  // order at the end of a round: the last bomb, then who won and how, then the Shithead ceremony
  if (finalePending && !bombBusy()) {
    finalePending = false;
    finale();
  }
  if (ceremonyPending && !finalePending && !bombBusy() && !finaleBusy()) {
    ceremonyPending = false;
    ceremony();
  }
  if (slotPending) {
    const slot = slotPending;
    slotPending = null;
    slotMachine(slot);
  }
}

function homeHTML() {
  const code = new URLSearchParams(location.search).get('room') ?? '';
  const name = localStorage.getItem('shithead-name') || defaultName;
  return `<div class="home">
    ${logoHTML()}
    <div class="panel">
      <label class="field"><span>Dein Name</span><input id="name" maxlength="16" autocomplete="nickname" placeholder="${esc(defaultName)}" value="${esc(name)}"></label>
      ${code
        ? `<button class="btn primary big" data-act="join">Raum ${esc(code.toUpperCase())} beitreten</button>
           <input id="code" type="hidden" value="${esc(code)}">
           <div class="divider"><span>oder</span></div>
           <button class="btn" data-act="create">Eigenen Raum erstellen</button>`
        : `<button class="btn primary big" data-act="create">Neuen Raum erstellen</button>
           <div class="divider"><span>oder beitreten</span></div>
           <div class="join-row">
             <input id="code" maxlength="4" placeholder="CODE" autocapitalize="characters" autocomplete="off" spellcheck="false">
             <button class="btn" data-act="join">Beitreten</button>
           </div>`}
    </div>
    <div class="footer-links">
      ${matchHistory.length ? '<button class="link" data-act="stats">📊 Statistik</button>' : ''}
      <button class="link" data-act="dex">✨ Shinydex</button>
      <button class="link" data-act="rules">📖 Spielregeln</button>
    </div>
  </div>`;
}

function lobbyHTML() {
  const { players, hostId, you, code } = state;
  const isHost = hostId === you;
  return `<div class="lobby">
    ${logoHTML()}
    <div class="panel">
      <div class="room-code"><span>Raumcode</span><b>${esc(code)}</b></div>
      <button class="btn" data-act="share">🔗 Einladungslink teilen</button>
      <ul class="player-list">
        ${players.map((p) => `<li class="${p.connected ? '' : 'offline'}">
          <span class="avatar">${p.bot ? '🤖' : esc(p.name[0].toUpperCase())}</span>
          <span class="pname">${esc(p.name)}${p.id === you ? ' <em>(du)</em>' : ''}</span>
          ${p.id === hostId ? '<span class="tag">👑 Host</span>' : ''}
          ${p.id === state.lastShithead ? '<span class="tag shame">💩 Shithead</span>' : ''}
          ${!p.connected ? '<span class="tag dim">offline</span>' : ''}
          ${isHost && p.id !== you ? `<button class="x" data-act="kick" data-id="${p.id}" aria-label="Entfernen">✕</button>` : ''}
        </li>`).join('')}
      </ul>
      ${isHost && players.length < 8 ? '<button class="btn" data-act="addbot">🤖 Bot hinzufügen</button>' : ''}
      ${extremeHTML()}
      <p class="hint">${players.length}/8 Spieler${players.length > 5 ? ' · mit 2 Kartendecks' : ''}</p>
      ${isHost
        ? `<button class="btn primary big" data-act="start" ${players.length < 2 ? 'disabled' : ''}>${players.length < 2 ? 'Warte auf Mitspieler…' : 'Spiel starten'}</button>`
        : `<p class="waiting">Warte, bis der Host das Spiel startet…</p>`}
    </div>
    <div class="footer-links">
      ${matchHistory.length ? '<button class="link" data-act="stats">📊 Statistik</button>' : ''}
      <button class="link" data-act="dex">✨ Shinydex</button>
      <button class="link" data-act="rules">📖 Spielregeln</button>
      <button class="link" data-act="leave">Raum verlassen</button>
    </div>
  </div>`;
}

// The host switches Extreme mode on for the next round; everyone else sees whether it is on.
function extremeHTML() {
  const on = state.extreme;
  if (state.hostId !== state.you) return on ? '<p class="extreme-on">🎡 Extreme-Modus ist an</p>' : '';
  return `<button class="btn extreme-toggle ${on ? 'on' : ''}" data-act="extreme" aria-pressed="${on}">
    <span>🎡 Extreme-Modus</span><i class="switch"></i>
  </button>`;
}

// Mirrors canPlayOn in game.js: 7s are transparent, so the card below them counts.
function topRuleHint(g) {
  const top = g.pile.findLast((c) => c.rank !== 7);
  let hint = `${top ? rankName(top.rank) : ''} oder ${g.inverted ? 'niedriger 🙃' : 'höher'}`;
  if (!top || top.rank === 2) hint = 'Alles erlaubt';
  else if (top.rank === 9) hint = 'Niedriger als 9';
  return g.pile.at(-1)?.rank === 7 ? `👻 ${hint}` : hint;
}

function seatOrder(g) {
  const i = g.players.findIndex((p) => p.id === state.you);
  if (i < 0) return g.players;
  return [...g.players.slice(i + 1), ...g.players.slice(0, i)];
}

// Face-down and face-up cards keep their place; a played one leaves an empty spot behind.
function slotsHTML(down, up, opts = {}) {
  // opts.open: the face-down cards are shown face up (to players who are out)
  const at = (cards, i) => cards.find((c, j) => (c.slot ?? j) === i);
  let html = '';
  const spots = Math.max(3, ...[...down, ...up].map((c, j) => (c.slot ?? j) + 1));
  for (let i = 0; i < spots; i++) {
    const d = at(down, i);
    const u = at(up, i);
    html += `<div class="slot ${d || u ? '' : 'played'}">
      ${d ? cardHTML(opts.open ? d : null, `down ${opts.downCls ?? ''}`, opts.downAttrs?.(d) ?? '') : ''}
      ${u ? cardHTML(u, `up ${opts.upCls?.(u) ?? ''}`, opts.upAttrs?.(u) ?? '') : ''}
    </div>`;
  }
  return html;
}

function opponentHTML(p, g) {
  const online = p.connected !== false;
  const badge = p.left
    ? '<span class="badge dim">weg</span>'
    : p.place
      ? `<span class="badge gold">🏆 ${p.place}.</span>`
      : g.phase === 'swap'
        ? p.ready ? '<span class="badge ok">bereit</span>' : '<span class="badge dim">tauscht…</span>'
        : g.shithead === p.id ? '<span class="badge">💩</span>' : '';
  const open = Array.isArray(p.down); // I am out, so I see everything
  const hand = Array.isArray(p.hand) // ...or the chaos wheel gave everyone X-ray eyes
    ? `<span class="opp-cards">${sortCards(p.hand).map((c) => `<span class="hc">${cardHTML(c)}</span>`).join('')}</span>`
    : `${cardHTML(null, 'mini-back')}<b>${p.handCount}</b>`;
  return `<div class="opp ${!chaosBusy() && g.turn === p.id ? 'turn' : ''} ${online ? '' : 'offline'} ${p.place || p.left ? 'done' : ''}" data-pid="${p.id}" data-act="poke" data-id="${p.id}">
    <div class="opp-head"><i class="dot"></i><span class="opp-name">${p.bot ? '🤖 ' : ''}${esc(p.name)}</span>${p.id === state.lastShithead ? '<span class="shame-crown" title="Shithead der letzten Runde">💩</span>' : ''}</div>
    <div class="opp-table">${slotsHTML(open ? p.down : p.downSlots.map((slot) => ({ slot })), p.up, { open })}</div>
    <div class="opp-foot"><span class="opp-hand">${hand}</span>${badge}</div>
  </div>`;
}

function pileHTML(g) {
  // Cards of the same rank on top are fanned out so several cards played together are visible.
  // While the bomb is falling, the doomed cards are still lying there.
  const waiting = burning && Date.now() < burning.boomAt;
  const shown = [...(waiting ? burning.cards : []), ...g.pile];
  let run = 0;
  while (run < shown.length && shown[shown.length - 1 - run].rank === shown.at(-1).rank) run++;
  // what counts towards four of a kind: the same rank on top, looking through 7s (as in game.js)
  let same = 0;
  for (const c of shown.toReversed()) {
    if (c.rank === shown.at(-1).rank) same++;
    else if (c.rank !== 7) break;
  }
  const cards = shown
    .map((c, i) => {
      const j = i - (shown.length - run);
      const fan = j - (run - 1) / 2;
      const rot = j >= 0 && run > 1 ? fan * 7 : ((c.id * 37) % 25) - 12;
      const x = j >= 0 && run > 1 ? `calc(var(--cw) * ${fan * 0.3})` : `${((c.id * 13) % 11) - 5}px`;
      const y = j >= 0 && run > 1 ? `${Math.abs(fan) * 4}px` : `${((c.id * 7) % 9) - 4}px`;
      const isNew = !prevPileIds.has(c.id);
      return cardHTML(c, `${isNew ? 'enter' : ''} ${c.rank === 7 ? 'ghost' : ''}`, `data-cid="${c.id}" style="--rot:${rot}deg;--x:${x};--y:${y};z-index:${i + 1}"`);
    })
    .join('');
  const runBadge = same > 1 ? `<div class="pile-run">${same}× ${rankName(shown.at(-1).rank)}</div>` : '';
  prevPileIds = new Set(shown.map((c) => c.id));
  const burn = burning && !waiting && burning.until > Date.now()
    ? `<div class="burning">${burning.cards.map((c, i) => cardHTML(c, '', `style="--rot:${((c.id * 37) % 25) - 12}deg;--dx:${((c.id * 53) % 240) - 120}px;--dy:${-60 - ((c.id * 29) % 120)}px;--spin:${((c.id * 71) % 720) - 360}deg;z-index:${i + 1}"`)).join('')}</div>`
    : '';
  if (burning && burning.until <= Date.now()) burning = null;
  return `<div class="pile-wrap">
    <div class="pile">${g.extreme ? '<div class="dir-ring"></div>' : ''}${tableFireHTML()}${cards || (burn ? '' : '<div class="card placeholder">Stapel</div>')}${burn}${runBadge}</div>
    <div class="pile-info">${g.pileCount ? `${g.pileCount} ${g.pileCount === 1 ? 'Karte' : 'Karten'} · ` : ''}<b>${topRuleHint(g)}</b></div>
  </div>`;
}

function statusText(g, me) {
  const turnPlayer = g.players.find((p) => p.id === g.turn);
  if (g.phase === 'swap') {
    const ready = g.players.filter((p) => p.ready && !p.left).length;
    const total = g.players.filter((p) => !p.left).length;
    if (me && !me.ready) return { text: 'Karten tauschen', sub: 'Karte auf eine offene ziehen oder antippen' };
    return { text: 'Warte auf die anderen…', sub: `${ready}/${total} bereit` };
  }
  if (g.phase === 'over') {
    const sh = g.players.find((p) => p.id === g.shithead);
    const text = sh ? (sh.id === state.you ? '💩 Du bist der Shithead!' : `💩 ${esc(sh.name)} ist der Shithead`) : 'Runde vorbei';
    return { text };
  }
  if (!me) return { text: `${turnPlayer ? esc(turnPlayer.name) + ' ist dran' : ''}`, sub: 'Du schaust zu – nächste Runde bist du dabei' };
  if (g.turn !== state.you) {
    const placed = g.players.find((p) => p.id === state.you)?.place;
    return { text: `${esc(turnPlayer?.name ?? '')} ist dran`, sub: placed ? `Du bist raus – Platz ${placed} 🏆` : '' };
  }
  if (me.mustTakeUp) return { text: 'Nichts passt!', sub: 'Offene Karte legen – sie kommt mit auf die Hand', mine: true };
  if (me.canPickUp && !me.playable.length) return { text: 'Nichts passt!', sub: 'Du musst den Stapel aufnehmen', mine: true };
  if (me.zone === 'down') return { text: 'Du bist dran!', sub: 'Verdeckte Karte antippen – viel Glück 🤞', mine: true };
  return { text: 'Du bist dran!', sub: 'Karte auf den Stapel ziehen oder antippen', mine: true };
}

function sortCards(cards) {
  return [...cards].sort((a, b) => a.rank - b.rank || a.suit.localeCompare(b.suit));
}

function gameHTML() {
  const show = currentChaos();
  const waiting = chaosBusy();
  const g = show?.before ?? state.game;
  const me = g.me;
  const myTurn = !waiting && g.phase === 'play' && g.turn === state.you && me;
  const playable = new Set(me?.playable ?? []);
  const status = waiting
    ? { text: show?.result ?? '🎡 Chaos-Rad', sub: show?.detail ?? 'Zug pausiert …' }
    : statusText(g, me);
  const swapping = g.phase === 'swap' && me && !me.ready;
  // after a round everyone stays at the table, cards open, and can keep fiddling; the host deals again
  const over = g.phase === 'over' && !finalePending && !bombBusy() && !finaleBusy()
    ? `<button class="btn primary big" data-act="start" ${state.players.length < 2 ? 'disabled' : ''}>Neue Runde</button><button class="btn side" data-act="stats" aria-label="Statistik">📊</button>`
    : '';

  const cardCls = (c, zone) => {
    const cls = [];
    if (swapping && swapPick?.zone === zone && swapPick.id === c.id) cls.push('selected');
    if (myTurn && me.zone === zone) cls.push(playable.has(c.id) ? 'playable' : 'blocked');
    if (selected.has(c.id)) cls.push('selected');
    if (pendingPlay && myTurn && me.zone === zone && playable.has(c.id) && c.rank === pendingPlay.rank && !pendingPlay.ids.includes(c.id)) cls.push('follow');
    return cls.join(' ');
  };
  const tapAttrs = (zone) => (c) => `data-act="card" data-zone="${zone}" data-id="${c.id}"`;

  let mine = '';
  if (me) {
    const selCards = [...selected].map((id) => [...me.hand, ...me.up].find((c) => c.id === id)).filter(Boolean);
    const what = selCards.length ? `${selCards.length > 1 ? selCards.length + '× ' : ''}${rankName(selCards[0].rank)}` : '';
    const forced = myTurn && me.canPickUp && !playable.size;
    mine = `<section class="mine ${myTurn ? 'my-turn' : ''}">
      <div class="tablecards ${myTurn && me.zone === 'down' ? 'pick-down' : ''}">
        ${slotsHTML(me.down, me.up, {
          open: g.phase === 'over',
          downCls: myTurn && me.zone === 'down' ? 'playable' : '',
          downAttrs: tapAttrs('down'),
          upCls: (c) => cardCls(c, 'up'),
          upAttrs: tapAttrs('up'),
        })}
      </div>
      <div class="hand" id="hand">${sortCards(me.hand).map((c) => cardHTML(c, cardCls(c, 'hand'), tapAttrs('hand')(c))).join('')}</div>
      <div class="actions ${myTurn && me.canPickUp && !forced ? 'with-hold' : ''}">
        ${swapping ? `<button class="btn primary big" data-act="ready">Fertig getauscht ✓</button>` : ''}
        ${over}
        ${myTurn && selCards.length ? `<button class="btn ${me.mustTakeUp ? 'danger' : 'primary'} big" data-act="play">${what} ${me.mustTakeUp ? 'aufnehmen' : 'legen'}</button>` : ''}
        ${myTurn && me.canPickUp ? (forced ? `<button class="btn danger big" data-act="pickup">Stapel aufnehmen (${g.pileCount})</button>` : '<button class="btn side" data-hold="pickup">✋ Halten: Aufnehmen</button>') : ''}
      </div>
    </section>`;
  }

  const chaos = g.extreme ? `extreme ${g.dir < 0 ? 'ccw' : ''} ${g.inverted ? 'inverted' : ''} ${g.xray ? 'xray' : ''}` : '';
  return `<div class="game phase-${g.phase} ${chaos}">
    <header class="topbar">
      <div class="chip" title="Verbrannte Karten">🔥 <b>${g.burned}</b> verbrannt</div>
      <button class="icon-btn" data-act="menu" aria-label="Menü">☰</button>
    </header>
    <section class="opponents"><div class="opp-row">${seatOrder(g).map((p) => opponentHTML(p, g)).join('')}</div></section>
    <section class="table">
      <div class="deck-wrap">
        <div class="deck">${g.deckCount ? cardHTML(null, 'stacked') : '<div class="card placeholder">leer</div>'}</div>
        <div class="pile-info">${g.deckCount} im Talon</div>
      </div>
      ${pileHTML(show?.sweepingPile ? { ...g, pile: [], pileCount: 0 } : g)}
    </section>
    <div class="status ${waiting ? 'chaos-status' : status.mine ? 'mine-turn' : ''}" ${g.extreme ? 'role="status"' : ''}><div class="status-text">${status.text}</div>${status.sub ? `<div class="status-sub">${status.sub}</div>` : ''}</div>
    ${mine}
    ${!me && over ? `<div class="actions">${over}</div>` : ''}
  </div>`;
}

// ---------- match history and stats of the room ----------

const MEDALS = ['🥇', '🥈', '🥉'];

function ago(t) {
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} Min.`;
  const h = Math.round(min / 60);
  return h < 24 ? `vor ${h} Std.` : `vor ${Math.round(h / 24)} T.`;
}

// Per player: games, wins, Shitheads, average place and the last few places.
function aggregate() {
  const by = new Map();
  for (const match of matchHistory) {
    for (const p of match.players) {
      const s = by.get(p.id) ?? { id: p.id, games: 0, wins: 0, shit: 0, podium: 0, rankSum: 0, ranked: 0, left: 0, form: [], streak: 0 };
      s.name = p.name;
      s.bot = p.bot;
      s.games++;
      if (p.place === 1) s.wins++;
      if (p.shithead) s.shit++;
      if (p.place && p.place <= 3 && !p.shithead) s.podium++;
      if (p.place) {
        s.rankSum += p.place;
        s.ranked++;
      } else s.left++;
      s.streak = p.place === 1 ? s.streak + 1 : 0;
      s.form.push(p.shithead ? 'sh' : p.place ? `p${Math.min(p.place, 4)}` : 'left');
      by.set(p.id, s);
    }
  }
  // what happened in the games: [player, stat, target, n] rows saved per round (server.js)
  for (const match of matchHistory) {
    for (const [pid, stat, , n] of match.stats ?? []) {
      const s = by.get(pid);
      if (!s) continue;
      if (stat === 'biggest') s.biggest = Math.max(s.biggest ?? 0, n);
      if (stat === 'burns' || stat === 'blind') s[stat] = (s[stat] ?? 0) + n;
    }
  }
  return [...by.values()]
    .map((s) => ({ biggest: 0, burns: 0, blind: 0, ...s, avg: s.ranked ? s.rankSum / s.ranked : 99, rate: s.games ? s.wins / s.games : 0 }))
    .sort((a, b) => a.avg - b.avg || b.wins - a.wins || a.shit - b.shit);
}

function statsHTML() {
  if (!matchHistory.length) {
    return `<h2 class="stats-title">📊 <span>Statistik</span></h2>
      <div class="stats-empty"><div class="big">🃏</div>Noch keine Runde zu Ende gespielt.<br>Die erste schreibt Geschichte!</div>`;
  }
  const stats = aggregate();
  const name = (s) => `${esc(s.name)}${s.id === myId ? ' <em>(du)</em>' : ''}`;
  const top = (key) => [...stats].sort((a, b) => b[key] - a[key])[0];
  const king = top('wins');
  const loser = top('shit');
  const streaker = top('streak');
  const awards = [
    king.wins && ['👑', 'Champion', king, `${king.wins}× gewonnen`],
    loser.shit && ['💩', 'Stamm-Shithead', loser, `${loser.shit}× Shithead`],
    streaker.streak > 1 && ['🔥', 'Siegesserie', streaker, `${streaker.streak} Siege am Stück`],
    top('biggest').biggest >= 5 && ['🧹', 'Staubsauger', top('biggest'), `${top('biggest').biggest} Karten auf einmal`],
    top('burns').burns >= 3 && ['🧨', 'Pyromane', top('burns'), `${top('burns').burns}× gesprengt`],
    top('blind').blind >= 3 && ['🍀', 'Blindflug-Ass', top('blind'), `${top('blind').blind} blinde Treffer`],
  ].filter(Boolean);
  // who has it in for whom: 9s that made someone pick up, pokes and throws, summed over all games
  const names = new Map(stats.map((s) => [s.id, esc(s.name)]));
  const pairs = new Map();
  for (const match of matchHistory) {
    for (const [pid, stat, target, n] of match.stats ?? []) {
      if ((stat !== 'nine' && stat !== 'pelt') || !names.has(pid) || !names.has(target)) continue;
      const key = `${stat} ${pid} ${target}`;
      pairs.set(key, (pairs.get(key) ?? 0) + n);
    }
  }
  const rivals = [...pairs]
    .map(([key, n]) => [...key.split(' '), n])
    .filter(([stat, , , n]) => n >= (stat === 'nine' ? 2 : 10))
    .sort((a, b) => (b[3] * (b[0] === 'nine' ? 10 : 1)) - (a[3] * (a[0] === 'nine' ? 10 : 1)))
    .slice(0, 5)
    .map(([stat, pid, target, n], i) => {
      const who = pid === myId ? 'Du hast' : `${names.get(pid)} hat`;
      const what = stat === 'nine' ? `${n}× eine 9 reingedrückt` : `${n}× gestupst und beworfen`;
      const whom = target === myId ? (stat === 'nine' ? 'dir' : 'dich') : names.get(target);
      return `<li class="rival" style="--i:${i}"><span class="ricon">${stat === 'nine' ? '😈' : '🍅'}</span><span>${who} <b>${whom}</b> ${what}</span></li>`;
    })
    .join('');
  const leaders = stats
    .map((s, i) => `<li class="leader ${s.id === myId ? 'me' : ''}" style="--i:${i}">
      <div class="lpos">${MEDALS[i] ?? i + 1}</div>
      <div class="avatar">${s.bot ? '🤖' : esc(s.name[0].toUpperCase())}</div>
      <div class="lmain">
        <div class="lname">${name(s)}</div>
        <div class="lbar" title="Siegquote"><i style="--w:${Math.round(s.rate * 100)}%"></i></div>
        <div class="lform">${s.form.slice(-8).map((f) => `<i class="${f}"></i>`).join('')}</div>
      </div>
      <div class="lnums">
        <div class="avg"><b>${s.ranked ? s.avg.toFixed(1) : '–'}</b><span>Ø Platz</span></div>
        <div><b>${s.wins}</b><span>🏆</span></div>
        <div><b>${s.shit}</b><span>💩</span></div>
      </div>
    </li>`)
    .join('');
  const matches = [...matchHistory]
    .reverse()
    .slice(0, 30)
    .map((m, i) => `<li class="match" style="--i:${i}">
      <div class="mhead"><b>${m.room ? `${esc(m.room)} · ` : ''}Runde ${m.round}</b><span>${ago(m.at)}</span></div>
      <div class="mrow">${m.players
        .map((p) => `<span class="mchip ${p.shithead ? 'sh' : p.place === 1 ? 'win' : ''} ${p.id === myId ? 'me' : ''}">${p.shithead ? '💩' : p.place ? MEDALS[p.place - 1] ?? `${p.place}.` : '🏳️'} ${esc(p.name)}</span>`)
        .join('')}</div>
    </li>`)
    .join('');
  return `<h2 class="stats-title">📊 <span>Statistik</span></h2>
    <div class="stats-sub">${matchHistory.length} ${matchHistory.length === 1 ? 'Spiel' : 'Spiele'} ${state?.players.filter((p) => !p.bot).length > 1 ? 'zusammen mit allen hier' : 'mit dir'}</div>
    ${awards.length ? `<div class="awards">${awards.map(([icon, title, s, what], i) => `<div class="award" style="--i:${i}"><div class="aicon">${icon}</div><div class="atitle">${title}</div><div class="aname">${esc(s.name)}</div><div class="awhat">${what}</div></div>`).join('')}</div>` : ''}
    <h3>Rangliste</h3>
    <ol class="leaders">${leaders}</ol>
    ${rivals ? `<h3>Erzfeinde</h3><ol class="rivals">${rivals}</ol>` : ''}
    <h3>Letzte Spiele</h3>
    <ol class="matches">${matches}</ol>`;
}

// Every shiny card there is, one row per suit: the caught ones shine, the rest wait as outlines.
function dexHTML() {
  const got = Object.keys(dex).length;
  let i = 0;
  const rows = Object.keys(SUITS)
    .map((suit) => `<div class="dex-row">${Array.from({ length: 13 }, (_, k) => {
      const rank = k + 2;
      const entry = dex[`${rank}${suit}`];
      const cell = entry
        ? `${cardHTML({ rank, suit, shiny: true })}${entry.n > 1 ? `<b class="dex-n">${entry.n}×</b>` : ''}`
        : `<div class="card dex-missing ${suit === 'H' || suit === 'D' ? 'red' : ''}"><b>${rankName(rank)}</b><i>${SUITS[suit]}</i></div>`;
      return `<div class="dex-cell ${entry ? 'got' : ''}" style="--i:${i++}">${cell}</div>`;
    }).join('')}</div>`)
    .join('');
  return `<h2 class="stats-title">✨ <span>Shinydex</span></h2>
    <div class="stats-sub">${got} von 52 Shiny-Karten gefangen${got === 52 ? ' – komplett! 👑' : ''}</div>
    <div class="lbar dex-bar"><i style="--w:${(got / 52) * 100}%"></i></div>
    <div class="dex">${rows}</div>
    <p class="dex-hint">Eine Shiny-Karte fängst du, sobald sie auf deiner Hand oder offen vor dir liegt.</p>`;
}

function sheetHTML() {
  if (sheet === 'rules') {
    return `<div class="sheet-bg" data-act="close"><div class="sheet rules">
      <h2>Spielregeln</h2>
      <p><b>Ziel:</b> Werde alle Karten los. Wer am Ende übrig bleibt, ist der <b>Shithead</b> 💩.</p>
      <p><b>Aufbau:</b> Jeder bekommt 3 verdeckte Karten, 3 offene darauf und 3 auf die Hand. Vor dem Start darfst du Handkarten mit deinen offenen Karten tauschen. Ab 6 Spielern wird mit zwei Decks gespielt.</p>
      <p><b>Start:</b> Die Sitzordnung wird jede Runde neu gemischt. In der ersten Runde beginnt, wer die niedrigste normale Karte (keine Sonderkarte) auf der Hand hat, danach immer der Shithead der letzten Runde.</p>
      <p><b>Ablegen:</b> Lege eine oder mehrere Karten mit gleichem Wert, die gleich hoch oder höher als die oberste Karte sind. Ass ist hoch. Ziehst du eine Karte auf eine gleiche, nimmst du beide zusammen. Oder wirf die gleichen kurz nacheinander auf den Stapel, solange der goldene Ring läuft. Danach ziehst du auf 3 Handkarten nach, solange der Talon reicht.</p>
      <p><b>Sonderkarten</b> – 2, 7, 9 und 10 gehen immer:</p>
      <ul>
        <li><b>2</b> ↺ – danach ist alles erlaubt.</li>
        <li><b>7</b> 👻 – durchsichtig: Es gilt die Karte darunter, als wäre die 7 nicht da.</li>
        <li><b>9</b> ↓ – die nächste Karte muss niedriger sein.</li>
        <li><b>10</b> 💥 – sprengt den Stapel. Danach ist der Nächste dran.</li>
        <li><b>Vier Gleiche</b> oben auf dem Stapel sprengen ihn ebenfalls. Du bist nochmal dran und ziehst erst am Ende deines Zugs nach.</li>
      </ul>
      <p><b>Shiny-Karten ✨</b> tauchen selten auf, mindestens eine pro Spiel. Sie glänzen nur und spielen sich wie normale Karten. Jede, die du auf die Hand bekommst, offen vor dir liegen hast oder spielst, landet in deinem <b>Shinydex</b>.</p>
      <p><b>Extreme-Modus 🎡:</b> Alle paar Züge dreht sich das Chaos-Rad: 🔄 Die Richtung dreht sich um. 🤝 Alle geben ihre Handkarten an den Nächsten weiter. 🙃 Eine Runde lang gleich oder <i>niedriger</i> legen. 🏹 Robin Hood: Wer die meisten Handkarten hat, gibt 2 davon dem, der die wenigsten hat. 👀 Eine Runde lang sieht jeder alle Handkarten. 🎁 Jemand bekommt eine zusätzliche verdeckte Karte. ☠️ Fluch: Der Stapel geht an ein zufälliges Opfer. 🔀 Seelentausch: Zwei tauschen alle ihre Karten. 🌪️ Alle Handkarten werden neu gemischt und verteilt. ⛔ Wer dran wäre, setzt aus.</p>
      <p><b>Nichts passt?</b> Dann musst du den ganzen Stapel aufnehmen. Freiwillig aufnehmen darfst du ihn auch.</p>
      <p><b>Endspiel:</b> Ist Hand und Talon leer, spielst du deine offenen Karten, danach blind die verdeckten – eine pro Zug. Passt keine offene Karte, legst du trotzdem eine (oder mehrere gleiche) und nimmst sie mit dem Stapel auf. Passt die aufgedeckte verdeckte Karte nicht, nimmst du sie ebenso mit dem Stapel auf.</p>
      <button class="btn primary" data-act="close">Alles klar</button>
    </div></div>`;
  }
  if (sheet === 'dex') return `<div class="sheet-bg" data-act="close"><div class="sheet stats">${dexHTML()}<button class="btn primary" data-act="close">Schließen</button></div></div>`;
  if (sheet === 'stats') return `<div class="sheet-bg" data-act="close"><div class="sheet stats">${statsHTML()}<button class="btn primary" data-act="close">Schließen</button></div></div>`;
  if (sheet === 'menu' && state) {
    const isHost = state.hostId === state.you;
    const g = state.game;
    return `<div class="sheet-bg" data-act="close"><div class="sheet">
      <div class="room-code"><span>Raumcode</span><b>${esc(state.code)}</b></div>
      <button class="btn" data-act="share">🔗 Einladungslink teilen</button>
      <button class="btn" data-act="mute">${muted ? '🔇 Ton ist aus' : '🔊 Ton ist an'}</button>
      <button class="btn" data-act="stats">📊 Statistik &amp; Historie</button>
      <button class="btn" data-act="dex">✨ Shinydex <span class="dex-count">${Object.keys(dex).length}/52</span></button>
      <button class="btn" data-act="rules">📖 Spielregeln</button>
      ${isHost && state.players.length < 8 ? '<button class="btn" data-act="addbot">🤖 Bot hinzufügen</button>' : ''}
      ${isHost ? extremeHTML() : ''}
      ${isHost && g && g.phase !== 'over' ? `<button class="btn" data-act="abort">⏹ Runde abbrechen</button>` : ''}
      ${isHost && state.players.length > 1 ? `<div class="sheet-sub">Spieler entfernen</div><ul class="player-list">
        ${state.players.filter((p) => p.id !== state.you).map((p) => `<li class="${p.connected ? '' : 'offline'}"><span class="avatar">${p.bot ? '🤖' : esc(p.name[0].toUpperCase())}</span><span class="pname">${esc(p.name)}</span>${p.connected ? '' : '<span class="tag dim">offline</span>'}<button class="x" data-act="kick" data-id="${p.id}">✕</button></li>`).join('')}
      </ul>` : ''}
      <button class="btn danger" data-act="leave">Raum verlassen</button>
      <button class="link" data-act="close">Schließen</button>
    </div></div>`;
  }
  return '';
}

// One row while every card keeps at least half its width visible; beyond that up to three
// overlapping rows of smaller cards, so cards stay big enough to tap without scrolling.
function layoutHand() {
  const hand = document.getElementById('hand');
  if (!hand || !hand.children.length) return;
  const n = hand.children.length;
  const avail = hand.clientWidth - 16;
  hand.classList.remove('rows');
  let cw = hand.children[0].offsetWidth;
  let perRow = n;
  let step = n > 1 ? Math.min(cw + 6, (avail - cw) / (n - 1)) : cw;
  if (step < cw * 0.5) {
    hand.classList.add('rows');
    cw = hand.children[0].offsetWidth;
    const maxPerRow = Math.max(2, Math.floor((avail - cw) / (cw * 0.5)) + 1);
    perRow = Math.ceil(n / Math.min(3, Math.ceil(n / maxPerRow)));
    step = Math.min(cw + 6, (avail - cw) / (perRow - 1));
  }
  const rows = Math.ceil(n / perRow);
  const ch = cw * 1.4;
  hand.style.gridTemplateColumns = perRow > 1 ? `repeat(${perRow - 1}, ${step}px) ${cw}px` : `${cw}px`;
  hand.style.gridAutoRows = `${rows > 1 ? ch * 0.5 : ch}px`;
  hand.style.paddingBottom = rows > 1 ? `${8 + ch * 0.5}px` : '';
}

window.addEventListener('resize', layoutHand);

// ---------- interaction ----------

// ---------- picking up cards: drag (or swipe up) to play, or fling them around with spin ----------

// Every card the finger holds or that is still flying is a ghost: a copy following simple physics,
// while the real card in the hand is hidden. Only playing it on your turn involves the server.
let drag = null; // the ghost the finger is holding
const ghosts = new Set();
let suppressClick = false;
let physicsRunning = false;

// Android opens a context menu on a long press, which cancels the pointer.
app.addEventListener('contextmenu', (e) => {
  if (e.target.closest('.card')) e.preventDefault();
});

app.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('[data-act="card"]');
  const g = state?.game;
  const me = g?.me;
  if (!el || !me || drag || chaosBusy() || e.button > 0) return;
  const zone = el.dataset.zone;
  const id = Number(el.dataset.id);
  if ([...ghosts].some((gh) => gh.ids.includes(id))) return; // it is still flying around the table
  const canPlay = g.phase === 'play' && g.turn === state.you && zone === me.zone && me.playable.includes(id);
  const rect = el.getBoundingClientRect();
  drag = {
    el,
    ids: canPlay && selected.has(id) ? [...selected] : [id],
    canPlay,
    // before the game: drop a hand card on a face-up card (or the other way round) to swap them
    swap: g.phase === 'swap' && !me.ready && zone !== 'down',
    pointerId: e.pointerId,
    x0: e.clientX,
    y0: e.clientY,
    // where the finger holds the card, relative to its center; the card pivots around this point
    rx: e.clientX - (rect.left + rect.width / 2),
    ry: e.clientY - (rect.top + rect.height / 2),
    samples: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }],
    started: false,
  };
});

window.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  if (!drag.started) {
    if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 8) return;
    startGhost(drag);
  }
  drag.fx = e.clientX;
  drag.fy = e.clientY;
  drag.samples.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
  while (drag.samples.length > 2 && e.timeStamp - drag.samples[0].t > 90) drag.samples.shift();
  if (drag.canPlay) document.querySelector('.pile-wrap')?.classList.toggle('drop-hot', overTable(e.clientY));
  if (drag.swap || drag.canPlay) {
    const target = dropTarget(drag, e.clientX, e.clientY);
    for (const el of app.querySelectorAll('.swap-hot')) if (el !== target) el.classList.remove('swap-hot');
    target?.classList.add('swap-hot');
  }
});

window.addEventListener('pointerup', (e) => release(e, true));
window.addEventListener('pointercancel', (e) => release(e, false));

// The card a dragged card lands on: before the game one to swap with, on your turn
// another playable card of the same rank to stack it with.
function dropTarget(gh, x, y) {
  const el = document.elementFromPoint(x, y)?.closest('[data-act="card"]');
  if (!el) return null;
  const zone = el.dataset.zone;
  const id = Number(el.dataset.id);
  if (gh.swap) return (zone === 'hand' || zone === 'up') && zone !== gh.el.dataset.zone ? el : null;
  if (!gh.canPlay || gh.ids.includes(id)) return null;
  const me = state.game.me;
  return zone === me.zone && me.playable.includes(id) && rankOf(me, id) === rankOf(me, gh.ids[0]) ? el : null;
}

function rankOf(me, id) {
  return me[me.zone]?.find((c) => c.id === id)?.rank;
}

// Catching a card that is still flying around: it hangs on the finger again.
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.drag-ghost.loose');
  const gh = el && [...ghosts].find((g) => g.ghost === el);
  if (!gh || gh.returning || drag || e.button > 0) return;
  e.preventDefault();
  const a = (-gh.angle * Math.PI) / 180;
  const wx = e.clientX - gh.cx;
  const wy = e.clientY - gh.cy;
  const g = state?.game;
  const me = g?.me;
  Object.assign(gh, {
    held: true,
    pointerId: e.pointerId,
    rx: wx * Math.cos(a) - wy * Math.sin(a),
    ry: wx * Math.sin(a) + wy * Math.cos(a),
    fx: e.clientX,
    fy: e.clientY,
    x0: e.clientX,
    y0: e.clientY,
    samples: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }],
    canPlay: playableNow(gh.ids),
    boomerang: false,
    swap: !!me && g.phase === 'swap' && !me.ready && gh.el.dataset.zone !== 'down',
  });
  el.classList.remove('loose', 'ready');
  grabSound();
  drag = gh;
});

// Anything dropped above my own area lands on the table.
function overTable(y) {
  const mine = document.querySelector('.mine');
  return !!mine && y < mine.getBoundingClientRect().top;
}

function startGhost(gh) {
  gh.started = true;
  const rect = gh.el.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'drag-ghost';
  el.style.cssText = `left:${rect.left}px;top:${rect.top}px;--cw:${gh.el.offsetWidth}px`;
  const els = gh.ids.map((id) => app.querySelector(`[data-act="card"][data-id="${id}"]`)).filter(Boolean);
  els.sort((a, b) => (a === gh.el) - (b === gh.el)); // the grabbed card goes on top
  el.innerHTML = els
    .map((card, i) => {
      card.classList.add('dragging');
      const clone = card.cloneNode(true);
      clone.className = clone.className.replace(/\b(selected|playable|blocked|dragging|enter|shake)\b/g, '');
      clone.style.cssText = `left:${(i - els.length + 1) * 12}px;transform:rotate(${(i - els.length + 1) * 4}deg)`;
      return clone.outerHTML;
    })
    .join('');
  document.body.append(el);
  Object.assign(gh, {
    ghost: el,
    home: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
    cx: rect.left + rect.width / 2,
    cy: rect.top + rect.height / 2,
    vx: 0,
    vy: 0,
    angle: 0,
    av: 0, // degrees per millisecond
    held: true,
    fx: gh.x0,
    fy: gh.y0,
    hw: rect.width / 2,
    hh: rect.height / 2,
  });
  ghosts.add(gh);
  grabSound();
  if (!physicsRunning) {
    physicsRunning = true;
    let last = performance.now();
    requestAnimationFrame(function tick(now) {
      const dt = Math.min(40, now - last);
      last = now;
      for (const g of ghosts) stepGhost(g, dt, now);
      airSound(Math.max(0, ...[...ghosts].map(airOf)));
      if (ghosts.size) requestAnimationFrame(tick);
      else physicsRunning = false;
    });
  }
}

// ---------- card sounds: a snap when grabbed, air rushing past while it moves, a swish when thrown ----------

const grabSound = () => {
  crack(0.012, 0.12);
  noiseBurst(0.05, 0.07, 3000, 0.8);
};
// A flick: the card snaps out of the fingers and its note drops as it flies away.
function swish(speed) {
  if (muted || !audio) return;
  const s = Math.min(speed, 4);
  const dur = 0.1 + s * 0.03;
  const t = audio.currentTime;
  const len = Math.floor(audio.sampleRate * dur);
  const buffer = audio.createBuffer(1, len, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.min(1, i / (audio.sampleRate * 0.008)) * (1 - i / len) ** 2;
  const src = audio.createBufferSource();
  src.buffer = buffer;
  const filter = audio.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = 2;
  filter.frequency.setValueAtTime(2500 + s * 600, t);
  filter.frequency.exponentialRampToValueAtTime(500, t + dur);
  const gain = audio.createGain();
  gain.gain.value = Math.min(0.25, 0.06 + speed * 0.05);
  src.connect(filter).connect(gain).connect(audio.destination);
  src.start(t);
}
const edgeTick = (speed) => speed > 0.25 && blip(rand(1800, 2400), 0.04, 'triangle', 0, Math.min(0.1, speed * 0.04));
const slideSound = () => noiseBurst(0.14, 0.05, 1400, 0.7, 'lowpass');

// How loud a card whooshes: its speed, plus its spin, which flutters twice per turn.
function airOf(gh) {
  if (gh.returning || gh.parked) return 0;
  return Math.hypot(gh.vx, gh.vy) + Math.abs(gh.av) * (0.2 + 0.8 * Math.abs(Math.sin((gh.angle * Math.PI) / 90))) * 0.6;
}

// One looping noise for all cards in the air, following the busiest one; it stops when none is left.
let air = null;
function airSound(level) {
  if (!audio) return;
  if (!air && (!level || muted)) return;
  if (!air) {
    const buffer = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = audio.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = audio.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 0.9;
    const gain = audio.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(audio.destination);
    src.start();
    air = { src, filter, gain };
  }
  const t = audio.currentTime;
  air.gain.gain.setTargetAtTime(muted ? 0 : Math.min(0.1, level * 0.035), t, 0.02);
  air.filter.frequency.setTargetAtTime(500 + Math.min(level, 4) * 600, t, 0.02);
  if (!ghosts.size) {
    air.src.stop(t + 0.2);
    air = null;
  }
}

function rotated(gh) {
  const a = (gh.angle * Math.PI) / 180;
  return { x: gh.rx * Math.cos(a) - gh.ry * Math.sin(a), y: gh.rx * Math.sin(a) + gh.ry * Math.cos(a) };
}

function stepGhost(gh, dt, now) {
  if (gh.returning || gh.parked) return;
  if (gh.held) {
    // The card hangs on the finger: accelerating the finger swings it around the grip,
    // so circling with a card held at its corner makes it spin.
    const r = rotated(gh);
    const cx = gh.fx - r.x;
    const cy = gh.fy - r.y;
    const vx = (cx - gh.cx) / dt;
    const vy = (cy - gh.cy) / dt;
    const ax = (vx - gh.vx) / dt;
    const ay = (vy - gh.vy) / dt;
    gh.av += (r.x * ay - r.y * ax) * 0.15;
    gh.av *= Math.pow(0.998, dt);
    Object.assign(gh, { cx, cy, vx, vy });
  } else {
    if (gh.boomerang && boomerang(gh, dt, now)) return returnHome(gh);
    gh.cx += gh.vx * dt;
    gh.cy += gh.vy * dt;
    const friction = Math.pow(gh.boomerang ? 0.999 : 0.997, dt);
    gh.vx *= friction;
    gh.vy *= friction;
    gh.av *= Math.pow(0.9975, dt);
    // bounce off the screen edges
    if (gh.cx < gh.hw || gh.cx > innerWidth - gh.hw) {
      edgeTick(Math.abs(gh.vx));
      gh.cx = Math.min(Math.max(gh.cx, gh.hw), innerWidth - gh.hw);
      gh.vx *= -0.7;
      gh.av += gh.vy * 0.4 * Math.sign(gh.cx - innerWidth / 2);
    }
    if (gh.cy < gh.hh || gh.cy > innerHeight - gh.hh) {
      edgeTick(Math.abs(gh.vy));
      gh.cy = Math.min(Math.max(gh.cy, gh.hh), innerHeight - gh.hh);
      gh.vy *= -0.7;
      gh.av -= gh.vx * 0.4 * Math.sign(gh.cy - innerHeight / 2);
    }
    bonkSeat(gh);
    const calm = Math.hypot(gh.vx, gh.vy) < 0.06 && Math.abs(gh.av) < 0.08;
    if (!gh.boomerang && ((calm && now - gh.releasedAt > 350) || now - gh.releasedAt > 3500)) return returnHome(gh);
  }
  gh.av = Math.max(-3, Math.min(3, gh.av));
  gh.angle += gh.av * dt;
  gh.ghost.style.transform = `translate(${gh.cx - gh.home.x}px, ${gh.cy - gh.home.y}px) rotate(${gh.angle}deg) scale(${gh.held ? 1.08 : 1})`;
}

// A flying card that hits someone's seat bounces off it and bonks them, on every screen.
// Each seat only once per flight.
function bonkSeat(gh) {
  const speed = Math.hypot(gh.vx, gh.vy);
  if (speed < 0.3) return;
  for (const seat of app.querySelectorAll('.opp')) {
    const r = seat.getBoundingClientRect();
    if (gh.cx < r.left || gh.cx > r.right || gh.cy < r.top || gh.cy > r.bottom) continue;
    gh.bonked ??= new Set();
    if (gh.bonked.has(seat.dataset.pid)) return;
    gh.bonked.add(seat.dataset.pid);
    // bounce off the side it came through
    const dx = Math.min(gh.cx - r.left, r.right - gh.cx);
    const dy = Math.min(gh.cy - r.top, r.bottom - gh.cy);
    if (dx < dy) gh.vx *= -0.6;
    else gh.vy *= -0.6;
    gh.av += (Math.random() - 0.5) * 2;
    if (gh.boomerang) gh.back = 0;
    seatHit(seat.dataset.pid, 'card', { x: gh.cx, y: gh.cy });
    send({ t: 'throw', to: seat.dataset.pid, kind: 'card' });
    return;
  }
}

// A card thrown while it is not my turn flies like a boomerang: it is pulled back on a curve
// to where it left my finger, then hovers there spinning, so it can be caught and thrown again.
// Returns true once it is time to put it back into the hand.
function boomerang(gh, dt, now) {
  const dx = gh.bx - gh.cx;
  const dy = gh.by - gh.cy;
  const age = now - gh.releasedAt;
  if (!gh.back && age > 450 && Math.hypot(dx, dy) < 50) {
    gh.back = now;
    blip(1320, 0.08, 'triangle', 0, 0.08);
  }
  if (gh.back) {
    gh.vx = dx * 0.008;
    gh.vy = dy * 0.008;
    gh.av *= Math.pow(0.997, dt);
    return now - gh.back > (gh.ghost.classList.contains('ready') ? 4000 : 1600);
  }
  gh.vx += (dx * 0.000018 + gh.vy * 0.0016 * gh.curl) * dt;
  gh.vy += (dy * 0.000018 - gh.vx * 0.0016 * gh.curl) * dt;
  gh.av = gh.curl * Math.max(Math.abs(gh.av), 1.3); // keeps whirling
  return age > 5000;
}

// Whether these cards can go on the pile right now. Asked again whenever the state changes,
// so a card I am fiddling with while it is not my turn can be played the moment it is.
function playableNow(ids) {
  const g = state?.game;
  const me = g?.me;
  return !!me && !chaosBusy() && g.phase === 'play' && g.turn === state.you && ids.every((id) => me.playable.includes(id));
}

// My turn came while I hold a card or it flies around: the held one can now be dropped on the
// pile, a flying one glows and is played when caught and thrown, or just tapped.
function refreshHeldCards() {
  if (drag?.started) {
    const g = state?.game;
    drag.swap = !!g?.me && g.phase === 'swap' && !g.me.ready && drag.el.dataset.zone !== 'down';
    if (!drag.swap) drag.canPlay = playableNow(drag.ids);
  }
  for (const gh of ghosts) if (gh.boomerang) gh.ghost.classList.toggle('ready', playableNow(gh.ids));
}

function release(e, allowDrop) {
  const gh = drag;
  if (!gh || e.pointerId !== gh.pointerId) return;
  drag = null;
  if (!gh.started) return; // a plain tap, handled by the click listener
  if (!gh.swap) gh.canPlay = playableNow(gh.ids);
  suppressClick = true;
  setTimeout(() => (suppressClick = false));
  document.querySelector('.pile-wrap')?.classList.remove('drop-hot');
  for (const el of app.querySelectorAll('.swap-hot')) el.classList.remove('swap-hot');
  const target = allowDrop && dropTarget(gh, e.clientX, e.clientY);
  if (target && !gh.swap) {
    // stacked on a card of the same rank: both (or all) are now selected and travel together
    ghosts.delete(gh);
    gh.ghost.remove();
    const me = state.game.me;
    const rank = rankOf(me, gh.ids[0]);
    selected = new Set([...selected, ...gh.ids, Number(target.dataset.id)].filter((id) => rankOf(me, id) === rank));
    blip(660, 0.08, 'triangle', 0, 0.15);
    blip(990, 0.12, 'triangle', 0.06, 0.15);
    render();
    return;
  }
  if (target) {
    ghosts.delete(gh);
    gh.ghost.remove();
    swapPick = null;
    const [id, other] = [gh.ids[0], Number(target.dataset.id)];
    const fromHand = gh.el.dataset.zone === 'hand';
    send({ t: 'swap', hand: fromHand ? id : other, up: fromHand ? other : id });
    return;
  }
  // finger speed over the last ~90 ms, which is steadier than the last single move on Android
  const first = gh.samples[0];
  const lastSample = gh.samples.at(-1);
  const span = Math.max(16, lastSample.t - first.t);
  const vx = (lastSample.x - first.x) / span;
  const vy = (lastSample.y - first.y) / span;
  if (Math.hypot(vx, vy) > 0.5) swish(Math.hypot(vx, vy));
  const flick = vy < -0.4 && e.clientY < gh.y0 - 30;
  if (allowDrop && gh.canPlay && (overTable(e.clientY) || flick) && ws?.readyState === WebSocket.OPEN) {
    selected.clear();
    const from = { x: gh.cx, y: gh.cy, w: gh.hw * 2, angle: gh.angle, speed: Math.hypot(vx, vy) };
    const me = state.game.me;
    const rank = rankOf(me, gh.ids[0]);
    const taken = [...(pendingPlay?.ids ?? []), ...gh.ids];
    const more = me.zone !== 'down' && me.playable.some((id) => !taken.includes(id) && rankOf(me, id) === rank);
    if (!pendingPlay && !more) {
      // the cards wait where they were let go until the server takes the move, then fly onto the pile
      ghosts.delete(gh);
      playCards(gh.ids, { ...from, ghost: gh.ghost });
      setTimeout(() => gh.ghost.remove(), 2000);
      return;
    }
    if (!pendingPlay || pendingPlay.rank === rank) return park(gh, from, rank, more);
  }
  const r = rotated(gh);
  Object.assign(gh, { held: false, vx, vy, releasedAt: performance.now() });
  gh.ghost.classList.add('loose');
  gh.av += (r.x * vy - r.y * vx) * 0.01; // a flick off-center adds spin
  if (!gh.canPlay) {
    Object.assign(gh, { boomerang: true, back: 0, bx: gh.cx, by: gh.cy, curl: vx >= 0 ? 1 : -1 });
    for (let k = 0; k < 4; k++) sweep(260, 520, 0.12, 'triangle', 0.035, k * 0.22); // wup wup wup
  }
}

// More cards of the same rank can be thrown after the first one for a moment: it lies on
// the pile, a ring counts down, and when time is up (or nothing is left to throw) all of
// them go to the server as one move and slam down together.
function park(gh, from, rank, more) {
  const pile = centerOf(app.querySelector('.pile'));
  const n = pendingPlay?.parked.length ?? 0;
  gh.parked = true; // stays a ghost, so its card stays hidden in the hand
  gh.ghost.classList.remove('loose');
  if (pile) {
    gh.ghost.style.transition = 'transform 0.22s cubic-bezier(0.3, 0.7, 0.4, 1)';
    gh.ghost.style.transform = `translate(${pile.x - gh.home.x + n * 9}px, ${pile.y - gh.home.y + n * 3}px) rotate(${rand(-14, 14)}deg)`;
  }
  setTimeout(() => thud(0.6 + n * 0.2), 200);
  pendingPlay ??= { ids: [], rank, from, parked: [] };
  pendingPlay.ids.push(...gh.ids);
  pendingPlay.parked.push(gh);
  clearTimeout(pendingPlay.timer);
  pendingPlay.timer = setTimeout(flushPlay, more ? FOLLOW_MS : 250);
  if (more && pile) {
    document.querySelector('.follow-timer')?.remove();
    const ring = document.createElement('div');
    ring.className = 'follow-timer';
    ring.style.cssText = `left:${pile.x}px;top:${pile.y}px;--t:${FOLLOW_MS}ms;--s:${pile.w * 2}px`;
    document.body.append(ring);
  }
  render(); // the cards that may follow start to glow
}

function flushPlay() {
  const p = pendingPlay;
  if (!p) return;
  // a matching card under the finger or still in the air waits for its throw
  const held = drag?.canPlay && [...(state.game?.me?.hand ?? []), ...(state.game?.me?.up ?? [])].find((c) => c.id === drag.ids[0]);
  if (held?.rank === p.rank) {
    p.timer = setTimeout(flushPlay, 150);
    return;
  }
  clearTimeout(p.timer);
  pendingPlay = null;
  document.querySelector('.follow-timer')?.remove();
  for (const gh of p.parked) ghosts.delete(gh);
  const els = p.parked.map((gh) => gh.ghost);
  const pile = centerOf(app.querySelector('.pile'));
  // they already lie on the pile: lifted a little and slammed down all together
  const from = pile ? { x: pile.x, y: pile.y - 30, w: p.from.w, angle: 0, speed: p.from.speed } : p.from;
  playCards(p.ids, { ...from, ghost: { remove: () => els.forEach((el) => el.remove()) } });
  setTimeout(() => els.forEach((el) => el.remove()), 2000);
}

// Plays my cards. `from` is where they leave my fingers; without it they start in my hand.
function playCards(ids, from) {
  if (chaosBusy()) return;
  if (pendingPlay) {
    // tapped "play" while thrown cards lie on the pile: they all go together
    pendingPlay.ids.push(...ids.filter((id) => !pendingPlay.ids.includes(id)));
    return flushPlay();
  }
  if (!from) {
    const r = app.querySelector(`[data-act="card"][data-id="${ids[0]}"]`)?.getBoundingClientRect();
    from = r && { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, angle: 0, speed: 0 };
  }
  launch?.ghost?.remove();
  launch = from ?? null;
  // how hard I flicked them, so the table shakes the same on every screen
  send({ t: 'play', cards: ids, speed: from?.speed ?? 0 });
}

function returnHome(gh) {
  gh.returning = true;
  gh.ghost.classList.remove('loose');
  const card = app.querySelector(`[data-act="card"][data-id="${gh.ids.at(-1)}"]`);
  const target = card?.getBoundingClientRect();
  gh.ghost.style.transition = 'transform 0.45s cubic-bezier(0.2, 0.8, 0.3, 1.1), opacity 0.45s';
  if (target) {
    slideSound();
    const x = target.left + target.width / 2 - gh.home.x;
    const y = target.top + target.height / 2 - gh.home.y;
    gh.ghost.style.transform = `translate(${x}px, ${y}px) rotate(${Math.round(gh.angle / 360) * 360}deg)`;
  } else {
    gh.ghost.style.opacity = '0'; // the card is gone meanwhile, e.g. played
  }
  setTimeout(() => {
    ghosts.delete(gh);
    gh.ghost.remove();
    for (const id of gh.ids) if (![...ghosts].some((o) => o.ids.includes(id))) app.querySelector(`[data-act="card"][data-id="${id}"]`)?.classList.remove('dragging');
  }, 450);
}

app.addEventListener(
  'click',
  (e) => {
    if (!suppressClick) return;
    e.stopPropagation();
    e.preventDefault();
  },
  true,
);

// Keyboards: Escape closes a sheet, Enter in the code field joins, Enter in the name field
// does what the big button does.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheet) {
    sheet = null;
    render();
  }
  if (e.key === 'Enter' && e.target.matches?.('#code, #name')) {
    app.querySelector(e.target.id === 'code' ? '[data-act="join"]' : '.home .btn.primary')?.click();
  }
});

app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  switch (act) {
    case 'create':
    case 'join': {
      const name = document.getElementById('name').value.trim() || defaultName;
      localStorage.setItem('shithead-name', name);
      if (act === 'create') send({ t: 'create', name });
      else {
        const code = document.getElementById('code').value.trim().toUpperCase();
        if (code.length !== 4) return toast('Der Raumcode hat 4 Buchstaben', 'error');
        send({ t: 'join', code, name });
      }
      return;
    }
    case 'rules':
      sheet = 'rules';
      return render();
    case 'menu':
      sheet = 'menu';
      return render();
    case 'stats':
    case 'dex':
      sheet = act;
      return render();
    case 'poke':
      if (el.dataset.id === state.you || throwWheel) return;
      return hitSeatWith(el.dataset.id, tapKind);
    case 'close':
      // The backdrop closes the sheet, taps inside the sheet itself don't.
      if (el.classList.contains('sheet-bg') && e.target.closest('.sheet')) return;
      sheet = null;
      return render();
    case 'share':
      return share();
    case 'mute':
      muted = !muted;
      localStorage.setItem('shithead-muted', muted ? '1' : '0');
      return render();
    case 'leave':
      if (state?.game && state.game.phase !== 'over' && state.game.me && !confirm('Wirklich verlassen? Wer mitten in der Runde abhaut, kann zum Shithead werden.')) return;
      sheet = null;
      return send({ t: 'leave' });
    case 'kick': {
      const p = state.players.find((q) => q.id === el.dataset.id);
      if (p && confirm(`${p.name} aus dem Raum entfernen?`)) send({ t: 'kick', id: p.id });
      return;
    }
    case 'abort':
      if (confirm('Runde für alle abbrechen?')) {
        sheet = null;
        send({ t: 'abort' });
      }
      return;
    case 'start':
      return send({ t: 'start' });
    case 'addbot':
      return send({ t: 'addbot' });
    case 'extreme':
      return send({ t: 'extreme', on: !state.extreme });
    case 'ready':
      swapPick = null;
      return send({ t: 'ready' });
    case 'pickup':
      selected.clear();
      return send({ t: 'pickup' });
    case 'play':
      if (selected.size) playCards([...selected]);
      selected.clear();
      return render();
    case 'card':
      return tapCard(el.dataset.zone, Number(el.dataset.id), el);
  }
});

// Picking up while a card would fit is a choice: the button has to be held until it fills up,
// so it never happens by accident. A short tap only makes it wiggle.
const HOLD_MS = 800;
let hold = null; // { btn, pointerId, timer }

document.addEventListener('pointerdown', (e) => {
  const btn = e.target.closest('[data-hold]');
  if (!btn || e.button > 0 || hold) return;
  unlockAudio();
  btn.classList.add('holding');
  hold = {
    btn,
    pointerId: e.pointerId,
    timer: setTimeout(() => {
      hold = null;
      btn.classList.remove('holding');
      navigator.vibrate?.(50);
      selected.clear();
      send({ t: 'pickup' });
    }, HOLD_MS),
  };
});

for (const type of ['pointerup', 'pointercancel']) {
  window.addEventListener(type, (e) => {
    if (!hold || e.pointerId !== hold.pointerId) return;
    clearTimeout(hold.timer);
    hold.btn.classList.remove('holding');
    restartClass(hold.btn, 'nudge', 450);
    hold = null;
  });
}

function tapCard(zone, id, el) {
  if (el.classList.contains('dragging')) return;
  const g = state?.game;
  const me = g?.me;
  if (!me) return;
  if (g.phase === 'swap') {
    if (me.ready || zone === 'down') return;
    if (swapPick && swapPick.zone !== zone) {
      const handId = zone === 'hand' ? id : swapPick.id;
      const upId = zone === 'up' ? id : swapPick.id;
      swapPick = null;
      send({ t: 'swap', hand: handId, up: upId });
      return;
    }
    swapPick = swapPick?.id === id ? null : { zone, id };
    return render();
  }
  if (chaosBusy() || g.phase !== 'play' || g.turn !== state.you) return;
  if (zone !== me.zone) {
    if (zone !== 'down' || me.zone !== 'down') toast(me.zone === 'hand' ? 'Erst die Handkarten spielen' : 'Erst die offenen Karten spielen', 'error');
    return;
  }
  if (zone === 'down') return playCards([id]);
  if (!me.playable.includes(id)) {
    el.classList.remove('shake');
    void el.offsetWidth;
    el.classList.add('shake');
    return;
  }
  // The first tap takes every card of that rank; tapping a selected card puts just that one back.
  const card = me[zone].find((c) => c.id === id);
  const selRank = [...selected].map((sid) => me[zone].find((c) => c.id === sid)?.rank)[0];
  if (selected.has(id)) selected.delete(id);
  else if (selRank === card.rank) selected.add(id);
  else selected = new Set(me[zone].filter((c) => c.rank === card.rank && me.playable.includes(c.id)).map((c) => c.id));
  render();
}

async function share() {
  const url = `${location.origin}/?room=${state.code}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Shithead', text: `Spiel mit mir Shithead! Raumcode: ${state.code}`, url });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link kopiert 📋');
  } catch {
    prompt('Link zum Teilen:', url);
  }
}

// ---------- boom ----------

// Browsers only allow audio after a user gesture, so the context is created on the first tap.
function unlockAudio() {
  audio ??= new (window.AudioContext || window.webkitAudioContext)();
  if (audio.state === 'suspended') audio.resume();
  loadSound('boom');
  loadSound('nuke');
}

// Optional sound files: public/sounds/boom.mp3|ogg for a 10, nuke.mp3|ogg for four of a kind.
// Without them the synthesized blast below plays.
const sounds = {};
const soundLoads = {};
function loadSound(name) {
  soundLoads[name] ??= (async () => {
    for (const ext of ['mp3', 'ogg']) {
      try {
        const res = await fetch(`/sounds/${name}.${ext}`);
        if (!res.ok) continue;
        sounds[name] = await audio.decodeAudioData(await res.arrayBuffer());
        return;
      } catch {}
    }
  })();
}

function playFile(nuke) {
  const buffer = nuke ? (sounds.nuke ?? sounds.boom) : sounds.boom;
  if (!buffer) return false;
  const src = audio.createBufferSource();
  src.buffer = buffer;
  if (nuke && !sounds.nuke) src.playbackRate.value = 0.6; // the 10 sound, deeper and longer
  src.connect(audio.destination);
  src.start();
  return true;
}
document.addEventListener('pointerdown', unlockAudio);
document.addEventListener('touchend', unlockAudio);

// Artillery-style blast, synthesized: sharp crack, sub-bass thump, long rumble and a distant echo.
function boomSound(nuke) {
  if (muted || !audio || playFile(nuke)) return;
  const t = audio.currentTime;
  const out = audio.createDynamicsCompressor();
  out.threshold.value = -18;
  out.ratio.value = 8;
  out.connect(audio.destination);

  // echo bouncing back from far away
  const echo = audio.createDelay(2);
  echo.delayTime.value = nuke ? 0.55 : 0.32;
  const feedback = audio.createGain();
  feedback.gain.value = 0.38;
  const echoTone = audio.createBiquadFilter();
  echoTone.type = 'lowpass';
  echoTone.frequency.value = 700;
  echo.connect(echoTone).connect(feedback).connect(echo);
  echoTone.connect(out);

  const noiseBurst = (seconds, decay) => {
    const len = Math.floor(audio.sampleRate * seconds);
    const buffer = audio.createBuffer(1, len, audio.sampleRate);
    const data = buffer.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < len; i++) {
      brown = (brown + 0.04 * (Math.random() * 2 - 1)) / 1.04; // deeper "brown" noise for the rumble
      data[i] = (Math.random() * 0.35 + brown * 3.5) * (1 - i / len) ** decay;
    }
    const src = audio.createBufferSource();
    src.buffer = buffer;
    return src;
  };

  // crack of the shot
  const crack = noiseBurst(0.25, 6);
  const crackFilter = audio.createBiquadFilter();
  crackFilter.type = 'highpass';
  crackFilter.frequency.value = 900;
  const crackGain = audio.createGain();
  crackGain.gain.value = 0.9;
  crack.connect(crackFilter).connect(crackGain).connect(out);

  // long rolling rumble
  const length = nuke ? 6.5 : 3.2;
  const rumble = noiseBurst(length, nuke ? 1.2 : 1.8);
  const rumbleFilter = audio.createBiquadFilter();
  rumbleFilter.type = 'lowpass';
  rumbleFilter.frequency.setValueAtTime(2600, t);
  rumbleFilter.frequency.exponentialRampToValueAtTime(120, t + 0.5);
  rumbleFilter.frequency.exponentialRampToValueAtTime(nuke ? 35 : 50, t + length - 0.2);
  const rumbleGain = audio.createGain();
  rumbleGain.gain.setValueAtTime(nuke ? 2.2 : 1.6, t);
  rumbleGain.gain.exponentialRampToValueAtTime(0.001, t + length);
  rumble.connect(rumbleFilter).connect(rumbleGain);
  rumbleGain.connect(out);
  rumbleGain.connect(echo);

  // sub-bass thump you feel in the chest
  const sub = audio.createOscillator();
  const subLength = nuke ? 3.5 : 1.3;
  sub.frequency.setValueAtTime(nuke ? 80 : 110, t);
  sub.frequency.exponentialRampToValueAtTime(nuke ? 18 : 28, t + subLength * 0.7);
  const subGain = audio.createGain();
  subGain.gain.setValueAtTime(nuke ? 2 : 1.6, t);
  subGain.gain.exponentialRampToValueAtTime(0.001, t + subLength);
  sub.connect(subGain);
  subGain.connect(out);
  subGain.connect(echo);

  crack.start(t);
  rumble.start(t);
  sub.start(t);
  sub.stop(t + subLength + 0.1);
}

const FIRE_SECONDS = 9;
const rand = (min, max) => min + Math.random() * (max - min);

// Several 10s at once: each 10 goes off on its own in a quick chain, then the big blast.
// All four: the atomic mushroom and the fireworks together, and the whole room jumps.
function chainBoom(kind, spots) {
  const pile = document.querySelector('.pile')?.getBoundingClientRect();
  const at = pile ? { x: pile.left + pile.width / 2, y: pile.top + pile.height / 2, w: pile.width } : { x: innerWidth / 2, y: innerHeight * 0.45, w: 80 };
  spots.forEach(([dx, dy], i) => setTimeout(() => {
    const x = at.x + dx * at.w;
    const y = at.y + dy * at.w;
    const el = document.createElement('div');
    el.className = 'boom mini';
    el.style.cssText = `left:${x}px;top:${y}px`;
    el.innerHTML = '<div class="fireball"></div><div class="ring"></div>';
    document.body.append(el);
    setTimeout(() => el.remove(), 1200);
    crack(0.15, 0.7);
    sweep(160, 40, 0.4, 'sine', 0.7);
    navigator.vibrate?.(70);
  }, i * 170));
  setTimeout(() => {
    render(); // the pile is gone now
    boom(kind);
    if (kind === 'mega') meteor(at, true);
  }, bombChain(spots.length));
}

function boom(kind) {
  const mega = kind === 'mega';
  const nuke = kind === 'four' || mega;
  boomSound(nuke);
  if (mega) boomSound(false);
  navigator.vibrate?.(mega ? [500, 60, 400, 60, 400, 60, 800] : nuke ? [400, 80, 300, 80, 600] : [120, 40, 220, 60, 80]);
  const pile = document.querySelector('.pile')?.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'boom';
  if (pile) {
    el.style.left = `${pile.left + pile.width / 2}px`;
    el.style.top = `${pile.top + pile.height / 2}px`;
    el.style.setProperty('--fx', el.style.left);
    el.style.setProperty('--fy', el.style.top);
    // shrink the mushroom cloud so it fits above the pile
    const room = (pile.top + pile.height / 2 - 16) / (0.7 * Math.min(innerWidth, innerHeight));
    el.style.setProperty('--ns', Math.max(0.35, Math.min(1, room)));
  }
  const reach = Math.max(innerWidth, innerHeight);
  const sparks = Array.from({ length: 56 }, (_, i) => {
    const angle = (i / 56) * 360 + rand(0, 8);
    return `<i class="spark" style="--a:${angle}deg;--d:${rand(0.18, 0.5) * reach}px;--s:${rand(0.5, 1.6)};animation-duration:${rand(0.7, 1.3)}s"></i>`;
  }).join('');
  // Lametta: tinsel strips that burst out, then flutter down glittering
  const colors = ['t-gold', 't-silver', 't-red', 't-gold', 't-silver', 't-green'];
  const tinsel = Array.from({ length: 70 }, (_, i) => {
    const angle = rand(0, Math.PI * 2);
    const dist = rand(0.15, 0.55) * reach;
    const dx = Math.cos(angle) * dist;
    const dy = Math.sin(angle) * dist * 0.8 - rand(60, 200);
    return `<i class="tinsel ${colors[i % colors.length]}" style="--dx:${dx}px;--dy:${dy}px;--fall:${rand(250, 650)}px;--r:${rand(-900, 900)}deg;--sway:${rand(-60, 60)}px;animation-duration:${rand(2.4, 3.6)}s;animation-delay:${rand(0, 0.15)}s"></i>`;
  }).join('');
  const embers = Array.from({ length: 40 }, () => `<i class="ember" style="--dx:${rand(-0.45, 0.45) * innerWidth}px;--dy:${-rand(0.2, 0.6) * innerHeight}px;animation-duration:${rand(2, 4)}s;animation-delay:${rand(0.2, 1)}s"></i>`).join('');
  const fireworks = `<div class="flash"></div><div class="fireball"></div><div class="ring"></div><div class="ring r2"></div><div class="ring r3"></div>${sparks}${tinsel}`;
  el.innerHTML = nuke
    ? `<div class="whiteout"></div><div class="shock"></div><div class="dust"></div><div class="mushroom"><div class="stem"></div><div class="cap"></div><div class="cap c2"></div><div class="collar"></div></div>${embers}${mega ? fireworks : ''}<div class="boom-text nuke-text">${mega ? '💥 MEGA-BOOM 💥' : '☢ ATOMSCHLAG ☢'}</div>`
    : `${fireworks}<div class="boom-text">BOOM!</div>`;
  if (nuke) el.classList.add('nuke');
  if (mega) el.classList.add('mega');
  document.body.append(el);
  const quake = nuke ? 'quake-heavy' : 'quake';
  document.querySelector('.game')?.classList.add(quake);
  setTimeout(() => document.querySelector('.game')?.classList.remove(quake), nuke ? 1800 : 900);
  setTimeout(() => el.remove(), nuke ? 5500 : 4000);
  boomQuip(kind, pile);
}

const BOOM_QUIPS = [
  'Kartenfriedhof eröffnet. Eintritt frei.', 'Das war kein Stapel, das war ein Hilferuf.', 'Ruhe in Frieden, ihr Luschen.',
  'Mama, guck! Ich hab was kaputt gemacht!', 'Der Stapel ist jetzt Asche. Wie deine Karriere.', 'Riecht nach verbrannten Träumen.',
  'Michael Bay wäre stolz.', 'Silvester ist heute.', 'Feuerwehr? Nee, wir haben Bier.', 'Endlich mal was Sinnvolles gemacht.',
  'Und tschüss, ihr Pappnasen!', 'Brennt besser als dein Grill.', 'Pyromanie ist auch ein Hobby.', 'Der Stapel hat sich selbst gelöscht. Respekt.',
  'Das gibt ’ne Anzeige.', 'Wer hat gefurzt? Ach so, Explosion.',
];
const NUKE_QUIPS = [
  'Tschernobyl lässt grüßen.', 'Glückwunsch, der Tisch ist jetzt Sperrgebiet.', 'Oppenheimer guckt neidisch.',
  'Dritter Weltkrieg. Wegen eines Kartenspiels.', 'In 30.000 Jahren kann man hier wieder spielen.', 'Ab jetzt leuchten alle im Dunkeln.',
  'Vier Gleiche, vier Generationen Mutanten.', 'Die Kakerlaken übernehmen ab hier.', 'Strahlend schön!',
];

const MEGA_QUIPS = [
  'Vier Zehner? Das ist kein Spielzug, das ist ein Kriegsverbrechen.', 'Den Stapel gibt es jetzt nur noch als Gerücht.',
  'Die NASA hat angerufen, sie wollen den Krater sehen.', 'Hier wächst die nächsten 1000 Jahre kein Kartenspiel mehr.',
  'Die Versicherung zahlt das nicht.', 'Mama, ich hab die Welt kaputt gemacht.', 'Zehn, Zehn, Zehn, Zehn – und tschüss, Planet.',
  'Die Nachbarn haben die Polizei gerufen. Und den Papst.',
];
// where two, three or four 10s lie on the pile and go off one by one, in pile widths from its center
const BOMB_SPOTS = {
  1: [[0, 0]],
  2: [[-0.7, 0.2], [0.7, -0.2]],
  3: [[-0.9, 0.25], [0, -0.3], [0.9, 0.2]],
  4: [[-0.9, 0.25], [-0.3, -0.3], [0.3, 0.3], [0.9, -0.25]],
};
// how long that chain takes before the big blast; the server's bombWait matches
const bombChain = (n) => (n > 1 ? n * 170 + 60 : 0);

// A wisecrack slapped onto the table after every blast.
function boomQuip(kind, pile) {
  const nuke = kind !== 'ten';
  const list = { ten: BOOM_QUIPS, four: NUKE_QUIPS, mega: MEGA_QUIPS }[kind];
  const el = document.createElement('div');
  el.className = `boom-quip ${nuke ? 'nuke' : ''}`;
  el.textContent = list[boomSeq % list.length];
  el.style.top = `${pile ? Math.min(innerHeight - 110, pile.bottom + (nuke ? 140 : 40)) : innerHeight / 2}px`; // below the ATOMSCHLAG banner
  setTimeout(() => {
    if (document.querySelector('.blind-reveal')) return el.remove(); // a blind card has the stage
    document.body.append(el);
  }, nuke ? 1500 : 450);
  setTimeout(() => el.remove(), nuke ? 5200 : 3600);
}

// Flames left on the table after a blast, slowly dying down. Rendered with a negative
// animation delay so they continue seamlessly when the table re-renders.
function tableFireHTML() {
  const age = (Date.now() - fireStart) / 1000;
  if (age < 0 || age >= FIRE_SECONDS) return '';
  const tongues = [
    [6, 0.55, 0.0], [18, 0.85, 0.3], [30, 1.0, 0.1], [42, 1.2, 0.45], [52, 1.05, 0.2],
    [63, 1.15, 0.6], [74, 0.9, 0.05], [86, 0.7, 0.35], [24, 0.6, 0.5], [68, 0.55, 0.15],
  ]
    .map(([x, h, d]) => `<i class="tongue" style="left:${x}%;--h:${h};animation-delay:-${d}s"></i>`)
    .join('');
  return `<div class="table-fire" style="animation-delay:-${age}s"><div class="scorch"></div>${tongues}</div>`;
}

// ---------- ace: slot machine that changes the felt ----------

for (const name of Object.keys(FELTS)) new Image().src = `/scenes/${name}.webp`; // no blank table when the scene changes

function setFelt(name) {
  name = FELTS[name] ? name : 'vegas';
  if (document.body.dataset.felt === name && scene.childElementCount) return;
  document.body.dataset.felt = name;
  renderScene(name);
}

// ---------- the scene around the table: alive, and everything on it can be tapped ----------
// Each scene is a painted top-down picture. Props are given as [x, y, w, h] in % of the
// picture (their center and size) plus what happens when tapped. Tapping a prop makes a copy
// of that bit of the picture jump, spin or shake; tapping the bare table does the scene's thing.

const SCENES = {
  vegas: {
    props: [
      [12, 15, 18, 17, 'chips'], [87, 13, 14, 12, 'glass'], [94, 24, 10, 7, 'dice'], [7, 78, 13, 6, 'coin'],
      [10, 86, 18, 13, 'chips'], [89, 82, 20, 17, 'chips'], [23, 3, 16, 6, 'neon'], [76, 3, 16, 6, 'neon'], [50, 2, 16, 4, 'neon'],
    ],
    // the same scene in landscape, for wide screens (public/scenes/vegas-wide.webp)
    wide: [
      [10, 19, 9, 21, 'chips'], [7, 29, 6, 14, 'chips'], [89, 20, 8, 22, 'glass'], [92.5, 35, 6, 11, 'dice'], [8, 69, 8, 11, 'coin'],
      [10, 79, 7, 14, 'chips'], [14, 84, 6, 11, 'chips'], [90, 77, 11, 27, 'chips'], [18.5, 5, 13, 11, 'neon'], [82, 5, 14, 11, 'neon'],
      [50, 3, 10, 7, 'neon'], [3.5, 92, 7, 16, 'neon'], [96.5, 92, 7, 16, 'neon'],
    ],
    ambient: ['sweep', 'neon-a', 'neon-b'],
    table: 'chips',
  },
  backroom: {
    props: [
      [50, 9, 30, 10, 'lamp'], [78, 15, 18, 10, 'smoke'], [17, 12, 12, 10, 'glass'], [12, 84, 22, 12, 'money'],
      [30, 86, 13, 8, 'wobble'], [55, 86, 8, 5, 'coin'], [66, 83, 13, 11, 'glass'], [86, 83, 24, 15, 'phone'], [93, 6, 14, 12, 'wobble'],
    ],
    // the same scene in landscape, for wide screens (public/scenes/backroom-wide.webp)
    wide: [
      [50, 10, 17, 19, 'lamp'], [82.5, 18, 10, 16, 'smoke'], [16.5, 14, 7, 16, 'glass'], [12, 82, 11, 19, 'money'],
      [22, 85, 6, 13, 'wobble'], [70, 87, 5, 8, 'coin'], [76.5, 81, 7, 15, 'glass'], [87.5, 80, 13, 24, 'phone'], [95, 12, 11, 24, 'wobble'],
    ],
    ambient: ['lamplight', 'smoke-a', 'smoke-b'],
    table: 'knock',
  },
  tv: {
    props: [
      [50, 5, 20, 10, 'camera'], [50, 92, 20, 13, 'camera'], [20, 3, 13, 8, 'spot'], [81, 3, 13, 8, 'spot'],
      [13, 91, 13, 8, 'spot'], [87, 91, 13, 8, 'spot'], [88, 19, 10, 8, 'mic'], [3, 22, 8, 12, 'chips'],
      [97, 23, 8, 12, 'chips'], [3, 71, 8, 12, 'chips'], [97, 71, 8, 12, 'chips'],
    ],
    // the same scene in landscape, for wide screens (public/scenes/tv-wide.webp)
    wide: [
      [50, 8, 12, 16, 'camera'], [50, 91, 14, 18, 'camera'], [11, 6, 7, 12, 'spot'], [89.5, 6, 7, 12, 'spot'],
      [10, 88.5, 7, 13, 'spot'], [89.5, 88.5, 7, 13, 'spot'], [83, 23, 6, 14, 'mic'], [6, 35, 6, 21, 'chips'],
      [94, 35, 6, 21, 'chips'], [5, 61, 6, 20, 'chips'], [94.5, 62, 6, 19, 'chips'],
    ],
    ambient: ['beam-a', 'beam-b', 'tally'],
    table: 'applause',
  },
  saloon: {
    props: [
      [16, 6, 28, 12, 'hat'], [91, 11, 13, 17, 'flame'], [5, 82, 10, 15, 'glass'], [15, 86, 8, 6, 'glass'],
      [15, 95, 22, 10, 'spittoon'], [82, 88, 38, 11, 'gun'], [70, 94, 30, 8, 'spurs'], [2, 26, 6, 9, 'coin'], [48, 3, 18, 7, 'wobble'],
    ],
    // the same scene in landscape, for wide screens (public/scenes/saloon-wide.webp)
    wide: [
      [9.5, 8, 16, 17, 'hat'], [94, 20, 9, 32, 'flame'], [3.5, 70, 7, 21, 'glass'], [7.7, 74.5, 4, 9, 'glass'],
      [7, 90, 12, 21, 'spittoon'], [89.5, 82, 19, 16, 'gun'], [87.5, 93, 15, 13, 'spurs'], [4, 41, 6, 16, 'coin'],
      [15.5, 93, 6, 10, 'coin'], [49.5, 4, 13, 9, 'wobble'], [19, 6, 6, 12, 'wobble'],
    ],
    ambient: ['sunbeams', 'motes'],
    table: 'dust',
  },
  stammtisch: {
    props: [
      [16, 13, 18, 13, 'beer'], [40, 15, 12, 8, 'bell'], [85, 10, 16, 13, 'flame'], [12, 85, 24, 14, 'wobble'],
      [55, 85, 16, 12, 'wobble'], [84, 80, 22, 16, 'beer'], [95, 51, 10, 10, 'wobble'], [10, 3, 20, 7, 'flame'],
    ],
    // the same scene in landscape, for wide screens (public/scenes/stammtisch-wide.webp)
    wide: [
      [13.5, 13, 9, 17, 'beer'], [24.7, 12, 6.5, 10, 'bell'], [85, 11, 8, 20, 'flame'], [12, 82, 20, 28, 'wobble'],
      [74, 86, 10, 16, 'wobble'], [87.5, 79, 12, 24, 'beer'], [93.5, 49.5, 7, 13, 'wobble'], [6, 5, 12, 11, 'flame'], [57.5, 7, 9, 15, 'wobble'],
    ],
    ambient: ['candlelight', 'beer-a', 'beer-b'],
    table: 'knock',
  },
  yacht: {
    props: [
      [18, 11, 16, 14, 'champagne'], [31, 11, 10, 12, 'glass'], [78, 15, 8, 4, 'flame'], [54, 2, 6, 4, 'moon'],
      [12, 93, 22, 9, 'wobble'], [70, 93, 16, 10, 'chips'], [90, 91, 18, 11, 'wobble'], [4, 16, 6, 5, 'flame'], [97, 18, 6, 5, 'flame'],
    ],
    // the same scene in landscape, for wide screens (public/scenes/yacht-wide.webp)
    wide: [
      [10, 12, 9, 24, 'champagne'], [17.5, 13, 6, 16, 'glass'], [4, 25.5, 4, 9, 'flame'], [96, 26.5, 4, 9, 'flame'],
      [2, 58.5, 3.5, 9, 'flame'], [97.5, 58.5, 3.5, 9, 'flame'], [50.3, 3, 3.5, 6, 'moon'], [8, 90, 16, 20, 'wobble'],
      [82, 91, 9, 16, 'chips'], [93.5, 87, 10, 18, 'wobble'], [88.5, 22, 5, 7, 'wobble'],
    ],
    ambient: ['moonsea', 'caustics'],
    table: 'splash',
  },
};

const scene = document.createElement('div');
scene.id = 'scene';
document.body.prepend(scene);

// Wide screens get each scene painted in landscape (the same query switches the image in style.css).
const WIDE = matchMedia('(min-aspect-ratio: 1/1)');
WIDE.addEventListener('change', () => renderScene(document.body.dataset.felt));

function sceneProps(name = document.body.dataset.felt) {
  return WIDE.matches ? SCENES[name].wide : SCENES[name].props;
}

function renderScene(name) {
  const { ambient } = SCENES[name];
  const props = sceneProps(name);
  const crop = ([x, y, w, h]) =>
    `left:${x - w / 2}%;top:${y - h / 2}%;width:${w}%;height:${h}%;background-size:${10000 / w}% ${10000 / h}%;background-position:${((x - w / 2) / (100 - w)) * 100}% ${((y - h / 2) / (100 - h)) * 100}%`;
  scene.innerHTML = `<div class="scene-box ${name}">
    <div class="scene-img"></div>
    ${ambient.map((a) => `<i class="amb ${a}"></i>`).join('')}
    ${props.map((p, i) => `<i class="prop" data-i="${i}" style="${crop(p)};--i:${i}"></i>`).join('')}
  </div><div class="scene-shade"></div>`;
}

// Touches that land on nothing of the game itself go to the scene: a tap pokes what is
// under the finger, a drag scribbles on the felt.
const NOT_SCENE = '[data-act], button, input, a, .card, .drag-ghost, .opp, .sheet-bg, .slot-machine, .finale, .ceremony, .chip, .icon-btn';
let doodle = null; // my finger on the felt: { pointerId, x, y, stroke }

document.addEventListener('pointerdown', (e) => {
  if (!e.isPrimary || e.button > 0 || drag || doodle || !app.querySelector('.game') || e.target.closest(NOT_SCENE)) return;
  if (!SCENES[document.body.dataset.felt]) return;
  unlockAudio();
  doodle = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, stroke: null };
});

window.addEventListener('pointermove', (e) => {
  if (!doodle || e.pointerId !== doodle.pointerId) return;
  if (!doodle.stroke) {
    if (Math.hypot(e.clientX - doodle.x, e.clientY - doodle.y) < 8) return;
    doodle.stroke = { id: Math.floor(Math.random() * 1e9), unsent: [], sentAt: 0, scratchAt: 0 };
    addDoodlePoint(doodle.x, doodle.y);
  }
  addDoodlePoint(e.clientX, e.clientY);
});

for (const type of ['pointerup', 'pointercancel']) {
  window.addEventListener(type, (e) => {
    if (!doodle || e.pointerId !== doodle.pointerId) return;
    const d = doodle;
    doodle = null;
    if (d.stroke) sendDoodle(d.stroke);
    else if (type === 'pointerup') tapScene(d.x, d.y);
  });
}

// My tap goes to everyone, placed relative to the table, with the kind of thing it hit: phones
// and wide screens paint the scene differently, so the others poke the nearest thing of that kind.
function tapScene(x, y) {
  const r = sceneRect();
  const hit = propAt(x, y);
  const k = hit && sceneProps()[hit.dataset.i][4];
  if (r && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'tap', x: +((x - r.left) / r.width).toFixed(4), y: +((y - r.top) / r.height).toFixed(4), ...(k && { k }) }));
  hitScene(x, y, k);
}

// the smallest prop under the finger wins
function propAt(x, y) {
  let hit = null;
  let area = Infinity;
  for (const el of scene.querySelectorAll('.prop')) {
    const r = el.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom || r.width * r.height >= area) continue;
    hit = el;
    area = r.width * r.height;
  }
  return hit;
}

function hitScene(x, y, kind) {
  const props = sceneProps();
  let hit = propAt(x, y);
  if (kind && (!hit || props[hit.dataset.i][4] !== kind)) {
    const dist = (el) => {
      const c = centerOf(el);
      return Math.hypot(c.x - x, c.y - y);
    };
    hit = [...scene.querySelectorAll('.prop')].filter((el) => props[el.dataset.i][4] === kind).sort((a, b) => dist(a) - dist(b))[0] ?? hit;
  }
  if (hit) pokeProp(hit, props[hit.dataset.i][4]);
  else tapTable(SCENES[document.body.dataset.felt].table, x, y);
}

// ---------- scribbles on the felt, seen by everyone, fading after a few seconds ----------
// Points are stored relative to the painted scene, so they land on the same spot of the
// table on every screen, whatever its size.

const strokes = new Map(); // `${player}:${stroke}` -> { hue, pts: [[x, y]], last }
const DOODLE_FADE = [4000, 1800]; // stays, then fades out over
const doodles = document.createElement('canvas');
doodles.id = 'doodles';
scene.after(doodles);
let doodleFrame = 0;

// Taps and scribbles are placed relative to the table (the game's area), so they land at the
// same spot of it on phones and wide screens alike.
function sceneRect() {
  return (app.querySelector('.game') ?? scene.querySelector('.scene-box'))?.getBoundingClientRect();
}

function hueOf(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

function addDoodlePoint(x, y) {
  const r = sceneRect();
  if (!r) return;
  const p = [+((x - r.left) / r.width).toFixed(4), +((y - r.top) / r.height).toFixed(4)];
  const st = doodle.stroke;
  st.unsent.push(p);
  addStrokePoints(state.you, st.id, [p]);
  const now = performance.now();
  if (now - st.sentAt > 60) sendDoodle(st);
  if (now - st.scratchAt > 110) {
    st.scratchAt = now;
    noiseBurst(0.09, 0.035, rand(2200, 3200), 1.5); // fingers on felt
  }
}

function sendDoodle(st) {
  st.sentAt = performance.now();
  if (!st.unsent.length || ws?.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ t: 'doodle', s: st.id, p: st.unsent.splice(0, 60) }));
}

function addStrokePoints(from, id, pts) {
  const key = `${from}:${id}`;
  const st = strokes.get(key) ?? { hue: hueOf(from), pts: [] };
  st.pts.push(...pts);
  st.last = performance.now();
  strokes.set(key, st);
  if (!doodleFrame) doodleFrame = requestAnimationFrame(drawDoodles);
}

function drawDoodles(now) {
  doodleFrame = 0;
  const dpr = devicePixelRatio || 1;
  if (doodles.width !== Math.round(innerWidth * dpr) || doodles.height !== Math.round(innerHeight * dpr)) {
    doodles.width = Math.round(innerWidth * dpr);
    doodles.height = Math.round(innerHeight * dpr);
  }
  const ctx = doodles.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  const r = sceneRect();
  if (!r) return;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [key, st] of strokes) {
    const age = now - st.last;
    const alpha = 1 - Math.max(0, age - DOODLE_FADE[0]) / DOODLE_FADE[1];
    if (alpha <= 0) {
      strokes.delete(key);
      continue;
    }
    const path = new Path2D();
    st.pts.forEach(([x, y], i) => path[i ? 'lineTo' : 'moveTo'](r.left + x * r.width, r.top + y * r.height));
    if (st.pts.length === 1) path.lineTo(r.left + st.pts[0][0] * r.width + 0.1, r.top + st.pts[0][1] * r.height);
    // a furrow brushed into the felt: dark groove, coloured glow, light ridge
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.lineWidth = 13;
    ctx.save();
    ctx.translate(0, 2);
    ctx.stroke(path);
    ctx.restore();
    ctx.strokeStyle = `hsla(${st.hue}, 95%, 68%, 0.75)`;
    ctx.shadowColor = `hsla(${st.hue}, 95%, 60%, 0.9)`;
    ctx.shadowBlur = 12;
    ctx.lineWidth = 7;
    ctx.stroke(path);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke(path);
  }
  ctx.globalAlpha = 1;
  if (strokes.size) {
    doodles.classList.add('on');
    doodleFrame = requestAnimationFrame(drawDoodles);
  } else {
    // a screen-sized canvas costs phones a lot of graphics memory: free it until someone doodles again
    doodles.classList.remove('on');
    doodles.width = doodles.height = 0;
  }
}

function particles(x, y, cls, n, { spread = 90, up = 40, dur = 1000, style = () => '' } = {}) {
  for (let k = 0; k < n; k++) {
    const p = document.createElement('i');
    p.className = `bit2 ${cls}`;
    const a = Math.random() * Math.PI * 2;
    const dist = spread * (0.35 + Math.random() * 0.75);
    p.style.cssText = `left:${x}px;top:${y}px;--dx:${Math.cos(a) * dist}px;--dy:${Math.sin(a) * dist * 0.8 - up}px;--r:${rand(-540, 540)}deg;--t:${dur}ms;${style(k)}`;
    document.body.append(p);
    setTimeout(() => p.remove(), dur + 50);
  }
}

function ring(x, y, cls = '', size = 1) {
  const el = document.createElement('i');
  el.className = `tap-ring ${cls}`;
  el.style.cssText = `left:${x}px;top:${y}px;--p:${size}`;
  document.body.append(el);
  setTimeout(() => el.remove(), 800);
}

function flashScreen(color = '#fff', ms = 350) {
  const el = document.createElement('div');
  el.className = 'screen-flash';
  el.style.cssText = `background:${color};--t:${ms}ms`;
  document.body.append(el);
  setTimeout(() => el.remove(), ms + 50);
}

const clink = (d = 0, v = 0.12) => [2637, 3951].forEach((f, i) => blip(f * rand(0.97, 1.03), 0.35, 'sine', d + i * 0.01, v));
const chipClicks = (n) => { for (let k = 0; k < n; k++) blip(rand(2200, 4200), 0.05, 'triangle', k * rand(0.03, 0.07), 0.12); };
const knockSound = (d = 0) => { sweep(180, 70, 0.12, 'sine', 0.7, d); };
const CHIP_COLORS = ['#d7263d', '#1e5eff', '#111', '#1f9d55', '#7b2ff7', '#f6f0e0'];
const chipStyle = (k) => `background:${CHIP_COLORS[k % CHIP_COLORS.length]}`;

function noiseBurst(dur, vol, freq, q = 0.8, type = 'bandpass') {
  if (muted || !audio) return;
  const len = Math.floor(audio.sampleRate * dur);
  const buffer = audio.createBuffer(1, len, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.sin((Math.PI * i) / len);
  const src = audio.createBufferSource();
  src.buffer = buffer;
  const filter = audio.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = freq;
  filter.Q.value = q;
  const gain = audio.createGain();
  gain.gain.value = vol;
  src.connect(filter).connect(gain).connect(audio.destination);
  src.start();
}

function applause() {
  // a crowd is many quick claps at random times
  if (muted || !audio) return;
  for (let k = 0; k < 70; k++) setTimeout(() => noiseBurst(0.03, rand(0.05, 0.18), rand(1200, 3000), 1.2), rand(0, 1300) * (k / 70 + 0.3));
}

function pokeProp(el, fx) {
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const anim = { chips: 'p-jump', glass: 'p-wobble', beer: 'p-wobble', champagne: 'p-shake', dice: 'p-spin', coin: 'p-flip', money: 'p-jump', neon: 'p-glow', spot: 'p-glow', moon: 'p-glow', lamp: 'p-swing', flame: 'p-glow', smoke: 'p-wobble', phone: 'p-shake', camera: 'p-glow', mic: 'p-wobble', hat: 'p-spin', gun: 'p-recoil', spurs: 'p-shake', spittoon: 'p-wobble', bell: 'p-shake', wobble: 'p-wobble' }[fx];
  restartClass(el, anim, 900);
  switch (fx) {
    case 'chips':
      particles(x, y, 'chip', 10, { spread: 110, up: 70, style: chipStyle });
      chipClicks(9);
      break;
    case 'glass':
      particles(x, y - 10, 'bubble', 8, { spread: 40, up: 60, dur: 1200 });
      clink();
      break;
    case 'beer':
      particles(x, y - 10, 'foam', 12, { spread: 60, up: 60, dur: 1100 });
      clink(0, 0.1);
      sweep(220, 90, 0.35, 'sine', 0.25, 0.05);
      break;
    case 'champagne':
      setTimeout(() => {
        crack(0.06, 0.6);
        sweep(900, 300, 0.12, 'sine', 0.3);
        hiss(0.9, 0.04);
        particles(x, y - 20, 'fizz', 24, { spread: 120, up: 120, dur: 1300 });
      }, 350);
      break;
    case 'dice':
      for (let k = 0; k < 8; k++) blip(rand(300, 700), 0.025, 'square', k * 0.07, 0.15);
      break;
    case 'coin':
      particles(x, y, 'coin', 5, { spread: 60, up: 80 });
      [0, 0.1, 0.2].forEach((d) => blip(2200, 0.15, 'triangle', d, 0.1));
      break;
    case 'money':
      particles(x, y, 'bill', 10, { spread: 120, up: 90, dur: 1400 });
      noiseBurst(0.25, 0.25, 4000, 0.6);
      break;
    case 'neon':
      sweep(55, 60, 0.4, 'sawtooth', 0.08);
      [523, 784, 1047].forEach((f, k) => blip(f, 0.2, 'square', 0.12 + k * 0.08, 0.05));
      particles(x, y, 'spark', 10, { spread: 70, up: 10 });
      break;
    case 'spot':
      knockSound();
      flashScreen('rgba(200, 230, 255, 0.45)', 400);
      break;
    case 'camera':
      crack(0.03, 0.4);
      blip(3000, 0.05, 'square', 0.05, 0.08);
      flashScreen('#fff', 300);
      break;
    case 'moon':
      [1568, 1976, 2349, 3136].forEach((f, k) => blip(f, 0.5, 'sine', k * 0.08, 0.08));
      particles(x, y, 'spark', 14, { spread: 80, up: 0, dur: 1400 });
      break;
    case 'lamp':
      restartClass(scene.querySelector('.scene-box'), 'lamp-swing', 2600);
      sweep(140, 110, 0.5, 'sawtooth', 0.05);
      sweep(160, 120, 0.4, 'sawtooth', 0.04, 0.9);
      break;
    case 'flame':
      particles(x, y - 8, 'ember', 12, { spread: 40, up: 80, dur: 1100 });
      hiss(0.3, 0.05);
      break;
    case 'smoke':
      particles(x, y, 'smoke', 7, { spread: 50, up: 110, dur: 2000 });
      hiss(0.6, 0.03);
      break;
    case 'phone':
      for (let k = 0; k < 2; k++) for (let j = 0; j < 8; j++) blip(j % 2 ? 1100 : 1400, 0.04, 'square', k * 0.5 + j * 0.045, 0.07);
      break;
    case 'mic':
      sweep(1800, 3400, 0.7, 'sine', 0.06);
      break;
    case 'hat':
      sweep(300, 900, 0.25, 'sine', 0.2);
      sweep(900, 300, 0.3, 'sine', 0.15, 0.3);
      break;
    case 'gun': {
      crack(0.15, 0.9);
      sweep(160, 40, 0.4, 'sine', 0.8);
      sweep(3200, 700, 0.35, 'sine', 0.08, 0.12); // ricochet
      particles(x - r.width * 0.4, y - r.height * 0.1, 'ember', 10, { spread: 40, up: 10, dur: 500 });
      const felt = app.querySelector('.table')?.getBoundingClientRect();
      if (felt) bulletHole(rand(felt.left + 30, felt.right - 30), rand(felt.top + 20, felt.bottom - 20));
      navigator.vibrate?.(60);
      break;
    }
    case 'spurs':
      for (let k = 0; k < 10; k++) blip(rand(3000, 5000), 0.08, 'triangle', k * 0.04, 0.06);
      particles(x, y, 'spark', 6, { spread: 40, up: 20 });
      break;
    case 'spittoon':
      [1480, 2220, 2960].forEach((f) => blip(f, 0.9, 'sine', 0, 0.07));
      break;
    case 'bell':
      [2093, 4186, 6279].forEach((f, k) => blip(f, 1.2, 'sine', 0, 0.12 / (k + 1)));
      ring(x, y, 'gold', 1.4);
      break;
    case 'wobble':
      knockSound();
      particles(x, y + 10, 'puff', 5, { spread: 40, up: 0, dur: 700 });
      break;
  }
  navigator.vibrate?.(15);
}

function bulletHole(x, y) {
  const el = document.createElement('i');
  el.className = 'bullet-hole';
  el.style.cssText = `left:${x}px;top:${y}px;--r:${rand(0, 360)}deg`;
  document.body.append(el);
  particles(x, y, 'puff', 8, { spread: 50, up: 10, dur: 700 });
  setTimeout(() => el.remove(), 5000);
}

function tapTable(kind, x, y) {
  switch (kind) {
    case 'chips':
      particles(x, y, 'chip', 6, { spread: 80, up: 60, style: chipStyle });
      chipClicks(5);
      ring(x, y, 'gold', 0.7);
      break;
    case 'knock':
      knockSound();
      knockSound(0.13);
      ring(x, y, '', 0.6);
      setTimeout(() => ring(x, y, '', 0.8), 130);
      if (document.body.dataset.felt === 'backroom') {
        restartClass(scene.querySelector('.scene-box'), 'lamp-swing', 2600);
        particles(x, y, 'smoke', 3, { spread: 30, up: 60, dur: 1600 });
      } else particles(x, y, 'foam', 5, { spread: 50, up: 40, dur: 900 });
      break;
    case 'applause':
      flashScreen('rgba(255, 255, 255, 0.35)', 250);
      crack(0.03, 0.3);
      applause();
      particles(x, y, 'spark', 14, { spread: 110, up: 40, dur: 1200 });
      break;
    case 'dust':
      knockSound();
      particles(x, y, 'puff', 9, { spread: 70, up: 20, dur: 900 });
      ring(x, y, '', 0.6);
      break;
    case 'splash':
      ring(x, y, 'water', 0.9);
      setTimeout(() => ring(x, y, 'water', 1.4), 160);
      setTimeout(() => ring(x, y, 'water', 1.9), 320);
      sweep(500, 1300, 0.12, 'sine', 0.2);
      particles(x, y, 'drop', 7, { spread: 50, up: 60, dur: 800 });
      break;
  }
  navigator.vibrate?.(10);
}

// ---------- end of round: the Shithead ceremony ----------

// A fart is a train of flaps: the air pushes the cheeks open and they slap shut, unevenly, 60 to
// 130 times a second, lower as it runs out, and sputtering at the end. Each one comes out different.
function fartSound() {
  if (muted || !audio) return;
  const sr = audio.sampleRate;
  const buffer = audio.createBuffer(1, Math.ceil(sr * 1.5), sr);
  const data = buffer.getChannelData(0);
  // a short one, then the long one: start, length, pitch at the start and at the end
  for (const [start, len, f1, f2] of [[0, 0.22, 130, 110], [0.3, 1.1, 115, 60]]) {
    const phase = rand(0, 6);
    let t = start;
    while (t < start + len) {
      const p = (t - start) / len;
      const env = Math.min(1, p * 20) * (p < 0.6 ? 1 : 1 - (p - 0.6) / 0.4);
      const f = (f1 + (f2 - f1) * p) * (1 + 0.12 * Math.sin(phase + p * 17));
      // one flap rings briefly at about twice the flapping rate
      const ring = f * rand(1.8, 2.4);
      const amp = env * rand(0.55, 1);
      const i0 = Math.floor(t * sr);
      for (let i = 0; i < sr * 0.015 && i0 + i < data.length; i++) {
        const x = i / sr;
        data[i0 + i] += amp * Math.exp(-x * 320) * Math.sin(2 * Math.PI * ring * x);
      }
      const sputter = p > 0.7 ? Math.random() * (p - 0.7) * 12 : 0;
      t += (1 + rand(-0.18, 0.18) + sputter) / f;
    }
  }
  // air rattling through each flap, and a soft clip that makes it fat
  let hiss = 0;
  for (let i = 0; i < data.length; i++) {
    hiss += (Math.random() * 2 - 1 - hiss) * 0.08;
    data[i] = Math.tanh((data[i] + hiss * Math.abs(data[i]) * 1.5) * 1.6) * 0.8;
  }
  const src = audio.createBufferSource();
  src.buffer = buffer;
  const filter = audio.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 1100;
  src.connect(filter).connect(audio.destination);
  src.start();
}

function ceremony() {
  const g = state.game;
  const loser = g.players.find((p) => p.id === g.shithead);
  const iLost = g.shithead === state.you;
  const iWon = g.players.find((p) => p.id === state.you)?.place === 1;
  fartSound();
  if (iLost) navigator.vibrate?.([300, 100, 300, 100, 600]);
  const el = document.createElement('div');
  el.className = 'ceremony';
  const rain = Array.from({ length: iLost ? 70 : 40 }, () => {
    const emoji = iWon && Math.random() < 0.5 ? ['🏆', '🎉', '⭐'][Math.floor(Math.random() * 3)] : '💩';
    return `<i style="--x:${Math.random() * 100}vw;--s:${24 + Math.random() * 40}px;--d:${1.6 + Math.random() * 1.6}s;--delay:${Math.random() * 1.8}s;--r:${Math.random() * 1080 - 540}deg">${emoji}</i>`;
  }).join('');
  const stamp = loser ? `<div class="shame-stamp">${iLost ? 'DU BIST DER<br>SHITHEAD' : `${esc(loser.name)}<br>IST DER SHITHEAD`}</div>` : '';
  el.innerHTML = rain + stamp;
  document.body.append(el);
  setTimeout(() => el.remove(), 5200);
}

function blip(freq, dur, type = 'triangle', delay = 0, vol = 0.25) {
  if (muted || !audio) return;
  const t = audio.currentTime + delay;
  const osc = audio.createOscillator();
  osc.type = type;
  osc.frequency.value = freq;
  const gain = audio.createGain();
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + dur);
}

// The machine pays out: coins and bills spray out of it, more for every ace, the table shakes
// and the coins rattle down for a while.
function acePayout(el, aces) {
  const r = el.getBoundingClientRect();
  const x = r.left;
  const y = r.top;
  for (let w = 0; w < aces; w++) {
    setTimeout(() => {
      particles(x, y, 'coin', 14, { spread: 160 + w * 40, up: 140, dur: 1400 });
      particles(x, y, 'bill', 4 + w * 2, { spread: 190, up: 110, dur: 1600 });
      ring(x, y, 'gold', 1.6 + w * 0.5);
    }, w * 260);
  }
  for (let k = 0; k < 10 * aces; k++) blip(1800 + Math.random() * 1400, 0.06, 'triangle', 0.05 + k * 0.045, 0.06);
  sweep(110, 50, 0.5, 'sine', 0.4);
  const game = app.querySelector('.game');
  if (game) {
    game.style.setProperty('--shake', `${4 + aces * 3}px`);
    restartClass(game, 'thump', 400);
  }
  flashScreen('rgba(255, 215, 90, 0.35)', 350);
  navigator.vibrate?.(Array.from({ length: aces * 2 }, () => 60));
}

function slotMachine(slot) {
  const stops = [0.5, 0.75, 1.0]; // seconds until each reel stops
  const names = Object.keys(FELTS);
  const jackpot = new Set(slot.reels).size === 1;
  const aces = slot.aces ?? 1; // several aces at once: a multiplier, a coin shower, the table shakes
  const reels = slot.reels
    .map((final, i) => {
      const strip = Array.from({ length: 8 + i * 3 }, () => FELTS[names[Math.floor(Math.random() * names.length)]][0]);
      strip.push(FELTS[final][0]);
      return `<div class="reel"><div class="strip" style="--n:${strip.length - 1};--t:${stops[i]}s">${strip.map((s) => `<span>${s}</span>`).join('')}</div></div>`;
    })
    .join('');
  const el = document.createElement('div');
  el.className = 'slot-machine';
  placeInGap(el);
  if (aces > 1) el.classList.add('multi');
  el.innerHTML = `<div class="cabinet">
    ${jackpot ? `<div class="slot-mult">JACKPOT${aces > 1 ? ` ×${aces}` : '!'}</div>` : ''}
    <div class="reels">${reels}</div>
    <div class="slot-text">
      <div class="slot-result">${FELTS[slot.felt][0]} Ab ${FELTS[slot.felt][1]}!</div>
      <div class="slot-quip">${FELT_QUIPS[slot.felt][slot.seq % FELT_QUIPS[slot.felt].length]}</div>
    </div>
  </div>`;
  document.body.append(el);
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('spin')));

  for (let t = 0; t < stops[2]; t += 0.08) blip(700, 0.02, 'square', t, 0.04);
  for (const t of stops) blip(180, 0.08, 'square', t, 0.2);
  const ding = jackpot ? [523, 659, 784, 1047, 1319] : [880, 1320];
  ding.forEach((f, i) => blip(f, 0.3, 'triangle', stops[2] + 0.05 + i * 0.11, 0.25));

  setTimeout(() => {
    el.classList.add('landed');
    if (jackpot) el.classList.add('jackpot');
    tableclothTrick(slot.felt);
    setFelt(slot.felt);
    navigator.vibrate?.(jackpot ? [60, 40, 60, 40, 200] : 50);
    if (aces > 1) acePayout(el, aces);
  }, stops[2] * 1000);
  setTimeout(() => el.classList.add('out'), stops[2] * 1000 + 1500);
  setTimeout(() => el.remove(), stops[2] * 1000 + 1900);
}

// A small strip in the free gap between the pile and my cards, so no card is covered.
function placeInGap(el) {
  const pile = document.querySelector('.pile-wrap')?.getBoundingClientRect();
  const below = (document.querySelector('.status') ?? document.querySelector('.mine'))?.getBoundingClientRect();
  if (!pile) return;
  el.style.left = `${innerWidth / 2}px`;
  el.style.top = `${below ? (pile.bottom + below.top) / 2 : pile.bottom + 50}px`;
  el.style.setProperty('--fx', `${pile.left + pile.width / 2}px`);
  el.style.setProperty('--fy', `${pile.top + pile.height / 2}px`);
}

// ---------- Extreme mode: the chaos wheel ----------
// Same order as CHAOS in game.js; the wheel shows every effect, it lands on the one the server chose.
const CHAOS_FX = {
  reverse: ['🔄', 'Richtungswechsel!', 'Die Spielrichtung dreht sich um'],
  handswap: ['🤝', 'Handtausch!', 'Jede Hand wandert zum nächsten Platz'],
  inverted: ['🙃', 'Verkehrte Welt!', 'Eine Runde: gleich oder niedriger'],
  robin: ['🏹', 'Robin Hood!', (c) => `${who(c.from, 'Du')} → ${who(c.to, 'du')}: 2 Handkarten`],
  xray: ['👀', 'Röntgenblick!', 'Eine Runde lang alles offen'],
  secret: ['🎁', 'Geheimkarte!', (c) => `Eine verdeckte mehr für ${who(c.to, 'dich')}`],
  curse: ['☠️', 'Fluch!', (c) => `Der Stapel geht an ${who(c.to, 'dich')}`],
  soulswap: ['🔀', 'Seelentausch!', (c) => `${who(c.a, 'Du')} ⇄ ${who(c.b, 'du')}: alle Karten`],
  tornado: ['🌪️', 'Tornado!', 'Alle Handkarten neu gemischt'],
  skip: ['⛔', 'Aussetzen!', (c) => (c.skipped === state.you ? 'Du musst aussetzen' : `${who(c.skipped)} muss aussetzen`)],
};
const WHEEL_COLORS = ['#ff3c64', '#ffaa00', '#7b2ff7', '#1f9d55', '#1e5eff', '#e83e8c', '#14a3b8', '#fd7e14', '#6f42c1', '#20c997'];
const who = (id, me) => (id === state.you ? me : esc(state.players.find((p) => p.id === id)?.name ?? '?'));

function currentChaos() {
  if (chaosShow && state?.code === chaosShow.code && state.round === chaosShow.round &&
      state.game?.phase === 'play' && state.game.chaos?.seq === chaosShow.chaos.seq) return chaosShow;
}

function chaosBusy() {
  return !!(state?.chaosPause || currentChaos() || heldStates?.at(-1)?.chaosPause);
}

function chaosWheel(show) {
  const { chaos, spin, announce, motion } = show;
  const names = Object.keys(CHAOS_FX);
  const k = names.indexOf(chaos.effect);
  const seg = 360 / names.length;
  document.querySelectorAll('.chaos-wheel').forEach((old) => old.remove());
  clearChaosMarks();
  const el = show.el = document.createElement('div');
  el.className = 'slot-machine chaos-wheel';
  const spinTime = spin - 50; // leave two frames for the cabinet to enter before the transition starts
  el.style.setProperty('--spin', `${spinTime}ms`);
  placeInGap(el);
  const [icon, title, quip] = CHAOS_FX[chaos.effect];
  const sub = typeof quip === 'function' ? quip(chaos) : quip;
  const colors = names.map((n, i) => `${WHEEL_COLORS[i % WHEEL_COLORS.length]} ${i * seg}deg ${(i + 1) * seg}deg`).join(', ');
  el.innerHTML = `<div class="cabinet">
    <div class="wheel-box"><div class="wheel" style="--to:${360 * 4 - (k + 0.5) * seg}deg;background:conic-gradient(${colors})">
      ${names.map((n, i) => `<span style="--a:${(i + 0.5) * seg}deg">${CHAOS_FX[n][0]}</span>`).join('')}
    </div><i class="wheel-pin"></i></div>
    <div class="slot-text">
      <div class="wheel-spinning">🎡 Chaos-Rad</div>
      <div class="slot-result">${icon} ${title}</div>
      <div class="slot-quip">${sub}</div>
    </div>
  </div>`;
  document.body.append(el);
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('spin')));
  // the clicks of the pin slow down with the wheel
  for (let t = 0, step = 0.04; t < spinTime / 1000; t += step, step *= 1.09) blip(1100, 0.02, 'square', t, 0.05);
  setTimeout(() => {
    if (currentChaos() !== show) return;
    el.classList.add('landed');
    [392, 523, 659, 523, 784].forEach((f, i) => blip(f, 0.22, 'sawtooth', i * 0.08, 0.1));
    navigator.vibrate?.([40, 30, 80]);
  }, spin);
  // Keep the result banner up while the table moves, so text and motion stay linked.
  setTimeout(() => {
    if (currentChaos() !== show) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pile = show.before.pile;
    show.result = `${icon} ${title}`;
    show.detail = sub;
    if (chaos.effect === 'curse') lastPlay = null;
    if (reduced) show.before = null;
    else show.sweepingPile = chaos.effect === 'curse';
    el.classList.add('explaining');
    render();
    if (!reduced) {
      markChaosSeats(chaos);
      chaosEffect(chaos, pile);
    }
  }, spin + announce);
  setTimeout(() => {
    if (currentChaos() !== show) return;
    el.classList.add('out');
    setTimeout(() => el.remove(), 450);
    show.before = null;
    show.sweepingPile = false;
    clearChaosMarks();
    render();
  }, spin + announce + motion);
  setTimeout(() => {
    if (currentChaos() !== show) return;
    chaosShow = null;
    render();
  }, spin + announce + motion + show.settle);
}

// Who the effect hits: glow their seat and pin a short name so the motion has a subject.
function chaosTargets(chaos) {
  const alive = () => (state.game?.players ?? []).filter((p) => !p.place && !p.left).map((p) => p.id);
  if (chaos.effect === 'handswap') return chaos.ring ?? [];
  if (chaos.effect === 'robin') return [chaos.from, chaos.to].filter(Boolean);
  if (chaos.effect === 'secret' || chaos.effect === 'curse') return [chaos.to].filter(Boolean);
  if (chaos.effect === 'soulswap') return [chaos.a, chaos.b].filter(Boolean);
  if (chaos.effect === 'skip') return [chaos.skipped].filter(Boolean);
  if (chaos.effect === 'tornado') return alive();
  if (chaos.effect === 'xray') return alive().filter((id) => id !== state.you);
  return [];
}

function markChaosSeats(chaos) {
  clearChaosMarks();
  for (const id of chaosTargets(chaos)) {
    const seat = seatEl(id);
    if (!seat) continue;
    seat.classList.add('chaos-target');
    if (chaos.effect === 'soulswap') seat.classList.add('chaos-soul');
    const tag = document.createElement('div');
    tag.className = 'chaos-tag';
    tag.textContent = id === state.you ? 'Du' : (state.players.find((p) => p.id === id)?.name ?? '?');
    seat.append(tag);
    if (chaos.effect === 'soulswap') {
      const mark = document.createElement('div');
      mark.className = 'chaos-swap-mark';
      mark.textContent = '⇄';
      seat.append(mark);
    }
  }
}

function clearChaosMarks() {
  document.querySelectorAll('.chaos-target').forEach((el) => el.classList.remove('chaos-target', 'chaos-soul'));
  document.querySelectorAll('.chaos-tag, .chaos-swap-mark, .handswap-arrow, .tornado-vortex, .reverse-cue').forEach((el) => el.remove());
}

// What the wheel did, shown on the table: cards fly between seats, the table turns around.
function chaosEffect(chaos, heldPile) {
  const game = app.querySelector('.game');
  if (!game) return;
  const pile = centerOf(app.querySelector('.pile'));
  if (chaos.effect === 'reverse') {
    // The dir-ring is the real signal; the seat flip is only a supporting flourish.
    const ring = app.querySelector('.dir-ring');
    if (ring) restartClass(ring, 'dir-flash', 1200);
    if (pile) {
      const cue = document.createElement('div');
      cue.className = 'reverse-cue';
      cue.textContent = '🔄';
      cue.style.cssText = `left:${pile.x}px;top:${pile.y}px`;
      document.body.append(cue);
      setTimeout(() => cue.remove(), 1200);
    }
    restartClass(game, 'reverse-flip', 900);
    sweep(300, 900, 0.3, 'sawtooth', 0.12);
    sweep(900, 300, 0.3, 'sawtooth', 0.12, 0.3);
  }
  if (chaos.effect === 'inverted') {
    restartClass(game, 'upside-flip', 1000);
    sweep(1200, 120, 0.8, 'triangle', 0.2);
  }
  if (chaos.effect === 'xray') {
    const beam = document.createElement('div');
    beam.className = 'xray-beam';
    document.body.append(beam);
    setTimeout(() => beam.remove(), 1300);
    sweep(200, 2400, 1.1, 'sine', 0.12);
  }
  if (chaos.effect === 'handswap') {
    // Hands walk the circle of play: arrows on the ring, then cards follow that path.
    const ring = chaos.ring ?? [];
    handswapArrows(ring);
    ring.forEach((id, i) => flyCards(ring[(i - 1 + ring.length) % ring.length], id, 3, 180 + i * 100, 'hand-fly'));
    whoosh();
  }
  if (chaos.effect === 'robin') {
    const from = seatOf(chaos.from);
    const to = seatOf(chaos.to);
    if (from && to) {
      const arrow = document.createElement('div');
      arrow.className = 'robin-arrow';
      arrow.textContent = '🏹';
      document.body.append(arrow);
      const angle = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
      arrow.animate(
        [
          { transform: `translate(${from.x}px, ${from.y}px) translate(-50%, -50%) rotate(${angle + 45}deg) scale(0.6)` },
          { transform: `translate(${to.x}px, ${to.y}px) translate(-50%, -50%) rotate(${angle + 45}deg) scale(1.4)` },
        ],
        { duration: 420, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
      );
      blip(110, 0.25, 'sawtooth', 0, 0.2);
      sweep(1800, 300, 0.4, 'sine', 0.15);
      setTimeout(() => {
        arrow.remove();
        crack(0.05, 0.4);
        const seat = seatEl(chaos.from);
        if (seat) restartClass(seat, 'gulp', 500);
        flyCards(chaos.from, chaos.to, 2, 0);
      }, 420);
    }
  }
  if (chaos.effect === 'secret') {
    // from the deck, or back from the burned cards
    const from = centerOf(app.querySelector(chaos.fromDeck ? '.deck' : '.topbar .chip'));
    const to = seatOf(chaos.to);
    if (from && to) flyBetween(from, to, 1, 0);
    setTimeout(() => {
      const seat = seatEl(chaos.to);
      if (seat) restartClass(seat, 'gulp', 500);
      if (to) burst(to.x, to.y, ['🎁', '❓'], 8, 70);
    }, 650);
    [880, 660, 990].forEach((f, i) => blip(f, 0.15, 'triangle', i * 0.1, 0.12));
  }
  if (chaos.effect === 'curse') {
    // the pile that stayed on the table during the spin is sucked into the victim's hand
    animatePickup({ by: chaos.to, count: chaos.count, pile: heldPile });
    const to = seatOf(chaos.to);
    if (to) setTimeout(() => burst(to.x, to.y, ['☠️', '💀'], 10, 90), 500);
    sweep(220, 55, 1.1, 'sawtooth', 0.18);
    if (chaos.to === state.you) navigator.vibrate?.([200, 80, 200]);
  }
  if (chaos.effect === 'soulswap') {
    // Two seats only, purple trails + ⇄ marks: not a full-table reshuffle.
    flyCards(chaos.a, chaos.b, 4, 0, 'soul-fly');
    flyCards(chaos.b, chaos.a, 4, 0, 'soul-fly');
    for (const id of [chaos.a, chaos.b]) {
      const seat = seatEl(id);
      if (seat) restartClass(seat, 'soul-spin', 900);
    }
    sweep(400, 1600, 0.4, 'sine', 0.15);
    sweep(1600, 400, 0.4, 'sine', 0.15, 0.4);
  }
  if (chaos.effect === 'tornado' && pile) {
    // Whirl sits on the pile; hands get sucked in and spat out again — not a whole-table spin.
    const vortex = document.createElement('div');
    vortex.className = 'tornado-vortex';
    vortex.innerHTML = '<span>🌪️</span>';
    vortex.style.cssText = `left:${pile.x}px;top:${pile.y}px`;
    document.body.append(vortex);
    setTimeout(() => vortex.remove(), 2000);
    const hands = state.game.players.filter((p) => !p.place && !p.left && (p.id === state.you ? state.game.me?.hand.length : p.handCount));
    for (const p of hands) {
      const at = seatOf(p.id);
      if (!at) continue;
      flyBetween(at, pile, 3, 0, 'tornado-fly');
      flyBetween(pile, at, 3, 750, 'tornado-fly');
      setTimeout(() => {
        const seat = seatEl(p.id);
        if (seat) restartClass(seat, 'gulp', 500);
      }, 1500);
    }
    const pileEl = app.querySelector('.pile');
    if (pileEl) restartClass(pileEl, 'tornado-pile', 1400);
    noiseBurst(1.4, 0.12, 500, 0.5);
    whoosh();
  }
  if (chaos.effect === 'skip') {
    const at = seatOf(chaos.skipped);
    const seat = seatEl(chaos.skipped);
    if (at) {
      const stamp = document.createElement('div');
      stamp.className = 'skip-stamp';
      stamp.textContent = '⛔';
      stamp.style.cssText = `left:${at.x}px;top:${at.y}px`;
      document.body.append(stamp);
      setTimeout(() => stamp.remove(), 1500);
    }
    if (seat) setTimeout(() => restartClass(seat, 'shamed', 1800), 250);
    blip(110, 0.45, 'square', 0.2, 0.18);
    if (chaos.skipped === state.you) navigator.vibrate?.([120, 60, 120]);
  }
  if (pile) burst(pile.x, pile.y, [CHAOS_FX[chaos.effect][0]], 8, 110);
}

// Arrows between seats so Handtausch reads as "everyone passes around", not a random reshuffle.
function handswapArrows(ring) {
  for (let i = 0; i < ring.length; i++) {
    const from = seatOf(ring[i]);
    const to = seatOf(ring[(i + 1) % ring.length]);
    if (!from || !to) continue;
    const tip = document.createElement('div');
    tip.className = 'handswap-arrow';
    tip.textContent = '➜';
    const angle = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
    tip.style.cssText = `left:${(from.x + to.x) / 2}px;top:${(from.y + to.y) / 2}px;--a:${angle}deg;--i:${i}`;
    document.body.append(tip);
    setTimeout(() => tip.remove(), 1800);
  }
}

// A few card backs fly from one seat to another, and the receiver swallows them.
function flyCards(fromId, toId, n, delay, cls = '') {
  const from = seatOf(fromId);
  const to = seatOf(toId);
  if (!from || !to) return;
  flyBetween(from, to, n, delay, cls);
  setTimeout(() => {
    const seat = seatEl(toId);
    if (seat) restartClass(seat, 'gulp', 500);
  }, delay + 650 + (n - 1) * 70);
}

function flyBetween(from, to, n, delay, cls = '') {
  // Opposite flights bend to opposite sides, so a swap reads as two transfers.
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  // Handtausch keeps a wide ring path; soul/tornado stay tighter on their story.
  const bendScale = cls === 'hand-fly' ? 110 : cls === 'tornado-fly' ? 40 : 65;
  const bend = bendScale / Math.max(bendScale, Math.hypot(dx, dy));
  const midX = (from.x + to.x) / 2 - dy * bend;
  const midY = (from.y + to.y) / 2 + dx * bend;
  for (let k = 0; k < n; k++) {
    const card = document.createElement('div');
    card.className = `fly-card${cls ? ` ${cls}` : ''}`;
    card.innerHTML = cardHTML(null);
    document.body.append(card);
    const spin = cls === 'tornado-fly' ? rand(-520, 520) : rand(-260, 260);
    const anim = card.animate(
      [
        { transform: `translate(${from.x}px, ${from.y}px) translate(-50%, -50%) scale(0.5)`, opacity: 0 },
        { opacity: 1, offset: 0.15 },
        { transform: `translate(${midX}px, ${midY}px) translate(-50%, -50%) rotate(${spin / 2}deg) scale(0.8)` },
        { transform: `translate(${to.x + rand(-10, 10)}px, ${to.y}px) translate(-50%, -50%) rotate(${spin}deg) scale(0.45)`, opacity: 0.9 },
      ],
      { duration: cls === 'tornado-fly' ? 700 : 650, delay: delay + k * 70, easing: 'cubic-bezier(0.3, 0, 0.3, 1)', fill: 'both' },
    );
    anim.onfinish = () => card.remove();
  }
}

function restartClass(el, cls, ms) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), ms);
}

function dexCatch(key) {
  const rank = Number(key.slice(0, -1));
  const suit = key.at(-1);
  const target = app.querySelector('[data-act="menu"]');
  const t = target?.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'dex-catch';
  el.style.cssText = `--tx:${t ? t.left + t.width / 2 - innerWidth / 2 : 0}px;--ty:${t ? t.top + t.height / 2 - innerHeight / 2 : -innerHeight / 2}px`;
  el.innerHTML = `<div class="dex-rays"></div><div class="dex-flyer">${cardHTML({ rank, suit, shiny: true })}<span class="dex-new">NEU</span></div>`;
  document.body.append(el);
  [1568, 2093, 2637, 3136, 4186].forEach((f, i) => blip(f, 0.4, 'sine', 0.15 + i * 0.08, 0.13));
  setTimeout(() => burst(innerWidth / 2, innerHeight / 2, ['✨', '⭐', '💫'], 16, 170), 450);
  setTimeout(() => {
    blip(2637, 0.25, 'sine', 0, 0.15);
    if (target?.isConnected) restartClass(target, 'dex-bump', 700);
  }, 2150);
  setTimeout(() => el.remove(), 2400);
}

function burst(x, y, emojis, n = 10, spread = 90) {
  for (let k = 0; k < n; k++) {
    const p = document.createElement('i');
    p.className = 'particle';
    p.textContent = emojis[k % emojis.length];
    const angle = Math.random() * Math.PI * 2;
    const dist = spread * (0.4 + Math.random() * 0.8);
    p.style.cssText = `left:${x}px;top:${y}px;--dx:${Math.cos(angle) * dist}px;--dy:${Math.sin(angle) * dist - 30}px;--r:${rand(-360, 360)}deg;font-size:${rand(14, 26)}px`;
    document.body.append(p);
    setTimeout(() => p.remove(), 1000);
  }
}

function sweep(f1, f2, dur, type = 'sine', vol = 0.25, delay = 0) {
  if (muted || !audio) return;
  const t = audio.currentTime + delay;
  const osc = audio.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(f1, t);
  osc.frequency.exponentialRampToValueAtTime(f2, t + dur);
  const gain = audio.createGain();
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + dur);
}

function crack(dur = 0.08, vol = 0.5) {
  if (muted || !audio) return;
  const len = Math.floor(audio.sampleRate * dur);
  const buffer = audio.createBuffer(1, len, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
  const src = audio.createBufferSource();
  src.buffer = buffer;
  const gain = audio.createGain();
  gain.gain.value = vol;
  src.connect(gain).connect(audio.destination);
  src.start();
}

// ---------- moves: cards fly onto the pile and back into someone's hand ----------
// Nothing is explained in text: every play flies from the player onto the pile and lands with
// a thud, a 9 is slammed down on the next player, and a pickup sucks the pile into a hand.

function centerOf(el) {
  const r = el?.getBoundingClientRect();
  return r && r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width } : null;
}

// Where a player's cards live on my screen: their panel, or my hand.
function seatOf(id) {
  if (id === state.you) return centerOf(app.querySelector('#hand .card') ? app.querySelector('#hand') : app.querySelector('.mine'));
  return centerOf(app.querySelector(`.opp[data-pid="${id}"]`));
}

function seatEl(id) {
  return id === state.you ? app.querySelector('.mine') : app.querySelector(`.opp[data-pid="${id}"]`);
}

function animateMove(m) {
  if (m.kind === 'play') return animatePlay(m);
  if (m.kind === 'pickup') return animatePickup(m);
  if (m.kind === 'finish') {
    const at = seatOf(m.by);
    if (at) setTimeout(() => burst(at.x, at.y, ['✨', '⭐', '🏆'], 14, 90), 600);
    [784, 988, 1175, 1568].forEach((f, i) => blip(f, 0.25, 'triangle', 0.6 + i * 0.09, 0.15));
  }
}

// How good a card is. Better cards, more cards at once and a harder flick land harder.
const QUALITY = { 2: 0.8, 7: 0.6, 10: 1, 11: 0.4, 12: 0.55, 13: 0.75, 14: 1 };

function animatePlay(m) {
  const pile = centerOf(app.querySelector('.pile'));
  const mine = m.by === state.you;
  // my card leaves my fingers at its own size, others' start small; a blind card leaves where it was revealed
  const thrown = takeReveal(m) || (mine && launch);
  const from = thrown || seatOf(m.by);
  launch?.ghost?.remove();
  if (mine) launch = null;
  const rank = m.cards[0].rank;
  lastPlay = { by: m.by, rank };
  if (!pile || !from) return;
  const nine = rank === 9;
  const ghost = rank === 7;
  const shiny = m.cards.some((c) => c.shiny);
  const quality = QUALITY[rank] ?? (rank - 3) / 16;
  let power = 0.8 + quality * 0.9 + (m.cards.length - 1) * 0.55 + Math.min(0.8, (m.speed ?? 0) / 3) + (shiny ? 0.4 : 0);
  if (ghost) power *= 0.6; // a ghost lands softly
  power = m.lastHand ? 4 : Math.min(3.2, nine ? Math.max(power, 1.6) : power);
  // the last card from the hand hangs in the air first and comes down like a hammer; a 9 is pressed down
  const slam = m.lastHand;
  const press = nine && !slam;
  const dur = slam ? 1150 : press ? 820 : Math.round(440 + power * 50);
  const impactAt = slam ? 0.74 : press ? 0.72 : 0.78;
  const ids = new Set(m.cards.map((c) => c.id));
  const els = [...app.querySelectorAll('.pile > .card[data-cid]')].filter((el) => ids.has(Number(el.dataset.cid)));
  els.forEach((el, i) => {
    el.classList.remove('enter');
    el.classList.add('fly');
    if (slam) el.classList.add('slam');
    if (press) el.classList.add('press');
    if (ghost && !slam) el.classList.add('ghost-fly');
    if (shiny) el.classList.add('shiny-fly');
    el.style.setProperty('--fx', `${from.x - pile.x}px`);
    el.style.setProperty('--fy', `${from.y - pile.y}px`);
    el.style.setProperty('--fr', `${from.angle ?? rand(-50, 50)}deg`);
    el.style.setProperty('--fs', String(thrown ? Math.min(1, from.w / pile.w) : 0.3));
    el.style.setProperty('--fd', `${dur}ms`);
    el.style.setProperty('--fdl', `${i * 90}ms`);
    el.style.setProperty('--peak', String(1.2 + power * 0.22));
    setTimeout(() => el.classList.remove('fly', 'slam', 'press', 'ghost-fly', 'shiny-fly'), dur + i * 90 + 50);
  });
  const land = dur * impactAt + Math.max(0, els.length - 1) * 90;
  for (let i = 0; i < els.length - 1; i++) setTimeout(() => thud(0.5), dur * impactAt + i * 90);
  if (slam) sweep(300, 1400, dur * 0.0006, 'sine', 0.12, 0.1); // the wind-up
  if (press) sweep(400, 900, 0.4, 'sine', 0.07, 0.05);
  if (shiny) {
    // a rainbow trail behind the card, a glassy chime on the way
    const t0 = performance.now();
    const trail = setInterval(() => {
      const c = centerOf(els.at(-1));
      if (c) particles(c.x, c.y, 'rainbow', 3, { spread: 30, up: -10, dur: 700, style: rainbowStyle });
      if (performance.now() - t0 > land) clearInterval(trail);
    }, 35);
    [1568, 1976, 2349, 3136].forEach((f, i) => blip(f, 0.3, 'sine', i * 0.06, 0.08));
  }
  setTimeout(() => {
    impact(pile, power);
    if (rank === 2) rewind(pile, els.at(-1));
    if (ghost) {
      particles(pile.x, pile.y, 'wisp', 7, { spread: pile.w * 0.9, up: 90, dur: 1600 });
      ghostShow(pile, !m.burned && m.next, m.cards.length);
    }
    if (shiny) shinyBurst(pile);
    if (m.lastHand) meteor(pile, mine);
  }, land);
  if (nine && !m.burned && m.next) setTimeout(() => hammer(m.next), land);
}

// A 2 rewinds the pile like an old video tape: the table runs back with ◄◄ and tracking
// stripes, the cards under the 2 jitter backwards and fade to grey (they no longer count),
// the 2 itself spins like a coin, and a swirl winds once around the pile.
function rewind(at, card) {
  const vhs = document.createElement('div');
  vhs.className = 'vhs';
  vhs.innerHTML = '<i class="vhs-osd">◄◄</i><i class="vhs-bar"></i><i class="vhs-bar b2"></i>';
  document.body.append(vhs);
  setTimeout(() => vhs.remove(), 1100);
  const game = app.querySelector('.game');
  if (game) restartClass(game, 'rewinding', 700);
  const two = card ? Number(card.dataset.cid) : null;
  for (const el of app.querySelectorAll('.pile > .card[data-cid]')) {
    if (Number(el.dataset.cid) !== two) restartClass(el, 'rewound', 1800);
  }
  if (card) setTimeout(() => restartClass(card, 'coin-spin', 800), 150);
  const swirl = document.createElement('i');
  swirl.className = 'reset-swirl';
  swirl.style.cssText = `left:${at.x}px;top:${at.y}px;--s:${at.w * 2.6}px`;
  document.body.append(swirl);
  setTimeout(() => swirl.remove(), 1000);
  ring(at.x, at.y, 'reset', 1.3);
  setTimeout(() => ring(at.x, at.y, 'reset', 2.2), 180);
  particles(at.x, at.y, 'mint', 16, { spread: at.w * 1.6, up: 20, dur: 900 });
  // tape squealing backwards, then a clean ding: fresh start
  for (let k = 0; k < 6; k++) sweep(1800 - k * 120, 500 - k * 40, 0.1, 'sawtooth', 0.035, k * 0.09);
  sweep(140, 90, 0.6, 'square', 0.03);
  [1568, 2093].forEach((f, i) => blip(f, 0.5, 'sine', 0.62 + i * 0.09, 0.1));
  navigator.vibrate?.([15, 30, 15, 30, 15]);
}

// A 7 lets a ghost out: the lights flicker cold, it loops around the pile while the card
// under the 7 lights up (that is what counts now), then it slips into whoever is next.
// Several 7s at once let out one ghost each, spread evenly around the loop.
function ghostShow(pile, next, count = 1) {
  const dim = document.createElement('div');
  dim.className = 'ghost-dim';
  document.body.append(dim);
  setTimeout(() => dim.remove(), 1500);
  const under = state.game?.pile.findLast((c) => c.rank !== 7);
  const seen = under && app.querySelector(`.pile > .card[data-cid="${under.id}"]`);
  if (seen) setTimeout(() => restartClass(seen, 'seen-through', 1500), 450);
  const r = pile.w * 1.1;
  const to = (next && seatOf(next)) || { x: pile.x, y: pile.y - innerHeight * 0.6 };
  for (let j = 0; j < count; j++) {
    setTimeout(theremin, j * 220); // a choir of them
    const el = document.createElement('div');
    el.className = 'spook';
    el.style.cssText = `left:${pile.x}px;top:${pile.y}px`;
    el.innerHTML = '<div class="spook-body"><i class="eye"></i><i class="eye r"></i><i class="mouth"></i></div>';
    document.body.append(el);
    // out of the pile, one loop around it, then off to the next player (or up and away)
    const frames = [{ offset: 0, transform: 'translate(0, 0) scale(0.2)', opacity: 0 }];
    for (let k = 0; k <= 12; k++) {
      const a = -Math.PI / 2 - (k / 12 + j / count) * Math.PI * 2;
      const x = Math.cos(a) * r;
      frames.push({ offset: 0.15 + (k / 12) * 0.55, transform: `translate(${x}px, ${Math.sin(a) * r * 0.8}px) scale(1) rotate(${-x / 6}deg)`, opacity: 1 });
    }
    frames.push({ offset: 0.92, transform: `translate(${to.x - pile.x}px, ${to.y - pile.y}px) scale(0.8)`, opacity: 1 });
    frames.push({ offset: 1, transform: `translate(${to.x - pile.x}px, ${to.y - pile.y}px) scale(0.1)`, opacity: 0 });
    el.animate(frames, { duration: 2200, easing: 'ease-in-out', fill: 'forwards' });
    setTimeout(() => el.remove(), 2250);
  }
  if (!next) return;
  setTimeout(() => {
    const seat = seatEl(next);
    if (seat) restartClass(seat, 'chilled', 1200);
    if (next !== state.you) return;
    const frost = document.createElement('div');
    frost.className = 'frost';
    document.body.append(frost);
    setTimeout(() => frost.remove(), 1600);
    navigator.vibrate?.([30, 30, 30, 30, 30]);
  }, 2000);
}

// wooo: a theremin with real vibrato
function theremin() {
  if (muted || !audio) return;
  const t = audio.currentTime;
  const osc = audio.createOscillator();
  osc.frequency.setValueAtTime(380, t);
  osc.frequency.exponentialRampToValueAtTime(760, t + 0.5);
  osc.frequency.exponentialRampToValueAtTime(540, t + 1.1);
  osc.frequency.exponentialRampToValueAtTime(240, t + 2.1);
  const lfo = audio.createOscillator();
  lfo.frequency.value = 6.5;
  const depth = audio.createGain();
  depth.gain.value = 16;
  lfo.connect(depth).connect(osc.frequency);
  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.1, t + 0.25);
  gain.gain.setValueAtTime(0.1, t + 1.5);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 2.2);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  lfo.start(t);
  osc.stop(t + 2.2);
  lfo.stop(t + 2.2);
}

function thud(power) {
  sweep(170, 40, 0.22 + power * 0.08, 'sine', Math.min(0.9, 0.35 * power));
  crack(0.04 + power * 0.02, Math.min(0.7, 0.18 * power));
}

// The landing: the pile jolts, shockwaves and dust run over the table, the screen shakes.
// The harder the move, the more rings, sparks and a flash.
function impact(at, power) {
  thud(power);
  if (power > 2.2) sweep(95, 28, 0.5 + power * 0.1, 'sine', 0.5); // the table itself booms
  const rings = power >= 3 ? 3 : power > 2 ? 2 : 1;
  for (let k = 0; k < rings; k++) {
    setTimeout(() => {
      const ring = document.createElement('div');
      ring.className = 'shockwave';
      ring.style.cssText = `left:${at.x}px;top:${at.y}px;--p:${power * (1 + k * 0.25)}`;
      document.body.append(ring);
      setTimeout(() => ring.remove(), 700);
    }, k * 110);
  }
  for (let k = 0; k < 8 + power * 6; k++) {
    const d = document.createElement('i');
    d.className = 'dust';
    const a = Math.random() * Math.PI * 2;
    const dist = at.w * (0.7 + Math.random() * 0.6) * power;
    d.style.cssText = `left:${at.x + Math.cos(a) * at.w * 0.4}px;top:${at.y + Math.sin(a) * at.w * 0.5}px;--dx:${Math.cos(a) * dist}px;--dy:${Math.sin(a) * dist * 0.6}px;--r:0deg;--s:${rand(6, 14)}px`;
    document.body.append(d);
    setTimeout(() => d.remove(), 900);
  }
  if (power >= 2.2) particles(at.x, at.y, 'spark', Math.round(power * 6), { spread: at.w * power * 0.8, up: 30, dur: 900 });
  if (power >= 2.6) flashScreen('rgba(255, 245, 220, 0.3)', 300);
  const pileWrap = app.querySelector('.pile-wrap');
  if (pileWrap) restartClass(pileWrap, 'jolt', 350);
  const game = app.querySelector('.game');
  if (game) {
    game.style.setProperty('--shake', `${Math.round(2 + power * 3)}px`);
    restartClass(game, 'thump', 400);
  }
  navigator.vibrate?.(Math.round(15 + power * 20));
}

const rainbowStyle = (k) => `background:hsl(${(k * 47 + Date.now() / 3) % 360},100%,65%);box-shadow:0 0 8px hsl(${(k * 47) % 360},100%,60%)`;

// A shiny card lands in a burst of rainbow glitter.
function shinyBurst(at) {
  particles(at.x, at.y, 'rainbow', 30, { spread: 150, up: 30, dur: 1300, style: rainbowStyle });
  ring(at.x, at.y, 'rainbow', 1.6);
  setTimeout(() => ring(at.x, at.y, 'rainbow', 2.4), 150);
  [2093, 2637, 3136, 3951, 4699].forEach((f, i) => blip(f, 0.4, 'sine', i * 0.05, 0.07));
}

// The last card from the hand hits like a meteor: the whole table, the room around it and
// everyone's cards jump, a scorch mark stays on the felt for a moment.
function meteor(at, mine) {
  flashScreen('rgba(255, 250, 235, 0.85)', 260);
  sweep(120, 22, 1.2, 'sine', 1);
  sweep(60, 20, 1.4, 'triangle', 0.6, 0.05);
  crack(0.35, 0.8);
  noiseBurst(0.9, 0.7, 220, 0.4, 'lowpass');
  for (const el of [app.querySelector('.game'), scene]) if (el) restartClass(el, 'slam-shake', 1000);
  [...app.querySelectorAll('.opp, .tablecards, .hand, .deck-wrap')].forEach((el, i) => {
    el.style.setProperty('--jd', `${40 + (i % 4) * 35}ms`);
    restartClass(el, 'slam-jump', 900);
  });
  const mark = document.createElement('i');
  mark.className = 'scorch-mark';
  mark.style.cssText = `left:${at.x}px;top:${at.y}px;--s:${at.w * 3.2}px`;
  document.body.append(mark);
  setTimeout(() => mark.remove(), 3200);
  particles(at.x, at.y, 'puff', 26, { spread: at.w * 2.4, up: 10, dur: 1400 });
  navigator.vibrate?.(mine ? [220, 60, 120, 40, 60] : 120);
}

// A 9 is slammed down on the next player: their seat gets squashed flat.
function hammer(victim) {
  const el = seatEl(victim);
  sweep(90, 40, 0.4, 'sine', 0.45);
  crack(0.08, 0.3);
  if (!el) return;
  restartClass(el, 'squashed', 900);
  if (victim === state.you) {
    const flash = document.createElement('div');
    flash.className = 'hurt';
    document.body.append(flash);
    setTimeout(() => flash.remove(), 700);
    navigator.vibrate?.(70);
  }
}

// ---------- a blind card: held up, the table holds its breath, then it flips ----------
// How long the drumroll runs before the flip; server.js waits for the whole show (BLIND_REVEAL).
const DRUMROLL = { card: 1300, last: 2000 };

function blindReveal(m, done) {
  const pile = centerOf(app.querySelector('.pile'));
  const mine = m.by === state.you;
  const card = m.cards[0];
  const fits = m.kind === 'play';
  const slot = mine ? app.querySelector(`[data-act="card"][data-zone="down"][data-id="${card.id}"]`) : null;
  const start = (mine && launch) || centerOf(slot) || seatOf(m.by);
  if (!pile || !start) return done();
  launch?.ghost?.remove();
  if (mine) launch = null;
  slot?.classList.add('dragging');
  const who = state.game?.players.find((p) => p.id === m.by);
  const at = { x: pile.x, y: pile.y - pile.w * 0.2, w: pile.w * 1.35, angle: 0 };
  const dim = document.createElement('div');
  dim.className = 'br-dim';
  dim.style.cssText = `--x:${at.x}px;--y:${at.y}px`;
  const el = document.createElement('div');
  el.className = 'blind-reveal tremble';
  el.style.cssText = `left:${at.x}px;top:${at.y}px;--cw:${at.w}px`;
  el.innerHTML = `<div class="br-card"><div class="br-flip">${cardHTML(null, 'br-back')}${cardHTML(card, 'br-face')}</div></div>
    <div class="br-label">${mine ? '' : `${esc(who?.name ?? '')}: `}Chance <b>${Math.round(m.odds * 100)} %</b></div>`;
  document.body.append(dim, el);
  // what is left of an explosion makes room
  for (const old of document.querySelectorAll('.boom, .boom-quip')) old.classList.add('make-room');
  el.animate([{ transform: `translate(${start.x - at.x}px, ${start.y - at.y}px) scale(0.35)` }, { transform: 'none' }], { duration: 450, easing: 'cubic-bezier(0.2, 1.3, 0.4, 1)' });
  // a heartbeat that speeds up under a snare roll that swells
  const roll = DRUMROLL[m.last ? 'last' : 'card'];
  const t0 = performance.now();
  let beat = 0;
  const heart = () => {
    if (performance.now() - t0 > roll) return;
    sweep(75, 40, 0.13, 'sine', 0.5);
    sweep(65, 35, 0.13, 'sine', 0.35, 0.17);
    if (mine) navigator.vibrate?.([30, 120, 25]);
    setTimeout(heart, Math.max(380, 700 - beat++ * 90));
  };
  heart();
  const snare = setInterval(() => {
    const p = (performance.now() - t0) / roll;
    if (p > 0.35) noiseBurst(0.04, 0.03 + p * 0.1, 1900, 0.6);
  }, 45);
  setTimeout(() => el.classList.add('hard'), roll * 0.6);
  setTimeout(() => {
    clearInterval(snare);
    el.classList.remove('tremble', 'hard');
    el.classList.add('flipped');
    crack(0.03, 0.35);
    swish(1);
  }, roll);
  setTimeout(() => {
    el.classList.add(fits ? 'win' : 'lose');
    const label = el.querySelector('.br-label');
    label.textContent = fits
      ? m.last ? '🍀 GLÜCKSPILZ!' : m.odds < 0.5 ? '🍀 Glück gehabt!' : '✓ Passt!'
      : m.last ? '😭 SO NAH DRAN!' : '💀 Daneben!';
    restartClass(label, 'pop', 400);
    if (fits) {
      [784, 988, 1175, 1568].forEach((f, i) => blip(f, 0.22, 'triangle', i * 0.06, 0.14));
      if (m.last || m.odds < 0.5) burst(at.x, at.y, ['🍀', '✨', '⭐'], m.last ? 16 : 8, 110);
    } else {
      [392, 370, 349].forEach((f, i) => blip(f, 0.22, 'sawtooth', i * 0.2, 0.08));
      if (m.last) sweep(330, 290, 0.9, 'sawtooth', 0.08, 0.6);
      if (mine) navigator.vibrate?.([200, 80, 300]);
    }
  }, roll + 380);
  setTimeout(() => {
    dim.remove();
    // the card flies on from here when its move animates (takeReveal), or just goes
    revealed = { seq: m.seq, el, ...at };
    setTimeout(() => {
      if (revealed?.el !== el) return;
      revealed = null;
      el.remove();
    }, 1500);
    done();
  }, roll + 380 + (m.last ? 900 : 600));
}

// Where the move with this log entry starts, if its card was just revealed blind.
function takeReveal(m) {
  if (revealed?.seq !== m.seq) return null;
  const r = revealed;
  revealed = null;
  r.el.remove();
  return r;
}

function animatePickup(m) {
  const pileEl = app.querySelector('.pile');
  const pile = centerOf(pileEl);
  const to = seatOf(m.by);
  const victimOfNine = lastPlay?.rank === 9 && lastPlay.by !== m.by ? lastPlay.by : null;
  lastPlay = null;
  if (!pile || !to) return;
  // the pile as it was, plus whatever was thrown on it in vain
  const thrown = m.cards ?? [];
  const known = [...m.pile, ...thrown];
  const n = Math.min(Math.max(m.count, 1), 18);
  const cards = Array.from({ length: n }, (_, i) => known[known.length - n + i] ?? null);
  const stream = document.createElement('div');
  stream.className = 'pickup-stream';
  stream.style.cssText = `left:${pile.x}px;top:${pile.y}px;--cw:${pile.w}px`;
  const from = thrown.length ? takeReveal(m) || (m.by === state.you && launch) || seatOf(m.by) : null;
  const wait = thrown.length ? 950 : 150; // a card thrown in vain first lands, is rejected, then everything goes
  stream.innerHTML = cards
    .map((c, i) => {
      const isThrown = c && thrown.some((t) => t.id === c.id);
      const order = n - 1 - i; // the top card leaves first
      const vars = [
        `--rot:${(((c?.id ?? i) * 37) % 25) - 12}deg`,
        `--tx:${to.x - pile.x + rand(-12, 12)}px`,
        `--ty:${to.y - pile.y + rand(-6, 6)}px`,
        `--tr:${rand(-200, 200)}deg`,
        `--d:${wait + order * 45}ms`,
        isThrown && from ? `--fx:${from.x - pile.x}px;--fy:${from.y - pile.y}px` : '',
        `z-index:${i + 1}`,
      ].join(';');
      return cardHTML(c, isThrown && from ? 'thrown' : '', `style="${vars}"`);
    })
    .join('');
  document.body.append(stream);
  if (m.by === state.you) {
    launch?.ghost?.remove();
    launch = null;
  }
  if (thrown.length) {
    setTimeout(() => thud(1), 420);
    setTimeout(() => {
      restartClass(stream, 'reject', 400);
      blip(180, 0.18, 'square', 0, 0.12);
      blip(140, 0.3, 'square', 0.12, 0.12);
    }, 520);
  }
  // the cards being sucked up: a quick run of flicks, then the hand swallows them
  for (let k = 0; k < Math.min(n, 12); k++) setTimeout(() => crack(0.018, 0.14), wait + k * 45);
  const total = wait + (n - 1) * 45 + 450;
  setTimeout(() => {
    const seat = seatEl(m.by);
    if (seat) restartClass(seat, 'gulp', 500);
    sweep(500, 140, 0.2, 'triangle', 0.18);
  }, wait + 400);
  setTimeout(() => stream.remove(), total + 100);
  if (victimOfNine) setTimeout(() => nineVictory(victimOfNine, m.by), wait + 300);
}

// Someone tapped someone else's seat: a finger flies from the poker to the poked and jabs.
// The poked one gets it big: their side bounces, the screen wobbles, the phone buzzes.
// Poking the same one again and again: every poke of a streak still comes from the poker's seat,
// but leaves it and hits the target at other spots (in half sizes of the seats), so no two fly the same line.
const POKE_SPOTS = [[0, 0], [-0.6, -0.3], [0.6, 0.3], [-0.3, 0.6], [0.4, -0.6], [-0.7, 0.1], [0.7, -0.1], [0.1, 0.7]];
let pokeStreak = { to: null, at: 0, n: 0 };

function poke(to, from) {
  const target = seatOf(to);
  const seatOrigin = seatOf(from) ?? { x: innerWidth / 2, y: -40 };
  const me = to === state.you;
  if (!target) return;
  // on my own screen the finger aims at the middle of my cards
  const at = me ? { x: innerWidth / 2, y: (centerOf(app.querySelector('.mine')) ?? target).y - 30 } : { ...target };
  const now = Date.now();
  pokeStreak = { to, at: now, n: pokeStreak.to === to && now - pokeStreak.at < 2500 ? pokeStreak.n + 1 : 0 };
  const [sx, sy] = POKE_SPOTS[pokeStreak.n % POKE_SPOTS.length];
  const hit = seatEl(to)?.getBoundingClientRect();
  if (hit) {
    at.x += (sx * hit.width) / 2;
    at.y += (sy * Math.min(hit.height, 200)) / 2;
  }
  const from0 = seatEl(from)?.getBoundingClientRect();
  const origin = {
    x: seatOrigin.x - (from0 ? (sx * from0.width) / 2 : 0),
    y: seatOrigin.y - (from0 ? (sy * Math.min(from0.height, 200)) / 2 : 0),
  };
  const angle = (Math.atan2(at.y - origin.y, at.x - origin.x) * 180) / Math.PI;
  const len = Math.hypot(at.x - origin.x, at.y - origin.y) || 1;
  const finger = document.createElement('div');
  finger.className = `poke-finger ${me ? 'big' : ''}`;
  // stops just short of the target, so the fingertip touches it
  const back = me ? 46 : 26;
  finger.style.cssText = `left:${at.x - ((at.x - origin.x) / len) * back}px;top:${at.y - ((at.y - origin.y) / len) * back}px;--dx:${origin.x - at.x}px;--dy:${origin.y - at.y}px;--a:${angle}deg`;
  finger.innerHTML = '<span>👉</span>';
  document.body.append(finger);
  setTimeout(() => finger.remove(), 1300);
  const seat = seatEl(from);
  if (seat) restartClass(seat, 'poking', 600);
  // two jabs
  [380, 620].forEach((t, i) => {
    setTimeout(() => {
      const el = seatEl(to);
      if (el) restartClass(el, 'poked', 450);
      ring(at.x, at.y, 'gold', me ? 1 : 0.5);
      sweep(160, 620, 0.12, 'sine', me ? 0.35 : 0.15);
      sweep(620, 300, 0.2, 'sine', me ? 0.25 : 0.1, 0.12);
      if (me) {
        navigator.vibrate?.(40);
        const game = app.querySelector('.game');
        if (game && i === 1) {
          game.style.setProperty('--shake', '9px');
          restartClass(game, 'thump', 400);
        }
      }
    }, t);
  });
}

// ---------- throwing things at someone's seat ----------
// A long press on a seat opens a small wheel of things to throw; they fly over on an arc and
// hit on every screen. A card flung into a seat counts too ('card').
// What is picked in the wheel (the finger included) is what a plain tap on a seat does from then on.

const THROWABLES = { tomato: '🍅', egg: '🥚', poop: '💩', rose: '🌹', beer: '🍺', octopus: '🐙' };
const WHEEL = { poke: '👉', ...THROWABLES };
let tapKind = WHEEL[localStorage.getItem('shithead-tap')] ? localStorage.getItem('shithead-tap') : 'poke';

function hitSeatWith(to, kind) {
  if (kind === 'poke') {
    poke(to, state.you);
    return send({ t: 'poke', to });
  }
  throwAt(to, state.you, kind);
  send({ t: 'throw', to, kind });
}

const THROW_HOLD_MS = 420;
let throwWheel = null; // the open wheel: { el, to }
let throwHold = null; // { pointerId, x, y, timer }

document.addEventListener('pointerdown', (e) => {
  if (throwWheel && !e.target.closest('.throw-wheel')) closeThrowWheel();
  const seat = e.target.closest('.opp[data-pid]');
  if (!seat || e.button > 0 || seat.dataset.pid === state?.you) return;
  throwHold = {
    pointerId: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    timer: setTimeout(() => {
      throwHold = null;
      suppressClick = true; // the click that ends the press is not a poke
      openThrowWheel(seat);
    }, THROW_HOLD_MS),
  };
});

window.addEventListener('pointermove', (e) => {
  if (throwHold?.pointerId === e.pointerId && Math.hypot(e.clientX - throwHold.x, e.clientY - throwHold.y) > 10) {
    clearTimeout(throwHold.timer);
    throwHold = null;
  }
});

for (const type of ['pointerup', 'pointercancel']) {
  window.addEventListener(type, (e) => {
    if (throwHold?.pointerId === e.pointerId) {
      clearTimeout(throwHold.timer);
      throwHold = null;
    }
    if (throwWheel && suppressClick) setTimeout(() => (suppressClick = false));
  });
}

function openThrowWheel(seat) {
  closeThrowWheel();
  const r = seat.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'throw-wheel';
  // below the seat, kept on screen
  const x = Math.min(Math.max(r.left + r.width / 2, 160), innerWidth - 160);
  el.style.cssText = `left:${x}px;top:${r.bottom + 8}px`;
  el.innerHTML = Object.entries(WHEEL)
    .map(([kind, emoji], i) => `<button data-kind="${kind}" class="${kind === tapKind ? 'on' : ''}" style="--i:${i}" aria-label="${kind}">${emoji}</button>`)
    .join('');
  el.addEventListener('click', (e) => {
    const kind = e.target.closest('button')?.dataset.kind;
    if (!kind) return;
    const to = throwWheel.to;
    closeThrowWheel();
    tapKind = kind;
    localStorage.setItem('shithead-tap', kind);
    hitSeatWith(to, kind);
  });
  document.body.append(el);
  throwWheel = { el, to: seat.dataset.pid };
  navigator.vibrate?.(20);
  blip(880, 0.06, 'triangle', 0, 0.08);
}

function closeThrowWheel() {
  throwWheel?.el.remove();
  throwWheel = null;
}

// The thing flies from the thrower's seat to the target on an arc, spinning, then hits.
function throwAt(to, from, kind) {
  const target = to === state.you ? { x: innerWidth / 2, y: (centerOf(app.querySelector('.mine')) ?? seatOf(to) ?? {}).y - 30 } : seatOf(to);
  if (!target?.y) return;
  const start = seatOf(from) ?? { x: innerWidth / 2, y: innerHeight + 40 };
  const hit = { x: target.x + rand(-20, 20), y: target.y + rand(-14, 14) };
  const el = document.createElement('div');
  el.className = 'thrown-thing';
  el.style.cssText = `left:${hit.x}px;top:${hit.y}px`;
  el.innerHTML = kind === 'card' ? cardHTML(null, '', 'style="--cw:26px"') : `<span>${THROWABLES[kind] ?? '❓'}</span>`;
  document.body.append(el);
  const dx = start.x - hit.x;
  const dy = start.y - hit.y;
  const lift = Math.min(160, 60 + Math.hypot(dx, dy) * 0.3);
  const spin = rand(360, 720) * (dx > 0 ? -1 : 1);
  const frames = Array.from({ length: 11 }, (_, k) => {
    const p = k / 10;
    const y = dy * (1 - p) - Math.sin(Math.PI * p) * lift;
    return { transform: `translate(${dx * (1 - p)}px, ${y}px) rotate(${spin * p}deg) scale(${0.7 + Math.sin(Math.PI * p) * 0.6})` };
  });
  const dur = 650;
  el.animate(frames, { duration: dur, easing: 'cubic-bezier(0.3, 0.1, 0.7, 1)', fill: 'forwards' });
  swish(1.5);
  setTimeout(() => {
    el.remove();
    seatHit(to, kind, hit);
  }, dur);
}

// What a throw does where it lands: a splat that stays on the seat for a moment, bits, a sound.
const SPLATS = { tomato: '#d7263d', egg: '#ffd84a', poop: '#6b3d1c', octopus: '#1e1433' }; // the octopus leaves ink

function seatHit(to, kind, at) {
  const me = to === state.you;
  const seat = seatEl(to);
  if (seat) restartClass(seat, 'poked', 450);
  if (me) navigator.vibrate?.(kind === 'rose' ? 20 : 50);
  if (SPLATS[kind]) {
    const splat = document.createElement('i');
    splat.className = `splat ${kind}`;
    splat.style.cssText = `left:${at.x}px;top:${at.y}px;--c:${SPLATS[kind]};--r:${rand(0, 360)}deg;--s:${me ? 120 : 64}px`;
    document.body.append(splat);
    setTimeout(() => splat.remove(), 3200);
    particles(at.x, at.y, 'gob', 10, { spread: me ? 90 : 50, up: 10, dur: 700, style: () => `background:${SPLATS[kind]}` });
    // wet: a low thump under a short, filtered burst of noise
    sweep(220, 60, 0.18, 'sine', me ? 0.4 : 0.2);
    noiseBurst(0.16, me ? 0.5 : 0.25, 700, 0.7, 'lowpass');
    if (kind === 'egg') crack(0.03, me ? 0.35 : 0.18);
    if (kind === 'poop') sweep(140, 70, 0.35, 'sawtooth', 0.06, 0.1);
    if (kind === 'octopus') [0, 0.12, 0.24].forEach((d) => sweep(300, 900, 0.08, 'sine', me ? 0.2 : 0.1, 0.1 + d)); // blub blub blub
  } else if (kind === 'rose') {
    burst(at.x, at.y, ['🌹', '💕', '💖'], 8, 60);
    [1047, 1319, 1568].forEach((f, i) => blip(f, 0.4, 'sine', i * 0.08, 0.08));
  } else if (kind === 'beer') {
    particles(at.x, at.y, 'foam', 14, { spread: 70, up: 40, dur: 900 });
    clink(0, me ? 0.12 : 0.06);
    noiseBurst(0.3, me ? 0.3 : 0.15, 2500, 0.5);
  } else {
    // a card bonks off
    ring(at.x, at.y, 'gold', me ? 0.9 : 0.5);
    thud(me ? 0.5 : 0.3);
    blip(rand(700, 900), 0.08, 'square', 0, 0.05);
  }
  if (me && SPLATS[kind]) {
    const game = app.querySelector('.game');
    if (game) {
      game.style.setProperty('--shake', '7px');
      restartClass(game, 'thump', 400);
    }
  }
}

// The 9 worked: whoever played it gloats, the victim gets the sad trombone.
function nineVictory(winner, victim) {
  [392, 370, 349].forEach((f, i) => blip(f, 0.32, 'sawtooth', i * 0.34, 0.1));
  sweep(330, 300, 1.1, 'sawtooth', 0.1, 1.02);
  const loser = seatEl(victim);
  if (loser) restartClass(loser, 'shamed', 1800);
  const el = seatEl(winner);
  if (el) restartClass(el, 'gloat', 1800);
  const at = seatOf(winner);
  if (!at) return;
  if (winner === state.you) {
    // that was me: gold rain, a cash register and a buzz in the hand
    confetti(at.x, at.y - 40, 46);
    [1319, 1568, 2093, 2637].forEach((f, i) => blip(f, 0.4, 'triangle', 0.05 + i * 0.07, 0.16));
    crack(0.05, 0.3);
    navigator.vibrate?.([40, 30, 40, 30, 160]);
    const glow = document.createElement('div');
    glow.className = 'victory-glow';
    document.body.append(glow);
    setTimeout(() => glow.remove(), 1600);
  } else {
    confetti(at.x, at.y, 18);
  }
}

function confetti(x, y, n) {
  const colors = ['#ffd24a', '#ff4d6d', '#4dd0ff', '#7dff7a', '#ffffff', '#c77dff'];
  for (let k = 0; k < n; k++) {
    const p = document.createElement('i');
    p.className = 'bit';
    const a = -Math.PI / 2 + rand(-1.3, 1.3);
    const dist = rand(80, 220);
    p.style.cssText = `left:${x}px;top:${y}px;--dx:${Math.cos(a) * dist}px;--dy:${Math.sin(a) * dist + rand(60, 160)}px;--r:${rand(-720, 720)}deg;background:${colors[k % colors.length]}`;
    document.body.append(p);
    setTimeout(() => p.remove(), 1400);
  }
}

// ---------- the build-up before a pile is blown up ----------
// A 10 drops a fizzing bomb that counts down 3-2-1; four of a kind sounds the nuclear alarm
// first and then drops an atomic bomb. Times in milliseconds; the server's BOMB_BUILDUP matches.
const BOMB = { ten: { delay: 0, fall: 550, step: 420 }, four: { delay: 1000, fall: 1100, step: 360 }, mega: { delay: 1300, fall: 700, step: 400 } };
const fuseTime = (kind) => {
  const b = BOMB[kind] ?? BOMB.ten;
  return b.delay + b.fall + 3 * b.step;
};
const bombBusy = () => !!burning && Date.now() < burning.boomAt + 1000;

function hiss(dur, vol = 0.05) {
  if (muted || !audio) return;
  const len = Math.floor(audio.sampleRate * dur);
  const buffer = audio.createBuffer(1, len, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (Math.random() < 0.02 ? 3 : 1); // fizz with crackles
  const src = audio.createBufferSource();
  src.buffer = buffer;
  const filter = audio.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.value = 2500;
  const gain = audio.createGain();
  gain.gain.value = vol;
  src.connect(filter).connect(gain).connect(audio.destination);
  src.start();
}

function siren(dur, vol = 0.08) {
  if (muted || !audio) return;
  const t = audio.currentTime;
  const osc = audio.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(520, t);
  for (let k = 1; k * 0.5 <= dur; k++) osc.frequency.linearRampToValueAtTime(k % 2 ? 980 : 520, t + k * 0.5);
  const filter = audio.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 1800;
  const gain = audio.createGain();
  gain.gain.setValueAtTime(vol, t);
  gain.gain.setValueAtTime(vol, t + dur - 0.1);
  gain.gain.linearRampToValueAtTime(0.0001, t + dur);
  osc.connect(filter).connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + dur);
}

function dropBomb(kind, bombs = 1) {
  const b = BOMB[kind] ?? BOMB.ten;
  const nuke = kind === 'four';
  const mega = kind === 'mega';
  const spots = BOMB_SPOTS[mega ? 4 : bombs] ?? BOMB_SPOTS[1];
  const multi = spots.length > 1;
  const total = fuseTime(kind);
  const land = (b.delay + b.fall) / 1000;
  const mine = burning;
  const pile = document.querySelector('.pile')?.getBoundingClientRect();
  const x = pile ? pile.left + pile.width / 2 : innerWidth / 2;
  const y = pile ? pile.top + pile.height / 2 : innerHeight * 0.45;
  const el = document.createElement('div');
  el.className = `bomb-drop ${nuke ? 'nuke' : ''} ${mega ? 'mega' : ''} ${multi ? 'multi' : ''}`;
  el.style.cssText = `left:${x}px;top:${y}px;--cw-pile:${pile?.width ?? 80}px;--fx:${x}px;--fy:${y}px;--delay:${b.delay}ms;--fall:${b.fall}ms;--step:${b.step}ms;--total:${total}ms`;
  const bomb = nuke
    ? '<div class="nuke-bomb"><i class="fin"></i><i class="body"></i><i class="sym">☢</i><i class="light"></i></div>'
    : '<div class="cartoon-bomb">💣<i class="fuse-spark"></i></div>';
  const countdown = [3, 2, 1]
    .map((n, i) => `<span style="animation-delay:calc(var(--delay) + var(--fall) + var(--step) * ${i})">${n}</span>`)
    .join('');
  // several 10s: one bomb each rains down, one after another, onto the spot where it will go off
  const pw = pile?.width ?? 80;
  const slots = spots
    .map(([dx, dy], i) => `<div class="bomb-slot" style="left:${dx * pw}px;top:${dy * pw}px;--delay:${b.delay - (spots.length - 1 - i) * 180}ms"><div class="bomb-shadow"></div><div class="bomb-fall"><div class="bomb-body">${bomb}</div></div></div>`)
    .join('');
  const alarm = nuke ? '☢ ATOMALARM ☢' : mega ? '💥 MEGA-ALARM 💥' : '';
  el.innerHTML = `<div class="tension"></div>${alarm ? `<div class="alarm"></div><div class="alarm-text">${alarm}</div>` : ''}
    ${slots}<div class="countdown">${countdown}</div>`;
  document.body.append(el);

  if (nuke || mega) siren(b.delay / 1000);
  if (!nuke) hiss(total / 1000);
  // falling whistle and thud, once per bomb
  const drops = spots.map((_, i) => (spots.length - 1 - i) * -0.18);
  for (const d of drops) {
    sweep(nuke ? 2600 : 1800, nuke ? 300 : 500, b.fall / 1000, 'sine', 0.12, b.delay / 1000 + d);
    sweep(170, 40, 0.35, 'sine', 0.7, land + d);
  }
  blip(320, 0.08, 'square', land, 0.08);
  for (let k = 0; k < 3; k++) blip(k === 2 ? 1500 : 1000, 0.08, 'square', land + (k * b.step) / 1000, 0.12);
  setTimeout(() => navigator.vibrate?.(40), b.delay + b.fall);

  // several 10s go off one by one first; the pile is blown away with the big blast after them
  const chain = bombChain(spots.length);
  setTimeout(() => {
    el.remove();
    if (burning === mine) {
      burning.boomAt = Date.now() + chain;
      burning.until = burning.boomAt + 1100;
      fireStart = burning.boomAt;
    }
    render();
    if (multi) chainBoom(kind, spots);
    else boom(kind);
  }, total);
  setTimeout(render, total + chain + 1100); // the end of a round waits for the blast
}

// ---------- end of the round: who won, and how ----------

const FINALE_MS = 5600;
let finaleUntil = 0;
// The round's awards (game.js awards()): icon, title, what it was for.
const ROUND_AWARDS = {
  vacuum: ['🧹', 'Staubsauger', (n) => `${n} Karten auf einmal geschluckt`],
  pyro: ['🧨', 'Pyromane', (n) => `${n}× den Stapel gesprengt`],
  nine: ['😈', 'Neuner-Fiesling', (n) => `${n}× jemandem eine 9 reingedrückt`],
  lucky: ['🍀', 'Blindflug-Ass', (n) => `${n} blinde Karten passten`],
  pest: ['👉', 'Nervensäge', (n) => `${n}× gestupst und beworfen`],
};
const finaleBusy = () => Date.now() < finaleUntil;

function finale() {
  const g = state.game;
  const ranked = g.players.filter((p) => p.place).sort((a, b) => a.place - b.place);
  const winner = ranked[0];
  if (!winner) return;
  const awards = g.awards ?? [];
  const ms = awards.length ? FINALE_MS + 1600 : FINALE_MS; // time to read them
  finaleUntil = Date.now() + ms;
  setTimeout(render, ms);
  const me = (p) => p.id === state.you;
  const name = (p) => (me(p) ? 'Du' : esc(p.name));
  const loser = g.players.find((p) => p.id === g.shithead);
  const podium = [ranked[1], ranked[0], ranked[2]]
    .filter(Boolean)
    .map((p) => `<div class="podium-step p${p.place}"><div class="podium-name">${['🥇', '🥈', '🥉'][p.place - 1]} ${name(p)}</div><div class="podium-block">${p.place}</div></div>`)
    .join('');
  const leftover = g.shitheadCards;
  const loserLine = loser
    ? `💩 ${name(loser)} ${me(loser) ? 'bleibst' : 'bleibt'}${leftover ? ` mit ${leftover} ${leftover === 1 ? 'Karte' : 'Karten'}` : ''} sitzen – ${me(loser) ? 'du bist' : 'ist'} der Shithead`
    : '';
  const confetti = Array.from({ length: 70 }, (_, i) => {
    const colors = ['#ffd24a', '#ff4d6d', '#4dd0ff', '#7dff7a', '#ffffff', '#c77dff'];
    return `<i style="--x:${Math.random() * 100}vw;--d:${rand(2.2, 3.6)}s;--delay:${rand(0.2, 2)}s;--r:${rand(-720, 720)}deg;background:${colors[i % colors.length]}"></i>`;
  }).join('');
  const el = document.createElement('div');
  el.className = 'finale';
  el.innerHTML = `<div class="spotlight"></div><div class="confetti">${confetti}</div>
    <div class="finale-inner">
      <div class="trophy">🏆</div>
      <div class="finale-title">${name(winner)} ${me(winner) ? 'hast' : 'hat'} gewonnen!</div>
      <div class="podium">${podium}</div>
      ${loserLine ? `<div class="finale-loser">${loserLine}</div>` : ''}
      ${awards.length ? `<div class="round-awards">${awards.map((a, i) => {
        const [icon, title, what] = ROUND_AWARDS[a.kind];
        const p = g.players.find((q) => q.id === a.id);
        return `<div class="round-award" style="--i:${i}"><span class="ra-icon">${icon}</span><span class="ra-text"><b>${title}: ${p ? name(p) : ''}</b><span>${what(a.n)}</span></span></div>`;
      }).join('')}</div>` : ''}
    </div>`;
  el.style.animationDuration = `${ms}ms`;
  document.body.append(el);
  [523, 659, 784, 1047].forEach((f, i) => blip(f, 0.25, 'triangle', 0.3 + i * 0.13, 0.2));
  [1047, 1319, 1568].forEach((f) => blip(f, 0.9, 'triangle', 0.95, 0.12));
  [784, 988, 1175, 1568].forEach((f, i) => blip(f, 0.3, 'triangle', 2.3 + i * 0.1, 0.12));
  awards.forEach((_, i) => setTimeout(() => blip(1319 + i * 220, 0.18, 'triangle', 0, 0.12), 3900 + i * 350));
  if (me(winner)) navigator.vibrate?.([80, 60, 80, 60, 250]);
  setTimeout(() => el.remove(), ms);
}

// ---------- ace: the tablecloth trick ----------
// The old map is yanked off the table like a magician's tablecloth and everything on it hops.

const FELT_QUIPS = {
  vegas: ['Willkommen in Vegas. Das Haus gewinnt immer.', 'What happens in Vegas, bleibt auf deiner Hand.'],
  backroom: ['Psst. Hier wird nicht gefragt, woher die Karten kommen.', 'Wer verliert, schuldet Tony einen Gefallen.'],
  tv: ['Wir sind live! Lächeln, auch wenn die Karten mies sind.', 'Millionen schauen zu, wie du verlierst.'],
  saloon: ['Diese Stadt ist zu klein für zwei Shitheads.', 'Wer schummelt, fliegt durch die Schwingtür.'],
  stammtisch: ['Wer verliert, zahlt die nächste Runde.', 'Klopf, klopf! Der Stammtisch hat gesprochen.'],
  yacht: ['Champagner für alle, nur nicht für den Shithead.', 'Wer verliert, geht über die Planke.'],
};

function whoosh() {
  if (muted || !audio) return;
  const t = audio.currentTime;
  const len = Math.floor(audio.sampleRate * 0.6);
  const buffer = audio.createBuffer(1, len, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  const src = audio.createBufferSource();
  src.buffer = buffer;
  const filter = audio.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = 1.5;
  filter.frequency.setValueAtTime(300, t);
  filter.frequency.exponentialRampToValueAtTime(3500, t + 0.45);
  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.001, t);
  gain.gain.exponentialRampToValueAtTime(0.6, t + 0.25);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
  src.connect(filter).connect(gain).connect(audio.destination);
  src.start(t);
}

function tableclothTrick(felt) {
  // the old scene is yanked away like a magician's tablecloth; the new one is already under it
  const old = getComputedStyle(scene.querySelector('.scene-img') ?? document.body).backgroundImage;
  const cloth = scene.cloneNode(true);
  cloth.removeAttribute('id');
  cloth.className = 'scene-cloth';
  for (const el of cloth.querySelectorAll('.scene-img, .prop')) el.style.backgroundImage = old;
  setTimeout(() => scene.after(cloth)); // after setFelt has put the new scene in place
  setTimeout(() => cloth.remove(), 900);
  const game = document.querySelector('.game');
  game?.classList.add('cloth-jump');
  setTimeout(() => game?.classList.remove('cloth-jump'), 800);
  whoosh();
  if (felt === 'saloon') setTimeout(() => blip(1568, 0.6, 'sine', 0, 0.1), 450);
}

function toast(text, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  toasts.append(el);
  while (toasts.children.length > 2) toasts.firstChild.remove();
  setTimeout(() => el.classList.add('out'), kind === 'over' ? 4000 : 2600);
  setTimeout(() => el.remove(), kind === 'over' ? 4500 : 3100);
}

setFelt('vegas');
render();
connect();
